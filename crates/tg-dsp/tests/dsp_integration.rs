use std::f64::consts::PI;
use std::fs;
use std::path::Path;
use tg_core::model::{ContourBox, LinearSeg};
use tg_dsp::fft::{build_gaussian_window, fft_in_place};
use tg_dsp::{
    analyze_acoustics_with_config, analyze_pcm_f32, build_palette_lut, compute_intensity_track,
    compute_spectrogram_grid, compute_spectrogram_raster_matrix, decode_wav_bytes,
    extract_formant_poles_from_lpc, load_pcm_session, load_wav_session,
    lowpass_zero_phase_butterworth_2nd, remove_audio_session, render_spectrogram_rgba,
    session_compute_contours, session_render_spectrogram_rgba, session_spec_cache_stats,
    session_waveform_path, session_zero_crossing, try_fft_in_place, try_ifft_in_place,
    AcousticConfig, DspError, MAX_SPECTROGRAM_PIXELS,
};

#[test]
fn test_dialogue_wav_decode_analysis_and_spectrogram() {
    let wav_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/web/public/samples/two_speaker_dialogue.wav");
    let bytes = fs::read(&wav_path).expect("read two_speaker_dialogue.wav");

    let decoded = decode_wav_bytes(&bytes).expect("decode WAV");
    assert!(decoded.sample_rate >= 8000);
    assert!(!decoded.mono.is_empty());

    let analysis = analyze_pcm_f32(decoded.mono.clone(), decoded.sample_rate, 0.0)
        .expect("analyze dialogue audio");
    let dur = analysis.raw.len() as f64 / analysis.sample_rate as f64;
    assert!(dur > 10.0, "expected >10s dialogue, got {dur}");
    assert!(analysis.spec_max_db.is_finite());

    let voiced_f0: Vec<f64> = analysis.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(!voiced_f0.is_empty(), "expected non-empty voiced F0 points");
    assert!(
        voiced_f0.iter().all(|&f0| (60.0..=700.0).contains(&f0)),
        "all voiced F0 points must be within plausible vocal pitch bounds"
    );
    assert!(!analysis.formant_track.is_empty(), "expected non-empty formant track");
    assert!(
        analysis.formant_track.iter().any(|f| f.freqs.len() >= 2),
        "expected detected F1 and F2 peaks"
    );
    assert!(
        !analysis.intensity_track.is_empty(),
        "expected non-empty intensity track"
    );
    assert!(
        analysis
            .intensity_track
            .iter()
            .all(|pt| pt.t.is_finite() && pt.db.is_finite() && pt.db >= 0.0),
        "all intensity points must be finite and non-negative dB SPL"
    );

    let segs = vec![LinearSeg {
        x0: 40.0,
        x1: 340.0,
        t0: 0.5,
        t1: 2.5,
        collapsed: false,
    }];

    // Spectrogram grid
    let grid = compute_spectrogram_grid(&analysis, &segs, 40.0, 300.0, 5000.0, 80, 40, 55.0, true);
    assert_eq!(grid.len(), 80 * 40);
    assert!(grid.iter().any(|&v| v > 0.2), "grid should contain non-zero acoustic energy");
    assert!(grid.iter().all(|&v| (0.0..=1.0).contains(&v)));

    // RGBA rasterizer (warm & bw)
    for palette in ["warm", "bw"] {
        let (w, h, rgba) =
            render_spectrogram_rgba(&analysis, &segs, 40.0, 300.0, 60.0, 5000.0, 2.0, 55.0, palette);
        assert_eq!(w, 600);
        assert_eq!(h, 120);
        assert_eq!(rgba.len(), (w * h * 4) as usize);
        assert!(rgba.chunks_exact(4).all(|px| px[3] == 255));
        if palette == "bw" {
            assert!(
                rgba.chunks_exact(4).all(|px| px[0] == px[1] && px[1] == px[2]),
                "bw spectrogram RGBA pixels must be strictly achromatic (R == G == B)"
            );
        }
    }

    // Stateful session API
    let summary = load_wav_session(&bytes, 0.0).expect("load wav session");
    assert!(summary.session_id >= 1);
    assert!((summary.duration - dur).abs() < 1e-6);

    let rgba_out = session_render_spectrogram_rgba(
        summary.session_id,
        &segs,
        40.0,
        300.0,
        50.0,
        5000.0,
        1.0,
        55.0,
        "warm",
    )
    .expect("session rgba");
    assert_eq!(rgba_out.width, 300);
    assert_eq!(rgba_out.height, 50);

    let contours = session_compute_contours(
        summary.session_id,
        &segs,
        40.0,
        300.0,
        5000.0,
        90,
        45,
        55.0,
        true,
        ContourBox {
            x: 40.0,
            y: 10.0,
            width: 300.0,
            height: 60.0,
        },
        6,
        "warm",
    )
    .expect("session contours");
    assert!(!contours.is_empty(), "expected spectrogram contours on speech segment");

    let wf_path = session_waveform_path(summary.session_id, &segs, 10.0, 36.0)
        .expect("session waveform path");
    assert!(wf_path.starts_with('M'));

    let zc = session_zero_crossing(summary.session_id, 1.0, 0.02).expect("zero crossing");
    assert!((zc - 1.0).abs() <= 0.025);

    assert!(remove_audio_session(summary.session_id));
}

