"""
Automated Block 7 regression unit tests covering:
  - P0-1: `prescan_global_energy_profile` exact Rust parity (boxcar anti-aliasing, 60 Hz RC HPF, preroll)
  - P0-2 & P1: `MAX_SAFE_PCM_AMP` clamping, `f32::MAX / NaN / Inf` sanitization, `_round_half_away`,
               non-finite `GlobalEnergyProfile` fallback, and `_compute_sliding_p08_2d` non-finite filtering
  - P0-5: `feat-dump-cli` zero-warning compilation under both `/usr/bin/rustc` (1.63) and stable `rustc`,
          argument bounds protection, 24-bit & `WAVE_FORMAT_EXTENSIBLE` WAV parsing, and `v2-*` subcommands
  - P0-5 & P1: `regen_golden.py` CRC32/length validation and multi-arch `(1,1)` / `(2,2)` / `(2,3)` dispatch,
               plus 15-second (`T = 1500 > 1200`) sliding-window Rust vs Python parity.
"""
from __future__ import annotations

import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

TESTS_DIR = Path(__file__).resolve().parent
TRAIN_DIR = TESTS_DIR.parent
REPO_ROOT = TRAIN_DIR.parent.parent
sys.path.insert(0, str(TRAIN_DIR))

from model.features_ref import (
    FEATURE_DIM,
    MAX_SAFE_PCM_AMP,
    _round_half_away,
    _sanitize_pcm,
    extract_features,
    extract_features_from_clean_16k,
    resample_to_16k,
)
from model.features_ref_v2 import (
    FEATURE_DIM_V2,
    GlobalEnergyProfile,
    _compute_sliding_p08_2d,
    extract_features_v2,
    extract_features_v2_from_clean_16k,
    global_profile_from_e_tot,
    prescan_global_energy_profile,
)
import regen_golden
import verify_rust_py_parity


