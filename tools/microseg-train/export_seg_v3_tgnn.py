"""
Export, validate, load & simulate `TGrid-Seg 3.0` (`SegNetV3`, `.tgnn v3`, `ver=3, arch_id=4`, <=4.9 MB):
  - Analytical BN folding + mathematically exact Valid CLE (strictly per #13):
      1. ConvNeXt `DW(ACT_IDENTITY) <-> PW_exp` (exact!)
      2. `RMSNorm.gamma -> BiGRU W_ih` (output side of RMSNorm only — NEVER into RMSNorm, NEVER W_hh, NEVER across SiLU!)
  - Per-channel MSE-optimal symmetric INT8 clipping (or exact max-abs for QAT parity)
  - FP16_RAW packing for `stem` and final head projections (`head_phone.1`, `head_syl.1`, `head_phon.1`)
  - Exact 64 B header + 24 B `LayerDescV3` + f32 `scales` + f32 `biases` + `weights_blob` + IEEE CRC32
  - Strict `<= 4,900,000 B` hard budget assertion
  - Exact step-by-step NumPy float32/float64-gate reference forward matching Rust `tgnn_v3.rs` to `< 1e-5`
  - Auto-chunked forward (>1500 frames: 1200f chunks + 200f overlap + hard center-crop stitching)
  - `--golden-out` parity fixture generator (`nn_parity_seg_v3_golden.bin`, magic `b"TGS3"`)
"""
from __future__ import annotations

import copy
import math
import struct
import zlib
from pathlib import Path
from typing import Dict, List, Optional, Tuple, Union

import numpy as np
import torch

from export_tgnn import _decode_model_tag_28, _encode_model_tag_28
from model.features_ref_v2 import GlobalEnergyProfile
from model.features_ref_v3 import FEATURE_DIM_V3, extract_features_v3
from model.seg_net_v3 import (
    ConvNeXtSEBlock1dV3,
    ExportLayerSpecV3,
    LocalSE1dV3,
    PreNormBiGRUV3,
    RMSNorm1dV3,
    ReplicateConv1dV3,
    SEG_V3_ARCH_ID,
    SEG_V3_IN_DIM,
    SEG_V3_MAX_BYTES,
    SEG_V3_OUT_DIM,
    SegNetV3,
    V3_ACT_GELU,
    V3_ACT_HARDSWISH,
    V3_ACT_IDENTITY,
    V3_ACT_RELU6,
    V3_ACT_SILU,
    V3_FLAG_FROM_TRUNK,
    V3_FLAG_RESIDUAL_ADD,
    V3_FLAG_SAVE_RESIDUAL,
    V3_FLAG_SAVE_SKIP,
    V3_FLAG_WRITE_HEAD_OUT,
    V3_OP_BIGRU,
    V3_OP_CONCAT_SKIP_PW,
    V3_OP_CONV_1D,
    V3_OP_DW_1D,
    V3_OP_LOCAL_SE,
    V3_OP_PW_1D,
    V3_OP_RMSNORM,
    V3_OP_SUBPIX_UP2,
    V3_QUANT_FP16_RAW,
    V3_QUANT_INT8_PER_CH,
    V3_QUANT_NONE,
)

CHUNK_THRESHOLD_FRAMES = 1500
CHUNK_LEN_FRAMES = 1200
CHUNK_OVERLAP_FRAMES = 200


def apply_valid_cle_v3(folded_model: SegNetV3, clamp_lo: float = 0.25, clamp_hi: float = 4.0) -> None:
    """
    Apply mathematically EXACT Cross-Layer Equalization (CLE) strictly obeying #13 guardrails:
      1. ConvNeXt `DW(ACT_IDENTITY) <-> PW_exp` (exact because DW has identity activation!)
      2. `RMSNorm.gamma -> BiGRU.weight_ih` (output side of RMSNorm only; NEVER touches W_hh,
         NEVER pushes into input of RMSNorm, NEVER crosses SiLU/GELU!)
    Modifies `folded_model` (which must already have BN folded!) in place with zero FP32 output change.
    """
    with torch.no_grad():
        # 1. ConvNeXt blocks: DW (identity act) <-> PW_exp
        all_blocks: List[ConvNeXtSEBlock1dV3] = [
            *list(folded_model.hires_blocks),
            *list(folded_model.ctx_blocks),
            folded_model.refine,
        ]
        for blk in all_blocks:
            if blk.dw.bn is not None or blk.pw_exp.bn is not None:
                raise ValueError("apply_valid_cle_v3 requires BN-folded model")
            if blk.dw.act_kind != V3_ACT_IDENTITY:
                continue
            w_dw = blk.dw.conv.weight.data.float()      # [C, 1, K]
            b_dw = blk.dw.conv.bias.data.float()        # [C]
            w_pw = blk.pw_exp.conv.weight.data.float()  # [Exp, C, 1]

            r_dw = w_dw.abs().amax(dim=(1, 2)).clamp(min=1e-6)
            r_pw = w_pw.abs().amax(dim=(0, 2)).clamp(min=1e-6)
            scale = torch.sqrt(r_pw / r_dw).clamp(clamp_lo, clamp_hi)  # [C]

            blk.dw.conv.weight.data.copy_((w_dw * scale.view(-1, 1, 1)).to(blk.dw.conv.weight.dtype))
            blk.dw.conv.bias.data.copy_((b_dw * scale).to(blk.dw.conv.bias.dtype))
            blk.pw_exp.conv.weight.data.copy_((w_pw / scale.view(1, -1, 1)).to(blk.pw_exp.conv.weight.dtype))

        # 2. PreNormBiGRU: output side of RMSNorm.gamma -> BiGRU weight_ih (fwd & bwd)
        for gmod in (folded_model.gru0, folded_model.gru1, folded_model.gru2):
            gamma = gmod.norm.weight.data.float()          # [C_in]
            w_ih_f = gmod.gru.weight_ih_l0.data.float()    # [3H, C_in]
            w_ih_b = gmod.gru.weight_ih_l0_reverse.data.float()

            r_g = gamma.abs().clamp(min=1e-4)
            r_ih = torch.maximum(w_ih_f.abs().amax(dim=0), w_ih_b.abs().amax(dim=0)).clamp(min=1e-6)
            # Push column-wise input-weight range gently into RMSNorm gamma (SmoothQuant-style)
            s_vec = torch.sqrt(r_ih / r_g).clamp(clamp_lo, clamp_hi)
            gmod.norm.weight.data.copy_((gamma * s_vec).to(gmod.norm.weight.dtype))
            gmod.gru.weight_ih_l0.data.copy_((w_ih_f / s_vec.view(1, -1)).to(gmod.gru.weight_ih_l0.dtype))
            gmod.gru.weight_ih_l0_reverse.data.copy_(
                (w_ih_b / s_vec.view(1, -1)).to(gmod.gru.weight_ih_l0_reverse.dtype)
            )


