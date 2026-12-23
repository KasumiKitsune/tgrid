use std::path::Path;
use std::sync::Once;
use tg_core::acoustic_split::{AcousticClass, AcousticSplitInput, SplitGranularity};
use tg_core::nn::{
    align_split_boundaries_hybrid, builtin_seg2_net, builtin_seg3_net, builtin_vad2_net,
    detect_speech_segments_vad_v2, extract_acoustic_snap_peaks, extract_features,
    extract_features_v2, prescan_global_energy_profile, register_builtin_seg2_weights,
    register_builtin_seg3_weights, register_builtin_vad1_weights, snap_boundary_to_acoustic_edge,
    try_active_seg_model, AcousticSnapKind, ActiveSegModel, GlobalEnergyProfile, MicroSegNet,
    TgnnError, VadNetV2, VadParams, FEATURE_DIM_V2, SEG_V3_ARCH_ID, TGNN_ARCH_SEG_V2,
    TGNN_ARCH_VAD_V2, TGNN_TOTAL_BYTES, TGNN_VERSION_V2, TGNN_VERSION_V3,
};

fn ensure_builtin_weights_registered() {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        let seg3_bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/nn/weights/tgrid-seg-3.0.tgnn"
        ))
        .expect("read tgrid-seg-3.0.tgnn");
        let seg2_bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/nn/weights/tgrid-seg-2.0.tgnn"
        ))
        .expect("read tgrid-seg-2.0.tgnn");
        let vad_bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/nn/weights/tgrid-vad-1.0.tgnn"
        ))
        .expect("read tgrid-vad-1.0.tgnn");
        register_builtin_seg3_weights(&seg3_bytes).expect("register builtin seg3 weights");
        register_builtin_seg2_weights(&seg2_bytes).expect("register builtin seg2 weights");
        register_builtin_vad1_weights(&vad_bytes).expect("register builtin vad1 weights");
    });
}

fn read_u16_le(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

fn read_u32_le(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn read_f32_slice(b: &[u8], off: usize, count: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let p = off + i * 4;
        out.push(f32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]]));
    }
    out
}

fn find_primary_tgnn_path() -> Option<std::path::PathBuf> {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    for rel in [
        "../../tools/microseg-train/artifacts/tgrid-acouseg-1.0.tgnn",
        "../../tools/microseg-train/artifacts/tgrid_microseg_v3_h96.tgnn",
        "../../tools/microseg-train/artifacts/tgrid_microseg_v3_h48.tgnn",
        "../../tools/microseg-train/artifacts/tgrid_microseg_v2_h96.tgnn",
        "../../tools/microseg-train/artifacts/tgrid_microseg_v2_h48.tgnn",
        "../../tools/microseg-train/artifacts/tgrid_microseg_v1.tgnn",
        "src/nn/weights/tgrid_microseg_v3_h96.tgnn",
        "src/nn/weights/tgrid_microseg_v2_h96.tgnn",
        "src/nn/weights/tgrid_microseg_v1.tgnn",
    ] {
        let p = manifest.join(rel);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

#[test]
fn test_tgnn_crc_and_header_validation() {
    let Some(tgnn_path) = find_primary_tgnn_path() else {
        // Before weights are trained, still verify basic parser rejections
        assert_eq!(MicroSegNet::from_bytes(&[]).unwrap_err(), TgnnError::InvalidLength { expected: 64, actual: 0 });
        assert_eq!(MicroSegNet::from_bytes(&[0u8; 64]).unwrap_err(), TgnnError::InvalidMagic);
        return;
    };

    let bytes = std::fs::read(&tgnn_path).expect("read primary .tgnn");
    let model = MicroSegNet::from_bytes(&bytes).expect("parse valid primary .tgnn");
    assert_eq!(model.header.version, 1);
    assert_eq!(model.header.num_layers, 18);
    assert!(model.header.hidden_dim == 96 || model.header.hidden_dim == 48);

    // Flip 1 bit in weight payload -> must fail CRC32
    let mut corrupted = bytes.clone();
    corrupted[10_000] ^= 0x01;
    assert!(matches!(
        MicroSegNet::from_bytes(&corrupted).unwrap_err(),
        TgnnError::ChecksumMismatch { .. }
    ));

    // Also validate h=48 lightweight artifact exact size (58,432 B) & forward pass if present
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    for rel48 in [
        "../../tools/microseg-train/artifacts/tgrid_microseg_v3_h48.tgnn",
        "../../tools/microseg-train/artifacts/tgrid_microseg_v2_h48.tgnn",
    ] {
        let p48 = manifest.join(rel48);
        if p48.exists() {
            let b48 = std::fs::read(&p48).expect("read h48 .tgnn");
            assert_eq!(b48.len(), TGNN_TOTAL_BYTES, "h=48 .tgnn must be exact 58,432 bytes");
            let m48 = MicroSegNet::from_bytes(&b48).expect("parse h48 .tgnn");
            assert_eq!(m48.header.hidden_dim, 48);
            assert_eq!(m48.header.num_layers, 18);
            assert_eq!(m48.header.weight_bytes, 49_536);
            let dummy = vec![0.0f32; 10 * 32];
            let out = m48.forward_features(&dummy, 10);
            assert_eq!(out.len(), 10 * 12);
            assert!(out.iter().all(|v| v.is_finite()));
        }
    }
}

#[test]
fn test_python_vs_rust_numerical_parity_golden() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let golden_path = manifest.join("tests/fixtures/nn_parity_golden.bin");
    let Some(tgnn_path) = find_primary_tgnn_path() else {
        eprintln!("Skipping golden parity test: .tgnn artifact not yet present");
        return;
    };
    assert!(
        golden_path.exists(),
        "Expected golden parity fixture at {}",
        golden_path.display()
    );

    let model_bytes = std::fs::read(&tgnn_path).expect("read .tgnn");
    let model = MicroSegNet::from_bytes(&model_bytes).expect("parse .tgnn");
    let g = std::fs::read(&golden_path).expect("read golden bin");

    assert_eq!(&g[0..4], b"TGGN");
    assert_eq!(read_u16_le(&g, 4), 1);
    let num_cases = read_u16_le(&g, 6) as usize;
    assert_eq!(num_cases, 3);

    let mut off = 8usize;
    for case_idx in 0..num_cases {
        let sr = read_u32_le(&g, off);
        let n_samples = read_u32_le(&g, off + 4) as usize;
        let n_frames = read_u32_le(&g, off + 8) as usize;
        let feat_dim = read_u16_le(&g, off + 12) as usize;
        let out_dim = read_u16_le(&g, off + 14) as usize;
        off += 16;
        assert_eq!(feat_dim, 32);
        assert_eq!(out_dim, 12);

        let pcm = read_f32_slice(&g, off, n_samples);
        off += n_samples * 4;
        let py_feats = read_f32_slice(&g, off, n_frames * feat_dim);
        off += n_frames * feat_dim * 4;
        let py_logits = read_f32_slice(&g, off, n_frames * out_dim);
        off += n_frames * out_dim * 4;

        // 1. Feature parity: Python vs Rust from raw PCM (including 44.1kHz & 8kHz resampler!)
        let rs_feats = extract_features(&pcm, sr);
        assert_eq!(
            rs_feats.num_frames, n_frames,
            "case {case_idx} frame count mismatch"
        );
        let mut max_feat_diff = 0.0f32;
        for (&a, &b) in rs_feats.data.iter().zip(py_feats.iter()) {
            max_feat_diff = max_feat_diff.max((a - b).abs());
        }
        assert!(
            max_feat_diff < 5e-5,
            "case {case_idx} (sr={sr}) feature max_abs_diff={max_feat_diff:.3e} >= 5e-5"
        );

        // 2. Logits parity given identical [T, 32] features: MUST be < 1e-5!
        let rs_logits_from_py_feat = model.forward_features(&py_feats, n_frames);
        let mut max_logit_diff = 0.0f32;
        for (&a, &b) in rs_logits_from_py_feat.iter().zip(py_logits.iter()) {
            max_logit_diff = max_logit_diff.max((a - b).abs());
        }
        assert!(
            max_logit_diff < 1e-5,
            "case {case_idx} (sr={sr}) logits max_abs_diff={max_logit_diff:.3e} >= 1e-5"
        );

        // 3. End-to-end PCM -> Logits parity: MUST be < 5e-4!
        let (_, rs_post) = model.forward_pcm(&pcm, sr);
        let mut max_e2e_diff = 0.0f32;
        for (&a, &b) in rs_post.logits.iter().zip(py_logits.iter()) {
            max_e2e_diff = max_e2e_diff.max((a - b).abs());
        }
        assert!(
            max_e2e_diff < 5e-4,
            "case {case_idx} (sr={sr}) e2e logits max_abs_diff={max_e2e_diff:.3e} >= 5e-4"
        );
        println!(
            "case {case_idx} (sr={sr}, T={n_frames}): feat_diff={max_feat_diff:.2e}, logit_diff={max_logit_diff:.2e}, e2e_diff={max_e2e_diff:.2e}"
        );
    }
    assert_eq!(off, g.len());
}

#[test]
fn test_hybrid_split_safety_invariants() {
    let Some(tgnn_path) = find_primary_tgnn_path() else {
        return;
    };
    let model = MicroSegNet::from_bytes(&std::fs::read(&tgnn_path).unwrap()).unwrap();

    // Deterministic stationary white noise -> MUST fallback to equal cuts
    let mut state = 0x1234_5678_9ABC_DEF0u64;
    let mut next_f32 = || -> f32 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let u = (state >> 11) as f64 / ((1u64 << 53) as f64);
        (2.0 * u - 1.0) as f32 * 0.25
    };
    let noise: Vec<f32> = (0..16_000).map(|_| next_f32()).collect();
    let out = align_split_boundaries_hybrid(
        &AcousticSplitInput {
            samples: &noise,
            sample_rate: 16_000,
            samples_origin_sec: 0.0,
            xmin: 0.0,
            xmax: 1.0,
            granularity: SplitGranularity::Syllable,
            duration_weights: &[1.0, 1.0, 1.0],
            acoustic_classes: &[
                AcousticClass::Syllable,
                AcousticClass::Syllable,
                AcousticClass::Syllable,
            ],
            f0_frames: None,
            pause_after_indices: &[],
            pinned_cuts: &[],
        },
        &model,
    );
    assert!(out.fallback_to_equal, "white noise must fallback to equal");
    assert_eq!(out.cuts.len(), 2);

    // ToneSplit must always fallback
    let out_tone = align_split_boundaries_hybrid(
        &AcousticSplitInput {
            samples: &noise,
            sample_rate: 16_000,
            samples_origin_sec: 0.0,
            xmin: 0.0,
            xmax: 1.0,
            granularity: SplitGranularity::ToneSplit,
            duration_weights: &[1.0, 1.0],
            acoustic_classes: &[AcousticClass::Syllable, AcousticClass::Other],
            f0_frames: None,
            pause_after_indices: &[],
            pinned_cuts: &[],
        },
        &model,
    );
    assert!(out_tone.fallback_to_equal);
}

