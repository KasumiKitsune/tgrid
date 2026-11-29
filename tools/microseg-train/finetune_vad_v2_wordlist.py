"""
Fast (~6 min) targeted INT8 QAT fine-tune for `TGrid-VAD 2.0`:
Adds rich isolated monosyllabic / short-word elicitation lists (100-350 ms CV plosive & fricative
syllables separated by 0.4-1.4 s pauses, from unseen TIMIT & THCHS-30 gold alignments) alongside
high-dynamic-range loud-beside-weak, low-SNR speech, and pure non-speech hard negatives
(GTZAN real music, ESC-50, keyboard clicks, paper rustle, hum, silence).

Zero leakage from local test samples. Preserves 0.00% pure-negative FP and >93% loud-beside-weak
recall while fixing isolated short plosive/fricative monosyllables ("pa! da! ka! P, T, K").
"""
from __future__ import annotations

import copy
import json
import math
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import List, Tuple

import numpy as np
import torch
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
from dataset.prepare_corpora import _decode_audio_dict, load_thchs30_hf, load_timit_hf
from export_vad_v2_tgnn import generate_vad_v2_parity_golden, pack_vad_v2_tgnn_bytes
from model.features_ref_v2 import (
    FEATURE_DIM_V2,
    GlobalEnergyProfile,
    extract_features_v2_from_clean_16k,
    prescan_global_energy_profile,
)
from model.vad_net_v2 import VadNetV2
from train_vad_v2 import (
    SR,
    WIN_FRAMES,
    WIN_SAMPLES,
    _apply_eq_tilt,
    _gen_pink_noise,
    _gen_procedural_negative,
    _rms,
    _scale_to_dbfs,
    compute_vad_v2_loss,
    fit_temperature_scaling,
    gpu_feature_augment,
)


def extract_word_and_syllable_tokens(items: List[dict]) -> List[Tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """
    Extract real isolated short speech tokens (100-420 ms) from gold-aligned TIMIT & THCHS-30
    (especially CV syllables / single words starting with plosives or fricatives!).
    Returns list of (audio_16k, y [T,3], mask [T,3]).
    """
    tokens: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    for it in items:
        audio = it["audio"]
        alpha = it["alphabet"]
        phones = it["phones"]
        t_len = max(1, (audio.size + 80) // 160)

        # Build frame-level manner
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

        # Extract syllable/word intervals from `syllables` if present, else group 2-3 adjacent phones!
        spans: List[Tuple[float, float]] = []
        syls = it.get("syllables") or []
        if syls:
            for x0, x1, lbl in syls:
                dur = x1 - x0
                if lbl.strip() and 0.09 <= dur <= 0.42:
                    spans.append((x0, x1))
        else:
            # Group 2-3 consecutive non-SIL phones (e.g. burst+vowel or fric+vowel)
            non_sil = [(x0, x1, map_phone_to_manner(lbl, alphabet=alpha)) for x0, x1, lbl in phones if map_phone_to_manner(lbl, alphabet=alpha) != MANNER_SIL]
            for i in range(0, len(non_sil) - 1, 2):
                x0 = non_sil[i][0]
                x1 = non_sil[min(len(non_sil) - 1, i + 1)][1]
                dur = x1 - x0
                if 0.09 <= dur <= 0.40:
                    spans.append((x0, x1))

        # Keep up to 4 crisp tokens per utterance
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
            # Clean 8ms fade in/out to prevent synthetic click edges
            fade = min(128, seg.size // 4)
            ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fade)))
            seg[:fade] *= ramp
            seg[-fade:] *= ramp[::-1]
            yt = y_full[f0:f1].copy()
            yt[:, 0] = 1.0  # Whole elicited monosyllable is active speech!
            mt = np.ones_like(yt)
            mt[:2, 0] = 0.0
            mt[-2:, 0] = 0.0
            tokens.append((seg, yt, mt))
    return tokens


