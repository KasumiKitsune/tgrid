"""
TGrid-Seg 2.0 PyTorch model definition (~714 KiB INT8 `.tgnn v2`, `arch_id = 3`):
  - Input: [B, T, 48] dual-anchor 100 Hz acoustic features (`features_v2.rs` / `features_ref_v2.py`)
  - Stem: Conv1d(48 -> 144, k=3, replicate pad) + BN + ReLU6
  - Backbone: 6x ConvNeXt-LocalSE blocks (h=144, exp=288, k=5, dilations=(1, 1, 2, 4, 8, 16),
    LocalSE mid=24, pool=51 -> receptive field ±650 ms = 1.3 s)
  - Shallow 5 ms High-Res Skip Fusion: concat(block[5], block[1]) -> PW(288 -> 144) + BN + ReLU6
  - Three Decoupled Heads reading fused trunk [B, 144, T]:
      1. Phone-5ms Head: Conv1d(144 -> 96, k=3, BN+ReLU6) -> PW(96 -> 2)
      2. Syl-10ms Head:  Conv1d(144 -> 64, k=3, BN+ReLU6) -> PW(64 -> 1)
      3. Manner & Articulatory Head: PW(144 -> 96, BN+ReLU6) -> PW(96 -> 13)
         [8 manner classes + 5 continuous cross-lingual articulatory attributes:
          voicing, frication, occlusion, nasality, sonority]
  - Exact BN folding, per-channel symmetric INT8 QAT, and exact NumPy quantized simulation
    matching Rust `crates/tg-core/src/nn/tgnn_v2.rs::SegNetV2` to < 1e-5.
"""
from __future__ import annotations

import copy
from typing import List, Tuple

import numpy as np
import torch
import torch.nn as nn

from model.vad_net_v2 import (
    ACT_IDENTITY,
    ACT_RELU6,
    ConvNeXtSEBlock1d,
    ExportLayerSpecV2,
    LocalSE1d,
    OP_CONV_1D,
    OP_DEPTHWISE_1D,
    OP_LOCAL_SE,
    OP_POINTWISE_1D,
    RES_NONE,
    RES_POP_AND_ADD,
    RES_PUSH_AND_KEEP,
    ReplicateConv1dV2,
    _apply_act_np,
    _quantize_rows,
    _sigmoid_f32_np,
)

OP_CONCAT_SKIP_PW = 5

RES_POP_ADD_AND_SAVE_SKIP = 4
RES_SAVE_TRUNK = 5
RES_HEAD_START = 6
RES_HEAD_EMIT = 7

SEG_V2_OUT_DIM = 16
SEG_V2_ATTR_DIM = 5