fn median_f64(mut vals: Vec<f64>) -> f64 {
    assert!(!vals.is_empty());
    vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    vals[vals.len() / 2]
}

fn synthesize_harmonic_tone(sr: u32, f0: f64, dur_sec: f64, harmonics: usize) -> Vec<f32> {
    let n = (sr as f64 * dur_sec).round() as usize;
    let nyq = sr as f64 * 0.45;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let t = i as f64 / sr as f64;
        let mut s = 0.0_f64;
        for h in 1..=harmonics {
            let freq = f0 * (h as f64);
            if freq >= nyq {
                break;
            }
            s += (2.0 * PI * freq * t).sin() / (h as f64);
        }
        out.push((s * 0.35) as f32);
    }
    out
}

#[test]
fn test_f0_accuracy_across_sample_rates_including_192khz_male_voice() {
    let cases = [
        (16_000u32, 180.0_f64, 0.5_f64),
        (44_100u32, 220.0_f64, 0.5_f64),
        (48_000u32, 140.0_f64, 0.5_f64),
        (192_000u32, 90.0_f64, 0.35_f64),
    ];

    for (sr, target_f0, dur_sec) in cases {
        let samples = synthesize_harmonic_tone(sr, target_f0, dur_sec, 5);
        let analysis = analyze_pcm_f32(samples, sr, 0.0)
            .unwrap_or_else(|e| panic!("analyze harmonic tone at {sr} Hz: {e}"));
        let voiced: Vec<f64> = analysis.pitch_track.iter().filter_map(|p| p.f0).collect();
        assert!(
            voiced.len() >= 10,
            "expected >= 10 voiced frames at sr={sr} Hz, target_f0={target_f0} Hz, got {}",
            voiced.len()
        );
        let med_f0 = median_f64(voiced);
        assert!(
            (med_f0 - target_f0).abs() < 3.0,
            "F0 accuracy failure at sr={sr} Hz: expected {target_f0:.1} Hz, got {med_f0:.2} Hz"
        );
    }

    // Verify high-sample-rate Gaussian window scales FFT size without -18 dB edge truncation
    let (fft_96, _, g_96) = build_gaussian_window(96_000);
    assert_eq!(fft_96, 2048);
    assert!(g_96[0] < 0.005, "96 kHz Gaussian window edge truncated: {}", g_96[0]);

    let (fft_192, _, g_192) = build_gaussian_window(192_000);
    assert_eq!(fft_192, 4096);
    assert!(
        g_192[0] < 0.005,
        "192 kHz Gaussian window edge truncated: {}",
        g_192[0]
    );
}

#[test]
fn test_zero_phase_butterworth_lowpass_cutoff_across_sample_rates() {
    let cutoff = 1700.0_f64;
    for sr in [16_000.0_f64, 44_100.0_f64, 48_000.0_f64, 192_000.0_f64] {
        let n = (sr * 0.05).round() as usize;
        let lo = n / 4;
        let hi = (3 * n) / 4;

        let measure_gain_and_corr = |freq: f64| -> (f64, f64) {
            let orig: Vec<f64> = (0..n)
                .map(|i| (2.0 * PI * freq * (i as f64) / sr).sin())
                .collect();
            let mut buf = orig.clone();
            let mut tmp = vec![0.0_f64; n];
            lowpass_zero_phase_butterworth_2nd(&mut buf, &mut tmp, sr, cutoff);

            let mut e_orig = 0.0_f64;
            let mut e_filt = 0.0_f64;
            let mut dot = 0.0_f64;
            for i in lo..hi {
                e_orig += orig[i] * orig[i];
                e_filt += buf[i] * buf[i];
                dot += orig[i] * buf[i];
            }
            let gain = (e_filt / e_orig).sqrt();
            let corr = dot / (e_orig * e_filt).sqrt().max(1e-12);
            (gain, corr)
        };

        let (g_pass, corr_pass) = measure_gain_and_corr(300.0);
        assert!(
            g_pass > 0.98 && corr_pass > 0.999,
            "sr={sr}: 300 Hz passband gain={g_pass:.4}, zero-phase corr={corr_pass:.5}"
        );

        let (g_cut, corr_cut) = measure_gain_and_corr(cutoff);
        assert!(
            (0.66..=0.75).contains(&g_cut) && corr_cut > 0.99,
            "sr={sr}: 1700 Hz -3 dB cutoff expected ~0.707, got gain={g_cut:.4}, corr={corr_cut:.5}"
        );

        let (g_stop, _) = measure_gain_and_corr(4000.0);
        assert!(
            g_stop < 0.10,
            "sr={sr}: 4000 Hz stopband expected < 0.10 (>20 dB attenuation), got {g_stop:.4}"
        );
    }
}

