use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use tg_core::acoustic_split::{
    AcousticClass, AcousticSplitInput, F0Frame, PinnedCut, SplitGranularity,
};
use tg_core::model::{
    CollectionFormat, CollectionItem, ContourBox, LinearSeg, SliceOptions, TextGrid,
    TextGridFormat,
};
use tg_core::nn::finetune::{SegFinetuneOptions, VadFinetuneOptions};
use tg_core::nn::{SegFinetuneSession, VadFinetuneSession};
use wasm_bindgen::prelude::*;

fn to_js_err(e: impl ToString) -> JsValue {
    JsValue::from_str(&e.to_string())
}

fn deserialize_sample_rate_u32<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct SampleRateVisitor;

    impl<'de> serde::de::Visitor<'de> for SampleRateVisitor {
        type Value = u32;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a positive integer or finite floating-point sample rate")
        }

        fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            u32::try_from(v).map_err(|_| E::custom(format!("sampleRate out of u32 range: {v}")))
        }

        fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            if v < 0 {
                return Err(E::custom(format!("negative sampleRate: {v}")));
            }
            u32::try_from(v as u64)
                .map_err(|_| E::custom(format!("sampleRate out of u32 range: {v}")))
        }

        fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            if !v.is_finite() || v < 0.0 {
                return Err(E::custom(format!("invalid floating-point sampleRate: {v}")));
            }
            let rounded = v.round();
            if rounded > (u32::MAX as f64) {
                return Err(E::custom(format!("sampleRate out of u32 range: {v}")));
            }
            Ok(rounded as u32)
        }
    }

    deserializer.deserialize_any(SampleRateVisitor)
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeAcousticSplitParams {
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
    #[serde(default)]
    samples_origin_sec: f64,
    xmin: f64,
    xmax: f64,
    granularity: SplitGranularity,
    duration_weights: Vec<f64>,
    #[serde(default)]
    acoustic_classes: Vec<AcousticClass>,
    #[serde(default)]
    f0_frames: Option<Vec<F0Frame>>,
    #[serde(default)]
    use_nn: Option<bool>,
    #[serde(default)]
    pause_after_indices: Vec<usize>,
    #[serde(default)]
    pinned_cuts: Vec<PinnedCut>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeSessionAcousticSplitParams {
    xmin: f64,
    xmax: f64,
    granularity: SplitGranularity,
    duration_weights: Vec<f64>,
    #[serde(default)]
    acoustic_classes: Vec<AcousticClass>,
    #[serde(default)]
    f0_frames: Option<Vec<F0Frame>>,
    #[serde(default)]
    use_nn: Option<bool>,
    #[serde(default)]
    pause_after_indices: Vec<usize>,
    #[serde(default)]
    pinned_cuts: Vec<PinnedCut>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BuiltinNnWeightsStatus {
    seg2_loaded: bool,
    vad1_loaded: bool,
}

#[wasm_bindgen]
pub fn register_builtin_seg2_weights(bytes: &[u8]) -> Result<String, JsValue> {
    let meta = tg_core::nn::register_builtin_seg2_weights(bytes).map_err(to_js_err)?;
    serde_json::to_string(&meta).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn register_builtin_vad1_weights(bytes: &[u8]) -> Result<String, JsValue> {
    let meta = tg_core::nn::register_builtin_vad1_weights(bytes).map_err(to_js_err)?;
    serde_json::to_string(&meta).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn has_builtin_seg2_weights() -> bool {
    tg_core::nn::has_builtin_seg2_weights()
}

#[wasm_bindgen]
pub fn has_builtin_vad1_weights() -> bool {
    tg_core::nn::has_builtin_vad1_weights()
}

#[wasm_bindgen]
pub fn get_builtin_nn_weights_status_json() -> String {
    let status = BuiltinNnWeightsStatus {
        seg2_loaded: tg_core::nn::has_builtin_seg2_weights(),
        vad1_loaded: tg_core::nn::has_builtin_vad1_weights(),
    };
    serde_json::to_string(&status)
        .unwrap_or_else(|_| r#"{"seg2Loaded":false,"vad1Loaded":false}"#.to_string())
}

#[wasm_bindgen]
pub fn engine_info_json() -> String {
    serde_json::to_string(&tg_core::engine_info("wasm")).unwrap_or_else(|_| "{}".to_string())
}

#[wasm_bindgen]
pub fn parse_praat_to_json(bytes: &[u8], filename: &str) -> Result<String, JsValue> {
    let doc = tg_core::parse_praat_bytes(bytes, filename).map_err(to_js_err)?;
    serde_json::to_string(&doc).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn parse_praat_with_recovery_json(
    bytes: &[u8],
    filename: Option<String>,
    options_json: Option<String>,
) -> Result<String, JsValue> {
    let fname = filename.unwrap_or_default();
    let opts: tg_core::ParseOptions = match options_json.as_deref().map(str::trim) {
        Some(s) if !s.is_empty() => serde_json::from_str(s).map_err(to_js_err)?,
        _ => tg_core::ParseOptions::default(),
    };
    let outcome = tg_core::parse_praat_with_recovery(bytes, &fname, &opts).map_err(to_js_err)?;
    serde_json::to_string(&outcome).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn parse_textgrid_to_json(bytes: &[u8]) -> Result<String, JsValue> {
    let tg = tg_core::parse_textgrid_bytes(bytes).map_err(to_js_err)?;
    serde_json::to_string(&tg).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn serialize_textgrid_from_json(tg_json: &str, format: &str) -> Result<Vec<u8>, JsValue> {
    let tg: TextGrid = serde_json::from_str(tg_json).map_err(to_js_err)?;
    let fmt = match format {
        "longText" => TextGridFormat::LongText,
        "shortText" => TextGridFormat::ShortText,
        "binary" => TextGridFormat::Binary,
        "chronological" => TextGridFormat::Chronological,
        other => return Err(to_js_err(format!("Unknown TextGrid format: {other}"))),
    };
    tg_core::serialize_textgrid(&tg, fmt).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn serialize_collection_from_json(items_json: &str, format: &str) -> Result<Vec<u8>, JsValue> {
    let items: Vec<CollectionItem> = serde_json::from_str(items_json).map_err(to_js_err)?;
    let fmt = match format {
        "longText" => CollectionFormat::LongText,
        "binary" => CollectionFormat::Binary,
        other => return Err(to_js_err(format!("Unknown Collection format: {other}"))),
    };
    tg_core::serialize_collection(&items, fmt).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn slice_textgrid_json(tg_json: &str, opts_json: &str) -> Result<String, JsValue> {
    let tg: TextGrid = serde_json::from_str(tg_json).map_err(to_js_err)?;
    let opts: SliceOptions = serde_json::from_str(opts_json).map_err(to_js_err)?;
    let sliced = tg_core::slice_textgrid(&tg, &opts);
    serde_json::to_string(&sliced).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn scan_diagnostics_json(tg_json: &str) -> Result<String, JsValue> {
    let tg: TextGrid = serde_json::from_str(tg_json).map_err(to_js_err)?;
    let diags = tg_core::scan_diagnostics(&tg);
    serde_json::to_string(&diags).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn build_zip_store_packed(
    names_json: &str,
    lengths: &[u32],
    flat_data: &[u8],
) -> Result<Vec<u8>, JsValue> {
    let names: Vec<String> = serde_json::from_str(names_json).map_err(to_js_err)?;
    if names.len() != lengths.len() {
        return Err(to_js_err("names and lengths count mismatch"));
    }
    let mut entries: Vec<(&str, &[u8])> = Vec::with_capacity(names.len());
    let mut offset = 0usize;
    for (name, &len) in names.iter().zip(lengths.iter()) {
        let l = len as usize;
        let end = offset
            .checked_add(l)
            .ok_or_else(|| to_js_err("ZIP entry length overflow"))?;
        if end > flat_data.len() {
            return Err(to_js_err("ZIP flat_data truncated"));
        }
        entries.push((name.as_str(), &flat_data[offset..end]));
        offset = end;
    }
    tg_core::zip::try_build_zip_store_slices(&entries).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn decode_praat_trigraphs_json(input: &str) -> Result<String, JsValue> {
    serde_json::to_string(&tg_core::decode_praat_trigraphs(input)).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn encode_praat_trigraphs_json(input: &str) -> Result<String, JsValue> {
    serde_json::to_string(&tg_core::encode_praat_trigraphs(input)).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn has_praat_trigraphs(input: &str) -> bool {
    tg_core::has_praat_trigraphs(input)
}

#[wasm_bindgen]
pub fn get_yunlong_candidates_json(buffer: &str) -> Result<String, JsValue> {
    serde_json::to_string(&tg_core::get_yunlong_candidates(buffer)).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn step_yunlong_char_json(buffer: &str, ch: &str) -> Result<String, JsValue> {
    let c = ch
        .chars()
        .next()
        .ok_or_else(|| to_js_err("Empty character"))?;
    serde_json::to_string(&tg_core::step_yunlong_char(buffer, c)).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn get_praat_matches_json(first_char: &str) -> Result<String, JsValue> {
    let fc = first_char.chars().next();
    serde_json::to_string(&tg_core::get_praat_matches(fc)).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn lookup_ipa_symbol_json(sym: &str) -> Result<String, JsValue> {
    serde_json::to_string(&tg_core::lookup_ipa_symbol(sym)).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn summarize_audio_json(samples: &[f32], sample_rate: u32) -> Result<String, JsValue> {
    let summary = tg_dsp::summarize_pcm_f32(samples, sample_rate).map_err(to_js_err)?;
    serde_json::to_string(&summary).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn summarize_audio_session_json(session_id: u32) -> Result<String, JsValue> {
    let summary = tg_dsp::session_summarize(session_id).map_err(to_js_err)?;
    serde_json::to_string(&summary).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn load_pcm_session_json(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
) -> Result<String, JsValue> {
    let summary = tg_dsp::load_pcm_session(samples, sample_rate, offset).map_err(to_js_err)?;
    serde_json::to_string(&summary).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn load_pcm_session_packed(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
) -> Result<Vec<u8>, JsValue> {
    tg_dsp::load_pcm_session_packed(samples, sample_rate, offset).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn load_pcm_session_lazy_json(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
) -> Result<String, JsValue> {
    let summary =
        tg_dsp::load_pcm_session_lazy(samples, sample_rate, offset).map_err(to_js_err)?;
    serde_json::to_string(&summary).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn load_wav_session_json(bytes: &[u8], offset: f64) -> Result<String, JsValue> {
    let summary = tg_dsp::load_wav_session(bytes, offset).map_err(to_js_err)?;
    serde_json::to_string(&summary).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn load_wav_session_packed(bytes: &[u8], offset: f64) -> Result<Vec<u8>, JsValue> {
    tg_dsp::load_wav_session_packed(bytes, offset).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn load_wav_session_lazy_json(bytes: &[u8], offset: f64) -> Result<String, JsValue> {
    let summary = tg_dsp::load_wav_session_lazy(bytes, offset).map_err(to_js_err)?;
    serde_json::to_string(&summary).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn compute_session_acoustics_json(session_id: u32) -> Result<String, JsValue> {
    let summary = tg_dsp::compute_session_acoustics(session_id).map_err(to_js_err)?;
    serde_json::to_string(&summary).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn compute_session_acoustics_packed(session_id: u32) -> Result<Vec<u8>, JsValue> {
    tg_dsp::compute_session_acoustics_packed(session_id).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn remove_audio_session(session_id: u32) -> bool {
    tg_dsp::remove_audio_session(session_id)
}

#[wasm_bindgen]
pub fn clear_audio_session() {
    tg_dsp::clear_audio_session();
}

/// Returns packed bytes: `[u32 width BE][u32 height BE][rgba...]`.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn render_spectrogram_rgba_packed(
    session_id: u32,
    segs_json: &str,
    band_origin_x: f64,
    band_content_w: f64,
    spec_h: f64,
    max_freq: f64,
    scale: f64,
    dyn_range: f64,
    palette_key: &str,
) -> Result<Vec<u8>, JsValue> {
    let segs: Vec<LinearSeg> = serde_json::from_str(segs_json).map_err(to_js_err)?;
    tg_dsp::session_render_spectrogram_rgba_packed(
        session_id,
        &segs,
        band_origin_x,
        band_content_w,
        spec_h,
        max_freq,
        scale,
        dyn_range,
        palette_key,
    )
    .map_err(to_js_err)
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn compute_band_contours_json(
    session_id: u32,
    segs_json: &str,
    band_origin_x: f64,
    band_content_w: f64,
    max_freq: f64,
    cols: usize,
    rows: usize,
    dyn_range: f64,
    smooth: bool,
    box_json: &str,
    levels: usize,
    palette_key: &str,
) -> Result<String, JsValue> {
    let segs: Vec<LinearSeg> = serde_json::from_str(segs_json).map_err(to_js_err)?;
    let box_rect: ContourBox = serde_json::from_str(box_json).map_err(to_js_err)?;
    let contours = tg_dsp::session_compute_contours(
        session_id,
        &segs,
        band_origin_x,
        band_content_w,
        max_freq,
        cols,
        rows,
        dyn_range,
        smooth,
        box_rect,
        levels,
        palette_key,
    )
    .map_err(to_js_err)?;
    serde_json::to_string(&contours).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn compute_waveform_path(
    session_id: u32,
    segs_json: &str,
    y: f64,
    h: f64,
) -> Result<String, JsValue> {
    let segs: Vec<LinearSeg> = serde_json::from_str(segs_json).map_err(to_js_err)?;
    tg_dsp::session_waveform_path(session_id, &segs, y, h).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn find_zero_crossing(
    session_id: u32,
    t: f64,
    max_window_sec: f64,
) -> Result<f64, JsValue> {
    tg_dsp::session_zero_crossing(session_id, t, max_window_sec).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn align_split_boundaries_json(samples: &[f32], params_json: &str) -> Result<String, JsValue> {
    let params: BridgeAcousticSplitParams = serde_json::from_str(params_json).map_err(to_js_err)?;
    let input = AcousticSplitInput {
        samples,
        sample_rate: params.sample_rate,
        samples_origin_sec: params.samples_origin_sec,
        xmin: params.xmin,
        xmax: params.xmax,
        granularity: params.granularity,
        duration_weights: &params.duration_weights,
        acoustic_classes: &params.acoustic_classes,
        f0_frames: params.f0_frames.as_deref(),
        pause_after_indices: &params.pause_after_indices,
        pinned_cuts: &params.pinned_cuts,
    };
    let use_nn = params.use_nn.unwrap_or(true);
    let out = if use_nn {
        tg_core::nn::try_align_split_boundaries_active(&input).map_err(to_js_err)?
    } else {
        tg_core::align_split_boundaries(&input)
    };
    serde_json::to_string(&out).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn align_split_boundaries_session_json(
    session_id: u32,
    params_json: &str,
) -> Result<String, JsValue> {
    let params: BridgeSessionAcousticSplitParams =
        serde_json::from_str(params_json).map_err(to_js_err)?;
    let use_nn = params.use_nn.unwrap_or(true);
    let out = tg_dsp::session_align_split_boundaries(
        session_id,
        params.xmin,
        params.xmax,
        params.granularity,
        &params.duration_weights,
        &params.acoustic_classes,
        params.f0_frames.as_deref(),
        use_nn,
        &params.pause_after_indices,
        &params.pinned_cuts,
    )
    .map_err(to_js_err)?;
    serde_json::to_string(&out).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn detect_speech_segments_nn_json(
    samples: &[f32],
    sample_rate: u32,
    params_json: &str,
) -> Result<String, JsValue> {
    let params: tg_core::nn::VadParams = if params_json.trim().is_empty() {
        tg_core::nn::VadParams::default()
    } else {
        serde_json::from_str(params_json).map_err(to_js_err)?
    };
    let segs = tg_core::nn::try_detect_speech_segments_active(samples, sample_rate, &params)
        .map_err(to_js_err)?;
    serde_json::to_string(&segs).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn detect_speech_segments_nn_session_json(
    session_id: u32,
    params_json: &str,
) -> Result<String, JsValue> {
    let params: tg_core::nn::VadParams = if params_json.trim().is_empty() {
        tg_core::nn::VadParams::default()
    } else {
        serde_json::from_str(params_json).map_err(to_js_err)?
    };
    let segs =
        tg_dsp::session_detect_speech_segments_nn(session_id, &params).map_err(to_js_err)?;
    serde_json::to_string(&segs).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn extract_vad_posteriors_chunk_json(
    session_id: u32,
    start_sec: f64,
    end_sec: f64,
) -> Result<String, JsValue> {
    let win = tg_dsp::session_pcm_window(session_id, start_sec, end_sec, 2.0).map_err(to_js_err)?;
    let track = tg_core::nn::hybrid::try_extract_vad_posteriors_nn_window_with_profile(
        &win.samples,
        win.sample_rate,
        win.pad_origin_sec,
        win.start_sec,
        win.end_sec,
        Some(win.global_profile),
    )
    .map_err(to_js_err)?;
    serde_json::to_string(&track).map_err(to_js_err)
}

/// Binary LE layout: `[u32 hop_ms][u32 num_frames][f64 origin_sec][u8*N p_vad][u8*N p_obstruent][u8*N p_stop_cl]`
/// (`16 + 3*N` bytes, avoiding JSON integer-array serialization overhead).
#[wasm_bindgen]
pub fn extract_vad_posteriors_chunk_packed(
    session_id: u32,
    start_sec: f64,
    end_sec: f64,
) -> Result<Vec<u8>, JsValue> {
    let win = tg_dsp::session_pcm_window(session_id, start_sec, end_sec, 2.0).map_err(to_js_err)?;
    let track = tg_core::nn::hybrid::try_extract_vad_posteriors_nn_window_with_profile(
        &win.samples,
        win.sample_rate,
        win.pad_origin_sec,
        win.start_sec,
        win.end_sec,
        Some(win.global_profile),
    )
    .map_err(to_js_err)?;
    let n = track
        .num_frames
        .min(track.p_vad.len())
        .min(track.p_obstruent.len())
        .min(track.p_stop_cl.len());
    let n_u32 = u32::try_from(n).map_err(|_| to_js_err("VAD posterior frame count exceeds u32"))?;
    let mut out = Vec::with_capacity(16 + n * 3);
    out.extend_from_slice(&track.hop_ms.to_le_bytes());
    out.extend_from_slice(&n_u32.to_le_bytes());
    out.extend_from_slice(&track.origin_sec.to_le_bytes());
    out.extend_from_slice(&track.p_vad[..n]);
    out.extend_from_slice(&track.p_obstruent[..n]);
    out.extend_from_slice(&track.p_stop_cl[..n]);
    Ok(out)
}

#[wasm_bindgen]
pub fn extract_vad_posteriors_pcm_json(
    samples: &[f32],
    sample_rate: u32,
    origin_sec: f64,
) -> Result<String, JsValue> {
    let track = tg_core::nn::hybrid::try_extract_vad_posteriors_nn(samples, sample_rate, origin_sec)
        .map_err(to_js_err)?;
    serde_json::to_string(&track).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn extract_acoustic_snap_peaks_json(
    samples: &[f32],
    sample_rate: u32,
    samples_origin_sec: f64,
    xmin: f64,
    xmax: f64,
) -> Result<String, JsValue> {
    let peaks = tg_core::nn::try_extract_acoustic_snap_peaks(
        samples,
        sample_rate,
        samples_origin_sec,
        xmin,
        xmax,
    )
    .map_err(to_js_err)?;
    serde_json::to_string(&peaks).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn extract_acoustic_snap_peaks_session_json(
    session_id: u32,
    xmin: f64,
    xmax: f64,
) -> Result<String, JsValue> {
    let peaks = tg_dsp::session_extract_acoustic_snap_peaks(session_id, xmin, xmax)
        .map_err(to_js_err)?;
    serde_json::to_string(&peaks).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn snap_acoustic_boundary_json(
    samples: &[f32],
    sample_rate: u32,
    samples_origin_sec: f64,
    target_time_sec: f64,
    window_sec: f64,
) -> Result<String, JsValue> {
    let res = tg_core::nn::try_snap_boundary_to_acoustic_edge(
        samples,
        sample_rate,
        samples_origin_sec,
        target_time_sec,
        window_sec,
    )
    .map_err(to_js_err)?;
    serde_json::to_string(&res).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn snap_acoustic_boundary_session_json(
    session_id: u32,
    target_time_sec: f64,
    window_sec: f64,
) -> Result<String, JsValue> {
    let res = tg_dsp::session_snap_acoustic_boundary(session_id, target_time_sec, window_sec)
        .map_err(to_js_err)?;
    serde_json::to_string(&res).map_err(to_js_err)
}

// =========================================================================
// Runtime ModelRegistry Hot-Swap & On-Device Incremental Fine-Tuning
// =========================================================================

enum FinetuneSessionKind {
    Seg(SegFinetuneSession),
    Vad(VadFinetuneSession),
}

struct FinetuneSessionSlot {
    inner: FinetuneSessionKind,
    accumulated_valid_frames: usize,
}

static FINETUNE_SESSIONS: OnceLock<Mutex<HashMap<u32, FinetuneSessionSlot>>> = OnceLock::new();
static NEXT_FINETUNE_SESSION_ID: AtomicU32 = AtomicU32::new(1);

fn finetune_sessions() -> &'static Mutex<HashMap<u32, FinetuneSessionSlot>> {
    FINETUNE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeSampleStats {
    frames: usize,
    duration_sec: f64,
    phone_boundaries: usize,
    syl_boundaries: usize,
    speech_sec: f64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgePrepareSummary {
    total_samples: usize,
    train_samples: usize,
    val_samples: usize,
    total_frames: usize,
    speech_sec: f64,
    boundary_count: usize,
    before_score: f64,
    total_epochs: usize,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeEpochMetrics {
    epoch: usize,
    total_epochs: usize,
    train_loss: f32,
    val_score: f64,
    best_val_score: f64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeFinetuneFinishMeta {
    before_score: f64,
    after_score: f64,
    speech_sec: f64,
    boundary_count: usize,
    file_count: usize,
    improved: bool,
}

fn to_bridge_sample_stats(
    s: tg_core::nn::SampleStats,
    pcm_len: usize,
    sample_rate: u32,
) -> BridgeSampleStats {
    let duration_sec = if sample_rate > 0 && pcm_len > 0 {
        (pcm_len as f64) / (sample_rate as f64)
    } else {
        (s.num_frames as f64) * 0.010
    };
    BridgeSampleStats {
        frames: s.num_frames,
        duration_sec,
        phone_boundaries: s.phone_boundary_count,
        syl_boundaries: s.syl_boundary_count,
        speech_sec: s.speech_sec,
    }
}

fn to_bridge_prepare_summary(
    s: tg_core::nn::PrepareSummary,
    accumulated_valid_frames: usize,
) -> BridgePrepareSummary {
    let split_frames = s.train_frames.saturating_add(s.val_frames);
    BridgePrepareSummary {
        total_samples: s.total_samples,
        train_samples: s.train_samples,
        val_samples: s.val_samples,
        // Include guard isolation frames carved out between train and validation windows.
        total_frames: accumulated_valid_frames.max(split_frames),
        speech_sec: s.speech_sec,
        boundary_count: s.boundary_count,
        before_score: s.before_score,
        total_epochs: s.total_epochs,
    }
}

fn to_bridge_epoch_metrics(m: tg_core::nn::EpochStepMetrics) -> BridgeEpochMetrics {
    BridgeEpochMetrics {
        epoch: m.epoch,
        total_epochs: m.total_epochs,
        train_loss: m.train_loss,
        val_score: m.val_score,
        best_val_score: m.best_val_score,
    }
}

#[wasm_bindgen]
pub fn set_active_seg_model_bytes(profile_id: &str, bytes: &[u8]) -> Result<String, JsValue> {
    let meta = tg_core::nn::set_active_seg2_model_bytes(profile_id.to_string(), bytes)
        .map_err(to_js_err)?;
    serde_json::to_string(&meta).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn set_active_vad_model_bytes(profile_id: &str, bytes: &[u8]) -> Result<String, JsValue> {
    let meta = tg_core::nn::set_active_vad2_model_bytes(profile_id.to_string(), bytes)
        .map_err(to_js_err)?;
    serde_json::to_string(&meta).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn reset_builtin_model(kind: &str) -> Result<(), JsValue> {
    match kind {
        "seg" => {
            tg_core::nn::reset_active_seg2_model();
            Ok(())
        }
        "vad" => {
            tg_core::nn::reset_active_vad2_model();
            Ok(())
        }
        other => Err(to_js_err(format!("Unknown model kind: {other}"))),
    }
}

#[wasm_bindgen]
pub fn inspect_tgnn_bytes(bytes: &[u8]) -> Result<String, JsValue> {
    let meta = tg_core::nn::inspect_tgnn_bytes(bytes).map_err(to_js_err)?;
    serde_json::to_string(&meta).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn get_active_models_info() -> Result<String, JsValue> {
    let info = tg_core::nn::active_models_info();
    serde_json::to_string(&info).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn finetune_create_session(kind: &str, config_json: &str) -> Result<u32, JsValue> {
    let inner = match kind {
        "seg" => {
            let opts: SegFinetuneOptions = if config_json.trim().is_empty() {
                SegFinetuneOptions::default()
            } else {
                serde_json::from_str(config_json).map_err(to_js_err)?
            };
            FinetuneSessionKind::Seg(SegFinetuneSession::from_options(opts).map_err(to_js_err)?)
        }
        "vad" => {
            let opts: VadFinetuneOptions = if config_json.trim().is_empty() {
                VadFinetuneOptions::default()
            } else {
                serde_json::from_str(config_json).map_err(to_js_err)?
            };
            FinetuneSessionKind::Vad(VadFinetuneSession::from_options(opts).map_err(to_js_err)?)
        }
        other => return Err(to_js_err(format!("Unknown finetune kind: {other}"))),
    };

    let mut guard = finetune_sessions()
        .lock()
        .map_err(|_| to_js_err("finetune session lock poisoned"))?;
    let mut id = NEXT_FINETUNE_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    while id == 0 || guard.contains_key(&id) {
        id = NEXT_FINETUNE_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    }
    guard.insert(
        id,
        FinetuneSessionSlot {
            inner,
            accumulated_valid_frames: 0,
        },
    );
    Ok(id)
}

#[wasm_bindgen]
pub fn finetune_add_sample_pcm(
    session_id: u32,
    pcm: &[f32],
    sample_rate: u32,
    phone_bounds_sec: &[f64],
    syl_bounds_sec: &[f64],
    speech_spans_json: &str,
) -> Result<String, JsValue> {
    let speech_spans: Vec<(f64, f64)> = if speech_spans_json.trim().is_empty() {
        Vec::new()
    } else {
        serde_json::from_str(speech_spans_json).map_err(to_js_err)?
    };

    let mut guard = finetune_sessions()
        .lock()
        .map_err(|_| to_js_err("finetune session lock poisoned"))?;
    let slot = guard
        .get_mut(&session_id)
        .ok_or_else(|| to_js_err(format!("Finetune session not found: {session_id}")))?;

    let stats = match &mut slot.inner {
        FinetuneSessionKind::Seg(sess) => sess
            .add_sample(
                pcm,
                sample_rate,
                phone_bounds_sec,
                syl_bounds_sec,
                &speech_spans,
            )
            .map_err(to_js_err)?,
        FinetuneSessionKind::Vad(sess) => sess
            .add_sample(pcm, sample_rate, &speech_spans)
            .map_err(to_js_err)?,
    };
    slot.accumulated_valid_frames = slot
        .accumulated_valid_frames
        .saturating_add(stats.valid_frames);

    serde_json::to_string(&to_bridge_sample_stats(stats, pcm.len(), sample_rate)).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn finetune_add_sample_session(
    finetune_session_id: u32,
    audio_session_id: u32,
    phone_bounds_sec: &[f64],
    syl_bounds_sec: &[f64],
    speech_spans_json: &str,
) -> Result<String, JsValue> {
    let speech_spans: Vec<(f64, f64)> = if speech_spans_json.trim().is_empty() {
        Vec::new()
    } else {
        serde_json::from_str(speech_spans_json).map_err(to_js_err)?
    };

    tg_dsp::session_with_pcm(audio_session_id, |pcm, sample_rate, _offset| {
        let mut guard = finetune_sessions()
            .lock()
            .map_err(|_| to_js_err("finetune session lock poisoned"))?;
        let slot = guard.get_mut(&finetune_session_id).ok_or_else(|| {
            to_js_err(format!("Finetune session not found: {finetune_session_id}"))
        })?;

        let stats = match &mut slot.inner {
            FinetuneSessionKind::Seg(sess) => sess
                .add_sample(
                    pcm,
                    sample_rate,
                    phone_bounds_sec,
                    syl_bounds_sec,
                    &speech_spans,
                )
                .map_err(to_js_err)?,
            FinetuneSessionKind::Vad(sess) => sess
                .add_sample(pcm, sample_rate, &speech_spans)
                .map_err(to_js_err)?,
        };
        slot.accumulated_valid_frames = slot
            .accumulated_valid_frames
            .saturating_add(stats.valid_frames);

        serde_json::to_string(&to_bridge_sample_stats(stats, pcm.len(), sample_rate))
            .map_err(to_js_err)
    })
    .map_err(to_js_err)?
}

#[wasm_bindgen]
pub fn finetune_prepare_session(session_id: u32) -> Result<String, JsValue> {
    let mut guard = finetune_sessions()
        .lock()
        .map_err(|_| to_js_err("finetune session lock poisoned"))?;
    let slot = guard
        .get_mut(&session_id)
        .ok_or_else(|| to_js_err(format!("Finetune session not found: {session_id}")))?;

    let summary = match &mut slot.inner {
        FinetuneSessionKind::Seg(sess) => sess.prepare().map_err(to_js_err)?,
        FinetuneSessionKind::Vad(sess) => sess.prepare().map_err(to_js_err)?,
    };

    serde_json::to_string(&to_bridge_prepare_summary(
        summary,
        slot.accumulated_valid_frames,
    ))
    .map_err(to_js_err)
}

#[wasm_bindgen]
pub fn finetune_step_epoch(session_id: u32) -> Result<String, JsValue> {
    let mut guard = finetune_sessions()
        .lock()
        .map_err(|_| to_js_err("finetune session lock poisoned"))?;
    let slot = guard
        .get_mut(&session_id)
        .ok_or_else(|| to_js_err(format!("Finetune session not found: {session_id}")))?;

    let metrics = match &mut slot.inner {
        FinetuneSessionKind::Seg(sess) => sess.step_epoch().map_err(to_js_err)?,
        FinetuneSessionKind::Vad(sess) => sess.step_epoch().map_err(to_js_err)?,
    };

    serde_json::to_string(&to_bridge_epoch_metrics(metrics)).map_err(to_js_err)
}

/// Returns packed bytes: `[u32 meta_json_len LE][meta_json utf-8][tgnn_bytes...]`.
/// Unified Little-Endian header matching `src-tauri`'s `pack_binary_frame`.
#[wasm_bindgen]
pub fn finetune_finish_session(session_id: u32, model_tag: &str) -> Result<Vec<u8>, JsValue> {
    let guard = finetune_sessions()
        .lock()
        .map_err(|_| to_js_err("finetune session lock poisoned"))?;
    let slot = guard
        .get(&session_id)
        .ok_or_else(|| to_js_err(format!("Finetune session not found: {session_id}")))?;

    let output = match &slot.inner {
        FinetuneSessionKind::Seg(sess) => sess.finish(model_tag).map_err(to_js_err)?,
        FinetuneSessionKind::Vad(sess) => sess.finish(model_tag).map_err(to_js_err)?,
    };

    let meta = BridgeFinetuneFinishMeta {
        before_score: output.before_score,
        after_score: output.after_score,
        speech_sec: output.speech_sec,
        boundary_count: output.boundary_count,
        file_count: output.file_count,
        improved: output.improved,
    };
    let meta_bytes = serde_json::to_vec(&meta).map_err(to_js_err)?;
    let meta_len = u32::try_from(meta_bytes.len())
        .map_err(|_| to_js_err("finetune finish metadata too large"))?;

    let mut packed = Vec::with_capacity(4 + meta_bytes.len() + output.tgnn_bytes.len());
    packed.extend_from_slice(&meta_len.to_le_bytes());
    packed.extend_from_slice(&meta_bytes);
    packed.extend_from_slice(&output.tgnn_bytes);
    Ok(packed)
}

#[wasm_bindgen]
pub fn finetune_drop_session(session_id: u32) -> bool {
    if let Ok(mut guard) = finetune_sessions().lock() {
        guard.remove(&session_id).is_some()
    } else {
        false
    }
}
