"""
Multi-task + 4-Part SSL Distillation + Differentiable Soft-Peak Collar-F1 Loss for `TGrid-Seg 3.0` (`SegNetV3`).

29-dim Logits Layout (`[B, T, 29]` @ 100 Hz):
  - `[0:2]`   `pbnd_5ms`   (sigmoid)   : 5 ms phone boundary (+2.5ms, +7.5ms)
  - `[2:4]`   `pbnd_dt`    (tanh*2.5ms): continuous sub-frame phone offset in [-1, 1]
  - `[4]`     `pbnd_conf`  (sigmoid)   : boundary confidence / sharpness score
  - `[5:7]`   `burst_5ms`  (sigmoid)   : 5 ms stop release burst boundary (STOP_CL -> BURST_ASP)
  - `[7]`     `sbnd_10ms`  (sigmoid)   : 10 ms syllable boundary (+5.0ms)
  - `[8]`     `sbnd_dt`    (tanh*5.0ms): continuous sub-frame syllable offset in [-1, 1]
  - `[9:17]`  `manner`     (softmax)   : 8 acoustic manner classes
  - `[17:29]` `attr`       (sigmoid)   : 12 cross-lingual articulatory attributes

Masks Layout (`[B, T, 6]` per frozen shard schema #22/#25):
  - `0`: pbnd_mask
  - `1`: burst_mask
  - `2`: sbnd_mask
  - `3`: manner_mask
  - `4`: attr_mask
  - `5`: kd_mask (teacher distillation validity mask)
"""
from __future__ import annotations

from typing import Dict, Optional, Sequence, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F

from model.losses_seg_v2 import SegV2Loss, _fp32_safe
from model.seg_net_v3 import (
    IDX_PBND_CONF,
    IDX_SBND,
    IDX_SBND_DT,
    SLICE_ATTR,
    SLICE_BURST,
    SLICE_MANNER,
    SLICE_PBND,
    SLICE_PBND_DT,
)


def _sample_weight_view(
    reliability: Optional[torch.Tensor],
    ref: torch.Tensor,
) -> torch.Tensor:
    if reliability is None:
        return torch.ones((ref.shape[0],) + (1,) * (ref.ndim - 1), device=ref.device, dtype=torch.float32)
    r = reliability.float().to(device=ref.device).clamp(min=0.05, max=2.0)
    return r.view(ref.shape[0], *([1] * (ref.ndim - 1)))


def continuous_focal_bce_v3(
    logits: torch.Tensor,
    targets: torch.Tensor,
    mask: torch.Tensor,
    reliability: Optional[torch.Tensor] = None,
    gamma: float = 2.0,
    peak_weight: float = 2.5,
) -> torch.Tensor:
    logits_f = _fp32_safe(logits)
    targets_f = targets.float().clamp(0.0, 1.0)
    mask_f = mask.float().clamp(min=0.0)
    valid = mask_f > 0.0

    safe_logits = torch.where(valid, logits_f, torch.zeros_like(logits_f))
    safe_targets = torch.where(valid, targets_f, torch.zeros_like(targets_f))

    probs = torch.sigmoid(safe_logits)
    bce = F.binary_cross_entropy_with_logits(safe_logits, safe_targets, reduction="none")
    focal = (safe_targets - probs).abs().pow(gamma)
    pos_w = 1.0 + (peak_weight - 1.0) * safe_targets

    rel_w = _sample_weight_view(reliability, safe_logits)
    eff_mask = torch.where(valid, mask_f * rel_w, torch.zeros_like(mask_f))
    loss_term = focal * pos_w * bce * eff_mask
    return loss_term.sum() / eff_mask.sum().clamp(min=1.0)


