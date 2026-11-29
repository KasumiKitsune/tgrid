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
        probs = torch.sigmoid(logits)
        bce = F.binary_cross_entropy_with_logits(logits, targets, reduction="none")
        focal = (targets - probs).abs().pow(gamma)
        pos_w = 1.0 + (peak_weight - 1.0) * targets
        loss_mat = focal * pos_w * bce * mask
        return loss_mat.sum() / mask.sum().clamp(min=1.0)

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
        pbnd_mask:  [B, T]
        manner_tgt: [B, T]
        manner_mask:[B, T]
        """
        if trunk_emb.size(1) < 6:
            return trunk_emb.new_tensor(0.0)

        z = F.normalize(trunk_emb, p=2, dim=-1, eps=1e-6)  # [B, T, D]

        # 1. Across-boundary push (±15 ms: mean(t-2, t-1) vs mean(t+1, t+2))
        z_left = F.normalize(0.5 * (z[:, :-4, :] + z[:, 1:-3, :]), p=2, dim=-1, eps=1e-6)
        z_right = F.normalize(0.5 * (z[:, 3:-1, :] + z[:, 4:, :]), p=2, dim=-1, eps=1e-6)
        cos_cross = (z_left * z_right).sum(dim=-1)  # [B, T-4]

        p_max = pbnd_tgt[:, 2:-2, :].max(dim=-1).values
        bnd_sel = (p_max >= 0.65).float() * pbnd_mask[:, 2:-2]
        loss_push = (F.relu(cos_cross - margin) * bnd_sel).sum() / bnd_sel.sum().clamp(min=1.0)

        # 2. Steady-state interior pull (adjacent frames with no nearby boundary & same non-SIL manner)
        cos_adj = (z[:, :-1, :] * z[:, 1:, :]).sum(dim=-1)  # [B, T-1]
        p_frame = pbnd_tgt.max(dim=-1).values  # [B, T]
        # No boundary at t or t+1 (and padded neighbors)
        low_bnd = (p_frame[:, :-1] < 0.05) & (p_frame[:, 1:] < 0.05)
        same_manner = (manner_tgt[:, :-1] == manner_tgt[:, 1:]) & (manner_tgt[:, :-1] != 0)
        valid_pull = low_bnd.float() * same_manner.float() * pbnd_mask[:, :-1] * manner_mask[:, :-1]
        loss_pull = ((1.0 - cos_adj) * valid_pull).sum() / valid_pull.sum().clamp(min=1.0)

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
        m_p = masks[:, :, 0]
        m_s = masks[:, :, 1]
        m_m = masks[:, :, 2]
        m_a = masks[:, :, 3]

        # 1. Phone 5ms boundary Focal BCE (2.5x)
        loss_pbnd = self.continuous_focal_bce(
            logits[:, :, 0:2], pbnd_tgt, m_p.unsqueeze(-1).expand_as(pbnd_tgt), gamma=2.0, peak_weight=4.5
        )

        # 2. Syllable 10ms boundary Focal BCE (2.0x)
        loss_sbnd = self.continuous_focal_bce(
            logits[:, :, 2], sbnd_tgt, m_s, gamma=2.0, peak_weight=4.5
        )

        # 3. 8-class Manner WCE (1.0x)
        ce_raw = F.cross_entropy(
            logits[:, :, 3:11].reshape(-1, 8),
            manner_tgt.reshape(-1),
            weight=self.manner_weights,
            reduction="none",
            label_smoothing=0.03,
        )
        m_m_flat = m_m.reshape(-1)
        loss_manner = (ce_raw * m_m_flat).sum() / m_m_flat.sum().clamp(min=1.0)

        # 4. 5-dim Continuous Articulatory Attributes BCE (1.0x)
        attr_bce = F.binary_cross_entropy_with_logits(logits[:, :, 11:16], attr_tgt, reduction="none")
        m_a_exp = m_a.unsqueeze(-1).expand_as(attr_tgt)
        loss_attr = (attr_bce * m_a_exp).sum() / m_a_exp.sum().clamp(min=1.0)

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
