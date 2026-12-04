"""
Multi-task loss for `TGrid-Seg 2.0`:
  1. 5 ms phone boundary Continuous Focal BCE (2.5x)
  2. 10 ms syllable boundary Continuous Focal BCE (2.0x)
  3. 8-class Acoustic Manner WCE with label smoothing 0.03 (1.0x)
  4. 5-dim continuous cross-lingual Articulatory Attribute BCE (1.0x)
     [voicing, frication, occlusion, nasality, sonority]
  5. Boundary Local Contrastive Loss on 144-dim fused trunk embeddings (0.5x):
     - Pushes apart hidden embeddings across phone boundaries (±15..20 ms)
     - Pulls together adjacent hidden embeddings inside steady-state phonemes
"""
from __future__ import annotations

import torch
import torch.nn as nn
import torch.nn.functional as F


class _Fp16SafeFloatCast(torch.autograd.Function):
    """Cast tensor to float32 in forward; prevent finite float32 gradients from overflowing float16 max (65504) on downcast."""

    @staticmethod
    def forward(ctx, x: torch.Tensor) -> torch.Tensor:
        ctx.orig_dtype = x.dtype
        return x.float()

    @staticmethod
    def backward(ctx, grad_output: torch.Tensor) -> torch.Tensor:
        if ctx.orig_dtype == torch.float16:
            fmax = torch.finfo(torch.float16).max
            grad_safe = torch.where(
                torch.isfinite(grad_output),
                grad_output.clamp(-fmax, fmax),
                grad_output,
            )
            return grad_safe.to(ctx.orig_dtype)
        return grad_output.to(ctx.orig_dtype)


def _fp32_safe(x: torch.Tensor) -> torch.Tensor:
    if x.dtype == torch.float32:
        return x
    if x.dtype == torch.float16 and x.requires_grad:
        return _Fp16SafeFloatCast.apply(x)
    return x.float()