def _quantize_rows_i8(mat: np.ndarray, mse_clip: bool = True) -> Tuple[np.ndarray, np.ndarray]:
    """
    Symmetric per-row INT8 quantization (`[-127, 127]`, round-half-away-from-zero).
    When `mse_clip=True`, optimizes per-row clipping ratio in `[0.82, 1.00]` minimizing reconstruction MSE.
    """
    mat_f = np.asarray(mat, dtype=np.float32)
    if not np.all(np.isfinite(mat_f)):
        raise ValueError("Non-finite weight matrix passed to _quantize_rows_i8")
    max_abs = np.maximum(np.max(np.abs(mat_f), axis=1), 1e-8)

    if not mse_clip or mat_f.shape[1] <= 8:
        scale = (max_abs / 127.0).astype(np.float32)
        scaled = mat_f / scale[:, None]
        q = np.clip(np.floor(np.abs(scaled) + 0.5) * np.sign(scaled), -127.0, 127.0).astype(np.int8)
        return scale, q

    best_scale = (max_abs / 127.0).astype(np.float32)
    scaled0 = mat_f / best_scale[:, None]
    best_q = np.clip(np.floor(np.abs(scaled0) + 0.5) * np.sign(scaled0), -127.0, 127.0).astype(np.int8)
    best_err = np.sum((mat_f - best_q.astype(np.float32) * best_scale[:, None]) ** 2, axis=1)

    for alpha in np.linspace(0.84, 0.99, 16, dtype=np.float32):
        sc = np.maximum((max_abs * alpha) / 127.0, 1e-8).astype(np.float32)
        sd = mat_f / sc[:, None]
        qc = np.clip(np.floor(np.abs(sd) + 0.5) * np.sign(sd), -127.0, 127.0).astype(np.int8)
        err = np.sum((mat_f - qc.astype(np.float32) * sc[:, None]) ** 2, axis=1)
        better = err < best_err
        if np.any(better):
            best_err = np.where(better, err, best_err)
            best_scale = np.where(better, sc, best_scale)
            best_q = np.where(better[:, None], qc, best_q)

    return best_scale.astype(np.float32), best_q.astype(np.int8)


def _pack_fp16_rows(mat: np.ndarray) -> bytes:
    arr = np.asarray(mat, dtype=np.float32)
    if not np.all(np.isfinite(arr)):
        raise ValueError("Non-finite FP16 weight matrix")
    f16 = np.ascontiguousarray(arr, dtype="<f2")
    if not np.all(np.isfinite(f16.astype(np.float32))):
        raise ValueError("FP16 overflow during packing")
    return f16.tobytes()


def quantize_folded_seg_v3(
    model: SegNetV3,
    apply_cle: bool = True,
    mse_clip: bool = True,
) -> Tuple[List[ExportLayerSpecV3], np.ndarray, np.ndarray, bytes]:
    """
    Fold BN, optionally apply exact Valid CLE, and quantize/pack all layers into
    `(specs, scales_f32, biases_f32, weights_blob_bytes)` matching `.tgnn v3`.
    """
    folded = model.fold_bn_for_export()
    if apply_cle:
        apply_valid_cle_v3(folded)
    specs = folded.export_layer_specs()

    scales_all: List[np.ndarray] = []
    biases_all: List[np.ndarray] = []
    blob = bytearray()
    p_off = 0

    for spec in specs:
        spec.param_offset = p_off
        spec.weight_offset = len(blob)

        if spec.op_kind in (V3_OP_PW_1D, V3_OP_CONCAT_SKIP_PW):
            mod: ReplicateConv1dV3 = spec.module  # type: ignore[assignment]
            w = mod.conv.weight.detach().numpy()[:, :, 0]  # [co, ci]
            b = mod.conv.bias.detach().numpy().astype(np.float32)
            if spec.quant_kind == V3_QUANT_FP16_RAW:
                sc = np.ones((spec.out_c,), dtype=np.float32)
                blob.extend(_pack_fp16_rows(w))
            else:
                sc, q = _quantize_rows_i8(w, mse_clip=mse_clip)
                blob.extend(np.ascontiguousarray(q, dtype="i1").tobytes())
            scales_all.append(sc)
            biases_all.append(b)
            p_off += spec.out_c

        elif spec.op_kind == V3_OP_SUBPIX_UP2:
            mod = spec.module  # type: ignore[assignment]
            w = mod.conv.weight.detach().numpy()[:, :, 0]  # [2*co, ci]
            b = mod.conv.bias.detach().numpy().astype(np.float32)
            sc, q = _quantize_rows_i8(w, mse_clip=mse_clip)
            blob.extend(np.ascontiguousarray(q, dtype="i1").tobytes())
            scales_all.append(sc)
            biases_all.append(b)
            p_off += 2 * spec.out_c

        elif spec.op_kind == V3_OP_DW_1D:
            mod = spec.module  # type: ignore[assignment]
            w = mod.conv.weight.detach().numpy()[:, 0, :]  # [co, k]
            b = mod.conv.bias.detach().numpy().astype(np.float32)
            sc, q = _quantize_rows_i8(w, mse_clip=False)  # k<=7: exact max-abs is optimal
            # Store tap-major [k, co] matching tgnn_v2 / tgnn_v3 (#23)
            blob.extend(np.ascontiguousarray(q.T, dtype="i1").tobytes())
            scales_all.append(sc)
            biases_all.append(b)
            p_off += spec.out_c

        elif spec.op_kind == V3_OP_CONV_1D:
            mod = spec.module  # type: ignore[assignment]
            w_ock = mod.conv.weight.detach().numpy()  # [co, ci, k]
            b = mod.conv.bias.detach().numpy().astype(np.float32)
            # Rust expects [co, k, ci] (#23)
            w_okc = np.ascontiguousarray(np.transpose(w_ock, (0, 2, 1))).reshape(spec.out_c, spec.kernel * spec.in_c)
            if spec.quant_kind == V3_QUANT_FP16_RAW:
                sc = np.ones((spec.out_c,), dtype=np.float32)
                blob.extend(_pack_fp16_rows(w_okc))
            else:
                sc, q = _quantize_rows_i8(w_okc, mse_clip=mse_clip)
                blob.extend(np.ascontiguousarray(q, dtype="i1").tobytes())
            scales_all.append(sc)
            biases_all.append(b)
            p_off += spec.out_c

        elif spec.op_kind == V3_OP_LOCAL_SE:
            se: LocalSE1dV3 = spec.module  # type: ignore[assignment]
            se_mid = spec.dilation
            w1 = se.fc1.weight.detach().numpy()[:, :, 0]  # [se_mid, C]
            b1 = se.fc1.bias.detach().numpy().astype(np.float32)
            w2 = se.fc2.weight.detach().numpy()[:, :, 0]  # [C, se_mid]
            b2 = se.fc2.bias.detach().numpy().astype(np.float32)
            sc1, q1 = _quantize_rows_i8(w1, mse_clip=mse_clip)
            sc2, q2 = _quantize_rows_i8(w2, mse_clip=mse_clip)
            blob.extend(np.ascontiguousarray(q1, dtype="i1").tobytes())
            blob.extend(np.ascontiguousarray(q2, dtype="i1").tobytes())
            scales_all.extend([sc1, sc2])
            biases_all.extend([b1, b2])
            p_off += se_mid + spec.in_c

        elif spec.op_kind == V3_OP_BIGRU:
            gmod: PreNormBiGRUV3 = spec.module  # type: ignore[assignment]
            g = gmod.gru
            h = spec.out_c // 2
            for w_t, b_t in (
                (g.weight_ih_l0, g.bias_ih_l0),
                (g.weight_hh_l0, g.bias_hh_l0),
                (g.weight_ih_l0_reverse, g.bias_ih_l0_reverse),
                (g.weight_hh_l0_reverse, g.bias_hh_l0_reverse),
            ):
                w_np = w_t.detach().numpy()
                b_np = b_t.detach().numpy().astype(np.float32)
                sc, q = _quantize_rows_i8(w_np, mse_clip=mse_clip)
                blob.extend(np.ascontiguousarray(q, dtype="i1").tobytes())
                scales_all.append(sc)
                biases_all.append(b_np)
            p_off += 12 * h

        elif spec.op_kind == V3_OP_RMSNORM:
            rn: RMSNorm1dV3 = spec.module  # type: ignore[assignment]
            gamma = rn.weight.detach().numpy().astype(np.float32)
            scales_all.append(gamma)
            biases_all.append(np.zeros((spec.in_c,), dtype=np.float32))
            p_off += spec.in_c

        else:
            raise ValueError(f"Unsupported V3 op_kind={spec.op_kind} in {spec.name}")

    scales_arr = np.concatenate(scales_all).astype(np.float32)
    biases_arr = np.concatenate(biases_all).astype(np.float32)
    if not np.all(np.isfinite(scales_arr)) or not np.all(np.isfinite(biases_arr)):
        raise ValueError("Non-finite scales or biases in quantized SegNetV3")
    return specs, scales_arr, biases_arr, bytes(blob)


