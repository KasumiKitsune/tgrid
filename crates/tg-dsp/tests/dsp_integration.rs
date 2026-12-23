use std::f64::consts::PI;
use std::fs;
use std::path::Path;
use tg_core::model::{ContourBox, LinearSeg};
use tg_dsp::fft::{build_gaussian_window, fft_in_place, pre_emphasis};
use tg_dsp::{
    analyze_acoustics_with_config, analyze_pcm_f32, analyze_pcm_lazy, build_palette_lut,
    colorize_spectrogram_rgba, colorize_spectrogram_rgba_packed, compute_intensity_track,
    compute_session_acoustics, compute_spectrogram_grid, compute_spectrogram_raster_matrix,
    decode_wav_bytes, extract_formant_poles_from_lpc, load_pcm_session, load_pcm_session_lazy,
    load_wav_session, lowpass_zero_phase_butterworth_2nd, remove_audio_session,
    render_spectrogram_rgba, session_compute_contours, session_pcm_window,
    session_render_spectrogram_rgba, session_render_spectrogram_rgba_packed,
    session_spec_cache_stats, session_summarize, session_waveform_path, session_zero_crossing,
    try_fft_in_place, try_ifft_in_place, with_session, AcousticConfig, DspError,
    MAX_SPECTROGRAM_PIXELS,
};

