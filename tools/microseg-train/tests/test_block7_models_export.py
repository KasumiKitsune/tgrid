"""
Automated regression test suite for T·Grid Block 7:
  - PyTorch models (`MicroSegNet`, `SegNetV2`, `VadNetV2`) & `VadNetV2.fold_bn_copy()`
  - `.tgnn v2 -> PyTorch Module` loaders (`load_seg_v2_tgnn_into_model`, `load_vad_v2_tgnn_into_model`)
    tested directly against official `tgrid-seg-2.0.tgnn` & `tgrid-vad-1.0.tgnn` weights
  - Half-precision (`bfloat16` autocast & explicit `float16` + `GradScaler(65536.0)`) loss & gradient safety
    with zero/near-zero `trunk_emb`, splice gaps, and masked `±Inf`/`NaN` isolation
  - `T=0` / `T=1` edge lengths, BN folding guards, temperature calibration guards, UTF-8 `model_tag`
    character-boundary truncation, 64B `.tgnn v1` alignment, CRC32/bounds checks, and non-sequential
    descriptor `param_idx` / `weight_off` support.
"""
from __future__ import annotations

import inspect
import struct
import sys
import unittest
import zlib
from pathlib import Path

import numpy as np
import torch

MICROSEG_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = MICROSEG_DIR.parent.parent
if str(MICROSEG_DIR) not in sys.path:
    sys.path.insert(0, str(MICROSEG_DIR))

from export_seg_v2_tgnn import (
    load_seg_v2_tgnn_bytes,
    load_seg_v2_tgnn_into_model,
    pack_seg_v2_tgnn_bytes,
)
from export_tgnn import load_tgnn_into_model, pack_tgnn_bytes
from export_vad_v2_tgnn import (
    load_vad_v2_tgnn_bytes,
    load_vad_v2_tgnn_into_model,
    pack_vad_v2_tgnn_bytes,
)
from model.losses import MicroSegLoss
from model.losses_seg_v2 import SegV2Loss
from model.microseg_net import (
    MicroSegNet,
    fake_quant_per_channel,
    forward_quantized_numpy,
    quantize_folded_model,
)
from model.seg_net_v2 import (
    SEG_V2_OUT_DIM,
    SegNetV2,
    forward_seg_v2_quantized_numpy,
    quantize_folded_seg_v2,
)
from model.vad_net_v2 import (
    OP_BIGRU,
    OP_CONV_1D,
    OP_DEPTHWISE_1D,
    OP_LOCAL_SE,
    OP_POINTWISE_1D,
    VadNetV2,
    _quantize_rows,
    forward_vad_v2_quantized_numpy,
    quantize_folded_vad_v2,
)

WEIGHTS_DIR = REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "weights"
OFFICIAL_SEG_TGNN = WEIGHTS_DIR / "tgrid-seg-2.0.tgnn"
OFFICIAL_VAD_TGNN = WEIGHTS_DIR / "tgrid-vad-1.0.tgnn"


def _resign_tgnn_crc(buf: bytearray) -> bytes:
    crc = zlib.crc32(bytes(buf[64:])) & 0xFFFFFFFF
    struct.pack_into("<I", buf, 32, crc)
    return bytes(buf)