#[test]
fn test_builtin_acouseg_singleton_and_snap_apis() {
    ensure_builtin_weights_registered();
    // 1. Built-in TGrid-Seg 3.0 default + TGrid-Seg 2.0 fallback singletons load cleanly
    let net3_a = builtin_seg3_net();
    let net3_b = builtin_seg3_net();
    assert!(std::ptr::eq(net3_a, net3_b), "builtin_seg3_net must be a singleton");
    assert_eq!(net3_a.header.version, TGNN_VERSION_V3);
    assert_eq!(net3_a.header.arch_id, SEG_V3_ARCH_ID);
    assert!(!net3_a.tag().is_empty());
    assert!(matches!(
        try_active_seg_model().expect("active seg model must be loaded"),
        ActiveSegModel::V3(_)
    ));

    let net_a = builtin_seg2_net();
    let net_b = builtin_seg2_net();
    assert!(std::ptr::eq(net_a, net_b), "builtin_seg2_net must be a singleton");
    assert_eq!(net_a.header.version, TGNN_VERSION_V2);
    assert_eq!(net_a.header.arch_id, TGNN_ARCH_SEG_V2);
    assert_eq!(net_a.header.num_layers, 32);
    assert_eq!(net_a.header.hidden_dim, 144);

    // 2. Pure silence: must NOT produce any snap peaks and must NOT snap
    let sr = 16_000u32;
    let silence = vec![0.0f32; sr as usize * 2];
    let sil_peaks = extract_acoustic_snap_peaks(&silence, sr, 0.0, 0.2, 1.8);
    assert!(sil_peaks.is_empty(), "pure silence must yield zero snap peaks");
    let sil_snap = snap_boundary_to_acoustic_edge(&silence, sr, 0.0, 1.0, 0.045);
    assert!(!sil_snap.found, "pure silence must not snap");
    assert_eq!(sil_snap.kind, AcousticSnapKind::None);
    assert!((sil_snap.snapped_time_sec - 1.0).abs() < 1e-9);

    // 3. Stationary white noise: must NOT produce false snap peaks
    let mut state = 0xCAFE_BABE_1234_5678u64;
    let mut next_noise = || -> f32 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let u = (state >> 11) as f64 / ((1u64 << 53) as f64);
        (2.0 * u - 1.0) as f32 * 0.20
    };
    let white_noise: Vec<f32> = (0..(sr as usize * 2)).map(|_| next_noise()).collect();
    let noise_peaks = extract_acoustic_snap_peaks(&white_noise, sr, 0.0, 0.2, 1.8);
    assert!(
        noise_peaks.is_empty(),
        "stationary white noise must not emit snap peaks, got {}",
        noise_peaks.len()
    );
    let noise_snap = snap_boundary_to_acoustic_edge(&white_noise, sr, 0.0, 1.0, 0.045);
    assert!(!noise_snap.found, "stationary white noise must not snap");

    // 4. Synthetic speech-like transition (silence -> unvoiced fricative -> harmonic vowel -> silence)
    //    Verifies peaks are time-ordered, NMS-spaced >= 15ms, and snap finds the onset/CV transition.
    let n_total = (sr as usize) * 2;
    let mut sig = vec![0.0f32; n_total];
    for (i, slot) in sig.iter_mut().enumerate() {
        let t = (i as f64) / (sr as f64);
        if (0.50..0.70).contains(&t) {
            // High-frequency fricative-like burst (high-passed noise)
            let n0 = next_noise();
            *slot = n0 * 0.35;
        } else if (0.70..1.30).contains(&t) {
            // Voiced harmonic vowel (F0 = 150 Hz + formant harmonics)
            let env = ((t - 0.70) / 0.015).min(1.0) * ((1.30 - t) / 0.020).min(1.0);
            let f0 = 150.0;
            let val = 0.45 * (std::f64::consts::TAU * f0 * t).sin()
                + 0.30 * (std::f64::consts::TAU * 3.0 * f0 * t).sin()
                + 0.20 * (std::f64::consts::TAU * 5.0 * f0 * t).sin()
                + 0.12 * (std::f64::consts::TAU * 11.0 * f0 * t).sin();
            *slot = (val * env * 0.55) as f32;
        }
    }

    let peaks = extract_acoustic_snap_peaks(&sig, sr, 0.0, 0.1, 1.9);
    assert!(
        !peaks.is_empty(),
        "synthetic speech-like transition must yield acoustic snap peaks"
    );
    for w in peaks.windows(2) {
        assert!(
            w[1].time_sec - w[0].time_sec >= 0.014999,
            "NMS must keep peaks >= 15ms apart: {} vs {}",
            w[0].time_sec,
            w[1].time_sec
        );
    }
    for p in &peaks {
        assert!(p.time_sec >= 0.1 && p.time_sec <= 1.9);
        assert!(p.strength > 0.0 && p.strength <= 1.0);
        assert_ne!(p.kind, AcousticSnapKind::None);
    }

    // Snap near the strongest detected peak (the CV transition, perturbed by +15 ms) must snap back accurately
    let anchor = peaks
        .iter()
        .max_by(|a, b| a.strength.total_cmp(&b.strength))
        .expect("non-empty peaks must have a strongest transition")
        .time_sec;
    let snap = snap_boundary_to_acoustic_edge(&sig, sr, 0.0, anchor + 0.015, 0.045);
    assert!(
        snap.found,
        "snap near real acoustic transition must succeed (anchor={anchor:.4}, peaks={peaks:?}, snap={snap:?})"
    );
    assert!(
        (snap.snapped_time_sec - anchor).abs() <= 0.012,
        "snapped time {} should land close to anchor {}",
        snap.snapped_time_sec,
        anchor
    );
    assert!(snap.confidence > 0.2);

    // Snap far inside leading silence (t = 0.15 s) must NOT snap
    let sil_edge = snap_boundary_to_acoustic_edge(&sig, sr, 0.0, 0.15, 0.045);
    assert!(
        !sil_edge.found,
        "target deep inside leading silence should not snap, got {:?}",
        sil_edge
    );
}