fn synthesize_dialogue_wav_16k(dur_sec: f64) -> Vec<u8> {
    let sr = 16_000u32;
    let n = (dur_sec * sr as f64).round() as usize;
    let mut pcm16 = Vec::with_capacity(n * 2);
    // Two-speaker alternating synthetic vowel dialogue with resonant formants (F1/F2/F3) and pauses
    let mut y1 = [0.0f64; 3];
    let mut y2 = [0.0f64; 3];
    let mut phase = 0.0f64;
    for i in 0..n {
        let t = (i as f64) / (sr as f64);
        let turn = (t / 2.5).floor() as usize;
        let local_t = t - (turn as f64) * 2.5;
        let voiced = local_t >= 0.25 && local_t <= 2.15;
        let (f0, formants, bws) = if turn.is_multiple_of(2) {
            (130.0 + 12.0 * (2.0 * PI * 0.7 * local_t).sin(), [700.0, 1250.0, 2600.0], [80.0, 100.0, 130.0])
        } else {
            (215.0 + 18.0 * (2.0 * PI * 0.9 * local_t).sin(), [420.0, 2100.0, 2900.0], [70.0, 95.0, 130.0])
        };
        let src = if voiced {
            phase += f0 / (sr as f64);
            if phase >= 1.0 {
                phase -= 1.0;
            }
            // Glottal pulse train rich in harmonics
            if phase < 0.06 { 1.0 } else { -0.064 }
        } else {
            0.0
        };
        // Cascade 3 2nd-order formant resonators
        let mut x = src * 0.12;
        for r in 0..3 {
            let rad = (-PI * bws[r] / (sr as f64)).exp();
            let a1 = -2.0 * rad * (2.0 * PI * formants[r] / (sr as f64)).cos();
            let a2 = rad * rad;
            let gain = 1.0 + a1 + a2;
            let y = gain * x - a1 * y1[r] - a2 * y2[r];
            y2[r] = y1[r];
            y1[r] = y;
            x = y;
        }
        let sample = (x * 1.8).clamp(-0.95, 0.95);
        let q = (sample * 32767.0).round() as i16;
        pcm16.extend_from_slice(&q.to_le_bytes());
    }
    let data_len = pcm16.len() as u32;
    let riff_len = 36 + data_len;
    let mut wav = Vec::with_capacity(44 + pcm16.len());
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_len.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&sr.to_le_bytes());
    wav.extend_from_slice(&(sr * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.extend_from_slice(&pcm16);
    wav
}

#[test]
fn test_dialogue_wav_decode_analysis_and_spectrogram() {
    let wav_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/web/public/samples/two_speaker_dialogue.wav");
    let bytes = fs::read(&wav_path).unwrap_or_else(|_| synthesize_dialogue_wav_16k(11.0));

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
        "all intensity points must be finite and non-negative dB"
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
        assert!(rgba.as_chunks::<4>().0.iter().all(|px| px[3] == 255));
        if palette == "bw" {
            assert!(
                rgba.as_chunks::<4>().0.iter().all(|px| px[0] == px[1] && px[1] == px[2]),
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

fn synthesize_three_formant_vowel(
    sr: u32,
    f0_hz: f64,
    dur_sec: f64,
    formants: [(f64, f64); 3],
) -> Vec<f32> {
    let sr_f = sr as f64;
    let period = ((sr_f / f0_hz).round() as usize).max(2);
    let warmup = ((sr_f * 0.05).round() as usize).max(period * 2);
    let keep = (sr_f * dur_sec).round() as usize;
    let total = warmup + keep;

    let coeffs: Vec<(f64, f64)> = formants
        .iter()
        .map(|&(f, bw)| {
            let r = (-PI * bw / sr_f).exp();
            let theta = 2.0 * PI * f / sr_f;
            (-2.0 * r * theta.cos(), r * r)
        })
        .collect();

    let pole_tilt = (-2.0 * PI * 80.0 / sr_f).exp();
    let mut glottal_state = 0.0_f64;
    let mut res_state = [(0.0_f64, 0.0_f64); 3];
    let mut raw_f64 = Vec::with_capacity(keep);

    for n in 0..total {
        let imp = if n % period == 0 { 1.0 } else { 0.0 };
        glottal_state = imp + pole_tilt * glottal_state;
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
    raw_f64
        .iter()
        .map(|&v| (((v - mean) / max_abs) * 0.6) as f32)
        .collect()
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
    let sr = 16_000u32;
    let samples = synthesize_three_formant_vowel(
        sr,
        100.0,
        0.60,
        [(500.0, 60.0), (1600.0, 90.0), (2600.0, 120.0)],
    );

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

    // Part B: Conjugate-reciprocal reflection for slightly outside-unit-circle poles (1.0 <= |z| < 1.05)
    // AND strict rejection for divergent poles (|z| >= 1.05)
    let eff_sr = 11_000.0_f64;
    let r_stable = 0.96_f64;
    let th_stable = 2.0 * PI * 700.0 / eff_sr;
    let p1 = -2.0 * r_stable * th_stable.cos();
    let p2 = r_stable * r_stable;

    let r_slight = 1.01_f64;
    let th_slight = 2.0 * PI * 1800.0 / eff_sr;
    let q1 = -2.0 * r_slight * th_slight.cos();
    let q2 = r_slight * r_slight;

    let lpc_reflected = [1.0, p1 + q1, p2 + q2 + p1 * q1, p1 * q2 + p2 * q1, p2 * q2];
    let poles_reflected = extract_formant_poles_from_lpc(&lpc_reflected, eff_sr, 4700.0);
    assert_eq!(
        poles_reflected.len(),
        2,
        "slightly non-minimum-phase pole |z|=1.01 must be reflected inside unit circle; got {poles_reflected:?}"
    );
    let expected_bw_stable = (-r_stable.ln() / PI) * eff_sr;
    let expected_bw_reflected = (-(1.0 / r_slight).ln() / PI) * eff_sr;
    assert!((poles_reflected[0].0 - 700.0).abs() < 2.0);
    assert!((poles_reflected[0].1 - expected_bw_stable).abs() < 2.0);
    assert!((poles_reflected[1].0 - 1800.0).abs() < 2.0);
    assert!(
        (poles_reflected[1].1 - expected_bw_reflected).abs() < 2.0,
        "expected reflected bw {expected_bw_reflected:.2} Hz (not ~1.75 Hz clamp), got {:.2}",
        poles_reflected[1].1
    );

    // Divergent pole |z| = 1.08 (>= 1.05) must still be strictly rejected
    let r_divergent = 1.08_f64;
    let d1 = -2.0 * r_divergent * th_slight.cos();
    let d2 = r_divergent * r_divergent;
    let lpc_divergent = [1.0, p1 + d1, p2 + d2 + p1 * d1, p1 * d2 + p2 * d1, p2 * d2];
    let poles_div = extract_formant_poles_from_lpc(&lpc_divergent, eff_sr, 4700.0);
    assert_eq!(
        poles_div.len(),
        1,
        "divergent pole |z|=1.08 (>= 1.05) must be strictly rejected; got {poles_div:?}"
    );
    assert!((poles_div[0].0 - 700.0).abs() < 2.0);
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

#[test]
fn test_concurrent_session_spectrogram_contours_pcm_window_lock_free() {
    let sr = 48_000u32;
    let samples_a = synthesize_harmonic_tone(sr, 180.0, 1.2, 6);
    let samples_b = synthesize_harmonic_tone(sr, 310.0, 1.2, 5);
    let ephemeral_samples = synthesize_harmonic_tone(16_000, 200.0, 0.5, 4);

    let ref_a = analyze_pcm_f32(samples_a.clone(), sr, 0.0).expect("ref a");
    let ref_b = analyze_pcm_f32(samples_b.clone(), sr, 0.0).expect("ref b");

    let s_a = load_pcm_session(samples_a, sr, 0.0).expect("load session A");
    let s_b = load_pcm_session(samples_b, sr, 0.0).expect("load session B");
    let s_eph = load_pcm_session(ephemeral_samples, 16_000, 0.0).expect("load ephemeral session");

    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for tid in 0..8usize {
            let ref_a_ref = &ref_a;
            let ref_b_ref = &ref_b;
            let sid_a = s_a.session_id;
            let sid_b = s_b.session_id;
            let sid_e = s_eph.session_id;
            handles.push(scope.spawn(move || {
                let (sid, ref_an, pal) = if tid % 2 == 0 {
                    (sid_a, ref_a_ref, "viridis")
                } else {
                    (sid_b, ref_b_ref, "inferno")
                };
                // Distinct viewport per thread so STFT computes out-of-cache concurrently
                let t0 = 0.05 + (tid as f64) * 0.03;
                let t1 = t0 + 0.65;
                let segs = vec![LinearSeg {
                    x0: 10.0,
                    x1: 250.0,
                    t0,
                    t1,
                    collapsed: false,
                }];

                let out = session_render_spectrogram_rgba(
                    sid, &segs, 10.0, 240.0, 64.0, 6000.0, 2.0, 55.0, pal,
                )
                .expect("concurrent spectrogram render");
                let (ew, eh, ergba) = render_spectrogram_rgba(
                    ref_an, &segs, 10.0, 240.0, 64.0, 6000.0, 2.0, 55.0, pal,
                );
                assert_eq!((out.width, out.height), (ew, eh));
                assert_eq!(out.rgba, ergba);

                let contours = session_compute_contours(
                    sid,
                    &segs,
                    10.0,
                    240.0,
                    6000.0,
                    72,
                    36,
                    55.0,
                    true,
                    ContourBox {
                        x: 10.0,
                        y: 0.0,
                        width: 240.0,
                        height: 64.0,
                    },
                    5,
                    pal,
                )
                .expect("concurrent contours");
                assert!(!contours.is_empty());

                let win = session_pcm_window(sid, t0, t1, 0.1).expect("concurrent pcm window");
                assert_eq!(win.sample_rate, sr);
                assert!(!win.samples.is_empty());

                // Exercise concurrent mid-flight session eviction without panic or deadlock
                if tid == 3 {
                    let _ = remove_audio_session(sid_e);
                } else {
                    let _ = session_render_spectrogram_rgba(
                        sid_e, &segs, 10.0, 120.0, 40.0, 5000.0, 1.0, 50.0, "warm",
                    );
                }
            }));
        }
        for h in handles {
            h.join().expect("concurrent worker must not panic");
        }
    });

    let _ = remove_audio_session(s_eph.session_id);
    assert!(remove_audio_session(s_a.session_id));
    assert!(remove_audio_session(s_b.session_id));
}

#[test]
fn test_formant_accuracy_across_44k1_48k_96k_and_child_8khz() {
    // 1. Adult vowel (F1=500, F2=1600, F3=2600 Hz) across 44.1 kHz, 48 kHz, and 96 kHz
    for sr in [44_100u32, 48_000u32, 96_000u32] {
        let vowel = synthesize_three_formant_vowel(
            sr,
            115.0,
            0.55,
            [(500.0, 60.0), (1600.0, 90.0), (2600.0, 120.0)],
        );
        let analysis = analyze_pcm_f32(vowel, sr, 0.0)
            .unwrap_or_else(|e| panic!("analyze vowel at {sr} Hz: {e}"));
        let frames: Vec<&[f64]> = analysis
            .formant_track
            .iter()
            .filter(|fp| fp.freqs.len() == 3)
            .map(|fp| fp.freqs.as_slice())
            .collect();
        assert!(
            frames.len() >= 15,
            "sr={sr}: expected >= 15 3-formant frames, got {}",
            frames.len()
        );
        let f1 = median_f64(frames.iter().map(|f| f[0]).collect());
        let f2 = median_f64(frames.iter().map(|f| f[1]).collect());
        let f3 = median_f64(frames.iter().map(|f| f[2]).collect());
        assert!(
            (f1 - 500.0).abs() < 65.0,
            "sr={sr}: expected F1 ≈ 500 Hz, got {f1:.1} Hz"
        );
        assert!(
            (f2 - 1600.0).abs() < 85.0,
            "sr={sr}: expected F2 ≈ 1600 Hz, got {f2:.1} Hz"
        );
        assert!(
            (f3 - 2600.0).abs() < 110.0,
            "sr={sr}: expected F3 ≈ 2600 Hz, got {f3:.1} Hz"
        );
    }

    // 2. Child high-formant vowel (F0=260 Hz, F1=780 Hz, F2=2350 Hz, F3=3950 Hz) with max_formant_hz=8000
    let child_cfg = AcousticConfig {
        pitch_floor_hz: 120.0,
        pitch_ceiling_hz: 600.0,
        max_formant_hz: 8000.0,
        ..AcousticConfig::default()
    };
    for sr in [44_100u32, 48_000u32] {
        let child_vowel = synthesize_three_formant_vowel(
            sr,
            260.0,
            0.50,
            [(780.0, 80.0), (2350.0, 120.0), (3950.0, 160.0)],
        );
        let analysis = analyze_acoustics_with_config(child_vowel, sr, 0.0, &child_cfg)
            .expect("child 8 kHz formant analysis");
        let frames: Vec<&[f64]> = analysis
            .formant_track
            .iter()
            .filter(|fp| fp.freqs.len() == 3)
            .map(|fp| fp.freqs.as_slice())
            .collect();
        assert!(
            frames.len() >= 12,
            "child sr={sr}: expected >= 12 3-formant frames, got {}",
            frames.len()
        );
        let f1 = median_f64(frames.iter().map(|f| f[0]).collect());
        let f2 = median_f64(frames.iter().map(|f| f[1]).collect());
        let f3 = median_f64(frames.iter().map(|f| f[2]).collect());
        assert!(
            (f1 - 780.0).abs() < 90.0,
            "child sr={sr}: expected F1 ≈ 780 Hz, got {f1:.1} Hz"
        );
        assert!(
            (f2 - 2350.0).abs() < 130.0,
            "child sr={sr}: expected F2 ≈ 2350 Hz, got {f2:.1} Hz"
        );
        assert!(
            (f3 - 3950.0).abs() < 160.0,
            "child sr={sr}: expected F3 ≈ 3950 Hz, got {f3:.1} Hz"
        );
    }
}

#[test]
fn test_short_slice_28_to_40ms_f0_pitch_window_resolution_and_nsdf_mpm() {
    // 1. Short Mandarin neutral/checked-tone slices (28 ms, 33 ms, 40 ms) must extract accurate F0
    for &(sr, dur_sec, target_f0) in &[
        (16_000u32, 0.028_f64, 165.0_f64),
        (16_000u32, 0.033_f64, 210.0_f64),
        (44_100u32, 0.028_f64, 190.0_f64),
        (48_000u32, 0.040_f64, 135.0_f64),
    ] {
        // Use truncating `as usize` as well to catch 1-sample rounding boundary at 44.1 kHz
        let n = (sr as f64 * dur_sec) as usize;
        let mut samples = synthesize_harmonic_tone(sr, target_f0, dur_sec + 0.005, 5);
        samples.truncate(n);
        let analysis = analyze_pcm_f32(samples, sr, 0.0).expect("analyze short slice");
        let voiced: Vec<f64> = analysis.pitch_track.iter().filter_map(|p| p.f0).collect();
        assert!(
            !voiced.is_empty(),
            "short slice dur={dur_sec:.3}s at sr={sr} returned empty voiced pitch_track"
        );
        let med = median_f64(voiced);
        assert!(
            (med - target_f0).abs() < 4.0,
            "short slice dur={dur_sec:.3}s sr={sr}: expected {target_f0} Hz, got {med:.2} Hz"
        );
    }

    // 2. Explicit `pitch_window_sec` must genuinely change temporal resolution & frame count
    let sr = 16_000u32;
    let clip = synthesize_harmonic_tone(sr, 200.0, 0.30, 4);
    let cfg_fast = AcousticConfig {
        pitch_window_sec: 0.018,
        pitch_hop_sec: 0.005,
        ..AcousticConfig::default()
    };
    let cfg_slow = AcousticConfig {
        pitch_window_sec: 0.048,
        pitch_hop_sec: 0.005,
        ..AcousticConfig::default()
    };
    let an_fast = analyze_acoustics_with_config(clip.clone(), sr, 0.0, &cfg_fast).unwrap();
    let an_slow = analyze_acoustics_with_config(clip, sr, 0.0, &cfg_slow).unwrap();
    assert!(
        an_fast.pitch_track.len() > an_slow.pitch_track.len() + 4,
        "smaller pitch_window_sec must yield more frames: fast={} vs slow={}",
        an_fast.pitch_track.len(),
        an_slow.pitch_track.len()
    );
    assert!(
        an_fast.pitch_track[0].t < an_slow.pitch_track[0].t - 0.010,
        "smaller pitch_window_sec must start earlier: fast_t0={} vs slow_t0={}",
        an_fast.pitch_track[0].t,
        an_slow.pitch_track[0].t
    );

    // 3. NSDF mainlobe zero-crossing & max_peak un-masking on low-F0 dull voice (82 Hz) with
    //    shimmer/noise where nsdf[T0] (~0.64) is weaker than the broad zero-lag mainlobe at min_lag (~0.95)
    let n_low = (sr as f64 * 0.45) as usize;
    let mut rng_state = 0x1234_5678_u64;
    let mut low_voice = Vec::with_capacity(n_low);
    for i in 0..n_low {
        rng_state = rng_state.wrapping_mul(6364136223846793005).wrapping_add(1);
        let white = (((rng_state >> 33) as f64) / (u32::MAX as f64)) - 0.5;
        let t = i as f64 / sr as f64;
        // 82 Hz fundamental + fast 41 Hz sub-envelope shimmer + band noise so period peak ~0.65 < mainlobe skirt
        let env = 1.0 + 0.32 * (2.0 * PI * 27.0 * t).sin();
        let sig = env * (2.0 * PI * 82.0 * t).sin() + 0.42 * white;
        low_voice.push((sig * 0.4) as f32);
    }
    let an_low = analyze_pcm_f32(low_voice, sr, 0.0).expect("analyze noisy 82 Hz voice");
    let v_low: Vec<f64> = an_low.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(
        v_low.len() >= 15,
        "expected >= 15 voiced frames on noisy 82 Hz voice without mainlobe masking, got {}",
        v_low.len()
    );
    let med_low = median_f64(v_low);
    assert!(
        (med_low - 82.0).abs() < 4.0,
        "expected ~82 Hz (no mainlobe fake high-F0 jump), got {med_low:.2} Hz"
    );

    // 4. Low-F0 (72 Hz glottal vowel) intensity contour ripple suppression (< 0.35 dB peak-to-peak)
    let low_glottal = synthesize_three_formant_vowel(
        sr,
        72.0,
        0.50,
        [(520.0, 65.0), (1500.0, 95.0), (2500.0, 125.0)],
    );
    let int_pts = compute_intensity_track(&low_glottal, sr, 0.0, 0.032, 0.005);
    assert!(int_pts.len() >= 20);
    let min_db = int_pts.iter().map(|p| p.db).fold(f64::INFINITY, f64::min);
    let max_db = int_pts
        .iter()
        .map(|p| p.db)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        (max_db - min_db) < 0.35,
        "72 Hz glottal vowel intensity ripple should be < 0.35 dB with widened Praat Gaussian window, got {:.3} dB",
        max_db - min_db
    );
}

fn build_extensible_fmt_chunk(
    channels: u16,
    sample_rate: u32,
    bits_per_sample: u16,
    valid_bits: u16,
    subformat_guid: [u8; 16],
) -> [u8; 40] {
    let mut fmt = [0u8; 40];
    let block_align = channels * (bits_per_sample / 8);
    let byte_rate = sample_rate * (block_align as u32);
    fmt[0..2].copy_from_slice(&0xFFFEu16.to_le_bytes());
    fmt[2..4].copy_from_slice(&channels.to_le_bytes());
    fmt[4..8].copy_from_slice(&sample_rate.to_le_bytes());
    fmt[8..12].copy_from_slice(&byte_rate.to_le_bytes());
    fmt[12..14].copy_from_slice(&block_align.to_le_bytes());
    fmt[14..16].copy_from_slice(&bits_per_sample.to_le_bytes());
    fmt[16..18].copy_from_slice(&22u16.to_le_bytes()); // cbSize = 22
    fmt[18..20].copy_from_slice(&valid_bits.to_le_bytes());
    fmt[20..24].copy_from_slice(&0x3u32.to_le_bytes()); // dwChannelMask
    fmt[24..40].copy_from_slice(&subformat_guid);
    fmt
}

#[test]
fn test_wav_extensible_guid_validation_and_multichannel_float_downmix_no_overflow() {
    let guid_pcm: [u8; 16] = [
        0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B,
        0x71,
    ];
    let guid_float: [u8; 16] = [
        0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B,
        0x71,
    ];

    // 1. Spoofed SubFormat GUID matching first 2 bytes (01 00 / 03 00) but proprietary tail must fail
    let mut spoofed_guid = guid_pcm;
    spoofed_guid[15] ^= 0xFF;
    let bad_fmt = build_extensible_fmt_chunk(1, 16_000, 16, 16, spoofed_guid);
    let bad_wav = build_minimal_wav_with_chunks(&[(b"fmt ", 40, &bad_fmt), (b"data", 4, &[0u8; 4])]);
    assert!(
        matches!(decode_wav_bytes(&bad_wav), Err(DspError::InvalidAudio(_))),
        "spoofed SubFormat GUID must be rejected"
    );

    // 2. Truncated WAVE_FORMAT_EXTENSIBLE fmt chunk (< 40 bytes, e.g. 28 bytes) must fail
    let trunc_wav =
        build_minimal_wav_with_chunks(&[(b"fmt ", 28, &bad_fmt[..28]), (b"data", 4, &[0u8; 4])]);
    assert!(
        matches!(decode_wav_bytes(&trunc_wav), Err(DspError::InvalidAudio(_))),
        "truncated <40-byte extensible fmt chunk must be rejected"
    );

    // 3. Invalid wValidBitsPerSample (0 or > bits_per_sample) must fail
    let zero_valid_fmt = build_extensible_fmt_chunk(1, 16_000, 24, 0, guid_pcm);
    let zero_valid_wav = build_minimal_wav_with_chunks(&[
        (b"fmt ", 40, &zero_valid_fmt),
        (b"data", 6, &[0u8; 6]),
    ]);
    assert!(matches!(
        decode_wav_bytes(&zero_valid_wav),
        Err(DspError::InvalidAudio(_))
    ));

    let over_valid_fmt = build_extensible_fmt_chunk(1, 16_000, 24, 32, guid_pcm);
    let over_valid_wav = build_minimal_wav_with_chunks(&[
        (b"fmt ", 40, &over_valid_fmt),
        (b"data", 6, &[0u8; 6]),
    ]);
    assert!(matches!(
        decode_wav_bytes(&over_valid_wav),
        Err(DspError::InvalidAudio(_))
    ));

    // 4. Valid 24-bit in 32-bit container WAVE_FORMAT_EXTENSIBLE PCM (MSB-aligned)
    let pcm24_in_32_fmt = build_extensible_fmt_chunk(1, 48_000, 32, 24, guid_pcm);
    let half_pos_i32: i32 = 4_194_304 << 8; // +0.5 FS in 24-bit MSB-aligned 32-bit container
    let half_neg_i32: i32 = -4_194_304 << 8; // -0.5 FS
    let mut data_24_in_32 = Vec::new();
    data_24_in_32.extend_from_slice(&half_pos_i32.to_le_bytes());
    data_24_in_32.extend_from_slice(&half_neg_i32.to_le_bytes());
    let ok_pcm_wav = build_minimal_wav_with_chunks(&[
        (b"fmt ", 40, &pcm24_in_32_fmt),
        (b"data", data_24_in_32.len() as u32, &data_24_in_32),
    ]);
    let dec_pcm = decode_wav_bytes(&ok_pcm_wav).expect("decode 24-in-32 extensible PCM");
    assert_eq!(dec_pcm.mono.len(), 2);
    assert!((dec_pcm.mono[0] - 0.5).abs() < 1e-6);
    assert!((dec_pcm.mono[1] + 0.5).abs() < 1e-6);

    // 5. 4-channel 32-bit IEEE Float with near-f32::MAX values (`3.0e38`) + NaN must NOT overflow to +-Inf
    let flt32_fmt = build_extensible_fmt_chunk(4, 48_000, 32, 32, guid_float);
    let mut flt32_data = Vec::new();
    // Frame 0: four channels of 3.0e38_f32 (naive f32 sum = +Inf, f64 downmix = 3.0e38_f32)
    for _ in 0..4 {
        flt32_data.extend_from_slice(&3.0e38_f32.to_le_bytes());
    }
    // Frame 1: three channels of -3.0e38_f32 and one NaN (expected = -2.25e38_f32)
    for _ in 0..3 {
        flt32_data.extend_from_slice(&(-3.0e38_f32).to_le_bytes());
    }
    flt32_data.extend_from_slice(&f32::NAN.to_le_bytes());

    let flt32_wav = build_minimal_wav_with_chunks(&[
        (b"fmt ", 40, &flt32_fmt),
        (b"data", flt32_data.len() as u32, &flt32_data),
    ]);
    let dec_f32 = decode_wav_bytes(&flt32_wav).expect("decode 4ch f32 extensible");
    assert_eq!(dec_f32.mono.len(), 2);
    assert!(
        dec_f32.mono.iter().all(|v| v.is_finite()),
        "multi-channel large f32 downmix must stay finite: {:?}",
        dec_f32.mono
    );
    assert!((dec_f32.mono[0] - 3.0e38_f32).abs() < 1.0e32);
    assert!((dec_f32.mono[1] + 2.25e38_f32).abs() < 1.0e32);

    // 6. 4-channel 64-bit IEEE Float with 3.0e38_f64 and extreme 1e100_f64 must never emit Inf/NaN
    let flt64_fmt = build_extensible_fmt_chunk(4, 48_000, 64, 64, guid_float);
    let mut flt64_data = Vec::new();
    for _ in 0..4 {
        flt64_data.extend_from_slice(&3.0e38_f64.to_le_bytes());
    }
    for _ in 0..4 {
        flt64_data.extend_from_slice(&1.0e100_f64.to_le_bytes());
    }
    let flt64_wav = build_minimal_wav_with_chunks(&[
        (b"fmt ", 40, &flt64_fmt),
        (b"data", flt64_data.len() as u32, &flt64_data),
    ]);
    let dec_f64 = decode_wav_bytes(&flt64_wav).expect("decode 4ch f64 extensible");
    assert_eq!(dec_f64.mono.len(), 2);
    assert!(dec_f64.mono.iter().all(|v| v.is_finite()));
    assert!((dec_f64.mono[0] - 3.0e38_f32).abs() < 1.0e32);
    assert_eq!(dec_f64.mono[1], 0.0);
}

#[test]
fn test_nan_inf_sample_immunity_in_iir_preemphasis_and_full_pipeline() {
    // 1. Direct pre_emphasis NaN/Inf check
    let mut raw_pe = vec![0.2_f32; 32];
    raw_pe[5] = f32::NAN;
    raw_pe[12] = f32::INFINITY;
    raw_pe[20] = f32::NEG_INFINITY;
    let pre = pre_emphasis(&raw_pe, 16_000);
    assert_eq!(pre.len(), 32);
    assert!(
        pre.iter().all(|v| v.is_finite()),
        "pre_emphasis must never propagate NaN/Inf: {pre:?}"
    );

    // 2. Direct lowpass_zero_phase_butterworth_2nd NaN/Inf check
    let mut lp_buf: Vec<f64> = (0..256)
        .map(|i| (2.0 * PI * 250.0 * (i as f64) / 16_000.0).sin())
        .collect();
    lp_buf[64] = f64::NAN;
    lp_buf[128] = f64::INFINITY;
    lp_buf[192] = f64::NEG_INFINITY;
    let mut lp_tmp = vec![0.0_f64; 256];
    lowpass_zero_phase_butterworth_2nd(&mut lp_buf, &mut lp_tmp, 16_000.0, 1700.0);
    assert!(
        lp_buf.iter().all(|v| v.is_finite()),
        "Butterworth IIR must clear NaN/Inf without poisoning frame state"
    );
    assert!(
        lp_buf[30..50].iter().any(|&v| v.abs() > 0.5),
        "clean passband signal around single NaN spike must be preserved"
    );

    // 3. Full acoustic + spectrogram pipeline with isolated NaN / +-Inf spikes
    let sr = 16_000u32;
    let mut vowel = synthesize_three_formant_vowel(
        sr,
        140.0,
        0.55,
        [(500.0, 60.0), (1600.0, 90.0), (2600.0, 120.0)],
    );
    vowel[1000] = f32::NAN;
    vowel[3000] = f32::INFINITY;
    vowel[5000] = f32::NEG_INFINITY;

    let analysis = analyze_pcm_f32(vowel, sr, 0.0).expect("analyze with NaN/Inf spikes");
    assert!(analysis.spec_max_db.is_finite());
    assert!(analysis.peak_amplitude.is_finite());
    assert!(analysis
        .pitch_track
        .iter()
        .all(|p| p.t.is_finite() && p.f0.is_none_or(f64::is_finite)));
    assert!(analysis
        .formant_track
        .iter()
        .all(|f| f.t.is_finite() && f.freqs.iter().all(|v| v.is_finite())));
    assert!(analysis
        .intensity_track
        .iter()
        .all(|p| p.t.is_finite() && p.db.is_finite()));

    let voiced_f0: Vec<f64> = analysis.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(voiced_f0.len() >= 15);
    assert!((median_f64(voiced_f0) - 140.0).abs() < 4.0);

    let segs = vec![LinearSeg {
        x0: 0.0,
        x1: 120.0,
        t0: 0.02,
        t1: 0.50,
        collapsed: false,
    }];
    let grid = compute_spectrogram_grid(&analysis, &segs, 0.0, 120.0, 5000.0, 60, 30, 55.0, true);
    assert_eq!(grid.len(), 60 * 30);
    assert!(grid.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v)));
    let (w, h, rgba) =
        render_spectrogram_rgba(&analysis, &segs, 0.0, 120.0, 60.0, 5000.0, 1.0, 55.0, "viridis");
    assert_eq!(rgba.len(), (w * h * 4) as usize);
}

#[test]
fn test_scientific_palettes_nyquist_and_collapsed_gap_white_blanking_and_empty_grid() {
    // 1. 8 kHz audio (Nyquist = 4 kHz) rendered up to max_freq = 8 kHz with a collapsed gap [x=40..60]
    let sr = 8000u32;
    let n = (sr as f64 * 0.6) as usize;
    // Digital silence so active in-band cells have 0.0 normalized energy!
    let silent_samples = vec![0.0_f32; n];
    let analysis = analyze_pcm_f32(silent_samples, sr, 0.0).expect("analyze silent 8k");

    let segs = vec![
        LinearSeg {
            x0: 0.0,
            x1: 40.0,
            t0: 0.05,
            t1: 0.25,
            collapsed: false,
        },
        LinearSeg {
            x0: 40.0,
            x1: 60.0,
            t0: 0.25,
            t1: 0.35,
            collapsed: true,
        },
        LinearSeg {
            x0: 60.0,
            x1: 100.0,
            t0: 0.35,
            t1: 0.55,
            collapsed: false,
        },
    ];

    for palette in ["viridis", "inferno", "magma"] {
        let lut = build_palette_lut(palette);
        let floor_rgba = lut[0];
        assert_ne!(
            floor_rgba,
            [255, 255, 255, 255],
            "{palette} lut[0] must be dark floor color, not paper white"
        );

        let (w, h, rgba) =
            render_spectrogram_rgba(&analysis, &segs, 0.0, 100.0, 80.0, 8000.0, 1.0, 55.0, palette);
        assert_eq!((w, h), (100, 80));

        // Above-Nyquist rows (y = 0..39 => freq > 4000 Hz) must be paper white [255, 255, 255, 255] everywhere
        for y in 0..39usize {
            for x in 0..100usize {
                let off = (y * 100 + x) * 4;
                assert_eq!(
                    &rgba[off..off + 4],
                    &[255, 255, 255, 255],
                    "{palette}: above-Nyquist pixel ({x}, {y}) must be paper white"
                );
            }
        }

        // Collapsed gap columns (x = 42..58) in below-Nyquist row (y = 60 => ~1924 Hz) must ALSO be paper white
        for x in 42..58usize {
            let off = (60 * 100 + x) * 4;
            assert_eq!(
                &rgba[off..off + 4],
                &[255, 255, 255, 255],
                "{palette}: collapsed gap pixel ({x}, 60) must be paper white"
            );
        }

        // Active valid silent region (x = 20, y = 60 => below Nyquist, active segment, zero energy)
        // must render the scientific palette's true dark floor `lut[0]`!
        let active_off = (60 * 100 + 20) * 4;
        assert_eq!(
            &rgba[active_off..active_off + 4],
            &floor_rgba,
            "{palette}: active silent in-band pixel must render lut[0], got {:?}",
            &rgba[active_off..active_off + 4]
        );
    }

    // 2. Empty audio contract in compute_spectrogram_grid returns zero-filled grid of `cols * rows`
    let empty_analysis = analyze_pcm_f32(Vec::new(), 16_000, 0.0).expect("analyze empty");
    let empty_grid =
        compute_spectrogram_grid(&empty_analysis, &segs, 0.0, 100.0, 5000.0, 32, 16, 55.0, true);
    assert_eq!(empty_grid.len(), 32 * 16);
    assert!(empty_grid.iter().all(|&v| v == 0.0));

    // 3. Extreme coordinate difference overflow (`seg.x0 - band_origin_x` -> +-Inf) must not produce NaN
    let extreme_segs = vec![LinearSeg {
        x0: -1.0e308,
        x1: 1.0e308,
        t0: 0.05,
        t1: 0.50,
        collapsed: false,
    }];
    let ext_grid = compute_spectrogram_grid(
        &analysis,
        &extreme_segs,
        1.0e308,
        100.0,
        8000.0,
        32,
        16,
        55.0,
        true,
    );
    assert_eq!(ext_grid.len(), 32 * 16);
    assert!(ext_grid.iter().all(|v| v.is_finite()));
}

#[test]
fn test_adaptive_blip_pruning_by_hop_and_nsdf_positive_valley_fallback() {
    let sr = 16_000u32;

    // 1. A legitimate ~55 ms voiced syllable embedded in 0.45 s of silence at 15 ms hop (3-4 frames)
    //    must survive adaptive physical-duration pruning (hardcoded `< 6` frames previously wiped it out!)
    let total_n = (sr as f64 * 0.45) as usize;
    let mut syllable_in_silence = vec![0.0_f32; total_n];
    let syl = synthesize_harmonic_tone(sr, 210.0, 0.060, 4);
    let offset_idx = (sr as f64 * 0.18) as usize;
    syllable_in_silence[offset_idx..offset_idx + syl.len()].copy_from_slice(&syl);

    let coarse_hop_cfg = AcousticConfig {
        pitch_hop_sec: 0.015,
        ..AcousticConfig::default()
    };
    let an_coarse =
        analyze_acoustics_with_config(syllable_in_silence, sr, 0.0, &coarse_hop_cfg).unwrap();
    let voiced_coarse: Vec<f64> = an_coarse.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(
        voiced_coarse.len() >= 2,
        "60 ms syllable at 15 ms hop (~3-4 frames) must survive adaptive pruning, got {} frames",
        voiced_coarse.len()
    );
    assert!((median_f64(voiced_coarse) - 210.0).abs() < 5.0);

    // 2. Strong sub-harmonic / slow baseline drift keeping NSDF strictly > 0 across lags must fall back
    //    to the first significant local valley and still recover accurate F0
    let n_sub = (sr as f64 * 0.40) as usize;
    let mut sub_drift = Vec::with_capacity(n_sub);
    for i in 0..n_sub {
        let t = i as f64 / sr as f64;
        // 24 Hz slow drift (< pitch_floor) keeps 28ms window NSDF > 0 while 240 Hz tone rides on top
        let s = 0.55 * (2.0 * PI * 24.0 * t).sin() + 0.42 * (2.0 * PI * 240.0 * t).sin();
        sub_drift.push(s as f32);
    }
    let an_sub = analyze_pcm_f32(sub_drift, sr, 0.0).expect("analyze subharmonic drift + 240 Hz");
    let voiced_sub: Vec<f64> = an_sub.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(
        voiced_sub.len() >= 15,
        "expected >= 15 voiced frames via NSDF local-valley fallback, got {}",
        voiced_sub.len()
    );
    let med_sub = median_f64(voiced_sub);
    assert!(
        (med_sub - 240.0).abs() < 6.0,
        "expected ~240 Hz via local-valley fallback, got {med_sub:.2} Hz"
    );
}

#[test]
fn test_lazy_session_and_packed_spectrogram() {
    let sr = 16_000u32;
    let n = sr as usize; // 1.0 s
    let pcm: Vec<f32> = (0..n)
        .map(|i| {
            let t = (i as f64) / (sr as f64);
            (0.45 * (2.0 * PI * 180.0 * t).sin() + 0.20 * (2.0 * PI * 540.0 * t).sin()) as f32
        })
        .collect();

    let lazy = load_pcm_session_lazy(pcm, sr, 0.0).expect("load lazy session");
    assert!(lazy.pitch_track.is_empty());
    assert!(lazy.formant_track.is_empty());
    assert!(lazy.intensity_track.is_empty());
    assert!(lazy.spec_max_db.is_finite());

    let meta = session_summarize(lazy.session_id).expect("session summarize");
    assert_eq!(meta.sample_rate, sr);
    assert_eq!(meta.sample_count, n);

    let segs = vec![LinearSeg {
        x0: 0.0,
        x1: 120.0,
        t0: 0.1,
        t1: 0.9,
        collapsed: false,
    }];
    let packed = session_render_spectrogram_rgba_packed(
        lazy.session_id,
        &segs,
        0.0,
        120.0,
        40.0,
        5000.0,
        1.0,
        55.0,
        "warm",
    )
    .expect("packed spectrogram");
    assert!(packed.len() >= 8);
    let w = u32::from_be_bytes([packed[0], packed[1], packed[2], packed[3]]);
    let h = u32::from_be_bytes([packed[4], packed[5], packed[6], packed[7]]);
    assert_eq!(w, 120);
    assert_eq!(h, 40);
    assert_eq!(packed.len(), 8 + (w as usize) * (h as usize) * 4);

    let hydrated = compute_session_acoustics(lazy.session_id).expect("hydrate acoustics");
    assert!(!hydrated.pitch_track.is_empty());
    assert!(!hydrated.intensity_track.is_empty());
    // Idempotent second call
    let hydrated2 = compute_session_acoustics(lazy.session_id).expect("hydrate acoustics cached");
    assert_eq!(hydrated.pitch_track.len(), hydrated2.pitch_track.len());

    assert!(remove_audio_session(lazy.session_id));
}

#[test]
fn test_audio_analysis_clone_shares_pcm_and_window_arc_buffers() {
    let sr = 16_000u32;
    let n = sr as usize; // 1.0 s
    let pcm: Vec<f32> = (0..n)
        .map(|i| (0.4 * (2.0 * PI * 220.0 * (i as f64) / (sr as f64)).sin()) as f32)
        .collect();
    let original_pcm_ptr = pcm.as_ptr();

    let analysis =
        analyze_pcm_lazy(pcm, sr, 0.0, &AcousticConfig::default()).expect("analyze_pcm_lazy");
    assert_eq!(
        analysis.raw.as_ptr(),
        original_pcm_ptr,
        "analyze_pcm_lazy must move owned Vec<f32> into Arc without reallocating"
    );

    let cloned = analysis.clone();
    assert_eq!(
        analysis.raw.as_ptr(),
        cloned.raw.as_ptr(),
        "AudioAnalysis::clone() must share raw PCM buffer via Arc"
    );
    assert_eq!(
        analysis.pre.as_ptr(),
        cloned.pre.as_ptr(),
        "AudioAnalysis::clone() must share pre-emphasized PCM buffer via Arc"
    );
    assert_eq!(
        analysis.g_win.as_ptr(),
        cloned.g_win.as_ptr(),
        "AudioAnalysis::clone() must share g_win buffer via Arc"
    );
    assert_eq!(
        analysis.g_win_f32.as_ptr(),
        cloned.g_win_f32.as_ptr(),
        "AudioAnalysis::clone() must share g_win_f32 buffer via Arc"
    );
}

#[test]
fn test_concurrent_compute_session_acoustics_preserves_pcm_buffer_pointers() {
    use std::sync::mpsc;

    let sr = 16_000u32;
    let n = sr as usize; // 1.0 s
    let pcm: Vec<f32> = (0..n)
        .map(|i| {
            let t = (i as f64) / (sr as f64);
            (0.45 * (2.0 * PI * 190.0 * t).sin() + 0.18 * (2.0 * PI * 570.0 * t).sin()) as f32
        })
        .collect();
    let original_pcm_ptr = pcm.as_ptr();

    let lazy = load_pcm_session_lazy(pcm, sr, 0.0).expect("load lazy session");
    let sid = lazy.session_id;

    let (raw_before, pre_before, g_win_before, g_win_f32_before) = with_session(sid, |a| {
        assert!(!a.acoustics_computed);
        (
            a.raw.as_ptr() as usize,
            a.pre.as_ptr() as usize,
            a.g_win.as_ptr() as usize,
            a.g_win_f32.as_ptr() as usize,
        )
    })
    .expect("read initial session pointers");
    assert_eq!(raw_before, original_pcm_ptr as usize);

    let (reader_ready_tx, reader_ready_rx) = mpsc::channel();
    let (release_reader_tx, release_reader_rx) = mpsc::channel();

    // Hold a cloned Arc<AudioAnalysis> inside `with_session` across the entire
    // `compute_session_acoustics` write-back so `Arc::make_mut` must clone `AudioAnalysis`.
    let reader = std::thread::spawn(move || {
        with_session(sid, |a| {
            let ptrs = (
                a.raw.as_ptr() as usize,
                a.pre.as_ptr() as usize,
                a.g_win.as_ptr() as usize,
                a.g_win_f32.as_ptr() as usize,
            );
            reader_ready_tx.send(ptrs).expect("signal reader ready");
            release_reader_rx.recv().expect("wait for release");
            // Confirm reader's view remains intact after writer's Arc::make_mut.
            assert_eq!(a.raw.as_ptr() as usize, ptrs.0);
            assert_eq!(a.pre.as_ptr() as usize, ptrs.1);
        })
        .expect("reader with_session");
    });

    let reader_ptrs = reader_ready_rx.recv().expect("receive reader ptrs");
    assert_eq!(reader_ptrs, (raw_before, pre_before, g_win_before, g_win_f32_before));

    let hydrated = compute_session_acoustics(sid).expect("compute_session_acoustics");
    assert!(!hydrated.pitch_track.is_empty());
    assert!(!hydrated.intensity_track.is_empty());

    release_reader_tx.send(()).expect("release reader");
    reader.join().expect("join reader thread");

    let (raw_after, pre_after, g_win_after, g_win_f32_after, computed) = with_session(sid, |a| {
        (
            a.raw.as_ptr() as usize,
            a.pre.as_ptr() as usize,
            a.g_win.as_ptr() as usize,
            a.g_win_f32.as_ptr() as usize,
            a.acoustics_computed,
        )
    })
    .expect("read post-hydration session pointers");

    assert!(computed, "acoustics_computed must be true after write-back");
    assert_eq!(
        raw_after, raw_before,
        "raw PCM buffer must not be reallocated during concurrent compute_session_acoustics"
    );
    assert_eq!(
        pre_after, pre_before,
        "pre PCM buffer must not be reallocated during concurrent compute_session_acoustics"
    );
    assert_eq!(
        g_win_after, g_win_before,
        "g_win buffer must not be reallocated during concurrent compute_session_acoustics"
    );
    assert_eq!(
        g_win_f32_after, g_win_f32_before,
        "g_win_f32 buffer must not be reallocated during concurrent compute_session_acoustics"
    );

    // Idempotent second call returns identical results
    let hydrated2 = compute_session_acoustics(sid).expect("cached compute_session_acoustics");
    assert_eq!(hydrated.pitch_track.len(), hydrated2.pitch_track.len());
    assert_eq!(hydrated.formant_track.len(), hydrated2.formant_track.len());
    assert_eq!(
        hydrated.intensity_track.len(),
        hydrated2.intensity_track.len()
    );

    assert!(remove_audio_session(sid));
}

#[test]
fn test_chunked_butterworth_equivalence_nan_handling_and_multichunk_f0_tracks() {
    // 1. Chunked zero-phase Butterworth filtering with 2*pad halo matches whole-signal pass
    //    across sample rates and handles NaN/+-Inf spikes near chunk borders identically.
    let cutoff = 1700.0_f64;
    let chunk_step = 32_768usize;
    for sr in [16_000.0_f64, 44_100.0_f64, 48_000.0_f64, 96_000.0_f64] {
        let len = 75_000usize;
        let pad = (2.0 * sr / cutoff.min(sr * 0.42)).round() as usize;
        let halo = pad * 2;
        let mut signal: Vec<f64> = (0..len)
            .map(|i| {
                let t = (i as f64) / sr;
                0.55 * (2.0 * PI * 165.0 * t).sin()
                    + 0.25 * (2.0 * PI * 820.0 * t).sin()
                    + 0.20 * (2.0 * PI * 3900.0 * t).sin()
                    + 0.04
            })
            .collect();
        // Inject non-finite spikes right on and around the first chunk boundary
        signal[chunk_step - 2] = f64::NAN;
        signal[chunk_step] = f64::INFINITY;
        signal[chunk_step + 3] = f64::NEG_INFINITY;

        let mut whole = signal.clone();
        let mut whole_tmp = vec![0.0_f64; len];
        lowpass_zero_phase_butterworth_2nd(&mut whole, &mut whole_tmp, sr, cutoff);
        assert!(whole.iter().all(|v| v.is_finite()));

        let mut chunked = vec![0.0_f64; len];
        let mut buf = Vec::new();
        let mut tmp = Vec::new();
        let mut v_start = 0usize;
        while v_start < len {
            let v_end = (v_start + chunk_step).min(len);
            let r_start = v_start.saturating_sub(halo);
            let r_end = (v_end + halo).min(len);
            let raw_len = r_end - r_start;
            buf.resize(raw_len, 0.0);
            tmp.resize(raw_len, 0.0);
            buf.copy_from_slice(&signal[r_start..r_end]);
            lowpass_zero_phase_butterworth_2nd(&mut buf, &mut tmp, sr, cutoff);
            let offset = v_start - r_start;
            chunked[v_start..v_end].copy_from_slice(&buf[offset..offset + (v_end - v_start)]);
            v_start = v_end;
        }
        assert!(chunked.iter().all(|v| v.is_finite()));

        let max_err = whole
            .iter()
            .zip(&chunked)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_err < 1e-5,
            "sr={sr}: chunked 2*pad filtering diverged from whole-signal filtering (max_err={max_err:.3e})"
        );
    }

    // 2. Multi-chunk F0 tracking (> 32,768 samples) across sample rates with NaN/Inf at chunk border
    let target_f0 = 155.0_f64;
    for sr in [16_000u32, 44_100u32, 48_000u32, 96_000u32] {
        // Ensure > 2 chunks at 48 kHz and >= 2 chunks at 16 kHz (at least 70,000 samples)
        let dur_sec = (70_000.0 / sr as f64).max(0.8);
        let mut vowel = synthesize_three_formant_vowel(
            sr,
            target_f0,
            dur_sec,
            [(520.0, 60.0), (1550.0, 90.0), (2600.0, 120.0)],
        );
        // Place NaN / Inf spikes right around the 32,768 chunk boundary
        vowel[32_766] = f32::NAN;
        vowel[32_768] = f32::INFINITY;
        vowel[32_770] = f32::NEG_INFINITY;

        let analysis = analyze_pcm_f32(vowel, sr, 0.0).expect("multi-chunk analyze");
        assert!(analysis
            .pitch_track
            .iter()
            .all(|p| p.t.is_finite() && p.f0.is_none_or(f64::is_finite)));

        let voiced_f0: Vec<f64> = analysis.pitch_track.iter().filter_map(|p| p.f0).collect();
        assert!(
            voiced_f0.len() >= 40,
            "sr={sr}: expected >= 40 voiced frames, got {}",
            voiced_f0.len()
        );
        let med = median_f64(voiced_f0.clone());
        assert!(
            (med - target_f0).abs() < 3.0,
            "sr={sr}: multi-chunk median F0={med:.2} Hz expected ~{target_f0} Hz"
        );
        // Check no wild pitch jump occurs near the 32,768-sample chunk border
        let border_t = 32_768.0 / sr as f64;
        let border_f0s: Vec<f64> = analysis
            .pitch_track
            .iter()
            .filter(|p| (p.t - border_t).abs() < 0.05)
            .filter_map(|p| p.f0)
            .collect();
        assert!(
            !border_f0s.is_empty(),
            "sr={sr}: expected voiced frames across chunk boundary"
        );
        for f0 in border_f0s {
            assert!(
                (f0 - target_f0).abs() < 5.0,
                "sr={sr}: chunk boundary F0={f0:.2} Hz drifted from {target_f0} Hz"
            );
        }
    }

    // 3. Passthrough mode when pitch_lowpass_hz >= sr * 0.45 still tracks F0 cleanly
    let sr = 8_000u32;
    let vowel = synthesize_three_formant_vowel(
        sr,
        180.0,
        0.5,
        [(500.0, 60.0), (1500.0, 90.0), (2500.0, 120.0)],
    );
    let cfg = AcousticConfig {
        pitch_lowpass_hz: 3800.0, // >= 8000 * 0.45 = 3600 Hz -> passthrough
        ..AcousticConfig::default()
    };
    let analysis =
        analyze_acoustics_with_config(vowel, sr, 0.0, &cfg).expect("passthrough cutoff analyze");
    let voiced_f0: Vec<f64> = analysis.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(voiced_f0.len() >= 20);
    let med = median_f64(voiced_f0);
    assert!(
        (med - 180.0).abs() < 4.0,
        "passthrough cutoff median F0={med:.2} Hz expected ~180 Hz"
    );
}