def soft_tversky_loss_v3(
    logits: torch.Tensor,
    targets: torch.Tensor,
    mask: torch.Tensor,
    reliability: Optional[torch.Tensor] = None,
    alpha: float = 0.45,
    beta: float = 0.55,
    eps: float = 1e-4,
) -> torch.Tensor:
    """
    Continuous Soft-Tversky / Soft-Dice boundary loss (alpha=FP weight 0.45, beta=FN weight 0.55).
    Computed per sample in batch, weighted by corpus reliability, then averaged.
    """
    logits_f = _fp32_safe(logits)
    targets_f = targets.float().clamp(0.0, 1.0)
    mask_f = mask.float().clamp(min=0.0)
    valid = mask_f > 0.0

    probs = torch.sigmoid(torch.where(valid, logits_f, torch.zeros_like(logits_f)))
    t_safe = torch.where(valid, targets_f, torch.zeros_like(targets_f))

    # Flatten non-batch dimensions
    bsz = probs.shape[0]
    p_flat = (probs * mask_f).reshape(bsz, -1)
    t_flat = (t_safe * mask_f).reshape(bsz, -1)
    m_flat = mask_f.reshape(bsz, -1)

    has_sup = (m_flat.sum(dim=1) > 0.5).float()
    tp = (p_flat * t_flat).sum(dim=1)
    fp = (p_flat * (1.0 - t_flat) * (m_flat > 0.0).float()).sum(dim=1)
    fn = ((1.0 - p_flat) * t_flat).sum(dim=1)

    tversky = (tp + eps) / (tp + alpha * fp + beta * fn + eps)
    per_sample = (1.0 - tversky) * has_sup

    if reliability is not None:
        rel = reliability.float().to(device=probs.device).clamp(min=0.05, max=2.0) * has_sup
    else:
        rel = has_sup
    return (per_sample * rel).sum() / rel.sum().clamp(min=1.0)


def masked_offset_huber_loss(
    raw_pred: torch.Tensor,
    dt_target: torch.Tensor,
    bnd_target: torch.Tensor,
    mask: torch.Tensor,
    reliability: Optional[torch.Tensor] = None,
    pos_thresh: float = 0.50,
    beta: float = 0.25,
) -> torch.Tensor:
    """
    Masked Smooth-L1 (Huber) loss on continuous sub-frame offset `tanh(raw_pred)` in `[-1, 1]`,
    supervised strictly on positive boundary bins (`bnd_target >= pos_thresh`).
    """
    pred_f = torch.tanh(_fp32_safe(raw_pred))
    tgt_f = dt_target.float().clamp(-1.0, 1.0)
    pos_mask = (bnd_target.float() >= pos_thresh) & (mask.float() > 0.5)
    pos_f = pos_mask.float()
    if not bool(pos_mask.any()):
        return pred_f.sum() * 0.0

    rel_w = _sample_weight_view(reliability, pred_f)
    eff_w = pos_f * rel_w
    safe_pred = torch.where(pos_mask, pred_f, torch.zeros_like(pred_f))
    safe_tgt = torch.where(pos_mask, tgt_f, torch.zeros_like(tgt_f))
    err = F.smooth_l1_loss(safe_pred, safe_tgt, reduction="none", beta=beta)
    return (err * eff_w).sum() / eff_w.sum().clamp(min=1.0)


def boundary_conf_loss(
    conf_logits: torch.Tensor,
    pbnd_logits: torch.Tensor,
    pbnd_target: torch.Tensor,
    pbnd_mask: torch.Tensor,
) -> torch.Tensor:
    """
    Supervise `pbnd_conf` (`ch[4]`) to predict local peak agreement / certainty:
      target = 1 - |sigmoid(pbnd_logits).detach() - pbnd_target|.max(dim=-1)
    on valid frames. Gives downstream decoder a calibrated per-frame confidence score.
    """
    conf_f = _fp32_safe(conf_logits)
    mask_f = pbnd_mask.float().clamp(min=0.0)
    valid = mask_f > 0.0
    with torch.no_grad():
        p_prob = torch.sigmoid(pbnd_logits.detach().float())
        err = (p_prob - pbnd_target.float().clamp(0.0, 1.0)).abs().amax(dim=-1)
        conf_tgt = (1.0 - err).clamp(0.0, 1.0)
    safe_logits = torch.where(valid, conf_f, torch.zeros_like(conf_f))
    safe_tgt = torch.where(valid, conf_tgt, torch.zeros_like(conf_tgt))
    bce = F.binary_cross_entropy_with_logits(safe_logits, safe_tgt, reduction="none")
    return (torch.where(valid, bce * mask_f, torch.zeros_like(bce))).sum() / mask_f.sum().clamp(min=1.0)


