pub mod features;
pub mod features_v2;
pub mod features_v3;
pub mod finetune;
pub mod hybrid;
pub mod tgnn;
pub mod tgnn_v2;
pub mod tgnn_v3;

use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock, RwLock};

pub use features::{extract_features, resample_to_16k, AcousticFeatures, FEATURE_DIM};
pub use features_v2::{
    extract_features_v2, extract_features_v2_from_clean_16k, extract_features_v2_with_noise_cap,
    prescan_global_energy_profile, AcousticFeaturesV2, GlobalEnergyProfile, FEATURE_DIM_V2,
    NUM_MEL_BANDS_V2,
};
pub use features_v3::{
    extract_features_v3, extract_features_v3_from_clean_16k, extract_features_v3_with_prescan,
    AcousticFeaturesV3, FEATURE_DIM_V3, NUM_MEL_BANDS_V3, WIN_SAMPLES_V3,
};
pub use finetune::{
    EpochStepMetrics, FinetuneIntensity, FinetuneOutput, PrepareSummary, SampleStats,
    SegFinetuneConfig, SegFinetuneSession, VadFinetuneConfig, VadFinetuneSession,
};
pub use hybrid::{
    align_split_boundaries_active, align_split_boundaries_hybrid, align_split_boundaries_seg_v2,
    align_split_boundaries_seg_v3, detect_speech_segments_active, detect_speech_segments_dsp,
    detect_speech_segments_nn, detect_speech_segments_vad_v2, extract_acoustic_snap_peaks,
    extract_acoustic_snap_peaks_seg_v2, extract_acoustic_snap_peaks_seg_v3,
    extract_acoustic_snap_peaks_with_model, extract_vad_posteriors_nn,
    extract_vad_posteriors_nn_window, extract_vad_posteriors_nn_window_with_profile,
    extract_vad_posteriors_v2_window_with_model, extract_vad_posteriors_v2_with_model,
    snap_boundary_to_acoustic_edge, snap_boundary_to_acoustic_edge_seg_v2,
    snap_boundary_to_acoustic_edge_seg_v3, snap_boundary_to_acoustic_edge_with_model,
    try_align_split_boundaries_active, try_detect_speech_segments_active,
    try_extract_acoustic_snap_peaks, try_extract_vad_posteriors_nn,
    try_extract_vad_posteriors_nn_window_with_profile, try_snap_boundary_to_acoustic_edge,
    AcousticSnapKind, AcousticSnapPeak, AcousticSnapResult, VadParams, VadPosteriorTrack,
    VadSegment,
};
pub use tgnn::{
    crc32_ieee, decode_logits, MicroSegNet, MicroSegPosteriors, TgnnError, TgnnHeader,
    TGNN_HEADER_BYTES, TGNN_MAGIC, TGNN_TOTAL_BYTES,
};
pub use tgnn_v2::{
    decode_seg_v2_logits, decode_vad_v2_logits, LayerDescV2, LayerWeightsF32, SegHeadWeightsF32,
    SegNetV2, SegV2Posteriors, VadHeadWeightsF32, VadNetV2, VadV2Posteriors, SEG_V2_ATTR_DIM,
    SEG_V2_OUT_DIM, TGNN_ARCH_SEG_V2, TGNN_ARCH_VAD_V2, TGNN_VERSION_V2,
};
pub use tgnn_v3::{
    decode_seg_v3_logits, f16_to_f32, f32_to_f16, pack_tgnn_v3_bytes, LayerDescV3,
    SegNetV3, SegV3HeadWeightsF32, SegV3Output, TgnnHeaderV3, SEG_V3_ARCH_ID, SEG_V3_ATTR_DIM,
    SEG_V3_IN_DIM, SEG_V3_MANNER_DIM, SEG_V3_MAX_BYTES, SEG_V3_OUT_DIM, TGNN_ARCH_SEG_V3,
    TGNN_VERSION_V3,
};

