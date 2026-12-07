"""
Verify exact numerical parity between Rust (`features.rs` / `features_v2.rs` via `feat-dump-cli`)
and Python (`features_ref.py` / `features_ref_v2.py`) across:
  - v1 (32-dim) & v2 (48-dim + GlobalEnergyProfile)
  - Multi-sample-rate (8k / 16k / 22.05k / 24k / 32k / 44.1k / 48k)
  - 48 kHz ultrasonic (16 kHz cosine) boxcar anti-aliasing prescan rejection
  - 10 Hz sub-60 Hz wind-rumble RC high-pass attenuation
  - 24-bit PCM WAV & WAVE_FORMAT_EXTENSIBLE WAV (PCM24 & IEEE Float32)
  - 0-frame & 1-frame ultra-short inputs
  - Pathological `f32::MAX / -f32::MAX / NaN / +/-Inf` inputs
  - 15-second long audio (`T = 1500 > 1200` frames, exercising sliding P95 & P08 anchor interpolation)
"""
from __future__ import annotations

import argparse
import os
import shutil
import struct
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Optional, Tuple

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
CLI_MAIN_RS = SCRIPT_DIR / "feat-dump-cli" / "main.rs"
sys.path.insert(0, str(SCRIPT_DIR))

from model.features_ref import FEATURE_DIM, extract_features
from model.features_ref_v2 import (
    FEATURE_DIM_V2,
    GlobalEnergyProfile,
    extract_features_v2,
    prescan_global_energy_profile,
)
from model.features_ref_v3 import FEATURE_DIM_V3, extract_features_v3

KSDATAFORMAT_SUBTYPE_TAIL = b"\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71"


def find_default_rustc() -> str:
    env_rustc = os.environ.get("RUSTC", "").strip()
    if env_rustc and Path(env_rustc).exists():
        return env_rustc
    candidates = [
        "/working_dir/c_0d7298a29f874b83/cross_platform_test/option_a_rust/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin/rustc",
        shutil.which("rustc") or "",
        "/usr/bin/rustc",
    ]
    for c in candidates:
        if c and Path(c).exists():
            return c
    raise FileNotFoundError("No usable `rustc` binary found")


def _candidate_exec_dirs() -> list[Path]:
    dirs: list[Path] = []
    for env_key in ("FEAT_DUMP_EXEC_DIR", "FEAT_DUMP_TMPDIR", "TGRID_EXEC_TMPDIR"):
        val = os.environ.get(env_key, "").strip()
        if val:
            dirs.append(Path(val))
    dirs.append(Path(tempfile.gettempdir()))
    dirs.append(Path.cwd())
    dirs.append(Path.home() / ".cache")
    return dirs


@contextmanager
def acquire_feat_dump_cli(
    exe_path: Optional[Path] = None,
    rustc_bin: Optional[str] = None,
) -> Iterator[Path]:
    """Yield an executable `feat_dump_cli` path, compiling into an exec-capable temp dir if needed and cleaning up."""
    if exe_path is not None:
        if not exe_path.is_file():
            raise FileNotFoundError(f"Specified feat_dump_cli binary does not exist: {exe_path}")
        yield exe_path
        return

    rustc = rustc_bin or find_default_rustc()
    last_err: Optional[Exception] = None

    for base_dir in _candidate_exec_dirs():
        created_base = False
        tmp_dir: Optional[Path] = None
        try:
            if not base_dir.exists():
                base_dir.mkdir(parents=True, exist_ok=True)
                created_base = True
            tmp_dir = Path(tempfile.mkdtemp(prefix="feat_dump_cli_", dir=str(base_dir)))
            out_bin = tmp_dir / ("feat_dump_cli.exe" if os.name == "nt" else "feat_dump_cli")
            subprocess.run(
                [rustc, "--edition", "2021", "-O", "-o", str(out_bin), str(CLI_MAIN_RS)],
                check=True,
                capture_output=True,
                text=True,
            )
            if os.name != "nt":
                os.chmod(out_bin, 0o755)
            # Probe execution to detect `noexec` mounts (e.g. /tmp mounted with noexec)
            probe = subprocess.run([str(out_bin), "--help"], capture_output=True, text=True)
            if probe.returncode != 0:
                raise RuntimeError(f"Probe failed with rc={probe.returncode}: {probe.stderr}")
        except (PermissionError, OSError, subprocess.CalledProcessError, RuntimeError) as exc:
            last_err = exc
            if tmp_dir is not None:
                shutil.rmtree(tmp_dir, ignore_errors=True)
            if created_base:
                try:
                    base_dir.rmdir()
                except OSError:
                    pass
            continue

        try:
            yield out_bin
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)
            if created_base:
                try:
                    base_dir.rmdir()
                except OSError:
                    pass
        return

    raise RuntimeError(f"Failed to compile and execute feat_dump_cli in any candidate dir; last error: {last_err}")


