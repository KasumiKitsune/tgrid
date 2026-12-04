"""
Regenerate numerical parity golden fixtures (`nn_parity_golden.bin`, `nn_parity_vad_v2_golden.bin`,
`nn_parity_seg_v2_golden.bin`) directly from `.tgnn` weight files (v1, VAD v2, or Seg v2),
with header length and IEEE CRC32 verification.
"""
from __future__ import annotations

import argparse
import struct
import sys
import zlib
from pathlib import Path
from typing import Dict, Optional, Tuple

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
sys.path.insert(0, str(SCRIPT_DIR))

from export_seg_v2_tgnn import generate_seg_v2_parity_golden_from_tgnn
from export_vad_v2_tgnn import generate_vad_v2_parity_golden_from_tgnn
from model.features_ref import extract_features
from model.microseg_net import ExportLayerSpec, forward_quantized_numpy

DEFAULT_FIXTURES_DIR = REPO_ROOT / "crates" / "tg-core" / "tests" / "fixtures"
DEFAULT_WEIGHTS_DIR = REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "weights"


def inspect_and_validate_tgnn(path: Path) -> Tuple[int, int, bytes]:
    """Validate `.tgnn` existence, magic, exact payload length, and IEEE CRC32; return `(ver, arch, raw)`."""
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f".tgnn weight file not found: {path}")

    raw = path.read_bytes()
    if len(raw) < 64:
        raise ValueError(f"Invalid .tgnn file (length {len(raw)} < 64 bytes): {path}")

    magic, ver, arch, _sr, _hop, _in_d, _out_d, _hid, n_layers, _res, w_bytes, ch_cnt, crc_expected, _tag = (
        struct.unpack("<4sHHIHHHHHHIII28s", raw[:64])
    )
    if magic != b"TGNN":
        raise ValueError(f"Invalid .tgnn magic {magic!r} in {path}")

    if ver == 1:
        desc_bytes = 16
    elif ver == 2:
        desc_bytes = 20
    else:
        raise ValueError(f"Unsupported .tgnn version {ver} in {path}")

    expected_len = 64 + n_layers * desc_bytes + ch_cnt * 8 + w_bytes
    if len(raw) != expected_len:
        raise ValueError(
            f"Invalid .tgnn length in {path}: expected {expected_len} bytes, got {len(raw)} bytes"
        )

    crc_actual = zlib.crc32(raw[64:]) & 0xFFFFFFFF
    if crc_actual != crc_expected:
        raise ValueError(
            f"IEEE CRC32 mismatch in {path}: header=0x{crc_expected:08x}, actual=0x{crc_actual:08x}"
        )

    return int(ver), int(arch), raw


