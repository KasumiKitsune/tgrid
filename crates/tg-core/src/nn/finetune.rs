//! 100% On-Device Pure-Rust Frozen-Trunk Head Fine-Tuning for `TGrid-Seg 2.0` (`SegNetV2`)
//! and `TGrid-VAD 1.0` (`VadNetV2`).
//!
//! Zero external ML dependencies; compiles identically on native desktop and `wasm32-unknown-unknown`.
//! Frozen trunks are evaluated ONCE per sample during `add_sample()`, and incremental epoch-by-epoch
//! sessions (`prepare()` -> loop `step_epoch()` -> `finish()`) optimize only the lightweight head
//! layers with analytical backpropagation, Focal BCE + Teacher KD + L2 anchor to pretrained weights,
//! AdamW with global gradient norm clipping, holdout validation checkpointing, and exact INT8
//! `.tgnn v2` re-quantization with honest post-quantization score reporting.

use crate::nn::features_v2::{extract_features_v2, prescan_global_energy_profile};
use crate::nn::features_v3::extract_features_v3;
use crate::nn::tgnn_v2::{
    LayerWeightsF32, SegHeadWeightsF32, SegNetV2, VadHeadWeightsF32, VadNetV2, SEG_V2_OUT_DIM,
};
use crate::nn::tgnn_v3::{
    SegNetV3, SegV3HeadWeightsF32, ACT_V3_GELU, ACT_V3_HARDSWISH, ACT_V3_IDENTITY, ACT_V3_RELU6,
    ACT_V3_SILU,
};
use crate::nn::ActiveSegModel;
use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use std::sync::Arc;

// =========================================================================
// Public Configuration, Progress, and Output Types
// =========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FinetuneIntensity {
    Conservative,
    Balanced,
    Thorough,
}

impl Default for FinetuneIntensity {
    fn default() -> Self {
        Self::Balanced
    }
}

