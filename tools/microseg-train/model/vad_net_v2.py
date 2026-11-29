"""
TGrid-VAD 2.0 PyTorch model definition (~190 KiB INT8 `.tgnn v2`):
  - Input: [B, T, 48] dual-anchor 100 Hz acoustic features
  - Stem: Stride=2 Conv1d(48 -> 64, k=5, replicate pad) + BN + ReLU6  (100 Hz -> 50 Hz)
  - 2x ConvNeXt-SE blocks (h=64, exp=96, k=5, d=1,2, LocalSE pool=51)
  - 2x BiGRU layers at 50 Hz (h_dir=64 -> 128, Layer 2 wrapped with residual)
  - Subframe Head: 128 -> 64 (BN + ReLU6) -> 6 (split into 2x 10 ms subframes [p_vad, p_obstruent, p_stop_cl])
  - Exact BN folding, per-channel symmetric INT8 QAT (including cuDNN-accelerated `torch._VF.gru` QAT!),
    and exact NumPy float32/f64 quantized simulation matching Rust `crates/tg-core/src/nn/tgnn_v2.rs`.
"""
from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import List, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from model.microseg_net import fake_quant_per_channel

OP_POINTWISE_1D = 0
OP_DEPTHWISE_1D = 1
OP_CONV_1D = 2
OP_LOCAL_SE = 3
OP_BIGRU = 4

ACT_IDENTITY = 0
ACT_RELU6 = 1
ACT_SILU = 2
ACT_HARDSWISH = 3

RES_NONE = 0
RES_PUSH_AND_KEEP = 1
RES_POP_AND_ADD = 2
RES_WRAP_RESIDUAL = 3


class ReplicateConv1dV2(nn.Module):
    def __init__(
        self,
        c_in: int,
        c_out: int,
        kernel: int = 1,
        stride: int = 1,
        dilation: int = 1,
        groups: int = 1,
        use_bn: bool = True,
        act_kind: int = ACT_IDENTITY,
    ):
        super().__init__()
        self.c_in = c_in
        self.c_out = c_out
        self.kernel = kernel
        self.stride = stride
        self.dilation = dilation
        self.groups = groups
        self.act_kind = act_kind
        self.pad = (kernel // 2) * dilation

        self.conv = nn.Conv1d(
            c_in,
            c_out,
            kernel_size=kernel,
            stride=stride,
            dilation=dilation,
            groups=groups,
            padding=0,
            bias=not use_bn,
        )
        self.bn = nn.BatchNorm1d(c_out) if use_bn else None
        self.qat_enabled = False

    def fold_bn(self) -> None:
        if self.bn is None:
            return
        with torch.no_grad():
            bn = self.bn
            std = torch.sqrt(bn.running_var + bn.eps)
            scale = bn.weight / std
            w = self.conv.weight.data
            b = (
                self.conv.bias.data
                if self.conv.bias is not None
                else torch.zeros(self.c_out, device=w.device, dtype=w.dtype)
            )
            w_folded = w * scale.view(-1, 1, 1)
            b_folded = (b - bn.running_mean) * scale + bn.bias
            self.conv.weight.data.copy_(w_folded)
            if self.conv.bias is None:
                self.conv.bias = nn.Parameter(b_folded.clone())
            else:
                self.conv.bias.data.copy_(b_folded)
            self.bn = None

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if self.pad > 0:
            x = F.pad(x, (self.pad, self.pad), mode="replicate")
        w = fake_quant_per_channel(self.conv.weight) if self.qat_enabled else self.conv.weight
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
        if self.act_kind == ACT_RELU6:
            y = F.relu6(y)
        elif self.act_kind == ACT_SILU:
            y = F.silu(y)
        elif self.act_kind == ACT_HARDSWISH:
            y = F.hardswish(y)
        return y


class LocalSE1d(nn.Module):
    """Shift-invariant Local Squeeze-Excitation (replicate-padded local avg pool + FC1 + FC2 + sigmoid)."""

    def __init__(self, channels: int, mid_channels: int = 16, pool_kernel: int = 51, act_kind: int = ACT_RELU6):
        super().__init__()
        assert pool_kernel % 2 == 1
        self.channels = channels
        self.mid_channels = mid_channels
        self.pool_kernel = pool_kernel
        self.pad = pool_kernel // 2
        self.act_kind = act_kind
        self.fc1 = nn.Conv1d(channels, mid_channels, kernel_size=1, bias=True)
        self.fc2 = nn.Conv1d(mid_channels, channels, kernel_size=1, bias=True)
        self.qat_enabled = False

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C, T]
        s = F.avg_pool1d(F.pad(x, (self.pad, self.pad), mode="replicate"), kernel_size=self.pool_kernel, stride=1)
        w1 = fake_quant_per_channel(self.fc1.weight) if self.qat_enabled else self.fc1.weight
        w2 = fake_quant_per_channel(self.fc2.weight) if self.qat_enabled else self.fc2.weight
        g = F.conv1d(s, w1, bias=self.fc1.bias)
        if self.act_kind == ACT_RELU6:
            g = F.relu6(g)
        elif self.act_kind == ACT_SILU:
            g = F.silu(g)
        elif self.act_kind == ACT_HARDSWISH:
            g = F.hardswish(g)
        g = torch.sigmoid(F.conv1d(g, w2, bias=self.fc2.bias))
        return x * g


