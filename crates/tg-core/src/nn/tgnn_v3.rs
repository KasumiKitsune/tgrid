//! Zero-dependency `.tgnn v3` (`ver = 3`, `arch_id = 4`) binary parser, verifier,
//! on-device calibration / head-weight editor, and high-throughput forward engine for
//! `TGrid-Seg 3.0` (`SegNetV3-BiGRU-Pro`).
//!
//! Compiles identically on native desktop (`x86_64` AVX2+FMA / SSE2, `aarch64`) and
//! `wasm32-unknown-unknown` (`simd128` / scalar).

use crate::nn::tgnn::{crc32_ieee, TGNN_HEADER_BYTES, TGNN_MAGIC};
use crate::nn::tgnn_v2::LayerWeightsF32;

pub const TGNN_VERSION_V3: u16 = 3;
pub const SEG_V3_ARCH_ID: u16 = 4;
pub const TGNN_ARCH_SEG_V3: u16 = SEG_V3_ARCH_ID;
pub const TGNN_LAYER_DESC_V3_BYTES: usize = 24;

pub const SEG_V3_IN_DIM: usize = 64;
pub const SEG_V3_OUT_DIM: usize = 29;
pub const SEG_V3_MANNER_DIM: usize = 8;
pub const SEG_V3_ATTR_DIM: usize = 12;
pub const SEG_V3_MAX_SKIP_SLOTS: usize = 4;
pub const SEG_V3_MAX_BYTES: usize = 4_900_000;

/// Auto-chunking constants for long utterances (`n_frames > 1500`, i.e. > 15 s).
/// Uses 12 s chunks with 2.0 s overlap and hard center-crop stitching (never cross-fades peaks).
pub const SEG_V3_CHUNK_TRIGGER_FRAMES: usize = 1500;
pub const SEG_V3_CHUNK_LEN_FRAMES: usize = 1200;
pub const SEG_V3_CHUNK_OVERLAP_FRAMES: usize = 200;

// =========================================================================
// Layer Op / Activation / Quantization / Flag Constants (`.tgnn v3`)
// =========================================================================

pub const OP_V3_PW_1D: u8 = 0;
pub const OP_V3_DW_1D: u8 = 1;
pub const OP_V3_CONV_1D: u8 = 2;
pub const OP_V3_LOCAL_SE: u8 = 3;
pub const OP_V3_BIGRU: u8 = 4;
pub const OP_V3_CONCAT_SKIP_PW: u8 = 5;
pub const OP_V3_SUBPIX_UP2: u8 = 6;
pub const OP_V3_RMSNORM: u8 = 7;

pub const ACT_V3_IDENTITY: u8 = 0;
pub const ACT_V3_RELU6: u8 = 1;
pub const ACT_V3_SILU: u8 = 2;
pub const ACT_V3_GELU: u8 = 3;
pub const ACT_V3_HARDSWISH: u8 = 4;

pub const QUANT_V3_INT8_PER_CH: u8 = 0;
pub const QUANT_V3_FP16_RAW: u8 = 1;
pub const QUANT_V3_NONE: u8 = 2;

pub const FLAG_V3_RESIDUAL_ADD: u8 = 1 << 0;
pub const FLAG_V3_SAVE_RESIDUAL: u8 = 1 << 1;
pub const FLAG_V3_SAVE_SKIP: u8 = 1 << 2;
pub const FLAG_V3_FROM_TRUNK: u8 = 1 << 3;
pub const FLAG_V3_WRITE_HEAD_OUT: u8 = 1 << 4;

const RMSNORM_EPS: f64 = 1e-5;

// =========================================================================
// Header, Layer Descriptor, Output & Head-Weight Types
// =========================================================================

#[derive(Debug, Clone)]
pub struct TgnnHeaderV3 {
    pub version: u16,
    pub arch_id: u16,
    pub sample_rate: u32,
    pub hop_samples: u16,
    pub in_dim: u16,
    pub out_dim: u16,
    pub trunk_dim: u16,
    pub num_layers: u16,
    pub flags: u16,
    pub weight_bytes: u32,
    pub channel_count: u32,
    pub crc32_ieee: u32,
    pub model_tag: String,
}

/// 24-byte little-endian `.tgnn v3` layer descriptor (`<BBBBHHHHHHII`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LayerDescV3 {
    pub op_kind: u8,
    pub act_kind: u8,
    pub quant_kind: u8,
    pub flags: u8,
    pub in_c: u16,
    pub out_c: u16,
    pub kernel: u16,
    pub dilation: u16,
    pub stride: u16,
    pub aux: u16,
    pub weight_offset: u32,
    pub param_offset: u32,
}

/// Decoded 100 Hz / 200 Hz outputs produced by `SegNetV3` (29 channels per 10 ms frame).
#[derive(Debug, Clone)]
pub struct SegV3Output {
    pub n_frames: usize,
    /// 200 Hz (5 ms sub-frame) phone boundary probabilities `[T * 2]` (`+2.5ms`, `+7.5ms`).
    pub phone_bnd_5ms: Vec<f32>,
    /// 200 Hz (5 ms sub-frame) continuous boundary offsets in ms `[-2.5, +2.5]` (`[T * 2]`).
    pub phone_dt_5ms: Vec<f32>,
    /// 100 Hz phone boundary confidence probability `[T]`.
    pub phone_conf: Vec<f32>,
    /// 200 Hz (5 ms sub-frame) stop-release burst probabilities `[T * 2]` (`STOP_CL -> BURST_ASP`).
    pub burst_5ms: Vec<f32>,
    /// 100 Hz (10 ms) syllable boundary probabilities `[T]` (`+5.0ms`).
    pub syl_bnd_10ms: Vec<f32>,
    /// 100 Hz continuous syllable boundary offsets in ms `[-5.0, +5.0]` (`[T]`).
    pub syl_dt_10ms: Vec<f32>,
    /// 100 Hz 8-class acoustic manner softmax probabilities `[T * 8]`.
    pub manner_probs: Vec<f32>,
    /// 100 Hz 12-dim cross-lingual articulatory attribute probabilities `[T * 12]`.
    pub attr_probs: Vec<f32>,
}

/// Dequantized FP32 head weights for all 3 decoupled heads of `SegNetV3`.
#[derive(Debug, Clone)]
pub struct SegV3HeadWeightsF32 {
    /// Phone head layer 0 (typically Conv1d k=5: `[128, 5, 192]`, INT8).
    pub head_phone_0: LayerWeightsF32,
    /// Phone head layer 1 (PW k=1: `[7, 128]`, FP16_RAW).
    pub head_phone_1: LayerWeightsF32,
    /// Syllable head layer 0 (typically Conv1d k=5: `[96, 5, 192]`, INT8).
    pub head_syl_0: LayerWeightsF32,
    /// Syllable head layer 1 (PW k=1: `[2, 96]`, FP16_RAW).
    pub head_syl_1: LayerWeightsF32,
    /// Phonetic (manner + attr) head layer 0 (PW k=1: `[128, 192]`, INT8).
    pub head_phon_0: LayerWeightsF32,
    /// Phonetic (manner + attr) head layer 1 (PW k=1: `[20, 128]`, FP16_RAW).
    pub head_phon_1: LayerWeightsF32,
}

impl SegV3HeadWeightsF32 {
    pub fn all_finite(&self) -> bool {
        self.head_phone_0.all_finite()
            && self.head_phone_1.all_finite()
            && self.head_syl_0.all_finite()
            && self.head_syl_1.all_finite()
            && self.head_phon_0.all_finite()
            && self.head_phon_1.all_finite()
    }
}

// =========================================================================
// IEEE-754 Binary16 (FP16) <-> FP32 Exact Conversion & Math Helpers
// =========================================================================

/// Convert IEEE-754 binary16 (`u16`) to `f32` (handles normals, subnormals, zero, inf, NaN).
#[inline]
pub fn f16_to_f32(bits: u16) -> f32 {
    let sign = ((bits & 0x8000) as u32) << 16;
    let exp = ((bits >> 10) & 0x1F) as u32;
    let mant = (bits & 0x03FF) as u32;

    if exp == 0 {
        if mant == 0 {
            f32::from_bits(sign)
        } else {
            let mut m = mant;
            let mut e: i32 = 127 - 14;
            while (m & 0x0400) == 0 {
                m <<= 1;
                e -= 1;
            }
            m &= 0x03FF;
            f32::from_bits(sign | ((e as u32) << 23) | (m << 13))
        }
    } else if exp == 31 {
        let f_mant = if mant == 0 { 0 } else { (mant << 13) | 0x0040_0000 };
        f32::from_bits(sign | 0x7F80_0000 | f_mant)
    } else {
        let f_exp = (exp + (127 - 15)) << 23;
        f32::from_bits(sign | f_exp | (mant << 13))
    }
}

/// Convert `f32` to IEEE-754 binary16 (`u16`) with exact round-to-nearest-even semantics.
#[inline]
pub fn f32_to_f16(val: f32) -> u16 {
    let bits = val.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xFF) as i32;
    let mant = bits & 0x007F_FFFF;

    if exp == 0xFF {
        if mant == 0 {
            return sign | 0x7C00;
        }
        let qnan_mant = ((mant >> 13) as u16) | 0x0200;
        return sign | 0x7C00 | qnan_mant;
    }

    let e = exp - 112; // exp - 127 + 15
    if e >= 31 {
        return sign | 0x7C00;
    }
    if e <= 0 {
        if e < -10 {
            return sign;
        }
        let m = mant | 0x0080_0000;
        let shift = (14 - e) as u32;
        let half = 1u32 << (shift - 1);
        let rem = m & ((1u32 << shift) - 1);
        let mut h_mant = m >> shift;
        if rem > half || (rem == half && (h_mant & 1) != 0) {
            h_mant += 1;
        }
        return sign | (h_mant as u16);
    }

    let rem = mant & 0x1FFF;
    let mut h_mant = mant >> 13;
    let mut h_exp = e as u32;
    if rem > 0x1000 || (rem == 0x1000 && (h_mant & 1) != 0) {
        h_mant += 1;
        if h_mant == 0x0400 {
            h_mant = 0;
            h_exp += 1;
        }
    }
    if h_exp >= 31 {
        return sign | 0x7C00;
    }
    sign | ((h_exp as u16) << 10) | (h_mant as u16)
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
fn erf_approx_f64(x: f64) -> f64 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    if ax >= 8.0 {
        return sign;
    }
    let t = 1.0 / (1.0 + 0.3275911 * ax);
    let poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t
        + 0.254829592)
        * t;
    sign * (1.0 - poly * (-ax * ax).exp())
}

#[inline(always)]
fn apply_act_v3(v: f32, act_kind: u8) -> f32 {
    match act_kind {
        ACT_V3_RELU6 => v.clamp(0.0, 6.0),
        ACT_V3_SILU => v * sigmoid_f32(v),
        ACT_V3_GELU => {
            let x = v as f64;
            (0.5 * x * (1.0 + erf_approx_f64(x * std::f64::consts::FRAC_1_SQRT_2))) as f32
        }
        ACT_V3_HARDSWISH => v * (v + 3.0).clamp(0.0, 6.0) * (1.0 / 6.0),
        _ => v,
    }
}

#[inline]
fn bytes_as_i8(bytes: &[u8]) -> &[i8] {
    // SAFETY: `u8` and `i8` have identical size (1) and alignment (1), and every bit pattern is valid.
    unsafe { std::slice::from_raw_parts(bytes.as_ptr() as *const i8, bytes.len()) }
}

// =========================================================================
// Span Validation & Binary Packing
// =========================================================================

fn elem_size_for_quant(quant_kind: u8, layer_idx: usize) -> Result<usize, String> {
    match quant_kind {
        QUANT_V3_INT8_PER_CH => Ok(1),
        QUANT_V3_FP16_RAW => Ok(2),
        QUANT_V3_NONE => Ok(0),
        _ => Err(format!(
            "layer #{layer_idx}: unsupported quant_kind {quant_kind}"
        )),
    }
}

