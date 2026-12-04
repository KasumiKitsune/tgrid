"""
Targeted INT8 QAT Wordlist & Dialect Fine-Tuning for `TGrid-VAD 1.0` (`VadNetV2`, `.tgnn v2` `arch=2`):
Adapts the built-in `crates/tg-core/src/nn/weights/tgrid-vad-1.0.tgnn` (or a `.pt` checkpoint)
using isolated monosyllabic / short-word elicitation lists (100-400 ms CV plosive & fricative
syllables separated by 0.35-1.35 s pauses), multilingual & Chinese dialect speech (Cantonese MDCC,
Taiwanese Minnan, KeSpeech, Vietnamese VIVOS, TIMIT, THCHS-30), high-dynamic-range loud-beside-weak
alternations, low-SNR fieldwork speech, and pure non-speech hard negatives.

Supports:
  - Direct loading from `.tgnn v2` (`tgrid-vad-1.0.tgnn`) or `.pt` (`weights_only=True` + old temperature undo)
  - Offline `--data-dir` (from `prepare_vad_v2_data.py`), fast offline `--smoke-test`, or online HF streaming
  - Monotonic true-INT8 validation selection & temperature scaling fitted on true INT8 validation logits
"""
from __future__ import annotations

import argparse
import copy
import json
import struct
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dataset.ipa_manner_map import (
    MANNER_BURST_ASP,
    MANNER_FRIC_VL,
    MANNER_SIL,
    MANNER_STOP_CL,
    map_phone_to_manner,
)
from export_vad_v2_tgnn import (
    generate_vad_v2_parity_golden,
    load_vad_v2_tgnn_bytes,
    pack_vad_v2_tgnn_bytes,
)
from model.features_ref_v2 import (
    FEATURE_DIM_V2,
    GlobalEnergyProfile,
    extract_features_v2_from_clean_16k,
    prescan_global_energy_profile,
)
from model.vad_net_v2 import (
    OP_BIGRU,
    OP_CONV_1D,
    OP_DEPTHWISE_1D,
    OP_LOCAL_SE,
    OP_POINTWISE_1D,
    VadNetV2,
    forward_vad_v2_quantized_numpy,
    quantize_folded_vad_v2,
)
from train_vad_v2 import (
    SR,
    WIN_FRAMES,
    WIN_SAMPLES,
    PackedSpeechPool,
    PackedWavePool,
    _apply_eq_tilt,
    _fold_vad_model_copy,
    _gen_pink_noise,
    _gen_procedural_negative,
    _rms,
    _scale_to_dbfs,
    _to_weights_only_safe,
    compute_vad_v2_loss,
    fit_temperature_scaling,
    gpu_feature_augment,
)


def _fallback_load_vad_v2_tgnn_into_model(
    path_or_bytes: Path | str | bytes,
    dropout: float = 0.05,
) -> Tuple[VadNetV2, str]:
    """
    Compact fallback dequantizing loader for `VadNetV2` `.tgnn v2` (`arch_id=2`)
    reusing `load_vad_v2_tgnn_bytes` when `export_vad_v2_tgnn.load_vad_v2_tgnn_into_model`
    is not yet merged in the working tree.
    """
    raw = (
        bytes(path_or_bytes)
        if isinstance(path_or_bytes, (bytes, bytearray))
        else Path(path_or_bytes).read_bytes()
    )
    magic, ver, arch, _sr, _hop, in_d, _out_d, hid, _nl, _res, _wb, _cc, _crc, tag_raw = struct.unpack(
        "<4sHHIHHHHHHIII28s", raw[:64]
    )
    if magic != b"TGNN" or ver != 2 or arch != 2:
        raise ValueError(f"Expected VadNetV2 .tgnn (ver=2, arch=2), got magic={magic!r}, ver={ver}, arch={arch}")
    model_tag = tag_raw.split(b"\x00", 1)[0].decode("utf-8", errors="replace")

    f_specs, scales, biases, weights_i8 = load_vad_v2_tgnn_bytes(raw)
    n_blocks = (len(f_specs) - 5) // 4
    exp_dim = f_specs[2].c_out if len(f_specs) > 2 else 96
    se_mid = f_specs[4].c_out if len(f_specs) > 4 else 16
    se_pool = f_specs[4].kernel if len(f_specs) > 4 else 51
    gru_hidden = f_specs[1 + 4 * n_blocks].c_out if len(f_specs) > (1 + 4 * n_blocks) else 64
    dilations = tuple(int(f_specs[1 + 4 * b].dilation) for b in range(n_blocks))

    model = VadNetV2(
        in_dim=in_d,
        hidden_dim=hid,
        exp_dim=exp_dim,
        se_mid=se_mid,
        se_pool=se_pool,
        gru_hidden=gru_hidden,
        dilations=dilations,
        dropout=dropout,
    )
    model = _fold_vad_model_copy(model)
    m_specs = model.all_layer_specs()
    if len(m_specs) != len(f_specs):
        raise ValueError(f"VadNetV2 layer count mismatch: {len(m_specs)} vs {len(f_specs)}")

    p_idx = 0
    w_off = 0
    with torch.no_grad():
        for sp in m_specs:
            ci, co, k = sp.c_in, sp.c_out, sp.kernel
            mod = sp.module
            if sp.op_kind == OP_POINTWISE_1D:
                sc = scales[p_idx : p_idx + co]
                bi = biases[p_idx : p_idx + co]
                p_idx += co
                q = weights_i8[w_off : w_off + co * ci].reshape(co, ci).astype(np.float32)
                w_off += co * ci
                mod.conv.weight.data.copy_(torch.from_numpy((q * sc[:, None]).reshape(co, ci, 1)))
                mod.conv.bias.data.copy_(torch.from_numpy(bi))
            elif sp.op_kind == OP_DEPTHWISE_1D:
                sc = scales[p_idx : p_idx + co]
                bi = biases[p_idx : p_idx + co]
                p_idx += co
                q_kc = weights_i8[w_off : w_off + k * co].reshape(k, co)
                w_off += k * co
                q_ck = q_kc.T.astype(np.float32)
                mod.conv.weight.data.copy_(torch.from_numpy((q_ck * sc[:, None]).reshape(co, 1, k)))
                mod.conv.bias.data.copy_(torch.from_numpy(bi))
            elif sp.op_kind == OP_CONV_1D:
                sc = scales[p_idx : p_idx + co]
                bi = biases[p_idx : p_idx + co]
                p_idx += co
                q_okc = weights_i8[w_off : w_off + co * k * ci].reshape(co, k, ci).astype(np.float32)
                w_off += co * k * ci
                w_ock = np.ascontiguousarray(np.transpose(q_okc * sc[:, None, None], (0, 2, 1)))
                mod.conv.weight.data.copy_(torch.from_numpy(w_ock))
                mod.conv.bias.data.copy_(torch.from_numpy(bi))
            elif sp.op_kind == OP_LOCAL_SE:
                sc1 = scales[p_idx : p_idx + co]
                bi1 = biases[p_idx : p_idx + co]
                sc2 = scales[p_idx + co : p_idx + co + ci]
                bi2 = biases[p_idx + co : p_idx + co + ci]
                p_idx += co + ci
                n1, n2 = co * ci, ci * co
                q1 = weights_i8[w_off : w_off + n1].reshape(co, ci).astype(np.float32)
                q2 = weights_i8[w_off + n1 : w_off + n1 + n2].reshape(ci, co).astype(np.float32)
                w_off += n1 + n2
                mod.fc1.weight.data.copy_(torch.from_numpy((q1 * sc1[:, None]).reshape(co, ci, 1)))
                mod.fc1.bias.data.copy_(torch.from_numpy(bi1))
                mod.fc2.weight.data.copy_(torch.from_numpy((q2 * sc2[:, None]).reshape(ci, co, 1)))
                mod.fc2.bias.data.copy_(torch.from_numpy(bi2))
            elif sp.op_kind == OP_BIGRU:
                g = mod.gru
                g3 = 3 * co
                for w_p, b_p, cols in [
                    (g.weight_ih_l0, g.bias_ih_l0, ci),
                    (g.weight_hh_l0, g.bias_hh_l0, co),
                    (g.weight_ih_l0_reverse, g.bias_ih_l0_reverse, ci),
                    (g.weight_hh_l0_reverse, g.bias_hh_l0_reverse, co),
                ]:
                    sc = scales[p_idx : p_idx + g3]
                    bi = biases[p_idx : p_idx + g3]
                    p_idx += g3
                    nw = g3 * cols
                    q = weights_i8[w_off : w_off + nw].reshape(g3, cols).astype(np.float32)
                    w_off += nw
                    w_p.data.copy_(torch.from_numpy(q * sc[:, None]))
                    b_p.data.copy_(torch.from_numpy(bi.copy()))
            else:
                raise ValueError(f"Unknown VadNetV2 op_kind={sp.op_kind}")
    return model, model_tag


