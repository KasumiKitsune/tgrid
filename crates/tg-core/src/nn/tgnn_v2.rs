use crate::nn::features_v2::{
    extract_features_v2, extract_features_v2_with_noise_cap, AcousticFeaturesV2,
    GlobalEnergyProfile, FEATURE_DIM_V2,
};
use crate::nn::tgnn::{crc32_ieee, TgnnError, TgnnHeader, TGNN_HEADER_BYTES, TGNN_MAGIC};

pub const TGNN_VERSION_V2: u16 = 2;
pub const TGNN_ARCH_VAD_V2: u16 = 2;
pub const TGNN_ARCH_SEG_V2: u16 = 3;
pub const TGNN_LAYER_DESC_V2_BYTES: usize = 20;
pub const VAD_V2_OUT_SUBFRAME_DIM: usize = 6; // 2 subframes x [p_vad, p_obstruent, p_stop_cl]
pub const VAD_V2_OUT_FRAME_DIM: usize = 3;
/// `TGrid-Seg 2.0` 100 Hz output logits per frame:
///   [0..2]:   5 ms sub-frame phone boundary logits (+2.5 ms, +7.5 ms)
///   [2]:      10 ms syllable boundary logit
///   [3..11]:  8-class acoustic manner logits
///   [11..16]: 5 continuous cross-lingual articulatory attribute logits
///             [voicing, frication, occlusion, nasality, sonority]
pub const SEG_V2_OUT_DIM: usize = 16;
pub const SEG_V2_ATTR_DIM: usize = 5;

pub const OP_POINTWISE_1D: u8 = 0;
pub const OP_DEPTHWISE_1D: u8 = 1;
pub const OP_CONV_1D: u8 = 2;
pub const OP_LOCAL_SE: u8 = 3;
pub const OP_BIGRU: u8 = 4;
/// Pointwise Conv1d reading `[cur_buf (c_cur), skip_buf (c_skip)]` where `desc.c_in = c_cur + c_skip`.
pub const OP_CONCAT_SKIP_PW: u8 = 5;

pub const ACT_IDENTITY: u8 = 0;
pub const ACT_RELU6: u8 = 1;
pub const ACT_SILU: u8 = 2;
pub const ACT_HARDSWISH: u8 = 3;

pub const RES_NONE: u8 = 0;
pub const RES_PUSH_AND_KEEP: u8 = 1;
pub const RES_POP_AND_ADD: u8 = 2;
pub const RES_WRAP_RESIDUAL: u8 = 3;
/// Like `RES_POP_AND_ADD`, plus saves the post-residual output into `skip_buf`.
pub const RES_POP_ADD_AND_SAVE_SKIP: u8 = 4;
/// Saves this layer's output into `trunk_buf` for multi-head fan-out.
pub const RES_SAVE_TRUNK: u8 = 5;
/// Reads this layer's input from `trunk_buf` (start of a decoupled head).
pub const RES_HEAD_START: u8 = 6;
/// Appends this layer's `[T, c_out]` output into the concatenated multi-head logits buffer.
pub const RES_HEAD_EMIT: u8 = 7;

#[derive(Debug, Clone, Copy)]
pub struct LayerDescV2 {
    pub op_kind: u8,
    pub act_kind: u8,
    pub res_mode: u8,
    pub kernel: u8,
    pub stride: u16,
    pub dilation: u16,
    pub c_in: u16,
    pub c_out: u16,
    pub param_idx: u32,
    pub weight_off: u32,
}

impl LayerDescV2 {
    /// Actual output channel count produced by this layer.
    #[inline]
    pub fn out_channels(&self) -> usize {
        match self.op_kind {
            OP_LOCAL_SE => self.c_in as usize,
            OP_BIGRU => (self.c_out as usize) * 2,
            _ => self.c_out as usize,
        }
    }
}

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn read_f32_le(bytes: &[u8], off: usize) -> f32 {
    f32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline(always)]
fn sigmoid_f64(x: f64) -> f64 {
    1.0 / (1.0 + (-x).exp())
}

#[inline(always)]
fn sigmoid_f32(x: f32) -> f32 {
    1.0 / (1.0 + (-x).exp())
}

#[inline(always)]
fn apply_act(v: f32, act_kind: u8) -> f32 {
    match act_kind {
        ACT_RELU6 => v.clamp(0.0, 6.0),
        ACT_SILU => v * sigmoid_f32(v),
        ACT_HARDSWISH => v * (v + 3.0).clamp(0.0, 6.0) * (1.0 / 6.0),
        _ => v,
    }
}

/// Dequantized FP32 weights and biases for a single Conv1d or Pointwise1d layer.
/// Weight layout matches `.tgnn v2`:
/// - `OP_POINTWISE_1D` (`kernel = 1`): `[c_out, c_in]` row-major
/// - `OP_CONV_1D`: `[c_out, kernel, c_in]` row-major (row stride = `kernel * c_in`)
#[derive(Debug, Clone)]
pub struct LayerWeightsF32 {
    pub c_in: usize,
    pub c_out: usize,
    pub kernel: usize,
    pub weights: Vec<f32>,
    pub biases: Vec<f32>,
}

impl LayerWeightsF32 {
    pub fn all_finite(&self) -> bool {
        self.weights.iter().all(|v| v.is_finite()) && self.biases.iter().all(|v| v.is_finite())
    }
}

/// Dequantized FP32 head weights for `VadNetV2` (`head_hid` 128->64 + `head_out` 64->6).
#[derive(Debug, Clone)]
pub struct VadHeadWeightsF32 {
    pub head_hid: LayerWeightsF32,
    pub head_out: LayerWeightsF32,
}

impl VadHeadWeightsF32 {
    pub fn all_finite(&self) -> bool {
        self.head_hid.all_finite() && self.head_out.all_finite()
    }
}

/// Dequantized FP32 head weights for all 3 decoupled heads of `SegNetV2`.
#[derive(Debug, Clone)]
pub struct SegHeadWeightsF32 {
    pub head_phone_0: LayerWeightsF32,  // Conv1d k=3: [96, 3, 144]
    pub head_phone_1: LayerWeightsF32,  // PW k=1:     [2, 96]
    pub head_syl_0: LayerWeightsF32,    // Conv1d k=3: [64, 3, 144]
    pub head_syl_1: LayerWeightsF32,    // PW k=1:     [1, 64]
    pub head_manner_0: LayerWeightsF32, // PW k=1:     [96, 144]
    pub head_manner_1: LayerWeightsF32, // PW k=1:     [13, 96]
}

impl SegHeadWeightsF32 {
    pub fn all_finite(&self) -> bool {
        self.head_phone_0.all_finite()
            && self.head_phone_1.all_finite()
            && self.head_syl_0.all_finite()
            && self.head_syl_1.all_finite()
            && self.head_manner_0.all_finite()
            && self.head_manner_1.all_finite()
    }
}

fn layer_param_and_weight_span(
    desc: &LayerDescV2,
    layer_idx: usize,
) -> Result<((usize, usize), (usize, usize)), TgnnError> {
    let ci = desc.c_in as usize;
    let co = desc.c_out as usize;
    let (p_needed, w_needed) = match desc.op_kind {
        OP_POINTWISE_1D | OP_CONCAT_SKIP_PW => {
            if ci == 0 || co == 0 {
                return Err(TgnnError::InvalidLayerDesc(layer_idx));
            }
            (
                co,
                ci.checked_mul(co)
                    .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?,
            )
        }
        OP_DEPTHWISE_1D => {
            if ci == 0 || ci != co || desc.kernel == 0 || desc.kernel.is_multiple_of(2) || desc.stride == 0 {
                return Err(TgnnError::InvalidLayerDesc(layer_idx));
            }
            (
                co,
                (desc.kernel as usize)
                    .checked_mul(co)
                    .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?,
            )
        }
        OP_CONV_1D => {
            if ci == 0 || co == 0 || desc.kernel == 0 || desc.kernel.is_multiple_of(2) || desc.stride == 0 {
                return Err(TgnnError::InvalidLayerDesc(layer_idx));
            }
            let w = co
                .checked_mul(desc.kernel as usize)
                .and_then(|v| v.checked_mul(ci))
                .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?;
            (co, w)
        }
        OP_LOCAL_SE => {
            if ci == 0 || co == 0 || desc.kernel == 0 || desc.kernel.is_multiple_of(2) {
                return Err(TgnnError::InvalidLayerDesc(layer_idx));
            }
            let p = co
                .checked_add(ci)
                .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?;
            let w = ci
                .checked_mul(co)
                .and_then(|v| v.checked_mul(2))
                .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?;
            (p, w)
        }
        OP_BIGRU => {
            if ci == 0 || co == 0 {
                return Err(TgnnError::InvalidLayerDesc(layer_idx));
            }
            let p = co
                .checked_mul(12)
                .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?;
            let w = ci
                .checked_add(co)
                .and_then(|s| s.checked_mul(co))
                .and_then(|v| v.checked_mul(6))
                .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?;
            (p, w)
        }
        _ => return Err(TgnnError::InvalidLayerDesc(layer_idx)),
    };
    let p_idx =
        usize::try_from(desc.param_idx).map_err(|_| TgnnError::InvalidLayerDesc(layer_idx))?;
    let w_off =
        usize::try_from(desc.weight_off).map_err(|_| TgnnError::InvalidLayerDesc(layer_idx))?;
    let p_end = p_idx
        .checked_add(p_needed)
        .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?;
    let w_end = w_off
        .checked_add(w_needed)
        .ok_or(TgnnError::InvalidLayerDesc(layer_idx))?;
    Ok(((p_idx, p_end), (w_off, w_end)))
}

fn verify_disjoint_layer_storage(
    layers: &[LayerDescV2],
    n_channels: usize,
    n_weights: usize,
) -> Result<(), TgnnError> {
    let mut p_ranges: Vec<(usize, usize, usize)> = Vec::with_capacity(layers.len());
    let mut w_ranges: Vec<(usize, usize, usize)> = Vec::with_capacity(layers.len());
    for (idx, desc) in layers.iter().enumerate() {
        let ((p0, p1), (w0, w1)) = layer_param_and_weight_span(desc, idx)?;
        if p1 > n_channels || w1 > n_weights {
            return Err(TgnnError::InvalidLayerDesc(idx));
        }
        p_ranges.push((p0, p1, idx));
        w_ranges.push((w0, w1, idx));
    }
    p_ranges.sort_unstable_by_key(|r| (r.0, r.1));
    for win in p_ranges.windows(2) {
        if win[1].0 < win[0].1 {
            return Err(TgnnError::InvalidLayerDesc(win[0].2.max(win[1].2)));
        }
    }
    w_ranges.sort_unstable_by_key(|r| (r.0, r.1));
    for win in w_ranges.windows(2) {
        if win[1].0 < win[0].1 {
            return Err(TgnnError::InvalidLayerDesc(win[0].2.max(win[1].2)));
        }
    }
    Ok(())
}

fn sanitize_layer_weights_f32(src: &LayerWeightsF32, fallback: &LayerWeightsF32) -> LayerWeightsF32 {
    if src.c_in != fallback.c_in
        || src.c_out != fallback.c_out
        || src.kernel != fallback.kernel
        || src.weights.len() != fallback.weights.len()
        || src.biases.len() != fallback.biases.len()
    {
        return fallback.clone();
    }
    let weights = src
        .weights
        .iter()
        .zip(fallback.weights.iter())
        .map(|(&w, &fb)| {
            if w.is_finite() {
                w.clamp(-1.0e6, 1.0e6)
            } else {
                fb
            }
        })
        .collect();
    let biases = src
        .biases
        .iter()
        .zip(fallback.biases.iter())
        .map(|(&b, &fb)| {
            if b.is_finite() {
                b.clamp(-1.0e6, 1.0e6)
            } else {
                fb
            }
        })
        .collect();
    LayerWeightsF32 {
        c_in: fallback.c_in,
        c_out: fallback.c_out,
        kernel: fallback.kernel,
        weights,
        biases,
    }
}

fn dequantize_layer_f32(
    weights: &[i8],
    scales: &[f32],
    biases: &[f32],
    desc: &LayerDescV2,
) -> LayerWeightsF32 {
    let c_in = desc.c_in as usize;
    let c_out = desc.c_out as usize;
    let kernel = if desc.op_kind == OP_CONV_1D {
        (desc.kernel as usize).max(1)
    } else {
        1
    };
    let row_len = kernel * c_in;
    let p_idx = desc.param_idx as usize;
    let w_off = desc.weight_off as usize;

    let mut w_f32 = vec![0.0f32; c_out * row_len];
    let mut b_f32 = vec![0.0f32; c_out];
    for o in 0..c_out {
        let sc = scales[p_idx + o];
        b_f32[o] = biases[p_idx + o];
        let src_row = &weights[w_off + o * row_len..w_off + (o + 1) * row_len];
        let dst_row = &mut w_f32[o * row_len..(o + 1) * row_len];
        for j in 0..row_len {
            dst_row[j] = (src_row[j] as f32) * sc;
        }
    }

    LayerWeightsF32 {
        c_in,
        c_out,
        kernel,
        weights: w_f32,
        biases: b_f32,
    }
}