class SegNetV2(nn.Module):
    """
    TGrid-Seg 2.0 (~714 KiB INT8 `.tgnn v2`, `arch_id = 3`).
    Forward returns `(logits [B, T, 16], trunk_emb [B, T, 144])` when `return_trunk=True`,
    else `logits [B, T, 16]`.
    """

    def __init__(
        self,
        in_dim: int = 48,
        hidden_dim: int = 144,
        exp_dim: int = 288,
        se_mid: int = 24,
        se_pool: int = 51,
        dilations: Tuple[int, ...] = (1, 1, 2, 4, 8, 16),
        skip_block_idx: int = 1,
        dropout: float = 0.1,
    ):
        super().__init__()
        self.in_dim = in_dim
        self.hidden_dim = hidden_dim
        self.exp_dim = exp_dim
        self.se_mid = se_mid
        self.se_pool = se_pool
        self.dilations = tuple(dilations)
        self.skip_block_idx = skip_block_idx

        self.stem = ReplicateConv1dV2(
            in_dim, hidden_dim, kernel=3, stride=1, dilation=1, use_bn=True, act_kind=ACT_RELU6
        )
        self.blocks = nn.ModuleList(
            [
                ConvNeXtSEBlock1d(
                    hidden_dim=hidden_dim,
                    exp_dim=exp_dim,
                    dilation=d,
                    se_mid=se_mid,
                    se_pool=se_pool,
                )
                for d in dilations
            ]
        )
        self.drop = nn.Dropout(dropout) if dropout > 0.0 else nn.Identity()

        # Shallow 5ms high-res skip fusion: concat(block[5], block[1]) -> 144
        self.skip_fuse = ReplicateConv1dV2(
            hidden_dim * 2, hidden_dim, kernel=1, use_bn=True, act_kind=ACT_RELU6
        )

        # Decoupled Head 1: Phone-5ms (144 -> 96 (k=3) -> 2)
        self.head_phone_0 = ReplicateConv1dV2(
            hidden_dim, 96, kernel=3, stride=1, dilation=1, use_bn=True, act_kind=ACT_RELU6
        )
        self.head_phone_1 = ReplicateConv1dV2(
            96, 2, kernel=1, use_bn=False, act_kind=ACT_IDENTITY
        )

        # Decoupled Head 2: Syl-10ms (144 -> 64 (k=3) -> 1)
        self.head_syl_0 = ReplicateConv1dV2(
            hidden_dim, 64, kernel=3, stride=1, dilation=1, use_bn=True, act_kind=ACT_RELU6
        )
        self.head_syl_1 = ReplicateConv1dV2(
            64, 1, kernel=1, use_bn=False, act_kind=ACT_IDENTITY
        )

        # Decoupled Head 3: Manner (8) + Cross-Lingual Articulatory Attributes (5) (144 -> 96 -> 13)
        self.head_manner_0 = ReplicateConv1dV2(
            hidden_dim, 96, kernel=1, use_bn=True, act_kind=ACT_RELU6
        )
        self.head_manner_1 = ReplicateConv1dV2(
            96, 13, kernel=1, use_bn=False, act_kind=ACT_IDENTITY
        )

    def enable_qat(self, enabled: bool = True) -> None:
        for m in self.modules():
            if isinstance(m, (ReplicateConv1dV2, LocalSE1d)):
                m.qat_enabled = enabled

    def fold_all_bn(self) -> None:
        self.eval()
        for m in self.modules():
            if isinstance(m, ReplicateConv1dV2):
                m.fold_bn()
        for p in self.parameters():
            if not torch.isfinite(p).all():
                raise ValueError("Non-finite parameter found in SegNetV2 after fold_all_bn")

    def fold_bn_copy(self) -> "SegNetV2":
        cloned = copy.deepcopy(self).cpu().eval()
        cloned.fold_all_bn()
        return cloned

    def forward(
        self, x: torch.Tensor, return_trunk: bool = False
    ) -> torch.Tensor | Tuple[torch.Tensor, torch.Tensor]:
        # x: [B, T, 48]
        bsz, t_len, _ = x.shape
        if t_len == 0:
            logits_empty = x.new_zeros((bsz, 0, SEG_V2_OUT_DIM))
            trunk_empty = x.new_zeros((bsz, 0, self.hidden_dim))
            if torch.is_grad_enabled() and x.requires_grad:
                anchor = x.sum() * 0.0
                logits_empty = logits_empty + anchor
                trunk_empty = trunk_empty + anchor
            if return_trunk:
                return logits_empty, trunk_empty
            return logits_empty

        h = self.stem(x.transpose(1, 2))  # [B, 144, T]
        h_skip = None
        for idx, blk in enumerate(self.blocks):
            h = blk(h)
            if idx == self.skip_block_idx:
                h_skip = h
        assert h_skip is not None
        h = self.drop(h)

        # Shallow 5ms skip fusion: [h_deep, h_shallow]
        trunk = self.skip_fuse(torch.cat([h, h_skip], dim=1))  # [B, 144, T]
        trunk_d = self.drop(trunk)

        p_logits = self.head_phone_1(self.head_phone_0(trunk_d))    # [B, 2, T]
        s_logits = self.head_syl_1(self.head_syl_0(trunk_d))        # [B, 1, T]
        m_logits = self.head_manner_1(self.head_manner_0(trunk_d))  # [B, 13, T]

        logits = torch.cat([p_logits, s_logits, m_logits], dim=1).transpose(1, 2)  # [B, T, 16]
        if return_trunk:
            return logits, trunk.transpose(1, 2)  # [B, T, 144]
        return logits

    def export_layer_specs(self) -> List[ExportLayerSpecV2]:
        specs: List[ExportLayerSpecV2] = []
        specs.append(
            ExportLayerSpecV2(
                "stem", OP_CONV_1D, ACT_RELU6, RES_NONE, 3, 1, 1, self.in_dim, self.hidden_dim, self.stem
            )
        )
        for i, blk in enumerate(self.blocks):
            end_res = RES_POP_ADD_AND_SAVE_SKIP if i == self.skip_block_idx else RES_POP_AND_ADD
            specs.append(
                ExportLayerSpecV2(
                    f"b{i}.dw", OP_DEPTHWISE_1D, ACT_IDENTITY, RES_PUSH_AND_KEEP, 5, 1, blk.dilation,
                    self.hidden_dim, self.hidden_dim, blk.dw
                )
            )
            specs.append(
                ExportLayerSpecV2(
                    f"b{i}.pw_exp", OP_POINTWISE_1D, ACT_RELU6, RES_NONE, 1, 1, 1,
                    self.hidden_dim, self.exp_dim, blk.pw_exp
                )
            )
            specs.append(
                ExportLayerSpecV2(
                    f"b{i}.pw_prj", OP_POINTWISE_1D, ACT_IDENTITY, RES_NONE, 1, 1, 1,
                    self.exp_dim, self.hidden_dim, blk.pw_prj
                )
            )
            specs.append(
                ExportLayerSpecV2(
                    f"b{i}.se", OP_LOCAL_SE, ACT_RELU6, end_res, self.se_pool, 1, 1,
                    self.hidden_dim, self.se_mid, blk.se
                )
            )

        specs.append(
            ExportLayerSpecV2(
                "skip_fuse", OP_CONCAT_SKIP_PW, ACT_RELU6, RES_SAVE_TRUNK, 1, 1, 1,
                self.hidden_dim * 2, self.hidden_dim, self.skip_fuse
            )
        )

        # Head 1: Phone-5ms
        specs.append(
            ExportLayerSpecV2(
                "head_phone.0", OP_CONV_1D, ACT_RELU6, RES_HEAD_START, 3, 1, 1,
                self.hidden_dim, 96, self.head_phone_0
            )
        )
        specs.append(
            ExportLayerSpecV2(
                "head_phone.1", OP_POINTWISE_1D, ACT_IDENTITY, RES_HEAD_EMIT, 1, 1, 1,
                96, 2, self.head_phone_1
            )
        )

        # Head 2: Syl-10ms
        specs.append(
            ExportLayerSpecV2(
                "head_syl.0", OP_CONV_1D, ACT_RELU6, RES_HEAD_START, 3, 1, 1,
                self.hidden_dim, 64, self.head_syl_0
            )
        )
        specs.append(
            ExportLayerSpecV2(
                "head_syl.1", OP_POINTWISE_1D, ACT_IDENTITY, RES_HEAD_EMIT, 1, 1, 1,
                64, 1, self.head_syl_1
            )
        )

        # Head 3: Manner + Articulatory
        specs.append(
            ExportLayerSpecV2(
                "head_manner.0", OP_POINTWISE_1D, ACT_RELU6, RES_HEAD_START, 1, 1, 1,
                self.hidden_dim, 96, self.head_manner_0
            )
        )
        specs.append(
            ExportLayerSpecV2(
                "head_manner.1", OP_POINTWISE_1D, ACT_IDENTITY, RES_HEAD_EMIT, 1, 1, 1,
                96, 13, self.head_manner_1
            )
        )
        return specs