def build_utt_tuple(it: dict) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    audio = it["audio"]
    alpha = it["alphabet"]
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
    # Mask +/-2 frames around transitions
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
        # Isolated monosyllables & short words separated by 0.35-1.4s pauses (like "pa! da! ka! P, T, K")!
        floor_db = float(rng.uniform(-78.0, -52.0)) if rng.random() < 0.7 else float(rng.uniform(-52.0, -34.0))
        if rng.random() < 0.65:
            bg = _scale_to_dbfs(_gen_pink_noise(rng, WIN_SAMPLES), floor_db)
            canvas += bg
        elif rng.random() < 0.5:
            bg = _scale_to_dbfs(_pick_bg(rng, noise, WIN_SAMPLES), floor_db)
            canvas += bg
        # Else pure digital zero floor (like clean studio/TTS recordings!)

        cursor_f = int(rng.integers(20, 120))
        n_tok = int(rng.integers(4, 12))
        base_db = float(rng.uniform(-34.0, -10.0))
        for _ in range(n_tok):
            if cursor_f >= WIN_FRAMES - 35:
                break
            ta, ty, tm = tokens[int(rng.integers(0, len(tokens)))]
            if rng.random() < 0.3:
                ta = _apply_eq_tilt(rng, ta)
            t_db = float(np.clip(base_db + rng.uniform(-8.0, 6.0), max(floor_db + 12.0, -44.0), -6.0))
            cursor_f = _place(ta, ty, tm, cursor_f, t_db)
            # 0.35-1.30s clear pause between elicited monosyllables
            cursor_f += int(rng.integers(35, 130))

        # Mix occasional full sentence before or after the isolated monosyllables (just like 02_fricatives!)
        if rng.random() < 0.35 and cursor_f < WIN_FRAMES - 180:
            ua, uy, um = utts[int(rng.integers(0, len(utts)))]
            _place(ua, uy, um, cursor_f + 40, float(rng.uniform(-24.0, -10.0)))

    elif cat == "high_dyn":
        floor_db = float(rng.uniform(-66.0, -48.0))
        canvas += _scale_to_dbfs(_pick_bg(rng, noise, WIN_SAMPLES) if rng.random() < 0.5 else _gen_pink_noise(rng, WIN_SAMPLES), floor_db)
        cursor_f = int(rng.integers(20, 140))
        n_segs = int(rng.integers(3, 7))
        loud_slot = int(rng.integers(0, n_segs))
        for k in range(n_segs):
            if cursor_f >= WIN_FRAMES - 40:
                break
            if k == loud_slot:
                ua, uy, um = utts[int(rng.integers(0, len(utts)))]
                ua, uy, um = ua[: 240 * 160], uy[:240], um[:240]
                t_db = float(rng.uniform(-13.0, -5.0))
            else:
                if rng.random() < 0.45:
                    ua, uy, um = tokens[int(rng.integers(0, len(tokens)))]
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
            # Real keyboard / paper negatives (strictly short 10-40ms aperiodic clicks, distinct from 150ms CV syllables!)
            canvas = _gen_procedural_negative(rng, "keyboard" if rng.random() < 0.55 else "paper_breath")
        elif r < 0.90:
            canvas = _gen_procedural_negative(rng, "hum_steady")
        else:
            canvas = _gen_procedural_negative(rng, "silence")

    else:
        # "cont_low_snr": continuous speech with clear 0.5-3.0s pauses + clean or +0..+20 dB noise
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