fn read_f64_le(b: &[u8], off: usize) -> f64 {
    f64::from_le_bytes([
        b[off],
        b[off + 1],
        b[off + 2],
        b[off + 3],
        b[off + 4],
        b[off + 5],
        b[off + 6],
        b[off + 7],
    ])
}

fn find_vad_v2_tgnn_path() -> Option<std::path::PathBuf> {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    for rel in [
        "src/nn/weights/tgrid-vad-1.0.tgnn",
        "../../tools/microseg-train/artifacts/tgrid-vad-1.0.tgnn",
        "../../tools/microseg-train/artifacts/tgrid-vad-2.0-smoke.tgnn",
    ] {
        let p = manifest.join(rel);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

#[test]
fn test_vad_v2_python_vs_rust_numerical_parity_golden() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let golden_path = manifest.join("tests/fixtures/nn_parity_vad_v2_golden.bin");
    let Some(tgnn_path) = find_vad_v2_tgnn_path() else {
        // Basic parser error checks before weights exist
        assert_eq!(
            VadNetV2::from_bytes(&[]).unwrap_err(),
            TgnnError::InvalidLength { expected: 64, actual: 0 }
        );
        assert_eq!(
            VadNetV2::from_bytes(&[0u8; 64]).unwrap_err(),
            TgnnError::InvalidMagic
        );
        return;
    };
    if !golden_path.exists() {
        return;
    }

    let model_bytes = std::fs::read(&tgnn_path).expect("read vad .tgnn");
    assert!(
        model_bytes.len() <= 220 * 1024,
        "TGrid-VAD 1.0 .tgnn must be <= 220 KiB, got {} B",
        model_bytes.len()
    );
    let model = VadNetV2::from_bytes(&model_bytes).expect("parse vad v2 .tgnn");
    assert_eq!(model.header.version, TGNN_VERSION_V2);
    assert_eq!(model.header.arch_id, TGNN_ARCH_VAD_V2);
    assert_eq!(model.header.in_dim as usize, FEATURE_DIM_V2);

    // Flip 1 bit -> CRC32 must catch corruption
    let mut corrupted = model_bytes.clone();
    corrupted[5000] ^= 0x01;
    assert!(matches!(
        VadNetV2::from_bytes(&corrupted).unwrap_err(),
        TgnnError::ChecksumMismatch { .. }
    ));

    let g = std::fs::read(&golden_path).expect("read vad v2 golden bin");
    assert_eq!(&g[0..4], b"TGV2");
    assert_eq!(read_u16_le(&g, 4), 1);
    let num_cases = read_u16_le(&g, 6) as usize;
    assert_eq!(num_cases, 4);

    let mut off = 8usize;
    for case_idx in 0..num_cases {
        let sr = read_u32_le(&g, off);
        let n_samples = read_u32_le(&g, off + 4) as usize;
        let n_frames = read_u32_le(&g, off + 8) as usize;
        let feat_dim = read_u16_le(&g, off + 12) as usize;
        let out_dim = read_u16_le(&g, off + 14) as usize;
        let use_explicit_prof = read_u32_le(&g, off + 16) != 0;
        let prof_noise = read_f64_le(&g, off + 20);
        let prof_peak = read_f64_le(&g, off + 28);
        let prof_dyn = read_f64_le(&g, off + 36);
        let py_pre_noise = read_f64_le(&g, off + 44);
        let py_pre_peak = read_f64_le(&g, off + 52);
        let py_pre_dyn = read_f64_le(&g, off + 60);
        off += 68;

        assert_eq!(feat_dim, FEATURE_DIM_V2);
        assert_eq!(out_dim, 3);

        let pcm = read_f32_slice(&g, off, n_samples);
        off += n_samples * 4;
        let py_feats = read_f32_slice(&g, off, n_frames * feat_dim);
        off += n_frames * feat_dim * 4;
        let py_logits = read_f32_slice(&g, off, n_frames * out_dim);
        off += n_frames * out_dim * 4;

        // 0. Prescan GlobalEnergyProfile strict parity (< 1e-4 across all 3 fields)
        let rs_pre = prescan_global_energy_profile(&pcm, sr);
        assert!(
            rs_pre.noise_floor_db.is_finite()
                && rs_pre.peak_ref_db.is_finite()
                && rs_pre.dynamic_range_db.is_finite()
                && (rs_pre.noise_floor_db - py_pre_noise).abs() < 1e-4
                && (rs_pre.peak_ref_db - py_pre_peak).abs() < 1e-4
                && (rs_pre.dynamic_range_db - py_pre_dyn).abs() < 1e-4,
            "case {case_idx} prescan parity mismatch: rs={rs_pre:?} py=({py_pre_noise}, {py_pre_peak}, {py_pre_dyn})"
        );

        let explicit_prof = if use_explicit_prof {
            Some(GlobalEnergyProfile {
                noise_floor_db: prof_noise,
                peak_ref_db: prof_peak,
                dynamic_range_db: prof_dyn,
            })
        } else {
            None
        };

        // 1. 48-dim dual-anchor feature parity: MUST be < 1e-5!
        let rs_feats = extract_features_v2(&pcm, sr, explicit_prof);
        assert_eq!(rs_feats.num_frames, n_frames, "case {case_idx} frame count mismatch");
        let mut max_feat_diff = 0.0f32;
        let mut worst_ch = 0usize;
        for (idx, (&a, &b)) in rs_feats.data.iter().zip(py_feats.iter()).enumerate() {
            let d = (a - b).abs();
            if d > max_feat_diff {
                max_feat_diff = d;
                worst_ch = idx % FEATURE_DIM_V2;
            }
        }
        assert!(
            max_feat_diff < 1e-5,
            "case {case_idx} (sr={sr}) feature_v2 max_abs_diff={max_feat_diff:.3e} (ch={worst_ch}) >= 1e-5"
        );

        // 2. Logits parity given identical [T, 48] features: MUST be < 1e-5!
        let rs_logits = model.forward_features(&py_feats, n_frames);
        let mut max_logit_diff = 0.0f32;
        for (&a, &b) in rs_logits.iter().zip(py_logits.iter()) {
            max_logit_diff = max_logit_diff.max((a - b).abs());
        }
        assert!(
            max_logit_diff < 1e-5,
            "case {case_idx} (sr={sr}) vad_v2 logits max_abs_diff={max_logit_diff:.3e} >= 1e-5"
        );

        // 3. End-to-end PCM -> Logits parity: MUST be < 1e-4!
        let (_, rs_post) = model.forward_pcm(&pcm, sr, explicit_prof);
        let mut max_e2e_diff = 0.0f32;
        for (&a, &b) in rs_post.logits.iter().zip(py_logits.iter()) {
            max_e2e_diff = max_e2e_diff.max((a - b).abs());
        }
        assert!(
            max_e2e_diff < 1e-4,
            "case {case_idx} (sr={sr}) vad_v2 e2e logits max_abs_diff={max_e2e_diff:.3e} >= 1e-4"
        );
        println!(
            "VAD v2 case {case_idx} (sr={sr}, T={n_frames}): feat_diff={max_feat_diff:.2e}, logit_diff={max_logit_diff:.2e}, e2e_diff={max_e2e_diff:.2e}"
        );
    }
    assert_eq!(off, g.len());
}

#[test]
fn test_builtin_vad2_singleton_and_zero_fp_invariants() {
    ensure_builtin_weights_registered();
    let a = builtin_vad2_net();
    let b = builtin_vad2_net();
    assert!(std::ptr::eq(a, b), "builtin_vad2_net must be a singleton");
    assert_eq!(a.header.version, TGNN_VERSION_V2);
    assert_eq!(a.header.arch_id, TGNN_ARCH_VAD_V2);
    assert_eq!(a.header.in_dim as usize, FEATURE_DIM_V2);

    let sr = 16_000u32;
    let params = VadParams::default();

    // 1. Digital silence must emit zero segments
    let silence = vec![0.0f32; sr as usize * 3];
    let segs_sil = detect_speech_segments_vad_v2(&silence, sr, &params, a);
    assert!(segs_sil.is_empty(), "digital silence must emit 0 segments, got {segs_sil:?}");

    // 2. Stationary white noise must emit zero segments
    let mut state = 0xDEAD_BEEF_1234_5678u64;
    let mut next_n = || -> f32 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let u = (state >> 11) as f64 / ((1u64 << 53) as f64);
        (2.0 * u - 1.0) as f32 * 0.12
    };
    let noise: Vec<f32> = (0..(sr as usize * 3)).map(|_| next_n()).collect();
    let segs_noise = detect_speech_segments_vad_v2(&noise, sr, &params, a);
    assert!(segs_noise.is_empty(), "stationary white noise must emit 0 segments, got {segs_noise:?}");
}