#[test]
fn test_synthetic_vowel_formant_accuracy_and_unstable_pole_rejection() {
    // Part A: Synthesize a deterministic 3-formant vowel (/e/-like: F1=500, F2=1600, F3=2600 Hz)
    // using a 100 Hz glottal impulse train with natural -6 dB/oct glottal tilt + 3 cascaded resonators.
    let sr = 16_000u32;
    let sr_f = sr as f64;
    let period = 160usize; // 100.0 Hz exact period at 16 kHz
    let warmup = 800usize;
    let keep = 9_600usize; // 0.60 s
    let total = warmup + keep;

    let formants = [(500.0_f64, 60.0_f64), (1600.0_f64, 90.0_f64), (2600.0_f64, 120.0_f64)];
    let coeffs: Vec<(f64, f64)> = formants
        .iter()
        .map(|&(f, bw)| {
            let r = (-PI * bw / sr_f).exp();
            let theta = 2.0 * PI * f / sr_f;
            (-2.0 * r * theta.cos(), r * r)
        })
        .collect();

    let mut glottal_state = 0.0_f64;
    let mut res_state = [(0.0_f64, 0.0_f64); 3];
    let mut raw_f64 = Vec::with_capacity(keep);

    for n in 0..total {
        let imp = if n % period == 0 { 1.0 } else { 0.0 };
        glottal_state = imp + 0.97 * glottal_state;
        let mut x = glottal_state;
        for (stage, &(a1, a2)) in coeffs.iter().enumerate() {
            let (y1, y2) = res_state[stage];
            let y = x - a1 * y1 - a2 * y2;
            res_state[stage] = (y, y1);
            x = y;
        }
        if n >= warmup {
            raw_f64.push(x);
        }
    }

    let mean = raw_f64.iter().sum::<f64>() / (raw_f64.len() as f64);
    let max_abs = raw_f64
        .iter()
        .fold(0.0_f64, |acc, &v| acc.max((v - mean).abs()))
        .max(1e-9);
    let samples: Vec<f32> = raw_f64
        .iter()
        .map(|&v| (((v - mean) / max_abs) * 0.6) as f32)
        .collect();

    let analysis = analyze_pcm_f32(samples, sr, 0.0).expect("analyze synthetic vowel");

    let voiced_f0: Vec<f64> = analysis.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(voiced_f0.len() >= 20, "expected voiced pitch frames on vowel");
    let med_f0 = median_f64(voiced_f0);
    assert!(
        (med_f0 - 100.0).abs() < 3.0,
        "expected ~100 Hz F0 on synthetic vowel, got {med_f0:.2} Hz"
    );

    let full_frames: Vec<&[f64]> = analysis
        .formant_track
        .iter()
        .filter(|fp| fp.freqs.len() == 3)
        .map(|fp| fp.freqs.as_slice())
        .collect();
    assert!(
        full_frames.len() >= 15,
        "expected >= 15 3-formant frames, got {}",
        full_frames.len()
    );
    let med_f1 = median_f64(full_frames.iter().map(|f| f[0]).collect());
    let med_f2 = median_f64(full_frames.iter().map(|f| f[1]).collect());
    let med_f3 = median_f64(full_frames.iter().map(|f| f[2]).collect());
    assert!(
        (med_f1 - 500.0).abs() < 60.0,
        "expected F1 ≈ 500 Hz, got {med_f1:.1} Hz"
    );
    assert!(
        (med_f2 - 1600.0).abs() < 80.0,
        "expected F2 ≈ 1600 Hz, got {med_f2:.1} Hz"
    );
    assert!(
        (med_f3 - 2600.0).abs() < 100.0,
        "expected F3 ≈ 2600 Hz, got {med_f3:.1} Hz"
    );

    // Part B: Direct unstable LPC root rejection (|z| = 1.01 must NOT masquerade as a ~0.35 Hz pole)
    let eff_sr = 11_000.0_f64;
    let r_stable = 0.96_f64;
    let th_stable = 2.0 * PI * 700.0 / eff_sr;
    let p1 = -2.0 * r_stable * th_stable.cos();
    let p2 = r_stable * r_stable;

    let r_unstable = 1.01_f64;
    let th_unstable = 2.0 * PI * 1800.0 / eff_sr;
    let q1 = -2.0 * r_unstable * th_unstable.cos();
    let q2 = r_unstable * r_unstable;

    // Product (z^2 + p1*z + p2)(z^2 + q1*z + q2)
    let lpc_a = [1.0, p1 + q1, p2 + q2 + p1 * q1, p1 * q2 + p2 * q1, p2 * q2];
    let poles = extract_formant_poles_from_lpc(&lpc_a, eff_sr, 4700.0);
    assert_eq!(
        poles.len(),
        1,
        "unstable pole outside unit circle must be strictly rejected; got {poles:?}"
    );
    let expected_bw = (-r_stable.ln() / PI) * eff_sr;
    assert!((poles[0].0 - 700.0).abs() < 2.0, "got freq {}", poles[0].0);
    assert!(
        (poles[0].1 - expected_bw).abs() < 2.0,
        "expected bw {expected_bw:.2}, got {:.2}",
        poles[0].1
    );
}