def load_base_vad_v2_model(base_path: Path, dropout: float = 0.05) -> Tuple[VadNetV2, str]:
    """
    Load `VadNetV2` from either `.tgnn v2` (`arch_id=2`, e.g. `tgrid-vad-1.0.tgnn`)
    or `.pt` checkpoint (`weights_only=True` safe loading + undoing previous `temperatures`).
    """
    raw_head = base_path.read_bytes()[:16]
    if len(raw_head) >= 8 and raw_head[:4] == b"TGNN":
        try:
            from export_vad_v2_tgnn import load_vad_v2_tgnn_into_model  # type: ignore

            model, meta = load_vad_v2_tgnn_into_model(base_path, dropout=dropout)
            tag = meta if isinstance(meta, str) else str(meta.get("model_tag", "tgrid-vad-2.0"))
            return model, tag
        except ImportError:
            return _fallback_load_vad_v2_tgnn_into_model(base_path, dropout=dropout)

    try:
        ckpt = torch.load(base_path, map_location="cpu", weights_only=True)
    except Exception:
        ckpt = torch.load(base_path, map_location="cpu", weights_only=False)

    state = ckpt["state_dict"] if isinstance(ckpt, dict) and "state_dict" in ckpt else ckpt
    has_bn = any(".bn.running_mean" in k for k in state.keys())
    model = VadNetV2(dropout=dropout)
    if not has_bn:
        model = _fold_vad_model_copy(model)
    model.load_state_dict(state, strict=True)
    if has_bn:
        model = _fold_vad_model_copy(model)

    if isinstance(ckpt, dict) and "temperatures" in ckpt:
        old_t = ckpt["temperatures"]
        if isinstance(old_t, (list, tuple)) and len(old_t) == 3:
            t0, t1, t2 = float(old_t[0]), float(old_t[1]), float(old_t[2])
            if t0 > 1e-4 and t1 > 1e-4 and t2 > 1e-4 and any(abs(t - 1.0) > 1e-4 for t in (t0, t1, t2)):
                # apply_temperature_calibration divides by T; passing 1/old_t multiplies back old_t!
                model.apply_temperature_calibration((1.0 / t0, 1.0 / t1, 1.0 / t2))
                print(f"[ft] Restored pre-calibration logit scale from old temperatures={old_t}", flush=True)

    return model, base_path.stem


