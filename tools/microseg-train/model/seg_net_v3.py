"""
TGrid-Seg 3.0 (`SegNetV3`, Tier B `SegNetV3-BiGRU-Pro`, ~3.66 MB `.tgnn v3`, `ver=3, arch_id=4`):
  - Input: [B, T, 64] 100 Hz acoustic features (`features_v3.rs` / `features_ref_v3.py`)
  - Stem (100 Hz): Conv1d(64 -> 192, k=5, s=1, replicate pad) + BN + SiLU [FP16_RAW at export]
  - High-Res 100 Hz Front: 4x ConvNeXt-SE(h=192, exp=384, k=7, d=(1,1,2,4), se_mid=32, se_pool=51, SiLU)
    saving block[1] -> skip[0] and block[3] -> skip[1]
  - Downsample (100 -> 50 Hz): Conv1d(192 -> 256, k=3, s=2, replicate pad) + BN + SiLU
    `T_50 = (T_100 + 1) // 2`
  - 50 Hz Contextual Core:
      - RMSNorm(256) -> BiGRU(256 -> 320, h_dir=160)
      - RMSNorm(320) -> BiGRU(320 -> 320, h_dir=160) + pre-norm residual
      - RMSNorm(320) -> BiGRU(320 -> 320, h_dir=160) + pre-norm residual
      - PW(320 -> 256) + BN + SiLU
      - 2x Context ConvNeXt-SE(h=256, exp=512, k=7, d=(4,8), se_mid=32, se_pool=25, SiLU)
      - Train-only 50 Hz SSL Distillation Projector: Linear(256 -> 64) [discarded at `.tgnn` export!]
  - U-Net Subpixel Upsample (50 -> 100 Hz) + Multi-Scale Skip Fusion:
      - SubPixUp2 PW(256 -> 384) + BN + SiLU -> interleave [T_50, 2, 192] -> trim to T_100
      - fuse1: concat(cur, skip[1]) -> PW(384 -> 192) + BN + SiLU
      - fuse0: concat(cur, skip[0]) -> PW(384 -> 192) + BN + SiLU
      - refine: 1x ConvNeXt-SE(h=192, exp=384, k=5, d=1, se_mid=32, se_pool=51, SiLU) -> `trunk_buf` [B, T, 192]
  - Three Decoupled Heads reading `trunk_buf` [B, 192, T] (final linear projections exported in FP16_RAW):
      1. `head_phone`: Conv1d(192 -> 128, k=5, BN+SiLU) -> PW(128 -> 7, FP16_RAW)
         [pbnd_0(+2.5ms), pbnd_1(+7.5ms), pbnd_dt0, pbnd_dt1, pbnd_conf, burst_0(+2.5ms), burst_1(+7.5ms)]
      2. `head_syl`:   Conv1d(192 -> 96,  k=5, BN+SiLU) -> PW(96  -> 2, FP16_RAW)
         [sbnd_10ms(+5.0ms), sbnd_dt]
      3. `head_phon`:  PW(192 -> 128, BN+SiLU) -> PW(128 -> 20, FP16_RAW)
         [8 manner classes + 12 continuous cross-lingual articulatory attributes]
  - Total Output Dim: 29 channels at 100 Hz.
  - Strict `.tgnn v3` hard cap: <= 4,900,000 bytes (Tier B ~3.66 MB).
"""
from __future__ import annotations

import copy
import math
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F

from model.microseg_net import fake_quant_per_channel
from model.vad_net_v2 import _run_gru_direction

# `.tgnn v3` Op IDs (frozen contract #15)
V3_OP_PW_1D = 0
V3_OP_DW_1D = 1
V3_OP_CONV_1D = 2
V3_OP_LOCAL_SE = 3
V3_OP_BIGRU = 4
V3_OP_CONCAT_SKIP_PW = 5
V3_OP_SUBPIX_UP2 = 6
V3_OP_RMSNORM = 7

# `.tgnn v3` Activation IDs (frozen contract #15)
V3_ACT_IDENTITY = 0
V3_ACT_RELU6 = 1
V3_ACT_SILU = 2
V3_ACT_GELU = 3
V3_ACT_HARDSWISH = 4

# `.tgnn v3` Quantization Kind IDs (frozen contract #15)
V3_QUANT_INT8_PER_CH = 0
V3_QUANT_FP16_RAW = 1
V3_QUANT_NONE = 2

# `.tgnn v3` Layer Flag Bits (frozen contract #15)
V3_FLAG_NONE = 0
V3_FLAG_RESIDUAL_ADD = 1 << 0
V3_FLAG_SAVE_RESIDUAL = 1 << 1
V3_FLAG_SAVE_SKIP = 1 << 2
V3_FLAG_FROM_TRUNK = 1 << 3
V3_FLAG_WRITE_HEAD_OUT = 1 << 4

SEG_V3_ARCH_ID = 4
SEG_V3_IN_DIM = 64
SEG_V3_TRUNK_DIM = 192
SEG_V3_OUT_DIM = 29
SEG_V3_SSL_DIM = 64
SEG_V3_MAX_BYTES = 4_900_000

# Output channel slices in 29-dim logits
SLICE_PBND = slice(0, 2)       # [0..2]: phone 5ms boundary logits (sigmoid)
SLICE_PBND_DT = slice(2, 4)    # [2..4]: phone sub-frame offset raw (tanh * 2.5 ms)
IDX_PBND_CONF = 4              # [4]:    boundary confidence logit (sigmoid)
SLICE_BURST = slice(5, 7)      # [5..7]: stop release burst 5ms logits (sigmoid)
IDX_SBND = 7                   # [7]:    syllable 10ms boundary logit (sigmoid)
IDX_SBND_DT = 8                # [8]:    syllable sub-frame offset raw (tanh * 5.0 ms)
SLICE_MANNER = slice(9, 17)    # [9..17]: 8-class manner logits
SLICE_ATTR = slice(17, 29)     # [17..29]: 12-dim articulatory attribute logits


