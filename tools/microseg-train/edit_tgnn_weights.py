"""
Direct Weight Editing, Fisher-TIES Merging, `.tgdelta` Sidecar Packing & True-Quantized
Head Calibration CLI/Library for `TGrid-Seg` `.tgnn v2` (`arch_id=3`) and `.tgnn v3` (`arch_id=4`).

Modes:
  1. `inspect`        : Dump layer layout, head scales/biases, crest factors, SVD ranks & CRC32.
  2. `edit-head`      : Zero-retrain surgical per-channel temperature `T_c` & bias shift `Δb_c`
                        (v2: scales/biases; v3: direct FP16 weight row `W/T_c` + `b/T_c + Δb_c`),
                        plus `--equalize-subframe-bias`.
  3. `edit-se`        : Zero-retrain LocalSE residual gate `fc2.bias` (`bi2`) adjustment.
  4. `merge`          : Weight-space Model Soups / Task Arithmetic / Fisher-TIES / DARE-TIES
                        with verified guardrails (no trimming of RMSNorm.gamma or FP16 head biases;
                        gentle keep-ratio or Fisher Soup on BiGRU W_hh) + valid CLE (`DW<->PW_exp`,
                        `RMSNorm.gamma -> next linear`) + MSE-optimal INT8 re-quantization.
  5. `delta-pack` / `delta-apply` : Compact `.tgdelta` (`TGD1`, ~50-150 KiB) rank-r INT8 SVD +
                        head/norm delta sidecar generator & lossless applier.
  6. `calibrate-head` (or `--calibrate-head`) : Fit exact True-INT8 / FP16 per-channel `(T_c, Δb_c)`
                        on validation WAV+TextGrid pairs or memmap shards, folding calibration
                        directly into `.tgnn` weights/biases with zero runtime overhead.
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import struct
import sys
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

# ---------------------------------------------------------------------------
# Binary Constants (matching crates/tg-core/src/nn/tgnn_v2.rs & #15 v3 spec)
# ---------------------------------------------------------------------------

TGNN_MAGIC = b"TGNN"
TGNN_HEADER_BYTES = 64
TGNN_VER_V2 = 2
TGNN_VER_V3 = 3
TGNN_ARCH_SEG_V2 = 3
TGNN_ARCH_SEG_V3 = 4
TGNN_MAX_BYTES = 4_900_000

TGDELTA_MAGIC = b"TGD1"

# Shared op kinds
OP_PW_1D = 0
OP_DW_1D = 1
OP_CONV_1D = 2
OP_LOCAL_SE = 3
OP_BIGRU = 4
OP_CONCAT_SKIP_PW = 5
OP_SUBPIX_UP2 = 6
OP_RMSNORM = 7

# Activations
ACT_IDENTITY = 0
ACT_RELU6 = 1
ACT_SILU = 2
ACT_GELU = 3
ACT_HARDSWISH = 4  # v3; in v2 ACT_HARDSWISH=3

# v3 Quantization kinds
QUANT_INT8_PER_CH = 0
QUANT_FP16_RAW = 1
QUANT_NONE = 2

# v2 res_mode constants
V2_RES_HEAD_EMIT = 7

# v3 LayerDescV3 flag bits
V3_FLAG_RESIDUAL_ADD = 1 << 0
V3_FLAG_SAVE_RESIDUAL = 1 << 1
V3_FLAG_SAVE_SKIP = 1 << 2
V3_FLAG_FROM_TRUNK = 1 << 3
V3_FLAG_WRITE_HEAD_OUT = 1 << 4

OP_NAMES = {
    OP_PW_1D: "PW_1D",
    OP_DW_1D: "DW_1D",
    OP_CONV_1D: "CONV_1D",
    OP_LOCAL_SE: "LOCAL_SE",
    OP_BIGRU: "BIGRU",
    OP_CONCAT_SKIP_PW: "CAT_PW",
    OP_SUBPIX_UP2: "SUBPIX2",
    OP_RMSNORM: "RMSNORM",
}


def _round_half_away_np(x: np.ndarray) -> np.ndarray:
    """Symmetric round-half-away-from-zero matching Rust `f32::round()`."""
    return np.sign(x) * np.floor(np.abs(x) + 0.5)


def _encode_tag_28(tag: str) -> bytes:
    raw = tag.encode("utf-8", errors="ignore")[:27]
    return raw.ljust(28, b"\x00")


def _decode_tag_28(raw: bytes) -> str:
    return raw.split(b"\x00", 1)[0].decode("utf-8", errors="replace")


def quantize_rows_minmax(mat: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Per-row symmetric INT8 min-max quantization matching `tgnn_v2.rs`."""
    w = np.asarray(mat, dtype=np.float32)
    max_abs = np.maximum(np.max(np.abs(w), axis=1), 1e-8)
    scale = (max_abs / 127.0).astype(np.float32)
    q = np.clip(_round_half_away_np(w / scale[:, None]), -127.0, 127.0).astype(np.int8)
    return scale, q


def quantize_rows_mse(mat: np.ndarray, grid_steps: int = 13) -> Tuple[np.ndarray, np.ndarray]:
    """
    Per-row MSE-optimal clipping symmetric INT8 quantization.
    Shrinks outlier-inflated scales (e.g., high crest-factor LocalSE / Conv layers)
    while guaranteeing exact zero-error behavior on sparse/constant rows.
    """
    w = np.asarray(mat, dtype=np.float32)
    rows, cols = w.shape
    max_abs = np.maximum(np.max(np.abs(w), axis=1), 1e-8)
    if cols <= 4:
        return quantize_rows_minmax(w)

    ratios = np.linspace(0.76, 1.0, grid_steps, dtype=np.float32)
    best_scale = (max_abs / 127.0).astype(np.float32)
    best_err = np.full((rows,), np.inf, dtype=np.float64)

    for r in ratios:
        sc = np.maximum((max_abs * r) / 127.0, 1e-8).astype(np.float32)
        q = np.clip(_round_half_away_np(w / sc[:, None]), -127.0, 127.0)
        diff = w - q * sc[:, None]
        err = np.sum(diff.astype(np.float64) ** 2, axis=1)
        better = err < best_err
        best_err = np.where(better, err, best_err)
        best_scale = np.where(better, sc, best_scale)

    q_best = np.clip(_round_half_away_np(w / best_scale[:, None]), -127.0, 127.0).astype(np.int8)
    return best_scale.astype(np.float32), q_best