#[test]
fn test_seg_v2_python_vs_rust_numerical_parity_golden() {
    use tg_core::nn::{SegNetV2, SEG_V2_OUT_DIM, TGNN_ARCH_SEG_V2};

    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let golden_path = manifest_dir.join("tests/fixtures/nn_parity_seg_v2_golden.bin");
    let trained_path = manifest_dir.join("src/nn/weights/tgrid-seg-2.0.tgnn");
    let smoke_path = manifest_dir.join("../../tools/microseg-train/artifacts/tgrid-seg-2.0-smoke.tgnn");

    let tgnn_path = if trained_path.exists() {
        trained_path
    } else if smoke_path.exists() {
        smoke_path
    } else {
        return;
    };
    if !golden_path.exists() {
        return;
    }

    let raw_tgnn = std::fs::read(&tgnn_path).expect("read seg v2 .tgnn");
    assert!(
        raw_tgnn.len() <= 4_900_000,
        "TGrid-Seg weight size {} B exceeds 4.9 MB budget!",
        raw_tgnn.len()
    );
    let model = SegNetV2::from_bytes(&raw_tgnn).expect("parse SegNetV2 .tgnn");
    assert_eq!(model.header.version, TGNN_VERSION_V2);
    assert_eq!(model.header.arch_id, TGNN_ARCH_SEG_V2);
    assert_eq!(model.header.out_dim as usize, SEG_V2_OUT_DIM);

    let g = std::fs::read(&golden_path).expect("read seg v2 golden");
    assert_eq!(&g[0..4], b"TGS2");
    let ver = read_u16_le(&g, 4);
    assert_eq!(ver, 1);
    let num_cases = read_u16_le(&g, 6) as usize;
    let mut off = 8usize;

    for case_idx in 0..num_cases {
        let sr = read_u32_le(&g, off);
        let n_samples = read_u32_le(&g, off + 4) as usize;
        let n_frames = read_u32_le(&g, off + 8) as usize;
        let feat_dim = read_u16_le(&g, off + 12) as usize;
        let out_dim = read_u16_le(&g, off + 14) as usize;
        let use_explicit_prof = read_u32_le(&g, off + 16) != 0;
        let prof_noise = read_f64_le(&g, off + 20);
        let prof_peak = read_f64_le(&g, off + 28);
        let prof_dyn = read_f64_le(&g, off + 36);
        off += 44;

        assert_eq!(feat_dim, FEATURE_DIM_V2);
        assert_eq!(out_dim, SEG_V2_OUT_DIM);

        let pcm = read_f32_slice(&g, off, n_samples);
        off += n_samples * 4;
        let py_feats = read_f32_slice(&g, off, n_frames * feat_dim);
        off += n_frames * feat_dim * 4;
        let py_logits = read_f32_slice(&g, off, n_frames * out_dim);
        off += n_frames * out_dim * 4;

        let explicit_prof = if use_explicit_prof {
            Some(GlobalEnergyProfile {
                noise_floor_db: prof_noise,
                peak_ref_db: prof_peak,
                dynamic_range_db: prof_dyn,
            })
        } else {
            None
        };

        // 1. Features parity < 1e-5
        let rs_feats = extract_features_v2(&pcm, sr, explicit_prof);
        assert_eq!(rs_feats.num_frames, n_frames);
        let mut max_feat_diff = 0.0f32;
        for (&a, &b) in rs_feats.data.iter().zip(py_feats.iter()) {
            max_feat_diff = max_feat_diff.max((a - b).abs());
        }
        assert!(
            max_feat_diff < 1e-5,
            "Seg v2 case {case_idx} feat diff={max_feat_diff:.3e} >= 1e-5"
        );

        // 2. Logits parity given identical [T, 48] features < 1e-5
        let rs_logits = model.forward_features(&py_feats, n_frames);
        let mut max_logit_diff = 0.0f32;
        for (&a, &b) in rs_logits.iter().zip(py_logits.iter()) {
            max_logit_diff = max_logit_diff.max((a - b).abs());
        }
        assert!(
            max_logit_diff < 1e-5,
            "Seg v2 case {case_idx} logit diff={max_logit_diff:.3e} >= 1e-5"
        );

        // 3. End-to-end PCM -> Logits parity < 1e-4
        let (_, rs_post) = model.forward_pcm(&pcm, sr, explicit_prof);
        let mut max_e2e_diff = 0.0f32;
        for (&a, &b) in rs_post.logits.iter().zip(py_logits.iter()) {
            max_e2e_diff = max_e2e_diff.max((a - b).abs());
        }
        assert!(
            max_e2e_diff < 1e-4,
            "Seg v2 case {case_idx} e2e diff={max_e2e_diff:.3e} >= 1e-4"
        );
        println!(
            "Seg v2 case {case_idx} (sr={sr}, T={n_frames}): feat_diff={max_feat_diff:.2e}, logit_diff={max_logit_diff:.2e}, e2e_diff={max_e2e_diff:.2e}"
        );
    }
    assert_eq!(off, g.len());
}

// =========================================================================
// `SegNetV3` (`.tgnn v3`, `ver=3, arch_id=4`) Unit & Golden Parity Tests
// =========================================================================