def quantize_folded_seg_v2(
    model: SegNetV2,
) -> Tuple[List[ExportLayerSpecV2], np.ndarray, np.ndarray, np.ndarray]:
    folded = model.fold_bn_copy()
    specs = folded.export_layer_specs()
    scales_all: List[np.ndarray] = []
    biases_all: List[np.ndarray] = []
    weights_all: List[np.ndarray] = []
    p_idx = 0
    w_off = 0

    for spec in specs:
        spec.param_idx = p_idx
        spec.weight_off = w_off
        if spec.op_kind in (OP_POINTWISE_1D, OP_CONCAT_SKIP_PW):
            mod: ReplicateConv1dV2 = spec.module  # type: ignore[assignment]
            w = mod.conv.weight.detach().numpy()[:, :, 0]  # [c_out, c_in]
            b = mod.conv.bias.detach().numpy().astype(np.float32)
            if not np.all(np.isfinite(b)):
                raise ValueError(f"Non-finite bias in layer {spec.name}")
            sc, q = _quantize_rows(w)
            scales_all.append(sc)
            biases_all.append(b)
            weights_all.append(q.reshape(-1))
            p_idx += spec.c_out
            w_off += spec.c_out * spec.c_in
        elif spec.op_kind == OP_DEPTHWISE_1D:
            mod = spec.module  # type: ignore[assignment]
            w = mod.conv.weight.detach().numpy()[:, 0, :]  # [c, k]
            b = mod.conv.bias.detach().numpy().astype(np.float32)
            if not np.all(np.isfinite(b)):
                raise ValueError(f"Non-finite bias in layer {spec.name}")
            sc, q = _quantize_rows(w)
            scales_all.append(sc)
            biases_all.append(b)
            weights_all.append(np.ascontiguousarray(q.T).reshape(-1))  # [k, c]
            p_idx += spec.c_out
            w_off += spec.kernel * spec.c_out
        elif spec.op_kind == OP_CONV_1D:
            mod = spec.module  # type: ignore[assignment]
            w = mod.conv.weight.detach().numpy()  # [c_out, c_in, k]
            b = mod.conv.bias.detach().numpy().astype(np.float32)
            if not np.all(np.isfinite(b)):
                raise ValueError(f"Non-finite bias in layer {spec.name}")
            w_ck = np.ascontiguousarray(np.transpose(w, (0, 2, 1)))  # [c_out, k, c_in]
            sc, q = _quantize_rows(w_ck.reshape(spec.c_out, -1))
            scales_all.append(sc)
            biases_all.append(b)
            weights_all.append(q.reshape(-1))
            p_idx += spec.c_out
            w_off += spec.c_out * spec.kernel * spec.c_in
        elif spec.op_kind == OP_LOCAL_SE:
            se: LocalSE1d = spec.module  # type: ignore[assignment]
            w1 = se.fc1.weight.detach().numpy()[:, :, 0]  # [c_mid, c_in]
            b1 = se.fc1.bias.detach().numpy().astype(np.float32)
            w2 = se.fc2.weight.detach().numpy()[:, :, 0]  # [c_in, c_mid]
            b2 = se.fc2.bias.detach().numpy().astype(np.float32)
            if not np.all(np.isfinite(b1)) or not np.all(np.isfinite(b2)):
                raise ValueError(f"Non-finite bias in LocalSE layer {spec.name}")
            sc1, q1 = _quantize_rows(w1)
            sc2, q2 = _quantize_rows(w2)
            scales_all.extend([sc1, sc2])
            biases_all.extend([b1, b2])
            weights_all.extend([q1.reshape(-1), q2.reshape(-1)])
            p_idx += spec.c_out + spec.c_in
            w_off += 2 * spec.c_out * spec.c_in
        else:
            raise ValueError(f"Unsupported op_kind={spec.op_kind} in SegNetV2")

    scales_arr = np.concatenate(scales_all).astype(np.float32)
    biases_arr = np.concatenate(biases_all).astype(np.float32)
    weights_arr = np.concatenate(weights_all).astype(np.int8)
    if not np.all(np.isfinite(scales_arr)) or not np.all(np.isfinite(biases_arr)):
        raise ValueError("Non-finite scales or biases in quantized SegNetV2")

    return specs, scales_arr, biases_arr, weights_arr


