"""
Zero-OOM memmap GPU trainer + per-channel INT8 QAT + `.tgnn v2` exporter for `TGrid-Seg 2.0` (~714 KiB):
  - Reads flat uncompressed `.npy` memmap shards produced by `prepare_seg_v2_data.py`
  - Samples balanced 4.0-second windows (T = 400 frames) with mild GPU-side SpecAugment
    (1-2 narrow Mel frequency bands out of ch[0..32] + tiny feature jitter)
  - Trains with `SegV2Loss`:
      2.5x Phone-5ms Continuous Focal BCE + 2.0x Syl-10ms Continuous Focal BCE
      + 1.0x 8-class Manner WCE + 1.0x 5-dim Continuous Articulatory Attribute BCE
      + 0.5x Boundary Local Contrastive Loss on 144-dim fused trunk
  - Stage 1: FP32 AMP training (CosineAnnealingLR, AdamW, gradient clipping)
  - Stage 2: Fold BN -> Per-channel INT8 QAT fine-tuning (10 epochs)
  - Exports:
      - `tgrid-seg-2.0.tgnn` (~714 KiB, strictly <= 800 KiB)
      - `tgrid-seg-2.0.pt` (PyTorch checkpoint)
      - `nn_parity_seg_v2_golden.bin` (Rust vs Python parity fixture)
      - `train_log_seg_v2.json`
"""
from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, Dataset

from export_seg_v2_tgnn import (
    generate_seg_v2_parity_golden,
    pack_seg_v2_tgnn_bytes,
)
from model.features_ref_v2 import FEATURE_DIM_V2
from model.losses_seg_v2 import SegV2Loss
from model.seg_net_v2 import SegNetV2