fn build_synthetic_seg_v3_tgnn_bytes(tag: &str, gru_hh_scale: f32) -> Vec<u8> {
    use tg_core::nn::tgnn_v3::{
        f32_to_f16, pack_tgnn_v3_bytes, LayerDescV3, TgnnHeaderV3, ACT_V3_GELU, ACT_V3_IDENTITY,
        ACT_V3_SILU, FLAG_V3_FROM_TRUNK, FLAG_V3_RESIDUAL_ADD, FLAG_V3_SAVE_RESIDUAL,
        FLAG_V3_SAVE_SKIP, FLAG_V3_WRITE_HEAD_OUT, OP_V3_BIGRU, OP_V3_CONCAT_SKIP_PW,
        OP_V3_CONV_1D, OP_V3_DW_1D, OP_V3_LOCAL_SE, OP_V3_PW_1D, OP_V3_RMSNORM, OP_V3_SUBPIX_UP2,
        QUANT_V3_FP16_RAW, QUANT_V3_INT8_PER_CH, QUANT_V3_NONE, SEG_V3_ARCH_ID, SEG_V3_IN_DIM,
        SEG_V3_OUT_DIM, TGNN_VERSION_V3,
    };

    let mut state: u64 = 0x2026_1206_9E37_79B9;
    let mut next_u64 = || -> u64 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let mut next_f32 = |amp: f32| -> f32 {
        let u = ((next_u64() >> 40) as f32) / ((1u32 << 24) as f32);
        (2.0 * u - 1.0) * amp
    };

    let mut layers: Vec<LayerDescV3> = Vec::new();
    let mut scales: Vec<f32> = Vec::new();
    let mut biases: Vec<f32> = Vec::new();
    let mut blob: Vec<u8> = Vec::new();

    let push_i8_matrix = |rows: usize,
                          cols: usize,
                          amp: f32,
                          scales: &mut Vec<f32>,
                          biases: &mut Vec<f32>,
                          blob: &mut Vec<u8>,
                          next_f32: &mut dyn FnMut(f32) -> f32| {
        for _ in 0..rows {
            let sc = (amp / 127.0).max(1e-5);
            scales.push(sc);
            biases.push(next_f32(0.05));
            for _ in 0..cols {
                let q = (next_f32(120.0)).round().clamp(-127.0, 127.0) as i8;
                blob.push(q as u8);
            }
        }
    };

    let push_fp16_matrix = |rows: usize,
                            cols: usize,
                            amp: f32,
                            scales: &mut Vec<f32>,
                            biases: &mut Vec<f32>,
                            blob: &mut Vec<u8>,
                            next_f32: &mut dyn FnMut(f32) -> f32| {
        for _ in 0..rows {
            scales.push(1.0);
            biases.push(next_f32(0.15));
            for _ in 0..cols {
                let h = f32_to_f16(next_f32(amp));
                blob.extend_from_slice(&h.to_le_bytes());
            }
        }
    };

    let trunk_c: u16 = 16;
    let exp_c: u16 = 24;
    let down_c: u16 = 20;
    let gru_h: u16 = 12; // out_c = 24
    let gru_out: u16 = gru_h * 2;
    let se_mid: u16 = 8;

    // 1. Stem: CONV_1D(64->16, k=3, s=1, SILU, FP16_RAW)
    {
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        push_fp16_matrix(
            trunk_c as usize,
            3 * SEG_V3_IN_DIM,
            0.08,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: OP_V3_CONV_1D,
            act_kind: ACT_V3_SILU,
            quant_kind: QUANT_V3_FP16_RAW,
            flags: 0,
            in_c: SEG_V3_IN_DIM as u16,
            out_c: trunk_c,
            kernel: 3,
            dilation: 1,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });
    }

    // 2. Two HiRes ConvNeXt-SE blocks saving skip[0] and skip[1]
    for (blk_idx, skip_slot) in [(0usize, 0u16), (1usize, 1u16)] {
        // DW_1D (SAVE_RESIDUAL)
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        let k = 5usize;
        for _ in 0..trunk_c {
            scales.push(0.08 / 127.0);
            biases.push(next_f32(0.02));
        }
        for _ in 0..(k * trunk_c as usize) {
            blob.push((next_f32(100.0).round().clamp(-127.0, 127.0) as i8) as u8);
        }
        layers.push(LayerDescV3 {
            op_kind: OP_V3_DW_1D,
            act_kind: ACT_V3_IDENTITY,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: FLAG_V3_SAVE_RESIDUAL,
            in_c: trunk_c,
            out_c: trunk_c,
            kernel: k as u16,
            dilation: if blk_idx == 0 { 1 } else { 2 },
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });

        // PW_exp (SILU / GELU)
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        push_i8_matrix(
            exp_c as usize,
            trunk_c as usize,
            0.12,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: OP_V3_PW_1D,
            act_kind: if blk_idx == 0 { ACT_V3_SILU } else { ACT_V3_GELU },
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: 0,
            in_c: trunk_c,
            out_c: exp_c,
            kernel: 1,
            dilation: 1,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });

        // PW_proj (IDENTITY)
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        push_i8_matrix(
            trunk_c as usize,
            exp_c as usize,
            0.12,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: OP_V3_PW_1D,
            act_kind: ACT_V3_IDENTITY,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: 0,
            in_c: exp_c,
            out_c: trunk_c,
            kernel: 1,
            dilation: 1,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });

        // LOCAL_SE (RESIDUAL_ADD | SAVE_SKIP aux=skip_slot)
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        push_i8_matrix(
            se_mid as usize,
            trunk_c as usize,
            0.15,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        push_i8_matrix(
            trunk_c as usize,
            se_mid as usize,
            0.15,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: OP_V3_LOCAL_SE,
            act_kind: ACT_V3_SILU,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: FLAG_V3_RESIDUAL_ADD | FLAG_V3_SAVE_SKIP,
            in_c: trunk_c,
            out_c: trunk_c,
            kernel: 9, // pool_k = 9 (short local SE for clean seam test)
            dilation: se_mid,
            stride: 1,
            aux: skip_slot,
            weight_offset: w_off,
            param_offset: p_off,
        });
    }

    // 3. Downsample 100 -> 50 Hz: CONV_1D(16->20, k=3, s=2, SILU, INT8)
    {
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        push_i8_matrix(
            down_c as usize,
            3 * trunk_c as usize,
            0.10,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: OP_V3_CONV_1D,
            act_kind: ACT_V3_SILU,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: 0,
            in_c: trunk_c,
            out_c: down_c,
            kernel: 3,
            dilation: 1,
            stride: 2,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });
    }

    // 4. Pre-RMSNorm + BiGRU0 (20 -> 24)
    {
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        for _ in 0..down_c {
            scales.push(1.0 + next_f32(0.1));
            biases.push(0.0);
        }
        layers.push(LayerDescV3 {
            op_kind: OP_V3_RMSNORM,
            act_kind: ACT_V3_IDENTITY,
            quant_kind: QUANT_V3_NONE,
            flags: 0,
            in_c: down_c,
            out_c: down_c,
            kernel: 0,
            dilation: 0,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });

        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        let g3 = 3 * gru_h as usize;
        push_i8_matrix(g3, down_c as usize, 0.12, &mut scales, &mut biases, &mut blob, &mut next_f32);
        push_i8_matrix(g3, gru_h as usize, gru_hh_scale, &mut scales, &mut biases, &mut blob, &mut next_f32);
        push_i8_matrix(g3, down_c as usize, 0.12, &mut scales, &mut biases, &mut blob, &mut next_f32);
        push_i8_matrix(g3, gru_h as usize, gru_hh_scale, &mut scales, &mut biases, &mut blob, &mut next_f32);
        layers.push(LayerDescV3 {
            op_kind: OP_V3_BIGRU,
            act_kind: ACT_V3_IDENTITY,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: 0,
            in_c: down_c,
            out_c: gru_out,
            kernel: 0,
            dilation: 0,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });
    }

    // 5. Residual Pre-RMSNorm + BiGRU1 (24 -> 24)
    {
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        for _ in 0..gru_out {
            scales.push(1.0 + next_f32(0.1));
            biases.push(0.0);
        }
        layers.push(LayerDescV3 {
            op_kind: OP_V3_RMSNORM,
            act_kind: ACT_V3_IDENTITY,
            quant_kind: QUANT_V3_NONE,
            flags: FLAG_V3_SAVE_RESIDUAL,
            in_c: gru_out,
            out_c: gru_out,
            kernel: 0,
            dilation: 0,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });

        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        let g3 = 3 * gru_h as usize;
        push_i8_matrix(g3, gru_out as usize, 0.10, &mut scales, &mut biases, &mut blob, &mut next_f32);
        push_i8_matrix(g3, gru_h as usize, gru_hh_scale, &mut scales, &mut biases, &mut blob, &mut next_f32);
        push_i8_matrix(g3, gru_out as usize, 0.10, &mut scales, &mut biases, &mut blob, &mut next_f32);
        push_i8_matrix(g3, gru_h as usize, gru_hh_scale, &mut scales, &mut biases, &mut blob, &mut next_f32);
        layers.push(LayerDescV3 {
            op_kind: OP_V3_BIGRU,
            act_kind: ACT_V3_IDENTITY,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: FLAG_V3_RESIDUAL_ADD,
            in_c: gru_out,
            out_c: gru_out,
            kernel: 0,
            dilation: 0,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });
    }

    // 6. SubPixUp2 (24 -> 16, 50 -> 100 Hz)
    {
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        push_i8_matrix(
            2 * trunk_c as usize,
            gru_out as usize,
            0.12,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: OP_V3_SUBPIX_UP2,
            act_kind: ACT_V3_SILU,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: 0,
            in_c: gru_out,
            out_c: trunk_c,
            kernel: 1,
            dilation: 1,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });
    }

    // 7. Fuse skip[1] and skip[0]
    for slot in [1u16, 0u16] {
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        push_i8_matrix(
            trunk_c as usize,
            2 * trunk_c as usize,
            0.12,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: OP_V3_CONCAT_SKIP_PW,
            act_kind: ACT_V3_SILU,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: 0,
            in_c: 2 * trunk_c,
            out_c: trunk_c,
            kernel: 1,
            dilation: 1,
            stride: 1,
            aux: slot,
            weight_offset: w_off,
            param_offset: p_off,
        });
    }

    // 8. Three decoupled heads (6 layers): phone(7@0), syl(2@7), phon(20@9)
    let head_specs: [(u8, u16, u16, u16, u16); 3] = [
        (OP_V3_CONV_1D, 5, 16, 7, 0),
        (OP_V3_CONV_1D, 5, 12, 2, 7),
        (OP_V3_PW_1D, 1, 16, 20, 9),
    ];
    for (op0, k0, mid_c, out_c, aux_col) in head_specs {
        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        let cols0 = if op0 == OP_V3_CONV_1D {
            (k0 as usize) * (trunk_c as usize)
        } else {
            trunk_c as usize
        };
        push_i8_matrix(
            mid_c as usize,
            cols0,
            0.12,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: op0,
            act_kind: ACT_V3_SILU,
            quant_kind: QUANT_V3_INT8_PER_CH,
            flags: FLAG_V3_FROM_TRUNK,
            in_c: trunk_c,
            out_c: mid_c,
            kernel: k0,
            dilation: 1,
            stride: 1,
            aux: 0,
            weight_offset: w_off,
            param_offset: p_off,
        });

        let p_off = scales.len() as u32;
        let w_off = blob.len() as u32;
        push_fp16_matrix(
            out_c as usize,
            mid_c as usize,
            0.20,
            &mut scales,
            &mut biases,
            &mut blob,
            &mut next_f32,
        );
        layers.push(LayerDescV3 {
            op_kind: OP_V3_PW_1D,
            act_kind: ACT_V3_IDENTITY,
            quant_kind: QUANT_V3_FP16_RAW,
            flags: FLAG_V3_WRITE_HEAD_OUT,
            in_c: mid_c,
            out_c,
            kernel: 1,
            dilation: 1,
            stride: 1,
            aux: aux_col,
            weight_offset: w_off,
            param_offset: p_off,
        });
    }

    let hdr = TgnnHeaderV3 {
        version: TGNN_VERSION_V3,
        arch_id: SEG_V3_ARCH_ID,
        sample_rate: 16_000,
        hop_samples: 160,
        in_dim: SEG_V3_IN_DIM as u16,
        out_dim: SEG_V3_OUT_DIM as u16,
        trunk_dim: trunk_c,
        num_layers: layers.len() as u16,
        flags: 0,
        weight_bytes: blob.len() as u32,
        channel_count: scales.len() as u32,
        crc32_ieee: 0,
        model_tag: tag.to_string(),
    };
    pack_tgnn_v3_bytes(&hdr, &layers, &scales, &biases, &blob, tag)
}