def load_tgnn_file(path: Path):
    """Load and validate a v1 `(ver=1, arch=1)` `.tgnn` file into `(specs, scales, biases, weights_i8)`."""
    ver, arch, b = inspect_and_validate_tgnn(path)
    if (ver, arch) != (1, 1):
        raise ValueError(f"load_tgnn_file expects v1 (1, 1), got (ver={ver}, arch={arch}) in {path}")

    _magic, _ver, _arch, _sr, _hop, _in_d, _out_d, _hid, n_layers, _res, w_bytes, ch_cnt, _crc, _tag = (
        struct.unpack("<4sHHIHHHHHHIII28s", b[:64])
    )
    specs = []
    off = 64
    for i in range(n_layers):
        op, act, res, k, dil, c_in, c_out, _p_idx, _w_off = struct.unpack("<BBBBHHHHI", b[off : off + 16])
        off += 16
        specs.append(ExportLayerSpec(f"L{i:02d}", op, act, res, k, dil, c_in, c_out, None))
    scales = np.frombuffer(b[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    biases = np.frombuffer(b[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    weights = np.frombuffer(b[off : off + w_bytes], dtype="i1").copy()
    return specs, scales, biases, weights


def generate_v1_parity_golden_from_tgnn(tgnn_path: Path, out_path: Path) -> Tuple[int, Dict[str, object]]:
    specs, scales, biases, weights_i8 = load_tgnn_file(tgnn_path)

    rng = np.random.default_rng(12345)
    # Case A: 16 kHz, 0.20s
    sr_a = 16000
    t_a = np.arange(3200, dtype=np.float64) / sr_a
    pcm_a = np.zeros_like(t_a)
    w = rng.standard_normal(800)
    pcm_a[:800] = (w - 0.92 * np.roll(w, 1)) * 0.14
    pcm_a[800:1440] = rng.standard_normal(640) * 1e-4
    pcm_a[1440:1920] = rng.standard_normal(480) * 0.18
    pcm_a[1920:] = 0.28 * np.sin(2 * np.pi * 185 * t_a[1920:]) + 0.16 * np.sin(2 * np.pi * 740 * t_a[1920:])
    pcm_a = pcm_a.astype(np.float32)

    # Case B: 44.1 kHz, 0.08s
    sr_b = 44100
    t_b = np.arange(3528, dtype=np.float64) / sr_b
    pcm_b = (
        0.02
        + 0.25 * np.sin(2 * np.pi * 220.0 * t_b)
        + 0.15 * np.sin(2 * np.pi * 1320.0 * t_b)
        + 0.05 * rng.standard_normal(len(t_b))
    ).astype(np.float32)

    # Case C: 8 kHz, 0.14s
    sr_c = 8000
    t_c = np.arange(1120, dtype=np.float64) / sr_c
    pcm_c = np.concatenate(
        [
            0.22 * np.sin(2 * np.pi * 160.0 * t_c[:560]) + 0.12 * np.sin(2 * np.pi * 960.0 * t_c[:560]),
            0.002 * rng.standard_normal(560),
        ]
    ).astype(np.float32)

    cases = [(sr_a, pcm_a), (sr_b, pcm_b), (sr_c, pcm_c)]
    buf = bytearray()
    buf += struct.pack("<4sHH", b"TGGN", 1, len(cases))
    info: Dict[str, object] = {}
    for idx, (sr, pcm) in enumerate(cases):
        feats = extract_features(pcm, sr).astype(np.float32)
        logits = forward_quantized_numpy(feats, specs, scales, biases, weights_i8).astype(np.float32)
        buf += struct.pack("<IIIHH", sr, len(pcm), feats.shape[0], 32, 12)
        buf += np.ascontiguousarray(pcm, dtype="<f4").tobytes()
        buf += np.ascontiguousarray(feats, dtype="<f4").tobytes()
        buf += np.ascontiguousarray(logits, dtype="<f4").tobytes()
        info[f"case_{idx}"] = {"sr": sr, "samples": len(pcm), "frames": int(feats.shape[0])}

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(bytes(buf))
    return len(buf), info


def default_golden_path_for_arch(ver: int, arch: int, fixtures_dir: Path = DEFAULT_FIXTURES_DIR) -> Path:
    if (ver, arch) == (1, 1):
        return fixtures_dir / "nn_parity_golden.bin"
    if (ver, arch) == (2, 2):
        return fixtures_dir / "nn_parity_vad_v2_golden.bin"
    if (ver, arch) == (2, 3):
        return fixtures_dir / "nn_parity_seg_v2_golden.bin"
    raise ValueError(f"Unsupported .tgnn (ver={ver}, arch={arch})")


def regenerate_golden_for_tgnn(
    tgnn_path: Path,
    out_path: Optional[Path] = None,
) -> Tuple[Path, int, Dict[str, object]]:
    ver, arch, _ = inspect_and_validate_tgnn(tgnn_path)
    target = out_path if out_path is not None else default_golden_path_for_arch(ver, arch)
    target.parent.mkdir(parents=True, exist_ok=True)

    if (ver, arch) == (1, 1):
        n_bytes, info = generate_v1_parity_golden_from_tgnn(tgnn_path, target)
    elif (ver, arch) == (2, 2):
        n_bytes, info = generate_vad_v2_parity_golden_from_tgnn(tgnn_path, target)
    elif (ver, arch) == (2, 3):
        n_bytes, info = generate_seg_v2_parity_golden_from_tgnn(tgnn_path, target)
    else:
        raise ValueError(f"Unsupported .tgnn header (ver={ver}, arch={arch}) in {tgnn_path}")

    return target, n_bytes, info


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Regenerate Rust/Python parity golden fixtures (.bin) from .tgnn weight files."
    )
    ap.add_argument(
        "tgnn_pos",
        nargs="?",
        default=None,
        help="Optional positional path to .tgnn file (backward-compatible)",
    )
    ap.add_argument(
        "out_pos",
        nargs="?",
        default=None,
        help="Optional positional path to output .bin fixture (backward-compatible)",
    )
    ap.add_argument(
        "--tgnn",
        type=str,
        default=None,
        help="Path to input .tgnn weight file (v1=(1,1), VAD v2=(2,2), Seg v2=(2,3))",
    )
    ap.add_argument(
        "--out",
        type=str,
        default=None,
        help="Path to output golden .bin fixture (defaults to crates/tg-core/tests/fixtures/...)",
    )
    return ap


def main(argv: Optional[list[str]] = None) -> int:
    ap = build_arg_parser()
    args = ap.parse_args(argv)

    tgnn_arg = args.tgnn if args.tgnn is not None else args.tgnn_pos
    out_arg = args.out if args.out is not None else args.out_pos

    if tgnn_arg is not None:
        tgnn_path = Path(tgnn_arg)
        out_path = Path(out_arg) if out_arg is not None else None
        target, n_bytes, info = regenerate_golden_for_tgnn(tgnn_path, out_path)
        print(f"Regenerated {target} ({n_bytes} bytes) from {tgnn_path}: {info}")
        return 0

    if out_arg is not None:
        ap.error("--out cannot be specified without --tgnn")

    # Zero-arg mode: refresh all present official v2 (and optional v1) golden fixtures
    candidates = [
        (DEFAULT_WEIGHTS_DIR / "tgrid-vad-1.0.tgnn", DEFAULT_FIXTURES_DIR / "nn_parity_vad_v2_golden.bin"),
        (DEFAULT_WEIGHTS_DIR / "tgrid-seg-2.0.tgnn", DEFAULT_FIXTURES_DIR / "nn_parity_seg_v2_golden.bin"),
    ]
    refreshed = 0
    for w_path, f_path in candidates:
        if w_path.is_file():
            target, n_bytes, info = regenerate_golden_for_tgnn(w_path, f_path)
            print(f"Regenerated {target} ({n_bytes} bytes) from {w_path}: {info}")
            refreshed += 1

    if refreshed == 0:
        raise FileNotFoundError(
            f"No official .tgnn weights found in {DEFAULT_WEIGHTS_DIR}; specify --tgnn explicitly."
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