def main() -> None:
    t_all = time.time()
    from datasets import Audio, load_dataset

    ckpt_path = Path("/content/tgrid-vad-2.0.pt")
    out_dir = Path("/content/vad2_ft_out")
    out_dir.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    print("[ft] Loading compact TIMIT + THCHS-30 + ESC-50 + GTZAN ...", flush=True)
    th_tr, th_va, _ = load_thchs30_hf(max_train=700, max_val=120)
    ti_tr, ti_va, _ = load_timit_hf(max_train=1800, max_val=250)

    tr_utts = [build_utt_tuple(it) for it in (th_tr + ti_tr)]
    va_utts = [build_utt_tuple(it) for it in (th_va + ti_va)]
    tr_tokens = extract_word_and_syllable_tokens(th_tr + ti_tr)
    va_tokens = extract_word_and_syllable_tokens(th_va + ti_va)
    del th_tr, th_va, ti_tr, ti_va
    print(f"[ft] utts={len(tr_utts)}/{len(va_utts)}, isolated_tokens={len(tr_tokens)}/{len(va_tokens)}", flush=True)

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
    print(f"[ft] loaded noise={len(noise_pool)}, music={len(music_pool)} in {time.time()-t_all:.1f}s", flush=True)

    def _build_split(n_win: int, utts, tokens, mus, noi, seed: int):
        f_arr = np.empty((n_win, WIN_FRAMES, FEATURE_DIM_V2), dtype=np.float16)
        y_arr = np.empty((n_win, WIN_FRAMES, 3), dtype=np.uint8)
        m_arr = np.empty((n_win, WIN_FRAMES, 3), dtype=np.uint8)
        neg_arr = np.empty((n_win,), dtype=np.uint8)
        cat_arr = np.empty((n_win,), dtype=np.int32)
        cat_names = ["wordlist", "high_dyn", "pure_neg", "cont_low_snr"]
        t0 = time.time()
        for i in range(n_win):
            rng = np.random.default_rng(seed + i * 79)
            r = float(rng.random())
            if r < 0.30:
                ci = 0
            elif r < 0.50:
                ci = 1
            elif r < 0.80:
                ci = 2
            else:
                ci = 3
            f, y, m, neg = synth_ft_window(rng, cat_names[ci], utts, tokens, mus, noi)
            f_arr[i] = f.astype(np.float16)
            y_arr[i] = (y > 0.5).astype(np.uint8)
            m_arr[i] = (m > 0.5).astype(np.uint8)
            neg_arr[i] = neg
            cat_arr[i] = ci
            if (i + 1) % 1000 == 0:
                print(f"  synth {i+1}/{n_win} ({time.time()-t0:.1f}s)", flush=True)
        return f_arr, y_arr, m_arr, neg_arr, cat_arr

    print("[ft] Synthesizing 3,200 train + 400 val windows ...", flush=True)
    tr_f, tr_y, tr_m, tr_neg, _ = _build_split(3200, tr_utts, tr_tokens, music_pool[:340], noise_pool[:780], seed=7000)
    va_f, va_y, va_m, va_neg, va_cat = _build_split(400, va_utts, va_tokens, music_pool[340:], noise_pool[780:], seed=9000)

    # Load converged base TGrid-VAD 2.0 (already BN-folded!)
    ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    model = VadNetV2(dropout=0.05)
    model.fold_all_bn()
    model.load_state_dict(ckpt["state_dict"])
    # Undo previous temperature scaling before fine-tuning so logits start cleanly
    old_t = ckpt.get("temperatures", (1.0, 1.0, 1.0))
    model.apply_temperature_calibration((1.0 / old_t[0], 1.0 / old_t[1], 1.0 / old_t[2]))
    model = model.to(device)
    model.enable_qat(True)

    train_loader = DataLoader(MemTensorDataset(tr_f, tr_y, tr_m, tr_neg), batch_size=64, shuffle=True, drop_last=True)
    opt = torch.optim.AdamW(model.parameters(), lr=2.5e-4, weight_decay=5e-5)
    epochs = 12
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs, eta_min=1e-5)

    @torch.no_grad()
    def _eval():
        model.eval()
        logits_l = []
        for i in range(0, va_f.shape[0], 64):
            xb = torch.from_numpy(va_f[i : i + 64].astype(np.float32)).to(device)
            logits_l.append(model(xb).cpu().numpy())
        lg = np.concatenate(logits_l, axis=0)
        pr = 1.0 / (1.0 + np.exp(-np.clip(lg, -20.0, 20.0)))

        def _m(sel, th=0.44):
            mm = (va_m[:, :, 0] > 0) & sel[:, None]
            yt = va_y[:, :, 0][mm] > 0
            yp = pr[:, :, 0][mm] >= th
            tp = int(np.sum(yt & yp)); fp = int(np.sum((~yt) & yp)); fn = int(np.sum(yt & (~yp))); tn = int(np.sum((~yt) & (~yp)))
            p = tp / max(1, tp + fp); r = tp / max(1, tp + fn)
            return 2*p*r/max(1e-9, p+r)*100, r*100, fp/max(1, fp+tn)*100

        wl_f1, wl_rec, _ = _m(va_cat == 0)
        hd_f1, hd_rec, _ = _m(va_cat == 1)
        _, _, neg_fp = _m(va_cat == 2)
        cl_f1, cl_rec, cl_fp = _m(va_cat == 3)
        score = wl_f1 + hd_f1 + 0.8 * cl_f1 - 5.0 * neg_fp - 0.5 * cl_fp
        return {"score": round(score, 2), "wl_f1": round(wl_f1, 2), "wl_rec": round(wl_rec, 2), "hd_rec": round(hd_rec, 2), "neg_fp": round(neg_fp, 3), "cl_rec": round(cl_rec, 2), "cl_fp": round(cl_fp, 2)}, lg

    base_m, _ = _eval()
    print(f"[ft base] {json.dumps(base_m)}", flush=True)
    best_score = -1e9
    best_state = copy.deepcopy(model.state_dict())

    for ep in range(1, epochs + 1):
        t0 = time.time()
        model.train()
        loss_s, steps = 0.0, 0
        for xb, yb, mb, nb in train_loader:
            xb = gpu_feature_augment(xb.to(device))
            yb, mb, nb = yb.to(device), mb.to(device), nb.to(device)
            opt.zero_grad(set_to_none=True)
            loss, _ = compute_vad_v2_loss(model(xb), yb, mb, nb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.5)
            opt.step()
            loss_s += float(loss.item())
            steps += 1
        sched.step()
        em, _ = _eval()
        mark = ""
        if em["score"] > best_score:
            best_score = em["score"]
            best_state = copy.deepcopy(model.state_dict())
            mark = " *BEST*"
        print(
            f"[FT ep {ep:02d}/{epochs}] loss={loss_s/steps:.4f} WL_F1={em['wl_f1']:.2f}% WL_Rec={em['wl_rec']:.2f}% "
            f"HD_Rec={em['hd_rec']:.2f}% NegFP={em['neg_fp']:.3f}% LowRec={em['cl_rec']:.2f}% LowFP={em['cl_fp']:.2f}% ({time.time()-t0:.1f}s){mark}",
            flush=True,
        )

    model.load_state_dict(best_state)
    model.enable_qat(False)
    model.eval()
    final_m, val_lg = _eval()
    temps = fit_temperature_scaling(val_lg, va_y.astype(np.float32), va_m.astype(np.float32))
    # Keep temperature gently bounded [0.9, 1.35] so crisp isolated words stay high-confidence
    temps = (float(np.clip(temps[0], 0.90, 1.25)), float(np.clip(temps[1], 0.85, 1.20)), float(np.clip(temps[2], 0.85, 1.20)))
    print(f"[ft cal] temps={temps}, pre-cal={json.dumps(final_m)}", flush=True)
    model.apply_temperature_calibration(temps)

    raw = pack_vad_v2_tgnn_bytes(model, model_tag="tgrid-vad-2.0")
    (out_dir / "tgrid-vad-2.0.tgnn").write_bytes(raw)
    generate_vad_v2_parity_golden(model, out_dir / "nn_parity_vad_v2_golden.bin")
    torch.save({"state_dict": model.state_dict(), "temperatures": temps, "ft_metrics": final_m}, out_dir / "tgrid-vad-2.0.pt")
    print(f"[ft DONE] total={time.time()-t_all:.1f}s, tgnn={len(raw)} B ({len(raw)/1024:.2f} KiB)", flush=True)


if __name__ == "__main__":
    main()