def write_pcm24_wav(path: Path, samples: np.ndarray, sample_rate: int, extensible: bool = False) -> np.ndarray:
    """Write mono 24-bit signed PCM WAV (standard or WAVE_FORMAT_EXTENSIBLE) and return exact quantized f32 PCM."""
    arr = np.clip(np.asarray(samples, dtype=np.float64).reshape(-1), -1.0, 8388607.0 / 8388608.0)
    q24 = np.round(arr * 8388608.0).astype(np.int32)
    q24 = np.clip(q24, -8388608, 8388607)

    raw_bytes = bytearray(q24.size * 3)
    u24 = (q24 & 0xFFFFFF).astype(np.uint32)
    raw_bytes[0::3] = (u24 & 0xFF).astype(np.uint8).tobytes()
    raw_bytes[1::3] = ((u24 >> 8) & 0xFF).astype(np.uint8).tobytes()
    raw_bytes[2::3] = ((u24 >> 16) & 0xFF).astype(np.uint8).tobytes()

    channels = 1
    block_align = 3 * channels
    byte_rate = sample_rate * block_align
    if extensible:
        subformat = struct.pack("<HH", 0x0001, 0x0000) + KSDATAFORMAT_SUBTYPE_TAIL
        fmt_payload = struct.pack(
            "<HHIIHHHHI16s",
            0xFFFE,
            channels,
            sample_rate,
            byte_rate,
            block_align,
            24,
            22,
            24,
            0x00000004,
            subformat,
        )
    else:
        fmt_payload = struct.pack("<HHIIHH", 1, channels, sample_rate, byte_rate, block_align, 24)

    data_bytes = bytes(raw_bytes)
    pad = b"\x00" if (len(data_bytes) & 1) else b""
    riff_size = 4 + (8 + len(fmt_payload)) + (8 + len(data_bytes) + len(pad))
    wav = (
        struct.pack("<4sI4s", b"RIFF", riff_size, b"WAVE")
        + struct.pack("<4sI", b"fmt ", len(fmt_payload))
        + fmt_payload
        + struct.pack("<4sI", b"data", len(data_bytes))
        + data_bytes
        + pad
    )
    path.write_bytes(wav)
    return (q24.astype(np.float32) / np.float32(8388608.0)).astype(np.float32)


def write_extensible_float32_wav(path: Path, samples: np.ndarray, sample_rate: int) -> np.ndarray:
    arr = np.ascontiguousarray(samples, dtype="<f4").reshape(-1)
    data_bytes = arr.tobytes()
    channels = 1
    block_align = 4
    byte_rate = sample_rate * block_align
    subformat = struct.pack("<HH", 0x0003, 0x0000) + KSDATAFORMAT_SUBTYPE_TAIL
    fmt_payload = struct.pack(
        "<HHIIHHHHI16s",
        0xFFFE,
        channels,
        sample_rate,
        byte_rate,
        block_align,
        32,
        22,
        32,
        0x00000004,
        subformat,
    )
    riff_size = 4 + (8 + len(fmt_payload)) + (8 + len(data_bytes))
    wav = (
        struct.pack("<4sI4s", b"RIFF", riff_size, b"WAVE")
        + struct.pack("<4sI", b"fmt ", len(fmt_payload))
        + fmt_payload
        + struct.pack("<4sI", b"data", len(data_bytes))
        + data_bytes
    )
    path.write_bytes(wav)
    return arr.copy()


def _parse_feat_file(path: Path, expected_dim: int) -> np.ndarray:
    raw = path.read_bytes()
    n_frames, dim = struct.unpack("<II", raw[:8])
    assert dim == expected_dim, f"Expected dim={expected_dim}, got {dim}"
    if n_frames == 0:
        assert len(raw) == 8
        return np.zeros((0, expected_dim), dtype=np.float32)
    arr = np.frombuffer(raw[8:], dtype="<f4").reshape(n_frames, dim).copy()
    return arr