def apply_act_v3(x: torch.Tensor, act_kind: int) -> torch.Tensor:
    if act_kind == V3_ACT_IDENTITY:
        return x
    if act_kind == V3_ACT_RELU6:
        return F.relu6(x)
    if act_kind == V3_ACT_SILU:
        return F.silu(x)
    if act_kind == V3_ACT_GELU:
        return F.gelu(x)
    if act_kind == V3_ACT_HARDSWISH:
        return F.hardswish(x)
    raise ValueError(f"Unknown V3 activation kind: {act_kind}")


class _Fp16FakeQuant(torch.autograd.Function):
    """Straight-through IEEE-754 float16 weight rounding for QAT parity on FP16_RAW layers."""

    @staticmethod
    def forward(ctx, w: torch.Tensor) -> torch.Tensor:
        return w.float().to(torch.float16).to(w.dtype)

    @staticmethod
    def backward(ctx, grad_output: torch.Tensor) -> torch.Tensor:
        return grad_output


def fake_quant_fp16(w: torch.Tensor) -> torch.Tensor:
    return _Fp16FakeQuant.apply(w)


class RMSNorm1dV3(nn.Module):
    """Channel-last RMSNorm matching Rust `OP_RMSNORM` (`eps = 1e-5`, scale-only `gamma`)."""

    def __init__(self, dim: int, eps: float = 1e-5):
        super().__init__()
        self.dim = int(dim)
        self.eps = float(eps)
        self.weight = nn.Parameter(torch.ones(self.dim, dtype=torch.float32))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, T, C]
        orig_dtype = x.dtype
        x_f32 = x.float()
        rms = torch.rsqrt(x_f32.pow(2).mean(dim=-1, keepdim=True) + self.eps)
        y = x_f32 * rms * self.weight.float()
        return y.to(orig_dtype)


class ReplicateConv1dV3(nn.Module):
    """Conv1d with replicate boundary padding, optional BN, and INT8 or FP16 QAT fake-quant."""

    def __init__(
        self,
        c_in: int,
        c_out: int,
        kernel: int = 1,
        stride: int = 1,
        dilation: int = 1,
        groups: int = 1,
        use_bn: bool = True,
        act_kind: int = V3_ACT_IDENTITY,
        quant_kind: int = V3_QUANT_INT8_PER_CH,
    ):
        super().__init__()
        self.c_in = int(c_in)
        self.c_out = int(c_out)
        self.kernel = int(kernel)
        self.stride = int(stride)
        self.dilation = int(dilation)
        self.groups = int(groups)
        self.act_kind = int(act_kind)
        self.quant_kind = int(quant_kind)
        self.pad = (self.kernel // 2) * self.dilation

        self.conv = nn.Conv1d(
            self.c_in,
            self.c_out,
            kernel_size=self.kernel,
            stride=self.stride,
            dilation=self.dilation,
            groups=self.groups,
            padding=0,
            bias=not use_bn,
        )
        self.bn = nn.BatchNorm1d(self.c_out) if use_bn else None
        self.qat_enabled = False

    def fold_bn(self) -> None:
        with torch.no_grad():
            w = self.conv.weight.data
            if not torch.isfinite(w).all():
                raise ValueError("Non-finite Conv1d weight in fold_bn")
            if self.conv.bias is not None and not torch.isfinite(self.conv.bias.data).all():
                raise ValueError("Non-finite Conv1d bias in fold_bn")
            if self.bn is None:
                if self.conv.bias is None:
                    self.conv.bias = nn.Parameter(torch.zeros(self.c_out, device=w.device, dtype=w.dtype))
                return
            bn = self.bn
            if bn.running_mean is None or bn.running_var is None:
                raise ValueError("BatchNorm1d missing running stats in fold_bn")
            var_clamped = bn.running_var.float().clamp(min=0.0)
            std = torch.sqrt(var_clamped + float(bn.eps))
            bn_w = bn.weight.float() if bn.weight is not None else torch.ones_like(var_clamped)
            bn_b = bn.bias.float() if bn.bias is not None else torch.zeros_like(var_clamped)
            scale = bn_w / std

            b = (
                self.conv.bias.data.float()
                if self.conv.bias is not None
                else torch.zeros(self.c_out, device=w.device, dtype=torch.float32)
            )
            w_folded = (w.float() * scale.view(-1, 1, 1)).to(w.dtype)
            b_folded = ((b - bn.running_mean.float()) * scale + bn_b).to(w.dtype)
            if not torch.isfinite(w_folded).all() or not torch.isfinite(b_folded).all():
                raise ValueError("Non-finite folded Conv1d parameters produced in fold_bn")

            self.conv.weight.data.copy_(w_folded)
            if self.conv.bias is None:
                self.conv.bias = nn.Parameter(b_folded.clone())
            else:
                self.conv.bias.data.copy_(b_folded)
            self.bn = None

    def _effective_weight(self) -> torch.Tensor:
        w = self.conv.weight
        if not self.qat_enabled:
            return w
        if self.quant_kind == V3_QUANT_INT8_PER_CH:
            return fake_quant_per_channel(w)
        if self.quant_kind == V3_QUANT_FP16_RAW:
            return fake_quant_fp16(w)
        return w

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C_in, T]
        if x.size(-1) == 0:
            out = x.new_zeros((x.size(0), self.c_out, 0))
            if torch.is_grad_enabled() and x.requires_grad:
                out = out + x.sum() * 0.0
            return out
        if self.pad > 0:
            x = F.pad(x, (self.pad, self.pad), mode="replicate")
        w = self._effective_weight()
        y = F.conv1d(
            x,
            w,
            bias=self.conv.bias,
            stride=self.stride,
            dilation=self.dilation,
            groups=self.groups,
        )
        if self.bn is not None:
            y = self.bn(y)
        return apply_act_v3(y, self.act_kind)