def soft_boundary_logit_kd(
    student_logits: torch.Tensor,
    kd_pbnd_logits: torch.Tensor,
    kd_sbnd_logits: Optional[torch.Tensor],
    kd_mask: torch.Tensor,
    kd_uncert: Optional[torch.Tensor] = None,
    temperature: float = 2.0,
) -> torch.Tensor:
    """
    Part 1 of Distillation: Temperature-scaled Bernoulli KD (`T=2.0`) on phone 5ms `[pbnd_0, pbnd_1]`
    and optional syllable 10ms `[sbnd]` logits, weighted by teacher agreement/confidence `kd_uncert`
    and teacher entropy certainty.
    """
    m_f = kd_mask.float().clamp(min=0.0)
    if kd_uncert is not None:
        m_f = m_f * kd_uncert.float().clamp(0.0, 1.0)
    if not bool((m_f > 0.0).any()):
        return student_logits.sum() * 0.0

    inv_t = 1.0 / float(temperature)

    def _kd_pair(s_lg: torch.Tensor, t_lg: torch.Tensor, w_base: torch.Tensor) -> torch.Tensor:
        s_f = _fp32_safe(s_lg)
        t_f = t_lg.float().clamp(-12.0, 12.0)
        w = w_base.unsqueeze(-1).expand_as(s_f) if w_base.ndim < s_f.ndim else w_base
        valid = w > 0.0
        with torch.no_grad():
            p_sharp = torch.sigmoid(t_f).clamp(1e-5, 1.0 - 1e-5)
            ent = -(p_sharp * torch.log(p_sharp) + (1.0 - p_sharp) * torch.log(1.0 - p_sharp)) / 0.69314718
            cert_w = (1.0 - 0.5 * ent).clamp(0.35, 1.0)
            p_soft = torch.sigmoid(t_f * inv_t)
        s_safe = torch.where(valid, s_f * inv_t, torch.zeros_like(s_f))
        t_safe = torch.where(valid, p_soft, torch.zeros_like(p_soft))
        bce = F.binary_cross_entropy_with_logits(s_safe, t_safe, reduction="none") * (temperature * temperature)
        eff = torch.where(valid, w * cert_w, torch.zeros_like(w))
        return (bce * eff).sum() / eff.sum().clamp(min=1.0)

    l_p = _kd_pair(student_logits[:, :, SLICE_PBND], kd_pbnd_logits, m_f)
    if kd_sbnd_logits is not None:
        l_s = _kd_pair(student_logits[:, :, IDX_SBND], kd_sbnd_logits, m_f)
        return 0.65 * l_p + 0.35 * l_s
    return l_p