class ConvNeXtSEBlock1d(nn.Module):
    def __init__(self, hidden_dim: int = 64, exp_dim: int = 96, dilation: int = 1, se_mid: int = 16, se_pool: int = 51):
        super().__init__()
        self.hidden_dim = hidden_dim
        self.exp_dim = exp_dim
        self.dilation = dilation
        self.dw = ReplicateConv1dV2(
            hidden_dim, hidden_dim, kernel=5, stride=1, dilation=dilation, groups=hidden_dim, use_bn=True, act_kind=ACT_IDENTITY
        )
        self.pw_exp = ReplicateConv1dV2(
            hidden_dim, exp_dim, kernel=1, use_bn=True, act_kind=ACT_RELU6
        )
        self.pw_prj = ReplicateConv1dV2(
            exp_dim, hidden_dim, kernel=1, use_bn=True, act_kind=ACT_IDENTITY
        )
        self.se = LocalSE1d(hidden_dim, mid_channels=se_mid, pool_kernel=se_pool, act_kind=ACT_RELU6)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.dw(x)
        h = self.pw_exp(h)
        h = self.pw_prj(h)
        h = self.se(h)
        return x + h


class QuantBiGRU1d(nn.Module):
    """Bidirectional GRU supporting cuDNN-accelerated per-channel INT8 QAT via `torch._VF.gru`."""

    def __init__(self, input_size: int, hidden_size: int, residual: bool = False):
        super().__init__()
        self.input_size = input_size
        self.hidden_size = hidden_size
        self.residual = residual
        if residual:
            assert input_size == 2 * hidden_size
        self.gru = nn.GRU(input_size, hidden_size, num_layers=1, batch_first=True, bidirectional=True)
        self.qat_enabled = False

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, T, D]
        if self.qat_enabled:
            hx = x.new_zeros((2, x.size(0), self.hidden_size))
            params = [
                fake_quant_per_channel(self.gru.weight_ih_l0),
                fake_quant_per_channel(self.gru.weight_hh_l0),
                self.gru.bias_ih_l0,
                self.gru.bias_hh_l0,
                fake_quant_per_channel(self.gru.weight_ih_l0_reverse),
                fake_quant_per_channel(self.gru.weight_hh_l0_reverse),
                self.gru.bias_ih_l0_reverse,
                self.gru.bias_hh_l0_reverse,
            ]
            y, _ = torch._VF.gru(x, hx, params, True, 1, 0.0, self.training, True, True)
        else:
            y, _ = self.gru(x)
        if self.residual:
            y = y + x
        return y