#[test]
fn test_seg_v3_container_roundtrip_and_calibration() {
    use tg_core::nn::{
        f16_to_f32, f32_to_f16, SegNetV3, SEG_V3_ARCH_ID, SEG_V3_IN_DIM, SEG_V3_MAX_BYTES,
        SEG_V3_OUT_DIM, TGNN_VERSION_V3,
    };

    // 1. Verify IEEE-754 f16 <-> f32 exact roundtrip (normal, negative, zero, subnormal)
    for &v in &[0.0f32, -0.0, 1.0, -1.0, 0.5, -3.25, 1e-4, 65504.0, -0.000061035156] {
        let bits = f32_to_f16(v);
        let back = f16_to_f32(bits);
        assert!(
            (back - v).abs() <= v.abs() * 1e-3 + 1e-6,
            "f16 roundtrip mismatch for {v}: bits=0x{bits:04x}, back={back}"
        );
    }

    // 2. Build & parse synthetic `.tgnn v3` container
    let raw = build_synthetic_seg_v3_tgnn_bytes("tgrid-seg-3.0-unit", 0.08);
    assert!(raw.len() <= SEG_V3_MAX_BYTES);
    let model = SegNetV3::from_bytes(&raw).expect("parse synthetic SegNetV3");
    assert_eq!(model.header.version, TGNN_VERSION_V3);
    assert_eq!(model.header.arch_id, SEG_V3_ARCH_ID);
    assert_eq!(model.in_dim(), SEG_V3_IN_DIM);
    assert_eq!(model.out_dim(), SEG_V3_OUT_DIM);
    assert_eq!(model.trunk_dim(), 16);
    assert_eq!(model.tag(), "tgrid-seg-3.0-unit");
    assert_eq!(model.raw_bytes(), raw.as_slice());

    // 3. Flip 1 bit -> CRC32 must reject corruption
    let mut bad = raw.clone();
    let mid = bad.len() / 2;
    bad[mid] ^= 0x04;
    let err = SegNetV3::from_bytes(&bad).unwrap_err();
    assert!(err.contains("CRC32"), "expected CRC32 mismatch error, got: {err}");

    // 4. Test odd frame count (T = 37) and single frame (T = 1)
    for t_len in [1usize, 37usize] {
        let feats: Vec<f32> = (0..t_len * SEG_V3_IN_DIM)
            .map(|i| ((i as f32) * 0.031).sin() * 0.5)
            .collect();
        let (out, trunk) = model.forward_with_trunk(&feats, t_len);
        assert_eq!(out.n_frames, t_len);
        assert_eq!(out.phone_bnd_5ms.len(), t_len * 2);
        assert_eq!(out.phone_dt_5ms.len(), t_len * 2);
        assert_eq!(out.phone_conf.len(), t_len);
        assert_eq!(out.burst_5ms.len(), t_len * 2);
        assert_eq!(out.syl_bnd_10ms.len(), t_len);
        assert_eq!(out.syl_dt_10ms.len(), t_len);
        assert_eq!(out.manner_probs.len(), t_len * 8);
        assert_eq!(out.attr_probs.len(), t_len * 12);
        assert_eq!(trunk.len(), t_len * model.trunk_dim());
        assert!(out.phone_bnd_5ms.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v)));
        assert!(out.phone_dt_5ms.iter().all(|v| v.is_finite() && (-2.5..=2.5).contains(v)));
        assert!(out.syl_dt_10ms.iter().all(|v| v.is_finite() && (-5.0..=5.0).contains(v)));
        for t in 0..t_len {
            let sum: f32 = out.manner_probs[t * 8..(t + 1) * 8].iter().sum();
            assert!((sum - 1.0).abs() < 1e-4, "manner softmax sum={sum}");
        }
    }

    // 5. Extract & re-pack head weights round-trip
    let t_len = 45usize;
    let feats: Vec<f32> = (0..t_len * SEG_V3_IN_DIM)
        .map(|i| ((i as f32) * 0.017).cos() * 0.6)
        .collect();
    let (trunk_orig, logits_orig) = model.forward_trunk_and_raw_logits(&feats, t_len);
    let heads = model.extract_head_weights_f32();
    assert!(heads.all_finite());
    let cloned_bytes = model
        .try_clone_with_updated_heads_to_bytes(&heads)
        .expect("round-trip clone heads");
    let cloned = SegNetV3::from_bytes(&cloned_bytes).expect("parse cloned SegNetV3");
    let logits_cloned = cloned.forward_raw_logits(&feats, t_len);
    let max_rt_diff = logits_orig
        .iter()
        .zip(logits_cloned.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0f32, f32::max);
    assert!(
        max_rt_diff < 1e-4,
        "head extract+repack roundtrip diff={max_rt_diff:.3e} >= 1e-4"
    );
    // Second repack from max-abs-normalized heads must be exact (< 1e-6)
    let heads2 = cloned.extract_head_weights_f32();
    let cloned2_bytes = cloned
        .try_clone_with_updated_heads_to_bytes(&heads2)
        .expect("idempotent round-trip clone heads");
    let cloned2 = SegNetV3::from_bytes(&cloned2_bytes).expect("parse cloned2 SegNetV3");
    let logits_cloned2 = cloned2.forward_raw_logits(&feats, t_len);
    let max_rt2_diff = logits_cloned
        .iter()
        .zip(logits_cloned2.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0f32, f32::max);
    assert!(
        max_rt2_diff < 1e-6,
        "idempotent head repack diff={max_rt2_diff:.3e} >= 1e-6"
    );

    // 6. Direct FP16 head calibration (`z'_c = z_c / T_c + delta_b_c`) + CRC32 verification
    let mut temp = vec![1.0f32; SEG_V3_OUT_DIM];
    let mut bias_delta = vec![0.0f32; SEG_V3_OUT_DIM];
    for c in 0..SEG_V3_OUT_DIM {
        temp[c] = 0.75 + 0.04 * (c as f32);
        bias_delta[c] = -0.8 + 0.06 * (c as f32);
    }
    let cal_bytes = model
        .with_edited_head_calibration(&temp, &bias_delta)
        .expect("with_edited_head_calibration");
    let cal_model = SegNetV3::from_bytes(&cal_bytes).expect("parse calibrated SegNetV3");
    let (trunk_cal, logits_cal) = cal_model.forward_trunk_and_raw_logits(&feats, t_len);

    // Trunk MUST be bit-exact untouched
    let max_trunk_diff = trunk_orig
        .iter()
        .zip(trunk_cal.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0f32, f32::max);
    assert_eq!(max_trunk_diff, 0.0, "calibration must not touch trunk");

    let mut max_cal_err = 0.0f32;
    for t in 0..t_len {
        for c in 0..SEG_V3_OUT_DIM {
            let idx = t * SEG_V3_OUT_DIM + c;
            let expected = logits_orig[idx] / temp[c] + bias_delta[c];
            max_cal_err = max_cal_err.max((logits_cal[idx] - expected).abs());
        }
    }
    assert!(
        max_cal_err < 2e-3,
        "FP16 head calibration max error {max_cal_err:.3e} >= 2e-3"
    );
}