def ssl_feature_and_affinity_kd(
    ssl_pred: torch.Tensor,
    ssl_target: torch.Tensor,
    ssl_mask_50hz: Optional[torch.Tensor] = None,
    affinity_lags: Sequence[int] = (1, 2, 3, 5),
) -> Tuple[torch.Tensor, torch.Tensor]:
    """
    Parts 2 & 3 of Distillation on 50 Hz contextual trunk (`[B, T_50, 64]`):
      - `loss_feat`: Cosine distance + 0.25 * Smooth-L1 against whitened PCA-64 SSL teacher features
      - `loss_aff` : Local temporal cosine-affinity distillation over lags `Δ in {1, 2, 3, 5}`
                     (transfers fine phonetic contrast / boundary geometry across unseen dialects!)
    """
    s = _fp32_safe(ssl_pred)
    t = ssl_target.float()
    t_len = min(s.size(1), t.size(1))
    if t_len < 2:
        z = s.sum() * 0.0
        return z, z
    s = s[:, :t_len, :]
    t = t[:, :t_len, :]

    if ssl_mask_50hz is None:
        valid = torch.ones((s.size(0), t_len), device=s.device, dtype=torch.bool)
    else:
        valid = ssl_mask_50hz[:, :t_len].float() > 0.5
    if not bool(valid.any()):
        z = s.sum() * 0.0
        return z, z

    s_safe = torch.where(valid.unsqueeze(-1), s, torch.zeros_like(s))
    t_safe = torch.where(valid.unsqueeze(-1), t, torch.zeros_like(t))
    s_n = F.normalize(s_safe, p=2, dim=-1, eps=1e-4)
    t_n = F.normalize(t_safe, p=2, dim=-1, eps=1e-4)

    # 1. Direct feature cosine + Smooth-L1
    cos_sim = (s_n * t_n).sum(dim=-1).clamp(-1.0, 1.0)
    cos_dist = 1.0 - cos_sim
    l1_dist = F.smooth_l1_loss(s_safe, t_safe, reduction="none", beta=0.5).mean(dim=-1)
    v_f = valid.float()
    loss_feat = ((cos_dist + 0.25 * l1_dist) * v_f).sum() / v_f.sum().clamp(min=1.0)

    # 2. Local temporal affinity KD across Δ in {1, 2, 3, 5}
    aff_losses = []
    for lag in affinity_lags:
        if t_len <= lag:
            continue
        pair_v = (valid[:, :-lag] & valid[:, lag:]).float()
        if float(pair_v.sum().item()) < 1.0:
            continue
        s_aff = (s_n[:, :-lag, :] * s_n[:, lag:, :]).sum(dim=-1).clamp(-1.0, 1.0)
        t_aff = (t_n[:, :-lag, :] * t_n[:, lag:, :]).sum(dim=-1).clamp(-1.0, 1.0)
        err = F.smooth_l1_loss(s_aff, t_aff, reduction="none", beta=0.15)
        aff_losses.append((err * pair_v).sum() / pair_v.sum().clamp(min=1.0))

    if aff_losses:
        loss_aff = sum(aff_losses) / float(len(aff_losses))
    else:
        loss_aff = s.sum() * 0.0
    return loss_feat, loss_aff