class SegV2Loss(nn.Module):
    def __init__(self):
        super().__init__()
        # [SIL, STOP_CL, BURST_ASP, FRIC_VL, OBS_VD, NASAL, LIQUID_GLIDE, VOWEL]
        self.register_buffer(
            "manner_weights",
            torch.tensor([1.0, 1.5, 1.5, 1.2, 1.35, 1.5, 1.5, 1.0], dtype=torch.float32),
        )

    @staticmethod
    def continuous_focal_bce(
        logits: torch.Tensor,
        targets: torch.Tensor,
        mask: torch.Tensor,
        gamma: float = 2.0,
        peak_weight: float = 4.5,
    ) -> torch.Tensor:
        logits_f = _fp32_safe(logits)
        targets_f = targets.float()
        mask_f = mask.float()
        valid = mask_f > 0

        safe_logits = torch.where(valid, logits_f, torch.zeros_like(logits_f))
        safe_targets = torch.where(valid, targets_f, torch.zeros_like(targets_f))

        probs = torch.sigmoid(safe_logits)
        bce = F.binary_cross_entropy_with_logits(safe_logits, safe_targets, reduction="none")
        focal = (safe_targets - probs).abs().pow(gamma)
        pos_w = 1.0 + (peak_weight - 1.0) * safe_targets
        loss_term = focal * pos_w * bce
        weighted_term = torch.where(valid, loss_term * mask_f, torch.zeros_like(loss_term))
        denom = mask_f.clamp(min=0.0).float().sum().clamp(min=1.0)
        return weighted_term.float().sum() / denom

    @staticmethod
    def boundary_local_contrastive(
        trunk_emb: torch.Tensor,
        pbnd_tgt: torch.Tensor,
        pbnd_mask: torch.Tensor,
        manner_tgt: torch.Tensor,
        manner_mask: torch.Tensor,
        margin: float = 0.20,
    ) -> torch.Tensor:
        """
        trunk_emb:  [B, T, D]
        pbnd_tgt:   [B, T, 2]
        pbnd_mask:  [B, T] (or [B, T, 2])
        manner_tgt: [B, T]
        manner_mask:[B, T]
        """
        trunk_f32 = _fp32_safe(trunk_emb)
        pbnd_mask_2d = pbnd_mask.float().amin(dim=-1) if pbnd_mask.ndim == 3 else pbnd_mask.float()
        manner_mask_f = manner_mask.float()
        pm_valid = pbnd_mask_2d > 0

        safe_trunk = torch.where(pm_valid.unsqueeze(-1), trunk_f32, torch.zeros_like(trunk_f32))
        if safe_trunk.size(1) < 6:
            return safe_trunk.new_zeros(()) + (safe_trunk.sum() * 0.0 if safe_trunk.requires_grad else 0.0)

        norms = safe_trunk.detach().norm(p=2, dim=-1)
        non_zero = (norms > 1e-3).float()
        z = F.normalize(safe_trunk, p=2, dim=-1, eps=1e-3)  # [B, T, D]

        # 1. Across-boundary push (±15 ms: mean(t-2, t-1) vs mean(t+1, t+2))
        left_mean = 0.5 * (z[:, :-4, :] + z[:, 1:-3, :])
        right_mean = 0.5 * (z[:, 3:-1, :] + z[:, 4:, :])
        z_left = F.normalize(left_mean, p=2, dim=-1, eps=1e-3)
        z_right = F.normalize(right_mean, p=2, dim=-1, eps=1e-3)
        cos_cross = (z_left * z_right).sum(dim=-1).clamp(-1.0, 1.0)  # [B, T-4]

        # Full 5-frame window [t-2, t-1, t, t+1, t+2] must be valid (no splice gaps)
        # and all frames participating in left/right means must be non-zero
        win5_valid = (
            pm_valid[:, :-4]
            & pm_valid[:, 1:-3]
            & pm_valid[:, 2:-2]
            & pm_valid[:, 3:-1]
            & pm_valid[:, 4:]
        )
        sides_non_zero = (
            (non_zero[:, :-4] > 0)
            & (non_zero[:, 1:-3] > 0)
            & (non_zero[:, 3:-1] > 0)
            & (non_zero[:, 4:] > 0)
            & (left_mean.detach().norm(p=2, dim=-1) > 1e-3)
            & (right_mean.detach().norm(p=2, dim=-1) > 1e-3)
        )
        safe_pbnd_tgt = torch.where(
            pm_valid.unsqueeze(-1),
            pbnd_tgt.float(),
            torch.zeros_like(pbnd_tgt, dtype=torch.float32),
        )
        p_max = safe_pbnd_tgt[:, 2:-2, :].max(dim=-1).values
        bnd_sel = ((p_max >= 0.65) & win5_valid & sides_non_zero).float()
        push_raw = F.relu(cos_cross - margin)
        push_masked = torch.where(bnd_sel > 0, push_raw, torch.zeros_like(push_raw))
        loss_push = push_masked.float().sum() / bnd_sel.float().sum().clamp(min=1.0)

        # 2. Steady-state interior pull (adjacent frames with no nearby boundary & same non-SIL manner)
        cos_adj = (z[:, :-1, :] * z[:, 1:, :]).sum(dim=-1).clamp(-1.0, 1.0)  # [B, T-1]
        p_frame = safe_pbnd_tgt.max(dim=-1).values  # [B, T]
        low_bnd = (p_frame[:, :-1] < 0.05) & (p_frame[:, 1:] < 0.05)
        mm_valid = manner_mask_f > 0
        safe_m_tgt = torch.where(mm_valid, manner_tgt.long(), torch.zeros_like(manner_tgt, dtype=torch.long))
        same_manner = (safe_m_tgt[:, :-1] == safe_m_tgt[:, 1:]) & (safe_m_tgt[:, :-1] != 0)
        valid_pull = (
            low_bnd
            & same_manner
            & pm_valid[:, :-1]
            & pm_valid[:, 1:]
            & mm_valid[:, :-1]
            & mm_valid[:, 1:]
            & (non_zero[:, :-1] > 0)
            & (non_zero[:, 1:] > 0)
        ).float()
        pull_raw = 1.0 - cos_adj
        pull_masked = torch.where(valid_pull > 0, pull_raw, torch.zeros_like(pull_raw))
        loss_pull = pull_masked.float().sum() / valid_pull.float().sum().clamp(min=1.0)

        return 0.60 * loss_push + 0.40 * loss_pull

    def forward(
        self,
        logits: torch.Tensor,
        trunk_emb: torch.Tensor,
        pbnd_tgt: torch.Tensor,
        sbnd_tgt: torch.Tensor,
        manner_tgt: torch.Tensor,
        attr_tgt: torch.Tensor,
        masks: torch.Tensor,
    ) -> tuple[torch.Tensor, dict[str, float]]:
        """
        logits:    [B, T, 16] -> [0:2] phone_5ms, [2] syl_10ms, [3:11] manner, [11:16] attr_5
        trunk_emb: [B, T, 144]
        pbnd_tgt:  [B, T, 2]
        sbnd_tgt:  [B, T]
        manner_tgt:[B, T] long in 0..7
        attr_tgt:  [B, T, 5] float in [0, 1]
        masks:     [B, T, 4] float 0/1 -> [pbnd, sbnd, manner, attr]
        """
        masks_f = masks.float()
        m_p = masks_f[:, :, 0]
        m_s = masks_f[:, :, 1]
        m_m = masks_f[:, :, 2]
        m_a = masks_f[:, :, 3]

        # 1. Phone 5ms boundary Focal BCE (2.5x)
        loss_pbnd = self.continuous_focal_bce(
            logits[:, :, 0:2], pbnd_tgt, m_p.unsqueeze(-1).expand_as(pbnd_tgt), gamma=2.0, peak_weight=4.5
        )

        # 2. Syllable 10ms boundary Focal BCE (2.0x)
        loss_sbnd = self.continuous_focal_bce(
            logits[:, :, 2], sbnd_tgt, m_s, gamma=2.0, peak_weight=4.5
        )

        # 3. 8-class Manner WCE (1.0x)
        m_logits = _fp32_safe(logits[:, :, 3:11]).reshape(-1, 8)
        m_m_flat = m_m.reshape(-1)
        m_valid = m_m_flat > 0
        safe_m_logits = torch.where(m_valid.unsqueeze(-1), m_logits, torch.zeros_like(m_logits))
        m_tgt_raw = manner_tgt.reshape(-1).long()
        safe_m_tgt = torch.where(m_valid, m_tgt_raw, torch.zeros_like(m_tgt_raw)).clamp(0, 7)
        m_weights = self.manner_weights.to(device=safe_m_logits.device, dtype=safe_m_logits.dtype)
        ce_raw = F.cross_entropy(
            safe_m_logits,
            safe_m_tgt,
            weight=m_weights,
            reduction="none",
            label_smoothing=0.03,
        )
        ce_masked = torch.where(m_valid, ce_raw * m_m_flat, torch.zeros_like(ce_raw))
        loss_manner = ce_masked.float().sum() / m_m_flat.clamp(min=0.0).float().sum().clamp(min=1.0)

        # 4. 5-dim Continuous Articulatory Attributes BCE (1.0x)
        a_logits = _fp32_safe(logits[:, :, 11:16])
        a_tgt = attr_tgt.float()
        m_a_exp = m_a.unsqueeze(-1).expand_as(a_tgt)
        a_valid = m_a_exp > 0
        safe_a_logits = torch.where(a_valid, a_logits, torch.zeros_like(a_logits))
        safe_a_tgt = torch.where(a_valid, a_tgt, torch.zeros_like(a_tgt))
        attr_bce = F.binary_cross_entropy_with_logits(safe_a_logits, safe_a_tgt, reduction="none")
        attr_masked = torch.where(a_valid, attr_bce * m_a_exp, torch.zeros_like(attr_bce))
        loss_attr = attr_masked.float().sum() / m_a_exp.clamp(min=0.0).float().sum().clamp(min=1.0)

        # 5. Boundary Local Contrastive Loss (0.5x)
        loss_contrast = self.boundary_local_contrastive(trunk_emb, pbnd_tgt, m_p, manner_tgt, m_m)

        total = (
            2.5 * loss_pbnd
            + 2.0 * loss_sbnd
            + 1.0 * loss_manner
            + 1.0 * loss_attr
            + 0.5 * loss_contrast
        )
        metrics = {
            "loss": float(total.detach().item()),
            "pbnd": float(loss_pbnd.detach().item()),
            "sbnd": float(loss_sbnd.detach().item()),
            "manner": float(loss_manner.detach().item()),
            "attr": float(loss_attr.detach().item()),
            "contrast": float(loss_contrast.detach().item()),
        }
        return total, metrics