class MemmapSegWindowDataset(Dataset):
    """Zero-copy memmap window sampler over variable-length utterances (4.0 s = 400 frames)."""

    def __init__(
        self,
        data_dir: Path,
        prefix: str,
        win_frames: int = 400,
        samples_per_epoch: int = 18000,
        is_train: bool = True,
        seed: int = 2026,
    ):
        self.data_dir = data_dir
        self.prefix = prefix
        self.win_frames = win_frames
        self.is_train = is_train
        self.rng = np.random.default_rng(seed)

        self.feats = np.load(data_dir / f"{prefix}_feats.npy", mmap_mode="r")
        self.pbnd = np.load(data_dir / f"{prefix}_pbnd.npy", mmap_mode="r")
        self.sbnd = np.load(data_dir / f"{prefix}_sbnd.npy", mmap_mode="r")
        self.manner = np.load(data_dir / f"{prefix}_manner.npy", mmap_mode="r")
        self.attr = np.load(data_dir / f"{prefix}_attr.npy", mmap_mode="r")
        self.masks = np.load(data_dir / f"{prefix}_masks.npy", mmap_mode="r")
        self.spans = np.load(data_dir / f"{prefix}_spans.npy")  # [U, 2]

        self.num_utts = int(len(self.spans))
        self.samples_per_epoch = samples_per_epoch if is_train else self.num_utts

    def __len__(self) -> int:
        return self.samples_per_epoch

    def __getitem__(self, idx: int):
        u = int(self.rng.integers(0, self.num_utts)) if self.is_train else (idx % self.num_utts)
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
            off = int(self.rng.integers(0, u_len - W + 1)) if self.is_train else (u_len - W) // 2
            a0, a1 = s0 + off, s0 + off + W
            x[:] = self.feats[a0:a1]
            p[:] = self.pbnd[a0:a1]
            s[:] = self.sbnd[a0:a1]
            m[:] = self.manner[a0:a1]
            a[:] = self.attr[a0:a1]
            msk[:] = self.masks[a0:a1]
        else:
            # Random offset placement (or concatenation with a second utterance on train!)
            x[:u_len] = self.feats[s0:s1]
            p[:u_len] = self.pbnd[s0:s1]
            s[:u_len] = self.sbnd[s0:s1]
            m[:u_len] = self.manner[s0:s1]
            a[:u_len] = self.attr[s0:s1]
            msk[:u_len] = self.masks[s0:s1]

            if self.is_train and W - u_len >= 60:
                # Pack a second utterance after a 15-frame zero gap to maximize GPU utilization & onset diversity!
                u2 = int(self.rng.integers(0, self.num_utts))
                t0, t1 = int(self.spans[u2, 0]), int(self.spans[u2, 1])
                gap = int(self.rng.integers(10, 26))
                pos = u_len + gap
                rem = W - pos
                if rem >= 30:
                    take = min(rem, t1 - t0)
                    x[pos : pos + take] = self.feats[t0 : t0 + take]
                    p[pos : pos + take] = self.pbnd[t0 : t0 + take]
                    s[pos : pos + take] = self.sbnd[t0 : t0 + take]
                    m[pos : pos + take] = self.manner[t0 : t0 + take]
                    a[pos : pos + take] = self.attr[t0 : t0 + take]
                    msk[pos : pos + take] = self.masks[t0 : t0 + take]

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
    plus subtle Gaussian feature jitter (sigma=0.025). Preserves 5 ms temporal precision!
    """
    if not torch.is_grad_enabled():
        return x
    B, T, D = x.shape
    x = x.clone()
    # Narrow frequency band masking on 50% of batch items
    for b in range(B):
        if torch.rand(1).item() < 0.55:
            n_masks = 1 if torch.rand(1).item() < 0.65 else 2
            for _ in range(n_masks):
                w = int(torch.randint(2, 5, (1,)).item())
                f0 = int(torch.randint(0, 32 - w + 1, (1,)).item())
                x[b, :, f0 : f0 + w] = 0.0
    # Tiny Gaussian jitter on 35% of batches
    if torch.rand(1).item() < 0.35:
        x = x + torch.randn_like(x) * 0.02
    return x


@torch.no_grad()
def evaluate_epoch(
    model: SegNetV2,
    loader: DataLoader,
    criterion: SegV2Loss,
    device: torch.device,
) -> Dict[str, float]:
    model.eval()
    sums: Dict[str, float] = {}
    n_batches = 0
    # Boundary peak F1 @ ±10ms proxy & manner accuracy
    manner_ok = 0.0
    manner_tot = 0.0
    pbnd_tp = pbnd_fp = pbnd_fn = 0.0
    sbnd_tp = sbnd_fp = sbnd_fn = 0.0
    attr_mae_sum = 0.0
    attr_cnt = 0.0

    for x, p, s, m, a, msk in loader:
        x = x.to(device, non_blocking=True)
        p = p.to(device, non_blocking=True)
        s = s.to(device, non_blocking=True)
        m = m.to(device, non_blocking=True)
        a = a.to(device, non_blocking=True)
        msk = msk.to(device, non_blocking=True)

        logits, trunk = model(x, return_trunk=True)
        _, metrics = criterion(logits, trunk, p, s, m, a, msk)
        for k, v in metrics.items():
            sums[k] = sums.get(k, 0.0) + v
        n_batches += 1

        # Manner accuracy
        m_pred = logits[:, :, 3:11].argmax(dim=-1)
        m_valid = msk[:, :, 2] > 0.5
        manner_ok += float(((m_pred == m) & m_valid).sum().item())
        manner_tot += float(m_valid.sum().item())

        # Attr MAE
        a_pred = torch.sigmoid(logits[:, :, 11:16])
        a_valid = msk[:, :, 3:4] > 0.5
        attr_mae_sum += float(((a_pred - a).abs() * a_valid).sum().item())
        attr_cnt += float(a_valid.sum().item()) * 5.0

        # Framewise boundary F1 proxy (threshold 0.35 vs target >= 0.50)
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

    out = {k: round(v / max(n_batches, 1), 4) for k, v in sums.items()}
    out["manner_acc"] = round(100.0 * manner_ok / max(manner_tot, 1.0), 2)
    out["attr_mae"] = round(attr_mae_sum / max(attr_cnt, 1.0), 4)
    p_f1 = 2.0 * pbnd_tp / max(2.0 * pbnd_tp + pbnd_fp + pbnd_fn, 1.0)
    s_f1 = 2.0 * sbnd_tp / max(2.0 * sbnd_tp + sbnd_fp + sbnd_fn, 1.0)
    out["pbnd_f1"] = round(100.0 * p_f1, 2)
    out["sbnd_f1"] = round(100.0 * s_f1, 2)
    return out


def main():
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", type=str, default="/content/seg2_data")
    ap.add_argument("--out-dir", type=str, default="/content/seg2_artifacts")
    ap.add_argument("--epochs", type=int, default=42)
    ap.add_argument("--qat-epochs", type=int, default=10)
    ap.add_argument("--batch-size", type=int, default=32)
    ap.add_argument("--samples-per-epoch", type=int, default=16000)
    ap.add_argument("--lr", type=float, default=1.6e-3)
    ap.add_argument("--qat-lr", type=float, default=2.2e-4)
    ap.add_argument("--win-frames", type=int, default=400)
    ap.add_argument("--num-workers", type=int, default=2)
    args = ap.parse_args()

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
        data_dir, "train", win_frames=args.win_frames, samples_per_epoch=args.samples_per_epoch, is_train=True, seed=2026
    )
    val_ds = MemmapSegWindowDataset(
        data_dir, "val", win_frames=args.win_frames, samples_per_epoch=0, is_train=False, seed=2027
    )
    print(
        f"[train_seg_v2] Train views={train_ds.num_utts} ({args.samples_per_epoch} wins/ep), "
        f"Val views={val_ds.num_utts}",
        flush=True,
    )

    train_loader = DataLoader(
        train_ds, batch_size=args.batch_size, shuffle=False, num_workers=args.num_workers, pin_memory=True, drop_last=True
    )
    val_loader = DataLoader(
        val_ds, batch_size=args.batch_size, shuffle=False, num_workers=args.num_workers, pin_memory=True
    )

    model = SegNetV2(dropout=0.10).to(device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"[train_seg_v2] SegNetV2 params={n_params:,}", flush=True)

    criterion = SegV2Loss().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs, eta_min=5e-5)
    scaler = torch.amp.GradScaler("cuda", enabled=(device.type == "cuda"))

    best_val_loss = float("inf")
    best_state = None
    history: List[dict] = []
    t_total = time.time()

    # Stage 1: FP32 AMP training
    for ep in range(1, args.epochs + 1):
        t0 = time.time()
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
            with torch.amp.autocast("cuda", enabled=(device.type == "cuda")):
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
        val_m = evaluate_epoch(model, val_loader, criterion, device)
        dt = time.time() - t0
        rec = {
            "stage": "fp32",
            "epoch": ep,
            "lr": round(optimizer.param_groups[0]["lr"], 6),
            "train_loss": round(tr_loss / max(n_b, 1), 4),
            "val": val_m,
            "sec": round(dt, 1),
        }
        history.append(rec)
        if val_m["loss"] < best_val_loss:
            best_val_loss = val_m["loss"]
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            torch.save(best_state, out_dir / "tgrid-seg-2.0-fp32-best.pt")
        print(
            f"[FP32 ep {ep:02d}/{args.epochs}] tr={rec['train_loss']:.4f} "
            f"val={val_m['loss']:.4f} (pbnd={val_m['pbnd']:.4f} sbnd={val_m['sbnd']:.4f} "
            f"man={val_m['manner_acc']:.1f}% pF1={val_m['pbnd_f1']:.1f}% sF1={val_m['sbnd_f1']:.1f}% "
            f"attrMAE={val_m['attr_mae']:.3f} ctr={val_m['contrast']:.4f}) [{dt:.1f}s]",
            flush=True,
        )

    # Restore best FP32 weights -> Fold BN -> Per-channel INT8 QAT
    if best_state is not None:
        model.load_state_dict(best_state)
    qat_model = model.fold_bn_copy().to(device)
    qat_model.enable_qat(True)
    qat_opt = torch.optim.AdamW(qat_model.parameters(), lr=args.qat_lr, weight_decay=1e-4)
    qat_sched = torch.optim.lr_scheduler.CosineAnnealingLR(qat_opt, T_max=max(args.qat_epochs, 1), eta_min=1e-5)

    best_qat_loss = float("inf")
    best_qat_state = {k: v.detach().cpu().clone() for k, v in qat_model.state_dict().items()}

    for ep in range(1, args.qat_epochs + 1):
        t0 = time.time()
        qat_model.train()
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
            logits, trunk = qat_model(x, return_trunk=True)
            loss, _ = criterion(logits, trunk, p, s, m, a, msk)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(qat_model.parameters(), 1.5)
            qat_opt.step()
            tr_loss += float(loss.detach().item())
            n_b += 1

        qat_sched.step()
        val_m = evaluate_epoch(qat_model, val_loader, criterion, device)
        dt = time.time() - t0
        rec = {
            "stage": "qat",
            "epoch": ep,
            "lr": round(qat_opt.param_groups[0]["lr"], 6),
            "train_loss": round(tr_loss / max(n_b, 1), 4),
            "val": val_m,
            "sec": round(dt, 1),
        }
        history.append(rec)
        if val_m["loss"] < best_qat_loss:
            best_qat_loss = val_m["loss"]
            best_qat_state = {k: v.detach().cpu().clone() for k, v in qat_model.state_dict().items()}
        print(
            f"[QAT  ep {ep:02d}/{args.qat_epochs}] tr={rec['train_loss']:.4f} "
            f"val={val_m['loss']:.4f} (man={val_m['manner_acc']:.1f}% pF1={val_m['pbnd_f1']:.1f}% "
            f"sF1={val_m['sbnd_f1']:.1f}% attrMAE={val_m['attr_mae']:.3f}) [{dt:.1f}s]",
            flush=True,
        )

    # Export final quantized `.tgnn v2` + `.pt` + parity golden fixture
    qat_model.load_state_dict(best_qat_state)
    qat_model.cpu().eval()
    qat_model.enable_qat(False)

    tgnn_bytes = pack_seg_v2_tgnn_bytes(qat_model, model_tag="tgrid-seg-2.0")
    tgnn_path = out_dir / "tgrid-seg-2.0.tgnn"
    tgnn_path.write_bytes(tgnn_bytes)
    torch.save(best_qat_state, out_dir / "tgrid-seg-2.0.pt")
    n_gold, gold_info = generate_seg_v2_parity_golden(qat_model, out_dir / "nn_parity_seg_v2_golden.bin")

    summary = {
        "tgnn_bytes": len(tgnn_bytes),
        "tgnn_kib": round(len(tgnn_bytes) / 1024.0, 2),
        "best_fp32_val_loss": round(best_val_loss, 4),
        "best_qat_val_loss": round(best_qat_loss, 4),
        "golden_bytes": n_gold,
        "golden_info": gold_info,
        "total_train_sec": round(time.time() - t_total, 1),
        "history": history,
    }
    (out_dir / "train_log_seg_v2.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(
        f"[train_seg_v2] EXPORTED {tgnn_path} ({len(tgnn_bytes)} B = {len(tgnn_bytes)/1024:.2f} KiB) "
        f"| best_fp32={best_val_loss:.4f}, best_qat={best_qat_loss:.4f} | total={summary['total_train_sec']}s",
        flush=True,
    )


if __name__ == "__main__":
    main()