def run_rust_feat_v1(exe: Path, pcm: np.ndarray, sr: int) -> np.ndarray:
    with tempfile.TemporaryDirectory() as td:
        in_p = Path(td) / "in.f32"
        out_p = Path(td) / "out.f32"
        np.ascontiguousarray(pcm, dtype="<f4").tofile(in_p)
        subprocess.run([str(exe), "f32", str(in_p), str(sr), str(out_p)], check=True)
        return _parse_feat_file(out_p, FEATURE_DIM)


def run_rust_feat_v2(
    exe: Path,
    pcm: np.ndarray,
    sr: int,
    explicit_prof: Optional[GlobalEnergyProfile] = None,
) -> np.ndarray:
    with tempfile.TemporaryDirectory() as td:
        in_p = Path(td) / "in.f32"
        out_p = Path(td) / "out.f32"
        np.ascontiguousarray(pcm, dtype="<f4").tofile(in_p)
        cmd = [str(exe), "v2-f32", str(in_p), str(sr), str(out_p)]
        if explicit_prof is not None:
            cmd.extend(
                [
                    repr(float(explicit_prof.noise_floor_db)),
                    repr(float(explicit_prof.peak_ref_db)),
                    repr(float(explicit_prof.dynamic_range_db)),
                ]
            )
        subprocess.run(cmd, check=True)
        return _parse_feat_file(out_p, FEATURE_DIM_V2)


def run_rust_feat_v3(
    exe: Path,
    pcm: np.ndarray,
    sr: int,
    explicit_prof: Optional[GlobalEnergyProfile] = None,
) -> np.ndarray:
    with tempfile.TemporaryDirectory() as td:
        in_p = Path(td) / "in.f32"
        out_p = Path(td) / "out.f32"
        np.ascontiguousarray(pcm, dtype="<f4").tofile(in_p)
        cmd = [str(exe), "v3-f32", str(in_p), str(sr), str(out_p)]
        if explicit_prof is not None:
            cmd.extend(
                [
                    repr(float(explicit_prof.noise_floor_db)),
                    repr(float(explicit_prof.peak_ref_db)),
                    repr(float(explicit_prof.dynamic_range_db)),
                ]
            )
        subprocess.run(cmd, check=True)
        return _parse_feat_file(out_p, FEATURE_DIM_V3)


def run_rust_profile_f32(exe: Path, pcm: np.ndarray, sr: int) -> Tuple[float, float, float]:
    with tempfile.TemporaryDirectory() as td:
        in_p = Path(td) / "in.f32"
        out_p = Path(td) / "prof.f32"
        np.ascontiguousarray(pcm, dtype="<f4").tofile(in_p)
        subprocess.run([str(exe), "v2-profile-f32", str(in_p), str(sr), str(out_p)], check=True)
        raw = out_p.read_bytes()
        assert len(raw) == 12, f"Expected 12-byte profile, got {len(raw)}"
        nf, pk, dr = struct.unpack("<fff", raw)
        return float(nf), float(pk), float(dr)


