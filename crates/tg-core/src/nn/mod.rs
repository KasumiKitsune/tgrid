pub mod features;
pub mod features_v2;
pub mod hybrid;
pub mod tgnn;
pub mod tgnn_v2;

use std::sync::OnceLock;

pub use features::{extract_features, resample_to_16k, AcousticFeatures, FEATURE_DIM};
pub use features_v2::{
    extract_features_v2, extract_features_v2_from_clean_16k, prescan_global_energy_profile,
    AcousticFeaturesV2, GlobalEnergyProfile, FEATURE_DIM_V2, NUM_MEL_BANDS_V2,
};
pub use hybrid::{
    align_split_boundaries_hybrid, align_split_boundaries_seg_v2, detect_speech_segments_dsp,
    detect_speech_segments_nn, detect_speech_segments_vad_v2, extract_acoustic_snap_peaks,
    extract_acoustic_snap_peaks_seg_v2, extract_acoustic_snap_peaks_with_model,
    extract_vad_posteriors_nn, extract_vad_posteriors_nn_window,
    extract_vad_posteriors_nn_window_with_profile, extract_vad_posteriors_v2_window_with_model,
    extract_vad_posteriors_v2_with_model, snap_boundary_to_acoustic_edge,
    snap_boundary_to_acoustic_edge_seg_v2, snap_boundary_to_acoustic_edge_with_model,
    AcousticSnapKind, AcousticSnapPeak, AcousticSnapResult, VadParams, VadPosteriorTrack,
    VadSegment,
};
pub use tgnn::{
    crc32_ieee, decode_logits, MicroSegNet, MicroSegPosteriors, TgnnError, TgnnHeader,
    TGNN_TOTAL_BYTES,
};
pub use tgnn_v2::{
    decode_seg_v2_logits, decode_vad_v2_logits, LayerDescV2, SegNetV2, SegV2Posteriors, VadNetV2,
    VadV2Posteriors, SEG_V2_ATTR_DIM, SEG_V2_OUT_DIM, TGNN_ARCH_SEG_V2, TGNN_ARCH_VAD_V2,
    TGNN_VERSION_V2,
};

/// Embedded `TGrid-VAD 1.0` int8 quantized dual-anchor BiGRU voice activity detection weights.
pub const BUILTIN_VAD2_BYTES: &[u8] = include_bytes!("weights/tgrid-vad-1.0.tgnn");

/// Embedded `TGrid-AcouSeg 2.0` int8 quantized multi-head acoustic segmentation weights.
pub const BUILTIN_SEG2_BYTES: &[u8] = include_bytes!("weights/tgrid-seg-2.0.tgnn");

static BUILTIN_VAD2_NET: OnceLock<VadNetV2> = OnceLock::new();
static BUILTIN_SEG2_NET: OnceLock<SegNetV2> = OnceLock::new();

/// Global zero-overhead read-only singleton for the built-in `TGrid-VAD 1.0` model.
pub fn builtin_vad2_net() -> &'static VadNetV2 {
    BUILTIN_VAD2_NET.get_or_init(|| {
        VadNetV2::from_bytes(BUILTIN_VAD2_BYTES)
            .expect("built-in TGrid-VAD 1.0 weights must be valid .tgnn v2")
    })
}

/// Global zero-overhead read-only singleton for the built-in `TGrid-AcouSeg 2.0` boundary model.
pub fn builtin_seg2_net() -> &'static SegNetV2 {
    BUILTIN_SEG2_NET.get_or_init(|| {
        SegNetV2::from_bytes(BUILTIN_SEG2_BYTES)
            .expect("built-in TGrid-AcouSeg 2.0 weights must be valid .tgnn v2")
    })
}
