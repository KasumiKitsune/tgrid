"""
Production Sharded-Memmap GPU Trainer + 4-Part SSL Distillation + Multi-Stage BF16 QAT + Calibration
for `TGrid-Seg 3.0` (`SegNetV3-BiGRU-Pro`, ~3.66 MB `.tgnn v3`, `ver=3, arch_id=4`).

Supports BOTH Colab L4/A100 AND local RTX A500 (4 GB VRAM):
  - Sharded 10 h memmap loader (`<data_dir>/<split>/shard_XXX/` per frozen contract #22/#25)
  - Zero-CPU-sync vectorized GPU SpecAugment (no `.item()` sync stalls!)
  - Native BF16 AMP in BOTH Stage 1 (pretrain + 4-part KD) AND Stage 2A/2B/2C QAT (FP32 STE scales)
  - `--grad-accum`, `--resume <ckpt.pt>`, atomic `last.pt` & `best.pt` every epoch, EMA weights
  - Metric-aligned checkpoint gating on real event-level peak-picked `Phone F1@10/20/25ms`,
    `R-value`, `OS%`, `Syl F1@20ms`, `MAE` evaluated SEPARATELY on `val_gold` & `val_dialect`!
  - Stage 2B locked INT8 grid scale/bias refinement + Stage 2C frozen-trunk head calibration
    + True-Quantized per-channel Temperature/Bias folding
  - `--smoke-synthetic` mode runs a complete 2-step BF16 + QAT + Stage 2B/2C + `.tgnn v3` export
    + golden fixture verification locally in < 30 seconds with zero downloads!
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_seg_v3_tgnn import (
    forward_seg_v3_quantized_numpy,
    generate_seg_v3_parity_golden,
    load_seg_v3_tgnn_into_model,
    pack_seg_v3_tgnn_bytes,
)
from model.features_ref_v3 import FEATURE_DIM_V3
from model.losses_seg_v3 import SegV3Loss
from model.seg_net_v3 import (
    IDX_SBND,
    IDX_SBND_DT,
    SEG_V3_MAX_BYTES,
    SEG_V3_OUT_DIM,
    SEG_V3_SSL_DIM,
    SLICE_ATTR,
    SLICE_BURST,
    SLICE_MANNER,
    SLICE_PBND,
    SLICE_PBND_DT,
    SegNetV3,
)
from train_qat import _boundary_f1, _peak_pick_1d
from train_seg_v2 import _to_weights_only_safe, round_half_away, set_frozen_norms_eval


def atomic_torch_save(payload: Any, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    torch.save(payload, tmp)
    os.replace(tmp, path)


def compute_r_value(precision: float, recall: float) -> float:
    """Rasanen et al. (2009) boundary R-value in (-inf, 1.0]; 1.0 = perfect hit rate & zero OS."""
    if precision <= 1e-9 or recall <= 1e-9:
        return 0.0
    os_val = (recall / precision) - 1.0
    r1 = math.sqrt((1.0 - recall) ** 2 + os_val ** 2)
    r2 = (-os_val + recall - 1.0) / math.sqrt(2.0)
    return 1.0 - (abs(r1) + abs(r2)) / 2.0


def _resolve_amp_dtype(amp_arg: str, device: torch.device) -> Optional[torch.dtype]:
    if device.type != "cuda":
        return None
    if amp_arg == "fp32":
        return None
    if amp_arg == "bf16":
        return torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    if amp_arg == "fp16":
        return torch.float16
    # auto
    return torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16


def _synthesize_silence_bridge_v3(
    left_chunk: np.ndarray,
    right_chunk: np.ndarray,
    n_frames: int,
    rng: np.random.Generator,
) -> np.ndarray:
    """Physically consistent quiet noise-floor bridge for 64-dim `features_v3`."""
    if n_frames <= 0:
        return np.zeros((0, FEATURE_DIM_V3), dtype=np.float32)
    l_tail = left_chunk[-min(6, len(left_chunk)) :]
    r_head = right_chunk[: min(6, len(right_chunk))]
    l_sil = l_tail[int(np.argmin(l_tail[:, 44]))].astype(np.float32, copy=True)
    r_sil = r_head[int(np.argmin(r_head[:, 44]))].astype(np.float32, copy=True)

    alpha = np.linspace(0.0, 1.0, n_frames, dtype=np.float32)[:, None]
    bridge = (1.0 - alpha) * l_sil[None, :] + alpha * r_sil[None, :]
    bridge[:, 0:40] *= 0.15
    bridge[:, 40:44] *= 0.20
    bridge[:, 44] = np.minimum(bridge[:, 44] * 0.25, 0.08)
    bridge[:, 45] *= 0.12
    bridge[:, 46] = np.minimum(bridge[:, 46] * 0.25, 0.10)
    bridge[:, 47] *= 0.15
    bridge[:, 48:52] *= 0.15
    bridge[:, 52:56] = 0.0
    bridge[:, 57:61] = 0.0
    bridge[:, 61] = np.clip(bridge[:, 61], 0.30, 0.90)
    bridge[:, 62] = np.maximum(bridge[:, 62], 0.48)
    bridge[:, 63] = np.clip(bridge[:, 63], 0.25, 0.70)

    jitter = rng.normal(0.0, 0.010, size=(n_frames, FEATURE_DIM_V3)).astype(np.float32)
    jitter[:, 52:56] *= 0.15
    jitter[:, 57:61] = 0.0
    bridge = bridge + jitter
    bridge[:, 44] = np.clip(bridge[:, 44], 0.0, 1.0)
    bridge[:, 61:64] = np.clip(bridge[:, 61:64], 0.0, 1.0)
    return bridge.astype(np.float32)


class _ShardHandle:
    """Read-only memmap handle for one `shard_XXX` directory following frozen schema #22/#25."""

    def __init__(self, shard_dir: Path):
        self.dir = Path(shard_dir)
        meta_p = self.dir / "shard_meta.json"
        self.meta = json.loads(meta_p.read_text(encoding="utf-8")) if meta_p.exists() else {}

        self.feats = np.load(self.dir / "feats.npy", mmap_mode="r")
        self.pbnd = np.load(self.dir / "pbnd.npy", mmap_mode="r")
        self.pbnd_dt = np.load(self.dir / "pbnd_dt.npy", mmap_mode="r")
        self.burst = np.load(self.dir / "burst.npy", mmap_mode="r")
        self.sbnd = np.load(self.dir / "sbnd.npy", mmap_mode="r")
        self.sbnd_dt = np.load(self.dir / "sbnd_dt.npy", mmap_mode="r")
        self.manner = np.load(self.dir / "manner.npy", mmap_mode="r")
        self.attr = np.load(self.dir / "attr.npy", mmap_mode="r")
        self.masks = np.load(self.dir / "masks.npy", mmap_mode="r")
        self.spans = np.load(self.dir / "spans.npy")
        self.spans_50 = np.load(self.dir / "spans_50.npy") if (self.dir / "spans_50.npy").exists() else None
        self.reliability = (
            np.load(self.dir / "utt_reliability.npy").astype(np.float32)
            if (self.dir / "utt_reliability.npy").exists()
            else np.ones((len(self.spans),), dtype=np.float32)
        )
        self.num_utts = int(len(self.spans))

        self.has_kd = bool(
            self.meta.get("has_kd", False)
            and (self.dir / "kd_pbnd_logits.npy").exists()
            and (self.dir / "kd_ssl_pca.npy").exists()
        )
        if self.has_kd:
            self.kd_pbnd = np.load(self.dir / "kd_pbnd_logits.npy", mmap_mode="r")
            self.kd_sbnd = (
                np.load(self.dir / "kd_sbnd_logits.npy", mmap_mode="r")
                if (self.dir / "kd_sbnd_logits.npy").exists()
                else None
            )
            self.kd_uncert = (
                np.load(self.dir / "kd_uncert.npy", mmap_mode="r")
                if (self.dir / "kd_uncert.npy").exists()
                else None
            )
            self.kd_ssl_pca = np.load(self.dir / "kd_ssl_pca.npy", mmap_mode="r")
            self.kd_ssl_scale = np.load(self.dir / "kd_ssl_scale.npy").astype(np.float32)
        else:
            self.kd_pbnd = None
            self.kd_sbnd = None
            self.kd_uncert = None
            self.kd_ssl_pca = None
            self.kd_ssl_scale = None