#[test]
fn test_seg_v3_chunk_seam_parity_12s() {
    use tg_core::nn::{SegNetV3, SEG_V3_IN_DIM, SEG_V3_OUT_DIM};

    // Use a well-damped recurrent weight scale so 1.0 s (100-frame) overlap decays cleanly below 1e-4
    let raw = build_synthetic_seg_v3_tgnn_bytes("tgrid-seg-3.0-seam", 0.02);
    let model = SegNetV3::from_bytes(&raw).expect("parse seam-test SegNetV3");

    for n_frames in [1650usize, 2450usize] {
        let feats: Vec<f32> = (0..n_frames * SEG_V3_IN_DIM)
            .map(|i| {
                let t = (i / SEG_V3_IN_DIM) as f32;
                let c = (i % SEG_V3_IN_DIM) as f32;
                0.45 * (t * 0.023 + c * 0.11).sin() + 0.25 * (t * 0.071 - c * 0.07).cos()
            })
            .collect();

        let chunked = model.forward_raw_logits(&feats, n_frames);
        let unchunked = model.forward_raw_logits_unchunked(&feats, n_frames);
        assert_eq!(chunked.len(), n_frames * SEG_V3_OUT_DIM);
        assert_eq!(unchunked.len(), n_frames * SEG_V3_OUT_DIM);

        let mut max_diff = 0.0f32;
        let mut worst_frame = 0usize;
        for (i, (&a, &b)) in chunked.iter().zip(unchunked.iter()).enumerate() {
            let d = (a - b).abs();
            if d > max_diff {
                max_diff = d;
                worst_frame = i / SEG_V3_OUT_DIM;
            }
        }
        assert!(
            max_diff < 1e-4,
            "12s auto-chunk seam parity failed for T={n_frames}: max_abs_diff={max_diff:.3e} at frame {worst_frame} >= 1e-4"
        );

        // Also ensure `forward_with_trunk` stitches identically to `forward_raw_logits`
        let (out_with_trunk, trunk) = model.forward_with_trunk(&feats, n_frames);
        assert_eq!(out_with_trunk.n_frames, n_frames);
        assert_eq!(trunk.len(), n_frames * model.trunk_dim());
        let out_direct = model.forward(&feats, n_frames);
        assert_eq!(out_with_trunk.phone_bnd_5ms, out_direct.phone_bnd_5ms);
        assert_eq!(out_with_trunk.syl_bnd_10ms, out_direct.syl_bnd_10ms);
    }
}