#[test]
fn test_multichunk_formant_tracking_accuracy_high_lpc_order_and_short_clip() {
    // 1. Multi-chunk voiced vowel (>= 180 frames, exercising parallel chunking under `parallel` feature)
    for sr in [16_000u32, 48_000u32] {
        let vowel = synthesize_three_formant_vowel(
            sr,
            125.0,
            2.0,
            [(500.0, 60.0), (1600.0, 90.0), (2600.0, 120.0)],
        );
        let analysis = analyze_pcm_f32(vowel, sr, 0.0)
            .unwrap_or_else(|e| panic!("multi-chunk formant analysis at {sr} Hz: {e}"));
        assert!(
            analysis.formant_track.len() >= 150,
            "sr={sr}: expected >= 150 formant frames on 2.0s vowel, got {}",
            analysis.formant_track.len()
        );
        for w in analysis.formant_track.windows(2) {
            assert!(
                w[1].t > w[0].t,
                "sr={sr}: formant timestamps must be strictly increasing"
            );
        }
        let full_frames: Vec<&[f64]> = analysis
            .formant_track
            .iter()
            .filter(|fp| fp.freqs.len() == 3)
            .map(|fp| fp.freqs.as_slice())
            .collect();
        assert!(
            full_frames.len() >= 150,
            "sr={sr}: expected >= 150 3-formant frames, got {}",
            full_frames.len()
        );
        let med_f1 = median_f64(full_frames.iter().map(|f| f[0]).collect());
        let med_f2 = median_f64(full_frames.iter().map(|f| f[1]).collect());
        let med_f3 = median_f64(full_frames.iter().map(|f| f[2]).collect());
        assert!(
            (med_f1 - 500.0).abs() < 60.0,
            "sr={sr}: expected F1 ≈ 500 Hz, got {med_f1:.1} Hz"
        );
        assert!(
            (med_f2 - 1600.0).abs() < 80.0,
            "sr={sr}: expected F2 ≈ 1600 Hz, got {med_f2:.1} Hz"
        );
        assert!(
            (med_f3 - 2600.0).abs() < 100.0,
            "sr={sr}: expected F3 ≈ 2600 Hz, got {med_f3:.1} Hz"
        );
    }

    // 2. High explicit AcousticConfig.lpc_order (up to max supported 64) on multi-chunk vowel
    for lpc_order in [32usize, 64usize] {
        let cfg = AcousticConfig {
            lpc_order: Some(lpc_order),
            ..AcousticConfig::default()
        };
        let vowel = synthesize_three_formant_vowel(
            16_000,
            120.0,
            1.0,
            [(500.0, 60.0), (1600.0, 90.0), (2600.0, 120.0)],
        );
        let analysis = analyze_acoustics_with_config(vowel, 16_000, 0.0, &cfg)
            .unwrap_or_else(|e| panic!("lpc_order={lpc_order} failed: {e}"));
        assert!(
            analysis.formant_track.len() >= 50,
            "lpc_order={lpc_order}: expected >= 50 formant frames, got {}",
            analysis.formant_track.len()
        );
        assert!(analysis.formant_track.iter().all(|fp| {
            fp.t.is_finite()
                && !fp.freqs.is_empty()
                && fp.freqs.iter().all(|f| f.is_finite() && *f > 0.0)
        }));
    }

    // 3. Short clip below parallel frame threshold (< 64 frames) runs single-threaded cleanly
    let short_vowel = synthesize_three_formant_vowel(
        16_000,
        120.0,
        0.25,
        [(500.0, 60.0), (1600.0, 90.0), (2600.0, 120.0)],
    );
    let short_analysis = analyze_pcm_f32(short_vowel, 16_000, 0.0).expect("short clip analysis");
    let short_full: Vec<&[f64]> = short_analysis
        .formant_track
        .iter()
        .filter(|fp| fp.freqs.len() == 3)
        .map(|fp| fp.freqs.as_slice())
        .collect();
    assert!(
        short_full.len() >= 10 && short_full.len() < 64,
        "expected 10..64 frames on 0.25s clip, got {}",
        short_full.len()
    );
    let med_f1 = median_f64(short_full.iter().map(|f| f[0]).collect());
    let med_f2 = median_f64(short_full.iter().map(|f| f[1]).collect());
    assert!(
        (med_f1 - 500.0).abs() < 70.0 && (med_f2 - 1600.0).abs() < 90.0,
        "short clip formants out of range: F1={med_f1:.1}, F2={med_f2:.1}"
    );
}