/// Returns `((param_start, param_end), (weight_byte_start, weight_byte_end), weight_elem_count)`.
fn layer_storage_spans_v3(
    desc: &LayerDescV3,
    layer_idx: usize,
) -> Result<((usize, usize), (usize, usize), usize), String> {
    let ci = desc.in_c as usize;
    let co = desc.out_c as usize;
    let elem_b = elem_size_for_quant(desc.quant_kind, layer_idx)?;

    let (p_needed, w_elems) = match desc.op_kind {
        OP_V3_PW_1D | OP_V3_CONCAT_SKIP_PW => {
            if desc.quant_kind == QUANT_V3_NONE || ci == 0 || co == 0 {
                return Err(format!("layer #{layer_idx}: invalid PW/CONCAT_SKIP_PW desc"));
            }
            let w = ci
                .checked_mul(co)
                .ok_or_else(|| format!("layer #{layer_idx}: weight count overflow"))?;
            (co, w)
        }
        OP_V3_DW_1D => {
            if desc.quant_kind == QUANT_V3_NONE
                || ci == 0
                || ci != co
                || desc.kernel == 0
                || desc.kernel.is_multiple_of(2)
                || !matches!(desc.stride, 1 | 2)
            {
                return Err(format!("layer #{layer_idx}: invalid DW_1D desc"));
            }
            let d = (desc.dilation as usize).max(1);
            let half_span = ((desc.kernel as usize) / 2)
                .checked_mul(d)
                .ok_or_else(|| format!("layer #{layer_idx}: dilation span overflow"))?;
            if half_span > (isize::MAX as usize) / 2 {
                return Err(format!("layer #{layer_idx}: dilation span too large"));
            }
            let w = (desc.kernel as usize)
                .checked_mul(co)
                .ok_or_else(|| format!("layer #{layer_idx}: DW weight count overflow"))?;
            (co, w)
        }
        OP_V3_CONV_1D => {
            if desc.quant_kind == QUANT_V3_NONE
                || ci == 0
                || co == 0
                || desc.kernel == 0
                || desc.kernel.is_multiple_of(2)
                || !matches!(desc.stride, 1 | 2)
            {
                return Err(format!("layer #{layer_idx}: invalid CONV_1D desc"));
            }
            let d = (desc.dilation as usize).max(1);
            let half_span = ((desc.kernel as usize) / 2)
                .checked_mul(d)
                .ok_or_else(|| format!("layer #{layer_idx}: dilation span overflow"))?;
            if half_span > (isize::MAX as usize) / 2 {
                return Err(format!("layer #{layer_idx}: dilation span too large"));
            }
            let w = co
                .checked_mul(desc.kernel as usize)
                .and_then(|v| v.checked_mul(ci))
                .ok_or_else(|| format!("layer #{layer_idx}: CONV_1D weight count overflow"))?;
            (co, w)
        }
        OP_V3_LOCAL_SE => {
            let se_mid = desc.dilation as usize;
            if desc.quant_kind == QUANT_V3_NONE
                || ci == 0
                || ci != co
                || se_mid == 0
                || desc.kernel == 0
                || desc.kernel.is_multiple_of(2)
            {
                return Err(format!("layer #{layer_idx}: invalid LOCAL_SE desc"));
            }
            let p = se_mid
                .checked_add(ci)
                .ok_or_else(|| format!("layer #{layer_idx}: LOCAL_SE param count overflow"))?;
            let w = ci
                .checked_mul(se_mid)
                .and_then(|v| v.checked_mul(2))
                .ok_or_else(|| format!("layer #{layer_idx}: LOCAL_SE weight count overflow"))?;
            (p, w)
        }
        OP_V3_BIGRU => {
            if desc.quant_kind == QUANT_V3_NONE || ci == 0 || co == 0 || !co.is_multiple_of(2) {
                return Err(format!("layer #{layer_idx}: invalid BIGRU desc"));
            }
            let h = co / 2;
            let p = h
                .checked_mul(12)
                .ok_or_else(|| format!("layer #{layer_idx}: BIGRU param count overflow"))?;
            let w = ci
                .checked_add(h)
                .and_then(|s| s.checked_mul(h))
                .and_then(|v| v.checked_mul(6))
                .ok_or_else(|| format!("layer #{layer_idx}: BIGRU weight count overflow"))?;
            (p, w)
        }
        OP_V3_SUBPIX_UP2 => {
            if desc.quant_kind == QUANT_V3_NONE || ci == 0 || co == 0 {
                return Err(format!("layer #{layer_idx}: invalid SUBPIX_UP2 desc"));
            }
            let p = co
                .checked_mul(2)
                .ok_or_else(|| format!("layer #{layer_idx}: SUBPIX_UP2 param count overflow"))?;
            let w = p
                .checked_mul(ci)
                .ok_or_else(|| format!("layer #{layer_idx}: SUBPIX_UP2 weight count overflow"))?;
            (p, w)
        }
        OP_V3_RMSNORM => {
            if desc.quant_kind != QUANT_V3_NONE || ci == 0 || ci != co {
                return Err(format!("layer #{layer_idx}: invalid RMSNORM desc"));
            }
            (co, 0)
        }
        _ => {
            return Err(format!(
                "layer #{layer_idx}: unsupported op_kind {}",
                desc.op_kind
            ))
        }
    };

    let w_bytes = w_elems
        .checked_mul(elem_b)
        .ok_or_else(|| format!("layer #{layer_idx}: weight byte length overflow"))?;
    let p_idx = usize::try_from(desc.param_offset)
        .map_err(|_| format!("layer #{layer_idx}: param_offset overflow"))?;
    let w_off = usize::try_from(desc.weight_offset)
        .map_err(|_| format!("layer #{layer_idx}: weight_offset overflow"))?;
    let p_end = p_idx
        .checked_add(p_needed)
        .ok_or_else(|| format!("layer #{layer_idx}: param end overflow"))?;
    let w_end = w_off
        .checked_add(w_bytes)
        .ok_or_else(|| format!("layer #{layer_idx}: weight end overflow"))?;
    Ok(((p_idx, p_end), (w_off, w_end), w_elems))
}

fn verify_disjoint_layer_storage_v3(
    layers: &[LayerDescV3],
    n_channels: usize,
    n_weight_bytes: usize,
) -> Result<(), String> {
    let mut p_ranges: Vec<(usize, usize, usize)> = Vec::with_capacity(layers.len());
    let mut w_ranges: Vec<(usize, usize, usize)> = Vec::with_capacity(layers.len());
    for (idx, desc) in layers.iter().enumerate() {
        let ((p0, p1), (w0, w1), _) = layer_storage_spans_v3(desc, idx)?;
        if p1 > n_channels || w1 > n_weight_bytes {
            return Err(format!(
                "layer #{idx}: out-of-bounds storage span (params {p0}..{p1}/{n_channels}, weights {w0}..{w1}/{n_weight_bytes})"
            ));
        }
        if p1 > p0 {
            p_ranges.push((p0, p1, idx));
        }
        if w1 > w0 {
            w_ranges.push((w0, w1, idx));
        }
    }
    p_ranges.sort_unstable_by_key(|r| (r.0, r.1));
    for win in p_ranges.windows(2) {
        if win[1].0 < win[0].1 {
            return Err(format!(
                "overlapping param_offset between layers #{} and #{}",
                win[0].2, win[1].2
            ));
        }
    }
    w_ranges.sort_unstable_by_key(|r| (r.0, r.1));
    for win in w_ranges.windows(2) {
        if win[1].0 < win[0].1 {
            return Err(format!(
                "overlapping weight_offset between layers #{} and #{}",
                win[0].2, win[1].2
            ));
        }
    }
    Ok(())
}