#[test]
fn test_acoustic_config_and_intensity_contour() {
    let sr = 16_000u32;
    let n = (sr as f64 * 0.4) as usize;
    let loud: Vec<f32> = (0..n)
        .map(|i| (2.0 * std::f32::consts::PI * 200.0 * (i as f32) / (sr as f32)).sin() * 0.5)
        .collect();
    let quiet: Vec<f32> = loud.iter().map(|&s| s * 0.1).collect(); // exact -20.0 dB
    let silence = vec![0.0_f32; n];

    let int_loud = compute_intensity_track(&loud, sr, 0.0, 0.032, 0.010);
    let int_quiet = compute_intensity_track(&quiet, sr, 0.0, 0.032, 0.010);
    let int_silent = compute_intensity_track(&silence, sr, 0.0, 0.032, 0.010);

    assert!(!int_loud.is_empty());
    assert_eq!(int_loud.len(), int_quiet.len());
    assert_eq!(int_loud.len(), int_silent.len());

    let med_loud = median_f64(int_loud.iter().map(|p| p.db).collect());
    let med_quiet = median_f64(int_quiet.iter().map(|p| p.db).collect());
    assert!(
        ((med_loud - med_quiet) - 20.0).abs() < 0.5,
        "expected 20 dB intensity step, got loud={med_loud:.2} quiet={med_quiet:.2}"
    );
    assert!(
        int_silent.iter().all(|p| p.db == 0.0),
        "digital silence must floor cleanly to 0.0 dB"
    );

    // Custom AcousticConfig validation & execution
    let mut bad_cfg = AcousticConfig::default();
    bad_cfg.pitch_floor_hz = 400.0;
    bad_cfg.pitch_ceiling_hz = 200.0;
    assert!(matches!(
        analyze_acoustics_with_config(loud.clone(), sr, 0.0, &bad_cfg),
        Err(DspError::InvalidAudio(_))
    ));

    let mut nan_cfg = AcousticConfig::default();
    nan_cfg.max_formant_hz = f64::NAN;
    assert!(matches!(
        analyze_acoustics_with_config(loud.clone(), sr, 0.0, &nan_cfg),
        Err(DspError::InvalidAudio(_))
    ));

    let male_cfg = AcousticConfig {
        pitch_floor_hz: 60.0,
        pitch_ceiling_hz: 300.0,
        max_formant_hz: 5000.0,
        ..AcousticConfig::default()
    };
    let analysis =
        analyze_acoustics_with_config(loud, sr, 0.25, &male_cfg).expect("custom config analysis");
    assert!(!analysis.intensity_track.is_empty());
    assert!(analysis.intensity_track[0].t >= 0.25);
}

#[test]
fn test_fft_roundtrip_and_runtime_invalid_length_safety() {
    for n in [1usize, 2, 16, 256, 1024] {
        let orig_re: Vec<f64> = (0..n).map(|i| ((i as f64) * 0.37).sin()).collect();
        let orig_im: Vec<f64> = (0..n).map(|i| ((i as f64) * 0.19).cos()).collect();
        let mut re = orig_re.clone();
        let mut im = orig_im.clone();

        try_fft_in_place(&mut re, &mut im).expect("forward FFT");
        try_ifft_in_place(&mut re, &mut im).expect("inverse FFT");

        for i in 0..n {
            assert!(
                (re[i] - orig_re[i]).abs() < 1e-11 && (im[i] - orig_im[i]).abs() < 1e-11,
                "FFT roundtrip mismatch at n={n}, i={i}: ({}, {}) vs ({}, {})",
                re[i],
                im[i],
                orig_re[i],
                orig_im[i]
            );
        }
    }

    // Mismatched lengths
    let mut re8 = vec![1.0_f64; 8];
    let mut im4 = vec![2.0_f64; 4];
    assert!(matches!(
        try_fft_in_place(&mut re8, &mut im4),
        Err(DspError::InvalidAudio(_))
    ));
    assert!(matches!(
        try_ifft_in_place(&mut re8, &mut im4),
        Err(DspError::InvalidAudio(_))
    ));
    fft_in_place(&mut re8, &mut im4); // must not panic or UB

    // Non-power-of-two length
    let mut re6 = vec![1.0_f64; 6];
    let mut im6 = vec![0.0_f64; 6];
    assert!(matches!(
        try_fft_in_place(&mut re6, &mut im6),
        Err(DspError::InvalidAudio(_))
    ));
    fft_in_place(&mut re6, &mut im6); // must not panic

    // Empty slices
    let mut empty_re: Vec<f64> = Vec::new();
    let mut empty_im: Vec<f64> = Vec::new();
    assert!(matches!(
        try_fft_in_place(&mut empty_re, &mut empty_im),
        Err(DspError::InvalidAudio(_))
    ));
    fft_in_place(&mut empty_re, &mut empty_im); // must not panic
}