@dataclass
class ExportLayerSpecV2:
    name: str
    op_kind: int
    act_kind: int
    res_mode: int
    kernel: int
    stride: int
    dilation: int
    c_in: int
    c_out: int
    module: nn.Module


class VadNetV2(nn.Module):
    """
    TGrid-VAD 2.0 (~190 KiB INT8 `.tgnn v2`):
      100 Hz 48-dim -> Stride=2 Conv Stem (50 Hz, h=64)
      -> 2x ConvNeXt-SE (h=64, exp=96, d=1,2, LocalSE pool=51)
      -> 2x BiGRU (h_dir=64 -> 128, L2 residual)
      -> Subframe Head (128 -> 64 -> 6) -> unpack to 100 Hz [B, T, 3]
    """

    def __init__(
        self,
        in_dim: int = 48,
        hidden_dim: int = 64,
        exp_dim: int = 96,
        se_mid: int = 16,
        se_pool: int = 51,
        gru_hidden: int = 64,
        dilations: Tuple[int, ...] = (1, 2),
        dropout: float = 0.1,
    ):
        super().__init__()
        self.in_dim = in_dim
        self.hidden_dim = hidden_dim
        self.exp_dim = exp_dim
        self.se_mid = se_mid
        self.se_pool = se_pool
        self.gru_hidden = gru_hidden
        self.dilations = tuple(dilations)

        self.stem = ReplicateConv1dV2(in_dim, hidden_dim, kernel=5, stride=2, dilation=1, use_bn=True, act_kind=ACT_RELU6)
        self.blocks = nn.ModuleList(
            [ConvNeXtSEBlock1d(hidden_dim, exp_dim, d, se_mid=se_mid, se_pool=se_pool) for d in self.dilations]
        )
        self.drop = nn.Dropout(dropout) if dropout > 0 else nn.Identity()
        self.bigru0 = QuantBiGRU1d(hidden_dim, gru_hidden, residual=False)
        self.bigru1 = QuantBiGRU1d(gru_hidden * 2, gru_hidden, residual=True)
        self.head_hid = ReplicateConv1dV2(gru_hidden * 2, hidden_dim, kernel=1, use_bn=True, act_kind=ACT_RELU6)
        self.head_out = ReplicateConv1dV2(hidden_dim, 6, kernel=1, use_bn=False, act_kind=ACT_IDENTITY)

    def all_layer_specs(self) -> List[ExportLayerSpecV2]:
        h = self.hidden_dim
        gh = self.gru_hidden
        specs: List[ExportLayerSpecV2] = [
            ExportLayerSpecV2("stem", OP_CONV_1D, ACT_RELU6, RES_NONE, 5, 2, 1, self.in_dim, h, self.stem),
        ]
        for idx, (blk, d) in enumerate(zip(self.blocks, self.dilations)):
            specs.append(ExportLayerSpecV2(f"b{idx}_dw", OP_DEPTHWISE_1D, ACT_IDENTITY, RES_PUSH_AND_KEEP, 5, 1, d, h, h, blk.dw))
            specs.append(ExportLayerSpecV2(f"b{idx}_pw_exp", OP_POINTWISE_1D, ACT_RELU6, RES_NONE, 1, 1, 1, h, self.exp_dim, blk.pw_exp))
            specs.append(ExportLayerSpecV2(f"b{idx}_pw_prj", OP_POINTWISE_1D, ACT_IDENTITY, RES_NONE, 1, 1, 1, self.exp_dim, h, blk.pw_prj))
            specs.append(ExportLayerSpecV2(f"b{idx}_se", OP_LOCAL_SE, ACT_RELU6, RES_POP_AND_ADD, self.se_pool, 1, 1, h, self.se_mid, blk.se))
        specs.append(ExportLayerSpecV2("bigru_0", OP_BIGRU, ACT_IDENTITY, RES_NONE, 0, 1, 1, h, gh, self.bigru0))
        specs.append(ExportLayerSpecV2("bigru_1", OP_BIGRU, ACT_IDENTITY, RES_WRAP_RESIDUAL, 0, 1, 1, gh * 2, gh, self.bigru1))
        specs.append(ExportLayerSpecV2("head_hid", OP_POINTWISE_1D, ACT_RELU6, RES_NONE, 1, 1, 1, gh * 2, h, self.head_hid))
        specs.append(ExportLayerSpecV2("head_out", OP_POINTWISE_1D, ACT_IDENTITY, RES_NONE, 1, 1, 1, h, 6, self.head_out))
        return specs

    def fold_all_bn(self) -> None:
        self.eval()
        for spec in self.all_layer_specs():
            if isinstance(spec.module, ReplicateConv1dV2):
                spec.module.fold_bn()

    def enable_qat(self, enabled: bool = True) -> None:
        for spec in self.all_layer_specs():
            if hasattr(spec.module, "qat_enabled"):
                spec.module.qat_enabled = enabled

    def apply_temperature_calibration(self, temps: Tuple[float, float, float]) -> None:
        """Fold per-channel temperature scaling directly into head_out (zero runtime overhead)."""
        t_vec = torch.tensor([temps[0], temps[1], temps[2], temps[0], temps[1], temps[2]], dtype=torch.float32)
        with torch.no_grad():
            t_dev = t_vec.to(self.head_out.conv.weight.device)
            self.head_out.conv.weight.data.div_(t_dev.view(6, 1, 1))
            if self.head_out.conv.bias is not None:
                self.head_out.conv.bias.data.div_(t_dev)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        """
        Args:
            x: [B, T, 48] float32 features at 100 Hz
        Returns:
            logits: [B, T, 3] float32 logits at 100 Hz ([vad, obstruent, stop_cl])
        """
        B, T, _ = x.shape
        h = x.transpose(1, 2)  # [B, 48, T]
        h = self.stem(h)  # [B, 64, T_half]
        for blk in self.blocks:
            h = blk(h)
        h = h.transpose(1, 2)  # [B, T_half, 64]
        h = self.drop(h)
        h = self.bigru0(h)  # [B, T_half, 128]
        h = self.drop(h)
        h = self.bigru1(h)  # [B, T_half, 128]
        h = h.transpose(1, 2)  # [B, 128, T_half]
        h = self.head_hid(h)  # [B, 64, T_half]
        h = self.head_out(h)  # [B, 6, T_half]
        h = h.transpose(1, 2)  # [B, T_half, 6]
        logits = h.reshape(B, h.shape[1] * 2, 3)[:, :T, :]
        return logits