def extract_word_and_syllable_tokens(items: List[dict]) -> List[Tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """
    Extract isolated short speech tokens (100-420 ms) from gold-aligned utterances
    (TIMIT / THCHS-30), preserving 3-channel supervision `[vad, obstruent, stop_cl]`.
    """
    tokens: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    for it in items:
        audio = it["audio"]
        alpha = it.get("alphabet", "auto")
        phones = it.get("phones") or []
        if not phones:
            continue
        t_len = max(1, (audio.size + 80) // 160)

        manner = np.zeros((t_len,), dtype=np.int32)
        for x0, x1, lbl in phones:
            f0 = max(0, int(round(x0 * 100.0)))
            f1 = min(t_len, int(round(x1 * 100.0)))
            if f1 > f0:
                manner[f0:f1] = map_phone_to_manner(lbl, alphabet=alpha)

        y_full = np.zeros((t_len, 3), dtype=np.float32)
        y_full[:, 0] = (manner != MANNER_SIL).astype(np.float32)
        y_full[:, 1] = ((manner == MANNER_FRIC_VL) | (manner == MANNER_BURST_ASP)).astype(np.float32)
        y_full[:, 2] = (manner == MANNER_STOP_CL).astype(np.float32)

        spans: List[Tuple[float, float]] = []
        syls = it.get("syllables") or []
        if syls:
            for x0, x1, lbl in syls:
                dur = x1 - x0
                if lbl.strip() and 0.09 <= dur <= 0.42:
                    spans.append((x0, x1))
        else:
            non_sil = [
                (x0, x1, map_phone_to_manner(lbl, alphabet=alpha))
                for x0, x1, lbl in phones
                if map_phone_to_manner(lbl, alphabet=alpha) != MANNER_SIL
            ]
            for i in range(0, len(non_sil) - 1, 2):
                x0 = non_sil[i][0]
                x1 = non_sil[min(len(non_sil) - 1, i + 1)][1]
                dur = x1 - x0
                if 0.09 <= dur <= 0.40:
                    spans.append((x0, x1))

        for x0, x1 in spans[:4]:
            s0 = max(0, int(round(x0 * SR)))
            s1 = min(audio.size, int(round(x1 * SR)))
            f0 = max(0, int(round(x0 * 100.0)))
            f1 = min(t_len, int(round(x1 * 100.0)))
            if s1 - s0 < 1440 or f1 - f0 < 9:
                continue
            seg = audio[s0:s1].copy()
            if _rms(seg) < 1e-3:
                continue
            fade = min(128, seg.size // 4)
            ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fade)))
            seg[:fade] *= ramp
            seg[-fade:] *= ramp[::-1]
            yt = y_full[f0:f1].copy()
            yt[:, 0] = 1.0
            mt = np.ones_like(yt)
            mt[:2, 0] = 0.0
            mt[-2:, 0] = 0.0
            tokens.append((seg.astype(np.float32), yt, mt))
    return tokens


def extract_short_tokens_from_utt_tuples(
    utts: List[Tuple[np.ndarray, np.ndarray, np.ndarray]],
    seed: int = 2026,
    max_per_utt: int = 2,
) -> List[Tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """
    Extract short speech tokens (100-380 ms) from `utts` (including Cantonese/Minnan/KeSpeech/VIVOS
    dialect utterances whose `mask[:, 1:3]` may be `0.0`), preserving their exact channel masks.
    """
    rng = np.random.default_rng(seed)
    tokens: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    for ua, uy, um in utts:
        active = np.nonzero(uy[:, 0] > 0.5)[0]
        if active.size < 12:
            continue
        for _ in range(max_per_utt):
            center = int(active[int(rng.integers(0, active.size))])
            dur_f = int(rng.integers(10, 38))
            f0 = max(0, center - dur_f // 2)
            f1 = min(uy.shape[0], f0 + dur_f)
            s0 = f0 * 160
            s1 = min(ua.size, f1 * 160)
            if s1 - s0 < 1440 or f1 - f0 < 9:
                continue
            if float(np.mean(uy[f0:f1, 0])) < 0.70:
                continue
            seg = ua[s0:s1].copy()
            if _rms(seg) < 1e-3:
                continue
            fade = min(128, seg.size // 4)
            ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fade)))
            seg[:fade] *= ramp
            seg[-fade:] *= ramp[::-1]
            yt = uy[f0:f1].copy()
            mt = um[f0:f1].copy()
            mt[:2, 0] = 0.0
            mt[-2:, 0] = 0.0
            tokens.append((seg.astype(np.float32), yt, mt))
    return tokens