fn build_minimal_wav_with_chunks(chunks: &[(&[u8; 4], u32, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    for &(id, declared_size, payload) in chunks {
        out.extend_from_slice(id);
        out.extend_from_slice(&declared_size.to_le_bytes());
        out.extend_from_slice(payload);
    }
    let riff_size = out.len().saturating_sub(8) as u32;
    out[4..8].copy_from_slice(&riff_size.to_le_bytes());
    out
}

#[test]
fn test_wav_malformed_chunks_no_overflow_or_loop() {
    let mut valid_fmt = [0u8; 16];
    valid_fmt[0..2].copy_from_slice(&1u16.to_le_bytes()); // PCM
    valid_fmt[2..4].copy_from_slice(&1u16.to_le_bytes()); // mono
    valid_fmt[4..8].copy_from_slice(&16_000u32.to_le_bytes()); // 16 kHz
    valid_fmt[8..12].copy_from_slice(&32_000u32.to_le_bytes()); // byte rate
    valid_fmt[12..14].copy_from_slice(&2u16.to_le_bytes()); // block align
    valid_fmt[14..16].copy_from_slice(&16u16.to_le_bytes()); // 16-bit

    // Valid WAV sanity check
    let mut pcm_data = Vec::new();
    for s in [0i16, 16384, -16384, 0] {
        pcm_data.extend_from_slice(&s.to_le_bytes());
    }
    let valid_wav =
        build_minimal_wav_with_chunks(&[(b"fmt ", 16, &valid_fmt), (b"data", 8, &pcm_data)]);
    let decoded = decode_wav_bytes(&valid_wav).expect("decode valid minimal WAV");
    assert_eq!(decoded.sample_rate, 16_000);
    assert_eq!(decoded.channels, 1);
    assert_eq!(decoded.mono.len(), 4);
    assert!((decoded.mono[1] - 0.5).abs() < 1e-4);

    // Malformed chunk with chunk_size == u32::MAX (0xFFFF_FFFF)
    let wav_u32_max = build_minimal_wav_with_chunks(&[
        (b"JUNK", u32::MAX, &[0u8; 32]),
        (b"fmt ", 16, &valid_fmt),
    ]);
    assert!(matches!(
        decode_wav_bytes(&wav_u32_max),
        Err(DspError::InvalidAudio(_))
    ));

    // Malformed chunk with chunk_size == 0xFFFF_FFFE (wasm32 wraparound infinite-loop trigger)
    let wav_fffe = build_minimal_wav_with_chunks(&[
        (b"JUNK", 0xFFFF_FFFE, &[0u8; 32]),
        (b"fmt ", 16, &valid_fmt),
    ]);
    assert!(matches!(
        decode_wav_bytes(&wav_fffe),
        Err(DspError::InvalidAudio(_))
    ));

    // Truncated data chunk claiming more bytes than present
    let wav_trunc_data =
        build_minimal_wav_with_chunks(&[(b"fmt ", 16, &valid_fmt), (b"data", 4096, &[0u8; 16])]);
    assert!(matches!(
        decode_wav_bytes(&wav_trunc_data),
        Err(DspError::InvalidAudio(_))
    ));

    // Odd-sized non-final chunk missing its alignment padding byte at EOF
    let wav_missing_pad =
        build_minimal_wav_with_chunks(&[(b"fmt ", 16, &valid_fmt), (b"JUNK", 3, &[1, 2, 3])]);
    assert!(matches!(
        decode_wav_bytes(&wav_missing_pad),
        Err(DspError::InvalidAudio(_))
    ));
}

#[test]
fn test_spectrogram_nan_inf_oversized_rejection_and_palettes() {
    let sr = 16_000u32;
    let samples = synthesize_harmonic_tone(sr, 200.0, 0.3, 4);
    let analysis = analyze_pcm_f32(samples.clone(), sr, 0.0).expect("analyze");
    let segs = vec![LinearSeg {
        x0: 0.0,
        x1: 100.0,
        t0: 0.05,
        t1: 0.25,
        collapsed: false,
    }];

    // NaN / Inf / oversized rejection in stateless grid & raster APIs
    assert!(
        compute_spectrogram_grid(&analysis, &segs, f64::NAN, 100.0, 5000.0, 40, 20, 55.0, true)
            .is_empty()
    );
    assert!(
        compute_spectrogram_grid(&analysis, &segs, 0.0, 100.0, f64::INFINITY, 40, 20, 55.0, true)
            .is_empty()
    );
    assert!(
        compute_spectrogram_grid(&analysis, &segs, 0.0, 100.0, 5000.0, usize::MAX, 2, 55.0, false)
            .is_empty()
    );
    assert!(
        compute_spectrogram_grid(&analysis, &segs, 0.0, 100.0, 5000.0, 8192, 4096, 55.0, false)
            .is_empty()
    );

    let (w, h, mat) =
        compute_spectrogram_raster_matrix(&analysis, &segs, 0.0, f64::NAN, 60.0, 5000.0, 1.0, 55.0);
    assert_eq!((w, h, mat.len()), (0, 0, 0));

    let (w, h, mat) = compute_spectrogram_raster_matrix(
        &analysis,
        &segs,
        0.0,
        20_000.0,
        20_000.0,
        5000.0,
        1.0,
        55.0,
    );
    assert_eq!((w, h, mat.len()), (0, 0, 0));

    let (w, h, rgba) =
        render_spectrogram_rgba(&analysis, &segs, 0.0, 100.0, 60.0, 5000.0, f64::INFINITY, 55.0, "warm");
    assert_eq!((w, h, rgba.len()), (0, 0, 0));

    // Session APIs reject NaN/Inf/oversized cleanly with Err
    let summary = load_pcm_session(samples, sr, 0.0).expect("load session");
    assert!(matches!(
        session_render_spectrogram_rgba(
            summary.session_id,
            &segs,
            0.0,
            f64::NAN,
            60.0,
            5000.0,
            1.0,
            55.0,
            "warm"
        ),
        Err(DspError::InvalidAudio(_))
    ));
    assert!(matches!(
        session_render_spectrogram_rgba(
            summary.session_id,
            &segs,
            0.0,
            10_000.0,
            10_000.0,
            5000.0,
            1.0,
            55.0,
            "warm"
        ),
        Err(DspError::InvalidAudio(_))
    ));
    let oversized_dim = (MAX_SPECTROGRAM_PIXELS / 2) + 1;
    assert!(matches!(
        session_compute_contours(
            summary.session_id,
            &segs,
            0.0,
            100.0,
            5000.0,
            oversized_dim,
            2,
            55.0,
            false,
            ContourBox {
                x: 0.0,
                y: 0.0,
                width: 100.0,
                height: 60.0,
            },
            4,
            "warm"
        ),
        Err(DspError::InvalidAudio(_))
    ));
    assert!(remove_audio_session(summary.session_id));

    // Distinct palette LUT verification
    let named = [
        ("bw", build_palette_lut("bw")),
        ("warm", build_palette_lut("warm")),
        ("grayscale", build_palette_lut("grayscale")),
        ("cool", build_palette_lut("cool")),
        ("viridis", build_palette_lut("viridis")),
        ("inferno", build_palette_lut("inferno")),
        ("magma", build_palette_lut("magma")),
    ];
    for (name, lut) in &named {
        assert!(
            lut.iter().all(|px| px[3] == 255),
            "palette {name} must have opaque alpha=255"
        );
    }
    for i in 0..named.len() {
        for j in (i + 1)..named.len() {
            assert_ne!(
                named[i].1, named[j].1,
                "palettes '{}' and '{}' must produce distinct LUTs",
                named[i].0, named[j].0
            );
        }
    }
    // Aliases & fallback
    assert_eq!(build_palette_lut("gray"), build_palette_lut("grayscale"));
    assert_eq!(build_palette_lut("ice"), build_palette_lut("cool"));
    assert_eq!(build_palette_lut("unknown_palette_xyz"), build_palette_lut("warm"));

    // Achromatic vs chromatic sanity checks
    for name in ["bw", "grayscale"] {
        let lut = build_palette_lut(name);
        assert!(
            lut.iter().all(|px| px[0] == px[1] && px[1] == px[2]),
            "palette {name} must be strictly achromatic"
        );
    }
    for name in ["cool", "viridis", "inferno", "magma"] {
        let lut = build_palette_lut(name);
        assert!(
            lut.iter().any(|px| px[0] != px[1] || px[1] != px[2]),
            "palette {name} must contain chromatic colors"
        );
    }
}

#[test]
fn test_synthetic_sine_pitch_accuracy() {
    // Generate a 0.6s 220Hz sine wave at 16kHz and verify F0 tracking accuracy
    let sr = 16000u32;
    let n = (sr as f64 * 0.6) as usize;
    let samples: Vec<f32> = (0..n)
        .map(|i| (2.0 * std::f32::consts::PI * 220.0 * (i as f32) / (sr as f32)).sin() * 0.6)
        .collect();
    let analysis = analyze_pcm_f32(samples, sr, 0.0).expect("analyze 220Hz sine");
    let voiced: Vec<f64> = analysis.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(!voiced.is_empty());
    let avg_f0: f64 = voiced.iter().sum::<f64>() / (voiced.len() as f64);
    assert!(
        (avg_f0 - 220.0).abs() < 6.0,
        "expected ~220Hz F0 on pure sine, got {avg_f0:.2}Hz"
    );
}

#[test]
fn test_multi_session_audio_store_isolation_and_removal() {
    let sr = 16000u32;
    let n = (sr as f64 * 0.4) as usize;
    let sine_a: Vec<f32> = (0..n)
        .map(|i| (2.0 * std::f32::consts::PI * 220.0 * (i as f32) / (sr as f32)).sin() * 0.5)
        .collect();
    let sine_b: Vec<f32> = (0..n)
        .map(|i| (2.0 * std::f32::consts::PI * 440.0 * (i as f32) / (sr as f32)).sin() * 0.8)
        .collect();

    let s1 = load_pcm_session(sine_a, sr, 0.0).expect("load session 1");
    let s2 = load_pcm_session(sine_b, sr, 1.0).expect("load session 2");
    assert_ne!(s1.session_id, s2.session_id);
    assert!(s2.session_id > s1.session_id);

    let seg_a = vec![LinearSeg {
        x0: 0.0,
        x1: 120.0,
        t0: 0.05,
        t1: 0.35,
        collapsed: false,
    }];
    let seg_b = vec![LinearSeg {
        x0: 0.0,
        x1: 120.0,
        t0: 1.05,
        t1: 1.35,
        collapsed: false,
    }];

    // Both sessions coexist and render independently
    let wf1 = session_waveform_path(s1.session_id, &seg_a, 0.0, 40.0).expect("wf1 active");
    let wf2 = session_waveform_path(s2.session_id, &seg_b, 0.0, 40.0).expect("wf2 active");
    assert!(wf1.starts_with('M'));
    assert!(wf2.starts_with('M'));
    assert_ne!(wf1, wf2);

    let spec1 = session_render_spectrogram_rgba(
        s1.session_id,
        &seg_a,
        0.0,
        120.0,
        40.0,
        5000.0,
        1.0,
        52.0,
        "warm",
    )
    .expect("spec1 active");
    let spec2 = session_render_spectrogram_rgba(
        s2.session_id,
        &seg_b,
        0.0,
        120.0,
        40.0,
        5000.0,
        1.0,
        52.0,
        "warm",
    )
    .expect("spec2 active");
    assert_eq!(spec1.width, 120);
    assert_eq!(spec2.width, 120);

    // Removing session 1 evicts only session 1, leaving session 2 intact
    assert!(remove_audio_session(s1.session_id));
    assert!(!remove_audio_session(s1.session_id));
    assert!(matches!(
        session_zero_crossing(s1.session_id, 0.2, 0.02),
        Err(DspError::SessionNotFound(id)) if id == s1.session_id
    ));
    let zc2 = session_zero_crossing(s2.session_id, 1.2, 0.02).expect("s2 still alive");
    assert!((zc2 - 1.2).abs() <= 0.025);

    // Removing session 2 cleans up cleanly
    assert!(remove_audio_session(s2.session_id));
    assert!(matches!(
        session_waveform_path(s2.session_id, &seg_b, 0.0, 40.0),
        Err(DspError::SessionNotFound(id)) if id == s2.session_id
    ));
}

#[test]
fn test_nyquist_blanking_p995_peak_and_adaptive_f0_bounds() {
    // 1. 8 kHz audio (Nyquist = 4 kHz) rendered with max_freq = 8 kHz must stay blank above 4 kHz
    let sr = 8000u32;
    let n = (sr as f64 * 1.2) as usize;
    let mut samples: Vec<f32> = (0..n)
        .map(|i| {
            let t = i as f32 / sr as f32;
            (2.0 * std::f32::consts::PI * 150.0 * t).sin() * 0.25
                + (2.0 * std::f32::consts::PI * 3800.0 * t).sin() * 0.25
        })
        .collect();

    let clean_analysis = analyze_pcm_f32(samples.clone(), sr, 0.0).expect("analyze clean");
    // Speaker-adaptive F0 bounds for a steady 150 Hz tone: floor >= 50, span >= 120, tight around 150 Hz
    assert!(clean_analysis.f0_floor >= 50.0 && clean_analysis.f0_floor <= 125.0);
    assert!(clean_analysis.f0_ceil >= 175.0 && clean_analysis.f0_ceil <= 300.0);
    assert!(clean_analysis.f0_ceil - clean_analysis.f0_floor >= 120.0);

    let segs = vec![LinearSeg {
        x0: 0.0,
        x1: 100.0,
        t0: 0.1,
        t1: 1.1,
        collapsed: false,
    }];
    let grid = compute_spectrogram_grid(&clean_analysis, &segs, 0.0, 100.0, 8000.0, 40, 40, 52.0, true);
    // Top rows correspond to freq > 4000 Hz (r = 0..19 -> freq = 8000..4102 Hz), must all be 0.0
    for r in 0..19 {
        for c in 0..40 {
            assert_eq!(
                grid[r * 40 + c],
                0.0,
                "above-Nyquist grid cell ({r}, {c}) must remain blank (0.0)"
            );
        }
    }
    let (w, h, rgba) =
        render_spectrogram_rgba(&clean_analysis, &segs, 0.0, 100.0, 80.0, 8000.0, 1.0, 52.0, "bw");
    assert_eq!((w, h), (100, 80));
    // Top row (8000 Hz > 4000 Hz Nyquist) must be pure white paper [255, 255, 255, 255]
    for x in 0..100 {
        let idx = x * 4;
        assert_eq!(&rgba[idx..idx + 4], &[255, 255, 255, 255]);
    }

    // 2. Single-frame pop spike should not significantly elevate P99.5 spec_max_db
    // Inject a single 10x transient pop at center
    let pop_idx = n / 2;
    samples[pop_idx] = 5.0;
    let popped_analysis = analyze_pcm_f32(samples, sr, 0.0).expect("analyze with pop");
    assert!(
        (popped_analysis.spec_max_db - clean_analysis.spec_max_db).abs() < 3.0,
        "P99.5 spec_max_db should resist a single transient pop spike: clean={} vs popped={}",
        clean_analysis.spec_max_db,
        popped_analysis.spec_max_db
    );
}

#[test]
fn test_spectrogram_normalized_matrix_cache_decoupled_from_palette() {
    let sr = 16000u32;
    let n = (sr as f64 * 0.5) as usize;
    let samples: Vec<f32> = (0..n)
        .map(|i| {
            let t = i as f32 / sr as f32;
            (2.0 * std::f32::consts::PI * 300.0 * t).sin() * 0.45
                + (2.0 * std::f32::consts::PI * 1400.0 * t).sin() * 0.35
        })
        .collect();
    let analysis = analyze_pcm_f32(samples.clone(), sr, 0.0).expect("stateless analyze");
    let summary = load_pcm_session(samples, sr, 0.0).expect("load session");
    let segs = vec![LinearSeg {
        x0: 20.0,
        x1: 180.0,
        t0: 0.05,
        t1: 0.45,
        collapsed: false,
    }];

    // First raster render populates normalized dB matrix cache
    let warm = session_render_spectrogram_rgba(
        summary.session_id,
        &segs,
        20.0,
        160.0,
        60.0,
        5000.0,
        1.0,
        52.0,
        "warm",
    )
    .expect("warm raster");
    assert_eq!(session_spec_cache_stats(summary.session_id).unwrap(), (1, 0));

    // Switching palette to "bw" must hit the cached normalized matrix without recomputing STFT
    let bw = session_render_spectrogram_rgba(
        summary.session_id,
        &segs,
        20.0,
        160.0,
        60.0,
        5000.0,
        1.0,
        52.0,
        "bw",
    )
    .expect("bw raster");
    assert_eq!(session_spec_cache_stats(summary.session_id).unwrap(), (1, 1));
    assert_eq!((bw.width, bw.height), (warm.width, warm.height));
    assert_ne!(warm.rgba, bw.rgba);

    // Must match stateless render byte-for-byte
    let (sw, sh, srgba) =
        render_spectrogram_rgba(&analysis, &segs, 20.0, 160.0, 60.0, 5000.0, 1.0, 52.0, "bw");
    assert_eq!((bw.width, bw.height), (sw, sh));
    assert_eq!(bw.rgba, srgba);

    // Contours cache must also be decoupled from palette and contour levels
    let box_rect = ContourBox {
        x: 20.0,
        y: 0.0,
        width: 160.0,
        height: 60.0,
    };
    let c_warm = session_compute_contours(
        summary.session_id,
        &segs,
        20.0,
        160.0,
        5000.0,
        60,
        32,
        52.0,
        true,
        box_rect,
        6,
        "warm",
    )
    .expect("warm contours");
    assert!(!c_warm.is_empty());
    assert_eq!(session_spec_cache_stats(summary.session_id).unwrap(), (2, 1));

    let c_bw = session_compute_contours(
        summary.session_id,
        &segs,
        20.0,
        160.0,
        5000.0,
        60,
        32,
        52.0,
        true,
        box_rect,
        8,
        "bw",
    )
    .expect("bw contours");
    assert!(!c_bw.is_empty());
    assert_eq!(session_spec_cache_stats(summary.session_id).unwrap(), (2, 2));

    assert!(remove_audio_session(summary.session_id));
}