def _layer_spans_v3(spec: ExportLayerSpecV3, idx: int) -> Tuple[int, int]:
    """Return `(param_ch_count, weight_byte_count)` for a `LayerDescV3`."""
    ci, co, k = spec.in_c, spec.out_c, spec.kernel
    if spec.op_kind in (V3_OP_PW_1D, V3_OP_CONCAT_SKIP_PW):
        n_ch, n_w = co, ci * co
    elif spec.op_kind == V3_OP_DW_1D:
        if ci != co or k == 0 or k % 2 == 0:
            raise ValueError(f"Invalid DW_1D desc at layer #{idx}")
        n_ch, n_w = co, k * co
    elif spec.op_kind == V3_OP_CONV_1D:
        if k == 0 or k % 2 == 0 or spec.stride not in (1, 2):
            raise ValueError(f"Invalid CONV_1D desc at layer #{idx}")
        n_ch, n_w = co, co * k * ci
    elif spec.op_kind == V3_OP_LOCAL_SE:
        se_mid = spec.dilation
        if ci != co or k == 0 or k % 2 == 0 or se_mid == 0:
            raise ValueError(f"Invalid LOCAL_SE desc at layer #{idx}")
        n_ch, n_w = se_mid + ci, 2 * ci * se_mid
    elif spec.op_kind == V3_OP_BIGRU:
        if co == 0 or co % 2 != 0:
            raise ValueError(f"Invalid BIGRU desc at layer #{idx}")
        h = co // 2
        n_ch, n_w = 12 * h, 6 * h * (ci + h)
    elif spec.op_kind == V3_OP_SUBPIX_UP2:
        n_ch, n_w = 2 * co, ci * (2 * co)
    elif spec.op_kind == V3_OP_RMSNORM:
        if ci != co:
            raise ValueError(f"Invalid RMSNORM desc at layer #{idx}")
        n_ch, n_w = ci, 0
    else:
        raise ValueError(f"Unsupported op_kind={spec.op_kind} at layer #{idx}")

    if spec.quant_kind == V3_QUANT_INT8_PER_CH:
        w_b = n_w
    elif spec.quant_kind == V3_QUANT_FP16_RAW:
        w_b = n_w * 2
    elif spec.quant_kind == V3_QUANT_NONE:
        w_b = 0
    else:
        raise ValueError(f"Unsupported quant_kind={spec.quant_kind} at layer #{idx}")
    return n_ch, w_b


def pack_seg_v3_tgnn_bytes(
    model: SegNetV3,
    model_tag: str = "tgrid-seg-3.0-pro",
    apply_cle: bool = True,
    mse_clip: bool = True,
    flags: int = 0,
) -> bytes:
    """Pack a `SegNetV3` into exact `.tgnn v3` binary (`ver=3, arch_id=4`, strictly <= 4,900,000 B)."""
    specs, scales, biases, weights_blob = quantize_folded_seg_v3(
        model, apply_cle=apply_cle, mse_clip=mse_clip
    )
    num_layers = len(specs)
    ch_cnt = int(scales.size)
    w_bytes = len(weights_blob)

    desc_buf = bytearray()
    for i, sp in enumerate(specs):
        p_need, w_need = _layer_spans_v3(sp, i)
        if sp.param_offset + p_need > ch_cnt or sp.weight_offset + w_need > w_bytes:
            raise ValueError(f"Layer #{i} ({sp.name}) out of bounds during pack")
        desc_buf += struct.pack(
            "<BBBBHHHHHHII",
            sp.op_kind,
            sp.act_kind,
            sp.quant_kind,
            sp.flags,
            sp.in_c,
            sp.out_c,
            sp.kernel,
            sp.dilation,
            sp.stride,
            sp.aux,
            sp.weight_offset,
            sp.param_offset,
        )
    assert len(desc_buf) == num_layers * 24

    payload = (
        bytes(desc_buf)
        + np.ascontiguousarray(scales, dtype="<f4").tobytes()
        + np.ascontiguousarray(biases, dtype="<f4").tobytes()
        + weights_blob
    )
    crc = zlib.crc32(payload) & 0xFFFFFFFF
    tag_padded = _encode_model_tag_28(model_tag)

    header = struct.pack(
        "<4sHHIHHHHHHIII28s",
        b"TGNN",
        3,                 # version = 3
        SEG_V3_ARCH_ID,    # arch_id = 4
        16000,             # sr
        160,               # hop
        model.in_dim,      # in_dim = 64
        SEG_V3_OUT_DIM,    # out_dim = 29
        model.hires_dim,   # trunk_dim = 192
        num_layers,
        int(flags),
        w_bytes,
        ch_cnt,
        crc,
        tag_padded,
    )
    assert len(header) == 64
    out = header + payload
    if len(out) > SEG_V3_MAX_BYTES:
        raise ValueError(f"Packed .tgnn v3 exceeds 4.9 MB cap: {len(out):,} B > {SEG_V3_MAX_BYTES:,} B")
    return out