pub const ERR_NN_WEIGHTS_NOT_LOADED_SEG2: &str = "NN_WEIGHTS_NOT_LOADED:seg2";
pub const ERR_NN_WEIGHTS_NOT_LOADED_SEG3: &str = "NN_WEIGHTS_NOT_LOADED:seg3";
pub const ERR_NN_WEIGHTS_NOT_LOADED_VAD1: &str = "NN_WEIGHTS_NOT_LOADED:vad1";

pub const BUILTIN_SEG3_FILENAME: &str = "tgrid-seg-3.0.tgnn";
pub const BUILTIN_SEG2_FILENAME: &str = "tgrid-seg-2.0.tgnn";
pub const BUILTIN_VAD1_FILENAME: &str = "tgrid-vad-1.0.tgnn";

/// Embedded `TGrid-VAD 1.0` int8 quantized dual-anchor BiGRU voice activity detection weights
/// (only compiled into the binary when the optional `embed-nn-weights` feature is enabled).
#[cfg(feature = "embed-nn-weights")]
pub const BUILTIN_VAD2_BYTES: &[u8] = include_bytes!("weights/tgrid-vad-1.0.tgnn");

/// Embedded `TGrid-AcouSeg 2.0` int8 quantized multi-head acoustic segmentation weights
/// (legacy v2 fallback; only compiled into the binary when `embed-nn-weights` is enabled).
#[cfg(feature = "embed-nn-weights")]
pub const BUILTIN_SEG2_BYTES: &[u8] = include_bytes!("weights/tgrid-seg-2.0.tgnn");

/// Embedded `TGrid-Seg 3.0` (`SegNetV3-BiGRU-Pro`) quantized multi-head acoustic segmentation weights
/// (default built-in seg model when the optional `embed-nn-weights` feature is enabled).
#[cfg(feature = "embed-nn-weights")]
pub const BUILTIN_SEG3_BYTES: &[u8] = include_bytes!("weights/tgrid-seg-3.0.tgnn");

static BUILTIN_VAD2_NET: OnceLock<Arc<VadNetV2>> = OnceLock::new();
static BUILTIN_SEG2_NET: OnceLock<Arc<SegNetV2>> = OnceLock::new();
static BUILTIN_SEG3_NET: OnceLock<Arc<SegNetV3>> = OnceLock::new();

/// Transparent active segmentation model handle supporting both `.tgnn v2` (`SegNetV2`)
/// and `.tgnn v3` (`SegNetV3`).
#[derive(Clone)]
pub enum ActiveSegModel {
    V2(Arc<SegNetV2>),
    V3(Arc<SegNetV3>),
}

impl ActiveSegModel {
    pub fn model_tag(&self) -> &str {
        match self {
            ActiveSegModel::V2(net) => &net.header.model_tag,
            ActiveSegModel::V3(net) => net.tag(),
        }
    }

    pub fn is_v3(&self) -> bool {
        matches!(self, ActiveSegModel::V3(_))
    }
}

#[derive(Default)]
struct ModelRegistry {
    active_seg: Option<(String, ActiveSegModel)>,
    active_vad: Option<(String, Arc<VadNetV2>)>,
}

static MODEL_REGISTRY: OnceLock<RwLock<ModelRegistry>> = OnceLock::new();

fn model_registry() -> &'static RwLock<ModelRegistry> {
    MODEL_REGISTRY.get_or_init(|| RwLock::new(ModelRegistry::default()))
}