def _discover_shards(data_dir: Path, split: str) -> List[Path]:
    manifest_p = data_dir / "manifest.json"
    split_dir = data_dir / split
    if manifest_p.exists():
        man = json.loads(manifest_p.read_text(encoding="utf-8"))
        names = man.get("splits", {}).get(split, [])
        found = [split_dir / n for n in names if (split_dir / n / "feats.npy").exists()]
        if found:
            return found
    if split_dir.exists():
        return sorted(
            p for p in split_dir.iterdir() if p.is_dir() and (p / "feats.npy").exists()
        )
    return []


class ShardedSegV3Dataset(Dataset):
    """
    Zero-OOM sharded memmap window sampler for `SegNetV3` (`W=400`, even `off` alignment for 50 Hz KD!).
    """

    def __init__(
        self,
        data_dir: Path,
        split: str,
        win_frames: int = 400,
        samples_per_epoch: int = 24000,
        is_train: bool = True,
        seed: int = 2026,
    ):
        self.data_dir = Path(data_dir)
        self.split = str(split)
        self.win_frames = int(win_frames)
        if self.win_frames % 2 != 0:
            self.win_frames += 1
        self.win_50 = self.win_frames // 2
        self.is_train = bool(is_train)
        self.seed = int(seed)
        self.epoch = 0

        shard_dirs = _discover_shards(self.data_dir, self.split)
        self.shards = [_ShardHandle(d) for d in shard_dirs]
        self.index_map: List[Tuple[int, int]] = []
        for s_idx, sh in enumerate(self.shards):
            for u_idx in range(sh.num_utts):
                self.index_map.append((s_idx, u_idx))
        self.num_utts = len(self.index_map)
        self.samples_per_epoch = int(samples_per_epoch) if (self.is_train and self.num_utts > 0) else self.num_utts

    def set_epoch(self, epoch: int) -> None:
        self.epoch = int(epoch)

    def __len__(self) -> int:
        return self.samples_per_epoch

    def _make_rng(self, idx: int) -> np.random.Generator:
        wi = torch.utils.data.get_worker_info()
        wid = int(wi.id) if wi is not None else 0
        mixed = (
            self.seed + self.epoch * 1_000_003 + int(idx) * 9767 + wid * 104_729
        ) & 0xFFFFFFFFFFFFFFFF
        return np.random.default_rng(mixed)

    def __getitem__(self, idx: int) -> Dict[str, torch.Tensor]:
        rng = self._make_rng(idx)
        g_idx = int(rng.integers(0, self.num_utts)) if self.is_train else (int(idx) % self.num_utts)
        s_idx, u_idx = self.index_map[g_idx]
        sh = self.shards[s_idx]
        s0, s1 = int(sh.spans[u_idx, 0]), int(sh.spans[u_idx, 1])
        u_len = s1 - s0
        W = self.win_frames
        W50 = self.win_50

        x = np.zeros((W, FEATURE_DIM_V3), dtype=np.float32)
        pbnd = np.zeros((W, 2), dtype=np.float32)
        pbnd_dt = np.zeros((W, 2), dtype=np.float32)
        burst = np.zeros((W, 2), dtype=np.float32)
        sbnd = np.zeros((W,), dtype=np.float32)
        sbnd_dt = np.zeros((W,), dtype=np.float32)
        manner = np.zeros((W,), dtype=np.int64)
        attr = np.zeros((W, 12), dtype=np.float32)
        masks = np.zeros((W, 6), dtype=np.float32)
        kd_pbnd = np.zeros((W, 2), dtype=np.float32)
        kd_sbnd = np.zeros((W,), dtype=np.float32)
        kd_uncert = np.zeros((W,), dtype=np.float32)
        kd_ssl = np.zeros((W50, SEG_V3_SSL_DIM), dtype=np.float32)
        kd_ssl_m = np.zeros((W50,), dtype=np.float32)
        rel = float(sh.reliability[u_idx])

        def _copy_slice(dst0: int, src0: int, length: int, src50_base: Optional[int], off_in_utt: int) -> None:
            d1 = dst0 + length
            s_end = src0 + length
            x[dst0:d1] = sh.feats[src0:s_end]
            pbnd[dst0:d1] = sh.pbnd[src0:s_end]
            pbnd_dt[dst0:d1] = sh.pbnd_dt[src0:s_end]
            burst[dst0:d1] = sh.burst[src0:s_end]
            sbnd[dst0:d1] = sh.sbnd[src0:s_end]
            sbnd_dt[dst0:d1] = sh.sbnd_dt[src0:s_end]
            manner[dst0:d1] = sh.manner[src0:s_end]
            attr[dst0:d1] = sh.attr[src0:s_end]
            masks[dst0:d1] = sh.masks[src0:s_end]
            if sh.has_kd and sh.kd_pbnd is not None:
                kd_pbnd[dst0:d1] = sh.kd_pbnd[src0:s_end]
                if sh.kd_sbnd is not None:
                    kd_sbnd[dst0:d1] = sh.kd_sbnd[src0:s_end]
                if sh.kd_uncert is not None:
                    kd_uncert[dst0:d1] = sh.kd_uncert[src0:s_end]
                else:
                    kd_uncert[dst0:d1] = 1.0
                if src50_base is not None and sh.kd_ssl_pca is not None and sh.kd_ssl_scale is not None:
                    dst50 = dst0 // 2
                    src50 = src50_base + (off_in_utt // 2)
                    len50 = min(W50 - dst50, (length + 1) // 2)
                    max_avail = sh.kd_ssl_pca.shape[0] - src50
                    len50 = min(len50, max(0, max_avail))
                    if len50 > 0:
                        kd_ssl[dst50 : dst50 + len50] = (
                            sh.kd_ssl_pca[src50 : src50 + len50].astype(np.float32) * sh.kd_ssl_scale[None, :]
                        )
                        kd_ssl_m[dst50 : dst50 + len50] = (
                            masks[dst0 : dst0 + len50 * 2 : 2, 5] if (dst0 + len50 * 2 <= W) else 1.0
                        )

        s50_0 = int(sh.spans_50[u_idx, 0]) if sh.spans_50 is not None else None
        if u_len >= W:
            # Always sample EVEN offset (`off & ~1`) for 1:1 50 Hz alignment (#22)!
            max_off = u_len - W
            raw_off = int(rng.integers(0, max_off + 1)) if self.is_train else (max_off // 2)
            off = raw_off & ~1
            _copy_slice(0, s0 + off, W, s50_0, off)
        else:
            u_feats = np.asarray(sh.feats[s0:s1], dtype=np.float32)
            # Even lead padding so 50 Hz alignment stays exact!
            lead = (int(rng.integers(0, W - u_len + 1)) & ~1) if (self.is_train and W > u_len) else 0
            if lead > 0:
                x[:lead] = _synthesize_silence_bridge_v3(u_feats, u_feats, lead, rng)
            _copy_slice(lead, s0, u_len, s50_0, 0)
            tail = lead + u_len
            if tail < W:
                x[tail:W] = _synthesize_silence_bridge_v3(u_feats, u_feats, W - tail, rng)

        return {
            "feats": torch.from_numpy(x),
            "pbnd": torch.from_numpy(pbnd),
            "pbnd_dt": torch.from_numpy(pbnd_dt),
            "burst": torch.from_numpy(burst),
            "sbnd": torch.from_numpy(sbnd),
            "sbnd_dt": torch.from_numpy(sbnd_dt),
            "manner": torch.from_numpy(manner),
            "attr": torch.from_numpy(attr),
            "masks": torch.from_numpy(masks),
            "reliability": torch.tensor(rel, dtype=torch.float32),
            "kd_pbnd": torch.from_numpy(kd_pbnd),
            "kd_sbnd": torch.from_numpy(kd_sbnd),
            "kd_uncert": torch.from_numpy(kd_uncert),
            "kd_ssl": torch.from_numpy(kd_ssl),
            "kd_ssl_mask": torch.from_numpy(kd_ssl_m),
        }


class SyntheticSegV3Dataset(Dataset):
    """Self-contained synthetic acoustic sequence dataset for `--smoke-synthetic` (0 downloads)."""

    def __init__(self, n_samples: int = 16, win_frames: int = 200, seed: int = 2026):
        self.n_samples = int(n_samples)
        self.win_frames = int(win_frames)
        self.win_50 = self.win_frames // 2
        self.seed = int(seed)
        self.epoch = 0

    def set_epoch(self, epoch: int) -> None:
        self.epoch = int(epoch)

    def __len__(self) -> int:
        return self.n_samples

    def __getitem__(self, idx: int) -> Dict[str, torch.Tensor]:
        rng = np.random.default_rng(self.seed + self.epoch * 997 + idx * 31)
        W, W50 = self.win_frames, self.win_50
        x = rng.normal(0.0, 0.35, size=(W, FEATURE_DIM_V3)).astype(np.float32)
        pbnd = np.zeros((W, 2), dtype=np.float32)
        pbnd_dt = np.zeros((W, 2), dtype=np.float32)
        burst = np.zeros((W, 2), dtype=np.float32)
        sbnd = np.zeros((W,), dtype=np.float32)
        sbnd_dt = np.zeros((W,), dtype=np.float32)
        manner = np.zeros((W,), dtype=np.int64)
        attr = np.zeros((W, 12), dtype=np.float32)
        masks = np.ones((W, 6), dtype=np.float32)

        # Create realistic piecewise-constant phonetic segments with sharp transitions
        cuts = sorted(set([0, W] + list(rng.integers(12, W - 12, size=max(4, W // 25)))))
        for i in range(len(cuts) - 1):
            a, b = cuts[i], cuts[i + 1]
            cls = int(rng.integers(0, 8))
            manner[a:b] = cls
            x[a:b, :40] += float(cls - 3) * 0.25
            attr[a:b, :] = float(cls) / 7.0
            if 0 < a < W - 1:
                sub = int(rng.integers(0, 2))
                pbnd[a, sub] = 1.0
                if a + 1 < W:
                    pbnd[a + 1, 0] = max(pbnd[a + 1, 0], 0.35)
                pbnd_dt[a, sub] = float(rng.uniform(-0.8, 0.8))
                x[a, 52:56] += 1.2
                if cls == 2:
                    burst[a, sub] = 1.0
                if i % 2 == 0:
                    sbnd[a] = 1.0
                    sbnd_dt[a] = float(rng.uniform(-0.8, 0.8))

        kd_pbnd = (pbnd * 6.0 - 3.0).astype(np.float32)
        kd_sbnd = (sbnd * 6.0 - 3.0).astype(np.float32)
        kd_uncert = np.full((W,), 0.85, dtype=np.float32)
        kd_ssl = rng.normal(0.0, 0.5, size=(W50, SEG_V3_SSL_DIM)).astype(np.float32)
        kd_ssl_m = np.ones((W50,), dtype=np.float32)

        return {
            "feats": torch.from_numpy(x),
            "pbnd": torch.from_numpy(pbnd),
            "pbnd_dt": torch.from_numpy(pbnd_dt),
            "burst": torch.from_numpy(burst),
            "sbnd": torch.from_numpy(sbnd),
            "sbnd_dt": torch.from_numpy(sbnd_dt),
            "manner": torch.from_numpy(manner),
            "attr": torch.from_numpy(attr),
            "masks": torch.from_numpy(masks),
            "reliability": torch.tensor(1.0, dtype=torch.float32),
            "kd_pbnd": torch.from_numpy(kd_pbnd),
            "kd_sbnd": torch.from_numpy(kd_sbnd),
            "kd_uncert": torch.from_numpy(kd_uncert),
            "kd_ssl": torch.from_numpy(kd_ssl),
            "kd_ssl_mask": torch.from_numpy(kd_ssl_m),
        }


def apply_gpu_specaugment_v3(x: torch.Tensor) -> torch.Tensor:
    """
    Zero-CPU-sync fully vectorized GPU SpecAugment for 64-dim `features_v3`:
      - 2 independent random frequency masks on `ch[0..40]` (widths 2..5, p=0.55 & p=0.25)
      - Mild Gaussian jitter (`sigma=0.02`, p=0.35)
      - Preserves exact 5 ms temporal precision with ZERO `.item()` GPU-CPU synchronization!
    """
    if not torch.is_grad_enabled():
        return x
    bsz, t_len, d = x.shape
    dev = x.device
    out = x.clone()

    f_idx = torch.arange(40, device=dev).view(1, 1, 40)
    for prob in (0.55, 0.25):
        do_mask = (torch.rand((bsz, 1, 1), device=dev) < prob)
        widths = torch.randint(2, 6, (bsz, 1, 1), device=dev)
        starts = torch.randint(0, 36, (bsz, 1, 1), device=dev)
        f_mask = do_mask & (f_idx >= starts) & (f_idx < starts + widths)
        out[:, :, :40] = out[:, :, :40].masked_fill(f_mask, 0.0)

    do_jit = (torch.rand((bsz, 1, 1), device=dev) < 0.35).to(out.dtype)
    out = out + torch.randn_like(out) * (0.02 * do_jit)
    return out


class ModelEMA:
    """Exponential Moving Average copy of model parameters for smoother generalization."""

    def __init__(self, model: nn.Module, decay: float = 0.995):
        self.decay = float(decay)
        self.ema = copy.deepcopy(model).eval()
        for p in self.ema.parameters():
            p.requires_grad_(False)

    @torch.no_grad()
    def update(self, model: nn.Module) -> None:
        d = self.decay
        msd = model.state_dict()
        for k, v in self.ema.state_dict().items():
            src = msd[k].detach()
            if v.dtype.is_floating_point:
                v.mul_(d).add_(src.to(v.device, dtype=v.dtype), alpha=1.0 - d)
            else:
                v.copy_(src.to(v.device))


def freeze_seg_v3_shallow(model: SegNetV3, num_hires_freeze: int = 3) -> Tuple[int, int]:
    """Freeze `stem` + `hires_blocks[0..num_hires_freeze]` during Stage 2A QAT."""
    for p in model.parameters():
        p.requires_grad = True
    for p in model.stem.parameters():
        p.requires_grad = False
    for i in range(min(num_hires_freeze, len(model.hires_blocks))):
        for p in model.hires_blocks[i].parameters():
            p.requires_grad = False
    set_frozen_norms_eval(model)
    tr = sum(p.numel() for p in model.parameters() if p.requires_grad)
    tot = sum(p.numel() for p in model.parameters())
    return tr, tot


def freeze_seg_v3_trunk_for_head_cal(model: SegNetV3) -> Tuple[int, int]:
    """Freeze everything except the 3 decoupled heads for Stage 2C calibration."""
    for p in model.parameters():
        p.requires_grad = False
    for mod in (
        model.head_phone_0,
        model.head_phone_1,
        model.head_syl_0,
        model.head_syl_1,
        model.head_phon_0,
        model.head_phon_1,
    ):
        for p in mod.parameters():
            p.requires_grad = True
    set_frozen_norms_eval(model)
    tr = sum(p.numel() for p in model.parameters() if p.requires_grad)
    tot = sum(p.numel() for p in model.parameters())
    return tr, tot


class SegV3StageBScaleBiasRefiner(nn.Module):
    """
    Stage 2B Discrete INT8 Grid Locker for `SegNetV3`:
      - Locks every INT8 conv/SE/SubPix/BiGRU integer matrix `q_int8 in [-127, 127]`
      - Optimizes leaf `log_scales` (`s = exp(log_scales)`), `f32` `biases`, `RMSNorm.gamma`,
        and `FP16_RAW` final head projections (`head_*_1`, quantized via STE FP16)
      - Writes refined `W = q_int8 * exp(log_scales)` & `biases` back into `SegNetV3`.
    """

    def __init__(self, folded_model: SegNetV3):
        super().__init__()
        self.base = copy.deepcopy(folded_model)
        self.base.eval()
        self.log_scales = nn.ParameterList()
        self.biases = nn.ParameterList()
        self._targets: List[Tuple[str, nn.Module, str]] = []  # (kind, module, attr)

        def _lock_tensor(mod: nn.Module, w_attr: str, b_attr: str) -> None:
            w = getattr(mod, w_attr).detach().float()
            b_param = getattr(mod, b_attr)
            b = b_param.detach().clone().float() if b_param is not None else torch.zeros(w.shape[0], dtype=torch.float32)
            flat = w.reshape(w.shape[0], -1)
            mx = flat.abs().amax(dim=1)
            nz = mx > 1e-12
            s0 = torch.where(nz, mx / 127.0, torch.full_like(mx, 1e-5))
            vs = (-1,) + (1,) * (w.ndim - 1)
            q = torch.where(nz.view(vs), round_half_away(w / s0.view(vs)).clamp(-127.0, 127.0), torch.zeros_like(w)).to(torch.int8)
            idx = len(self.log_scales)
            self.register_buffer(f"q_{idx}", q)
            self.log_scales.append(nn.Parameter(torch.log(s0.clamp(min=1e-7))))
            self.biases.append(nn.Parameter(b))
            self._targets.append(("conv_or_gru", mod, f"{w_attr}|{b_attr}"))

        # Lock all INT8 ReplicateConv1dV3, LocalSE1dV3, PreNormBiGRUV3 weights
        for name, mod in self.base.named_modules():
            if hasattr(mod, "conv") and hasattr(mod, "quant_kind"):
                if mod.quant_kind == 0:  # V3_QUANT_INT8_PER_CH
                    _lock_tensor(mod.conv, "weight", "bias")
                else:
                    # Keep FP16_RAW stem frozen, allow FP16_RAW head biases/weights to refine
                    if "stem" in name:
                        for p in mod.parameters():
                            p.requires_grad_(False)
            elif hasattr(mod, "fc1") and hasattr(mod, "fc2"):
                _lock_tensor(mod.fc1, "weight", "bias")
                _lock_tensor(mod.fc2, "weight", "bias")
            elif isinstance(mod, nn.GRU):
                for wa, ba in (
                    ("weight_ih_l0", "bias_ih_l0"),
                    ("weight_hh_l0", "bias_hh_l0"),
                    ("weight_ih_l0_reverse", "bias_ih_l0_reverse"),
                    ("weight_hh_l0_reverse", "bias_hh_l0_reverse"),
                ):
                    _lock_tensor(mod, wa, ba)

        # Detach locked base params so only log_scales, biases, RMSNorm.gamma, and FP16 heads have grads
        for _, mod, attrs in self._targets:
            wa, ba = attrs.split("|")
            getattr(mod, wa).requires_grad_(False)
            if getattr(mod, ba) is not None:
                getattr(mod, ba).requires_grad_(False)
        for p in self.base.ssl_proj.parameters():
            p.requires_grad_(False)

    @torch.no_grad()
    def sync_into_base(self) -> None:
        for idx, (_, mod, attrs) in enumerate(self._targets):
            wa, ba = attrs.split("|")
            q: torch.Tensor = getattr(self, f"q_{idx}")
            s = torch.exp(self.log_scales[idx].clamp(min=-15.0, max=4.0))
            vs = (-1,) + (1,) * (q.ndim - 1)
            w_eff = (q.float() * s.view(vs)).to(getattr(mod, wa).dtype)
            getattr(mod, wa).data.copy_(w_eff)
            b_p = getattr(mod, ba)
            if b_p is not None:
                b_p.data.copy_(self.biases[idx].to(b_p.dtype))

    def step_update_from_base_grads(self) -> None:
        """Project accumulated gradients on `base` weights/biases into `log_scales` & `biases`."""
        for idx, (_, mod, attrs) in enumerate(self._targets):
            wa, ba = attrs.split("|")
            w_p = getattr(mod, wa)
            b_p = getattr(mod, ba)
            q: torch.Tensor = getattr(self, f"q_{idx}")
            s = torch.exp(self.log_scales[idx].clamp(min=-15.0, max=4.0))
            if w_p.grad is not None:
                # dL / d(log_s) = sum_j (dL/dW_ij * q_ij * s_i)
                dims = tuple(range(1, q.ndim))
                g_log_s = (w_p.grad.float() * q.float()).sum(dim=dims) * s.detach()
                self.log_scales[idx].grad = g_log_s.to(self.log_scales[idx].dtype)
                w_p.grad = None
            if b_p is not None and b_p.grad is not None:
                self.biases[idx].grad = b_p.grad.detach().float().clone()
                b_p.grad = None

    def enable_base_grad_capture(self) -> None:
        for _, mod, attrs in self._targets:
            wa, ba = attrs.split("|")
            getattr(mod, wa).requires_grad_(True)
            if getattr(mod, ba) is not None:
                getattr(mod, ba).requires_grad_(True)

    @torch.no_grad()
    def write_back(self, target_model: SegNetV3) -> None:
        self.sync_into_base()
        target_model.load_state_dict(self.base.state_dict(), strict=True)


def _build_exact_quant_eval_v3(
    model: SegNetV3,
    device: torch.device,
    apply_cle: bool = False,
    mse_clip: bool = True,
) -> Tuple[SegNetV3, bytes]:
    """Pack `model` -> `.tgnn v3` bytes -> reload dequantized `SegNetV3` for honest quantized validation."""
    raw = pack_seg_v3_tgnn_bytes(model, model_tag="tgrid-seg-3.0-eval", apply_cle=apply_cle, mse_clip=mse_clip)
    eval_m, _ = load_seg_v3_tgnn_into_model(raw, dropout=0.0)
    eval_m.to(device).eval()
    return eval_m, raw


@torch.no_grad()
def evaluate_seg_v3_split(
    model: SegNetV3,
    loader: DataLoader,
    criterion: SegV3Loss,
    device: torch.device,
    use_quant: bool = False,
    apply_cle: bool = False,
    mse_clip: bool = True,
    return_logits_for_cal: bool = False,
) -> Tuple[Dict[str, float], Optional[Dict[str, np.ndarray]]]:
    """
    Event-level peak-picked evaluation (`Phone F1@10/20/25ms`, `R-value`, `OS%`, `MAE`,
    `Syl F1@20/25ms`, `Burst F1@20ms`, `Manner Acc`, `Attr MAE`) with sub-frame offset refinement!
    """
    raw_tgnn: Optional[bytes] = None
    if use_quant:
        eval_model, raw_tgnn = _build_exact_quant_eval_v3(model, device, apply_cle=apply_cle, mse_clip=mse_clip)
    else:
        eval_model = model
        eval_model.eval()

    loss_sums: Dict[str, float] = {}
    n_batches = 0
    manner_ok = manner_tot = 0.0
    attr_mae_sum = attr_cnt = 0.0

    p10_tp = p10_fp = p10_fn = 0
    p20_tp = p20_fp = p20_fn = 0
    p25_tp = p25_fp = p25_fn = 0
    s20_tp = s20_fp = s20_fn = 0
    s25_tp = s25_fp = s25_fn = 0
    b20_tp = b20_fp = b20_fn = 0
    p_errs: List[float] = []
    s_errs: List[float] = []
    n_pred_p = n_gt_p = 0
    quant_parity_diff = 0.0

    cal_lg_list: List[np.ndarray] = []
    cal_pb_list: List[np.ndarray] = []
    cal_bu_list: List[np.ndarray] = []
    cal_sb_list: List[np.ndarray] = []
    cal_mk_list: List[np.ndarray] = []

    for b_idx, batch in enumerate(loader):
        feats = batch["feats"].to(device, non_blocking=True)
        pbnd = batch["pbnd"].to(device, non_blocking=True)
        pbnd_dt = batch["pbnd_dt"].to(device, non_blocking=True)
        burst = batch["burst"].to(device, non_blocking=True)
        sbnd = batch["sbnd"].to(device, non_blocking=True)
        sbnd_dt = batch["sbnd_dt"].to(device, non_blocking=True)
        manner = batch["manner"].to(device, non_blocking=True)
        attr = batch["attr"].to(device, non_blocking=True)
        masks = batch["masks"].to(device, non_blocking=True)
        rel = batch["reliability"].to(device, non_blocking=True)

        aux = eval_model(feats, return_aux=True)
        logits = aux["logits"]
        trunk = aux["trunk"]

        if use_quant and b_idx == 0 and raw_tgnn is not None and feats.size(0) > 0:
            from export_seg_v3_tgnn import load_seg_v3_tgnn_bytes

            sp_q, sc_q, bi_q, bl_q = load_seg_v3_tgnn_bytes(raw_tgnn)
            np_lg = forward_seg_v3_quantized_numpy(feats[0].detach().cpu().numpy(), sp_q, sc_q, bi_q, bl_q)
            quant_parity_diff = float(np.max(np.abs(logits[0].detach().cpu().numpy() - np_lg)))

        _, metrics = criterion(
            logits, trunk, pbnd, pbnd_dt, burst, sbnd, sbnd_dt, manner, attr, masks, reliability=rel
        )
        for k, v in metrics.items():
            loss_sums[k] = loss_sums.get(k, 0.0) + float(v)
        n_batches += 1

        # Manner & 12-dim articulatory metrics
        m_pred = logits[:, :, SLICE_MANNER].argmax(dim=-1)
        m_valid = masks[:, :, 3] > 0.5
        manner_ok += float(((m_pred == manner) & m_valid).sum().item())
        manner_tot += float(m_valid.sum().item())

        a_pred = torch.sigmoid(logits[:, :, SLICE_ATTR])
        a_valid = masks[:, :, 4:5] > 0.5
        attr_mae_sum += float(((a_pred - attr).abs() * a_valid).sum().item())
        attr_cnt += float(a_valid.sum().item()) * 12.0

        # Event-level boundary peak-picking with continuous sub-frame offset refinement!
        lg_np = logits.detach().float().cpu().numpy()
        p_prob = 1.0 / (1.0 + np.exp(-np.clip(lg_np[:, :, SLICE_PBND], -40.0, 40.0)))
        p_dt_ms = np.tanh(lg_np[:, :, SLICE_PBND_DT]) * 2.5
        b_prob = 1.0 / (1.0 + np.exp(-np.clip(lg_np[:, :, SLICE_BURST], -40.0, 40.0)))
        s_prob = 1.0 / (1.0 + np.exp(-np.clip(lg_np[:, :, IDX_SBND], -40.0, 40.0)))
        s_dt_ms = np.tanh(lg_np[:, :, IDX_SBND_DT]) * 5.0

        pb_gt = pbnd.cpu().numpy()
        pdt_gt = pbnd_dt.cpu().numpy() * 2.5
        bu_gt = burst.cpu().numpy()
        sb_gt = sbnd.cpu().numpy()
        sdt_gt = sbnd_dt.cpu().numpy() * 5.0
        mk_np = masks.cpu().numpy()

        if return_logits_for_cal:
            cal_lg_list.append(lg_np)
            cal_pb_list.append(pb_gt)
            cal_bu_list.append(bu_gt)
            cal_sb_list.append(sb_gt)
            cal_mk_list.append(mk_np)

        bsz = lg_np.shape[0]
        for b in range(bsz):
            # Phone events (200 Hz = 5 ms bins + continuous offset Δt)
            if mk_np[b, :, 0].sum() >= 6:
                v_mask_2 = np.repeat(mk_np[b, :, 0] > 0.5, 2)
                pr5 = np.where(v_mask_2, p_prob[b].reshape(-1), 0.0)
                pr_dt5 = p_dt_ms[b].reshape(-1)
                gt5 = np.where(v_mask_2, pb_gt[b].reshape(-1), 0.0)
                gt_dt5 = pdt_gt[b].reshape(-1)

                pr_idx = _peak_pick_1d(pr5, threshold=0.35, min_dist=4)
                gt_idx = _peak_pick_1d(gt5, threshold=0.70, min_dist=4)
                pr_ms = pr_idx.astype(np.float64) * 5.0 + 2.5 + pr_dt5[pr_idx]
                gt_ms = gt_idx.astype(np.float64) * 5.0 + 2.5 + gt_dt5[gt_idx]
                n_pred_p += len(pr_ms)
                n_gt_p += len(gt_ms)
                if len(gt_ms) > 0:
                    tp, fp, fn, _ = _boundary_f1(pr_ms, gt_ms, tol_ms=10.0)
                    p10_tp += tp; p10_fp += fp; p10_fn += fn
                    tp, fp, fn, errs = _boundary_f1(pr_ms, gt_ms, tol_ms=20.0)
                    p20_tp += tp; p20_fp += fp; p20_fn += fn
                    p_errs.extend(errs)
                    tp, fp, fn, _ = _boundary_f1(pr_ms, gt_ms, tol_ms=25.0)
                    p25_tp += tp; p25_fp += fp; p25_fn += fn

            # Burst events (200 Hz)
            if mk_np[b, :, 1].sum() >= 6:
                v_mask_2 = np.repeat(mk_np[b, :, 1] > 0.5, 2)
                br5 = np.where(v_mask_2, b_prob[b].reshape(-1), 0.0)
                bg5 = np.where(v_mask_2, bu_gt[b].reshape(-1), 0.0)
                br_ms = _peak_pick_1d(br5, threshold=0.35, min_dist=4).astype(np.float64) * 5.0 + 2.5
                bg_ms = _peak_pick_1d(bg5, threshold=0.70, min_dist=4).astype(np.float64) * 5.0 + 2.5
                if len(bg_ms) > 0:
                    tp, fp, fn, _ = _boundary_f1(br_ms, bg_ms, tol_ms=20.0)
                    b20_tp += tp; b20_fp += fp; b20_fn += fn

            # Syllable events (100 Hz = 10 ms bins + continuous offset Δt)
            if mk_np[b, :, 2].sum() >= 6:
                v_m = mk_np[b, :, 2] > 0.5
                sr = np.where(v_m, s_prob[b], 0.0)
                sg = np.where(v_m, sb_gt[b], 0.0)
                sr_idx = _peak_pick_1d(sr, threshold=0.35, min_dist=6)
                sg_idx = _peak_pick_1d(sg, threshold=0.70, min_dist=6)
                sr_ms = sr_idx.astype(np.float64) * 10.0 + 5.0 + s_dt_ms[b, sr_idx]
                sg_ms = sg_idx.astype(np.float64) * 10.0 + 5.0 + sdt_gt[b, sg_idx]
                if len(sg_ms) > 0:
                    tp, fp, fn, errs_s = _boundary_f1(sr_ms, sg_ms, tol_ms=20.0)
                    s20_tp += tp; s20_fp += fp; s20_fn += fn
                    s_errs.extend(errs_s)
                    tp, fp, fn, _ = _boundary_f1(sr_ms, sg_ms, tol_ms=25.0)
                    s25_tp += tp; s25_fp += fp; s25_fn += fn

    def _prf(tp: int, fp: int, fn: int) -> Tuple[float, float, float]:
        p = tp / max(1, tp + fp)
        r = tp / max(1, tp + fn)
        f1 = 2.0 * p * r / max(1e-9, p + r)
        return round(f1 * 100.0, 2), round(p * 100.0, 2), round(r * 100.0, 2)

    p10_f1, _, _ = _prf(p10_tp, p10_fp, p10_fn)
    p20_f1, p20_p, p20_r = _prf(p20_tp, p20_fp, p20_fn)
    p25_f1, _, _ = _prf(p25_tp, p25_fp, p25_fn)
    s20_f1, _, _ = _prf(s20_tp, s20_fp, s20_fn)
    s25_f1, _, _ = _prf(s25_tp, s25_fp, s25_fn)
    b20_f1, _, _ = _prf(b20_tp, b20_fp, b20_fn)
    r_val = round(compute_r_value(p20_p / 100.0, p20_r / 100.0) * 100.0, 2)
    os_pct = round(((n_pred_p / max(1, n_gt_p)) - 1.0) * 100.0, 2) if n_gt_p > 0 else 0.0

    out = {k: round(float(v) / max(n_batches, 1), 4) for k, v in loss_sums.items()}
    out.setdefault("loss", 0.0)
    out.update(
        {
            "phone_f1_10ms": p10_f1,
            "phone_f1_20ms": p20_f1,
            "phone_f1_25ms": p25_f1,
            "phone_p20": p20_p,
            "phone_r20": p20_r,
            "phone_r_val": r_val,
            "phone_os_pct": os_pct,
            "phone_mae_ms": round(float(np.mean(p_errs)) if p_errs else 0.0, 2),
            "syl_f1_20ms": s20_f1,
            "syl_f1_25ms": s25_f1,
            "syl_mae_ms": round(float(np.mean(s_errs)) if s_errs else 0.0, 2),
            "burst_f1_20ms": b20_f1,
            "manner_acc": round(100.0 * manner_ok / max(manner_tot, 1.0), 2),
            "attr_mae": round(attr_mae_sum / max(attr_cnt, 1.0), 4),
        }
    )
    if use_quant:
        out["quant_numpy_max_diff"] = round(quant_parity_diff, 7)

    cal_pack = None
    if return_logits_for_cal and cal_lg_list:
        cal_pack = {
            "logits": np.concatenate(cal_lg_list, axis=0),
            "pbnd": np.concatenate(cal_pb_list, axis=0),
            "burst": np.concatenate(cal_bu_list, axis=0),
            "sbnd": np.concatenate(cal_sb_list, axis=0),
            "masks": np.concatenate(cal_mk_list, axis=0),
        }
    return out, cal_pack


def compute_composite_gate_score(gold_m: Dict[str, float], dialect_m: Optional[Dict[str, float]]) -> float:
    """
    Metric-aligned checkpoint gating score (NEVER uses uncalibrated `val_loss`!):
    Balances gold known-language event F1@20ms/10ms, syllable F1@20ms, dialect event F1@20ms,
    and penalizes excessive over/under-segmentation `|OS| > 5%`.
    """
    os_pen = 0.15 * max(0.0, abs(float(gold_m.get("phone_os_pct", 0.0))) - 5.0)
    if dialect_m is not None:
        d_os_pen = 0.15 * max(0.0, abs(float(dialect_m.get("phone_os_pct", 0.0))) - 5.0)
        return round(
            0.40 * float(gold_m["phone_f1_20ms"])
            + 0.15 * float(gold_m["phone_f1_10ms"])
            + 0.15 * float(gold_m["syl_f1_20ms"])
            + 0.30 * float(dialect_m["phone_f1_20ms"])
            - os_pen
            - d_os_pen,
            3,
        )
    return round(
        0.55 * float(gold_m["phone_f1_20ms"])
        + 0.20 * float(gold_m["phone_f1_10ms"])
        + 0.25 * float(gold_m["syl_f1_20ms"])
        - os_pen,
        3,
    )


def fit_head_calibration_v3(cal_pack: Dict[str, np.ndarray]) -> Tuple[List[float], List[float]]:
    """
    True-Quantized per-channel affine calibration `(T_c, delta_b_c)` on Bernoulli boundary heads:
      - ch[0, 1]: `pbnd_0, pbnd_1`
      - ch[5, 6]: `burst_0, burst_1`
      - ch[7]   : `sbnd_10ms`
    Leaves `Δt` (`ch[2,3,8]`), `conf` (`ch[4]`), `manner` (`9..17`), `attr` (`17..29`) untouched (`T=1, db=0`).
    """
    temps = [1.0] * SEG_V3_OUT_DIM
    deltas = [0.0] * SEG_V3_OUT_DIM
    lg = cal_pack["logits"]
    mk = cal_pack["masks"]

    specs = [
        (0, cal_pack["pbnd"][:, :, 0], mk[:, :, 0]),
        (1, cal_pack["pbnd"][:, :, 1], mk[:, :, 0]),
        (5, cal_pack["burst"][:, :, 0], mk[:, :, 1]),
        (6, cal_pack["burst"][:, :, 1], mk[:, :, 1]),
        (7, cal_pack["sbnd"], mk[:, :, 2]),
    ]
    for ch, tgt, m_ch in specs:
        valid = m_ch > 0.5
        if not np.any(valid):
            continue
        z = torch.from_numpy(lg[:, :, ch][valid].astype(np.float32))
        y = torch.from_numpy(tgt[valid].astype(np.float32).clamp(0.0, 1.0) if isinstance(tgt, torch.Tensor) else np.clip(tgt[valid].astype(np.float32), 0.0, 1.0))
        # 2-parameter Newton/Adam polish for (inv_T, delta_b)
        inv_t = torch.tensor(1.0, requires_grad=True)
        db = torch.tensor(0.0, requires_grad=True)
        opt = torch.optim.LBFGS([inv_t, db], lr=0.5, max_iter=25)

        def _closure():
            opt.zero_grad()
            a = inv_t.clamp(0.35, 3.0)
            loss = F.binary_cross_entropy_with_logits(z * a + db, y)
            loss.backward()
            return loss

        opt.step(_closure)
        a_val = float(inv_t.detach().clamp(0.35, 3.0).item())
        b_val = float(db.detach().clamp(-1.5, 1.5).item())
        temps[ch] = round(1.0 / a_val, 4)
        deltas[ch] = round(b_val, 4)
    return temps, deltas


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Train, distill, QAT, calibrate & export TGrid-Seg 3.0 (.tgnn v3)")
    ap.add_argument("--data-dir", type=str, default="/content/seg3_data")
    ap.add_argument("--out-dir", type=str, default="/content/seg3_artifacts")
    ap.add_argument("--out-tgnn", type=str, default="")
    ap.add_argument("--model-tag", type=str, default="tgrid-seg-3.0-pro")
    ap.add_argument("--resume", type=str, default="", help="Optional checkpoint path (`last.pt`) to resume")
    ap.add_argument("--epochs", type=int, default=45, help="Stage 1 BF16 pretrain + 4-part KD epochs")
    ap.add_argument("--soft-f1-epochs", type=int, default=6, help="Stage P2 Soft-Peak Collar-F1 polish epochs")
    ap.add_argument("--qat-epochs", type=int, default=8, help="Stage 2A STE QAT epochs (BF16 acts, FP32 STE)")
    ap.add_argument("--stage-b-epochs", type=int, default=3, help="Stage 2B locked INT8 scale/bias refine epochs")
    ap.add_argument("--stage-c-epochs", type=int, default=2, help="Stage 2C frozen-trunk head calibration epochs")
    ap.add_argument("--freeze-shallow", action=argparse.BooleanOptionalAction, default=True)
    ap.add_argument("--batch-size", type=int, default=16)
    ap.add_argument("--grad-accum", type=int, default=2)
    ap.add_argument("--samples-per-epoch", type=int, default=24000)
    ap.add_argument("--max-steps-per-epoch", type=int, default=0, help="Optional cap on optimizer steps/epoch (0=all)")
    ap.add_argument("--win-frames", type=int, default=400)
    ap.add_argument("--lr", type=float, default=1.4e-3)
    ap.add_argument("--qat-lr", type=float, default=1.8e-4)
    ap.add_argument("--weight-decay", type=float, default=1e-2)
    ap.add_argument("--ema-decay", type=float, default=0.995)
    ap.add_argument("--amp-dtype", type=str, default="auto", choices=("auto", "bf16", "fp16", "fp32"))
    ap.add_argument("--num-workers", type=int, default=2)
    ap.add_argument("--seed", type=int, default=20261206)
    ap.add_argument("--smoke-synthetic", action="store_true", help="Fast local end-to-end smoke test with synthetic data")
    return ap


def _unpack_batch(batch: Dict[str, torch.Tensor], device: torch.device) -> Dict[str, torch.Tensor]:
    return {k: v.to(device, non_blocking=True) for k, v in batch.items()}


def run_train_seg_v3(args: argparse.Namespace) -> Dict[str, Any]:
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    amp_dtype = _resolve_amp_dtype(args.amp_dtype, device)
    use_amp = amp_dtype is not None
    use_grad_scaler = amp_dtype == torch.float16

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.smoke_synthetic:
        args.epochs = min(args.epochs, 1)
        args.soft_f1_epochs = min(args.soft_f1_epochs, 1)
        args.qat_epochs = min(args.qat_epochs, 1)
        args.stage_b_epochs = min(args.stage_b_epochs, 1)
        args.stage_c_epochs = min(args.stage_c_epochs, 1)
        args.batch_size = min(args.batch_size, 4)
        args.grad_accum = 1
        args.max_steps_per_epoch = 2
        args.win_frames = 120
        args.num_workers = 0
        train_ds: Dataset = SyntheticSegV3Dataset(n_samples=8, win_frames=args.win_frames, seed=args.seed)
        val_gold_ds: Dataset = SyntheticSegV3Dataset(n_samples=4, win_frames=args.win_frames, seed=args.seed + 1)
        val_dial_ds: Optional[Dataset] = SyntheticSegV3Dataset(n_samples=4, win_frames=args.win_frames, seed=args.seed + 2)
    else:
        data_dir = Path(args.data_dir)
        train_ds = ShardedSegV3Dataset(
            data_dir, "train", win_frames=args.win_frames, samples_per_epoch=args.samples_per_epoch, is_train=True, seed=args.seed
        )
        val_gold_ds = ShardedSegV3Dataset(
            data_dir, "val_gold", win_frames=args.win_frames, samples_per_epoch=0, is_train=False, seed=args.seed + 1
        )
        val_dial_cand = ShardedSegV3Dataset(
            data_dir, "val_dialect", win_frames=args.win_frames, samples_per_epoch=0, is_train=False, seed=args.seed + 2
        )
        val_dial_ds = val_dial_cand if len(val_dial_cand) > 0 else None
        if len(train_ds) == 0 or len(val_gold_ds) == 0:
            raise RuntimeError(
                f"Empty train ({len(train_ds)}) or val_gold ({len(val_gold_ds)}) shards in {data_dir}. "
                "Pass --smoke-synthetic for a zero-download smoke run."
            )

    tr_bs = min(args.batch_size, max(1, len(train_ds)))
    va_bs = min(args.batch_size, max(1, len(val_gold_ds)))
    train_loader = DataLoader(
        train_ds,
        batch_size=tr_bs,
        shuffle=False,
        num_workers=args.num_workers,
        pin_memory=(device.type == "cuda"),
        drop_last=(len(train_ds) >= 2 * tr_bs),
    )
    val_gold_loader = DataLoader(
        val_gold_ds, batch_size=va_bs, shuffle=False, num_workers=args.num_workers, pin_memory=(device.type == "cuda")
    )
    val_dial_loader = (
        DataLoader(
            val_dial_ds, batch_size=va_bs, shuffle=False, num_workers=args.num_workers, pin_memory=(device.type == "cuda")
        )
        if val_dial_ds is not None
        else None
    )

    model = SegNetV3(dropout=0.10, drop_path=0.08).to(device)
    est = model.estimate_tgnn_v3_bytes()
    print(
        f"[train_seg_v3] device={device} amp={amp_dtype} | SegNetV3-BiGRU-Pro "
        f"params={est['weight_params'] + est['channel_count']:,} est_tgnn={est['total_bytes']:,} B "
        f"({est['total_bytes']/1e6:.3f} MB)",
        flush=True,
    )

    criterion = SegV3Loss(w_soft_f1=0.0).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    total_s1_epochs = max(1, args.epochs + args.soft_f1_epochs)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=total_s1_epochs, eta_min=4e-5)
    scaler = torch.amp.GradScaler("cuda", enabled=use_grad_scaler)
    ema = ModelEMA(model, decay=args.ema_decay)

    start_ep = 1
    best_score = -1e9
    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    history: List[dict] = []
    t_total = time.time()

    if args.resume and Path(args.resume).is_file():
        ckpt = torch.load(args.resume, map_location="cpu", weights_only=False)
        model.load_state_dict(ckpt["model"])
        if "ema" in ckpt:
            ema.ema.load_state_dict(ckpt["ema"])
        if "optimizer" in ckpt:
            optimizer.load_state_dict(ckpt["optimizer"])
        if "scheduler" in ckpt:
            scheduler.load_state_dict(ckpt["scheduler"])
        start_ep = int(ckpt.get("epoch", 0)) + 1
        best_score = float(ckpt.get("best_score", -1e9))
        if "best_state" in ckpt:
            best_state = ckpt["best_state"]
        history = list(ckpt.get("history", []))
        print(f"[train_seg_v3] Resumed from {args.resume} at epoch {start_ep} (best_score={best_score:.3f})", flush=True)

    def _eval_pair(m_eval: SegNetV3, use_q: bool = False, ret_cal: bool = False):
        gm, cal = evaluate_seg_v3_split(m_eval, val_gold_loader, criterion, device, use_quant=use_q, return_logits_for_cal=ret_cal)
        dm = None
        if val_dial_loader is not None:
            dm, _ = evaluate_seg_v3_split(m_eval, val_dial_loader, criterion, device, use_quant=use_q)
        return gm, dm, compute_composite_gate_score(gm, dm), cal

    def _run_train_epoch(
        m_tr: nn.Module,
        opt: torch.optim.Optimizer,
        params_clip: Sequence[torch.nn.Parameter],
        ep_seed: int,
        use_ema_update: bool = False,
        stage_b_refiner: Optional[SegV3StageBScaleBiasRefiner] = None,
    ) -> float:
        if hasattr(train_ds, "set_epoch"):
            train_ds.set_epoch(ep_seed)  # type: ignore[attr-defined]
        m_tr.train()
        opt.zero_grad(set_to_none=True)
        loss_sum = 0.0
        n_steps = 0
        accum = max(1, int(args.grad_accum))

        for step_idx, raw_batch in enumerate(train_loader):
            b = _unpack_batch(raw_batch, device)
            feats = apply_gpu_specaugment_v3(b["feats"])

            if stage_b_refiner is not None:
                stage_b_refiner.sync_into_base()
                stage_b_refiner.enable_base_grad_capture()

            with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=use_amp):
                aux = m_tr(feats, return_aux=True)
                loss, _ = criterion(
                    aux["logits"],
                    aux["trunk"],
                    b["pbnd"],
                    b["pbnd_dt"],
                    b["burst"],
                    b["sbnd"],
                    b["sbnd_dt"],
                    b["manner"],
                    b["attr"],
                    b["masks"],
                    reliability=b["reliability"],
                    ssl_pred=aux["ssl_pred"],
                    kd_pbnd_logits=b["kd_pbnd"],
                    kd_sbnd_logits=b["kd_sbnd"],
                    kd_uncert=b["kd_uncert"],
                    kd_ssl_50hz=b["kd_ssl"],
                    kd_ssl_mask_50hz=b["kd_ssl_mask"],
                )
                loss_scaled = loss / float(accum)

            scaler.scale(loss_scaled).backward()
            loss_sum += float(loss.detach().item())
            n_steps += 1

            is_step = ((step_idx + 1) % accum == 0) or (step_idx + 1 == len(train_loader))
            if is_step:
                if stage_b_refiner is not None:
                    stage_b_refiner.step_update_from_base_grads()
                scaler.unscale_(opt)
                torch.nn.utils.clip_grad_norm_(params_clip, 2.0)
                scaler.step(opt)
                scaler.update()
                opt.zero_grad(set_to_none=True)
                if use_ema_update:
                    ema.update(model)

            if args.max_steps_per_epoch > 0 and n_steps >= args.max_steps_per_epoch:
                break

        return loss_sum / max(1, n_steps)

    # Stage 1 + Stage P2 (Soft-Peak Collar-F1 polish)
    for ep in range(start_ep, args.epochs + args.soft_f1_epochs + 1):
        t0 = time.time()
        in_p2 = ep > args.epochs
        criterion.w_soft_f1 = 0.35 if in_p2 else 0.0
        tr_loss = _run_train_epoch(model, optimizer, list(model.parameters()), ep_seed=ep, use_ema_update=True)
        scheduler.step()

        # Evaluate EMA model (primary) & gate STRICTLY on composite event F1/R-val score!
        eval_target = ema.ema if ep >= 2 else model
        gm, dm, score, _ = _eval_pair(eval_target, use_q=False)
        dt = time.time() - t0

        improved = score >= best_score
        if improved:
            best_score = score
            best_state = {k: v.detach().cpu().clone() for k, v in eval_target.state_dict().items()}
            atomic_torch_save(_to_weights_only_safe(best_state), out_dir / "best.pt")

        rec = {
            "stage": "p2_soft_f1" if in_p2 else "stage1_bf16",
            "epoch": ep,
            "lr": round(float(optimizer.param_groups[0]["lr"]), 6),
            "train_loss": round(tr_loss, 4),
            "gate_score": score,
            "val_gold": gm,
            "val_dialect": dm,
            "sec": round(dt, 1),
        }
        history.append(rec)
        atomic_torch_save(
            {
                "epoch": ep,
                "model": {k: v.detach().cpu() for k, v in model.state_dict().items()},
                "ema": {k: v.detach().cpu() for k, v in ema.ema.state_dict().items()},
                "optimizer": optimizer.state_dict(),
                "scheduler": scheduler.state_dict(),
                "best_score": best_score,
                "best_state": best_state,
                "history": history,
            },
            out_dir / "last.pt",
        )
        d_f1 = dm["phone_f1_20ms"] if dm else 0.0
        print(
            f"[{'P2' if in_p2 else 'S1'} ep {ep:02d}/{args.epochs + args.soft_f1_epochs}] "
            f"tr={tr_loss:.4f} score={score:.2f} gold(p20={gm['phone_f1_20ms']:.1f}% R={gm['phone_r_val']:.1f}% "
            f"OS={gm['phone_os_pct']:+.1f}% s20={gm['syl_f1_20ms']:.1f}% MAE={gm['phone_mae_ms']:.1f}ms) "
            f"dial(p20={d_f1:.1f}%) [{dt:.1f}s]{' *BEST*' if improved else ''}",
            flush=True,
        )

    # Restore best Stage 1/P2 checkpoint -> Fold BN -> Multi-Stage Quantized Adaptation (2A, 2B, 2C)
    model.load_state_dict(best_state)
    qat_model = model.fold_bn_for_export().to(device)
    criterion.w_soft_f1 = 0.0

    gm_q0, dm_q0, best_q_score, _ = _eval_pair(qat_model, use_q=True)
    best_q_state = {k: v.detach().cpu().clone() for k, v in qat_model.state_dict().items()}
    print(
        f"[PTQ init] score={best_q_score:.2f} gold_p20={gm_q0['phone_f1_20ms']:.1f}% "
        f"parity={gm_q0.get('quant_numpy_max_diff', 0.0):.2e}",
        flush=True,
    )

    # Stage 2A: Selective shallow freeze + STE QAT (BF16 activations, FP32 STE scales!)
    if args.qat_epochs > 0:
        if args.freeze_shallow:
            tr_p, tot_p = freeze_seg_v3_shallow(qat_model, num_hires_freeze=3)
            print(f"[QAT-2A] Shallow freeze enabled: trainable={tr_p:,}/{tot_p:,}", flush=True)
        else:
            for p in qat_model.parameters():
                p.requires_grad = True
        qat_model.enable_qat(True)
        qat_params = [p for p in qat_model.parameters() if p.requires_grad]
        qat_opt = torch.optim.AdamW(qat_params, lr=args.qat_lr, weight_decay=1e-4)
        qat_sched = torch.optim.lr_scheduler.CosineAnnealingLR(qat_opt, T_max=max(1, args.qat_epochs), eta_min=1e-5)

        for ep in range(1, args.qat_epochs + 1):
            t0 = time.time()
            tr_loss = _run_train_epoch(qat_model, qat_opt, qat_params, ep_seed=1000 + ep)
            qat_sched.step()
            gm, dm, score, _ = _eval_pair(qat_model, use_q=True)
            accepted = score >= best_q_score
            if accepted:
                best_q_score = score
                best_q_state = {k: v.detach().cpu().clone() for k, v in qat_model.state_dict().items()}
            history.append(
                {
                    "stage": "qat_2a",
                    "epoch": ep,
                    "train_loss": round(tr_loss, 4),
                    "gate_score": score,
                    "accepted": accepted,
                    "val_gold": gm,
                    "val_dialect": dm,
                    "sec": round(time.time() - t0, 1),
                }
            )
            print(f"[QAT-2A ep {ep:02d}/{args.qat_epochs}] tr={tr_loss:.4f} q_score={score:.2f} accepted={accepted}", flush=True)

        qat_model.load_state_dict(best_q_state)

    # Stage 2B: Lock INT8 grid -> refine f32 log-scales, biases, RMSNorm.gamma & FP16 heads
    if args.stage_b_epochs > 0:
        qat_model.enable_qat(False)
        for p in qat_model.parameters():
            p.requires_grad = True
        refiner = SegV3StageBScaleBiasRefiner(qat_model).to(device)
        sb_params = list(refiner.log_scales.parameters()) + list(refiner.biases.parameters()) + [
            p for p in refiner.base.parameters() if p.requires_grad
        ]
        sb_opt = torch.optim.AdamW(sb_params, lr=args.qat_lr * 0.35, weight_decay=0.0)
        sb_sched = torch.optim.lr_scheduler.CosineAnnealingLR(sb_opt, T_max=max(1, args.stage_b_epochs), eta_min=5e-6)

        for ep in range(1, args.stage_b_epochs + 1):
            t0 = time.time()
            tr_loss = _run_train_epoch(
                refiner.base, sb_opt, sb_params, ep_seed=2000 + ep, stage_b_refiner=refiner
            )
            sb_sched.step()
            cand = qat_model.fold_bn_for_export().to(device)
            refiner.write_back(cand)
            gm, dm, score, _ = _eval_pair(cand, use_q=True)
            accepted = score >= best_q_score
            if accepted:
                best_q_score = score
                best_q_state = {k: v.detach().cpu().clone() for k, v in cand.state_dict().items()}
            history.append(
                {
                    "stage": "qat_2b",
                    "epoch": ep,
                    "train_loss": round(tr_loss, 4),
                    "gate_score": score,
                    "accepted": accepted,
                    "val_gold": gm,
                    "val_dialect": dm,
                    "sec": round(time.time() - t0, 1),
                }
            )
            print(f"[QAT-2B ep {ep:02d}/{args.stage_b_epochs}] tr={tr_loss:.4f} q_score={score:.2f} accepted={accepted}", flush=True)

        qat_model.load_state_dict(best_q_state)

    # Stage 2C: Frozen-trunk output head calibration
    if args.stage_c_epochs > 0:
        tr_c, tot_c = freeze_seg_v3_trunk_for_head_cal(qat_model)
        qat_model.enable_qat(True)
        head_params = [p for p in qat_model.parameters() if p.requires_grad]
        sc_opt = torch.optim.AdamW(head_params, lr=args.qat_lr * 0.25, weight_decay=1e-5)
        sc_sched = torch.optim.lr_scheduler.CosineAnnealingLR(sc_opt, T_max=max(1, args.stage_c_epochs), eta_min=5e-6)
        print(f"[QAT-2C] Frozen-trunk head calibration: trainable={tr_c:,}/{tot_c:,}", flush=True)

        for ep in range(1, args.stage_c_epochs + 1):
            t0 = time.time()
            tr_loss = _run_train_epoch(qat_model, sc_opt, head_params, ep_seed=3000 + ep)
            sc_sched.step()
            gm, dm, score, _ = _eval_pair(qat_model, use_q=True)
            accepted = score >= best_q_score
            if accepted:
                best_q_score = score
                best_q_state = {k: v.detach().cpu().clone() for k, v in qat_model.state_dict().items()}
            history.append(
                {
                    "stage": "qat_2c",
                    "epoch": ep,
                    "train_loss": round(tr_loss, 4),
                    "gate_score": score,
                    "accepted": accepted,
                    "val_gold": gm,
                    "val_dialect": dm,
                    "sec": round(time.time() - t0, 1),
                }
            )
            print(f"[QAT-2C ep {ep:02d}/{args.stage_c_epochs}] tr={tr_loss:.4f} q_score={score:.2f} accepted={accepted}", flush=True)

    # Restore best quantized state -> True-Quantized Temperature & Bias Calibration
    qat_model.load_state_dict(best_q_state)
    qat_model.enable_qat(False)
    qat_model.eval()
    gm_pre, dm_pre, pre_score, cal_pack = _eval_pair(qat_model, use_q=True, ret_cal=True)

    applied_temps = [1.0] * SEG_V3_OUT_DIM
    applied_deltas = [0.0] * SEG_V3_OUT_DIM
    if cal_pack is not None:
        cand_t, cand_d = fit_head_calibration_v3(cal_pack)
        cal_model = qat_model.fold_bn_for_export().to(device)
        cal_model.apply_head_calibration(cand_t, cand_d)
        gm_post, dm_post, post_score, _ = _eval_pair(cal_model, use_q=True)
        if post_score >= pre_score - 0.15:
            qat_model.load_state_dict(cal_model.state_dict())
            best_q_state = {k: v.detach().cpu().clone() for k, v in qat_model.state_dict().items()}
            best_q_score = post_score
            applied_temps, applied_deltas = cand_t, cand_d
            print(f"[Calib] ACCEPTED temp/bias fold: score {pre_score:.2f} -> {post_score:.2f}", flush=True)
        else:
            print(f"[Calib] SKIPPED temp/bias fold (score {pre_score:.2f} -> {post_score:.2f})", flush=True)

    # Final Export: Valid CLE + MSE-optimal INT8 + FP16 stem/heads -> `.tgnn v3`
    qat_model.cpu().eval()
    tgnn_bytes = pack_seg_v3_tgnn_bytes(qat_model, model_tag=args.model_tag, apply_cle=True, mse_clip=True)
    assert len(tgnn_bytes) <= SEG_V3_MAX_BYTES, f"Exported .tgnn v3 exceeds 4.9 MB cap: {len(tgnn_bytes)}"

    tgnn_path = Path(args.out_tgnn) if args.out_tgnn else (out_dir / "tgrid-seg-3.0.tgnn")
    tgnn_path.parent.mkdir(parents=True, exist_ok=True)
    tgnn_path.write_bytes(tgnn_bytes)
    if args.out_tgnn and tgnn_path.resolve() != (out_dir / "tgrid-seg-3.0.tgnn").resolve():
        (out_dir / "tgrid-seg-3.0.tgnn").write_bytes(tgnn_bytes)

    atomic_torch_save(
        _to_weights_only_safe(
            {
                "state_dict": best_q_state,
                "best_fp_score": float(best_score),
                "best_quant_score": float(best_q_score),
                "applied_temps": applied_temps,
                "applied_deltas": applied_deltas,
            }
        ),
        out_dir / "tgrid-seg-3.0.pt",
    )
    n_gold, gold_info = generate_seg_v3_parity_golden(
        qat_model, out_dir / "nn_parity_seg_v3_golden.bin", apply_cle=True, mse_clip=True
    )

    summary = _to_weights_only_safe(
        {
            "tgnn_bytes": len(tgnn_bytes),
            "tgnn_mb": round(len(tgnn_bytes) / 1e6, 3),
            "tgnn_kib": round(len(tgnn_bytes) / 1024.0, 2),
            "best_fp_score": round(float(best_score), 3),
            "best_quant_score": round(float(best_q_score), 3),
            "applied_temps": applied_temps,
            "applied_deltas": applied_deltas,
            "golden_bytes": int(n_gold),
            "golden_info": gold_info,
            "total_train_sec": round(time.time() - t_total, 1),
            "history": history,
        }
    )
    (out_dir / "train_log_seg_v3.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(
        f"[train_seg_v3] EXPORTED {tgnn_path} ({len(tgnn_bytes):,} B = {len(tgnn_bytes)/1e6:.3f} MB) | "
        f"best_fp_score={best_score:.2f}, best_quant_score={best_q_score:.2f} | total={summary['total_train_sec']}s",
        flush=True,
    )
    return summary


def main() -> None:
    args = build_arg_parser().parse_args()
    run_train_seg_v3(args)


if __name__ == "__main__":
    main()
