"""
Export & load `TGrid-Seg 2.0` (`SegNetV2`) in exact binary `.tgnn v2` format (`arch_id = 3`, ~714 KiB),
and generate `nn_parity_seg_v2_golden.bin` for Python vs Rust numerical parity verification.
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path
from typing import Dict, List, Tuple, Union

import numpy as np
import torch

from export_tgnn import _decode_model_tag_28, _encode_model_tag_28
from model.features_ref_v2 import (
    FEATURE_DIM_V2,
    GlobalEnergyProfile,
    extract_features_v2,
)
from model.seg_net_v2 import (
    OP_CONCAT_SKIP_PW,
    RES_HEAD_EMIT,
    RES_HEAD_START,
    RES_POP_ADD_AND_SAVE_SKIP,
    RES_SAVE_TRUNK,
    SEG_V2_OUT_DIM,
    SegNetV2,
    forward_seg_v2_quantized_numpy,
    quantize_folded_seg_v2,
)
from model.vad_net_v2 import (
    ACT_HARDSWISH,
    ExportLayerSpecV2,
    LocalSE1d,
    OP_CONV_1D,
    OP_DEPTHWISE_1D,
    OP_LOCAL_SE,
    OP_POINTWISE_1D,
    RES_NONE,
    RES_POP_AND_ADD,
    RES_PUSH_AND_KEEP,
    RES_WRAP_RESIDUAL,
    ReplicateConv1dV2,
)


def _seg_v2_layer_spans(spec: ExportLayerSpecV2, layer_idx: int) -> Tuple[int, int]:
    ci, co = spec.c_in, spec.c_out
    if spec.op_kind in (OP_POINTWISE_1D, OP_CONCAT_SKIP_PW):
        if ci == 0 or co == 0:
            raise ValueError(f"Invalid zero channels in layer #{layer_idx}")
        return co, ci * co
    if spec.op_kind == OP_DEPTHWISE_1D:
        if ci == 0 or ci != co or spec.kernel == 0 or spec.kernel % 2 == 0 or spec.stride != 1:
            raise ValueError(f"Invalid depthwise descriptor in layer #{layer_idx}")
        return co, spec.kernel * co
    if spec.op_kind == OP_CONV_1D:
        if ci == 0 or co == 0 or spec.kernel == 0 or spec.kernel % 2 == 0 or spec.stride != 1:
            raise ValueError(f"Invalid conv1d descriptor in layer #{layer_idx}")
        return co, co * spec.kernel * ci
    if spec.op_kind == OP_LOCAL_SE:
        if ci == 0 or co == 0 or spec.kernel == 0 or spec.kernel % 2 == 0:
            raise ValueError(f"Invalid LocalSE descriptor in layer #{layer_idx}")
        return co + ci, 2 * ci * co
    raise ValueError(f"Unsupported op_kind={spec.op_kind} in SegNetV2 layer #{layer_idx}")


def _parse_and_validate_seg_v2_tgnn(
    raw: bytes,
) -> Tuple[List[ExportLayerSpecV2], np.ndarray, np.ndarray, np.ndarray, Dict[str, object]]:
    if not isinstance(raw, (bytes, bytearray)):
        raise TypeError(f"Expected bytes or bytearray, got {type(raw).__name__}")
    raw_b = bytes(raw)
    if len(raw_b) < 64:
        raise ValueError(f"Invalid .tgnn length (too short): {len(raw_b)}")

    magic, ver, arch, sr, hop, in_d, out_d, hid, n_layers, _res, w_bytes, ch_cnt, crc, tag_raw = struct.unpack(
        "<4sHHIHHHHHHIII28s", raw_b[:64]
    )
    if magic != b"TGNN" or ver != 2 or arch != 3:
        raise ValueError(f"Unsupported .tgnn header: magic={magic!r}, ver={ver}, arch={arch}")
    if (
        sr != 16000
        or hop != 160
        or in_d != FEATURE_DIM_V2
        or out_d != SEG_V2_OUT_DIM
        or hid == 0
        or n_layers < 7
        or w_bytes == 0
        or ch_cnt == 0
    ):
        raise ValueError(
            f"Invalid SegNetV2 header dimensions: sr={sr}, hop={hop}, in={in_d}, out={out_d}, hid={hid}, "
            f"layers={n_layers}, w_bytes={w_bytes}, ch_cnt={ch_cnt}"
        )

    expected_total = 64 + n_layers * 20 + ch_cnt * 8 + w_bytes
    if len(raw_b) != expected_total:
        raise ValueError(f"Invalid .tgnn total byte length: expected {expected_total}, got {len(raw_b)}")

    calc_crc = zlib.crc32(raw_b[64:]) & 0xFFFFFFFF
    if calc_crc != crc:
        raise ValueError(f"CRC32 mismatch: header=0x{crc:08x}, actual=0x{calc_crc:08x}")

    model_tag = _decode_model_tag_28(tag_raw)

    off = 64
    specs: List[ExportLayerSpecV2] = []
    p_spans: List[Tuple[int, int, int]] = []
    w_spans: List[Tuple[int, int, int]] = []
    cur_c = FEATURE_DIM_V2
    res_c = None
    skip_c = None
    trunk_c = None
    emitted_dim = 0

    for i in range(n_layers):
        op_k, act_k, res_m, k, s, d, c_in, c_out, p_idx, w_off = struct.unpack(
            "<BBBBHHHHII", raw_b[off : off + 20]
        )
        off += 20
        if act_k > ACT_HARDSWISH or res_m > RES_HEAD_EMIT:
            raise ValueError(f"Invalid act_kind={act_k} or res_mode={res_m} at layer #{i}")
        spec = ExportLayerSpecV2(
            f"L{i:02d}", op_k, act_k, res_m, k, s, d, c_in, c_out, None, param_idx=p_idx, weight_off=w_off
        )
        p_needed, w_needed = _seg_v2_layer_spans(spec, i)
        if p_idx + p_needed > ch_cnt or w_off + w_needed > w_bytes:
            raise ValueError(
                f"Layer #{i} slice out of bounds: param [{p_idx}, {p_idx + p_needed})/{ch_cnt}, "
                f"weight [{w_off}, {w_off + w_needed})/{w_bytes}"
            )
        p_spans.append((p_idx, p_idx + p_needed, i))
        w_spans.append((w_off, w_off + w_needed, i))

        # Validate inter-layer channel & buffer flow matching Rust SegNetV2::from_bytes
        if res_m == RES_HEAD_START:
            if op_k == OP_CONCAT_SKIP_PW or trunk_c != c_in or c_in > hid:
                raise ValueError(f"Invalid RES_HEAD_START channel flow at layer #{i}")
        elif op_k == OP_CONCAT_SKIP_PW:
            if skip_c is None or skip_c > hid or cur_c + skip_c != c_in:
                raise ValueError(f"Invalid OP_CONCAT_SKIP_PW channel flow at layer #{i}")
            if res_m in (RES_PUSH_AND_KEEP, RES_WRAP_RESIDUAL):
                raise ValueError(f"Invalid res_mode for OP_CONCAT_SKIP_PW at layer #{i}")
        elif c_in != cur_c:
            raise ValueError(f"Inter-layer channel mismatch at layer #{i}: expected {cur_c}, got {c_in}")

        c_out_eff = c_in if op_k == OP_LOCAL_SE else c_out
        if res_m in (RES_NONE, RES_HEAD_START):
            pass
        elif res_m == RES_PUSH_AND_KEEP:
            if c_in > hid:
                raise ValueError(f"RES_PUSH_AND_KEEP exceeds hidden_dim at layer #{i}")
            res_c = c_in
        elif res_m == RES_POP_AND_ADD:
            if res_c != c_out_eff or c_out_eff > hid:
                raise ValueError(f"RES_POP_AND_ADD channel mismatch at layer #{i}")
        elif res_m == RES_POP_ADD_AND_SAVE_SKIP:
            if res_c != c_out_eff or c_out_eff > hid:
                raise ValueError(f"RES_POP_ADD_AND_SAVE_SKIP channel mismatch at layer #{i}")
            skip_c = c_out_eff
        elif res_m == RES_WRAP_RESIDUAL:
            if c_out_eff != c_in:
                raise ValueError(f"RES_WRAP_RESIDUAL channel mismatch at layer #{i}")
        elif res_m == RES_SAVE_TRUNK:
            if c_out_eff != hid or trunk_c is not None:
                raise ValueError(f"Invalid RES_SAVE_TRUNK at layer #{i}")
            trunk_c = c_out_eff
        elif res_m == RES_HEAD_EMIT:
            emitted_dim += c_out_eff
            if emitted_dim > SEG_V2_OUT_DIM:
                raise ValueError(f"Emitted head channels exceed {SEG_V2_OUT_DIM} at layer #{i}")
        else:
            raise ValueError(f"Unknown res_mode={res_m} at layer #{i}")

        cur_c = c_out_eff
        specs.append(spec)

    if emitted_dim != SEG_V2_OUT_DIM:
        raise ValueError(f"Emitted SegNetV2 head dimension mismatch: {emitted_dim} != {SEG_V2_OUT_DIM}")

    p_spans.sort(key=lambda r: (r[0], r[1]))
    for a, b in zip(p_spans, p_spans[1:]):
        if b[0] < a[1]:
            raise ValueError(f"Overlapping param_idx spans between layers #{a[2]} and #{b[2]}")
    w_spans.sort(key=lambda r: (r[0], r[1]))
    for a, b in zip(w_spans, w_spans[1:]):
        if b[0] < a[1]:
            raise ValueError(f"Overlapping weight_off spans between layers #{a[2]} and #{b[2]}")

    scales = np.frombuffer(raw_b[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    biases = np.frombuffer(raw_b[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    weights_i8 = np.frombuffer(raw_b[off : off + w_bytes], dtype="i1").copy()
    off += w_bytes
    if off != len(raw_b):
        raise ValueError(f"Trailing bytes in .tgnn: consumed {off}, total {len(raw_b)}")
    if not np.all(np.isfinite(scales)) or not np.all(np.isfinite(biases)):
        raise ValueError("Non-finite scales or biases in SegNetV2 .tgnn")

    hdr_meta: Dict[str, object] = {
        "in_dim": in_d,
        "out_dim": out_d,
        "hidden_dim": hid,
        "num_layers": n_layers,
        "model_tag": model_tag,
    }
    return specs, scales, biases, weights_i8, hdr_meta


def load_seg_v2_tgnn_bytes(raw: bytes):
    """Unpack a `.tgnn v2` (`arch_id=3`) binary directly into `(specs, scales, biases, weights_i8)`."""
    specs, scales, biases, weights_i8, _ = _parse_and_validate_seg_v2_tgnn(raw)
    return specs, scales, biases, weights_i8


def load_seg_v2_tgnn_into_model(
    path_or_bytes: Union[str, Path, bytes, bytearray],
    dropout: float = 0.05,
) -> Tuple[SegNetV2, str]:
    """
    Validate and dequantize a `.tgnn v2` (`arch_id=3`) file or byte buffer into a BN-folded
    `SegNetV2(dropout=dropout).fold_bn_copy()` instance, returning `(model, model_tag)`.
    """
    if isinstance(path_or_bytes, (bytes, bytearray)):
        raw = bytes(path_or_bytes)
    elif isinstance(path_or_bytes, (str, Path)):
        raw = Path(path_or_bytes).read_bytes()
    else:
        raise TypeError(
            f"path_or_bytes must be str, Path, bytes, or bytearray, got {type(path_or_bytes).__name__}"
        )

    file_specs, scales, biases, weights_i8, hdr_meta = _parse_and_validate_seg_v2_tgnn(raw)
    in_dim = int(hdr_meta["in_dim"])
    hid = int(hdr_meta["hidden_dim"])
    model_tag = str(hdr_meta["model_tag"])

    trunk_positions = [idx for idx, s in enumerate(file_specs) if s.res_mode == RES_SAVE_TRUNK]
    if len(trunk_positions) != 1:
        raise ValueError(f"Expected exactly 1 RES_SAVE_TRUNK layer, found {len(trunk_positions)}")
    trunk_idx = trunk_positions[0]
    if trunk_idx < 5 or (trunk_idx - 1) % 4 != 0 or trunk_idx + 7 != len(file_specs):
        raise ValueError(f"Unsupported SegNetV2 layer layout (trunk_idx={trunk_idx}, total={len(file_specs)})")

    n_blocks = (trunk_idx - 1) // 4
    exp_dim = file_specs[2].c_out
    se_mid = file_specs[4].c_out
    se_pool = file_specs[4].kernel
    dilations = tuple(file_specs[1 + 4 * b].dilation for b in range(n_blocks))
    skip_blocks = [b for b in range(n_blocks) if file_specs[4 + 4 * b].res_mode == RES_POP_ADD_AND_SAVE_SKIP]
    if len(skip_blocks) != 1:
        raise ValueError(f"Expected exactly 1 RES_POP_ADD_AND_SAVE_SKIP block, found {len(skip_blocks)}")
    skip_block_idx = skip_blocks[0]

    model = SegNetV2(
        in_dim=in_dim,
        hidden_dim=hid,
        exp_dim=exp_dim,
        se_mid=se_mid,
        se_pool=se_pool,
        dilations=dilations,
        skip_block_idx=skip_block_idx,
        dropout=dropout,
    ).fold_bn_copy()

    model_specs = model.export_layer_specs()
    if len(model_specs) != len(file_specs):
        raise ValueError(f"Layer count mismatch: model={len(model_specs)} vs file={len(file_specs)}")

    with torch.no_grad():
        for idx, (m_spec, f_spec) in enumerate(zip(model_specs, file_specs)):
            if (
                m_spec.op_kind != f_spec.op_kind
                or m_spec.act_kind != f_spec.act_kind
                or m_spec.res_mode != f_spec.res_mode
                or m_spec.kernel != f_spec.kernel
                or m_spec.stride != f_spec.stride
                or m_spec.dilation != f_spec.dilation
                or m_spec.c_in != f_spec.c_in
                or m_spec.c_out != f_spec.c_out
            ):
                raise ValueError(f"SegNetV2 layer #{idx} ({m_spec.name}) descriptor mismatch")

            assert f_spec.param_idx is not None and f_spec.weight_off is not None
            p_idx = int(f_spec.param_idx)
            w_off = int(f_spec.weight_off)
            ci, co = f_spec.c_in, f_spec.c_out

            if f_spec.op_kind in (OP_POINTWISE_1D, OP_CONCAT_SKIP_PW):
                mod: ReplicateConv1dV2 = m_spec.module  # type: ignore[assignment]
                sc = scales[p_idx : p_idx + co].astype(np.float32)
                bi = biases[p_idx : p_idx + co].astype(np.float32)
                q = weights_i8[w_off : w_off + co * ci].reshape(co, ci).astype(np.float32)
                w_f32 = (q * sc[:, None]).reshape(co, ci, 1)
                if not np.all(np.isfinite(w_f32)) or not np.all(np.isfinite(bi)):
                    raise ValueError(f"Non-finite dequantized weights in layer #{idx}")
                mod.conv.weight.data.copy_(torch.from_numpy(w_f32))
                assert mod.conv.bias is not None
                mod.conv.bias.data.copy_(torch.from_numpy(bi))

            elif f_spec.op_kind == OP_DEPTHWISE_1D:
                mod = m_spec.module  # type: ignore[assignment]
                k = f_spec.kernel
                sc = scales[p_idx : p_idx + co].astype(np.float32)
                bi = biases[p_idx : p_idx + co].astype(np.float32)
                # Stored as [K, C] -> transpose back to [C, K] -> reshape [C, 1, K]
                q_ck = np.ascontiguousarray(weights_i8[w_off : w_off + k * co].reshape(k, co).T).astype(np.float32)
                w_f32 = (q_ck * sc[:, None]).reshape(co, 1, k)
                if not np.all(np.isfinite(w_f32)) or not np.all(np.isfinite(bi)):
                    raise ValueError(f"Non-finite dequantized depthwise weights in layer #{idx}")
                mod.conv.weight.data.copy_(torch.from_numpy(w_f32))
                assert mod.conv.bias is not None
                mod.conv.bias.data.copy_(torch.from_numpy(bi))

            elif f_spec.op_kind == OP_CONV_1D:
                mod = m_spec.module  # type: ignore[assignment]
                k = f_spec.kernel
                sc = scales[p_idx : p_idx + co].astype(np.float32)
                bi = biases[p_idx : p_idx + co].astype(np.float32)
                # Stored as [C_out, K, C_in] -> transpose back to [C_out, C_in, K]
                q_okc = weights_i8[w_off : w_off + co * k * ci].reshape(co, k, ci).astype(np.float32)
                w_okc = q_okc * sc[:, None, None]
                w_ock = np.ascontiguousarray(np.transpose(w_okc, (0, 2, 1)))
                if not np.all(np.isfinite(w_ock)) or not np.all(np.isfinite(bi)):
                    raise ValueError(f"Non-finite dequantized conv1d weights in layer #{idx}")
                mod.conv.weight.data.copy_(torch.from_numpy(w_ock))
                assert mod.conv.bias is not None
                mod.conv.bias.data.copy_(torch.from_numpy(bi))

            elif f_spec.op_kind == OP_LOCAL_SE:
                se: LocalSE1d = m_spec.module  # type: ignore[assignment]
                c_mid = co
                sc1 = scales[p_idx : p_idx + c_mid].astype(np.float32)
                bi1 = biases[p_idx : p_idx + c_mid].astype(np.float32)
                sc2 = scales[p_idx + c_mid : p_idx + c_mid + ci].astype(np.float32)
                bi2 = biases[p_idx + c_mid : p_idx + c_mid + ci].astype(np.float32)
                n_w1 = c_mid * ci
                n_w2 = ci * c_mid
                q1 = weights_i8[w_off : w_off + n_w1].reshape(c_mid, ci).astype(np.float32)
                q2 = weights_i8[w_off + n_w1 : w_off + n_w1 + n_w2].reshape(ci, c_mid).astype(np.float32)
                w1_f32 = (q1 * sc1[:, None]).reshape(c_mid, ci, 1)
                w2_f32 = (q2 * sc2[:, None]).reshape(ci, c_mid, 1)
                if (
                    not np.all(np.isfinite(w1_f32))
                    or not np.all(np.isfinite(bi1))
                    or not np.all(np.isfinite(w2_f32))
                    or not np.all(np.isfinite(bi2))
                ):
                    raise ValueError(f"Non-finite dequantized LocalSE weights in layer #{idx}")
                se.fc1.weight.data.copy_(torch.from_numpy(w1_f32))
                assert se.fc1.bias is not None
                se.fc1.bias.data.copy_(torch.from_numpy(bi1))
                se.fc2.weight.data.copy_(torch.from_numpy(w2_f32))
                assert se.fc2.bias is not None
                se.fc2.bias.data.copy_(torch.from_numpy(bi2))

            else:
                raise ValueError(f"Unsupported op_kind={f_spec.op_kind} in SegNetV2 layer #{idx}")

    model.eval()
    return model, model_tag


def pack_seg_v2_tgnn_bytes(model: SegNetV2, model_tag: str = "tgrid-seg-2.0") -> bytes:
    """Pack a `SegNetV2` into exact `.tgnn v2` binary format (`arch_id = 3`)."""
    specs, scales, biases, weights_i8 = quantize_folded_seg_v2(model)
    if not np.all(np.isfinite(scales)) or not np.all(np.isfinite(biases)):
        raise ValueError("Refusing to pack non-finite scales or biases into SegNetV2 .tgnn")

    num_layers = len(specs)
    channel_count = int(scales.size)
    weight_bytes = int(weights_i8.size)
    if channel_count != int(biases.size):
        raise ValueError(f"scales/biases count mismatch: {channel_count} vs {biases.size}")

    desc_buf = bytearray()
    p_idx = 0
    w_off = 0
    for spec in specs:
        desc_buf += struct.pack(
            "<BBBBHHHHII",
            spec.op_kind,
            spec.act_kind,
            spec.res_mode,
            spec.kernel,
            spec.stride,
            spec.dilation,
            spec.c_in,
            spec.c_out,
            p_idx,
            w_off,
        )
        if spec.op_kind in (OP_POINTWISE_1D, OP_CONCAT_SKIP_PW):
            p_idx += spec.c_out
            w_off += spec.c_in * spec.c_out
        elif spec.op_kind == OP_DEPTHWISE_1D:
            p_idx += spec.c_out
            w_off += spec.kernel * spec.c_out
        elif spec.op_kind == OP_CONV_1D:
            p_idx += spec.c_out
            w_off += spec.c_out * spec.kernel * spec.c_in
        elif spec.op_kind == OP_LOCAL_SE:
            p_idx += spec.c_out + spec.c_in
            w_off += 2 * spec.c_in * spec.c_out
        else:
            raise ValueError(f"Unknown op_kind: {spec.op_kind}")

    assert p_idx == channel_count, f"p_idx={p_idx} != channel_count={channel_count}"
    assert w_off == weight_bytes, f"w_off={w_off} != weight_bytes={weight_bytes}"

    payload = (
        bytes(desc_buf)
        + np.ascontiguousarray(scales, dtype="<f4").tobytes()
        + np.ascontiguousarray(biases, dtype="<f4").tobytes()
        + np.ascontiguousarray(weights_i8, dtype="i1").tobytes()
    )
    crc = zlib.crc32(payload) & 0xFFFFFFFF
    tag_padded = _encode_model_tag_28(model_tag)

    header = struct.pack(
        "<4sHHIHHHHHHIII28s",
        b"TGNN",
        2,               # version = 2
        3,               # arch_id = 3 (TGrid-Seg 2.0)
        16000,           # sample_rate
        160,             # hop_samples
        model.in_dim,    # in_dim = 48
        SEG_V2_OUT_DIM,  # out_dim = 16
        model.hidden_dim,
        num_layers,
        0,               # flags/reserved
        weight_bytes,
        channel_count,
        crc,
        tag_padded,
    )
    assert len(header) == 64
    return header + payload


def _write_seg_v2_parity_golden_from_arrays(
    specs,
    scales: np.ndarray,
    biases: np.ndarray,
    weights_i8: np.ndarray,
    out_path: Path,
) -> Tuple[int, Dict[str, object]]:
    """
    Generate `nn_parity_seg_v2_golden.bin` with 3 diverse cases (16 kHz / 44.1 kHz / 8 kHz)
    to verify Python vs Rust numerical parity (`max_abs_diff < 1e-4`).

    Binary layout (little-endian):
      Magic: b"TGS2" (4B), version: u16=1, num_cases: u16=3
      For each case:
        sample_rate: u32, num_samples: u32, num_frames: u32, feat_dim: u16=48, out_dim: u16=16
        use_explicit_profile: u32 (0 or 1), prof_noise_db: f64, prof_peak_db: f64, prof_dyn_db: f64
        pcm: [f32; num_samples]
        feats: [f32; num_frames * 48]
        logits: [f32; num_frames * 16]
    """
    rng = np.random.default_rng(20261130)

    # Case 0: 16 kHz, 0.55s stop-burst + vowel + fricative + vowel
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

    # Case 1: 44.1 kHz, 0.18s with DC offset + explicit GlobalEnergyProfile
    sr1 = 44100
    t1 = np.arange(int(sr1 * 0.18), dtype=np.float64) / sr1
    pcm1 = (
        0.02
        + 0.24 * np.sin(2 * np.pi * 195.0 * t1)
        + 0.10 * np.sin(2 * np.pi * 1170.0 * t1)
        + 0.015 * rng.standard_normal(len(t1))
    ).astype(np.float32)
    prof1 = GlobalEnergyProfile(noise_floor_db=-58.0, peak_ref_db=-12.0, dynamic_range_db=46.0)

    # Case 2: 8 kHz, 0.25s narrowband with trailing silence
    sr2 = 8000
    t2 = np.arange(2000, dtype=np.float64) / sr2
    pcm2 = np.zeros_like(t2, dtype=np.float32)
    pcm2[:1200] = (0.20 * np.sin(2 * np.pi * 155.0 * t2[:1200]) + 0.09 * np.sin(2 * np.pi * 620.0 * t2[:1200])).astype(np.float32)

    cases = [
        (sr0, pcm0, None),
        (sr1, pcm1, prof1),
        (sr2, pcm2, None),
    ]

    buf = bytearray()
    buf += struct.pack("<4sHH", b"TGS2", 1, len(cases))

    info: Dict[str, object] = {}
    for idx, (sr, pcm, explicit_prof) in enumerate(cases):
        feats = extract_features_v2(pcm, sr, global_profile=explicit_prof).astype(np.float32)
        logits = forward_seg_v2_quantized_numpy(feats, specs, scales, biases, weights_i8).astype(np.float32)
        t_len = feats.shape[0]
        use_prof = 1 if explicit_prof is not None else 0
        p = explicit_prof if explicit_prof is not None else GlobalEnergyProfile(-100.0, -55.0, 0.0)
        buf += struct.pack(
            "<IIIHHIddd",
            sr,
            len(pcm),
            t_len,
            FEATURE_DIM_V2,
            SEG_V2_OUT_DIM,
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


def generate_seg_v2_parity_golden(model: SegNetV2, out_path: Path) -> Tuple[int, Dict[str, object]]:
    specs, scales, biases, weights_i8 = quantize_folded_seg_v2(model)
    return _write_seg_v2_parity_golden_from_arrays(specs, scales, biases, weights_i8, out_path)


def generate_seg_v2_parity_golden_from_tgnn(tgnn_path: Path, out_path: Path) -> Tuple[int, Dict[str, object]]:
    specs, scales, biases, weights_i8 = load_seg_v2_tgnn_bytes(tgnn_path.read_bytes())
    return _write_seg_v2_parity_golden_from_arrays(specs, scales, biases, weights_i8, out_path)


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--from-tgnn", type=str, default="", help="Load existing .tgnn v2 weights directly to refresh golden fixture")
    ap.add_argument("--smoke-out", type=str, default="")
    ap.add_argument("--golden-out", type=str, default="")
    args = ap.parse_args()

    if args.from_tgnn:
        if not args.golden_out:
            raise SystemExit("--from-tgnn requires --golden-out")
        n_bytes, info = generate_seg_v2_parity_golden_from_tgnn(Path(args.from_tgnn), Path(args.golden_out))
        print(f"Refreshed golden parity fixture ({n_bytes} B) from {args.from_tgnn} -> {args.golden_out}: {info}")
        raise SystemExit(0)

    torch.manual_seed(42)
    model = SegNetV2(dropout=0.0)
    model.eval()
    raw = pack_seg_v2_tgnn_bytes(model, model_tag="tgrid-seg-2.0-smoke")
    print(f"Packed SegNetV2 .tgnn v2 size: {len(raw)} bytes ({len(raw) / 1024:.2f} KiB)")

    if args.smoke_out:
        p = Path(args.smoke_out)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(raw)
        print(f"Wrote smoke .tgnn to {p}")
    if args.golden_out:
        n_bytes, info = generate_seg_v2_parity_golden(model, Path(args.golden_out))
        print(f"Wrote golden parity fixture ({n_bytes} B) to {args.golden_out}: {info}")

    # Verify QAT forward/backward & return_trunk
    model.train()
    model.enable_qat(True)
    x_dummy = torch.randn(2, 150, FEATURE_DIM_V2, requires_grad=True)
    y_qat, trunk = model(x_dummy, return_trunk=True)
    (y_qat.sum() + trunk.sum()).backward()
    assert x_dummy.grad is not None and torch.isfinite(x_dummy.grad).all()
    print(f"QAT forward/backward OK: logits={tuple(y_qat.shape)}, trunk={tuple(trunk.shape)}")

    # Verify folded FP32 vs quantized NumPy closeness
    model.eval()
    model.enable_qat(False)
    specs, scales, biases, weights_i8 = quantize_folded_seg_v2(model)
    with torch.no_grad():
        x_np = np.random.default_rng(7).standard_normal((123, FEATURE_DIM_V2)).astype(np.float32) * 0.5
        y_np = forward_seg_v2_quantized_numpy(x_np, specs, scales, biases, weights_i8)
        y_pt = model(torch.from_numpy(x_np[None, :, :])).squeeze(0).numpy()
        print(
            f"FP32 vs INT8-NumPy max_abs_diff = {np.max(np.abs(y_np - y_pt)):.4e}, "
            f"mean_abs_diff = {np.mean(np.abs(y_np - y_pt)):.4e}"
        )