fn parse_seg_model_bytes(bytes: &[u8]) -> Result<ActiveSegModel, String> {
    if bytes.len() < TGNN_HEADER_BYTES {
        return Err(TgnnError::InvalidLength {
            expected: TGNN_HEADER_BYTES,
            actual: bytes.len(),
        }
        .to_string());
    }
    if &bytes[0..4] != TGNN_MAGIC {
        return Err(TgnnError::InvalidMagic.to_string());
    }
    let version = u16::from_le_bytes([bytes[4], bytes[5]]);
    let arch_id = u16::from_le_bytes([bytes[6], bytes[7]]);
    match (version, arch_id) {
        (TGNN_VERSION_V3, SEG_V3_ARCH_ID) => {
            let net = SegNetV3::from_bytes(bytes)?;
            Ok(ActiveSegModel::V3(Arc::new(net)))
        }
        (TGNN_VERSION_V2, TGNN_ARCH_SEG_V2) => {
            let net = SegNetV2::from_bytes(bytes).map_err(|e| e.to_string())?;
            Ok(ActiveSegModel::V2(Arc::new(net)))
        }
        (v, _) if v != TGNN_VERSION_V2 && v != TGNN_VERSION_V3 => {
            Err(TgnnError::UnsupportedVersion(v).to_string())
        }
        (_, a) => Err(TgnnError::UnsupportedArch(a).to_string()),
    }
}

/// Validate and register built-in segmentation weights (`.tgnn v2` `arch_id == 3` OR
/// `.tgnn v3` `arch_id == 4`) downloaded/cached at runtime. Idempotent if already registered.
pub fn register_builtin_seg2_weights(bytes: &[u8]) -> Result<ModelProfileMeta, String> {
    let model = parse_seg_model_bytes(bytes)?;
    let meta = ModelProfileMeta {
        profile_id: "builtin".to_string(),
        kind: "seg".to_string(),
        model_tag: model.model_tag().to_string(),
        byte_len: bytes.len(),
    };
    match model {
        ActiveSegModel::V2(net) => {
            let _ = BUILTIN_SEG2_NET.set(net);
        }
        ActiveSegModel::V3(net) => {
            let _ = BUILTIN_SEG3_NET.set(net);
        }
    }
    Ok(meta)
}

/// Version-agnostic alias for [`register_builtin_seg2_weights`] (accepts both `.tgnn v3` and `.tgnn v2`).
pub fn register_builtin_seg_weights(bytes: &[u8]) -> Result<ModelProfileMeta, String> {
    register_builtin_seg2_weights(bytes)
}

/// Validate and register built-in `TGrid-Seg 3.0` (`.tgnn v3`, `arch_id == 4`) weights.
pub fn register_builtin_seg3_weights(bytes: &[u8]) -> Result<ModelProfileMeta, String> {
    let net = SegNetV3::from_bytes(bytes)?;
    let meta = ModelProfileMeta {
        profile_id: "builtin".to_string(),
        kind: "seg".to_string(),
        model_tag: net.tag().to_string(),
        byte_len: bytes.len(),
    };
    let _ = BUILTIN_SEG3_NET.set(Arc::new(net));
    Ok(meta)
}

/// Validate and register the built-in `TGrid-VAD 1.0` (`.tgnn v2`, `arch_id == 2`) weights
/// downloaded/cached at runtime. Idempotent if already registered.
pub fn register_builtin_vad1_weights(bytes: &[u8]) -> Result<ModelProfileMeta, String> {
    let net = VadNetV2::from_bytes(bytes).map_err(|e| e.to_string())?;
    let meta = ModelProfileMeta {
        profile_id: "builtin".to_string(),
        kind: "vad".to_string(),
        model_tag: net.header.model_tag.clone(),
        byte_len: bytes.len(),
    };
    let _ = BUILTIN_VAD2_NET.set(Arc::new(net));
    Ok(meta)
}

/// Returns `true` if built-in segmentation weights (`SegNetV3` or `SegNetV2`) are loaded (or embedded).
pub fn has_builtin_seg2_weights() -> bool {
    #[cfg(feature = "embed-nn-weights")]
    {
        true
    }
    #[cfg(not(feature = "embed-nn-weights"))]
    {
        BUILTIN_SEG3_NET.get().is_some() || BUILTIN_SEG2_NET.get().is_some()
    }
}

