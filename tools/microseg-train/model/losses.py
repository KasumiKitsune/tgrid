"""
Multi-task losses for TGrid-AcouSeg 1.0:
  - Manner WCE (8 classes, 1.5x weight on STOP_CL/BURST_ASP/NASAL/LIQUID_GLIDE, label smoothing 0.03)
  - Continuous Focal BCE for 5ms phone boundaries (2.5x) & 10ms syllable boundaries (2.0x)
  - BCE for calibrated VAD speech activity (1.0x)
  - Supports per-sample / per-task masks so corpora lacking syllable or phone tiers never emit false penalties.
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


class MicroSegLoss(nn.Module):
    def __init__(self):
        super().__init__()
        # [SIL, STOP_CL, BURST_ASP, FRIC_VL, OBS_VD, NASAL, LIQUID_GLIDE, VOWEL]
        self.register_buffer(
            "manner_weights",
            torch.tensor([1.0, 1.5, 1.5, 1.2, 1.2, 1.5, 1.5, 1.0], dtype=torch.float32),
        )

    @staticmethod
    def continuous_focal_bce(
        logits: torch.Tensor,
        targets: torch.Tensor,
        mask: torch.Tensor,
        gamma: float = 2.0,
        peak_weight: float = 4.0,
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
        # Boost positive peak regions smoothly
        pos_w = 1.0 + (peak_weight - 1.0) * safe_targets
        loss_term = focal * pos_w * bce
        weighted_term = torch.where(valid, loss_term * mask_f, torch.zeros_like(loss_term))
        denom = mask_f.clamp(min=0.0).float().sum().clamp(min=1.0)
        return weighted_term.float().sum() / denom

    def forward(
        self,
        logits: torch.Tensor,
        manner_tgt: torch.Tensor,
        manner_mask: torch.Tensor,
        pbnd_tgt: torch.Tensor,
        pbnd_mask: torch.Tensor,
        sbnd_tgt: torch.Tensor,
        sbnd_mask: torch.Tensor,
        vad_tgt: torch.Tensor,
        vad_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, dict[str, float]]:
        """
        logits:      [B, T, 12]
        manner_tgt:  [B, T] long in 0..7
        manner_mask: [B, T] float 0/1
        pbnd_tgt:    [B, T, 2] float in [0, 1]
        pbnd_mask:   [B, T, 2] float 0/1
        sbnd_tgt:    [B, T] float in [0, 1]
        sbnd_mask:   [B, T] float 0/1
        vad_tgt:     [B, T] float in [0, 1]
        vad_mask:    [B, T] float 0/1
        """
        # 1. Manner weighted CE with label smoothing 0.03
        m_logits = _fp32_safe(logits[:, :, 0:8]).reshape(-1, 8)
        m_msk = manner_mask.float().reshape(-1)
        m_valid = m_msk > 0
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
        ce_masked = torch.where(m_valid, ce_raw * m_msk, torch.zeros_like(ce_raw))
        loss_manner = ce_masked.float().sum() / m_msk.clamp(min=0.0).float().sum().clamp(min=1.0)

        # 2. 5ms sub-frame phone boundary Continuous Focal BCE
        loss_pbnd = self.continuous_focal_bce(logits[:, :, 8:10], pbnd_tgt, pbnd_mask, gamma=2.0, peak_weight=4.0)

        # 3. 10ms syllable boundary Continuous Focal BCE
        loss_sbnd = self.continuous_focal_bce(logits[:, :, 10], sbnd_tgt, sbnd_mask, gamma=2.0, peak_weight=4.0)

        # 4. VAD BCE
        v_logits = _fp32_safe(logits[:, :, 11])
        v_tgt = vad_tgt.float()
        v_msk = vad_mask.float()
        v_valid = v_msk > 0
        safe_v_logits = torch.where(v_valid, v_logits, torch.zeros_like(v_logits))
        safe_v_tgt = torch.where(v_valid, v_tgt, torch.zeros_like(v_tgt))
        vad_bce = F.binary_cross_entropy_with_logits(safe_v_logits, safe_v_tgt, reduction="none")
        vad_masked = torch.where(v_valid, vad_bce * v_msk, torch.zeros_like(vad_bce))
        loss_vad = vad_masked.float().sum() / v_msk.clamp(min=0.0).float().sum().clamp(min=1.0)

        total = 1.0 * loss_manner + 2.5 * loss_pbnd + 2.0 * loss_sbnd + 1.0 * loss_vad
        metrics = {
            "loss": float(total.detach().item()),
            "manner": float(loss_manner.detach().item()),
            "pbnd": float(loss_pbnd.detach().item()),
            "sbnd": float(loss_sbnd.detach().item()),
            "vad": float(loss_vad.detach().item()),
        }
        return total, metrics