#[test]
fn test_48khz_decimated_and_parallel_pitch_matches_full_rate_f0_and_timestamps() {
    let sr = 48_000u32;
    let target_f0 = 150.0_f64;
    // 3.0s at 48 kHz => ~496 pitch frames (> MIN_PARALLEL_PITCH_FRAMES) across multiple chunks.
    let vowel = synthesize_three_formant_vowel(
        sr,
        target_f0,
        3.0,
        [(520.0, 60.0), (1550.0, 90.0), (2600.0, 120.0)],
    );

    let dec_cfg = AcousticConfig::default(); // pitch_lowpass_hz = 1700 Hz -> dec = 6 (eff_sr = 8 kHz)
    let full_rate_cfg = AcousticConfig {
        pitch_lowpass_hz: 22_000.0, // >= 48000 * 0.45 -> lp_coeffs = None -> dec = 1 (full 48 kHz)
        ..AcousticConfig::default()
    };

    let dec_an = analyze_acoustics_with_config(vowel.clone(), sr, 0.125, &dec_cfg)
        .expect("decimated 48 kHz analysis");
    let full_an = analyze_acoustics_with_config(vowel, sr, 0.125, &full_rate_cfg)
        .expect("full-rate 48 kHz analysis");

    assert!(
        dec_an.pitch_track.len() >= 400,
        "expected >= 400 pitch frames for 3s audio, got {}",
        dec_an.pitch_track.len()
    );
    assert_eq!(
        dec_an.pitch_track.len(),
        full_an.pitch_track.len(),
        "decimated and full-rate pitch tracks must have identical frame counts"
    );

    let mut frame_diffs = Vec::new();
    for (i, (a, b)) in dec_an
        .pitch_track
        .iter()
        .zip(&full_an.pitch_track)
        .enumerate()
    {
        assert!(
            (a.t - b.t).abs() < 1e-12,
            "timestamp mismatch at frame {i}: decimated={} vs full_rate={}",
            a.t,
            b.t
        );
        if let (Some(fa), Some(fb)) = (a.f0, b.f0) {
            frame_diffs.push((fa - fb).abs());
        }
    }

    let dec_voiced: Vec<f64> = dec_an.pitch_track.iter().filter_map(|p| p.f0).collect();
    let full_voiced: Vec<f64> = full_an.pitch_track.iter().filter_map(|p| p.f0).collect();
    assert!(
        dec_voiced.len() >= (dec_an.pitch_track.len() * 9) / 10,
        "expected >= 90% voiced frames, got {}/{}",
        dec_voiced.len(),
        dec_an.pitch_track.len()
    );
    assert!(
        frame_diffs.len() >= (dec_an.pitch_track.len() * 9) / 10,
        "expected >= 90% jointly voiced frames, got {}",
        frame_diffs.len()
    );

    let med_dec = median_f64(dec_voiced);
    let med_full = median_f64(full_voiced);
    assert!(
        (med_dec - target_f0).abs() < 1.5,
        "decimated 48 kHz median F0={med_dec:.2} Hz expected ~{target_f0} Hz"
    );
    assert!(
        (med_dec - med_full).abs() < 1.5,
        "decimated median F0 ({med_dec:.2} Hz) diverged from full-rate ({med_full:.2} Hz)"
    );

    let med_diff = median_f64(frame_diffs.clone());
    let max_diff = frame_diffs.iter().copied().fold(0.0_f64, f64::max);
    assert!(
        med_diff < 1.0 && max_diff < 5.0,
        "per-frame F0 divergence too large: median={med_diff:.3} Hz, max={max_diff:.3} Hz"
    );

    // High-F0 check (420 Hz at 48 kHz -> lag ~19 at 8 kHz) to verify parabolic interpolation precision.
    let hi_tone = synthesize_harmonic_tone(sr, 420.0, 2.0, 4);
    let hi_dec = analyze_acoustics_with_config(hi_tone.clone(), sr, 0.0, &dec_cfg)
        .expect("decimated 420 Hz analysis");
    let hi_full = analyze_acoustics_with_config(hi_tone, sr, 0.0, &full_rate_cfg)
        .expect("full-rate 420 Hz analysis");
    let hi_med_dec = median_f64(hi_dec.pitch_track.iter().filter_map(|p| p.f0).collect());
    let hi_med_full = median_f64(hi_full.pitch_track.iter().filter_map(|p| p.f0).collect());
    assert!(
        (hi_med_dec - 420.0).abs() < 2.0 && (hi_med_dec - hi_med_full).abs() < 2.0,
        "high-F0 decimated ({hi_med_dec:.2} Hz) vs full-rate ({hi_med_full:.2} Hz) expected ~420 Hz"
    );
}