/// Returns `true` if built-in `TGrid-Seg 3.0` (`.tgnn v3`) weights are loaded (or embedded).
pub fn has_builtin_seg3_weights() -> bool {
    #[cfg(feature = "embed-nn-weights")]
    {
        true
    }
    #[cfg(not(feature = "embed-nn-weights"))]
    {
        BUILTIN_SEG3_NET.get().is_some()
    }
}

/// Version-agnostic alias for [`has_builtin_seg2_weights`] (`true` if v3 or v2 built-in is loaded).
pub fn has_builtin_seg_weights() -> bool {
    has_builtin_seg2_weights()
}

/// Returns `true` if the built-in `TGrid-VAD 1.0` weights are loaded (or embedded).
pub fn has_builtin_vad1_weights() -> bool {
    #[cfg(feature = "embed-nn-weights")]
    {
        true
    }
    #[cfg(not(feature = "embed-nn-weights"))]
    {
        BUILTIN_VAD2_NET.get().is_some()
    }
}

pub(crate) fn try_builtin_vad2_arc() -> Result<&'static Arc<VadNetV2>, String> {
    if let Some(arc) = BUILTIN_VAD2_NET.get() {
        return Ok(arc);
    }
    #[cfg(feature = "embed-nn-weights")]
    {
        return Ok(BUILTIN_VAD2_NET.get_or_init(|| {
            Arc::new(
                VadNetV2::from_bytes(BUILTIN_VAD2_BYTES)
                    .expect("built-in TGrid-VAD 1.0 weights must be valid .tgnn v2"),
            )
        }));
    }
    #[cfg(not(feature = "embed-nn-weights"))]
    {
        #[cfg(test)]
        {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/nn/weights/tgrid-vad-1.0.tgnn");
            if let Ok(bytes) = std::fs::read(path) {
                if let Ok(net) = VadNetV2::from_bytes(&bytes) {
                    let _ = BUILTIN_VAD2_NET.set(Arc::new(net));
                    if let Some(arc) = BUILTIN_VAD2_NET.get() {
                        return Ok(arc);
                    }
                }
            }
        }
        Err(ERR_NN_WEIGHTS_NOT_LOADED_VAD1.to_string())
    }
}

pub(crate) fn try_builtin_seg2_arc() -> Result<&'static Arc<SegNetV2>, String> {
    if let Some(arc) = BUILTIN_SEG2_NET.get() {
        return Ok(arc);
    }
    #[cfg(feature = "embed-nn-weights")]
    {
        return Ok(BUILTIN_SEG2_NET.get_or_init(|| {
            Arc::new(
                SegNetV2::from_bytes(BUILTIN_SEG2_BYTES)
                    .expect("built-in TGrid-AcouSeg 2.0 weights must be valid .tgnn v2"),
            )
        }));
    }
    #[cfg(not(feature = "embed-nn-weights"))]
    {
        #[cfg(test)]
        {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/nn/weights/tgrid-seg-2.0.tgnn");
            if let Ok(bytes) = std::fs::read(path) {
                if let Ok(net) = SegNetV2::from_bytes(&bytes) {
                    let _ = BUILTIN_SEG2_NET.set(Arc::new(net));
                    if let Some(arc) = BUILTIN_SEG2_NET.get() {
                        return Ok(arc);
                    }
                }
            }
        }
        Err(ERR_NN_WEIGHTS_NOT_LOADED_SEG2.to_string())
    }
}