#[test]
fn test_seg_v3_python_vs_rust_numerical_parity_golden() {
    use tg_core::nn::{
        extract_features_v3, SegNetV3, FEATURE_DIM_V3, SEG_V3_ARCH_ID, SEG_V3_MAX_BYTES,
        SEG_V3_OUT_DIM, TGNN_VERSION_V3,
    };

    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let golden_path = std::env::var_os("TGRID_SEG_V3_GOLDEN")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| manifest_dir.join("tests/fixtures/nn_parity_seg_v3_golden.bin"));
    let tgnn_path = std::env::var_os("TGRID_SEG_V3_TGNN")
        .map(std::path::PathBuf::from)
        .filter(|p| p.exists())
        .or_else(|| {
            [
                "src/nn/weights/tgrid-seg-3.0.tgnn",
                "../../tools/microseg-train/artifacts/tgrid-seg-3.0.tgnn",
                "../../tools/microseg-train/artifacts/tgrid-seg-3.0-smoke.tgnn",
            ]
            .iter()
            .map(|rel| manifest_dir.join(rel))
            .find(|p| p.exists())
        });

    let tgnn_path = tgnn_path.expect(
        "expected built-in crates/tg-core/src/nn/weights/tgrid-seg-3.0.tgnn (or TGRID_SEG_V3_TGNN)",
    );
    assert!(
        golden_path.exists(),
        "expected parity golden fixture at {}",
        golden_path.display()
    );

    let raw_tgnn = std::fs::read(&tgnn_path).expect("read seg v3 .tgnn");
    assert!(
        raw_tgnn.len() <= SEG_V3_MAX_BYTES,
        "TGrid-Seg 3.0 weight size {} B exceeds 4.9 MB cap ({SEG_V3_MAX_BYTES} B)!",
        raw_tgnn.len()
    );
    let model = SegNetV3::from_bytes(&raw_tgnn).expect("parse SegNetV3 .tgnn");
    assert_eq!(model.header.version, TGNN_VERSION_V3);
    assert_eq!(model.header.arch_id, SEG_V3_ARCH_ID);
    assert_eq!(model.in_dim(), FEATURE_DIM_V3);
    assert_eq!(model.out_dim(), SEG_V3_OUT_DIM);

    let g = std::fs::read(&golden_path).expect("read seg v3 golden");
    assert_eq!(&g[0..4], b"TGS3");
    assert_eq!(read_u16_le(&g, 4), 1);
    let num_cases = read_u16_le(&g, 6) as usize;
    let mut off = 8usize;

    for case_idx in 0..num_cases {
        let sr = read_u32_le(&g, off);
        let n_samples = read_u32_le(&g, off + 4) as usize;
        let n_frames = read_u32_le(&g, off + 8) as usize;
        let feat_dim = read_u16_le(&g, off + 12) as usize;
        let out_dim = read_u16_le(&g, off + 14) as usize;
        let use_explicit_prof = read_u32_le(&g, off + 16) != 0;
        let prof_noise = read_f64_le(&g, off + 20);
        let prof_peak = read_f64_le(&g, off + 28);
        let prof_dyn = read_f64_le(&g, off + 36);
        off += 44;

        assert_eq!(feat_dim, FEATURE_DIM_V3);
        assert_eq!(out_dim, SEG_V3_OUT_DIM);

        let pcm = read_f32_slice(&g, off, n_samples);
        off += n_samples * 4;
        let py_feats = read_f32_slice(&g, off, n_frames * feat_dim);
        off += n_frames * feat_dim * 4;
        let py_logits = read_f32_slice(&g, off, n_frames * out_dim);
        off += n_frames * out_dim * 4;

        let explicit_prof = if use_explicit_prof {
            Some(GlobalEnergyProfile {
                noise_floor_db: prof_noise,
                peak_ref_db: prof_peak,
                dynamic_range_db: prof_dyn,
            })
        } else {
            None
        };

        // 1. 64-dim features_v3 parity (< 1e-5 for >=16 kHz; < 2.5e-5 for 8 kHz >4 kHz -100 dB f32 FFT stopband)
        let rs_feats = extract_features_v3(&pcm, sr, explicit_prof);
        assert_eq!(rs_feats.num_frames, n_frames);
        let mut max_feat_diff = 0.0f32;
        let mut worst_ch = 0usize;
        for (idx, (&a, &b)) in rs_feats.data.iter().zip(py_feats.iter()).enumerate() {
            let d = (a - b).abs();
            if d > max_feat_diff {
                max_feat_diff = d;
                worst_ch = idx % FEATURE_DIM_V3;
            }
        }
        let feat_tol = if sr < 16_000 { 2.5e-5 } else { 1e-5 };
        assert!(
            max_feat_diff < feat_tol,
            "Seg v3 case {case_idx} (sr={sr}) feat_v3 diff={max_feat_diff:.3e} (ch={worst_ch}) >= {feat_tol:.1e}"
        );

        // 2. Logits parity given identical [T, 64] features < 5e-5
        //    (Trained 3.5M BiGRU logits ~12 accumulate ~2.2e-6 relative FP32 FMA delta, max ~2.7e-5)
        let rs_logits = model.forward_raw_logits(&py_feats, n_frames);
        let mut max_logit_diff = 0.0f32;
        for (&a, &b) in rs_logits.iter().zip(py_logits.iter()) {
            max_logit_diff = max_logit_diff.max((a - b).abs());
        }
        assert!(
            max_logit_diff < 5e-5,
            "Seg v3 case {case_idx} (sr={sr}) logit diff={max_logit_diff:.3e} >= 5e-5"
        );

        // 3. End-to-end PCM -> Logits parity < 1e-4
        let rs_e2e_logits = model.forward_raw_logits(&rs_feats.data, rs_feats.num_frames);
        let mut max_e2e_diff = 0.0f32;
        for (&a, &b) in rs_e2e_logits.iter().zip(py_logits.iter()) {
            max_e2e_diff = max_e2e_diff.max((a - b).abs());
        }
        assert!(
            max_e2e_diff < 1e-4,
            "Seg v3 case {case_idx} (sr={sr}) e2e diff={max_e2e_diff:.3e} >= 1e-4"
        );
        println!(
            "Seg v3 case {case_idx} (sr={sr}, T={n_frames}): feat_diff={max_feat_diff:.2e}, logit_diff={max_logit_diff:.2e}, e2e_diff={max_e2e_diff:.2e}"
        );
    }
    assert_eq!(off, g.len());
}

#[test]
fn test_seg_v3_parallel_chunk_seam_exact_vs_sequential() {
    use tg_core::nn::{SegNetV3, SEG_V3_IN_DIM, SEG_V3_OUT_DIM};

    let raw = build_synthetic_seg_v3_tgnn_bytes("tgrid-seg-3.0-par-seam", 0.05);
    let model = SegNetV3::from_bytes(&raw).expect("parse SegNetV3");

    // 1. Short inputs (<= 1500 frames): single-chunk path exercises intra-layer & BiGRU parallelism.
    for n_frames in [37usize, 128, 600] {
        let feats: Vec<f32> = (0..n_frames * SEG_V3_IN_DIM)
            .map(|i| {
                let t = (i / SEG_V3_IN_DIM) as f32;
                let c = (i % SEG_V3_IN_DIM) as f32;
                0.4 * (t * 0.031 + c * 0.13).sin() - 0.3 * (t * 0.057 - c * 0.09).cos()
            })
            .collect();
        let logits = model.forward_raw_logits(&feats, n_frames);
        let unchunked = model.forward_raw_logits_unchunked(&feats, n_frames);
        let (trunk, logits_t) = model.forward_trunk_and_raw_logits(&feats, n_frames);
        assert_eq!(logits.len(), n_frames * SEG_V3_OUT_DIM);
        assert_eq!(trunk.len(), n_frames * model.trunk_dim());
        assert_eq!(logits, unchunked, "short T={n_frames} forward_raw_logits != unchunked");
        assert_eq!(logits, logits_t, "short T={n_frames} forward_raw_logits != forward_trunk_and_raw_logits");
    }

    // 2. Multi-chunk inputs (> 1500 frames): verify parallel multi-chunk execution produces
    //    bit-identical center-cropped seam outputs to sequential chunk-by-chunk execution.
    let chunk_len = 1200usize;
    let half_ov = 100usize;
    let stride = 1000usize;

    for n_frames in [1650usize, 2450, 3050] {
        let feats: Vec<f32> = (0..n_frames * SEG_V3_IN_DIM)
            .map(|i| {
                let t = (i / SEG_V3_IN_DIM) as f32;
                let c = (i % SEG_V3_IN_DIM) as f32;
                0.45 * (t * 0.023 + c * 0.11).sin() + 0.25 * (t * 0.071 - c * 0.07).cos()
            })
            .collect();

        // Build sequential reference by running each chunk independently via forward_raw_logits_unchunked.
        let mut starts = Vec::new();
        let max_start = n_frames.saturating_sub(chunk_len);
        let mut s = 0usize;
        while s <= max_start {
            starts.push(s);
            s += stride;
        }
        if starts.last().copied().unwrap_or(0) + chunk_len < n_frames {
            starts.push(n_frames.saturating_sub(chunk_len));
        }
        assert!(starts.len() >= 2, "expected multi-chunk plan for T={n_frames}");

        let mut seq_logits = vec![0.0f32; n_frames * SEG_V3_OUT_DIM];
        for (i, &st) in starts.iter().enumerate() {
            let en = (st + chunk_len).min(n_frames);
            let keep_s = if i == 0 {
                0
            } else {
                (starts[i - 1] + chunk_len - half_ov).max(st)
            };
            let keep_e = if i + 1 == starts.len() {
                n_frames
            } else {
                en - half_ov
            };
            let c_len = en - st;
            let c_logits = model
                .forward_raw_logits_unchunked(&feats[st * SEG_V3_IN_DIM..en * SEG_V3_IN_DIM], c_len);
            let local_s = keep_s - st;
            let local_e = keep_e - st;
            seq_logits[keep_s * SEG_V3_OUT_DIM..keep_e * SEG_V3_OUT_DIM].copy_from_slice(
                &c_logits[local_s * SEG_V3_OUT_DIM..local_e * SEG_V3_OUT_DIM],
            );
        }

        let got_logits = model.forward_raw_logits(&feats, n_frames);
        let (got_trunk, got_trunk_logits) = model.forward_trunk_and_raw_logits(&feats, n_frames);
        assert_eq!(got_trunk.len(), n_frames * model.trunk_dim());
        assert_eq!(
            got_logits, seq_logits,
            "multi-chunk forward_raw_logits diverged from sequential chunk stitching at T={n_frames}"
        );
        assert_eq!(
            got_trunk_logits, seq_logits,
            "multi-chunk forward_trunk_and_raw_logits diverged from sequential chunk stitching at T={n_frames}"
        );
    }
}
