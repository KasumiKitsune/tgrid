"""
Export & load `TGrid-Seg 2.0` (`SegNetV2`) in exact binary `.tgnn v2` format (`arch_id = 3`, ~714 KiB),
and generate `nn_parity_seg_v2_golden.bin` for Python vs Rust numerical parity verification.
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path
from typing import Dict, Tuple

import numpy as np
import torch

from model.features_ref_v2 import (
    FEATURE_DIM_V2,
    GlobalEnergyProfile,
    extract_features_v2,
    prescan_global_energy_profile,
)
from model.seg_net_v2 import (
    OP_CONCAT_SKIP_PW,
    SEG_V2_OUT_DIM,
    SegNetV2,
    forward_seg_v2_quantized_numpy,
    quantize_folded_seg_v2,
)
from model.vad_net_v2 import (
    ExportLayerSpecV2,
    OP_CONV_1D,
    OP_DEPTHWISE_1D,
    OP_LOCAL_SE,
    OP_POINTWISE_1D,
)


def load_seg_v2_tgnn_bytes(raw: bytes):
    """Unpack a `.tgnn v2` (`arch_id=3`) binary directly into `(specs, scales, biases, weights_i8)`."""
    if len(raw) < 64:
        raise ValueError(f"Invalid .tgnn length: {len(raw)}")
    magic, ver, arch, sr, hop, in_d, out_d, hid, n_layers, _res, w_bytes, ch_cnt, crc, tag = struct.unpack(
        "<4sHHIHHHHHHIII28s", raw[:64]
    )
    if magic != b"TGNN" or ver != 2 or arch != 3:
        raise ValueError(f"Unsupported .tgnn header: magic={magic!r}, ver={ver}, arch={arch}")
    calc_crc = zlib.crc32(raw[64:]) & 0xFFFFFFFF
    if calc_crc != crc:
        raise ValueError(f"CRC32 mismatch: header=0x{crc:08x}, actual=0x{calc_crc:08x}")

    off = 64
    specs = []
    for i in range(n_layers):
        op_k, act_k, res_m, k, s, d, c_in, c_out, _p_idx, _w_off = struct.unpack(
            "<BBBBHHHHII", raw[off : off + 20]
        )
        off += 20
        specs.append(ExportLayerSpecV2(f"L{i:02d}", op_k, act_k, res_m, k, s, d, c_in, c_out, None))
    scales = np.frombuffer(raw[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    biases = np.frombuffer(raw[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    weights_i8 = np.frombuffer(raw[off : off + w_bytes], dtype="i1").copy()
    off += w_bytes
    if off != len(raw):
        raise ValueError(f"Trailing bytes in .tgnn: consumed {off}, total {len(raw)}")
    return specs, scales, biases, weights_i8


def pack_seg_v2_tgnn_bytes(model: SegNetV2, model_tag: str = "tgrid-seg-2.0") -> bytes:
    """Pack a `SegNetV2` into exact `.tgnn v2` binary format (`arch_id = 3`)."""
    specs, scales, biases, weights_i8 = quantize_folded_seg_v2(model)
    num_layers = len(specs)
    channel_count = int(scales.size)
    weight_bytes = int(weights_i8.size)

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

    tag_bytes = model_tag.encode("utf-8")[:27]
    tag_padded = tag_bytes + b"\x00" * (28 - len(tag_bytes))

    header = struct.pack(
        "<4sHHIHHHHHHIII28s",
        b"TGNN",
        2,               # version = 2
        3,               # arch_id = 3 (TGrid-Seg 2.0)
        16000,           # sample_rate
        160,             # hop_samples
        FEATURE_DIM_V2,  # in_dim = 48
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