pub(crate) fn try_builtin_seg3_arc() -> Result<&'static Arc<SegNetV3>, String> {
    if let Some(arc) = BUILTIN_SEG3_NET.get() {
        return Ok(arc);
    }
    #[cfg(feature = "embed-nn-weights")]
    {
        return Ok(BUILTIN_SEG3_NET.get_or_init(|| {
            Arc::new(
                SegNetV3::from_bytes(BUILTIN_SEG3_BYTES)
                    .expect("built-in TGrid-Seg 3.0 weights must be valid .tgnn v3"),
            )
        }));
    }
    #[cfg(not(feature = "embed-nn-weights"))]
    {
        #[cfg(test)]
        {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/nn/weights/tgrid-seg-3.0.tgnn");
            if let Ok(bytes) = std::fs::read(path) {
                if let Ok(net) = SegNetV3::from_bytes(&bytes) {
                    let _ = BUILTIN_SEG3_NET.set(Arc::new(net));
                    if let Some(arc) = BUILTIN_SEG3_NET.get() {
                        return Ok(arc);
                    }
                }
            }
        }
        Err(ERR_NN_WEIGHTS_NOT_LOADED_SEG3.to_string())
    }
}

/// Global zero-overhead read-only singleton for the built-in `TGrid-VAD 1.0` model.
/// Panics if `embed-nn-weights` is disabled and `register_builtin_vad1_weights` has not been called.
pub fn builtin_vad2_net() -> &'static VadNetV2 {
    try_builtin_vad2_arc()
        .expect(ERR_NN_WEIGHTS_NOT_LOADED_VAD1)
        .as_ref()
}

/// Global zero-overhead read-only singleton for the built-in `TGrid-AcouSeg 2.0` boundary model.
/// Panics if `embed-nn-weights` is disabled and `register_builtin_seg2_weights` has not been called.
pub fn builtin_seg2_net() -> &'static SegNetV2 {
    try_builtin_seg2_arc()
        .expect(ERR_NN_WEIGHTS_NOT_LOADED_SEG2)
        .as_ref()
}

/// Global zero-overhead read-only singleton for the built-in `TGrid-Seg 3.0` boundary model.
/// Panics if `embed-nn-weights` is disabled and `register_builtin_seg3_weights` has not been called.
pub fn builtin_seg3_net() -> &'static SegNetV3 {
    try_builtin_seg3_arc()
        .expect(ERR_NN_WEIGHTS_NOT_LOADED_SEG3)
        .as_ref()
}

/// Metadata returned when validating or activating a `.tgnn v2` model profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfileMeta {
    pub profile_id: String,
    pub kind: String,
    pub model_tag: String,
    pub byte_len: usize,
}

/// Snapshot of currently active segmentation and VAD model profiles.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveModelsInfo {
    pub seg_id: String,
    pub seg_tag: String,
    pub vad_id: String,
    pub vad_tag: String,
}

/// Return the currently active segmentation model (`V3` or `V2`), falling back to built-in `V3`
/// if registered/embedded, else built-in `V2`, or `Err("NN_WEIGHTS_NOT_LOADED:seg2")` if none loaded.
pub fn try_active_seg_model() -> Result<ActiveSegModel, String> {
    if let Ok(guard) = model_registry().read() {
        if let Some((_, ref model)) = guard.active_seg {
            return Ok(model.clone());
        }
    }
    if let Ok(v3) = try_builtin_seg3_arc() {
        return Ok(ActiveSegModel::V3(Arc::clone(v3)));
    }
    try_builtin_seg2_arc().map(|v2| ActiveSegModel::V2(Arc::clone(v2)))
}

/// Return an `Arc` handle to the currently active `SegNetV2` (or built-in singleton if loaded),
/// returning `Err("NN_WEIGHTS_NOT_LOADED:seg2")` if neither custom nor built-in v2 weights are loaded.
pub fn try_active_seg2_net() -> Result<Arc<SegNetV2>, String> {
    if let Ok(guard) = model_registry().read() {
        if let Some((_, ActiveSegModel::V2(ref net))) = guard.active_seg {
            return Ok(Arc::clone(net));
        }
    }
    try_builtin_seg2_arc().map(Arc::clone)
}

/// Return an `Arc` handle to the currently active `SegNetV3` if active or registered/embedded as built-in.
pub fn try_active_seg3_net() -> Result<Arc<SegNetV3>, String> {
    if let Ok(guard) = model_registry().read() {
        if let Some((_, ActiveSegModel::V3(ref net))) = guard.active_seg {
            return Ok(Arc::clone(net));
        }
    }
    try_builtin_seg3_arc().map(Arc::clone)
}