class TestBlock7FrontendParity(unittest.TestCase):
    exe_dir: Path | None = None
    exe_path: Path | None = None

    @classmethod
    def setUpClass(cls) -> None:
        # Compile feat_dump_cli once into an executable temp directory; verify BOTH rustc 1.63 and newer rustc if present
        exec_base = None
        for env_key in ("FEAT_DUMP_EXEC_DIR", "FEAT_DUMP_TMPDIR", "TGRID_EXEC_TMPDIR"):
            val = os.environ.get(env_key, "").strip()
            if val:
                exec_base = Path(val)
                exec_base.mkdir(parents=True, exist_ok=True)
                break

        candidates = ([exec_base] if exec_base else []) + [
            Path(tempfile.gettempdir()),
            Path.cwd(),
            Path.home() / ".cache",
        ]
        cli_src = TRAIN_DIR / "feat-dump-cli" / "main.rs"
        rustc_main = verify_rust_py_parity.find_default_rustc()

        for base in candidates:
            td = None
            try:
                base.mkdir(parents=True, exist_ok=True)
                td = Path(tempfile.mkdtemp(prefix="b7_test_cli_", dir=str(base)))
                out_bin = td / "feat_dump_cli"
                res = subprocess.run(
                    [rustc_main, "--edition", "2021", "-D", "warnings", "-O", "-o", str(out_bin), str(cli_src)],
                    capture_output=True,
                    text=True,
                )
                if res.returncode != 0:
                    shutil.rmtree(td, ignore_errors=True)
                    raise AssertionError(f"rustc ({rustc_main}) failed with warnings/errors:\n{res.stderr}")
                os.chmod(out_bin, 0o755)
                probe = subprocess.run([str(out_bin), "--help"], capture_output=True, text=True)
                if probe.returncode == 0:
                    cls.exe_dir = td
                    cls.exe_path = out_bin
                    break
                shutil.rmtree(td, ignore_errors=True)
            except (PermissionError, OSError):
                if td is not None:
                    shutil.rmtree(td, ignore_errors=True)
                continue

        if cls.exe_path is None:
            raise RuntimeError("Could not compile executable feat_dump_cli in any candidate directory")

        # Also verify legacy `/usr/bin/rustc --edition 2021 -D warnings` compiles cleanly when present
        legacy_rustc = Path("/usr/bin/rustc")
        if legacy_rustc.exists() and str(legacy_rustc) != rustc_main:
            legacy_out = cls.exe_dir / "feat_dump_cli_163"
            res_leg = subprocess.run(
                [str(legacy_rustc), "--edition", "2021", "-D", "warnings", "-O", "-o", str(legacy_out), str(cli_src)],
                capture_output=True,
                text=True,
            )
            if legacy_out.exists():
                legacy_out.unlink()
            if res_leg.returncode != 0:
                raise AssertionError(f"/usr/bin/rustc 1.63 zero-warning check failed:\n{res_leg.stderr}")

    @classmethod
    def tearDownClass(cls) -> None:
        if cls.exe_dir is not None and cls.exe_dir.exists():
            shutil.rmtree(cls.exe_dir, ignore_errors=True)

    def test_round_half_away_and_sanitize_pcm(self) -> None:
        self.assertEqual(_round_half_away(0.5), 1)
        self.assertEqual(_round_half_away(2.5), 3)  # vs Python round(2.5) == 2
        self.assertEqual(_round_half_away(-2.5), -3)
        self.assertEqual(_round_half_away(0.49999999999999994), 0)
        self.assertEqual(_round_half_away(float("nan")), 0)
        self.assertEqual(_round_half_away(float("inf")), 0)

        fmax = np.finfo(np.float32).max
        raw = np.array([fmax, -fmax, np.nan, np.inf, -np.inf, 0.25], dtype=np.float32)
        san = _sanitize_pcm(raw)
        self.assertTrue(np.all(np.isfinite(san)))
        self.assertEqual(float(san[0]), float(MAX_SAFE_PCM_AMP))
        self.assertEqual(float(san[1]), -float(MAX_SAFE_PCM_AMP))
        self.assertEqual(float(san[2]), 0.0)
        self.assertEqual(float(san[3]), 0.0)
        self.assertEqual(float(san[4]), 0.0)
        self.assertAlmostEqual(float(san[5]), 0.25, places=6)

        # Ensure resample_to_16k never overflows [f32::MAX, -f32::MAX, ...] into Inf/NaN
        y16 = resample_to_16k(raw, 16000)
        y48 = resample_to_16k(raw, 48000)
        self.assertTrue(np.all(np.isfinite(y16)))
        self.assertTrue(np.all(np.isfinite(y48)))
        self.assertTrue(np.all(np.abs(y16) <= float(MAX_SAFE_PCM_AMP)))

        # Direct clean_16k entry points also sanitize extreme/non-finite inputs
        f1 = extract_features_from_clean_16k(raw)
        f2 = extract_features_v2_from_clean_16k(raw)
        self.assertTrue(np.all(np.isfinite(f1)))
        self.assertTrue(np.all(np.isfinite(f2)))

    def test_sliding_p08_and_nonfinite_global_profile_fallback(self) -> None:
        # t_len == 0
        p0 = _compute_sliding_p08_2d(np.zeros((0, 4), dtype=np.float64))
        self.assertEqual(p0.shape, (0, 4))

        # t_len == 1 with non-finite values
        p1 = _compute_sliding_p08_2d(np.array([[np.nan, np.inf, -np.inf, -42.5]], dtype=np.float64))
        np.testing.assert_allclose(p1, np.array([[-100.0, -100.0, -100.0, -42.5]]))

        # Multi-frame window with mixed NaN/Inf and all-NaN column
        vals = np.array(
            [
                [np.nan, np.nan, -60.0],
                [np.inf, np.nan, -50.0],
                [-60.0, np.inf, -40.0],
                [-50.0, -np.inf, -30.0],
                [-np.inf, np.nan, -20.0],
                [-40.0, np.nan, -10.0],
            ],
            dtype=np.float64,
        )
        p_multi = _compute_sliding_p08_2d(vals)
        self.assertEqual(p_multi.shape, vals.shape)
        self.assertTrue(np.all(np.isfinite(p_multi)))
        # Column 1 is entirely non-finite -> must fall back to -100.0 everywhere
        np.testing.assert_allclose(p_multi[:, 1], -100.0)

        # Non-finite GlobalEnergyProfile must fall back to global_profile_from_e_tot
        x = (0.15 * np.sin(2 * np.pi * 200.0 * np.arange(3200) / 16000.0)).astype(np.float32)
        expected = extract_features_v2_from_clean_16k(x, global_profile=None)
        for bad_prof in [
            GlobalEnergyProfile(float("nan"), -20.0, 60.0),
            GlobalEnergyProfile(-70.0, float("inf"), 60.0),
            GlobalEnergyProfile(-70.0, -20.0, float("-inf")),
        ]:
            got = extract_features_v2_from_clean_16k(x, global_profile=bad_prof)
            self.assertTrue(np.all(np.isfinite(got)))
            np.testing.assert_allclose(got, expected, atol=1e-7)

        self.assertEqual(
            global_profile_from_e_tot(np.array([np.nan, np.inf], dtype=np.float64)),
            GlobalEnergyProfile(-100.0, -55.0, 0.0),
        )

    def test_prescan_anti_aliasing_highpass_and_rust_parity(self) -> None:
        assert self.exe_path is not None
        # Empty / invalid sample rate
        self.assertEqual(prescan_global_energy_profile(np.zeros((0,), dtype=np.float32), 16000), GlobalEnergyProfile(-100.0, -55.0, 0.0))
        self.assertEqual(prescan_global_energy_profile(np.ones((100,), dtype=np.float32), 0), GlobalEnergyProfile(-100.0, -55.0, 0.0))
        self.assertEqual(prescan_global_energy_profile(np.ones((100,), dtype=np.float32), -16000), GlobalEnergyProfile(-100.0, -55.0, 0.0))

        # 48 kHz 16 kHz ultrasonic tone must be attenuated by boxcar anti-aliasing
        sr_hi = 48000
        ultra = (0.5 * np.cos(2.0 * np.pi * 16000.0 * np.arange(sr_hi, dtype=np.float64) / sr_hi)).astype(np.float32)
        py_u = prescan_global_energy_profile(ultra, sr_hi)
        rs_u = verify_rust_py_parity.run_rust_profile_f32(self.exe_path, ultra, sr_hi)
        self.assertLessEqual(py_u.peak_ref_db, -45.0)
        self.assertLessEqual(abs(py_u.peak_ref_db - rs_u[1]), 1e-5)

        # 10 Hz sub-60 Hz rumble vs 500 Hz speech at 16 kHz
        rumble = (0.5 * np.sin(2.0 * np.pi * 10.0 * np.arange(16000, dtype=np.float64) / 16000.0)).astype(np.float32)
        speech = (0.5 * np.sin(2.0 * np.pi * 500.0 * np.arange(16000, dtype=np.float64) / 16000.0)).astype(np.float32)
        py_r = prescan_global_energy_profile(rumble, 16000)
        py_s = prescan_global_energy_profile(speech, 16000)
        rs_r = verify_rust_py_parity.run_rust_profile_f32(self.exe_path, rumble, 16000)
        rs_s = verify_rust_py_parity.run_rust_profile_f32(self.exe_path, speech, 16000)
        self.assertGreater(py_s.peak_ref_db - py_r.peak_ref_db, 12.0)
        self.assertLess(abs(py_r.peak_ref_db - rs_r[1]), 1e-5)
        self.assertLess(abs(py_s.peak_ref_db - rs_s[1]), 1e-5)

        # Tail block shorter than `decim` (e.g. 48 kHz decim=3 with non-multiple length < win and >= win)
        rng = np.random.default_rng(99)
        for n_len in [17, 961, 3337]:
            sig = (0.2 * rng.standard_normal(n_len)).astype(np.float32)
            py_p = prescan_global_energy_profile(sig, 48000)
            rs_p = verify_rust_py_parity.run_rust_profile_f32(self.exe_path, sig, 48000)
            self.assertLess(abs(float(np.float32(py_p.noise_floor_db)) - rs_p[0]), 1e-5)
            self.assertLess(abs(float(np.float32(py_p.peak_ref_db)) - rs_p[1]), 1e-5)
            self.assertLess(abs(float(np.float32(py_p.dynamic_range_db)) - rs_p[2]), 1e-5)

    def test_full_rust_py_parity_suite_including_15s_and_24bit_wav(self) -> None:
        assert self.exe_path is not None
        metrics = verify_rust_py_parity.run_parity_suite(self.exe_path, verbose=False)
        self.assertLess(metrics["max_v1_diff"], 5e-5)
        self.assertLess(metrics["max_v2_diff"], 1e-5)
        self.assertLess(metrics["max_prof_diff"], 1e-5)

    def test_feat_dump_cli_arg_guards_wav_validation_and_v2_batch(self) -> None:
        assert self.exe_path is not None
        exe = str(self.exe_path)

        # Missing arguments must exit cleanly with code 1 (never panic with exit 101!)
        for bad_cmd in [
            [exe],
            [exe, "wav"],
            [exe, "wav", "only_one.wav"],
            [exe, "f32", "a.f32", "16000"],
            [exe, "batch"],
            [exe, "v2-wav", "only_one.wav"],
            [exe, "v2-f32", "a.f32", "16000"],
            [exe, "v2-batch"],
            [exe, "v2-profile-wav", "only_one.wav"],
            [exe, "unknown-subcmd"],
        ]:
            proc = subprocess.run(bad_cmd, capture_output=True, text=True)
            self.assertEqual(proc.returncode, 1, f"Expected exit code 1 (not panic) for {bad_cmd}: {proc.stderr}")
            self.assertNotIn("panicked at", proc.stderr)

        # Malformed WAV headers (channels=0, sample_rate=0, block_align=0) must be rejected cleanly
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            for name, ch, sr, align in [
                ("zero_ch.wav", 0, 16000, 2),
                ("zero_sr.wav", 1, 0, 2),
                ("zero_align.wav", 1, 16000, 0),
            ]:
                bad_wav = td_p / name
                fmt = struct.pack("<HHIIHH", 1, ch, sr, 32000, align, 16)
                payload = b"\x00\x00" * 16
                riff = (
                    struct.pack("<4sI4s", b"RIFF", 4 + 24 + 8 + len(payload), b"WAVE")
                    + struct.pack("<4sI", b"fmt ", 16)
                    + fmt
                    + struct.pack("<4sI", b"data", len(payload))
                    + payload
                )
                bad_wav.write_bytes(riff)
                proc = subprocess.run([exe, "v2-wav", str(bad_wav), str(td_p / "o.f32")], capture_output=True, text=True)
                self.assertEqual(proc.returncode, 1)
                self.assertNotIn("panicked at", proc.stderr)

            # Test `batch` and `v2-batch` with 24-bit WAV and raw f32
            sig = (0.22 * np.sin(2 * np.pi * 220 * np.arange(3200) / 16000)).astype(np.float32)
            wav24 = td_p / "in24.wav"
            rawf32 = td_p / "inf32.f32"
            q24 = verify_rust_py_parity.write_pcm24_wav(wav24, sig, 16000, extensible=False)
            sig.tofile(rawf32)

            out_b1_w = td_p / "b1_w.f32"
            out_b1_r = td_p / "b1_r.f32"
            manifest1 = td_p / "m1.tsv"
            manifest1.write_text(f"{wav24}\t0\t{out_b1_w}\n{rawf32}\t16000\t{out_b1_r}\n", encoding="utf-8")
            r1 = subprocess.run([exe, "batch", str(manifest1), "2"], check=True, capture_output=True, text=True)
            self.assertIn("total=2 ok=2 err=0", r1.stdout)

            out_b2_w = td_p / "b2_w.f32"
            out_b2_r = td_p / "b2_r.f32"
            manifest2 = td_p / "m2.tsv"
            manifest2.write_text(f"{wav24}\t0\t{out_b2_w}\n{rawf32}\t16000\t{out_b2_r}\n", encoding="utf-8")
            r2 = subprocess.run([exe, "v2-batch", str(manifest2), "2"], check=True, capture_output=True, text=True)
            self.assertIn("total=2 ok=2 err=0", r2.stdout)

            f_b1_w = verify_rust_py_parity._parse_feat_file(out_b1_w, FEATURE_DIM)
            f_b2_w = verify_rust_py_parity._parse_feat_file(out_b2_w, FEATURE_DIM_V2)
            np.testing.assert_allclose(f_b1_w, extract_features(q24, 16000), atol=5e-5)
            np.testing.assert_allclose(f_b2_w, extract_features_v2(q24, 16000), atol=1e-5)

    def test_regen_golden_dual_v2_and_crc_validation(self) -> None:
        vad_tgnn = REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "weights" / "tgrid-vad-1.0.tgnn"
        seg_tgnn = REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "weights" / "tgrid-seg-2.0.tgnn"
        self.assertTrue(vad_tgnn.is_file())
        self.assertTrue(seg_tgnn.is_file())

        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            vad_out = td_p / "nested" / "vad_golden.bin"
            seg_out = td_p / "nested" / "seg_golden.bin"

            # Regenerate VAD v2 (2, 2) via CLI
            subprocess.run(
                [sys.executable, str(TRAIN_DIR / "regen_golden.py"), "--tgnn", str(vad_tgnn), "--out", str(vad_out)],
                check=True,
            )
            self.assertTrue(vad_out.is_file())
            self.assertEqual(vad_out.read_bytes()[:4], b"TGV2")

            # Regenerate Seg v2 (2, 3) via API
            target, n_bytes, _ = regen_golden.regenerate_golden_for_tgnn(seg_tgnn, seg_out)
            self.assertEqual(target, seg_out)
            self.assertGreater(n_bytes, 1000)
            self.assertEqual(seg_out.read_bytes()[:4], b"TGS2")

            # Corrupted CRC32 and truncated length must raise ValueError
            corrupt = bytearray(vad_tgnn.read_bytes())
            corrupt[200] ^= 0xFF
            corrupt_path = td_p / "corrupt.tgnn"
            corrupt_path.write_bytes(bytes(corrupt))
            with self.assertRaises(ValueError):
                regen_golden.inspect_and_validate_tgnn(corrupt_path)

            trunc_path = td_p / "trunc.tgnn"
            trunc_path.write_bytes(vad_tgnn.read_bytes()[:-4])
            with self.assertRaises(ValueError):
                regen_golden.inspect_and_validate_tgnn(trunc_path)

            with self.assertRaises(FileNotFoundError):
                regen_golden.inspect_and_validate_tgnn(td_p / "missing.tgnn")


if __name__ == "__main__":
    unittest.main()