def forward_seg_v2_quantized_numpy(
    feats: np.ndarray,
    specs: List[ExportLayerSpecV2],
    scales: np.ndarray,
    biases: np.ndarray,
    weights_i8: np.ndarray,
) -> np.ndarray:
    """Bit-accurate NumPy float32 simulation of Rust `SegNetV2::forward_features` -> `[T, 16]` float32."""
    t_len = feats.shape[0]
    if t_len == 0:
        return np.zeros((0, SEG_V2_OUT_DIM), dtype=np.float32)

    cur = np.asarray(feats, dtype=np.float32)
    res_buf = None
    skip_buf = None
    trunk_buf = None
    emitted: List[np.ndarray] = []
    p_idx = 0
    w_off = 0

    for spec in specs:
        ci = spec.c_in
        co = spec.c_out
        cur_p = int(spec.param_idx) if spec.param_idx is not None else p_idx
        cur_w = int(spec.weight_off) if spec.weight_off is not None else w_off
        inp = trunk_buf if spec.res_mode == RES_HEAD_START else cur
        assert inp is not None

        if spec.res_mode == RES_PUSH_AND_KEEP:
            res_buf = inp.copy()

        if spec.op_kind == OP_POINTWISE_1D:
            sc = scales[cur_p : cur_p + co].astype(np.float32)
            bi = biases[cur_p : cur_p + co].astype(np.float32)
            p_idx = cur_p + co
            w = weights_i8[cur_w : cur_w + ci * co].reshape(co, ci).astype(np.float32)
            w_off = cur_w + ci * co
            acc = inp.astype(np.float32) @ w.T
            out = _apply_act_np(acc * sc[None, :] + bi[None, :], spec.act_kind)
        elif spec.op_kind == OP_CONCAT_SKIP_PW:
            assert skip_buf is not None
            sc = scales[cur_p : cur_p + co].astype(np.float32)
            bi = biases[cur_p : cur_p + co].astype(np.float32)
            p_idx = cur_p + co
            w = weights_i8[cur_w : cur_w + ci * co].reshape(co, ci).astype(np.float32)
            w_off = cur_w + ci * co
            ca = inp.shape[1]
            acc = (inp.astype(np.float32) @ w[:, :ca].T) + (skip_buf.astype(np.float32) @ w[:, ca:].T)
            out = _apply_act_np(acc * sc[None, :] + bi[None, :], spec.act_kind)
        elif spec.op_kind == OP_DEPTHWISE_1D:
            sc = scales[cur_p : cur_p + ci].astype(np.float32)
            bi = biases[cur_p : cur_p + ci].astype(np.float32)
            p_idx = cur_p + ci
            k, d = spec.kernel, max(1, spec.dilation)
            w_kc = weights_i8[cur_w : cur_w + k * ci].reshape(k, ci).astype(np.float32)
            w_off = cur_w + k * ci
            half = (k // 2) * d
            centers = np.arange(t_len, dtype=np.int64)
            acc = np.zeros((t_len, ci), dtype=np.float32)
            for tap in range(k):
                src = np.clip(centers + tap * d - half, 0, t_len - 1)
                acc += inp[src].astype(np.float32) * w_kc[tap][None, :]
            out = _apply_act_np(acc * sc[None, :] + bi[None, :], spec.act_kind)
        elif spec.op_kind == OP_CONV_1D:
            sc = scales[cur_p : cur_p + co].astype(np.float32)
            bi = biases[cur_p : cur_p + co].astype(np.float32)
            p_idx = cur_p + co
            k, d = spec.kernel, max(1, spec.dilation)
            kc = k * ci
            w = weights_i8[cur_w : cur_w + co * kc].reshape(co, kc).astype(np.float32)
            w_off = cur_w + co * kc
            half = (k // 2) * d
            centers = np.arange(t_len, dtype=np.int64)
            patches = np.empty((t_len, kc), dtype=np.float32)
            for tap in range(k):
                src = np.clip(centers + tap * d - half, 0, t_len - 1)
                patches[:, tap * ci : (tap + 1) * ci] = inp[src].astype(np.float32)
            acc = patches @ w.T
            out = _apply_act_np(acc * sc[None, :] + bi[None, :], spec.act_kind)
        elif spec.op_kind == OP_LOCAL_SE:
            c_mid = co
            sc1 = scales[cur_p : cur_p + c_mid].astype(np.float32)
            bi1 = biases[cur_p : cur_p + c_mid].astype(np.float32)
            sc2 = scales[cur_p + c_mid : cur_p + c_mid + ci].astype(np.float32)
            bi2 = biases[cur_p + c_mid : cur_p + c_mid + ci].astype(np.float32)
            p_idx = cur_p + c_mid + ci
            n_w1 = c_mid * ci
            n_w2 = ci * c_mid
            w1 = weights_i8[cur_w : cur_w + n_w1].reshape(c_mid, ci).astype(np.float32)
            w2 = weights_i8[cur_w + n_w1 : cur_w + n_w1 + n_w2].reshape(ci, c_mid).astype(np.float32)
            w_off = cur_w + n_w1 + n_w2
            pool_k = spec.kernel
            half = pool_k // 2
            x_pad = np.pad(inp.astype(np.float64), ((half, half), (0, 0)), mode="edge")
            cs = np.concatenate([np.zeros((1, ci), dtype=np.float64), np.cumsum(x_pad, axis=0)], axis=0)
            pooled = ((cs[pool_k:] - cs[:-pool_k]) / float(pool_k)).astype(np.float32)
            mid = _apply_act_np((pooled @ w1.T) * sc1[None, :] + bi1[None, :], spec.act_kind)
            gate_lin = (mid @ w2.T) * sc2[None, :] + bi2[None, :]
            gate = _sigmoid_f32_np(gate_lin)
            out = (inp * gate).astype(np.float32)
        else:
            raise ValueError(f"Unknown op_kind={spec.op_kind}")

        if spec.res_mode == RES_POP_AND_ADD:
            assert res_buf is not None
            out = (out + res_buf).astype(np.float32)
        elif spec.res_mode == RES_POP_ADD_AND_SAVE_SKIP:
            assert res_buf is not None
            out = (out + res_buf).astype(np.float32)
            skip_buf = out.copy()
        elif spec.res_mode == RES_SAVE_TRUNK:
            trunk_buf = out.copy()
        elif spec.res_mode == RES_HEAD_EMIT:
            emitted.append(out.copy())

        cur = out

    return np.concatenate(emitted, axis=1).astype(np.float32)