impl FinetuneIntensity {
    /// Returns `(total_epochs, base_lr, l2_anchor_lambda)` calibrated for decoupled AdamW
    /// (`w -= lr * lambda * (w - w_pretrained)` per step) to prevent few-shot catastrophic forgetting.
    pub fn hyperparams(self) -> (usize, f32, f32) {
        match self {
            FinetuneIntensity::Conservative => (12, 8e-4, 2.5),
            FinetuneIntensity::Balanced => (20, 1.2e-3, 1.0),
            FinetuneIntensity::Thorough => (30, 1.8e-3, 0.4),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FinetuneBaseMode {
    /// Start from the currently active model in `ModelRegistry` (falling back to built-in).
    /// Enables cumulative dialect refinement and adapting dialect-family profiles.
    Active,
    /// Always reset to the immutable built-in base model.
    Builtin,
}

impl Default for FinetuneBaseMode {
    fn default() -> Self {
        Self::Active
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SegFinetuneMode {
    /// Tier-1 Direct Weight Editor (`<100 ms` WASM / `<25 ms` native):
    /// Closed-form Prior-Anchored Weighted Logistic IRLS + Cholesky `LL^T` on frozen pre-output
    /// head activations + 2-parameter affine `(a, b)` calibration folded directly into output heads.
    FastIrls,
    /// Tier-2 Fast Merged Trunk-FiLM + Rank-4/8 LoRA (`~0.8–1.5 s` WASM):
    /// Adapts Trunk-FiLM `(gamma, beta)` + Rank-4 (`<45 s`) / Rank-8 (`>=45 s`) LoRA on `head_*_0`
    /// + output head linear weights, mathematically merged back into standard `.tgnn` weights.
    FilmLora,
    /// Full 2-layer head AdamW with L2-SP anchor, Soft-Dice, masked KD & rollback guard.
    FullHead,
}

impl Default for SegFinetuneMode {
    fn default() -> Self {
        Self::FilmLora
    }
}

/// Extended serde-compatible options wrapper for WASM/Desktop bridges (flat JSON compatible with `SegFinetuneConfig`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SegFinetuneOptions {
    #[serde(flatten)]
    pub config: SegFinetuneConfig,
    pub base_mode: FinetuneBaseMode,
    pub mode: SegFinetuneMode,
    pub train_manner: bool,
}

impl Default for SegFinetuneOptions {
    fn default() -> Self {
        Self {
            config: SegFinetuneConfig::default(),
            base_mode: FinetuneBaseMode::Active,
            mode: SegFinetuneMode::FilmLora,
            train_manner: false,
        }
    }
}

/// Extended serde-compatible options wrapper for VAD finetuning bridges.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VadFinetuneOptions {
    #[serde(flatten)]
    pub config: VadFinetuneConfig,
    pub base_mode: FinetuneBaseMode,
}

impl Default for VadFinetuneOptions {
    fn default() -> Self {
        Self {
            config: VadFinetuneConfig::default(),
            base_mode: FinetuneBaseMode::Active,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SegFinetuneConfig {
    pub intensity: FinetuneIntensity,
    pub blank_is_silence: bool,
    pub train_phone: bool,
    pub train_syl: bool,
}

impl Default for SegFinetuneConfig {
    fn default() -> Self {
        Self {
            intensity: FinetuneIntensity::Balanced,
            blank_is_silence: false,
            train_phone: true,
            train_syl: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VadFinetuneConfig {
    pub intensity: FinetuneIntensity,
    pub blank_is_silence: bool,
}

impl Default for VadFinetuneConfig {
    fn default() -> Self {
        Self {
            intensity: FinetuneIntensity::Balanced,
            blank_is_silence: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleStats {
    pub num_frames: usize,
    pub speech_sec: f64,
    pub phone_boundary_count: usize,
    pub syl_boundary_count: usize,
    pub valid_frames: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareSummary {
    pub total_samples: usize,
    pub train_samples: usize,
    pub val_samples: usize,
    pub train_frames: usize,
    pub val_frames: usize,
    pub total_epochs: usize,
    pub before_score: f64,
    pub speech_sec: f64,
    pub boundary_count: usize,
    pub train_phone_active: bool,
    pub train_syl_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpochStepMetrics {
    pub epoch: usize,
    pub total_epochs: usize,
    pub train_loss: f32,
    pub val_score: f64,
    pub best_val_score: f64,
    pub is_best: bool,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinetuneOutput {
    pub tgnn_bytes: Vec<u8>,
    pub before_score: f64,
    pub after_score: f64,
    pub speech_sec: f64,
    pub boundary_count: usize,
    pub file_count: usize,
    pub improved: bool,
}

// =========================================================================
// Deterministic PRNG (Zero external dependencies, WASM-safe)
// =========================================================================

#[derive(Debug, Clone)]
struct DetRng {
    state: u64,
}

impl DetRng {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 {
                0x9E37_79B9_7F4A_7C15
            } else {
                seed
            },
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut z = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        self.state = z;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in `[-1.0, 1.0]`.
    #[inline]
    fn next_signed_f32(&mut self) -> f32 {
        let u = ((self.next_u64() >> 40) as f32) * (1.0 / ((1u32 << 24) as f32));
        2.0 * u - 1.0
    }

    fn shuffle<T>(&mut self, slice: &mut [T]) {
        let n = slice.len();
        if n <= 1 {
            return;
        }
        for i in (1..n).rev() {
            let j = (self.next_u64() as usize) % (i + 1);
            slice.swap(i, j);
        }
    }
}

// =========================================================================
// Math, Losses, and Analytical Gradients
// =========================================================================

#[inline(always)]
fn sigmoid_f32(x: f32) -> f32 {
    if x >= 0.0 {
        1.0 / (1.0 + (-x).exp())
    } else {
        let e = x.exp();
        e / (1.0 + e)
    }
}

#[inline(always)]
fn bce_with_logits(logit: f32, target: f32) -> f32 {
    let abs_z = logit.abs();
    logit.max(0.0) - logit * target + (-abs_z).exp().ln_1p()
}

/// Numerically stable BCE with logits and exact derivative w.r.t. `logit`.
#[inline(always)]
fn bce_with_logits_and_grad(logit: f32, target: f32) -> (f32, f32) {
    let p = sigmoid_f32(logit);
    let loss = bce_with_logits(logit, target);
    (loss, p - target)
}

/// Focal BCE for soft targets `y in [0, 1]`:
///   `L(z, y) = w(y) * |p - y|^gamma * BCE(z, y)`
/// where `w(y) = 1 + (pos_weight - 1) * y` and `p = sigmoid(z)`.
/// Returns exact `(loss, dL/dz)`.
#[inline(always)]
fn focal_bce_loss_and_grad(logit: f32, target: f32, gamma: f32, pos_weight: f32) -> (f32, f32) {
    let p = sigmoid_f32(logit);
    let bce = bce_with_logits(logit, target);
    let w = 1.0 + (pos_weight - 1.0) * target;
    let diff = p - target;
    let abs_diff = diff.abs();

    if abs_diff < 1e-7 {
        return (0.0, 0.0);
    }

    let focal = abs_diff.powf(gamma);
    let loss = w * focal * bce;

    let dfocal_dp = gamma * abs_diff.powf(gamma - 1.0) * diff.signum();
    let dp_dz = p * (1.0 - p);
    let grad = w * (focal * diff + dfocal_dp * dp_dz * bce);
    (loss, grad)
}

/// Soft Dice loss on sigmoid probabilities over valid frames in a mini-batch:
///   `L_dice = 1 - (2 * sum(p*y) + eps) / (sum(p) + sum(y) + eps)`
/// Accumulates `weight * dL_dice / dlogit[i]` into `out_grads[i]`.
fn soft_dice_loss_and_grads(
    logits: &[f32],
    targets: &[f32],
    valid: &[bool],
    out_grads: &mut [f32],
    weight: f32,
) -> f32 {
    const EPS: f32 = 1.0;
    let n = logits.len();
    let mut sum_inter = 0.0f64;
    let mut sum_p = 0.0f64;
    let mut sum_y = 0.0f64;
    let mut valid_cnt = 0usize;

    for i in 0..n {
        if !valid[i] {
            continue;
        }
        let p = sigmoid_f32(logits[i]) as f64;
        let y = targets[i] as f64;
        sum_inter += p * y;
        sum_p += p;
        sum_y += y;
        valid_cnt += 1;
    }

    if valid_cnt == 0 {
        return 0.0;
    }

    let num = 2.0 * sum_inter + (EPS as f64);
    let den = sum_p + sum_y + (EPS as f64);
    let inv_den2 = 1.0 / (den * den);
    let loss = (1.0 - num / den) as f32;

    for i in 0..n {
        if !valid[i] {
            continue;
        }
        let p = sigmoid_f32(logits[i]) as f64;
        let y = targets[i] as f64;
        let dl_dp = (num - 2.0 * y * den) * inv_den2;
        let dp_dz = p * (1.0 - p);
        out_grads[i] += weight * ((dl_dp * dp_dz) as f32);
    }

    loss * weight
}

#[inline(always)]
fn dot_f32_unrolled(a: &[f32], b: &[f32]) -> f32 {
    crate::fft_pow2::dot_f32_simd(a, b)
}

#[inline(always)]
fn axpy_f32_unrolled(dst: &mut [f32], src: &[f32], alpha: f32) {
    let n = dst.len().min(src.len());
    let mut i = 0usize;
    let n4 = n & !3;
    while i < n4 {
        dst[i] += alpha * src[i];
        dst[i + 1] += alpha * src[i + 1];
        dst[i + 2] += alpha * src[i + 2];
        dst[i + 3] += alpha * src[i + 3];
        i += 4;
    }
    while i < n {
        dst[i] += alpha * src[i];
        i += 1;
    }
}

// =========================================================================
// Optimizer: Decoupled AdamW (Pretrained Anchor) + Global Gradient Norm Clipping
// =========================================================================

#[derive(Debug, Clone)]
struct LayerGrads {
    dw: Vec<f32>,
    db: Vec<f32>,
}

impl LayerGrads {
    fn zeros_like(layer: &LayerWeightsF32) -> Self {
        Self {
            dw: vec![0.0f32; layer.weights.len()],
            db: vec![0.0f32; layer.biases.len()],
        }
    }

    fn zero_out(&mut self) {
        self.dw.fill(0.0);
        self.db.fill(0.0);
    }

    fn all_finite(&self) -> bool {
        self.dw.iter().all(|v| v.is_finite()) && self.db.iter().all(|v| v.is_finite())
    }

    fn sq_norm(&self) -> f64 {
        let mut s = 0.0f64;
        for &v in &self.dw {
            s += (v as f64) * (v as f64);
        }
        for &v in &self.db {
            s += (v as f64) * (v as f64);
        }
        s
    }

    fn scale(&mut self, factor: f32) {
        for v in &mut self.dw {
            *v *= factor;
        }
        for v in &mut self.db {
            *v *= factor;
        }
    }
}

#[derive(Debug, Clone)]
struct AdamState {
    m_w: Vec<f32>,
    v_w: Vec<f32>,
    m_b: Vec<f32>,
    v_b: Vec<f32>,
    step: u64,
}

impl AdamState {
    fn new(layer: &LayerWeightsF32) -> Self {
        Self {
            m_w: vec![0.0f32; layer.weights.len()],
            v_w: vec![0.0f32; layer.weights.len()],
            m_b: vec![0.0f32; layer.biases.len()],
            v_b: vec![0.0f32; layer.biases.len()],
            step: 0,
        }
    }

    /// True decoupled AdamW step: weight decay (`w -= lr * wd * (w - anchor)`) is applied
    /// directly to parameters, strictly decoupled from Adam's first/second moment estimates.
    /// Rejects non-finite gradients or learning rates without corrupting weights or moments.
    fn apply_step(
        &mut self,
        layer: &mut LayerWeightsF32,
        anchor: Option<&LayerWeightsF32>,
        grads: &LayerGrads,
        lr: f32,
        weight_decay: f32,
    ) {
        const BETA1: f32 = 0.9;
        const BETA2: f32 = 0.999;
        const EPS: f32 = 1e-8;

        if !lr.is_finite() || lr <= 0.0 || !grads.all_finite() {
            return;
        }
        let wd = if weight_decay.is_finite() && weight_decay > 0.0 {
            weight_decay
        } else {
            0.0
        };
        let wd_w_step = (lr * wd).clamp(0.0, 0.5);
        let wd_b_step = (lr * wd * 0.1).clamp(0.0, 0.5);

        self.step += 1;
        let t = self.step as f64;
        let bc1 = (1.0 - (BETA1 as f64).powf(t)) as f32;
        let bc2 = (1.0 - (BETA2 as f64).powf(t)) as f32;
        let step_size = lr / bc1;
        let inv_sqrt_bc2 = 1.0 / bc2.sqrt();

        for i in 0..layer.weights.len() {
            let g = grads.dw[i];
            let m = BETA1 * self.m_w[i] + (1.0 - BETA1) * g;
            let v = BETA2 * self.v_w[i] + (1.0 - BETA2) * g * g;
            let denom = v.sqrt() * inv_sqrt_bc2 + EPS;
            let w_cur = layer.weights[i];
            let decay = if wd_w_step > 0.0 {
                let a = anchor.map_or(0.0, |anc| anc.weights[i]);
                wd_w_step * (w_cur - a)
            } else {
                0.0
            };
            let next_w = w_cur - decay - step_size * m / denom;
            if m.is_finite() && v.is_finite() && next_w.is_finite() {
                self.m_w[i] = m;
                self.v_w[i] = v;
                layer.weights[i] = next_w;
            }
        }
        for i in 0..layer.biases.len() {
            let g = grads.db[i];
            let m = BETA1 * self.m_b[i] + (1.0 - BETA1) * g;
            let v = BETA2 * self.v_b[i] + (1.0 - BETA2) * g * g;
            let denom = v.sqrt() * inv_sqrt_bc2 + EPS;
            let b_cur = layer.biases[i];
            let decay = if wd_b_step > 0.0 {
                let a = anchor.map_or(0.0, |anc| anc.biases[i]);
                wd_b_step * (b_cur - a)
            } else {
                0.0
            };
            let next_b = b_cur - decay - step_size * m / denom;
            if m.is_finite() && v.is_finite() && next_b.is_finite() {
                self.m_b[i] = m;
                self.v_b[i] = v;
                layer.biases[i] = next_b;
            }
        }
    }
}

/// Clips the combined L2 norm of `(g0, g1)` to `max_norm`.
/// Returns `true` when all gradients and their combined norm are finite; otherwise zeros out
/// both gradient buffers and returns `false` so the caller skips the poisoned optimizer step.
fn clip_two_layer_grads(g0: &mut LayerGrads, g1: &mut LayerGrads, max_norm: f32) -> bool {
    if !max_norm.is_finite() || max_norm <= 0.0 || !g0.all_finite() || !g1.all_finite() {
        g0.zero_out();
        g1.zero_out();
        return false;
    }
    let sq_norm = g0.sq_norm() + g1.sq_norm();
    if !sq_norm.is_finite() {
        g0.zero_out();
        g1.zero_out();
        return false;
    }
    let norm = sq_norm.sqrt() as f32;
    if !norm.is_finite() {
        g0.zero_out();
        g1.zero_out();
        return false;
    }
    if norm > max_norm {
        let scale = max_norm / norm;
        g0.scale(scale);
        g1.scale(scale);
    }
    true
}

#[inline]
fn scheduled_lr(base_lr: f32, epoch_zero_based: usize, total_epochs: usize) -> f32 {
    if total_epochs <= 1 {
        return base_lr;
    }
    // 1-epoch gentle warmup when total_epochs >= 6, then cosine decay to 0.1 * base_lr
    if total_epochs >= 6 && epoch_zero_based == 0 {
        return base_lr * 0.5;
    }
    let progress = (epoch_zero_based as f32) / ((total_epochs - 1) as f32);
    let cosine = 0.5 * (1.0 + (PI * progress).cos());
    base_lr * (0.10 + 0.90 * cosine)
}

// =========================================================================
// Exact 2-Layer Head Forward & Backward Kernels (v2 ReLU6 k=3 & v3 SiLU k=5)
// =========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HeadActKind {
    Identity,
    Relu6,
    Silu,
    Gelu,
    HardSwish,
}

impl HeadActKind {
    fn from_v3_code(code: u8) -> Self {
        match code {
            ACT_V3_IDENTITY => Self::Identity,
            ACT_V3_RELU6 => Self::Relu6,
            ACT_V3_SILU => Self::Silu,
            ACT_V3_GELU => Self::Gelu,
            ACT_V3_HARDSWISH => Self::HardSwish,
            _ => Self::Relu6,
        }
    }
}

#[inline(always)]
fn erf_approx_f64(x: f64) -> f64 {
    // Abramowitz & Stegun 7.1.26 (max error < 1.5e-7)
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    let t = 1.0 / (1.0 + 0.3275911 * ax);
    let poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t
        + 0.254829592)
        * t;
    sign * (1.0 - poly * (-ax * ax).exp())
}

#[inline(always)]
fn apply_head_act(z: f32, act: HeadActKind) -> f32 {
    match act {
        HeadActKind::Identity => z,
        HeadActKind::Relu6 => z.clamp(0.0, 6.0),
        HeadActKind::Silu => z * sigmoid_f32(z),
        HeadActKind::Gelu => {
            let x = z as f64;
            (0.5 * x * (1.0 + erf_approx_f64(x * std::f64::consts::FRAC_1_SQRT_2))) as f32
        }
        HeadActKind::HardSwish => z * (z + 3.0).clamp(0.0, 6.0) * (1.0 / 6.0),
    }
}

#[inline(always)]
fn apply_head_act_deriv(z: f32, act: HeadActKind) -> f32 {
    match act {
        HeadActKind::Identity => 1.0,
        HeadActKind::Relu6 => {
            if z > 0.0 && z < 6.0 {
                1.0
            } else {
                0.0
            }
        }
        HeadActKind::Silu => {
            let s = sigmoid_f32(z);
            s * (1.0 + z * (1.0 - s))
        }
        HeadActKind::Gelu => {
            let x = z as f64;
            let phi = 0.5 * (1.0 + erf_approx_f64(x * std::f64::consts::FRAC_1_SQRT_2));
            let pdf = (-0.5 * x * x).exp() * 0.3989422804014327;
            (phi + x * pdf) as f32
        }
        HeadActKind::HardSwish => {
            if z <= -3.0 {
                0.0
            } else if z >= 3.0 {
                1.0
            } else {
                (2.0 * z + 3.0) * (1.0 / 6.0)
            }
        }
    }
}

/// Forward pass of a 2-layer Conv1d(k, replicate pad) + `act` -> Pointwise1d(k=1) head
/// on a single frame `t` using its `k * c_in` packed patch.
fn conv_head_forward_frame(
    patch: &[f32],
    l0: &LayerWeightsF32,
    l1: &LayerWeightsF32,
    act: HeadActKind,
    z_out: &mut [f32],
    h_out: &mut [f32],
    y_out: &mut [f32],
) {
    let row0 = l0.kernel * l0.c_in;
    let c_mid = l0.c_out;
    let c_out = l1.c_out;

    for o in 0..c_mid {
        let w_row = &l0.weights[o * row0..(o + 1) * row0];
        let z = dot_f32_unrolled(patch, w_row) + l0.biases[o];
        z_out[o] = z;
        h_out[o] = apply_head_act(z, act);
    }
    for m in 0..c_out {
        let w_row = &l1.weights[m * c_mid..(m + 1) * c_mid];
        y_out[m] = dot_f32_unrolled(h_out, w_row) + l1.biases[m];
    }
}

/// Exact analytical backward pass for `conv_head_forward_frame` on a single frame.
#[allow(clippy::too_many_arguments)]
fn conv_head_backward_frame(
    patch: &[f32],
    l1: &LayerWeightsF32,
    act: HeadActKind,
    z_mid: &[f32],
    h_mid: &[f32],
    dy: &[f32],
    g0: &mut LayerGrads,
    g1: &mut LayerGrads,
    dh_scratch: &mut [f32],
) {
    let c_mid = l1.c_in;
    let c_out = l1.c_out;
    let row0 = patch.len();

    dh_scratch.fill(0.0);
    for m in 0..c_out {
        let dym = dy[m];
        if dym == 0.0 {
            continue;
        }
        g1.db[m] += dym;
        let dw1_row = &mut g1.dw[m * c_mid..(m + 1) * c_mid];
        axpy_f32_unrolled(dw1_row, h_mid, dym);
        let w1_row = &l1.weights[m * c_mid..(m + 1) * c_mid];
        axpy_f32_unrolled(dh_scratch, w1_row, dym);
    }

    for o in 0..c_mid {
        let act_d = apply_head_act_deriv(z_mid[o], act);
        if act_d != 0.0 {
            let dzo = dh_scratch[o] * act_d;
            if dzo != 0.0 {
                g0.db[o] += dzo;
                let dw0_row = &mut g0.dw[o * row0..(o + 1) * row0];
                axpy_f32_unrolled(dw0_row, patch, dzo);
            }
        }
    }
}

/// Forward pass of a 2-layer Conv1d(k=3, replicate pad) + ReLU6 -> Pointwise1d(k=1) head.
#[cfg(test)]
fn conv_k3_head_forward_frame(
    patch: &[f32],
    l0: &LayerWeightsF32,
    l1: &LayerWeightsF32,
    z_out: &mut [f32],
    h_out: &mut [f32],
    y_out: &mut [f32],
) {
    conv_head_forward_frame(patch, l0, l1, HeadActKind::Relu6, z_out, h_out, y_out);
}

/// Exact analytical backward pass for `conv_k3_head_forward_frame` on a single frame.
#[cfg(test)]
fn conv_k3_head_backward_frame(
    patch: &[f32],
    l1: &LayerWeightsF32,
    z_mid: &[f32],
    h_mid: &[f32],
    dy: &[f32],
    g0: &mut LayerGrads,
    g1: &mut LayerGrads,
    dh_scratch: &mut [f32],
) {
    conv_head_backward_frame(
        patch,
        l1,
        HeadActKind::Relu6,
        z_mid,
        h_mid,
        dy,
        g0,
        g1,
        dh_scratch,
    );
}

/// Forward pass of a 2-layer Pointwise1d + ReLU6 -> Pointwise1d head on a single frame.
fn pw_head_forward_frame(
    x: &[f32],
    l0: &LayerWeightsF32,
    l1: &LayerWeightsF32,
    z_out: &mut [f32],
    h_out: &mut [f32],
    y_out: &mut [f32],
) {
    let c_in = l0.c_in;
    let c_mid = l0.c_out;
    let c_out = l1.c_out;

    for o in 0..c_mid {
        let w_row = &l0.weights[o * c_in..(o + 1) * c_in];
        let z = dot_f32_unrolled(x, w_row) + l0.biases[o];
        z_out[o] = z;
        h_out[o] = z.clamp(0.0, 6.0);
    }
    for m in 0..c_out {
        let w_row = &l1.weights[m * c_mid..(m + 1) * c_mid];
        y_out[m] = dot_f32_unrolled(h_out, w_row) + l1.biases[m];
    }
}

/// Exact analytical backward pass for `pw_head_forward_frame` on a single frame.
fn pw_head_backward_frame(
    x: &[f32],
    l1: &LayerWeightsF32,
    z_mid: &[f32],
    h_mid: &[f32],
    dy: &[f32],
    g0: &mut LayerGrads,
    g1: &mut LayerGrads,
    dh_scratch: &mut [f32],
) {
    let c_in = x.len();
    let c_mid = l1.c_in;
    let c_out = l1.c_out;

    dh_scratch.fill(0.0);
    for m in 0..c_out {
        let dym = dy[m];
        if dym == 0.0 {
            continue;
        }
        g1.db[m] += dym;
        let dw1_row = &mut g1.dw[m * c_mid..(m + 1) * c_mid];
        axpy_f32_unrolled(dw1_row, h_mid, dym);
        let w1_row = &l1.weights[m * c_mid..(m + 1) * c_mid];
        axpy_f32_unrolled(dh_scratch, w1_row, dym);
    }

    for o in 0..c_mid {
        let z = z_mid[o];
        if z > 0.0 && z < 6.0 {
            let dzo = dh_scratch[o];
            if dzo != 0.0 {
                g0.db[o] += dzo;
                let dw0_row = &mut g0.dw[o * c_in..(o + 1) * c_in];
                axpy_f32_unrolled(dw0_row, x, dzo);
            }
        }
    }
}

/// Pack replicate-padded `kernel`-frame patch (`k=3` or `k=5`) from `trunk [T * c_in]` with optional jitter.
#[allow(clippy::too_many_arguments)]
fn fill_conv_patch(
    trunk: &[f32],
    n_frames: usize,
    c_in: usize,
    kernel: usize,
    t: usize,
    jitter_amp: f32,
    rng: Option<&mut DetRng>,
    patch: &mut [f32],
) {
    let half = (kernel / 2) as isize;
    let last_t = (n_frames.saturating_sub(1)) as isize;
    let ti = t as isize;
    for tap in 0..kernel {
        let src_t = (ti + (tap as isize) - half).clamp(0, last_t) as usize;
        patch[tap * c_in..(tap + 1) * c_in]
            .copy_from_slice(&trunk[src_t * c_in..(src_t + 1) * c_in]);
    }
    if jitter_amp > 0.0 {
        if let Some(r) = rng {
            for v in patch[..kernel * c_in].iter_mut() {
                *v += r.next_signed_f32() * jitter_amp;
            }
        }
    }
}

/// Pack replicate-padded 3-frame patch `[t-1, t, t+1]` from `trunk [T * c_in]` with optional jitter.
#[cfg(test)]
fn fill_conv_k3_patch(
    trunk: &[f32],
    n_frames: usize,
    c_in: usize,
    t: usize,
    jitter_amp: f32,
    rng: Option<&mut DetRng>,
    patch: &mut [f32],
) {
    fill_conv_patch(trunk, n_frames, c_in, 3, t, jitter_amp, rng, patch);
}

// =========================================================================
// Pure-Rust Cholesky LL^T, Tier-1 Closed-Form Anchored IRLS & 2-Param Calib
// =========================================================================

/// Solve symmetric positive-definite `A x = b` (`dim x dim`) in-place via Cholesky `L L^T`.
/// `a` is row-major `dim * dim` (lower triangle used). Returns `Some(x)` or `None` if singular.
fn solve_spd_cholesky_f64(a: &[f64], b: &[f64], dim: usize) -> Option<Vec<f64>> {
    if dim == 0 || a.len() < dim * dim || b.len() < dim {
        return None;
    }
    let mut l = vec![0.0f64; dim * dim];
    for i in 0..dim {
        for j in 0..=i {
            let mut sum = a[i * dim + j];
            for k in 0..j {
                sum -= l[i * dim + k] * l[j * dim + k];
            }
            if i == j {
                if !sum.is_finite() || sum <= 1e-12 {
                    return None;
                }
                l[i * dim + j] = sum.sqrt();
            } else {
                l[i * dim + j] = sum / l[j * dim + j];
            }
        }
    }
    // Forward substitution: L y = b
    let mut y = vec![0.0f64; dim];
    for i in 0..dim {
        let mut sum = b[i];
        for k in 0..i {
            sum -= l[i * dim + k] * y[k];
        }
        y[i] = sum / l[i * dim + i];
    }
    // Backward substitution: L^T x = y
    let mut x = vec![0.0f64; dim];
    for i in (0..dim).rev() {
        let mut sum = y[i];
        for k in (i + 1)..dim {
            sum -= l[k * dim + i] * x[k];
        }
        let v = sum / l[i * dim + i];
        if !v.is_finite() {
            return None;
        }
        x[i] = v;
    }
    Some(x)
}

/// Tier-1 Direct Weight Editor: Closed-form Prior-Anchored Weighted Logistic IRLS solved via
/// 5 damped Newton-Cholesky steps on frozen pre-output head activations `h [N x d]`.
///
/// Minimizes:
///   `sum_i alpha_i * BCE(sigmoid(w^T h_i + b), y_i) + 0.5 * lam_w * ||w - w0||^2 + 0.5 * lam_b * (b - b0)^2`
/// where `alpha_i = 1 + (pos_weight - 1) * y_i`.
#[allow(clippy::too_many_arguments)]
fn solve_anchored_logistic_irls(
    feats: &[f32],    // [N * d]
    n_rows: usize,
    d: usize,
    targets: &[f32],  // [N]
    w_init: &[f32],   // [d]
    b_init: f32,
    pos_weight: f64,
    lam_w: f64,
    lam_b: f64,
    max_iters: usize,
) -> (Vec<f32>, f32) {
    if n_rows == 0 || d == 0 || feats.len() < n_rows * d || targets.len() < n_rows || w_init.len() < d {
        return (w_init.to_vec(), b_init);
    }
    let dim = d + 1;
    let mut theta0 = vec![0.0f64; dim];
    for j in 0..d {
        theta0[j] = w_init[j] as f64;
    }
    theta0[d] = b_init as f64;
    let mut theta = theta0.clone();

    let eval_obj = |th: &[f64]| -> f64 {
        let mut obj = 0.0f64;
        for i in 0..n_rows {
            let row = &feats[i * d..(i + 1) * d];
            let mut z = th[d];
            for j in 0..d {
                z += th[j] * (row[j] as f64);
            }
            let y = targets[i] as f64;
            let alpha = 1.0 + (pos_weight - 1.0) * y;
            let bce = z.max(0.0) - z * y + (-z.abs()).exp().ln_1p();
            obj += alpha * bce;
        }
        for j in 0..d {
            let diff = th[j] - theta0[j];
            obj += 0.5 * lam_w * diff * diff;
        }
        let db = th[d] - theta0[d];
        obj += 0.5 * lam_b * db * db;
        obj
    };

    let mut cur_obj = eval_obj(&theta);
    let mut h_mat = vec![0.0f64; dim * dim];
    let mut grad = vec![0.0f64; dim];
    let mut h_aug = vec![0.0f64; dim];
    let mut cand = vec![0.0f64; dim];

    for _ in 0..max_iters {
        h_mat.fill(0.0);
        grad.fill(0.0);

        for i in 0..n_rows {
            let row = &feats[i * d..(i + 1) * d];
            let mut z = theta[d];
            for j in 0..d {
                let v = row[j] as f64;
                h_aug[j] = v;
                z += theta[j] * v;
            }
            h_aug[d] = 1.0;

            let p = if z >= 0.0 {
                1.0 / (1.0 + (-z).exp())
            } else {
                let e = z.exp();
                e / (1.0 + e)
            };
            let y = targets[i] as f64;
            let alpha = 1.0 + (pos_weight - 1.0) * y;
            let r = alpha * (p - y);
            let c = (alpha * p * (1.0 - p)).max(1e-7);

            for a in 0..dim {
                grad[a] += r * h_aug[a];
            }
            // Skip negligible-curvature frames in the O(d^2) Hessian accumulation (4-5x speedup
            // on sparse speech boundary frames with negligible impact under prior lam_w).
            if c >= 5e-4 {
                for a in 0..dim {
                    let c_ha = c * h_aug[a];
                    let row_off = a * dim;
                    let len = a + 1;
                    let len4 = len & !3;
                    let mut b = 0usize;
                    while b < len4 {
                        h_mat[row_off + b] += c_ha * h_aug[b];
                        h_mat[row_off + b + 1] += c_ha * h_aug[b + 1];
                        h_mat[row_off + b + 2] += c_ha * h_aug[b + 2];
                        h_mat[row_off + b + 3] += c_ha * h_aug[b + 3];
                        b += 4;
                    }
                    while b < len {
                        h_mat[row_off + b] += c_ha * h_aug[b];
                        b += 1;
                    }
                }
            }
        }

        for j in 0..d {
            grad[j] += lam_w * (theta[j] - theta0[j]);
            h_mat[j * dim + j] += lam_w + 1e-6;
        }
        grad[d] += lam_b * (theta[d] - theta0[d]);
        h_mat[d * dim + d] += lam_b + 1e-6;

        let neg_g: Vec<f64> = grad.iter().map(|&v| -v).collect();
        let Some(delta) = solve_spd_cholesky_f64(&h_mat, &neg_g, dim) else {
            break;
        };

        // Backtracking line search for guaranteed monotonic objective descent
        let mut step = 1.0f64;
        let mut accepted = false;
        for _ in 0..6 {
            for k in 0..dim {
                cand[k] = theta[k] + step * delta[k];
            }
            let cand_obj = eval_obj(&cand);
            if cand_obj.is_finite() && cand_obj <= cur_obj + 1e-9 {
                theta.copy_from_slice(&cand);
                cur_obj = cand_obj;
                accepted = true;
                break;
            }
            step *= 0.5;
        }
        if !accepted {
            break;
        }
        let max_d = delta.iter().fold(0.0f64, |acc, &v| acc.max(v.abs())) * step;
        if max_d < 5e-4 {
            break;
        }
    }

    let w_out: Vec<f32> = theta[..d].iter().map(|&v| v as f32).collect();
    let b_out = theta[d] as f32;
    if w_out.iter().all(|v| v.is_finite()) && b_out.is_finite() {
        (w_out, b_out)
    } else {
        (w_init.to_vec(), b_init)
    }
}

/// Fit 2-parameter affine logit calibration `z' = a * z + b` minimizing masked BCE NLL
/// via damped 2x2 Newton-Raphson with mild prior toward `(1.0, 0.0)`.
fn fit_affine_2param_calib(logits: &[f32], targets: &[f32]) -> (f32, f32) {
    let n = logits.len().min(targets.len());
    if n < 16 {
        return (1.0, 0.0);
    }
    let nf = n as f64;
    let eval_nll = |a: f64, b: f64| -> f64 {
        let mut s = 0.0f64;
        for i in 0..n {
            let z = a * (logits[i] as f64) + b;
            let y = targets[i] as f64;
            s += z.max(0.0) - z * y + (-z.abs()).exp().ln_1p();
        }
        s / nf
    };
    let nll0 = eval_nll(1.0, 0.0);
    let mut a = 1.0f64;
    let mut b = 0.0f64;
    let lam_a = 5e-2;
    let lam_b = 2e-2;
    for _ in 0..20 {
        let mut ga = 0.0f64;
        let mut gb = 0.0f64;
        let mut haa = 0.0f64;
        let mut hab = 0.0f64;
        let mut hbb = 0.0f64;
        for i in 0..n {
            let zi = logits[i] as f64;
            let yi = targets[i] as f64;
            let z = a * zi + b;
            let p = if z >= 0.0 {
                1.0 / (1.0 + (-z).exp())
            } else {
                let e = z.exp();
                e / (1.0 + e)
            };
            let diff = p - yi;
            let w = (p * (1.0 - p)).max(1e-7);
            ga += diff * zi;
            gb += diff;
            haa += w * zi * zi;
            hab += w * zi;
            hbb += w;
        }
        ga = ga / nf + lam_a * (a - 1.0);
        gb = gb / nf + lam_b * b;
        haa = haa / nf + lam_a + 1e-6;
        hab /= nf;
        hbb = hbb / nf + lam_b + 1e-6;
        let det = haa * hbb - hab * hab;
        if !det.is_finite() || det <= 1e-12 {
            break;
        }
        let da = -(hbb * ga - hab * gb) / det;
        let db = -(-hab * ga + haa * gb) / det;
        a = (a + da).clamp(0.80, 1.30);
        b = (b + db).clamp(-0.65, 0.65);
        if da.abs() < 1e-5 && db.abs() < 1e-5 {
            break;
        }
    }
    let nll1 = eval_nll(a, b);
    if nll1.is_finite() && nll1 < nll0 - 1e-5 {
        (a as f32, b as f32)
    } else {
        (1.0, 0.0)
    }
}

// =========================================================================
// Tier-2 Fast Merged Trunk-FiLM + Rank-r LoRA Adapter (`head_*_0`)
// =========================================================================

#[derive(Debug, Clone)]
struct VecAdam {
    m: Vec<f32>,
    v: Vec<f32>,
    step: u64,
}

impl VecAdam {
    fn new(len: usize) -> Self {
        Self {
            m: vec![0.0; len],
            v: vec![0.0; len],
            step: 0,
        }
    }

    fn apply(
        &mut self,
        params: &mut [f32],
        anchor_val: f32,
        grads: &[f32],
        lr: f32,
        wd: f32,
    ) {
        const B1: f32 = 0.9;
        const B2: f32 = 0.999;
        const EPS: f32 = 1e-8;
        if !lr.is_finite() || lr <= 0.0 || !grads.iter().all(|g| g.is_finite()) {
            return;
        }
        self.step += 1;
        let t = self.step as f64;
        let step_size = lr / (1.0 - (B1 as f64).powf(t)) as f32;
        let inv_sqrt_bc2 = 1.0 / ((1.0 - (B2 as f64).powf(t)) as f32).sqrt();
        let wd_step = (lr * wd.max(0.0)).clamp(0.0, 0.5);
        for i in 0..params.len() {
            let g = grads[i];
            let m = B1 * self.m[i] + (1.0 - B1) * g;
            let v = B2 * self.v[i] + (1.0 - B2) * g * g;
            let next = params[i] - wd_step * (params[i] - anchor_val)
                - step_size * m / (v.sqrt() * inv_sqrt_bc2 + EPS);
            if m.is_finite() && v.is_finite() && next.is_finite() {
                self.m[i] = m;
                self.v[i] = v;
                params[i] = next;
            }
        }
    }
}

/// Merged-on-export Hidden-FiLM `(gamma, delta_b0)` + Rank-`r` LoRA (`B @ A`) adapter on a frozen
/// Conv1d `head_*_0` layer (`[c_mid, kernel * c_in]`).
///
/// Computes `z[o] = gamma[o] * z0[o] + (B @ (A @ x))[o] + delta_b0[o]` where `z0 = W0 @ x + b0`
/// is precomputed ONCE per frame (eliminating `W0 @ x` and `W0^T @ dz` inside the epoch loop ->
/// 20x faster on `SegNetV3`!) and mathematically merges with ZERO approximation into standard
/// `LayerWeightsF32`: `W'[o] = gamma[o] * W0[o] + (B @ A)[o]`, `b'[o] = gamma[o] * b0[o] + delta_b0[o]`.
#[derive(Debug, Clone)]
struct FilmLoraAdapter {
    c_in: usize,
    kernel: usize,
    c_mid: usize,
    rank: usize,
    gamma: Vec<f32>,    // [c_mid], init 1.0 (hidden-channel FiLM gain)
    lora_a: Vec<f32>,   // [rank * (kernel * c_in)], small seeded init
    lora_b: Vec<f32>,   // [c_mid * rank], init 0.0 -> exact identity at step 0!
    delta_b0: Vec<f32>, // [c_mid], init 0.0 (hidden-channel FiLM shift)
    adam_gamma: VecAdam,
    adam_a: VecAdam,
    adam_b: VecAdam,
    adam_db0: VecAdam,
}

impl FilmLoraAdapter {
    fn new(base_l0: &LayerWeightsF32, rank: usize, rng: &mut DetRng) -> Self {
        let c_in = base_l0.c_in;
        let kernel = base_l0.kernel;
        let c_mid = base_l0.c_out;
        let row0 = kernel * c_in;
        let r = rank.clamp(2, c_mid.min(16));
        let scale = (1.0 / (row0 as f32).sqrt()) * 0.05;
        let mut lora_a = vec![0.0f32; r * row0];
        for v in &mut lora_a {
            *v = rng.next_signed_f32() * scale;
        }
        Self {
            c_in,
            kernel,
            c_mid,
            rank: r,
            gamma: vec![1.0; c_mid],
            lora_a,
            lora_b: vec![0.0; c_mid * r],
            delta_b0: vec![0.0; c_mid],
            adam_gamma: VecAdam::new(c_mid),
            adam_a: VecAdam::new(r * row0),
            adam_b: VecAdam::new(c_mid * r),
            adam_db0: VecAdam::new(c_mid),
        }
    }

    /// Mathematically exact merge into standard `LayerWeightsF32`:
    ///   `W'[o, j] = gamma[o] * W0[o, j] + sum_r B[o, r] * A[r, j]`
    ///   `b'[o]    = gamma[o] * b0[o] + delta_b0[o]`
    fn merge_into_layer(&self, base_l0: &LayerWeightsF32) -> LayerWeightsF32 {
        let row0 = self.kernel * self.c_in;
        let mut w_merged = base_l0.weights.clone();
        let mut b_merged = base_l0.biases.clone();
        for o in 0..self.c_mid {
            let g_o = self.gamma[o];
            let w_row = &mut w_merged[o * row0..(o + 1) * row0];
            for w in w_row.iter_mut() {
                *w *= g_o;
            }
            for r_i in 0..self.rank {
                let b_or = self.lora_b[o * self.rank + r_i];
                if b_or != 0.0 {
                    let a_row = &self.lora_a[r_i * row0..(r_i + 1) * row0];
                    axpy_f32_unrolled(w_row, a_row, b_or);
                }
            }
            b_merged[o] = b_merged[o] * g_o + self.delta_b0[o];
        }
        LayerWeightsF32 {
            c_in: self.c_in,
            c_out: self.c_mid,
            kernel: self.kernel,
            weights: w_merged,
            biases: b_merged,
        }
    }

    /// Fast forward pass using precomputed frozen `z0_base = W0 @ raw_patch + b0`:
    ///   `u = A @ raw_patch`
    ///   `z = gamma * z0_base + B @ u + delta_b0`
    ///   `h = act(z)`, `y = W1 @ h + b1`
    #[allow(clippy::too_many_arguments)]
    fn forward_frame_cached(
        &self,
        raw_patch: &[f32],
        z0_base: &[f32],
        l1: &LayerWeightsF32,
        act: HeadActKind,
        u_lora: &mut [f32],
        z_out: &mut [f32],
        h_out: &mut [f32],
        y_out: &mut [f32],
    ) {
        let row0 = self.kernel * self.c_in;
        for r_i in 0..self.rank {
            let a_row = &self.lora_a[r_i * row0..(r_i + 1) * row0];
            u_lora[r_i] = dot_f32_unrolled(&raw_patch[..row0], a_row);
        }
        for o in 0..self.c_mid {
            let mut z = self.gamma[o] * z0_base[o] + self.delta_b0[o];
            let b_row = &self.lora_b[o * self.rank..(o + 1) * self.rank];
            for r_i in 0..self.rank {
                z += b_row[r_i] * u_lora[r_i];
            }
            z_out[o] = z;
            h_out[o] = apply_head_act(z, act);
        }
        let c_out = l1.c_out;
        for m in 0..c_out {
            let w_row = &l1.weights[m * self.c_mid..(m + 1) * self.c_mid];
            y_out[m] = dot_f32_unrolled(h_out, w_row) + l1.biases[m];
        }
    }

    /// Exact backward pass accumulating gradients for `(gamma, lora_a, lora_b, delta_b0, l1)`
    /// with ZERO `W0^T @ dz` matmul (20x faster than full `head_*_0` backprop!).
    #[allow(clippy::too_many_arguments)]
    fn backward_frame_cached(
        &self,
        raw_patch: &[f32],
        z0_base: &[f32],
        u_lora: &[f32],
        l1: &LayerWeightsF32,
        act: HeadActKind,
        z_mid: &[f32],
        h_mid: &[f32],
        dy: &[f32],
        g_gamma: &mut [f32],
        g_a: &mut [f32],
        g_b: &mut [f32],
        g_db0: &mut [f32],
        g1: &mut LayerGrads,
        dh_scratch: &mut [f32],
        du_scratch: &mut [f32],
    ) {
        let row0 = self.kernel * self.c_in;
        let c_out = l1.c_out;
        dh_scratch.fill(0.0);
        for m in 0..c_out {
            let dym = dy[m];
            if dym == 0.0 {
                continue;
            }
            g1.db[m] += dym;
            let dw1_row = &mut g1.dw[m * self.c_mid..(m + 1) * self.c_mid];
            axpy_f32_unrolled(dw1_row, h_mid, dym);
            let w1_row = &l1.weights[m * self.c_mid..(m + 1) * self.c_mid];
            axpy_f32_unrolled(dh_scratch, w1_row, dym);
        }

        du_scratch.fill(0.0);
        for o in 0..self.c_mid {
            let act_d = apply_head_act_deriv(z_mid[o], act);
            if act_d == 0.0 {
                continue;
            }
            let dzo = dh_scratch[o] * act_d;
            if dzo == 0.0 {
                continue;
            }
            g_gamma[o] += dzo * z0_base[o];
            g_db0[o] += dzo;
            let b_row = &self.lora_b[o * self.rank..(o + 1) * self.rank];
            let gb_row = &mut g_b[o * self.rank..(o + 1) * self.rank];
            for r_i in 0..self.rank {
                gb_row[r_i] += dzo * u_lora[r_i];
                du_scratch[r_i] += dzo * b_row[r_i];
            }
        }

        for r_i in 0..self.rank {
            let dur = du_scratch[r_i];
            if dur != 0.0 {
                let ga_row = &mut g_a[r_i * row0..(r_i + 1) * row0];
                axpy_f32_unrolled(ga_row, &raw_patch[..row0], dur);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn step_adam(
        &mut self,
        g_gamma: &mut [f32],
        g_a: &mut [f32],
        g_b: &mut [f32],
        g_db0: &mut [f32],
        g1: &mut LayerGrads,
        max_norm: f32,
        lr: f32,
        wd: f32,
    ) -> bool {
        let all_ok = g_gamma.iter().all(|v| v.is_finite())
            && g_a.iter().all(|v| v.is_finite())
            && g_b.iter().all(|v| v.is_finite())
            && g_db0.iter().all(|v| v.is_finite())
            && g1.all_finite();
        if !all_ok {
            return false;
        }
        let sq: f64 = g_gamma.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>()
            + g_a.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>()
            + g_b.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>()
            + g_db0.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>()
            + g1.sq_norm();
        if !sq.is_finite() {
            return false;
        }
        let norm = sq.sqrt() as f32;
        if norm > max_norm && norm > 0.0 {
            let s = max_norm / norm;
            for v in g_gamma.iter_mut() { *v *= s; }
            for v in g_a.iter_mut() { *v *= s; }
            for v in g_b.iter_mut() { *v *= s; }
            for v in g_db0.iter_mut() { *v *= s; }
            g1.scale(s);
        }
        self.adam_gamma.apply(&mut self.gamma, 1.0, g_gamma, lr * 0.8, wd);
        self.adam_a.apply(&mut self.lora_a, 0.0, g_a, lr * 1.2, wd * 0.5);
        self.adam_b.apply(&mut self.lora_b, 0.0, g_b, lr * 1.2, wd * 0.5);
        self.adam_db0.apply(&mut self.delta_b0, 0.0, g_db0, lr * 0.8, wd * 0.2);
        true
    }
}

// =========================================================================
// Validation Metrics (Boundary F1@20ms & Frame VAD F1)
// =========================================================================

/// Peak-pick predicted boundary timestamps from a probability curve on a uniform grid
/// with step `hop_sec` and frame-0 center `origin_center_sec`, applying NMS separation `min_gap_sec`.
fn pick_boundary_peaks(
    probs: &[f32],
    valid: &[bool],
    origin_center_sec: f64,
    hop_sec: f64,
    threshold: f32,
    min_gap_sec: f64,
) -> Vec<f64> {
    let n = probs.len();
    if n == 0 {
        return Vec::new();
    }
    let mut cands: Vec<(f64, f32)> = Vec::new();
    for i in 0..n {
        if !valid[i] {
            continue;
        }
        let y = probs[i];
        if y < threshold {
            continue;
        }
        let prev = if i > 0 { probs[i - 1] } else { 0.0 };
        let next = if i + 1 < n { probs[i + 1] } else { 0.0 };
        if y < prev || y < next || (i > 0 && i + 1 < n && y == prev && y == next) {
            continue;
        }
        let delta = if i > 0 && i + 1 < n {
            let denom = (prev as f64) - 2.0 * (y as f64) + (next as f64);
            if denom < -1e-7 {
                (0.5 * ((prev as f64) - (next as f64)) / denom).clamp(-0.5, 0.5)
            } else {
                0.0
            }
        } else {
            0.0
        };
        let t = origin_center_sec + ((i as f64) + delta) * hop_sec;
        cands.push((t, y));
    }

    // Greedy NMS strongest-first
    cands.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.total_cmp(&b.0)));
    let mut kept: Vec<f64> = Vec::with_capacity(cands.len());
    for (t, _) in cands {
        if kept.iter().all(|&kt| (kt - t).abs() >= min_gap_sec) {
            kept.push(t);
        }
    }
    kept.sort_by(|a, b| a.total_cmp(b));
    kept
}

/// Greedy closest-pair 1-to-1 matching within `tol_sec` (default 20 ms = 0.020 s).
/// Returns `(matched, pred_count, gt_count)`.
fn match_boundaries_within_tol(preds: &[f64], gts: &[f64], tol_sec: f64) -> (usize, usize, usize) {
    if preds.is_empty() || gts.is_empty() {
        return (0, preds.len(), gts.len());
    }
    let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
    for (pi, &pt) in preds.iter().enumerate() {
        for (gi, &gt) in gts.iter().enumerate() {
            let d = (pt - gt).abs();
            if d <= tol_sec {
                pairs.push((d, pi, gi));
            }
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut used_p = vec![false; preds.len()];
    let mut used_g = vec![false; gts.len()];
    let mut matched = 0usize;
    for (_, pi, gi) in pairs {
        if !used_p[pi] && !used_g[gi] {
            used_p[pi] = true;
            used_g[gi] = true;
            matched += 1;
        }
    }
    (matched, preds.len(), gts.len())
}

fn f1_percent(tp: usize, pred: usize, gt: usize) -> f64 {
    if gt == 0 && pred == 0 {
        return 100.0;
    }
    if tp == 0 {
        return 0.0;
    }
    let p = (tp as f64) / (pred as f64);
    let r = (tp as f64) / (gt as f64);
    (2.0 * p * r / (p + r)) * 100.0
}

/// Standard Räsänen et al. (2009) R-value (%) combining Recall and Over-Segmentation (`OS = pred/gt - 1`).
/// Penalizes over-segmentation strongly so validation checkpointing never rewards +35% OS inflation.
fn r_value_percent(tp: usize, pred: usize, gt: usize) -> f64 {
    if gt == 0 {
        return if pred == 0 { 100.0 } else { 0.0 };
    }
    let r = (tp as f64) / (gt as f64);
    let os = (pred as f64) / (gt as f64) - 1.0;
    let r1 = ((1.0 - r).powi(2) + os.powi(2)).sqrt();
    let r2 = (-os + r - 1.0) / std::f64::consts::SQRT_2;
    let rv = 1.0 - (r1.abs() + r2.abs()) * 0.5;
    (rv * 100.0).clamp(0.0, 100.0)
}

// =========================================================================
// Chunked Extraction & Session Memory Budget Helpers
// =========================================================================

/// Chunk length for trunk/BiGRU feature extraction (30.0 s at 100 Hz; even for 50 Hz BiGRU parity).
const CHUNK_FRAMES: usize = 3_000;
/// Left/right overlap context per chunk (1.5 s at 100 Hz; even for 50 Hz BiGRU parity).
const OVERLAP_FRAMES: usize = 150;
/// Hard total-frame budget per fine-tuning session (20 min @ 100 Hz -> ~72 MB Seg / ~33 MB VAD),
/// keeping WASM32 linear memory well under ~150 MB even on 30-60 min recordings.
const MAX_SESSION_FRAMES: usize = 120_000;
/// Even block granularity (5.0 s @ 100 Hz) when compacting previously cached samples.
const COMPACT_BLOCK_FRAMES: usize = 500;
/// Frozen teacher silence confidence threshold for VAD pseudo-negative mining when `blank_is_silence == false`.
const VAD_PSEUDO_NEG_TEACHER_TH: f32 = 0.12;

/// Predicts the exact 100 Hz frame count that `extract_features_v2(pcm, sample_rate, ...)` produces
/// without allocating resampled buffers.
fn expected_features_v2_frames(pcm_len: usize, sample_rate: u32) -> usize {
    if pcm_len == 0 || sample_rate == 0 {
        return 0;
    }
    let n16 = if sample_rate == 16_000 {
        pcm_len
    } else {
        ((pcm_len as f64) * 16_000.0 / (sample_rate as f64))
            .round()
            .max(1.0) as usize
    };
    ((n16 + 80) / 160).max(1)
}

/// Partition `[0, total_frames)` into contiguous even-aligned blocks and, when `total_frames > frame_cap`,
/// deterministically subsample blocks (prioritizing annotated blocks) so total kept frames `<= frame_cap`.
///
/// Every returned `(f_lo, f_hi)` satisfies `f_lo % 2 == 0` and every non-last block has even length,
/// guaranteeing exact 50 Hz BiGRU phase alignment across concatenated chunks.
fn select_chunk_ranges<F>(
    total_frames: usize,
    frame_cap: usize,
    preferred_block_frames: usize,
    block_has_annotation: F,
) -> Vec<(usize, usize)>
where
    F: Fn(usize, usize) -> bool,
{
    if total_frames == 0 || frame_cap == 0 {
        return Vec::new();
    }

    let eff_cap = frame_cap.min(total_frames);
    let step = if total_frames <= frame_cap {
        preferred_block_frames.max(2) & !1
    } else if eff_cap >= preferred_block_frames {
        preferred_block_frames.max(2) & !1
    } else {
        // Use a smaller even block so multiple strided segments fit within `eff_cap`
        let half = (eff_cap / 2).max(2);
        let chosen_step = if eff_cap >= COMPACT_BLOCK_FRAMES * 2 {
            half.min(preferred_block_frames).max(COMPACT_BLOCK_FRAMES)
        } else {
            eff_cap.max(2)
        };
        (chosen_step.min(eff_cap.max(2)) & !1).max(2)
    };

    let mut blocks: Vec<(usize, usize)> = Vec::new();
    let mut f = 0usize;
    while f < total_frames {
        let hi = (f + step).min(total_frames);
        blocks.push((f, hi));
        f = hi;
    }

    if total_frames <= frame_cap {
        return blocks;
    }

    let max_blocks = (eff_cap / step).max(1).min(blocks.len());
    if max_blocks >= blocks.len() {
        return blocks;
    }

    let mut ann_indices = Vec::new();
    let mut bg_indices = Vec::new();
    for (idx, &(lo, hi)) in blocks.iter().enumerate() {
        if block_has_annotation(lo, hi) {
            ann_indices.push(idx);
        } else {
            bg_indices.push(idx);
        }
    }

    let mut chosen: Vec<usize> = Vec::with_capacity(max_blocks);
    if ann_indices.is_empty() {
        for i in 0..max_blocks {
            chosen.push((i * blocks.len()) / max_blocks);
        }
    } else if ann_indices.len() >= max_blocks {
        for i in 0..max_blocks {
            chosen.push(ann_indices[(i * ann_indices.len()) / max_blocks]);
        }
    } else {
        chosen.extend_from_slice(&ann_indices);
        let need_bg = (max_blocks - chosen.len()).min(bg_indices.len());
        for i in 0..need_bg {
            chosen.push(bg_indices[(i * bg_indices.len()) / need_bg]);
        }
    }

    chosen.sort_unstable();
    chosen.dedup();
    chosen.into_iter().map(|i| blocks[i]).collect()
}

/// Map sorted original timestamps (sec) into the packed timeline of `ranges` `(f_lo, f_hi)` (100 Hz).
fn remap_bounds_to_ranges(bounds: &[f64], ranges: &[(usize, usize)]) -> Vec<f64> {
    let total_packed: usize = ranges.iter().map(|&(lo, hi)| hi - lo).sum();
    let total_dur = (total_packed as f64) * 0.010;
    let mut out = Vec::new();
    let mut packed_lo = 0usize;
    let last_idx = ranges.len().saturating_sub(1);
    for (idx, &(f_lo, f_hi)) in ranges.iter().enumerate() {
        let c_lo = (f_lo as f64) * 0.010;
        let c_hi = (f_hi as f64) * 0.010;
        let packed_base = (packed_lo as f64) * 0.010;
        for &b in bounds {
            if !b.is_finite() {
                continue;
            }
            let in_range = if idx == last_idx {
                b >= c_lo && b <= c_hi
            } else {
                b >= c_lo && b < c_hi
            };
            if in_range {
                let mapped = packed_base + (b - c_lo);
                if mapped > 1e-4 && mapped < total_dur - 1e-4 {
                    out.push(mapped);
                }
            }
        }
        packed_lo += f_hi - f_lo;
    }
    out.sort_by(|a, b| a.total_cmp(b));
    out.dedup_by(|a, b| (*a - *b).abs() < 1e-4);
    out
}

/// Map original speech spans `(s0, s1)` (sec) into the packed timeline of `ranges` `(f_lo, f_hi)` (100 Hz).
fn remap_spans_to_ranges(spans: &[(f64, f64)], ranges: &[(usize, usize)]) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    let mut packed_lo = 0usize;
    for &(f_lo, f_hi) in ranges {
        let c_lo = (f_lo as f64) * 0.010;
        let c_hi = (f_hi as f64) * 0.010;
        let packed_base = (packed_lo as f64) * 0.010;
        for &(s0, s1) in spans {
            if !s0.is_finite() || !s1.is_finite() || s1 <= s0 {
                continue;
            }
            let ov0 = s0.max(c_lo);
            let ov1 = s1.min(c_hi);
            if ov1 > ov0 + 1e-6 {
                out.push((packed_base + (ov0 - c_lo), packed_base + (ov1 - c_lo)));
            }
        }
        packed_lo += f_hi - f_lo;
    }
    out
}

/// Compute non-contiguous seam frame offsets in the packed timeline of `ranges`.
fn collect_noncontiguous_seams(ranges: &[(usize, usize)]) -> Vec<usize> {
    let mut seams = Vec::new();
    let mut packed_lo = 0usize;
    let mut prev_hi: Option<usize> = None;
    for &(f_lo, f_hi) in ranges {
        if let Some(ph) = prev_hi {
            if f_lo != ph {
                seams.push(packed_lo);
            }
        }
        packed_lo += f_hi - f_lo;
        prev_hi = Some(f_hi);
    }
    seams
}

// =========================================================================
// SegFinetuneSession (TGrid-Seg 2.0 / 3.0 Frozen-Trunk Direct Weight Editor & Head Trainer)
// =========================================================================

#[derive(Clone)]
enum SegBaseNet {
    V2(Arc<SegNetV2>),
    V3(Arc<SegNetV3>),
}

impl SegBaseNet {
    fn is_v3(&self) -> bool {
        matches!(self, Self::V3(_))
    }

    fn trunk_dim(&self) -> usize {
        match self {
            Self::V2(net) => net.header.hidden_dim as usize,
            Self::V3(net) => net.trunk_dim(),
        }
    }

    fn out_dim(&self) -> usize {
        match self {
            Self::V2(_) => SEG_V2_OUT_DIM,
            Self::V3(net) => net.out_dim(),
        }
    }

    fn phone_out_dim(&self) -> usize {
        match self {
            Self::V2(_) => 2,
            Self::V3(_) => 7,
        }
    }

    fn syl_out_dim(&self) -> usize {
        match self {
            Self::V2(_) => 1,
            Self::V3(_) => 2,
        }
    }

    fn head_acts(&self) -> (HeadActKind, HeadActKind, HeadActKind) {
        match self {
            Self::V2(_) => (HeadActKind::Relu6, HeadActKind::Relu6, HeadActKind::Relu6),
            Self::V3(net) => {
                let [p0, _, s0, _, m0, _] = net.head_layer_indices();
                (
                    HeadActKind::from_v3_code(net.layers[p0].act_kind),
                    HeadActKind::from_v3_code(net.layers[s0].act_kind),
                    HeadActKind::from_v3_code(net.layers[m0].act_kind),
                )
            }
        }
    }

    fn extract_heads(&self) -> Result<SegHeadWeightsF32, String> {
        match self {
            Self::V2(net) => net.extract_head_weights_f32().map_err(|e| e.to_string()),
            Self::V3(net) => {
                let h = net.extract_head_weights_f32();
                Ok(SegHeadWeightsF32 {
                    head_phone_0: h.head_phone_0,
                    head_phone_1: h.head_phone_1,
                    head_syl_0: h.head_syl_0,
                    head_syl_1: h.head_syl_1,
                    head_manner_0: h.head_phon_0,
                    head_manner_1: h.head_phon_1,
                })
            }
        }
    }

    fn forward_pcm_chunk(
        &self,
        pcm: &[f32],
        sample_rate: u32,
        profile: crate::nn::features_v2::GlobalEnergyProfile,
    ) -> Result<(usize, Vec<f32>, Vec<f32>), String> {
        match self {
            Self::V2(net) => {
                let feats = extract_features_v2(pcm, sample_rate, Some(profile));
                let t_len = feats.num_frames;
                if t_len == 0 {
                    return Ok((0, Vec::new(), Vec::new()));
                }
                let (trunk, logits) = net.forward_trunk_and_logits(&feats.data, t_len);
                Ok((t_len, trunk, logits))
            }
            Self::V3(net) => {
                let feats = extract_features_v3(pcm, sample_rate, Some(profile));
                let t_len = feats.num_frames;
                if t_len == 0 {
                    return Ok((0, Vec::new(), Vec::new()));
                }
                let (trunk, logits) = net.forward_trunk_and_raw_logits(&feats.data, t_len);
                Ok((t_len, trunk, logits))
            }
        }
    }

    fn export_updated_bytes(
        &self,
        heads: &SegHeadWeightsF32,
        model_tag: &str,
    ) -> Result<Vec<u8>, String> {
        match self {
            Self::V2(net) => net
                .try_clone_with_updated_heads_to_bytes(heads, model_tag)
                .map_err(|e| e.to_string()),
            Self::V3(net) => {
                let v3_heads = SegV3HeadWeightsF32 {
                    head_phone_0: heads.head_phone_0.clone(),
                    head_phone_1: heads.head_phone_1.clone(),
                    head_syl_0: heads.head_syl_0.clone(),
                    head_syl_1: heads.head_syl_1.clone(),
                    head_phon_0: heads.head_manner_0.clone(),
                    head_phon_1: heads.head_manner_1.clone(),
                };
                net.try_clone_with_updated_heads_and_tag_to_bytes(&v3_heads, model_tag)
            }
        }
    }

    fn roundtrip_extract_heads(&self, bytes: &[u8]) -> Result<SegHeadWeightsF32, String> {
        match self {
            Self::V2(_) => {
                let qnet = SegNetV2::from_bytes(bytes).map_err(|e| e.to_string())?;
                qnet.extract_head_weights_f32().map_err(|e| e.to_string())
            }
            Self::V3(_) => {
                let qnet = SegNetV3::from_bytes(bytes)?;
                let h = qnet.extract_head_weights_f32();
                Ok(SegHeadWeightsF32 {
                    head_phone_0: h.head_phone_0,
                    head_phone_1: h.head_phone_1,
                    head_syl_0: h.head_syl_0,
                    head_syl_1: h.head_syl_1,
                    head_manner_0: h.head_phon_0,
                    head_manner_1: h.head_phon_1,
                })
            }
        }
    }
}

struct SegCachedSample {
    num_frames: usize,
    trunk_dim: usize,
    phone_out_dim: usize,
    syl_out_dim: usize,
    trunk: Vec<f32>,                  // [T * trunk_dim]
    teacher_logits: Vec<f32>,         // [T * 3] -> [phone_0, phone_1, syl_0]
    teacher_phone_full: Vec<f32>,     // [T * phone_out_dim] (protects v3 dt/conf/burst!)
    teacher_syl_full: Vec<f32>,       // [T * syl_out_dim]   (protects v3 sbnd_dt!)
    teacher_sil_logit: Vec<f32>,      // [T] (manner[0] SIL logit)
    speech_target: Vec<f32>,          // [T] 1.0 in speech span, 0.0 outside (for optional manner SIL)
    phone_targets: Vec<f32>,          // [T * 2] soft Gaussian (sigma = 5ms)
    syl_targets: Vec<f32>,            // [T]     soft Gaussian (sigma = 10ms)
    valid_mask: Vec<bool>,            // [T]
    phone_bounds: Vec<f64>,           // interior ground-truth boundaries (sec)
    syl_bounds: Vec<f64>,             // interior ground-truth boundaries (sec)
    has_phone: bool,
    has_syl: bool,
    has_speech_spans: bool,
    speech_sec: f64,
}

impl SegCachedSample {
    /// Deterministically compact this cached sample to at most `max_frames` frames
    /// using even-aligned contiguous sub-blocks (prioritizing valid/annotated blocks),
    /// remapping boundary timestamps and masking non-contiguous seams for Conv1d(k=3/5) safety.
    fn compact_to(&mut self, max_frames: usize) {
        if self.num_frames <= max_frames || max_frames < 4 {
            return;
        }
        let ranges = select_chunk_ranges(
            self.num_frames,
            max_frames,
            COMPACT_BLOCK_FRAMES,
            |lo, hi| self.valid_mask[lo..hi].iter().any(|&v| v),
        );
        if ranges.is_empty() {
            return;
        }
        let new_frames: usize = ranges.iter().map(|&(lo, hi)| hi - lo).sum();
        if new_frames >= self.num_frames {
            return;
        }

        let td = self.trunk_dim;
        let po = self.phone_out_dim;
        let so = self.syl_out_dim;
        let mut new_trunk = Vec::with_capacity(new_frames * td);
        let mut new_teacher = Vec::with_capacity(new_frames * 3);
        let mut new_t_phone_full = Vec::with_capacity(new_frames * po);
        let mut new_t_syl_full = Vec::with_capacity(new_frames * so);
        let mut new_t_sil = Vec::with_capacity(new_frames);
        let mut new_sp_tgt = Vec::with_capacity(new_frames);
        let mut new_phone_t = Vec::with_capacity(new_frames * 2);
        let mut new_syl_t = Vec::with_capacity(new_frames);
        let mut new_valid = Vec::with_capacity(new_frames);

        for &(lo, hi) in &ranges {
            new_trunk.extend_from_slice(&self.trunk[lo * td..hi * td]);
            new_teacher.extend_from_slice(&self.teacher_logits[lo * 3..hi * 3]);
            new_t_phone_full.extend_from_slice(&self.teacher_phone_full[lo * po..hi * po]);
            new_t_syl_full.extend_from_slice(&self.teacher_syl_full[lo * so..hi * so]);
            new_t_sil.extend_from_slice(&self.teacher_sil_logit[lo..hi]);
            new_sp_tgt.extend_from_slice(&self.speech_target[lo..hi]);
            new_phone_t.extend_from_slice(&self.phone_targets[lo * 2..hi * 2]);
            new_syl_t.extend_from_slice(&self.syl_targets[lo..hi]);
            new_valid.extend_from_slice(&self.valid_mask[lo..hi]);
        }

        for seam in collect_noncontiguous_seams(&ranges) {
            for d in 1..=2 {
                if seam >= d && seam - d < new_valid.len() {
                    new_valid[seam - d] = false;
                }
            }
            for d in 0..2 {
                if seam + d < new_valid.len() {
                    new_valid[seam + d] = false;
                }
            }
        }

        let new_phone_bounds = remap_bounds_to_ranges(&self.phone_bounds, &ranges);
        let new_syl_bounds = remap_bounds_to_ranges(&self.syl_bounds, &ranges);
        let kept_sp_frames = new_sp_tgt.iter().filter(|&&v| v > 0.5).count();
        let new_speech_sec = if self.has_speech_spans {
            (kept_sp_frames as f64) * 0.010
        } else {
            self.speech_sec * ((new_frames as f64) / (self.num_frames as f64))
        };

        self.num_frames = new_frames;
        self.trunk = new_trunk;
        self.teacher_logits = new_teacher;
        self.teacher_phone_full = new_t_phone_full;
        self.teacher_syl_full = new_t_syl_full;
        self.teacher_sil_logit = new_t_sil;
        self.speech_target = new_sp_tgt;
        self.phone_targets = new_phone_t;
        self.syl_targets = new_syl_t;
        self.valid_mask = new_valid;
        self.has_phone = !new_phone_bounds.is_empty();
        self.has_syl = !new_syl_bounds.is_empty();
        self.phone_bounds = new_phone_bounds;
        self.syl_bounds = new_syl_bounds;
        self.speech_sec = new_speech_sec;
    }
}

#[derive(Debug, Clone, Copy)]
struct SegValSlice {
    sample_idx: usize,
    frame_lo: usize,
    frame_hi: usize,
}

pub struct SegFinetuneSession {
    base_net: SegBaseNet,
    config: SegFinetuneConfig,
    mode: SegFinetuneMode,
    train_manner: bool,
    phone_act: HeadActKind,
    syl_act: HeadActKind,
    manner_act: HeadActKind,
    samples: Vec<SegCachedSample>,

    // Prepared state
    prepared: bool,
    train_phone_active: bool,
    train_syl_active: bool,
    train_manner_active: bool,
    train_phone_indices: Vec<(usize, usize)>, // (sample_idx, t)
    train_syl_indices: Vec<(usize, usize)>,   // (sample_idx, t)
    val_slices: Vec<SegValSlice>,
    train_frames_count: usize,
    val_frames_count: usize,

    // Weights & optimizer state
    init_heads: SegHeadWeightsF32,
    cur_heads: SegHeadWeightsF32,
    best_heads: SegHeadWeightsF32,
    adam_p0: AdamState,
    adam_p1: AdamState,
    adam_s0: AdamState,
    adam_s1: AdamState,
    adam_m1: AdamState,

    // Tier-2 FiLM + LoRA adapters & precomputed frozen base pre-activations z0 = W0 @ x + b0
    phone_adapter: Option<FilmLoraAdapter>,
    syl_adapter: Option<FilmLoraAdapter>,
    cached_train_phone_z0: Vec<f32>,
    cached_train_syl_z0: Vec<f32>,

    // Schedule & tracking
    total_epochs: usize,
    base_lr: f32,
    l2_anchor: f32,
    current_epoch: usize,
    before_score: f64,
    best_val_score: f64,
    best_val_loss: f64,
    rng: DetRng,
}

impl SegFinetuneSession {
    fn from_base_net(
        base_net: SegBaseNet,
        config: SegFinetuneConfig,
        mode: SegFinetuneMode,
        train_manner: bool,
    ) -> Result<Self, String> {
        let init_heads = base_net.extract_heads()?;
        let (phone_act, syl_act, manner_act) = base_net.head_acts();
        let (mut total_epochs, base_lr, l2_anchor) = config.intensity.hyperparams();
        match mode {
            SegFinetuneMode::FastIrls => {
                total_epochs = 1;
            }
            SegFinetuneMode::FilmLora => {
                total_epochs = match config.intensity {
                    FinetuneIntensity::Conservative => 8,
                    FinetuneIntensity::Balanced => 12,
                    FinetuneIntensity::Thorough => 18,
                };
            }
            SegFinetuneMode::FullHead => {}
        }

        let adam_p0 = AdamState::new(&init_heads.head_phone_0);
        let adam_p1 = AdamState::new(&init_heads.head_phone_1);
        let adam_s0 = AdamState::new(&init_heads.head_syl_0);
        let adam_s1 = AdamState::new(&init_heads.head_syl_1);
        let adam_m1 = AdamState::new(&init_heads.head_manner_1);

        Ok(Self {
            base_net,
            config,
            mode,
            train_manner,
            phone_act,
            syl_act,
            manner_act,
            samples: Vec::new(),
            prepared: false,
            train_phone_active: false,
            train_syl_active: false,
            train_manner_active: false,
            train_phone_indices: Vec::new(),
            train_syl_indices: Vec::new(),
            val_slices: Vec::new(),
            train_frames_count: 0,
            val_frames_count: 0,
            cur_heads: init_heads.clone(),
            best_heads: init_heads.clone(),
            init_heads,
            adam_p0,
            adam_p1,
            adam_s0,
            adam_s1,
            adam_m1,
            phone_adapter: None,
            syl_adapter: None,
            cached_train_phone_z0: Vec::new(),
            cached_train_syl_z0: Vec::new(),
            total_epochs,
            base_lr,
            l2_anchor,
            current_epoch: 0,
            before_score: 0.0,
            best_val_score: 0.0,
            best_val_loss: f64::INFINITY,
            rng: DetRng::new(0x5E62_F1AE_2026_1130),
        })
    }

    pub fn new(base_net: Arc<SegNetV2>, config: SegFinetuneConfig) -> Result<Self, String> {
        Self::from_base_net(
            SegBaseNet::V2(base_net),
            config,
            SegFinetuneMode::FilmLora,
            false,
        )
    }

    pub fn new_v3(base_net: Arc<SegNetV3>, config: SegFinetuneConfig) -> Result<Self, String> {
        Self::from_base_net(
            SegBaseNet::V3(base_net),
            config,
            SegFinetuneMode::FilmLora,
            false,
        )
    }

    pub fn new_active_model(
        model: ActiveSegModel,
        config: SegFinetuneConfig,
    ) -> Result<Self, String> {
        let base = match model {
            ActiveSegModel::V2(net) => SegBaseNet::V2(net),
            ActiveSegModel::V3(net) => SegBaseNet::V3(net),
        };
        Self::from_base_net(base, config, SegFinetuneMode::FilmLora, false)
    }

    pub fn from_builtin(config: SegFinetuneConfig) -> Result<Self, String> {
        Self::new(crate::nn::try_builtin_seg2_arc()?.clone(), config)
    }

    pub fn from_active(config: SegFinetuneConfig) -> Result<Self, String> {
        let model = crate::nn::try_active_seg_model()?;
        Self::new_active_model(model, config)
    }

    pub fn from_options(opts: SegFinetuneOptions) -> Result<Self, String> {
        let base = match opts.base_mode {
            FinetuneBaseMode::Active => match crate::nn::try_active_seg_model()? {
                ActiveSegModel::V2(net) => SegBaseNet::V2(net),
                ActiveSegModel::V3(net) => SegBaseNet::V3(net),
            },
            FinetuneBaseMode::Builtin => {
                if let Ok(v3) = crate::nn::try_active_seg3_net() {
                    // Use built-in v3 when active_seg is not set and builtin v3 is loaded
                    if crate::nn::active_models_info().seg_id == "builtin" {
                        SegBaseNet::V3(v3)
                    } else {
                        SegBaseNet::V2(crate::nn::try_builtin_seg2_arc()?.clone())
                    }
                } else {
                    SegBaseNet::V2(crate::nn::try_builtin_seg2_arc()?.clone())
                }
            }
        };
        Self::from_base_net(base, opts.config, opts.mode, opts.train_manner)
    }

    pub fn with_mode(mut self, mode: SegFinetuneMode) -> Self {
        self.mode = mode;
        self.total_epochs = match mode {
            SegFinetuneMode::FastIrls => 1,
            SegFinetuneMode::FilmLora => match self.config.intensity {
                FinetuneIntensity::Conservative => 8,
                FinetuneIntensity::Balanced => 12,
                FinetuneIntensity::Thorough => 18,
            },
            SegFinetuneMode::FullHead => self.config.intensity.hyperparams().0,
        };
        self
    }

    pub fn with_train_manner(mut self, enabled: bool) -> Self {
        self.train_manner = enabled;
        self
    }

    pub fn is_v3(&self) -> bool {
        self.base_net.is_v3()
    }

    pub fn mode(&self) -> SegFinetuneMode {
        self.mode
    }

    pub fn sample_count(&self) -> usize {
        self.samples.len()
    }

    pub fn is_prepared(&self) -> bool {
        self.prepared
    }

    pub fn current_epoch(&self) -> usize {
        self.current_epoch
    }

    pub fn total_epochs(&self) -> usize {
        self.total_epochs
    }

    /// Extract canonical 48-dim `features_v2`, run the frozen `SegNetV2` trunk ONCE in
    /// 30-second overlapping chunks (`1.5 s` context on each side), enforce the session frame
    /// budget (`MAX_SESSION_FRAMES`) to prevent WASM32 OOM on long recordings, and cache
    /// compact trunk representations, teacher logits, soft Gaussian boundary targets, and masks.
    pub fn add_sample(
        &mut self,
        pcm: &[f32],
        sample_rate: u32,
        phone_bounds_sec: &[f64],
        syl_bounds_sec: &[f64],
        speech_spans_sec: &[(f64, f64)],
    ) -> Result<SampleStats, String> {
        if self.prepared {
            return Err("cannot add samples after prepare() has been called".to_string());
        }
        if pcm.is_empty() || sample_rate < 4000 {
            return Err("invalid audio sample: empty PCM or sample_rate < 4000".to_string());
        }

        let total_frames = expected_features_v2_frames(pcm.len(), sample_rate);
        if total_frames < 5 {
            return Err("audio sample too short (< 50 ms)".to_string());
        }
        let raw_duration = (total_frames as f64) * 0.010;
        let profile = prescan_global_energy_profile(pcm, sample_rate);

        // Enforce per-session memory cap before allocating trunk activations
        let next_n = self.samples.len() + 1;
        let existing_frames: usize = self.samples.iter().map(|s| s.num_frames).sum();
        let incoming_cap = if existing_frames + total_frames <= MAX_SESSION_FRAMES {
            total_frames
        } else {
            let per_sample_cap = (MAX_SESSION_FRAMES / next_n).max(16) & !1;
            for s in &mut self.samples {
                if s.num_frames > per_sample_cap {
                    s.compact_to(per_sample_cap);
                }
            }
            let after_compact: usize = self.samples.iter().map(|s| s.num_frames).sum();
            MAX_SESSION_FRAMES.saturating_sub(after_compact).max(16)
        };

        let trunk_dim = self.base_net.trunk_dim();
        let out_dim = self.base_net.out_dim();
        let phone_out_dim = self.base_net.phone_out_dim();
        let syl_out_dim = self.base_net.syl_out_dim();
        let is_v3 = self.base_net.is_v3();
        let syl_col = if is_v3 { 7usize } else { 2usize };
        let sil_col = if is_v3 { 9usize } else { 3usize };

        let (
            t_len,
            trunk,
            teacher_logits,
            teacher_phone_full,
            teacher_syl_full,
            teacher_sil_logit,
            phone_bounds,
            syl_bounds,
            effective_spans,
            seams,
        ) = if total_frames <= CHUNK_FRAMES && total_frames <= incoming_cap {
            // Short recording within budget: exact single-pass extraction
            let (t_len, trunk, full_logits) =
                self.base_net.forward_pcm_chunk(pcm, sample_rate, profile)?;
            if t_len < 5 {
                return Err("audio sample too short (< 50 ms)".to_string());
            }
            let duration = (t_len as f64) * 0.010;
            let req_trunk = t_len
                .checked_mul(trunk_dim)
                .ok_or_else(|| "SegNet trunk buffer length overflow".to_string())?;
            let req_logits = t_len
                .checked_mul(out_dim)
                .ok_or_else(|| "SegNet logits buffer length overflow".to_string())?;
            if trunk.len() < req_trunk || full_logits.len() < req_logits {
                return Err("SegNet forward_trunk_and_logits returned truncated/empty output".to_string());
            }

            let mut teacher_logits = Vec::with_capacity(t_len * 3);
            let mut teacher_phone_full = Vec::with_capacity(t_len * phone_out_dim);
            let mut teacher_syl_full = Vec::with_capacity(t_len * syl_out_dim);
            let mut teacher_sil_logit = Vec::with_capacity(t_len);
            for t in 0..t_len {
                let row = &full_logits[t * out_dim..(t + 1) * out_dim];
                teacher_logits.push(row[0]);
                teacher_logits.push(row[1]);
                teacher_logits.push(row[syl_col]);
                teacher_phone_full.extend_from_slice(&row[0..phone_out_dim]);
                teacher_syl_full.extend_from_slice(&row[syl_col..syl_col + syl_out_dim]);
                teacher_sil_logit.push(row[sil_col]);
            }

            let clean_bounds = |raw: &[f64]| -> Vec<f64> {
                let mut out: Vec<f64> = raw
                    .iter()
                    .copied()
                    .filter(|&b| b.is_finite() && b > 1e-4 && b < duration - 1e-4)
                    .collect();
                out.sort_by(|a, b| a.total_cmp(b));
                out.dedup_by(|a, b| (*a - *b).abs() < 1e-4);
                out
            };
            let pb = clean_bounds(phone_bounds_sec);
            let sb = clean_bounds(syl_bounds_sec);
            let spans: Vec<(f64, f64)> = speech_spans_sec.to_vec();
            (
                t_len,
                trunk,
                teacher_logits,
                teacher_phone_full,
                teacher_syl_full,
                teacher_sil_logit,
                pb,
                sb,
                spans,
                Vec::new(),
            )
        } else {
            // Chunked 30s extraction with 1.5s context overlap (+ deterministic strided capping if > budget)
            let ranges = select_chunk_ranges(
                total_frames,
                incoming_cap,
                CHUNK_FRAMES,
                |lo, hi| {
                    let c_lo = (lo as f64) * 0.010;
                    let c_hi = (hi as f64) * 0.010;
                    phone_bounds_sec
                        .iter()
                        .chain(syl_bounds_sec.iter())
                        .any(|&b| b.is_finite() && b >= c_lo && b < c_hi)
                        || speech_spans_sec
                            .iter()
                            .any(|&(s0, s1)| s0.is_finite() && s1.is_finite() && s1 > c_lo && s0 < c_hi)
                },
            );
            let packed_frames: usize = ranges.iter().map(|&(lo, hi)| hi - lo).sum();
            if packed_frames < 5 {
                return Err("audio sample too short (< 50 ms)".to_string());
            }

            let fs = sample_rate as f64;
            let mut trunk = Vec::with_capacity(packed_frames * trunk_dim);
            let mut teacher_logits = Vec::with_capacity(packed_frames * 3);
            let mut teacher_phone_full = Vec::with_capacity(packed_frames * phone_out_dim);
            let mut teacher_syl_full = Vec::with_capacity(packed_frames * syl_out_dim);
            let mut teacher_sil_logit = Vec::with_capacity(packed_frames);

            for &(f_lo, f_hi) in &ranges {
                let pad_f_lo = f_lo.saturating_sub(OVERLAP_FRAMES);
                let pad_f_hi = (f_hi + OVERLAP_FRAMES).min(total_frames);
                let s_lo = (((pad_f_lo as f64) * 0.010 * fs).round() as usize).min(pcm.len());
                let s_hi = if pad_f_hi >= total_frames {
                    pcm.len()
                } else {
                    (((pad_f_hi as f64) * 0.010 * fs).round() as usize).min(pcm.len())
                };
                let need = f_hi - f_lo;
                if s_hi <= s_lo {
                    trunk.resize(trunk.len() + need * trunk_dim, 0.0);
                    teacher_logits.resize(teacher_logits.len() + need * 3, 0.0);
                    teacher_phone_full.resize(teacher_phone_full.len() + need * phone_out_dim, 0.0);
                    teacher_syl_full.resize(teacher_syl_full.len() + need * syl_out_dim, 0.0);
                    teacher_sil_logit.resize(teacher_sil_logit.len() + need, 0.0);
                    continue;
                }
                let (chunk_t, chunk_trunk, chunk_full_logits) =
                    self.base_net.forward_pcm_chunk(&pcm[s_lo..s_hi], sample_rate, profile)?;
                let req_ct = chunk_t.checked_mul(trunk_dim);
                let req_cl = chunk_t.checked_mul(out_dim);
                if chunk_t == 0
                    || req_ct.is_none_or(|r| chunk_trunk.len() < r)
                    || req_cl.is_none_or(|r| chunk_full_logits.len() < r)
                {
                    trunk.resize(trunk.len() + need * trunk_dim, 0.0);
                    teacher_logits.resize(teacher_logits.len() + need * 3, 0.0);
                    teacher_phone_full.resize(teacher_phone_full.len() + need * phone_out_dim, 0.0);
                    teacher_syl_full.resize(teacher_syl_full.len() + need * syl_out_dim, 0.0);
                    teacher_sil_logit.resize(teacher_sil_logit.len() + need, 0.0);
                    continue;
                }
                let offset = f_lo - pad_f_lo;
                let max_f = chunk_t.saturating_sub(1);
                for local_idx in 0..need {
                    let src_f = (offset + local_idx).min(max_f);
                    trunk.extend_from_slice(
                        &chunk_trunk[src_f * trunk_dim..(src_f + 1) * trunk_dim],
                    );
                    let row = &chunk_full_logits[src_f * out_dim..(src_f + 1) * out_dim];
                    teacher_logits.push(row[0]);
                    teacher_logits.push(row[1]);
                    teacher_logits.push(row[syl_col]);
                    teacher_phone_full.extend_from_slice(&row[0..phone_out_dim]);
                    teacher_syl_full.extend_from_slice(&row[syl_col..syl_col + syl_out_dim]);
                    teacher_sil_logit.push(row[sil_col]);
                }
            }

            let pb = remap_bounds_to_ranges(phone_bounds_sec, &ranges);
            let sb = remap_bounds_to_ranges(syl_bounds_sec, &ranges);
            let spans = remap_spans_to_ranges(speech_spans_sec, &ranges);
            let seams = collect_noncontiguous_seams(&ranges);
            let _ = raw_duration;
            (
                packed_frames,
                trunk,
                teacher_logits,
                teacher_phone_full,
                teacher_syl_full,
                teacher_sil_logit,
                pb,
                sb,
                spans,
                seams,
            )
        };

        let duration = (t_len as f64) * 0.010;
        debug_assert_eq!(trunk.len(), t_len * trunk_dim);
        debug_assert_eq!(teacher_logits.len(), t_len * 3);

        // Soft Gaussian targets:
        //   phone (200 Hz subframes): sigma = 0.5 frame = 5 ms = 0.005 s
        //   syl   (100 Hz frames):    sigma = 1.0 frame = 10 ms = 0.010 s
        let mut phone_targets = vec![0.0f32; t_len * 2];
        const PHONE_SIGMA: f64 = 0.005;
        let inv_2p2 = 1.0 / (2.0 * PHONE_SIGMA * PHONE_SIGMA);
        for &b in &phone_bounds {
            let center_s = ((b - 0.0025) * 200.0).round() as isize;
            let lo = (center_s - 4).max(0) as usize;
            let hi = (center_s + 4).min((t_len * 2 - 1) as isize) as usize;
            for s in lo..=hi {
                let ts = (s as f64) * 0.005 + 0.0025;
                let dt = ts - b;
                let g = (-dt * dt * inv_2p2).exp() as f32;
                if g > phone_targets[s] {
                    phone_targets[s] = g;
                }
            }
        }

        let mut syl_targets = vec![0.0f32; t_len];
        const SYL_SIGMA: f64 = 0.010;
        let inv_2s2 = 1.0 / (2.0 * SYL_SIGMA * SYL_SIGMA);
        for &b in &syl_bounds {
            let center_f = ((b - 0.005) * 100.0).round() as isize;
            let lo = (center_f - 4).max(0) as usize;
            let hi = (center_f + 4).min((t_len - 1) as isize) as usize;
            for t in lo..=hi {
                let tf = (t as f64) * 0.010 + 0.005;
                let dt = tf - b;
                let g = (-dt * dt * inv_2s2).exp() as f32;
                if g > syl_targets[t] {
                    syl_targets[t] = g;
                }
            }
        }

        // Speech span target & valid-frame mask respecting `blank_is_silence`
        let mut speech_target = vec![0.0f32; t_len];
        let mut speech_sec = 0.0f64;
        let mut has_speech_spans = false;
        for &(s0, s1) in &effective_spans {
            if s0.is_finite() && s1.is_finite() && s1 > s0 {
                let c0 = s0.clamp(0.0, duration);
                let c1 = s1.clamp(c0, duration);
                if c1 > c0 {
                    has_speech_spans = true;
                    speech_sec += c1 - c0;
                    let f0 = ((c0 * 100.0).floor() as usize).min(t_len);
                    let f1 = ((c1 * 100.0).ceil() as usize).min(t_len);
                    for slot in &mut speech_target[f0..f1] {
                        *slot = 1.0;
                    }
                }
            }
        }

        let mut valid_mask = if self.config.blank_is_silence {
            if speech_sec <= 0.0 {
                speech_sec = duration;
            }
            vec![true; t_len]
        } else {
            let mut m = vec![false; t_len];
            for &(s0, s1) in &effective_spans {
                if !s0.is_finite() || !s1.is_finite() || s1 <= s0 {
                    continue;
                }
                let f0 = ((s0 * 100.0).floor() as isize - 2).clamp(0, (t_len - 1) as isize) as usize;
                let f1 = ((s1 * 100.0).ceil() as isize + 2).clamp(0, t_len as isize) as usize;
                for slot in &mut m[f0..f1] {
                    *slot = true;
                }
            }
            // If no explicit speech spans were supplied:
            // 1) Mark ±50 ms around annotated boundaries, AND
            // 2) Mine high-confidence interior negatives (teacher p < 0.05 and > 35 ms away from
            //    every user boundary, capped at 3x positive boundary count) to prevent over-segmentation!
            if !m.iter().any(|&v| v) {
                for &b in phone_bounds.iter().chain(syl_bounds.iter()) {
                    let c = (b * 100.0).round() as isize;
                    let f0 = (c - 5).clamp(0, (t_len - 1) as isize) as usize;
                    let f1 = (c + 6).clamp(0, t_len as isize) as usize;
                    for slot in &mut m[f0..f1] {
                        *slot = true;
                    }
                }
                let pos_count = phone_bounds.len().max(syl_bounds.len()).max(1);
                let neg_cap = pos_count * 3;
                let mut neg_cands: Vec<usize> = Vec::new();
                for t in 0..t_len {
                    if m[t] {
                        continue;
                    }
                    let t_sec = (t as f64) * 0.010 + 0.005;
                    let far_from_user = phone_bounds
                        .iter()
                        .chain(syl_bounds.iter())
                        .all(|&b| (b - t_sec).abs() > 0.035);
                    if !far_from_user {
                        continue;
                    }
                    let tp0 = sigmoid_f32(teacher_logits[t * 3]);
                    let tp1 = sigmoid_f32(teacher_logits[t * 3 + 1]);
                    let ts = sigmoid_f32(teacher_logits[t * 3 + 2]);
                    if tp0.max(tp1) < 0.05 && ts < 0.05 {
                        neg_cands.push(t);
                    }
                }
                if !neg_cands.is_empty() {
                    if neg_cands.len() <= neg_cap {
                        for t in neg_cands {
                            m[t] = true;
                        }
                    } else {
                        for i in 0..neg_cap {
                            let t = neg_cands[(i * neg_cands.len()) / neg_cap];
                            m[t] = true;
                        }
                    }
                }
                if speech_sec <= 0.0 {
                    let valid_cnt = m.iter().filter(|&&v| v).count();
                    speech_sec = (valid_cnt as f64) * 0.010;
                }
            }
            m
        };

        // Mask ±2 frames around non-contiguous subsampled chunk jumps so Conv1d(k=3/5) stays pure
        for seam in seams {
            for d in 1..=2 {
                if seam >= d && seam - d < valid_mask.len() {
                    valid_mask[seam - d] = false;
                }
            }
            for d in 0..2 {
                if seam + d < valid_mask.len() {
                    valid_mask[seam + d] = false;
                }
            }
        }

        let valid_frames = valid_mask.iter().filter(|&&v| v).count();
        let phone_boundary_count = phone_bounds.len();
        let syl_boundary_count = syl_bounds.len();
        let has_phone = phone_boundary_count > 0;
        let has_syl = syl_boundary_count > 0;

        self.samples.push(SegCachedSample {
            num_frames: t_len,
            trunk_dim,
            phone_out_dim,
            syl_out_dim,
            trunk,
            teacher_logits,
            teacher_phone_full,
            teacher_syl_full,
            teacher_sil_logit,
            speech_target,
            phone_targets,
            syl_targets,
            valid_mask,
            phone_bounds,
            syl_bounds,
            has_phone,
            has_syl,
            has_speech_spans,
            speech_sec,
        });

        Ok(SampleStats {
            num_frames: t_len,
            speech_sec,
            phone_boundary_count,
            syl_boundary_count,
            valid_frames,
        })
    }

    /// Build the train/validation holdout split and compute baseline quantized `before_score`.
    pub fn prepare(&mut self) -> Result<PrepareSummary, String> {
        if self.samples.is_empty() {
            return Err("cannot prepare SegFinetuneSession with 0 samples".to_string());
        }

        let any_phone = self.samples.iter().any(|s| s.has_phone);
        let any_syl = self.samples.iter().any(|s| s.has_syl);
        self.train_phone_active = self.config.train_phone && any_phone;
        self.train_syl_active = self.config.train_syl && any_syl;

        if !self.train_phone_active && !self.train_syl_active {
            return Err(
                "no annotated phone or syllable boundaries found for the enabled head(s)"
                    .to_string(),
            );
        }

        self.train_phone_indices.clear();
        self.train_syl_indices.clear();
        self.val_slices.clear();

        let n_samples = self.samples.len();
        let mut train_frames_set_count = 0usize;
        let mut val_frames_count = 0usize;
        let mut train_sample_flags = vec![false; n_samples];
        let mut val_sample_flags = vec![false; n_samples];

        let sample_ann_count = |s: &SegCachedSample| -> usize {
            let p = if self.train_phone_active {
                s.phone_bounds.len()
            } else {
                0
            };
            let sy = if self.train_syl_active {
                s.syl_bounds.len()
            } else {
                0
            };
            p + sy
        };
        let mut annotated_candidates: Vec<usize> = (0..n_samples)
            .filter(|&i| {
                let s = &self.samples[i];
                sample_ann_count(s) > 0 && s.valid_mask.iter().any(|&v| v)
            })
            .collect();

        let mut used_sample_level_split = false;
        if n_samples >= 3 && annotated_candidates.len() >= 2 {
            // Stratified sample-level holdout (~20%, at least 1 annotated sample).
            // Never hold out an empty/unannotated tail file, and strictly preserve at least 1
            // annotated sample per active head in the training split (even when a head only has
            // 1 annotated file total!).
            let n_val = (((n_samples as f64) * 0.20).round() as usize)
                .clamp(1, annotated_candidates.len() - 1);
            let total_phone_samples = self
                .samples
                .iter()
                .filter(|s| s.has_phone && s.valid_mask.iter().any(|&v| v))
                .count();
            let total_syl_samples = self
                .samples
                .iter()
                .filter(|s| s.has_syl && s.valid_mask.iter().any(|&v| v))
                .count();

            annotated_candidates.sort_by_key(|&i| {
                let s = &self.samples[i];
                let covers_all = (!self.train_phone_active || s.has_phone)
                    && (!self.train_syl_active || s.has_syl);
                (covers_all as u8, sample_ann_count(s), i)
            });

            let mut is_val = vec![false; n_samples];
            let mut picked_val = 0usize;
            let mut rem_phone = total_phone_samples;
            let mut rem_syl = total_syl_samples;

            let try_pick = |cand: usize,
                                is_val: &mut [bool],
                                picked_val: &mut usize,
                                rem_phone: &mut usize,
                                rem_syl: &mut usize| {
                if is_val[cand] {
                    return;
                }
                let s = &self.samples[cand];
                if self.train_phone_active && s.has_phone && total_phone_samples >= 1 && *rem_phone <= 1
                {
                    return;
                }
                if self.train_syl_active && s.has_syl && total_syl_samples >= 1 && *rem_syl <= 1 {
                    return;
                }
                is_val[cand] = true;
                *picked_val += 1;
                if s.has_phone {
                    *rem_phone = rem_phone.saturating_sub(1);
                }
                if s.has_syl {
                    *rem_syl = rem_syl.saturating_sub(1);
                }
            };

            // Pick stratified quantiles across annotated candidates (preferring full-coverage samples)
            for k in 0..n_val {
                let pos = ((k * 2 + 1) * annotated_candidates.len()) / (2 * n_val);
                let cand = annotated_candidates[pos.min(annotated_candidates.len() - 1)];
                try_pick(cand, &mut is_val, &mut picked_val, &mut rem_phone, &mut rem_syl);
            }
            if picked_val < n_val {
                for &cand in annotated_candidates.iter().rev() {
                    if picked_val >= n_val {
                        break;
                    }
                    try_pick(cand, &mut is_val, &mut picked_val, &mut rem_phone, &mut rem_syl);
                }
            }

            if picked_val > 0 {
                used_sample_level_split = true;
                for (idx, s) in self.samples.iter().enumerate() {
                    if !is_val[idx] {
                        let mut sample_added_train = false;
                        for t in 0..s.num_frames {
                            if s.valid_mask[t] {
                                train_frames_set_count += 1;
                                if self.train_phone_active && s.has_phone {
                                    self.train_phone_indices.push((idx, t));
                                    sample_added_train = true;
                                }
                                if self.train_syl_active && s.has_syl {
                                    self.train_syl_indices.push((idx, t));
                                    sample_added_train = true;
                                }
                            }
                        }
                        if sample_added_train {
                            train_sample_flags[idx] = true;
                        }
                    } else {
                        let sample_val_frames = s.valid_mask.iter().filter(|&&v| v).count();
                        self.val_slices.push(SegValSlice {
                            sample_idx: idx,
                            frame_lo: 0,
                            frame_hi: s.num_frames,
                        });
                        val_frames_count += sample_val_frames;
                        if sample_val_frames > 0 {
                            val_sample_flags[idx] = true;
                        }
                    }
                }
            }
        }

        let count_valid_bounds = |s: &SegCachedSample, bounds: &[f64], lo: usize, hi: usize| -> usize {
            let t_lo = (lo as f64) * 0.010;
            let t_hi = (hi as f64) * 0.010;
            bounds
                .iter()
                .filter(|&&b| {
                    if b < t_lo || b > t_hi {
                        return false;
                    }
                    let f = ((b * 100.0).floor() as usize).min(s.num_frames.saturating_sub(1));
                    s.valid_mask.get(f).copied().unwrap_or(false)
                })
                .count()
        };

        // Pick an intra-sample `(train_lo..train_hi, val_lo..val_hi)` split with guard gap that
        // strictly preserves >= 1 positive boundary in train for each active head present on `s`,
        // while preferring splits where `val` also contains >= 1 ground-truth boundary.
        let pick_seg_frame_split = |s: &SegCachedSample,
                                    first_v: usize,
                                    last_v: usize,
                                    req_val_phone: bool,
                                    req_val_syl: bool|
         -> Option<((usize, usize), (usize, usize))> {
            let span = last_v.saturating_sub(first_v) + 1;
            if span < 12 {
                return None;
            }
            let val_len = (((span as f64) * 0.20).round().max(10.0) as usize)
                .min(span / 3)
                .max(4);
            let guard = (span / 8).min(200).min(span.saturating_sub(val_len + 4));
            let small_val = (span / 5).clamp(4, val_len);
            let small_guard = (guard / 2).max(2).min(span.saturating_sub(small_val + 4));

            let tail_val_hi = (last_v + 1).min(s.num_frames);
            let tail_val_lo = tail_val_hi.saturating_sub(val_len);
            let tail_train_hi = tail_val_lo.saturating_sub(guard);

            let head_val_lo = first_v;
            let head_val_hi = (first_v + val_len).min(s.num_frames);
            let head_train_lo = (head_val_hi + guard).min(s.num_frames);

            let compact_val_lo = tail_val_hi.saturating_sub(small_val);
            let compact_train_hi = compact_val_lo.saturating_sub(small_guard);

            let candidates = [
                ((0usize, tail_train_hi), (tail_val_lo, tail_val_hi)),
                ((head_train_lo, s.num_frames), (head_val_lo, head_val_hi)),
                ((0usize, compact_train_hi), (compact_val_lo, tail_val_hi)),
            ];

            let mut best: Option<(((usize, usize), (usize, usize)), usize)> = None;
            for &(tr, vl) in &candidates {
                if tr.1 <= tr.0 || vl.1 <= vl.0 {
                    continue;
                }
                if !s.valid_mask[tr.0..tr.1].iter().any(|&v| v)
                    || !s.valid_mask[vl.0..vl.1].iter().any(|&v| v)
                {
                    continue;
                }
                let tr_phone_ok = !self.train_phone_active
                    || !s.has_phone
                    || count_valid_bounds(s, &s.phone_bounds, tr.0, tr.1) > 0;
                let tr_syl_ok = !self.train_syl_active
                    || !s.has_syl
                    || count_valid_bounds(s, &s.syl_bounds, tr.0, tr.1) > 0;
                if !tr_phone_ok || !tr_syl_ok {
                    continue;
                }
                let vp = if self.train_phone_active && s.has_phone {
                    count_valid_bounds(s, &s.phone_bounds, vl.0, vl.1)
                } else {
                    0
                };
                let vs = if self.train_syl_active && s.has_syl {
                    count_valid_bounds(s, &s.syl_bounds, vl.0, vl.1)
                } else {
                    0
                };
                if (req_val_phone && vp == 0) || (req_val_syl && vs == 0) {
                    continue;
                }
                let val_quality = ((vp > 0) as usize) * 4 + ((vs > 0) as usize) * 4 + (vp + vs).min(3);
                if best.map_or(true, |(_, bq)| val_quality > bq) {
                    best = Some(((tr, vl), val_quality));
                }
            }
            best.map(|(pair, _)| pair)
        };

        // Fix lone-head validation blindness: when >= 3 samples split at the sample level leaves
        // an active head (`phone` or `syl`) with 0 validation boundaries (e.g. only 1 sample in the
        // corpus had phone annotations, so it stayed in train), carve a guarded validation slice
        // from that training sample so every active head is genuinely validated without data leakage.
        if used_sample_level_split {
            let mut val_phone_gt: usize = self
                .val_slices
                .iter()
                .map(|sl| {
                    let s = &self.samples[sl.sample_idx];
                    if self.train_phone_active && s.has_phone {
                        count_valid_bounds(s, &s.phone_bounds, sl.frame_lo, sl.frame_hi)
                    } else {
                        0
                    }
                })
                .sum();
            let mut val_syl_gt: usize = self
                .val_slices
                .iter()
                .map(|sl| {
                    let s = &self.samples[sl.sample_idx];
                    if self.train_syl_active && s.has_syl {
                        count_valid_bounds(s, &s.syl_bounds, sl.frame_lo, sl.frame_hi)
                    } else {
                        0
                    }
                })
                .sum();

            let mut carved_sample = vec![false; n_samples];
            for head_kind in [0u8, 1u8] {
                let need_carve = if head_kind == 0 {
                    self.train_phone_active && val_phone_gt == 0
                } else {
                    self.train_syl_active && val_syl_gt == 0
                };
                if !need_carve {
                    continue;
                }
                for idx in 0..n_samples {
                    if !train_sample_flags[idx] || val_sample_flags[idx] || carved_sample[idx] {
                        continue;
                    }
                    let s = &self.samples[idx];
                    if (head_kind == 0 && !s.has_phone) || (head_kind == 1 && !s.has_syl) {
                        continue;
                    }
                    let Some(first_v) = s.valid_mask.iter().position(|&v| v) else {
                        continue;
                    };
                    let last_v = s
                        .valid_mask
                        .iter()
                        .rposition(|&v| v)
                        .unwrap_or(s.num_frames - 1);
                    let Some(((tr_lo, tr_hi), (vl_lo, vl_hi))) = pick_seg_frame_split(
                        s,
                        first_v,
                        last_v,
                        head_kind == 0,
                        head_kind == 1,
                    ) else {
                        continue;
                    };

                    // Remove non-train frames (guard + carved val slice) from train indices & frame count
                    let old_valid = s.valid_mask.iter().filter(|&&v| v).count();
                    let new_train_valid = s.valid_mask[tr_lo..tr_hi].iter().filter(|&&v| v).count();
                    train_frames_set_count = train_frames_set_count
                        .saturating_sub(old_valid.saturating_sub(new_train_valid));
                    self.train_phone_indices
                        .retain(|&(si, t)| si != idx || (t >= tr_lo && t < tr_hi));
                    self.train_syl_indices
                        .retain(|&(si, t)| si != idx || (t >= tr_lo && t < tr_hi));

                    let carved_val_valid = s.valid_mask[vl_lo..vl_hi].iter().filter(|&&v| v).count();
                    if carved_val_valid > 0 {
                        self.val_slices.push(SegValSlice {
                            sample_idx: idx,
                            frame_lo: vl_lo,
                            frame_hi: vl_hi,
                        });
                        val_frames_count += carved_val_valid;
                        val_sample_flags[idx] = true;
                        carved_sample[idx] = true;
                        if s.has_phone {
                            val_phone_gt += count_valid_bounds(s, &s.phone_bounds, vl_lo, vl_hi);
                        }
                        if s.has_syl {
                            val_syl_gt += count_valid_bounds(s, &s.syl_bounds, vl_lo, vl_hi);
                        }
                        break;
                    }
                }
            }
        }

        if !used_sample_level_split {
            // 1-2 samples (or < 2 annotated samples): frame-split each sample while guaranteeing
            // positive ground-truth boundaries remain in the training sub-range.
            for (idx, s) in self.samples.iter().enumerate() {
                let Some(first_v) = s.valid_mask.iter().position(|&v| v) else {
                    continue;
                };
                let last_v = s
                    .valid_mask
                    .iter()
                    .rposition(|&v| v)
                    .unwrap_or(s.num_frames - 1);

                let Some(((tr_lo, tr_hi), (val_lo, val_hi))) =
                    pick_seg_frame_split(s, first_v, last_v, false, false)
                else {
                    // Ultra-short or indivisible single-boundary sample: keep all valid frames in train
                    let mut sample_added_train = false;
                    for t in 0..s.num_frames {
                        if s.valid_mask[t] {
                            train_frames_set_count += 1;
                            if self.train_phone_active && s.has_phone {
                                self.train_phone_indices.push((idx, t));
                                sample_added_train = true;
                            }
                            if self.train_syl_active && s.has_syl {
                                self.train_syl_indices.push((idx, t));
                                sample_added_train = true;
                            }
                        }
                    }
                    if sample_added_train {
                        train_sample_flags[idx] = true;
                    }
                    continue;
                };

                let mut sample_added_train = false;
                for t in tr_lo..tr_hi {
                    if s.valid_mask[t] {
                        train_frames_set_count += 1;
                        if self.train_phone_active && s.has_phone {
                            self.train_phone_indices.push((idx, t));
                            sample_added_train = true;
                        }
                        if self.train_syl_active && s.has_syl {
                            self.train_syl_indices.push((idx, t));
                            sample_added_train = true;
                        }
                    }
                }
                if sample_added_train {
                    train_sample_flags[idx] = true;
                }
                self.val_slices.push(SegValSlice {
                    sample_idx: idx,
                    frame_lo: val_lo,
                    frame_hi: val_hi,
                });
                let sample_val_frames = s.valid_mask[val_lo..val_hi].iter().filter(|&&v| v).count();
                val_frames_count += sample_val_frames;
                if sample_val_frames > 0 {
                    val_sample_flags[idx] = true;
                }
            }
        }

        if self.train_phone_indices.is_empty() && self.train_syl_indices.is_empty() {
            return Err("no valid training frames remain after train/validation split".to_string());
        }

        // Disable an individual head if its train index list ended up empty after split
        if self.train_phone_indices.is_empty() {
            self.train_phone_active = false;
        }
        if self.train_syl_indices.is_empty() {
            self.train_syl_active = false;
        }

        let train_samples = train_sample_flags.iter().filter(|&&v| v).count();
        // Count only dedicated validation samples so intra-sample frame splits never inflate
        // `train_samples + val_samples` above `total_samples`.
        let val_samples = (0..n_samples)
            .filter(|&i| val_sample_flags[i] && !train_sample_flags[i])
            .count();
        self.train_frames_count = train_frames_set_count;
        self.val_frames_count = val_frames_count;

        // Baseline quantized score on validation split using initial heads.
        // Never initialize `best_val_loss` to 0.0 when validation is empty!
        let (before_score, init_val_loss) =
            if self.val_slices.is_empty() || self.val_frames_count == 0 {
                (0.0, f64::INFINITY)
            } else {
                self.evaluate_heads(&self.init_heads)
            };
        let speech_sec: f64 = self.samples.iter().map(|s| s.speech_sec).sum();
        self.train_manner_active = self.train_manner
            && self
                .samples
                .iter()
                .any(|s| s.has_speech_spans && self.config.blank_is_silence);

        // Initialize Tier-2 Hidden-FiLM + Rank-4 (<45s) / Rank-8 (>=45s) LoRA adapters
        // and precompute frozen base pre-activations z0 = W0 @ x + b0 ONCE (20x faster epochs!)
        self.cached_train_phone_z0.clear();
        self.cached_train_syl_z0.clear();
        if self.mode == SegFinetuneMode::FilmLora {
            let rank = if speech_sec < 45.0 { 4 } else { 8 };
            let c_in = self.init_heads.head_phone_0.c_in;
            self.phone_adapter = if self.train_phone_active {
                let k_p = self.init_heads.head_phone_0.kernel;
                let c_mid = self.init_heads.head_phone_0.c_out;
                let row0 = k_p * c_in;
                let mut patch = vec![0.0f32; row0];
                let mut z0_buf = Vec::with_capacity(self.train_phone_indices.len() * c_mid);
                for &(s_idx, t) in &self.train_phone_indices {
                    let s = &self.samples[s_idx];
                    fill_conv_patch(&s.trunk, s.num_frames, s.trunk_dim, k_p, t, 0.0, None, &mut patch);
                    for o in 0..c_mid {
                        let w_row = &self.init_heads.head_phone_0.weights[o * row0..(o + 1) * row0];
                        z0_buf.push(dot_f32_unrolled(&patch, w_row) + self.init_heads.head_phone_0.biases[o]);
                    }
                }
                self.cached_train_phone_z0 = z0_buf;
                Some(FilmLoraAdapter::new(
                    &self.init_heads.head_phone_0,
                    rank,
                    &mut self.rng,
                ))
            } else {
                None
            };
            self.syl_adapter = if self.train_syl_active {
                let k_s = self.init_heads.head_syl_0.kernel;
                let c_mid = self.init_heads.head_syl_0.c_out;
                let row0 = k_s * c_in;
                let mut patch = vec![0.0f32; row0];
                let mut z0_buf = Vec::with_capacity(self.train_syl_indices.len() * c_mid);
                for &(s_idx, t) in &self.train_syl_indices {
                    let s = &self.samples[s_idx];
                    fill_conv_patch(&s.trunk, s.num_frames, s.trunk_dim, k_s, t, 0.0, None, &mut patch);
                    for o in 0..c_mid {
                        let w_row = &self.init_heads.head_syl_0.weights[o * row0..(o + 1) * row0];
                        z0_buf.push(dot_f32_unrolled(&patch, w_row) + self.init_heads.head_syl_0.biases[o]);
                    }
                }
                self.cached_train_syl_z0 = z0_buf;
                Some(FilmLoraAdapter::new(
                    &self.init_heads.head_syl_0,
                    rank,
                    &mut self.rng,
                ))
            } else {
                None
            };
        } else {
            self.phone_adapter = None;
            self.syl_adapter = None;
        }

        self.before_score = before_score;
        self.best_val_score = before_score;
        self.best_val_loss = init_val_loss;
        self.cur_heads = self.init_heads.clone();
        self.best_heads = self.init_heads.clone();
        self.current_epoch = 0;
        self.prepared = true;

        let boundary_count: usize = self
            .samples
            .iter()
            .map(|s| {
                let p = if self.train_phone_active {
                    s.phone_bounds.len()
                } else {
                    0
                };
                let sy = if self.train_syl_active {
                    s.syl_bounds.len()
                } else {
                    0
                };
                p + sy
            })
            .sum();

        Ok(PrepareSummary {
            total_samples: n_samples,
            train_samples,
            val_samples,
            train_frames: self.train_frames_count,
            val_frames: self.val_frames_count,
            total_epochs: self.total_epochs,
            before_score,
            speech_sec,
            boundary_count,
            train_phone_active: self.train_phone_active,
            train_syl_active: self.train_syl_active,
        })
    }

    fn evaluate_heads(&self, heads: &SegHeadWeightsF32) -> (f64, f64) {
        if self.val_slices.is_empty() {
            return (0.0, f64::INFINITY);
        }

        const TOL_SEC: f64 = 0.020;
        let is_v3 = self.base_net.is_v3();
        let peak_th: f32 = if is_v3 { 0.35 } else { 0.30 };

        let mut phone_tp = 0usize;
        let mut phone_pred = 0usize;
        let mut phone_gt = 0usize;
        let mut syl_tp = 0usize;
        let mut syl_pred = 0usize;
        let mut syl_gt = 0usize;

        let mut val_loss_sum = 0.0f64;
        let mut val_loss_cnt = 0usize;
        let mut kd_loss_sum = 0.0f64;
        let mut kd_loss_cnt = 0usize;

        let c_in = heads.head_phone_0.c_in;
        let k_p = heads.head_phone_0.kernel;
        let k_s = heads.head_syl_0.kernel;
        let max_k = k_p.max(k_s);
        let mut patch = vec![0.0f32; max_k * c_in];
        let mut z_p = vec![0.0f32; heads.head_phone_0.c_out];
        let mut h_p = vec![0.0f32; heads.head_phone_0.c_out];
        let mut y_p = vec![0.0f32; heads.head_phone_1.c_out];
        let mut z_s = vec![0.0f32; heads.head_syl_0.c_out];
        let mut h_s = vec![0.0f32; heads.head_syl_0.c_out];
        let mut y_s = vec![0.0f32; heads.head_syl_1.c_out];

        for slice in &self.val_slices {
            let s = &self.samples[slice.sample_idx];
            let lo = slice.frame_lo;
            let hi = slice.frame_hi.min(s.num_frames);
            if hi <= lo {
                continue;
            }
            let n_f = hi - lo;
            let t_lo_sec = (lo as f64) * 0.010;
            let t_hi_sec = (hi as f64) * 0.010;

            if self.train_phone_active && s.has_phone {
                let mut probs_200 = vec![0.0f32; n_f * 2];
                let mut valid_200 = vec![false; n_f * 2];
                for (local_t, t) in (lo..hi).enumerate() {
                    let v = s.valid_mask[t];
                    let need_eval = v
                        || (t > lo && s.valid_mask[t - 1])
                        || (t + 1 < hi && s.valid_mask[t + 1]);
                    if !need_eval {
                        continue;
                    }
                    fill_conv_patch(
                        &s.trunk,
                        s.num_frames,
                        s.trunk_dim,
                        k_p,
                        t,
                        0.0,
                        None,
                        &mut patch[..k_p * c_in],
                    );
                    conv_head_forward_frame(
                        &patch[..k_p * c_in],
                        &heads.head_phone_0,
                        &heads.head_phone_1,
                        self.phone_act,
                        &mut z_p,
                        &mut h_p,
                        &mut y_p,
                    );
                    let p0 = sigmoid_f32(y_p[0]);
                    let p1 = sigmoid_f32(y_p[1]);
                    probs_200[local_t * 2] = p0;
                    probs_200[local_t * 2 + 1] = p1;
                    valid_200[local_t * 2] = v;
                    valid_200[local_t * 2 + 1] = v;
                    if v {
                        let t0 = s.phone_targets[t * 2];
                        let t1 = s.phone_targets[t * 2 + 1];
                        let (l0, l1) = if is_v3 {
                            (bce_with_logits(y_p[0], t0), bce_with_logits(y_p[1], t1))
                        } else {
                            (
                                focal_bce_loss_and_grad(y_p[0], t0, 1.5, 4.0).0,
                                focal_bce_loss_and_grad(y_p[1], t1, 1.5, 4.0).0,
                            )
                        };
                        val_loss_sum += (l0 + l1) as f64;
                        val_loss_cnt += 2;

                        for sub in 0..2 {
                            let zt = s.teacher_logits[t * 3 + sub];
                            let tp_prob = sigmoid_f32(zt);
                            let l_bce = bce_with_logits(y_p[sub], tp_prob);
                            let dz = y_p[sub] - zt;
                            kd_loss_sum += (l_bce + 0.10 * dz * dz) as f64;
                            kd_loss_cnt += 1;
                        }
                    }
                }
                let preds = pick_boundary_peaks(
                    &probs_200,
                    &valid_200,
                    t_lo_sec + 0.0025,
                    0.005,
                    peak_th,
                    0.015,
                );
                let gts: Vec<f64> = s
                    .phone_bounds
                    .iter()
                    .copied()
                    .filter(|&b| {
                        if b < t_lo_sec || b > t_hi_sec {
                            return false;
                        }
                        let f = ((b * 100.0).floor() as usize).min(s.num_frames - 1);
                        s.valid_mask[f]
                    })
                    .collect();
                let (tp, pc, gc) = match_boundaries_within_tol(&preds, &gts, TOL_SEC);
                phone_tp += tp;
                phone_pred += pc;
                phone_gt += gc;
            }

            if self.train_syl_active && s.has_syl {
                let mut probs_100 = vec![0.0f32; n_f];
                let mut valid_100 = vec![false; n_f];
                for (local_t, t) in (lo..hi).enumerate() {
                    let v = s.valid_mask[t];
                    let need_eval = v
                        || (t > lo && s.valid_mask[t - 1])
                        || (t + 1 < hi && s.valid_mask[t + 1]);
                    if !need_eval {
                        continue;
                    }
                    fill_conv_patch(
                        &s.trunk,
                        s.num_frames,
                        s.trunk_dim,
                        k_s,
                        t,
                        0.0,
                        None,
                        &mut patch[..k_s * c_in],
                    );
                    conv_head_forward_frame(
                        &patch[..k_s * c_in],
                        &heads.head_syl_0,
                        &heads.head_syl_1,
                        self.syl_act,
                        &mut z_s,
                        &mut h_s,
                        &mut y_s,
                    );
                    let ps = sigmoid_f32(y_s[0]);
                    probs_100[local_t] = ps;
                    valid_100[local_t] = v;
                    if v {
                        let ts = s.syl_targets[t];
                        let ls = if is_v3 {
                            bce_with_logits(y_s[0], ts)
                        } else {
                            focal_bce_loss_and_grad(y_s[0], ts, 1.5, 6.0).0
                        };
                        val_loss_sum += ls as f64;
                        val_loss_cnt += 1;

                        let zt = s.teacher_logits[t * 3 + 2];
                        let tp_prob = sigmoid_f32(zt);
                        let l_bce = bce_with_logits(y_s[0], tp_prob);
                        let dz = y_s[0] - zt;
                        kd_loss_sum += (l_bce + 0.10 * dz * dz) as f64;
                        kd_loss_cnt += 1;
                    }
                }
                let preds = pick_boundary_peaks(
                    &probs_100,
                    &valid_100,
                    t_lo_sec + 0.005,
                    0.010,
                    peak_th,
                    0.025,
                );
                let gts: Vec<f64> = s
                    .syl_bounds
                    .iter()
                    .copied()
                    .filter(|&b| {
                        if b < t_lo_sec || b > t_hi_sec {
                            return false;
                        }
                        let f = ((b * 100.0).floor() as usize).min(s.num_frames - 1);
                        s.valid_mask[f]
                    })
                    .collect();
                let (tp, pc, gc) = match_boundaries_within_tol(&preds, &gts, TOL_SEC);
                syl_tp += tp;
                syl_pred += pc;
                syl_gt += gc;
            }
        }

        let mut mean_loss = if val_loss_cnt > 0 {
            val_loss_sum / (val_loss_cnt as f64)
        } else {
            f64::INFINITY
        };

        let mut score_sum = 0.0f64;
        let mut score_heads = 0usize;
        if self.train_phone_active && phone_gt > 0 {
            let f1 = f1_percent(phone_tp, phone_pred, phone_gt);
            let head_sc = if is_v3 {
                0.5 * f1 + 0.5 * r_value_percent(phone_tp, phone_pred, phone_gt)
            } else {
                f1
            };
            score_sum += head_sc;
            score_heads += 1;
        }
        if self.train_syl_active && syl_gt > 0 {
            let f1 = f1_percent(syl_tp, syl_pred, syl_gt);
            let head_sc = if is_v3 {
                0.5 * f1 + 0.5 * r_value_percent(syl_tp, syl_pred, syl_gt)
            } else {
                f1
            };
            score_sum += head_sc;
            score_heads += 1;
        }

        // Guard against pure-silence / 0-GT-boundary validation slices awarding 100.0 to an
        // all-zero or negative-bias collapsed model: anchor loss & score to frozen teacher KD +
        // logit calibration, penalize false-positive peaks, and penalize dead zero-weight heads.
        let score = if score_heads > 0 {
            (score_sum / (score_heads as f64)).clamp(0.0, 100.0)
        } else if val_loss_cnt > 0 {
            if kd_loss_cnt > 0 {
                let kd_mean = kd_loss_sum / (kd_loss_cnt as f64);
                mean_loss = 0.5 * mean_loss + 0.5 * kd_mean;
            }
            let w_sq_sum = |lw: &LayerWeightsF32| -> f64 {
                lw.weights.iter().map(|&w| (w as f64) * (w as f64)).sum()
            };
            let phone_collapsed = self.train_phone_active
                && (w_sq_sum(&heads.head_phone_0) < 1e-10 || w_sq_sum(&heads.head_phone_1) < 1e-10);
            let syl_collapsed = self.train_syl_active
                && (w_sq_sum(&heads.head_syl_0) < 1e-10 || w_sq_sum(&heads.head_syl_1) < 1e-10);
            let collapse_factor = if phone_collapsed || syl_collapsed {
                0.45
            } else {
                1.0
            };
            let fp_penalty = ((phone_pred + syl_pred) as f64) * 12.0;
            ((95.0 * (-mean_loss).exp() - fp_penalty).clamp(0.0, 95.0)) * collapse_factor
        } else {
            0.0
        };

        (score, mean_loss)
    }

    /// Stratified truncation preserving positive boundary frames when `order.len() > cap`.
    #[allow(dead_code)]
    fn sample_stratified_order(
        &mut self,
        indices: &[(usize, usize)],
        cap: usize,
        is_phone: bool,
    ) -> Vec<(usize, usize)> {
        if indices.len() <= cap {
            let mut order = indices.to_vec();
            self.rng.shuffle(&mut order);
            return order;
        }
        let mut pos = Vec::new();
        let mut neg = Vec::new();
        for &(si, t) in indices {
            let s = &self.samples[si];
            let is_pos = if is_phone {
                s.phone_targets[t * 2].max(s.phone_targets[t * 2 + 1]) >= 0.35
            } else {
                s.syl_targets[t] >= 0.35
            };
            if is_pos {
                pos.push((si, t));
            } else {
                neg.push((si, t));
            }
        }
        self.rng.shuffle(&mut pos);
        self.rng.shuffle(&mut neg);
        let max_pos = (cap / 2).max(1);
        if pos.len() > max_pos {
            pos.truncate(max_pos);
        }
        let rem_neg = cap.saturating_sub(pos.len());
        if neg.len() > rem_neg {
            neg.truncate(rem_neg);
        }
        let mut combined = pos;
        combined.extend_from_slice(&neg);
        self.rng.shuffle(&mut combined);
        combined
    }

    /// Fit 2-parameter affine calibration `(a, b)` on validation slices for active Bernoulli channels
    /// (`pbnd[0..2]` and `sbnd[0]`) and fold directly into `heads` ONLY when validation improves.
    fn try_affine_calibrate_heads(&self, heads: &SegHeadWeightsF32) -> SegHeadWeightsF32 {
        if self.val_slices.is_empty() {
            return heads.clone();
        }
        let (base_score, base_loss) = self.evaluate_heads(heads);
        let mut cal = heads.clone();
        let c_in = heads.head_phone_0.c_in;

        if self.train_phone_active {
            let k_p = heads.head_phone_0.kernel;
            let c_mid = heads.head_phone_0.c_out;
            let mut patch = vec![0.0f32; k_p * c_in];
            let mut z_p = vec![0.0f32; c_mid];
            let mut h_p = vec![0.0f32; c_mid];
            let mut y_p = vec![0.0f32; heads.head_phone_1.c_out];
            let mut z0 = Vec::new();
            let mut t0 = Vec::new();
            let mut z1 = Vec::new();
            let mut t1 = Vec::new();
            for sl in &self.val_slices {
                let s = &self.samples[sl.sample_idx];
                if !s.has_phone {
                    continue;
                }
                for t in sl.frame_lo..sl.frame_hi.min(s.num_frames) {
                    if !s.valid_mask[t] {
                        continue;
                    }
                    fill_conv_patch(&s.trunk, s.num_frames, s.trunk_dim, k_p, t, 0.0, None, &mut patch);
                    conv_head_forward_frame(
                        &patch,
                        &heads.head_phone_0,
                        &heads.head_phone_1,
                        self.phone_act,
                        &mut z_p,
                        &mut h_p,
                        &mut y_p,
                    );
                    z0.push(y_p[0]);
                    t0.push(s.phone_targets[t * 2]);
                    z1.push(y_p[1]);
                    t1.push(s.phone_targets[t * 2 + 1]);
                }
            }
            for (sub, (zs, ts)) in [(z0, t0), (z1, t1)].into_iter().enumerate() {
                let (a, b) = fit_affine_2param_calib(&zs, &ts);
                let row = &mut cal.head_phone_1.weights[sub * c_mid..(sub + 1) * c_mid];
                for w in row.iter_mut() {
                    *w *= a;
                }
                cal.head_phone_1.biases[sub] = cal.head_phone_1.biases[sub] * a + b;
            }
        }

        if self.train_syl_active {
            let k_s = heads.head_syl_0.kernel;
            let c_mid = heads.head_syl_0.c_out;
            let mut patch = vec![0.0f32; k_s * c_in];
            let mut z_s = vec![0.0f32; c_mid];
            let mut h_s = vec![0.0f32; c_mid];
            let mut y_s = vec![0.0f32; heads.head_syl_1.c_out];
            let mut zs = Vec::new();
            let mut ts = Vec::new();
            for sl in &self.val_slices {
                let s = &self.samples[sl.sample_idx];
                if !s.has_syl {
                    continue;
                }
                for t in sl.frame_lo..sl.frame_hi.min(s.num_frames) {
                    if !s.valid_mask[t] {
                        continue;
                    }
                    fill_conv_patch(&s.trunk, s.num_frames, s.trunk_dim, k_s, t, 0.0, None, &mut patch);
                    conv_head_forward_frame(
                        &patch,
                        &heads.head_syl_0,
                        &heads.head_syl_1,
                        self.syl_act,
                        &mut z_s,
                        &mut h_s,
                        &mut y_s,
                    );
                    zs.push(y_s[0]);
                    ts.push(s.syl_targets[t]);
                }
            }
            let (a, b) = fit_affine_2param_calib(&zs, &ts);
            let row = &mut cal.head_syl_1.weights[0..c_mid];
            for w in row.iter_mut() {
                *w *= a;
            }
            cal.head_syl_1.biases[0] = cal.head_syl_1.biases[0] * a + b;
        }

        let (cal_score, cal_loss) = self.evaluate_heads(&cal);
        if cal.all_finite()
            && (cal_score > base_score + 0.15
                || ((cal_score - base_score).abs() <= 1e-6 && cal_loss < base_loss - 1e-3))
        {
            cal
        } else {
            heads.clone()
        }
    }

    /// Uniform random subsample of positions `0..len` preserving exact positive/negative class priors.
    fn sample_uniform_positions(&mut self, len: usize, cap: usize) -> Vec<usize> {
        let mut pos: Vec<usize> = (0..len).collect();
        self.rng.shuffle(&mut pos);
        if pos.len() > cap {
            pos.truncate(cap);
        }
        pos
    }

    /// Execute Tier-1 Closed-Form Prior-Anchored Weighted Logistic IRLS + Cholesky `LL^T`
    /// (`<100 ms` WASM / `<25 ms` native). Strictly isolates Bernoulli boundary rows (`pbnd[0..2]`
    /// and `sbnd[0]`), freezing all v3 regression/burst/conf rows (`pbnd_dt`, `conf`, `burst`, `sbnd_dt`)!
    fn step_tier1_fast_irls(&mut self) -> f32 {
        let is_v3 = self.base_net.is_v3();
        let lam_base: f64 = if is_v3 {
            match self.config.intensity {
                FinetuneIntensity::Conservative => 55.0,
                FinetuneIntensity::Balanced => 28.0,
                FinetuneIntensity::Thorough => 12.0,
            }
        } else {
            match self.config.intensity {
                FinetuneIntensity::Conservative => 8.0,
                FinetuneIntensity::Balanced => 3.5,
                FinetuneIntensity::Thorough => 1.5,
            }
        };
        let pos_w_phone: f64 = if is_v3 { 1.35 } else { 1.5 };
        let pos_w_syl: f64 = if is_v3 { 1.35 } else { 1.8 };
        let c_in = self.init_heads.head_phone_0.c_in;
        let mut loss_sum = 0.0f64;
        let mut loss_cnt = 0usize;

        if self.train_phone_active {
            let pos = self.sample_uniform_positions(self.train_phone_indices.len(), 1_000);
            let k_p = self.init_heads.head_phone_0.kernel;
            let c_mid = self.init_heads.head_phone_0.c_out;
            let mut patch = vec![0.0f32; k_p * c_in];
            let mut z_mid = vec![0.0f32; c_mid];
            let mut h_mid = vec![0.0f32; c_mid];
            let mut y_dummy = vec![0.0f32; self.init_heads.head_phone_1.c_out];

            let mut feats = Vec::with_capacity(pos.len() * c_mid);
            let mut tgt0 = Vec::with_capacity(pos.len());
            let mut tgt1 = Vec::with_capacity(pos.len());
            for &idx in &pos {
                let (s_idx, t) = self.train_phone_indices[idx];
                let s = &self.samples[s_idx];
                fill_conv_patch(&s.trunk, s.num_frames, s.trunk_dim, k_p, t, 0.0, None, &mut patch);
                conv_head_forward_frame(
                    &patch,
                    &self.init_heads.head_phone_0,
                    &self.init_heads.head_phone_1,
                    self.phone_act,
                    &mut z_mid,
                    &mut h_mid,
                    &mut y_dummy,
                );
                feats.extend_from_slice(&h_mid);
                tgt0.push(s.phone_targets[t * 2]);
                tgt1.push(s.phone_targets[t * 2 + 1]);
            }

            let dim_scale = (c_mid as f64 / 64.0).max(0.5);
            let lam_w = lam_base * dim_scale * ((pos.len() as f64) / 800.0).clamp(0.5, 2.0);
            let lam_b = lam_w * 0.20;
            for (sub, tgts) in [tgt0, tgt1].into_iter().enumerate() {
                let w0 = &self.init_heads.head_phone_1.weights[sub * c_mid..(sub + 1) * c_mid];
                let b0 = self.init_heads.head_phone_1.biases[sub];
                let (w_new, b_new) = solve_anchored_logistic_irls(
                    &feats,
                    pos.len(),
                    c_mid,
                    &tgts,
                    w0,
                    b0,
                    pos_w_phone,
                    lam_w,
                    lam_b,
                    3,
                );
                self.cur_heads.head_phone_1.weights[sub * c_mid..(sub + 1) * c_mid]
                    .copy_from_slice(&w_new);
                self.cur_heads.head_phone_1.biases[sub] = b_new;

                for (i, &yt) in tgts.iter().enumerate() {
                    let h = &feats[i * c_mid..(i + 1) * c_mid];
                    let z = dot_f32_unrolled(h, &w_new) + b_new;
                    loss_sum += bce_with_logits(z, yt) as f64;
                    loss_cnt += 1;
                }
            }
        }

        if self.train_syl_active {
            let pos = self.sample_uniform_positions(self.train_syl_indices.len(), 1_000);
            let k_s = self.init_heads.head_syl_0.kernel;
            let c_mid = self.init_heads.head_syl_0.c_out;
            let mut patch = vec![0.0f32; k_s * c_in];
            let mut z_mid = vec![0.0f32; c_mid];
            let mut h_mid = vec![0.0f32; c_mid];
            let mut y_dummy = vec![0.0f32; self.init_heads.head_syl_1.c_out];

            let mut feats = Vec::with_capacity(pos.len() * c_mid);
            let mut tgts = Vec::with_capacity(pos.len());
            for &idx in &pos {
                let (s_idx, t) = self.train_syl_indices[idx];
                let s = &self.samples[s_idx];
                fill_conv_patch(&s.trunk, s.num_frames, s.trunk_dim, k_s, t, 0.0, None, &mut patch);
                conv_head_forward_frame(
                    &patch,
                    &self.init_heads.head_syl_0,
                    &self.init_heads.head_syl_1,
                    self.syl_act,
                    &mut z_mid,
                    &mut h_mid,
                    &mut y_dummy,
                );
                feats.extend_from_slice(&h_mid);
                tgts.push(s.syl_targets[t]);
            }

            let dim_scale = (c_mid as f64 / 64.0).max(0.5);
            let lam_w = lam_base * dim_scale * ((pos.len() as f64) / 800.0).clamp(0.5, 2.0);
            let lam_b = lam_w * 0.20;
            let w0 = &self.init_heads.head_syl_1.weights[0..c_mid];
            let b0 = self.init_heads.head_syl_1.biases[0];
            let (w_new, b_new) = solve_anchored_logistic_irls(
                &feats,
                pos.len(),
                c_mid,
                &tgts,
                w0,
                b0,
                pos_w_syl,
                lam_w,
                lam_b,
                3,
            );
            self.cur_heads.head_syl_1.weights[0..c_mid].copy_from_slice(&w_new);
            self.cur_heads.head_syl_1.biases[0] = b_new;

            for (i, &yt) in tgts.iter().enumerate() {
                let h = &feats[i * c_mid..(i + 1) * c_mid];
                let z = dot_f32_unrolled(h, &w_new) + b_new;
                loss_sum += bce_with_logits(z, yt) as f64;
                loss_cnt += 1;
            }
        }

        // 2-parameter affine (a, b) calibration folded directly into output head weights/biases
        self.cur_heads = self.try_affine_calibrate_heads(&self.cur_heads);

        if loss_cnt > 0 {
            (loss_sum / (loss_cnt as f64)) as f32
        } else {
            0.0
        }
    }

    /// Optional lightweight linear update on `head_manner_1` row `0` (`SIL` logit) when
    /// `train_manner_active == true`, fixing fieldwork silence over-gating in `hybrid.rs`.
    fn step_manner_sil_linear(&mut self, lr: f32) {
        if !self.train_manner_active {
            return;
        }
        let c_in = self.init_heads.head_manner_0.c_in;
        let c_mid = self.init_heads.head_manner_0.c_out;
        let mut z_m = vec![0.0f32; c_mid];
        let mut h_m = vec![0.0f32; c_mid];
        let mut y_m = vec![0.0f32; self.init_heads.head_manner_1.c_out];
        let mut g_m1 = LayerGrads::zeros_like(&self.cur_heads.head_manner_1);

        let mut indices: Vec<(usize, usize)> = Vec::new();
        let mut n_sil = 0usize;
        let mut n_speech = 0usize;
        for (si, s) in self.samples.iter().enumerate() {
            if !s.has_speech_spans {
                continue;
            }
            for t in (0..s.num_frames).step_by(2) {
                if s.valid_mask[t] {
                    indices.push((si, t));
                    if s.speech_target[t] < 0.5 {
                        n_sil += 1;
                    } else {
                        n_speech += 1;
                    }
                }
            }
        }
        if indices.len() < 16 || n_sil < 4 || n_speech < 4 {
            return;
        }
        let sil_pos_w = ((n_speech as f32) / (n_sil as f32)).clamp(1.0, 4.0);
        self.rng.shuffle(&mut indices);
        if indices.len() > 2_048 {
            indices.truncate(2_048);
        }

        for batch in indices.chunks(256) {
            g_m1.zero_out();
            let inv_b = 1.0 / (batch.len() as f32);
            for &(si, t) in batch {
                let s = &self.samples[si];
                let x = &s.trunk[t * c_in..(t + 1) * c_in];
                conv_head_forward_frame(
                    x,
                    &self.init_heads.head_manner_0,
                    &self.cur_heads.head_manner_1,
                    self.manner_act,
                    &mut z_m,
                    &mut h_m,
                    &mut y_m,
                );
                // Row 0 is MANNER_SIL under multi-class manner softmax (8 classes on v3, 6 on v2):
                // P(SIL) = exp(y_m[0]) / sum_{c=0..n_manner} exp(y_m[c])
                // Exact gradient of binary NLL(P(SIL), target_sil) w.r.t. y_m[0] is (P(SIL) - target_sil).
                let n_manner = if self.base_net.is_v3() {
                    y_m.len().min(8)
                } else {
                    y_m.len().min(6)
                };
                let mut max_l = f32::NEG_INFINITY;
                for &v in &y_m[..n_manner] {
                    if v > max_l {
                        max_l = v;
                    }
                }
                let mut sum_e = 0.0f32;
                for &v in &y_m[..n_manner] {
                    sum_e += (v - max_l).exp();
                }
                let p_sil = if sum_e > 0.0 && sum_e.is_finite() {
                    ((y_m[0] - max_l).exp() / sum_e).clamp(1e-6, 1.0 - 1e-6)
                } else {
                    0.5
                };
                let target_sil = 1.0 - s.speech_target[t];
                let w_bal = if target_sil > 0.5 { sil_pos_w } else { 1.0 };
                let g_sil = w_bal * (p_sil - target_sil);
                let dy0 = g_sil * inv_b;
                g_m1.db[0] += dy0;
                axpy_f32_unrolled(&mut g_m1.dw[0..c_mid], &h_m, dy0);
            }
            self.adam_m1.apply_step(
                &mut self.cur_heads.head_manner_1,
                Some(&self.init_heads.head_manner_1),
                &g_m1,
                lr * 0.8,
                self.l2_anchor * 1.5,
            );
        }
    }

    /// Execute a single fine-tuning epoch across all active head(s), returning progress metrics.
    pub fn step_epoch(&mut self) -> Result<EpochStepMetrics, String> {
        if !self.prepared {
            return Err("prepare() must be called before step_epoch()".to_string());
        }
        if self.current_epoch >= self.total_epochs {
            return Ok(EpochStepMetrics {
                epoch: self.current_epoch,
                total_epochs: self.total_epochs,
                train_loss: 0.0,
                val_score: self.best_val_score,
                best_val_score: self.best_val_score,
                is_best: false,
                done: true,
            });
        }

        let train_loss = if self.mode == SegFinetuneMode::FastIrls {
            self.step_tier1_fast_irls()
        } else {
            const BATCH_SIZE: usize = 256;
            const JITTER_AMP: f32 = 0.015;
            const DICE_WEIGHT: f32 = 0.25;
            const KD_FROZEN_CH_LAMBDA: f32 = 0.15;
            const GRAD_CLIP: f32 = 5.0;

            let is_v3 = self.base_net.is_v3();
            let focal_gamma: f32 = if is_v3 { 1.0 } else { 1.5 };
            let phone_pos_w: f32 = if is_v3 { 1.15 } else { 4.0 };
            let syl_pos_w: f32 = if is_v3 { 1.15 } else { 6.0 };
            let kd_neg_lambda: f32 = if is_v3 { 0.18 } else { 0.20 };
            let max_frames_per_epoch: usize = if self.mode == SegFinetuneMode::FilmLora {
                2_500
            } else {
                12_000
            };

            let lr = scheduled_lr(self.base_lr, self.current_epoch, self.total_epochs);
            let mut loss_sum = 0.0f64;
            let mut loss_cnt = 0usize;
            let c_in = self.cur_heads.head_phone_0.c_in;

            // 1. Train Phone Head (Tier-2 Hidden-FiLM+LoRA OR FullHead, with Soft-Dice + positive-masked KD + v3 frozen-ch KD)
            if self.train_phone_active {
                let k_p = self.init_heads.head_phone_0.kernel;
                let row0 = k_p * c_in;
                let c_mid = self.cur_heads.head_phone_0.c_out;
                let c_out = self.cur_heads.head_phone_1.c_out;
                let use_film = self.mode == SegFinetuneMode::FilmLora && self.phone_adapter.is_some();

                let pos_order =
                    self.sample_uniform_positions(self.train_phone_indices.len(), max_frames_per_epoch);

                let mut g0 = LayerGrads::zeros_like(&self.cur_heads.head_phone_0);
                let mut g1 = LayerGrads::zeros_like(&self.cur_heads.head_phone_1);
                let mut dh_scratch = vec![0.0f32; c_mid];

                let rank = self.phone_adapter.as_ref().map_or(0, |a| a.rank);
                let mut g_gamma = vec![0.0f32; c_mid];
                let mut g_a = vec![0.0f32; rank * row0];
                let mut g_b = vec![0.0f32; c_mid * rank];
                let mut g_db0 = vec![0.0f32; c_mid];
                let mut du_scratch = vec![0.0f32; rank];

                let mut b_raw_patches = Vec::with_capacity(BATCH_SIZE * row0);
                let mut b_z0_noisy = Vec::with_capacity(BATCH_SIZE * c_mid);
                let mut b_u_lora = Vec::with_capacity(BATCH_SIZE * rank.max(1));
                let mut b_z_mid = Vec::with_capacity(BATCH_SIZE * c_mid);
                let mut b_h_mid = Vec::with_capacity(BATCH_SIZE * c_mid);
                let mut b_y = Vec::with_capacity(BATCH_SIZE * c_out);
                let mut dice_logits = Vec::with_capacity(BATCH_SIZE * 2);
                let mut dice_targets = Vec::with_capacity(BATCH_SIZE * 2);
                let mut dice_valid = Vec::with_capacity(BATCH_SIZE * 2);
                let mut dice_grads = Vec::with_capacity(BATCH_SIZE * 2);
                let mut dy = vec![0.0f32; c_out];

                for batch in pos_order.chunks(BATCH_SIZE) {
                    let bn = batch.len();
                    g0.zero_out();
                    g1.zero_out();
                    if use_film {
                        g_gamma.fill(0.0);
                        g_a.fill(0.0);
                        g_b.fill(0.0);
                        g_db0.fill(0.0);
                    }

                    b_raw_patches.resize(bn * row0, 0.0);
                    b_z0_noisy.resize(bn * c_mid, 0.0);
                    b_u_lora.resize(bn * rank.max(1), 0.0);
                    b_z_mid.resize(bn * c_mid, 0.0);
                    b_h_mid.resize(bn * c_mid, 0.0);
                    b_y.resize(bn * c_out, 0.0);
                    dice_logits.clear();
                    dice_targets.clear();
                    dice_valid.clear();

                    for (bi, &idx) in batch.iter().enumerate() {
                        let (s_idx, t) = self.train_phone_indices[idx];
                        let s = &self.samples[s_idx];
                        let raw_p = &mut b_raw_patches[bi * row0..(bi + 1) * row0];
                        if use_film {
                            fill_conv_patch(
                                &s.trunk,
                                s.num_frames,
                                s.trunk_dim,
                                k_p,
                                t,
                                0.0,
                                None,
                                raw_p,
                            );
                            let z0_src = &self.cached_train_phone_z0[idx * c_mid..(idx + 1) * c_mid];
                            let z0_dst = &mut b_z0_noisy[bi * c_mid..(bi + 1) * c_mid];
                            for o in 0..c_mid {
                                z0_dst[o] = z0_src[o] + self.rng.next_signed_f32() * JITTER_AMP;
                            }
                            let ad = self.phone_adapter.as_ref().unwrap();
                            ad.forward_frame_cached(
                                raw_p,
                                z0_dst,
                                &self.cur_heads.head_phone_1,
                                self.phone_act,
                                &mut b_u_lora[bi * rank..(bi + 1) * rank],
                                &mut b_z_mid[bi * c_mid..(bi + 1) * c_mid],
                                &mut b_h_mid[bi * c_mid..(bi + 1) * c_mid],
                                &mut b_y[bi * c_out..(bi + 1) * c_out],
                            );
                        } else {
                            fill_conv_patch(
                                &s.trunk,
                                s.num_frames,
                                s.trunk_dim,
                                k_p,
                                t,
                                JITTER_AMP,
                                Some(&mut self.rng),
                                raw_p,
                            );
                            conv_head_forward_frame(
                                raw_p,
                                &self.cur_heads.head_phone_0,
                                &self.cur_heads.head_phone_1,
                                self.phone_act,
                                &mut b_z_mid[bi * c_mid..(bi + 1) * c_mid],
                                &mut b_h_mid[bi * c_mid..(bi + 1) * c_mid],
                                &mut b_y[bi * c_out..(bi + 1) * c_out],
                            );
                        }
                        for sub in 0..2 {
                            dice_logits.push(b_y[bi * c_out + sub]);
                            dice_targets.push(s.phone_targets[t * 2 + sub]);
                            dice_valid.push(true);
                        }
                    }

                    dice_grads.clear();
                    dice_grads.resize(bn * 2, 0.0);
                    let d_loss = soft_dice_loss_and_grads(
                        &dice_logits,
                        &dice_targets,
                        &dice_valid,
                        &mut dice_grads,
                        DICE_WEIGHT,
                    );
                    if d_loss.is_finite() {
                        loss_sum += (d_loss as f64) * ((bn * 2) as f64);
                    }

                    let inv_b = 1.0 / ((bn * 2) as f32);
                    for (bi, &idx) in batch.iter().enumerate() {
                        let (s_idx, t) = self.train_phone_indices[idx];
                        let s = &self.samples[s_idx];
                        let y_row = &b_y[bi * c_out..(bi + 1) * c_out];
                        dy.fill(0.0);

                        for sub in 0..2 {
                            let target = s.phone_targets[t * 2 + sub];
                            let (l_sup, g_sup) =
                                focal_bce_loss_and_grad(y_row[sub], target, focal_gamma, phone_pos_w);
                            // Zero KD on user-annotated positive boundaries (`target >= 0.45`)!
                            let (l_kd, g_kd) = if target >= 0.45 {
                                (0.0, 0.0)
                            } else {
                                let teacher_p = sigmoid_f32(s.teacher_logits[t * 3 + sub]);
                                let (lk, gk) = bce_with_logits_and_grad(y_row[sub], teacher_p);
                                (kd_neg_lambda * lk, kd_neg_lambda * gk)
                            };
                            let term = (l_sup + l_kd) as f64;
                            if term.is_finite() {
                                loss_sum += term;
                                loss_cnt += 1;
                            }
                            dy[sub] = (g_sup + g_kd) * inv_b + dice_grads[bi * 2 + sub];
                        }

                        // v3 frozen channels [2..7]: anchor `pbnd_dt[2..4]`, `conf[4]`, `burst[5..7]`
                        // with 0.15x KD so `head_phone_0` FiLM/LoRA updates never drift calibration (`#13` §3.6)
                        if c_out > 2 {
                            let t_full = &s.teacher_phone_full[t * c_out..(t + 1) * c_out];
                            for ch in 2..c_out {
                                if ch == 2 || ch == 3 {
                                    // Bounded tanh offset regression: MSE on tanh(z)
                                    let th_s = y_row[ch].tanh();
                                    let th_t = t_full[ch].tanh();
                                    let g_dt = (th_s - th_t) * (1.0 - th_s * th_s);
                                    dy[ch] = KD_FROZEN_CH_LAMBDA * g_dt * inv_b;
                                } else {
                                    let tp = sigmoid_f32(t_full[ch]);
                                    let (_, g_k) = bce_with_logits_and_grad(y_row[ch], tp);
                                    dy[ch] = KD_FROZEN_CH_LAMBDA * g_k * inv_b;
                                }
                            }
                        }

                        if use_film {
                            let ad = self.phone_adapter.as_ref().unwrap();
                            ad.backward_frame_cached(
                                &b_raw_patches[bi * row0..(bi + 1) * row0],
                                &b_z0_noisy[bi * c_mid..(bi + 1) * c_mid],
                                &b_u_lora[bi * rank..(bi + 1) * rank],
                                &self.cur_heads.head_phone_1,
                                self.phone_act,
                                &b_z_mid[bi * c_mid..(bi + 1) * c_mid],
                                &b_h_mid[bi * c_mid..(bi + 1) * c_mid],
                                &dy,
                                &mut g_gamma,
                                &mut g_a,
                                &mut g_b,
                                &mut g_db0,
                                &mut g1,
                                &mut dh_scratch,
                                &mut du_scratch,
                            );
                        } else {
                            conv_head_backward_frame(
                                &b_raw_patches[bi * row0..(bi + 1) * row0],
                                &self.cur_heads.head_phone_1,
                                self.phone_act,
                                &b_z_mid[bi * c_mid..(bi + 1) * c_mid],
                                &b_h_mid[bi * c_mid..(bi + 1) * c_mid],
                                &dy,
                                &mut g0,
                                &mut g1,
                                &mut dh_scratch,
                            );
                        }
                    }

                    // On v3, freeze `head_phone_1` rows [2..7] directly in gradient buffer
                    if c_out > 2 {
                        for ch in 2..c_out {
                            g1.db[ch] = 0.0;
                            g1.dw[ch * c_mid..(ch + 1) * c_mid].fill(0.0);
                        }
                    }

                    if use_film {
                        let ad = self.phone_adapter.as_mut().unwrap();
                        if ad.step_adam(
                            &mut g_gamma,
                            &mut g_a,
                            &mut g_b,
                            &mut g_db0,
                            &mut g1,
                            GRAD_CLIP,
                            lr,
                            self.l2_anchor,
                        ) {
                            self.adam_p1.apply_step(
                                &mut self.cur_heads.head_phone_1,
                                Some(&self.init_heads.head_phone_1),
                                &g1,
                                lr,
                                self.l2_anchor,
                            );
                        }
                    } else if clip_two_layer_grads(&mut g0, &mut g1, GRAD_CLIP) {
                        self.adam_p0.apply_step(
                            &mut self.cur_heads.head_phone_0,
                            Some(&self.init_heads.head_phone_0),
                            &g0,
                            lr,
                            self.l2_anchor,
                        );
                        self.adam_p1.apply_step(
                            &mut self.cur_heads.head_phone_1,
                            Some(&self.init_heads.head_phone_1),
                            &g1,
                            lr,
                            self.l2_anchor,
                        );
                    }
                }

                if let Some(ref ad) = self.phone_adapter {
                    self.cur_heads.head_phone_0 = ad.merge_into_layer(&self.init_heads.head_phone_0);
                }
            }

            // 2. Train Syllable Head (Tier-2 Hidden-FiLM+LoRA OR FullHead, decoupled)
            if self.train_syl_active {
                let k_s = self.init_heads.head_syl_0.kernel;
                let row0 = k_s * c_in;
                let c_mid = self.cur_heads.head_syl_0.c_out;
                let c_out = self.cur_heads.head_syl_1.c_out;
                let use_film = self.mode == SegFinetuneMode::FilmLora && self.syl_adapter.is_some();

                let pos_order =
                    self.sample_uniform_positions(self.train_syl_indices.len(), max_frames_per_epoch);

                let mut g0 = LayerGrads::zeros_like(&self.cur_heads.head_syl_0);
                let mut g1 = LayerGrads::zeros_like(&self.cur_heads.head_syl_1);
                let mut dh_scratch = vec![0.0f32; c_mid];

                let rank = self.syl_adapter.as_ref().map_or(0, |a| a.rank);
                let mut g_gamma = vec![0.0f32; c_mid];
                let mut g_a = vec![0.0f32; rank * row0];
                let mut g_b = vec![0.0f32; c_mid * rank];
                let mut g_db0 = vec![0.0f32; c_mid];
                let mut du_scratch = vec![0.0f32; rank];

                let mut b_raw_patches = Vec::with_capacity(BATCH_SIZE * row0);
                let mut b_z0_noisy = Vec::with_capacity(BATCH_SIZE * c_mid);
                let mut b_u_lora = Vec::with_capacity(BATCH_SIZE * rank.max(1));
                let mut b_z_mid = Vec::with_capacity(BATCH_SIZE * c_mid);
                let mut b_h_mid = Vec::with_capacity(BATCH_SIZE * c_mid);
                let mut b_y = Vec::with_capacity(BATCH_SIZE * c_out);
                let mut dice_logits = Vec::with_capacity(BATCH_SIZE);
                let mut dice_targets = Vec::with_capacity(BATCH_SIZE);
                let mut dice_valid = Vec::with_capacity(BATCH_SIZE);
                let mut dice_grads = Vec::with_capacity(BATCH_SIZE);
                let mut dy = vec![0.0f32; c_out];

                for batch in pos_order.chunks(BATCH_SIZE) {
                    let bn = batch.len();
                    g0.zero_out();
                    g1.zero_out();
                    if use_film {
                        g_gamma.fill(0.0);
                        g_a.fill(0.0);
                        g_b.fill(0.0);
                        g_db0.fill(0.0);
                    }

                    b_raw_patches.resize(bn * row0, 0.0);
                    b_z0_noisy.resize(bn * c_mid, 0.0);
                    b_u_lora.resize(bn * rank.max(1), 0.0);
                    b_z_mid.resize(bn * c_mid, 0.0);
                    b_h_mid.resize(bn * c_mid, 0.0);
                    b_y.resize(bn * c_out, 0.0);
                    dice_logits.clear();
                    dice_targets.clear();
                    dice_valid.clear();

                    for (bi, &idx) in batch.iter().enumerate() {
                        let (s_idx, t) = self.train_syl_indices[idx];
                        let s = &self.samples[s_idx];
                        let raw_p = &mut b_raw_patches[bi * row0..(bi + 1) * row0];
                        if use_film {
                            fill_conv_patch(
                                &s.trunk,
                                s.num_frames,
                                s.trunk_dim,
                                k_s,
                                t,
                                0.0,
                                None,
                                raw_p,
                            );
                            let z0_src = &self.cached_train_syl_z0[idx * c_mid..(idx + 1) * c_mid];
                            let z0_dst = &mut b_z0_noisy[bi * c_mid..(bi + 1) * c_mid];
                            for o in 0..c_mid {
                                z0_dst[o] = z0_src[o] + self.rng.next_signed_f32() * JITTER_AMP;
                            }
                            let ad = self.syl_adapter.as_ref().unwrap();
                            ad.forward_frame_cached(
                                raw_p,
                                z0_dst,
                                &self.cur_heads.head_syl_1,
                                self.syl_act,
                                &mut b_u_lora[bi * rank..(bi + 1) * rank],
                                &mut b_z_mid[bi * c_mid..(bi + 1) * c_mid],
                                &mut b_h_mid[bi * c_mid..(bi + 1) * c_mid],
                                &mut b_y[bi * c_out..(bi + 1) * c_out],
                            );
                        } else {
                            fill_conv_patch(
                                &s.trunk,
                                s.num_frames,
                                s.trunk_dim,
                                k_s,
                                t,
                                JITTER_AMP,
                                Some(&mut self.rng),
                                raw_p,
                            );
                            conv_head_forward_frame(
                                raw_p,
                                &self.cur_heads.head_syl_0,
                                &self.cur_heads.head_syl_1,
                                self.syl_act,
                                &mut b_z_mid[bi * c_mid..(bi + 1) * c_mid],
                                &mut b_h_mid[bi * c_mid..(bi + 1) * c_mid],
                                &mut b_y[bi * c_out..(bi + 1) * c_out],
                            );
                        }
                        dice_logits.push(b_y[bi * c_out]);
                        dice_targets.push(s.syl_targets[t]);
                        dice_valid.push(true);
                    }

                    dice_grads.clear();
                    dice_grads.resize(bn, 0.0);
                    let d_loss = soft_dice_loss_and_grads(
                        &dice_logits,
                        &dice_targets,
                        &dice_valid,
                        &mut dice_grads,
                        DICE_WEIGHT,
                    );
                    if d_loss.is_finite() {
                        loss_sum += (d_loss as f64) * (bn as f64);
                    }

                    let inv_b = 1.0 / (bn as f32);
                    for (bi, &idx) in batch.iter().enumerate() {
                        let (s_idx, t) = self.train_syl_indices[idx];
                        let s = &self.samples[s_idx];
                        let y_row = &b_y[bi * c_out..(bi + 1) * c_out];
                        dy.fill(0.0);

                        let target = s.syl_targets[t];
                        let (l_sup, g_sup) =
                            focal_bce_loss_and_grad(y_row[0], target, focal_gamma, syl_pos_w);
                        let (l_kd, g_kd) = if target >= 0.45 {
                            (0.0, 0.0)
                        } else {
                            let teacher_p = sigmoid_f32(s.teacher_logits[t * 3 + 2]);
                            let (lk, gk) = bce_with_logits_and_grad(y_row[0], teacher_p);
                            (kd_neg_lambda * lk, kd_neg_lambda * gk)
                        };
                        let term = (l_sup + l_kd) as f64;
                        if term.is_finite() {
                            loss_sum += term;
                            loss_cnt += 1;
                        }
                        dy[0] = (g_sup + g_kd) * inv_b + dice_grads[bi];

                        // Protect v3 `sbnd_dt` channel (index 1) with 0.15x tanh-MSE KD
                        if c_out > 1 {
                            let th_s = y_row[1].tanh();
                            let th_t = s.teacher_syl_full[t * c_out + 1].tanh();
                            dy[1] = KD_FROZEN_CH_LAMBDA * (th_s - th_t) * (1.0 - th_s * th_s) * inv_b;
                        }

                        if use_film {
                            let ad = self.syl_adapter.as_ref().unwrap();
                            ad.backward_frame_cached(
                                &b_raw_patches[bi * row0..(bi + 1) * row0],
                                &b_z0_noisy[bi * c_mid..(bi + 1) * c_mid],
                                &b_u_lora[bi * rank..(bi + 1) * rank],
                                &self.cur_heads.head_syl_1,
                                self.syl_act,
                                &b_z_mid[bi * c_mid..(bi + 1) * c_mid],
                                &b_h_mid[bi * c_mid..(bi + 1) * c_mid],
                                &dy,
                                &mut g_gamma,
                                &mut g_a,
                                &mut g_b,
                                &mut g_db0,
                                &mut g1,
                                &mut dh_scratch,
                                &mut du_scratch,
                            );
                        } else {
                            conv_head_backward_frame(
                                &b_raw_patches[bi * row0..(bi + 1) * row0],
                                &self.cur_heads.head_syl_1,
                                self.syl_act,
                                &b_z_mid[bi * c_mid..(bi + 1) * c_mid],
                                &b_h_mid[bi * c_mid..(bi + 1) * c_mid],
                                &dy,
                                &mut g0,
                                &mut g1,
                                &mut dh_scratch,
                            );
                        }
                    }

                    if c_out > 1 {
                        g1.db[1] = 0.0;
                        g1.dw[c_mid..2 * c_mid].fill(0.0);
                    }

                    if use_film {
                        let ad = self.syl_adapter.as_mut().unwrap();
                        if ad.step_adam(
                            &mut g_gamma,
                            &mut g_a,
                            &mut g_b,
                            &mut g_db0,
                            &mut g1,
                            GRAD_CLIP,
                            lr,
                            self.l2_anchor,
                        ) {
                            self.adam_s1.apply_step(
                                &mut self.cur_heads.head_syl_1,
                                Some(&self.init_heads.head_syl_1),
                                &g1,
                                lr,
                                self.l2_anchor,
                            );
                        }
                    } else if clip_two_layer_grads(&mut g0, &mut g1, GRAD_CLIP) {
                        self.adam_s0.apply_step(
                            &mut self.cur_heads.head_syl_0,
                            Some(&self.init_heads.head_syl_0),
                            &g0,
                            lr,
                            self.l2_anchor,
                        );
                        self.adam_s1.apply_step(
                            &mut self.cur_heads.head_syl_1,
                            Some(&self.init_heads.head_syl_1),
                            &g1,
                            lr,
                            self.l2_anchor,
                        );
                    }
                }

                if let Some(ref ad) = self.syl_adapter {
                    self.cur_heads.head_syl_0 = ad.merge_into_layer(&self.init_heads.head_syl_0);
                }
            }

            // 3. Optional lightweight `head_manner_1` SIL row adaptation when explicitly enabled
            if self.train_manner_active {
                self.step_manner_sil_linear(lr);
            }

            if loss_cnt > 0 {
                (loss_sum / (loss_cnt as f64)) as f32
            } else {
                0.0
            }
        };

        self.current_epoch += 1;

        let no_val = self.val_slices.is_empty() || self.val_frames_count == 0;
        let (val_score, val_loss) = if no_val {
            (0.0, train_loss as f64)
        } else {
            self.evaluate_heads(&self.cur_heads)
        };
        let heads_ok = self.cur_heads.all_finite() && val_score.is_finite();
        let is_best = heads_ok
            && if no_val {
                val_loss.is_finite() && val_loss < self.best_val_loss
            } else {
                val_score > self.best_val_score + 1e-6
                    || ((val_score - self.best_val_score).abs() <= 1e-6
                        && val_loss.is_finite()
                        && val_loss < self.best_val_loss)
            };
        if is_best {
            self.best_val_score = val_score;
            self.best_val_loss = val_loss;
            self.best_heads = self.cur_heads.clone();
        } else if self.train_manner_active && heads_ok && self.cur_heads.head_manner_1.all_finite() {
            // `head_manner_1` row 0 (SIL) is decoupled from boundary F1 evaluation; retain its
            // adapted weights even when phone/syl validation score stays tied at baseline.
            self.best_heads.head_manner_1 = self.cur_heads.head_manner_1.clone();
        }

        Ok(EpochStepMetrics {
            epoch: self.current_epoch,
            total_epochs: self.total_epochs,
            train_loss,
            val_score,
            best_val_score: self.best_val_score,
            is_best,
            done: self.current_epoch >= self.total_epochs,
        })
    }

    /// Re-quantize `best_heads` into a valid `.tgnn v2` or `.tgnn v3` binary, apply optional
    /// affine polish, round-trip verify, compute honest post-quantization `after_score`,
    /// and enforce a **strict rollback guard**: if `after_score < before_score` on validation,
    /// reject the regressed weights and emit the untouched base model!
    pub fn finish(&self, model_tag: &str) -> Result<FinetuneOutput, String> {
        if !self.prepared {
            return Err("prepare() must be called before finish()".to_string());
        }
        if !self.best_heads.all_finite() {
            return Err("cannot export SegNet: finetuned head weights/biases contain non-finite values".to_string());
        }

        // Optional post-training 2-param affine polish (kept only if it improves val score/loss)
        let polished_heads = if !self.val_slices.is_empty() && self.mode != SegFinetuneMode::FastIrls {
            self.try_affine_calibrate_heads(&self.best_heads)
        } else {
            self.best_heads.clone()
        };

        let mut tgnn_bytes = self.base_net.export_updated_bytes(&polished_heads, model_tag)?;
        let quantized_heads = self.base_net.roundtrip_extract_heads(&tgnn_bytes)?;
        let (mut after_score, _) = self.evaluate_heads(&quantized_heads);

        // Strict post-quantization rollback guard (prevents 30s / 240s PTQ regression!)
        let has_val = !self.val_slices.is_empty() && self.val_frames_count > 0;
        if has_val && after_score + 1e-4 < self.before_score {
            let fallback_bytes = self.base_net.export_updated_bytes(&self.init_heads, model_tag)?;
            let fallback_heads = self.base_net.roundtrip_extract_heads(&fallback_bytes)?;
            let (fb_score, _) = self.evaluate_heads(&fallback_heads);
            if fb_score >= after_score {
                tgnn_bytes = fallback_bytes;
                after_score = fb_score;
            }
        }

        let speech_sec: f64 = self.samples.iter().map(|s| s.speech_sec).sum();
        let boundary_count: usize = self
            .samples
            .iter()
            .map(|s| {
                let p = if self.train_phone_active {
                    s.phone_bounds.len()
                } else {
                    0
                };
                let sy = if self.train_syl_active {
                    s.syl_bounds.len()
                } else {
                    0
                };
                p + sy
            })
            .sum();

        Ok(FinetuneOutput {
            tgnn_bytes,
            before_score: self.before_score,
            after_score,
            speech_sec,
            boundary_count,
            file_count: self.samples.len(),
            improved: after_score > self.before_score + 1e-4,
        })
    }
}

// =========================================================================
// VadFinetuneSession (TGrid-VAD 1.0 Frozen-Trunk+BiGRU Head Trainer)
// =========================================================================

struct VadCachedSample {
    num_frames: usize, // 100 Hz frame count
    t_half: usize,     // 50 Hz BiGRU frame count = (num_frames + 1) / 2
    gru_dim: usize,    // 128
    gru_out: Vec<f32>, // [t_half * 128]
    teacher_logits: Vec<f32>, // [num_frames * 3]
    target_vad: Vec<f32>,     // [num_frames] 0.0 or 1.0
    valid_mask: Vec<bool>,    // [num_frames] (false near ±30ms edges or blank when !blank_is_silence)
    speech_sec: f64,
    span_count: usize,
}

impl VadCachedSample {
    /// Deterministically compact this cached VAD sample to at most `max_frames` (100 Hz)
    /// using even-aligned contiguous sub-blocks so 50 Hz BiGRU frames stay phase-aligned.
    fn compact_to(&mut self, max_frames: usize) {
        if self.num_frames <= max_frames || max_frames < 6 {
            return;
        }
        let ranges = select_chunk_ranges(
            self.num_frames,
            max_frames,
            COMPACT_BLOCK_FRAMES,
            |lo, hi| self.valid_mask[lo..hi].iter().any(|&v| v),
        );
        if ranges.is_empty() {
            return;
        }
        let new_frames: usize = ranges.iter().map(|&(lo, hi)| hi - lo).sum();
        if new_frames >= self.num_frames {
            return;
        }
        let new_t_half = (new_frames + 1) / 2;
        let gd = self.gru_dim;

        let mut new_gru = Vec::with_capacity(new_t_half * gd);
        let mut new_teacher = Vec::with_capacity(new_frames * 3);
        let mut new_target = Vec::with_capacity(new_frames);
        let mut new_valid = Vec::with_capacity(new_frames);

        for &(lo, hi) in &ranges {
            let m_lo = lo / 2;
            let m_count = ((hi - lo) + 1) / 2;
            let m_hi = (m_lo + m_count).min(self.t_half);
            new_gru.extend_from_slice(&self.gru_out[m_lo * gd..m_hi * gd]);
            new_teacher.extend_from_slice(&self.teacher_logits[lo * 3..hi * 3]);
            new_target.extend_from_slice(&self.target_vad[lo..hi]);
            new_valid.extend_from_slice(&self.valid_mask[lo..hi]);
        }

        let ratio = (new_frames as f64) / (self.num_frames as f64);
        self.num_frames = new_frames;
        self.t_half = new_gru.len() / gd;
        self.gru_out = new_gru;
        self.teacher_logits = new_teacher;
        self.target_vad = new_target;
        self.valid_mask = new_valid;
        self.speech_sec *= ratio;
    }
}

#[derive(Debug, Clone, Copy)]
struct VadValSlice {
    sample_idx: usize,
    m_lo: usize, // 50 Hz start
    m_hi: usize, // 50 Hz end (exclusive)
}

pub struct VadFinetuneSession {
    base_net: Arc<VadNetV2>,
    config: VadFinetuneConfig,
    samples: Vec<VadCachedSample>,

    prepared: bool,
    train_indices: Vec<(usize, usize)>, // (sample_idx, m_50hz)
    val_slices: Vec<VadValSlice>,
    train_frames_count: usize,
    val_frames_count: usize,

    init_heads: VadHeadWeightsF32,
    cur_heads: VadHeadWeightsF32,
    best_heads: VadHeadWeightsF32,
    adam_hid: AdamState,
    adam_out: AdamState,

    total_epochs: usize,
    base_lr: f32,
    l2_anchor: f32,
    current_epoch: usize,
    before_score: f64,
    best_val_score: f64,
    best_val_loss: f64,
    rng: DetRng,
}

impl VadFinetuneSession {
    pub fn new(base_net: Arc<VadNetV2>, config: VadFinetuneConfig) -> Result<Self, String> {
        let init_heads = base_net
            .extract_head_weights_f32()
            .map_err(|e| e.to_string())?;
        let (total_epochs, base_lr, l2_anchor) = config.intensity.hyperparams();
        let adam_hid = AdamState::new(&init_heads.head_hid);
        let adam_out = AdamState::new(&init_heads.head_out);

        Ok(Self {
            base_net,
            config,
            samples: Vec::new(),
            prepared: false,
            train_indices: Vec::new(),
            val_slices: Vec::new(),
            train_frames_count: 0,
            val_frames_count: 0,
            cur_heads: init_heads.clone(),
            best_heads: init_heads.clone(),
            init_heads,
            adam_hid,
            adam_out,
            total_epochs,
            base_lr,
            l2_anchor,
            current_epoch: 0,
            before_score: 0.0,
            best_val_score: 0.0,
            best_val_loss: f64::INFINITY,
            rng: DetRng::new(0xFA02_F1AE_2026_1130),
        })
    }

    pub fn from_builtin(config: VadFinetuneConfig) -> Result<Self, String> {
        Self::new(crate::nn::try_builtin_vad2_arc()?.clone(), config)
    }

    pub fn from_active(config: VadFinetuneConfig) -> Result<Self, String> {
        Self::new(crate::nn::try_active_vad2_net()?, config)
    }

    pub fn from_options(opts: VadFinetuneOptions) -> Result<Self, String> {
        match opts.base_mode {
            FinetuneBaseMode::Active => Self::from_active(opts.config),
            FinetuneBaseMode::Builtin => Self::from_builtin(opts.config),
        }
    }

    pub fn sample_count(&self) -> usize {
        self.samples.len()
    }

    pub fn is_prepared(&self) -> bool {
        self.prepared
    }

    pub fn current_epoch(&self) -> usize {
        self.current_epoch
    }

    pub fn total_epochs(&self) -> usize {
        self.total_epochs
    }

    /// Extract canonical 48-dim `features_v2`, run the frozen `VadNetV2` trunk + BiGRU ONCE in
    /// 30-second overlapping chunks (`1.5 s` context on each side), enforce the session frame
    /// budget (`MAX_SESSION_FRAMES`), cache `gru_out [t_half * 128]`, `teacher_logits [T * 3]`,
    /// 100 Hz VAD target, and `±30 ms` (`±3` frame) transition edge mask.
    ///
    /// When `blank_is_silence == false` and 0 explicit negative frames exist, high-confidence
    /// background/silence pseudo-negatives are mined from the frozen teacher (`p_vad < 0.12`,
    /// outside annotated speech spans, balanced up to `<= pos_frames`) so training and validation
    /// never degenerate to 100% precision/F1.
    pub fn add_sample(
        &mut self,
        pcm: &[f32],
        sample_rate: u32,
        speech_spans_sec: &[(f64, f64)],
    ) -> Result<SampleStats, String> {
        if self.prepared {
            return Err("cannot add samples after prepare() has been called".to_string());
        }
        if pcm.is_empty() || sample_rate < 4000 {
            return Err("invalid audio sample: empty PCM or sample_rate < 4000".to_string());
        }

        let total_frames = expected_features_v2_frames(pcm.len(), sample_rate);
        if total_frames < 6 {
            return Err("audio sample too short (< 60 ms)".to_string());
        }
        let profile = prescan_global_energy_profile(pcm, sample_rate);

        // Enforce per-session memory cap before allocating BiGRU activations
        let next_n = self.samples.len() + 1;
        let existing_frames: usize = self.samples.iter().map(|s| s.num_frames).sum();
        let incoming_cap = if existing_frames + total_frames <= MAX_SESSION_FRAMES {
            total_frames
        } else {
            let per_sample_cap = (MAX_SESSION_FRAMES / next_n).max(16) & !1;
            for s in &mut self.samples {
                if s.num_frames > per_sample_cap {
                    s.compact_to(per_sample_cap);
                }
            }
            let after_compact: usize = self.samples.iter().map(|s| s.num_frames).sum();
            MAX_SESSION_FRAMES.saturating_sub(after_compact).max(16)
        };

        let gru_dim = self.init_heads.head_hid.c_in;
        let (t_len, gru_out, teacher_logits, effective_spans, seams) =
            if total_frames <= CHUNK_FRAMES && total_frames <= incoming_cap {
                // Short recording within budget: exact single-pass extraction
                let feats = extract_features_v2(pcm, sample_rate, Some(profile));
                let t_len = feats.num_frames;
                if t_len < 6 {
                    return Err("audio sample too short (< 60 ms)".to_string());
                }
                let (gru_out, teacher_logits) =
                    self.base_net.forward_gru_and_logits(&feats.data, t_len);
                let req_gru = ((t_len + 1) / 2)
                    .checked_mul(gru_dim)
                    .ok_or_else(|| "VadNetV2 gru_out length overflow".to_string())?;
                let req_log = t_len
                    .checked_mul(3)
                    .ok_or_else(|| "VadNetV2 teacher_logits length overflow".to_string())?;
                if gru_out.len() < req_gru || teacher_logits.len() < req_log {
                    return Err("VadNetV2 forward_gru_and_logits returned truncated/empty output".to_string());
                }
                (t_len, gru_out, teacher_logits, speech_spans_sec.to_vec(), Vec::new())
            } else {
                // Chunked 30s extraction with 1.5s even-aligned context overlap (+ strided cap if > budget)
                let ranges = select_chunk_ranges(
                    total_frames,
                    incoming_cap,
                    CHUNK_FRAMES,
                    |lo, hi| {
                        let c_lo = (lo as f64) * 0.010;
                        let c_hi = (hi as f64) * 0.010;
                        speech_spans_sec
                            .iter()
                            .any(|&(s0, s1)| s0.is_finite() && s1.is_finite() && s1 > c_lo && s0 < c_hi)
                    },
                );
                let packed_frames: usize = ranges.iter().map(|&(lo, hi)| hi - lo).sum();
                if packed_frames < 6 {
                    return Err("audio sample too short (< 60 ms)".to_string());
                }

                let packed_t_half = (packed_frames + 1) / 2;
                let fs = sample_rate as f64;
                let mut gru_out = Vec::with_capacity(packed_t_half * gru_dim);
                let mut teacher_logits = Vec::with_capacity(packed_frames * 3);

                for &(f_lo, f_hi) in &ranges {
                    let pad_f_lo = f_lo.saturating_sub(OVERLAP_FRAMES);
                    let pad_f_hi = (f_hi + OVERLAP_FRAMES).min(total_frames);
                    let s_lo = (((pad_f_lo as f64) * 0.010 * fs).round() as usize).min(pcm.len());
                    let s_hi = if pad_f_hi >= total_frames {
                        pcm.len()
                    } else {
                        (((pad_f_hi as f64) * 0.010 * fs).round() as usize).min(pcm.len())
                    };
                    let need_f = f_hi - f_lo;
                    let need_m = (need_f + 1) / 2;
                    if s_hi <= s_lo {
                        gru_out.resize(gru_out.len() + need_m * gru_dim, 0.0);
                        teacher_logits.resize(teacher_logits.len() + need_f * 3, 0.0);
                        continue;
                    }
                    let feats = extract_features_v2(&pcm[s_lo..s_hi], sample_rate, Some(profile));
                    let chunk_t = feats.num_frames;
                    let chunk_t_half = (chunk_t + 1) / 2;
                    let (chunk_gru, chunk_logits) =
                        self.base_net.forward_gru_and_logits(&feats.data, chunk_t);
                    let req_cg = chunk_t_half.checked_mul(gru_dim);
                    let req_cl = chunk_t.checked_mul(3);
                    if chunk_t == 0
                        || req_cg.is_none_or(|r| chunk_gru.len() < r)
                        || req_cl.is_none_or(|r| chunk_logits.len() < r)
                    {
                        gru_out.resize(gru_out.len() + need_m * gru_dim, 0.0);
                        teacher_logits.resize(teacher_logits.len() + need_f * 3, 0.0);
                        continue;
                    }

                    let offset_f = f_lo - pad_f_lo;
                    let offset_m = offset_f / 2; // exact because both f_lo and OVERLAP_FRAMES are even
                    let max_f = chunk_t.saturating_sub(1);
                    let max_m = chunk_t_half.saturating_sub(1);

                    for local_f in 0..need_f {
                        let src_f = (offset_f + local_f).min(max_f);
                        teacher_logits.extend_from_slice(&chunk_logits[src_f * 3..(src_f + 1) * 3]);
                    }
                    for local_m in 0..need_m {
                        let src_m = (offset_m + local_m).min(max_m);
                        gru_out.extend_from_slice(&chunk_gru[src_m * gru_dim..(src_m + 1) * gru_dim]);
                    }
                }

                let spans = remap_spans_to_ranges(speech_spans_sec, &ranges);
                let seams = collect_noncontiguous_seams(&ranges);
                (packed_frames, gru_out, teacher_logits, spans, seams)
            };

        let duration = (t_len as f64) * 0.010;
        let t_half = (t_len + 1) / 2;
        debug_assert_eq!(gru_out.len(), t_half * gru_dim);
        debug_assert_eq!(teacher_logits.len(), t_len * 3);

        let mut target_vad = vec![0.0f32; t_len];
        let mut speech_sec = 0.0f64;
        let mut span_count = 0usize;
        for &(s0, s1) in &effective_spans {
            if !s0.is_finite() || !s1.is_finite() || s1 <= s0 {
                continue;
            }
            let c0 = s0.clamp(0.0, duration);
            let c1 = s1.clamp(c0, duration);
            if c1 <= c0 {
                continue;
            }
            speech_sec += c1 - c0;
            span_count += 1;
            let f0 = ((c0 * 100.0).floor() as usize).min(t_len);
            let f1 = ((c1 * 100.0).ceil() as usize).min(t_len);
            for slot in &mut target_vad[f0..f1] {
                *slot = 1.0;
            }
        }

        let mut valid_mask = if self.config.blank_is_silence {
            vec![true; t_len]
        } else {
            target_vad.iter().map(|&v| v > 0.5).collect()
        };

        // Mask ±30 ms (±3 frames) around speech/silence transition edges (skipping non-contiguous seams)
        let mut is_seam = vec![false; t_len];
        for seam in seams {
            if seam < t_len {
                is_seam[seam] = true;
            }
        }
        let mut near_transition = vec![false; t_len];
        let mut transitions = Vec::new();
        for t in 1..t_len {
            if is_seam[t] {
                continue;
            }
            if (target_vad[t] > 0.5) != (target_vad[t - 1] > 0.5) {
                transitions.push(t);
            }
        }
        for edge in transitions {
            let lo = edge.saturating_sub(3);
            let hi = (edge + 3).min(t_len);
            for t in lo..hi {
                valid_mask[t] = false;
                near_transition[t] = true;
            }
        }

        // Guard against 0 negative frames when `blank_is_silence == false`:
        // Mine high-confidence silence/background pseudo-negatives from the frozen teacher
        // (p_vad < 0.12, outside annotated speech spans and transition margins), balanced <= pos_frames.
        if !self.config.blank_is_silence {
            let mut pos_frames = 0usize;
            let mut neg_frames = 0usize;
            for t in 0..t_len {
                if valid_mask[t] {
                    if target_vad[t] > 0.5 {
                        pos_frames += 1;
                    } else {
                        neg_frames += 1;
                    }
                }
            }
            if neg_frames == 0 {
                let mut candidates = Vec::new();
                for t in 0..t_len {
                    if target_vad[t] <= 0.5 && !near_transition[t] {
                        let teacher_p = sigmoid_f32(teacher_logits[t * 3]);
                        if teacher_p < VAD_PSEUDO_NEG_TEACHER_TH {
                            candidates.push(t);
                        }
                    }
                }
                if !candidates.is_empty() {
                    let cap = if pos_frames > 0 {
                        pos_frames
                    } else {
                        (t_len / 4).max(1)
                    };
                    if candidates.len() <= cap {
                        for t in candidates {
                            valid_mask[t] = true;
                        }
                    } else {
                        // Deterministic uniform stride across the recording so both train & val get negatives
                        for i in 0..cap {
                            let t = candidates[(i * candidates.len()) / cap];
                            valid_mask[t] = true;
                        }
                    }
                }
            }
        }

        let valid_frames = valid_mask.iter().filter(|&&v| v).count();
        self.samples.push(VadCachedSample {
            num_frames: t_len,
            t_half,
            gru_dim,
            gru_out,
            teacher_logits,
            target_vad,
            valid_mask,
            speech_sec,
            span_count,
        });

        Ok(SampleStats {
            num_frames: t_len,
            speech_sec,
            phone_boundary_count: 0,
            syl_boundary_count: span_count * 2,
            valid_frames,
        })
    }

    /// Build train/validation split and compute baseline quantized VAD F1 (`0..100`).
    pub fn prepare(&mut self) -> Result<PrepareSummary, String> {
        if self.samples.is_empty() {
            return Err("cannot prepare VadFinetuneSession with 0 samples".to_string());
        }

        self.train_indices.clear();
        self.val_slices.clear();

        let n_samples = self.samples.len();
        let mut train_frames_100 = 0usize;
        let mut val_frames_100 = 0usize;
        let mut train_sample_flags = vec![false; n_samples];
        let mut val_sample_flags = vec![false; n_samples];

        let sample_pos_neg = |s: &VadCachedSample| -> (usize, usize) {
            let mut pos = 0usize;
            let mut neg = 0usize;
            for t in 0..s.num_frames {
                if s.valid_mask[t] {
                    if s.target_vad[t] > 0.5 {
                        pos += 1;
                    } else {
                        neg += 1;
                    }
                }
            }
            (pos, neg)
        };

        let mut balanced_candidates: Vec<usize> = (0..n_samples)
            .filter(|&i| {
                let (pos, neg) = sample_pos_neg(&self.samples[i]);
                pos > 0 && neg > 0
            })
            .collect();
        let mut speech_candidates: Vec<usize> = (0..n_samples)
            .filter(|&i| {
                let (pos, _) = sample_pos_neg(&self.samples[i]);
                pos > 0
            })
            .collect();

        let candidates = if balanced_candidates.len() >= 2 {
            &mut balanced_candidates
        } else {
            &mut speech_candidates
        };

        if n_samples >= 3 && candidates.len() >= 2 {
            // Stratified sample-level holdout (~20%, at least 1 annotated speech sample).
            // Never hold out an empty/unannotated tail file.
            let n_val = (((n_samples as f64) * 0.20).round() as usize)
                .clamp(1, candidates.len() - 1);
            candidates.sort_by_key(|&i| {
                let (pos, neg) = sample_pos_neg(&self.samples[i]);
                ((pos > 0 && neg > 0) as u8, pos, i)
            });

            let mut is_val = vec![false; n_samples];
            for k in 0..n_val {
                let pos = ((k * 2 + 1) * candidates.len()) / (2 * n_val);
                let cand = candidates[pos.min(candidates.len() - 1)];
                is_val[cand] = true;
            }

            for (idx, s) in self.samples.iter().enumerate() {
                if !is_val[idx] {
                    for m in 0..s.t_half {
                        self.train_indices.push((idx, m));
                    }
                    if s.t_half > 0 {
                        train_sample_flags[idx] = true;
                    }
                    train_frames_100 += s.valid_mask.iter().filter(|&&v| v).count();
                } else {
                    let sample_val_frames = s.valid_mask.iter().filter(|&&v| v).count();
                    self.val_slices.push(VadValSlice {
                        sample_idx: idx,
                        m_lo: 0,
                        m_hi: s.t_half,
                    });
                    val_frames_100 += sample_val_frames;
                    if sample_val_frames > 0 {
                        val_sample_flags[idx] = true;
                    }
                }
            }
        } else {
            // 1-2 samples (or < 2 annotated samples): frame-split 50 Hz frames with an adaptive
            // guard gap, strictly ensuring the training sub-range retains positive speech frames
            // (when the sample has speech) and preferring a validation window with both speech & silence.
            let count_50hz_pos_neg =
                |s: &VadCachedSample, m_lo: usize, m_hi: usize| -> (usize, usize) {
                    let f0 = (m_lo * 2).min(s.num_frames);
                    let f1 = (m_hi * 2).min(s.num_frames);
                    let mut p = 0usize;
                    let mut n = 0usize;
                    for f in f0..f1 {
                        if s.valid_mask[f] {
                            if s.target_vad[f] > 0.5 {
                                p += 1;
                            } else {
                                n += 1;
                            }
                        }
                    }
                    (p, n)
                };

            for (idx, s) in self.samples.iter().enumerate() {
                let th = s.t_half;
                let (tot_pos, tot_neg) = sample_pos_neg(s);
                if th < 8 {
                    for m in 0..th {
                        self.train_indices.push((idx, m));
                    }
                    if th > 0 {
                        train_sample_flags[idx] = true;
                    }
                    train_frames_100 += s.valid_mask.iter().filter(|&&v| v).count();
                    continue;
                }

                let val_m = (((th as f64) * 0.20).round().max(4.0) as usize)
                    .min(th / 3)
                    .max(2);
                let guard_m = (th / 8).min(100).min(th.saturating_sub(val_m + 2));
                let small_val_m = (th / 5).clamp(2, val_m);
                let small_guard_m = (guard_m / 2).max(1).min(th.saturating_sub(small_val_m + 2));

                let tail_val_lo = th.saturating_sub(val_m);
                let tail_train_hi = tail_val_lo.saturating_sub(guard_m);

                let head_val_hi = val_m.min(th);
                let head_train_lo = (head_val_hi + guard_m).min(th);

                let compact_val_lo = th.saturating_sub(small_val_m);
                let compact_train_hi = compact_val_lo.saturating_sub(small_guard_m);

                let candidates = [
                    ((0usize, tail_train_hi), (tail_val_lo, th)),
                    ((head_train_lo, th), (0usize, head_val_hi)),
                    ((0usize, compact_train_hi), (compact_val_lo, th)),
                ];

                let mut chosen_split: Option<((usize, usize), (usize, usize), usize)> = None;
                for &(tr, vl) in &candidates {
                    if tr.1 <= tr.0 || vl.1 <= vl.0 {
                        continue;
                    }
                    let (tr_p, tr_n) = count_50hz_pos_neg(s, tr.0, tr.1);
                    let (vl_p, vl_n) = count_50hz_pos_neg(s, vl.0, vl.1);
                    if tr_p + tr_n == 0 || vl_p + vl_n == 0 {
                        continue;
                    }
                    if tot_pos > 0 && tr_p == 0 {
                        continue;
                    }
                    let quality = ((vl_p > 0 && vl_n > 0) as usize) * 8
                        + ((vl_p > 0) as usize) * 4
                        + ((tot_neg == 0 || tr_n > 0) as usize) * 2;
                    if chosen_split.map_or(true, |(_, _, bq)| quality > bq) {
                        chosen_split = Some((tr, vl, quality));
                    }
                }

                let Some(((tr_lo, tr_hi), (val_lo, val_hi), _)) = chosen_split else {
                    for m in 0..th {
                        self.train_indices.push((idx, m));
                    }
                    if th > 0 {
                        train_sample_flags[idx] = true;
                    }
                    train_frames_100 += s.valid_mask.iter().filter(|&&v| v).count();
                    continue;
                };

                for m in tr_lo..tr_hi {
                    self.train_indices.push((idx, m));
                }
                if tr_hi > tr_lo {
                    train_sample_flags[idx] = true;
                }
                let f_tr_lo = (tr_lo * 2).min(s.num_frames);
                let f_tr_hi = (tr_hi * 2).min(s.num_frames);
                train_frames_100 += s.valid_mask[f_tr_lo..f_tr_hi]
                    .iter()
                    .filter(|&&v| v)
                    .count();

                self.val_slices.push(VadValSlice {
                    sample_idx: idx,
                    m_lo: val_lo,
                    m_hi: val_hi,
                });
                let f_val_lo = (val_lo * 2).min(s.num_frames);
                let f_val_hi = (val_hi * 2).min(s.num_frames);
                let sample_val_frames = s.valid_mask[f_val_lo..f_val_hi]
                    .iter()
                    .filter(|&&v| v)
                    .count();
                val_frames_100 += sample_val_frames;
                if sample_val_frames > 0 {
                    val_sample_flags[idx] = true;
                }
            }
        }

        if self.train_indices.is_empty() {
            return Err("no training frames available after train/validation split".to_string());
        }

        let train_samples = train_sample_flags.iter().filter(|&&v| v).count();
        // Count only dedicated validation samples so intra-sample frame splits never inflate
        // `train_samples + val_samples` above `total_samples`.
        let val_samples = (0..n_samples)
            .filter(|&i| val_sample_flags[i] && !train_sample_flags[i])
            .count();
        self.train_frames_count = train_frames_100;
        self.val_frames_count = val_frames_100;

        let (before_score, init_val_loss) =
            if self.val_slices.is_empty() || self.val_frames_count == 0 {
                (0.0, f64::INFINITY)
            } else {
                self.evaluate_heads(&self.init_heads)
            };
        let speech_sec: f64 = self.samples.iter().map(|s| s.speech_sec).sum();

        self.before_score = before_score;
        self.best_val_score = before_score;
        self.best_val_loss = init_val_loss;
        self.cur_heads = self.init_heads.clone();
        self.best_heads = self.init_heads.clone();
        self.current_epoch = 0;
        self.prepared = true;

        let boundary_count: usize = self.samples.iter().map(|s| s.span_count * 2).sum();

        Ok(PrepareSummary {
            total_samples: n_samples,
            train_samples,
            val_samples,
            train_frames: self.train_frames_count,
            val_frames: self.val_frames_count,
            total_epochs: self.total_epochs,
            before_score,
            speech_sec,
            boundary_count,
            train_phone_active: false,
            train_syl_active: false,
        })
    }

    fn evaluate_heads(&self, heads: &VadHeadWeightsF32) -> (f64, f64) {
        if self.val_slices.is_empty() {
            return (0.0, f64::INFINITY);
        }

        let c_mid = heads.head_hid.c_out;
        let mut z_mid = vec![0.0f32; c_mid];
        let mut h_mid = vec![0.0f32; c_mid];
        let mut y = [0.0f32; 6];

        let mut tp = 0usize;
        let mut fp = 0usize;
        let mut fn_cnt = 0usize;
        let mut tn = 0usize;
        let mut val_loss_sum = 0.0f64;
        let mut val_loss_cnt = 0usize;

        // Teacher-anchored fallback stats on unlabeled & labeled frames in case a validation slice
        // has 0 explicit negatives OR 0 explicit positives (pure silence), preventing fake 100% F1
        // or 100% specificity scores on collapsed constant heads.
        let mut teacher_neg_tn = 0usize;
        let mut teacher_neg_total = 0usize;
        let mut teacher_pos_tp = 0usize;
        let mut teacher_pos_total = 0usize;
        let mut unlabeled_kd_loss_sum = 0.0f64;
        let mut unlabeled_kd_cnt = 0usize;
        let mut all_kd_loss_sum = 0.0f64;
        let mut all_kd_cnt = 0usize;

        for slice in &self.val_slices {
            let s = &self.samples[slice.sample_idx];
            for m in slice.m_lo..slice.m_hi.min(s.t_half) {
                let x = &s.gru_out[m * s.gru_dim..(m + 1) * s.gru_dim];
                pw_head_forward_frame(x, &heads.head_hid, &heads.head_out, &mut z_mid, &mut h_mid, &mut y);

                for sub in 0..2 {
                    let f = m * 2 + sub;
                    if f >= s.num_frames {
                        continue;
                    }
                    let logit_vad = y[sub * 3];
                    let teacher_z = s.teacher_logits[f * 3];
                    let teacher_p = sigmoid_f32(teacher_z);
                    let (l_kd, _) = bce_with_logits_and_grad(logit_vad, teacher_p);
                    let dz = logit_vad - teacher_z;
                    all_kd_loss_sum += (l_kd + 0.10 * dz * dz) as f64;
                    all_kd_cnt += 1;

                    if !s.valid_mask[f] {
                        unlabeled_kd_loss_sum += l_kd as f64;
                        unlabeled_kd_cnt += 1;
                        if s.target_vad[f] <= 0.5 && teacher_p < 0.5 {
                            teacher_neg_total += 1;
                            if logit_vad < 0.0 {
                                teacher_neg_tn += 1;
                            }
                        } else if teacher_p >= 0.5 {
                            teacher_pos_total += 1;
                            if logit_vad >= 0.0 {
                                teacher_pos_tp += 1;
                            }
                        }
                        continue;
                    }
                    let target = s.target_vad[f];
                    let (lv, _) = focal_bce_loss_and_grad(logit_vad, target, 1.5, 1.0);
                    val_loss_sum += lv as f64;
                    val_loss_cnt += 1;

                    let pred_pos = logit_vad >= 0.0; // p_vad >= 0.50
                    let gt_pos = target > 0.5;
                    match (pred_pos, gt_pos) {
                        (true, true) => tp += 1,
                        (true, false) => fp += 1,
                        (false, true) => fn_cnt += 1,
                        (false, false) => tn += 1,
                    }
                }
            }
        }

        let gt_pos_total = tp + fn_cnt;
        let gt_neg_total = tn + fp;

        if val_loss_cnt == 0 {
            return (0.0, f64::INFINITY);
        }

        let mut mean_loss = val_loss_sum / (val_loss_cnt as f64);

        let score = if gt_pos_total > 0 && gt_neg_total > 0 {
            // Standard non-degenerate VAD F1
            f1_percent(tp, tp + fp, gt_pos_total)
        } else if gt_pos_total > 0 && gt_neg_total == 0 {
            // Degenerate 0-negative validation slice: anchor loss to frozen teacher on unlabeled
            // frames and score with balanced accuracy (or teacher-anchored loss score) instead of fake 100% F1.
            if unlabeled_kd_cnt > 0 {
                let kd_mean = unlabeled_kd_loss_sum / (unlabeled_kd_cnt as f64);
                mean_loss = 0.5 * mean_loss + 0.5 * kd_mean;
            }
            if teacher_neg_total > 0 {
                let recall = (tp as f64) / (gt_pos_total as f64);
                let teacher_spec = (teacher_neg_tn as f64) / (teacher_neg_total as f64);
                0.5 * (recall + teacher_spec) * 95.0
            } else {
                ((-mean_loss).exp() * 95.0).clamp(0.0, 95.0)
            }
        } else if gt_neg_total > 0 {
            // Degenerate 0-positive (pure-silence) validation slice: NEVER award 100.0 to an
            // all-silence / all-zero collapsed head! Anchor to teacher KD + logit calibration
            // and penalize dead zero-weight VAD rows.
            if all_kd_cnt > 0 {
                let kd_mean = all_kd_loss_sum / (all_kd_cnt as f64);
                mean_loss = 0.5 * mean_loss + 0.5 * kd_mean;
            }
            let c_mid = heads.head_out.c_in;
            let vad_w_sq: f64 = heads.head_out.weights[0..c_mid]
                .iter()
                .chain(heads.head_out.weights[3 * c_mid..4 * c_mid].iter())
                .map(|&w| (w as f64) * (w as f64))
                .sum();
            let hid_w_sq: f64 = heads
                .head_hid
                .weights
                .iter()
                .map(|&w| (w as f64) * (w as f64))
                .sum();
            let collapse_factor = if vad_w_sq < 1e-10 || hid_w_sq < 1e-10 {
                0.45
            } else {
                1.0
            };
            let spec = (tn as f64) / (gt_neg_total as f64);
            if teacher_pos_total > 0 {
                let teacher_rec = (teacher_pos_tp as f64) / (teacher_pos_total as f64);
                0.5 * (spec + teacher_rec) * 95.0 * collapse_factor
            } else {
                (spec * (-mean_loss).exp() * 95.0 * collapse_factor).clamp(0.0, 95.0)
            }
        } else {
            0.0
        };

        (score.clamp(0.0, 100.0), mean_loss)
    }

    /// Execute one epoch training `head_hid (128->64 ReLU6)` + `head_out (64->6)` with
    /// Focal BCE + Soft Dice on `p_vad` + Teacher KD (`0.35`) on `obstruent` & `stop_cl`
    /// + L2 anchor to `W0` + AdamW.
    pub fn step_epoch(&mut self) -> Result<EpochStepMetrics, String> {
        if !self.prepared {
            return Err("prepare() must be called before step_epoch()".to_string());
        }
        if self.current_epoch >= self.total_epochs {
            return Ok(EpochStepMetrics {
                epoch: self.current_epoch,
                total_epochs: self.total_epochs,
                train_loss: 0.0,
                val_score: self.best_val_score,
                best_val_score: self.best_val_score,
                is_best: false,
                done: true,
            });
        }

        const BATCH_50HZ: usize = 256; // 512 frames @ 100 Hz per mini-batch
        const MAX_M_PER_EPOCH: usize = 8_000;
        const JITTER_AMP: f32 = 0.015;
        const FOCAL_GAMMA: f32 = 1.5;
        const DICE_WEIGHT: f32 = 0.35;
        const KD_AUX_WEIGHT: f32 = 0.35;
        const KD_UNLABELED_VAD_WEIGHT: f32 = 0.20;
        const GRAD_CLIP: f32 = 5.0;

        let lr = scheduled_lr(self.base_lr, self.current_epoch, self.total_epochs);
        let mut order = self.train_indices.clone();
        self.rng.shuffle(&mut order);
        if order.len() > MAX_M_PER_EPOCH {
            order.truncate(MAX_M_PER_EPOCH);
        }

        let gru_dim = self.cur_heads.head_hid.c_in;
        let c_mid = self.cur_heads.head_hid.c_out;
        let mut g_hid = LayerGrads::zeros_like(&self.cur_heads.head_hid);
        let mut g_out = LayerGrads::zeros_like(&self.cur_heads.head_out);
        let mut dh_scratch = vec![0.0f32; c_mid];

        let mut loss_sum = 0.0f64;
        let mut loss_cnt = 0usize;

        // Per-batch cached activations for joint Focal BCE + Soft Dice backward
        let mut batch_x = Vec::with_capacity(BATCH_50HZ * gru_dim);
        let mut batch_z = Vec::with_capacity(BATCH_50HZ * c_mid);
        let mut batch_h = Vec::with_capacity(BATCH_50HZ * c_mid);
        let mut batch_y = Vec::with_capacity(BATCH_50HZ * 6);
        let mut batch_dy = Vec::with_capacity(BATCH_50HZ * 6);
        let mut vad_logits = Vec::with_capacity(BATCH_50HZ * 2);
        let mut vad_targets = Vec::with_capacity(BATCH_50HZ * 2);
        let mut vad_valid = Vec::with_capacity(BATCH_50HZ * 2);
        let mut vad_dice_grads = Vec::with_capacity(BATCH_50HZ * 2);

        for batch in order.chunks(BATCH_50HZ) {
            let bn = batch.len();
            g_hid.zero_out();
            g_out.zero_out();

            batch_x.clear();
            batch_z.resize(bn * c_mid, 0.0);
            batch_h.resize(bn * c_mid, 0.0);
            batch_y.resize(bn * 6, 0.0);
            batch_dy.fill(0.0);
            batch_dy.resize(bn * 6, 0.0);
            vad_logits.clear();
            vad_targets.clear();
            vad_valid.clear();

            let mut active_100hz = 0usize;

            // Forward pass across mini-batch
            for (bi, &(s_idx, m)) in batch.iter().enumerate() {
                let s = &self.samples[s_idx];
                let src = &s.gru_out[m * gru_dim..(m + 1) * gru_dim];
                let x_start = batch_x.len();
                batch_x.extend_from_slice(src);
                for v in &mut batch_x[x_start..x_start + gru_dim] {
                    *v += self.rng.next_signed_f32() * JITTER_AMP;
                }

                pw_head_forward_frame(
                    &batch_x[x_start..x_start + gru_dim],
                    &self.cur_heads.head_hid,
                    &self.cur_heads.head_out,
                    &mut batch_z[bi * c_mid..(bi + 1) * c_mid],
                    &mut batch_h[bi * c_mid..(bi + 1) * c_mid],
                    &mut batch_y[bi * 6..(bi + 1) * 6],
                );

                for sub in 0..2 {
                    let f = m * 2 + sub;
                    if f < s.num_frames {
                        active_100hz += 1;
                        vad_logits.push(batch_y[bi * 6 + sub * 3]);
                        vad_targets.push(s.target_vad[f]);
                        vad_valid.push(s.valid_mask[f]);
                    } else {
                        vad_logits.push(0.0);
                        vad_targets.push(0.0);
                        vad_valid.push(false);
                    }
                }
            }

            if active_100hz == 0 {
                continue;
            }
            let inv_f = 1.0 / (active_100hz as f32);

            // Soft Dice on valid p_vad frames in this mini-batch
            vad_dice_grads.clear();
            vad_dice_grads.resize(bn * 2, 0.0);
            let dice_loss = soft_dice_loss_and_grads(
                &vad_logits,
                &vad_targets,
                &vad_valid,
                &mut vad_dice_grads,
                DICE_WEIGHT,
            );
            // Weight batch Dice loss by `active_100hz` so `loss_sum / loss_cnt` matches the exact
            // objective `mean_frame_loss + DICE_WEIGHT * L_dice` whose gradient is applied below.
            let dice_term = (dice_loss as f64) * (active_100hz as f64);
            if dice_term.is_finite() {
                loss_sum += dice_term;
            }

            // Assemble per-channel gradients and run analytical backward
            for (bi, &(s_idx, m)) in batch.iter().enumerate() {
                let s = &self.samples[s_idx];
                let y_row = &batch_y[bi * 6..(bi + 1) * 6];
                let dy_row = &mut batch_dy[bi * 6..(bi + 1) * 6];
                dy_row.fill(0.0);

                for sub in 0..2 {
                    let f = m * 2 + sub;
                    if f >= s.num_frames {
                        continue;
                    }
                    let base_c = sub * 3;
                    let t_row = &s.teacher_logits[f * 3..(f + 1) * 3];

                    // Channel 0: p_vad
                    if s.valid_mask[f] {
                        let (l_f, g_f) =
                            focal_bce_loss_and_grad(y_row[base_c], s.target_vad[f], FOCAL_GAMMA, 1.0);
                        if l_f.is_finite() {
                            loss_sum += l_f as f64;
                            loss_cnt += 1;
                        }
                        dy_row[base_c] = g_f * inv_f + vad_dice_grads[bi * 2 + sub];
                    } else {
                        // Anchor unlabeled/edge frames to teacher p_vad to avoid drift
                        let tp = sigmoid_f32(t_row[0]);
                        let (l_kd, g_kd) = bce_with_logits_and_grad(y_row[base_c], tp);
                        let kd_term = (KD_UNLABELED_VAD_WEIGHT * l_kd) as f64;
                        if kd_term.is_finite() {
                            loss_sum += kd_term;
                            loss_cnt += 1;
                        }
                        dy_row[base_c] = KD_UNLABELED_VAD_WEIGHT * g_kd * inv_f;
                    }

                    // Channels 1 & 2: obstruent & stop_cl Teacher KD (0.35)
                    for aux in 1..=2 {
                        let z_cur = y_row[base_c + aux];
                        let z_tea = t_row[aux];
                        let p_tea = sigmoid_f32(z_tea);
                        let (l_bce, g_bce) = bce_with_logits_and_grad(z_cur, p_tea);
                        let diff = z_cur - z_tea;
                        let l_mse = 0.15 * 0.5 * diff * diff;
                        let g_mse = 0.15 * diff;
                        let aux_term = (KD_AUX_WEIGHT * (l_bce + l_mse)) as f64;
                        if aux_term.is_finite() {
                            loss_sum += aux_term;
                        }
                        dy_row[base_c + aux] = KD_AUX_WEIGHT * (g_bce + g_mse) * inv_f;
                    }
                }

                pw_head_backward_frame(
                    &batch_x[bi * gru_dim..(bi + 1) * gru_dim],
                    &self.cur_heads.head_out,
                    &batch_z[bi * c_mid..(bi + 1) * c_mid],
                    &batch_h[bi * c_mid..(bi + 1) * c_mid],
                    dy_row,
                    &mut g_hid,
                    &mut g_out,
                    &mut dh_scratch,
                );
            }

            if clip_two_layer_grads(&mut g_hid, &mut g_out, GRAD_CLIP) {
                self.adam_hid.apply_step(
                    &mut self.cur_heads.head_hid,
                    Some(&self.init_heads.head_hid),
                    &g_hid,
                    lr,
                    self.l2_anchor,
                );
                self.adam_out.apply_step(
                    &mut self.cur_heads.head_out,
                    Some(&self.init_heads.head_out),
                    &g_out,
                    lr,
                    self.l2_anchor,
                );
            }
        }

        self.current_epoch += 1;
        let train_loss = if loss_cnt > 0 {
            (loss_sum / (loss_cnt as f64)) as f32
        } else {
            0.0
        };

        let no_val = self.val_slices.is_empty() || self.val_frames_count == 0;
        let (val_score, val_loss) = if no_val {
            (0.0, train_loss as f64)
        } else {
            self.evaluate_heads(&self.cur_heads)
        };
        let heads_ok = self.cur_heads.all_finite() && val_score.is_finite();
        let is_best = heads_ok
            && if no_val {
                val_loss.is_finite() && val_loss < self.best_val_loss
            } else {
                val_score > self.best_val_score + 1e-6
                    || ((val_score - self.best_val_score).abs() <= 1e-6
                        && val_loss.is_finite()
                        && val_loss < self.best_val_loss)
            };
        if is_best {
            self.best_val_score = val_score;
            self.best_val_loss = val_loss;
            self.best_heads = self.cur_heads.clone();
        }

        Ok(EpochStepMetrics {
            epoch: self.current_epoch,
            total_epochs: self.total_epochs,
            train_loss,
            val_score,
            best_val_score: self.best_val_score,
            is_best,
            done: self.current_epoch >= self.total_epochs,
        })
    }

    /// Re-quantize `best_heads` into a valid `.tgnn v2` binary, round-trip verify with
    /// `VadNetV2::from_bytes`, and compute the honest post-quantization `after_score`.
    pub fn finish(&self, model_tag: &str) -> Result<FinetuneOutput, String> {
        if !self.prepared {
            return Err("prepare() must be called before finish()".to_string());
        }
        if !self.best_heads.all_finite() {
            return Err("cannot export VadNetV2: finetuned head weights/biases contain non-finite values".to_string());
        }

        let tgnn_bytes = self
            .base_net
            .try_clone_with_updated_heads_to_bytes(&self.best_heads, model_tag)
            .map_err(|e| e.to_string())?;
        let quantized_net = VadNetV2::from_bytes(&tgnn_bytes).map_err(|e| e.to_string())?;
        let quantized_heads = quantized_net
            .extract_head_weights_f32()
            .map_err(|e| e.to_string())?;
        let (after_score, _) = self.evaluate_heads(&quantized_heads);

        let speech_sec: f64 = self.samples.iter().map(|s| s.speech_sec).sum();
        let boundary_count: usize = self.samples.iter().map(|s| s.span_count * 2).sum();

        Ok(FinetuneOutput {
            tgnn_bytes,
            before_score: self.before_score,
            after_score,
            speech_sec,
            boundary_count,
            file_count: self.samples.len(),
            improved: after_score > self.before_score + 1e-4,
        })
    }
}

// =========================================================================
// Unit Tests
// =========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nn::{
        active_models_info, active_seg2_net, active_vad2_net, builtin_seg2_net, builtin_vad2_net,
        inspect_tgnn_bytes, reset_active_seg2_model, reset_active_vad2_model,
        set_active_seg2_model_bytes, set_active_vad2_model_bytes, FEATURE_DIM_V2,
    };
    use std::f64::consts::TAU;

    fn synth_alternating_speech(
        sample_rate: u32,
        duration_sec: f64,
        seed: u64,
    ) -> (Vec<f32>, Vec<(f64, f64)>, Vec<f64>, Vec<f64>) {
        let n = (sample_rate as f64 * duration_sec).round() as usize;
        let fs = sample_rate as f64;
        let mut rng = DetRng::new(seed);
        let mut pcm = vec![0.0f32; n];
        // Tiny background floor
        for slot in &mut pcm {
            *slot = rng.next_signed_f32() * 0.001;
        }

        // Repeat CV syllable pattern every 0.45s: [0.06s fricative] + [0.18s harmonic vowel] + [0.21s pause]
        let mut spans = Vec::new();
        let mut syl_bounds = Vec::new();
        let mut phone_bounds = Vec::new();

        let mut t_cur = 0.25f64;
        let mut idx = 0usize;
        while t_cur + 0.30 < duration_sec {
            let t_cons_start = t_cur;
            let t_vowel_start = t_cur + 0.07;
            let t_end = t_cur + 0.25;
            spans.push((t_cons_start, t_end));
            syl_bounds.push(t_cons_start);
            syl_bounds.push(t_end);
            phone_bounds.push(t_cons_start);
            phone_bounds.push(t_vowel_start);
            phone_bounds.push(t_end);

            let f0 = 145.0 + ((idx % 4) as f64) * 20.0;
            let s0 = (t_cons_start * fs) as usize;
            let s_mid = (t_vowel_start * fs) as usize;
            let s1 = ((t_end * fs) as usize).min(n);

            let mut prev_n = 0.0f32;
            for i in s0..s_mid.min(n) {
                let n0 = rng.next_signed_f32();
                // High-passed fricative noise
                pcm[i] += (n0 - 0.88 * prev_n) * 0.16;
                prev_n = n0;
            }
            for i in s_mid.min(n)..s1 {
                let t = (i as f64) / fs;
                let env = ((t - t_vowel_start) / 0.012)
                    .min(1.0)
                    .min(((t_end - t) / 0.015).min(1.0));
                let v = 0.42 * (TAU * f0 * t).sin()
                    + 0.28 * (TAU * 3.0 * f0 * t).sin()
                    + 0.18 * (TAU * 5.0 * f0 * t).sin()
                    + 0.10 * (TAU * 9.0 * f0 * t).sin();
                pcm[i] += (v * env * 0.55) as f32;
            }

            t_cur += 0.45;
            idx += 1;
        }

        (pcm, spans, phone_bounds, syl_bounds)
    }

    #[test]
    fn test_seg_v2_and_vad_v2_tgnn_roundtrip_serialization_parity() {
        let (pcm, _, _, _) = synth_alternating_speech(16_000, 1.2, 0x1111_2222);
        let feats = extract_features_v2(&pcm, 16_000, None);
        let t_len = feats.num_frames;
        assert!(t_len >= 100);
        assert_eq!(feats.data.len(), t_len * FEATURE_DIM_V2);

        // 1. SegNetV2 round-trip parity (< 1e-4 max logit diff)
        let seg_orig = builtin_seg2_net();
        let (trunk, orig_logits) = seg_orig.forward_trunk_and_logits(&feats.data, t_len);
        assert_eq!(trunk.len(), t_len * (seg_orig.header.hidden_dim as usize));
        assert_eq!(orig_logits.len(), t_len * SEG_V2_OUT_DIM);

        let seg_heads = seg_orig
            .extract_head_weights_f32()
            .expect("extract SegNetV2 heads");
        let seg_bytes = seg_orig.clone_with_updated_heads_to_bytes(&seg_heads, "seg-rt-test");
        let seg_meta = inspect_tgnn_bytes(&seg_bytes).expect("inspect SegNetV2 bytes");
        assert_eq!(seg_meta.kind, "seg");
        assert_eq!(seg_meta.model_tag, "seg-rt-test");

        let seg_reloaded = SegNetV2::from_bytes(&seg_bytes).expect("parse round-tripped SegNetV2");
        let rt_logits = seg_reloaded.forward_features(&feats.data, t_len);
        let mut max_seg_diff = 0.0f32;
        for (&a, &b) in orig_logits.iter().zip(rt_logits.iter()) {
            max_seg_diff = max_seg_diff.max((a - b).abs());
        }
        assert!(
            max_seg_diff < 1e-4,
            "SegNetV2 round-trip max logit diff = {max_seg_diff:.3e} >= 1e-4"
        );

        // 2. VadNetV2 round-trip parity (< 1e-4 max logit diff)
        let vad_orig = builtin_vad2_net();
        let (gru_out, vad_orig_logits) = vad_orig.forward_gru_and_logits(&feats.data, t_len);
        assert_eq!(gru_out.len(), ((t_len + 1) / 2) * 128);
        assert_eq!(vad_orig_logits.len(), t_len * 3);

        let vad_heads = vad_orig
            .extract_head_weights_f32()
            .expect("extract VadNetV2 heads");
        let vad_bytes = vad_orig.clone_with_updated_heads_to_bytes(&vad_heads, "vad-rt-test");
        let vad_meta = inspect_tgnn_bytes(&vad_bytes).expect("inspect VadNetV2 bytes");
        assert_eq!(vad_meta.kind, "vad");
        assert_eq!(vad_meta.model_tag, "vad-rt-test");

        let vad_reloaded = VadNetV2::from_bytes(&vad_bytes).expect("parse round-tripped VadNetV2");
        let vad_rt_logits = vad_reloaded.forward_features(&feats.data, t_len);
        let mut max_vad_diff = 0.0f32;
        for (&a, &b) in vad_orig_logits.iter().zip(vad_rt_logits.iter()) {
            max_vad_diff = max_vad_diff.max((a - b).abs());
        }
        assert!(
            max_vad_diff < 1e-4,
            "VadNetV2 round-trip max logit diff = {max_vad_diff:.3e} >= 1e-4"
        );
    }

    #[test]
    fn test_finite_difference_gradient_check_conv1d_k3_relu6_pw_head() {
        // Small deterministic Conv1d(k=3) + ReLU6 + PW head for exact numerical gradient verification
        let mut rng = DetRng::new(0xABCD_EF01_2345_6789);
        let t_len = 7usize;
        let c_in = 6usize;
        let c_mid = 5usize;
        let c_out = 2usize;

        let trunk: Vec<f32> = (0..t_len * c_in)
            .map(|_| rng.next_signed_f32() * 0.8)
            .collect();
        let targets: Vec<f32> = (0..t_len * c_out)
            .map(|i| if i % 3 == 0 { 0.85 } else { 0.10 })
            .collect();
        let teacher_logits: Vec<f32> = (0..t_len * c_out)
            .map(|_| rng.next_signed_f32() * 0.7)
            .collect();

        let l0 = LayerWeightsF32 {
            c_in,
            c_out: c_mid,
            kernel: 3,
            weights: (0..c_mid * 3 * c_in)
                .map(|_| rng.next_signed_f32() * 0.15)
                .collect(),
            // Exercise all 3 ReLU6 regions (active (0,6), dead <0, saturated >6) strictly away from kinks 0 and 6
            biases: (0..c_mid)
                .map(|o| match o {
                    0 => -2.0,
                    1 => 8.0,
                    _ => 2.5 + rng.next_signed_f32() * 0.4,
                })
                .collect(),
        };
        let l1 = LayerWeightsF32 {
            c_in: c_mid,
            c_out,
            kernel: 1,
            weights: (0..c_out * c_mid)
                .map(|_| rng.next_signed_f32() * 0.25)
                .collect(),
            biases: (0..c_out).map(|_| rng.next_signed_f32() * 0.2).collect(),
        };

        // Run production f32 forward + analytical backward
        let mut an_g0 = LayerGrads::zeros_like(&l0);
        let mut an_g1 = LayerGrads::zeros_like(&l1);
        {
            let mut patch = vec![0.0f32; 3 * c_in];
            let mut z = vec![0.0f32; c_mid];
            let mut h = vec![0.0f32; c_mid];
            let mut dh = vec![0.0f32; c_mid];
            let mut y = vec![0.0f32; c_out];
            let mut dy = vec![0.0f32; c_out];
            for t in 0..t_len {
                fill_conv_k3_patch(&trunk, t_len, c_in, t, 0.0, None, &mut patch);
                conv_k3_head_forward_frame(&patch, &l0, &l1, &mut z, &mut h, &mut y);
                for m in 0..c_out {
                    let tgt = targets[t * c_out + m];
                    let tp = sigmoid_f32(teacher_logits[t * c_out + m]);
                    let (_, gs) = focal_bce_loss_and_grad(y[m], tgt, 1.5, 4.0);
                    let (_, gk) = bce_with_logits_and_grad(y[m], tp);
                    dy[m] = gs + 0.25 * gk;
                }
                conv_k3_head_backward_frame(
                    &patch, &l1, &z, &h, &dy, &mut an_g0, &mut an_g1, &mut dh,
                );
            }
        }

        // High-precision f64 loss oracle for cancellation-free central finite differences (eps = 1e-6)
        let mut w0_64: Vec<f64> = l0.weights.iter().map(|&v| v as f64).collect();
        let mut b0_64: Vec<f64> = l0.biases.iter().map(|&v| v as f64).collect();
        let mut w1_64: Vec<f64> = l1.weights.iter().map(|&v| v as f64).collect();
        let mut b1_64: Vec<f64> = l1.biases.iter().map(|&v| v as f64).collect();
        let eval_f64 = |w0: &[f64], b0: &[f64], w1: &[f64], b1: &[f64]| -> f64 {
            let row0 = 3 * c_in;
            let mut patch = vec![0.0f64; row0];
            let mut h = vec![0.0f64; c_mid];
            let mut total = 0.0f64;
            for t in 0..t_len {
                let t0 = t.saturating_sub(1);
                let t1 = t;
                let t2 = (t + 1).min(t_len - 1);
                for ci in 0..c_in {
                    patch[ci] = trunk[t0 * c_in + ci] as f64;
                    patch[c_in + ci] = trunk[t1 * c_in + ci] as f64;
                    patch[2 * c_in + ci] = trunk[t2 * c_in + ci] as f64;
                }
                for o in 0..c_mid {
                    let mut z = b0[o];
                    for j in 0..row0 {
                        z += w0[o * row0 + j] * patch[j];
                    }
                    h[o] = z.clamp(0.0, 6.0);
                }
                for m in 0..c_out {
                    let mut y = b1[m];
                    for o in 0..c_mid {
                        y += w1[m * c_mid + o] * h[o];
                    }
                    let tgt = targets[t * c_out + m] as f64;
                    let tp = 1.0 / (1.0 + (-(teacher_logits[t * c_out + m] as f64)).exp());
                    let p = 1.0 / (1.0 + (-y).exp());
                    let bce_s = y.max(0.0) - y * tgt + (-y.abs()).exp().ln_1p();
                    let w_pos = 1.0 + (4.0 - 1.0) * tgt;
                    let l_sup = w_pos * (p - tgt).abs().powf(1.5) * bce_s;
                    let bce_k = y.max(0.0) - y * tp + (-y.abs()).exp().ln_1p();
                    total += l_sup + 0.25 * bce_k;
                }
            }
            total
        };

        let eps = 1e-6f64;
        let mut max_rel_err = 0.0f64;
        let mut worst_info = String::new();
        let mut record_err = |tag: &str, idx: usize, num: f64, ana: f64| {
            let rel = (num - ana).abs() / (num.abs().max(ana.abs()).max(1e-5));
            if rel > max_rel_err {
                max_rel_err = rel;
                worst_info = format!(
                    "{tag}[{idx}]: num={num:.6e}, ana={ana:.6e}, abs={:.3e}, rel={rel:.3e}",
                    (num - ana).abs()
                );
            }
        };

        // Check every single parameter of l0.weights, l0.biases, l1.weights, l1.biases!
        for idx in 0..w0_64.len() {
            let orig = w0_64[idx];
            w0_64[idx] = orig + eps;
            let lp = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            w0_64[idx] = orig - eps;
            let lm = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            w0_64[idx] = orig;
            record_err("l0.w", idx, (lp - lm) / (2.0 * eps), an_g0.dw[idx] as f64);
        }
        for idx in 0..b0_64.len() {
            let orig = b0_64[idx];
            b0_64[idx] = orig + eps;
            let lp = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            b0_64[idx] = orig - eps;
            let lm = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            b0_64[idx] = orig;
            record_err("l0.b", idx, (lp - lm) / (2.0 * eps), an_g0.db[idx] as f64);
        }
        for idx in 0..w1_64.len() {
            let orig = w1_64[idx];
            w1_64[idx] = orig + eps;
            let lp = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            w1_64[idx] = orig - eps;
            let lm = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            w1_64[idx] = orig;
            record_err("l1.w", idx, (lp - lm) / (2.0 * eps), an_g1.dw[idx] as f64);
        }
        for idx in 0..b1_64.len() {
            let orig = b1_64[idx];
            b1_64[idx] = orig + eps;
            let lp = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            b1_64[idx] = orig - eps;
            let lm = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            b1_64[idx] = orig;
            record_err("l1.b", idx, (lp - lm) / (2.0 * eps), an_g1.db[idx] as f64);
        }

        assert!(
            max_rel_err < 1e-3,
            "Conv1d(k=3)+ReLU6+PW finite-diff gradient max_rel_err={max_rel_err:.3e} >= 1e-3 ({worst_info})"
        );
    }

    #[test]
    fn test_finite_difference_gradient_check_vad_pw_head_and_soft_dice() {
        let mut rng = DetRng::new(0x7777_8888_9999_AAAA);
        let m_len = 6usize;
        let c_in = 8usize;
        let c_mid = 5usize;
        let c_out = 6usize;

        let gru: Vec<f32> = (0..m_len * c_in)
            .map(|_| rng.next_signed_f32() * 0.7)
            .collect();
        let targets: Vec<f32> = (0..m_len * 2)
            .map(|i| if i % 2 == 0 { 1.0 } else { 0.0 })
            .collect();
        let valid: Vec<bool> = vec![true; m_len * 2];

        let l0 = LayerWeightsF32 {
            c_in,
            c_out: c_mid,
            kernel: 1,
            weights: (0..c_mid * c_in)
                .map(|_| rng.next_signed_f32() * 0.15)
                .collect(),
            // Exercise all 3 ReLU6 regions (active (0,6), dead <0, saturated >6) strictly away from kinks 0 and 6
            biases: (0..c_mid)
                .map(|o| match o {
                    0 => -2.0,
                    1 => 8.0,
                    _ => 2.5 + rng.next_signed_f32() * 0.3,
                })
                .collect(),
        };
        let l1 = LayerWeightsF32 {
            c_in: c_mid,
            c_out,
            kernel: 1,
            weights: (0..c_out * c_mid)
                .map(|_| rng.next_signed_f32() * 0.25)
                .collect(),
            biases: (0..c_out).map(|_| rng.next_signed_f32() * 0.2).collect(),
        };

        // Production f32 forward + analytical backward
        let mut an_g0 = LayerGrads::zeros_like(&l0);
        let mut an_g1 = LayerGrads::zeros_like(&l1);
        {
            let mut zs = vec![0.0f32; m_len * c_mid];
            let mut hs = vec![0.0f32; m_len * c_mid];
            let mut ys = vec![0.0f32; m_len * c_out];
            let mut vad_l = Vec::with_capacity(m_len * 2);
            for m in 0..m_len {
                pw_head_forward_frame(
                    &gru[m * c_in..(m + 1) * c_in],
                    &l0,
                    &l1,
                    &mut zs[m * c_mid..(m + 1) * c_mid],
                    &mut hs[m * c_mid..(m + 1) * c_mid],
                    &mut ys[m * c_out..(m + 1) * c_out],
                );
                vad_l.push(ys[m * c_out]);
                vad_l.push(ys[m * c_out + 3]);
            }
            let mut dice_g = vec![0.0f32; m_len * 2];
            let _ = soft_dice_loss_and_grads(&vad_l, &targets, &valid, &mut dice_g, 0.35);
            let mut dh = vec![0.0f32; c_mid];
            let mut dy = [0.0f32; 6];
            for m in 0..m_len {
                dy.fill(0.0);
                for sub in 0..2 {
                    let (_, gf) = focal_bce_loss_and_grad(
                        ys[m * c_out + sub * 3],
                        targets[m * 2 + sub],
                        1.5,
                        1.0,
                    );
                    dy[sub * 3] = gf + dice_g[m * 2 + sub];
                }
                pw_head_backward_frame(
                    &gru[m * c_in..(m + 1) * c_in],
                    &l1,
                    &zs[m * c_mid..(m + 1) * c_mid],
                    &hs[m * c_mid..(m + 1) * c_mid],
                    &dy,
                    &mut an_g0,
                    &mut an_g1,
                    &mut dh,
                );
            }
        }

        // High-precision f64 loss oracle for cancellation-free central finite differences (eps = 1e-6)
        let mut w0_64: Vec<f64> = l0.weights.iter().map(|&v| v as f64).collect();
        let mut b0_64: Vec<f64> = l0.biases.iter().map(|&v| v as f64).collect();
        let mut w1_64: Vec<f64> = l1.weights.iter().map(|&v| v as f64).collect();
        let mut b1_64: Vec<f64> = l1.biases.iter().map(|&v| v as f64).collect();
        let eval_f64 = |w0: &[f64], b0: &[f64], w1: &[f64], b1: &[f64]| -> f64 {
            let mut h = vec![0.0f64; c_mid];
            let mut sum_inter = 0.0f64;
            let mut sum_p = 0.0f64;
            let mut sum_y = 0.0f64;
            let mut focal_sum = 0.0f64;
            for m in 0..m_len {
                for o in 0..c_mid {
                    let mut z = b0[o];
                    for ci in 0..c_in {
                        z += w0[o * c_in + ci] * (gru[m * c_in + ci] as f64);
                    }
                    h[o] = z.clamp(0.0, 6.0);
                }
                for sub in 0..2 {
                    let ch = sub * 3;
                    let mut y = b1[ch];
                    for o in 0..c_mid {
                        y += w1[ch * c_mid + o] * h[o];
                    }
                    let tgt = targets[m * 2 + sub] as f64;
                    let p = 1.0 / (1.0 + (-y).exp());
                    let bce = y.max(0.0) - y * tgt + (-y.abs()).exp().ln_1p();
                    focal_sum += (p - tgt).abs().powf(1.5) * bce;
                    sum_inter += p * tgt;
                    sum_p += p;
                    sum_y += tgt;
                }
            }
            let dice = 0.35 * (1.0 - (2.0 * sum_inter + 1.0) / (sum_p + sum_y + 1.0));
            focal_sum + dice
        };

        let eps = 1e-6f64;
        let mut max_rel_err = 0.0f64;
        let mut record_err = |num: f64, ana: f64| {
            let rel = (num - ana).abs() / num.abs().max(ana.abs()).max(1e-5);
            max_rel_err = max_rel_err.max(rel);
        };

        for idx in 0..w0_64.len() {
            let orig = w0_64[idx];
            w0_64[idx] = orig + eps;
            let lp = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            w0_64[idx] = orig - eps;
            let lm = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            w0_64[idx] = orig;
            record_err((lp - lm) / (2.0 * eps), an_g0.dw[idx] as f64);
        }
        for idx in 0..b0_64.len() {
            let orig = b0_64[idx];
            b0_64[idx] = orig + eps;
            let lp = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            b0_64[idx] = orig - eps;
            let lm = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            b0_64[idx] = orig;
            record_err((lp - lm) / (2.0 * eps), an_g0.db[idx] as f64);
        }
        for idx in 0..w1_64.len() {
            let orig = w1_64[idx];
            w1_64[idx] = orig + eps;
            let lp = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            w1_64[idx] = orig - eps;
            let lm = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            w1_64[idx] = orig;
            record_err((lp - lm) / (2.0 * eps), an_g1.dw[idx] as f64);
        }
        for idx in 0..b1_64.len() {
            let orig = b1_64[idx];
            b1_64[idx] = orig + eps;
            let lp = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            b1_64[idx] = orig - eps;
            let lm = eval_f64(&w0_64, &b0_64, &w1_64, &b1_64);
            b1_64[idx] = orig;
            record_err((lp - lm) / (2.0 * eps), an_g1.db[idx] as f64);
        }

        assert!(
            max_rel_err < 1e-3,
            "VAD PW+ReLU6+SoftDice finite-diff gradient max_rel_err={max_rel_err:.3e} >= 1e-3"
        );
    }

    #[test]
    fn test_end_to_end_seg_and_vad_finetune_and_registry_hotswap() {
        // Ensure clean registry state before & after test
        reset_active_seg2_model();
        reset_active_vad2_model();

        let info_init = active_models_info();
        assert_eq!(info_init.seg_id, "builtin");
        assert_eq!(info_init.vad_id, "builtin");

        // 1. SegFinetuneSession end-to-end with 3 synthetic samples
        let mut seg_sess = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: false,
            train_phone: true,
            train_syl: true,
        })
        .expect("init SegFinetuneSession");

        for i in 0..3u64 {
            let (pcm, spans, pb, sb) = synth_alternating_speech(16_000, 1.8, 1000 + i);
            let stats = seg_sess
                .add_sample(&pcm, 16_000, &pb, &sb, &spans)
                .expect("add seg sample");
            assert!(stats.num_frames >= 170);
            assert!(stats.valid_frames > 0);
        }

        let seg_prep = seg_sess.prepare().expect("prepare SegFinetuneSession");
        assert_eq!(seg_prep.total_samples, 3);
        assert!(seg_prep.train_frames > 0);
        assert!(seg_prep.val_frames > 0);
        assert!(seg_prep.train_phone_active && seg_prep.train_syl_active);

        let mut seg_first_loss = 0.0f32;
        let mut seg_last_loss = 0.0f32;
        for ep in 0..seg_prep.total_epochs {
            let m = seg_sess.step_epoch().expect("step seg epoch");
            assert!(m.train_loss.is_finite());
            if ep == 0 {
                seg_first_loss = m.train_loss;
            }
            seg_last_loss = m.train_loss;
            if ep + 1 == seg_prep.total_epochs {
                assert!(m.done);
            }
        }
        assert!(
            seg_last_loss < seg_first_loss,
            "SegFinetuneSession training loss should decrease: first={seg_first_loss:.4}, last={seg_last_loss:.4}"
        );

        let seg_out = seg_sess.finish("my-dialect-seg").expect("finish SegFinetuneSession");
        assert_eq!(seg_out.file_count, 3);
        assert!(seg_out.before_score.is_finite() && seg_out.after_score.is_finite());

        // Hot-swap into ModelRegistry and verify active_models_info + inspect
        let seg_meta = set_active_seg2_model_bytes("profile-seg-1".to_string(), &seg_out.tgnn_bytes)
            .expect("activate finetuned seg model");
        assert_eq!(seg_meta.kind, "seg");
        assert_eq!(seg_meta.profile_id, "profile-seg-1");
        assert_eq!(seg_meta.model_tag, "my-dialect-seg");
        assert_eq!(active_models_info().seg_id, "profile-seg-1");
        assert_eq!(active_seg2_net().header.model_tag, "my-dialect-seg");

        // Builtin singleton must remain permanently immutable!
        assert_ne!(builtin_seg2_net().header.model_tag, "my-dialect-seg");

        // Reject wrong arch in set_active_vad2_model_bytes
        assert!(set_active_vad2_model_bytes("bad".to_string(), &seg_out.tgnn_bytes).is_err());

        // 2. VadFinetuneSession end-to-end with single sample (tests contiguous tail holdout + guard gap)
        let mut vad_sess = VadFinetuneSession::from_builtin(VadFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: true,
        })
        .expect("init VadFinetuneSession");

        let (pcm_long, spans_long, _, _) = synth_alternating_speech(16_000, 4.5, 4242);
        let vad_stats = vad_sess
            .add_sample(&pcm_long, 16_000, &spans_long)
            .expect("add vad sample");
        assert!(vad_stats.num_frames >= 440);

        let vad_prep = vad_sess.prepare().expect("prepare VadFinetuneSession");
        assert_eq!(vad_prep.total_samples, 1);
        assert!(vad_prep.train_frames > 0 && vad_prep.val_frames > 0);

        let mut vad_first_loss = 0.0f32;
        let mut vad_last_loss = 0.0f32;
        for ep in 0..vad_prep.total_epochs {
            let m = vad_sess.step_epoch().expect("step vad epoch");
            assert!(m.train_loss.is_finite());
            if ep == 0 {
                vad_first_loss = m.train_loss;
            }
            vad_last_loss = m.train_loss;
        }
        assert!(
            vad_last_loss < vad_first_loss,
            "VadFinetuneSession training loss should decrease: first={vad_first_loss:.4}, last={vad_last_loss:.4}"
        );

        let vad_out = vad_sess.finish("my-room-vad").expect("finish VadFinetuneSession");
        assert_eq!(vad_out.file_count, 1);
        assert!(vad_out.before_score.is_finite() && vad_out.after_score.is_finite());

        let vad_meta = set_active_vad2_model_bytes("profile-vad-1".to_string(), &vad_out.tgnn_bytes)
            .expect("activate finetuned vad model");
        assert_eq!(vad_meta.kind, "vad");
        assert_eq!(vad_meta.model_tag, "my-room-vad");
        assert_eq!(active_models_info().vad_id, "profile-vad-1");
        assert_eq!(active_vad2_net().header.model_tag, "my-room-vad");
        assert_ne!(builtin_vad2_net().header.model_tag, "my-room-vad");

        // Reject wrong arch in set_active_seg2_model_bytes
        assert!(set_active_seg2_model_bytes("bad".to_string(), &vad_out.tgnn_bytes).is_err());

        // Reset back to builtin
        reset_active_seg2_model();
        reset_active_vad2_model();
        let info_reset = active_models_info();
        assert_eq!(info_reset.seg_id, "builtin");
        assert_eq!(info_reset.vad_id, "builtin");
        assert!(std::ptr::eq(active_seg2_net().as_ref(), builtin_seg2_net()));
        assert!(std::ptr::eq(active_vad2_net().as_ref(), builtin_vad2_net()));
    }

    #[test]
    fn test_seg_decoupled_syl_only_preserves_phone_and_manner_heads() {
        let (pcm, spans, _, sb) = synth_alternating_speech(16_000, 3.6, 9001);
        let feats = extract_features_v2(&pcm, 16_000, None);
        let orig_logits = builtin_seg2_net().forward_features(&feats.data, feats.num_frames);

        // Provide ONLY syllable boundaries (empty phone_bounds)
        let mut sess = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: false,
            train_phone: true,
            train_syl: true,
        })
        .expect("init syl-only session");
        sess.add_sample(&pcm, 16_000, &[], &sb, &spans)
            .expect("add syl-only sample");
        let prep = sess.prepare().expect("prepare syl-only session");
        assert!(!prep.train_phone_active, "phone head must stay disabled when no phone bounds provided");
        assert!(prep.train_syl_active, "syl head must be active");

        for _ in 0..prep.total_epochs {
            sess.step_epoch().expect("step syl-only epoch");
        }
        let out = sess.finish("syl-only-test").expect("finish syl-only session");
        let reloaded = SegNetV2::from_bytes(&out.tgnn_bytes).expect("parse syl-only .tgnn");
        let new_logits = reloaded.forward_features(&feats.data, feats.num_frames);

        let mut max_phone_diff = 0.0f32;
        let mut max_manner_diff = 0.0f32;
        for t in 0..feats.num_frames {
            let a = &orig_logits[t * SEG_V2_OUT_DIM..(t + 1) * SEG_V2_OUT_DIM];
            let b = &new_logits[t * SEG_V2_OUT_DIM..(t + 1) * SEG_V2_OUT_DIM];
            max_phone_diff = max_phone_diff.max((a[0] - b[0]).abs()).max((a[1] - b[1]).abs());
            for c in 3..SEG_V2_OUT_DIM {
                max_manner_diff = max_manner_diff.max((a[c] - b[c]).abs());
            }
        }
        assert!(
            max_phone_diff < 1e-4,
            "untouched phone head drifted: {max_phone_diff:.3e}"
        );
        assert!(
            max_manner_diff < 1e-4,
            "untouched manner/articulatory head drifted: {max_manner_diff:.3e}"
        );
    }

    #[test]
    fn test_chunked_over_30s_extraction_parity() {
        // 34.0 s clip (> 30s CHUNK_FRAMES) exercises 30s chunked extraction with 1.5s overlap
        // on both SegFinetuneSession and VadFinetuneSession.
        let (pcm, spans, pb, sb) = synth_alternating_speech(16_000, 34.0, 0x3030_5555);
        let profile = prescan_global_energy_profile(&pcm, 16_000);
        let full_feats = extract_features_v2(&pcm, 16_000, Some(profile));
        let t_len = full_feats.num_frames;
        assert!(t_len > CHUNK_FRAMES, "expected >30s frames, got {t_len}");

        // 1. SegFinetuneSession chunked parity vs unchunked reference
        let seg_net = builtin_seg2_net();
        let (ref_trunk, ref_full_logits) = seg_net.forward_trunk_and_logits(&full_feats.data, t_len);

        let mut seg_sess = SegFinetuneSession::from_builtin(SegFinetuneConfig::default())
            .expect("init seg chunk parity session");
        let seg_stats = seg_sess
            .add_sample(&pcm, 16_000, &pb, &sb, &spans)
            .expect("add >30s seg sample");
        assert_eq!(seg_stats.num_frames, t_len);

        let cached_seg = &seg_sess.samples[0];
        let td = cached_seg.trunk_dim;
        assert_eq!(cached_seg.trunk.len(), t_len * td);
        assert_eq!(cached_seg.teacher_logits.len(), t_len * 3);

        // Compare interior frames right across the 30.0s chunk seam (29.0s..31.0s)
        // and inside both chunks. Because `extract_features_v2` uses a +/-4s P08 sliding
        // noise floor and 1.5s chunk overlap, check close numerical parity.
        let mut max_seg_logit_diff = 0.0f32;
        let mut sum_seg_logit_diff = 0.0f64;
        let mut cnt_seg = 0usize;
        for t in 100..(t_len - 100) {
            for c in 0..3 {
                let a = cached_seg.teacher_logits[t * 3 + c];
                let b = ref_full_logits[t * SEG_V2_OUT_DIM + c];
                let d = (a - b).abs();
                max_seg_logit_diff = max_seg_logit_diff.max(d);
                sum_seg_logit_diff += d as f64;
                cnt_seg += 1;
            }
        }
        let mean_seg_logit_diff = sum_seg_logit_diff / (cnt_seg as f64);
        assert!(
            mean_seg_logit_diff < 0.05 && max_seg_logit_diff < 0.50,
            "Seg >30s chunked vs full logit drift too large: mean={mean_seg_logit_diff:.4}, max={max_seg_logit_diff:.4}"
        );
        // Verify trunk cosine similarity across the 30s seam (frame 2995..3005)
        let mut dot = 0.0f64;
        let mut na = 0.0f64;
        let mut nb = 0.0f64;
        for t in 2990..3010 {
            for d in 0..td {
                let va = cached_seg.trunk[t * td + d] as f64;
                let vb = ref_trunk[t * td + d] as f64;
                dot += va * vb;
                na += va * va;
                nb += vb * vb;
            }
        }
        let cos_sim = dot / (na.sqrt() * nb.sqrt() + 1e-12);
        assert!(
            cos_sim > 0.99,
            "Seg >30s trunk cosine similarity across 30s seam too low: {cos_sim:.5}"
        );

        // 2. VadFinetuneSession chunked parity vs unchunked reference
        let vad_net = builtin_vad2_net();
        let (ref_gru, ref_vad_logits) = vad_net.forward_gru_and_logits(&full_feats.data, t_len);

        let mut vad_sess = VadFinetuneSession::from_builtin(VadFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: true,
        })
        .expect("init vad chunk parity session");
        let vad_stats = vad_sess
            .add_sample(&pcm, 16_000, &spans)
            .expect("add >30s vad sample");
        assert_eq!(vad_stats.num_frames, t_len);

        let cached_vad = &vad_sess.samples[0];
        assert_eq!(cached_vad.t_half, (t_len + 1) / 2);
        assert_eq!(cached_vad.gru_out.len(), cached_vad.t_half * cached_vad.gru_dim);
        assert_eq!(cached_vad.teacher_logits.len(), t_len * 3);

        let mut sum_vad_p_diff = 0.0f64;
        let mut cnt_vad = 0usize;
        for t in 100..(t_len - 100) {
            let pa = sigmoid_f32(cached_vad.teacher_logits[t * 3]);
            let pb = sigmoid_f32(ref_vad_logits[t * 3]);
            sum_vad_p_diff += (pa - pb).abs() as f64;
            cnt_vad += 1;
        }
        let mean_vad_p_diff = sum_vad_p_diff / (cnt_vad as f64);
        assert!(
            mean_vad_p_diff < 0.03,
            "VAD >30s chunked vs full p_vad mean diff too large: {mean_vad_p_diff:.4}"
        );

        // Verify BiGRU 50 Hz cosine similarity across the 30s seam (m = 1495..1505)
        let gd = cached_vad.gru_dim;
        let mut g_dot = 0.0f64;
        let mut g_na = 0.0f64;
        let mut g_nb = 0.0f64;
        for m in 1495..1505 {
            for d in 0..gd {
                let va = cached_vad.gru_out[m * gd + d] as f64;
                let vb = ref_gru[m * gd + d] as f64;
                g_dot += va * vb;
                g_na += va * va;
                g_nb += vb * vb;
            }
        }
        let gru_cos = g_dot / (g_na.sqrt() * g_nb.sqrt() + 1e-12);
        assert!(
            gru_cos > 0.99,
            "VAD >30s BiGRU cosine similarity across 30s seam too low: {gru_cos:.5}"
        );

        // 3. Verify compact_to strictly caps frames and preserves valid structures
        let mut seg_sample = seg_sess.samples.pop().unwrap();
        seg_sample.compact_to(1_200);
        assert!(seg_sample.num_frames <= 1_200 && seg_sample.num_frames >= 500);
        assert_eq!(seg_sample.trunk.len(), seg_sample.num_frames * seg_sample.trunk_dim);
        assert_eq!(seg_sample.teacher_logits.len(), seg_sample.num_frames * 3);

        let mut vad_sample = vad_sess.samples.pop().unwrap();
        vad_sample.compact_to(1_200);
        assert!(vad_sample.num_frames <= 1_200 && vad_sample.num_frames >= 500);
        assert_eq!(vad_sample.gru_out.len(), vad_sample.t_half * vad_sample.gru_dim);
    }

    #[test]
    fn test_vad_blank_is_silence_false_has_negative_frames_and_guards_eval() {
        let (pcm, spans, _, _) = synth_alternating_speech(16_000, 4.5, 0xBAD0_1234);
        let mut vad_sess = VadFinetuneSession::from_builtin(VadFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: false,
        })
        .expect("init VadFinetuneSession with blank_is_silence=false");

        let stats = vad_sess
            .add_sample(&pcm, 16_000, &spans)
            .expect("add sample with blank_is_silence=false");
        assert!(stats.valid_frames > 0);

        let s = &vad_sess.samples[0];
        let mut pos_cnt = 0usize;
        let mut neg_cnt = 0usize;
        for t in 0..s.num_frames {
            if s.valid_mask[t] {
                if s.target_vad[t] > 0.5 {
                    pos_cnt += 1;
                } else {
                    neg_cnt += 1;
                }
            }
        }
        assert!(pos_cnt > 0, "expected positive speech frames");
        assert!(
            neg_cnt > 0,
            "blank_is_silence=false must mine teacher pseudo-negatives so neg_frames > 0"
        );
        assert!(
            neg_cnt <= pos_cnt,
            "mined pseudo-negatives ({neg_cnt}) must be balanced <= pos_frames ({pos_cnt})"
        );

        let prep = vad_sess.prepare().expect("prepare VadFinetuneSession");
        assert!(prep.train_frames > 0 && prep.val_frames > 0);
        let step = vad_sess.step_epoch().expect("step epoch");
        assert!(step.train_loss.is_finite());

        // Explicitly verify degenerate 0-negative validation slice does NOT award fake 100% F1
        // to an always-positive head!
        let sample_mut = &mut vad_sess.samples[0];
        for t in 0..sample_mut.num_frames {
            if sample_mut.target_vad[t] <= 0.5 {
                sample_mut.valid_mask[t] = false;
            }
        }
        let mut always_speech_heads = vad_sess.init_heads.clone();
        always_speech_heads.head_out.weights.fill(0.0);
        always_speech_heads.head_out.biases.fill(10.0); // sigmoid(+10) ~= 1.0 everywhere
        let (deg_score, deg_loss) = vad_sess.evaluate_heads(&always_speech_heads);
        assert!(
            deg_score < 95.0,
            "degenerate 0-negative slice must not report fake 100% F1 for all-speech head, got {deg_score:.2}"
        );
        assert!(
            deg_loss.is_finite() && deg_loss > 0.1,
            "degenerate 0-negative slice should reflect teacher-anchored penalty loss, got {deg_loss:.4}"
        );
    }

    #[test]
    fn test_tiny_corpus_span_lt_12_updates_best_heads() {
        // 1. SegFinetuneSession with tiny span (< 12 valid frames -> empty val_slices)
        let (pcm_seg, _, _, _) = synth_alternating_speech(16_000, 0.6, 0x7147_0001);
        let tiny_pb = vec![0.25];
        let tiny_sb = vec![0.25];
        // Tiny speech span of 60 ms -> ~10 frames (< 12) so val_slices is empty!
        let tiny_spans = vec![(0.22, 0.28)];

        let mut seg_sess = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: false,
            train_phone: true,
            train_syl: true,
        })
        .expect("init tiny SegFinetuneSession");
        seg_sess
            .add_sample(&pcm_seg, 16_000, &tiny_pb, &tiny_sb, &tiny_spans)
            .expect("add tiny seg sample");
        let seg_prep = seg_sess.prepare().expect("prepare tiny SegFinetuneSession");
        assert_eq!(
            seg_prep.val_frames, 0,
            "tiny span < 12 should produce 0 validation frames"
        );
        assert!(seg_sess.val_slices.is_empty());
        assert!(
            seg_sess.best_val_loss.is_infinite(),
            "best_val_loss must initialize to INFINITY (never 0.0) when val_slices is empty"
        );

        let mut any_best_seg = false;
        for _ in 0..4 {
            let m = seg_sess.step_epoch().expect("step tiny seg epoch");
            if m.is_best {
                any_best_seg = true;
            }
        }
        assert!(
            any_best_seg,
            "tiny-corpus SegFinetuneSession must mark at least one epoch is_best"
        );
        let max_seg_weight_delta = seg_sess
            .best_heads
            .head_phone_1
            .weights
            .iter()
            .zip(seg_sess.init_heads.head_phone_1.weights.iter())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(
            max_seg_weight_delta > 1e-6,
            "tiny-corpus SegFinetuneSession best_heads remained frozen at init_heads! delta={max_seg_weight_delta:.3e}"
        );

        // 2. VadFinetuneSession with tiny clip (< 160 ms -> t_half < 8 -> empty val_slices)
        let (pcm_vad, _, _, _) = synth_alternating_speech(16_000, 0.12, 0x7147_0002);
        let mut vad_sess = VadFinetuneSession::from_builtin(VadFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: true,
        })
        .expect("init tiny VadFinetuneSession");
        vad_sess
            .add_sample(&pcm_vad, 16_000, &[(0.02, 0.08)])
            .expect("add tiny vad sample");
        let vad_prep = vad_sess.prepare().expect("prepare tiny VadFinetuneSession");
        assert_eq!(vad_prep.val_frames, 0);
        assert!(vad_sess.best_val_loss.is_infinite());

        let mut any_best_vad = false;
        for _ in 0..4 {
            let m = vad_sess.step_epoch().expect("step tiny vad epoch");
            if m.is_best {
                any_best_vad = true;
            }
        }
        assert!(any_best_vad, "tiny-corpus VadFinetuneSession must update best_heads");
        let max_vad_weight_delta = vad_sess
            .best_heads
            .head_out
            .weights
            .iter()
            .zip(vad_sess.init_heads.head_out.weights.iter())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(
            max_vad_weight_delta > 1e-6,
            "tiny-corpus VadFinetuneSession best_heads remained frozen at init_heads! delta={max_vad_weight_delta:.3e}"
        );
    }

    #[test]
    fn test_adaptive_guard_gap_and_stratified_holdout() {
        // 1. Adaptive guard gap on a 3.5s single clip should retain > 60% training frames
        // (previously a fixed 200-frame guard gap left only ~23% for training).
        let (pcm_short, spans_short, pb_short, sb_short) =
            synth_alternating_speech(16_000, 3.5, 0xA0A0_0001);
        let mut seg_single = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: true,
            train_phone: true,
            train_syl: true,
        })
        .expect("init single-clip seg session");
        let st = seg_single
            .add_sample(&pcm_short, 16_000, &pb_short, &sb_short, &spans_short)
            .expect("add 3.5s clip");
        let prep_single = seg_single.prepare().expect("prepare 3.5s clip");
        let train_ratio = (prep_single.train_frames as f64) / (st.valid_frames as f64);
        assert!(
            train_ratio > 0.60,
            "3.5s clip should retain >60% train frames with adaptive guard gap, got {:.1}%",
            train_ratio * 100.0
        );

        // 2. Stratified holdout with >= 3 samples where the tail file is empty/unannotated:
        // validation must pick an annotated sample, NOT the empty tail sample!
        let mut seg_multi = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: false,
            train_phone: true,
            train_syl: true,
        })
        .expect("init stratified seg session");
        for i in 0..2u64 {
            let (pcm, spans, pb, sb) = synth_alternating_speech(16_000, 1.8, 700 + i);
            seg_multi
                .add_sample(&pcm, 16_000, &pb, &sb, &spans)
                .expect("add annotated sample");
        }
        // Tail sample #2 has 0 boundaries & 0 speech spans (unannotated file)
        let (pcm_empty, _, _, _) = synth_alternating_speech(16_000, 1.8, 799);
        seg_multi
            .add_sample(&pcm_empty, 16_000, &[], &[], &[])
            .expect("add empty tail sample");