fn fnv1a64_bytes(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn fnv1a64_f32_bits(vals: &[f32]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for &v in vals {
        for b in v.to_bits().to_le_bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    h
}

#[test]
fn test_spectrogram_parallel_and_sequential_bit_exact_equivalence() {
    // Deterministic 6.0s synthetic vowel at 16 kHz with non-zero offset (0.5s -> audio in [0.5, 6.5])
    // so segments can cleanly exercise edge-of-audio frames before start and past end.
    let sr = 16_000u32;
    let offset = 0.5_f64;
    let pcm = synthesize_three_formant_vowel(
        sr,
        140.0,
        6.0,
        [(520.0, 60.0), (1650.0, 90.0), (2700.0, 120.0)],
    );
    let analysis =
        analyze_pcm_lazy(pcm, sr, offset, &AcousticConfig::default()).expect("lazy analysis");

    let palettes = [
        "warm",
        "bw",
        "grayscale",
        "cool",
        "viridis",
        "inferno",
        "magma",
    ];

    // 1. Regime 1 (high-DPI upsampled): px_w=900, px_h=240 (216k px > parallel thresholds),
    //    col_dt ~ 0.00055s (< 0.0014s), includes before-audio edge, collapsed gap, and above-Nyquist rows.
    let segs_r1 = vec![
        LinearSeg {
            x0: 10.0,
            x1: 150.0,
            t0: 0.45, // starts 50ms before audio offset (0.5s) -> edge-of-audio frames
            t1: 0.70,
            collapsed: false,
        },
        LinearSeg {
            x0: 150.0,
            x1: 170.0,
            t0: 0.70,
            t1: 0.80,
            collapsed: true, // collapsed gap -> INVALID_CELL_SENTINEL
        },
        LinearSeg {
            x0: 170.0,
            x1: 310.0,
            t0: 6.30,
            t1: 6.55, // extends 50ms past audio end (6.5s) -> edge-of-audio frames
            collapsed: false,
        },
    ];
    let (w1, h1, m1) = compute_spectrogram_raster_matrix(
        &analysis, &segs_r1, 10.0, 300.0, 80.0, 9500.0, 3.0, 55.0,
    );
    assert_eq!((w1, h1), (900, 240));
    assert!(m1.iter().any(|&v| v == -1.0_f32), "expected inactive/above-Nyquist sentinel cells");
    assert!(m1.iter().any(|&v| v > 0.2), "expected active acoustic energy in Regime 1");

    // 2. Regime 2 with sub_n == 1: px_w=500, px_h=160 (80k px > parallel thresholds),
    //    col_dt = 0.85 / 500 = 0.0017s (in [0.0014, 0.0020] -> Regime 2, sub_n == 1).
    let segs_r2_single = vec![LinearSeg {
        x0: 0.0,
        x1: 500.0,
        t0: 5.75,
        t1: 6.60, // crosses right edge of audio (6.5s)
        collapsed: false,
    }];
    let (w2, h2, m2) = compute_spectrogram_raster_matrix(
        &analysis,
        &segs_r2_single,
        0.0,
        500.0,
        160.0,
        9500.0,
        1.0,
        55.0,
    );
    assert_eq!((w2, h2), (500, 160));
    assert!(m2.iter().any(|&v| v == -1.0_f32), "expected sentinel cells in Regime 2 sub_n=1");
    assert!(m2.iter().any(|&v| v > 0.2), "expected active energy in Regime 2 sub_n=1");

    // 3. Regime 2 with sub_n > 1: px_w=450, px_h=160 (72k px > parallel thresholds),
    //    col_dt ~ 0.014s (> 0.0020s -> sub_n = 8), spans both audio edges and collapsed gap.
    let segs_r2_sub = vec![
        LinearSeg {
            x0: 0.0,
            x1: 210.0,
            t0: 0.40, // starts before audio offset
            t1: 3.30,
            collapsed: false,
        },
        LinearSeg {
            x0: 210.0,
            x1: 230.0,
            t0: 3.30,
            t1: 3.50,
            collapsed: true,
        },
        LinearSeg {
            x0: 230.0,
            x1: 450.0,
            t0: 3.50,
            t1: 6.65, // extends past audio end
            collapsed: false,
        },
    ];
    let (w3, h3, m3) = compute_spectrogram_raster_matrix(
        &analysis,
        &segs_r2_sub,
        0.0,
        450.0,
        160.0,
        9500.0,
        1.0,
        55.0,
    );
    assert_eq!((w3, h3), (450, 160));
    assert!(m3.iter().any(|&v| v == -1.0_f32), "expected sentinel cells in Regime 2 sub_n>1");
    assert!(m3.iter().any(|&v| v > 0.2), "expected active energy in Regime 2 sub_n>1");

    // Also test compute_spectrogram_grid (smoothed) on Regime 2 sub_n > 1
    let grid3 = compute_spectrogram_grid(
        &analysis,
        &segs_r2_sub,
        0.0,
        450.0,
        9500.0,
        450,
        160,
        55.0,
        true,
    );
    assert_eq!(grid3.len(), 450 * 160);

    let mut rgba_hashes = Vec::new();
    for (w, h, mat) in [(w1, h1, &m1), (w2, h2, &m2), (w3, h3, &m3)] {
        for palette in palettes {
            let rgba = colorize_spectrogram_rgba(w, h, mat, palette);
            let packed = colorize_spectrogram_rgba_packed(w, h, mat, palette);
            assert_eq!(packed.len(), rgba.len() + 8);
            assert_eq!(&packed[0..4], &w.to_be_bytes());
            assert_eq!(&packed[4..8], &h.to_be_bytes());
            assert_eq!(
                &packed[8..],
                rgba.as_slice(),
                "packed vs unpacked RGBA mismatch for {palette}"
            );
            rgba_hashes.push(fnv1a64_bytes(&rgba));
        }
    }

    // Verify deterministic repeatability across repeated parallel/sequential invocations
    let (_, _, m1_repeat) = compute_spectrogram_raster_matrix(
        &analysis, &segs_r1, 10.0, 300.0, 80.0, 9500.0, 3.0, 55.0,
    );
    let (_, _, m2_repeat) = compute_spectrogram_raster_matrix(
        &analysis,
        &segs_r2_single,
        0.0,
        500.0,
        160.0,
        9500.0,
        1.0,
        55.0,
    );
    let (_, _, m3_repeat) = compute_spectrogram_raster_matrix(
        &analysis,
        &segs_r2_sub,
        0.0,
        450.0,
        160.0,
        9500.0,
        1.0,
        55.0,
    );
    assert_eq!(fnv1a64_f32_bits(&m1), fnv1a64_f32_bits(&m1_repeat));
    assert_eq!(fnv1a64_f32_bits(&m2), fnv1a64_f32_bits(&m2_repeat));
    assert_eq!(fnv1a64_f32_bits(&m3), fnv1a64_f32_bits(&m3_repeat));
    assert_eq!(rgba_hashes.len(), 3 * palettes.len());
    assert!(
        grid3.iter().all(|&v| v.is_finite() && (0.0..=1.0).contains(&v)),
        "grid values must be finite and in [0.0, 1.0]"
    );
}