@dataclass
class UnifiedLayerDesc:
    index: int
    version: int
    op_kind: int
    act_kind: int
    quant_kind: int  # 0=INT8, 1=FP16, 2=NONE
    flags_or_res: int
    in_c: int
    out_c: int
    kernel: int
    dilation: int
    stride: int
    aux: int
    param_offset: int
    weight_offset: int

    @property
    def is_head_emit(self) -> bool:
        if self.version == TGNN_VER_V2:
            return self.flags_or_res == V2_RES_HEAD_EMIT
        return bool(self.flags_or_res & V3_FLAG_WRITE_HEAD_OUT)

    def param_count(self) -> int:
        if self.op_kind in (OP_PW_1D, OP_CONCAT_SKIP_PW, OP_CONV_1D, OP_DW_1D):
            return self.out_c
        if self.op_kind == OP_LOCAL_SE:
            se_mid = self.out_c if self.version == TGNN_VER_V2 else self.dilation
            return se_mid + self.in_c
        if self.op_kind == OP_BIGRU:
            h = self.out_c if self.version == TGNN_VER_V2 else (self.out_c // 2)
            return 12 * h
        if self.op_kind == OP_SUBPIX_UP2:
            return 2 * self.out_c
        if self.op_kind == OP_RMSNORM:
            return self.in_c
        raise ValueError(f"Unsupported op_kind={self.op_kind}")

    def weight_elem_count(self) -> int:
        if self.op_kind in (OP_PW_1D, OP_CONCAT_SKIP_PW):
            return self.out_c * self.in_c
        if self.op_kind == OP_DW_1D:
            return self.kernel * self.out_c
        if self.op_kind == OP_CONV_1D:
            return self.out_c * self.kernel * self.in_c
        if self.op_kind == OP_LOCAL_SE:
            se_mid = self.out_c if self.version == TGNN_VER_V2 else self.dilation
            return 2 * se_mid * self.in_c
        if self.op_kind == OP_BIGRU:
            h = self.out_c if self.version == TGNN_VER_V2 else (self.out_c // 2)
            return 6 * h * (self.in_c + h)
        if self.op_kind == OP_SUBPIX_UP2:
            return 2 * self.out_c * self.in_c
        if self.op_kind == OP_RMSNORM:
            return 0
        raise ValueError(f"Unsupported op_kind={self.op_kind}")

    def weight_byte_count(self) -> int:
        n_el = self.weight_elem_count()
        if self.quant_kind == QUANT_NONE:
            return 0
        if self.quant_kind == QUANT_FP16_RAW:
            return n_el * 2
        return n_el

    def se_mid(self) -> int:
        return self.out_c if self.version == TGNN_VER_V2 else self.dilation

    def gru_h(self) -> int:
        return self.out_c if self.version == TGNN_VER_V2 else (self.out_c // 2)


@dataclass
class TgnnModel:
    version: int
    arch_id: int
    sample_rate: int
    hop_samples: int
    in_dim: int
    out_dim: int
    hidden_or_trunk_dim: int
    header_flags: int
    model_tag: str
    layers: List[UnifiedLayerDesc]
    scales: np.ndarray      # float32 [C]
    biases: np.ndarray      # float32 [C]
    weights_blob: np.ndarray  # uint8 [weight_bytes]

    def head_emit_layers(self) -> List[Tuple[UnifiedLayerDesc, int]]:
        """Return `(layer_desc, out_ch_start)` for every output-emitting head layer."""
        out: List[Tuple[UnifiedLayerDesc, int]] = []
        col = 0
        for ld in self.layers:
            if ld.is_head_emit:
                start = col if self.version == TGNN_VER_V2 else ld.aux
                out.append((ld, start))
                col += ld.out_c
        return out

    def dequantize_layer_tensors(self, ld: UnifiedLayerDesc) -> Dict[str, np.ndarray]:
        """
        Return FP32 weight matrices and biases for `ld` in canonical row-major layout:
          - PW / CAT_PW / SUBPIX2 : `W` [rows, in_c], `b` [rows]
          - DW                    : `W` [out_c, kernel], `b` [out_c]
          - CONV                  : `W` [out_c, kernel * in_c], `b` [out_c]
          - LOCAL_SE              : `W1` [se_mid, in_c], `b1` [se_mid], `W2` [in_c, se_mid], `b2` [in_c]
          - BIGRU                 : `W_ih_f` [3h, in_c], `W_hh_f` [3h, h], `W_ih_b`, `W_hh_b`,
                                    `b_ih_f`, `b_hh_f`, `b_ih_b`, `b_hh_b`
          - RMSNORM               : `gamma` [in_c]
        """
        p0 = ld.param_offset
        w0 = ld.weight_offset
        wb = ld.weight_byte_count()
        raw_w = self.weights_blob[w0 : w0 + wb]

        if ld.op_kind == OP_RMSNORM:
            return {"gamma": self.scales[p0 : p0 + ld.in_c].astype(np.float32).copy()}

        def _read_mat(byte_start: int, rows: int, cols: int, scale_slice: np.ndarray) -> np.ndarray:
            n = rows * cols
            if ld.quant_kind == QUANT_FP16_RAW:
                arr = np.frombuffer(raw_w[byte_start : byte_start + 2 * n].tobytes(), dtype="<f2")
                return arr.reshape(rows, cols).astype(np.float32)
            q = np.frombuffer(raw_w[byte_start : byte_start + n].tobytes(), dtype="i1").reshape(rows, cols)
            return q.astype(np.float32) * scale_slice[:, None]

        if ld.op_kind in (OP_PW_1D, OP_CONCAT_SKIP_PW):
            sc = self.scales[p0 : p0 + ld.out_c]
            bi = self.biases[p0 : p0 + ld.out_c].copy()
            return {"W": _read_mat(0, ld.out_c, ld.in_c, sc), "b": bi}

        if ld.op_kind == OP_SUBPIX_UP2:
            rows = 2 * ld.out_c
            sc = self.scales[p0 : p0 + rows]
            bi = self.biases[p0 : p0 + rows].copy()
            return {"W": _read_mat(0, rows, ld.in_c, sc), "b": bi}

        if ld.op_kind == OP_CONV_1D:
            sc = self.scales[p0 : p0 + ld.out_c]
            bi = self.biases[p0 : p0 + ld.out_c].copy()
            return {"W": _read_mat(0, ld.out_c, ld.kernel * ld.in_c, sc), "b": bi}

        if ld.op_kind == OP_DW_1D:
            sc = self.scales[p0 : p0 + ld.out_c]
            bi = self.biases[p0 : p0 + ld.out_c].copy()
            n = ld.kernel * ld.out_c
            if ld.quant_kind == QUANT_FP16_RAW:
                w_kc = np.frombuffer(raw_w[: 2 * n].tobytes(), dtype="<f2").reshape(ld.kernel, ld.out_c)
                w_ck = np.ascontiguousarray(w_kc.T).astype(np.float32)
            else:
                q_kc = np.frombuffer(raw_w[:n].tobytes(), dtype="i1").reshape(ld.kernel, ld.out_c)
                w_ck = np.ascontiguousarray(q_kc.T).astype(np.float32) * sc[:, None]
            return {"W": w_ck, "b": bi}

        if ld.op_kind == OP_LOCAL_SE:
            mid = ld.se_mid()
            ci = ld.in_c
            sc1 = self.scales[p0 : p0 + mid]
            bi1 = self.biases[p0 : p0 + mid].copy()
            sc2 = self.scales[p0 + mid : p0 + mid + ci]
            bi2 = self.biases[p0 + mid : p0 + mid + ci].copy()
            bsize = 2 if ld.quant_kind == QUANT_FP16_RAW else 1
            n1 = mid * ci
            w1 = _read_mat(0, mid, ci, sc1)
            w2 = _read_mat(n1 * bsize, ci, mid, sc2)
            return {"W1": w1, "b1": bi1, "W2": w2, "b2": bi2}

        if ld.op_kind == OP_BIGRU:
            h = ld.gru_h()
            g3 = 3 * h
            ci = ld.in_c
            bsize = 2 if ld.quant_kind == QUANT_FP16_RAW else 1
            sc_ih_f = self.scales[p0 : p0 + g3]
            sc_hh_f = self.scales[p0 + g3 : p0 + 2 * g3]
            sc_ih_b = self.scales[p0 + 2 * g3 : p0 + 3 * g3]
            sc_hh_b = self.scales[p0 + 3 * g3 : p0 + 4 * g3]
            off = 0
            w_ih_f = _read_mat(off, g3, ci, sc_ih_f); off += g3 * ci * bsize
            w_hh_f = _read_mat(off, g3, h, sc_hh_f); off += g3 * h * bsize
            w_ih_b = _read_mat(off, g3, ci, sc_ih_b); off += g3 * ci * bsize
            w_hh_b = _read_mat(off, g3, h, sc_hh_b)
            return {
                "W_ih_f": w_ih_f,
                "W_hh_f": w_hh_f,
                "W_ih_b": w_ih_b,
                "W_hh_b": w_hh_b,
                "b_ih_f": self.biases[p0 : p0 + g3].copy(),
                "b_hh_f": self.biases[p0 + g3 : p0 + 2 * g3].copy(),
                "b_ih_b": self.biases[p0 + 2 * g3 : p0 + 3 * g3].copy(),
                "b_hh_b": self.biases[p0 + 3 * g3 : p0 + 4 * g3].copy(),
            }

        raise ValueError(f"Unsupported op_kind={ld.op_kind}")

    def write_layer_tensors(
        self,
        ld: UnifiedLayerDesc,
        tensors: Dict[str, np.ndarray],
        quant_mode: str = "mse",
    ) -> None:
        """Re-quantize (INT8 per-channel or FP16 raw) and write layer tensors back in-place."""
        qfn = quantize_rows_mse if quant_mode == "mse" else quantize_rows_minmax
        p0 = ld.param_offset
        w0 = ld.weight_offset

        if ld.op_kind == OP_RMSNORM:
            gamma = np.asarray(tensors["gamma"], dtype=np.float32)
            if not np.all(np.isfinite(gamma)):
                raise ValueError(f"Non-finite RMSNorm gamma in L{ld.index}")
            self.scales[p0 : p0 + ld.in_c] = gamma
            self.biases[p0 : p0 + ld.in_c] = 0.0
            return

        def _pack_mat(mat: np.ndarray, byte_off: int, param_off: int) -> int:
            m = np.asarray(mat, dtype=np.float32)
            if not np.all(np.isfinite(m)):
                raise ValueError(f"Non-finite weight matrix in L{ld.index}")
            rows = m.shape[0]
            if ld.quant_kind == QUANT_FP16_RAW:
                f16 = m.astype("<f2")
                raw = np.frombuffer(f16.tobytes(), dtype=np.uint8)
                self.weights_blob[w0 + byte_off : w0 + byte_off + raw.size] = raw
                self.scales[param_off : param_off + rows] = 1.0
                return raw.size
            sc, q = qfn(m)
            raw = np.frombuffer(q.tobytes(), dtype=np.uint8)
            self.weights_blob[w0 + byte_off : w0 + byte_off + raw.size] = raw
            self.scales[param_off : param_off + rows] = sc
            return raw.size

        if ld.op_kind in (OP_PW_1D, OP_CONCAT_SKIP_PW, OP_CONV_1D, OP_SUBPIX_UP2):
            rows = 2 * ld.out_c if ld.op_kind == OP_SUBPIX_UP2 else ld.out_c
            b = np.asarray(tensors["b"], dtype=np.float32)
            if not np.all(np.isfinite(b)):
                raise ValueError(f"Non-finite bias in L{ld.index}")
            _pack_mat(tensors["W"], 0, p0)
            self.biases[p0 : p0 + rows] = b
            return

        if ld.op_kind == OP_DW_1D:
            w_ck = np.asarray(tensors["W"], dtype=np.float32)
            b = np.asarray(tensors["b"], dtype=np.float32)
            if not np.all(np.isfinite(w_ck)) or not np.all(np.isfinite(b)):
                raise ValueError(f"Non-finite DW params in L{ld.index}")
            if ld.quant_kind == QUANT_FP16_RAW:
                f16 = np.ascontiguousarray(w_ck.T).astype("<f2")
                raw = np.frombuffer(f16.tobytes(), dtype=np.uint8)
                self.weights_blob[w0 : w0 + raw.size] = raw
                self.scales[p0 : p0 + ld.out_c] = 1.0
            else:
                sc, q_ck = qfn(w_ck)
                raw = np.frombuffer(np.ascontiguousarray(q_ck.T).tobytes(), dtype=np.uint8)
                self.weights_blob[w0 : w0 + raw.size] = raw
                self.scales[p0 : p0 + ld.out_c] = sc
            self.biases[p0 : p0 + ld.out_c] = b
            return

        if ld.op_kind == OP_LOCAL_SE:
            mid = ld.se_mid()
            ci = ld.in_c
            n1_bytes = _pack_mat(tensors["W1"], 0, p0)
            _pack_mat(tensors["W2"], n1_bytes, p0 + mid)
            self.biases[p0 : p0 + mid] = np.asarray(tensors["b1"], dtype=np.float32)
            self.biases[p0 + mid : p0 + mid + ci] = np.asarray(tensors["b2"], dtype=np.float32)
            return

        if ld.op_kind == OP_BIGRU:
            h = ld.gru_h()
            g3 = 3 * h
            off = 0
            off += _pack_mat(tensors["W_ih_f"], off, p0)
            off += _pack_mat(tensors["W_hh_f"], off, p0 + g3)
            off += _pack_mat(tensors["W_ih_b"], off, p0 + 2 * g3)
            _pack_mat(tensors["W_hh_b"], off, p0 + 3 * g3)
            self.biases[p0 : p0 + g3] = np.asarray(tensors["b_ih_f"], dtype=np.float32)
            self.biases[p0 + g3 : p0 + 2 * g3] = np.asarray(tensors["b_hh_f"], dtype=np.float32)
            self.biases[p0 + 2 * g3 : p0 + 3 * g3] = np.asarray(tensors["b_ih_b"], dtype=np.float32)
            self.biases[p0 + 3 * g3 : p0 + 4 * g3] = np.asarray(tensors["b_hh_b"], dtype=np.float32)
            return

        raise ValueError(f"Unsupported op_kind={ld.op_kind}")

    def to_bytes(self, model_tag: Optional[str] = None) -> bytes:
        tag = self.model_tag if model_tag is None else model_tag
        if not np.all(np.isfinite(self.scales)) or not np.all(np.isfinite(self.biases)):
            raise ValueError("Refusing to pack non-finite scales or biases")

        desc_buf = bytearray()
        if self.version == TGNN_VER_V2:
            for ld in self.layers:
                desc_buf += struct.pack(
                    "<BBBBHHHHII",
                    ld.op_kind,
                    ld.act_kind,
                    ld.flags_or_res,
                    ld.kernel,
                    ld.stride,
                    ld.dilation,
                    ld.in_c,
                    ld.out_c,
                    ld.param_offset,
                    ld.weight_offset,
                )
        elif self.version == TGNN_VER_V3:
            for ld in self.layers:
                desc_buf += struct.pack(
                    "<BBBBHHHHHHII",
                    ld.op_kind,
                    ld.act_kind,
                    ld.quant_kind,
                    ld.flags_or_res,
                    ld.in_c,
                    ld.out_c,
                    ld.kernel,
                    ld.dilation,
                    ld.stride,
                    ld.aux,
                    ld.weight_offset,
                    ld.param_offset,
                )
        else:
            raise ValueError(f"Unsupported .tgnn version={self.version}")

        payload = (
            bytes(desc_buf)
            + np.ascontiguousarray(self.scales, dtype="<f4").tobytes()
            + np.ascontiguousarray(self.biases, dtype="<f4").tobytes()
            + np.ascontiguousarray(self.weights_blob, dtype=np.uint8).tobytes()
        )
        crc = zlib.crc32(payload) & 0xFFFFFFFF
        header = struct.pack(
            "<4sHHIHHHHHHIII28s",
            TGNN_MAGIC,
            self.version,
            self.arch_id,
            self.sample_rate,
            self.hop_samples,
            self.in_dim,
            self.out_dim,
            self.hidden_or_trunk_dim,
            len(self.layers),
            self.header_flags,
            int(self.weights_blob.size),
            int(self.scales.size),
            crc,
            _encode_tag_28(tag),
        )
        out = header + payload
        if len(out) > TGNN_MAX_BYTES:
            raise ValueError(f"Serialized .tgnn size {len(out)} B exceeds {TGNN_MAX_BYTES} B cap")
        return out


def load_tgnn(path_or_bytes: Path | str | bytes) -> TgnnModel:
    raw = bytes(path_or_bytes) if isinstance(path_or_bytes, (bytes, bytearray)) else Path(path_or_bytes).read_bytes()
    if len(raw) < TGNN_HEADER_BYTES:
        raise ValueError(f".tgnn file too short: {len(raw)} B")
    magic, ver, arch, sr, hop, in_d, out_d, hid, n_layers, hdr_flags, w_bytes, ch_cnt, crc, tag_raw = struct.unpack(
        "<4sHHIHHHHHHIII28s", raw[:64]
    )
    if magic != TGNN_MAGIC:
        raise ValueError(f"Invalid magic: {magic!r}")
    if ver not in (TGNN_VER_V2, TGNN_VER_V3):
        raise ValueError(f"Unsupported .tgnn version={ver}")
    desc_size = 20 if ver == TGNN_VER_V2 else 24
    expected = 64 + n_layers * desc_size + ch_cnt * 8 + w_bytes
    if len(raw) != expected:
        raise ValueError(f"Byte length mismatch: expected {expected}, got {len(raw)}")
    actual_crc = zlib.crc32(raw[64:]) & 0xFFFFFFFF
    if actual_crc != crc:
        raise ValueError(f"CRC32 mismatch: header=0x{crc:08x}, actual=0x{actual_crc:08x}")

    layers: List[UnifiedLayerDesc] = []
    off = 64
    for i in range(n_layers):
        if ver == TGNN_VER_V2:
            op_k, act_k, res_m, k, s, d, c_in, c_out, p_idx, w_off = struct.unpack(
                "<BBBBHHHHII", raw[off : off + 20]
            )
            off += 20
            layers.append(
                UnifiedLayerDesc(
                    index=i,
                    version=ver,
                    op_kind=op_k,
                    act_kind=act_k,
                    quant_kind=QUANT_INT8_PER_CH,
                    flags_or_res=res_m,
                    in_c=c_in,
                    out_c=c_out,
                    kernel=k,
                    dilation=d,
                    stride=s,
                    aux=0,
                    param_offset=p_idx,
                    weight_offset=w_off,
                )
            )
        else:
            op_k, act_k, q_k, flg, c_in, c_out, k, d, s, aux, w_off, p_idx = struct.unpack(
                "<BBBBHHHHHHII", raw[off : off + 24]
            )
            off += 24
            layers.append(
                UnifiedLayerDesc(
                    index=i,
                    version=ver,
                    op_kind=op_k,
                    act_kind=act_k,
                    quant_kind=q_k,
                    flags_or_res=flg,
                    in_c=c_in,
                    out_c=c_out,
                    kernel=k,
                    dilation=d,
                    stride=s,
                    aux=aux,
                    param_offset=p_idx,
                    weight_offset=w_off,
                )
            )

    scales = np.frombuffer(raw[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    biases = np.frombuffer(raw[off : off + ch_cnt * 4], dtype="<f4").copy()
    off += ch_cnt * 4
    weights_blob = np.frombuffer(raw[off : off + w_bytes], dtype=np.uint8).copy()

    if not np.all(np.isfinite(scales)) or not np.all(np.isfinite(biases)):
        raise ValueError("Non-finite scales or biases in .tgnn")

    return TgnnModel(
        version=ver,
        arch_id=arch,
        sample_rate=sr,
        hop_samples=hop,
        in_dim=in_d,
        out_dim=out_d,
        hidden_or_trunk_dim=hid,
        header_flags=hdr_flags,
        model_tag=_decode_tag_28(tag_raw),
        layers=layers,
        scales=scales,
        biases=biases,
        weights_blob=weights_blob,
    )


# ---------------------------------------------------------------------------
# Mode 1: Zero-Retrain Surgical Binary Edits (Head Calibration & LocalSE)
# ---------------------------------------------------------------------------


def apply_head_calibration(
    model: TgnnModel,
    temps: Optional[Sequence[float]] = None,
    bias_deltas: Optional[Sequence[float]] = None,
    equalize_subframe_bias: bool = False,
) -> TgnnModel:
    """
    Surgically edit output head per-channel temperature `T_c` and additive bias shift `Δb_c`:
      - v2 (`INT8_PER_CH`): `scales[p + c] /= T_c`, `biases[p + c] = biases[p + c] / T_c + Δb_c`
      - v3 (`FP16_RAW`)   : directly scales FP16 weight rows `W_f16[c,:] = f16(f32(W_f16[c,:]) / T_c)`
                            and `biases[p + c] = biases[p + c] / T_c + Δb_c` (verified `#13` rule!)
    Zero extra runtime cost and strictly preserves CRC32 validity.
    """
    m = copy.deepcopy(model)
    out_dim = m.out_dim
    t_arr = np.ones((out_dim,), dtype=np.float32) if temps is None else np.asarray(temps, dtype=np.float32)
    b_arr = np.zeros((out_dim,), dtype=np.float32) if bias_deltas is None else np.asarray(bias_deltas, dtype=np.float32)
    if t_arr.shape != (out_dim,) or b_arr.shape != (out_dim,):
        raise ValueError(f"Expected length {out_dim} for temps/bias_deltas, got {t_arr.shape}/{b_arr.shape}")
    if np.any(~np.isfinite(t_arr)) or np.any(t_arr <= 1e-3):
        raise ValueError("All temperatures must be finite and > 1e-3")
    if np.any(~np.isfinite(b_arr)):
        raise ValueError("All bias deltas must be finite")

    for ld, ch_start in m.head_emit_layers():
        p0 = ld.param_offset
        co = ld.out_c
        t_sub = t_arr[ch_start : ch_start + co]
        b_sub = b_arr[ch_start : ch_start + co]

        if ld.quant_kind == QUANT_FP16_RAW:
            ten = m.dequantize_layer_tensors(ld)
            ten["W"] = ten["W"] / t_sub[:, None]
            ten["b"] = ten["b"] / t_sub + b_sub
            m.write_layer_tensors(ld, ten)
        else:
            m.scales[p0 : p0 + co] = m.scales[p0 : p0 + co] / t_sub
            m.biases[p0 : p0 + co] = m.biases[p0 : p0 + co] / t_sub + b_sub

    if equalize_subframe_bias:
        for ld, ch_start in m.head_emit_layers():
            if ch_start == 0 and ld.out_c >= 2:
                p0 = ld.param_offset
                b_mean = 0.5 * (float(m.biases[p0]) + float(m.biases[p0 + 1]))
                m.biases[p0] = b_mean
                m.biases[p0 + 1] = b_mean
                break

    return m


def apply_local_se_gain_edit(
    model: TgnnModel,
    layer_indices: Optional[Sequence[int]] = None,
    bias_delta: float = 0.0,
) -> TgnnModel:
    """
    Zero-retrain surgical shift of `LocalSE` `fc2.bias` (`bi2`), smoothly tuning residual block
    gate gain `sigmoid(z + bi2)` without altering any quantized INT8 weights.
    """
    if not math.isfinite(bias_delta):
        raise ValueError("bias_delta must be finite")
    m = copy.deepcopy(model)
    target_set = set(layer_indices) if layer_indices is not None else None
    for ld in m.layers:
        if ld.op_kind != OP_LOCAL_SE:
            continue
        if target_set is not None and ld.index not in target_set:
            continue
        mid = ld.se_mid()
        ci = ld.in_c
        p_bi2 = ld.param_offset + mid
        m.biases[p_bi2 : p_bi2 + ci] += np.float32(bias_delta)
    return m


# ---------------------------------------------------------------------------
# Valid Cross-Layer Equalization (Strictly #13 Compliant)
# ---------------------------------------------------------------------------


def apply_valid_cle(model: TgnnModel, quant_mode: str = "mse") -> Tuple[TgnnModel, int]:
    """
    Apply mathematically EXACT zero-loss Cross-Layer Equalization (CLE) ONLY across verified
    positively-homogeneous linear boundaries (`#13` §3.1):
      1. BN-folded `DW_1D (ACT_IDENTITY)` -> `PW_1D` (ConvNeXt `dw <-> pw_exp`)
      2. Output side of `RMSNORM.gamma` -> immediately following `PW_1D / CONV_1D / BIGRU W_ih`
    NEVER pushes across `SiLU`, `GELU`, `ReLU6`, into `RMSNorm`, or across `BiGRU W_hh`!
    """
    m = copy.deepcopy(model)
    n_pairs = 0
    for i in range(len(m.layers) - 1):
        l0 = m.layers[i]
        l1 = m.layers[i + 1]

        # Case 1: DW_1D (ACT_IDENTITY) -> PW_1D (same channel count, no residual fork between them)
        if (
            l0.op_kind == OP_DW_1D
            and l0.act_kind == ACT_IDENTITY
            and l1.op_kind == OP_PW_1D
            and l0.out_c == l1.in_c
            and not (l1.version == TGNN_VER_V3 and (l1.flags_or_res & V3_FLAG_FROM_TRUNK))
        ):
            t0 = m.dequantize_layer_tensors(l0)
            t1 = m.dequantize_layer_tensors(l1)
            w0, b0 = t0["W"], t0["b"]  # [C, K], [C]
            w1 = t1["W"]               # [C_out, C]
            r0 = np.max(np.abs(w0), axis=1)
            r1 = np.max(np.abs(w1), axis=0)
            valid = (r0 > 1e-6) & (r1 > 1e-6)
            scale = np.ones_like(r0, dtype=np.float32)
            scale[valid] = np.clip(np.sqrt(r1[valid] / r0[valid]), 0.125, 8.0)
            t0["W"] = w0 * scale[:, None]
            t0["b"] = b0 * scale
            t1["W"] = w1 / scale[None, :]
            m.write_layer_tensors(l0, t0, quant_mode=quant_mode)
            m.write_layer_tensors(l1, t1, quant_mode=quant_mode)
            n_pairs += 1
            continue

        # Case 2: RMSNorm (output gamma) -> next linear / BiGRU W_ih (strictly output side!)
        if l0.op_kind == OP_RMSNORM and l0.in_c == l1.in_c:
            if l1.op_kind == OP_PW_1D:
                t0 = m.dequantize_layer_tensors(l0)
                t1 = m.dequantize_layer_tensors(l1)
                g = t0["gamma"]
                w1 = t1["W"]
                r0 = np.abs(g)
                r1 = np.max(np.abs(w1), axis=0)
                valid = (r0 > 1e-6) & (r1 > 1e-6)
                scale = np.ones_like(g, dtype=np.float32)
                scale[valid] = np.clip(np.sqrt(r1[valid] / r0[valid]), 0.25, 4.0)
                t0["gamma"] = g * scale
                t1["W"] = w1 / scale[None, :]
                m.write_layer_tensors(l0, t0, quant_mode=quant_mode)
                m.write_layer_tensors(l1, t1, quant_mode=quant_mode)
                n_pairs += 1
            elif l1.op_kind == OP_BIGRU:
                # Only W_ih_f and W_ih_b read the RMSNorm output; W_hh is untouched!
                t0 = m.dequantize_layer_tensors(l0)
                t1 = m.dequantize_layer_tensors(l1)
                g = t0["gamma"]
                r0 = np.abs(g)
                r1 = np.maximum(
                    np.max(np.abs(t1["W_ih_f"]), axis=0),
                    np.max(np.abs(t1["W_ih_b"]), axis=0),
                )
                valid = (r0 > 1e-6) & (r1 > 1e-6)
                scale = np.ones_like(g, dtype=np.float32)
                scale[valid] = np.clip(np.sqrt(r1[valid] / r0[valid]), 0.25, 4.0)
                t0["gamma"] = g * scale
                t1["W_ih_f"] = t1["W_ih_f"] / scale[None, :]
                t1["W_ih_b"] = t1["W_ih_b"] / scale[None, :]
                m.write_layer_tensors(l0, t0, quant_mode=quant_mode)
                m.write_layer_tensors(l1, t1, quant_mode=quant_mode)
                n_pairs += 1

    return m, n_pairs


# ---------------------------------------------------------------------------
# Mode 2: Weight-Space Merging (Soup / Task Arithmetic / Fisher-TIES / DARE)
# ---------------------------------------------------------------------------


def _assert_compatible_models(base: TgnnModel, others: Sequence[TgnnModel]) -> None:
    for idx, o in enumerate(others):
        if (
            o.version != base.version
            or o.arch_id != base.arch_id
            or o.in_dim != base.in_dim
            or o.out_dim != base.out_dim
            or len(o.layers) != len(base.layers)
        ):
            raise ValueError(f"Specialist #{idx} header/layer count does not match base model")
        for l0, l1 in zip(base.layers, o.layers):
            if (l0.op_kind, l0.in_c, l0.out_c, l0.kernel, l0.dilation, l0.quant_kind) != (
                l1.op_kind,
                l1.in_c,
                l1.out_c,
                l1.kernel,
                l1.dilation,
                l1.quant_kind,
            ):
                raise ValueError(f"Specialist #{idx} layer L{l0.index} descriptor mismatch with base")


def _ties_merge_deltas(
    deltas: List[np.ndarray],
    weights: np.ndarray,
    keep_ratio: float,
    fisher_list: Optional[List[Optional[np.ndarray]]] = None,
    dare_drop_prob: float = 0.0,
    rng: Optional[np.random.Generator] = None,
) -> np.ndarray:
    """
    Fisher-weighted TIES (Trim, Elect Sign, Disjoint Merge) with optional DARE drop-and-rescale.
    """
    if keep_ratio >= 0.999 and dare_drop_prob <= 0.0:
        # Pure weighted average (Fisher Soup / Task Arithmetic)
        acc = np.zeros_like(deltas[0], dtype=np.float64)
        denom = np.zeros_like(deltas[0], dtype=np.float64)
        for k, d in enumerate(deltas):
            fk = fisher_list[k] if (fisher_list is not None and fisher_list[k] is not None) else 1.0
            wk = float(weights[k]) * fk
            acc += wk * d.astype(np.float64)
            denom += wk
        return (acc / np.maximum(denom, 1e-12)).astype(np.float32)

    trimmed: List[np.ndarray] = []
    for k, d in enumerate(deltas):
        arr = d.astype(np.float32, copy=True)
        if dare_drop_prob > 0.0 and rng is not None:
            keep_m = rng.random(arr.shape) >= dare_drop_prob
            arr = np.where(keep_m, arr / (1.0 - dare_drop_prob), 0.0)
        if keep_ratio < 0.999 and arr.size > 4:
            flat_abs = np.abs(arr).ravel()
            k_keep = max(1, int(round(flat_abs.size * keep_ratio)))
            thresh = float(np.partition(flat_abs, flat_abs.size - k_keep)[flat_abs.size - k_keep])
            arr = np.where(np.abs(arr) >= thresh, arr, 0.0)
        trimmed.append(arr)

    # Elect consensus sign (weighted by weights * Fisher)
    sign_score = np.zeros_like(deltas[0], dtype=np.float64)
    for k, t in enumerate(trimmed):
        fk = fisher_list[k] if (fisher_list is not None and fisher_list[k] is not None) else 1.0
        sign_score += float(weights[k]) * fk * t.astype(np.float64)
    elected_sign = np.sign(sign_score)

    # Disjoint merge: average only entries matching elected sign
    num = np.zeros_like(deltas[0], dtype=np.float64)
    den = np.zeros_like(deltas[0], dtype=np.float64)
    for k, t in enumerate(trimmed):
        aligned = (np.sign(t) == elected_sign) & (t != 0.0)
        fk = fisher_list[k] if (fisher_list is not None and fisher_list[k] is not None) else 1.0
        wk = float(weights[k]) * fk
        num += np.where(aligned, wk * t.astype(np.float64), 0.0)
        den += np.where(aligned, wk, 0.0)

    merged = np.where(den > 1e-12, num / np.maximum(den, 1e-12), 0.0)
    return merged.astype(np.float32)


def merge_tgnn_models(
    base: TgnnModel,
    specialists: Sequence[TgnnModel],
    weights: Optional[Sequence[float]] = None,
    method: str = "ties",
    trim_keep: float = 0.45,
    bigru_hh_keep: float = 0.70,
    bigru_hh_soup: bool = False,
    dare_drop: float = 0.0,
    scale: float = 1.0,
    fisher_dicts: Optional[Sequence[Optional[Dict[str, np.ndarray]]]] = None,
    apply_cle: bool = False,
    quant_mode: str = "mse",
    seed: int = 2026,
) -> TgnnModel:
    """
    Merge specialist `.tgnn` checkpoints branched from identical `base` init in BN-folded FP32 space.
    Enforces `#13` §3.4 guardrails:
      - NEVER TIES-trims `RMSNorm.gamma`, `LocalSE` biases, or output head biases (`smooth weighted average`).
      - Uses gentle `bigru_hh_keep` (0.60-0.75) or pure Fisher Soup (`bigru_hh_soup=True`) on `BiGRU W_hh`.
    """
    if not specialists:
        raise ValueError("Need at least 1 specialist model to merge")
    _assert_compatible_models(base, specialists)

    n_spec = len(specialists)
    w_arr = np.ones((n_spec,), dtype=np.float64) if weights is None else np.asarray(weights, dtype=np.float64)
    if w_arr.shape != (n_spec,) or np.any(w_arr < 0) or np.sum(w_arr) <= 0:
        raise ValueError("Merge weights must be non-negative with positive sum")
    w_arr = w_arr / np.sum(w_arr)

    rng = np.random.default_rng(seed)
    out = copy.deepcopy(base)

    for ld in out.layers:
        base_t = base.dequantize_layer_tensors(ld)
        spec_ts = [sp.dequantize_layer_tensors(sp.layers[ld.index]) for sp in specialists]
        merged_t: Dict[str, np.ndarray] = {}

        for key, base_val in base_t.items():
            deltas = [st[key] - base_val for st in spec_ts]
            f_key = f"L{ld.index:02d}.{key}"
            f_list = (
                [fd.get(f_key) if fd is not None else None for fd in fisher_dicts]
                if fisher_dicts is not None
                else None
            )

            # #13 Guardrail: Never TIES-trim RMSNorm.gamma, output head biases, or LocalSE biases
            is_protected = (
                ld.op_kind == OP_RMSNORM
                or (ld.is_head_emit and key.startswith("b"))
                or (ld.op_kind == OP_LOCAL_SE and key.startswith("b"))
                or (ld.op_kind == OP_BIGRU and key.startswith("b"))
            )
            is_bigru_hh = ld.op_kind == OP_BIGRU and key in ("W_hh_f", "W_hh_b")

            if method == "soup" or is_protected or (is_bigru_hh and bigru_hh_soup):
                delta_m = _ties_merge_deltas(deltas, w_arr, keep_ratio=1.0, fisher_list=f_list, dare_drop_prob=0.0)
            elif method == "task-arithmetic":
                # Pure sum of weighted task vectors scaled by `scale`
                delta_m = sum(float(w_arr[k]) * deltas[k] for k in range(n_spec))
            elif method in ("ties", "dare-ties"):
                keep = float(bigru_hh_keep) if is_bigru_hh else float(trim_keep)
                drop = float(dare_drop) if (method == "dare-ties" and not is_bigru_hh) else 0.0
                delta_m = _ties_merge_deltas(
                    deltas,
                    w_arr,
                    keep_ratio=keep,
                    fisher_list=f_list,
                    dare_drop_prob=drop,
                    rng=rng,
                )
            else:
                raise ValueError(f"Unknown merge method: {method!r}")

            eff_scale = 1.0 if (method == "soup" or is_protected) else float(scale)
            merged_t[key] = (base_val + eff_scale * delta_m).astype(np.float32)

        out.write_layer_tensors(ld, merged_t, quant_mode=quant_mode)

    if apply_cle:
        out, _ = apply_valid_cle(out, quant_mode=quant_mode)
    return out


# ---------------------------------------------------------------------------
# Mode 2B: `.tgdelta` (`TGD1`) Compact Rank-r INT8 SVD Sidecar Packer/Applier
# ---------------------------------------------------------------------------

_DELTA_KIND_EXACT_FP32 = 0
_DELTA_KIND_LOWRANK_I8 = 1


def pack_tgdelta_bytes(
    base: TgnnModel,
    target: TgnnModel,
    rank: int = 8,
    min_rel_norm: float = 1e-4,
    only_deep_from_layer: int = 0,
    tag: str = "dialect-delta",
) -> bytes:
    """
    Pack weight delta `target - base` into a compact `.tgdelta` (`TGD1`, ~50-150 KiB) binary:
      - Small tensors (biases, RMSNorm.gamma, output heads, DW kernels) stored as exact FP32 deltas.
      - Large 2D matrices (`PW`, `CONV`, `BIGRU`, `SUBPIX2`) compressed via rank-`r` SVD + INT8 factors!
    """
    _assert_compatible_models(base, [target])
    entries: List[bytes] = []

    for ld in base.layers:
        if ld.index < only_deep_from_layer and not ld.is_head_emit:
            continue
        t_base = base.dequantize_layer_tensors(ld)
        t_targ = target.dequantize_layer_tensors(target.layers[ld.index])

        for key, b_arr in t_base.items():
            diff = (t_targ[key] - b_arr).astype(np.float32)
            base_norm = float(np.linalg.norm(b_arr)) + 1e-8
            diff_norm = float(np.linalg.norm(diff))
            if diff_norm / base_norm < min_rel_norm:
                continue

            key_bytes = key.encode("ascii")
            use_lowrank = (
                diff.ndim == 2
                and not ld.is_head_emit
                and ld.op_kind not in (OP_DW_1D, OP_RMSNORM)
                and min(diff.shape) > rank * 2
                and diff.size > rank * (diff.shape[0] + diff.shape[1]) * 2
            )

            if use_lowrank:
                rows, cols = diff.shape
                u, s, vt = np.linalg.svd(diff, full_matrices=False)
                r_eff = min(rank, len(s))
                sqrt_s = np.sqrt(np.maximum(s[:r_eff], 0.0)).astype(np.float32)
                u_f = (u[:, :r_eff] * sqrt_s[None, :]).astype(np.float32)    # [rows, r]
                v_f = (vt[:r_eff, :] * sqrt_s[:, None]).astype(np.float32)   # [r, cols]
                sc_u, q_u = quantize_rows_minmax(u_f)
                sc_v, q_v = quantize_rows_minmax(v_f)
                body = (
                    sc_u.astype("<f4").tobytes()
                    + q_u.tobytes()
                    + sc_v.astype("<f4").tobytes()
                    + q_v.tobytes()
                )
                hdr = struct.pack(
                    "<HBBHHHB",
                    ld.index,
                    _DELTA_KIND_LOWRANK_I8,
                    len(key_bytes),
                    rows,
                    cols,
                    r_eff,
                    0,
                )
                entries.append(hdr + key_bytes + body)
            else:
                rows = diff.shape[0]
                cols = diff.shape[1] if diff.ndim == 2 else 1
                body = np.ascontiguousarray(diff, dtype="<f4").tobytes()
                hdr = struct.pack(
                    "<HBBHHHB",
                    ld.index,
                    _DELTA_KIND_EXACT_FP32,
                    len(key_bytes),
                    rows,
                    cols,
                    0,
                    diff.ndim,
                )
                entries.append(hdr + key_bytes + body)

    payload = b"".join(entries)
    crc = zlib.crc32(payload) & 0xFFFFFFFF
    file_hdr = struct.pack(
        "<4sHHHHI28sI",
        TGDELTA_MAGIC,
        base.version,
        base.arch_id,
        len(base.layers),
        len(entries),
        crc,
        _encode_tag_28(tag),
        len(payload),
    )
    return file_hdr + payload


def apply_tgdelta_bytes(
    base: TgnnModel,
    delta_bytes: bytes,
    alpha: float = 1.0,
    quant_mode: str = "mse",
) -> Tuple[TgnnModel, Dict[str, Any]]:
    """Apply a `.tgdelta` (`TGD1`) binary sidecar onto `base` in FP32 and re-quantize."""
    hdr_fmt = "<4sHHHHI28sI"
    hdr_sz = struct.calcsize(hdr_fmt)
    if len(delta_bytes) < hdr_sz:
        raise ValueError("Invalid .tgdelta: too short")
    magic, ver, arch, n_layers, n_entries, crc, tag_raw, payload_len = struct.unpack(hdr_fmt, delta_bytes[:hdr_sz])
    if magic != TGDELTA_MAGIC:
        raise ValueError(f"Invalid .tgdelta magic: {magic!r}")
    if ver != base.version or arch != base.arch_id or n_layers != len(base.layers):
        raise ValueError(
            f".tgdelta incompatible with base: delta(v{ver},arch={arch},L={n_layers}) vs "
            f"base(v{base.version},arch={base.arch_id},L={len(base.layers)})"
        )
    payload = delta_bytes[hdr_sz:]
    if len(payload) != payload_len:
        raise ValueError(f".tgdelta payload length mismatch: expected {payload_len}, got {len(payload)}")
    if (zlib.crc32(payload) & 0xFFFFFFFF) != crc:
        raise ValueError(".tgdelta CRC32 mismatch")

    out = copy.deepcopy(base)
    layer_cache: Dict[int, Dict[str, np.ndarray]] = {}
    off = 0
    e_hdr_fmt = "<HBBHHHB"
    e_hdr_sz = struct.calcsize(e_hdr_fmt)

    for _ in range(n_entries):
        l_idx, kind, key_len, rows, cols, r_eff, ndim = struct.unpack(e_hdr_fmt, payload[off : off + e_hdr_sz])
        off += e_hdr_sz
        key = payload[off : off + key_len].decode("ascii")
        off += key_len

        if l_idx not in layer_cache:
            layer_cache[l_idx] = out.dequantize_layer_tensors(out.layers[l_idx])

        if kind == _DELTA_KIND_LOWRANK_I8:
            sc_u = np.frombuffer(payload[off : off + rows * 4], dtype="<f4"); off += rows * 4
            q_u = np.frombuffer(payload[off : off + rows * r_eff], dtype="i1").reshape(rows, r_eff); off += rows * r_eff
            sc_v = np.frombuffer(payload[off : off + r_eff * 4], dtype="<f4"); off += r_eff * 4
            q_v = np.frombuffer(payload[off : off + r_eff * cols], dtype="i1").reshape(r_eff, cols); off += r_eff * cols
            u_f = q_u.astype(np.float32) * sc_u[:, None]
            v_f = q_v.astype(np.float32) * sc_v[:, None]
            delta = (u_f @ v_f).astype(np.float32)
        elif kind == _DELTA_KIND_EXACT_FP32:
            n_el = rows * cols
            arr = np.frombuffer(payload[off : off + n_el * 4], dtype="<f4"); off += n_el * 4
            delta = arr.reshape((rows, cols)) if ndim == 2 else arr.reshape((rows,))
        else:
            raise ValueError(f"Unknown .tgdelta entry kind={kind}")

        layer_cache[l_idx][key] = (layer_cache[l_idx][key] + np.float32(alpha) * delta).astype(np.float32)

    for l_idx, tensors in layer_cache.items():
        out.write_layer_tensors(out.layers[l_idx], tensors, quant_mode=quant_mode)

    tag = _decode_tag_28(tag_raw)
    return out, {"tag": tag, "entries_applied": n_entries, "layers_modified": len(layer_cache), "delta_bytes": len(delta_bytes)}


# ---------------------------------------------------------------------------
# Mode 3: Exact True-Quantized Forward & Per-Channel Head Calibration
# ---------------------------------------------------------------------------


def _sigmoid_np(x: np.ndarray) -> np.ndarray:
    x_c = np.clip(x.astype(np.float64), -30.0, 30.0)
    return (1.0 / (1.0 + np.exp(-x_c))).astype(np.float64)


def _bce_logits_np(z: np.ndarray, y: np.ndarray) -> np.ndarray:
    z64 = z.astype(np.float64)
    y64 = y.astype(np.float64)
    return np.maximum(z64, 0.0) - z64 * y64 + np.log1p(np.exp(-np.abs(z64)))


def _peak_pick_5ms(probs: np.ndarray, threshold: float, min_dist: int = 3) -> np.ndarray:
    """NMS peak picker with parabolic sub-frame refinement returning timestamps in ms."""
    n = len(probs)
    if n < 3:
        return np.zeros((0,), dtype=np.float64)
    cands: List[Tuple[float, float]] = []
    for i in range(1, n - 1):
        yc = float(probs[i])
        if yc < threshold:
            continue
        yp = float(probs[i - 1])
        yn = float(probs[i + 1])
        if yc < yp or yc < yn or (yc == yp and yc == yn):
            continue
        denom = yp - 2.0 * yc + yn
        delta = max(-0.5, min(0.5, 0.5 * (yp - yn) / denom)) if denom < -1e-7 else 0.0
        cands.append((i + delta, yc))
    cands.sort(key=lambda pair: (-pair[1], pair[0]))
    kept: List[float] = []
    for pos, _ in cands:
        if all(abs(pos - k) >= min_dist for k in kept):
            kept.append(pos)
    kept.sort()
    return np.asarray(kept, dtype=np.float64)


def _event_f1_rval(pred_ms: np.ndarray, gt_ms: np.ndarray, tol_ms: float = 20.0) -> Tuple[int, int, int, List[float]]:
    if len(pred_ms) == 0 or len(gt_ms) == 0:
        return 0, len(pred_ms), len(gt_ms), []
    pairs: List[Tuple[float, int, int]] = []
    for pi, pt in enumerate(pred_ms):
        for gi, gt in enumerate(gt_ms):
            d = abs(float(pt) - float(gt))
            if d <= tol_ms:
                pairs.append((d, pi, gi))
    pairs.sort(key=lambda x: x[0])
    used_p = np.zeros(len(pred_ms), dtype=bool)
    used_g = np.zeros(len(gt_ms), dtype=bool)
    errs: List[float] = []
    tp = 0
    for d, pi, gi in pairs:
        if not used_p[pi] and not used_g[gi]:
            used_p[pi] = True
            used_g[gi] = True
            tp += 1
            errs.append(d)
    return tp, len(pred_ms) - tp, len(gt_ms) - tp, errs


def compute_event_metrics(
    tp: int, fp: int, fn: int, errs: Sequence[float]
) -> Dict[str, float]:
    prec = tp / max(1, tp + fp)
    rec = tp / max(1, tp + fn)
    f1 = 2.0 * prec * rec / max(1e-9, prec + rec)
    os_val = ((tp + fp) - (tp + fn)) / max(1, tp + fn)
    r1 = math.sqrt((1.0 - rec) ** 2 + os_val ** 2)
    r2 = (-os_val + rec - 1.0) / math.sqrt(2.0)
    r_val = 1.0 - (abs(r1) + abs(r2)) / 2.0
    mae = float(np.mean(errs)) if errs else 0.0
    return {
        "f1": round(f1 * 100.0, 2),
        "precision": round(prec * 100.0, 2),
        "recall": round(rec * 100.0, 2),
        "r_val": round(r_val * 100.0, 2),
        "os_pct": round(os_val * 100.0, 2),
        "mae_ms": round(mae, 2),
    }


def fit_binary_affine_calibration(
    logits: np.ndarray,
    targets: np.ndarray,
    mask: np.ndarray,
    t_bounds: Tuple[float, float] = (0.45, 2.50),
    b_bounds: Tuple[float, float] = (-2.5, 2.5),
) -> Tuple[float, float, float, float]:
    """
    Fit scalar `(T, delta_b)` minimizing masked BCE NLL on `z_cal = z / T + delta_b`
    via damped 2D Newton-Raphson (`a = 1/T`, `b = delta_b`).
    Returns `(T_opt, delta_b_opt, nll_before, nll_after)`.
    """
    valid = mask > 0.5
    if not np.any(valid):
        return 1.0, 0.0, 0.0, 0.0
    z = logits[valid].astype(np.float64)
    y = targets[valid].astype(np.float64)
    n = float(z.size)

    nll_before = float(np.mean(_bce_logits_np(z, y)))
    a = 1.0  # a = 1 / T
    b = 0.0
    a_lo, a_hi = 1.0 / t_bounds[1], 1.0 / t_bounds[0]
    b_lo, b_hi = b_bounds

    # Damped Newton with mild prior toward (a=1, b=0) for numerical stability
    lam_a, lam_b = 1e-4, 1e-4
    for _ in range(25):
        zc = a * z + b
        p = _sigmoid_np(zc)
        diff = p - y
        w = np.maximum(p * (1.0 - p), 1e-7)
        g_a = float(np.sum(diff * z)) / n + lam_a * (a - 1.0)
        g_b = float(np.sum(diff)) / n + lam_b * b
        h_aa = float(np.sum(w * z * z)) / n + lam_a + 1e-6
        h_ab = float(np.sum(w * z)) / n
        h_bb = float(np.sum(w)) / n + lam_b + 1e-6
        det = h_aa * h_bb - h_ab * h_ab
        if det <= 1e-12:
            break
        da = -(h_bb * g_a - h_ab * g_b) / det
        db = -(-h_ab * g_a + h_aa * g_b) / det
        a = float(np.clip(a + da, a_lo, a_hi))
        b = float(np.clip(b + db, b_lo, b_hi))
        if abs(da) < 1e-6 and abs(db) < 1e-6:
            break

    nll_after = float(np.mean(_bce_logits_np(a * z + b, y)))
    if nll_after > nll_before:
        return 1.0, 0.0, nll_before, nll_before
    return float(1.0 / a), float(b), nll_before, nll_after


def fit_softmax_temperature(
    logits: np.ndarray,
    targets: np.ndarray,
    mask: np.ndarray,
    t_bounds: Tuple[float, float] = (0.45, 2.50),
) -> Tuple[float, float, float]:
    """Fit single softmax temperature `T` minimizing masked multi-class NLL."""
    valid = mask > 0.5
    if not np.any(valid):
        return 1.0, 0.0, 0.0
    z = logits[valid].astype(np.float64)  # [N, C]
    y = targets[valid].astype(np.int64)   # [N]

    def _nll(temp: float) -> float:
        zt = z / temp
        zt = zt - np.max(zt, axis=1, keepdims=True)
        logp = zt - np.log(np.sum(np.exp(zt), axis=1, keepdims=True))
        return float(-np.mean(logp[np.arange(len(y)), y]))

    nll_before = _nll(1.0)
    # Coarse grid + golden-section refinement
    grid = np.linspace(t_bounds[0], t_bounds[1], 41)
    vals = [_nll(float(t)) for t in grid]
    best_i = int(np.argmin(vals))
    lo = float(grid[max(0, best_i - 1)])
    hi = float(grid[min(len(grid) - 1, best_i + 1)])
    phi = (math.sqrt(5.0) - 1.0) / 2.0
    for _ in range(18):
        c = hi - phi * (hi - lo)
        d = lo + phi * (hi - lo)
        if _nll(c) < _nll(d):
            hi = d
        else:
            lo = c
    t_opt = 0.5 * (lo + hi)
    nll_after = _nll(t_opt)
    if nll_after > nll_before:
        return 1.0, nll_before, nll_before
    return float(t_opt), nll_before, nll_after


def _apply_act_v3_np(x: np.ndarray, act_kind: int) -> np.ndarray:
    x32 = x.astype(np.float32, copy=False)
    if act_kind == ACT_IDENTITY:
        return x32
    if act_kind == ACT_RELU6:
        return np.clip(x32, 0.0, 6.0).astype(np.float32)
    if act_kind == ACT_SILU:
        sig = (1.0 / (1.0 + np.exp(-np.clip(x32.astype(np.float64), -30.0, 30.0)))).astype(np.float32)
        return (x32 * sig).astype(np.float32)
    if act_kind == ACT_GELU:
        # Exact erf GELU matching PyTorch nn.GELU() & #23 item 7
        vec_erf = np.vectorize(math.erf, otypes=[np.float64])
        inv_s2 = 1.0 / math.sqrt(2.0)
        return (0.5 * x32.astype(np.float64) * (1.0 + vec_erf(x32.astype(np.float64) * inv_s2))).astype(np.float32)
    if act_kind == ACT_HARDSWISH:
        return (x32 * np.clip(x32 + 3.0, 0.0, 6.0) / 6.0).astype(np.float32)
    return x32


def forward_tgnn_v3_numpy(model: TgnnModel, feats: np.ndarray) -> np.ndarray:
    """Self-contained bit-accurate NumPy forward pass for `.tgnn v3` (`arch_id=4`) matching `#15/#23`."""
    if model.version != TGNN_VER_V3:
        raise ValueError("forward_tgnn_v3_numpy requires a v3 model")
    t_100 = int(feats.shape[0])
    if t_100 == 0:
        return np.zeros((0, model.out_dim), dtype=np.float32)

    cur = np.asarray(feats, dtype=np.float32)
    res_buf: Optional[np.ndarray] = None
    skip_bufs: Dict[int, np.ndarray] = {}
    trunk_buf: Optional[np.ndarray] = None
    out_logits = np.zeros((t_100, model.out_dim), dtype=np.float32)

    for ld in model.layers:
        ten = model.dequantize_layer_tensors(ld)
        if ld.flags_or_res & V3_FLAG_FROM_TRUNK:
            if trunk_buf is None:
                trunk_buf = cur.copy()
            inp = trunk_buf
        else:
            inp = cur

        if ld.flags_or_res & V3_FLAG_SAVE_RESIDUAL:
            res_buf = inp.copy()

        t_in = inp.shape[0]
        if ld.op_kind == OP_PW_1D:
            y = inp @ ten["W"].T + ten["b"][None, :]
            out = _apply_act_v3_np(y, ld.act_kind)
        elif ld.op_kind == OP_CONCAT_SKIP_PW:
            sk = skip_bufs[ld.aux]
            cat = np.concatenate([inp, sk], axis=1)
            y = cat @ ten["W"].T + ten["b"][None, :]
            out = _apply_act_v3_np(y, ld.act_kind)
        elif ld.op_kind == OP_DW_1D:
            k, d, s = ld.kernel, max(1, ld.dilation), max(1, ld.stride)
            t_out = (t_in + s - 1) // s if s > 1 else t_in
            half = (k // 2) * d
            centers = np.arange(t_out, dtype=np.int64) * s
            w_ck = ten["W"]  # [C, K]
            acc = np.zeros((t_out, ld.out_c), dtype=np.float32)
            for tap in range(k):
                src = np.clip(centers + tap * d - half, 0, t_in - 1)
                acc += inp[src] * w_ck[:, tap][None, :]
            out = _apply_act_v3_np(acc + ten["b"][None, :], ld.act_kind)
        elif ld.op_kind == OP_CONV_1D:
            k, d, s = ld.kernel, max(1, ld.dilation), max(1, ld.stride)
            t_out = (t_in + s - 1) // s if s > 1 else t_in
            half = (k // 2) * d
            centers = np.arange(t_out, dtype=np.int64) * s
            patches = np.empty((t_out, k * ld.in_c), dtype=np.float32)
            for tap in range(k):
                src = np.clip(centers + tap * d - half, 0, t_in - 1)
                patches[:, tap * ld.in_c : (tap + 1) * ld.in_c] = inp[src]
            y = patches @ ten["W"].T + ten["b"][None, :]
            out = _apply_act_v3_np(y, ld.act_kind)
        elif ld.op_kind == OP_LOCAL_SE:
            pool_k = ld.kernel
            half = pool_k // 2
            x_pad = np.pad(inp.astype(np.float64), ((half, half), (0, 0)), mode="edge")
            cs = np.concatenate([np.zeros((1, ld.in_c), dtype=np.float64), np.cumsum(x_pad, axis=0)], axis=0)
            pooled = ((cs[pool_k:] - cs[:-pool_k]) / float(pool_k)).astype(np.float32)
            mid = _apply_act_v3_np(pooled @ ten["W1"].T + ten["b1"][None, :], ld.act_kind)
            gate = _sigmoid_np(mid @ ten["W2"].T + ten["b2"][None, :]).astype(np.float32)
            out = (inp * gate).astype(np.float32)
        elif ld.op_kind == OP_BIGRU:
            h = ld.gru_h()
            out = np.zeros((t_in, 2 * h), dtype=np.float32)
            for is_bwd, w_ih, w_hh, b_ih, b_hh, col0 in (
                (False, ten["W_ih_f"], ten["W_hh_f"], ten["b_ih_f"], ten["b_hh_f"], 0),
                (True, ten["W_ih_b"], ten["W_hh_b"], ten["b_ih_b"], ten["b_hh_b"], h),
            ):
                gi_all = inp.astype(np.float64) @ w_ih.astype(np.float64).T + b_ih.astype(np.float64)[None, :]
                whh64 = w_hh.astype(np.float64)
                bhh64 = b_hh.astype(np.float64)
                hs = np.zeros((h,), dtype=np.float64)
                steps = range(t_in - 1, -1, -1) if is_bwd else range(t_in)
                for t in steps:
                    gh = hs @ whh64.T + bhh64
                    gi = gi_all[t]
                    r = _sigmoid_np(gi[:h] + gh[:h])
                    z = _sigmoid_np(gi[h : 2 * h] + gh[h : 2 * h])
                    n = np.tanh(gi[2 * h :] + r * gh[2 * h :])
                    hs = ((1.0 - z) * n + z * hs).astype(np.float32).astype(np.float64)
                    out[t, col0 : col0 + h] = hs.astype(np.float32)
        elif ld.op_kind == OP_SUBPIX_UP2:
            y = _apply_act_v3_np(inp @ ten["W"].T + ten["b"][None, :], ld.act_kind)  # [T_50, 2*out_c]
            y = y.reshape(t_in, 2, ld.out_c).reshape(t_in * 2, ld.out_c)[:t_100]
            out = y.astype(np.float32)
        elif ld.op_kind == OP_RMSNORM:
            rms = np.sqrt(np.mean(inp.astype(np.float64) ** 2, axis=1, keepdims=True) + 1e-5)
            out = ((inp.astype(np.float64) / rms) * ten["gamma"].astype(np.float64)[None, :]).astype(np.float32)
        else:
            raise ValueError(f"Unsupported v3 op_kind={ld.op_kind}")

        if ld.flags_or_res & V3_FLAG_RESIDUAL_ADD:
            assert res_buf is not None
            out = (out + res_buf).astype(np.float32)
        if ld.flags_or_res & V3_FLAG_SAVE_SKIP:
            skip_bufs[ld.aux] = out.copy()
        if ld.flags_or_res & V3_FLAG_WRITE_HEAD_OUT:
            out_logits[:, ld.aux : ld.aux + ld.out_c] = out

        cur = out

    return out_logits


def _forward_model_quantized(model: TgnnModel, feats: np.ndarray) -> np.ndarray:
    """Run bit-accurate quantized NumPy forward pass for `.tgnn v2` or `.tgnn v3`."""
    here = Path(__file__).resolve().parent
    if str(here) not in sys.path:
        sys.path.insert(0, str(here))
    if model.version == TGNN_VER_V2:
        raw_bytes = model.to_bytes()
        from export_seg_v2_tgnn import load_seg_v2_tgnn_bytes
        from model.seg_net_v2 import forward_seg_v2_quantized_numpy

        specs, scales, biases, weights_i8 = load_seg_v2_tgnn_bytes(raw_bytes)
        return forward_seg_v2_quantized_numpy(feats, specs, scales, biases, weights_i8)
    return forward_tgnn_v3_numpy(model, feats)


def _load_calibration_slices(
    data_dir: Path,
    prefix: str,
    model_version: int,
    max_utts: int,
) -> Tuple[List[np.ndarray], List[np.ndarray], List[np.ndarray], List[np.ndarray], List[np.ndarray], List[np.ndarray], List[Optional[np.ndarray]]]:
    """
    Auto-load validation slices from:
      1. v3 sharded memmap layout (`<data_dir>/<prefix>/shard_XXX/feats.npy` per `#22`), OR
      2. v2 flat memmap layout (`<data_dir>/<prefix>_feats.npy`), OR
      3. Paired `.wav` + `.TextGrid` folder (`finetune_dialect.discover_pairs`).
    Returns lists of `(feats, pbnd, sbnd, manner, attr, masks_4col, burst_opt)`.
    """
    feats_l: List[np.ndarray] = []
    pbnd_l: List[np.ndarray] = []
    sbnd_l: List[np.ndarray] = []
    manner_l: List[np.ndarray] = []
    attr_l: List[np.ndarray] = []
    mask_l: List[np.ndarray] = []
    burst_l: List[Optional[np.ndarray]] = []

    # 1. v3 sharded layout (`<data_dir>/<prefix>/shard_*`)
    split_dir = data_dir / prefix
    shard_dirs = sorted(p for p in split_dir.glob("shard_*") if p.is_dir() and (p / "feats.npy").exists()) if split_dir.is_dir() else []
    if shard_dirs:
        per_shard = max(1, (max_utts + len(shard_dirs) - 1) // len(shard_dirs))
        for sd in shard_dirs:
            spans = np.load(sd / "spans.npy")
            if len(spans) == 0:
                continue
            f_mm = np.load(sd / "feats.npy", mmap_mode="r")
            p_mm = np.load(sd / "pbnd.npy", mmap_mode="r")
            s_mm = np.load(sd / "sbnd.npy", mmap_mode="r")
            m_mm = np.load(sd / "manner.npy", mmap_mode="r")
            a_mm = np.load(sd / "attr.npy", mmap_mode="r")
            mk_mm = np.load(sd / "masks.npy", mmap_mode="r")  # [N, 6]: pbnd, burst, sbnd, manner, attr, kd
            b_mm = np.load(sd / "burst.npy", mmap_mode="r") if (sd / "burst.npy").exists() else None
            step = max(1, len(spans) // per_shard)
            for u in range(0, len(spans), step):
                if len(feats_l) >= max_utts:
                    break
                s0, s1 = int(spans[u, 0]), int(spans[u, 1])
                if s1 - s0 < 6:
                    continue
                feats_l.append(np.asarray(f_mm[s0:s1], dtype=np.float32))
                pbnd_l.append(np.asarray(p_mm[s0:s1], dtype=np.float32))
                sbnd_l.append(np.asarray(s_mm[s0:s1], dtype=np.float32))
                manner_l.append(np.asarray(m_mm[s0:s1], dtype=np.int64))
                attr_l.append(np.asarray(a_mm[s0:s1], dtype=np.float32))
                mk6 = np.asarray(mk_mm[s0:s1], dtype=np.float32)
                # Normalize into canonical 5-col mask: [pbnd, sbnd, manner, attr, burst]
                if mk6.shape[1] >= 5:
                    mk5 = np.stack([mk6[:, 0], mk6[:, 2], mk6[:, 3], mk6[:, 4], mk6[:, 1]], axis=1)
                else:
                    mk5 = np.pad(mk6, ((0, 0), (0, max(0, 5 - mk6.shape[1]))), constant_values=0.0)[:, :5]
                mask_l.append(mk5)
                burst_l.append(np.asarray(b_mm[s0:s1], dtype=np.float32) if b_mm is not None else None)
        return feats_l, pbnd_l, sbnd_l, manner_l, attr_l, mask_l, burst_l

    # 2. v2 flat memmap layout (`<data_dir>/<prefix>_feats.npy`)
    if (data_dir / f"{prefix}_feats.npy").exists():
        feats_mm = np.load(data_dir / f"{prefix}_feats.npy", mmap_mode="r")
        pbnd_mm = np.load(data_dir / f"{prefix}_pbnd.npy", mmap_mode="r")
        sbnd_mm = np.load(data_dir / f"{prefix}_sbnd.npy", mmap_mode="r")
        manner_mm = np.load(data_dir / f"{prefix}_manner.npy", mmap_mode="r")
        attr_mm = np.load(data_dir / f"{prefix}_attr.npy", mmap_mode="r")
        masks_mm = np.load(data_dir / f"{prefix}_masks.npy", mmap_mode="r")
        spans = np.load(data_dir / f"{prefix}_spans.npy")
        n_utts = min(len(spans), max_utts)
        step = max(1, len(spans) // max(1, n_utts))
        for u in list(range(0, len(spans), step))[:n_utts]:
            s0, s1 = int(spans[u, 0]), int(spans[u, 1])
            if s1 - s0 < 6:
                continue
            feats_l.append(np.asarray(feats_mm[s0:s1], dtype=np.float32))
            pbnd_l.append(np.asarray(pbnd_mm[s0:s1], dtype=np.float32))
            sbnd_l.append(np.asarray(sbnd_mm[s0:s1], dtype=np.float32))
            manner_l.append(np.asarray(manner_mm[s0:s1], dtype=np.int64))
            attr_l.append(np.asarray(attr_mm[s0:s1], dtype=np.float32))
            mk4 = np.asarray(masks_mm[s0:s1], dtype=np.float32)
            mk5 = np.pad(mk4, ((0, 0), (0, max(0, 5 - mk4.shape[1]))), constant_values=0.0)[:, :5]
            mask_l.append(mk5)
            burst_l.append(None)
        return feats_l, pbnd_l, sbnd_l, manner_l, attr_l, mask_l, burst_l

    # 3. Raw paired WAV + TextGrid corpus directory
    here = Path(__file__).resolve().parent
    if str(here) not in sys.path:
        sys.path.insert(0, str(here))
    from dataset.articulatory_map import build_seg_v2_targets, build_seg_v3_targets, derive_syllables_from_ipa_phones
    from finetune_dialect import _SIL_LABELS, discover_pairs, load_corpus_items
    from model.features_ref_v2 import extract_features_v2, prescan_global_energy_profile

    pairs = discover_pairs(data_dir)
    if not pairs:
        raise RuntimeError(f"No memmap shards or paired WAV+TextGrid files found under {data_dir}")
    items = load_corpus_items(pairs[:max_utts], phone_tier=None, syl_tier=None, alphabet="auto")
    for it in items:
        x16 = it["audio"]
        prof = prescan_global_energy_profile(x16, 16000)
        if model_version == TGNN_VER_V3:
            from model.features_ref_v3 import extract_features_v3  # type: ignore

            feat = extract_features_v3(x16, 16000, global_profile=prof)
        else:
            feat = extract_features_v2(x16, 16000, global_profile=prof)
        t_len = feat.shape[0]
        if t_len < 6:
            continue
        syls = it["syllables"]
        if syls:
            syl_segs = [(ts, te) for ts, te, lbl in syls if te > ts and lbl.strip().lower() not in _SIL_LABELS]
        elif it["has_phone_tier"] and it["phones"]:
            syl_segs = derive_syllables_from_ipa_phones(it["phones"], alphabet=it["alphabet"])
        else:
            syl_segs = []
        if model_version == TGNN_VER_V3:
            tgt = build_seg_v3_targets(
                num_frames=t_len,
                phone_segs=it["phones"] if it["has_phone_tier"] else [],
                syl_segs=syl_segs,
                pcm_16k=x16,
                alphabet=it["alphabet"],
                has_phone_sup=it["has_phone_tier"],
                has_syl_sup=bool(syl_segs),
                has_manner_sup=it["has_phone_tier"],
            )
            feats_l.append(feat.astype(np.float32))
            pbnd_l.append(tgt["pbnd"].astype(np.float32))
            sbnd_l.append(tgt["sbnd"].astype(np.float32))
            manner_l.append(tgt["manner"].astype(np.int64))
            attr_l.append(tgt["attr"].astype(np.float32))
            mk6 = tgt["masks"].astype(np.float32)  # [pbnd, burst, sbnd, manner, attr, kd]
            mk5 = np.stack([mk6[:, 0], mk6[:, 2], mk6[:, 3], mk6[:, 4], mk6[:, 1]], axis=1)
            mask_l.append(mk5)
            burst_l.append(tgt["burst"].astype(np.float32))
        else:
            tgt = build_seg_v2_targets(
                num_frames=t_len,
                phone_segs=it["phones"] if it["has_phone_tier"] else [],
                syl_segs=syl_segs,
                pcm_16k=x16,
                alphabet=it["alphabet"],
                sigma_p_sec=0.0055,
                sigma_s_sec=0.0085,
                has_phone_sup=it["has_phone_tier"],
                has_syl_sup=bool(syl_segs),
                has_manner_sup=it["has_phone_tier"],
            )
            feats_l.append(feat.astype(np.float32))
            pbnd_l.append(tgt["pbnd"].astype(np.float32))
            sbnd_l.append(tgt["sbnd"].astype(np.float32))
            manner_l.append(tgt["manner"].astype(np.int64))
            attr_l.append(tgt["attr"].astype(np.float32))
            mk4 = tgt["masks"].astype(np.float32)
            mask_l.append(np.pad(mk4, ((0, 0), (0, 1)), constant_values=0.0))
            burst_l.append(None)
    return feats_l, pbnd_l, sbnd_l, manner_l, attr_l, mask_l, burst_l


def calibrate_head_on_memmap(
    model: TgnnModel,
    data_dir: Path,
    prefix: str = "val",
    max_utts: int = 256,
    equalize_subframe_bias: bool = True,
    peak_threshold: float = 0.30,
) -> Tuple[TgnnModel, Dict[str, Any]]:
    """
    Phase 0 / Post-training True-Quantized head calibration on v2/v3 memmap shards or WAV+TextGrid dir.
    Fits `(T_c, Δb_c)` on true quantized logits and folds directly into `.tgnn` weights/biases.
    """
    feats_l, pbnd_list, sbnd_list, manner_list, attr_list, mask_list, burst_list = _load_calibration_slices(
        data_dir, prefix=prefix, model_version=model.version, max_utts=max_utts
    )
    if not feats_l:
        raise RuntimeError(f"No valid calibration utterances loaded from {data_dir} (prefix={prefix!r})")

    logits_list = [_forward_model_quantized(model, x) for x in feats_l]

    all_lg = np.concatenate(logits_list, axis=0)
    all_pb = np.concatenate(pbnd_list, axis=0)
    all_sb = np.concatenate(sbnd_list, axis=0)
    all_ma = np.concatenate(manner_list, axis=0)
    all_at = np.concatenate(attr_list, axis=0)
    all_mk = np.concatenate(mask_list, axis=0)  # [N, 5]: [pbnd, sbnd, manner, attr, burst]

    temps = np.ones((model.out_dim,), dtype=np.float32)
    bias_deltas = np.zeros((model.out_dim,), dtype=np.float32)
    report: Dict[str, Any] = {"version": model.version, "utts_evaluated": len(logits_list)}

    if model.version == TGNN_VER_V2:
        p0_ch, p1_ch, s_idx, m_lo, m_hi, a_lo, a_hi = 0, 1, 2, 3, 11, 11, 16
    else:
        # v3 29-dim layout: [0..2]=pbnd, [2..4]=pbnd_dt (frozen), [4]=conf, [5..7]=burst, [7]=sbnd, [8]=sbnd_dt (frozen), [9..17]=manner, [17..29]=attr
        p0_ch, p1_ch, s_idx, m_lo, m_hi, a_lo, a_hi = 0, 1, 7, 9, 17, 17, 29

    # 1. Phone 5ms subframes (0, 1) — NEVER touch channel 2 (v2 sbnd / v3 pbnd_dt0)!
    tp0, db0, pb0_b, pb0_a = fit_binary_affine_calibration(all_lg[:, p0_ch], all_pb[:, 0], all_mk[:, 0])
    tp1, db1, pb1_b, pb1_a = fit_binary_affine_calibration(all_lg[:, p1_ch], all_pb[:, 1], all_mk[:, 0])
    if equalize_subframe_bias:
        t_shared = 0.5 * (tp0 + tp1)
        temps[p0_ch] = t_shared
        temps[p1_ch] = t_shared
    else:
        temps[p0_ch] = tp0
        temps[p1_ch] = tp1
    bias_deltas[p0_ch] = db0
    bias_deltas[p1_ch] = db1
    report["phone_nll"] = {"before": round(0.5 * (pb0_b + pb1_b), 5), "after": round(0.5 * (pb0_a + pb1_a), 5)}

    # 1b. v3 Burst 5ms subframes (5, 6) if burst targets present (dt [2..4, 8] strictly frozen!)
    if model.version == TGNN_VER_V3 and all(b is not None for b in burst_list):
        all_bu = np.concatenate([b for b in burst_list if b is not None], axis=0)
        tb0, dbu0, bu0_b, bu0_a = fit_binary_affine_calibration(all_lg[:, 5], all_bu[:, 0], all_mk[:, 4])
        tb1, dbu1, bu1_b, bu1_a = fit_binary_affine_calibration(all_lg[:, 6], all_bu[:, 1], all_mk[:, 4])
        temps[5], bias_deltas[5] = 0.5 * (tb0 + tb1), dbu0
        temps[6], bias_deltas[6] = 0.5 * (tb0 + tb1), dbu1
        report["burst_nll"] = {"before": round(0.5 * (bu0_b + bu1_b), 5), "after": round(0.5 * (bu0_a + bu1_a), 5)}

    # 2. Syllable 10ms
    ts, dbs, sb_b, sb_a = fit_binary_affine_calibration(all_lg[:, s_idx], all_sb, all_mk[:, 1])
    temps[s_idx], bias_deltas[s_idx] = ts, dbs
    report["syl_nll"] = {"before": round(sb_b, 5), "after": round(sb_a, 5)}

    # 3. Manner 8-class softmax temperature
    tm, mn_b, mn_a = fit_softmax_temperature(all_lg[:, m_lo:m_hi], all_ma, all_mk[:, 2])
    temps[m_lo:m_hi] = tm
    report["manner_nll"] = {"before": round(mn_b, 5), "after": round(mn_a, 5), "temp": round(tm, 4)}

    # 4. Articulatory attributes
    n_attr = min(a_hi - a_lo, all_at.shape[1])
    attr_before, attr_after = [], []
    for k in range(n_attr):
        ta, dba, ab, aa = fit_binary_affine_calibration(all_lg[:, a_lo + k], all_at[:, k], all_mk[:, 3])
        temps[a_lo + k] = ta
        bias_deltas[a_lo + k] = dba
        attr_before.append(ab)
        attr_after.append(aa)
    report["attr_nll"] = {
        "before": round(float(np.mean(attr_before)), 5) if attr_before else 0.0,
        "after": round(float(np.mean(attr_after)), 5) if attr_after else 0.0,
    }

    # Evaluate event-level F1@20ms / R-value / OS% before vs after calibration on utterances
    def _eval_event(t_vec: np.ndarray, b_vec: np.ndarray) -> Dict[str, Any]:
        p_tp = p_fp = p_fn = 0
        s_tp = s_fp = s_fn = 0
        p_errs: List[float] = []
        s_errs: List[float] = []
        for lg, pb, sb, mk in zip(logits_list, pbnd_list, sbnd_list, mask_list):
            lg_c = lg / t_vec[None, :] + b_vec[None, :]
            if np.sum(mk[:, 0] > 0.5) >= 6:
                pr5 = _sigmoid_np(lg_c[:, p0_ch : p1_ch + 1]).reshape(-1)
                gt5 = pb.reshape(-1)
                pks_pr = _peak_pick_5ms(pr5, threshold=peak_threshold, min_dist=3) * 5.0 + 2.5
                pks_gt = _peak_pick_5ms(gt5, threshold=0.70, min_dist=2) * 5.0 + 2.5
                tp, fp, fn, er = _event_f1_rval(pks_pr, pks_gt, tol_ms=20.0)
                p_tp += tp; p_fp += fp; p_fn += fn; p_errs.extend(er)
            if np.sum(mk[:, 1] > 0.5) >= 6:
                pr10 = _sigmoid_np(lg_c[:, s_idx])
                pks_pr = _peak_pick_5ms(pr10, threshold=peak_threshold, min_dist=4) * 10.0 + 5.0
                pks_gt = _peak_pick_5ms(sb, threshold=0.70, min_dist=3) * 10.0 + 5.0
                tp, fp, fn, er = _event_f1_rval(pks_pr, pks_gt, tol_ms=20.0)
                s_tp += tp; s_fp += fp; s_fn += fn; s_errs.extend(er)
        return {
            "phone": compute_event_metrics(p_tp, p_fp, p_fn, p_errs),
            "syl": compute_event_metrics(s_tp, s_fp, s_fn, s_errs),
        }

    report["event_before"] = _eval_event(np.ones_like(temps), np.zeros_like(bias_deltas))
    report["event_after"] = _eval_event(temps, bias_deltas)
    report["temps"] = [round(float(x), 5) for x in temps]
    report["bias_deltas"] = [round(float(x), 5) for x in bias_deltas]

    calibrated = apply_head_calibration(model, temps=temps, bias_deltas=bias_deltas, equalize_subframe_bias=False)
    return calibrated, report


# ---------------------------------------------------------------------------
# Inspection Utility
# ---------------------------------------------------------------------------


def inspect_tgnn(model: TgnnModel, raw_bytes_len: int) -> Dict[str, Any]:
    layer_rows: List[Dict[str, Any]] = []
    for ld in model.layers:
        ten = model.dequantize_layer_tensors(ld)
        if ld.op_kind == OP_RMSNORM:
            g = ten["gamma"]
            layer_rows.append(
                {
                    "idx": ld.index,
                    "op": OP_NAMES.get(ld.op_kind, str(ld.op_kind)),
                    "quant": "NONE",
                    "shape": [ld.in_c],
                    "gamma_min": round(float(g.min()), 4),
                    "gamma_max": round(float(g.max()), 4),
                }
            )
            continue
        mats = [v for k, v in ten.items() if k.startswith("W")]
        w_cat = np.concatenate([m.ravel() for m in mats])
        crest = float(np.max(np.abs(w_cat)) / (np.std(w_cat) + 1e-12))
        q_str = {0: "INT8", 1: "FP16", 2: "NONE"}.get(ld.quant_kind, "?")
        row: Dict[str, Any] = {
            "idx": ld.index,
            "op": OP_NAMES.get(ld.op_kind, str(ld.op_kind)),
            "quant": q_str,
            "in_c": ld.in_c,
            "out_c": ld.out_c,
            "kernel": ld.kernel,
            "dilation": ld.dilation,
            "w_bytes": ld.weight_byte_count(),
            "crest": round(crest, 2),
            "head_emit": ld.is_head_emit,
        }
        if ld.is_head_emit:
            row["biases"] = [round(float(x), 5) for x in ten["b"]]
            if ld.quant_kind == QUANT_INT8_PER_CH:
                p0 = ld.param_offset
                row["scales"] = [round(float(x), 6) for x in model.scales[p0 : p0 + ld.out_c]]
        layer_rows.append(row)

    return {
        "version": model.version,
        "arch_id": model.arch_id,
        "model_tag": model.model_tag,
        "bytes": raw_bytes_len,
        "kib": round(raw_bytes_len / 1024.0, 2),
        "within_4_9mb_cap": raw_bytes_len <= TGNN_MAX_BYTES,
        "in_dim": model.in_dim,
        "out_dim": model.out_dim,
        "hidden_or_trunk_dim": model.hidden_or_trunk_dim,
        "num_layers": len(model.layers),
        "channel_count": int(model.scales.size),
        "weight_bytes": int(model.weights_blob.size),
        "layers": layer_rows,
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _parse_channel_edits(spec_list: Sequence[str], out_dim: int) -> Tuple[np.ndarray, np.ndarray]:
    """Parse `ch:temp:bias_delta` specs (or group aliases `phone`, `syl`, `manner`, `attr`)."""
    temps = np.ones((out_dim,), dtype=np.float32)
    biases = np.zeros((out_dim,), dtype=np.float32)
    groups_v2 = {"phone": range(0, 2), "syl": range(2, 3), "manner": range(3, 11), "attr": range(11, 16)}
    groups_v3 = {
        "phone": range(0, 2),
        "burst": range(5, 7),
        "syl": range(7, 8),
        "manner": range(9, 17),
        "attr": range(17, 29),
    }
    groups = groups_v2 if out_dim == 16 else groups_v3

    for item in spec_list:
        parts = item.split(":")
        if len(parts) != 3:
            raise ValueError(f"Expected ch:temp:bias_delta, got {item!r}")
        key, t_s, b_s = parts
        t_val, b_val = float(t_s), float(b_s)
        if key in groups:
            for c in groups[key]:
                temps[c] = t_val
                biases[c] = b_val
        else:
            c = int(key)
            if not (0 <= c < out_dim):
                raise ValueError(f"Channel index {c} out of range [0, {out_dim})")
            temps[c] = t_val
            biases[c] = b_val
    return temps, biases


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Direct Weight Editing, Fisher-TIES Merging & Head Calibration for .tgnn v2/v3")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_ins = sub.add_parser("inspect", help="Inspect .tgnn layer layout, head biases/scales & crest factors")
    p_ins.add_argument("input", type=str)
    p_ins.add_argument("--json", action="store_true")

    p_eh = sub.add_parser("edit-head", help="Zero-retrain surgical output head temperature & bias editing")
    p_eh.add_argument("--input", required=True)
    p_eh.add_argument("--output", required=True)
    p_eh.add_argument("--edit", action="append", default=[], help="Channel/group edit `ch:temp:bias_delta` (repeatable)")
    p_eh.add_argument("--equalize-subframe-bias", action="store_true", help="Equalize phone +2.5ms / +7.5ms bias skew")
    p_eh.add_argument("--tag", type=str, default=None)

    p_se = sub.add_parser("edit-se", help="Zero-retrain LocalSE residual block gain (`bi2`) editing")
    p_se.add_argument("--input", required=True)
    p_se.add_argument("--output", required=True)
    p_se.add_argument("--layers", type=int, nargs="*", default=None, help="Specific LocalSE layer indices (default: all)")
    p_se.add_argument("--bias-delta", type=float, required=True)
    p_se.add_argument("--tag", type=str, default=None)

    p_mg = sub.add_parser("merge", help="Weight-space Model Soups / Task Arithmetic / Fisher-TIES / DARE-TIES merger")
    p_mg.add_argument("--base", required=True)
    p_mg.add_argument("--models", nargs="+", required=True)
    p_mg.add_argument("--output", required=True)
    p_mg.add_argument("--weights", type=float, nargs="*", default=None)
    p_mg.add_argument("--method", choices=("soup", "task-arithmetic", "ties", "dare-ties"), default="ties")
    p_mg.add_argument("--trim-keep", type=float, default=0.45)
    p_mg.add_argument("--bigru-hh-keep", type=float, default=0.70)
    p_mg.add_argument("--bigru-hh-soup", action="store_true", help="Use pure Fisher/Model Soup on BiGRU W_hh")
    p_mg.add_argument("--dare-drop", type=float, default=0.30)
    p_mg.add_argument("--scale", type=float, default=1.0)
    p_mg.add_argument("--fisher", nargs="*", default=None, help="Optional per-model diagonal Fisher .npz files (matching --models order)")
    p_mg.add_argument("--apply-cle", action="store_true", help="Apply exact #13-compliant CLE before re-quantizing")
    p_mg.add_argument("--quant-mode", choices=("mse", "minmax"), default="mse")
    p_mg.add_argument("--tag", type=str, default=None)

    p_dp = sub.add_parser("delta-pack", help="Pack compact .tgdelta rank-r INT8 SVD + head/norm delta sidecar")
    p_dp.add_argument("--base", required=True)
    p_dp.add_argument("--target", required=True)
    p_dp.add_argument("--output", required=True)
    p_dp.add_argument("--rank", type=int, default=8)
    p_dp.add_argument("--min-rel-norm", type=float, default=1e-4)
    p_dp.add_argument("--deep-from", type=int, default=0)
    p_dp.add_argument("--tag", type=str, default="dialect-delta")

    p_da = sub.add_parser("delta-apply", help="Apply a .tgdelta sidecar onto a base .tgnn model")
    p_da.add_argument("--base", required=True)
    p_da.add_argument("--delta", required=True)
    p_da.add_argument("--output", required=True)
    p_da.add_argument("--alpha", type=float, default=1.0)
    p_da.add_argument("--quant-mode", choices=("mse", "minmax"), default="mse")
    p_da.add_argument("--tag", type=str, default=None)

    p_cal = sub.add_parser("calibrate-head", help="Fit True-INT8/FP16 per-channel (T_c, Δb_c) on val shards & fold into .tgnn")
    p_cal.add_argument("--input", required=True)
    p_cal.add_argument("--data-dir", required=True, help="Directory with `<prefix>_feats.npy`, `<prefix>_pbnd.npy`, etc.")
    p_cal.add_argument("--prefix", type=str, default="val")
    p_cal.add_argument("--output", required=True)
    p_cal.add_argument("--max-utts", type=int, default=256)
    p_cal.add_argument("--peak-threshold", type=float, default=0.30)
    p_cal.add_argument("--no-equalize-subframe", action="store_true")
    p_cal.add_argument("--tag", type=str, default=None)

    return ap


def main(argv: Optional[Sequence[str]] = None) -> None:
    # Convenience alias: allow `--calibrate-head` flag style alongside subcommand `calibrate-head`
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if raw_argv and raw_argv[0] == "--calibrate-head":
        raw_argv[0] = "calibrate-head"
    args = build_arg_parser().parse_args(raw_argv)

    if args.cmd == "inspect":
        p = Path(args.input)
        raw = p.read_bytes()
        m = load_tgnn(raw)
        info = inspect_tgnn(m, len(raw))
        if args.json:
            print(json.dumps(info, indent=2))
        else:
            print(
                f"[inspect] {p.name}: v{info['version']} arch={info['arch_id']} tag={info['model_tag']!r} "
                f"| {info['bytes']:,} B ({info['kib']:.2f} KiB, cap_ok={info['within_4_9mb_cap']}) "
                f"| in={info['in_dim']} out={info['out_dim']} trunk={info['hidden_or_trunk_dim']} layers={info['num_layers']}"
            )
            for r in info["layers"]:
                if r.get("head_emit"):
                    print(f"  HEAD L{r['idx']:02d} {r['op']} ({r['quant']}): biases={r['biases']}")

    elif args.cmd == "edit-head":
        m = load_tgnn(args.input)
        temps, bias_deltas = _parse_channel_edits(args.edit, m.out_dim)
        edited = apply_head_calibration(
            m, temps=temps, bias_deltas=bias_deltas, equalize_subframe_bias=args.equalize_subframe_bias
        )
        out_bytes = edited.to_bytes(model_tag=args.tag)
        load_tgnn(out_bytes)  # round-trip CRC32 verification
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_bytes(out_bytes)
        print(f"[edit-head] Wrote {args.output} ({len(out_bytes):,} B, CRC32 verified)")

    elif args.cmd == "edit-se":
        m = load_tgnn(args.input)
        edited = apply_local_se_gain_edit(m, layer_indices=args.layers, bias_delta=args.bias_delta)
        out_bytes = edited.to_bytes(model_tag=args.tag)
        load_tgnn(out_bytes)
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_bytes(out_bytes)
        print(f"[edit-se] Wrote {args.output} ({len(out_bytes):,} B, delta={args.bias_delta:+.4f})")

    elif args.cmd == "merge":
        base = load_tgnn(args.base)
        specs = [load_tgnn(p) for p in args.models]
        fisher_dicts = None
        if args.fisher:
            if len(args.fisher) != len(specs):
                raise ValueError(f"--fisher count ({len(args.fisher)}) must match --models count ({len(specs)})")
            fisher_dicts = []
            for fp in args.fisher:
                if fp.lower() in ("none", "-"):
                    fisher_dicts.append(None)
                else:
                    npz = np.load(fp)
                    fisher_dicts.append({k: np.asarray(npz[k], dtype=np.float32) for k in npz.files})
        merged = merge_tgnn_models(
            base,
            specs,
            weights=args.weights,
            method=args.method,
            trim_keep=args.trim_keep,
            bigru_hh_keep=args.bigru_hh_keep,
            bigru_hh_soup=args.bigru_hh_soup,
            dare_drop=args.dare_drop,
            scale=args.scale,
            fisher_dicts=fisher_dicts,
            apply_cle=args.apply_cle,
            quant_mode=args.quant_mode,
        )
        out_bytes = merged.to_bytes(model_tag=args.tag or f"{base.model_tag[:20]}-mrg")
        load_tgnn(out_bytes)
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_bytes(out_bytes)
        print(f"[merge] Method={args.method} ({len(specs)} models) -> {args.output} ({len(out_bytes):,} B)")

    elif args.cmd == "delta-pack":
        base = load_tgnn(args.base)
        target = load_tgnn(args.target)
        delta_b = pack_tgdelta_bytes(
            base,
            target,
            rank=args.rank,
            min_rel_norm=args.min_rel_norm,
            only_deep_from_layer=args.deep_from,
            tag=args.tag,
        )
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_bytes(delta_b)
        print(f"[delta-pack] Wrote {args.output} ({len(delta_b):,} B = {len(delta_b)/1024:.2f} KiB, rank={args.rank})")

    elif args.cmd == "delta-apply":
        base = load_tgnn(args.base)
        delta_b = Path(args.delta).read_bytes()
        applied, info = apply_tgdelta_bytes(base, delta_b, alpha=args.alpha, quant_mode=args.quant_mode)
        out_bytes = applied.to_bytes(model_tag=args.tag or info["tag"])
        load_tgnn(out_bytes)
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_bytes(out_bytes)
        print(f"[delta-apply] Applied {info} -> {args.output} ({len(out_bytes):,} B)")

    elif args.cmd == "calibrate-head":
        m = load_tgnn(args.input)
        cal, report = calibrate_head_on_memmap(
            m,
            data_dir=Path(args.data_dir),
            prefix=args.prefix,
            max_utts=args.max_utts,
            equalize_subframe_bias=not args.no_equalize_subframe,
            peak_threshold=args.peak_threshold,
        )
        out_bytes = cal.to_bytes(model_tag=args.tag or f"{m.model_tag[:22]}-cal")
        load_tgnn(out_bytes)
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_bytes(out_bytes)
        print(json.dumps(report, indent=2))
        print(f"[calibrate-head] Wrote {args.output} ({len(out_bytes):,} B)")


if __name__ == "__main__":
    main()