class LocalSE1dV3(nn.Module):
    """Shift-invariant Local Squeeze-Excitation (replicate avg pool -> fc1 -> act -> fc2 -> sigmoid)."""

    def __init__(
        self,
        channels: int,
        mid_channels: int = 32,
        pool_kernel: int = 51,
        act_kind: int = V3_ACT_SILU,
    ):
        super().__init__()
        assert pool_kernel % 2 == 1
        self.channels = int(channels)
        self.mid_channels = int(mid_channels)
        self.pool_kernel = int(pool_kernel)
        self.pad = self.pool_kernel // 2
        self.act_kind = int(act_kind)
        self.fc1 = nn.Conv1d(self.channels, self.mid_channels, kernel_size=1, bias=True)
        self.fc2 = nn.Conv1d(self.mid_channels, self.channels, kernel_size=1, bias=True)
        self.qat_enabled = False

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C, T]
        if x.size(-1) == 0:
            return x
        s = F.avg_pool1d(
            F.pad(x, (self.pad, self.pad), mode="replicate"),
            kernel_size=self.pool_kernel,
            stride=1,
        )
        w1 = fake_quant_per_channel(self.fc1.weight) if self.qat_enabled else self.fc1.weight
        w2 = fake_quant_per_channel(self.fc2.weight) if self.qat_enabled else self.fc2.weight
        g = apply_act_v3(F.conv1d(s, w1, bias=self.fc1.bias), self.act_kind)
        g = torch.sigmoid(F.conv1d(g, w2, bias=self.fc2.bias))
        return x * g


class ConvNeXtSEBlock1dV3(nn.Module):
    """ConvNeXt-LocalSE block with SiLU activation and optional stochastic depth (DropPath)."""

    def __init__(
        self,
        hidden_dim: int,
        exp_dim: int,
        kernel: int = 7,
        dilation: int = 1,
        se_mid: int = 32,
        se_pool: int = 51,
        act_kind: int = V3_ACT_SILU,
        drop_path: float = 0.0,
    ):
        super().__init__()
        self.hidden_dim = int(hidden_dim)
        self.exp_dim = int(exp_dim)
        self.kernel = int(kernel)
        self.dilation = int(dilation)
        self.se_mid = int(se_mid)
        self.se_pool = int(se_pool)
        self.act_kind = int(act_kind)
        self.drop_path = float(drop_path)

        self.dw = ReplicateConv1dV3(
            self.hidden_dim,
            self.hidden_dim,
            kernel=self.kernel,
            stride=1,
            dilation=self.dilation,
            groups=self.hidden_dim,
            use_bn=True,
            act_kind=V3_ACT_IDENTITY,
            quant_kind=V3_QUANT_INT8_PER_CH,
        )
        self.pw_exp = ReplicateConv1dV3(
            self.hidden_dim,
            self.exp_dim,
            kernel=1,
            use_bn=True,
            act_kind=self.act_kind,
            quant_kind=V3_QUANT_INT8_PER_CH,
        )
        self.pw_prj = ReplicateConv1dV3(
            self.exp_dim,
            self.hidden_dim,
            kernel=1,
            use_bn=True,
            act_kind=V3_ACT_IDENTITY,
            quant_kind=V3_QUANT_INT8_PER_CH,
        )
        self.se = LocalSE1dV3(
            self.hidden_dim,
            mid_channels=self.se_mid,
            pool_kernel=self.se_pool,
            act_kind=self.act_kind,
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.dw(x)
        h = self.pw_exp(h)
        h = self.pw_prj(h)
        h = self.se(h)
        if self.training and self.drop_path > 0.0:
            keep = 1.0 - self.drop_path
            mask = torch.empty((x.size(0), 1, 1), dtype=h.dtype, device=h.device).bernoulli_(keep)
            h = h * (mask / keep)
        return x + h


class PreNormBiGRUV3(nn.Module):
    """Pre-RMSNorm Bidirectional GRU supporting per-channel INT8 QAT (BF16/FP32 safe)."""

    def __init__(self, input_size: int, hidden_size: int, residual: bool = False):
        super().__init__()
        self.input_size = int(input_size)
        self.hidden_size = int(hidden_size)
        self.out_size = 2 * self.hidden_size
        self.residual = bool(residual)
        if self.residual and self.input_size != self.out_size:
            raise ValueError(f"Residual BiGRU requires input_size == 2*hidden_size, got {input_size} vs {self.out_size}")
        self.norm = RMSNorm1dV3(self.input_size, eps=1e-5)
        self.gru = nn.GRU(
            self.input_size,
            self.hidden_size,
            num_layers=1,
            batch_first=True,
            bidirectional=True,
        )
        self.qat_enabled = False

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, T, D]
        if x.size(1) == 0:
            out = x.new_zeros((x.size(0), 0, self.out_size))
            if torch.is_grad_enabled() and x.requires_grad:
                out = out + x.sum() * 0.0
            return out

        xn = self.norm(x)
        if self.qat_enabled:
            # Fake-quantize in FP32 (per-channel STE), run recurrence in input dtype (BF16/FP32)
            w_ih_f = fake_quant_per_channel(self.gru.weight_ih_l0).to(xn.dtype)
            w_hh_f = fake_quant_per_channel(self.gru.weight_hh_l0).to(xn.dtype)
            w_ih_b = fake_quant_per_channel(self.gru.weight_ih_l0_reverse).to(xn.dtype)
            w_hh_b = fake_quant_per_channel(self.gru.weight_hh_l0_reverse).to(xn.dtype)
            b_ih_f = self.gru.bias_ih_l0.to(xn.dtype)
            b_hh_f = self.gru.bias_hh_l0.to(xn.dtype)
            b_ih_b = self.gru.bias_ih_l0_reverse.to(xn.dtype)
            b_hh_b = self.gru.bias_hh_l0_reverse.to(xn.dtype)
            y_f = _run_gru_direction(xn, w_ih_f, w_hh_f, b_ih_f, b_hh_f, self.hidden_size, reverse=False)
            y_b = _run_gru_direction(xn, w_ih_b, w_hh_b, b_ih_b, b_hh_b, self.hidden_size, reverse=True)
            y = torch.cat([y_f, y_b], dim=-1)
        else:
            # Flatten params for fast cuDNN execution when not under STE fake-quant
            self.gru.flatten_parameters()
            y, _ = self.gru(xn)
        if self.residual:
            y = y + x
        return y


