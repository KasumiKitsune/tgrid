"""
Zero-OOM memmap GPU trainer + multi-stage per-channel INT8 QAT + `.tgnn v2` exporter for `TGrid-Seg 2.0` (~714 KiB):
  - Reads flat uncompressed `.npy` memmap shards produced by `prepare_seg_v2_data.py`
  - Samples balanced 4.0-second windows (T = 400 frames) with stateless per-(seed, epoch, worker, idx) RNG,
    physically realistic low-energy silence bridges (no artificial all-zero feature cliffs), and mild
    GPU-side SpecAugment (1-2 narrow Mel frequency bands out of ch[0..32] + tiny feature jitter)
  - Trains with `SegV2Loss`:
      2.5x Phone-5ms Continuous Focal BCE + 2.0x Syl-10ms Continuous Focal BCE
      + 1.0x 8-class Manner WCE + 1.0x 5-dim Continuous Articulatory Attribute BCE
      + 0.5x Boundary Local Contrastive Loss on 144-dim fused trunk
  - Stage 1: FP32 AMP training (CosineAnnealingLR, AdamW, gradient clipping)
  - Stage 2A: Fold BN -> Selective shallow freeze (`L00..L16`) -> Per-channel STE INT8 QAT
  - Stage 2B: Lock discrete `int8` integer grid -> Refine `float32` channel `scales` & `biases`
    with monotonic true-INT8 validation gating (`quantize_folded_seg_v2` / `forward_seg_v2_quantized_numpy`)
  - Exports:
      - `tgrid-seg-2.0.tgnn` (~714 KiB, strictly <= 800 KiB)
      - `tgrid-seg-2.0.pt` (`weights_only=True` compatible PyTorch checkpoint)
      - `nn_parity_seg_v2_golden.bin` (Rust vs Python parity fixture)
      - `train_log_seg_v2.json`
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import os
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

from export_seg_v2_tgnn import (
    generate_seg_v2_parity_golden,
    pack_seg_v2_tgnn_bytes,
)
from model.features_ref_v2 import FEATURE_DIM_V2
from model.losses_seg_v2 import SegV2Loss
from model.seg_net_v2 import (
    OP_CONCAT_SKIP_PW,
    SegNetV2,
    forward_seg_v2_quantized_numpy,
    quantize_folded_seg_v2,
)
from model.vad_net_v2 import (
    ACT_HARDSWISH,
    ACT_RELU6,
    ACT_SILU,
    OP_CONV_1D,
    OP_DEPTHWISE_1D,
    OP_LOCAL_SE,
    OP_POINTWISE_1D,
)
from train_qat import _boundary_f1, _peak_pick_1d


def round_half_away(x: torch.Tensor) -> torch.Tensor:
    """Deterministic round-half-away-from-zero matching Rust `f32::round()`."""
    return torch.sign(x) * torch.floor(x.abs() + 0.5)


def _to_weights_only_safe(obj: Any) -> Any:
    """Convert NumPy scalars/containers to pure Python / CPU Tensor types for `torch.load(..., weights_only=True)`."""
    if isinstance(obj, torch.Tensor):
        return obj.detach().cpu()
    if isinstance(obj, (np.floating, float)):
        return float(obj)
    if isinstance(obj, (np.integer, int)) and not isinstance(obj, bool):
        return int(obj)
    if isinstance(obj, (np.bool_, bool)):
        return bool(obj)
    if isinstance(obj, dict):
        return {str(k): _to_weights_only_safe(v) for k, v in obj.items()}
    if isinstance(obj, tuple):
        return tuple(_to_weights_only_safe(v) for v in obj)
    if isinstance(obj, list):
        return [_to_weights_only_safe(v) for v in obj]
    return obj


def _synthesize_silence_bridge(
    left_chunk: np.ndarray,
    right_chunk: np.ndarray,
    n_frames: int,
    rng: np.random.Generator,
) -> np.ndarray:
    """
    Synthesize physically realistic quiet noise-floor feature frames between two utterances
    (or at window padding edges) instead of contradictory all-zero tensors.
    """
    if n_frames <= 0:
        return np.zeros((0, FEATURE_DIM_V2), dtype=np.float32)

    l_tail = left_chunk[-min(6, len(left_chunk)) :]
    r_head = right_chunk[: min(6, len(right_chunk))]
    l_sil = l_tail[int(np.argmin(l_tail[:, 32]))].astype(np.float32, copy=True)
    r_sil = r_head[int(np.argmin(r_head[:, 32]))].astype(np.float32, copy=True)

    alpha = np.linspace(0.0, 1.0, n_frames, dtype=np.float32)[:, None]
    bridge = (1.0 - alpha) * l_sil[None, :] + alpha * r_sil[None, :]

    # Attenuate local SNR & subframe energy channels down to ambient floor
    bridge[:, 0:32] *= 0.15
    bridge[:, 32] = np.minimum(bridge[:, 32] * 0.25, 0.08)
    bridge[:, 33] *= 0.12
    bridge[:, 34] = np.minimum(bridge[:, 34] - 0.35, -0.65)
    bridge[:, 35] *= 0.15
    bridge[:, 36:40] *= 0.15
    # Zero out 5ms positive onset jumps, positive Mel flux, and glottal voicing
    bridge[:, 40:43] = 0.0
    bridge[:, 45] = 0.0
    # Ambient floor has diffuse spectral flatness & moderate ZCR
    bridge[:, 44] = np.clip(bridge[:, 44], 0.35, 0.95)
    bridge[:, 46] = np.maximum(bridge[:, 46], 0.48)
    bridge[:, 47] = np.clip(bridge[:, 47], 0.25, 0.70)

    jitter = rng.normal(0.0, 0.012, size=(n_frames, FEATURE_DIM_V2)).astype(np.float32)
    jitter[:, 40:43] = np.maximum(0.0, jitter[:, 40:43] * 0.25)
    jitter[:, 45] = 0.0
    bridge = bridge + jitter
    bridge[:, 32] = np.clip(bridge[:, 32], 0.0, 1.0)
    bridge[:, 44] = np.clip(bridge[:, 44], 0.0, 1.0)
    bridge[:, 46] = np.clip(bridge[:, 46], 0.0, 1.0)
    bridge[:, 47] = np.clip(bridge[:, 47], 0.0, 1.0)
    return bridge.astype(np.float32)


class MemmapSegWindowDataset(Dataset):
    """
    Zero-copy memmap window sampler over variable-length utterances (4.0 s = 400 frames).
    Uses stateless per-(seed, epoch, worker_id, idx) RNG derivation so multi-worker DataLoaders
    never clone identical RNG streams across workers or across epochs.
    """

    def __init__(
        self,
        data_dir: Path,
        prefix: str,
        win_frames: int = 400,
        samples_per_epoch: int = 18000,
        is_train: bool = True,
        seed: int = 2026,
    ):
        self.data_dir = Path(data_dir)
        self.prefix = prefix
        self.win_frames = int(win_frames)
        self.is_train = bool(is_train)
        self.seed = int(seed)
        self.epoch = 0

        self.feats = np.load(self.data_dir / f"{prefix}_feats.npy", mmap_mode="r")
        self.pbnd = np.load(self.data_dir / f"{prefix}_pbnd.npy", mmap_mode="r")
        self.sbnd = np.load(self.data_dir / f"{prefix}_sbnd.npy", mmap_mode="r")
        self.manner = np.load(self.data_dir / f"{prefix}_manner.npy", mmap_mode="r")
        self.attr = np.load(self.data_dir / f"{prefix}_attr.npy", mmap_mode="r")
        self.masks = np.load(self.data_dir / f"{prefix}_masks.npy", mmap_mode="r")
        self.spans = np.load(self.data_dir / f"{prefix}_spans.npy")  # [U, 2]

        self.num_utts = int(len(self.spans))
        self.samples_per_epoch = int(samples_per_epoch) if self.is_train else self.num_utts

    def set_epoch(self, epoch: int) -> None:
        self.epoch = int(epoch)

    def __len__(self) -> int:
        return self.samples_per_epoch

    def _make_rng(self, idx: int) -> np.random.Generator:
        wi = torch.utils.data.get_worker_info()
        wid = int(wi.id) if wi is not None else 0
        mixed = (
            self.seed
            + self.epoch * 1_000_003
            + int(idx) * 9767
            + wid * 104_729
        ) & 0xFFFFFFFFFFFFFFFF
        return np.random.default_rng(mixed)

    def __getitem__(self, idx: int):
        rng = self._make_rng(idx)
        u = int(rng.integers(0, self.num_utts)) if self.is_train else (int(idx) % self.num_utts)
        s0, s1 = int(self.spans[u, 0]), int(self.spans[u, 1])
        u_len = s1 - s0
        W = self.win_frames

        x = np.zeros((W, FEATURE_DIM_V2), dtype=np.float32)
        p = np.zeros((W, 2), dtype=np.float32)
        s = np.zeros((W,), dtype=np.float32)
        m = np.zeros((W,), dtype=np.int64)
        a = np.zeros((W, 5), dtype=np.float32)
        msk = np.zeros((W, 4), dtype=np.float32)

        if u_len >= W:
            off = int(rng.integers(0, u_len - W + 1)) if self.is_train else (u_len - W) // 2
            a0, a1 = s0 + off, s0 + off + W
            x[:] = self.feats[a0:a1]
            p[:] = self.pbnd[a0:a1]
            s[:] = self.sbnd[a0:a1]
            m[:] = self.manner[a0:a1]
            a[:] = self.attr[a0:a1]
            msk[:] = self.masks[a0:a1]
        else:
            u1_feats = np.asarray(self.feats[s0:s1], dtype=np.float32)
            if self.is_train and W - u_len >= 60:
                x[:u_len] = u1_feats
                p[:u_len] = self.pbnd[s0:s1]
                s[:u_len] = self.sbnd[s0:s1]
                m[:u_len] = self.manner[s0:s1]
                a[:u_len] = self.attr[s0:s1]
                msk[:u_len] = self.masks[s0:s1]

                u2 = int(rng.integers(0, self.num_utts))
                t0, t1 = int(self.spans[u2, 0]), int(self.spans[u2, 1])
                gap = int(rng.integers(10, 26))
                pos = u_len + gap
                rem = W - pos
                if rem >= 30 and (t1 - t0) > 0:
                    take = min(rem, t1 - t0)
                    u2_feats = np.asarray(self.feats[t0 : t0 + take], dtype=np.float32)
                    x[u_len:pos] = _synthesize_silence_bridge(u1_feats, u2_feats, gap, rng)
                    x[pos : pos + take] = u2_feats
                    p[pos : pos + take] = self.pbnd[t0 : t0 + take]
                    s[pos : pos + take] = self.sbnd[t0 : t0 + take]
                    m[pos : pos + take] = self.manner[t0 : t0 + take]
                    a[pos : pos + take] = self.attr[t0 : t0 + take]
                    msk[pos : pos + take] = self.masks[t0 : t0 + take]
                    end_pos = pos + take
                    if end_pos < W:
                        x[end_pos:W] = _synthesize_silence_bridge(u2_feats, u2_feats, W - end_pos, rng)
                else:
                    x[u_len:W] = _synthesize_silence_bridge(u1_feats, u1_feats, W - u_len, rng)
            else:
                lead = int(rng.integers(0, W - u_len + 1)) if (self.is_train and W > u_len) else 0
                if lead > 0:
                    x[:lead] = _synthesize_silence_bridge(u1_feats, u1_feats, lead, rng)
                x[lead : lead + u_len] = u1_feats
                p[lead : lead + u_len] = self.pbnd[s0:s1]
                s[lead : lead + u_len] = self.sbnd[s0:s1]
                m[lead : lead + u_len] = self.manner[s0:s1]
                a[lead : lead + u_len] = self.attr[s0:s1]
                msk[lead : lead + u_len] = self.masks[s0:s1]
                tail_start = lead + u_len
                if tail_start < W:
                    x[tail_start:W] = _synthesize_silence_bridge(u1_feats, u1_feats, W - tail_start, rng)

        return (
            torch.from_numpy(x),
            torch.from_numpy(p),
            torch.from_numpy(s),
            torch.from_numpy(m),
            torch.from_numpy(a),
            torch.from_numpy(msk),
        )


def apply_gpu_specaugment(x: torch.Tensor) -> torch.Tensor:
    """
    Mild GPU-side SpecAugment on ch[0..32] Mel bands (1-2 narrow frequency masks of width 2-4)
    plus subtle Gaussian feature jitter (sigma=0.02). Preserves 5 ms temporal precision.
    """
    if not torch.is_grad_enabled():
        return x
    B, T, D = x.shape
    x = x.clone()
    for b in range(B):
        if torch.rand(1).item() < 0.55:
            n_masks = 1 if torch.rand(1).item() < 0.65 else 2
            for _ in range(n_masks):
                w = int(torch.randint(2, 5, (1,)).item())
                f0 = int(torch.randint(0, 32 - w + 1, (1,)).item())
                x[b, :, f0 : f0 + w] = 0.0
    if torch.rand(1).item() < 0.35:
        x = x + torch.randn_like(x) * 0.02
    return x


def set_frozen_norms_eval(model: nn.Module) -> None:
    """Ensure all normalization layers and fully-frozen submodules stay in `.eval()` mode."""
    for mod in model.modules():
        if isinstance(mod, (nn.BatchNorm1d, nn.BatchNorm2d, nn.LayerNorm, nn.GroupNorm)):
            mod.eval()
        else:
            params = list(mod.parameters(recurse=False))
            if params and all(not p.requires_grad for p in params):
                mod.eval()


def freeze_seg_v2_shallow(model: SegNetV2, num_shallow_blocks: int = 4) -> Tuple[int, int]:
    """
    Freeze `stem` + `blocks[0..num_shallow_blocks]` (`L00..L16`) to protect low-level
    cross-lingual acoustic filters during INT8 QAT, keeping `blocks[4..5]`, `skip_fuse`,
    and all three decoupled heads (`L17..L31`) trainable.
    """
    for p in model.parameters():
        p.requires_grad = True
    n_freeze = min(num_shallow_blocks, len(model.blocks))
    for p in model.stem.parameters():
        p.requires_grad = False
    for i in range(n_freeze):
        for p in model.blocks[i].parameters():
            p.requires_grad = False
    set_frozen_norms_eval(model)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in model.parameters())
    return trainable, total


def _apply_act_torch(y: torch.Tensor, act_kind: int) -> torch.Tensor:
    if act_kind == ACT_RELU6:
        return F.relu6(y)
    if act_kind == ACT_SILU:
        return F.silu(y)
    if act_kind == ACT_HARDSWISH:
        return F.hardswish(y)
    return y


class SegStageBScaleBiasRefiner(nn.Module):
    """
    Stage B discrete INT8 grid locker for `SegNetV2`:
    Fixes every layer's `q_int8 = round_half_away(W / s0).clamp(-127, 127)` as an immutable
    `int8` buffer and optimizes leaf `nn.Parameter`s `log_scales` (`s = exp(log_scales) > 0`)
    and `float32` `biases` with exact functional forward gradients.
    """

    def __init__(self, folded_model: SegNetV2):
        super().__init__()
        self.hidden_dim = folded_model.hidden_dim
        self.skip_block_idx = folded_model.skip_block_idx
        self.num_blocks = len(folded_model.blocks)
        self.block_dilations = [blk.dilation for blk in folded_model.blocks]
        self.se_pools = [blk.se.pool_kernel for blk in folded_model.blocks]
        self.drop = nn.Dropout(folded_model.drop.p if isinstance(folded_model.drop, nn.Dropout) else 0.0)

        self.log_scales = nn.ParameterList()
        self.biases = nn.ParameterList()
        self._meta: List[Tuple[str, Tuple[int, ...]]] = []

        def _register_conv(tag: str, conv: nn.Conv1d) -> int:
            idx = len(self.log_scales)
            w = conv.weight.detach()
            b = (
                conv.bias.detach().clone().float()
                if conv.bias is not None
                else torch.zeros(w.shape[0], dtype=torch.float32, device=w.device)
            )
            flat = w.reshape(w.shape[0], -1)
            mx = flat.abs().amax(dim=1)
            nz = mx > 1e-12
            s0 = torch.where(nz, mx / 127.0, torch.full_like(mx, 1e-5)).float()
            vs = (-1,) + (1,) * (w.ndim - 1)
            q = torch.where(
                nz.view(vs),
                round_half_away(w / s0.view(vs)).clamp(-127.0, 127.0),
                torch.zeros_like(w),
            ).to(torch.int8)
            self.register_buffer(f"q_{idx}", q)
            self.log_scales.append(nn.Parameter(torch.log(s0.clamp(min=1e-7))))
            self.biases.append(nn.Parameter(b))
            self._meta.append((tag, tuple(w.shape)))
            return idx

        self.idx_stem = _register_conv("stem", folded_model.stem.conv)
        self.idx_blocks: List[Tuple[int, int, int, int, int]] = []
        for bi, blk in enumerate(folded_model.blocks):
            i_dw = _register_conv(f"b{bi}.dw", blk.dw.conv)
            i_exp = _register_conv(f"b{bi}.pw_exp", blk.pw_exp.conv)
            i_prj = _register_conv(f"b{bi}.pw_prj", blk.pw_prj.conv)
            i_fc1 = _register_conv(f"b{bi}.se.fc1", blk.se.fc1)
            i_fc2 = _register_conv(f"b{bi}.se.fc2", blk.se.fc2)
            self.idx_blocks.append((i_dw, i_exp, i_prj, i_fc1, i_fc2))
        self.idx_skip = _register_conv("skip_fuse", folded_model.skip_fuse.conv)
        self.idx_hp0 = _register_conv("head_phone_0", folded_model.head_phone_0.conv)
        self.idx_hp1 = _register_conv("head_phone_1", folded_model.head_phone_1.conv)
        self.idx_hs0 = _register_conv("head_syl_0", folded_model.head_syl_0.conv)
        self.idx_hs1 = _register_conv("head_syl_1", folded_model.head_syl_1.conv)
        self.idx_hm0 = _register_conv("head_manner_0", folded_model.head_manner_0.conv)
        self.idx_hm1 = _register_conv("head_manner_1", folded_model.head_manner_1.conv)

    def _w_b(self, idx: int, dtype: torch.dtype) -> Tuple[torch.Tensor, torch.Tensor]:
        q: torch.Tensor = getattr(self, f"q_{idx}")
        s = torch.exp(self.log_scales[idx].clamp(min=-15.0, max=4.0)).to(dtype=dtype)
        vs = (-1,) + (1,) * (q.ndim - 1)
        w_eff = q.to(dtype=dtype) * s.view(vs)
        return w_eff, self.biases[idx].to(dtype=dtype)

    def _conv_rep(
        self,
        x: torch.Tensor,
        idx: int,
        kernel: int,
        dilation: int = 1,
        groups: int = 1,
        act_kind: int = 0,
    ) -> torch.Tensor:
        pad = (kernel // 2) * dilation
        if pad > 0:
            x = F.pad(x, (pad, pad), mode="replicate")
        w, b = self._w_b(idx, x.dtype)
        y = F.conv1d(x, w, bias=b, stride=1, dilation=dilation, groups=groups)
        return _apply_act_torch(y, act_kind)

    def forward(
        self, x: torch.Tensor, return_trunk: bool = False
    ) -> torch.Tensor | Tuple[torch.Tensor, torch.Tensor]:
        h = self._conv_rep(x.transpose(1, 2), self.idx_stem, kernel=3, dilation=1, groups=1, act_kind=ACT_RELU6)
        h_skip = None
        for bi, (i_dw, i_exp, i_prj, i_fc1, i_fc2) in enumerate(self.idx_blocks):
            d = self.block_dilations[bi]
            pk = self.se_pools[bi]
            u = self._conv_rep(h, i_dw, kernel=5, dilation=d, groups=self.hidden_dim, act_kind=0)
            u = self._conv_rep(u, i_exp, kernel=1, act_kind=ACT_RELU6)
            u = self._conv_rep(u, i_prj, kernel=1, act_kind=0)
            pad_se = pk // 2
            s = F.avg_pool1d(F.pad(u, (pad_se, pad_se), mode="replicate"), kernel_size=pk, stride=1)
            w1, b1 = self._w_b(i_fc1, u.dtype)
            w2, b2 = self._w_b(i_fc2, u.dtype)
            g = F.relu6(F.conv1d(s, w1, bias=b1))
            g = torch.sigmoid(F.conv1d(g, w2, bias=b2))
            h = h + u * g
            if bi == self.skip_block_idx:
                h_skip = h
        assert h_skip is not None
        h = self.drop(h)
        trunk = self._conv_rep(torch.cat([h, h_skip], dim=1), self.idx_skip, kernel=1, act_kind=ACT_RELU6)
        trunk_d = self.drop(trunk)

        p_logits = self._conv_rep(
            self._conv_rep(trunk_d, self.idx_hp0, kernel=3, act_kind=ACT_RELU6), self.idx_hp1, kernel=1, act_kind=0
        )
        s_logits = self._conv_rep(
            self._conv_rep(trunk_d, self.idx_hs0, kernel=3, act_kind=ACT_RELU6), self.idx_hs1, kernel=1, act_kind=0
        )
        m_logits = self._conv_rep(
            self._conv_rep(trunk_d, self.idx_hm0, kernel=1, act_kind=ACT_RELU6), self.idx_hm1, kernel=1, act_kind=0
        )
        logits = torch.cat([p_logits, s_logits, m_logits], dim=1).transpose(1, 2)
        if return_trunk:
            return logits, trunk.transpose(1, 2)
        return logits

    @torch.no_grad()
    def write_back(self, target_model: SegNetV2) -> None:
        """Write `W_refined = q_int8.float() * exp(log_scales)` and refined `biases` back into `target_model`."""
        convs: List[nn.Conv1d] = [target_model.stem.conv]
        for blk in target_model.blocks:
            convs.extend([blk.dw.conv, blk.pw_exp.conv, blk.pw_prj.conv, blk.se.fc1, blk.se.fc2])
        convs.extend([
            target_model.skip_fuse.conv,
            target_model.head_phone_0.conv,
            target_model.head_phone_1.conv,
            target_model.head_syl_0.conv,
            target_model.head_syl_1.conv,
            target_model.head_manner_0.conv,
            target_model.head_manner_1.conv,
        ])
        for idx, conv in enumerate(convs):
            q: torch.Tensor = getattr(self, f"q_{idx}")
            s = torch.exp(self.log_scales[idx].clamp(min=-15.0, max=4.0)).detach().to(conv.weight.device, dtype=torch.float32)
            vs = (-1,) + (1,) * (q.ndim - 1)
            w_ref = q.to(device=conv.weight.device, dtype=torch.float32) * s.view(vs)
            conv.weight.data.copy_(w_ref)
            b_ref = self.biases[idx].detach().to(conv.weight.device, dtype=torch.float32)
            if conv.bias is None:
                conv.bias = nn.Parameter(b_ref.clone())
            else:
                conv.bias.data.copy_(b_ref)


def _build_exact_int8_eval_seg_model(
    model: SegNetV2, device: torch.device
) -> Tuple[SegNetV2, Tuple[list, np.ndarray, np.ndarray, np.ndarray]]:
    """
    Quantize `model` via `quantize_folded_seg_v2` and materialize exact dequantized INT8 weights
    into a BN-folded eval copy so batched validation computes true INT8 loss + trunk contrastive loss.
    """
    specs, scales, biases, weights_i8 = quantize_folded_seg_v2(model)
    eval_m = model.fold_bn_copy()
    eval_m.enable_qat(False)
    m_specs = eval_m.export_layer_specs()
    p_idx = 0
    w_off = 0
    with torch.no_grad():
        for sp in m_specs:
            ci, co, k = sp.c_in, sp.c_out, sp.kernel
            mod = sp.module
            if sp.op_kind in (OP_POINTWISE_1D, OP_CONCAT_SKIP_PW):
                sc = scales[p_idx : p_idx + co]
                bi = biases[p_idx : p_idx + co]
                p_idx += co
                q = weights_i8[w_off : w_off + co * ci].reshape(co, ci).astype(np.float32)
                w_off += co * ci
                mod.conv.weight.data.copy_(torch.from_numpy((q * sc[:, None]).reshape(co, ci, 1)))
                mod.conv.bias.data.copy_(torch.from_numpy(bi))
            elif sp.op_kind == OP_DEPTHWISE_1D:
                sc = scales[p_idx : p_idx + co]
                bi = biases[p_idx : p_idx + co]
                p_idx += co
                q_kc = weights_i8[w_off : w_off + k * co].reshape(k, co)
                w_off += k * co
                q_ck = q_kc.T.astype(np.float32)
                mod.conv.weight.data.copy_(torch.from_numpy((q_ck * sc[:, None]).reshape(co, 1, k)))
                mod.conv.bias.data.copy_(torch.from_numpy(bi))
            elif sp.op_kind == OP_CONV_1D:
                sc = scales[p_idx : p_idx + co]
                bi = biases[p_idx : p_idx + co]
                p_idx += co
                q_okc = weights_i8[w_off : w_off + co * k * ci].reshape(co, k, ci).astype(np.float32)
                w_off += co * k * ci
                w_ock = np.ascontiguousarray(np.transpose(q_okc * sc[:, None, None], (0, 2, 1)))
                mod.conv.weight.data.copy_(torch.from_numpy(w_ock))
                mod.conv.bias.data.copy_(torch.from_numpy(bi))
            elif sp.op_kind == OP_LOCAL_SE:
                sc1 = scales[p_idx : p_idx + co]
                bi1 = biases[p_idx : p_idx + co]
                sc2 = scales[p_idx + co : p_idx + co + ci]
                bi2 = biases[p_idx + co : p_idx + co + ci]
                p_idx += co + ci
                n1, n2 = co * ci, ci * co
                q1 = weights_i8[w_off : w_off + n1].reshape(co, ci).astype(np.float32)
                q2 = weights_i8[w_off + n1 : w_off + n1 + n2].reshape(ci, co).astype(np.float32)
                w_off += n1 + n2
                mod.fc1.weight.data.copy_(torch.from_numpy((q1 * sc1[:, None]).reshape(co, ci, 1)))
                mod.fc1.bias.data.copy_(torch.from_numpy(bi1))
                mod.fc2.weight.data.copy_(torch.from_numpy((q2 * sc2[:, None]).reshape(ci, co, 1)))
                mod.fc2.bias.data.copy_(torch.from_numpy(bi2))
    eval_m.to(device).eval()
    return eval_m, (specs, scales, biases, weights_i8)


@torch.no_grad()
def evaluate_epoch(
    model: SegNetV2,
    loader: DataLoader,
    criterion: SegV2Loss,
    device: torch.device,
    use_quant_int8: bool = False,
) -> Dict[str, float]:
    quant_pack = None
    if use_quant_int8:
        eval_model, quant_pack = _build_exact_int8_eval_seg_model(model, device)
    else:
        eval_model = model
        eval_model.eval()

    sums: Dict[str, float] = {}
    n_batches = 0
    manner_ok = 0.0
    manner_tot = 0.0
    pbnd_tp = pbnd_fp = pbnd_fn = 0.0
    sbnd_tp = sbnd_fp = sbnd_fn = 0.0
    p10_tp = p10_fp = p10_fn = 0
    p20_tp = p20_fp = p20_fn = 0
    s20_tp = s20_fp = s20_fn = 0
    p_errs: List[float] = []
    n_pred_p = n_gt_p = 0
    attr_mae_sum = 0.0
    attr_cnt = 0.0
    int8_parity_diff = 0.0

    for b_idx, (x, p, s, m, a, msk) in enumerate(loader):
        x = x.to(device, non_blocking=True)
        p = p.to(device, non_blocking=True)
        s = s.to(device, non_blocking=True)
        m = m.to(device, non_blocking=True)
        a = a.to(device, non_blocking=True)
        msk = msk.to(device, non_blocking=True)

        logits, trunk = eval_model(x, return_trunk=True)
        if use_quant_int8 and b_idx == 0 and quant_pack is not None and x.shape[0] > 0:
            specs, scales, biases, weights_i8 = quant_pack
            np_lg = forward_seg_v2_quantized_numpy(
                x[0].detach().cpu().numpy(), specs, scales, biases, weights_i8
            )
            int8_parity_diff = float(np.max(np.abs(logits[0].detach().cpu().numpy() - np_lg)))

        _, metrics = criterion(logits, trunk, p, s, m, a, msk)
        for k, v in metrics.items():
            sums[k] = sums.get(k, 0.0) + float(v)
        n_batches += 1

        m_pred = logits[:, :, 3:11].argmax(dim=-1)
        m_valid = msk[:, :, 2] > 0.5
        manner_ok += float(((m_pred == m) & m_valid).sum().item())
        manner_tot += float(m_valid.sum().item())

        a_pred = torch.sigmoid(logits[:, :, 11:16])
        a_valid = msk[:, :, 3:4] > 0.5
        attr_mae_sum += float(((a_pred - a).abs() * a_valid).sum().item())
        attr_cnt += float(a_valid.sum().item()) * 5.0

        p_prob = torch.sigmoid(logits[:, :, 0:2])
        p_valid = (msk[:, :, 0:1] > 0.5).expand_as(p)
        p_pos_gt = (p >= 0.50) & p_valid
        p_pos_pr = (p_prob >= 0.35) & p_valid
        pbnd_tp += float((p_pos_gt & p_pos_pr).sum().item())
        pbnd_fp += float((~p_pos_gt & p_pos_pr).sum().item())
        pbnd_fn += float((p_pos_gt & ~p_pos_pr).sum().item())

        s_prob = torch.sigmoid(logits[:, :, 2])
        s_valid = msk[:, :, 1] > 0.5
        s_pos_gt = (s >= 0.50) & s_valid
        s_pos_pr = (s_prob >= 0.35) & s_valid
        sbnd_tp += float((s_pos_gt & s_pos_pr).sum().item())
        sbnd_fp += float((~s_pos_gt & s_pos_pr).sum().item())
        sbnd_fn += float((s_pos_gt & ~s_pos_pr).sum().item())

        # Event-level peak-picked Phone & Syllable F1@10ms/20ms for metric-aligned checkpoint gating
        p_pr_np = p_prob.detach().cpu().numpy()
        p_gt_np = p.detach().cpu().numpy()
        s_pr_np = s_prob.detach().cpu().numpy()
        s_gt_np = s.detach().cpu().numpy()
        msk_np = msk.detach().cpu().numpy()
        for bi in range(p_pr_np.shape[0]):
            if msk_np[bi, :, 0].sum() >= 6:
                v2 = np.repeat(msk_np[bi, :, 0] > 0.5, 2)
                pr5 = np.where(v2, p_pr_np[bi].reshape(-1), 0.0)
                gt5 = np.where(v2, p_gt_np[bi].reshape(-1), 0.0)
                pr_ms = _peak_pick_1d(pr5, threshold=0.35, min_dist=4).astype(np.float64) * 5.0 + 2.5
                gt_ms = _peak_pick_1d(gt5, threshold=0.70, min_dist=4).astype(np.float64) * 5.0 + 2.5
                n_pred_p += len(pr_ms)
                n_gt_p += len(gt_ms)
                if len(gt_ms) > 0:
                    tp, fp, fn, _ = _boundary_f1(pr_ms, gt_ms, tol_ms=10.0)
                    p10_tp += tp; p10_fp += fp; p10_fn += fn
                    tp, fp, fn, errs = _boundary_f1(pr_ms, gt_ms, tol_ms=20.0)
                    p20_tp += tp; p20_fp += fp; p20_fn += fn
                    p_errs.extend(errs)
            if msk_np[bi, :, 1].sum() >= 6:
                vm = msk_np[bi, :, 1] > 0.5
                sp_pr = _peak_pick_1d(np.where(vm, s_pr_np[bi], 0.0), threshold=0.35, min_dist=6).astype(np.float64) * 10.0 + 5.0
                sp_gt = _peak_pick_1d(np.where(vm, s_gt_np[bi], 0.0), threshold=0.70, min_dist=6).astype(np.float64) * 10.0 + 5.0
                if len(sp_gt) > 0:
                    tp, fp, fn, _ = _boundary_f1(sp_pr, sp_gt, tol_ms=20.0)
                    s20_tp += tp; s20_fp += fp; s20_fn += fn

    def _ev_f1(tp: int, fp: int, fn: int) -> Tuple[float, float, float]:
        pr = tp / max(1, tp + fp)
        rc = tp / max(1, tp + fn)
        f1 = 2.0 * pr * rc / max(1e-9, pr + rc)
        return round(f1 * 100.0, 2), round(pr * 100.0, 2), round(rc * 100.0, 2)

    p10_ev, _, _ = _ev_f1(p10_tp, p10_fp, p10_fn)
    p20_ev, p20_p, p20_r = _ev_f1(p20_tp, p20_fp, p20_fn)
    s20_ev, _, _ = _ev_f1(s20_tp, s20_fp, s20_fn)
    os_pct = round(((n_pred_p / max(1, n_gt_p)) - 1.0) * 100.0, 2) if n_gt_p > 0 else 0.0

    out = {k: round(float(v) / max(n_batches, 1), 4) for k, v in sums.items()}
    if "loss" not in out:
        out["loss"] = 0.0
    out["manner_acc"] = round(100.0 * manner_ok / max(manner_tot, 1.0), 2)
    out["attr_mae"] = round(attr_mae_sum / max(attr_cnt, 1.0), 4)
    p_f1 = 2.0 * pbnd_tp / max(2.0 * pbnd_tp + pbnd_fp + pbnd_fn, 1.0)
    s_f1 = 2.0 * sbnd_tp / max(2.0 * sbnd_tp + sbnd_fp + sbnd_fn, 1.0)
    out["pbnd_f1"] = round(100.0 * p_f1, 2)
    out["sbnd_f1"] = round(100.0 * s_f1, 2)
    out["phone_f1_10ms"] = p10_ev
    out["phone_f1_20ms"] = p20_ev
    out["syl_f1_20ms"] = s20_ev
    out["phone_os_pct"] = os_pct
    out["phone_mae_ms"] = round(float(np.mean(p_errs)) if p_errs else 0.0, 2)
    out["gate_score"] = round(0.65 * p20_ev + 0.35 * s20_ev, 3)
    if use_quant_int8:
        out["int8_numpy_max_diff"] = round(int8_parity_diff, 7)
    return out


def _is_better_v2_metric(cand: Dict[str, float], best_score: float, best_loss: float) -> bool:
    """Metric-aligned checkpoint selection: prefer event-level `phone_f1_20ms + syl_f1_20ms`, fall back to `-loss` on ties."""
    sc = float(cand.get("gate_score", 0.0))
    if sc > best_score + 1e-4:
        return True
    if abs(sc - best_score) <= 1e-4 and float(cand.get("loss", float("inf"))) <= best_loss:
        return True
    return False


def _resolve_v2_amp_dtype(amp_arg: str, device: torch.device) -> Optional[torch.dtype]:
    if device.type != "cuda" or amp_arg == "fp32":
        return None
    if amp_arg == "bf16":
        return torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    if amp_arg == "fp16":
        return torch.float16
    return torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16


def _atomic_save_v2(payload: Any, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    torch.save(payload, tmp)
    os.replace(tmp, path)


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Train and export TGrid-Seg 2.0 (.tgnn v2)")
    ap.add_argument("--data-dir", type=str, default="/content/seg2_data")
    ap.add_argument("--out-dir", type=str, default="/content/seg2_artifacts")
    ap.add_argument("--out-tgnn", type=str, default="", help="Optional custom output .tgnn path")
    ap.add_argument("--resume", type=str, default="", help="Optional checkpoint (`last.pt`) to resume FP32 stage")
    ap.add_argument("--amp-dtype", type=str, default="auto", choices=("auto", "bf16", "fp16", "fp32"))
    ap.add_argument("--epochs", type=int, default=42, help="FP32/BF16 pretraining epochs (0 to skip)")
    ap.add_argument("--qat-epochs", type=int, default=10, help="Stage A STE INT8 QAT epochs (0 to skip)")
    ap.add_argument("--stage-b-epochs", type=int, default=4, help="Stage B locked INT8 scale/bias refinement epochs (0 to skip)")
    ap.add_argument(
        "--freeze-shallow",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Freeze shallow stem + blocks[0..3] (L00..L16) during Stage A QAT (default: True)",
    )
    ap.add_argument("--batch-size", type=int, default=32)
    ap.add_argument("--samples-per-epoch", type=int, default=16000)
    ap.add_argument("--lr", type=float, default=1.6e-3)
    ap.add_argument("--qat-lr", type=float, default=2.2e-4)
    ap.add_argument("--win-frames", type=int, default=400)
    ap.add_argument("--num-workers", type=int, default=2)
    return ap


def run_train_seg_v2(args: argparse.Namespace) -> Dict[str, Any]:
    torch.manual_seed(20261130)
    np.random.seed(20261130)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    data_dir = Path(args.data_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    print(f"[train_seg_v2] Device={device}, data={data_dir}, out={out_dir}", flush=True)
    if device.type == "cuda":
        print(f"[train_seg_v2] GPU={torch.cuda.get_device_name(0)}", flush=True)

    train_ds = MemmapSegWindowDataset(
        data_dir,
        "train",
        win_frames=args.win_frames,
        samples_per_epoch=args.samples_per_epoch,
        is_train=True,
        seed=2026,
    )
    val_ds = MemmapSegWindowDataset(
        data_dir,
        "val",
        win_frames=args.win_frames,
        samples_per_epoch=0,
        is_train=False,
        seed=2027,
    )
    print(
        f"[train_seg_v2] Train views={train_ds.num_utts} ({len(train_ds)} wins/ep), Val views={val_ds.num_utts}",
        flush=True,
    )

    tr_bs = min(args.batch_size, max(1, len(train_ds)))
    va_bs = min(args.batch_size, max(1, len(val_ds)))
    train_loader = DataLoader(
        train_ds,
        batch_size=tr_bs,
        shuffle=False,
        num_workers=args.num_workers,
        pin_memory=(device.type == "cuda"),
        drop_last=(len(train_ds) >= 2 * tr_bs),
    )
    val_loader = DataLoader(
        val_ds,
        batch_size=va_bs,
        shuffle=False,
        num_workers=args.num_workers,
        pin_memory=(device.type == "cuda"),
    )

    model = SegNetV2(dropout=0.10).to(device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"[train_seg_v2] SegNetV2 params={n_params:,}", flush=True)

    criterion = SegV2Loss().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
        optimizer, T_max=max(1, args.epochs), eta_min=5e-5
    )
    amp_dtype = _resolve_v2_amp_dtype(getattr(args, "amp_dtype", "auto"), device)
    use_amp = amp_dtype is not None
    scaler = torch.amp.GradScaler("cuda", enabled=(amp_dtype == torch.float16))

    init_fp32_val = evaluate_epoch(model, val_loader, criterion, device, use_quant_int8=False)
    best_val_loss = float(init_fp32_val["loss"])
    best_val_score = float(init_fp32_val.get("gate_score", 0.0))
    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    history: List[dict] = []
    start_ep = 1
    t_total = time.time()

    resume_path = str(getattr(args, "resume", "") or "").strip()
    if resume_path and Path(resume_path).is_file():
        ckpt = torch.load(resume_path, map_location="cpu", weights_only=False)
        model.load_state_dict(ckpt["model"])
        if "optimizer" in ckpt:
            optimizer.load_state_dict(ckpt["optimizer"])
        if "scheduler" in ckpt:
            scheduler.load_state_dict(ckpt["scheduler"])
        start_ep = int(ckpt.get("epoch", 0)) + 1
        best_val_score = float(ckpt.get("best_val_score", best_val_score))
        best_val_loss = float(ckpt.get("best_val_loss", best_val_loss))
        if "best_state" in ckpt:
            best_state = ckpt["best_state"]
        history = list(ckpt.get("history", []))
        print(
            f"[train_seg_v2] Resumed from {resume_path} at ep {start_ep} "
            f"(best_score={best_val_score:.2f}, best_loss={best_val_loss:.4f})",
            flush=True,
        )

    # Stage 1: FP32/BF16 AMP training (checkpoint gated on event-level phone_f1_20ms + syl_f1_20ms!)
    for ep in range(start_ep, args.epochs + 1):
        t0 = time.time()
        train_ds.set_epoch(ep)
        model.train()
        tr_loss = 0.0
        n_b = 0
        for x, p, s, m, a, msk in train_loader:
            x = x.to(device, non_blocking=True)
            p = p.to(device, non_blocking=True)
            s = s.to(device, non_blocking=True)
            m = m.to(device, non_blocking=True)
            a = a.to(device, non_blocking=True)
            msk = msk.to(device, non_blocking=True)

            x = apply_gpu_specaugment(x)
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=use_amp):
                logits, trunk = model(x, return_trunk=True)
                loss, _ = criterion(logits, trunk, p, s, m, a, msk)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            scaler.step(optimizer)
            scaler.update()
            tr_loss += float(loss.detach().item())
            n_b += 1

        scheduler.step()
        val_m = evaluate_epoch(model, val_loader, criterion, device, use_quant_int8=False)
        dt = time.time() - t0
        rec = {
            "stage": "fp32",
            "epoch": ep,
            "lr": round(float(optimizer.param_groups[0]["lr"]), 6),
            "train_loss": round(tr_loss / max(n_b, 1), 4),
            "val": val_m,
            "sec": round(dt, 1),
        }
        history.append(rec)
        if _is_better_v2_metric(val_m, best_val_score, best_val_loss):
            best_val_score = float(val_m["gate_score"])
            best_val_loss = float(val_m["loss"])
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            _atomic_save_v2(_to_weights_only_safe(best_state), out_dir / "tgrid-seg-2.0-fp32-best.pt")
        _atomic_save_v2(
            {
                "epoch": ep,
                "model": {k: v.detach().cpu() for k, v in model.state_dict().items()},
                "optimizer": optimizer.state_dict(),
                "scheduler": scheduler.state_dict(),
                "best_val_score": best_val_score,
                "best_val_loss": best_val_loss,
                "best_state": best_state,
                "history": history,
            },
            out_dir / "last.pt",
        )
        print(
            f"[FP32 ep {ep:02d}/{args.epochs}] tr={rec['train_loss']:.4f} "
            f"val={val_m['loss']:.4f} gate={val_m['gate_score']:.2f} "
            f"(p20={val_m['phone_f1_20ms']:.1f}% s20={val_m['syl_f1_20ms']:.1f}% "
            f"man={val_m['manner_acc']:.1f}% attrMAE={val_m['attr_mae']:.3f}) [{dt:.1f}s]",
            flush=True,
        )

    # Restore best FP32 weights -> Fold BN -> Multi-stage INT8 QAT
    model.load_state_dict(best_state)
    qat_model = model.fold_bn_copy().to(device)

    init_int8_val = evaluate_epoch(qat_model, val_loader, criterion, device, use_quant_int8=True)
    best_qat_loss = float(init_int8_val["loss"])
    best_qat_score = float(init_int8_val.get("gate_score", 0.0))
    best_qat_state = {k: v.detach().cpu().clone() for k, v in qat_model.state_dict().items()}

    # Stage 2A: Selective shallow freeze + STE INT8 QAT (BF16 activations, FP32 STE scales)
    if args.qat_epochs > 0:
        if args.freeze_shallow:
            tr_p, tot_p = freeze_seg_v2_shallow(qat_model, num_shallow_blocks=4)
            print(
                f"[train_seg_v2] Stage A QAT shallow freeze enabled (L00..L16 frozen): "
                f"trainable={tr_p:,}/{tot_p:,} params",
                flush=True,
            )
        else:
            for p_param in qat_model.parameters():
                p_param.requires_grad = True

        qat_model.enable_qat(True)
        qat_params = [p_param for p_param in qat_model.parameters() if p_param.requires_grad]
        qat_opt = torch.optim.AdamW(qat_params, lr=args.qat_lr, weight_decay=1e-4)
        qat_sched = torch.optim.lr_scheduler.CosineAnnealingLR(
            qat_opt, T_max=max(args.qat_epochs, 1), eta_min=1e-5
        )
        qat_scaler = torch.amp.GradScaler("cuda", enabled=(amp_dtype == torch.float16))

        for ep in range(1, args.qat_epochs + 1):
            t0 = time.time()
            train_ds.set_epoch(args.epochs + ep)
            qat_model.train()
            if args.freeze_shallow:
                set_frozen_norms_eval(qat_model)
            tr_loss = 0.0
            n_b = 0
            for x, p, s, m, a, msk in train_loader:
                x = x.to(device, non_blocking=True)
                p = p.to(device, non_blocking=True)
                s = s.to(device, non_blocking=True)
                m = m.to(device, non_blocking=True)
                a = a.to(device, non_blocking=True)
                msk = msk.to(device, non_blocking=True)

                x = apply_gpu_specaugment(x)
                qat_opt.zero_grad(set_to_none=True)
                with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=use_amp):
                    logits, trunk = qat_model(x, return_trunk=True)
                    loss, _ = criterion(logits, trunk, p, s, m, a, msk)
                qat_scaler.scale(loss).backward()
                qat_scaler.unscale_(qat_opt)
                torch.nn.utils.clip_grad_norm_(qat_params, 1.5)
                qat_scaler.step(qat_opt)
                qat_scaler.update()
                tr_loss += float(loss.detach().item())
                n_b += 1

            qat_sched.step()
            val_m = evaluate_epoch(qat_model, val_loader, criterion, device, use_quant_int8=True)
            dt = time.time() - t0
            rec = {
                "stage": "qat_stage_a",
                "epoch": ep,
                "lr": round(float(qat_opt.param_groups[0]["lr"]), 6),
                "train_loss": round(tr_loss / max(n_b, 1), 4),
                "val": val_m,
                "sec": round(dt, 1),
            }
            history.append(rec)
            if _is_better_v2_metric(val_m, best_qat_score, best_qat_loss):
                best_qat_score = float(val_m["gate_score"])
                best_qat_loss = float(val_m["loss"])
                best_qat_state = {k: v.detach().cpu().clone() for k, v in qat_model.state_dict().items()}
            print(
                f"[QAT-A ep {ep:02d}/{args.qat_epochs}] tr={rec['train_loss']:.4f} "
                f"int8_val={val_m['loss']:.4f} gate={val_m['gate_score']:.2f} "
                f"(p20={val_m['phone_f1_20ms']:.1f}% s20={val_m['syl_f1_20ms']:.1f}% "
                f"man={val_m['manner_acc']:.1f}%) [{dt:.1f}s]",
                flush=True,
            )

        qat_model.load_state_dict(best_qat_state)

    # Stage 2B: Lock discrete INT8 grid -> refine float32 per-channel scales & biases (BF16 safe)
    if args.stage_b_epochs > 0:
        qat_model.enable_qat(False)
        for p_param in qat_model.parameters():
            p_param.requires_grad = True
        refiner = SegStageBScaleBiasRefiner(qat_model).to(device)
        sb_opt = torch.optim.AdamW(refiner.parameters(), lr=args.qat_lr * 0.35, weight_decay=0.0)
        sb_sched = torch.optim.lr_scheduler.CosineAnnealingLR(
            sb_opt, T_max=max(args.stage_b_epochs, 1), eta_min=5e-6
        )
        sb_scaler = torch.amp.GradScaler("cuda", enabled=(amp_dtype == torch.float16))

        for ep in range(1, args.stage_b_epochs + 1):
            t0 = time.time()
            train_ds.set_epoch(args.epochs + args.qat_epochs + ep)
            refiner.train()
            tr_loss = 0.0
            n_b = 0
            for x, p, s, m, a, msk in train_loader:
                x = x.to(device, non_blocking=True)
                p = p.to(device, non_blocking=True)
                s = s.to(device, non_blocking=True)
                m = m.to(device, non_blocking=True)
                a = a.to(device, non_blocking=True)
                msk = msk.to(device, non_blocking=True)

                x = apply_gpu_specaugment(x)
                sb_opt.zero_grad(set_to_none=True)
                with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=use_amp):
                    logits, trunk = refiner(x, return_trunk=True)
                    loss, _ = criterion(logits, trunk, p, s, m, a, msk)
                sb_scaler.scale(loss).backward()
                sb_scaler.unscale_(sb_opt)
                torch.nn.utils.clip_grad_norm_(refiner.parameters(), 1.0)
                sb_scaler.step(sb_opt)
                sb_scaler.update()
                tr_loss += float(loss.detach().item())
                n_b += 1

            sb_sched.step()
            cand_model = qat_model.fold_bn_copy().to(device)
            refiner.write_back(cand_model)
            val_m = evaluate_epoch(cand_model, val_loader, criterion, device, use_quant_int8=True)
            dt = time.time() - t0
            accepted = _is_better_v2_metric(val_m, best_qat_score, best_qat_loss)
            if accepted:
                best_qat_score = float(val_m["gate_score"])
                best_qat_loss = float(val_m["loss"])
                best_qat_state = {k: v.detach().cpu().clone() for k, v in cand_model.state_dict().items()}
            rec = {
                "stage": "qat_stage_b",
                "epoch": ep,
                "lr": round(float(sb_opt.param_groups[0]["lr"]), 6),
                "train_loss": round(tr_loss / max(n_b, 1), 4),
                "accepted": bool(accepted),
                "val": val_m,
                "sec": round(dt, 1),
            }
            history.append(rec)
            print(
                f"[QAT-B ep {ep:02d}/{args.stage_b_epochs}] tr={rec['train_loss']:.4f} "
                f"int8_val={val_m['loss']:.4f} gate={val_m['gate_score']:.2f} "
                f"(p20={val_m['phone_f1_20ms']:.1f}% s20={val_m['syl_f1_20ms']:.1f}% accepted={accepted}) [{dt:.1f}s]",
                flush=True,
            )

    # Export final quantized `.tgnn v2` + `.pt` + parity golden fixture
    qat_model.load_state_dict(best_qat_state)
    qat_model.cpu().eval()
    qat_model.enable_qat(False)

    tgnn_bytes = pack_seg_v2_tgnn_bytes(qat_model, model_tag="tgrid-seg-2.0-pro")
    tgnn_path = Path(args.out_tgnn) if args.out_tgnn else (out_dir / "tgrid-seg-2.0.tgnn")
    tgnn_path.parent.mkdir(parents=True, exist_ok=True)
    tgnn_path.write_bytes(tgnn_bytes)
    if args.out_tgnn and tgnn_path.resolve() != (out_dir / "tgrid-seg-2.0.tgnn").resolve():
        (out_dir / "tgrid-seg-2.0.tgnn").write_bytes(tgnn_bytes)

    ckpt_payload = _to_weights_only_safe({
        "state_dict": best_qat_state,
        "best_fp32_val_loss": float(best_val_loss),
        "best_int8_val_loss": float(best_qat_loss),
    })
    torch.save(ckpt_payload, out_dir / "tgrid-seg-2.0.pt")
    n_gold, gold_info = generate_seg_v2_parity_golden(qat_model, out_dir / "nn_parity_seg_v2_golden.bin")

    summary = _to_weights_only_safe({
        "tgnn_bytes": len(tgnn_bytes),
        "tgnn_kib": round(len(tgnn_bytes) / 1024.0, 2),
        "best_fp32_val_loss": round(float(best_val_loss), 4),
        "best_qat_val_loss": round(float(best_qat_loss), 4),
        "golden_bytes": int(n_gold),
        "golden_info": gold_info,
        "total_train_sec": round(time.time() - t_total, 1),
        "history": history,
    })
    (out_dir / "train_log_seg_v2.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(
        f"[train_seg_v2] EXPORTED {tgnn_path} ({len(tgnn_bytes)} B = {len(tgnn_bytes)/1024:.2f} KiB) "
        f"| best_fp32={best_val_loss:.4f}, best_int8={best_qat_loss:.4f} | total={summary['total_train_sec']}s\n"
        f"[train_seg_v2] Official repo weight binding path: crates/tg-core/src/nn/weights/tgrid-seg-2.0.tgnn",
        flush=True,
    )
    return summary


def main() -> None:
    args = build_arg_parser().parse_args()
    run_train_seg_v2(args)


if __name__ == "__main__":
    main()
