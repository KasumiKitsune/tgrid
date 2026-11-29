"""
Export & load `TGrid-VAD 2.0` (`VadNetV2`) in exact binary `.tgnn v2` format (~190 KiB),
and generate `nn_parity_vad_v2_golden.bin` for Python vs Rust numerical parity verification.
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
from model.vad_net_v2 import (
    ExportLayerSpecV2,
    OP_BIGRU,
    OP_CONV_1D,
    OP_DEPTHWISE_1D,
    OP_LOCAL_SE,
    OP_POINTWISE_1D,
    VadNetV2,
    forward_vad_v2_quantized_numpy,
    quantize_folded_vad_v2,
)


def load_vad_v2_tgnn_bytes(raw: bytes):
    """Unpack a `.tgnn v2` (`arch_id=2`) binary directly into `(specs, scales, biases, weights_i8)`."""
    if len(raw) < 64:
        raise ValueError(f"Invalid .tgnn length: {len(raw)}")
    magic, ver, arch, sr, hop, in_d, out_d, hid, n_layers, _res, w_bytes, ch_cnt, crc, tag = struct.unpack(
        "<4sHHIHHHHHHIII28s", raw[:64]
    )
    if magic != b"TGNN" or ver != 2 or arch != 2:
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


def pack_vad_v2_tgnn_bytes(model: VadNetV2, model_tag: str = "tgrid-vad-2.0") -> bytes:
    """Pack a `VadNetV2` into exact `.tgnn v2` binary format (arch_id=2)."""
    specs, scales, biases, weights_i8 = quantize_folded_vad_v2(model)
    num_layers = len(specs)
    channel_count = int(scales.size)
    weight_bytes = int(weights_i8.size)

    # LayerDescV2: 20 bytes each (<BBBBHHHHII)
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
        if spec.op_kind == OP_POINTWISE_1D:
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
        elif spec.op_kind == OP_BIGRU:
            p_idx += 12 * spec.c_out
            w_off += 6 * spec.c_out * (spec.c_in + spec.c_out)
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
        2,              # version = 2
        2,              # arch_id = 2 (TGrid-VAD 2.0)
        16000,          # sample_rate
        160,            # hop_samples
        FEATURE_DIM_V2, # in_dim = 48
        6,              # out_dim = 6 (2x 10ms subframes x 3 probs)
        model.hidden_dim,
        num_layers,
        0,              # flags/reserved
        weight_bytes,
        channel_count,
        crc,
        tag_padded,
    )
    assert len(header) == 64
    return header + payload


def _write_vad_v2_parity_golden_from_arrays(
    specs,
    scales: np.ndarray,
    biases: np.ndarray,
    weights_i8: np.ndarray,
    out_path: Path,
) -> Tuple[int, Dict[str, object]]:
    """
    Generate `nn_parity_vad_v2_golden.bin` with 4 diverse cases:
      Case 0: 16 kHz loud + weak alternating speech on noise floor (tests dual-anchor SNR + noise-floor voicing!)
      Case 1: 44.1 kHz non-integer ratio with DC offset (tests Hann-Sinc resampler + GlobalEnergyProfile)
      Case 2: 8 kHz narrowband + pure digital silence tail (tests edge clamping & silence safety)
      Case 3: 16 kHz odd-frame length with explicit GlobalEnergyProfile override (tests chunked profile parity)

    Binary layout (little-endian):
      Magic: b"TGV2" (4B), version: u16=1, num_cases: u16=4
      For each case:
        sample_rate: u32, num_samples: u32, num_frames: u32, feat_dim: u16=48, out_dim: u16=3
        use_explicit_profile: u32 (0 or 1), prof_noise_db: f64, prof_peak_db: f64, prof_dyn_db: f64
        prescan_noise_db: f64, prescan_peak_db: f64, prescan_dyn_db: f64
        pcm: [f32; num_samples]
        feats: [f32; num_frames * 48]
        logits: [f32; num_frames * 3]
    """
    rng = np.random.default_rng(20261129)

    # Case 0: 16 kHz, 0.50s (8000 samples -> 50 frames): loud (-6 dB) + silence + weak (-40 dB) speech on -62 dB noise
    sr0 = 16000
    t0 = np.arange(8000, dtype=np.float64) / sr0
    pcm0 = rng.standard_normal(len(t0)) * 0.0008  # ~ -62 dBFS floor
    # 0.05-0.18s loud harmonic speech
    m_loud = (t0 >= 0.05) & (t0 < 0.18)
    pcm0[m_loud] += 0.50 * np.sin(2 * np.pi * 165.0 * t0[m_loud]) + 0.25 * np.sin(2 * np.pi * 495.0 * t0[m_loud])
    # 0.26-0.31s weak fricative
    m_fric = (t0 >= 0.26) & (t0 < 0.31)
    w = rng.standard_normal(int(np.sum(m_fric)))
    pcm0[m_fric] += (w - 0.92 * np.roll(w, 1)) * 0.008
    # 0.31-0.45s weak vowel (-40 dBFS, +22 dB above floor!)
    m_weak = (t0 >= 0.31) & (t0 < 0.45)
    pcm0[m_weak] += 0.010 * np.sin(2 * np.pi * 210.0 * t0[m_weak]) + 0.006 * np.sin(2 * np.pi * 630.0 * t0[m_weak])
    pcm0 = pcm0.astype(np.float32)

    # Case 1: 44.1 kHz, 0.15s with DC offset
    sr1 = 44100
    t1 = np.arange(int(sr1 * 0.15), dtype=np.float64) / sr1
    pcm1 = (
        0.025
        + 0.22 * np.sin(2 * np.pi * 190.0 * t1)
        + 0.12 * np.sin(2 * np.pi * 1140.0 * t1)
        + 0.02 * rng.standard_normal(len(t1))
    ).astype(np.float32)

    # Case 2: 8 kHz, 0.20s -> speech + pure digital zero silence
    sr2 = 8000
    t2 = np.arange(1600, dtype=np.float64) / sr2
    pcm2 = np.zeros_like(t2, dtype=np.float32)
    pcm2[:640] = (0.18 * np.sin(2 * np.pi * 150.0 * t2[:640]) + 0.08 * np.sin(2 * np.pi * 750.0 * t2[:640])).astype(np.float32)

    # Case 3: 16 kHz, 0.23s (odd frame count T=23) with explicit global profile override
    sr3 = 16000
    t3 = np.arange(3680, dtype=np.float64) / sr3
    pcm3 = (0.003 * rng.standard_normal(len(t3)) + 0.04 * np.sin(2 * np.pi * 180.0 * t3)).astype(np.float32)
    prof3 = GlobalEnergyProfile(noise_floor_db=-64.0, peak_ref_db=-10.5, dynamic_range_db=53.5)

    cases = [
        (sr0, pcm0, None),
        (sr1, pcm1, None),
        (sr2, pcm2, None),
        (sr3, pcm3, prof3),
    ]

    buf = bytearray()
    buf += struct.pack("<4sHH", b"TGV2", 1, len(cases))

    info: Dict[str, object] = {}
    for idx, (sr, pcm, explicit_prof) in enumerate(cases):
        prescan = prescan_global_energy_profile(pcm, sr)
        feats = extract_features_v2(pcm, sr, global_profile=explicit_prof).astype(np.float32)
        logits = forward_vad_v2_quantized_numpy(feats, specs, scales, biases, weights_i8).astype(np.float32)
        t_len = feats.shape[0]

        use_prof = 1 if explicit_prof is not None else 0
        p = explicit_prof if explicit_prof is not None else GlobalEnergyProfile(-100.0, -55.0, 0.0)
        buf += struct.pack(
            "<IIIHHIdddddd",
            sr,
            len(pcm),
            t_len,
            FEATURE_DIM_V2,
            3,
            use_prof,
            p.noise_floor_db,
            p.peak_ref_db,
            p.dynamic_range_db,
            prescan.noise_floor_db,
            prescan.peak_ref_db,
            prescan.dynamic_range_db,
        )
        buf += np.ascontiguousarray(pcm, dtype="<f4").tobytes()
        buf += np.ascontiguousarray(feats, dtype="<f4").tobytes()
        buf += np.ascontiguousarray(logits, dtype="<f4").tobytes()
        info[f"case_{idx}"] = {"sr": sr, "samples": len(pcm), "frames": t_len}

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(bytes(buf))
    return len(buf), info


def generate_vad_v2_parity_golden(model: VadNetV2, out_path: Path) -> Tuple[int, Dict[str, object]]:
    specs, scales, biases, weights_i8 = quantize_folded_vad_v2(model)
    return _write_vad_v2_parity_golden_from_arrays(specs, scales, biases, weights_i8, out_path)


def generate_vad_v2_parity_golden_from_tgnn(tgnn_path: Path, out_path: Path) -> Tuple[int, Dict[str, object]]:
    specs, scales, biases, weights_i8 = load_vad_v2_tgnn_bytes(tgnn_path.read_bytes())
    return _write_vad_v2_parity_golden_from_arrays(specs, scales, biases, weights_i8, out_path)


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--from-tgnn", type=str, default="", help="Load existing .tgnn v2 weights directly to refresh golden fixture")
    ap.add_argument("--smoke-out", type=str, default="", help="Write smoke .tgnn and golden bin for parity test")
    ap.add_argument("--golden-out", type=str, default="", help="Path to write nn_parity_vad_v2_golden.bin")
    args = ap.parse_args()

    if args.from_tgnn:
        if not args.golden_out:
            raise SystemExit("--from-tgnn requires --golden-out")
        n_bytes, info = generate_vad_v2_parity_golden_from_tgnn(Path(args.from_tgnn), Path(args.golden_out))
        print(f"Refreshed golden parity fixture ({n_bytes} B) from {args.from_tgnn} -> {args.golden_out}: {info}")
        raise SystemExit(0)

    torch.manual_seed(42)
    model = VadNetV2(dropout=0.0)
    model.eval()
    raw = pack_vad_v2_tgnn_bytes(model, model_tag="tgrid-vad-2.0-smoke")
    print(f"Packed .tgnn v2 size: {len(raw)} bytes ({len(raw) / 1024:.2f} KiB)")

    if args.smoke_out:
        p = Path(args.smoke_out)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(raw)
        print(f"Wrote smoke .tgnn to {p}")
    if args.golden_out:
        n_bytes, info = generate_vad_v2_parity_golden(model, Path(args.golden_out))
        print(f"Wrote golden parity fixture ({n_bytes} B) to {args.golden_out}: {info}")

    # Verify QAT forward works with torch._VF.gru
    model.train()
    model.enable_qat(True)
    x_dummy = torch.randn(2, 120, FEATURE_DIM_V2, requires_grad=True)
    y_qat = model(x_dummy)
    y_qat.sum().backward()
    assert x_dummy.grad is not None and torch.isfinite(x_dummy.grad).all()
    print(f"QAT forward/backward OK: output shape {tuple(y_qat.shape)}")

    # Verify folded FP32 vs quantized NumPy closeness
    model.eval()
    model.enable_qat(False)
    specs, scales, biases, weights_i8 = quantize_folded_vad_v2(model)
    with torch.no_grad():
        x_np = np.random.default_rng(7).standard_normal((123, FEATURE_DIM_V2)).astype(np.float32) * 0.5
        y_np = forward_vad_v2_quantized_numpy(x_np, specs, scales, biases, weights_i8)
        y_pt = model(torch.from_numpy(x_np[None, :, :])).squeeze(0).numpy()
        print(f"FP32 vs INT8-NumPy max_abs_diff = {np.max(np.abs(y_np - y_pt)):.4e}, mean_abs_diff = {np.mean(np.abs(y_np - y_pt)):.4e}")