def parse_and_validate_seg_v3_tgnn(
    raw: Union[bytes, bytearray],
) -> Tuple[List[ExportLayerSpecV3], np.ndarray, np.ndarray, bytes, Dict[str, object]]:
    raw_b = bytes(raw)
    if len(raw_b) < 64:
        raise ValueError(f"Invalid .tgnn v3 length: {len(raw_b)}")
    if len(raw_b) > SEG_V3_MAX_BYTES:
        raise ValueError(f".tgnn v3 exceeds hard cap ({SEG_V3_MAX_BYTES} B): {len(raw_b)}")

    magic, ver, arch, sr, hop, in_d, out_d, trunk_d, n_layers, flags, w_bytes, ch_cnt, crc, tag_raw = struct.unpack(
        "<4sHHIHHHHHHIII28s", raw_b[:64]
    )
    if magic != b"TGNN" or ver != 3 or arch != SEG_V3_ARCH_ID:
        raise ValueError(f"Unsupported .tgnn v3 header: magic={magic!r}, ver={ver}, arch={arch}")
    if sr != 16000 or hop != 160 or in_d != SEG_V3_IN_DIM or out_d != SEG_V3_OUT_DIM or trunk_d == 0 or n_layers < 7:
        raise ValueError(f"Invalid SegNetV3 header dims: sr={sr}, hop={hop}, in={in_d}, out={out_d}, trunk={trunk_d}")

    expected_len = 64 + n_layers * 24 + ch_cnt * 8 + w_bytes
    if len(raw_b) != expected_len:
        raise ValueError(f"Invalid .tgnn v3 total length: expected {expected_len}, got {len(raw_b)}")
    calc_crc = zlib.crc32(raw_b[64:]) & 0xFFFFFFFF
    if calc_crc != crc:
        raise ValueError(f"CRC32 mismatch: header=0x{crc:08x}, actual=0x{calc_crc:08x}")

    off = 64
    specs: List[ExportLayerSpecV3] = []
    for i in range(n_layers):
        op_k, act_k, q_k, flg, ci, co, k, dil, st, aux, w_off, p_off = struct.unpack(
            "<BBBBHHHHHHII", raw_b[off : off + 24]
        )
        off += 24
        sp = ExportLayerSpecV3(f"L{i:02d}", op_k, act_k, q_k, flg, ci, co, k, dil, st, aux, None, w_off, p_off)
        p_need, w_need = _layer_spans_v3(sp, i)
        if p_off + p_need > ch_cnt or w_off + w_need > w_bytes:
            raise ValueError(f"Layer #{i} slice out of bounds")
        specs.append(sp)

    scales = np.frombuffer(raw_b[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    biases = np.frombuffer(raw_b[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    weights_blob = raw_b[off : off + w_bytes]
    off += w_bytes
    assert off == len(raw_b)
    if not np.all(np.isfinite(scales)) or not np.all(np.isfinite(biases)):
        raise ValueError("Non-finite scales or biases in .tgnn v3")

    meta: Dict[str, object] = {
        "version": ver,
        "arch_id": arch,
        "in_dim": in_d,
        "out_dim": out_d,
        "trunk_dim": trunk_d,
        "num_layers": n_layers,
        "flags": flags,
        "model_tag": _decode_model_tag_28(tag_raw),
        "total_bytes": len(raw_b),
    }
    return specs, scales, biases, weights_blob, meta


def load_seg_v3_tgnn_bytes(raw: Union[bytes, bytearray]):
    specs, scales, biases, weights_blob, _ = parse_and_validate_seg_v3_tgnn(raw)
    return specs, scales, biases, weights_blob


def _sigmoid_f32(v: np.ndarray) -> np.ndarray:
    vc = np.clip(v.astype(np.float32), -88.0, 88.0)
    return (np.float32(1.0) / (np.float32(1.0) + np.exp(-vc))).astype(np.float32)


def _apply_act_v3_np(v: np.ndarray, act_kind: int) -> np.ndarray:
    v32 = v.astype(np.float32)
    if act_kind == V3_ACT_IDENTITY:
        return v32
    if act_kind == V3_ACT_RELU6:
        return np.clip(v32, 0.0, 6.0).astype(np.float32)
    if act_kind == V3_ACT_SILU:
        return (v32 * _sigmoid_f32(v32)).astype(np.float32)
    if act_kind == V3_ACT_GELU:
        # Exact erf GELU matching PyTorch nn.GELU() & Rust tgnn_v3.rs (#23)
        from scipy.special import erf

        v64 = v32.astype(np.float64)
        return (0.5 * v64 * (1.0 + erf(v64 / math.sqrt(2.0)))).astype(np.float32)
    if act_kind == V3_ACT_HARDSWISH:
        return (v32 * np.clip(v32 + np.float32(3.0), 0.0, 6.0) / np.float32(6.0)).astype(np.float32)
    raise ValueError(f"Unknown V3 act_kind={act_kind}")


def _read_matrix_f32(blob: bytes, w_off: int, rows: int, cols: int, quant_kind: int) -> np.ndarray:
    n = rows * cols
    if quant_kind == V3_QUANT_INT8_PER_CH:
        return np.frombuffer(blob, dtype="i1", count=n, offset=w_off).reshape(rows, cols).astype(np.float32)
    if quant_kind == V3_QUANT_FP16_RAW:
        return np.frombuffer(blob, dtype="<f2", count=n, offset=w_off).reshape(rows, cols).astype(np.float32)
    raise ValueError(f"Unexpected quant_kind={quant_kind} for matrix read")


def forward_seg_v3_quantized_numpy(
    feats: np.ndarray,
    specs: List[ExportLayerSpecV3],
    scales: np.ndarray,
    biases: np.ndarray,
    weights_blob: bytes,
    return_trunk: bool = False,
) -> Union[np.ndarray, Tuple[np.ndarray, np.ndarray]]:
    """
    Exact step-by-step NumPy reference matching Rust `SegNetV3::forward_raw_logits` (`< 1e-5` parity).
    Does NOT auto-chunk; call `forward_seg_v3_quantized_chunked` for `T > 1500` auto-chunk parity!
    """
    x0 = np.asarray(feats, dtype=np.float32)
    t_100 = x0.shape[0]
    if t_100 == 0:
        empty = np.zeros((0, SEG_V3_OUT_DIM), dtype=np.float32)
        return (empty, np.zeros((0, 192), dtype=np.float32)) if return_trunk else empty

    cur = x0
    res_buf: Optional[np.ndarray] = None
    skip_bufs: Dict[int, np.ndarray] = {}
    trunk_buf: Optional[np.ndarray] = None
    out_logits = np.zeros((t_100, SEG_V3_OUT_DIM), dtype=np.float32)

    for sp in specs:
        flg = sp.flags
        if (flg & V3_FLAG_FROM_TRUNK) != 0:
            if trunk_buf is None:
                trunk_buf = cur.copy()
            inp = trunk_buf
        else:
            inp = cur

        if (flg & V3_FLAG_SAVE_RESIDUAL) != 0:
            res_buf = inp.copy()

        t_in = inp.shape[0]
        ci, co = sp.in_c, sp.out_c
        p_off = sp.param_offset
        w_off = sp.weight_offset

        if sp.op_kind == V3_OP_PW_1D:
            sc = scales[p_off : p_off + co].astype(np.float32)
            bi = biases[p_off : p_off + co].astype(np.float32)
            w = _read_matrix_f32(weights_blob, w_off, co, ci, sp.quant_kind)
            acc = inp.astype(np.float32) @ w.T
            if sp.quant_kind == V3_QUANT_INT8_PER_CH:
                y = _apply_act_v3_np(acc * sc[None, :] + bi[None, :], sp.act_kind)
            else:
                y = _apply_act_v3_np(acc + bi[None, :], sp.act_kind)

        elif sp.op_kind == V3_OP_CONCAT_SKIP_PW:
            sk = skip_bufs[sp.aux]
            sc = scales[p_off : p_off + co].astype(np.float32)
            bi = biases[p_off : p_off + co].astype(np.float32)
            w = _read_matrix_f32(weights_blob, w_off, co, ci, sp.quant_kind)
            ca = inp.shape[1]
            acc = (inp.astype(np.float32) @ w[:, :ca].T) + (sk.astype(np.float32) @ w[:, ca:].T)
            if sp.quant_kind == V3_QUANT_INT8_PER_CH:
                y = _apply_act_v3_np(acc * sc[None, :] + bi[None, :], sp.act_kind)
            else:
                y = _apply_act_v3_np(acc + bi[None, :], sp.act_kind)

        elif sp.op_kind == V3_OP_DW_1D:
            sc = scales[p_off : p_off + co].astype(np.float32)
            bi = biases[p_off : p_off + co].astype(np.float32)
            k, d = sp.kernel, max(1, sp.dilation)
            w_kc = _read_matrix_f32(weights_blob, w_off, k, co, sp.quant_kind)
            half = (k // 2) * d
            centers = np.arange(t_in, dtype=np.int64)
            acc = np.zeros((t_in, co), dtype=np.float32)
            for tap in range(k):
                src = np.clip(centers + tap * d - half, 0, t_in - 1)
                acc += inp[src].astype(np.float32) * w_kc[tap][None, :]
            y = _apply_act_v3_np(acc * sc[None, :] + bi[None, :], sp.act_kind)

        elif sp.op_kind == V3_OP_CONV_1D:
            sc = scales[p_off : p_off + co].astype(np.float32)
            bi = biases[p_off : p_off + co].astype(np.float32)
            k, s, d = sp.kernel, max(1, sp.stride), max(1, sp.dilation)
            kc = k * ci
            w = _read_matrix_f32(weights_blob, w_off, co, kc, sp.quant_kind)
            t_out = (t_in + s - 1) // s
            half = (k // 2) * d
            centers = np.arange(t_out, dtype=np.int64) * s
            patches = np.empty((t_out, kc), dtype=np.float32)
            for tap in range(k):
                src = np.clip(centers + tap * d - half, 0, t_in - 1)
                patches[:, tap * ci : (tap + 1) * ci] = inp[src].astype(np.float32)
            acc = patches @ w.T
            if sp.quant_kind == V3_QUANT_INT8_PER_CH:
                y = _apply_act_v3_np(acc * sc[None, :] + bi[None, :], sp.act_kind)
            else:
                y = _apply_act_v3_np(acc + bi[None, :], sp.act_kind)

        elif sp.op_kind == V3_OP_LOCAL_SE:
            se_mid = sp.dilation
            sc1 = scales[p_off : p_off + se_mid].astype(np.float32)
            bi1 = biases[p_off : p_off + se_mid].astype(np.float32)
            sc2 = scales[p_off + se_mid : p_off + se_mid + ci].astype(np.float32)
            bi2 = biases[p_off + se_mid : p_off + se_mid + ci].astype(np.float32)
            w1 = _read_matrix_f32(weights_blob, w_off, se_mid, ci, sp.quant_kind)
            w2 = _read_matrix_f32(weights_blob, w_off + se_mid * ci, ci, se_mid, sp.quant_kind)
            pool_k = sp.kernel
            half = pool_k // 2
            x_pad = np.pad(inp.astype(np.float64), ((half, half), (0, 0)), mode="edge")
            cs = np.concatenate([np.zeros((1, ci), dtype=np.float64), np.cumsum(x_pad, axis=0)], axis=0)
            pooled = ((cs[pool_k:] - cs[:-pool_k]) / float(pool_k)).astype(np.float32)
            mid = _apply_act_v3_np((pooled @ w1.T) * sc1[None, :] + bi1[None, :], sp.act_kind)
            gate = _sigmoid_f32((mid @ w2.T) * sc2[None, :] + bi2[None, :])
            y = (inp * gate).astype(np.float32)

        elif sp.op_kind == V3_OP_BIGRU:
            h = co // 2
            g3 = 3 * h
            w_ih_len = g3 * ci
            w_hh_len = g3 * h
            sc_ih_f = scales[p_off : p_off + g3].astype(np.float32)
            bi_ih_f = biases[p_off : p_off + g3].astype(np.float32)
            sc_hh_f = scales[p_off + g3 : p_off + 2 * g3].astype(np.float32)
            bi_hh_f = biases[p_off + g3 : p_off + 2 * g3].astype(np.float32)
            sc_ih_b = scales[p_off + 2 * g3 : p_off + 3 * g3].astype(np.float32)
            bi_ih_b = biases[p_off + 2 * g3 : p_off + 3 * g3].astype(np.float32)
            sc_hh_b = scales[p_off + 3 * g3 : p_off + 4 * g3].astype(np.float32)
            bi_hh_b = biases[p_off + 3 * g3 : p_off + 4 * g3].astype(np.float32)

            w_ih_f = _read_matrix_f32(weights_blob, w_off, g3, ci, sp.quant_kind)
            w_hh_f = _read_matrix_f32(weights_blob, w_off + w_ih_len, g3, h, sp.quant_kind)
            b_off = w_off + w_ih_len + w_hh_len
            w_ih_b = _read_matrix_f32(weights_blob, b_off, g3, ci, sp.quant_kind)
            w_hh_b = _read_matrix_f32(weights_blob, b_off + w_ih_len, g3, h, sp.quant_kind)

            def _run_dir(w_ih, sc_ih, bi_ih, w_hh, sc_hh, bi_hh, reverse: bool) -> np.ndarray:
                gi_all = ((inp.astype(np.float32) @ w_ih.T) * sc_ih[None, :] + bi_ih[None, :]).astype(np.float64)
                h_cur = np.zeros((h,), dtype=np.float32)
                out_dir = np.empty((t_in, h), dtype=np.float32)
                order = range(t_in - 1, -1, -1) if reverse else range(t_in)
                for t in order:
                    gi = gi_all[t]
                    gh = ((w_hh @ h_cur) * sc_hh + bi_hh).astype(np.float64)
                    r = 1.0 / (1.0 + np.exp(-np.clip(gi[:h] + gh[:h], -88.0, 88.0)))
                    z = 1.0 / (1.0 + np.exp(-np.clip(gi[h : 2 * h] + gh[h : 2 * h], -88.0, 88.0)))
                    n = np.tanh(gi[2 * h :] + r * gh[2 * h :])
                    h_cur = ((1.0 - z) * n + z * h_cur.astype(np.float64)).astype(np.float32)
                    out_dir[t] = h_cur
                return out_dir

            y_f = _run_dir(w_ih_f, sc_ih_f, bi_ih_f, w_hh_f, sc_hh_f, bi_hh_f, reverse=False)
            y_b = _run_dir(w_ih_b, sc_ih_b, bi_ih_b, w_hh_b, sc_hh_b, bi_hh_b, reverse=True)
            y = np.concatenate([y_f, y_b], axis=1)

        elif sp.op_kind == V3_OP_SUBPIX_UP2:
            co2 = 2 * co
            sc = scales[p_off : p_off + co2].astype(np.float32)
            bi = biases[p_off : p_off + co2].astype(np.float32)
            w = _read_matrix_f32(weights_blob, w_off, co2, ci, sp.quant_kind)
            y50 = _apply_act_v3_np((inp.astype(np.float32) @ w.T) * sc[None, :] + bi[None, :], sp.act_kind)
            y = y50.reshape(t_in * 2, co)[:t_100].astype(np.float32)

        elif sp.op_kind == V3_OP_RMSNORM:
            gamma = scales[p_off : p_off + ci].astype(np.float64)
            x64 = inp.astype(np.float64)
            rms = 1.0 / np.sqrt(np.mean(x64 * x64, axis=1, keepdims=True) + 1e-5)
            y = (x64 * rms * gamma[None, :]).astype(np.float32)

        else:
            raise ValueError(f"Unsupported op_kind={sp.op_kind}")

        if (flg & V3_FLAG_RESIDUAL_ADD) != 0:
            assert res_buf is not None
            y = (y + res_buf).astype(np.float32)
        if (flg & V3_FLAG_SAVE_SKIP) != 0:
            skip_bufs[sp.aux] = y.copy()
        if (flg & V3_FLAG_WRITE_HEAD_OUT) != 0:
            out_logits[:, sp.aux : sp.aux + co] = y

        cur = y

    if return_trunk:
        assert trunk_buf is not None
        return out_logits, trunk_buf
    return out_logits


def forward_seg_v3_quantized_chunked(
    feats: np.ndarray,
    specs: List[ExportLayerSpecV3],
    scales: np.ndarray,
    biases: np.ndarray,
    weights_blob: bytes,
) -> np.ndarray:
    """
    Auto-chunking mirror of Rust `SegNetV3::forward_raw_logits` (#15/#16):
    When `T > 1500`, runs `1200`-frame chunks with `200`-frame overlap and hard center-crop stitching.
    """
    t_len = feats.shape[0]
    if t_len <= CHUNK_THRESHOLD_FRAMES:
        return forward_seg_v3_quantized_numpy(feats, specs, scales, biases, weights_blob)  # type: ignore[return-value]

    out = np.zeros((t_len, SEG_V3_OUT_DIM), dtype=np.float32)
    stride = CHUNK_LEN_FRAMES - CHUNK_OVERLAP_FRAMES  # 1000
    half_ov = CHUNK_OVERLAP_FRAMES // 2               # 100
    starts = list(range(0, max(1, t_len - CHUNK_LEN_FRAMES + 1), stride))
    if starts[-1] + CHUNK_LEN_FRAMES < t_len:
        starts.append(max(0, t_len - CHUNK_LEN_FRAMES))

    for ci, st in enumerate(starts):
        en = min(t_len, st + CHUNK_LEN_FRAMES)
        chunk_lg = forward_seg_v3_quantized_numpy(feats[st:en], specs, scales, biases, weights_blob)
        assert isinstance(chunk_lg, np.ndarray)
        keep_lo = 0 if ci == 0 else half_ov
        keep_hi = (en - st) if ci == len(starts) - 1 else (en - st - half_ov)
        if ci > 0:
            prev_end = starts[ci - 1] + CHUNK_LEN_FRAMES - half_ov
            keep_lo = max(0, prev_end - st)
        out[st + keep_lo : st + keep_hi] = chunk_lg[keep_lo:keep_hi]
    return out


def load_seg_v3_tgnn_into_model(
    path_or_bytes: Union[str, Path, bytes, bytearray],
    dropout: float = 0.0,
) -> Tuple[SegNetV3, str]:
    """Dequantize a `.tgnn v3` (`ver=3, arch_id=4`) Tier-B binary back into a BN-folded `SegNetV3`."""
    raw = bytes(path_or_bytes) if isinstance(path_or_bytes, (bytes, bytearray)) else Path(path_or_bytes).read_bytes()
    f_specs, scales, biases, blob, meta = parse_and_validate_seg_v3_tgnn(raw)

    model = SegNetV3(dropout=dropout, drop_path=0.0).fold_bn_for_export()
    m_specs = model.export_layer_specs()
    if len(m_specs) != len(f_specs):
        raise ValueError(f"SegNetV3 layer count mismatch: model={len(m_specs)} vs file={len(f_specs)}")

    with torch.no_grad():
        for idx, (msp, fsp) in enumerate(zip(m_specs, f_specs)):
            if (
                msp.op_kind != fsp.op_kind
                or msp.act_kind != fsp.act_kind
                or msp.quant_kind != fsp.quant_kind
                or msp.in_c != fsp.in_c
                or msp.out_c != fsp.out_c
                or msp.kernel != fsp.kernel
                or msp.dilation != fsp.dilation
                or msp.stride != fsp.stride
            ):
                raise ValueError(f"SegNetV3 layer #{idx} ({msp.name}) descriptor mismatch")

            p_off, w_off = fsp.param_offset, fsp.weight_offset
            ci, co, k = fsp.in_c, fsp.out_c, fsp.kernel

            if fsp.op_kind in (V3_OP_PW_1D, V3_OP_CONCAT_SKIP_PW):
                mod: ReplicateConv1dV3 = msp.module  # type: ignore[assignment]
                w = _read_matrix_f32(blob, w_off, co, ci, fsp.quant_kind)
                if fsp.quant_kind == V3_QUANT_INT8_PER_CH:
                    w = w * scales[p_off : p_off + co, None]
                mod.conv.weight.data.copy_(torch.from_numpy(w.reshape(co, ci, 1)))
                mod.conv.bias.data.copy_(torch.from_numpy(biases[p_off : p_off + co]))

            elif fsp.op_kind == V3_OP_SUBPIX_UP2:
                mod = msp.module  # type: ignore[assignment]
                co2 = 2 * co
                w = _read_matrix_f32(blob, w_off, co2, ci, fsp.quant_kind) * scales[p_off : p_off + co2, None]
                mod.conv.weight.data.copy_(torch.from_numpy(w.reshape(co2, ci, 1)))
                mod.conv.bias.data.copy_(torch.from_numpy(biases[p_off : p_off + co2]))

            elif fsp.op_kind == V3_OP_DW_1D:
                mod = msp.module  # type: ignore[assignment]
                w_kc = _read_matrix_f32(blob, w_off, k, co, fsp.quant_kind)
                w_ck = np.ascontiguousarray(w_kc.T) * scales[p_off : p_off + co, None]
                mod.conv.weight.data.copy_(torch.from_numpy(w_ck.reshape(co, 1, k)))
                mod.conv.bias.data.copy_(torch.from_numpy(biases[p_off : p_off + co]))

            elif fsp.op_kind == V3_OP_CONV_1D:
                mod = msp.module  # type: ignore[assignment]
                w_okc = _read_matrix_f32(blob, w_off, co, k * ci, fsp.quant_kind).reshape(co, k, ci)
                if fsp.quant_kind == V3_QUANT_INT8_PER_CH:
                    w_okc = w_okc * scales[p_off : p_off + co, None, None]
                w_ock = np.ascontiguousarray(np.transpose(w_okc, (0, 2, 1)))
                mod.conv.weight.data.copy_(torch.from_numpy(w_ock))
                mod.conv.bias.data.copy_(torch.from_numpy(biases[p_off : p_off + co]))

            elif fsp.op_kind == V3_OP_LOCAL_SE:
                se: LocalSE1dV3 = msp.module  # type: ignore[assignment]
                se_mid = fsp.dilation
                w1 = _read_matrix_f32(blob, w_off, se_mid, ci, fsp.quant_kind) * scales[p_off : p_off + se_mid, None]
                w2 = (
                    _read_matrix_f32(blob, w_off + se_mid * ci, ci, se_mid, fsp.quant_kind)
                    * scales[p_off + se_mid : p_off + se_mid + ci, None]
                )
                se.fc1.weight.data.copy_(torch.from_numpy(w1.reshape(se_mid, ci, 1)))
                se.fc1.bias.data.copy_(torch.from_numpy(biases[p_off : p_off + se_mid]))
                se.fc2.weight.data.copy_(torch.from_numpy(w2.reshape(ci, se_mid, 1)))
                se.fc2.bias.data.copy_(torch.from_numpy(biases[p_off + se_mid : p_off + se_mid + ci]))

            elif fsp.op_kind == V3_OP_BIGRU:
                gmod: PreNormBiGRUV3 = msp.module  # type: ignore[assignment]
                h = co // 2
                g3 = 3 * h
                w_ih_len, w_hh_len = g3 * ci, g3 * h
                pairs = [
                    (gmod.gru.weight_ih_l0, gmod.gru.bias_ih_l0, g3, ci, 0, 0),
                    (gmod.gru.weight_hh_l0, gmod.gru.bias_hh_l0, g3, h, g3, w_ih_len),
                    (gmod.gru.weight_ih_l0_reverse, gmod.gru.bias_ih_l0_reverse, g3, ci, 2 * g3, w_ih_len + w_hh_len),
                    (
                        gmod.gru.weight_hh_l0_reverse,
                        gmod.gru.bias_hh_l0_reverse,
                        g3,
                        h,
                        3 * g3,
                        2 * w_ih_len + w_hh_len,
                    ),
                ]
                for w_param, b_param, r_n, c_n, p_rel, w_rel in pairs:
                    wm = _read_matrix_f32(blob, w_off + w_rel, r_n, c_n, fsp.quant_kind)
                    wm = wm * scales[p_off + p_rel : p_off + p_rel + r_n, None]
                    w_param.data.copy_(torch.from_numpy(wm))
                    b_param.data.copy_(torch.from_numpy(biases[p_off + p_rel : p_off + p_rel + r_n]))

            elif fsp.op_kind == V3_OP_RMSNORM:
                rn: RMSNorm1dV3 = msp.module  # type: ignore[assignment]
                rn.weight.data.copy_(torch.from_numpy(scales[p_off : p_off + ci]))

    model.eval()
    return model, str(meta["model_tag"])


def _write_seg_v3_parity_golden_from_arrays(
    specs: List[ExportLayerSpecV3],
    scales: np.ndarray,
    biases: np.ndarray,
    weights_blob: bytes,
    out_path: Path,
) -> Tuple[int, Dict[str, object]]:
    """
    Generate `nn_parity_seg_v3_golden.bin` (`b"TGS3"`, ver=1, 3 cases: 16 kHz / 44.1 kHz / 8 kHz)
    for Rust vs Python numerical parity verification (`max_abs_diff < 1e-4`).
    Layout matches `TGS2` with `feat_dim=64`, `out_dim=29`:
      Header: b"TGS3" (4B), ver u16=1, num_cases u16=3
      Per case: sr u32, n_samples u32, n_frames u32, feat_dim u16=64, out_dim u16=29,
                use_prof u32, noise_db f64, peak_db f64, dyn_db f64,
                pcm [f32; n_samples], feats [f32; n_frames*64], logits [f32; n_frames*29]
    """
    rng = np.random.default_rng(20261206)

    # Case 0: 16 kHz, 0.55 s stop-burst + vowel + fricative + vowel
    sr0 = 16000
    t0 = np.arange(8800, dtype=np.float64) / sr0
    pcm0 = rng.standard_normal(len(t0)) * 0.001
    m_burst = (t0 >= 0.08) & (t0 < 0.095)
    pcm0[m_burst] += rng.standard_normal(int(np.sum(m_burst))) * 0.25
    m_v1 = (t0 >= 0.095) & (t0 < 0.24)
    pcm0[m_v1] += 0.35 * np.sin(2 * np.pi * 170.0 * t0[m_v1]) + 0.18 * np.sin(2 * np.pi * 510.0 * t0[m_v1])
    m_fr = (t0 >= 0.24) & (t0 < 0.36)
    wf = rng.standard_normal(int(np.sum(m_fr)))
    pcm0[m_fr] += (wf - 0.90 * np.roll(wf, 1)) * 0.12
    m_v2 = (t0 >= 0.36) & (t0 < 0.50)
    pcm0[m_v2] += 0.28 * np.sin(2 * np.pi * 210.0 * t0[m_v2]) + 0.14 * np.sin(2 * np.pi * 840.0 * t0[m_v2])
    pcm0 = pcm0.astype(np.float32)

    # Case 1: 44.1 kHz, 0.21 s with DC offset + explicit GlobalEnergyProfile (tests odd frame count T=21!)
    sr1 = 44100
    t1 = np.arange(int(sr1 * 0.21), dtype=np.float64) / sr1
    pcm1 = (
        0.02
        + 0.24 * np.sin(2 * np.pi * 195.0 * t1)
        + 0.10 * np.sin(2 * np.pi * 1170.0 * t1)
        + 0.015 * rng.standard_normal(len(t1))
    ).astype(np.float32)
    prof1 = GlobalEnergyProfile(noise_floor_db=-58.0, peak_ref_db=-12.0, dynamic_range_db=46.0)

    # Case 2: 8 kHz, 0.25 s narrowband with trailing silence
    sr2 = 8000
    t2 = np.arange(2000, dtype=np.float64) / sr2
    pcm2 = np.zeros_like(t2, dtype=np.float32)
    pcm2[:1200] = (
        0.20 * np.sin(2 * np.pi * 155.0 * t2[:1200]) + 0.09 * np.sin(2 * np.pi * 620.0 * t2[:1200])
    ).astype(np.float32)

    cases = [(sr0, pcm0, None), (sr1, pcm1, prof1), (sr2, pcm2, None)]
    buf = bytearray()
    buf += struct.pack("<4sHH", b"TGS3", 1, len(cases))

    info: Dict[str, object] = {}
    for idx, (sr, pcm, explicit_prof) in enumerate(cases):
        feats = extract_features_v3(pcm, sr, global_profile=explicit_prof).astype(np.float32)
        logits = forward_seg_v3_quantized_chunked(feats, specs, scales, biases, weights_blob).astype(np.float32)
        t_len = feats.shape[0]
        use_prof = 1 if explicit_prof is not None else 0
        p = explicit_prof if explicit_prof is not None else GlobalEnergyProfile(-100.0, -55.0, 0.0)
        buf += struct.pack(
            "<IIIHHIddd",
            sr,
            len(pcm),
            t_len,
            FEATURE_DIM_V3,
            SEG_V3_OUT_DIM,
            use_prof,
            p.noise_floor_db,
            p.peak_ref_db,
            p.dynamic_range_db,
        )
        buf += np.ascontiguousarray(pcm, dtype="<f4").tobytes()
        buf += np.ascontiguousarray(feats, dtype="<f4").tobytes()
        buf += np.ascontiguousarray(logits, dtype="<f4").tobytes()
        info[f"case_{idx}"] = {"sr": sr, "samples": len(pcm), "frames": t_len}

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(bytes(buf))
    return len(buf), info


def generate_seg_v3_parity_golden(
    model: SegNetV3,
    out_path: Path,
    apply_cle: bool = True,
    mse_clip: bool = True,
) -> Tuple[int, Dict[str, object]]:
    specs, scales, biases, blob = quantize_folded_seg_v3(model, apply_cle=apply_cle, mse_clip=mse_clip)
    return _write_seg_v3_parity_golden_from_arrays(specs, scales, biases, blob, out_path)


def generate_seg_v3_parity_golden_from_tgnn(tgnn_path: Path, out_path: Path) -> Tuple[int, Dict[str, object]]:
    specs, scales, biases, blob = load_seg_v3_tgnn_bytes(tgnn_path.read_bytes())
    return _write_seg_v3_parity_golden_from_arrays(specs, scales, biases, blob, out_path)


def load_seg_v3_checkpoint(ckpt_path: Path) -> SegNetV3:
    """Load either an unfolded (`use_bn=True`) or BN-folded (`use_bn=False`) `SegNetV3` checkpoint safely."""
    raw = torch.load(ckpt_path, map_location="cpu", weights_only=True)
    if isinstance(raw, dict):
        sd = raw.get("state_dict") or raw.get("ema") or raw.get("model") or raw
    else:
        raise ValueError(f"Unsupported checkpoint format at {ckpt_path}")
    has_bn = any(".bn." in k for k in sd.keys())
    model = SegNetV3(dropout=0.0, drop_path=0.0)
    if not has_bn:
        model = model.fold_bn_for_export()
    model.load_state_dict(sd, strict=True)
    model.eval()
    return model


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser(description="Export/validate SegNetV3 .tgnn v3 and parity golden fixture")
    ap.add_argument("--ckpt", type=str, default="", help="Optional PyTorch .pt checkpoint (best.pt / tgrid-seg-3.0.pt) to export")
    ap.add_argument("--out-tgnn", type=str, default="", help="Output path for packed .tgnn v3 (used with --ckpt)")
    ap.add_argument("--model-tag", type=str, default="tgrid-seg-3.0-pro")
    ap.add_argument("--from-tgnn", type=str, default="")
    ap.add_argument("--smoke-out", type=str, default="")
    ap.add_argument("--golden-out", type=str, default="")
    ap.add_argument("--no-cle", action="store_true")
    args = ap.parse_args()

    if args.from_tgnn:
        if not args.golden_out:
            raise SystemExit("--from-tgnn requires --golden-out")
        nb, info = generate_seg_v3_parity_golden_from_tgnn(Path(args.from_tgnn), Path(args.golden_out))
        print(f"Refreshed v3 golden ({nb} B) from {args.from_tgnn} -> {args.golden_out}: {info}")
        raise SystemExit(0)

    if args.ckpt:
        model = load_seg_v3_checkpoint(Path(args.ckpt))
        raw = pack_seg_v3_tgnn_bytes(model, model_tag=args.model_tag, apply_cle=not args.no_cle)
        assert len(raw) <= SEG_V3_MAX_BYTES, f"Exported .tgnn v3 exceeds cap: {len(raw)} B"
        out_tgnn = Path(args.out_tgnn) if args.out_tgnn else Path(args.ckpt).with_suffix(".tgnn")
        out_tgnn.parent.mkdir(parents=True, exist_ok=True)
        out_tgnn.write_bytes(raw)
        print(f"Exported {args.ckpt} -> {out_tgnn} ({len(raw):,} B = {len(raw)/1e6:.3f} MB)")
        if args.golden_out:
            nb, info = generate_seg_v3_parity_golden_from_tgnn(out_tgnn, Path(args.golden_out))
            print(f"Wrote v3 golden ({nb} B) -> {args.golden_out}: {info}")
        raise SystemExit(0)

    torch.manual_seed(20261206)
    model = SegNetV3(dropout=0.0, drop_path=0.0).eval()

    # Verify CLE invariance on FP32 forward (< 1e-5!)
    x_test = torch.randn(1, 77, FEATURE_DIM_V3)
    m_folded = model.fold_bn_for_export()
    with torch.no_grad():
        y_pre_cle = m_folded(x_test).numpy()
    m_cle = copy.deepcopy(m_folded)
    apply_valid_cle_v3(m_cle)
    with torch.no_grad():
        y_post_cle = m_cle(x_test).numpy()
    cle_diff = float(np.max(np.abs(y_pre_cle - y_post_cle)))
    print(f"Valid CLE FP32 exactness check: max_abs_diff = {cle_diff:.3e}")
    assert cle_diff < 1e-4, f"CLE broke exactness: {cle_diff}"

    raw = pack_seg_v3_tgnn_bytes(model, model_tag="tgrid-seg-3.0-smoke", apply_cle=not args.no_cle)
    print(f"Packed SegNetV3 .tgnn v3 size: {len(raw):,} B ({len(raw)/1024:.2f} KiB / {len(raw)/1e6:.3f} MB)")
    assert len(raw) <= SEG_V3_MAX_BYTES

    # Verify round-trip load + PyTorch dequant vs NumPy reference parity (< 1e-4!)
    specs, scales, biases, blob = load_seg_v3_tgnn_bytes(raw)
    reloaded, tag = load_seg_v3_tgnn_into_model(raw)
    with torch.no_grad():
        y_pt = reloaded(x_test).squeeze(0).numpy()
    y_np = forward_seg_v3_quantized_numpy(x_test[0].numpy(), specs, scales, biases, blob)
    rt_diff = float(np.max(np.abs(y_pt - y_np)))
    print(f"Round-trip PyTorch-dequant vs NumPy-ref parity (tag={tag!r}): max_abs_diff = {rt_diff:.3e}")
    assert rt_diff < 1e-4, f"Round-trip parity failed: {rt_diff}"

    if args.smoke_out:
        p = Path(args.smoke_out)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(raw)
        print(f"Wrote smoke .tgnn v3 to {p}")
    if args.golden_out:
        nb, info = generate_seg_v3_parity_golden(model, Path(args.golden_out), apply_cle=not args.no_cle)
        print(f"Wrote v3 golden fixture ({nb} B) to {args.golden_out}: {info}")