class SoftPeakCollarF1Loss(nn.Module):
    """
    Differentiable Soft-Peak + Collar-F1 + Over-Segmentation (OS) Loss for Stage P2 / post-training.
    Operates directly on 1D boundary probability sequences (`200 Hz` for phone, `100 Hz` for syllable):
      1. Extracts soft local maxima `p_peak[t] = p[t] * sigmoid(sharpness * (p[t] - max_neighbor(p[t])))`
      2. Computes collar-dilated (`±collar_bins`, e.g., ±3 bins = ±15 ms @ 200 Hz) soft Precision/Recall/F1
      3. Penalizes event-count over/under-segmentation `|sum(p_peak) - sum(gt_peak)| / (sum(gt_peak) + eps)`
    """

    def __init__(
        self,
        nms_radius: int = 2,
        collar_radius: int = 3,
        sharpness: float = 12.0,
        os_weight: float = 0.20,
    ):
        super().__init__()
        self.nms_radius = int(nms_radius)
        self.collar_radius = int(collar_radius)
        self.sharpness = float(sharpness)
        self.os_weight = float(os_weight)

    def forward(
        self,
        logits_1d: torch.Tensor,
        targets_1d: torch.Tensor,
        mask_1d: torch.Tensor,
    ) -> torch.Tensor:
        # inputs: [B, L]
        lg = _fp32_safe(logits_1d)
        gt = targets_1d.float().clamp(0.0, 1.0)
        mk = mask_1d.float().clamp(min=0.0)
        valid = mk > 0.5
        if not bool(valid.any()) or lg.size(1) < 2 * self.nms_radius + 1:
            return lg.sum() * 0.0

        p = torch.sigmoid(torch.where(valid, lg, torch.full_like(lg, -20.0))) * mk
        # Exclude center from neighborhood max using left/right pooled maxima
        r = self.nms_radius
        p_pad = F.pad(p.unsqueeze(1), (r, r), mode="constant", value=0.0)
        # Compute max over neighbors excluding self
        left_max = F.max_pool1d(p_pad[:, :, :-r - 1], kernel_size=r, stride=1)  # [B, 1, L]
        right_max = F.max_pool1d(p_pad[:, :, r + 1 :], kernel_size=r, stride=1)  # [B, 1, L]
        nb_max = torch.maximum(left_max, right_max).squeeze(1)
        soft_peak = p * torch.sigmoid(self.sharpness * (p - nb_max))

        # Ground-truth sharp peaks (non-differentiable binary event locations)
        with torch.no_grad():
            gt_m = gt * mk
            gt_pad = F.pad(gt_m.unsqueeze(1), (r, r), mode="constant", value=0.0)
            gt_max = F.max_pool1d(gt_pad, kernel_size=2 * r + 1, stride=1).squeeze(1)
            gt_peak = ((gt_m >= 0.75) & (gt_m >= gt_max - 1e-5)).float()

            c = self.collar_radius
            gt_collar = F.max_pool1d(gt_peak.unsqueeze(1), kernel_size=2 * c + 1, stride=1, padding=c).squeeze(1)

        pred_collar = F.max_pool1d(
            soft_peak.unsqueeze(1), kernel_size=2 * self.collar_radius + 1, stride=1, padding=self.collar_radius
        ).squeeze(1)

        eps = 1e-4
        # Per-sample soft precision & recall within collar
        tp_p = (soft_peak * gt_collar).sum(dim=1)
        tot_p = soft_peak.sum(dim=1)
        tp_r = (gt_peak * pred_collar).sum(dim=1)
        tot_r = gt_peak.sum(dim=1)

        has_ev = (tot_r >= 1.0).float()
        if float(has_ev.sum().item()) < 1.0:
            return lg.sum() * 0.0

        prec = (tp_p + eps) / (tot_p + eps)
        rec = (tp_r + eps) / (tot_r + eps)
        f1 = 2.0 * prec * rec / (prec + rec + eps)
        os_err = (tot_p - tot_r).abs() / (tot_r + 1.0)
        loss_vec = ((1.0 - f1) + self.os_weight * os_err) * has_ev
        return loss_vec.sum() / has_ev.sum().clamp(min=1.0)