        let prep_multi = seg_multi.prepare().expect("prepare stratified seg session");
        assert!(prep_multi.val_frames > 0);
        assert_eq!(seg_multi.val_slices.len(), 1);
        assert_ne!(
            seg_multi.val_slices[0].sample_idx, 2,
            "stratified holdout must not hold out the unannotated empty tail file"
        );
    }

    #[test]
    fn test_clip_two_layer_grads_catches_nan_inf_and_decoupled_adamw() {
        let mut l0 = LayerWeightsF32 {
            c_in: 2,
            c_out: 2,
            kernel: 1,
            weights: vec![1.0, -2.0, 0.5, 0.25],
            biases: vec![0.1, -0.2],
        };
        let l1 = LayerWeightsF32 {
            c_in: 2,
            c_out: 1,
            kernel: 1,
            weights: vec![0.3, -0.4],
            biases: vec![0.05],
        };
        let anchor0 = LayerWeightsF32 {
            c_in: 2,
            c_out: 2,
            kernel: 1,
            weights: vec![0.0, 0.0, 0.0, 0.0],
            biases: vec![0.0, 0.0],
        };

        // 1. NaN gradient must be caught, zeroed, and return false
        let mut g0 = LayerGrads::zeros_like(&l0);
        let mut g1 = LayerGrads::zeros_like(&l1);
        g0.dw[1] = f32::NAN;
        g1.db[0] = 0.5;
        assert!(!clip_two_layer_grads(&mut g0, &mut g1, 5.0));
        assert!(g0.dw.iter().all(|&v| v == 0.0) && g1.db.iter().all(|&v| v == 0.0));

        // 2. Inf gradient must be caught, zeroed, and return false
        g0.dw[0] = f32::INFINITY;
        assert!(!clip_two_layer_grads(&mut g0, &mut g1, 5.0));
        assert!(g0.all_finite() && g1.all_finite());

        // 3. AdamState::apply_step ignores poisoned grads without touching weights or step
        let mut adam = AdamState::new(&l0);
        let orig_w = l0.weights.clone();
        g0.dw[0] = f32::NAN;
        adam.apply_step(&mut l0, Some(&anchor0), &g0, 1e-3, 1e-2);
        assert_eq!(l0.weights, orig_w);
        assert_eq!(adam.step, 0);

        // 4. True decoupled AdamW: with zero task gradient, moments stay 0 while weights decay toward anchor
        g0.zero_out();
        let lr = 0.1f32;
        let wd = 0.2f32;
        adam.apply_step(&mut l0, Some(&anchor0), &g0, lr, wd);
        assert_eq!(adam.step, 1);
        assert!(adam.m_w.iter().all(|&v| v == 0.0));
        assert!(adam.v_w.iter().all(|&v| v == 0.0));
        assert!(
            (l0.weights[0] - (1.0 - lr * wd * 1.0)).abs() < 1e-6,
            "expected decoupled weight decay to 0.98, got {}",
            l0.weights[0]
        );
    }

    #[test]
    fn test_single_phone_annotated_sample_preserved_and_accurate_sample_counts() {
        // 3 samples total: 2 have ONLY syllable annotations, 1 has BOTH phone & syllable annotations.
        // Previously `total_phone_samples >= 2` failed to protect the lone phone sample, silently
        // moving it to validation and setting `train_phone_active = false`!
        let mut sess = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: false,
            train_phone: true,
            train_syl: true,
        })
        .expect("init SegFinetuneSession");

        let (pcm0, spans0, _, sb0) = synth_alternating_speech(16_000, 1.8, 0x5100);
        let (pcm1, spans1, _, sb1) = synth_alternating_speech(16_000, 1.8, 0x5101);
        let (pcm2, spans2, pb2, sb2) = synth_alternating_speech(16_000, 1.8, 0x5102);

        sess.add_sample(&pcm0, 16_000, &[], &sb0, &spans0)
            .expect("add syl-only sample 0");
        sess.add_sample(&pcm1, 16_000, &[], &sb1, &spans1)
            .expect("add syl-only sample 1");
        sess.add_sample(&pcm2, 16_000, &pb2, &sb2, &spans2)
            .expect("add lone phone+syl sample 2");

        let prep = sess.prepare().expect("prepare SegFinetuneSession");
        assert!(
            prep.train_phone_active,
            "lone phone-annotated sample must stay in training split so phone head remains active"
        );
        assert!(prep.train_syl_active);
        assert_eq!(prep.total_samples, 3);
        assert_eq!(prep.train_samples, 2);
        assert_eq!(prep.val_samples, 1);
        assert!(prep.train_frames > 0 && prep.val_frames > 0);
        assert!(
            sess.train_phone_indices.iter().any(|&(si, _)| si == 2),
            "lone phone sample #2 must retain training frames"
        );
        let carved_phone_val: Vec<_> = sess
            .val_slices
            .iter()
            .filter(|v| v.sample_idx == 2)
            .collect();
        assert_eq!(
            carved_phone_val.len(),
            1,
            "lone phone sample #2 must contribute a guarded sub-slice to val_slices so phone head is NOT blind on validation"
        );
        let v_sl = carved_phone_val[0];
        assert!(
            sess.train_phone_indices
                .iter()
                .filter(|&&(si, _)| si == 2)
                .all(|&(_, t)| t < v_sl.frame_lo || t >= v_sl.frame_hi),
            "carved validation slice must remain strictly disjoint from training frames"
        );

        // Also verify finish() cleanly refuses non-finite head weights instead of exporting NaN
        sess.best_heads.head_phone_1.biases[0] = f32::NAN;
        assert!(
            sess.finish("should-fail").is_err(),
            "finish() must reject non-finite weights/biases"
        );
    }

    #[test]
    fn test_intra_sample_split_preserves_positives_sample_counts_and_blocks_all_zero_collapse() {
        // 1. Single-sample tail-only speech: speech & boundaries exist ONLY in the final 0.5s [2.4..2.9s]
        //    of a 3.0s clip (with silence in [0.0..2.4s] and blank_is_silence=true).
        //    Intra-sample split MUST flip/adjust so train retains positive targets and
        //    PrepareSummary satisfies `train_samples + val_samples <= total_samples`!
        let sr = 16_000u32;
        let n = sr as usize * 3;
        let mut tail_pcm = vec![0.0005f32; n];
        for i in (2.40 * sr as f64) as usize..(2.90 * sr as f64) as usize {
            let t = i as f64 / sr as f64;
            tail_pcm[i] = (0.45 * (TAU * 180.0 * t).sin() + 0.25 * (TAU * 540.0 * t).sin()) as f32;
        }
        let tail_spans = vec![(2.42, 2.88)];
        let tail_pb = vec![2.55, 2.72];
        let tail_sb = vec![2.65];

        let mut seg_sess = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Balanced,
            blank_is_silence: true,
            train_phone: true,
            train_syl: true,
        })
        .expect("init tail-speech SegFinetuneSession");
        seg_sess
            .add_sample(&tail_pcm, sr, &tail_pb, &tail_sb, &tail_spans)
            .expect("add tail-speech seg sample");
        let seg_prep = seg_sess.prepare().expect("prepare tail-speech SegFinetuneSession");
        assert_eq!(seg_prep.total_samples, 1);
        assert_eq!(seg_prep.train_samples, 1);
        assert_eq!(
            seg_prep.val_samples, 0,
            "intra-sample frame split must not double-count the same sample into val_samples"
        );
        assert!(seg_prep.train_samples + seg_prep.val_samples <= seg_prep.total_samples);
        assert!(seg_prep.val_frames > 0);
        // Verify training indices actually cover positive soft-Gaussian boundary targets (> 0.5)
        let s0 = &seg_sess.samples[0];
        let has_pos_phone_in_train = seg_sess
            .train_phone_indices
            .iter()
            .any(|&(_, t)| s0.phone_targets[t * 2].max(s0.phone_targets[t * 2 + 1]) > 0.5);
        let has_pos_syl_in_train = seg_sess
            .train_syl_indices
            .iter()
            .any(|&(_, t)| s0.syl_targets[t] > 0.5);
        assert!(has_pos_phone_in_train, "train split must retain positive phone boundary frames");
        assert!(has_pos_syl_in_train, "train split must retain positive syl boundary frames");

        // Note: here the held-out leading slice [0..val_hi) is pure silence (0 GT boundaries)!
        // Verify an all-zero / negative-bias collapsed Seg head does NOT score 100.0 or beat init_heads!
        let (seg_init_score, _) = seg_sess.evaluate_heads(&seg_sess.init_heads);
        let mut collapsed_seg_heads = seg_sess.init_heads.clone();
        collapsed_seg_heads.head_phone_0.weights.fill(0.0);
        collapsed_seg_heads.head_phone_1.weights.fill(0.0);
        collapsed_seg_heads.head_phone_1.biases.fill(-12.0);
        collapsed_seg_heads.head_syl_0.weights.fill(0.0);
        collapsed_seg_heads.head_syl_1.weights.fill(0.0);
        collapsed_seg_heads.head_syl_1.biases.fill(-12.0);
        let (collapsed_seg_score, _) = seg_sess.evaluate_heads(&collapsed_seg_heads);
        assert!(
            collapsed_seg_score < 50.0 && collapsed_seg_score < seg_init_score,
            "pure-silence Seg val slice must NOT award 100.0 to all-zero collapsed head: collapsed={collapsed_seg_score:.2}, init={seg_init_score:.2}"
        );

        // 2. Same check for VadFinetuneSession on tail-only speech + pure-silence val slice
        let mut vad_sess = VadFinetuneSession::from_builtin(VadFinetuneConfig {
            intensity: FinetuneIntensity::Balanced,
            blank_is_silence: true,
        })
        .expect("init tail-speech VadFinetuneSession");
        vad_sess
            .add_sample(&tail_pcm, sr, &tail_spans)
            .expect("add tail-speech vad sample");
        let vad_prep = vad_sess.prepare().expect("prepare tail-speech VadFinetuneSession");
        assert_eq!(vad_prep.total_samples, 1);
        assert_eq!(vad_prep.train_samples, 1);
        assert_eq!(vad_prep.val_samples, 0);
        assert!(vad_prep.train_samples + vad_prep.val_samples <= vad_prep.total_samples);

        let vs0 = &vad_sess.samples[0];
        let has_pos_vad_in_train = vad_sess.train_indices.iter().any(|&(_, m)| {
            let f0 = m * 2;
            let f1 = (f0 + 1).min(vs0.num_frames - 1);
            (vs0.valid_mask[f0] && vs0.target_vad[f0] > 0.5)
                || (vs0.valid_mask[f1] && vs0.target_vad[f1] > 0.5)
        });
        assert!(has_pos_vad_in_train, "VAD train split must retain positive speech frames");

        // On pure-silence validation slice, all-silence collapsed VAD head must NOT get 100.0!
        let (vad_init_score, _) = vad_sess.evaluate_heads(&vad_sess.init_heads);
        let mut collapsed_vad_heads = vad_sess.init_heads.clone();
        collapsed_vad_heads.head_hid.weights.fill(0.0);
        collapsed_vad_heads.head_out.weights.fill(0.0);
        collapsed_vad_heads.head_out.biases.fill(-12.0);
        let (collapsed_vad_score, _) = vad_sess.evaluate_heads(&collapsed_vad_heads);
        assert!(
            collapsed_vad_score < 50.0 && collapsed_vad_score < vad_init_score,
            "pure-silence VAD val slice must NOT award 100.0 to all-silence collapsed head: collapsed={collapsed_vad_score:.2}, init={vad_init_score:.2}"
        );
    }

    fn build_synthetic_seg_v3_for_test() -> Arc<SegNetV3> {
        use crate::nn::tgnn_v3::{
            f32_to_f16, pack_tgnn_v3_bytes, LayerDescV3, TgnnHeaderV3, ACT_V3_IDENTITY,
            ACT_V3_SILU, FLAG_V3_FROM_TRUNK, FLAG_V3_WRITE_HEAD_OUT, OP_V3_CONV_1D, OP_V3_PW_1D,
            QUANT_V3_FP16_RAW, QUANT_V3_INT8_PER_CH, SEG_V3_ARCH_ID, SEG_V3_IN_DIM,
            SEG_V3_OUT_DIM, TGNN_VERSION_V3,
        };

        let mut rng = DetRng::new(0x5E63_0001);
        let trunk_dim = 16usize;
        let mut layers: Vec<LayerDescV3> = Vec::new();
        let mut scales: Vec<f32> = Vec::new();
        let mut biases: Vec<f32> = Vec::new();
        let mut weights_blob: Vec<u8> = Vec::new();

        let mut push_layer = |op_kind: u8,
                              act_kind: u8,
                              quant_kind: u8,
                              flags: u8,
                              in_c: usize,
                              out_c: usize,
                              kernel: usize,
                              aux: u16,
                              bias_init: f32| {
            let p_off = scales.len() as u32;
            let w_off = weights_blob.len() as u32;
            let n_w = out_c * kernel * in_c;
            if quant_kind == QUANT_V3_FP16_RAW {
                for _ in 0..out_c {
                    scales.push(1.0);
                    biases.push(bias_init + rng.next_signed_f32() * 0.1);
                }
                for _ in 0..n_w {
                    let v = rng.next_signed_f32() * 0.09;
                    weights_blob.extend_from_slice(&f32_to_f16(v).to_le_bytes());
                }
            } else {
                for _ in 0..out_c {
                    scales.push(0.005 + rng.next_signed_f32() * 0.001);
                    biases.push(bias_init + rng.next_signed_f32() * 0.05);
                }
                for _ in 0..n_w {
                    let q = (rng.next_signed_f32() * 80.0).round().clamp(-127.0, 127.0) as i8;
                    weights_blob.push(q as u8);
                }
            }
            layers.push(LayerDescV3 {
                op_kind,
                act_kind,
                quant_kind,
                flags,
                in_c: in_c as u16,
                out_c: out_c as u16,
                kernel: kernel as u16,
                dilation: 1,
                stride: 1,
                aux,
                weight_offset: w_off,
                param_offset: p_off,
            });
        };

        // 0: trunk stem Conv1d(64 -> 16, k=3, SiLU, FP16)
        push_layer(OP_V3_CONV_1D, ACT_V3_SILU, QUANT_V3_FP16_RAW, 0, SEG_V3_IN_DIM, trunk_dim, 3, 0, 0.0);
        // 1-2: phone head Conv1d(16 -> 12, k=5, SiLU, INT8) -> PW(12 -> 7, FP16, aux=0)
        push_layer(OP_V3_CONV_1D, ACT_V3_SILU, QUANT_V3_INT8_PER_CH, FLAG_V3_FROM_TRUNK, trunk_dim, 12, 5, 0, 0.0);
        push_layer(OP_V3_PW_1D, ACT_V3_IDENTITY, QUANT_V3_FP16_RAW, FLAG_V3_WRITE_HEAD_OUT, 12, 7, 1, 0, -2.0);
        // 3-4: syl head Conv1d(16 -> 8, k=5, SiLU, INT8) -> PW(8 -> 2, FP16, aux=7)
        push_layer(OP_V3_CONV_1D, ACT_V3_SILU, QUANT_V3_INT8_PER_CH, FLAG_V3_FROM_TRUNK, trunk_dim, 8, 5, 0, 0.0);
        push_layer(OP_V3_PW_1D, ACT_V3_IDENTITY, QUANT_V3_FP16_RAW, FLAG_V3_WRITE_HEAD_OUT, 8, 2, 1, 7, -2.0);
        // 5-6: phon head PW(16 -> 12, SiLU, INT8) -> PW(12 -> 20, FP16, aux=9)
        push_layer(OP_V3_PW_1D, ACT_V3_SILU, QUANT_V3_INT8_PER_CH, FLAG_V3_FROM_TRUNK, trunk_dim, 12, 1, 0, 0.0);
        push_layer(OP_V3_PW_1D, ACT_V3_IDENTITY, QUANT_V3_FP16_RAW, FLAG_V3_WRITE_HEAD_OUT, 12, 20, 1, 9, 0.0);

        let header = TgnnHeaderV3 {
            version: TGNN_VERSION_V3,
            arch_id: SEG_V3_ARCH_ID,
            sample_rate: 16_000,
            hop_samples: 160,
            in_dim: SEG_V3_IN_DIM as u16,
            out_dim: SEG_V3_OUT_DIM as u16,
            trunk_dim: trunk_dim as u16,
            num_layers: layers.len() as u16,
            flags: 0,
            weight_bytes: weights_blob.len() as u32,
            channel_count: scales.len() as u32,
            crc32_ieee: 0,
            model_tag: "test-seg-v3".to_string(),
        };
        let bytes = pack_tgnn_v3_bytes(&header, &layers, &scales, &biases, &weights_blob, "test-seg-v3");
        Arc::new(SegNetV3::from_bytes(&bytes).expect("parse synthetic SegNetV3"))
    }

    #[test]
    fn test_tier1_fast_irls_cholesky_and_affine_calib_v2() {
        // 1. Direct Cholesky SPD solver numerical accuracy check
        let a = vec![
            6.0, 1.5, 0.5, 0.2,
            1.5, 5.0, 1.0, 0.3,
            0.5, 1.0, 4.0, 0.8,
            0.2, 0.3, 0.8, 3.5,
        ];
        let x_true = [1.25f64, -0.75, 2.0, -0.5];
        let mut rhs = [0.0f64; 4];
        for r in 0..4 {
            for c in 0..4 {
                rhs[r] += a[r * 4 + c] * x_true[c];
            }
        }
        let x_sol = solve_spd_cholesky_f64(&a, &rhs, 4).expect("Cholesky SPD solve");
        let max_err = x_sol
            .iter()
            .zip(x_true.iter())
            .map(|(u, v)| (u - v).abs())
            .fold(0.0f64, f64::max);
        assert!(max_err < 1e-12, "Cholesky residual too large: {max_err:.3e}");

        // 2. End-to-end Tier-1 FastIrls session on builtin SegNetV2
        let mut sess = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Balanced,
            blank_is_silence: true,
            train_phone: true,
            train_syl: true,
        })
        .expect("init FastIrls SegNetV2")
        .with_mode(SegFinetuneMode::FastIrls);

        for i in 0..2u64 {
            let (pcm, spans, pb, sb) = synth_alternating_speech(16_000, 2.4, 0x1A15_0000 + i);
            sess.add_sample(&pcm, 16_000, &pb, &sb, &spans)
                .expect("add sample for FastIrls");
        }
        let prep = sess.prepare().expect("prepare FastIrls");
        assert_eq!(prep.total_epochs, 1, "FastIrls must run in a single closed-form step");
        let step = sess.step_epoch().expect("step FastIrls");
        assert_eq!(step.epoch, 1);
        assert!(step.train_loss.is_finite());
        let res = sess.finish("fast-irls-v2").expect("finish FastIrls");
        assert!(
            res.after_score + 1e-4 >= res.before_score,
            "rollback guard must prevent score regression: before={:.2}, after={:.2}",
            res.before_score,
            res.after_score
        );
        let reloaded = SegNetV2::from_bytes(&res.tgnn_bytes).expect("reparse FastIrls v2 .tgnn");
        assert_eq!(reloaded.header.model_tag, "fast-irls-v2");
    }

    #[test]
    fn test_tier2_film_lora_exact_merge_and_options_serde() {
        // 1. Verify FilmLoraAdapter::merge_into_layer matches forward_frame to < 1e-5
        let mut rng = DetRng::new(0xF11A_108A);
        let c_in = 16usize;
        let c_out = 12usize;
        let y_dim = 7usize;
        let k = 5usize;
        let base = LayerWeightsF32 {
            c_in,
            c_out,
            kernel: k,
            weights: (0..c_out * k * c_in)
                .map(|_| rng.next_signed_f32() * 0.2)
                .collect(),
            biases: (0..c_out).map(|_| rng.next_signed_f32() * 0.1).collect(),
        };
        let l1 = LayerWeightsF32 {
            c_in: c_out,
            c_out: y_dim,
            kernel: 1,
            weights: (0..y_dim * c_out)
                .map(|_| rng.next_signed_f32() * 0.2)
                .collect(),
            biases: (0..y_dim).map(|_| rng.next_signed_f32() * 0.1).collect(),
        };
        let mut adapter = FilmLoraAdapter::new(&base, 4, &mut rng);
        for v in &mut adapter.gamma {
            *v = 1.0 + rng.next_signed_f32() * 0.15;
        }
        for v in &mut adapter.lora_b {
            *v = rng.next_signed_f32() * 0.08;
        }
        for v in &mut adapter.delta_b0 {
            *v = rng.next_signed_f32() * 0.05;
        }

        let merged = adapter.merge_into_layer(&base);
        let t_len = 14usize;
        let trunk: Vec<f32> = (0..t_len * c_in).map(|_| rng.next_signed_f32()).collect();
        let mut patch = vec![0.0f32; k * c_in];
        let mut z0_base = vec![0.0f32; c_out];
        let mut u_lora = vec![0.0f32; 4];
        let mut z_a = vec![0.0f32; c_out];
        let mut h_a = vec![0.0f32; c_out];
        let mut y_a = vec![0.0f32; y_dim];
        let mut z_m = vec![0.0f32; c_out];
        let mut h_m = vec![0.0f32; c_out];
        let mut y_m = vec![0.0f32; y_dim];
        let mut max_diff = 0.0f32;
        let row0 = k * c_in;
        for t in 0..t_len {
            fill_conv_patch(&trunk, t_len, c_in, k, t, 0.0, None, &mut patch);
            for o in 0..c_out {
                z0_base[o] =
                    dot_f32_unrolled(&patch, &base.weights[o * row0..(o + 1) * row0]) + base.biases[o];
            }
            adapter.forward_frame_cached(
                &patch,
                &z0_base,
                &l1,
                HeadActKind::Silu,
                &mut u_lora,
                &mut z_a,
                &mut h_a,
                &mut y_a,
            );
            conv_head_forward_frame(
                &patch,
                &merged,
                &l1,
                HeadActKind::Silu,
                &mut z_m,
                &mut h_m,
                &mut y_m,
            );
            for o in 0..c_out {
                max_diff = max_diff.max((z_a[o] - z_m[o]).abs()).max((h_a[o] - h_m[o]).abs());
            }
            for o in 0..y_dim {
                max_diff = max_diff.max((y_a[o] - y_m[o]).abs());
            }
        }
        assert!(
            max_diff < 1e-5,
            "FilmLora merged weights must match adapter forward exactly, max_diff={max_diff:.3e}"
        );

        // 2. Verify SegFinetuneOptions / VadFinetuneOptions flat-JSON backward compatibility
        let legacy_seg: SegFinetuneOptions = serde_json::from_str(
            r#"{"intensity":"conservative","blankIsSilence":true,"trainPhone":true,"trainSyl":false}"#,
        )
        .expect("parse legacy SegFinetuneConfig JSON into SegFinetuneOptions");
        assert_eq!(legacy_seg.config.intensity, FinetuneIntensity::Conservative);
        assert!(legacy_seg.config.blank_is_silence);
        assert!(legacy_seg.config.train_phone);
        assert!(!legacy_seg.config.train_syl);
        assert_eq!(legacy_seg.base_mode, FinetuneBaseMode::Active);
        assert_eq!(legacy_seg.mode, SegFinetuneMode::FilmLora);
        assert!(!legacy_seg.train_manner);

        let custom_seg: SegFinetuneOptions = serde_json::from_str(
            r#"{"mode":"fastIrls","baseMode":"builtin","trainManner":true}"#,
        )
        .expect("parse extended SegFinetuneOptions JSON");
        assert_eq!(custom_seg.mode, SegFinetuneMode::FastIrls);
        assert_eq!(custom_seg.base_mode, FinetuneBaseMode::Builtin);
        assert!(custom_seg.train_manner);

        let legacy_vad: VadFinetuneOptions =
            serde_json::from_str(r#"{"intensity":"thorough","blankIsSilence":false}"#)
                .expect("parse legacy VadFinetuneConfig JSON into VadFinetuneOptions");
        assert_eq!(legacy_vad.config.intensity, FinetuneIntensity::Thorough);
        assert_eq!(legacy_vad.base_mode, FinetuneBaseMode::Active);
    }

    #[test]
    fn test_seg_v3_tier1_irls_channel_isolation_and_tier2_film_lora() {
        let net_v3 = build_synthetic_seg_v3_for_test();
        let init_v3_heads = net_v3.extract_head_weights_f32();
        let (pcm0, spans0, pb0, sb0) = synth_alternating_speech(16_000, 2.2, 0x3300_0001);
        let (pcm1, spans1, pb1, sb1) = synth_alternating_speech(16_000, 2.2, 0x3300_0002);

        // 1. Tier-1 FastIrls on SegNetV3: must isolate Bernoulli rows and preserve dt/conf/burst/phon!
        let mut sess_irls = SegFinetuneSession::new_v3(
            net_v3.clone(),
            SegFinetuneConfig {
                intensity: FinetuneIntensity::Balanced,
                blank_is_silence: true,
                train_phone: true,
                train_syl: true,
            },
        )
        .expect("init v3 FastIrls")
        .with_mode(SegFinetuneMode::FastIrls);
        assert!(sess_irls.is_v3());
        sess_irls
            .add_sample(&pcm0, 16_000, &pb0, &sb0, &spans0)
            .expect("add v3 sample 0");
        sess_irls
            .add_sample(&pcm1, 16_000, &pb1, &sb1, &spans1)
            .expect("add v3 sample 1");
        sess_irls.prepare().expect("prepare v3 FastIrls");
        sess_irls.step_epoch().expect("step v3 FastIrls");
        let res_irls = sess_irls.finish("v3-irls").expect("finish v3 FastIrls");
        let net_irls = SegNetV3::from_bytes(&res_irls.tgnn_bytes).expect("reparse v3 FastIrls");
        let after_irls = net_irls.extract_head_weights_f32();

        // Phone rows 2..7 (`pbnd_dt[0..2]`, `conf`, `burst[0..2]`) must be untouched!
        let p_in = init_v3_heads.head_phone_1.c_in;
        assert_eq!(
            after_irls.head_phone_1.weights[2 * p_in..7 * p_in],
            init_v3_heads.head_phone_1.weights[2 * p_in..7 * p_in],
            "SegNetV3 FastIrls must never modify phone_dt/conf/burst weights"
        );
        assert_eq!(
            after_irls.head_phone_1.biases[2..7],
            init_v3_heads.head_phone_1.biases[2..7],
            "SegNetV3 FastIrls must never modify phone_dt/conf/burst biases"
        );
        // Syl row 1 (`sbnd_dt`) must be untouched!
        let s_in = init_v3_heads.head_syl_1.c_in;
        assert_eq!(
            after_irls.head_syl_1.weights[s_in..2 * s_in],
            init_v3_heads.head_syl_1.weights[s_in..2 * s_in],
            "SegNetV3 FastIrls must never modify syl_dt weights"
        );
        assert_eq!(
            after_irls.head_syl_1.biases[1],
            init_v3_heads.head_syl_1.biases[1],
            "SegNetV3 FastIrls must never modify syl_dt bias"
        );
        assert_eq!(after_irls.head_phon_1.weights, init_v3_heads.head_phon_1.weights);

        // 2. Tier-2 FilmLora on SegNetV3 (k=5 SiLU heads + FP16_RAW outputs)
        let mut sess_lora = SegFinetuneSession::new_v3(
            net_v3.clone(),
            SegFinetuneConfig {
                intensity: FinetuneIntensity::Conservative,
                blank_is_silence: true,
                train_phone: true,
                train_syl: true,
            },
        )
        .expect("init v3 FilmLora")
        .with_mode(SegFinetuneMode::FilmLora);
        sess_lora
            .add_sample(&pcm0, 16_000, &pb0, &sb0, &spans0)
            .expect("add v3 lora sample 0");
        sess_lora
            .add_sample(&pcm1, 16_000, &pb1, &sb1, &spans1)
            .expect("add v3 lora sample 1");
        sess_lora.prepare().expect("prepare v3 FilmLora");
        for _ in 0..3 {
            let st = sess_lora.step_epoch().expect("step v3 FilmLora");
            assert!(st.train_loss.is_finite());
        }
        let res_lora = sess_lora.finish("v3-lora").expect("finish v3 FilmLora");
        let net_lora = SegNetV3::from_bytes(&res_lora.tgnn_bytes).expect("reparse v3 FilmLora");
        let after_lora = net_lora.extract_head_weights_f32();
        assert_eq!(
            after_lora.head_phone_1.weights[2 * p_in..7 * p_in],
            init_v3_heads.head_phone_1.weights[2 * p_in..7 * p_in],
            "SegNetV3 FilmLora must preserve frozen dt/conf/burst output rows"
        );
        let feats_v3 = extract_features_v3(&pcm0, 16_000, None);
        let out_v3 = net_lora.forward(&feats_v3.data, feats_v3.num_frames);
        assert_eq!(out_v3.n_frames, feats_v3.num_frames);
        assert!(out_v3.phone_bnd_5ms.iter().all(|v| v.is_finite()));
        assert!(out_v3.syl_bnd_10ms.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn test_negative_mining_without_spans_and_rollback_guard() {
        // 1. Verify high-confidence interior negative mining when blank_is_silence=false & speech_spans is empty
        let (pcm, _, pb, sb) = synth_alternating_speech(16_000, 3.0, 0x9E60_0001);
        let mut sess = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: false,
            train_phone: true,
            train_syl: true,
        })
        .expect("init seg session for negative mining");
        // Use only 2 sparse boundaries on a 3.0s clip so ±50ms covers at most ~22 frames
        let sparse_pb = vec![pb[0], pb[pb.len() / 2]];
        let sparse_sb = vec![sb[0]];
        let stats = sess
            .add_sample(&pcm, 16_000, &sparse_pb, &sparse_sb, &[])
            .expect("add sample without spans");
        let s0 = &sess.samples[0];
        let mut far_valid_negatives = 0usize;
        for t in 0..s0.num_frames {
            if !s0.valid_mask[t] {
                continue;
            }
            let t_sec = (t as f64) * 0.010 + 0.005;
            let far = sparse_pb
                .iter()
                .chain(sparse_sb.iter())
                .all(|&b| (b - t_sec).abs() > 0.055);
            if far {
                far_valid_negatives += 1;
            }
        }
        assert!(
            far_valid_negatives > 0 && stats.valid_frames > far_valid_negatives,
            "empty speech_spans with blank_is_silence=false must mine interior negatives outside ±50ms: far_neg={far_valid_negatives}, total_valid={}",
            stats.valid_frames
        );

        // 2. Verify strict post-quantization rollback guard reverts poisoned best_heads back to init_heads
        let (pcm2, spans2, pb2, sb2) = synth_alternating_speech(16_000, 2.5, 0x9E60_0002);
        let mut guard_sess = SegFinetuneSession::from_builtin(SegFinetuneConfig {
            intensity: FinetuneIntensity::Conservative,
            blank_is_silence: true,
            train_phone: true,
            train_syl: true,
        })
        .expect("init rollback guard session");
        guard_sess
            .add_sample(&pcm2, 16_000, &pb2, &sb2, &spans2)
            .expect("add sample");
        let prep = guard_sess.prepare().expect("prepare rollback guard");
        assert!(prep.val_frames > 0);
        guard_sess.step_epoch().expect("step 1 epoch");

        // Deliberately poison best_heads so it collapses to predicting zero boundaries
        guard_sess.best_heads.head_phone_1.weights.fill(0.0);
        guard_sess.best_heads.head_phone_1.biases.fill(-12.0);
        guard_sess.best_heads.head_syl_1.weights.fill(0.0);
        guard_sess.best_heads.head_syl_1.biases.fill(-12.0);

        let res = guard_sess.finish("rollback-guard").expect("finish with rollback guard");
        assert!(
            res.after_score + 1e-4 >= res.before_score,
            "rollback guard failed to protect against poisoned heads: before={:.2}, after={:.2}",
            res.before_score,
            res.after_score
        );
        let reloaded = SegNetV2::from_bytes(&res.tgnn_bytes).expect("parse rolled-back .tgnn");
        let reloaded_heads = reloaded
            .extract_head_weights_f32()
            .expect("extract rolled-back v2 head weights");
        let max_bias_diff = reloaded_heads
            .head_phone_1
            .biases
            .iter()
            .zip(guard_sess.init_heads.head_phone_1.biases.iter())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(
            max_bias_diff < 1e-5,
            "rolled-back .tgnn should restore init_heads biases, max_diff={max_bias_diff:.3e}"
        );
    }
}