/// Symmetrically per-channel INT8 quantize a layer's FP32 weights and overwrite its slices in place,
/// validating that every weight, bias, and computed quantization scale is finite.
fn try_overwrite_quantized_layer(
    scales: &mut [f32],
    biases: &mut [f32],
    weights: &mut [i8],
    desc: &LayerDescV2,
    layer_w: &LayerWeightsF32,
) -> Result<(), TgnnError> {
    let c_in = desc.c_in as usize;
    let c_out = desc.c_out as usize;
    let kernel = if desc.op_kind == OP_CONV_1D {
        (desc.kernel as usize).max(1)
    } else {
        1
    };
    let row_len = kernel
        .checked_mul(c_in)
        .ok_or(TgnnError::InvalidDimensions)?;
    let expected_w_len = c_out
        .checked_mul(row_len)
        .ok_or(TgnnError::InvalidDimensions)?;
    if layer_w.c_in != c_in
        || layer_w.c_out != c_out
        || layer_w.kernel != kernel
        || layer_w.weights.len() != expected_w_len
        || layer_w.biases.len() != c_out
    {
        return Err(TgnnError::InvalidDimensions);
    }

    let p_idx = desc.param_idx as usize;
    let w_off = desc.weight_off as usize;

    for o in 0..c_out {
        let bias = layer_w.biases[o];
        if !bias.is_finite() {
            return Err(TgnnError::NonFiniteParam(p_idx + o));
        }
        let src_row = &layer_w.weights[o * row_len..(o + 1) * row_len];
        let mut max_abs = 0.0f32;
        for &v in src_row {
            if !v.is_finite() {
                return Err(TgnnError::NonFiniteParam(p_idx + o));
            }
            let a = v.abs();
            if a > max_abs {
                max_abs = a;
            }
        }
        let scale = max_abs.max(1e-8) / 127.0;
        let inv_scale = 1.0 / scale;
        if !scale.is_finite() || !inv_scale.is_finite() {
            return Err(TgnnError::NonFiniteParam(p_idx + o));
        }
        scales[p_idx + o] = scale;
        biases[p_idx + o] = bias;

        let dst_row = &mut weights[w_off + o * row_len..w_off + (o + 1) * row_len];
        for j in 0..row_len {
            let q = (src_row[j] * inv_scale).round().clamp(-127.0, 127.0) as i8;
            dst_row[j] = q;
        }
    }
    Ok(())
}

/// Serialize a `.tgnn v2` binary (exact 64-byte header + layer descs + scales + biases + i8 weights + IEEE CRC32).
fn pack_tgnn_v2_bytes(
    header: &TgnnHeader,
    layers: &[LayerDescV2],
    scales: &[f32],
    biases: &[f32],
    weights: &[i8],
    model_tag: &str,
) -> Vec<u8> {
    let n_layers = layers.len();
    let n_channels = scales.len();
    let n_weights = weights.len();
    debug_assert_eq!(n_channels, biases.len());

    let payload_len = n_layers * TGNN_LAYER_DESC_V2_BYTES + n_channels * 8 + n_weights;
    let mut out = Vec::with_capacity(TGNN_HEADER_BYTES + payload_len);
    out.resize(TGNN_HEADER_BYTES, 0u8);

    // Layer descriptors (<BBBBHHHHII)
    for desc in layers {
        out.push(desc.op_kind);
        out.push(desc.act_kind);
        out.push(desc.res_mode);
        out.push(desc.kernel);
        out.extend_from_slice(&desc.stride.to_le_bytes());
        out.extend_from_slice(&desc.dilation.to_le_bytes());
        out.extend_from_slice(&desc.c_in.to_le_bytes());
        out.extend_from_slice(&desc.c_out.to_le_bytes());
        out.extend_from_slice(&desc.param_idx.to_le_bytes());
        out.extend_from_slice(&desc.weight_off.to_le_bytes());
    }

    // Scales (f32 LE)
    for &s in scales {
        out.extend_from_slice(&s.to_le_bytes());
    }
    // Biases (f32 LE)
    for &b in biases {
        out.extend_from_slice(&b.to_le_bytes());
    }
    // Weights (i8 raw bytes)
    out.extend(weights.iter().map(|&w| w as u8));

    let crc = crc32_ieee(&out[TGNN_HEADER_BYTES..]);

    // 64-byte header (<4sHHIHHHHHHIII28s)
    out[0..4].copy_from_slice(TGNN_MAGIC);
    out[4..6].copy_from_slice(&header.version.to_le_bytes());
    out[6..8].copy_from_slice(&header.arch_id.to_le_bytes());
    out[8..12].copy_from_slice(&header.sample_rate.to_le_bytes());
    out[12..14].copy_from_slice(&header.hop_samples.to_le_bytes());
    out[14..16].copy_from_slice(&header.in_dim.to_le_bytes());
    out[16..18].copy_from_slice(&header.out_dim.to_le_bytes());
    out[18..20].copy_from_slice(&header.hidden_dim.to_le_bytes());
    out[20..22].copy_from_slice(&(n_layers as u16).to_le_bytes());
    out[22..24].copy_from_slice(&0u16.to_le_bytes()); // reserved
    out[24..28].copy_from_slice(&(n_weights as u32).to_le_bytes());
    out[28..32].copy_from_slice(&(n_channels as u32).to_le_bytes());
    out[32..36].copy_from_slice(&crc.to_le_bytes());

    let mut tag_end = model_tag.len().min(27);
    while tag_end > 0 && !model_tag.is_char_boundary(tag_end) {
        tag_end -= 1;
    }
    out[36..36 + tag_end].copy_from_slice(&model_tag.as_bytes()[..tag_end]);

    out
}

/// Decoded 10 ms (100 Hz) posteriors produced by `TGrid-VAD 2.0`.
#[derive(Debug, Clone)]
pub struct VadV2Posteriors {
    pub num_frames: usize,
    /// Raw 100 Hz logits `[T * 3]` -> `[logit_vad, logit_obstruent, logit_stop_cl]`
    pub logits: Vec<f32>,
    /// 10 ms calibrated speech probability `[T]`
    pub p_vad: Vec<f32>,
    /// 10 ms voiceless obstruent (fricative / burst / aspiration) protection probability `[T]`
    pub p_obstruent: Vec<f32>,
    /// 10 ms word-internal stop closure probability `[T]`
    pub p_stop_cl: Vec<f32>,
}

/// Parsed zero-dependency `.tgnn v2` sequential neural network (used by `TGrid-VAD 2.0`).
#[derive(Debug, Clone)]
pub struct VadNetV2 {
    pub header: TgnnHeader,
    pub layers: Vec<LayerDescV2>,
    pub scales: Vec<f32>,
    pub biases: Vec<f32>,
    pub weights: Vec<i8>,
    max_channels: usize,
}

impl VadNetV2 {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, TgnnError> {
        if bytes.len() < TGNN_HEADER_BYTES {
            return Err(TgnnError::InvalidLength {
                expected: TGNN_HEADER_BYTES,
                actual: bytes.len(),
            });
        }
        if &bytes[0..4] != TGNN_MAGIC {
            return Err(TgnnError::InvalidMagic);
        }

        let version = read_u16_le(bytes, 4);
        if version != TGNN_VERSION_V2 {
            return Err(TgnnError::UnsupportedVersion(version));
        }
        let arch_id = read_u16_le(bytes, 6);
        if arch_id != TGNN_ARCH_VAD_V2 {
            return Err(TgnnError::UnsupportedArch(arch_id));
        }

        let sample_rate = read_u32_le(bytes, 8);
        let hop_samples = read_u16_le(bytes, 12);
        let in_dim = read_u16_le(bytes, 14);
        let out_dim = read_u16_le(bytes, 16);
        let hidden_dim = read_u16_le(bytes, 18);
        let num_layers = read_u16_le(bytes, 20);
        let weight_bytes = read_u32_le(bytes, 24);
        let channel_count = read_u32_le(bytes, 28);
        let crc32_expected = read_u32_le(bytes, 32);

        if sample_rate != 16_000
            || hop_samples != 160
            || in_dim as usize != FEATURE_DIM_V2
            || out_dim as usize != VAD_V2_OUT_SUBFRAME_DIM
            || hidden_dim == 0
            || num_layers == 0
            || weight_bytes == 0
            || channel_count == 0
        {
            return Err(TgnnError::InvalidDimensions);
        }

        let n_layers = num_layers as usize;
        let n_channels = usize::try_from(channel_count).map_err(|_| TgnnError::InvalidDimensions)?;
        let n_weights = usize::try_from(weight_bytes).map_err(|_| TgnnError::InvalidDimensions)?;
        let layer_desc_bytes = n_layers
            .checked_mul(TGNN_LAYER_DESC_V2_BYTES)
            .ok_or(TgnnError::InvalidDimensions)?;
        let scales_off = TGNN_HEADER_BYTES
            .checked_add(layer_desc_bytes)
            .ok_or(TgnnError::InvalidDimensions)?;
        let chan_f32_bytes = n_channels
            .checked_mul(4)
            .ok_or(TgnnError::InvalidDimensions)?;
        let biases_off = scales_off
            .checked_add(chan_f32_bytes)
            .ok_or(TgnnError::InvalidDimensions)?;
        let weights_off = biases_off
            .checked_add(chan_f32_bytes)
            .ok_or(TgnnError::InvalidDimensions)?;
        let expected_total = weights_off
            .checked_add(n_weights)
            .ok_or(TgnnError::InvalidDimensions)?;

        if bytes.len() != expected_total {
            return Err(TgnnError::InvalidLength {
                expected: expected_total,
                actual: bytes.len(),
            });
        }

        let crc32_actual = crc32_ieee(&bytes[TGNN_HEADER_BYTES..]);
        if crc32_actual != crc32_expected {
            return Err(TgnnError::ChecksumMismatch {
                expected: crc32_expected,
                actual: crc32_actual,
            });
        }

        let tag_raw = &bytes[36..64];
        let tag_end = tag_raw.iter().position(|&b| b == 0).unwrap_or(tag_raw.len());
        let model_tag = String::from_utf8_lossy(&tag_raw[..tag_end]).into_owned();

        let header = TgnnHeader {
            version,
            arch_id,
            sample_rate,
            hop_samples,
            in_dim,
            out_dim,
            hidden_dim,
            num_layers,
            weight_bytes,
            channel_count,
            crc32_ieee: crc32_expected,
            model_tag,
        };

        let mut layers = Vec::with_capacity(n_layers);
        let mut max_channels = FEATURE_DIM_V2
            .max(hidden_dim as usize)
            .max(VAD_V2_OUT_SUBFRAME_DIM);
        let mut expected_c_in = FEATURE_DIM_V2;
        let mut stride_epoch: usize = 0;
        let mut saved_res_state: Option<(usize, usize)> = None;