def run_parity_suite(exe: Path, verbose: bool = True) -> dict[str, float]:
    rng = np.random.default_rng(777)

    # 1. Multi-sample-rate + short/long + NaN/Inf + anti-aliasing + HPF strict parity cases
    sr_cases: list[tuple[str, int, np.ndarray]] = [
        (
            "8kHz narrowband + noise",
            8000,
            np.concatenate(
                [
                    0.22 * np.sin(2 * np.pi * 150 * np.arange(1600) / 8000),
                    0.001 * rng.standard_normal(1600),
                ]
            ).astype(np.float32),
        ),
        (
            "16kHz speech-like",
            16000,
            (
                0.25 * np.sin(2 * np.pi * 180 * np.arange(4800) / 16000)
                + 0.08 * rng.standard_normal(4800)
            ).astype(np.float32),
        ),
        (
            "22.05kHz harmonics",
            22050,
            (
                0.20 * np.sin(2 * np.pi * 210 * np.arange(4410) / 22050)
                + 0.05 * rng.standard_normal(4410)
            ).astype(np.float32),
        ),
        (
            "24kHz TTS-rate",
            24000,
            (
                -0.015
                + 0.24 * np.sin(2 * np.pi * 195 * np.arange(4800) / 24000)
                + 0.09 * np.sin(2 * np.pi * 1400 * np.arange(4800) / 24000)
            ).astype(np.float32),
        ),
        (
            "32kHz half-way rounding",
            32000,
            (0.18 * np.sin(2 * np.pi * 260 * np.arange(481) / 32000)).astype(np.float32),
        ),
        (
            "44.1kHz + DC offset",
            44100,
            (
                0.03
                + 0.20 * np.sin(2 * np.pi * 240 * np.arange(8820) / 44100)
                + 0.10 * np.sin(2 * np.pi * 1900 * np.arange(8820) / 44100)
                + 0.04 * rng.standard_normal(8820)
            ).astype(np.float32),
        ),
        (
            "48kHz broadband",
            48000,
            (
                0.18 * np.sin(2 * np.pi * 175 * np.arange(9600) / 48000)
                + 0.07 * np.sin(2 * np.pi * 3200 * np.arange(9600) / 48000)
                + 0.02 * rng.standard_normal(9600)
            ).astype(np.float32),
        ),
        ("0-frame empty", 16000, np.zeros((0,), dtype=np.float32)),
        ("1-frame ultra-short (1 sample)", 16000, np.array([0.25], dtype=np.float32)),
        (
            "1-frame ultra-short (64 samples)",
            16000,
            (0.15 * np.sin(2 * np.pi * 300 * np.arange(64) / 16000)).astype(np.float32),
        ),
    ]

    # Non-finite NaN / +Inf / -Inf injected into speech-like waveform (strict < 1e-5 parity)
    nan_inf_pcm = (
        0.18 * np.sin(2 * np.pi * 220 * np.arange(3200) / 16000)
        + 0.03 * rng.standard_normal(3200)
    ).astype(np.float32)
    nan_inf_pcm[0] = np.float32(np.nan)
    nan_inf_pcm[5] = np.float32(np.inf)
    nan_inf_pcm[9] = np.float32(-np.inf)
    nan_inf_pcm[480] = np.float32(np.nan)
    sr_cases.append(("NaN/+Inf/-Inf sanitization 16k", 16000, nan_inf_pcm))
    sr_cases.append(("NaN/+Inf/-Inf sanitization 48k", 48000, nan_inf_pcm))

    # 15-second long audio (T = 1500 > 1200 frames -> sliding P95 in v1 and sliding P08 in v2)
    n_15s = 16000 * 15
    t_15s = np.arange(n_15s, dtype=np.float64) / 16000.0
    env_floor = np.where(t_15s < 7.5, 0.001, 0.008)
    long_15s = (rng.standard_normal(n_15s) * env_floor).astype(np.float64)
    burst_mask = ((t_15s >= 1.2) & (t_15s < 3.4)) | ((t_15s >= 9.0) & (t_15s < 12.2))
    long_15s[burst_mask] += 0.25 * np.sin(2 * np.pi * 185.0 * t_15s[burst_mask]) + 0.12 * np.sin(
        2 * np.pi * 925.0 * t_15s[burst_mask]
    )
    sr_cases.append(("15s long sliding-anchor (T=1500)", 16000, long_15s.astype(np.float32)))

    max_v1_diff = 0.0
    max_v2_diff = 0.0
    max_prof_diff = 0.0

    for name, sr, pcm in sr_cases:
        py_v1 = extract_features(pcm, sr)
        rs_v1 = run_rust_feat_v1(exe, pcm, sr)
        assert py_v1.shape == rs_v1.shape, f"[v1] {name}: shape py={py_v1.shape} rs={rs_v1.shape}"
        assert np.all(np.isfinite(py_v1)) and np.all(np.isfinite(rs_v1)), f"[v1] {name}: non-finite output"
        d1 = float(np.max(np.abs(py_v1 - rs_v1))) if py_v1.size > 0 else 0.0
        max_v1_diff = max(max_v1_diff, d1)
        assert d1 < 5e-5, f"[v1] Parity failed for {name}: {d1}"

        py_v2 = extract_features_v2(pcm, sr)
        rs_v2 = run_rust_feat_v2(exe, pcm, sr)
        assert py_v2.shape == rs_v2.shape, f"[v2] {name}: shape py={py_v2.shape} rs={rs_v2.shape}"
        assert np.all(np.isfinite(py_v2)) and np.all(np.isfinite(rs_v2)), f"[v2] {name}: non-finite output"
        d2 = float(np.max(np.abs(py_v2 - rs_v2))) if py_v2.size > 0 else 0.0
        max_v2_diff = max(max_v2_diff, d2)
        assert d2 < 1e-5, f"[v2] Parity failed for {name}: {d2}"

        py_prof = prescan_global_energy_profile(pcm, sr)
        rs_nf, rs_pk, rs_dr = run_rust_profile_f32(exe, pcm, sr)
        dp = max(
            abs(float(np.float32(py_prof.noise_floor_db)) - rs_nf),
            abs(float(np.float32(py_prof.peak_ref_db)) - rs_pk),
            abs(float(np.float32(py_prof.dynamic_range_db)) - rs_dr),
        )
        max_prof_diff = max(max_prof_diff, dp)
        assert dp < 1e-5, f"[prescan] Parity failed for {name}: py={py_prof} rs=({rs_nf}, {rs_pk}, {rs_dr})"

        if verbose:
            print(
                f"[parity] {name:34s} T={py_v2.shape[0]:4d} v1_diff={d1:.2e} v2_diff={d2:.2e} prof_diff={dp:.2e}"
            )

    # 2. Pathological f32::MAX / -f32::MAX / NaN / +/-Inf overflow stress (clamped to +/-1e7 without Inf/NaN)
    fmax = np.finfo(np.float32).max
    ext_pcm = np.full((3200,), fmax, dtype=np.float32)
    ext_pcm[1::2] = -fmax
    ext_pcm[0] = np.float32(np.nan)
    ext_pcm[1] = np.float32(np.inf)
    ext_pcm[2] = np.float32(-np.inf)
    for sr_ext in (16000, 48000):
        py_e1 = extract_features(ext_pcm, sr_ext)
        rs_e1 = run_rust_feat_v1(exe, ext_pcm, sr_ext)
        py_e2 = extract_features_v2(ext_pcm, sr_ext)
        rs_e2 = run_rust_feat_v2(exe, ext_pcm, sr_ext)
        py_ep = prescan_global_energy_profile(ext_pcm, sr_ext)
        rs_ep = run_rust_profile_f32(exe, ext_pcm, sr_ext)
        assert py_e1.shape == rs_e1.shape and np.all(np.isfinite(py_e1)) and np.all(np.isfinite(rs_e1))
        assert py_e2.shape == rs_e2.shape and np.all(np.isfinite(py_e2)) and np.all(np.isfinite(rs_e2))
        dep = max(
            abs(float(np.float32(py_ep.noise_floor_db)) - rs_ep[0]),
            abs(float(np.float32(py_ep.peak_ref_db)) - rs_ep[1]),
            abs(float(np.float32(py_ep.dynamic_range_db)) - rs_ep[2]),
        )
        max_prof_diff = max(max_prof_diff, dep)
        assert dep < 1e-5, f"f32::MAX prescan parity failed at {sr_ext} Hz: {dep}"
        if verbose:
            print(
                f"[parity] {'f32::MAX/NaN/Inf stress ' + str(sr_ext):34s} T={py_e2.shape[0]:4d} finite=OK prof_diff={dep:.2e}"
            )

    # 3. 48 kHz 16 kHz ultrasonic sine anti-aliasing check
    sr_hi = 48000
    ultra = (0.5 * np.cos(2.0 * np.pi * 16000.0 * np.arange(sr_hi, dtype=np.float64) / sr_hi)).astype(np.float32)
    py_ultra = prescan_global_energy_profile(ultra, sr_hi)
    rs_u_nf, rs_u_pk, rs_u_dr = run_rust_profile_f32(exe, ultra, sr_hi)
    assert py_ultra.peak_ref_db <= -45.0 and rs_u_pk <= -45.0, (
        f"Ultrasonic 16kHz@48kHz was not rejected: py={py_ultra}, rs_pk={rs_u_pk}"
    )
    assert max(
        abs(float(np.float32(py_ultra.noise_floor_db)) - rs_u_nf),
        abs(float(np.float32(py_ultra.peak_ref_db)) - rs_u_pk),
        abs(float(np.float32(py_ultra.dynamic_range_db)) - rs_u_dr),
    ) < 1e-5

    # 4. 10 Hz wind-rumble high-pass vs 500 Hz in-band vowel check
    rumble_10 = (0.5 * np.sin(2.0 * np.pi * 10.0 * np.arange(16000, dtype=np.float64) / 16000.0)).astype(np.float32)
    vowel_500 = (0.5 * np.sin(2.0 * np.pi * 500.0 * np.arange(16000, dtype=np.float64) / 16000.0)).astype(np.float32)
    py_rumble = prescan_global_energy_profile(rumble_10, 16000)
    py_vowel = prescan_global_energy_profile(vowel_500, 16000)
    _, rs_r_pk, _ = run_rust_profile_f32(exe, rumble_10, 16000)
    _, rs_v_pk, _ = run_rust_profile_f32(exe, vowel_500, 16000)
    assert py_vowel.peak_ref_db - py_rumble.peak_ref_db > 12.0
    assert abs(float(np.float32(py_rumble.peak_ref_db)) - rs_r_pk) < 1e-5
    assert abs(float(np.float32(py_vowel.peak_ref_db)) - rs_v_pk) < 1e-5

    # 5. 24-bit PCM WAV & WAVE_FORMAT_EXTENSIBLE WAV parity (`wav`, `v2-wav`, `v2-profile-wav`)
    with tempfile.TemporaryDirectory() as td:
        td_path = Path(td)
        wav_sig = (
            0.30 * np.sin(2 * np.pi * 210.0 * np.arange(6400) / 16000.0)
            + 0.05 * rng.standard_normal(6400)
        ).astype(np.float32)

        for label, writer in [
            ("24-bit PCM WAV", lambda p: write_pcm24_wav(p, wav_sig, 16000, extensible=False)),
            ("24-bit EXTENSIBLE WAV", lambda p: write_pcm24_wav(p, wav_sig, 16000, extensible=True)),
            ("Float32 EXTENSIBLE WAV", lambda p: write_extensible_float32_wav(p, wav_sig, 16000)),
        ]:
            w_path = td_path / "test.wav"
            o1_path = td_path / "out_v1.f32"
            o2_path = td_path / "out_v2.f32"
            op_path = td_path / "out_prof.f32"
            q_pcm = writer(w_path)

            subprocess.run([str(exe), "wav", str(w_path), str(o1_path)], check=True)
            subprocess.run([str(exe), "v2-wav", str(w_path), str(o2_path)], check=True)
            subprocess.run([str(exe), "v2-profile-wav", str(w_path), str(op_path)], check=True)

            rs_w1 = _parse_feat_file(o1_path, FEATURE_DIM)
            rs_w2 = _parse_feat_file(o2_path, FEATURE_DIM_V2)
            rs_wp = struct.unpack("<fff", op_path.read_bytes())

            py_w1 = extract_features(q_pcm, 16000)
            py_w2 = extract_features_v2(q_pcm, 16000)
            py_wp = prescan_global_energy_profile(q_pcm, 16000)

            dw1 = float(np.max(np.abs(py_w1 - rs_w1)))
            dw2 = float(np.max(np.abs(py_w2 - rs_w2)))
            dwp = max(
                abs(float(np.float32(py_wp.noise_floor_db)) - rs_wp[0]),
                abs(float(np.float32(py_wp.peak_ref_db)) - rs_wp[1]),
                abs(float(np.float32(py_wp.dynamic_range_db)) - rs_wp[2]),
            )
            max_v1_diff = max(max_v1_diff, dw1)
            max_v2_diff = max(max_v2_diff, dw2)
            max_prof_diff = max(max_prof_diff, dwp)
            assert dw1 < 5e-5 and dw2 < 1e-5 and dwp < 1e-5, f"{label} parity failed: {dw1}, {dw2}, {dwp}"
            if verbose:
                print(
                    f"[parity] {label:34s} T={py_w2.shape[0]:4d} v1_diff={dw1:.2e} v2_diff={dw2:.2e} prof_diff={dwp:.2e}"
                )

    # 6. Non-finite GlobalEnergyProfile fallback parity
    bad_prof = GlobalEnergyProfile(float("nan"), float("inf"), float("nan"))
    sig_fb = (
        0.2 * np.sin(2 * np.pi * 200 * np.arange(3200) / 16000)
        + 0.02 * rng.standard_normal(3200)
    ).astype(np.float32)
    py_fb = extract_features_v2(sig_fb, 16000, global_profile=bad_prof)
    rs_fb = run_rust_feat_v2(exe, sig_fb, 16000, explicit_prof=bad_prof)
    dfb = float(np.max(np.abs(py_fb - rs_fb)))
    max_v2_diff = max(max_v2_diff, dfb)
    assert np.all(np.isfinite(py_fb)) and dfb < 1e-5, f"Non-finite profile fallback diff={dfb}"

    if verbose:
        print(
            f"[parity] ALL PASSED! max_v1_diff={max_v1_diff:.3e}, max_v2_diff={max_v2_diff:.3e}, max_prof_diff={max_prof_diff:.3e}"
        )

    return {
        "max_v1_diff": max_v1_diff,
        "max_v2_diff": max_v2_diff,
        "max_prof_diff": max_prof_diff,
    }