def _quantize_rows(mat: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Symmetric per-row INT8 quantization. mat: [R, C] -> (scales [R], q [R, C] int8)."""
    mat = np.asarray(mat, dtype=np.float32)
    max_abs = np.maximum(np.max(np.abs(mat), axis=1), 1e-8)
    scale = (max_abs / 127.0).astype(np.float32)
    q = np.clip(np.round(mat / scale[:, None]), -127, 127).astype(np.int8)
    return scale, q


def quantize_folded_vad_v2(
    model: VadNetV2,
) -> Tuple[List[ExportLayerSpecV2], np.ndarray, np.ndarray, np.ndarray]:
    m = copy.deepcopy(model).cpu().eval()
    m.fold_all_bn()
    specs = m.all_layer_specs()

    scales_list: List[np.ndarray] = []
    biases_list: List[np.ndarray] = []
    weights_list: List[np.ndarray] = []

    for spec in specs:
        mod = spec.module
        if spec.op_kind == OP_POINTWISE_1D:
            w = mod.conv.weight.detach().cpu().numpy().reshape(spec.c_out, spec.c_in)
            b = mod.conv.bias.detach().cpu().numpy().astype(np.float32)
            sc, q = _quantize_rows(w)
            scales_list.append(sc)
            biases_list.append(b)
            weights_list.append(q.reshape(-1))
        elif spec.op_kind == OP_DEPTHWISE_1D:
            w = mod.conv.weight.detach().cpu().numpy().reshape(spec.c_out, spec.kernel)
            b = mod.conv.bias.detach().cpu().numpy().astype(np.float32)
            sc, q = _quantize_rows(w)
            # Store [K, C] channel-contiguous
            scales_list.append(sc)
            biases_list.append(b)
            weights_list.append(np.ascontiguousarray(q.T).reshape(-1))
        elif spec.op_kind == OP_CONV_1D:
            # PyTorch Conv1d weight is [c_out, c_in, K]; Rust expects [c_out, K, c_in]
            w_ock = mod.conv.weight.detach().cpu().numpy()  # [c_out, c_in, K]
            w_okc = np.ascontiguousarray(np.transpose(w_ock, (0, 2, 1))).reshape(spec.c_out, spec.kernel * spec.c_in)
            b = mod.conv.bias.detach().cpu().numpy().astype(np.float32)
            sc, q = _quantize_rows(w_okc)
            scales_list.append(sc)
            biases_list.append(b)
            weights_list.append(q.reshape(-1))
        elif spec.op_kind == OP_LOCAL_SE:
            w1 = mod.fc1.weight.detach().cpu().numpy().reshape(spec.c_out, spec.c_in)
            b1 = mod.fc1.bias.detach().cpu().numpy().astype(np.float32)
            w2 = mod.fc2.weight.detach().cpu().numpy().reshape(spec.c_in, spec.c_out)
            b2 = mod.fc2.bias.detach().cpu().numpy().astype(np.float32)
            sc1, q1 = _quantize_rows(w1)
            sc2, q2 = _quantize_rows(w2)
            scales_list.extend([sc1, sc2])
            biases_list.extend([b1, b2])
            weights_list.extend([q1.reshape(-1), q2.reshape(-1)])
        elif spec.op_kind == OP_BIGRU:
            g = mod.gru
            for w_t, b_t in [
                (g.weight_ih_l0, g.bias_ih_l0),
                (g.weight_hh_l0, g.bias_hh_l0),
                (g.weight_ih_l0_reverse, g.bias_ih_l0_reverse),
                (g.weight_hh_l0_reverse, g.bias_hh_l0_reverse),
            ]:
                w_np = w_t.detach().cpu().numpy()
                b_np = b_t.detach().cpu().numpy().astype(np.float32)
                sc, q = _quantize_rows(w_np)
                scales_list.append(sc)
                biases_list.append(b_np)
                weights_list.append(q.reshape(-1))
        else:
            raise ValueError(f"Unknown op_kind: {spec.op_kind}")

    return (
        specs,
        np.concatenate(scales_list).astype(np.float32),
        np.concatenate(biases_list).astype(np.float32),
        np.concatenate(weights_list).astype(np.int8),
    )


def _apply_act_np(v: np.ndarray, act_kind: int) -> np.ndarray:
    if act_kind == ACT_RELU6:
        return np.clip(v, 0.0, 6.0).astype(np.float32)
    if act_kind == ACT_SILU:
        return (v / (1.0 + np.exp(-v))).astype(np.float32)
    if act_kind == ACT_HARDSWISH:
        return (v * np.clip(v + 3.0, 0.0, 6.0) / 6.0).astype(np.float32)
    return v.astype(np.float32)


def forward_vad_v2_quantized_numpy(
    feat: np.ndarray,
    specs: List[ExportLayerSpecV2],
    scales: np.ndarray,
    biases: np.ndarray,
    weights_i8: np.ndarray,
) -> np.ndarray:
    """Exact NumPy simulation of Rust `VadNetV2::forward_features` (< 1e-5 parity)."""
    x = np.asarray(feat, dtype=np.float32)
    t_orig = x.shape[0]
    p_idx = 0
    w_off = 0
    res_buf = None

    for spec in specs:
        t_in = x.shape[0]
        c_in = spec.c_in
        c_out = spec.c_out
        if spec.res_mode == RES_PUSH_AND_KEEP:
            res_buf = x.copy()

        if spec.op_kind == OP_POINTWISE_1D:
            sc = scales[p_idx : p_idx + c_out].astype(np.float64)
            bi = biases[p_idx : p_idx + c_out].astype(np.float64)
            p_idx += c_out
            n_w = c_out * c_in
            w = weights_i8[w_off : w_off + n_w].reshape(c_out, c_in).astype(np.float64)
            w_off += n_w
            y = _apply_act_np((x.astype(np.float64) @ w.T * sc[None, :] + bi[None, :]).astype(np.float32), spec.act_kind)

        elif spec.op_kind == OP_DEPTHWISE_1D:
            sc = scales[p_idx : p_idx + c_out].astype(np.float64)
            bi = biases[p_idx : p_idx + c_out].astype(np.float64)
            p_idx += c_out
            k, s, d = spec.kernel, max(1, spec.stride), max(1, spec.dilation)
            n_w = k * c_out
            w_kc = weights_i8[w_off : w_off + n_w].reshape(k, c_out).astype(np.float64)
            w_off += n_w
            t_out = (t_in + s - 1) // s
            half = (k // 2) * d
            centers = np.arange(t_out, dtype=np.int64) * s
            acc = np.zeros((t_out, c_out), dtype=np.float64)
            for tap in range(k):
                src = np.clip(centers + tap * d - half, 0, t_in - 1)
                acc += x[src].astype(np.float64) * w_kc[tap][None, :]
            y = _apply_act_np((acc * sc[None, :] + bi[None, :]).astype(np.float32), spec.act_kind)

        elif spec.op_kind == OP_CONV_1D:
            sc = scales[p_idx : p_idx + c_out].astype(np.float64)
            bi = biases[p_idx : p_idx + c_out].astype(np.float64)
            p_idx += c_out
            k, s, d = spec.kernel, max(1, spec.stride), max(1, spec.dilation)
            kc = k * c_in
            n_w = c_out * kc
            w = weights_i8[w_off : w_off + n_w].reshape(c_out, kc).astype(np.float64)
            w_off += n_w
            t_out = (t_in + s - 1) // s
            half = (k // 2) * d
            centers = np.arange(t_out, dtype=np.int64) * s
            patches = np.empty((t_out, kc), dtype=np.float64)
            for tap in range(k):
                src = np.clip(centers + tap * d - half, 0, t_in - 1)
                patches[:, tap * c_in : (tap + 1) * c_in] = x[src].astype(np.float64)
            y = _apply_act_np((patches @ w.T * sc[None, :] + bi[None, :]).astype(np.float32), spec.act_kind)

        elif spec.op_kind == OP_LOCAL_SE:
            c_mid = c_out
            sc1 = scales[p_idx : p_idx + c_mid].astype(np.float64)
            bi1 = biases[p_idx : p_idx + c_mid].astype(np.float64)
            sc2 = scales[p_idx + c_mid : p_idx + c_mid + c_in].astype(np.float64)
            bi2 = biases[p_idx + c_mid : p_idx + c_mid + c_in].astype(np.float64)
            p_idx += c_mid + c_in
            n_w1 = c_mid * c_in
            n_w2 = c_in * c_mid
            w1 = weights_i8[w_off : w_off + n_w1].reshape(c_mid, c_in).astype(np.float64)
            w2 = weights_i8[w_off + n_w1 : w_off + n_w1 + n_w2].reshape(c_in, c_mid).astype(np.float64)
            w_off += n_w1 + n_w2

            pool_k = spec.kernel
            half = pool_k // 2
            x_pad = np.pad(x.astype(np.float64), ((half, half), (0, 0)), mode="edge")
            cs = np.concatenate([np.zeros((1, c_in), dtype=np.float64), np.cumsum(x_pad, axis=0)], axis=0)
            pooled = ((cs[pool_k:] - cs[:-pool_k]) / float(pool_k)).astype(np.float32)

            mid = _apply_act_np((pooled.astype(np.float64) @ w1.T * sc1[None, :] + bi1[None, :]).astype(np.float32), spec.act_kind)
            gate_lin = (mid.astype(np.float64) @ w2.T * sc2[None, :] + bi2[None, :]).astype(np.float32)
            gate = (1.0 / (1.0 + np.exp(-gate_lin))).astype(np.float32)
            y = (x * gate).astype(np.float32)

        elif spec.op_kind == OP_BIGRU:
            h = c_out
            g3 = 3 * h
            w_ih_len = g3 * c_in
            w_hh_len = g3 * h

            sc_ih_f = scales[p_idx : p_idx + g3].astype(np.float64)
            bi_ih_f = biases[p_idx : p_idx + g3].astype(np.float64)
            sc_hh_f = scales[p_idx + g3 : p_idx + 2 * g3].astype(np.float64)
            bi_hh_f = biases[p_idx + g3 : p_idx + 2 * g3].astype(np.float64)
            sc_ih_b = scales[p_idx + 2 * g3 : p_idx + 3 * g3].astype(np.float64)
            bi_ih_b = biases[p_idx + 2 * g3 : p_idx + 3 * g3].astype(np.float64)
            sc_hh_b = scales[p_idx + 3 * g3 : p_idx + 4 * g3].astype(np.float64)
            bi_hh_b = biases[p_idx + 3 * g3 : p_idx + 4 * g3].astype(np.float64)
            p_idx += 4 * g3

            w_ih_f = weights_i8[w_off : w_off + w_ih_len].reshape(g3, c_in).astype(np.float64)
            w_hh_f = weights_i8[w_off + w_ih_len : w_off + w_ih_len + w_hh_len].reshape(g3, h).astype(np.float64)
            b_off = w_off + w_ih_len + w_hh_len
            w_ih_b = weights_i8[b_off : b_off + w_ih_len].reshape(g3, c_in).astype(np.float64)
            w_hh_b = weights_i8[b_off + w_ih_len : b_off + w_ih_len + w_hh_len].reshape(g3, h).astype(np.float64)
            w_off += 2 * (w_ih_len + w_hh_len)

            def _run_dir(w_ih, sc_ih, bi_ih, w_hh, sc_hh, bi_hh, reverse: bool) -> np.ndarray:
                gi_all = x.astype(np.float64) @ w_ih.T * sc_ih[None, :] + bi_ih[None, :]
                h_cur = np.zeros((h,), dtype=np.float32)
                out_dir = np.empty((t_in, h), dtype=np.float32)
                order = range(t_in - 1, -1, -1) if reverse else range(t_in)
                for t in order:
                    gi = gi_all[t]
                    gh = (w_hh @ h_cur.astype(np.float64)) * sc_hh + bi_hh
                    r = 1.0 / (1.0 + np.exp(-(gi[:h] + gh[:h])))
                    z = 1.0 / (1.0 + np.exp(-(gi[h : 2 * h] + gh[h : 2 * h])))
                    n = np.tanh(gi[2 * h :] + r * gh[2 * h :])
                    h_cur = ((1.0 - z) * n + z * h_cur.astype(np.float64)).astype(np.float32)
                    out_dir[t] = h_cur
                return out_dir

            y_f = _run_dir(w_ih_f, sc_ih_f, bi_ih_f, w_hh_f, sc_hh_f, bi_hh_f, reverse=False)
            y_b = _run_dir(w_ih_b, sc_ih_b, bi_ih_b, w_hh_b, sc_hh_b, bi_hh_b, reverse=True)
            y = np.concatenate([y_f, y_b], axis=1)
        else:
            raise ValueError(f"Unknown op_kind: {spec.op_kind}")

        if spec.res_mode == RES_POP_AND_ADD:
            y = (y + res_buf).astype(np.float32)
        elif spec.res_mode == RES_WRAP_RESIDUAL:
            y = (y + x).astype(np.float32)
        x = y

    return x.reshape(x.shape[0] * 2, 3)[:t_orig].astype(np.float32)