class SubPixUp2V3(nn.Module):
    """50 Hz -> 100 Hz sub-pixel upsampling: PW(c_in -> 2*c_out) + BN + act -> interleave 2x -> trim to T_100."""

    def __init__(self, c_in: int, c_out: int, act_kind: int = V3_ACT_SILU):
        super().__init__()
        self.c_in = int(c_in)
        self.c_out = int(c_out)
        self.act_kind = int(act_kind)
        self.pw = ReplicateConv1dV3(
            self.c_in,
            self.c_out * 2,
            kernel=1,
            use_bn=True,
            act_kind=self.act_kind,
            quant_kind=V3_QUANT_INT8_PER_CH,
        )

    def forward(self, x: torch.Tensor, target_len: int) -> torch.Tensor:
        # x: [B, C_in, T_50] -> returns [B, C_out, target_len]
        if target_len == 0 or x.size(-1) == 0:
            out = x.new_zeros((x.size(0), self.c_out, target_len))
            if torch.is_grad_enabled() and x.requires_grad:
                out = out + x.sum() * 0.0
            return out
        y = self.pw(x)  # [B, 2*C_out, T_50]
        bsz, _, t50 = y.shape
        # Match Rust/NumPy interleave: frame t50 emits [sub0=y[:, 0:C_out], sub1=y[:, C_out:2*C_out]]
        # In channel-last [T_50, 2*C_out] reshaped to [T_50, 2, C_out] -> [2*T_50, C_out]
        y_t = y.transpose(1, 2).reshape(bsz, t50 * 2, self.c_out)[:, :target_len, :]
        return y_t.transpose(1, 2).contiguous()


@dataclass
class ExportLayerSpecV3:
    name: str
    op_kind: int
    act_kind: int
    quant_kind: int
    flags: int
    in_c: int
    out_c: int
    kernel: int
    dilation: int
    stride: int
    aux: int
    module: Optional[nn.Module] = None
    weight_offset: int = 0
    param_offset: int = 0