/// Return an `Arc` handle to the currently active `VadNetV2` (or built-in singleton if loaded),
/// returning `Err("NN_WEIGHTS_NOT_LOADED:vad1")` if neither custom nor built-in weights are loaded.
pub fn try_active_vad2_net() -> Result<Arc<VadNetV2>, String> {
    if let Ok(guard) = model_registry().read() {
        if let Some((_, ref net)) = guard.active_vad {
            return Ok(Arc::clone(net));
        }
    }
    try_builtin_vad2_arc().map(Arc::clone)
}

/// Return an `Arc` handle to the currently active `SegNetV2` (or built-in singleton if unset).
/// Zero weight copying — only an atomic `Arc::clone`.
pub fn active_seg2_net() -> Arc<SegNetV2> {
    try_active_seg2_net().expect(ERR_NN_WEIGHTS_NOT_LOADED_SEG2)
}

/// Return an `Arc` handle to the currently active `VadNetV2` (or built-in singleton if unset).
/// Zero weight copying — only an atomic `Arc::clone`.
pub fn active_vad2_net() -> Arc<VadNetV2> {
    try_active_vad2_net().expect(ERR_NN_WEIGHTS_NOT_LOADED_VAD1)
}

/// Validate `.tgnn v2` (`arch_id == 3`) OR `.tgnn v3` (`arch_id == 4`) bytes (IEEE CRC32)
/// and hot-swap the active segmentation model in `ModelRegistry`.
pub fn set_active_seg2_model_bytes(
    profile_id: String,
    bytes: &[u8],
) -> Result<ModelProfileMeta, String> {
    let model = parse_seg_model_bytes(bytes)?;
    let meta = ModelProfileMeta {
        profile_id: profile_id.clone(),
        kind: "seg".to_string(),
        model_tag: model.model_tag().to_string(),
        byte_len: bytes.len(),
    };
    let mut guard = model_registry()
        .write()
        .map_err(|_| "model registry lock poisoned".to_string())?;
    guard.active_seg = Some((profile_id, model));
    Ok(meta)
}

/// Version-agnostic alias for [`set_active_seg2_model_bytes`] (accepts both v2 and v3 `.tgnn`).
pub fn set_active_seg_model_bytes(
    profile_id: String,
    bytes: &[u8],
) -> Result<ModelProfileMeta, String> {
    set_active_seg2_model_bytes(profile_id, bytes)
}

/// Validate `.tgnn v2` (`arch_id == 2` & IEEE CRC32) bytes and hot-swap the active `VadNetV2`.
pub fn set_active_vad2_model_bytes(
    profile_id: String,
    bytes: &[u8],
) -> Result<ModelProfileMeta, String> {
    let net = VadNetV2::from_bytes(bytes).map_err(|e| e.to_string())?;
    let meta = ModelProfileMeta {
        profile_id: profile_id.clone(),
        kind: "vad".to_string(),
        model_tag: net.header.model_tag.clone(),
        byte_len: bytes.len(),
    };
    let mut guard = model_registry()
        .write()
        .map_err(|_| "model registry lock poisoned".to_string())?;
    guard.active_vad = Some((profile_id, Arc::new(net)));
    Ok(meta)
}

/// Reset the active segmentation model back to the immutable built-in default (`TGrid-Seg 3.0`, or v2 fallback).
pub fn reset_active_seg2_model() {
    if let Ok(mut guard) = model_registry().write() {
        guard.active_seg = None;
    }
}

/// Version-agnostic alias for [`reset_active_seg2_model`].
pub fn reset_active_seg_model() {
    reset_active_seg2_model();
}

/// Reset the active `VadNetV2` back to the immutable built-in `TGrid-VAD 1.0` model.
pub fn reset_active_vad2_model() {
    if let Ok(mut guard) = model_registry().write() {
        guard.active_vad = None;
    }
}