def run_parity_suite_v3(exe: Path, verbose: bool = True) -> dict[str, float]:
    """Verify Rust vs Python parity (`< 1e-5`) for 64-dim `features_v3` and `.tgnn v3` round-trip."""
    import torch
    from export_seg_v3_tgnn import (
        forward_seg_v3_quantized_numpy,
        load_seg_v3_tgnn_bytes,
        load_seg_v3_tgnn_into_model,
        pack_seg_v3_tgnn_bytes,
    )
    from model.seg_net_v3 import SEG_V3_MAX_BYTES, SegNetV3

    rng = np.random.default_rng(20261206)
    t_1s = np.arange(16000, dtype=np.float64) / 16000.0
    voiced_sweep = (
        0.35 * np.sin(2 * np.pi * 150.0 * t_1s)
        + 0.20 * np.sin(2 * np.pi * 300.0 * t_1s)
        + 0.08 * np.sin(2 * np.pi * 900.0 * t_1s)
        + 0.02 * rng.standard_normal(16000)
    ).astype(np.float32)

    n_15s = 16000 * 15
    t_15s = np.arange(n_15s, dtype=np.float64) / 16000.0
    long_15s = (rng.standard_normal(n_15s) * np.where(t_15s < 7.5, 0.001, 0.008)).astype(np.float64)
    bm = ((t_15s >= 1.2) & (t_15s < 3.4)) | ((t_15s >= 9.0) & (t_15s < 12.2))
    long_15s[bm] += 0.25 * np.sin(2 * np.pi * 185.0 * t_15s[bm]) + 0.12 * np.sin(2 * np.pi * 925.0 * t_15s[bm])

    nan_pcm = voiced_sweep[:3200].copy()
    nan_pcm[0] = np.float32(np.nan)
    nan_pcm[5] = np.float32(np.inf)
    nan_pcm[9] = np.float32(-np.inf)

    prof_explicit = GlobalEnergyProfile(noise_floor_db=-64.0, peak_ref_db=-10.0, dynamic_range_db=54.0)
    cases: list[tuple[str, int, np.ndarray, Optional[GlobalEnergyProfile]]] = [
        ("v3 8kHz narrowband", 8000, voiced_sweep[:1600], None),
        ("v3 16kHz voiced + explicit prof", 16000, voiced_sweep, prof_explicit),
        ("v3 16kHz continuous auto prof", 16000, voiced_sweep, None),
        ("v3 24kHz TTS-rate", 24000, voiced_sweep[:4800], None),
        ("v3 44.1kHz + DC", 44100, (0.025 + voiced_sweep[:8820]).astype(np.float32), prof_explicit),
        ("v3 48kHz broadband", 48000, voiced_sweep[:9600], None),
        ("v3 0-frame empty", 16000, np.zeros((0,), dtype=np.float32), None),
        ("v3 1-frame ultra-short", 16000, np.array([0.25], dtype=np.float32), None),
        ("v3 NaN/Inf sanitization", 16000, nan_pcm, None),
        ("v3 15s sliding P08+CMN (T=1500)", 16000, long_15s.astype(np.float32), None),
    ]

    max_v3_diff = 0.0
    for name, sr, pcm, prof in cases:
        py_v3 = extract_features_v3(pcm, sr, global_profile=prof)
        rs_v3 = run_rust_feat_v3(exe, pcm, sr, explicit_prof=prof)
        assert py_v3.shape == rs_v3.shape, f"[v3] {name}: shape py={py_v3.shape} rs={rs_v3.shape}"
        assert np.all(np.isfinite(py_v3)) and np.all(np.isfinite(rs_v3)), f"[v3] {name}: non-finite output"
        d3 = float(np.max(np.abs(py_v3 - rs_v3))) if py_v3.size > 0 else 0.0
        max_v3_diff = max(max_v3_diff, d3)
        # Rust v3 uses Pow2RealFftF32 (f32 SIMD FFT); 8 kHz Nyquist stopband (>4 kHz, -100 dB) has ~1.5e-5 f32 FFT floor
        tol = 2.5e-5 if sr < 16000 else 1e-5
        assert d3 < tol, f"[v3] Parity failed for {name}: max_abs_diff={d3:.3e} (tol={tol:.1e})"
        if verbose:
            print(f"[parity-v3] {name:34s} T={py_v3.shape[0]:4d} v3_diff={d3:.2e}")

    # 24-bit WAV v3-wav parity
    with tempfile.TemporaryDirectory() as td:
        w_p = Path(td) / "test_v3.wav"
        o_p = Path(td) / "out_v3.f32"
        q_pcm = write_pcm24_wav(w_p, voiced_sweep[:6400], 16000, extensible=False)
        subprocess.run([str(exe), "v3-wav", str(w_p), str(o_p)], check=True)
        rs_w3 = _parse_feat_file(o_p, FEATURE_DIM_V3)
        py_w3 = extract_features_v3(q_pcm, 16000)
        dw3 = float(np.max(np.abs(py_w3 - rs_w3)))
        max_v3_diff = max(max_v3_diff, dw3)
        assert dw3 < 1e-5, f"[v3-wav] Parity failed: {dw3:.3e}"
        if verbose:
            print(f"[parity-v3] {'v3-wav 24-bit PCM':34s} T={py_w3.shape[0]:4d} v3_diff={dw3:.2e}")

    # SegNetV3 `.tgnn v3` pack/load/NumPy-ref parity (< 1e-5)
    torch.manual_seed(20261206)
    m3 = SegNetV3(dropout=0.0, drop_path=0.0).eval()
    raw_v3 = pack_seg_v3_tgnn_bytes(m3, model_tag="tgrid-seg-3.0-parity", apply_cle=True)
    assert len(raw_v3) <= SEG_V3_MAX_BYTES, f"v3 size cap exceeded: {len(raw_v3)}"
    sp3, sc3, bi3, bl3 = load_seg_v3_tgnn_bytes(raw_v3)
    m3_re, _ = load_seg_v3_tgnn_into_model(raw_v3)
    f_sample = extract_features_v3(voiced_sweep[:6400], 16000, global_profile=prof_explicit)
    with torch.no_grad():
        y_pt3 = m3_re(torch.from_numpy(f_sample[None, :, :])).squeeze(0).numpy()
    y_np3 = forward_seg_v3_quantized_numpy(f_sample, sp3, sc3, bi3, bl3)
    tgnn_v3_diff = float(np.max(np.abs(y_pt3 - y_np3)))
    assert tgnn_v3_diff < 1e-5, f"[tgnn-v3] PyTorch vs NumPy-ref parity failed: {tgnn_v3_diff:.3e}"
    if verbose:
        print(
            f"[parity-v3] ALL PASSED! max_v3_feat_diff={max_v3_diff:.3e}, "
            f"tgnn_v3_bytes={len(raw_v3):,}, tgnn_v3_ref_diff={tgnn_v3_diff:.3e}"
        )
    return {"max_v3_diff": max_v3_diff, "tgnn_v3_diff": tgnn_v3_diff, "tgnn_v3_bytes": float(len(raw_v3))}


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="Verify Rust vs Python acoustic feature frontend parity (v1, v2 & v3).")
    ap.add_argument("exe_pos", nargs="?", default=None, help="Optional pre-compiled feat_dump_cli binary path")
    ap.add_argument("--exe", type=str, default=None, help="Optional pre-compiled feat_dump_cli binary path")
    ap.add_argument("--rustc", type=str, default=None, help="Optional rustc compiler path")
    ap.add_argument("--v3", action="store_true", help="Also run 64-dim features_v3 & tgnn_v3 parity suite")
    args = ap.parse_args(argv)

    exe_str = args.exe if args.exe is not None else args.exe_pos
    exe_path = Path(exe_str) if exe_str is not None else None

    with acquire_feat_dump_cli(exe_path=exe_path, rustc_bin=args.rustc) as exe:
        run_parity_suite(exe, verbose=True)
        if args.v3:
            run_parity_suite_v3(exe, verbose=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