class SegNetV3(nn.Module):
    """
    TGrid-Seg 3.0 Tier B (`SegNetV3-BiGRU-Pro`, ~3.66 MB `.tgnn v3`, `ver=3, arch_id=4`).

    Forward outputs:
      - `return_aux=False`: `logits [B, T, 29]`
      - `return_aux=True`:  dict with `logits [B, T, 29]`, `trunk [B, T, 192]`, `ssl_pred [B, T_50, 64]`
    """

    def __init__(
        self,
        in_dim: int = SEG_V3_IN_DIM,
        hires_dim: int = 192,
        ctx_dim: int = 256,
        gru_dir_dim: int = 160,
        se_mid: int = 32,
        hires_dilations: Tuple[int, ...] = (1, 1, 2, 4),
        ctx_dilations: Tuple[int, ...] = (4, 8),
        ssl_dim: int = SEG_V3_SSL_DIM,
        dropout: float = 0.10,
        drop_path: float = 0.08,
        rare_prior_bias: float = -2.8,
    ):
        super().__init__()
        self.in_dim = int(in_dim)
        self.hires_dim = int(hires_dim)
        self.ctx_dim = int(ctx_dim)
        self.gru_dir_dim = int(gru_dir_dim)
        self.gru_out_dim = 2 * self.gru_dir_dim
        self.se_mid = int(se_mid)
        self.hires_dilations = tuple(hires_dilations)
        self.ctx_dilations = tuple(ctx_dilations)
        self.ssl_dim = int(ssl_dim)

        # 1. High-Res 100 Hz Stem (FP16_RAW at export -> zero outlier SQNR loss!)
        self.stem = ReplicateConv1dV3(
            self.in_dim,
            self.hires_dim,
            kernel=5,
            stride=1,
            dilation=1,
            use_bn=True,
            act_kind=V3_ACT_SILU,
            quant_kind=V3_QUANT_FP16_RAW,
        )

        # 2. 4x High-Res 100 Hz ConvNeXt-SE (saves b1 -> skip[0], b3 -> skip[1])
        total_blks = len(self.hires_dilations) + len(self.ctx_dilations) + 1
        dp_rates = [drop_path * i / max(1, total_blks - 1) for i in range(total_blks)]
        self.hires_blocks = nn.ModuleList(
            [
                ConvNeXtSEBlock1dV3(
                    hidden_dim=self.hires_dim,
                    exp_dim=self.hires_dim * 2,
                    kernel=7,
                    dilation=d,
                    se_mid=self.se_mid,
                    se_pool=51,
                    act_kind=V3_ACT_SILU,
                    drop_path=dp_rates[i],
                )
                for i, d in enumerate(self.hires_dilations)
            ]
        )

        # 3. Stride-2 Downsample (100 Hz -> 50 Hz)
        self.down = ReplicateConv1dV3(
            self.hires_dim,
            self.ctx_dim,
            kernel=3,
            stride=2,
            dilation=1,
            use_bn=True,
            act_kind=V3_ACT_SILU,
            quant_kind=V3_QUANT_INT8_PER_CH,
        )

        # 4. 50 Hz Contextual Sequence Core: 3x Pre-RMSNorm BiGRU + PW proj + 2x Context ConvNeXt-SE
        self.gru0 = PreNormBiGRUV3(self.ctx_dim, self.gru_dir_dim, residual=False)
        self.gru1 = PreNormBiGRUV3(self.gru_out_dim, self.gru_dir_dim, residual=True)
        self.gru2 = PreNormBiGRUV3(self.gru_out_dim, self.gru_dir_dim, residual=True)
        self.gru_proj = ReplicateConv1dV3(
            self.gru_out_dim,
            self.ctx_dim,
            kernel=1,
            use_bn=True,
            act_kind=V3_ACT_SILU,
            quant_kind=V3_QUANT_INT8_PER_CH,
        )
        self.ctx_blocks = nn.ModuleList(
            [
                ConvNeXtSEBlock1dV3(
                    hidden_dim=self.ctx_dim,
                    exp_dim=self.ctx_dim * 2,
                    kernel=7,
                    dilation=d,
                    se_mid=self.se_mid,
                    se_pool=25,
                    act_kind=V3_ACT_SILU,
                    drop_path=dp_rates[len(self.hires_dilations) + i],
                )
                for i, d in enumerate(self.ctx_dilations)
            ]
        )

        # Train-only 50 Hz SSL feature distillation projector (256 -> 64, NOT exported to `.tgnn`!)
        self.ssl_proj = nn.Linear(self.ctx_dim, self.ssl_dim)

        # 5. 50 Hz -> 100 Hz Sub-pixel Upsample + Dual Multi-Scale Skip Fusion + Refine Block
        self.up_subpix = SubPixUp2V3(self.ctx_dim, self.hires_dim, act_kind=V3_ACT_SILU)
        self.fuse1 = ReplicateConv1dV3(
            self.hires_dim * 2,
            self.hires_dim,
            kernel=1,
            use_bn=True,
            act_kind=V3_ACT_SILU,
            quant_kind=V3_QUANT_INT8_PER_CH,
        )
        self.fuse0 = ReplicateConv1dV3(
            self.hires_dim * 2,
            self.hires_dim,
            kernel=1,
            use_bn=True,
            act_kind=V3_ACT_SILU,
            quant_kind=V3_QUANT_INT8_PER_CH,
        )
        self.refine = ConvNeXtSEBlock1dV3(
            hidden_dim=self.hires_dim,
            exp_dim=self.hires_dim * 2,
            kernel=5,
            dilation=1,
            se_mid=self.se_mid,
            se_pool=51,
            act_kind=V3_ACT_SILU,
            drop_path=dp_rates[-1],
        )
        self.drop = nn.Dropout(dropout) if dropout > 0.0 else nn.Identity()

        # 6. Three Decoupled Output Heads (final linear projections exported in FP16_RAW!)
        # Head 1: Phone [pbnd_0, pbnd_1, pbnd_dt0, pbnd_dt1, pbnd_conf, burst_0, burst_1] (7 ch)
        self.head_phone_0 = ReplicateConv1dV3(
            self.hires_dim, 128, kernel=5, use_bn=True, act_kind=V3_ACT_SILU, quant_kind=V3_QUANT_INT8_PER_CH
        )
        self.head_phone_1 = ReplicateConv1dV3(
            128, 7, kernel=1, use_bn=False, act_kind=V3_ACT_IDENTITY, quant_kind=V3_QUANT_FP16_RAW
        )

        # Head 2: Syllable [sbnd_10ms, sbnd_dt] (2 ch)
        self.head_syl_0 = ReplicateConv1dV3(
            self.hires_dim, 96, kernel=5, use_bn=True, act_kind=V3_ACT_SILU, quant_kind=V3_QUANT_INT8_PER_CH
        )
        self.head_syl_1 = ReplicateConv1dV3(
            96, 2, kernel=1, use_bn=False, act_kind=V3_ACT_IDENTITY, quant_kind=V3_QUANT_FP16_RAW
        )

        # Head 3: Phonetics [8 manner + 12 cross-lingual articulatory attributes] (20 ch)
        self.head_phon_0 = ReplicateConv1dV3(
            self.hires_dim, 128, kernel=1, use_bn=True, act_kind=V3_ACT_SILU, quant_kind=V3_QUANT_INT8_PER_CH
        )
        self.head_phon_1 = ReplicateConv1dV3(
            128, 20, kernel=1, use_bn=False, act_kind=V3_ACT_IDENTITY, quant_kind=V3_QUANT_FP16_RAW
        )

        self._init_rare_event_biases(float(rare_prior_bias))

    def _init_rare_event_biases(self, prior_bias: float = -2.8) -> None:
        with torch.no_grad():
            if self.head_phone_1.conv.bias is not None:
                self.head_phone_1.conv.bias.zero_()
                # pbnd_0, pbnd_1, burst_0, burst_1 start at rare-event prior (~5.7%)
                self.head_phone_1.conv.bias[0] = prior_bias
                self.head_phone_1.conv.bias[1] = prior_bias
                self.head_phone_1.conv.bias[5] = prior_bias
                self.head_phone_1.conv.bias[6] = prior_bias
                # pbnd_dt0, pbnd_dt1, pbnd_conf start neutral at 0.0
            if self.head_syl_1.conv.bias is not None:
                self.head_syl_1.conv.bias.zero_()
                self.head_syl_1.conv.bias[0] = prior_bias
                self.head_syl_1.conv.bias[1] = 0.0

    def enable_qat(self, enabled: bool = True) -> None:
        for m in self.modules():
            if isinstance(m, (ReplicateConv1dV3, LocalSE1dV3, PreNormBiGRUV3)):
                m.qat_enabled = bool(enabled)

    def fold_all_bn(self) -> None:
        self.eval()
        for m in self.modules():
            if isinstance(m, ReplicateConv1dV3):
                m.fold_bn()
        for name, p in self.named_parameters():
            if not torch.isfinite(p).all():
                raise ValueError(f"Non-finite parameter {name!r} after fold_all_bn")

    def fold_bn_for_export(self) -> "SegNetV3":
        cloned = copy.deepcopy(self).cpu().eval()
        cloned.fold_all_bn()
        return cloned

    fold_bn_copy = fold_bn_for_export

    def apply_head_calibration(
        self,
        temps: Sequence[float],
        bias_deltas: Optional[Sequence[float]] = None,
    ) -> None:
        """
        Fold per-channel temperature scaling `1/T_c` and additive bias shift `delta_b_c`
        directly into the 29 output channels (FP16 heads, zero runtime overhead).
        """
        if len(temps) != SEG_V3_OUT_DIM:
            raise ValueError(f"Expected {SEG_V3_OUT_DIM} temperatures, got {len(temps)}")
        if bias_deltas is not None and len(bias_deltas) != SEG_V3_OUT_DIM:
            raise ValueError(f"Expected {SEG_V3_OUT_DIM} bias_deltas, got {len(bias_deltas)}")

        t_arr = [max(float(t), 1e-3) for t in temps]
        d_arr = [float(d) for d in bias_deltas] if bias_deltas is not None else [0.0] * SEG_V3_OUT_DIM
        if any(not math.isfinite(v) for v in t_arr + d_arr):
            raise ValueError("Non-finite calibration parameter passed to apply_head_calibration")

        head_slices = [
            (self.head_phone_1.conv, 0, 7),
            (self.head_syl_1.conv, 7, 9),
            (self.head_phon_1.conv, 9, 29),
        ]
        with torch.no_grad():
            for conv, lo, hi in head_slices:
                t_vec = torch.tensor(t_arr[lo:hi], device=conv.weight.device, dtype=torch.float32)
                d_vec = torch.tensor(d_arr[lo:hi], device=conv.weight.device, dtype=torch.float32)
                w_new = (conv.weight.data.float() / t_vec.view(-1, 1, 1)).to(conv.weight.dtype)
                conv.weight.data.copy_(w_new)
                if conv.bias is None:
                    conv.bias = nn.Parameter(d_vec.to(conv.weight.dtype).clone())
                else:
                    b_new = (conv.bias.data.float() / t_vec + d_vec).to(conv.bias.dtype)
                    conv.bias.data.copy_(b_new)

    def forward(
        self,
        x: torch.Tensor,
        return_aux: bool = False,
    ) -> torch.Tensor | Dict[str, torch.Tensor]:
        # x: [B, T, 64]
        bsz, t_100, _ = x.shape
        if t_100 == 0:
            logits_empty = x.new_zeros((bsz, 0, SEG_V3_OUT_DIM))
            if torch.is_grad_enabled() and x.requires_grad:
                logits_empty = logits_empty + x.sum() * 0.0
            if not return_aux:
                return logits_empty
            return {
                "logits": logits_empty,
                "trunk": x.new_zeros((bsz, 0, self.hires_dim)),
                "ssl_pred": x.new_zeros((bsz, 0, self.ssl_dim)),
            }

        # 100 Hz front
        h = self.stem(x.transpose(1, 2))  # [B, 192, T]
        skip0: Optional[torch.Tensor] = None
        skip1: Optional[torch.Tensor] = None
        for idx, blk in enumerate(self.hires_blocks):
            h = blk(h)
            if idx == 1:
                skip0 = h
            elif idx == 3:
                skip1 = h
        assert skip0 is not None and skip1 is not None

        # Downsample 100 -> 50 Hz
        h50 = self.down(h)  # [B, 256, T_50]
        g = h50.transpose(1, 2)  # [B, T_50, 256]
        g = self.drop(g)
        g = self.gru0(g)  # [B, T_50, 320]
        g = self.drop(g)
        g = self.gru1(g)  # [B, T_50, 320]
        g = self.drop(g)
        g = self.gru2(g)  # [B, T_50, 320]

        c50 = self.gru_proj(g.transpose(1, 2))  # [B, 256, T_50]
        for blk in self.ctx_blocks:
            c50 = blk(c50)

        ssl_pred = self.ssl_proj(c50.transpose(1, 2)) if return_aux else None  # [B, T_50, 64]

        # Upsample 50 -> 100 Hz + U-Net dual skip fusion + refine
        u = self.up_subpix(c50, target_len=t_100)  # [B, 192, T]
        u = self.fuse1(torch.cat([u, skip1], dim=1))  # [B, 192, T]
        u = self.fuse0(torch.cat([u, skip0], dim=1))  # [B, 192, T]
        trunk = self.refine(u)  # [B, 192, T]
        trunk_d = self.drop(trunk)

        # Three decoupled heads
        p_lg = self.head_phone_1(self.head_phone_0(trunk_d))  # [B, 7, T]
        s_lg = self.head_syl_1(self.head_syl_0(trunk_d))      # [B, 2, T]
        m_lg = self.head_phon_1(self.head_phon_0(trunk_d))    # [B, 20, T]

        logits = torch.cat([p_lg, s_lg, m_lg], dim=1).transpose(1, 2)  # [B, T, 29]
        if not return_aux:
            return logits
        assert ssl_pred is not None
        return {
            "logits": logits,
            "trunk": trunk.transpose(1, 2),  # [B, T, 192]
            "ssl_pred": ssl_pred,            # [B, T_50, 64]
        }

    def export_layer_specs(self) -> List[ExportLayerSpecV3]:
        """Emit exact ordered `LayerDescV3` sequence matching `#15` (excluding train-only `ssl_proj`)."""
        specs: List[ExportLayerSpecV3] = []

        def _add_convnext_block(prefix: str, blk: ConvNeXtSEBlock1dV3, save_skip_slot: Optional[int] = None) -> None:
            specs.append(
                ExportLayerSpecV3(
                    f"{prefix}.dw",
                    V3_OP_DW_1D,
                    V3_ACT_IDENTITY,
                    V3_QUANT_INT8_PER_CH,
                    V3_FLAG_SAVE_RESIDUAL,
                    blk.hidden_dim,
                    blk.hidden_dim,
                    blk.kernel,
                    blk.dilation,
                    1,
                    0,
                    blk.dw,
                )
            )
            specs.append(
                ExportLayerSpecV3(
                    f"{prefix}.pw_exp",
                    V3_OP_PW_1D,
                    blk.act_kind,
                    V3_QUANT_INT8_PER_CH,
                    V3_FLAG_NONE,
                    blk.hidden_dim,
                    blk.exp_dim,
                    1,
                    1,
                    1,
                    0,
                    blk.pw_exp,
                )
            )
            specs.append(
                ExportLayerSpecV3(
                    f"{prefix}.pw_prj",
                    V3_OP_PW_1D,
                    V3_ACT_IDENTITY,
                    V3_QUANT_INT8_PER_CH,
                    V3_FLAG_NONE,
                    blk.exp_dim,
                    blk.hidden_dim,
                    1,
                    1,
                    1,
                    0,
                    blk.pw_prj,
                )
            )
            se_flags = V3_FLAG_RESIDUAL_ADD
            se_aux = 0
            if save_skip_slot is not None:
                se_flags |= V3_FLAG_SAVE_SKIP
                se_aux = int(save_skip_slot)
            specs.append(
                ExportLayerSpecV3(
                    f"{prefix}.se",
                    V3_OP_LOCAL_SE,
                    blk.act_kind,
                    V3_QUANT_INT8_PER_CH,
                    se_flags,
                    blk.hidden_dim,
                    blk.hidden_dim,
                    blk.se_pool,
                    blk.se_mid,  # dilation holds se_mid per #15
                    1,
                    se_aux,
                    blk.se,
                )
            )

        # L00: Stem (FP16_RAW)
        specs.append(
            ExportLayerSpecV3(
                "stem",
                V3_OP_CONV_1D,
                V3_ACT_SILU,
                V3_QUANT_FP16_RAW,
                V3_FLAG_NONE,
                self.in_dim,
                self.hires_dim,
                5,
                1,
                1,
                0,
                self.stem,
            )
        )

        # 4x HiRes ConvNeXt-SE @ 100 Hz
        for i, blk in enumerate(self.hires_blocks):
            slot = 0 if i == 1 else (1 if i == 3 else None)
            _add_convnext_block(f"hires{i}", blk, save_skip_slot=slot)

        # Stride-2 Downsample (100 -> 50 Hz)
        specs.append(
            ExportLayerSpecV3(
                "down",
                V3_OP_CONV_1D,
                V3_ACT_SILU,
                V3_QUANT_INT8_PER_CH,
                V3_FLAG_NONE,
                self.hires_dim,
                self.ctx_dim,
                3,
                1,
                2,
                0,
                self.down,
            )
        )

        # 3x Pre-RMSNorm BiGRU @ 50 Hz
        for idx, gmod in enumerate((self.gru0, self.gru1, self.gru2)):
            norm_flags = V3_FLAG_SAVE_RESIDUAL if gmod.residual else V3_FLAG_NONE
            gru_flags = V3_FLAG_RESIDUAL_ADD if gmod.residual else V3_FLAG_NONE
            specs.append(
                ExportLayerSpecV3(
                    f"gru{idx}.norm",
                    V3_OP_RMSNORM,
                    V3_ACT_IDENTITY,
                    V3_QUANT_NONE,
                    norm_flags,
                    gmod.input_size,
                    gmod.input_size,
                    0,
                    1,
                    1,
                    0,
                    gmod.norm,
                )
            )
            specs.append(
                ExportLayerSpecV3(
                    f"gru{idx}.bigru",
                    V3_OP_BIGRU,
                    V3_ACT_IDENTITY,
                    V3_QUANT_INT8_PER_CH,
                    gru_flags,
                    gmod.input_size,
                    gmod.out_size,  # 2 * h_dir per #15
                    0,
                    1,
                    1,
                    0,
                    gmod,
                )
            )

        # Project 320 -> 256 @ 50 Hz
        specs.append(
            ExportLayerSpecV3(
                "gru_proj",
                V3_OP_PW_1D,
                V3_ACT_SILU,
                V3_QUANT_INT8_PER_CH,
                V3_FLAG_NONE,
                self.gru_out_dim,
                self.ctx_dim,
                1,
                1,
                1,
                0,
                self.gru_proj,
            )
        )

        # 2x Context ConvNeXt-SE @ 50 Hz
        for i, blk in enumerate(self.ctx_blocks):
            _add_convnext_block(f"ctx{i}", blk, save_skip_slot=None)

        # SubPixUp2 (50 -> 100 Hz)
        specs.append(
            ExportLayerSpecV3(
                "up_subpix",
                V3_OP_SUBPIX_UP2,
                V3_ACT_SILU,
                V3_QUANT_INT8_PER_CH,
                V3_FLAG_NONE,
                self.ctx_dim,
                self.hires_dim,
                1,
                1,
                2,
                0,
                self.up_subpix.pw,
            )
        )

        # Dual U-Net skip fusions
        specs.append(
            ExportLayerSpecV3(
                "fuse1",
                V3_OP_CONCAT_SKIP_PW,
                V3_ACT_SILU,
                V3_QUANT_INT8_PER_CH,
                V3_FLAG_NONE,
                self.hires_dim * 2,
                self.hires_dim,
                1,
                1,
                1,
                1,  # skip slot 1 (b3)
                self.fuse1,
            )
        )
        specs.append(
            ExportLayerSpecV3(
                "fuse0",
                V3_OP_CONCAT_SKIP_PW,
                V3_ACT_SILU,
                V3_QUANT_INT8_PER_CH,
                V3_FLAG_NONE,
                self.hires_dim * 2,
                self.hires_dim,
                1,
                1,
                1,
                0,  # skip slot 0 (b1)
                self.fuse0,
            )
        )

        # Refine ConvNeXt-SE -> trunk_buf (192)
        _add_convnext_block("refine", self.refine, save_skip_slot=None)

        # Head 1: Phone (7 ch, aux=0)
        specs.append(
            ExportLayerSpecV3(
                "head_phone.0",
                V3_OP_CONV_1D,
                V3_ACT_SILU,
                V3_QUANT_INT8_PER_CH,
                V3_FLAG_FROM_TRUNK,
                self.hires_dim,
                128,
                5,
                1,
                1,
                0,
                self.head_phone_0,
            )
        )
        specs.append(
            ExportLayerSpecV3(
                "head_phone.1",
                V3_OP_PW_1D,
                V3_ACT_IDENTITY,
                V3_QUANT_FP16_RAW,
                V3_FLAG_WRITE_HEAD_OUT,
                128,
                7,
                1,
                1,
                1,
                0,
                self.head_phone_1,
            )
        )

        # Head 2: Syllable (2 ch, aux=7)
        specs.append(
            ExportLayerSpecV3(
                "head_syl.0",
                V3_OP_CONV_1D,
                V3_ACT_SILU,
                V3_QUANT_INT8_PER_CH,
                V3_FLAG_FROM_TRUNK,
                self.hires_dim,
                96,
                5,
                1,
                1,
                0,
                self.head_syl_0,
            )
        )
        specs.append(
            ExportLayerSpecV3(
                "head_syl.1",
                V3_OP_PW_1D,
                V3_ACT_IDENTITY,
                V3_QUANT_FP16_RAW,
                V3_FLAG_WRITE_HEAD_OUT,
                96,
                2,
                1,
                1,
                1,
                7,
                self.head_syl_1,
            )
        )

        # Head 3: Phonetics (20 ch, aux=9)
        specs.append(
            ExportLayerSpecV3(
                "head_phon.0",
                V3_OP_PW_1D,
                V3_ACT_SILU,
                V3_QUANT_INT8_PER_CH,
                V3_FLAG_FROM_TRUNK,
                self.hires_dim,
                128,
                1,
                1,
                1,
                0,
                self.head_phon_0,
            )
        )
        specs.append(
            ExportLayerSpecV3(
                "head_phon.1",
                V3_OP_PW_1D,
                V3_ACT_IDENTITY,
                V3_QUANT_FP16_RAW,
                V3_FLAG_WRITE_HEAD_OUT,
                128,
                20,
                1,
                1,
                1,
                9,
                self.head_phon_1,
            )
        )
        return specs

    def estimate_tgnn_v3_bytes(self) -> Dict[str, int]:
        """Exact `.tgnn v3` byte & parameter estimator verifying strict <= 4,900,000 B cap."""
        specs = self.export_layer_specs()
        n_layers = len(specs)
        ch_cnt = 0
        w_bytes = 0
        w_params = 0

        for sp in specs:
            ci, co, k = sp.in_c, sp.out_c, sp.kernel
            if sp.op_kind in (V3_OP_PW_1D, V3_OP_CONCAT_SKIP_PW):
                n_w = ci * co
                n_ch = co
            elif sp.op_kind == V3_OP_DW_1D:
                n_w = k * co
                n_ch = co
            elif sp.op_kind == V3_OP_CONV_1D:
                n_w = co * k * ci
                n_ch = co
            elif sp.op_kind == V3_OP_LOCAL_SE:
                se_mid = sp.dilation
                n_w = 2 * ci * se_mid
                n_ch = se_mid + ci
            elif sp.op_kind == V3_OP_BIGRU:
                h = co // 2
                n_w = 6 * h * (ci + h)
                n_ch = 12 * h
            elif sp.op_kind == V3_OP_SUBPIX_UP2:
                n_w = ci * (2 * co)
                n_ch = 2 * co
            elif sp.op_kind == V3_OP_RMSNORM:
                n_w = 0
                n_ch = ci
            else:
                raise ValueError(f"Unsupported V3 op_kind={sp.op_kind}")

            w_params += n_w
            ch_cnt += n_ch
            if sp.quant_kind == V3_QUANT_INT8_PER_CH:
                w_bytes += n_w
            elif sp.quant_kind == V3_QUANT_FP16_RAW:
                w_bytes += n_w * 2
            elif sp.quant_kind == V3_QUANT_NONE:
                pass
            else:
                raise ValueError(f"Unsupported quant_kind={sp.quant_kind}")

        header_bytes = 64
        desc_bytes = n_layers * 24
        param_bytes = ch_cnt * 8  # f32 scales + f32 biases
        total_bytes = header_bytes + desc_bytes + param_bytes + w_bytes
        if total_bytes > SEG_V3_MAX_BYTES:
            raise ValueError(f"SegNetV3 exceeds 4.9 MB hard cap: {total_bytes:,} B > {SEG_V3_MAX_BYTES:,} B")
        return {
            "num_layers": n_layers,
            "weight_params": w_params,
            "channel_count": ch_cnt,
            "weight_bytes": w_bytes,
            "param_bytes": param_bytes,
            "desc_bytes": desc_bytes,
            "header_bytes": header_bytes,
            "total_bytes": total_bytes,
        }


if __name__ == "__main__":
    m = SegNetV3(dropout=0.0)
    est = m.estimate_tgnn_v3_bytes()
    print(f"SegNetV3-BiGRU-Pro estimate: {est} ({est['total_bytes']/1e6:.3f} MB / {est['total_bytes']/1048576:.3f} MiB)")
    assert est["total_bytes"] <= 3_750_000, f"Unexpected Tier B size: {est['total_bytes']}"
    x = torch.randn(2, 155, SEG_V3_IN_DIM)
    out = m(x, return_aux=True)
    print(
        f"Forward OK: logits={tuple(out['logits'].shape)}, "
        f"trunk={tuple(out['trunk'].shape)}, ssl_pred={tuple(out['ssl_pred'].shape)}"
    )