class SegV3Loss(nn.Module):
    """
    Unified SegNetV3 multi-task + 4-part SSL distillation + optional Stage-P2 Soft-Peak Collar-F1 loss.
    """

    def __init__(
        self,
        w_pbnd: float = 2.5,
        w_sbnd: float = 2.0,
        w_burst: float = 1.0,
        w_tversky: float = 0.60,
        w_dt: float = 1.25,
        w_conf: float = 0.25,
        w_manner: float = 1.0,
        w_attr: float = 1.0,
        w_contrast: float = 0.40,
        w_kd_bnd: float = 0.60,
        w_kd_ssl: float = 0.50,
        w_kd_aff: float = 0.35,
        w_soft_f1: float = 0.0,
    ):
        super().__init__()
        self.w_pbnd = float(w_pbnd)
        self.w_sbnd = float(w_sbnd)
        self.w_burst = float(w_burst)
        self.w_tversky = float(w_tversky)
        self.w_dt = float(w_dt)
        self.w_conf = float(w_conf)
        self.w_manner = float(w_manner)
        self.w_attr = float(w_attr)
        self.w_contrast = float(w_contrast)
        self.w_kd_bnd = float(w_kd_bnd)
        self.w_kd_ssl = float(w_kd_ssl)
        self.w_kd_aff = float(w_kd_aff)
        self.w_soft_f1 = float(w_soft_f1)

        # [SIL, STOP_CL, BURST_ASP, FRIC_VL, OBS_VD, NASAL, LIQUID_GLIDE, VOWEL]
        self.register_buffer(
            "manner_weights",
            torch.tensor([1.0, 1.5, 1.5, 1.2, 1.35, 1.5, 1.5, 1.0], dtype=torch.float32),
        )
        self.soft_f1_phone = SoftPeakCollarF1Loss(nms_radius=2, collar_radius=3, sharpness=12.0, os_weight=0.20)
        self.soft_f1_syl = SoftPeakCollarF1Loss(nms_radius=3, collar_radius=2, sharpness=12.0, os_weight=0.20)

    def forward(
        self,
        logits: torch.Tensor,
        trunk_emb: torch.Tensor,
        pbnd_tgt: torch.Tensor,
        pbnd_dt_tgt: torch.Tensor,
        burst_tgt: torch.Tensor,
        sbnd_tgt: torch.Tensor,
        sbnd_dt_tgt: torch.Tensor,
        manner_tgt: torch.Tensor,
        attr_tgt: torch.Tensor,
        masks: torch.Tensor,
        reliability: Optional[torch.Tensor] = None,
        ssl_pred: Optional[torch.Tensor] = None,
        kd_pbnd_logits: Optional[torch.Tensor] = None,
        kd_sbnd_logits: Optional[torch.Tensor] = None,
        kd_uncert: Optional[torch.Tensor] = None,
        kd_ssl_50hz: Optional[torch.Tensor] = None,
        kd_ssl_mask_50hz: Optional[torch.Tensor] = None,
    ) -> Tuple[torch.Tensor, Dict[str, float]]:
        """
        logits:          [B, T, 29]
        trunk_emb:       [B, T, 192]
        pbnd_tgt:        [B, T, 2]
        pbnd_dt_tgt:     [B, T, 2] in [-1, 1]
        burst_tgt:       [B, T, 2]
        sbnd_tgt:        [B, T]
        sbnd_dt_tgt:     [B, T]    in [-1, 1]
        manner_tgt:      [B, T]    long in 0..7
        attr_tgt:        [B, T, 12]
        masks:           [B, T, 6] -> [pbnd_m, burst_m, sbnd_m, manner_m, attr_m, kd_m] (#22/#25)
        reliability:     [B]       optional float in (0, 2]
        kd_pbnd_logits:  [B, T, 2] optional teacher phone boundary logits
        kd_sbnd_logits:  [B, T]    optional teacher syllable boundary logits
        kd_uncert:       [B, T]    optional teacher certainty weight in [0, 1]
        kd_ssl_50hz:     [B, T_50, 64] optional dequantized 50 Hz SSL PCA-64 features
        """
        masks_f = masks.float()
        m_p = masks_f[:, :, 0]
        m_b = masks_f[:, :, 1]
        m_s = masks_f[:, :, 2]
        m_m = masks_f[:, :, 3]
        m_a = masks_f[:, :, 4]
        m_kd = masks_f[:, :, 5] if masks_f.size(-1) > 5 else torch.zeros_like(m_p)

        m_p2 = m_p.unsqueeze(-1).expand_as(pbnd_tgt)
        m_b2 = m_b.unsqueeze(-1).expand_as(burst_tgt)
        m_dt2 = m_p2

        # 1. Phone 5 ms boundary: Focal BCE + Soft-Tversky
        l_pbnd_focal = continuous_focal_bce_v3(
            logits[:, :, SLICE_PBND], pbnd_tgt, m_p2, reliability=reliability, gamma=2.0, peak_weight=2.5
        )
        l_pbnd_tv = soft_tversky_loss_v3(
            logits[:, :, SLICE_PBND], pbnd_tgt, m_p2, reliability=reliability, alpha=0.45, beta=0.55
        )
        loss_pbnd = l_pbnd_focal + self.w_tversky * l_pbnd_tv

        # 2. Syllable 10 ms boundary: Focal BCE + Soft-Tversky
        l_sbnd_focal = continuous_focal_bce_v3(
            logits[:, :, IDX_SBND], sbnd_tgt, m_s, reliability=reliability, gamma=2.0, peak_weight=2.5
        )
        l_sbnd_tv = soft_tversky_loss_v3(
            logits[:, :, IDX_SBND], sbnd_tgt, m_s, reliability=reliability, alpha=0.45, beta=0.55
        )
        loss_sbnd = l_sbnd_focal + self.w_tversky * l_sbnd_tv

        # 3. Dedicated Stop Release Burst 5 ms boundary: Focal BCE + Soft-Tversky
        l_burst_focal = continuous_focal_bce_v3(
            logits[:, :, SLICE_BURST], burst_tgt, m_b2, reliability=reliability, gamma=2.0, peak_weight=3.0
        )
        l_burst_tv = soft_tversky_loss_v3(
            logits[:, :, SLICE_BURST], burst_tgt, m_b2, reliability=reliability, alpha=0.45, beta=0.55
        )
        loss_burst = l_burst_focal + 0.5 * self.w_tversky * l_burst_tv

        # 4. Masked Sub-Frame Offset Regression (Huber) on phone & syllable peaks
        loss_pdt = masked_offset_huber_loss(
            logits[:, :, SLICE_PBND_DT], pbnd_dt_tgt, pbnd_tgt, m_dt2, reliability=reliability, pos_thresh=0.50
        )
        loss_sdt = masked_offset_huber_loss(
            logits[:, :, IDX_SBND_DT], sbnd_dt_tgt, sbnd_tgt, m_s, reliability=reliability, pos_thresh=0.50
        )
        loss_dt = loss_pdt + 0.5 * loss_sdt

        # 5. Calibrated Boundary Confidence head
        loss_conf = boundary_conf_loss(logits[:, :, IDX_PBND_CONF], logits[:, :, SLICE_PBND], pbnd_tgt, m_p)

        # 6. 8-Class Acoustic Manner WCE (label smoothing 0.03)
        m_logits = _fp32_safe(logits[:, :, SLICE_MANNER])  # [B, T, 8]
        rel_m = _sample_weight_view(reliability, m_m)
        m_eff = (m_m * rel_m).reshape(-1)
        m_valid = m_eff > 0.0
        safe_m_lg = torch.where(m_valid.unsqueeze(-1), m_logits.reshape(-1, 8), torch.zeros_like(m_logits.reshape(-1, 8)))
        safe_m_tgt = torch.where(m_valid, manner_tgt.reshape(-1).long(), torch.zeros_like(manner_tgt.reshape(-1).long())).clamp(0, 7)
        m_weights = self.manner_weights.to(device=safe_m_lg.device, dtype=safe_m_lg.dtype)
        ce_raw = F.cross_entropy(safe_m_lg, safe_m_tgt, weight=m_weights, reduction="none", label_smoothing=0.03)
        loss_manner = torch.where(m_valid, ce_raw * m_eff, torch.zeros_like(ce_raw)).sum() / m_eff.sum().clamp(min=1.0)

        # 7. 12-Dim Continuous Cross-Lingual Articulatory Attributes BCE
        a_logits = _fp32_safe(logits[:, :, SLICE_ATTR])
        a_tgt = attr_tgt.float().clamp(0.0, 1.0)
        rel_a = _sample_weight_view(reliability, a_logits)
        m_a_exp = m_a.unsqueeze(-1).expand_as(a_tgt) * rel_a
        a_valid = m_a_exp > 0.0
        safe_a_lg = torch.where(a_valid, a_logits, torch.zeros_like(a_logits))
        safe_a_tgt = torch.where(a_valid, a_tgt, torch.zeros_like(a_tgt))
        attr_bce = F.binary_cross_entropy_with_logits(safe_a_lg, safe_a_tgt, reduction="none")
        loss_attr = torch.where(a_valid, attr_bce * m_a_exp, torch.zeros_like(attr_bce)).sum() / m_a_exp.sum().clamp(min=1.0)

        # 8. Boundary Local Contrastive Loss on 192-dim fused trunk
        loss_contrast = SegV2Loss.boundary_local_contrastive(trunk_emb, pbnd_tgt, m_p, manner_tgt, m_m)

        total = (
            self.w_pbnd * loss_pbnd
            + self.w_sbnd * loss_sbnd
            + self.w_burst * loss_burst
            + self.w_dt * loss_dt
            + self.w_conf * loss_conf
            + self.w_manner * loss_manner
            + self.w_attr * loss_attr
            + self.w_contrast * loss_contrast
        )

        # 9. Optional 4-Part Teacher Distillation (Soft Boundary KD + 50 Hz SSL Cosine/L1 + Temporal Affinity)
        loss_kd_bnd = logits.new_zeros(())
        if kd_pbnd_logits is not None and self.w_kd_bnd > 0.0:
            loss_kd_bnd = soft_boundary_logit_kd(
                logits, kd_pbnd_logits, kd_sbnd_logits, m_kd, kd_uncert=kd_uncert, temperature=2.0
            )
            total = total + self.w_kd_bnd * loss_kd_bnd

        loss_kd_ssl = logits.new_zeros(())
        loss_kd_aff = logits.new_zeros(())
        if ssl_pred is not None and kd_ssl_50hz is not None and (self.w_kd_ssl > 0.0 or self.w_kd_aff > 0.0):
            if kd_ssl_mask_50hz is None:
                # Downsample 100 Hz kd_mask to 50 Hz (stride-2 align)
                t50 = ssl_pred.size(1)
                kd_ssl_mask_50hz = m_kd[:, 0 : t50 * 2 : 2]
            loss_kd_ssl, loss_kd_aff = ssl_feature_and_affinity_kd(
                ssl_pred, kd_ssl_50hz, ssl_mask_50hz=kd_ssl_mask_50hz
            )
            total = total + self.w_kd_ssl * loss_kd_ssl + self.w_kd_aff * loss_kd_aff

        # 10. Optional Stage P2 Differentiable Soft-Peak Collar-F1 + OS loss
        loss_soft_f1 = logits.new_zeros(())
        if self.w_soft_f1 > 0.0:
            bsz, t_len, _ = logits.shape
            p_lg_200 = logits[:, :, SLICE_PBND].reshape(bsz, t_len * 2)
            p_gt_200 = pbnd_tgt.reshape(bsz, t_len * 2)
            p_mk_200 = m_p.unsqueeze(-1).expand(bsz, t_len, 2).reshape(bsz, t_len * 2)
            sf_p = self.soft_f1_phone(p_lg_200, p_gt_200, p_mk_200)
            sf_s = self.soft_f1_syl(logits[:, :, IDX_SBND], sbnd_tgt, m_s)
            loss_soft_f1 = 0.65 * sf_p + 0.35 * sf_s
            total = total + self.w_soft_f1 * loss_soft_f1

        metrics = {
            "loss": float(total.detach().item()),
            "pbnd": float(loss_pbnd.detach().item()),
            "sbnd": float(loss_sbnd.detach().item()),
            "burst": float(loss_burst.detach().item()),
            "dt": float(loss_dt.detach().item()),
            "conf": float(loss_conf.detach().item()),
            "manner": float(loss_manner.detach().item()),
            "attr": float(loss_attr.detach().item()),
            "contrast": float(loss_contrast.detach().item()),
            "kd_bnd": float(loss_kd_bnd.detach().item()),
            "kd_ssl": float(loss_kd_ssl.detach().item()),
            "kd_aff": float(loss_kd_aff.detach().item()),
            "soft_f1": float(loss_soft_f1.detach().item()),
        }
        return total, metrics