/// Validate `.tgnn v2` or `.tgnn v3` bytes (CRC32 + architecture + dimensions) and identify
/// whether they are `"seg"` or `"vad"` without mutating the active `ModelRegistry`.
pub fn inspect_tgnn_bytes(bytes: &[u8]) -> Result<ModelProfileMeta, String> {
    if bytes.len() < TGNN_HEADER_BYTES {
        return Err(TgnnError::InvalidLength {
            expected: TGNN_HEADER_BYTES,
            actual: bytes.len(),
        }
        .to_string());
    }
    if &bytes[0..4] != TGNN_MAGIC {
        return Err(TgnnError::InvalidMagic.to_string());
    }
    let version = u16::from_le_bytes([bytes[4], bytes[5]]);
    let arch_id = u16::from_le_bytes([bytes[6], bytes[7]]);
    match (version, arch_id) {
        (TGNN_VERSION_V3, SEG_V3_ARCH_ID) => {
            let net = SegNetV3::from_bytes(bytes)?;
            Ok(ModelProfileMeta {
                profile_id: String::new(),
                kind: "seg".to_string(),
                model_tag: net.tag().to_string(),
                byte_len: bytes.len(),
            })
        }
        (TGNN_VERSION_V2, TGNN_ARCH_SEG_V2) => {
            let net = SegNetV2::from_bytes(bytes).map_err(|e| e.to_string())?;
            Ok(ModelProfileMeta {
                profile_id: String::new(),
                kind: "seg".to_string(),
                model_tag: net.header.model_tag,
                byte_len: bytes.len(),
            })
        }
        (TGNN_VERSION_V2, TGNN_ARCH_VAD_V2) => {
            let net = VadNetV2::from_bytes(bytes).map_err(|e| e.to_string())?;
            Ok(ModelProfileMeta {
                profile_id: String::new(),
                kind: "vad".to_string(),
                model_tag: net.header.model_tag,
                byte_len: bytes.len(),
            })
        }
        (v, _) if v != TGNN_VERSION_V2 && v != TGNN_VERSION_V3 => {
            Err(TgnnError::UnsupportedVersion(v).to_string())
        }
        (_, other) => Err(TgnnError::UnsupportedArch(other).to_string()),
    }
}

/// Return active profile IDs and model tags for both `seg` and `vad`
/// (`"builtin"` when loaded default, `"unloaded"` if external weights have not been registered yet).
pub fn active_models_info() -> ActiveModelsInfo {
    let (default_seg_id, default_seg_tag) = match try_builtin_seg3_arc() {
        Ok(v3) => ("builtin".to_string(), v3.tag().to_string()),
        Err(_) => match try_builtin_seg2_arc() {
            Ok(net) => ("builtin".to_string(), net.header.model_tag.clone()),
            Err(_) => ("unloaded".to_string(), String::new()),
        },
    };
    let (default_vad_id, default_vad_tag) = match try_builtin_vad2_arc() {
        Ok(net) => ("builtin".to_string(), net.header.model_tag.clone()),
        Err(_) => ("unloaded".to_string(), String::new()),
    };
    if let Ok(guard) = model_registry().read() {
        let (seg_id, seg_tag) = match guard.active_seg {
            Some((ref id, ref model)) => (id.clone(), model.model_tag().to_string()),
            None => (default_seg_id, default_seg_tag),
        };
        let (vad_id, vad_tag) = match guard.active_vad {
            Some((ref id, ref net)) => (id.clone(), net.header.model_tag.clone()),
            None => (default_vad_id, default_vad_tag),
        };
        return ActiveModelsInfo {
            seg_id,
            seg_tag,
            vad_id,
            vad_tag,
        };
    }
    ActiveModelsInfo {
        seg_id: default_seg_id,
        seg_tag: default_seg_tag,
        vad_id: default_vad_id,
        vad_tag: default_vad_tag,
    }
}
