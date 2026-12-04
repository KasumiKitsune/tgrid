"""
Export & load `TGrid-AcouSeg 1.0` (`MicroSegNet`) in exact binary `.tgnn` format
(208,576 bytes for hidden_dim=96 standard model; 58,432 bytes for hidden_dim=48 lite variant),
and generate `nn_parity_golden.bin` (~38 KB) for Python vs Rust numerical parity tests.
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path
from typing import Dict, List, Tuple, Union

import numpy as np
import torch

from model.features_ref import extract_features
from model.microseg_net import MicroSegNet, forward_quantized_numpy, quantize_folded_model


def _encode_model_tag_28(model_tag: str) -> bytes:
    """UTF-8 encode `model_tag`, safely truncating on UTF-8 codepoint boundary to <= 28 bytes and zero-padding to 28 bytes."""
    if not isinstance(model_tag, str):
        raise TypeError(f"model_tag must be str, got {type(model_tag).__name__}")
    if "\x00" in model_tag:
        model_tag = model_tag.split("\x00", 1)[0]
    raw_tag = model_tag.encode("utf-8")
    if len(raw_tag) > 28:
        cut = 28
        while cut > 0 and (raw_tag[cut] & 0xC0) == 0x80:
            cut -= 1
        raw_tag = raw_tag[:cut]
    return raw_tag + b"\x00" * (28 - len(raw_tag))


def _decode_model_tag_28(tag_raw: bytes) -> str:
    head = tag_raw.split(b"\x00", 1)[0]
    try:
        return head.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"Invalid UTF-8 in .tgnn model_tag: {exc}") from exc


def pack_tgnn_bytes(model: MicroSegNet, model_tag: str = "tgrid-acouseg-1.0") -> bytes:
    """
    Pack a `MicroSegNet` into exact 64-byte-aligned `.tgnn` binary format.
    """
    specs, scales, biases, weights_i8 = quantize_folded_model(model)
    if not np.all(np.isfinite(scales)) or not np.all(np.isfinite(biases)):
        raise ValueError("Refusing to pack non-finite scales or biases into .tgnn")

    num_layers = len(specs)
    channel_count = int(scales.size)
    raw_weight_bytes = int(weights_i8.size)
    if channel_count != int(biases.size):
        raise ValueError(f"scales/biases count mismatch: {channel_count} vs {biases.size}")

    # Layer descriptors: 16 bytes each
    # op_kind(u8), act_kind(u8), res_mode(u8), kernel(u8), dilation(u16), c_in(u16), c_out(u16), param_idx(u16), weight_off(u32)
    desc_buf = bytearray()
    p_idx = 0
    w_off = 0
    for spec in specs:
        if p_idx > 0xFFFF or spec.c_in > 0xFFFF or spec.c_out > 0xFFFF or spec.dilation > 0xFFFF:
            raise ValueError(f"Layer {spec.name} exceeds u16 descriptor bounds")
        if w_off > 0xFFFFFFFF:
            raise ValueError(f"Layer {spec.name} exceeds u32 weight_off bounds")
        desc_buf += struct.pack(
            "<BBBBHHHHI",
            spec.op_kind,
            spec.act_kind,
            spec.res_mode,
            spec.kernel,
            spec.dilation,
            spec.c_in,
            spec.c_out,
            p_idx,
            w_off,
        )
        p_idx += spec.c_out
        w_off += (spec.c_in * spec.c_out) if spec.op_kind == 0 else (spec.kernel * spec.c_out)

    assert p_idx == channel_count
    assert w_off == raw_weight_bytes

    # Dynamic 64-byte alignment padding for arbitrary hidden_dim
    cur_offset = 64 + len(desc_buf) + channel_count * 8 + raw_weight_bytes
    pad_bytes = (64 - (cur_offset % 64)) % 64
    weight_bytes = raw_weight_bytes + pad_bytes

    payload = (
        bytes(desc_buf)
        + np.ascontiguousarray(scales, dtype="<f4").tobytes()
        + np.ascontiguousarray(biases, dtype="<f4").tobytes()
        + np.ascontiguousarray(weights_i8, dtype="i1").tobytes()
        + (b"\x00" * pad_bytes)
    )
    crc = zlib.crc32(payload) & 0xFFFFFFFF
    tag_padded = _encode_model_tag_28(model_tag)

    # 64-byte header
    header = struct.pack(
        "<4sHHIHHHHHHIII28s",
        b"TGNN",
        1,                      # version
        1,                      # arch_id
        16000,                  # sample_rate
        160,                    # hop_samples
        model.in_dim,           # in_dim = 32
        model.out_dim,          # out_dim = 12
        model.hidden_dim,       # hidden_dim (48, 96, or arbitrary)
        num_layers,             # num_layers = 18
        pad_bytes,              # reserved (records alignment pad bytes, ignored by Rust v1 header parser)
        weight_bytes,
        channel_count,
        crc,
        tag_padded,
    )
    assert len(header) == 64
    out_bytes = header + payload
    assert len(out_bytes) % 64 == 0
    return out_bytes


def generate_parity_golden(model: MicroSegNet, out_path: Path) -> Tuple[int, dict]:
    """
    Generate compact `nn_parity_golden.bin` (~22 KB) with 3 multi-SR test cases:
      Case A: 16,000 Hz synthetic fricative + closure + burst + vowel + nasal (0.24s)
      Case B: 44,100 Hz non-integer ratio sequence (0.12s -> tests Hann-Sinc resampler)
      Case C: 8,000 Hz narrowband + white noise sequence (0.16s -> tests low-SR & noise floor)

    Binary layout (little-endian):
      Magic: b"TGGN" (4B), version: u16=1, num_cases: u16=3
      For each case:
        sample_rate: u32, num_samples: u32, num_frames: u32, feat_dim: u16=32, out_dim: u16=12
        pcm: [f32; num_samples]
        feats: [f32; num_frames * 32]
        logits: [f32; num_frames * 12]
    """
    specs, scales, biases, weights_i8 = quantize_folded_model(model)
    rng = np.random.default_rng(12345)

    # Case A: 16 kHz, 0.20s (3200 samples -> 20 frames)
    sr_a = 16000
    t_a = np.arange(3200, dtype=np.float64) / sr_a
    pcm_a = np.zeros_like(t_a)
    # 0.00-0.05s fricative
    w = rng.standard_normal(800)
    pcm_a[:800] = (w - 0.92 * np.roll(w, 1)) * 0.14
    # 0.05-0.09s closure
    pcm_a[800:1440] = rng.standard_normal(640) * 1e-4
    # 0.09-0.12s burst
    pcm_a[1440:1920] = rng.standard_normal(480) * 0.18
    # 0.12-0.20s vowel+nasal harmonics
    pcm_a[1920:] = 0.28 * np.sin(2 * np.pi * 185 * t_a[1920:]) + 0.16 * np.sin(2 * np.pi * 740 * t_a[1920:])
    pcm_a = pcm_a.astype(np.float32)

    # Case B: 44.1 kHz, 0.08s (3528 samples -> ~8 frames, tests non-integer Hann-Sinc resampler)
    sr_b = 44100
    t_b = np.arange(3528, dtype=np.float64) / sr_b
    pcm_b = (
        0.02  # small DC offset to verify DC removal!
        + 0.25 * np.sin(2 * np.pi * 220.0 * t_b)
        + 0.15 * np.sin(2 * np.pi * 1320.0 * t_b)
        + 0.05 * rng.standard_normal(len(t_b))
    ).astype(np.float32)

    # Case C: 8 kHz, 0.14s (1120 samples -> 14 frames, narrowband + pure white noise tail)
    sr_c = 8000
    t_c = np.arange(1120, dtype=np.float64) / sr_c
    pcm_c = np.concatenate([
        0.22 * np.sin(2 * np.pi * 160.0 * t_c[:560]) + 0.12 * np.sin(2 * np.pi * 960.0 * t_c[:560]),
        0.002 * rng.standard_normal(560),
    ]).astype(np.float32)

    cases = [(sr_a, pcm_a), (sr_b, pcm_b), (sr_c, pcm_c)]
    buf = bytearray()
    buf += struct.pack("<4sHH", b"TGGN", 1, len(cases))

    info = {}
    for idx, (sr, pcm) in enumerate(cases):
        feats = extract_features(pcm, sr).astype(np.float32)
        logits = forward_quantized_numpy(feats, specs, scales, biases, weights_i8).astype(np.float32)
        t_len = feats.shape[0]
        buf += struct.pack("<IIIHH", sr, len(pcm), t_len, 32, 12)
        buf += np.ascontiguousarray(pcm, dtype="<f4").tobytes()
        buf += np.ascontiguousarray(feats, dtype="<f4").tobytes()
        buf += np.ascontiguousarray(logits, dtype="<f4").tobytes()
        info[f"case_{idx}"] = {"sr": sr, "samples": len(pcm), "frames": t_len}

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(bytes(buf))
    return len(buf), info


def load_tgnn_into_model(path: Union[str, Path, bytes, bytearray]) -> Tuple[MicroSegNet, Dict[str, object]]:
    """
    Load a verified `.tgnn` binary weight file directly into a BN-folded `MicroSegNet`
    (ready for inference or INT8 QAT dialect fine-tuning without external `.pt` checkpoints).
    """
    if isinstance(path, (bytes, bytearray)):
        raw = bytes(path)
        src_label = "<bytes>"
    elif isinstance(path, (str, Path)):
        p_obj = Path(path)
        raw = p_obj.read_bytes()
        src_label = str(p_obj)
    else:
        raise TypeError(f"Unsupported input type for load_tgnn_into_model: {type(path).__name__}")

    if len(raw) < 64:
        raise ValueError(f"Invalid .tgnn file (too short: {len(raw)} bytes): {src_label}")

    (
        magic,
        ver,
        arch,
        sr,
        hop,
        in_d,
        out_d,
        hid,
        n_layers,
        pad_hint,
        w_bytes,
        ch_cnt,
        crc_expected,
        tag_raw,
    ) = struct.unpack("<4sHHIHHHHHHIII28s", raw[:64])

    if magic != b"TGNN":
        raise ValueError(f"Invalid .tgnn magic: {magic!r}")
    if ver != 1 or arch != 1:
        raise ValueError(f"Unsupported .tgnn version/arch: ver={ver}, arch={arch}")
    if sr != 16000 or hop != 160 or in_d == 0 or out_d == 0 or hid == 0 or n_layers < 3 or (n_layers - 3) % 3 != 0:
        raise ValueError(f"Invalid .tgnn header dimensions in {src_label}")
    if w_bytes == 0 or ch_cnt == 0:
        raise ValueError(f"Invalid .tgnn zero parameter counts in {src_label}")

    expected_total = 64 + n_layers * 16 + ch_cnt * 8 + w_bytes
    if len(raw) != expected_total:
        raise ValueError(f"Invalid .tgnn byte length in {src_label}: expected {expected_total}, got {len(raw)}")

    crc_actual = zlib.crc32(raw[64:]) & 0xFFFFFFFF
    if crc_actual != crc_expected:
        raise ValueError(
            f".tgnn CRC32 mismatch in {src_label}: expected 0x{crc_expected:08x}, got 0x{crc_actual:08x}"
        )

    tag = _decode_model_tag_28(tag_raw)

    off = 64
    descs = []
    p_spans: List[Tuple[int, int, int]] = []
    w_spans: List[Tuple[int, int, int]] = []
    for layer_idx in range(n_layers):
        desc = struct.unpack("<BBBBHHHHI", raw[off : off + 16])
        off += 16
        op, act, res_m, k, dil, c_in, c_out, p_idx, w_off = desc
        if c_in == 0 or c_out == 0 or act > 1 or res_m > 2 or op not in (0, 1):
            raise ValueError(f"Invalid layer descriptor #{layer_idx} in {src_label}")
        if op == 1 and (c_in != c_out or k == 0 or k % 2 == 0 or dil == 0):
            raise ValueError(f"Invalid depthwise layer descriptor #{layer_idx} in {src_label}")
        n_w = (c_in * c_out) if op == 0 else (k * c_out)
        if p_idx + c_out > ch_cnt or w_off + n_w > w_bytes:
            raise ValueError(f"Out-of-bounds slice in layer descriptor #{layer_idx} in {src_label}")
        p_spans.append((p_idx, p_idx + c_out, layer_idx))
        w_spans.append((w_off, w_off + n_w, layer_idx))
        descs.append(desc)

    p_spans.sort(key=lambda r: (r[0], r[1]))
    for a, b in zip(p_spans, p_spans[1:]):
        if b[0] < a[1]:
            raise ValueError(f"Overlapping param_idx spans between layers #{a[2]} and #{b[2]}")
    w_spans.sort(key=lambda r: (r[0], r[1]))
    for a, b in zip(w_spans, w_spans[1:]):
        if b[0] < a[1]:
            raise ValueError(f"Overlapping weight_off spans between layers #{a[2]} and #{b[2]}")

    scales = np.frombuffer(raw[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    biases = np.frombuffer(raw[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    weights_i8 = np.frombuffer(raw[off : off + w_bytes], dtype="i1").copy()
    if off + w_bytes != len(raw):
        raise ValueError(f"Unexpected trailing bytes in {src_label}: expected {off + w_bytes}, got {len(raw)}")
    if not np.all(np.isfinite(scales)) or not np.all(np.isfinite(biases)):
        raise ValueError(f"Non-finite scales or biases in {src_label}")

    # Recover block dilations from descriptors (indices 1, 4, 7, 10, 13 for 5 ConvNeXt blocks)
    block_dilations = tuple(int(descs[1 + 3 * b][4]) for b in range((n_layers - 3) // 3))
    model = MicroSegNet(in_dim=in_d, hidden_dim=hid, out_dim=out_d, dilations=block_dilations)
    model.fold_all_bn()

    specs = model.all_conv_layers()
    if len(specs) != n_layers:
        raise ValueError(f"Layer count mismatch: model has {len(specs)}, file has {n_layers}")

    with torch.no_grad():
        for layer_idx, (spec, desc) in enumerate(zip(specs, descs)):
            assert spec.module is not None
            op, act, res_m, k, dil, c_in, c_out, p_idx, w_off = desc
            if (
                op != spec.op_kind
                or act != spec.act_kind
                or res_m != spec.res_mode
                or k != spec.kernel
                or dil != spec.dilation
                or c_in != spec.c_in
                or c_out != spec.c_out
            ):
                raise ValueError(f"Layer #{layer_idx} ({spec.name}) topology mismatch with .tgnn descriptor")

            sc = scales[p_idx : p_idx + c_out]
            bi = biases[p_idx : p_idx + c_out]
            if op == 0:
                n_w = c_out * c_in
                w_q = weights_i8[w_off : w_off + n_w].reshape(c_out, c_in).astype(np.float32)
                w_fp32 = (w_q * sc[:, None]).reshape(c_out, c_in, 1)
            else:
                n_w = k * c_out
                # Depthwise weights are stored [K, c_out] -> transpose to [c_out, 1, K]
                w_q = weights_i8[w_off : w_off + n_w].reshape(k, c_out).T.astype(np.float32)
                w_fp32 = (w_q * sc[:, None]).reshape(c_out, 1, k)
            if not np.all(np.isfinite(w_fp32)) or not np.all(np.isfinite(bi)):
                raise ValueError(f"Non-finite dequantized weights/biases in layer #{layer_idx}")

            spec.module.conv.weight.data.copy_(torch.from_numpy(w_fp32))
            if spec.module.conv.bias is None:
                spec.module.conv.bias = torch.nn.Parameter(torch.from_numpy(bi.copy()))
            else:
                spec.module.conv.bias.data.copy_(torch.from_numpy(bi))

    model.eval()
    header_info: Dict[str, object] = {
        "version": ver,
        "arch_id": arch,
        "sample_rate": sr,
        "hop_samples": hop,
        "in_dim": in_d,
        "out_dim": out_d,
        "hidden_dim": hid,
        "num_layers": n_layers,
        "pad_bytes": pad_hint,
        "weight_bytes": w_bytes,
        "channel_count": ch_cnt,
        "crc32_ieee": f"0x{crc_expected:08x}",
        "model_tag": tag,
        "file_bytes": len(raw),
    }
    return model, header_info