        for i in 0..n_layers {
            let off = TGNN_HEADER_BYTES
                .checked_add(
                    i.checked_mul(TGNN_LAYER_DESC_V2_BYTES)
                        .ok_or(TgnnError::InvalidLayerDesc(i))?,
                )
                .ok_or(TgnnError::InvalidLayerDesc(i))?;
            let desc = LayerDescV2 {
                op_kind: bytes[off],
                act_kind: bytes[off + 1],
                res_mode: bytes[off + 2],
                kernel: bytes[off + 3],
                stride: read_u16_le(bytes, off + 4),
                dilation: read_u16_le(bytes, off + 6),
                c_in: read_u16_le(bytes, off + 8),
                c_out: read_u16_le(bytes, off + 10),
                param_idx: read_u32_le(bytes, off + 12),
                weight_off: read_u32_le(bytes, off + 16),
            };
            let ci = desc.c_in as usize;
            let co = desc.c_out as usize;
            if desc.act_kind > ACT_HARDSWISH
                || !matches!(
                    desc.res_mode,
                    RES_NONE | RES_PUSH_AND_KEEP | RES_POP_AND_ADD | RES_WRAP_RESIDUAL
                )
            {
                return Err(TgnnError::InvalidLayerDesc(i));
            }
            if ci != expected_c_in {
                return Err(TgnnError::InvalidLayerDesc(i));
            }
            let (p_needed, w_needed) = match desc.op_kind {
                OP_POINTWISE_1D => {
                    if ci == 0 || co == 0 {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    (
                        co,
                        ci.checked_mul(co).ok_or(TgnnError::InvalidLayerDesc(i))?,
                    )
                }
                OP_DEPTHWISE_1D => {
                    if ci == 0
                        || ci != co
                        || desc.kernel == 0
                        || desc.kernel.is_multiple_of(2)
                        || desc.stride == 0
                    {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let d = (desc.dilation as usize).max(1);
                    let half_span = ((desc.kernel as usize) / 2)
                        .checked_mul(d)
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    if half_span > (isize::MAX as usize) / 2 {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    (
                        co,
                        (desc.kernel as usize)
                            .checked_mul(co)
                            .ok_or(TgnnError::InvalidLayerDesc(i))?,
                    )
                }
                OP_CONV_1D => {
                    if ci == 0
                        || co == 0
                        || desc.kernel == 0
                        || desc.kernel.is_multiple_of(2)
                        || desc.stride == 0
                    {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let d = (desc.dilation as usize).max(1);
                    let half_span = ((desc.kernel as usize) / 2)
                        .checked_mul(d)
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    if half_span > (isize::MAX as usize) / 2 {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let w = co
                        .checked_mul(desc.kernel as usize)
                        .and_then(|v| v.checked_mul(ci))
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    (co, w)
                }
                OP_LOCAL_SE => {
                    if ci == 0 || co == 0 || desc.kernel == 0 || desc.kernel.is_multiple_of(2) {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let p = co.checked_add(ci).ok_or(TgnnError::InvalidLayerDesc(i))?;
                    let w = ci
                        .checked_mul(co)
                        .and_then(|v| v.checked_mul(2))
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    (p, w)
                }
                OP_BIGRU => {
                    if ci == 0 || co == 0 {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let p = co.checked_mul(12).ok_or(TgnnError::InvalidLayerDesc(i))?;
                    let w = ci
                        .checked_add(co)
                        .and_then(|s| s.checked_mul(co))
                        .and_then(|v| v.checked_mul(6))
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    (p, w)
                }
                _ => return Err(TgnnError::InvalidLayerDesc(i)),
            };
            let p_idx =
                usize::try_from(desc.param_idx).map_err(|_| TgnnError::InvalidLayerDesc(i))?;
            let w_off =
                usize::try_from(desc.weight_off).map_err(|_| TgnnError::InvalidLayerDesc(i))?;
            let p_end = p_idx
                .checked_add(p_needed)
                .ok_or(TgnnError::InvalidLayerDesc(i))?;
            let w_end = w_off
                .checked_add(w_needed)
                .ok_or(TgnnError::InvalidLayerDesc(i))?;
            if p_end > n_channels || w_end > n_weights {
                return Err(TgnnError::InvalidLayerDesc(i));
            }

            let c_out_eff = desc.out_channels();
            let downsamples = matches!(desc.op_kind, OP_CONV_1D | OP_DEPTHWISE_1D) && desc.stride > 1;
            let next_epoch = if downsamples {
                stride_epoch
                    .checked_add(1)
                    .ok_or(TgnnError::InvalidLayerDesc(i))?
            } else {
                stride_epoch
            };

            match desc.res_mode {
                RES_NONE => {}
                RES_PUSH_AND_KEEP => {
                    saved_res_state = Some((stride_epoch, ci));
                }
                RES_POP_AND_ADD => {
                    if saved_res_state != Some((next_epoch, c_out_eff)) {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                }
                RES_WRAP_RESIDUAL => {
                    if downsamples || c_out_eff != ci {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                }
                _ => return Err(TgnnError::InvalidLayerDesc(i)),
            }

            stride_epoch = next_epoch;
            expected_c_in = c_out_eff;
            max_channels = max_channels.max(ci).max(c_out_eff);
            layers.push(desc);
        }

        if layers.len() < 3
            || layers.first().map(|l| l.c_in as usize) != Some(FEATURE_DIM_V2)
            || expected_c_in != VAD_V2_OUT_SUBFRAME_DIM
        {
            return Err(TgnnError::InvalidDimensions);
        }

        // Enforce non-overlapping parameter/weight storage across all layers and exact
        // VadNetV2 fine-tuning invariants (cumulative trunk stride == 2, exact 2-layer PW head).
        verify_disjoint_layer_storage(&layers, n_channels, n_weights)?;
        let i_hid = layers.len() - 2;
        let i_out = layers.len() - 1;
        let mut cum_trunk_stride: usize = 1;
        for (ti, td) in layers[..i_hid].iter().enumerate() {
            let eff_s = if matches!(td.op_kind, OP_CONV_1D | OP_DEPTHWISE_1D) {
                (td.stride as usize).max(1)
            } else {
                1
            };
            cum_trunk_stride = cum_trunk_stride
                .checked_mul(eff_s)
                .ok_or(TgnnError::InvalidLayerDesc(ti))?;
        }
        if cum_trunk_stride != 2 {
            return Err(TgnnError::InvalidDimensions);
        }
        let d_hid = &layers[i_hid];
        let d_out = &layers[i_out];
        if d_hid.op_kind != OP_POINTWISE_1D
            || d_hid.act_kind != ACT_RELU6
            || d_hid.res_mode != RES_NONE
            || d_hid.kernel > 1
            || d_hid.stride > 1
            || d_hid.dilation > 1
        {
            return Err(TgnnError::InvalidLayerDesc(i_hid));
        }
        if d_out.op_kind != OP_POINTWISE_1D
            || d_out.act_kind != ACT_IDENTITY
            || d_out.res_mode != RES_NONE
            || d_out.kernel > 1
            || d_out.stride > 1
            || d_out.dilation > 1
            || d_out.c_out as usize != VAD_V2_OUT_SUBFRAME_DIM
            || d_hid.c_out != d_out.c_in
        {
            return Err(TgnnError::InvalidLayerDesc(i_out));
        }

        let mut scales = Vec::with_capacity(n_channels);
        let mut biases = Vec::with_capacity(n_channels);
        for i in 0..n_channels {
            let sc = read_f32_le(bytes, scales_off + i * 4);
            let bi = read_f32_le(bytes, biases_off + i * 4);
            if !sc.is_finite() || !bi.is_finite() {
                return Err(TgnnError::NonFiniteParam(i));
            }
            scales.push(sc);
            biases.push(bi);
        }

        let weights: Vec<i8> = bytes[weights_off..weights_off + n_weights]
            .iter()
            .map(|&b| b as i8)
            .collect();

        Ok(Self {
            header,
            layers,
            scales,
            biases,
            weights,
            max_channels,
        })
    }

    /// Locate the indices of `[head_hid, head_out]` (the final 2 Pointwise1d layers after BiGRU),
    /// verifying cumulative trunk stride == 2, exact head activations/res_mode, and disjoint storage.
    pub fn head_layer_indices(&self) -> Result<[usize; 2], TgnnError> {
        let n = self.layers.len();
        if n < 3 {
            return Err(TgnnError::InvalidDimensions);
        }
        verify_disjoint_layer_storage(&self.layers, self.scales.len(), self.weights.len())?;
        let i_hid = n - 2;
        let i_out = n - 1;
        let mut cum_trunk_stride: usize = 1;
        for (ti, td) in self.layers[..i_hid].iter().enumerate() {
            let eff_s = if matches!(td.op_kind, OP_CONV_1D | OP_DEPTHWISE_1D) {
                (td.stride as usize).max(1)
            } else {
                1
            };
            cum_trunk_stride = cum_trunk_stride
                .checked_mul(eff_s)
                .ok_or(TgnnError::InvalidLayerDesc(ti))?;
        }
        if cum_trunk_stride != 2 {
            return Err(TgnnError::InvalidDimensions);
        }
        let d_hid = &self.layers[i_hid];
        let d_out = &self.layers[i_out];
        if d_hid.op_kind != OP_POINTWISE_1D
            || d_hid.act_kind != ACT_RELU6
            || d_hid.res_mode != RES_NONE
            || d_hid.kernel > 1
            || d_hid.stride > 1
            || d_hid.dilation > 1
        {
            return Err(TgnnError::InvalidLayerDesc(i_hid));
        }
        if d_out.op_kind != OP_POINTWISE_1D
            || d_out.act_kind != ACT_IDENTITY
            || d_out.res_mode != RES_NONE
            || d_out.kernel > 1
            || d_out.stride > 1
            || d_out.dilation > 1
            || d_out.c_out as usize != VAD_V2_OUT_SUBFRAME_DIM
            || d_hid.c_out != d_out.c_in
        {
            return Err(TgnnError::InvalidLayerDesc(i_out));
        }
        Ok([i_hid, i_out])
    }

    /// Dequantize `head_hid` (`[64, 128]`) and `head_out` (`[6, 64]`) into FP32 weights/biases.
    pub fn extract_head_weights_f32(&self) -> Result<VadHeadWeightsF32, TgnnError> {
        let [i_hid, i_out] = self.head_layer_indices()?;
        let head_hid = dequantize_layer_f32(
            &self.weights,
            &self.scales,
            &self.biases,
            &self.layers[i_hid],
        );
        let head_out = dequantize_layer_f32(
            &self.weights,
            &self.scales,
            &self.biases,
            &self.layers[i_out],
        );
        Ok(VadHeadWeightsF32 { head_hid, head_out })
    }

    /// Keep all frozen trunk + BiGRU INT8 bytes/scales/biases untouched, symmetrically per-channel
    /// INT8 re-quantize ONLY `head_hid` and `head_out`, validate all scales/biases are finite,
    /// and emit a valid `.tgnn v2` binary with CRC32.
    pub fn try_clone_with_updated_heads_to_bytes(
        &self,
        updated_heads: &VadHeadWeightsF32,
        model_tag: &str,
    ) -> Result<Vec<u8>, TgnnError> {
        let [i_hid, i_out] = self.head_layer_indices()?;
        let mut scales = self.scales.clone();
        let mut biases = self.biases.clone();
        let mut weights = self.weights.clone();

        try_overwrite_quantized_layer(
            &mut scales,
            &mut biases,
            &mut weights,
            &self.layers[i_hid],
            &updated_heads.head_hid,
        )?;
        try_overwrite_quantized_layer(
            &mut scales,
            &mut biases,
            &mut weights,
            &self.layers[i_out],
            &updated_heads.head_out,
        )?;

        for (i, (&s, &b)) in scales.iter().zip(biases.iter()).enumerate() {
            if !s.is_finite() || !b.is_finite() {
                return Err(TgnnError::NonFiniteParam(i));
            }
        }

        Ok(pack_tgnn_v2_bytes(
            &self.header,
            &self.layers,
            &scales,
            &biases,
            &weights,
            model_tag,
        ))
    }

    /// Keep all frozen trunk + BiGRU INT8 bytes/scales/biases untouched, symmetrically per-channel
    /// INT8 re-quantize ONLY `head_hid` and `head_out`, and emit a valid `.tgnn v2` binary with CRC32.
    pub fn clone_with_updated_heads_to_bytes(
        &self,
        updated_heads: &VadHeadWeightsF32,
        model_tag: &str,
    ) -> Vec<u8> {
        if let Ok(bytes) = self.try_clone_with_updated_heads_to_bytes(updated_heads, model_tag) {
            return bytes;
        }
        if let Ok(base_heads) = self.extract_head_weights_f32() {
            let safe_heads = VadHeadWeightsF32 {
                head_hid: sanitize_layer_weights_f32(&updated_heads.head_hid, &base_heads.head_hid),
                head_out: sanitize_layer_weights_f32(&updated_heads.head_out, &base_heads.head_out),
            };
            if let Ok(bytes) = self.try_clone_with_updated_heads_to_bytes(&safe_heads, model_tag) {
                return bytes;
            }
        }
        pack_tgnn_v2_bytes(
            &self.header,
            &self.layers,
            &self.scales,
            &self.biases,
            &self.weights,
            model_tag,
        )
    }

    fn forward_features_internal(
        &self,
        feat: &[f32],
        t_len: usize,
        capture_gru: bool,
    ) -> (Vec<f32>, Vec<f32>) {
        if t_len == 0 {
            return (Vec::new(), Vec::new());
        }
        let Some(expected_feat_len) = t_len.checked_mul(FEATURE_DIM_V2) else {
            return (Vec::new(), Vec::new());
        };
        if feat.len() != expected_feat_len {
            return (Vec::new(), Vec::new());
        }
        let Some(arena_len) = t_len.checked_mul(self.max_channels) else {
            return (Vec::new(), Vec::new());
        };

        let mut buf_a = vec![0.0f32; arena_len];
        let mut buf_b = vec![0.0f32; arena_len];
        let mut res_buf = vec![0.0f32; arena_len];
        let mut se_prefix_scratch: Vec<f64> = Vec::new();
        let mut gru_out = Vec::new();
        let head_start_idx = self.layers.len().saturating_sub(2);

        buf_a[..feat.len()].copy_from_slice(feat);
        let mut a_is_input = true;
        let mut cur_t = t_len;
        let mut res_len = 0usize;

        for (layer_idx, desc) in self.layers.iter().enumerate() {
            let c_in = desc.c_in as usize;
            let c_out_eff = desc.out_channels();
            let p_idx = desc.param_idx as usize;
            let w_off = desc.weight_off as usize;
            let stride = (desc.stride as usize).max(1);
            let next_t = match desc.op_kind {
                OP_CONV_1D | OP_DEPTHWISE_1D if stride > 1 => cur_t.div_ceil(stride),
                _ => cur_t,
            };

            let (inp, out) = if a_is_input {
                (&buf_a[..cur_t * c_in], &mut buf_b[..next_t * c_out_eff])
            } else {
                (&buf_b[..cur_t * c_in], &mut buf_a[..next_t * c_out_eff])
            };

            if capture_gru && layer_idx == head_start_idx {
                gru_out = inp.to_vec();
            }

            if desc.res_mode == RES_PUSH_AND_KEEP {
                res_len = cur_t * c_in;
                res_buf[..res_len].copy_from_slice(inp);
            }

            match desc.op_kind {
                OP_POINTWISE_1D => {
                    let co = desc.c_out as usize;
                    let w_slice = &self.weights[w_off..w_off + c_in * co];
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_pointwise_1d_v2(inp, out, cur_t, c_in, co, w_slice, sc, bi, desc.act_kind);
                }
                OP_DEPTHWISE_1D => {
                    let k = desc.kernel as usize;
                    let d = (desc.dilation as usize).max(1);
                    let w_slice = &self.weights[w_off..w_off + k * c_in];
                    let sc = &self.scales[p_idx..p_idx + c_in];
                    let bi = &self.biases[p_idx..p_idx + c_in];
                    run_depthwise_1d_v2(
                        inp,
                        out,
                        cur_t,
                        next_t,
                        c_in,
                        k,
                        stride,
                        d,
                        w_slice,
                        sc,
                        bi,
                        desc.act_kind,
                    );
                }
                OP_CONV_1D => {
                    let co = desc.c_out as usize;
                    let k = desc.kernel as usize;
                    let d = (desc.dilation as usize).max(1);
                    let w_slice = &self.weights[w_off..w_off + co * k * c_in];
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_conv_1d_v2(
                        inp,
                        out,
                        cur_t,
                        next_t,
                        c_in,
                        co,
                        k,
                        stride,
                        d,
                        w_slice,
                        sc,
                        bi,
                        desc.act_kind,
                    );
                }
                OP_LOCAL_SE => {
                    let c_mid = desc.c_out as usize;
                    let pool_k = desc.kernel as usize;
                    let w1_len = c_mid * c_in;
                    let w2_len = c_in * c_mid;
                    let w1 = &self.weights[w_off..w_off + w1_len];
                    let w2 = &self.weights[w_off + w1_len..w_off + w1_len + w2_len];
                    let sc1 = &self.scales[p_idx..p_idx + c_mid];
                    let bi1 = &self.biases[p_idx..p_idx + c_mid];
                    let sc2 = &self.scales[p_idx + c_mid..p_idx + c_mid + c_in];
                    let bi2 = &self.biases[p_idx + c_mid..p_idx + c_mid + c_in];
                    run_local_se_1d(
                        inp,
                        out,
                        cur_t,
                        c_in,
                        c_mid,
                        pool_k,
                        w1,
                        sc1,
                        bi1,
                        w2,
                        sc2,
                        bi2,
                        desc.act_kind,
                        &mut se_prefix_scratch,
                    );
                }
                OP_BIGRU => {
                    let h = desc.c_out as usize;
                    let g3 = 3 * h;
                    let w_ih_len = g3 * c_in;
                    let w_hh_len = g3 * h;

                    let w_ih_f = &self.weights[w_off..w_off + w_ih_len];
                    let w_hh_f = &self.weights[w_off + w_ih_len..w_off + w_ih_len + w_hh_len];
                    let bwd_off = w_off + w_ih_len + w_hh_len;
                    let w_ih_b = &self.weights[bwd_off..bwd_off + w_ih_len];
                    let w_hh_b = &self.weights[bwd_off + w_ih_len..bwd_off + w_ih_len + w_hh_len];

                    let sc_ih_f = &self.scales[p_idx..p_idx + g3];
                    let bi_ih_f = &self.biases[p_idx..p_idx + g3];
                    let sc_hh_f = &self.scales[p_idx + g3..p_idx + 2 * g3];
                    let bi_hh_f = &self.biases[p_idx + g3..p_idx + 2 * g3];
                    let sc_ih_b = &self.scales[p_idx + 2 * g3..p_idx + 3 * g3];
                    let bi_ih_b = &self.biases[p_idx + 2 * g3..p_idx + 3 * g3];
                    let sc_hh_b = &self.scales[p_idx + 3 * g3..p_idx + 4 * g3];
                    let bi_hh_b = &self.biases[p_idx + 3 * g3..p_idx + 4 * g3];

                    run_bigru_1d(
                        inp,
                        out,
                        cur_t,
                        c_in,
                        h,
                        w_ih_f,
                        sc_ih_f,
                        bi_ih_f,
                        w_hh_f,
                        sc_hh_f,
                        bi_hh_f,
                        w_ih_b,
                        sc_ih_b,
                        bi_ih_b,
                        w_hh_b,
                        sc_hh_b,
                        bi_hh_b,
                    );
                }
                _ => unreachable!(),
            }

            if desc.res_mode == RES_POP_AND_ADD {
                debug_assert_eq!(res_len, next_t * c_out_eff);
                for i in 0..res_len {
                    out[i] += res_buf[i];
                }
            } else if desc.res_mode == RES_WRAP_RESIDUAL {
                let n_el = next_t * c_out_eff;
                for i in 0..n_el {
                    out[i] += inp[i];
                }
            }

            cur_t = next_t;
            a_is_input = !a_is_input;
        }

        // Unpack [cur_t, 6] 50 Hz subframe logits into [t_len, 3] 100 Hz logits
        let final_buf = if a_is_input { &buf_a } else { &buf_b };
        let mut logits_100hz = vec![0.0f32; t_len * VAD_V2_OUT_FRAME_DIM];
        for m in 0..cur_t {
            let src = &final_buf[m * VAD_V2_OUT_SUBFRAME_DIM..(m + 1) * VAD_V2_OUT_SUBFRAME_DIM];
            let f0 = m * 2;
            if f0 < t_len {
                let d0 = &mut logits_100hz[f0 * 3..(f0 + 1) * 3];
                d0[0] = src[0];
                d0[1] = src[1];
                d0[2] = src[2];
            }
            let f1 = f0 + 1;
            if f1 < t_len {
                let d1 = &mut logits_100hz[f1 * 3..(f1 + 1) * 3];
                d1[0] = src[3];
                d1[1] = src[4];
                d1[2] = src[5];
            }
        }
        (gru_out, logits_100hz)
    }

    /// Run stem + 2 ConvNeXt-SE + 2 BiGRU (returning `gru_out [t_half * 128]`) AND
    /// `head_hid + head_out` (returning 100 Hz `logits [n_frames * 3]`).
    pub fn forward_gru_and_logits(&self, features: &[f32], n_frames: usize) -> (Vec<f32>, Vec<f32>) {
        self.forward_features_internal(features, n_frames, true)
    }

    /// Run forward pass on pre-extracted `[t_len, 48]` 100 Hz features and return `[t_len, 3]`
    /// 100 Hz logits `[logit_vad, logit_obstruent, logit_stop_cl]`.
    pub fn forward_features(&self, feat: &[f32], t_len: usize) -> Vec<f32> {
        self.forward_features_internal(feat, t_len, false).1
    }

    /// Extract 48-dim dual-anchor features and run `TGrid-VAD 2.0` inference.
    pub fn forward_pcm(
        &self,
        samples: &[f32],
        sample_rate: u32,
        global_profile: Option<GlobalEnergyProfile>,
    ) -> (AcousticFeaturesV2, VadV2Posteriors) {
        let feats = extract_features_v2(samples, sample_rate, global_profile);
        let logits = self.forward_features(&feats.data, feats.num_frames);
        let post = decode_vad_v2_logits(logits, feats.num_frames);
        (feats, post)
    }
}

pub fn decode_vad_v2_logits(logits: Vec<f32>, num_frames: usize) -> VadV2Posteriors {
    let valid_frames = match num_frames.checked_mul(VAD_V2_OUT_FRAME_DIM) {
        Some(req) if logits.len() >= req => num_frames,
        _ => (logits.len() / VAD_V2_OUT_FRAME_DIM).min(num_frames),
    };
    if valid_frames == 0 {
        return VadV2Posteriors {
            num_frames: 0,
            logits: Vec::new(),
            p_vad: Vec::new(),
            p_obstruent: Vec::new(),
            p_stop_cl: Vec::new(),
        };
    }

    let mut p_vad = vec![0.0f32; valid_frames];
    let mut p_obstruent = vec![0.0f32; valid_frames];
    let mut p_stop_cl = vec![0.0f32; valid_frames];

    for t in 0..valid_frames {
        let row = &logits[t * 3..(t + 1) * 3];
        p_vad[t] = sigmoid_f32(row[0]);
        p_obstruent[t] = sigmoid_f32(row[1]);
        p_stop_cl[t] = sigmoid_f32(row[2]);
    }

    let mut safe_logits = logits;
    safe_logits.truncate(valid_frames * VAD_V2_OUT_FRAME_DIM);
    VadV2Posteriors {
        num_frames: valid_frames,
        logits: safe_logits,
        p_vad,
        p_obstruent,
        p_stop_cl,
    }
}

#[allow(clippy::too_many_arguments)]
fn run_pointwise_1d_v2(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
) {
    crate::fft_pow2::matmul_f32_i8_tiled8(
        inp,
        out,
        t_len,
        c_in,
        c_out,
        w_i8,
        scales,
        biases,
        |v| apply_act(v, act_kind),
    );
}

#[allow(clippy::too_many_arguments)]
fn run_depthwise_1d_v2(
    inp: &[f32],
    out: &mut [f32],
    t_in: usize,
    t_out: usize,
    c: usize,
    kernel: usize,
    stride: usize,
    dilation: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
) {
    let half = (kernel / 2) * dilation;
    let last_t = (t_in - 1) as isize;
    let mut acc_row = vec![0.0f32; c];
    for m in 0..t_out {
        acc_row.fill(0.0);
        let center = (m * stride) as isize;
        for k in 0..kernel {
            let src_t = (center + ((k * dilation) as isize) - (half as isize))
                .clamp(0, last_t) as usize;
            let x = &inp[src_t * c..(src_t + 1) * c];
            let w_tap = &w_i8[k * c..(k + 1) * c];
            crate::fft_pow2::fma_slice_f32_i8_simd(&mut acc_row, x, w_tap);
        }
        let y = &mut out[m * c..(m + 1) * c];
        for ch in 0..c {
            let val = acc_row[ch] * scales[ch] + biases[ch];
            y[ch] = apply_act(val, act_kind);
        }
    }
}

/// Full Conv1d with replicate boundary padding and arbitrary stride/dilation (B=8 T-tiled).
/// Weights layout: `[c_out, kernel, c_in]` row-major.
#[allow(clippy::too_many_arguments)]
fn run_conv_1d_v2(
    inp: &[f32],
    out: &mut [f32],
    t_in: usize,
    t_out: usize,
    c_in: usize,
    c_out: usize,
    kernel: usize,
    stride: usize,
    dilation: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
) {
    const T_BLK: usize = 32;
    let half = (kernel / 2) * dilation;
    let last_t = (t_in - 1) as isize;
    let kc = kernel * c_in;
    let mut patch_blk = vec![0.0f32; T_BLK * kc];

    let mut m = 0usize;
    let m8 = t_out & !7;
    while m < m8 {
        let blk_frames = (m8 - m).min(T_BLK);
        for b in 0..blk_frames {
            let center = ((m + b) * stride) as isize;
            let p_dst = &mut patch_blk[b * kc..(b + 1) * kc];
            for k in 0..kernel {
                let src_t = (center + ((k * dilation) as isize) - (half as isize))
                    .clamp(0, last_t) as usize;
                let x = &inp[src_t * c_in..(src_t + 1) * c_in];
                p_dst[k * c_in..(k + 1) * c_in].copy_from_slice(x);
            }
        }
        crate::fft_pow2::gemm_i8_ws_f32(
            &patch_blk[..blk_frames * kc],
            &mut out[m * c_out..(m + blk_frames) * c_out],
            blk_frames,
            kc,
            c_out,
            w_i8,
            scales,
            biases,
            &|v| apply_act(v, act_kind),
        );
        m += blk_frames;
    }

    let patch = &mut patch_blk[..kc];
    while m < t_out {
        let center = (m * stride) as isize;
        for k in 0..kernel {
            let src_t = (center + ((k * dilation) as isize) - (half as isize))
                .clamp(0, last_t) as usize;
            let x = &inp[src_t * c_in..(src_t + 1) * c_in];
            patch[k * c_in..(k + 1) * c_in].copy_from_slice(x);
        }
        let y = &mut out[m * c_out..(m + 1) * c_out];
        for o in 0..c_out {
            let w_row = &w_i8[o * kc..(o + 1) * kc];
            let acc = crate::fft_pow2::dot_f32_i8_simd(patch, w_row);
            let val = acc * scales[o] + biases[o];
            y[o] = apply_act(val, act_kind);
        }
        m += 1;
    }
}

/// Pointwise Conv1d reading `[inp_a (c_a), inp_b (c_b)]` without intermediate concat copy (B=8 T-tiled).
#[allow(clippy::too_many_arguments)]
fn run_concat_skip_pointwise_1d_v2(
    inp_a: &[f32],
    inp_b: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_a: usize,
    c_b: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
) {
    const T_MACRO: usize = 256;
    let c_in = c_a + c_b;
    let oc_blk = (12_288 / c_in.max(1)).clamp(16, 64);
    let t8 = t_len & !7;
    let mut tb = 0usize;
    while tb < t8 {
        let tb_end = (tb + T_MACRO).min(t8);
        let mut ob = 0usize;
        while ob < c_out {
            let ob_end = (ob + oc_blk).min(c_out);
            let mut t = tb;
            while t < tb_end {
                let xas = [
                    &inp_a[t * c_a..(t + 1) * c_a],
                    &inp_a[(t + 1) * c_a..(t + 2) * c_a],
                    &inp_a[(t + 2) * c_a..(t + 3) * c_a],
                    &inp_a[(t + 3) * c_a..(t + 4) * c_a],
                    &inp_a[(t + 4) * c_a..(t + 5) * c_a],
                    &inp_a[(t + 5) * c_a..(t + 6) * c_a],
                    &inp_a[(t + 6) * c_a..(t + 7) * c_a],
                    &inp_a[(t + 7) * c_a..(t + 8) * c_a],
                ];
                let xbs = [
                    &inp_b[t * c_b..(t + 1) * c_b],
                    &inp_b[(t + 1) * c_b..(t + 2) * c_b],
                    &inp_b[(t + 2) * c_b..(t + 3) * c_b],
                    &inp_b[(t + 3) * c_b..(t + 4) * c_b],
                    &inp_b[(t + 4) * c_b..(t + 5) * c_b],
                    &inp_b[(t + 5) * c_b..(t + 6) * c_b],
                    &inp_b[(t + 6) * c_b..(t + 7) * c_b],
                    &inp_b[(t + 7) * c_b..(t + 8) * c_b],
                ];
                for o in ob..ob_end {
                    let w_row = &w_i8[o * c_in..(o + 1) * c_in];
                    let acc_a = crate::fft_pow2::dot8_f32_i8_simd(xas, &w_row[..c_a]);
                    let acc_b = crate::fft_pow2::dot8_f32_i8_simd(xbs, &w_row[c_a..]);
                    let sc = scales[o];
                    let bi = biases[o];
                    for b in 0..8 {
                        out[(t + b) * c_out + o] =
                            apply_act((acc_a[b] + acc_b[b]) * sc + bi, act_kind);
                    }
                }
                t += 8;
            }
            ob = ob_end;
        }
        tb = tb_end;
    }
    let mut t = t8;
    while t < t_len {
        let xa = &inp_a[t * c_a..(t + 1) * c_a];
        let xb = &inp_b[t * c_b..(t + 1) * c_b];
        let y = &mut out[t * c_out..(t + 1) * c_out];
        for o in 0..c_out {
            let w_row = &w_i8[o * c_in..(o + 1) * c_in];
            let acc = crate::fft_pow2::dot_f32_i8_simd(xa, &w_row[..c_a])
                + crate::fft_pow2::dot_f32_i8_simd(xb, &w_row[c_a..]);
            y[o] = apply_act(acc * scales[o] + biases[o], act_kind);
        }
        t += 1;
    }
}

/// Shift-invariant Local Squeeze-Excitation block using replicate-padded sliding average pool
/// of width `pool_k` (O(T * C) via reusable prefix-sum scratch buffer) followed by B=8 T-tiled
/// FC1 (act) + FC2 (sigmoid) gating.
#[allow(clippy::too_many_arguments)]
fn run_local_se_1d(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c: usize,
    c_mid: usize,
    pool_k: usize,
    w1_i8: &[i8],
    sc1: &[f32],
    bi1: &[f32],
    w2_i8: &[i8],
    sc2: &[f32],
    bi2: &[f32],
    act_kind: u8,
    prefix: &mut Vec<f64>,
) {
    let half = (pool_k / 2) as isize;
    let inv_k = 1.0 / (pool_k as f64);
    let last_t = (t_len - 1) as isize;

    // Reuse caller-owned prefix-sum scratch buffer (zero per-layer heap allocs!)
    let needed = (t_len + 1) * c;
    if prefix.len() < needed {
        prefix.resize(needed, 0.0f64);
    }
    prefix[..c].fill(0.0);
    for t in 0..t_len {
        let prev_off = t * c;
        let cur_off = (t + 1) * c;
        let x = &inp[t * c..(t + 1) * c];
        for ch in 0..c {
            prefix[cur_off + ch] = prefix[prev_off + ch] + (x[ch] as f64);
        }
    }

    let x_first = &inp[0..c];
    let x_last = &inp[(t_len - 1) * c..t_len * c];
    let mut pooled_blk = vec![0.0f32; 8 * c];
    let mut mid_blk = vec![0.0f32; 8 * c_mid];

    let mut t = 0usize;
    let t8 = t_len & !7;
    while t < t8 {
        for b in 0..8 {
            let ti = (t + b) as isize;
            let lo = ti - half;
            let hi = ti + half;
            let left_rep = (-lo).max(0) as f64;
            let right_rep = (hi - last_t).max(0) as f64;
            let c_lo = lo.max(0) as usize;
            let c_hi = hi.min(last_t) as usize;
            let p_lo = &prefix[c_lo * c..(c_lo + 1) * c];
            let p_hi = &prefix[(c_hi + 1) * c..(c_hi + 2) * c];
            let dst = &mut pooled_blk[b * c..(b + 1) * c];
            for ch in 0..c {
                let s = left_rep * (x_first[ch] as f64)
                    + (p_hi[ch] - p_lo[ch])
                    + right_rep * (x_last[ch] as f64);
                dst[ch] = (s * inv_k) as f32;
            }
        }
        let ps = [
            &pooled_blk[0..c],
            &pooled_blk[c..2 * c],
            &pooled_blk[2 * c..3 * c],
            &pooled_blk[3 * c..4 * c],
            &pooled_blk[4 * c..5 * c],
            &pooled_blk[5 * c..6 * c],
            &pooled_blk[6 * c..7 * c],
            &pooled_blk[7 * c..8 * c],
        ];
        for m in 0..c_mid {
            let w_row = &w1_i8[m * c..(m + 1) * c];
            let accs = crate::fft_pow2::dot8_f32_i8_simd(ps, w_row);
            let sc = sc1[m];
            let bi = bi1[m];
            for b in 0..8 {
                mid_blk[b * c_mid + m] = apply_act(accs[b] * sc + bi, act_kind);
            }
        }
        let ms = [
            &mid_blk[0..c_mid],
            &mid_blk[c_mid..2 * c_mid],
            &mid_blk[2 * c_mid..3 * c_mid],
            &mid_blk[3 * c_mid..4 * c_mid],
            &mid_blk[4 * c_mid..5 * c_mid],
            &mid_blk[5 * c_mid..6 * c_mid],
            &mid_blk[6 * c_mid..7 * c_mid],
            &mid_blk[7 * c_mid..8 * c_mid],
        ];
        for ch in 0..c {
            let w_row = &w2_i8[ch * c_mid..(ch + 1) * c_mid];
            let accs = crate::fft_pow2::dot8_f32_i8_simd(ms, w_row);
            let sc = sc2[ch];
            let bi = bi2[ch];
            for b in 0..8 {
                let gate = sigmoid_f32(accs[b] * sc + bi);
                out[(t + b) * c + ch] = inp[(t + b) * c + ch] * gate;
            }
        }
        t += 8;
    }

    let pooled = &mut pooled_blk[..c];
    let mid = &mut mid_blk[..c_mid];
    while t < t_len {
        let ti = t as isize;
        let lo = ti - half;
        let hi = ti + half;
        let left_rep = (-lo).max(0) as f64;
        let right_rep = (hi - last_t).max(0) as f64;
        let c_lo = lo.max(0) as usize;
        let c_hi = hi.min(last_t) as usize;
        let p_lo = &prefix[c_lo * c..(c_lo + 1) * c];
        let p_hi = &prefix[(c_hi + 1) * c..(c_hi + 2) * c];

        for ch in 0..c {
            let s = left_rep * (x_first[ch] as f64)
                + (p_hi[ch] - p_lo[ch])
                + right_rep * (x_last[ch] as f64);
            pooled[ch] = (s * inv_k) as f32;
        }

        for m in 0..c_mid {
            let w_row = &w1_i8[m * c..(m + 1) * c];
            let acc = crate::fft_pow2::dot_f32_i8_simd(pooled, w_row);
            let val = acc * sc1[m] + bi1[m];
            mid[m] = apply_act(val, act_kind);
        }

        let x_t = &inp[t * c..(t + 1) * c];
        let y_t = &mut out[t * c..(t + 1) * c];
        for ch in 0..c {
            let w_row = &w2_i8[ch * c_mid..(ch + 1) * c_mid];
            let acc = crate::fft_pow2::dot_f32_i8_simd(mid, w_row);
            let gate = sigmoid_f32(acc * sc2[ch] + bi2[ch]);
            y_t[ch] = x_t[ch] * gate;
        }
        t += 1;
    }
}

/// Bidirectional GRU with per-channel INT8 weights, hoisted B=8 T-tiled `GI = X @ W_ih^T` GEMM,
/// and exact `f64` gate math matching PyTorch `nn.GRU` gate ordering `[r, z, n]`.
#[allow(clippy::too_many_arguments)]
fn run_bigru_1d(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    h_dim: usize,
    w_ih_f: &[i8],
    sc_ih_f: &[f32],
    bi_ih_f: &[f32],
    w_hh_f: &[i8],
    sc_hh_f: &[f32],
    bi_hh_f: &[f32],
    w_ih_b: &[i8],
    sc_ih_b: &[f32],
    bi_ih_b: &[f32],
    w_hh_b: &[i8],
    sc_hh_b: &[f32],
    bi_hh_b: &[f32],
) {
    let g3 = 3 * h_dim;
    let out_stride = 2 * h_dim;

    let compute_gi_hoisted = |w_ih: &[i8], sc_ih: &[f32], bi_ih: &[f32], dst: &mut [f64]| {
        crate::fft_pow2::gemm_i8_ws_f64(inp, dst, t_len, c_in, g3, w_ih, sc_ih, bi_ih);
    };

    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    if crate::fft_pow2::native_worker_budget() >= 2 && t_len >= 8 {
        let mut bwd_out = vec![0.0f32; t_len * h_dim];
        std::thread::scope(|s| {
            let bwd_out_slice = bwd_out.as_mut_slice();
            let bwd_handle = s.spawn(move || {
                let mut h_b = vec![0.0f32; h_dim];
                let mut gi_b = vec![0.0f64; t_len * g3];
                let mut gh_b = vec![0.0f64; g3];
                compute_gi_hoisted(w_ih_b, sc_ih_b, bi_ih_b, &mut gi_b);
                for t in (0..t_len).rev() {
                    let gi = &gi_b[t * g3..(t + 1) * g3];
                    crate::fft_pow2::gemv_f32_i8_f64_simd(&h_b, w_hh_b, sc_hh_b, bi_hh_b, &mut gh_b);
                    let y_b = &mut bwd_out_slice[t * h_dim..(t + 1) * h_dim];
                    for j in 0..h_dim {
                        let r = sigmoid_f64(gi[j] + gh_b[j]);
                        let z = sigmoid_f64(gi[h_dim + j] + gh_b[h_dim + j]);
                        let n = (gi[2 * h_dim + j] + r * gh_b[2 * h_dim + j]).tanh();
                        let h_new = ((1.0 - z) * n + z * (h_b[j] as f64)) as f32;
                        h_b[j] = h_new;
                        y_b[j] = h_new;
                    }
                }
            });

            let mut h_f = vec![0.0f32; h_dim];
            let mut gi_f = vec![0.0f64; t_len * g3];
            let mut gh_f = vec![0.0f64; g3];
            compute_gi_hoisted(w_ih_f, sc_ih_f, bi_ih_f, &mut gi_f);
            for t in 0..t_len {
                let gi = &gi_f[t * g3..(t + 1) * g3];
                crate::fft_pow2::gemv_f32_i8_f64_simd(&h_f, w_hh_f, sc_hh_f, bi_hh_f, &mut gh_f);
                let y_f = &mut out[t * out_stride..t * out_stride + h_dim];
                for j in 0..h_dim {
                    let r = sigmoid_f64(gi[j] + gh_f[j]);
                    let z = sigmoid_f64(gi[h_dim + j] + gh_f[h_dim + j]);
                    let n = (gi[2 * h_dim + j] + r * gh_f[2 * h_dim + j]).tanh();
                    let h_new = ((1.0 - z) * n + z * (h_f[j] as f64)) as f32;
                    h_f[j] = h_new;
                    y_f[j] = h_new;
                }
            }

            bwd_handle.join().expect("BiGRU v2 backward worker panicked");
        });
        for t in 0..t_len {
            out[t * out_stride + h_dim..(t + 1) * out_stride]
                .copy_from_slice(&bwd_out[t * h_dim..(t + 1) * h_dim]);
        }
        return;
    }

    let mut h_state = vec![0.0f32; h_dim];
    let mut gi_all = vec![0.0f64; t_len * g3];
    let mut gh = vec![0.0f64; g3];

    // Forward pass: hoist GI_f = X @ W_ih_f^T once across all T frames
    compute_gi_hoisted(w_ih_f, sc_ih_f, bi_ih_f, &mut gi_all);
    for t in 0..t_len {
        let gi = &gi_all[t * g3..(t + 1) * g3];
        crate::fft_pow2::gemv_f32_i8_f64_simd(&h_state, w_hh_f, sc_hh_f, bi_hh_f, &mut gh);
        let y_f = &mut out[t * out_stride..t * out_stride + h_dim];
        for j in 0..h_dim {
            let r = sigmoid_f64(gi[j] + gh[j]);
            let z = sigmoid_f64(gi[h_dim + j] + gh[h_dim + j]);
            let n = (gi[2 * h_dim + j] + r * gh[2 * h_dim + j]).tanh();
            let h_new = ((1.0 - z) * n + z * (h_state[j] as f64)) as f32;
            h_state[j] = h_new;
            y_f[j] = h_new;
        }
    }

    // Backward pass: hoist GI_b = X @ W_ih_b^T once across all T frames (reusing gi_all)
    compute_gi_hoisted(w_ih_b, sc_ih_b, bi_ih_b, &mut gi_all);
    h_state.fill(0.0);
    for t in (0..t_len).rev() {
        let gi = &gi_all[t * g3..(t + 1) * g3];
        crate::fft_pow2::gemv_f32_i8_f64_simd(&h_state, w_hh_b, sc_hh_b, bi_hh_b, &mut gh);
        let y_b = &mut out[t * out_stride + h_dim..(t + 1) * out_stride];
        for j in 0..h_dim {
            let r = sigmoid_f64(gi[j] + gh[j]);
            let z = sigmoid_f64(gi[h_dim + j] + gh[h_dim + j]);
            let n = (gi[2 * h_dim + j] + r * gh[2 * h_dim + j]).tanh();
            let h_new = ((1.0 - z) * n + z * (h_state[j] as f64)) as f32;
            h_state[j] = h_new;
            y_b[j] = h_new;
        }
    }
}

/// Decoded 100 Hz / 200 Hz posteriors produced by `TGrid-Seg 2.0`.
#[derive(Debug, Clone)]
pub struct SegV2Posteriors {
    pub num_frames: usize,
    /// Raw 100 Hz logits `[T * 16]`:
    ///   `[0..2]` phone_5ms, `[2]` syl_10ms, `[3..11]` manner_8, `[11..16]` articulatory_5
    pub logits: Vec<f32>,
    /// 200 Hz (5 ms sub-frame) phone boundary probabilities `[T * 2]`
    pub phone_bnd_5ms: Vec<f32>,
    /// 100 Hz (10 ms) syllable boundary probabilities `[T]`
    pub syl_bnd_10ms: Vec<f32>,
    /// 100 Hz 8-class acoustic manner softmax probabilities `[T * 8]`
    pub manner_probs: Vec<f32>,
    /// 100 Hz 5-dim continuous cross-lingual articulatory attributes `[T * 5]`:
    ///   `[voicing, frication, occlusion, nasality, sonority]`
    pub articulatory_attrs: Vec<f32>,
}

/// Parsed zero-dependency `.tgnn v2` multi-head acoustic segmentation network (`TGrid-Seg 2.0`, `arch_id = 3`).
#[derive(Debug, Clone)]
pub struct SegNetV2 {
    pub header: TgnnHeader,
    pub layers: Vec<LayerDescV2>,
    pub scales: Vec<f32>,
    pub biases: Vec<f32>,
    pub weights: Vec<i8>,
    max_channels: usize,
}

impl SegNetV2 {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, TgnnError> {
        if bytes.len() < TGNN_HEADER_BYTES {
            return Err(TgnnError::InvalidLength {
                expected: TGNN_HEADER_BYTES,
                actual: bytes.len(),
            });
        }
        if &bytes[0..4] != TGNN_MAGIC {
            return Err(TgnnError::InvalidMagic);
        }

        let version = read_u16_le(bytes, 4);
        if version != TGNN_VERSION_V2 {
            return Err(TgnnError::UnsupportedVersion(version));
        }
        let arch_id = read_u16_le(bytes, 6);
        if arch_id != TGNN_ARCH_SEG_V2 {
            return Err(TgnnError::UnsupportedArch(arch_id));
        }

        let sample_rate = read_u32_le(bytes, 8);
        let hop_samples = read_u16_le(bytes, 12);
        let in_dim = read_u16_le(bytes, 14);
        let out_dim = read_u16_le(bytes, 16);
        let hidden_dim = read_u16_le(bytes, 18);
        let num_layers = read_u16_le(bytes, 20);
        let weight_bytes = read_u32_le(bytes, 24);
        let channel_count = read_u32_le(bytes, 28);
        let crc32_expected = read_u32_le(bytes, 32);

        if sample_rate != 16_000
            || hop_samples != 160
            || in_dim as usize != FEATURE_DIM_V2
            || out_dim as usize != SEG_V2_OUT_DIM
            || hidden_dim == 0
            || num_layers == 0
            || weight_bytes == 0
            || channel_count == 0
        {
            return Err(TgnnError::InvalidDimensions);
        }

        let n_layers = num_layers as usize;
        let n_channels = usize::try_from(channel_count).map_err(|_| TgnnError::InvalidDimensions)?;
        let n_weights = usize::try_from(weight_bytes).map_err(|_| TgnnError::InvalidDimensions)?;
        let layer_desc_bytes = n_layers
            .checked_mul(TGNN_LAYER_DESC_V2_BYTES)
            .ok_or(TgnnError::InvalidDimensions)?;
        let scales_off = TGNN_HEADER_BYTES
            .checked_add(layer_desc_bytes)
            .ok_or(TgnnError::InvalidDimensions)?;
        let chan_f32_bytes = n_channels
            .checked_mul(4)
            .ok_or(TgnnError::InvalidDimensions)?;
        let biases_off = scales_off
            .checked_add(chan_f32_bytes)
            .ok_or(TgnnError::InvalidDimensions)?;
        let weights_off = biases_off
            .checked_add(chan_f32_bytes)
            .ok_or(TgnnError::InvalidDimensions)?;
        let expected_total = weights_off
            .checked_add(n_weights)
            .ok_or(TgnnError::InvalidDimensions)?;

        if bytes.len() != expected_total {
            return Err(TgnnError::InvalidLength {
                expected: expected_total,
                actual: bytes.len(),
            });
        }

        let crc32_actual = crc32_ieee(&bytes[TGNN_HEADER_BYTES..]);
        if crc32_actual != crc32_expected {
            return Err(TgnnError::ChecksumMismatch {
                expected: crc32_expected,
                actual: crc32_actual,
            });
        }

        let tag_raw = &bytes[36..64];
        let tag_end = tag_raw.iter().position(|&b| b == 0).unwrap_or(tag_raw.len());
        let model_tag = String::from_utf8_lossy(&tag_raw[..tag_end]).into_owned();

        let header = TgnnHeader {
            version,
            arch_id,
            sample_rate,
            hop_samples,
            in_dim,
            out_dim,
            hidden_dim,
            num_layers,
            weight_bytes,
            channel_count,
            crc32_ieee: crc32_expected,
            model_tag,
        };

        let h_dim = hidden_dim as usize;
        let mut layers = Vec::with_capacity(n_layers);
        let mut max_channels = FEATURE_DIM_V2.max(h_dim);
        let mut cur_c = FEATURE_DIM_V2;
        let mut res_c: Option<usize> = None;
        let mut skip_c: Option<usize> = None;
        let mut trunk_c: Option<usize> = None;
        let mut emitted_dim = 0usize;

        for i in 0..n_layers {
            let off = TGNN_HEADER_BYTES
                .checked_add(
                    i.checked_mul(TGNN_LAYER_DESC_V2_BYTES)
                        .ok_or(TgnnError::InvalidLayerDesc(i))?,
                )
                .ok_or(TgnnError::InvalidLayerDesc(i))?;
            let desc = LayerDescV2 {
                op_kind: bytes[off],
                act_kind: bytes[off + 1],
                res_mode: bytes[off + 2],
                kernel: bytes[off + 3],
                stride: read_u16_le(bytes, off + 4),
                dilation: read_u16_le(bytes, off + 6),
                c_in: read_u16_le(bytes, off + 8),
                c_out: read_u16_le(bytes, off + 10),
                param_idx: read_u32_le(bytes, off + 12),
                weight_off: read_u32_le(bytes, off + 16),
            };
            let ci = desc.c_in as usize;
            let co = desc.c_out as usize;
            if desc.act_kind > ACT_HARDSWISH || desc.res_mode > RES_HEAD_EMIT {
                return Err(TgnnError::InvalidLayerDesc(i));
            }
            let (p_needed, w_needed) = match desc.op_kind {
                OP_POINTWISE_1D | OP_CONCAT_SKIP_PW => {
                    if ci == 0 || co == 0 {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    (
                        co,
                        ci.checked_mul(co).ok_or(TgnnError::InvalidLayerDesc(i))?,
                    )
                }
                OP_DEPTHWISE_1D => {
                    if ci == 0
                        || ci != co
                        || desc.kernel == 0
                        || desc.kernel.is_multiple_of(2)
                        || desc.stride != 1
                    {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let d = (desc.dilation as usize).max(1);
                    let half_span = ((desc.kernel as usize) / 2)
                        .checked_mul(d)
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    if half_span > (isize::MAX as usize) / 2 {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    (
                        co,
                        (desc.kernel as usize)
                            .checked_mul(co)
                            .ok_or(TgnnError::InvalidLayerDesc(i))?,
                    )
                }
                OP_CONV_1D => {
                    if ci == 0
                        || co == 0
                        || desc.kernel == 0
                        || desc.kernel.is_multiple_of(2)
                        || desc.stride != 1
                    {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let d = (desc.dilation as usize).max(1);
                    let half_span = ((desc.kernel as usize) / 2)
                        .checked_mul(d)
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    if half_span > (isize::MAX as usize) / 2 {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let w = co
                        .checked_mul(desc.kernel as usize)
                        .and_then(|v| v.checked_mul(ci))
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    (co, w)
                }
                OP_LOCAL_SE => {
                    if ci == 0 || co == 0 || desc.kernel == 0 || desc.kernel.is_multiple_of(2) {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    let p = co.checked_add(ci).ok_or(TgnnError::InvalidLayerDesc(i))?;
                    let w = ci
                        .checked_mul(co)
                        .and_then(|v| v.checked_mul(2))
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    (p, w)
                }
                _ => return Err(TgnnError::InvalidLayerDesc(i)),
            };
            let p_idx =
                usize::try_from(desc.param_idx).map_err(|_| TgnnError::InvalidLayerDesc(i))?;
            let w_off =
                usize::try_from(desc.weight_off).map_err(|_| TgnnError::InvalidLayerDesc(i))?;
            let p_end = p_idx
                .checked_add(p_needed)
                .ok_or(TgnnError::InvalidLayerDesc(i))?;
            let w_end = w_off
                .checked_add(w_needed)
                .ok_or(TgnnError::InvalidLayerDesc(i))?;
            if p_end > n_channels || w_end > n_weights {
                return Err(TgnnError::InvalidLayerDesc(i));
            }

            // Inter-layer channel & auxiliary buffer (`res_buf`, `skip_buf`, `trunk_buf`) validation
            if desc.res_mode == RES_HEAD_START {
                if desc.op_kind == OP_CONCAT_SKIP_PW || trunk_c != Some(ci) || ci > h_dim {
                    return Err(TgnnError::InvalidLayerDesc(i));
                }
            } else if desc.op_kind == OP_CONCAT_SKIP_PW {
                let Some(sc) = skip_c else {
                    return Err(TgnnError::InvalidLayerDesc(i));
                };
                if sc > h_dim || cur_c.checked_add(sc) != Some(ci) {
                    return Err(TgnnError::InvalidLayerDesc(i));
                }
                if desc.res_mode == RES_PUSH_AND_KEEP || desc.res_mode == RES_WRAP_RESIDUAL {
                    return Err(TgnnError::InvalidLayerDesc(i));
                }
            } else if ci != cur_c {
                return Err(TgnnError::InvalidLayerDesc(i));
            }

            let c_out_eff = desc.out_channels();
            match desc.res_mode {
                RES_NONE | RES_HEAD_START => {}
                RES_PUSH_AND_KEEP => {
                    if ci > h_dim {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    res_c = Some(ci);
                }
                RES_POP_AND_ADD => {
                    if res_c != Some(c_out_eff) || c_out_eff > h_dim {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                }
                RES_POP_ADD_AND_SAVE_SKIP => {
                    if res_c != Some(c_out_eff) || c_out_eff > h_dim {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    skip_c = Some(c_out_eff);
                }
                RES_WRAP_RESIDUAL => {
                    if c_out_eff != ci {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                }
                RES_SAVE_TRUNK => {
                    if c_out_eff != h_dim || trunk_c.is_some() {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                    trunk_c = Some(c_out_eff);
                }
                RES_HEAD_EMIT => {
                    emitted_dim = emitted_dim
                        .checked_add(c_out_eff)
                        .ok_or(TgnnError::InvalidLayerDesc(i))?;
                    if emitted_dim > SEG_V2_OUT_DIM {
                        return Err(TgnnError::InvalidLayerDesc(i));
                    }
                }
                _ => return Err(TgnnError::InvalidLayerDesc(i)),
            }

            cur_c = c_out_eff;
            max_channels = max_channels.max(ci).max(c_out_eff);
            layers.push(desc);
        }

        if layers.len() < 7
            || layers.first().map(|l| l.c_in as usize) != Some(FEATURE_DIM_V2)
            || emitted_dim != SEG_V2_OUT_DIM
        {
            return Err(TgnnError::InvalidDimensions);
        }

        // Enforce non-overlapping parameter/weight storage and SegNetV2 6-layer multi-head layout
        verify_disjoint_layer_storage(&layers, n_channels, n_weights)?;
        Self::validate_seg_head_layout(&layers, h_dim)?;

        let mut scales = Vec::with_capacity(n_channels);
        let mut biases = Vec::with_capacity(n_channels);
        for i in 0..n_channels {
            let sc = read_f32_le(bytes, scales_off + i * 4);
            let bi = read_f32_le(bytes, biases_off + i * 4);
            if !sc.is_finite() || !bi.is_finite() {
                return Err(TgnnError::NonFiniteParam(i));
            }
            scales.push(sc);
            biases.push(bi);
        }
        let weights: Vec<i8> = bytes[weights_off..weights_off + n_weights]
            .iter()
            .map(|&b| b as i8)
            .collect();

        Ok(Self {
            header,
            layers,
            scales,
            biases,
            weights,
            max_channels,
        })
    }

    fn validate_seg_head_layout(
        layers: &[LayerDescV2],
        h_dim: usize,
    ) -> Result<[usize; 6], TgnnError> {
        let save_positions: Vec<usize> = layers
            .iter()
            .enumerate()
            .filter_map(|(i, l)| (l.res_mode == RES_SAVE_TRUNK).then_some(i))
            .collect();
        if save_positions.len() != 1 {
            return Err(TgnnError::InvalidDimensions);
        }
        let trunk_idx = save_positions[0];
        if trunk_idx + 7 != layers.len() {
            return Err(TgnnError::InvalidDimensions);
        }
        if layers[trunk_idx].out_channels() != h_dim {
            return Err(TgnnError::InvalidLayerDesc(trunk_idx));
        }
        for (ti, td) in layers[..trunk_idx].iter().enumerate() {
            if matches!(td.res_mode, RES_HEAD_START | RES_HEAD_EMIT) {
                return Err(TgnnError::InvalidLayerDesc(ti));
            }
        }

        let idxs = [
            trunk_idx + 1,
            trunk_idx + 2,
            trunk_idx + 3,
            trunk_idx + 4,
            trunk_idx + 5,
            trunk_idx + 6,
        ];
        let check_conv_k3_start = |idx: usize| -> Result<(), TgnnError> {
            let d = &layers[idx];
            if d.op_kind != OP_CONV_1D
                || d.act_kind != ACT_RELU6
                || d.res_mode != RES_HEAD_START
                || d.kernel != 3
                || d.stride != 1
                || d.dilation != 1
                || d.c_in as usize != h_dim
                || d.c_out == 0
            {
                return Err(TgnnError::InvalidLayerDesc(idx));
            }
            Ok(())
        };
        let check_pw_emit =
            |idx: usize, expected_c_in: u16, expected_c_out: u16| -> Result<(), TgnnError> {
                let d = &layers[idx];
                if d.op_kind != OP_POINTWISE_1D
                    || d.act_kind != ACT_IDENTITY
                    || d.res_mode != RES_HEAD_EMIT
                    || d.kernel > 1
                    || d.stride > 1
                    || d.dilation > 1
                    || d.c_in != expected_c_in
                    || d.c_out != expected_c_out
                {
                    return Err(TgnnError::InvalidLayerDesc(idx));
                }
                Ok(())
            };

        // Phone head: Conv1d(k=3, d=1, ReLU6) -> PW(Identity, c_out=2)
        check_conv_k3_start(idxs[0])?;
        check_pw_emit(idxs[1], layers[idxs[0]].c_out, 2)?;

        // Syllable head: Conv1d(k=3, d=1, ReLU6) -> PW(Identity, c_out=1)
        check_conv_k3_start(idxs[2])?;
        check_pw_emit(idxs[3], layers[idxs[2]].c_out, 1)?;

        // Manner + articulatory head: PW(k=1, ReLU6) -> PW(Identity, c_out=13)
        let dm0 = &layers[idxs[4]];
        if dm0.op_kind != OP_POINTWISE_1D
            || dm0.act_kind != ACT_RELU6
            || dm0.res_mode != RES_HEAD_START
            || dm0.kernel > 1
            || dm0.stride > 1
            || dm0.dilation > 1
            || dm0.c_in as usize != h_dim
            || dm0.c_out == 0
        {
            return Err(TgnnError::InvalidLayerDesc(idxs[4]));
        }
        check_pw_emit(idxs[5], dm0.c_out, 13)?;

        Ok(idxs)
    }

    /// Locate the 6 decoupled head layer indices after `RES_SAVE_TRUNK`:
    /// `[head_phone.0, head_phone.1, head_syl.0, head_syl.1, head_manner.0, head_manner.1]`.
    pub fn head_layer_indices(&self) -> Result<[usize; 6], TgnnError> {
        verify_disjoint_layer_storage(&self.layers, self.scales.len(), self.weights.len())?;
        Self::validate_seg_head_layout(&self.layers, self.header.hidden_dim as usize)
    }

    /// Dequantize all 6 head layers into FP32 weights (`w_f32 = q_i8 * scale[oc]`) and biases.
    pub fn extract_head_weights_f32(&self) -> Result<SegHeadWeightsF32, TgnnError> {
        let [p0, p1, s0, s1, m0, m1] = self.head_layer_indices()?;
        Ok(SegHeadWeightsF32 {
            head_phone_0: dequantize_layer_f32(&self.weights, &self.scales, &self.biases, &self.layers[p0]),
            head_phone_1: dequantize_layer_f32(&self.weights, &self.scales, &self.biases, &self.layers[p1]),
            head_syl_0: dequantize_layer_f32(&self.weights, &self.scales, &self.biases, &self.layers[s0]),
            head_syl_1: dequantize_layer_f32(&self.weights, &self.scales, &self.biases, &self.layers[s1]),
            head_manner_0: dequantize_layer_f32(&self.weights, &self.scales, &self.biases, &self.layers[m0]),
            head_manner_1: dequantize_layer_f32(&self.weights, &self.scales, &self.biases, &self.layers[m1]),
        })
    }

    /// Keep all frozen trunk INT8 bytes/scales/biases untouched, symmetrically per-channel INT8
    /// re-quantize ONLY the 6 head layers, validate all parameters are finite, and emit a valid
    /// `.tgnn v2` binary with recomputed IEEE CRC32.
    pub fn try_clone_with_updated_heads_to_bytes(
        &self,
        updated_heads: &SegHeadWeightsF32,
        model_tag: &str,
    ) -> Result<Vec<u8>, TgnnError> {
        let [p0, p1, s0, s1, m0, m1] = self.head_layer_indices()?;
        let mut scales = self.scales.clone();
        let mut biases = self.biases.clone();
        let mut weights = self.weights.clone();

        try_overwrite_quantized_layer(&mut scales, &mut biases, &mut weights, &self.layers[p0], &updated_heads.head_phone_0)?;
        try_overwrite_quantized_layer(&mut scales, &mut biases, &mut weights, &self.layers[p1], &updated_heads.head_phone_1)?;
        try_overwrite_quantized_layer(&mut scales, &mut biases, &mut weights, &self.layers[s0], &updated_heads.head_syl_0)?;
        try_overwrite_quantized_layer(&mut scales, &mut biases, &mut weights, &self.layers[s1], &updated_heads.head_syl_1)?;
        try_overwrite_quantized_layer(&mut scales, &mut biases, &mut weights, &self.layers[m0], &updated_heads.head_manner_0)?;
        try_overwrite_quantized_layer(&mut scales, &mut biases, &mut weights, &self.layers[m1], &updated_heads.head_manner_1)?;

        for (i, (&s, &b)) in scales.iter().zip(biases.iter()).enumerate() {
            if !s.is_finite() || !b.is_finite() {
                return Err(TgnnError::NonFiniteParam(i));
            }
        }

        Ok(pack_tgnn_v2_bytes(
            &self.header,
            &self.layers,
            &scales,
            &biases,
            &weights,
            model_tag,
        ))
    }

    /// Keep all frozen trunk INT8 bytes/scales/biases untouched, symmetrically per-channel INT8
    /// re-quantize ONLY the 6 head layers, and emit a valid `.tgnn v2` binary with recomputed IEEE CRC32.
    pub fn clone_with_updated_heads_to_bytes(
        &self,
        updated_heads: &SegHeadWeightsF32,
        model_tag: &str,
    ) -> Vec<u8> {
        if let Ok(bytes) = self.try_clone_with_updated_heads_to_bytes(updated_heads, model_tag) {
            return bytes;
        }
        if let Ok(base_heads) = self.extract_head_weights_f32() {
            let safe_heads = SegHeadWeightsF32 {
                head_phone_0: sanitize_layer_weights_f32(
                    &updated_heads.head_phone_0,
                    &base_heads.head_phone_0,
                ),
                head_phone_1: sanitize_layer_weights_f32(
                    &updated_heads.head_phone_1,
                    &base_heads.head_phone_1,
                ),
                head_syl_0: sanitize_layer_weights_f32(
                    &updated_heads.head_syl_0,
                    &base_heads.head_syl_0,
                ),
                head_syl_1: sanitize_layer_weights_f32(
                    &updated_heads.head_syl_1,
                    &base_heads.head_syl_1,
                ),
                head_manner_0: sanitize_layer_weights_f32(
                    &updated_heads.head_manner_0,
                    &base_heads.head_manner_0,
                ),
                head_manner_1: sanitize_layer_weights_f32(
                    &updated_heads.head_manner_1,
                    &base_heads.head_manner_1,
                ),
            };
            if let Ok(bytes) = self.try_clone_with_updated_heads_to_bytes(&safe_heads, model_tag) {
                return bytes;
            }
        }
        pack_tgnn_v2_bytes(
            &self.header,
            &self.layers,
            &self.scales,
            &self.biases,
            &self.weights,
            model_tag,
        )
    }

    /// Run stem + 6 ConvNeXt-SE + `skip_fuse` (returning `trunk [n_frames * 144]`) AND the 3
    /// decoupled heads (returning `logits [n_frames * 16]`).
    pub fn forward_trunk_and_logits(
        &self,
        features: &[f32],
        n_frames: usize,
    ) -> (Vec<f32>, Vec<f32>) {
        let t_len = n_frames;
        if t_len == 0 {
            return (Vec::new(), Vec::new());
        }
        let Some(expected_feat_len) = t_len.checked_mul(FEATURE_DIM_V2) else {
            return (Vec::new(), Vec::new());
        };
        if features.len() != expected_feat_len {
            return (Vec::new(), Vec::new());
        }

        let h_dim = self.header.hidden_dim as usize;
        let Some(arena_len) = t_len.checked_mul(self.max_channels) else {
            return (Vec::new(), Vec::new());
        };
        let Some(h_arena_len) = t_len.checked_mul(h_dim) else {
            return (Vec::new(), Vec::new());
        };
        let Some(out_logits_len) = t_len.checked_mul(SEG_V2_OUT_DIM) else {
            return (Vec::new(), Vec::new());
        };
        let mut buf_a = vec![0.0f32; arena_len];
        let mut buf_b = vec![0.0f32; arena_len];
        let mut res_buf = vec![0.0f32; h_arena_len];
        let mut skip_buf = vec![0.0f32; h_arena_len];
        let mut trunk_buf = vec![0.0f32; h_arena_len];
        let mut out_logits = vec![0.0f32; out_logits_len];
        let mut se_prefix_scratch: Vec<f64> = Vec::new();

        buf_a[..features.len()].copy_from_slice(features);
        let mut a_is_input = true;
        let mut cur_c = FEATURE_DIM_V2;
        let mut skip_c = 0usize;
        let mut res_len = 0usize;
        let mut emit_col = 0usize;

        for desc in &self.layers {
            let c_in = desc.c_in as usize;
            let c_out_eff = desc.out_channels();
            let p_idx = desc.param_idx as usize;
            let w_off = desc.weight_off as usize;

            let (inp_slice, out): (&[f32], &mut [f32]) = if desc.res_mode == RES_HEAD_START {
                let dst = if a_is_input {
                    &mut buf_b[..t_len * c_out_eff]
                } else {
                    &mut buf_a[..t_len * c_out_eff]
                };
                (&trunk_buf[..t_len * c_in], dst)
            } else if desc.op_kind == OP_CONCAT_SKIP_PW {
                if a_is_input {
                    (&buf_a[..t_len * cur_c], &mut buf_b[..t_len * c_out_eff])
                } else {
                    (&buf_b[..t_len * cur_c], &mut buf_a[..t_len * c_out_eff])
                }
            } else if a_is_input {
                (&buf_a[..t_len * c_in], &mut buf_b[..t_len * c_out_eff])
            } else {
                (&buf_b[..t_len * c_in], &mut buf_a[..t_len * c_out_eff])
            };

            if desc.res_mode == RES_PUSH_AND_KEEP {
                res_len = t_len * c_in;
                res_buf[..res_len].copy_from_slice(inp_slice);
            }

            match desc.op_kind {
                OP_POINTWISE_1D => {
                    let co = desc.c_out as usize;
                    let w_slice = &self.weights[w_off..w_off + c_in * co];
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_pointwise_1d_v2(
                        inp_slice,
                        out,
                        t_len,
                        c_in,
                        co,
                        w_slice,
                        sc,
                        bi,
                        desc.act_kind,
                    );
                }
                OP_CONCAT_SKIP_PW => {
                    let co = desc.c_out as usize;
                    debug_assert_eq!(cur_c + skip_c, c_in);
                    let w_slice = &self.weights[w_off..w_off + c_in * co];
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_concat_skip_pointwise_1d_v2(
                        inp_slice,
                        &skip_buf[..t_len * skip_c],
                        out,
                        t_len,
                        cur_c,
                        skip_c,
                        co,
                        w_slice,
                        sc,
                        bi,
                        desc.act_kind,
                    );
                }
                OP_DEPTHWISE_1D => {
                    let k = desc.kernel as usize;
                    let d = (desc.dilation as usize).max(1);
                    let w_slice = &self.weights[w_off..w_off + k * c_in];
                    let sc = &self.scales[p_idx..p_idx + c_in];
                    let bi = &self.biases[p_idx..p_idx + c_in];
                    run_depthwise_1d_v2(
                        inp_slice,
                        out,
                        t_len,
                        t_len,
                        c_in,
                        k,
                        1,
                        d,
                        w_slice,
                        sc,
                        bi,
                        desc.act_kind,
                    );
                }
                OP_CONV_1D => {
                    let co = desc.c_out as usize;
                    let k = desc.kernel as usize;
                    let d = (desc.dilation as usize).max(1);
                    let w_slice = &self.weights[w_off..w_off + co * k * c_in];
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_conv_1d_v2(
                        inp_slice,
                        out,
                        t_len,
                        t_len,
                        c_in,
                        co,
                        k,
                        1,
                        d,
                        w_slice,
                        sc,
                        bi,
                        desc.act_kind,
                    );
                }
                OP_LOCAL_SE => {
                    let c_mid = desc.c_out as usize;
                    let pool_k = desc.kernel as usize;
                    let w1_len = c_mid * c_in;
                    let w2_len = c_in * c_mid;
                    let w1 = &self.weights[w_off..w_off + w1_len];
                    let w2 = &self.weights[w_off + w1_len..w_off + w1_len + w2_len];
                    let sc1 = &self.scales[p_idx..p_idx + c_mid];
                    let bi1 = &self.biases[p_idx..p_idx + c_mid];
                    let sc2 = &self.scales[p_idx + c_mid..p_idx + c_mid + c_in];
                    let bi2 = &self.biases[p_idx + c_mid..p_idx + c_mid + c_in];
                    run_local_se_1d(
                        inp_slice,
                        out,
                        t_len,
                        c_in,
                        c_mid,
                        pool_k,
                        w1,
                        sc1,
                        bi1,
                        w2,
                        sc2,
                        bi2,
                        desc.act_kind,
                        &mut se_prefix_scratch,
                    );
                }
                _ => unreachable!(),
            }

            match desc.res_mode {
                RES_POP_AND_ADD => {
                    debug_assert_eq!(res_len, t_len * c_out_eff);
                    for i in 0..res_len {
                        out[i] += res_buf[i];
                    }
                }
                RES_POP_ADD_AND_SAVE_SKIP => {
                    debug_assert_eq!(res_len, t_len * c_out_eff);
                    for i in 0..res_len {
                        out[i] += res_buf[i];
                    }
                    skip_c = c_out_eff;
                    skip_buf[..res_len].copy_from_slice(&out[..res_len]);
                }
                RES_WRAP_RESIDUAL => {
                    let n_el = t_len * c_out_eff;
                    for i in 0..n_el {
                        out[i] += inp_slice[i];
                    }
                }
                RES_SAVE_TRUNK => {
                    trunk_buf[..t_len * c_out_eff].copy_from_slice(&out[..t_len * c_out_eff]);
                }
                RES_HEAD_EMIT => {
                    for t in 0..t_len {
                        let src = &out[t * c_out_eff..(t + 1) * c_out_eff];
                        let dst = &mut out_logits
                            [t * SEG_V2_OUT_DIM + emit_col..t * SEG_V2_OUT_DIM + emit_col + c_out_eff];
                        dst.copy_from_slice(src);
                    }
                    emit_col += c_out_eff;
                }
                _ => {}
            }

            cur_c = c_out_eff;
            a_is_input = !a_is_input;
        }

        debug_assert_eq!(emit_col, SEG_V2_OUT_DIM);
        (trunk_buf, out_logits)
    }

    /// Run forward pass on pre-extracted `[t_len, 48]` 100 Hz features and return `[t_len, 16]`
    /// concatenated multi-head logits.
    pub fn forward_features(&self, feat: &[f32], t_len: usize) -> Vec<f32> {
        self.forward_trunk_and_logits(feat, t_len).1
    }

    /// Extract 48-dim dual-anchor features and run `TGrid-Seg 2.0` inference.
    pub fn forward_pcm(
        &self,
        samples: &[f32],
        sample_rate: u32,
        global_profile: Option<GlobalEnergyProfile>,
    ) -> (AcousticFeaturesV2, SegV2Posteriors) {
        let feats = extract_features_v2(samples, sample_rate, global_profile);
        let logits = self.forward_features(&feats.data, feats.num_frames);
        let post = decode_seg_v2_logits(logits, feats.num_frames);
        (feats, post)
    }

    /// Extract 48-dim dual-anchor features with P0-1 whole-recording `noise_floor_db + 6.0 dB`
    /// noise-floor capping and run `TGrid-Seg 2.0` inference.
    pub fn forward_pcm_with_noise_cap(
        &self,
        samples: &[f32],
        sample_rate: u32,
        global_profile: Option<GlobalEnergyProfile>,
    ) -> (AcousticFeaturesV2, SegV2Posteriors) {
        let feats = extract_features_v2_with_noise_cap(samples, sample_rate, global_profile);
        let logits = self.forward_features(&feats.data, feats.num_frames);
        let post = decode_seg_v2_logits(logits, feats.num_frames);
        (feats, post)
    }
}

pub fn decode_seg_v2_logits(logits: Vec<f32>, num_frames: usize) -> SegV2Posteriors {
    let valid_frames = match (
        num_frames.checked_mul(SEG_V2_OUT_DIM),
        num_frames.checked_mul(8),
        num_frames.checked_mul(SEG_V2_ATTR_DIM),
        num_frames.checked_mul(2),
    ) {
        (Some(req), Some(_), Some(_), Some(_)) if logits.len() >= req => num_frames,
        _ => (logits.len() / SEG_V2_OUT_DIM).min(num_frames),
    };
    if valid_frames == 0 {
        return SegV2Posteriors {
            num_frames: 0,
            logits: Vec::new(),
            phone_bnd_5ms: Vec::new(),
            syl_bnd_10ms: Vec::new(),
            manner_probs: Vec::new(),
            articulatory_attrs: Vec::new(),
        };
    }

    let mut phone_bnd_5ms = vec![0.0f32; valid_frames * 2];
    let mut syl_bnd_10ms = vec![0.0f32; valid_frames];
    let mut manner_probs = vec![0.0f32; valid_frames * 8];
    let mut articulatory_attrs = vec![0.0f32; valid_frames * SEG_V2_ATTR_DIM];

    for t in 0..valid_frames {
        let row = &logits[t * SEG_V2_OUT_DIM..(t + 1) * SEG_V2_OUT_DIM];
        phone_bnd_5ms[t * 2] = sigmoid_f32(row[0]);
        phone_bnd_5ms[t * 2 + 1] = sigmoid_f32(row[1]);
        syl_bnd_10ms[t] = sigmoid_f32(row[2]);

        let m_row = &row[3..11];
        let mut max_v = f32::NEG_INFINITY;
        for &v in m_row {
            if v > max_v {
                max_v = v;
            }
        }
        let mut sum = 0.0f32;
        let mp = &mut manner_probs[t * 8..(t + 1) * 8];
        for i in 0..8 {
            let e = (m_row[i] - max_v).exp();
            mp[i] = e;
            sum += e;
        }
        let inv = if sum > 0.0 { 1.0 / sum } else { 0.125 };
        for v in mp.iter_mut() {
            *v *= inv;
        }

        let ap = &mut articulatory_attrs[t * SEG_V2_ATTR_DIM..(t + 1) * SEG_V2_ATTR_DIM];
        for a in 0..SEG_V2_ATTR_DIM {
            ap[a] = sigmoid_f32(row[11 + a]);
        }
    }

    let mut safe_logits = logits;
    safe_logits.truncate(valid_frames * SEG_V2_OUT_DIM);
    SegV2Posteriors {
        num_frames: valid_frames,
        logits: safe_logits,
        phone_bnd_5ms,
        syl_bnd_10ms,
        manner_probs,
        articulatory_attrs,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn load_seg2_bytes() -> Vec<u8> {
        std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/nn/weights/tgrid-seg-2.0.tgnn"
        ))
        .expect("read tgrid-seg-2.0.tgnn")
    }

    fn load_vad2_bytes() -> Vec<u8> {
        std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/nn/weights/tgrid-vad-1.0.tgnn"
        ))
        .expect("read tgrid-vad-1.0.tgnn")
    }

    fn resign_tgnn_v2_crc(bytes: &mut [u8]) {
        let crc = crc32_ieee(&bytes[TGNN_HEADER_BYTES..]);
        bytes[32..36].copy_from_slice(&crc.to_le_bytes());
    }

    #[test]
    fn rejects_malformed_tgnn_v2_overflow_mismatch_and_nan() {
        let builtin_vad2 = load_vad2_bytes();
        let builtin_seg2 = load_seg2_bytes();
        // 0. Builtin models must still parse cleanly under strict validation
        let vad = VadNetV2::from_bytes(&builtin_vad2).expect("builtin VadNetV2 parses");
        let seg = SegNetV2::from_bytes(&builtin_seg2).expect("builtin SegNetV2 parses");

        // 1. Overflowing header offsets (e.g. channel_count = u32::MAX, weight_bytes = u32::MAX)
        let mut vad_ovf = builtin_vad2.clone();
        vad_ovf[24..28].copy_from_slice(&u32::MAX.to_le_bytes());
        vad_ovf[28..32].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(VadNetV2::from_bytes(&vad_ovf).is_err());

        let mut seg_ovf = builtin_seg2.clone();
        seg_ovf[24..28].copy_from_slice(&u32::MAX.to_le_bytes());
        seg_ovf[28..32].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(SegNetV2::from_bytes(&seg_ovf).is_err());

        // 2. Mismatched inter-layer channels (layer 2 c_in != layer 1 c_out) with valid CRC32
        let mut vad_mismatch = builtin_vad2.clone();
        let l2_off = TGNN_HEADER_BYTES + 2 * TGNN_LAYER_DESC_V2_BYTES;
        vad_mismatch[l2_off + 8..l2_off + 10].copy_from_slice(&63u16.to_le_bytes());
        resign_tgnn_v2_crc(&mut vad_mismatch);
        assert_eq!(
            VadNetV2::from_bytes(&vad_mismatch).unwrap_err(),
            TgnnError::InvalidLayerDesc(2)
        );

        let mut seg_mismatch = builtin_seg2.clone();
        let sl2_off = TGNN_HEADER_BYTES + 2 * TGNN_LAYER_DESC_V2_BYTES;
        seg_mismatch[sl2_off + 8..sl2_off + 10].copy_from_slice(&140u16.to_le_bytes());
        resign_tgnn_v2_crc(&mut seg_mismatch);
        assert_eq!(
            SegNetV2::from_bytes(&seg_mismatch).unwrap_err(),
            TgnnError::InvalidLayerDesc(2)
        );

        // 3. NaN bias/scale with valid CRC32 must be cleanly rejected
        let mut vad_nan = builtin_vad2.clone();
        let vad_scales_off = TGNN_HEADER_BYTES + (vad.layers.len() * TGNN_LAYER_DESC_V2_BYTES);
        let vad_biases_off = vad_scales_off + vad.scales.len() * 4;
        vad_nan[vad_biases_off..vad_biases_off + 4].copy_from_slice(&f32::NAN.to_le_bytes());
        resign_tgnn_v2_crc(&mut vad_nan);
        assert_eq!(
            VadNetV2::from_bytes(&vad_nan).unwrap_err(),
            TgnnError::NonFiniteParam(0)
        );

        let mut seg_nan = builtin_seg2.clone();
        let seg_scales_off = TGNN_HEADER_BYTES + (seg.layers.len() * TGNN_LAYER_DESC_V2_BYTES);
        seg_nan[seg_scales_off + 4..seg_scales_off + 8].copy_from_slice(&f32::INFINITY.to_le_bytes());
        resign_tgnn_v2_crc(&mut seg_nan);
        assert_eq!(
            SegNetV2::from_bytes(&seg_nan).unwrap_err(),
            TgnnError::NonFiniteParam(1)
        );

        // 4. Shrinking hidden_dim below res_buf/skip_buf requirement must be rejected
        let mut seg_small_h = builtin_seg2.clone();
        seg_small_h[18..20].copy_from_slice(&16u16.to_le_bytes());
        resign_tgnn_v2_crc(&mut seg_small_h);
        assert!(SegNetV2::from_bytes(&seg_small_h).is_err());

        // 5. Exporting non-finite head weights via try_clone_with_updated_heads_to_bytes returns Err
        let mut bad_heads = seg.extract_head_weights_f32().expect("extract seg heads");
        bad_heads.head_phone_1.biases[0] = f32::NAN;
        assert!(matches!(
            seg.try_clone_with_updated_heads_to_bytes(&bad_heads, "bad"),
            Err(TgnnError::NonFiniteParam(_))
        ));

        // 6. clone_with_updated_heads_to_bytes never panics even on NaN or mismatched shapes
        let safe_seg_bytes = seg.clone_with_updated_heads_to_bytes(&bad_heads, "safe-fallback");
        assert!(SegNetV2::from_bytes(&safe_seg_bytes).is_ok());

        let mut bad_vad_heads = vad.extract_head_weights_f32().expect("extract vad heads");
        bad_vad_heads.head_out.biases[0] = f32::INFINITY;
        assert!(vad.try_clone_with_updated_heads_to_bytes(&bad_vad_heads, "bad").is_err());
        let safe_vad_bytes = vad.clone_with_updated_heads_to_bytes(&bad_vad_heads, "safe-vad");
        assert!(VadNetV2::from_bytes(&safe_vad_bytes).is_ok());

        // 7. SegNetV2 rejects tampered head kernel/dilation/c_out/act_kind or overlapping param_idx
        //    (L26 = head_phone.0, L27 = head_phone.1)
        let mut seg_bad_dil = builtin_seg2.clone();
        let l26_off = TGNN_HEADER_BYTES + 26 * TGNN_LAYER_DESC_V2_BYTES;
        seg_bad_dil[l26_off + 6..l26_off + 8].copy_from_slice(&2u16.to_le_bytes()); // dilation = 2 != 1
        resign_tgnn_v2_crc(&mut seg_bad_dil);
        assert!(SegNetV2::from_bytes(&seg_bad_dil).is_err());

        let mut seg_bad_cout = builtin_seg2.clone();
        let l27_off = TGNN_HEADER_BYTES + 27 * TGNN_LAYER_DESC_V2_BYTES;
        let l31_off = TGNN_HEADER_BYTES + 31 * TGNN_LAYER_DESC_V2_BYTES;
        // Swap 1 emitted channel from manner (13->12) to phone (2->3) keeping total emitted == 16
        seg_bad_cout[l27_off + 10..l27_off + 12].copy_from_slice(&3u16.to_le_bytes());
        seg_bad_cout[l31_off + 10..l31_off + 12].copy_from_slice(&12u16.to_le_bytes());
        resign_tgnn_v2_crc(&mut seg_bad_cout);
        assert!(SegNetV2::from_bytes(&seg_bad_cout).is_err());

        // Overlapping head param_idx with trunk layer param_idx=0 must be rejected
        let mut seg_ovlp_param = builtin_seg2.clone();
        seg_ovlp_param[l27_off + 12..l27_off + 16].copy_from_slice(&0u32.to_le_bytes());
        resign_tgnn_v2_crc(&mut seg_ovlp_param);
        assert!(SegNetV2::from_bytes(&seg_ovlp_param).is_err());

        // 8. VadNetV2 rejects cumulative trunk stride != 2, tampered head act/res_mode, or overlapping weight_off
        let mut vad_bad_stride = builtin_vad2.clone();
        let vl0_off = TGNN_HEADER_BYTES;
        vad_bad_stride[vl0_off + 4..vl0_off + 6].copy_from_slice(&1u16.to_le_bytes()); // stride = 1 != 2
        resign_tgnn_v2_crc(&mut vad_bad_stride);
        assert!(VadNetV2::from_bytes(&vad_bad_stride).is_err());

        let mut vad_ovlp_w = builtin_vad2.clone();
        let vl12_off = TGNN_HEADER_BYTES + 12 * TGNN_LAYER_DESC_V2_BYTES;
        vad_ovlp_w[vl12_off + 16..vl12_off + 20].copy_from_slice(&0u32.to_le_bytes());
        resign_tgnn_v2_crc(&mut vad_ovlp_w);
        assert!(VadNetV2::from_bytes(&vad_ovlp_w).is_err());

        // 9. decode_vad_v2_logits / decode_seg_v2_logits empty Vec and checked_mul overflow safety
        assert_eq!(decode_vad_v2_logits(Vec::new(), 64).num_frames, 0);
        assert_eq!(decode_vad_v2_logits(vec![0.0f32; 3], usize::MAX).num_frames, 1);
        assert_eq!(decode_seg_v2_logits(Vec::new(), 64).num_frames, 0);
        assert_eq!(decode_seg_v2_logits(vec![0.0f32; SEG_V2_OUT_DIM], usize::MAX).num_frames, 1);
    }
}