/// Serialize a `.tgnn v3` binary (64 B header + `24*L` layer descs + `f32` scales + `f32` biases +
/// raw weight blob) and compute the IEEE 802.3 CRC32 over `bytes[64..]`.
pub fn pack_tgnn_v3_bytes(
    header: &TgnnHeaderV3,
    layers: &[LayerDescV3],
    scales: &[f32],
    biases: &[f32],
    weights_blob: &[u8],
    model_tag: &str,
) -> Vec<u8> {
    let n_layers = layers.len();
    let n_channels = scales.len();
    let n_weights = weights_blob.len();
    debug_assert_eq!(n_channels, biases.len());

    let payload_len = n_layers * TGNN_LAYER_DESC_V3_BYTES + n_channels * 8 + n_weights;
    let mut out = Vec::with_capacity(TGNN_HEADER_BYTES + payload_len);
    out.resize(TGNN_HEADER_BYTES, 0u8);

    // Layer descriptors (<BBBBHHHHHHII)
    for d in layers {
        out.push(d.op_kind);
        out.push(d.act_kind);
        out.push(d.quant_kind);
        out.push(d.flags);
        out.extend_from_slice(&d.in_c.to_le_bytes());
        out.extend_from_slice(&d.out_c.to_le_bytes());
        out.extend_from_slice(&d.kernel.to_le_bytes());
        out.extend_from_slice(&d.dilation.to_le_bytes());
        out.extend_from_slice(&d.stride.to_le_bytes());
        out.extend_from_slice(&d.aux.to_le_bytes());
        out.extend_from_slice(&d.weight_offset.to_le_bytes());
        out.extend_from_slice(&d.param_offset.to_le_bytes());
    }

    for &s in scales {
        out.extend_from_slice(&s.to_le_bytes());
    }
    for &b in biases {
        out.extend_from_slice(&b.to_le_bytes());
    }
    out.extend_from_slice(weights_blob);

    let crc = crc32_ieee(&out[TGNN_HEADER_BYTES..]);

    out[0..4].copy_from_slice(TGNN_MAGIC);
    out[4..6].copy_from_slice(&header.version.to_le_bytes());
    out[6..8].copy_from_slice(&header.arch_id.to_le_bytes());
    out[8..12].copy_from_slice(&header.sample_rate.to_le_bytes());
    out[12..14].copy_from_slice(&header.hop_samples.to_le_bytes());
    out[14..16].copy_from_slice(&header.in_dim.to_le_bytes());
    out[16..18].copy_from_slice(&header.out_dim.to_le_bytes());
    out[18..20].copy_from_slice(&header.trunk_dim.to_le_bytes());
    out[20..22].copy_from_slice(&(n_layers as u16).to_le_bytes());
    out[22..24].copy_from_slice(&header.flags.to_le_bytes());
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

// =========================================================================
// Fast T-Tiled GEMM & SIMD Helpers (Delegates to `crate::fft_pow2` SIMD)
// =========================================================================

#[inline]
fn dot8_f32_i8_tiled(inp: &[f32], t0: usize, stride: usize, w_row: &[i8]) -> [f32; 8] {
    let n = w_row.len();
    let xs = [
        &inp[t0 * stride..t0 * stride + n],
        &inp[(t0 + 1) * stride..(t0 + 1) * stride + n],
        &inp[(t0 + 2) * stride..(t0 + 2) * stride + n],
        &inp[(t0 + 3) * stride..(t0 + 3) * stride + n],
        &inp[(t0 + 4) * stride..(t0 + 4) * stride + n],
        &inp[(t0 + 5) * stride..(t0 + 5) * stride + n],
        &inp[(t0 + 6) * stride..(t0 + 6) * stride + n],
        &inp[(t0 + 7) * stride..(t0 + 7) * stride + n],
    ];
    crate::fft_pow2::dot8_f32_i8_simd(xs, w_row)
}

#[inline]
fn dot8_f32_f32_tiled(inp: &[f32], t0: usize, stride: usize, w_row: &[f32]) -> [f32; 8] {
    let n = w_row.len();
    let xs = [
        &inp[t0 * stride..t0 * stride + n],
        &inp[(t0 + 1) * stride..(t0 + 1) * stride + n],
        &inp[(t0 + 2) * stride..(t0 + 2) * stride + n],
        &inp[(t0 + 3) * stride..(t0 + 3) * stride + n],
        &inp[(t0 + 4) * stride..(t0 + 4) * stride + n],
        &inp[(t0 + 5) * stride..(t0 + 5) * stride + n],
        &inp[(t0 + 6) * stride..(t0 + 6) * stride + n],
        &inp[(t0 + 7) * stride..(t0 + 7) * stride + n],
    ];
    crate::fft_pow2::dot8_f32_simd(xs, w_row)
}

/// Weight view for a layer: either raw INT8 slice (`scales` applied) or pre-unpacked FP16->FP32 slice.
#[derive(Clone, Copy)]
enum LayerWeightsRef<'a> {
    Int8(&'a [i8]),
    Fp32(&'a [f32]),
}

// =========================================================================
// Layer Operators (`.tgnn v3`)
// =========================================================================

#[allow(clippy::too_many_arguments)]
fn run_pointwise_1d_v3_serial(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
) {
    const T_MACRO: usize = 256;
    let t8 = t_len & !7;
    match weights {
        LayerWeightsRef::Int8(w_i8) => {
            crate::fft_pow2::gemm_i8_ws_f32(
                inp,
                out,
                t_len,
                c_in,
                c_out,
                w_i8,
                scales,
                biases,
                &|v| apply_act_v3(v, act_kind),
            );
        }
        LayerWeightsRef::Fp32(w_f32) => {
            let oc_blk = (12_288 / (c_in.max(1) * 4)).clamp(8, 32);
            let mut tb = 0usize;
            while tb < t8 {
                let tb_end = (tb + T_MACRO).min(t8);
                let mut ob = 0usize;
                while ob < c_out {
                    let ob_end = (ob + oc_blk).min(c_out);
                    let mut t0 = tb;
                    while t0 < tb_end {
                        for o in ob..ob_end {
                            let w_row = &w_f32[o * c_in..(o + 1) * c_in];
                            let accs = dot8_f32_f32_tiled(inp, t0, c_in, w_row);
                            let bi = biases[o];
                            for b in 0..8 {
                                out[(t0 + b) * c_out + o] = apply_act_v3(accs[b] + bi, act_kind);
                            }
                        }
                        t0 += 8;
                    }
                    ob = ob_end;
                }
                tb = tb_end;
            }
            for t in t8..t_len {
                let x = &inp[t * c_in..(t + 1) * c_in];
                let y = &mut out[t * c_out..(t + 1) * c_out];
                for o in 0..c_out {
                    let w_row = &w_f32[o * c_in..(o + 1) * c_in];
                    let acc = crate::fft_pow2::dot_f32_simd(x, w_row);
                    y[o] = apply_act_v3(acc + biases[o], act_kind);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments, unused_variables)]
fn run_pointwise_1d_v3(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
    worker_budget: usize,
) {
    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    {
        let work = t_len.saturating_mul(c_in).saturating_mul(c_out);
        if worker_budget >= 2 && t_len >= 64 && work >= 1_000_000 {
            let frames_per_worker = ((t_len.div_ceil(worker_budget) + 7) & !7).max(64);
            let out_chunk_elems = frames_per_worker * c_out;
            std::thread::scope(|s| {
                let mut chunks = out.chunks_mut(out_chunk_elems).enumerate();
                let first = chunks.next();
                for (idx, out_chunk) in chunks {
                    let t_start = idx * frames_per_worker;
                    let chunk_frames = out_chunk.len() / c_out;
                    let inp_chunk = &inp[t_start * c_in..(t_start + chunk_frames) * c_in];
                    s.spawn(move || {
                        run_pointwise_1d_v3_serial(
                            inp_chunk,
                            out_chunk,
                            chunk_frames,
                            c_in,
                            c_out,
                            weights,
                            scales,
                            biases,
                            act_kind,
                        );
                    });
                }
                if let Some((_, out_chunk)) = first {
                    let chunk_frames = out_chunk.len() / c_out;
                    let inp_chunk = &inp[..chunk_frames * c_in];
                    run_pointwise_1d_v3_serial(
                        inp_chunk,
                        out_chunk,
                        chunk_frames,
                        c_in,
                        c_out,
                        weights,
                        scales,
                        biases,
                        act_kind,
                    );
                }
            });
            return;
        }
    }
    run_pointwise_1d_v3_serial(
        inp, out, t_len, c_in, c_out, weights, scales, biases, act_kind,
    );
}

#[allow(clippy::too_many_arguments)]
fn run_concat_skip_pw_v3_serial(
    inp_a: &[f32],
    inp_b: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_a: usize,
    c_b: usize,
    c_out: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
) {
    const T_MACRO: usize = 256;
    let c_in = c_a + c_b;
    let t8 = t_len & !7;
    match weights {
        LayerWeightsRef::Int8(w_i8) => {
            let oc_blk = (12_288 / c_in.max(1)).clamp(16, 64);
            let mut tb = 0usize;
            while tb < t8 {
                let tb_end = (tb + T_MACRO).min(t8);
                let mut ob = 0usize;
                while ob < c_out {
                    let ob_end = (ob + oc_blk).min(c_out);
                    let mut t0 = tb;
                    while t0 < tb_end {
                        for o in ob..ob_end {
                            let w_row = &w_i8[o * c_in..(o + 1) * c_in];
                            let acc_a = dot8_f32_i8_tiled(inp_a, t0, c_a, &w_row[..c_a]);
                            let acc_b = dot8_f32_i8_tiled(inp_b, t0, c_b, &w_row[c_a..]);
                            let sc = scales[o];
                            let bi = biases[o];
                            for b in 0..8 {
                                out[(t0 + b) * c_out + o] =
                                    apply_act_v3((acc_a[b] + acc_b[b]) * sc + bi, act_kind);
                            }
                        }
                        t0 += 8;
                    }
                    ob = ob_end;
                }
                tb = tb_end;
            }
            for t in t8..t_len {
                let xa = &inp_a[t * c_a..(t + 1) * c_a];
                let xb = &inp_b[t * c_b..(t + 1) * c_b];
                let y = &mut out[t * c_out..(t + 1) * c_out];
                for o in 0..c_out {
                    let w_row = &w_i8[o * c_in..(o + 1) * c_in];
                    let acc = crate::fft_pow2::dot_f32_i8_simd(xa, &w_row[..c_a])
                        + crate::fft_pow2::dot_f32_i8_simd(xb, &w_row[c_a..]);
                    y[o] = apply_act_v3(acc * scales[o] + biases[o], act_kind);
                }
            }
        }
        LayerWeightsRef::Fp32(w_f32) => {
            let oc_blk = (12_288 / (c_in.max(1) * 4)).clamp(8, 32);
            let mut tb = 0usize;
            while tb < t8 {
                let tb_end = (tb + T_MACRO).min(t8);
                let mut ob = 0usize;
                while ob < c_out {
                    let ob_end = (ob + oc_blk).min(c_out);
                    let mut t0 = tb;
                    while t0 < tb_end {
                        for o in ob..ob_end {
                            let w_row = &w_f32[o * c_in..(o + 1) * c_in];
                            let acc_a = dot8_f32_f32_tiled(inp_a, t0, c_a, &w_row[..c_a]);
                            let acc_b = dot8_f32_f32_tiled(inp_b, t0, c_b, &w_row[c_a..]);
                            let bi = biases[o];
                            for b in 0..8 {
                                out[(t0 + b) * c_out + o] =
                                    apply_act_v3(acc_a[b] + acc_b[b] + bi, act_kind);
                            }
                        }
                        t0 += 8;
                    }
                    ob = ob_end;
                }
                tb = tb_end;
            }
            for t in t8..t_len {
                let xa = &inp_a[t * c_a..(t + 1) * c_a];
                let xb = &inp_b[t * c_b..(t + 1) * c_b];
                let y = &mut out[t * c_out..(t + 1) * c_out];
                for o in 0..c_out {
                    let w_row = &w_f32[o * c_in..(o + 1) * c_in];
                    let acc = crate::fft_pow2::dot_f32_simd(xa, &w_row[..c_a])
                        + crate::fft_pow2::dot_f32_simd(xb, &w_row[c_a..]);
                    y[o] = apply_act_v3(acc + biases[o], act_kind);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments, unused_variables)]
fn run_concat_skip_pw_v3(
    inp_a: &[f32],
    inp_b: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_a: usize,
    c_b: usize,
    c_out: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
    worker_budget: usize,
) {
    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    {
        let c_in = c_a + c_b;
        let work = t_len.saturating_mul(c_in).saturating_mul(c_out);
        if worker_budget >= 2 && t_len >= 64 && work >= 1_000_000 {
            let frames_per_worker = ((t_len.div_ceil(worker_budget) + 7) & !7).max(64);
            let out_chunk_elems = frames_per_worker * c_out;
            std::thread::scope(|s| {
                let mut chunks = out.chunks_mut(out_chunk_elems).enumerate();
                let first = chunks.next();
                for (idx, out_chunk) in chunks {
                    let t_start = idx * frames_per_worker;
                    let chunk_frames = out_chunk.len() / c_out;
                    let a_chunk = &inp_a[t_start * c_a..(t_start + chunk_frames) * c_a];
                    let b_chunk = &inp_b[t_start * c_b..(t_start + chunk_frames) * c_b];
                    s.spawn(move || {
                        run_concat_skip_pw_v3_serial(
                            a_chunk,
                            b_chunk,
                            out_chunk,
                            chunk_frames,
                            c_a,
                            c_b,
                            c_out,
                            weights,
                            scales,
                            biases,
                            act_kind,
                        );
                    });
                }
                if let Some((_, out_chunk)) = first {
                    let chunk_frames = out_chunk.len() / c_out;
                    let a_chunk = &inp_a[..chunk_frames * c_a];
                    let b_chunk = &inp_b[..chunk_frames * c_b];
                    run_concat_skip_pw_v3_serial(
                        a_chunk,
                        b_chunk,
                        out_chunk,
                        chunk_frames,
                        c_a,
                        c_b,
                        c_out,
                        weights,
                        scales,
                        biases,
                        act_kind,
                    );
                }
            });
            return;
        }
    }
    run_concat_skip_pw_v3_serial(
        inp_a, inp_b, out, t_len, c_a, c_b, c_out, weights, scales, biases, act_kind,
    );
}

#[allow(clippy::too_many_arguments)]
fn run_depthwise_1d_v3(
    inp: &[f32],
    out: &mut [f32],
    t_in: usize,
    t_out: usize,
    c: usize,
    kernel: usize,
    stride: usize,
    dilation: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
    acc_row: &mut [f32],
) {
    let half = (kernel / 2) * dilation;
    let last_t = (t_in - 1) as isize;
    let acc = &mut acc_row[..c];

    match weights {
        LayerWeightsRef::Int8(w_i8) => {
            for m in 0..t_out {
                acc.fill(0.0);
                let center = (m * stride) as isize;
                for k in 0..kernel {
                    let src_t = (center + ((k * dilation) as isize) - (half as isize))
                        .clamp(0, last_t) as usize;
                    let x = &inp[src_t * c..(src_t + 1) * c];
                    let w_tap = &w_i8[k * c..(k + 1) * c];
                    crate::fft_pow2::fma_slice_f32_i8_simd(acc, x, w_tap);
                }
                let y = &mut out[m * c..(m + 1) * c];
                for ch in 0..c {
                    y[ch] = apply_act_v3(acc[ch] * scales[ch] + biases[ch], act_kind);
                }
            }
        }
        LayerWeightsRef::Fp32(w_f32) => {
            for m in 0..t_out {
                acc.fill(0.0);
                let center = (m * stride) as isize;
                for k in 0..kernel {
                    let src_t = (center + ((k * dilation) as isize) - (half as isize))
                        .clamp(0, last_t) as usize;
                    let x = &inp[src_t * c..(src_t + 1) * c];
                    let w_tap = &w_f32[k * c..(k + 1) * c];
                    crate::fft_pow2::fma_slice_f32_simd(acc, x, w_tap);
                }
                let y = &mut out[m * c..(m + 1) * c];
                for ch in 0..c {
                    y[ch] = apply_act_v3(acc[ch] + biases[ch], act_kind);
                }
            }
        }
    }
}

/// Serial weight-stationary Conv1d over output frame range `[m_start..m_end]` writing into
/// `out[0..(m_end - m_start) * c_out]`.
#[allow(clippy::too_many_arguments)]
fn run_conv_1d_v3_range(
    inp: &[f32],
    out: &mut [f32],
    t_in: usize,
    m_start: usize,
    m_end: usize,
    c_in: usize,
    c_out: usize,
    kernel: usize,
    stride: usize,
    dilation: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
    patch_buf: &mut Vec<f32>,
) {
    const T_BLK: usize = 32;
    let half = (kernel / 2) * dilation;
    let last_t = (t_in - 1) as isize;
    let kc = kernel * c_in;
    let n_out = m_end - m_start;
    let need_patch = T_BLK * kc;
    if patch_buf.len() < need_patch {
        patch_buf.resize(need_patch, 0.0);
    }

    let n8 = n_out & !7;
    let mut blk_off = 0usize;
    while blk_off < n8 {
        let blk_frames = (n8 - blk_off).min(T_BLK);
        for b in 0..blk_frames {
            let center = ((m_start + blk_off + b) * stride) as isize;
            let p_dst = &mut patch_buf[b * kc..(b + 1) * kc];
            for k in 0..kernel {
                let src_t = (center + ((k * dilation) as isize) - (half as isize))
                    .clamp(0, last_t) as usize;
                let x = &inp[src_t * c_in..(src_t + 1) * c_in];
                p_dst[k * c_in..(k + 1) * c_in].copy_from_slice(x);
            }
        }
        match weights {
            LayerWeightsRef::Int8(w_i8) => {
                crate::fft_pow2::gemm_i8_ws_f32(
                    &patch_buf[..blk_frames * kc],
                    &mut out[blk_off * c_out..(blk_off + blk_frames) * c_out],
                    blk_frames,
                    kc,
                    c_out,
                    w_i8,
                    scales,
                    biases,
                    &|v| apply_act_v3(v, act_kind),
                );
            }
            LayerWeightsRef::Fp32(w_f32) => {
                let oc_blk = (12_288 / (kc.max(1) * 4)).clamp(4, 32);
                let mut ob = 0usize;
                while ob < c_out {
                    let ob_end = (ob + oc_blk).min(c_out);
                    let mut b0 = 0usize;
                    while b0 < blk_frames {
                        for o in ob..ob_end {
                            let w_row = &w_f32[o * kc..(o + 1) * kc];
                            let accs = dot8_f32_f32_tiled(patch_buf, b0, kc, w_row);
                            let bi = biases[o];
                            for b in 0..8 {
                                out[(blk_off + b0 + b) * c_out + o] =
                                    apply_act_v3(accs[b] + bi, act_kind);
                            }
                        }
                        b0 += 8;
                    }
                    ob = ob_end;
                }
            }
        }
        blk_off += blk_frames;
    }

    let patch = &mut patch_buf[..kc];
    for local_m in n8..n_out {
        let center = ((m_start + local_m) * stride) as isize;
        for k in 0..kernel {
            let src_t = (center + ((k * dilation) as isize) - (half as isize)).clamp(0, last_t)
                as usize;
            let x = &inp[src_t * c_in..(src_t + 1) * c_in];
            patch[k * c_in..(k + 1) * c_in].copy_from_slice(x);
        }
        let y = &mut out[local_m * c_out..(local_m + 1) * c_out];
        match weights {
            LayerWeightsRef::Int8(w_i8) => {
                for o in 0..c_out {
                    let w_row = &w_i8[o * kc..(o + 1) * kc];
                    let acc = crate::fft_pow2::dot_f32_i8_simd(patch, w_row);
                    y[o] = apply_act_v3(acc * scales[o] + biases[o], act_kind);
                }
            }
            LayerWeightsRef::Fp32(w_f32) => {
                for o in 0..c_out {
                    let w_row = &w_f32[o * kc..(o + 1) * kc];
                    let acc = crate::fft_pow2::dot_f32_simd(patch, w_row);
                    y[o] = apply_act_v3(acc + biases[o], act_kind);
                }
            }
        }
    }
}

/// Full Conv1d with replicate boundary padding and weight-stationary T-tiled `B = 8` patch GEMM.
/// Weight layout: `[out_c, kernel, in_c]` row-major.
#[allow(clippy::too_many_arguments, unused_variables)]
fn run_conv_1d_v3(
    inp: &[f32],
    out: &mut [f32],
    t_in: usize,
    t_out: usize,
    c_in: usize,
    c_out: usize,
    kernel: usize,
    stride: usize,
    dilation: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
    patch_buf: &mut Vec<f32>,
    worker_budget: usize,
) {
    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    {
        let kc = kernel * c_in;
        let work = t_out.saturating_mul(kc).saturating_mul(c_out);
        if worker_budget >= 2 && t_out >= 64 && work >= 1_000_000 {
            let frames_per_worker = ((t_out.div_ceil(worker_budget) + 7) & !7).max(32);
            let out_chunk_elems = frames_per_worker * c_out;
            std::thread::scope(|s| {
                let mut chunks = out.chunks_mut(out_chunk_elems).enumerate();
                let first = chunks.next();
                for (idx, out_chunk) in chunks {
                    let m_start = idx * frames_per_worker;
                    let m_end = m_start + out_chunk.len() / c_out;
                    s.spawn(move || {
                        let mut local_patch = Vec::new();
                        run_conv_1d_v3_range(
                            inp,
                            out_chunk,
                            t_in,
                            m_start,
                            m_end,
                            c_in,
                            c_out,
                            kernel,
                            stride,
                            dilation,
                            weights,
                            scales,
                            biases,
                            act_kind,
                            &mut local_patch,
                        );
                    });
                }
                if let Some((_, out_chunk)) = first {
                    let m_end = out_chunk.len() / c_out;
                    run_conv_1d_v3_range(
                        inp,
                        out_chunk,
                        t_in,
                        0,
                        m_end,
                        c_in,
                        c_out,
                        kernel,
                        stride,
                        dilation,
                        weights,
                        scales,
                        biases,
                        act_kind,
                        patch_buf,
                    );
                }
            });
            return;
        }
    }
    run_conv_1d_v3_range(
        inp,
        out,
        t_in,
        0,
        t_out,
        c_in,
        c_out,
        kernel,
        stride,
        dilation,
        weights,
        scales,
        biases,
        act_kind,
        patch_buf,
    );
}

/// Shift-invariant Local Squeeze-Excitation block using reusable scratch buffers (zero per-layer alloc).
#[allow(clippy::too_many_arguments)]
fn run_local_se_v3(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c: usize,
    se_mid: usize,
    pool_k: usize,
    weights: LayerWeightsRef<'_>,
    sc1: &[f32],
    bi1: &[f32],
    sc2: &[f32],
    bi2: &[f32],
    act_kind: u8,
    prefix_buf: &mut Vec<f64>,
    pooled_buf: &mut Vec<f32>,
    mid_buf: &mut Vec<f32>,
) {
    let half = (pool_k / 2) as isize;
    let inv_k = 1.0 / (pool_k as f64);
    let last_t = (t_len - 1) as isize;

    let need_prefix = (t_len + 1) * c;
    if prefix_buf.len() < need_prefix {
        prefix_buf.resize(need_prefix, 0.0);
    }
    prefix_buf[..c].fill(0.0);
    for t in 0..t_len {
        let prev_off = t * c;
        let cur_off = (t + 1) * c;
        let x = &inp[t * c..(t + 1) * c];
        for ch in 0..c {
            prefix_buf[cur_off + ch] = prefix_buf[prev_off + ch] + (x[ch] as f64);
        }
    }

    if pooled_buf.len() < c {
        pooled_buf.resize(c, 0.0);
    }
    if mid_buf.len() < se_mid {
        mid_buf.resize(se_mid, 0.0);
    }
    let pooled = &mut pooled_buf[..c];
    let mid = &mut mid_buf[..se_mid];

    let x_first = &inp[0..c];
    let x_last = &inp[(t_len - 1) * c..t_len * c];
    let w1_len = se_mid * c;
    let w2_len = c * se_mid;

    for t in 0..t_len {
        let ti = t as isize;
        let lo = ti - half;
        let hi = ti + half;
        let left_rep = (-lo).max(0) as f64;
        let right_rep = (hi - last_t).max(0) as f64;
        let c_lo = lo.max(0) as usize;
        let c_hi = hi.min(last_t) as usize;
        let p_lo = &prefix_buf[c_lo * c..(c_lo + 1) * c];
        let p_hi = &prefix_buf[(c_hi + 1) * c..(c_hi + 2) * c];

        for ch in 0..c {
            let s = left_rep * (x_first[ch] as f64)
                + (p_hi[ch] - p_lo[ch])
                + right_rep * (x_last[ch] as f64);
            pooled[ch] = (s * inv_k) as f32;
        }

        let x_t = &inp[t * c..(t + 1) * c];
        let y_t = &mut out[t * c..(t + 1) * c];

        match weights {
            LayerWeightsRef::Int8(w_i8) => {
                let w1 = &w_i8[..w1_len];
                let w2 = &w_i8[w1_len..w1_len + w2_len];
                for m in 0..se_mid {
                    let w_row = &w1[m * c..(m + 1) * c];
                    let acc = crate::fft_pow2::dot_f32_i8_simd(pooled, w_row);
                    mid[m] = apply_act_v3(acc * sc1[m] + bi1[m], act_kind);
                }
                for ch in 0..c {
                    let w_row = &w2[ch * se_mid..(ch + 1) * se_mid];
                    let acc = crate::fft_pow2::dot_f32_i8_simd(mid, w_row);
                    let gate = sigmoid_f32(acc * sc2[ch] + bi2[ch]);
                    y_t[ch] = x_t[ch] * gate;
                }
            }
            LayerWeightsRef::Fp32(w_f32) => {
                let w1 = &w_f32[..w1_len];
                let w2 = &w_f32[w1_len..w1_len + w2_len];
                for m in 0..se_mid {
                    let w_row = &w1[m * c..(m + 1) * c];
                    let acc = crate::fft_pow2::dot_f32_simd(pooled, w_row);
                    mid[m] = apply_act_v3(acc + bi1[m], act_kind);
                }
                for ch in 0..c {
                    let w_row = &w2[ch * se_mid..(ch + 1) * se_mid];
                    let acc = crate::fft_pow2::dot_f32_simd(mid, w_row);
                    let gate = sigmoid_f32(acc + bi2[ch]);
                    y_t[ch] = x_t[ch] * gate;
                }
            }
        }
    }
}

/// Hoist `GI[0..t_len, 0..g3] = X @ W_ih^T * sc_ih + bi_ih` outside the serial GRU loop
/// using weight-stationary `B = 8` T-tiled GEMM and storing exact `f64` pre-activations.
fn precompute_gru_gi(
    inp: &[f32],
    t_len: usize,
    c_in: usize,
    g3: usize,
    w_ih: LayerWeightsRef<'_>,
    sc_ih: &[f32],
    bi_ih: &[f32],
    gi_all: &mut [f64],
) {
    const T_MACRO: usize = 256;
    let t8 = t_len & !7;
    match w_ih {
        LayerWeightsRef::Int8(w_i8) => {
            crate::fft_pow2::gemm_i8_ws_f64(inp, gi_all, t_len, c_in, g3, w_i8, sc_ih, bi_ih);
        }
        LayerWeightsRef::Fp32(w_f32) => {
            let oc_blk = (12_288 / (c_in.max(1) * 4)).clamp(8, 32);
            let mut tb = 0usize;
            while tb < t8 {
                let tb_end = (tb + T_MACRO).min(t8);
                let mut ob = 0usize;
                while ob < g3 {
                    let ob_end = (ob + oc_blk).min(g3);
                    let mut t0 = tb;
                    while t0 < tb_end {
                        for o in ob..ob_end {
                            let w_row = &w_f32[o * c_in..(o + 1) * c_in];
                            let accs = dot8_f32_f32_tiled(inp, t0, c_in, w_row);
                            let bi = bi_ih[o] as f64;
                            for b in 0..8 {
                                gi_all[(t0 + b) * g3 + o] = (accs[b] as f64) + bi;
                            }
                        }
                        t0 += 8;
                    }
                    ob = ob_end;
                }
                tb = tb_end;
            }
            for t in t8..t_len {
                let x = &inp[t * c_in..(t + 1) * c_in];
                let gi_t = &mut gi_all[t * g3..(t + 1) * g3];
                for o in 0..g3 {
                    let w_row = &w_f32[o * c_in..(o + 1) * c_in];
                    let acc = crate::fft_pow2::dot_f32_simd(x, w_row) as f64;
                    gi_t[o] = acc + (bi_ih[o] as f64);
                }
            }
        }
    }
}

#[inline]
fn run_gru_hidden_gemv_v3(
    h_state: &[f32],
    w_hh: LayerWeightsRef<'_>,
    sc_hh: &[f32],
    bi_hh: &[f32],
    gh: &mut [f64],
) {
    match w_hh {
        LayerWeightsRef::Int8(wh) => {
            crate::fft_pow2::gemv_f32_i8_f64_simd(h_state, wh, sc_hh, bi_hh, gh);
        }
        LayerWeightsRef::Fp32(wh) => {
            crate::fft_pow2::gemv_f32_f32_f64_simd(h_state, wh, bi_hh, gh);
        }
    }
}

/// Bidirectional GRU with hoisted weight-stationary `GI = X @ W_ih^T` GEMM, 4-row SIMD `W_hh @ h`
/// GEMV, optional 2-thread forward/backward parallelism, and exact `f64` gate math matching
/// PyTorch `nn.GRU` and `tgnn_v2.rs` (`[r, z, n]` gate order).
#[allow(clippy::too_many_arguments, unused_variables)]
fn run_bigru_1d_v3(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    h_dim: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    gi_buf: &mut Vec<f64>,
    gh_buf: &mut Vec<f64>,
    h_buf: &mut Vec<f32>,
    worker_budget: usize,
) {
    let g3 = 3 * h_dim;
    let out_stride = 2 * h_dim;
    let w_ih_len = g3 * c_in;
    let w_hh_len = g3 * h_dim;
    let bwd_off = w_ih_len + w_hh_len;

    let (w_ih_f, w_hh_f, w_ih_b, w_hh_b) = match weights {
        LayerWeightsRef::Int8(w) => (
            LayerWeightsRef::Int8(&w[..w_ih_len]),
            LayerWeightsRef::Int8(&w[w_ih_len..w_ih_len + w_hh_len]),
            LayerWeightsRef::Int8(&w[bwd_off..bwd_off + w_ih_len]),
            LayerWeightsRef::Int8(&w[bwd_off + w_ih_len..bwd_off + w_ih_len + w_hh_len]),
        ),
        LayerWeightsRef::Fp32(w) => (
            LayerWeightsRef::Fp32(&w[..w_ih_len]),
            LayerWeightsRef::Fp32(&w[w_ih_len..w_ih_len + w_hh_len]),
            LayerWeightsRef::Fp32(&w[bwd_off..bwd_off + w_ih_len]),
            LayerWeightsRef::Fp32(&w[bwd_off + w_ih_len..bwd_off + w_ih_len + w_hh_len]),
        ),
    };

    let sc_ih_f = &scales[..g3];
    let bi_ih_f = &biases[..g3];
    let sc_hh_f = &scales[g3..2 * g3];
    let bi_hh_f = &biases[g3..2 * g3];
    let sc_ih_b = &scales[2 * g3..3 * g3];
    let bi_ih_b = &biases[2 * g3..3 * g3];
    let sc_hh_b = &scales[3 * g3..4 * g3];
    let bi_hh_b = &biases[3 * g3..4 * g3];

    let need_gi = t_len * g3;
    if gi_buf.len() < need_gi {
        gi_buf.resize(need_gi, 0.0);
    }
    if gh_buf.len() < g3 {
        gh_buf.resize(g3, 0.0);
    }
    if h_buf.len() < h_dim {
        h_buf.resize(h_dim, 0.0);
    }

    let gi_all = &mut gi_buf[..need_gi];
    let gh = &mut gh_buf[..g3];
    let h_state = &mut h_buf[..h_dim];

    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    if worker_budget >= 2 && t_len >= 8 {
        let mut bwd_out = vec![0.0f32; t_len * h_dim];
        std::thread::scope(|s| {
            let bwd_out_slice = bwd_out.as_mut_slice();
            let bwd_handle = s.spawn(move || {
                let mut gi_b = vec![0.0f64; need_gi];
                let mut gh_b = vec![0.0f64; g3];
                let mut h_b = vec![0.0f32; h_dim];
                precompute_gru_gi(inp, t_len, c_in, g3, w_ih_b, sc_ih_b, bi_ih_b, &mut gi_b);
                for t in (0..t_len).rev() {
                    run_gru_hidden_gemv_v3(&h_b, w_hh_b, sc_hh_b, bi_hh_b, &mut gh_b);
                    let gi = &gi_b[t * g3..(t + 1) * g3];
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

            // Forward direction runs concurrently on caller thread writing `[0..h_dim]` half.
            precompute_gru_gi(inp, t_len, c_in, g3, w_ih_f, sc_ih_f, bi_ih_f, gi_all);
            h_state.fill(0.0);
            for t in 0..t_len {
                run_gru_hidden_gemv_v3(h_state, w_hh_f, sc_hh_f, bi_hh_f, gh);
                let gi = &gi_all[t * g3..(t + 1) * g3];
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

            bwd_handle.join().expect("BiGRU backward worker panicked");
        });
        for t in 0..t_len {
            out[t * out_stride + h_dim..(t + 1) * out_stride]
                .copy_from_slice(&bwd_out[t * h_dim..(t + 1) * h_dim]);
        }
        return;
    }

    // Serial path (default feature, wasm32, or nested inside multi-chunk fan-out).
    precompute_gru_gi(inp, t_len, c_in, g3, w_ih_f, sc_ih_f, bi_ih_f, gi_all);
    h_state.fill(0.0);
    for t in 0..t_len {
        run_gru_hidden_gemv_v3(h_state, w_hh_f, sc_hh_f, bi_hh_f, gh);
        let gi = &gi_all[t * g3..(t + 1) * g3];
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

    precompute_gru_gi(inp, t_len, c_in, g3, w_ih_b, sc_ih_b, bi_ih_b, gi_all);
    h_state.fill(0.0);
    for t in (0..t_len).rev() {
        run_gru_hidden_gemv_v3(h_state, w_hh_b, sc_hh_b, bi_hh_b, gh);
        let gi = &gi_all[t * g3..(t + 1) * g3];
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

/// 1D Sub-pixel upsampling (`50 Hz -> 100 Hz`): PW `in_c -> 2 * out_c` where channels `[0..out_c]`
/// map to even frame `2*m` and channels `[out_c..2*out_c]` map to odd frame `2*m + 1`, trimmed to `t_out`.
#[allow(clippy::too_many_arguments, unused_variables)]
fn run_subpix_up2_v3(
    inp: &[f32],
    out: &mut [f32],
    t_in: usize,
    t_out: usize,
    c_in: usize,
    c_out: usize,
    weights: LayerWeightsRef<'_>,
    scales: &[f32],
    biases: &[f32],
    act_kind: u8,
    worker_budget: usize,
) {
    let co2 = 2 * c_out;
    // Number of full pairs of frames that fit directly into `out` without truncation.
    let full_pairs = (t_out / 2).min(t_in);
    if full_pairs > 0 {
        run_pointwise_1d_v3(
            &inp[..full_pairs * c_in],
            &mut out[..full_pairs * co2],
            full_pairs,
            c_in,
            co2,
            weights,
            scales,
            biases,
            act_kind,
            worker_budget,
        );
    }
    // If `t_out` is odd, emit only the even half `[0..c_out]` for the final frame.
    if full_pairs * 2 < t_out && full_pairs < t_in {
        let x = &inp[full_pairs * c_in..(full_pairs + 1) * c_in];
        let y = &mut out[(t_out - 1) * c_out..t_out * c_out];
        match weights {
            LayerWeightsRef::Int8(w_i8) => {
                for o in 0..c_out {
                    let w_row = &w_i8[o * c_in..(o + 1) * c_in];
                    let acc = crate::fft_pow2::dot_f32_i8_simd(x, w_row);
                    y[o] = apply_act_v3(acc * scales[o] + biases[o], act_kind);
                }
            }
            LayerWeightsRef::Fp32(w_f32) => {
                for o in 0..c_out {
                    let w_row = &w_f32[o * c_in..(o + 1) * c_in];
                    let acc = crate::fft_pow2::dot_f32_simd(x, w_row);
                    y[o] = apply_act_v3(acc + biases[o], act_kind);
                }
            }
        }
    }
}

/// Frame-wise RMSNorm (`y[t, c] = (x[t, c] / sqrt(mean(x[t]^2) + 1e-5)) * gamma[c]`).
fn run_rmsnorm_v3(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c: usize,
    gamma: &[f32],
    act_kind: u8,
) {
    let inv_c = 1.0 / (c as f64);
    for t in 0..t_len {
        let x = &inp[t * c..(t + 1) * c];
        let y = &mut out[t * c..(t + 1) * c];
        let mut sum_sq = 0.0f64;
        for &v in x {
            let vf = v as f64;
            sum_sq += vf * vf;
        }
        let inv_rms = 1.0 / (sum_sq * inv_c + RMSNORM_EPS).sqrt();
        if act_kind == ACT_V3_IDENTITY {
            for ch in 0..c {
                y[ch] = ((x[ch] as f64) * inv_rms * (gamma[ch] as f64)) as f32;
            }
        } else {
            for ch in 0..c {
                let v = ((x[ch] as f64) * inv_rms * (gamma[ch] as f64)) as f32;
                y[ch] = apply_act_v3(v, act_kind);
            }
        }
    }
}

// =========================================================================
// Head Layer Dequantization / Quantization Helpers
// =========================================================================

fn dequantize_v3_layer_f32(
    weights_blob: &[u8],
    scales: &[f32],
    biases: &[f32],
    desc: &LayerDescV3,
) -> LayerWeightsF32 {
    let c_in = desc.in_c as usize;
    let c_out = desc.out_c as usize;
    let kernel = if desc.op_kind == OP_V3_CONV_1D {
        (desc.kernel as usize).max(1)
    } else {
        1
    };
    let row_len = kernel * c_in;
    let p_idx = desc.param_offset as usize;
    let w_off = desc.weight_offset as usize;

    let mut w_f32 = vec![0.0f32; c_out * row_len];
    let mut b_f32 = vec![0.0f32; c_out];

    match desc.quant_kind {
        QUANT_V3_INT8_PER_CH => {
            let w_i8 = bytes_as_i8(&weights_blob[w_off..w_off + c_out * row_len]);
            for o in 0..c_out {
                let sc = scales[p_idx + o];
                b_f32[o] = biases[p_idx + o];
                let src = &w_i8[o * row_len..(o + 1) * row_len];
                let dst = &mut w_f32[o * row_len..(o + 1) * row_len];
                for j in 0..row_len {
                    dst[j] = (src[j] as f32) * sc;
                }
            }
        }
        QUANT_V3_FP16_RAW => {
            for o in 0..c_out {
                b_f32[o] = biases[p_idx + o];
                let dst = &mut w_f32[o * row_len..(o + 1) * row_len];
                let row_byte_off = w_off + o * row_len * 2;
                for j in 0..row_len {
                    let bits = read_u16_le(weights_blob, row_byte_off + j * 2);
                    dst[j] = f16_to_f32(bits);
                }
            }
        }
        _ => {}
    }

    LayerWeightsF32 {
        c_in,
        c_out,
        kernel,
        weights: w_f32,
        biases: b_f32,
    }
}

fn overwrite_v3_head_layer(
    scales: &mut [f32],
    biases: &mut [f32],
    weights_blob: &mut [u8],
    desc: &LayerDescV3,
    layer_w: &LayerWeightsF32,
    label: &str,
) -> Result<(), String> {
    let c_in = desc.in_c as usize;
    let c_out = desc.out_c as usize;
    let kernel = if desc.op_kind == OP_V3_CONV_1D {
        (desc.kernel as usize).max(1)
    } else {
        1
    };
    let row_len = kernel
        .checked_mul(c_in)
        .ok_or_else(|| format!("{label}: row_len overflow"))?;
    let expected_w_len = c_out
        .checked_mul(row_len)
        .ok_or_else(|| format!("{label}: weight count overflow"))?;

    if layer_w.c_in != c_in
        || layer_w.c_out != c_out
        || layer_w.kernel != kernel
        || layer_w.weights.len() != expected_w_len
        || layer_w.biases.len() != c_out
    {
        return Err(format!(
            "{label}: dimension mismatch (expected c_in={c_in}, c_out={c_out}, k={kernel}, got c_in={}, c_out={}, k={})",
            layer_w.c_in, layer_w.c_out, layer_w.kernel
        ));
    }

    let p_idx = desc.param_offset as usize;
    let w_off = desc.weight_offset as usize;

    match desc.quant_kind {
        QUANT_V3_INT8_PER_CH => {
            for o in 0..c_out {
                let bias = layer_w.biases[o];
                if !bias.is_finite() {
                    return Err(format!("{label}: non-finite bias at ch {o}"));
                }
                let src_row = &layer_w.weights[o * row_len..(o + 1) * row_len];
                let mut max_abs = 0.0f32;
                for &v in src_row {
                    if !v.is_finite() {
                        return Err(format!("{label}: non-finite weight at ch {o}"));
                    }
                    let a = v.abs();
                    if a > max_abs {
                        max_abs = a;
                    }
                }
                let scale = max_abs.max(1e-8) / 127.0;
                let inv_scale = 1.0 / scale;
                if !scale.is_finite() || !inv_scale.is_finite() {
                    return Err(format!("{label}: non-finite quant scale at ch {o}"));
                }
                scales[p_idx + o] = scale;
                biases[p_idx + o] = bias;
                let dst = &mut weights_blob[w_off + o * row_len..w_off + (o + 1) * row_len];
                for j in 0..row_len {
                    let q = (src_row[j] * inv_scale).round().clamp(-127.0, 127.0) as i8;
                    dst[j] = q as u8;
                }
            }
            Ok(())
        }
        QUANT_V3_FP16_RAW => {
            for o in 0..c_out {
                let bias = layer_w.biases[o];
                if !bias.is_finite() {
                    return Err(format!("{label}: non-finite bias at ch {o}"));
                }
                scales[p_idx + o] = 1.0;
                biases[p_idx + o] = bias;
                let src_row = &layer_w.weights[o * row_len..(o + 1) * row_len];
                let row_byte_off = w_off + o * row_len * 2;
                for j in 0..row_len {
                    let v = src_row[j];
                    if !v.is_finite() {
                        return Err(format!("{label}: non-finite FP16 weight at ch {o}"));
                    }
                    let h = f32_to_f16(v.clamp(-65504.0, 65504.0));
                    let le = h.to_le_bytes();
                    weights_blob[row_byte_off + j * 2] = le[0];
                    weights_blob[row_byte_off + j * 2 + 1] = le[1];
                }
            }
            Ok(())
        }
        other => Err(format!("{label}: unsupported head quant_kind {other}")),
    }
}

// =========================================================================
// Logit Decoding (`[T * 29]` -> `SegV3Output`)
// =========================================================================

/// Decode flat `[n_frames * 29]` raw logits into `SegV3Output` posteriors & sub-frame offsets.
pub fn decode_seg_v3_logits(logits: &[f32], n_frames: usize) -> SegV3Output {
    let valid_frames = match n_frames.checked_mul(SEG_V3_OUT_DIM) {
        Some(req) if logits.len() >= req => n_frames,
        _ => (logits.len() / SEG_V3_OUT_DIM).min(n_frames),
    };
    if valid_frames == 0 {
        return SegV3Output {
            n_frames: 0,
            phone_bnd_5ms: Vec::new(),
            phone_dt_5ms: Vec::new(),
            phone_conf: Vec::new(),
            burst_5ms: Vec::new(),
            syl_bnd_10ms: Vec::new(),
            syl_dt_10ms: Vec::new(),
            manner_probs: Vec::new(),
            attr_probs: Vec::new(),
        };
    }

    let mut phone_bnd_5ms = vec![0.0f32; valid_frames * 2];
    let mut phone_dt_5ms = vec![0.0f32; valid_frames * 2];
    let mut phone_conf = vec![0.0f32; valid_frames];
    let mut burst_5ms = vec![0.0f32; valid_frames * 2];
    let mut syl_bnd_10ms = vec![0.0f32; valid_frames];
    let mut syl_dt_10ms = vec![0.0f32; valid_frames];
    let mut manner_probs = vec![0.0f32; valid_frames * SEG_V3_MANNER_DIM];
    let mut attr_probs = vec![0.0f32; valid_frames * SEG_V3_ATTR_DIM];

    for t in 0..valid_frames {
        let row = &logits[t * SEG_V3_OUT_DIM..(t + 1) * SEG_V3_OUT_DIM];
        // [0..2]: pbnd_0 (+2.5ms), pbnd_1 (+7.5ms)
        phone_bnd_5ms[t * 2] = sigmoid_f32(row[0]);
        phone_bnd_5ms[t * 2 + 1] = sigmoid_f32(row[1]);
        // [2..4]: pbnd_dt0, pbnd_dt1 (tanh * 2.5 ms)
        phone_dt_5ms[t * 2] = row[2].tanh() * 2.5;
        phone_dt_5ms[t * 2 + 1] = row[3].tanh() * 2.5;
        // [4]: pbnd_conf
        phone_conf[t] = sigmoid_f32(row[4]);
        // [5..7]: burst_0 (+2.5ms), burst_1 (+7.5ms)
        burst_5ms[t * 2] = sigmoid_f32(row[5]);
        burst_5ms[t * 2 + 1] = sigmoid_f32(row[6]);
        // [7]: sbnd_10ms (+5.0ms), [8]: sbnd_dt (tanh * 5.0 ms)
        syl_bnd_10ms[t] = sigmoid_f32(row[7]);
        syl_dt_10ms[t] = row[8].tanh() * 5.0;

        // [9..17]: 8-class acoustic manner softmax
        let m_row = &row[9..17];
        let mut max_v = f32::NEG_INFINITY;
        for &v in m_row {
            if v > max_v {
                max_v = v;
            }
        }
        let mut sum = 0.0f32;
        let mp = &mut manner_probs[t * SEG_V3_MANNER_DIM..(t + 1) * SEG_V3_MANNER_DIM];
        for i in 0..SEG_V3_MANNER_DIM {
            let e = (m_row[i] - max_v).exp();
            mp[i] = e;
            sum += e;
        }
        let inv_sum = if sum > 0.0 && sum.is_finite() {
            1.0 / sum
        } else {
            1.0 / (SEG_V3_MANNER_DIM as f32)
        };
        for v in mp.iter_mut() {
            *v *= inv_sum;
        }

        // [17..29]: 12-dim articulatory attributes (sigmoid)
        let ap = &mut attr_probs[t * SEG_V3_ATTR_DIM..(t + 1) * SEG_V3_ATTR_DIM];
        for i in 0..SEG_V3_ATTR_DIM {
            ap[i] = sigmoid_f32(row[17 + i]);
        }
    }

    SegV3Output {
        n_frames: valid_frames,
        phone_bnd_5ms,
        phone_dt_5ms,
        phone_conf,
        burst_5ms,
        syl_bnd_10ms,
        syl_dt_10ms,
        manner_probs,
        attr_probs,
    }
}

// =========================================================================
// `SegNetV3` Container & Forward Engine
// =========================================================================

/// Parsed zero-dependency `.tgnn v3` (`ver = 3`, `arch_id = 4`) multi-scale BiGRU-ConvNeXt
/// segmentation network (`SegNetV3-BiGRU-Pro`).
#[derive(Debug, Clone)]
pub struct SegNetV3 {
    pub header: TgnnHeaderV3,
    pub layers: Vec<LayerDescV3>,
    pub scales: Vec<f32>,
    pub biases: Vec<f32>,
    raw_bytes: Vec<u8>,
    weights_blob_off: usize,
    /// Pre-unpacked FP32 weights for `QUANT_V3_FP16_RAW` layers (~260 KB for Tier B),
    /// enabling direct SIMD `dot_f32_simd` without per-frame half decoding.
    fp16_unpacked: Vec<f32>,
    /// Per-layer `(offset, len)` inside `fp16_unpacked` (`len == 0` for non-FP16 layers).
    fp16_spans: Vec<(usize, usize)>,
    head_indices: [usize; 6],
    max_channels: usize,
    skip_slot_max_c: [usize; SEG_V3_MAX_SKIP_SLOTS],
}

impl SegNetV3 {
    /// Parse, verify CRC32, and validate topology & storage invariants of a `.tgnn v3` binary.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < TGNN_HEADER_BYTES {
            return Err(format!(
                "invalid .tgnn v3 length: expected >= {TGNN_HEADER_BYTES}, got {}",
                bytes.len()
            ));
        }
        if &bytes[0..4] != TGNN_MAGIC {
            return Err("invalid .tgnn v3 magic (expected TGNN)".to_string());
        }

        let version = read_u16_le(bytes, 4);
        if version != TGNN_VERSION_V3 {
            return Err(format!("unsupported .tgnn version: {version} (expected 3)"));
        }
        let arch_id = read_u16_le(bytes, 6);
        if arch_id != SEG_V3_ARCH_ID {
            return Err(format!(
                "unsupported .tgnn v3 arch_id: {arch_id} (expected {SEG_V3_ARCH_ID})"
            ));
        }

        let sample_rate = read_u32_le(bytes, 8);
        let hop_samples = read_u16_le(bytes, 12);
        let in_dim = read_u16_le(bytes, 14);
        let out_dim = read_u16_le(bytes, 16);
        let trunk_dim = read_u16_le(bytes, 18);
        let num_layers = read_u16_le(bytes, 20);
        let flags = read_u16_le(bytes, 22);
        let weight_bytes = read_u32_le(bytes, 24);
        let channel_count = read_u32_le(bytes, 28);
        let crc32_expected = read_u32_le(bytes, 32);

        if sample_rate != 16_000
            || hop_samples != 160
            || in_dim as usize != SEG_V3_IN_DIM
            || out_dim as usize != SEG_V3_OUT_DIM
            || trunk_dim == 0
            || num_layers < 7
            || weight_bytes == 0
            || channel_count == 0
        {
            return Err(format!(
                "invalid .tgnn v3 header dimensions: sr={sample_rate}, hop={hop_samples}, in={in_dim}, out={out_dim}, trunk={trunk_dim}, layers={num_layers}, w_bytes={weight_bytes}, ch={channel_count}"
            ));
        }

        let n_layers = num_layers as usize;
        let n_channels = usize::try_from(channel_count)
            .map_err(|_| "channel_count overflow".to_string())?;
        let n_weights = usize::try_from(weight_bytes)
            .map_err(|_| "weight_bytes overflow".to_string())?;

        let desc_bytes = n_layers
            .checked_mul(TGNN_LAYER_DESC_V3_BYTES)
            .ok_or_else(|| "layer descriptor size overflow".to_string())?;
        let scales_off = TGNN_HEADER_BYTES
            .checked_add(desc_bytes)
            .ok_or_else(|| "scales_off overflow".to_string())?;
        let chan_f32_bytes = n_channels
            .checked_mul(4)
            .ok_or_else(|| "channel f32 byte size overflow".to_string())?;
        let biases_off = scales_off
            .checked_add(chan_f32_bytes)
            .ok_or_else(|| "biases_off overflow".to_string())?;
        let weights_blob_off = biases_off
            .checked_add(chan_f32_bytes)
            .ok_or_else(|| "weights_blob_off overflow".to_string())?;
        let expected_total = weights_blob_off
            .checked_add(n_weights)
            .ok_or_else(|| "total byte size overflow".to_string())?;

        if bytes.len() != expected_total {
            return Err(format!(
                "invalid .tgnn v3 total length: expected {expected_total}, got {}",
                bytes.len()
            ));
        }

        let crc32_actual = crc32_ieee(&bytes[TGNN_HEADER_BYTES..]);
        if crc32_actual != crc32_expected {
            return Err(format!(
                ".tgnn v3 CRC32 mismatch: expected 0x{crc32_expected:08x}, got 0x{crc32_actual:08x}"
            ));
        }

        let tag_raw = &bytes[36..64];
        let tag_end = tag_raw.iter().position(|&b| b == 0).unwrap_or(tag_raw.len());
        let model_tag = String::from_utf8_lossy(&tag_raw[..tag_end]).into_owned();

        let header = TgnnHeaderV3 {
            version,
            arch_id,
            sample_rate,
            hop_samples,
            in_dim,
            out_dim,
            trunk_dim,
            num_layers,
            flags,
            weight_bytes,
            channel_count,
            crc32_ieee: crc32_expected,
            model_tag,
        };

        let mut layers = Vec::with_capacity(n_layers);
        let t_dim = trunk_dim as usize;
        let mut max_channels = SEG_V3_IN_DIM.max(SEG_V3_OUT_DIM).max(t_dim);
        let mut skip_slot_max_c = [0usize; SEG_V3_MAX_SKIP_SLOTS];

        let mut cur_c = SEG_V3_IN_DIM;
        let mut cur_div: usize = 1; // 1 = 100 Hz (T_100), 2 = 50 Hz (T_50)
        let mut res_state: Option<(usize, usize)> = None; // (channels, time_div)
        let mut skip_states: [Option<(usize, usize)>; SEG_V3_MAX_SKIP_SLOTS] = [None; 4];
        let mut trunk_captured = false;
        let mut out_ch_written = [false; SEG_V3_OUT_DIM];

        for i in 0..n_layers {
            let off = TGNN_HEADER_BYTES + i * TGNN_LAYER_DESC_V3_BYTES;
            let desc = LayerDescV3 {
                op_kind: bytes[off],
                act_kind: bytes[off + 1],
                quant_kind: bytes[off + 2],
                flags: bytes[off + 3],
                in_c: read_u16_le(bytes, off + 4),
                out_c: read_u16_le(bytes, off + 6),
                kernel: read_u16_le(bytes, off + 8),
                dilation: read_u16_le(bytes, off + 10),
                stride: read_u16_le(bytes, off + 12),
                aux: read_u16_le(bytes, off + 14),
                weight_offset: read_u32_le(bytes, off + 16),
                param_offset: read_u32_le(bytes, off + 20),
            };
            if desc.act_kind > ACT_V3_HARDSWISH {
                return Err(format!("layer #{i}: invalid act_kind {}", desc.act_kind));
            }
            if (desc.flags & !0x1F) != 0 {
                return Err(format!("layer #{i}: unknown flags 0x{:02x}", desc.flags));
            }

            let ((_, p1), (_, w1), _) = layer_storage_spans_v3(&desc, i)?;
            if p1 > n_channels || w1 > n_weights {
                return Err(format!("layer #{i}: storage out of bounds"));
            }

            let ci = desc.in_c as usize;
            let co = desc.out_c as usize;
            let from_trunk = (desc.flags & FLAG_V3_FROM_TRUNK) != 0;
            let save_res = (desc.flags & FLAG_V3_SAVE_RESIDUAL) != 0;
            let add_res = (desc.flags & FLAG_V3_RESIDUAL_ADD) != 0;
            let save_skip = (desc.flags & FLAG_V3_SAVE_SKIP) != 0;
            let write_head = (desc.flags & FLAG_V3_WRITE_HEAD_OUT) != 0;

            // 1. Input source check
            if from_trunk {
                if !trunk_captured {
                    if cur_c != t_dim || cur_div != 1 {
                        return Err(format!(
                            "layer #{i}: first FROM_TRUNK requires trunk_dim={t_dim} @ 100 Hz, got c={cur_c} div={cur_div}"
                        ));
                    }
                    trunk_captured = true;
                }
                if desc.op_kind == OP_V3_CONCAT_SKIP_PW || ci != t_dim {
                    return Err(format!(
                        "layer #{i}: FROM_TRUNK expects in_c={t_dim}, got {ci}"
                    ));
                }
                cur_div = 1;
            } else if desc.op_kind == OP_V3_CONCAT_SKIP_PW {
                let slot = desc.aux as usize;
                if slot >= SEG_V3_MAX_SKIP_SLOTS {
                    return Err(format!("layer #{i}: invalid skip slot {slot}"));
                }
                let Some((sc, sdiv)) = skip_states[slot] else {
                    return Err(format!("layer #{i}: skip slot {slot} not yet saved"));
                };
                if sdiv != cur_div || cur_c.checked_add(sc) != Some(ci) {
                    return Err(format!(
                        "layer #{i}: CONCAT_SKIP_PW channel/rate mismatch (cur={cur_c}@/{cur_div}, skip={sc}@/{sdiv}, in_c={ci})"
                    ));
                }
                if save_res {
                    return Err(format!(
                        "layer #{i}: SAVE_RESIDUAL unsupported on CONCAT_SKIP_PW"
                    ));
                }
            } else if ci != cur_c {
                return Err(format!(
                    "layer #{i}: channel mismatch (expected in_c={cur_c}, got {ci})"
                ));
            }

            // 2. Save residual before op executes
            if save_res {
                res_state = Some((ci, cur_div));
            }

            // 3. Time-resolution transition
            let next_div = match desc.op_kind {
                OP_V3_CONV_1D | OP_V3_DW_1D if desc.stride == 2 => {
                    if cur_div != 1 {
                        return Err(format!("layer #{i}: stride=2 only supported from 100 Hz"));
                    }
                    2
                }
                OP_V3_SUBPIX_UP2 => {
                    if cur_div != 2 {
                        return Err(format!("layer #{i}: SUBPIX_UP2 requires 50 Hz input"));
                    }
                    1
                }
                _ => cur_div,
            };

            // 4. Residual add after op executes
            if add_res {
                if res_state != Some((co, next_div)) {
                    return Err(format!(
                        "layer #{i}: RESIDUAL_ADD mismatch (saved={res_state:?}, out=({co}, {next_div}))"
                    ));
                }
                res_state = None;
            }

            // 5. Save skip after residual
            if save_skip {
                if write_head {
                    return Err(format!(
                        "layer #{i}: SAVE_SKIP and WRITE_HEAD_OUT cannot share aux"
                    ));
                }
                let slot = desc.aux as usize;
                if slot >= SEG_V3_MAX_SKIP_SLOTS {
                    return Err(format!("layer #{i}: SAVE_SKIP slot {slot} out of range"));
                }
                skip_states[slot] = Some((co, next_div));
                skip_slot_max_c[slot] = skip_slot_max_c[slot].max(co);
            }

            // 6. Head output write
            if write_head {
                if next_div != 1 {
                    return Err(format!("layer #{i}: WRITE_HEAD_OUT must run at 100 Hz"));
                }
                let col_off = desc.aux as usize;
                if col_off.checked_add(co).is_none_or(|end| end > SEG_V3_OUT_DIM) {
                    return Err(format!(
                        "layer #{i}: WRITE_HEAD_OUT [{col_off}..{}) exceeds out_dim={SEG_V3_OUT_DIM}",
                        col_off + co
                    ));
                }
                for ch in col_off..col_off + co {
                    if out_ch_written[ch] {
                        return Err(format!(
                            "layer #{i}: duplicate WRITE_HEAD_OUT on output channel {ch}"
                        ));
                    }
                    out_ch_written[ch] = true;
                }
            }

            cur_c = co;
            cur_div = next_div;
            max_channels = max_channels.max(ci).max(co);
            layers.push(desc);
        }

        if !trunk_captured {
            return Err("missing FROM_TRUNK head layers in .tgnn v3".to_string());
        }
        if !out_ch_written.iter().all(|&w| w) {
            return Err("not all 29 output channels are written by WRITE_HEAD_OUT".to_string());
        }

        verify_disjoint_layer_storage_v3(&layers, n_channels, n_weights)?;
        let head_indices = Self::validate_head_layout(&layers, t_dim)?;

        let mut scales = Vec::with_capacity(n_channels);
        let mut biases = Vec::with_capacity(n_channels);
        for i in 0..n_channels {
            let sc = read_f32_le(bytes, scales_off + i * 4);
            let bi = read_f32_le(bytes, biases_off + i * 4);
            if !sc.is_finite() || !bi.is_finite() {
                return Err(format!("non-finite scale or bias at channel #{i}"));
            }
            scales.push(sc);
            biases.push(bi);
        }

        // Pre-unpack FP16_RAW layers into compact f32 slice (and reject non-finite FP16 weights).
        let weights_blob = &bytes[weights_blob_off..weights_blob_off + n_weights];
        let mut fp16_unpacked = Vec::new();
        let mut fp16_spans = Vec::with_capacity(n_layers);
        for (i, d) in layers.iter().enumerate() {
            if d.quant_kind == QUANT_V3_FP16_RAW {
                let (_, (w0, w1), w_elems) = layer_storage_spans_v3(d, i)?;
                let start = fp16_unpacked.len();
                fp16_unpacked.reserve(w_elems);
                let slice = &weights_blob[w0..w1];
                for j in 0..w_elems {
                    let v = f16_to_f32(read_u16_le(slice, j * 2));
                    if !v.is_finite() {
                        return Err(format!(
                            "layer #{i}: non-finite FP16 weight at element #{j}"
                        ));
                    }
                    fp16_unpacked.push(v);
                }
                fp16_spans.push((start, w_elems));
            } else {
                fp16_spans.push((0, 0));
            }
        }

        Ok(Self {
            header,
            layers,
            scales,
            biases,
            raw_bytes: bytes.to_vec(),
            weights_blob_off,
            fp16_unpacked,
            fp16_spans,
            head_indices,
            max_channels,
            skip_slot_max_c,
        })
    }

    /// Validate the 3 decoupled 2-layer heads (`phone[7]@0`, `syl[2]@7`, `phon[20]@9`) after trunk.
    fn validate_head_layout(
        layers: &[LayerDescV3],
        trunk_dim: usize,
    ) -> Result<[usize; 6], String> {
        let first_head = layers
            .iter()
            .position(|l| (l.flags & FLAG_V3_FROM_TRUNK) != 0)
            .ok_or_else(|| "missing FROM_TRUNK head layer".to_string())?;
        if first_head + 6 != layers.len() {
            return Err(format!(
                "expected 6 head layers after first FROM_TRUNK (idx={first_head}), found {}",
                layers.len() - first_head
            ));
        }
        let idxs = [
            first_head,
            first_head + 1,
            first_head + 2,
            first_head + 3,
            first_head + 4,
            first_head + 5,
        ];

        let check_head_0 = |idx: usize| -> Result<(), String> {
            let d = &layers[idx];
            if !matches!(d.op_kind, OP_V3_CONV_1D | OP_V3_PW_1D)
                || (d.flags & FLAG_V3_FROM_TRUNK) == 0
                || (d.flags & FLAG_V3_WRITE_HEAD_OUT) != 0
                || d.in_c as usize != trunk_dim
                || d.out_c == 0
                || d.stride > 1
            {
                return Err(format!("layer #{idx}: invalid head_0 descriptor"));
            }
            Ok(())
        };
        let check_head_1 = |idx: usize, expected_in: u16, expected_out: u16, expected_aux: u16| -> Result<(), String> {
            let d = &layers[idx];
            if d.op_kind != OP_V3_PW_1D
                || d.act_kind != ACT_V3_IDENTITY
                || (d.flags & FLAG_V3_WRITE_HEAD_OUT) == 0
                || (d.flags & FLAG_V3_FROM_TRUNK) != 0
                || d.in_c != expected_in
                || d.out_c != expected_out
                || d.aux != expected_aux
            {
                return Err(format!(
                    "layer #{idx}: invalid head_1 descriptor (expected PW {expected_in}->{expected_out} @ aux={expected_aux})"
                ));
            }
            Ok(())
        };

        check_head_0(idxs[0])?;
        check_head_1(idxs[1], layers[idxs[0]].out_c, 7, 0)?;

        check_head_0(idxs[2])?;
        check_head_1(idxs[3], layers[idxs[2]].out_c, 2, 7)?;

        check_head_0(idxs[4])?;
        check_head_1(idxs[5], layers[idxs[4]].out_c, 20, 9)?;

        Ok(idxs)
    }

    #[inline]
    fn weights_blob(&self) -> &[u8] {
        &self.raw_bytes[self.weights_blob_off..]
    }

    #[inline]
    fn layer_weights_ref(&self, layer_idx: usize, desc: &LayerDescV3, w_elems: usize) -> LayerWeightsRef<'_> {
        match desc.quant_kind {
            QUANT_V3_FP16_RAW => {
                let (off, len) = self.fp16_spans[layer_idx];
                debug_assert_eq!(len, w_elems);
                LayerWeightsRef::Fp32(&self.fp16_unpacked[off..off + len])
            }
            QUANT_V3_INT8_PER_CH => {
                let w_off = desc.weight_offset as usize;
                LayerWeightsRef::Int8(bytes_as_i8(&self.weights_blob()[w_off..w_off + w_elems]))
            }
            _ => LayerWeightsRef::Int8(&[]),
        }
    }

    #[inline]
    pub fn raw_bytes(&self) -> &[u8] {
        &self.raw_bytes
    }

    #[inline]
    pub fn tag(&self) -> &str {
        &self.header.model_tag
    }

    #[inline]
    pub fn in_dim(&self) -> usize {
        self.header.in_dim as usize
    }

    #[inline]
    pub fn trunk_dim(&self) -> usize {
        self.header.trunk_dim as usize
    }

    #[inline]
    pub fn out_dim(&self) -> usize {
        self.header.out_dim as usize
    }

    /// Return the validated indices `[phone_0, phone_1, syl_0, syl_1, phon_0, phon_1]`.
    #[inline]
    pub fn head_layer_indices(&self) -> [usize; 6] {
        self.head_indices
    }

    /// Dequantize all 6 head layers into FP32 weights and biases.
    pub fn extract_head_weights_f32(&self) -> SegV3HeadWeightsF32 {
        let [p0, p1, s0, s1, m0, m1] = self.head_indices;
        let wb = self.weights_blob();
        SegV3HeadWeightsF32 {
            head_phone_0: dequantize_v3_layer_f32(wb, &self.scales, &self.biases, &self.layers[p0]),
            head_phone_1: dequantize_v3_layer_f32(wb, &self.scales, &self.biases, &self.layers[p1]),
            head_syl_0: dequantize_v3_layer_f32(wb, &self.scales, &self.biases, &self.layers[s0]),
            head_syl_1: dequantize_v3_layer_f32(wb, &self.scales, &self.biases, &self.layers[s1]),
            head_phon_0: dequantize_v3_layer_f32(wb, &self.scales, &self.biases, &self.layers[m0]),
            head_phon_1: dequantize_v3_layer_f32(wb, &self.scales, &self.biases, &self.layers[m1]),
        }
    }

    /// Keep all frozen trunk bytes untouched, update ONLY the 6 head layers (re-quantizing INT8
    /// layers and re-packing FP16 layers directly), and emit a valid `.tgnn v3` binary with CRC32.
    pub fn try_clone_with_updated_heads_to_bytes(
        &self,
        updated: &SegV3HeadWeightsF32,
    ) -> Result<Vec<u8>, String> {
        self.try_clone_with_updated_heads_and_tag_to_bytes(updated, self.tag())
    }

    /// Same as `try_clone_with_updated_heads_to_bytes` with a custom model tag (up to 27 UTF-8 bytes).
    pub fn try_clone_with_updated_heads_and_tag_to_bytes(
        &self,
        updated: &SegV3HeadWeightsF32,
        model_tag: &str,
    ) -> Result<Vec<u8>, String> {
        let [p0, p1, s0, s1, m0, m1] = self.head_indices;
        let mut scales = self.scales.clone();
        let mut biases = self.biases.clone();
        let mut weights_blob = self.weights_blob().to_vec();

        overwrite_v3_head_layer(
            &mut scales,
            &mut biases,
            &mut weights_blob,
            &self.layers[p0],
            &updated.head_phone_0,
            "head_phone_0",
        )?;
        overwrite_v3_head_layer(
            &mut scales,
            &mut biases,
            &mut weights_blob,
            &self.layers[p1],
            &updated.head_phone_1,
            "head_phone_1",
        )?;
        overwrite_v3_head_layer(
            &mut scales,
            &mut biases,
            &mut weights_blob,
            &self.layers[s0],
            &updated.head_syl_0,
            "head_syl_0",
        )?;
        overwrite_v3_head_layer(
            &mut scales,
            &mut biases,
            &mut weights_blob,
            &self.layers[s1],
            &updated.head_syl_1,
            "head_syl_1",
        )?;
        overwrite_v3_head_layer(
            &mut scales,
            &mut biases,
            &mut weights_blob,
            &self.layers[m0],
            &updated.head_phon_0,
            "head_phon_0",
        )?;
        overwrite_v3_head_layer(
            &mut scales,
            &mut biases,
            &mut weights_blob,
            &self.layers[m1],
            &updated.head_phon_1,
            "head_phon_1",
        )?;

        Ok(pack_tgnn_v3_bytes(
            &self.header,
            &self.layers,
            &scales,
            &biases,
            &weights_blob,
            model_tag,
        ))
    }

    /// Direct surgical calibration edit on the 29 output channels:
    /// `z'_c = z_c / temp[c] + bias_delta[c]` folded directly into output head rows
    /// (`W_c <- W_c / T_c` for FP16 heads or `scale_c <- scale_c / T_c` for INT8 heads,
    /// `b_c <- b_c / T_c + delta_b_c`) with recomputed IEEE CRC32.
    pub fn with_edited_head_calibration(
        &self,
        temp: &[f32],
        bias_delta: &[f32],
    ) -> Result<Vec<u8>, String> {
        let out_dim = self.out_dim();
        if temp.len() != out_dim || bias_delta.len() != out_dim {
            return Err(format!(
                "calibration length mismatch: expected {out_dim}, got temp={}, bias_delta={}",
                temp.len(),
                bias_delta.len()
            ));
        }
        for c in 0..out_dim {
            if !temp[c].is_finite() || temp[c] <= 1e-6 {
                return Err(format!(
                    "invalid calibration temperature at channel {c}: {}",
                    temp[c]
                ));
            }
            if !bias_delta[c].is_finite() {
                return Err(format!(
                    "non-finite calibration bias_delta at channel {c}: {}",
                    bias_delta[c]
                ));
            }
        }

        let mut scales = self.scales.clone();
        let mut biases = self.biases.clone();
        let mut weights_blob = self.weights_blob().to_vec();

        for desc in &self.layers {
            if (desc.flags & FLAG_V3_WRITE_HEAD_OUT) == 0 {
                continue;
            }
            let col_off = desc.aux as usize;
            let co = desc.out_c as usize;
            let ci = desc.in_c as usize;
            let kernel = if desc.op_kind == OP_V3_CONV_1D {
                (desc.kernel as usize).max(1)
            } else {
                1
            };
            let row_len = kernel * ci;
            let p_idx = desc.param_offset as usize;
            let w_off = desc.weight_offset as usize;

            for o in 0..co {
                let ch = col_off + o;
                let t_c = temp[ch];
                let db_c = bias_delta[ch];
                let new_b = biases[p_idx + o] / t_c + db_c;
                if !new_b.is_finite() {
                    return Err(format!("non-finite calibrated bias at channel {ch}"));
                }
                biases[p_idx + o] = new_b;

                match desc.quant_kind {
                    QUANT_V3_FP16_RAW => {
                        scales[p_idx + o] = 1.0;
                        let row_byte_off = w_off + o * row_len * 2;
                        for j in 0..row_len {
                            let bits = read_u16_le(&weights_blob, row_byte_off + j * 2);
                            let w_new = f16_to_f32(bits) / t_c;
                            if !w_new.is_finite() {
                                return Err(format!(
                                    "non-finite calibrated FP16 weight at channel {ch}, col {j}"
                                ));
                            }
                            let h = f32_to_f16(w_new.clamp(-65504.0, 65504.0)).to_le_bytes();
                            weights_blob[row_byte_off + j * 2] = h[0];
                            weights_blob[row_byte_off + j * 2 + 1] = h[1];
                        }
                    }
                    QUANT_V3_INT8_PER_CH => {
                        let new_sc = scales[p_idx + o] / t_c;
                        if !new_sc.is_finite() {
                            return Err(format!("non-finite calibrated scale at channel {ch}"));
                        }
                        scales[p_idx + o] = new_sc;
                    }
                    other => {
                        return Err(format!(
                            "unsupported quant_kind {other} on WRITE_HEAD_OUT layer"
                        ));
                    }
                }
            }
        }

        Ok(pack_tgnn_v3_bytes(
            &self.header,
            &self.layers,
            &scales,
            &biases,
            &weights_blob,
            self.tag(),
        ))
    }

    /// Execute a single contiguous chunk (no auto-chunking) returning `(trunk_opt, raw_logits)`.
    /// `worker_budget` controls intra-chunk parallelism (`1` when called from a multi-chunk
    /// worker pool to prevent nested thread oversubscription).
    fn forward_chunk_internal(
        &self,
        features: &[f32],
        t_len: usize,
        need_trunk: bool,
        worker_budget: usize,
    ) -> (Vec<f32>, Vec<f32>) {
        if t_len == 0 {
            return (Vec::new(), Vec::new());
        }
        let in_dim = self.in_dim();
        let trunk_dim = self.trunk_dim();
        let out_dim = self.out_dim();
        let Some(expected_feat_len) = t_len.checked_mul(in_dim) else {
            return (Vec::new(), Vec::new());
        };
        if features.len() != expected_feat_len {
            return (Vec::new(), Vec::new());
        }

        let Some(arena_len) = t_len.checked_mul(self.max_channels) else {
            return (Vec::new(), Vec::new());
        };
        let Some(trunk_len) = t_len.checked_mul(trunk_dim) else {
            return (Vec::new(), Vec::new());
        };
        let Some(out_logits_len) = t_len.checked_mul(out_dim) else {
            return (Vec::new(), Vec::new());
        };

        let mut buf_a = vec![0.0f32; arena_len];
        let mut buf_b = vec![0.0f32; arena_len];
        let mut res_buf = vec![0.0f32; arena_len];
        let mut trunk_buf = vec![0.0f32; trunk_len];
        let mut out_logits = vec![0.0f32; out_logits_len];

        let mut skip_bufs: [Vec<f32>; SEG_V3_MAX_SKIP_SLOTS] = [
            if self.skip_slot_max_c[0] > 0 {
                vec![0.0f32; t_len * self.skip_slot_max_c[0]]
            } else {
                Vec::new()
            },
            if self.skip_slot_max_c[1] > 0 {
                vec![0.0f32; t_len * self.skip_slot_max_c[1]]
            } else {
                Vec::new()
            },
            if self.skip_slot_max_c[2] > 0 {
                vec![0.0f32; t_len * self.skip_slot_max_c[2]]
            } else {
                Vec::new()
            },
            if self.skip_slot_max_c[3] > 0 {
                vec![0.0f32; t_len * self.skip_slot_max_c[3]]
            } else {
                Vec::new()
            },
        ];
        let mut skip_c = [0usize; SEG_V3_MAX_SKIP_SLOTS];

        // Reusable operator scratch buffers (zero per-layer heap alloc!).
        let mut dw_acc = vec![0.0f32; self.max_channels];
        let mut conv_patch: Vec<f32> = Vec::new();
        let mut se_prefix: Vec<f64> = Vec::new();
        let mut se_pooled: Vec<f32> = Vec::new();
        let mut se_mid: Vec<f32> = Vec::new();
        let mut gru_gi: Vec<f64> = Vec::new();
        let mut gru_gh: Vec<f64> = Vec::new();
        let mut gru_h: Vec<f32> = Vec::new();

        buf_a[..features.len()].copy_from_slice(features);
        let mut a_is_input = true;
        let mut cur_t = t_len;
        let mut cur_c = in_dim;
        let mut res_len = 0usize;
        let mut trunk_saved = false;

        for (layer_idx, desc) in self.layers.iter().enumerate() {
            let ci = desc.in_c as usize;
            let co = desc.out_c as usize;
            let p_idx = desc.param_offset as usize;
            let from_trunk = (desc.flags & FLAG_V3_FROM_TRUNK) != 0;
            let save_res = (desc.flags & FLAG_V3_SAVE_RESIDUAL) != 0;
            let add_res = (desc.flags & FLAG_V3_RESIDUAL_ADD) != 0;
            let save_skip = (desc.flags & FLAG_V3_SAVE_SKIP) != 0;
            let write_head = (desc.flags & FLAG_V3_WRITE_HEAD_OUT) != 0;

            if from_trunk {
                if !trunk_saved {
                    let src = if a_is_input {
                        &buf_a[..t_len * trunk_dim]
                    } else {
                        &buf_b[..t_len * trunk_dim]
                    };
                    trunk_buf.copy_from_slice(src);
                    trunk_saved = true;
                }
                cur_t = t_len;
                cur_c = trunk_dim;
            }

            let stride = (desc.stride as usize).max(1);
            let next_t = match desc.op_kind {
                OP_V3_CONV_1D | OP_V3_DW_1D if stride > 1 => cur_t.div_ceil(stride),
                OP_V3_SUBPIX_UP2 => t_len,
                _ => cur_t,
            };

            let (inp_slice, out_slice): (&[f32], &mut [f32]) = if from_trunk {
                let dst = if a_is_input {
                    &mut buf_b[..next_t * co]
                } else {
                    &mut buf_a[..next_t * co]
                };
                (&trunk_buf[..cur_t * ci], dst)
            } else if desc.op_kind == OP_V3_CONCAT_SKIP_PW {
                if a_is_input {
                    (&buf_a[..cur_t * cur_c], &mut buf_b[..next_t * co])
                } else {
                    (&buf_b[..cur_t * cur_c], &mut buf_a[..next_t * co])
                }
            } else if a_is_input {
                (&buf_a[..cur_t * ci], &mut buf_b[..next_t * co])
            } else {
                (&buf_b[..cur_t * ci], &mut buf_a[..next_t * co])
            };

            if save_res {
                res_len = inp_slice.len();
                res_buf[..res_len].copy_from_slice(inp_slice);
            }

            match desc.op_kind {
                OP_V3_PW_1D => {
                    let w_ref = self.layer_weights_ref(layer_idx, desc, ci * co);
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_pointwise_1d_v3(
                        inp_slice,
                        out_slice,
                        cur_t,
                        ci,
                        co,
                        w_ref,
                        sc,
                        bi,
                        desc.act_kind,
                        worker_budget,
                    );
                }
                OP_V3_CONCAT_SKIP_PW => {
                    let slot = desc.aux as usize;
                    let sc_len = skip_c[slot];
                    debug_assert_eq!(cur_c + sc_len, ci);
                    let w_ref = self.layer_weights_ref(layer_idx, desc, ci * co);
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_concat_skip_pw_v3(
                        inp_slice,
                        &skip_bufs[slot][..cur_t * sc_len],
                        out_slice,
                        cur_t,
                        cur_c,
                        sc_len,
                        co,
                        w_ref,
                        sc,
                        bi,
                        desc.act_kind,
                        worker_budget,
                    );
                }
                OP_V3_DW_1D => {
                    let k = desc.kernel as usize;
                    let d = (desc.dilation as usize).max(1);
                    let w_ref = self.layer_weights_ref(layer_idx, desc, k * co);
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_depthwise_1d_v3(
                        inp_slice,
                        out_slice,
                        cur_t,
                        next_t,
                        co,
                        k,
                        stride,
                        d,
                        w_ref,
                        sc,
                        bi,
                        desc.act_kind,
                        &mut dw_acc,
                    );
                }
                OP_V3_CONV_1D => {
                    let k = desc.kernel as usize;
                    let d = (desc.dilation as usize).max(1);
                    let w_ref = self.layer_weights_ref(layer_idx, desc, co * k * ci);
                    let sc = &self.scales[p_idx..p_idx + co];
                    let bi = &self.biases[p_idx..p_idx + co];
                    run_conv_1d_v3(
                        inp_slice,
                        out_slice,
                        cur_t,
                        next_t,
                        ci,
                        co,
                        k,
                        stride,
                        d,
                        w_ref,
                        sc,
                        bi,
                        desc.act_kind,
                        &mut conv_patch,
                        worker_budget,
                    );
                }
                OP_V3_LOCAL_SE => {
                    let pool_k = desc.kernel as usize;
                    let se_mid_dim = desc.dilation as usize;
                    let w_ref = self.layer_weights_ref(layer_idx, desc, 2 * ci * se_mid_dim);
                    let sc1 = &self.scales[p_idx..p_idx + se_mid_dim];
                    let bi1 = &self.biases[p_idx..p_idx + se_mid_dim];
                    let sc2 = &self.scales[p_idx + se_mid_dim..p_idx + se_mid_dim + ci];
                    let bi2 = &self.biases[p_idx + se_mid_dim..p_idx + se_mid_dim + ci];
                    run_local_se_v3(
                        inp_slice,
                        out_slice,
                        cur_t,
                        ci,
                        se_mid_dim,
                        pool_k,
                        w_ref,
                        sc1,
                        bi1,
                        sc2,
                        bi2,
                        desc.act_kind,
                        &mut se_prefix,
                        &mut se_pooled,
                        &mut se_mid,
                    );
                }
                OP_V3_BIGRU => {
                    let h = co / 2;
                    let w_elems = 6 * h * (ci + h);
                    let w_ref = self.layer_weights_ref(layer_idx, desc, w_elems);
                    let sc = &self.scales[p_idx..p_idx + 12 * h];
                    let bi = &self.biases[p_idx..p_idx + 12 * h];
                    run_bigru_1d_v3(
                        inp_slice,
                        out_slice,
                        cur_t,
                        ci,
                        h,
                        w_ref,
                        sc,
                        bi,
                        &mut gru_gi,
                        &mut gru_gh,
                        &mut gru_h,
                        worker_budget,
                    );
                }
                OP_V3_SUBPIX_UP2 => {
                    let w_ref = self.layer_weights_ref(layer_idx, desc, 2 * co * ci);
                    let sc = &self.scales[p_idx..p_idx + 2 * co];
                    let bi = &self.biases[p_idx..p_idx + 2 * co];
                    run_subpix_up2_v3(
                        inp_slice,
                        out_slice,
                        cur_t,
                        next_t,
                        ci,
                        co,
                        w_ref,
                        sc,
                        bi,
                        desc.act_kind,
                        worker_budget,
                    );
                }
                OP_V3_RMSNORM => {
                    let gamma = &self.scales[p_idx..p_idx + co];
                    run_rmsnorm_v3(inp_slice, out_slice, cur_t, co, gamma, desc.act_kind);
                }
                _ => unreachable!(),
            }

            if add_res {
                debug_assert_eq!(res_len, next_t * co);
                for i in 0..res_len {
                    out_slice[i] += res_buf[i];
                }
            }

            if save_skip {
                let slot = desc.aux as usize;
                skip_c[slot] = co;
                skip_bufs[slot][..next_t * co].copy_from_slice(out_slice);
            }

            if write_head {
                let col_off = desc.aux as usize;
                for t in 0..next_t {
                    let src = &out_slice[t * co..(t + 1) * co];
                    let dst =
                        &mut out_logits[t * out_dim + col_off..t * out_dim + col_off + co];
                    dst.copy_from_slice(src);
                }
            }

            cur_t = next_t;
            cur_c = co;
            a_is_input = !a_is_input;
        }

        if need_trunk {
            (trunk_buf, out_logits)
        } else {
            (Vec::new(), out_logits)
        }
    }

    /// Build chunk ranges `(chunk_start, chunk_end, keep_start, keep_end)` for
    /// `n_frames > SEG_V3_CHUNK_TRIGGER_FRAMES` using 1200-frame chunks, 200-frame overlap,
    /// and hard center-crop stitching matching `export_seg_v3_tgnn.py:forward_seg_v3_quantized_chunked`.
    fn compute_chunk_plan(n_frames: usize) -> Vec<(usize, usize, usize, usize)> {
        let chunk_len = SEG_V3_CHUNK_LEN_FRAMES;
        let half_ov = SEG_V3_CHUNK_OVERLAP_FRAMES / 2; // 100
        let stride = chunk_len - SEG_V3_CHUNK_OVERLAP_FRAMES; // 1000
        let mut starts: Vec<usize> = Vec::new();
        let max_start = n_frames.saturating_sub(chunk_len);
        let mut s = 0usize;
        while s <= max_start {
            starts.push(s);
            s += stride;
        }
        if starts.is_empty() {
            starts.push(0);
        }
        if starts.last().copied().unwrap_or(0) + chunk_len < n_frames {
            starts.push(n_frames.saturating_sub(chunk_len));
        }

        let n_chunks = starts.len();
        let mut plan = Vec::with_capacity(n_chunks);
        for (i, &st) in starts.iter().enumerate() {
            let en = (st + chunk_len).min(n_frames);
            let keep_s = if i == 0 {
                0
            } else {
                let prev_end = starts[i - 1] + chunk_len - half_ov;
                prev_end.max(st)
            };
            let keep_e = if i + 1 == n_chunks {
                n_frames
            } else {
                en - half_ov
            };
            plan.push((st, en, keep_s, keep_e));
        }
        plan
    }

    #[inline]
    fn single_chunk_worker_budget() -> usize {
        #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
        {
            crate::fft_pow2::native_worker_budget()
        }
        #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
        {
            1
        }
    }

    /// Run forward pass without auto-chunking (primarily for parity & seam-verification tests).
    pub fn forward_raw_logits_unchunked(&self, features: &[f32], n_frames: usize) -> Vec<f32> {
        self.forward_chunk_internal(features, n_frames, false, Self::single_chunk_worker_budget())
            .1
    }

    /// Run forward pass (auto-chunked for `n_frames > 1500` via 1200f chunks + 200f overlap +
    /// hard center-crop stitching) and return `(trunk [n_frames * trunk_dim], logits [n_frames * 29])`.
    pub fn forward_trunk_and_raw_logits(
        &self,
        features: &[f32],
        n_frames: usize,
    ) -> (Vec<f32>, Vec<f32>) {
        if n_frames == 0 {
            return (Vec::new(), Vec::new());
        }
        let in_dim = self.in_dim();
        let Some(expected) = n_frames.checked_mul(in_dim) else {
            return (Vec::new(), Vec::new());
        };
        if features.len() != expected {
            return (Vec::new(), Vec::new());
        }
        if n_frames <= SEG_V3_CHUNK_TRIGGER_FRAMES {
            return self.forward_chunk_internal(
                features,
                n_frames,
                true,
                Self::single_chunk_worker_budget(),
            );
        }

        let trunk_dim = self.trunk_dim();
        let out_dim = self.out_dim();
        let mut full_trunk = vec![0.0f32; n_frames * trunk_dim];
        let mut full_logits = vec![0.0f32; n_frames * out_dim];
        let plan = Self::compute_chunk_plan(n_frames);

        #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
        {
            let max_workers = crate::fft_pow2::native_worker_budget();
            let disjoint_monotonic = plan.len() >= 2
                && max_workers >= 2
                && plan.windows(2).all(|w| w[0].3 <= w[1].2)
                && plan.iter().all(|&(_, _, ks, ke)| ks <= ke && ke <= n_frames);
            if disjoint_monotonic {
                let n_workers = max_workers.min(plan.len());
                let mut jobs: Vec<(usize, usize, usize, usize, &mut [f32], &mut [f32])> =
                    Vec::with_capacity(plan.len());
                let mut trunk_rest = full_trunk.as_mut_slice();
                let mut logits_rest = full_logits.as_mut_slice();
                let mut cursor = 0usize;
                for &(cs, ce, keep_s, keep_e) in &plan {
                    let gap = keep_s - cursor;
                    let keep_len = keep_e - keep_s;
                    let (_, t_after_gap) = trunk_rest.split_at_mut(gap * trunk_dim);
                    let (t_dst, t_next) = t_after_gap.split_at_mut(keep_len * trunk_dim);
                    trunk_rest = t_next;

                    let (_, l_after_gap) = logits_rest.split_at_mut(gap * out_dim);
                    let (l_dst, l_next) = l_after_gap.split_at_mut(keep_len * out_dim);
                    logits_rest = l_next;

                    jobs.push((cs, ce, keep_s, keep_e, t_dst, l_dst));
                    cursor = keep_e;
                }
                jobs.reverse();
                let queue = std::sync::Mutex::new(jobs);
                let run_worker = || loop {
                    let job = {
                        let mut guard = queue.lock().expect("chunk queue lock poisoned");
                        guard.pop()
                    };
                    let Some((cs, ce, keep_s, keep_e, t_dst, l_dst)) = job else {
                        break;
                    };
                    let c_len = ce - cs;
                    let feat_slice = &features[cs * in_dim..ce * in_dim];
                    // Nested-oversubscription guard: worker_budget = 1 inside multi-chunk workers.
                    let (c_trunk, c_logits) =
                        self.forward_chunk_internal(feat_slice, c_len, true, 1);
                    let local_s = keep_s - cs;
                    let local_e = keep_e - cs;
                    t_dst.copy_from_slice(&c_trunk[local_s * trunk_dim..local_e * trunk_dim]);
                    l_dst.copy_from_slice(&c_logits[local_s * out_dim..local_e * out_dim]);
                };
                std::thread::scope(|s| {
                    for _ in 1..n_workers {
                        s.spawn(run_worker);
                    }
                    run_worker();
                });
                return (full_trunk, full_logits);
            }
        }

        let intra_budget = if plan.len() <= 1 {
            Self::single_chunk_worker_budget()
        } else {
            1
        };
        for (cs, ce, keep_s, keep_e) in plan {
            let c_len = ce - cs;
            let feat_slice = &features[cs * in_dim..ce * in_dim];
            let (c_trunk, c_logits) =
                self.forward_chunk_internal(feat_slice, c_len, true, intra_budget);
            let local_s = keep_s - cs;
            let local_e = keep_e - cs;
            full_trunk[keep_s * trunk_dim..keep_e * trunk_dim]
                .copy_from_slice(&c_trunk[local_s * trunk_dim..local_e * trunk_dim]);
            full_logits[keep_s * out_dim..keep_e * out_dim]
                .copy_from_slice(&c_logits[local_s * out_dim..local_e * out_dim]);
        }

        (full_trunk, full_logits)
    }

    /// Run forward pass and return raw `[n_frames * 29]` logits (auto-chunked when `n_frames > 1500`).
    pub fn forward_raw_logits(&self, features: &[f32], n_frames: usize) -> Vec<f32> {
        if n_frames == 0 {
            return Vec::new();
        }
        let in_dim = self.in_dim();
        let Some(expected) = n_frames.checked_mul(in_dim) else {
            return Vec::new();
        };
        if features.len() != expected {
            return Vec::new();
        }
        if n_frames <= SEG_V3_CHUNK_TRIGGER_FRAMES {
            return self
                .forward_chunk_internal(
                    features,
                    n_frames,
                    false,
                    Self::single_chunk_worker_budget(),
                )
                .1;
        }

        let out_dim = self.out_dim();
        let mut full_logits = vec![0.0f32; n_frames * out_dim];
        let plan = Self::compute_chunk_plan(n_frames);

        #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
        {
            let max_workers = crate::fft_pow2::native_worker_budget();
            let disjoint_monotonic = plan.len() >= 2
                && max_workers >= 2
                && plan.windows(2).all(|w| w[0].3 <= w[1].2)
                && plan.iter().all(|&(_, _, ks, ke)| ks <= ke && ke <= n_frames);
            if disjoint_monotonic {
                let n_workers = max_workers.min(plan.len());
                let mut jobs: Vec<(usize, usize, usize, usize, &mut [f32])> =
                    Vec::with_capacity(plan.len());
                let mut logits_rest = full_logits.as_mut_slice();
                let mut cursor = 0usize;
                for &(cs, ce, keep_s, keep_e) in &plan {
                    let gap = keep_s - cursor;
                    let keep_len = keep_e - keep_s;
                    let (_, l_after_gap) = logits_rest.split_at_mut(gap * out_dim);
                    let (l_dst, l_next) = l_after_gap.split_at_mut(keep_len * out_dim);
                    logits_rest = l_next;

                    jobs.push((cs, ce, keep_s, keep_e, l_dst));
                    cursor = keep_e;
                }
                jobs.reverse();
                let queue = std::sync::Mutex::new(jobs);
                let run_worker = || loop {
                    let job = {
                        let mut guard = queue.lock().expect("chunk queue lock poisoned");
                        guard.pop()
                    };
                    let Some((cs, ce, keep_s, keep_e, l_dst)) = job else {
                        break;
                    };
                    let c_len = ce - cs;
                    let feat_slice = &features[cs * in_dim..ce * in_dim];
                    // Nested-oversubscription guard: worker_budget = 1 inside multi-chunk workers.
                    let (_, c_logits) = self.forward_chunk_internal(feat_slice, c_len, false, 1);
                    let local_s = keep_s - cs;
                    let local_e = keep_e - cs;
                    l_dst.copy_from_slice(&c_logits[local_s * out_dim..local_e * out_dim]);
                };
                std::thread::scope(|s| {
                    for _ in 1..n_workers {
                        s.spawn(run_worker);
                    }
                    run_worker();
                });
                return full_logits;
            }
        }

        let intra_budget = if plan.len() <= 1 {
            Self::single_chunk_worker_budget()
        } else {
            1
        };
        for (cs, ce, keep_s, keep_e) in plan {
            let c_len = ce - cs;
            let feat_slice = &features[cs * in_dim..ce * in_dim];
            let (_, c_logits) = self.forward_chunk_internal(feat_slice, c_len, false, intra_budget);
            let local_s = keep_s - cs;
            let local_e = keep_e - cs;
            full_logits[keep_s * out_dim..keep_e * out_dim]
                .copy_from_slice(&c_logits[local_s * out_dim..local_e * out_dim]);
        }

        full_logits
    }

    /// Run forward pass on `[n_frames, 64]` features and return decoded `SegV3Output`
    /// (auto-chunked for `n_frames > 1500`).
    pub fn forward(&self, features: &[f32], n_frames: usize) -> SegV3Output {
        let logits = self.forward_raw_logits(features, n_frames);
        decode_seg_v3_logits(&logits, n_frames)
    }

    /// Run forward pass and return both decoded `SegV3Output` and trunk embeddings
    /// `[n_frames * trunk_dim]` (auto-chunked for `n_frames > 1500`).
    pub fn forward_with_trunk(&self, features: &[f32], n_frames: usize) -> (SegV3Output, Vec<f32>) {
        let (trunk, logits) = self.forward_trunk_and_raw_logits(features, n_frames);
        (decode_seg_v3_logits(&logits, n_frames), trunk)
    }
}