class TestBlock7ModelsAndExport(unittest.TestCase):
    def test_01_interface_contracts_and_no_private_vf_gru(self):
        # Verify exact signatures required by downstream fine-tuning scripts
        sig_fold = inspect.signature(VadNetV2.fold_bn_copy)
        self.assertEqual(list(sig_fold.parameters.keys()), ["self"])

        sig_seg = inspect.signature(load_seg_v2_tgnn_into_model)
        self.assertEqual(list(sig_seg.parameters.keys()), ["path_or_bytes", "dropout"])
        self.assertEqual(sig_seg.parameters["dropout"].default, 0.05)

        sig_vad = inspect.signature(load_vad_v2_tgnn_into_model)
        self.assertEqual(list(sig_vad.parameters.keys()), ["path_or_bytes", "dropout"])
        self.assertEqual(sig_vad.parameters["dropout"].default, 0.05)

        # Ensure private C++ binding torch._VF.gru is completely removed
        vad_src = (MICROSEG_DIR / "model" / "vad_net_v2.py").read_text(encoding="utf-8")
        self.assertNotIn("_VF.gru", vad_src)

    def test_02_official_seg_v2_tgnn_load_parity_backward_and_roundtrip(self):
        self.assertTrue(OFFICIAL_SEG_TGNN.is_file(), f"Missing {OFFICIAL_SEG_TGNN}")
        raw_orig = OFFICIAL_SEG_TGNN.read_bytes()

        # Load from Path, str, bytes, and bytearray
        model_p, tag_p = load_seg_v2_tgnn_into_model(OFFICIAL_SEG_TGNN)
        model_b, tag_b = load_seg_v2_tgnn_into_model(bytearray(raw_orig), dropout=0.10)
        self.assertEqual(tag_p, tag_b)
        self.assertTrue(len(tag_p) > 0)

        specs, scales, biases, weights_i8 = load_seg_v2_tgnn_bytes(raw_orig)
        rng = np.random.default_rng(20261204)
        feats_np = (rng.standard_normal((97, 48)) * 0.6).astype(np.float32)
        logits_np = forward_seg_v2_quantized_numpy(feats_np, specs, scales, biases, weights_i8)

        x_pt = torch.from_numpy(feats_np[None, :, :])
        model_p.eval()
        with torch.no_grad():
            model_p.enable_qat(False)
            logits_fp = model_p(x_pt).squeeze(0).numpy()
            model_p.enable_qat(True)
            logits_qat = model_p(x_pt).squeeze(0).numpy()

        diff_fp = float(np.max(np.abs(logits_fp - logits_np)))
        diff_qat = float(np.max(np.abs(logits_qat - logits_np)))
        self.assertLess(diff_fp, 1e-4, f"SegNetV2 dequantized FP32 vs NumPy diff={diff_fp}")
        self.assertLess(diff_qat, 1e-4, f"SegNetV2 QAT vs NumPy diff={diff_qat}")

        # Lossless binary round-trip
        repacked = pack_seg_v2_tgnn_bytes(model_p, model_tag=tag_p)
        self.assertEqual(len(repacked), len(raw_orig))
        self.assertEqual(repacked, raw_orig)

        # Gradient flow in QAT fine-tuning mode
        model_b.train()
        model_b.enable_qat(True)
        x_tr = torch.randn(2, 32, 48, requires_grad=True)
        y_tr, trunk_tr = model_b(x_tr, return_trunk=True)
        loss = y_tr.pow(2).mean() + 0.1 * trunk_tr.pow(2).mean()
        loss.backward()
        self.assertIsNotNone(x_tr.grad)
        self.assertTrue(torch.isfinite(x_tr.grad).all())
        for name, param in model_b.named_parameters():
            self.assertIsNotNone(param.grad, f"Missing grad for {name}")
            self.assertTrue(torch.isfinite(param.grad).all(), f"Non-finite grad for {name}")

    def test_03_official_vad_v2_tgnn_load_parity_backward_and_roundtrip(self):
        self.assertTrue(OFFICIAL_VAD_TGNN.is_file(), f"Missing {OFFICIAL_VAD_TGNN}")
        raw_orig = OFFICIAL_VAD_TGNN.read_bytes()

        model_p, tag_p = load_vad_v2_tgnn_into_model(OFFICIAL_VAD_TGNN)
        model_s, tag_s = load_vad_v2_tgnn_into_model(str(OFFICIAL_VAD_TGNN), dropout=0.05)
        self.assertEqual(tag_p, tag_s)
        self.assertTrue(len(tag_p) > 0)

        specs, scales, biases, weights_i8 = load_vad_v2_tgnn_bytes(raw_orig)
        rng = np.random.default_rng(20261205)

        for t_len in (1, 23, 80):
            feats_np = (rng.standard_normal((t_len, 48)) * 0.6).astype(np.float32)
            logits_np = forward_vad_v2_quantized_numpy(feats_np, specs, scales, biases, weights_i8)
            x_pt = torch.from_numpy(feats_np[None, :, :])

            model_p.eval()
            with torch.no_grad():
                model_p.enable_qat(False)
                logits_fp = model_p(x_pt).squeeze(0).numpy()
                model_p.enable_qat(True)
                logits_qat = model_p(x_pt).squeeze(0).numpy()

            self.assertLess(float(np.max(np.abs(logits_fp - logits_np))), 1e-4)
            self.assertLess(float(np.max(np.abs(logits_qat - logits_np))), 1e-4)

        # Lossless binary round-trip
        repacked = pack_vad_v2_tgnn_bytes(model_p, model_tag=tag_p)
        self.assertEqual(len(repacked), len(raw_orig))
        self.assertEqual(repacked, raw_orig)

        # Gradient flow through BiGRUs, LocalSE, and Conv stem
        model_s.train()
        model_s.enable_qat(True)
        x_tr = torch.randn(2, 40, 48, requires_grad=True)
        y_tr = model_s(x_tr)
        y_tr.pow(2).mean().backward()
        self.assertIsNotNone(x_tr.grad)
        self.assertTrue(torch.isfinite(x_tr.grad).all())
        for name, param in model_s.named_parameters():
            self.assertIsNotNone(param.grad, f"Missing grad for {name}")
            self.assertTrue(torch.isfinite(param.grad).all(), f"Non-finite grad for {name}")

    def test_04_half_precision_amp_gradscaler_and_splice_gap_losses(self):
        torch.manual_seed(1234)
        seg_loss_fn = SegV2Loss()
        micro_loss_fn = MicroSegLoss()

        bsz, t_len = 4, 48
        pbnd_tgt = torch.zeros((bsz, t_len, 2), dtype=torch.float32)
        pbnd_tgt[:, [8, 19, 30], 0] = 0.95
        sbnd_tgt = torch.zeros((bsz, t_len), dtype=torch.float32)
        sbnd_tgt[:, [8, 30]] = 0.90
        manner_tgt = torch.full((bsz, t_len), 7, dtype=torch.long)
        manner_tgt[:, :8] = 0
        manner_tgt[:, 8:19] = 3
        attr_tgt = torch.full((bsz, t_len, 5), 0.5, dtype=torch.float32)
        masks = torch.ones((bsz, t_len, 4), dtype=torch.float32)
        # Insert splice gaps right next to boundary t=19 (gap at t=20..21) and masked region 40..48
        masks[:, 20:22, :] = 0.0
        masks[:, 40:, :] = 0.0

        # Case A: bfloat16 autocast on CPU + simulated GradScaler(65536.0)
        for emb_scale in (0.0, 1e-6, 1e-4, 1.0):
            logits = torch.randn((bsz, t_len, 16), dtype=torch.float32, requires_grad=True)
            trunk = (torch.relu(torch.randn((bsz, t_len, 144))) * emb_scale).detach().requires_grad_(True)
            with torch.autocast("cpu", dtype=torch.bfloat16):
                loss, metrics = seg_loss_fn(logits, trunk, pbnd_tgt, sbnd_tgt, manner_tgt, attr_tgt, masks)
            self.assertTrue(torch.isfinite(loss).all())
            for v in metrics.values():
                self.assertTrue(np.isfinite(v))
            (loss * 65536.0).backward()
            self.assertTrue(torch.isfinite(logits.grad).all())
            self.assertTrue(torch.isfinite(trunk.grad).all())

        # Case B: Explicit float16 (.half()) + Inf/NaN in masked slots + GradScaler(65536.0)
        seg_loss_half = SegV2Loss().half()
        for emb_scale in (0.0, 1e-6, 1e-4, 1e-2, 1.0):
            logits_h = torch.randn((bsz, t_len, 16), dtype=torch.float16)
            # Inject ±Inf and NaN strictly inside masked-out splice gap (frames 40..48)
            logits_h[:, 42, :] = float("inf")
            logits_h[:, 43, :] = float("-inf")
            logits_h[:, 44, :] = float("nan")
            logits_h.requires_grad_(True)

            trunk_h = (torch.relu(torch.randn((bsz, t_len, 144))) * emb_scale).to(torch.float16)
            trunk_h[:, 0:6, :] = 0.0  # All-zero dead ReLU6 region
            trunk_h[:, 42, :] = float("inf")
            trunk_h.requires_grad_(True)

            loss_h, _ = seg_loss_half(
                logits_h,
                trunk_h,
                pbnd_tgt.half(),
                sbnd_tgt.half(),
                manner_tgt,
                attr_tgt.half(),
                masks.half(),
            )
            self.assertTrue(torch.isfinite(loss_h).all(), f"Non-finite fp16 SegV2Loss at scale={emb_scale}")
            (loss_h * 65536.0).backward()
            self.assertTrue(torch.isfinite(logits_h.grad).all(), f"Non-finite logits grad at scale={emb_scale}")
            self.assertTrue(torch.isfinite(trunk_h.grad).all(), f"Non-finite trunk grad at scale={emb_scale}")
            self.assertEqual(float(logits_h.grad[:, 40:, :].abs().max().item()), 0.0)

        # Case C: MicroSegLoss in explicit float16 with large batch (sum > 65504 if fp16) + masked Inf/NaN + GradScaler(65536.0)
        micro_half = MicroSegLoss().half()
        B_m, T_m = 16, 512
        m_logits_h = torch.full((B_m, T_m, 12), 6.0, dtype=torch.float16)
        m_logits_h[:, -4:, :] = float("inf")
        m_logits_h[:, -2:, :] = float("nan")
        m_logits_h.requires_grad_(True)

        m_tgt = torch.ones((B_m, T_m), dtype=torch.long)
        m_msk = torch.ones((B_m, T_m), dtype=torch.float16)
        m_msk[:, -4:] = 0.0
        p_tgt = torch.ones((B_m, T_m, 2), dtype=torch.float16) * 0.8
        p_msk = m_msk.unsqueeze(-1).expand(-1, -1, 2).clone()
        s_tgt = torch.ones((B_m, T_m), dtype=torch.float16) * 0.8
        v_tgt = torch.zeros((B_m, T_m), dtype=torch.float16)

        m_loss, m_metrics = micro_half(m_logits_h, m_tgt, m_msk, p_tgt, p_msk, s_tgt, m_msk, v_tgt, m_msk)
        self.assertTrue(torch.isfinite(m_loss).all())
        for v in m_metrics.values():
            self.assertTrue(np.isfinite(v))
        (m_loss * 65536.0).backward()
        self.assertTrue(torch.isfinite(m_logits_h.grad).all())
        self.assertEqual(float(m_logits_h.grad[:, -4:, :].abs().max().item()), 0.0)

    def test_05_contrastive_splice_window_and_right_mask_exactness(self):
        # 1. Across-boundary push must be 0 if ANY frame in [t-2..t+2] is masked out
        trunk = torch.ones((1, 10, 16), dtype=torch.float32)
        pbnd = torch.zeros((1, 10, 2), dtype=torch.float32)
        pbnd[:, 4, 0] = 0.95  # Boundary at t=4 -> window [2, 3, 4, 5, 6]
        pm = torch.ones((1, 10), dtype=torch.float32)
        manner = torch.zeros((1, 10), dtype=torch.long)  # SIL -> pull is inactive, isolating push
        mm = torch.ones((1, 10), dtype=torch.float32)

        loss_valid = SegV2Loss.boundary_local_contrastive(trunk, pbnd, pm, manner, mm, margin=0.2)
        self.assertAlmostEqual(float(loss_valid.item()), 0.6 * 0.8, places=4)

        for gap_idx in (2, 3, 4, 5, 6):
            pm_gap = pm.clone()
            pm_gap[:, gap_idx] = 0.0
            loss_gapped = SegV2Loss.boundary_local_contrastive(trunk, pbnd, pm_gap, manner, mm, margin=0.2)
            self.assertEqual(float(loss_gapped.item()), 0.0, f"Leak across splice gap at {gap_idx}")

        # 2. Steady-state pull must be 0 if right neighbor t+1 has manner_mask=0 or pbnd_mask=0
        trunk_ortho = torch.zeros((1, 8, 16), dtype=torch.float32)
        trunk_ortho[:, 2, 0] = 1.0
        trunk_ortho[:, 3, 1] = 1.0  # cos_adj(2, 3) = 0 -> 1 - cos_adj = 1.0
        pbnd_zero = torch.zeros((1, 8, 2), dtype=torch.float32)
        manner_ss = torch.zeros((1, 8), dtype=torch.long)
        manner_ss[:, 2] = 7
        manner_ss[:, 3] = 7
        pm_ss = torch.ones((1, 8), dtype=torch.float32)
        mm_ss = torch.ones((1, 8), dtype=torch.float32)

        loss_pull_ok = SegV2Loss.boundary_local_contrastive(trunk_ortho, pbnd_zero, pm_ss, manner_ss, mm_ss)
        self.assertAlmostEqual(float(loss_pull_ok.item()), 0.4 * 1.0, places=5)

        mm_right_zero = mm_ss.clone()
        mm_right_zero[:, 3] = 0.0
        loss_pull_masked = SegV2Loss.boundary_local_contrastive(
            trunk_ortho, pbnd_zero, pm_ss, manner_ss, mm_right_zero
        )
        self.assertEqual(float(loss_pull_masked.item()), 0.0)

    def test_06_empty_T0_and_single_T1_frames_all_models_and_simulators(self):
        m1 = MicroSegNet(hidden_dim=48).eval()
        s2 = SegNetV2(dropout=0.0).eval()
        v2 = VadNetV2(dropout=0.0).eval()

        # PyTorch T=0 (with grad enabled)
        x1_0 = torch.zeros((2, 0, 32), requires_grad=True)
        y1_0 = m1(x1_0)
        self.assertEqual(tuple(y1_0.shape), (2, 0, 12))
        y1_0.sum().backward()
        self.assertEqual(tuple(x1_0.grad.shape), (2, 0, 32))

        xs_0 = torch.zeros((2, 0, 48), requires_grad=True)
        ys_0, tr_0 = s2(xs_0, return_trunk=True)
        self.assertEqual(tuple(ys_0.shape), (2, 0, SEG_V2_OUT_DIM))
        self.assertEqual(tuple(tr_0.shape), (2, 0, 144))
        (ys_0.sum() + tr_0.sum()).backward()
        self.assertEqual(tuple(xs_0.grad.shape), (2, 0, 48))

        xv_0 = torch.zeros((2, 0, 48), requires_grad=True)
        yv_0 = v2(xv_0)
        self.assertEqual(tuple(yv_0.shape), (2, 0, 3))
        yv_0.sum().backward()
        self.assertEqual(tuple(xv_0.grad.shape), (2, 0, 48))

        # NumPy quantized T=0 and T=1
        sp1, sc1, bi1, w1 = quantize_folded_model(m1)
        sps, scs, bis, ws = quantize_folded_seg_v2(s2)
        spv, scv, biv, wv = quantize_folded_vad_v2(v2)

        self.assertEqual(forward_quantized_numpy(np.zeros((0, 32), np.float32), sp1, sc1, bi1, w1).shape, (0, 12))
        self.assertEqual(forward_seg_v2_quantized_numpy(np.zeros((0, 48), np.float32), sps, scs, bis, ws).shape, (0, 16))
        self.assertEqual(forward_vad_v2_quantized_numpy(np.zeros((0, 48), np.float32), spv, scv, biv, wv).shape, (0, 3))

        # T=1 parity check across all 3 models
        f32_1 = np.ones((1, 32), dtype=np.float32) * 0.25
        f48_1 = np.ones((1, 48), dtype=np.float32) * 0.25
        self.assertEqual(forward_quantized_numpy(f32_1, sp1, sc1, bi1, w1).shape, (1, 12))
        self.assertEqual(forward_seg_v2_quantized_numpy(f48_1, sps, scs, bis, ws).shape, (1, 16))
        self.assertEqual(forward_vad_v2_quantized_numpy(f48_1, spv, scv, biv, wv).shape, (1, 3))

        with torch.no_grad():
            self.assertEqual(tuple(m1(torch.from_numpy(f32_1[None])).shape), (1, 1, 12))
            self.assertEqual(tuple(s2(torch.from_numpy(f48_1[None])).shape), (1, 1, 16))
            self.assertEqual(tuple(v2(torch.from_numpy(f48_1[None])).shape), (1, 1, 3))

    def test_07_fake_quant_fp16_bn_fold_guards_and_temperature_calibration(self):
        # SymmetricPerChannelFakeQuant in float16 with zero & subnormal rows
        w_half = torch.zeros((4, 8, 3), dtype=torch.float16)
        w_half[1] = 1e-7  # Underflows in raw fp16 if divided by 127
        w_half[2] = 0.5
        w_half.requires_grad_(True)
        wq = fake_quant_per_channel(w_half)
        self.assertEqual(wq.dtype, torch.float16)
        self.assertTrue(torch.isfinite(wq).all())
        wq.sum().backward()
        self.assertTrue(torch.isfinite(w_half.grad).all())

        # Negative finite running_var clamps cleanly to 0.0 without NaN
        v_neg = VadNetV2()
        v_neg.stem.bn.running_var.fill_(-0.25)
        folded_neg = v_neg.fold_bn_copy()
        for p in folded_neg.parameters():
            self.assertTrue(torch.isfinite(p).all())

        # Non-finite BN statistics/weights must raise ValueError across all 3 models
        for factory, getter in [
            (lambda: MicroSegNet(hidden_dim=16), lambda m: m.stem_pw.bn),
            (lambda: SegNetV2(hidden_dim=32, exp_dim=64, se_mid=8), lambda m: m.stem.bn),
            (lambda: VadNetV2(hidden_dim=32, exp_dim=48, se_mid=8, gru_hidden=16), lambda m: m.stem.bn),
        ]:
            for attr, bad_val in [
                ("running_mean", float("nan")),
                ("running_var", float("inf")),
                ("weight", float("nan")),
                ("bias", float("-inf")),
            ]:
                m = factory()
                getattr(getter(m), attr).data[0] = bad_val
                with self.assertRaises(ValueError):
                    m.fold_bn_copy()

        # Non-finite weight/bias rejection in _quantize_rows & exporters
        with self.assertRaises(ValueError):
            _quantize_rows(np.array([[1.0, float("nan")]], dtype=np.float32))

        bad_vad = VadNetV2(hidden_dim=16, exp_dim=32, se_mid=8, gru_hidden=16).fold_bn_copy()
        bad_vad.head_out.conv.bias.data[0] = float("inf")
        with self.assertRaises(ValueError):
            pack_vad_v2_tgnn_bytes(bad_vad)

        # Temperature calibration validation & lower-bound protection
        cal_v = VadNetV2(hidden_dim=16, exp_dim=32, se_mid=8, gru_hidden=16).fold_bn_copy()
        for bad_temps in [(0.0, 1.0, 1.0), (-0.5, 1.0, 1.0), (float("nan"), 1.0, 1.0), (1.0, float("inf"), 1.0), (1.0, 1.0)]:
            with self.assertRaises(ValueError):
                cal_v.apply_temperature_calibration(bad_temps)  # type: ignore[arg-type]
        cal_v.apply_temperature_calibration((1e-12, 1.2, 0.8))  # Clamped to >= 1e-3
        self.assertTrue(torch.isfinite(cal_v.head_out.conv.weight).all())

    def test_08_utf8_multibyte_tag_64b_alignment_crc_and_nonsequential_descriptors(self):
        # 1. Multi-byte Chinese & Emoji model_tag safe truncation across all 3 formats
        long_zh_tag = "TGrid方言精调模型_粤语闽南语客家话超长UTF8标签截断安全测试一二三四五"
        emoji_tag = "a" + "🎤" * 10  # 1 + 40 = 41 bytes (splits 4-byte codepoint at byte 28!)

        m_odd = MicroSegNet(hidden_dim=20)  # hidden_dim=20 requires non-zero 64B alignment padding!
        b_m_zh = pack_tgnn_bytes(m_odd, model_tag=long_zh_tag)
        self.assertEqual(len(b_m_zh) % 64, 0, "MicroSegNet .tgnn must be 64-byte aligned for any hidden_dim")
        m_loaded, hdr_m = load_tgnn_into_model(b_m_zh)
        self.assertTrue(long_zh_tag.startswith(str(hdr_m["model_tag"])))
        self.assertLessEqual(len(str(hdr_m["model_tag"]).encode("utf-8")), 28)

        # Verify numerical parity of loaded padded hidden_dim=20 model
        f_m = np.random.default_rng(9).standard_normal((15, 32)).astype(np.float32)
        sp_m, sc_m, bi_m, w_m = quantize_folded_model(m_odd)
        y_m_np = forward_quantized_numpy(f_m, sp_m, sc_m, bi_m, w_m)
        with torch.no_grad():
            y_m_pt = m_loaded(torch.from_numpy(f_m[None])).squeeze(0).numpy()
        self.assertLess(float(np.max(np.abs(y_m_np - y_m_pt))), 1e-4)

        s_small = SegNetV2(hidden_dim=32, exp_dim=64, se_mid=8, dropout=0.0)
        b_s_em = pack_seg_v2_tgnn_bytes(s_small, model_tag=emoji_tag)
        _, decoded_em = load_seg_v2_tgnn_into_model(b_s_em)
        self.assertEqual(decoded_em, "a" + "🎤" * 6)  # 1 + 24 = 25 bytes (7th emoji at 25..29 excluded cleanly)

        v_small = VadNetV2(hidden_dim=16, exp_dim=32, se_mid=8, gru_hidden=16, dropout=0.0)
        b_v_zh = pack_vad_v2_tgnn_bytes(v_small, model_tag=long_zh_tag)
        _, decoded_zh = load_vad_v2_tgnn_into_model(b_v_zh)
        self.assertTrue(long_zh_tag.startswith(decoded_zh))
        self.assertGreater(len(decoded_zh), 5)

        # 2. Corrupted CRC32, trailing bytes, non-finite scale/bias, and out-of-bounds descriptors
        corrupted_crc = bytearray(b_v_zh)
        corrupted_crc[-10] ^= 0x55
        with self.assertRaises(ValueError):
            load_vad_v2_tgnn_bytes(bytes(corrupted_crc))
        with self.assertRaises(ValueError):
            load_vad_v2_tgnn_into_model(bytes(corrupted_crc))

        with self.assertRaises(ValueError):
            load_seg_v2_tgnn_into_model(b_s_em + b"\x00")

        # Tamper scale[0] = NaN with valid recomputed CRC32 -> must still raise ValueError
        nan_vad = bytearray(b_v_zh)
        n_layers_v = struct.unpack_from("<H", nan_vad, 20)[0]
        scales_off_v = 64 + n_layers_v * 20
        struct.pack_into("<f", nan_vad, scales_off_v, float("nan"))
        nan_vad_signed = _resign_tgnn_crc(nan_vad)
        with self.assertRaises(ValueError):
            load_vad_v2_tgnn_bytes(nan_vad_signed)
        with self.assertRaises(ValueError):
            load_vad_v2_tgnn_into_model(nan_vad_signed)

        # 3. Reverse physical parameter/weight storage order while updating descriptor param_idx/weight_off
        specs_orig, sc_orig, bi_orig, w_orig = load_vad_v2_tgnn_bytes(b_v_zh)
        rev_sc_parts, rev_bi_parts, rev_w_parts = [], [], []
        new_locs = {}
        p_cur = 0
        w_cur = 0
        for idx in reversed(range(len(specs_orig))):
            sp = specs_orig[idx]
            ci, co = sp.c_in, sp.c_out
            if sp.op_kind == OP_POINTWISE_1D:
                pn, wn = co, ci * co
            elif sp.op_kind == OP_DEPTHWISE_1D:
                pn, wn = co, sp.kernel * co
            elif sp.op_kind == OP_CONV_1D:
                pn, wn = co, co * sp.kernel * ci
            elif sp.op_kind == OP_LOCAL_SE:
                pn, wn = co + ci, 2 * ci * co
            elif sp.op_kind == OP_BIGRU:
                pn, wn = 12 * co, 6 * co * (ci + co)
            else:
                raise AssertionError(sp.op_kind)
            p0 = int(sp.param_idx)
            w0 = int(sp.weight_off)
            rev_sc_parts.append(sc_orig[p0 : p0 + pn])
            rev_bi_parts.append(bi_orig[p0 : p0 + pn])
            rev_w_parts.append(w_orig[w0 : w0 + wn])
            new_locs[idx] = (p_cur, w_cur)
            p_cur += pn
            w_cur += wn

        reordered = bytearray(b_v_zh[:64])
        for idx, sp in enumerate(specs_orig):
            np_idx, nw_off = new_locs[idx]
            reordered += struct.pack(
                "<BBBBHHHHII",
                sp.op_kind,
                sp.act_kind,
                sp.res_mode,
                sp.kernel,
                sp.stride,
                sp.dilation,
                sp.c_in,
                sp.c_out,
                np_idx,
                nw_off,
            )
        reordered += np.concatenate(rev_sc_parts).astype("<f4").tobytes()
        reordered += np.concatenate(rev_bi_parts).astype("<f4").tobytes()
        reordered += np.concatenate(rev_w_parts).astype("i1").tobytes()
        reordered_bytes = _resign_tgnn_crc(reordered)

        specs_rev, sc_rev, bi_rev, w_rev = load_vad_v2_tgnn_bytes(reordered_bytes)
        model_rev, _ = load_vad_v2_tgnn_into_model(reordered_bytes)
        x_test = np.random.default_rng(77).standard_normal((25, 48)).astype(np.float32)
        y_seq = forward_vad_v2_quantized_numpy(x_test, specs_orig, sc_orig, bi_orig, w_orig)
        y_rev = forward_vad_v2_quantized_numpy(x_test, specs_rev, sc_rev, bi_rev, w_rev)
        np.testing.assert_allclose(y_rev, y_seq, rtol=0.0, atol=1e-6)
        with torch.no_grad():
            y_rev_pt = model_rev(torch.from_numpy(x_test[None])).squeeze(0).numpy()
        self.assertLess(float(np.max(np.abs(y_rev_pt - y_seq))), 1e-4)


if __name__ == "__main__":
    unittest.main()