def build_utt_tuple(it: dict) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    audio = it["audio"]
    alpha = it.get("alphabet", "auto")
    t_len = max(1, (audio.size + 80) // 160)
    manner = np.zeros((t_len,), dtype=np.int32)
    for x0, x1, lbl in it["phones"]:
        f0 = max(0, int(round(x0 * 100.0)))
        f1 = min(t_len, int(round(x1 * 100.0)))
        if f1 > f0:
            manner[f0:f1] = map_phone_to_manner(lbl, alphabet=alpha)
    y = np.zeros((t_len, 3), dtype=np.float32)
    m = np.ones((t_len, 3), dtype=np.float32)
    y[:, 1] = ((manner == MANNER_FRIC_VL) | (manner == MANNER_BURST_ASP)).astype(np.float32)
    y[:, 2] = (manner == MANNER_STOP_CL).astype(np.float32)
    y[:, 0] = (manner != MANNER_SIL).astype(np.float32)
    edges = np.nonzero(y[1:, 0] != y[:-1, 0])[0]
    for e in edges:
        m[max(0, int(e) - 1) : min(t_len, int(e) + 3), 0] = 0.0
    return audio.astype(np.float32), y, m


def _pick_bg(rng: np.random.Generator, pool: List[np.ndarray], length: int) -> np.ndarray:
    if not pool:
        return _gen_pink_noise(rng, length)
    w = pool[int(rng.integers(0, len(pool)))]
    if w.size >= length:
        st = int(rng.integers(0, w.size - length + 1))
        return w[st : st + length].copy()
    reps = (length // max(1, w.size)) + 2
    tiled = np.tile(w, reps)
    st = int(rng.integers(0, tiled.size - length + 1))
    return tiled[st : st + length].copy()


def synth_ft_window(
    rng: np.random.Generator,
    cat: str,
    utts: List[Tuple[np.ndarray, np.ndarray, np.ndarray]],
    tokens: List[Tuple[np.ndarray, np.ndarray, np.ndarray]],
    music: List[np.ndarray],
    noise: List[np.ndarray],
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    canvas = np.zeros((WIN_SAMPLES,), dtype=np.float32)
    y_win = np.zeros((WIN_FRAMES, 3), dtype=np.float32)
    m_win = np.ones((WIN_FRAMES, 3), dtype=np.float32)
    is_neg = 0

    def _place(ua, uy, um, start_f, target_db):
        act_f = np.nonzero(uy[:, 0] > 0.5)[0]
        if act_f.size > 0:
            r = _rms(ua[int(act_f[0]) * 160 : min(ua.size, int(act_f[-1] + 1) * 160)])
        else:
            r = _rms(ua)
        if r > 1e-6:
            ua = (ua * ((10.0 ** (target_db / 20.0)) / r)).astype(np.float32)
        s0 = start_f * 160
        use_s = min(ua.size, WIN_SAMPLES - s0)
        if use_s <= 320:
            return start_f
        use_f = min(uy.shape[0], WIN_FRAMES - start_f, (use_s + 80) // 160)
        canvas[s0 : s0 + use_s] += ua[:use_s]
        y_win[start_f : start_f + use_f] = np.maximum(y_win[start_f : start_f + use_f], uy[:use_f])
        m_win[start_f : start_f + use_f] = um[:use_f]
        return start_f + use_f

    if cat == "wordlist":
        floor_db = float(rng.uniform(-78.0, -52.0)) if rng.random() < 0.7 else float(rng.uniform(-52.0, -34.0))
        if rng.random() < 0.65:
            canvas += _scale_to_dbfs(_gen_pink_noise(rng, WIN_SAMPLES), floor_db)
        elif rng.random() < 0.5:
            canvas += _scale_to_dbfs(_pick_bg(rng, noise, WIN_SAMPLES), floor_db)

        cursor_f = int(rng.integers(20, 120))
        n_tok = int(rng.integers(4, 12))
        base_db = float(rng.uniform(-34.0, -10.0))
        tok_source = tokens if tokens else utts
        for _ in range(n_tok):
            if cursor_f >= WIN_FRAMES - 35:
                break
            ta, ty, tm = tok_source[int(rng.integers(0, len(tok_source)))]
            if rng.random() < 0.3:
                ta = _apply_eq_tilt(rng, ta)
            t_db = float(np.clip(base_db + rng.uniform(-8.0, 6.0), max(floor_db + 12.0, -44.0), -6.0))
            cursor_f = _place(ta, ty, tm, cursor_f, t_db)
            cursor_f += int(rng.integers(35, 130))

        if rng.random() < 0.35 and cursor_f < WIN_FRAMES - 180:
            ua, uy, um = utts[int(rng.integers(0, len(utts)))]
            _place(ua, uy, um, cursor_f + 40, float(rng.uniform(-24.0, -10.0)))

    elif cat == "high_dyn":
        floor_db = float(rng.uniform(-66.0, -48.0))
        canvas += _scale_to_dbfs(
            _pick_bg(rng, noise, WIN_SAMPLES) if rng.random() < 0.5 else _gen_pink_noise(rng, WIN_SAMPLES), floor_db
        )
        cursor_f = int(rng.integers(20, 140))
        n_segs = int(rng.integers(3, 7))
        loud_slot = int(rng.integers(0, n_segs))
        tok_source = tokens if tokens else utts
        for k in range(n_segs):
            if cursor_f >= WIN_FRAMES - 40:
                break
            if k == loud_slot:
                ua, uy, um = utts[int(rng.integers(0, len(utts)))]
                ua, uy, um = ua[: 240 * 160], uy[:240], um[:240]
                t_db = float(rng.uniform(-13.0, -5.0))
            else:
                if rng.random() < 0.45:
                    ua, uy, um = tok_source[int(rng.integers(0, len(tok_source)))]
                else:
                    ua, uy, um = utts[int(rng.integers(0, len(utts)))]
                    ua, uy, um = ua[: 220 * 160], uy[:220], um[:220]
                t_db = float(np.clip(floor_db + rng.uniform(11.0, 27.0), -46.0, -24.0))
            cursor_f = _place(ua, uy, um, cursor_f, t_db)
            cursor_f += int(rng.integers(30, 140))

    elif cat == "pure_neg":
        is_neg = 1
        r = float(rng.random())
        if r < 0.32:
            if music and rng.random() < 0.72:
                canvas = _scale_to_dbfs(_pick_bg(rng, music, WIN_SAMPLES), float(rng.uniform(-36.0, -8.0)))
            else:
                canvas = _gen_procedural_negative(rng, "synth_music")
        elif r < 0.56:
            canvas = _scale_to_dbfs(_pick_bg(rng, noise, WIN_SAMPLES), float(rng.uniform(-46.0, -10.0)))
        elif r < 0.78:
            canvas = _gen_procedural_negative(rng, "keyboard" if rng.random() < 0.55 else "paper_breath")
        elif r < 0.90:
            canvas = _gen_procedural_negative(rng, "hum_steady")
        else:
            canvas = _gen_procedural_negative(rng, "silence")

    else:
        base_db = float(rng.uniform(-26.0, -10.0))
        cursor_f = int(rng.integers(10, 160))
        for _ in range(int(rng.integers(2, 5))):
            if cursor_f >= WIN_FRAMES - 40:
                break
            ua, uy, um = utts[int(rng.integers(0, len(utts)))]
            cursor_f = _place(ua, uy, um, cursor_f, base_db + float(rng.uniform(-4.0, 4.0)))
            cursor_f += int(rng.integers(50, 260))
        if rng.random() < 0.85:
            snr = float(rng.uniform(0.0, 8.0)) if rng.random() < 0.55 else float(rng.uniform(8.0, 28.0))
            bg = _pick_bg(rng, noise, WIN_SAMPLES) if rng.random() < 0.5 else _gen_procedural_negative(rng, "hum_steady")
            canvas = canvas + _scale_to_dbfs(bg, base_db - snr)

    canvas = np.clip(canvas, -0.99, 0.99).astype(np.float32)
    prof = None
    if rng.random() < 0.45:
        bp = prescan_global_energy_profile(canvas, SR)
        if is_neg == 1:
            fp = float(np.clip(max(bp.peak_ref_db, rng.uniform(-22.0, -6.0)), -55.0, 0.0))
        else:
            fp = float(np.clip(bp.peak_ref_db + rng.uniform(-6.0, 10.0), -55.0, 0.0))
        prof = GlobalEnergyProfile(bp.noise_floor_db, fp, max(0.0, fp - bp.noise_floor_db))

    feats = extract_features_v2_from_clean_16k(canvas, global_profile=prof)
    if feats.shape[0] > WIN_FRAMES:
        feats = feats[:WIN_FRAMES]
    elif feats.shape[0] < WIN_FRAMES:
        feats = np.pad(feats, ((0, WIN_FRAMES - feats.shape[0]), (0, 0)), mode="edge")
    return feats.astype(np.float32), y_win, m_win, is_neg


class MemTensorDataset(Dataset):
    def __init__(self, feats: np.ndarray, y: np.ndarray, m: np.ndarray, neg: np.ndarray):
        self.feats = feats
        self.y = y
        self.m = m
        self.neg = neg

    def __len__(self):
        return self.feats.shape[0]

    def __getitem__(self, idx: int):
        return (
            torch.from_numpy(self.feats[idx].astype(np.float32)),
            torch.from_numpy(self.y[idx].astype(np.float32)),
            torch.from_numpy(self.m[idx].astype(np.float32)),
            torch.tensor(float(self.neg[idx]), dtype=torch.float32),
        )


def _generate_smoke_pools(seed: int = 2026):
    """Synthesize offline mini speech/token/music/noise pools for zero-network `--smoke-test`."""
    rng = np.random.default_rng(seed)
    tr_utts: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    va_utts: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    tr_tokens: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    va_tokens: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []

    def _make_cv_token(f0_hz: float, dur_ms: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        n_f = max(10, dur_ms // 10)
        n_s = n_f * 160
        pcm = (rng.standard_normal(n_s) * 0.0005).astype(np.float64)
        c_s = min(int(0.045 * SR), n_s // 3)
        w = rng.standard_normal(c_s)
        pcm[:c_s] += (w - 0.90 * np.roll(w, 1)) * 0.14
        tv = np.arange(n_s - c_s) / SR
        pcm[c_s:] += (
            0.28 * np.sin(2 * np.pi * f0_hz * tv)
            + 0.14 * np.sin(2 * np.pi * 2 * f0_hz * tv)
            + 0.08 * np.sin(2 * np.pi * 3 * f0_hz * tv)
        )
        fade = min(128, n_s // 4)
        ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fade)))
        pcm[:fade] *= ramp
        pcm[-fade:] *= ramp[::-1]
        y = np.zeros((n_f, 3), dtype=np.float32)
        y[:, 0] = 1.0
        y[: max(1, c_s // 160), 1] = 1.0
        m = np.ones((n_f, 3), dtype=np.float32)
        m[:2, 0] = 0.0
        m[-2:, 0] = 0.0
        return pcm.astype(np.float32), y, m

    for i in range(12):
        tok = _make_cv_token(140.0 + 15.0 * (i % 6), int(rng.integers(140, 320)))
        (tr_tokens if i < 8 else va_tokens).append(tok)

        # Build 1.6s multi-syllable phrase utterance (with dialect-style mask on half)
        n_uf = 160
        u_pcm = (rng.standard_normal(n_uf * 160) * 0.0004).astype(np.float32)
        u_y = np.zeros((n_uf, 3), dtype=np.float32)
        u_m = np.ones((n_uf, 3), dtype=np.float32)
        if i % 2 == 1:
            u_m[:, 1:3] = 0.0  # Simulate unaligned dialect speech item
        cur = 12
        for _ in range(3):
            ta, ty, _ = _make_cv_token(155.0 + 20.0 * (i % 5), 240)
            tf = ty.shape[0]
            if cur + tf + 10 >= n_uf:
                break
            u_pcm[cur * 160 : (cur + tf) * 160] += ta
            u_y[cur : cur + tf] = ty
            cur += tf + int(rng.integers(8, 20))
        (tr_utts if i < 8 else va_utts).append((u_pcm, u_y, u_m))

    noise_pool = [_gen_pink_noise(rng, SR * 4) for _ in range(6)]
    music_pool = [_gen_procedural_negative(rng, "synth_music", SR * 6) for _ in range(4)]
    return tr_utts, va_utts, tr_tokens, va_tokens, music_pool, noise_pool


def _load_pools_from_data_dir(data_dir: Path, seed: int = 2026):
    """Load speech (including dialect corpora!), short tokens, music, and noise from `prepare_vad_v2_data.py` shards."""
    sp_tr = PackedSpeechPool(data_dir, "speech_train")
    sp_va = PackedSpeechPool(data_dir, "speech_val")
    mu_tr = PackedWavePool(data_dir, "music_train")
    mu_va = PackedWavePool(data_dir, "music_val")
    no_tr = PackedWavePool(data_dir, "noise_train")
    no_va = PackedWavePool(data_dir, "noise_val")

    tr_utts = [sp_tr.get(i) for i in range(sp_tr.n)]
    va_utts = [sp_va.get(i) for i in range(sp_va.n)]
    tr_tokens = extract_short_tokens_from_utt_tuples(tr_utts, seed=seed, max_per_utt=2)
    va_tokens = extract_short_tokens_from_utt_tuples(va_utts, seed=seed + 1, max_per_utt=2)

    rng = np.random.default_rng(seed)
    music_tr = [mu_tr.get_random(rng, SR * 8) for _ in range(min(max(4, mu_tr.n), 200))]
    music_va = [mu_va.get_random(rng, SR * 8) for _ in range(min(max(2, mu_va.n), 60))]
    noise_tr = [no_tr.get_random(rng, SR * 5) for _ in range(min(max(4, no_tr.n), 300))]
    noise_va = [no_va.get_random(rng, SR * 5) for _ in range(min(max(2, no_va.n), 80))]
    return tr_utts, va_utts, tr_tokens, va_tokens, music_tr, music_va, noise_tr, noise_va


def build_arg_parser() -> argparse.ArgumentParser:
    default_base = (
        Path(__file__).resolve().parent.parent.parent
        / "crates"
        / "tg-core"
        / "src"
        / "nn"
        / "weights"
        / "tgrid-vad-1.0.tgnn"
    )
    ap = argparse.ArgumentParser(
        description="Wordlist & dialect INT8 QAT fine-tuning for TGrid-VAD 1.0 (.tgnn v2 / .pt)"
    )
    ap.add_argument(
        "--base-model",
        type=str,
        default=str(default_base),
        help="Path to base .tgnn v2 or .pt checkpoint (default: built-in tgrid-vad-1.0.tgnn)",
    )
    ap.add_argument(
        "--data-dir",
        type=str,
        default="",
        help="Optional pre-packed vad2 data directory (from prepare_vad_v2_data.py); streams from HF if omitted",
    )
    ap.add_argument("--out-dir", type=str, default="./artifacts/vad2_ft_out", help="Output directory for fine-tuned artifacts")
    ap.add_argument("--out-tgnn", type=str, default="", help="Optional explicit output .tgnn file path")
    ap.add_argument("--model-tag", type=str, default="tgrid-vad-2.0-ft", help="28-byte header model tag")
    ap.add_argument("--epochs", type=int, default=12, help="QAT fine-tuning epochs (0 to skip)")
    ap.add_argument("--lr", type=float, default=2.5e-4, help="AdamW learning rate")
    ap.add_argument("--batch-size", type=int, default=64)
    ap.add_argument("--train-windows", type=int, default=0, help="Override synthesized 12s training windows (default: 3200, or 16 on --smoke-test)")
    ap.add_argument("--val-windows", type=int, default=0, help="Override synthesized 12s validation windows (default: 400, or 8 on --smoke-test)")
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--smoke-test", action="store_true", help="Run fast offline synthetic smoke test without network downloads")
    return ap


def run_finetune_vad_v2_wordlist(args: argparse.Namespace) -> Dict[str, Any]:
    t_all = time.time()
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)

    base_path = Path(args.base_model)
    if not base_path.exists():
        raise FileNotFoundError(f"Base VAD model not found: {base_path}")

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    if args.smoke_test:
        print("[ft] Running offline synthetic --smoke-test mode ...", flush=True)
        tr_utts, va_utts, tr_tokens, va_tokens, music_all, noise_all = _generate_smoke_pools(seed=args.seed)
        music_tr, music_va = music_all[:2], music_all[2:]
        noise_tr, noise_va = noise_all[:4], noise_all[4:]
        n_tr_win = args.train_windows if args.train_windows > 0 else 12
        n_va_win = args.val_windows if args.val_windows > 0 else 8
    elif args.data_dir and (Path(args.data_dir) / "speech_train_meta.npz").exists():
        print(f"[ft] Loading speech (incl. dialects), tokens, music & noise from {args.data_dir} ...", flush=True)
        tr_utts, va_utts, tr_tokens, va_tokens, music_tr, music_va, noise_tr, noise_va = _load_pools_from_data_dir(
            Path(args.data_dir), seed=args.seed
        )
        n_tr_win = args.train_windows if args.train_windows > 0 else 3200
        n_va_win = args.val_windows if args.val_windows > 0 else 400
    else:
        from datasets import Audio, load_dataset
        from dataset.prepare_corpora import _decode_audio_dict, load_thchs30_hf, load_timit_hf
        from dataset.prepare_vad_v2_data import (
            build_consensus_vad_targets,
            load_silero_vad_model,
            load_unaligned_dialects_multilingual,
            run_silero_batch_100hz,
        )

        print("[ft] Streaming TIMIT + THCHS-30 + Dialect/Multilingual (MDCC/Minnan/KeSpeech/VIVOS) + ESC-50 + GTZAN ...", flush=True)
        th_tr, th_va, _ = load_thchs30_hf(max_train=700, max_val=120)
        ti_tr, ti_va, _ = load_timit_hf(max_train=1800, max_val=250)

        tr_utts = [build_utt_tuple(it) for it in (th_tr + ti_tr)]
        va_utts = [build_utt_tuple(it) for it in (th_va + ti_va)]
        tr_tokens = extract_word_and_syllable_tokens(th_tr + ti_tr)
        va_tokens = extract_word_and_syllable_tokens(th_va + ti_va)
        del th_tr, th_va, ti_tr, ti_va

        # Include Cantonese, Minnan, KeSpeech, Vietnamese VIVOS & French MLS dialect/multilingual speech!
        dia_tr_raw, dia_va_raw = load_unaligned_dialects_multilingual(max_per_corpus=250)
        if dia_tr_raw or dia_va_raw:
            silero = load_silero_vad_model(device)
            for raw_pool, dst_utts, dst_toks, s_off in [
                (dia_tr_raw, tr_utts, tr_tokens, 11),
                (dia_va_raw, va_utts, va_tokens, 29),
            ]:
                if not raw_pool:
                    continue
                probs_l = run_silero_batch_100hz([it["audio"] for it in raw_pool], silero, device, batch_size=64)
                dia_tuples = []
                for it, p_sil in zip(raw_pool, probs_l):
                    y_d, m_d = build_consensus_vad_targets(it["audio"], p_sil)
                    if float(np.sum(m_d[:, 0])) >= 20:
                        dia_tuples.append((it["audio"].astype(np.float32), y_d, m_d))
                dst_utts.extend(dia_tuples)
                dst_toks.extend(extract_short_tokens_from_utt_tuples(dia_tuples, seed=args.seed + s_off, max_per_utt=2))
            del silero
        del dia_tr_raw, dia_va_raw

        noise_pool, music_pool = [], []
        ds_n = load_dataset("ashraq/esc50", split="train", streaming=True).cast_column("audio", Audio(decode=False))
        for row in ds_n:
            if len(noise_pool) >= 900:
                break
            x = _decode_audio_dict(row.get("audio"))
            if x is not None and x.size >= 16000 and float(np.max(np.abs(x))) > 1e-4:
                noise_pool.append(x)
        ds_m = load_dataset("sanchit-gandhi/gtzan", split="train", streaming=True).cast_column("audio", Audio(decode=False))
        for row in ds_m:
            if len(music_pool) >= 400:
                break
            genre = str(row.get("genre") or "").lower()
            if any(v in genre for v in ["hiphop", "pop", "rap", "vocal"]):
                continue
            x = _decode_audio_dict(row.get("audio"))
            if x is not None and x.size >= 32000:
                music_pool.append(x[: 16000 * 15])

        m_split = max(1, int(len(music_pool) * 0.85))
        n_split = max(1, int(len(noise_pool) * 0.85))
        music_tr, music_va = music_pool[:m_split], music_pool[m_split:]
        noise_tr, noise_va = noise_pool[:n_split], noise_pool[n_split:]
        n_tr_win = args.train_windows if args.train_windows > 0 else 3200
        n_va_win = args.val_windows if args.val_windows > 0 else 400

    print(
        f"[ft] Pools ready: utts={len(tr_utts)}/{len(va_utts)}, isolated_tokens={len(tr_tokens)}/{len(va_tokens)}",
        flush=True,
    )

    def _build_split(n_win: int, utts, tokens, mus, noi, seed: int):
        n_win = max(4, int(n_win))
        f_arr = np.empty((n_win, WIN_FRAMES, FEATURE_DIM_V2), dtype=np.float16)
        y_arr = np.empty((n_win, WIN_FRAMES, 3), dtype=np.uint8)
        m_arr = np.empty((n_win, WIN_FRAMES, 3), dtype=np.uint8)
        neg_arr = np.empty((n_win,), dtype=np.uint8)
        cat_arr = np.empty((n_win,), dtype=np.int32)
        cat_names = ["wordlist", "high_dyn", "pure_neg", "cont_low_snr"]
        t0 = time.time()
        for i in range(n_win):
            rng = np.random.default_rng(seed + i * 79)
            if n_win < 16:
                ci = i % 4
            else:
                r = float(rng.random())
                ci = 0 if r < 0.30 else (1 if r < 0.50 else (2 if r < 0.80 else 3))
            f, y, m, neg = synth_ft_window(rng, cat_names[ci], utts, tokens, mus, noi)
            f_arr[i] = f.astype(np.float16)
            y_arr[i] = (y > 0.5).astype(np.uint8)
            m_arr[i] = (m > 0.5).astype(np.uint8)
            neg_arr[i] = neg
            cat_arr[i] = ci
            if (i + 1) % 1000 == 0:
                print(f"  synth {i+1}/{n_win} ({time.time()-t0:.1f}s)", flush=True)
        return f_arr, y_arr, m_arr, neg_arr, cat_arr

    print(f"[ft] Synthesizing {n_tr_win} train + {n_va_win} val 12s windows ...", flush=True)
    tr_f, tr_y, tr_m, tr_neg, _ = _build_split(n_tr_win, tr_utts, tr_tokens, music_tr, noise_tr, seed=args.seed + 5000)
    va_f, va_y, va_m, va_neg, va_cat = _build_split(n_va_win, va_utts, va_tokens, music_va, noise_va, seed=args.seed + 7000)

    model, src_tag = load_base_vad_v2_model(base_path, dropout=0.05)
    print(f"[ft] Loaded base model {base_path} (source_tag={src_tag!r}) on {device}", flush=True)

    teacher = copy.deepcopy(model).to(device).eval()
    for p in teacher.parameters():
        p.requires_grad = False

    model = model.to(device)
    model.enable_qat(True)

    eff_bs = min(args.batch_size, max(1, len(tr_f)))
    train_loader = DataLoader(
        MemTensorDataset(tr_f, tr_y, tr_m, tr_neg),
        batch_size=eff_bs,
        shuffle=True,
        drop_last=(len(tr_f) >= 2 * eff_bs),
    )
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=5e-5)
    epochs = max(0, int(args.epochs))
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, epochs), eta_min=1e-5)

    @torch.no_grad()
    def _eval_int8() -> Tuple[Dict[str, float], np.ndarray]:
        """Evaluate exact quantized INT8 forward (`quantize_folded_vad_v2` + `forward_vad_v2_quantized_numpy`)."""
        model.eval()
        specs, scales, biases, weights_i8 = quantize_folded_vad_v2(model)
        lg = np.empty((va_f.shape[0], WIN_FRAMES, 3), dtype=np.float32)
        for i in range(va_f.shape[0]):
            lg[i] = forward_vad_v2_quantized_numpy(va_f[i].astype(np.float32), specs, scales, biases, weights_i8)
        pr = 1.0 / (1.0 + np.exp(-np.clip(lg, -20.0, 20.0)))

        def _m(sel: np.ndarray, th: float = 0.44) -> Tuple[float, float, float]:
            mm = (va_m[:, :, 0] > 0) & sel[:, None]
            if not np.any(mm):
                return 0.0, 0.0, 0.0
            yt = va_y[:, :, 0][mm] > 0
            yp = pr[:, :, 0][mm] >= th
            tp = int(np.sum(yt & yp))
            fp = int(np.sum((~yt) & yp))
            fn = int(np.sum(yt & (~yp)))
            tn = int(np.sum((~yt) & (~yp)))
            p = tp / max(1, tp + fp)
            r = tp / max(1, tp + fn)
            return float(2 * p * r / max(1e-9, p + r) * 100.0), float(r * 100.0), float(fp / max(1, fp + tn) * 100.0)

        wl_f1, wl_rec, _ = _m(va_cat == 0)
        hd_f1, hd_rec, _ = _m(va_cat == 1)
        _, _, neg_fp = _m(va_cat == 2)
        cl_f1, cl_rec, cl_fp = _m(va_cat == 3)
        score = float(wl_f1 + hd_f1 + 0.8 * cl_f1 - 5.0 * neg_fp - 0.5 * cl_fp)
        return (
            {
                "score": round(score, 2),
                "wl_f1": round(wl_f1, 2),
                "wl_rec": round(wl_rec, 2),
                "hd_rec": round(hd_rec, 2),
                "neg_fp": round(neg_fp, 3),
                "cl_rec": round(cl_rec, 2),
                "cl_fp": round(cl_fp, 2),
            },
            lg,
        )

    base_m, _ = _eval_int8()
    print(f"[ft base INT8] {json.dumps(base_m)}", flush=True)
    best_score = float(base_m["score"])
    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    for ep in range(1, epochs + 1):
        t0 = time.time()
        model.train()
        loss_s, steps = 0.0, 0
        for xb, yb, mb, nb in train_loader:
            xb = gpu_feature_augment(xb.to(device))
            yb, mb, nb = yb.to(device), mb.to(device), nb.to(device)
            opt.zero_grad(set_to_none=True)
            s_logits = model(xb)
            sup_loss, _ = compute_vad_v2_loss(s_logits, yb, mb, nb)

            # Distill auxiliary obstruent/stop_cl heads on unannotated dialect speech frames
            unlabeled_aux = (mb[:, :, 1:3] <= 0.5) & (nb[:, None, None] < 0.5)
            if unlabeled_aux.any():
                with torch.no_grad():
                    t_aux = torch.sigmoid(teacher(xb)[:, :, 1:3])
                kd_bce = F.binary_cross_entropy_with_logits(s_logits[:, :, 1:3], t_aux, reduction="none")
                u_f = unlabeled_aux.float()
                loss = sup_loss + 0.20 * (kd_bce * u_f).sum() / u_f.sum().clamp(min=1.0)
            else:
                loss = sup_loss

            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.5)
            opt.step()
            loss_s += float(loss.item())
            steps += 1
        sched.step()
        em, _ = _eval_int8()
        mark = ""
        if em["score"] >= best_score:
            best_score = float(em["score"])
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            mark = " *BEST*"
        print(
            f"[FT ep {ep:02d}/{epochs}] loss={loss_s/max(1, steps):.4f} WL_F1={em['wl_f1']:.2f}% WL_Rec={em['wl_rec']:.2f}% "
            f"HD_Rec={em['hd_rec']:.2f}% NegFP={em['neg_fp']:.3f}% LowRec={em['cl_rec']:.2f}% LowFP={em['cl_fp']:.2f}% ({time.time()-t0:.1f}s){mark}",
            flush=True,
        )

    model.load_state_dict(best_state)
    model.eval()
    # Collect TRUE discrete INT8 validation logits BEFORE fitting temperature scaling!
    final_m, val_int8_lg = _eval_int8()
    temps = fit_temperature_scaling(val_int8_lg, va_y.astype(np.float32), va_m.astype(np.float32))
    temps = (
        float(np.clip(temps[0], 0.90, 1.25)),
        float(np.clip(temps[1], 0.85, 1.20)),
        float(np.clip(temps[2], 0.85, 1.20)),
    )
    print(f"[ft cal INT8] temps={temps}, pre-cal={json.dumps(final_m)}", flush=True)

    cal_cand = copy.deepcopy(model)
    cal_cand.apply_temperature_calibration(temps)
    model.load_state_dict(cal_cand.state_dict())
    post_m, _ = _eval_int8()
    if post_m["score"] < final_m["score"] - 0.5:
        model.load_state_dict(best_state)
        temps = (1.0, 1.0, 1.0)
        post_m = final_m

    model.cpu().eval()
    model.enable_qat(False)
    raw = pack_vad_v2_tgnn_bytes(model, model_tag=args.model_tag)

    default_tgnn = out_dir / "tgrid-vad-1.0.tgnn"
    out_tgnn = Path(args.out_tgnn) if args.out_tgnn else default_tgnn
    out_tgnn.parent.mkdir(parents=True, exist_ok=True)
    out_tgnn.write_bytes(raw)
    if out_tgnn.resolve() != default_tgnn.resolve():
        default_tgnn.write_bytes(raw)

    generate_vad_v2_parity_golden(model, out_dir / "nn_parity_vad_v2_golden.bin")
    ckpt_payload = _to_weights_only_safe({
        "state_dict": model.state_dict(),
        "temperatures": (float(temps[0]), float(temps[1]), float(temps[2])),
        "ft_metrics": post_m,
    })
    torch.save(ckpt_payload, out_dir / "tgrid-vad-1.0.pt")
    print(
        f"[ft DONE] total={time.time()-t_all:.1f}s, out={out_tgnn} ({len(raw)} B = {len(raw)/1024:.2f} KiB)",
        flush=True,
    )
    return _to_weights_only_safe({
        "tgnn_path": str(out_tgnn),
        "tgnn_bytes": len(raw),
        "temperatures": temps,
        "base_metrics": base_m,
        "final_metrics": post_m,
    })


def main() -> None:
    args = build_arg_parser().parse_args()
    run_finetune_vad_v2_wordlist(args)


if __name__ == "__main__":
    main()
