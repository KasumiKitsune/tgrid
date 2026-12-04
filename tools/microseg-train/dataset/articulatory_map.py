"""
Cross-lingual 5-dim continuous articulatory attribute mapper, IPA syllable nucleus/coda
boundary builder, and 5 ms acoustic edge refinement for `TGrid-Seg 2.0`.

5 continuous cross-lingual articulatory attributes in [0.0, 1.0]:
  0: voicing   - glottal periodic fold vibration
  1: frication - turbulent supraglottal airflow noise
  2: occlusion - oral / glottal complete vocal-tract constriction
  3: nasality  - velopharyngeal coupling (nasal consonants + nasalized vowels)
  4: sonority  - open resonant acoustic energy (vowels > glides > liquids > nasals > obstruents)
"""
from __future__ import annotations

import math
import re
import sys
import unicodedata
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

import numpy as np

if str(Path(__file__).resolve().parent.parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from dataset.ipa_manner_map import (
    MANNER_BURST_ASP,
    MANNER_FRIC_VL,
    MANNER_LIQUID_GLIDE,
    MANNER_NASAL,
    MANNER_OBS_VD,
    MANNER_SIL,
    MANNER_STOP_CL,
    MANNER_VOWEL,
    NEEDS_CLOSURE_BURST_SPLIT,
    _DEVOICED_DIACRITICS,
    _STRIP_RE,
    _SYLLABIC_DIACRITICS,
    is_bracketed_nonspeech_token,
    map_phone_to_manner_checked,
)

# IPA character sets for fine-grained articulatory decomposition
_VD_STOP_CHARS = set("bdgɡɖɟɢɓɗʄɠʛ")
_VD_FRIC_CHARS = set("vzʒʐʑðɣʁɦʕβʝɮ")
_AFFRICATE_FRIC_RELEASE_CHARS = set("sʃʂɕzʒʐʑfɬxθχ")
_GLIDE_CHARS = set("jwɥʋɰy")
_CODA_CAPABLE_CHARS = set("mnŋɲɳɴɱlɭrɾɹɻptckqʔ")
_VOICED_CLOSURE_TOKENS = {"bcl", "dcl", "gcl"}
_NASAL_TILDE = "\u0303"
_VELAR_NASAL_TOKENS = {"ŋ", "ng", "eng"}


def map_phone_to_articulatory(
    label: str,
    manner_id: int,
    alphabet: str = "auto",
) -> Tuple[float, float, float, float, float]:
    """
    Map `(phoneme_label, resolved_manner_id)` to 5 continuous articulatory attributes:
      `(voicing, frication, occlusion, nasality, sonority)`.
    """
    raw = label.strip()
    if not raw or manner_id == MANNER_SIL or is_bracketed_nonspeech_token(raw):
        return (0.0, 0.0, 0.0, 0.0, 0.0)

    if alphabet in ("arpa", "auto") and "," in raw:
        parts = [p.strip() for p in raw.split(",")]
        if len(parts) >= 2:
            if is_bracketed_nonspeech_token(parts[1]):
                return (0.0, 0.0, 0.0, 0.0, 0.0)
            raw = re.sub(r"[*`_)(\s]+", "", parts[1])

    low = re.sub(r"\d+$", "", raw.lower().replace("*", "").strip())
    nfd = unicodedata.normalize("NFD", raw)
    has_devoiced = any(d in nfd for d in _DEVOICED_DIACRITICS)
    base_low = _STRIP_RE.sub("", unicodedata.normalize("NFD", low))

    if manner_id == MANNER_STOP_CL:
        # Voiced stop closure (bcl/dcl/gcl) carries glottal pre-voicing ONLY if not devoiced
        if not has_devoiced and (
            low in _VOICED_CLOSURE_TOKENS or (len(base_low) > 0 and base_low[0] in _VD_STOP_CHARS)
        ):
            return (0.70, 0.0, 1.0, 0.0, 0.08)
        return (0.0, 0.0, 1.0, 0.0, 0.0)

    if manner_id == MANNER_BURST_ASP:
        # Voiceless stop release / affricate burst + aspiration (including devoiced affricates dz̥, dʒ̥,
        # lateral/velar/dental/uvular affricates tɬ, kx, tθ, qχ; single-letter c/q are affricates ONLY in Pinyin!)
        is_affr = len(base_low) >= 2 and any(ch in _AFFRICATE_FRIC_RELEASE_CHARS for ch in base_low[1:])
        is_pinyin_affr = alphabet == "pinyin" and low in ("q", "c", "j", "z", "zh", "ch")
        if is_affr or is_pinyin_affr or low in ("ch", "ts", "tsh", "tʂ", "tɕ"):
            return (0.0, 0.85, 0.50, 0.0, 0.05)
        return (0.0, 0.65, 0.45, 0.0, 0.05)

    if manner_id == MANNER_FRIC_VL:
        return (0.0, 1.0, 0.0, 0.0, 0.10)

    if manner_id == MANNER_OBS_VD:
        voicing = 0.0 if has_devoiced else 0.90
        base = re.sub(r"[^a-zɡɖɟɢɓɗʄɠʛʒʐʑðɣʁɦʕβʝɮ]+", "", base_low)
        if low in ("jh", "dz", "dʒ", "dʑ", "dʐ") or (
            len(base) >= 2 and base[0] in _VD_STOP_CHARS and base[1] in _VD_FRIC_CHARS
        ):
            return (voicing, 0.85, 0.55, 0.0, 0.22)
        if (len(base) > 0 and base[0] in _VD_FRIC_CHARS) or low in ("v", "dh", "z", "zh", "hv"):
            return (voicing, 0.95, 0.0, 0.0, 0.30)
        # True voiced stop (b, d, g, ɡ, ɓ, ɗ)
        return (voicing, 0.25, 0.75, 0.0, 0.20)

    if manner_id == MANNER_NASAL:
        # Syllabic nasal (m̩, n̩, ŋ̍, em, en, eng) has higher sonority; devoiced nasal (m̥, n̥, ŋ̊) has voicing=0.0
        is_syl_nasal = any(d in nfd for d in _SYLLABIC_DIACRITICS) or low in ("em", "en", "eng")
        voicing = 0.0 if has_devoiced else 1.0
        return (voicing, 0.0, 0.65, 1.0, 0.85 if is_syl_nasal else 0.70)

    if manner_id == MANNER_LIQUID_GLIDE:
        voicing = 0.0 if has_devoiced else 1.0
        is_glide = low in ("w", "y", "j", "ɥ", "ʋ", "ɰ") or (len(base_low) > 0 and base_low[0] in _GLIDE_CHARS)
        if is_glide:
            return (voicing, 0.0, 0.0, 0.0, 0.90)
        return (voicing, 0.05, 0.15, 0.0, 0.82)

    # MANNER_VOWEL
    voicing = 0.0 if has_devoiced else 1.0
    is_nasalized = (_NASAL_TILDE in nfd) or low.endswith("nn")
    if is_nasalized:
        return (voicing, 0.0, 0.0, 0.85, 0.95)
    return (voicing, 0.0, 0.0, 0.0, 1.0)


def compute_5ms_acoustic_change_curve(pcm_16k: np.ndarray) -> np.ndarray:
    """
    Fast 200 Hz (5 ms hop) multi-band spectral flux + HF energy slope curve for snapping
    CTC teacher boundaries within ±20 ms to true 5 ms acoustic edges.
    Returns float32 array of length `floor(len(pcm) / 80)`.
    """
    n = len(pcm_16k)
    hop = 80
    win = 160  # 10 ms analysis window at 5 ms hop
    n_sub = n // hop
    if n_sub < 4:
        return np.zeros((max(n_sub, 0),), dtype=np.float32)

    pad = win // 2
    clean_pcm = np.nan_to_num(pcm_16k.astype(np.float64), nan=0.0, posinf=0.0, neginf=0.0)
    xp = np.pad(clean_pcm, (pad, pad + win), mode="constant")
    starts = np.arange(n_sub, dtype=np.int64) * hop
    idx = starts[:, None] + np.arange(win, dtype=np.int64)[None, :]
    frames = xp[idx] * np.hanning(win)[None, :]

    spec = np.abs(np.fft.rfft(frames, n=256, axis=1)) ** 2  # [n_sub, 129], bin=62.5 Hz
    # 8 coarse log-energy bands covering 125 Hz .. 7800 Hz
    edges = [2, 5, 10, 18, 30, 48, 74, 100, 126]
    bands = np.empty((n_sub, 8), dtype=np.float64)
    for b in range(8):
        bands[:, b] = 10.0 * np.log10(np.mean(spec[:, edges[b] : edges[b + 1]], axis=1) + 1e-10)

    # Symmetric 1-step (5 ms) spectral change + 2-step (10 ms) change
    d1 = np.zeros_like(bands)
    d1[1:] = np.abs(bands[1:] - bands[:-1])
    d2 = np.zeros_like(bands)
    d2[2:] = np.abs(bands[2:] - bands[:-2])

    # Emphasize upper-mid / high-frequency transitions (stop bursts, fricative edges, nasal releases)
    w = np.array([0.8, 1.0, 1.1, 1.2, 1.3, 1.3, 1.2, 1.0], dtype=np.float64)
    raw = (0.65 * (d1 @ w) + 0.35 * (d2 @ w)) / np.sum(w)
    p95 = float(np.percentile(raw, 95)) if raw.size > 0 else 1.0
    return np.clip(raw / max(p95, 1.5), 0.0, 2.5).astype(np.float32)


def refine_boundaries_5ms_acoustic(
    segments: List[Tuple[float, float, str]],
    pcm_16k: np.ndarray,
    max_shift_sec: float = 0.020,
    min_seg_dur: float = 0.015,
) -> List[Tuple[float, float, str]]:
    """
    Snap internal boundaries between consecutive IPA teacher segments within `±max_shift_sec`
    to the strongest 5 ms acoustic spectral-change peak (Gaussian-weighted around the CTC boundary),
    strictly preserving segment ordering and `min_seg_dur`.
    """
    if len(segments) < 2:
        return list(segments)
    flux = compute_5ms_acoustic_change_curve(pcm_16k)
    n_sub = len(flux)
    if n_sub < 4:
        return list(segments)

    segs = [[float(s), float(e), lbl] for s, e, lbl in segments]
    sigma = max(max_shift_sec * 0.70, 0.010)

    for i in range(len(segs) - 1):
        s_a, e_a, _ = segs[i]
        s_b, e_b, _ = segs[i + 1]
        if abs(e_a - s_b) > 0.015:
            continue
        t0 = 0.5 * (e_a + s_b)
        lo_t = max(s_a + min_seg_dur, t0 - max_shift_sec)
        hi_t = min(e_b - min_seg_dur, t0 + max_shift_sec)
        if hi_t <= lo_t + 0.005:
            continue
        lo_idx = max(0, int(np.floor(lo_t / 0.005)))
        hi_idx = min(n_sub - 1, int(np.ceil(hi_t / 0.005)))
        if hi_idx <= lo_idx:
            continue

        idxs = np.arange(lo_idx, hi_idx + 1, dtype=np.int64)
        ts = (idxs + 0.5) * 0.005
        prior = np.exp(-0.5 * ((ts - t0) / sigma) ** 2)
        scores = flux[idxs] * prior
        best_rel = int(np.argmax(scores))
        if float(flux[idxs[best_rel]]) >= 0.25:
            t_snap = float(ts[best_rel])
            segs[i][1] = t_snap
            segs[i + 1][0] = t_snap

    return [(s, e, lbl) for s, e, lbl in segs if e > s + 0.004]


def derive_syllables_from_ipa_phones(
    phone_segs: Sequence[Tuple[float, float, str]],
    alphabet: str = "auto",
) -> List[Tuple[float, float]]:
    """
    Derive syllable boundary timestamps from a sequence of IPA / ARPAbet / TIMIT phone segments
    using universal sonority-nucleus grouping + Maximal Onset Principle (respecting Chinese/SE-Asian
    unreleased codas `-p̚/-t̚/-k̚/-ʔ` and velar nasal codas `-ŋ/-ng/-eng`).
    Returns list of `(syl_start_sec, syl_end_sec)`.
    """
    if not phone_segs:
        return []

    # Tag each segment as silence, nucleus (vowel / syllabic nasal), or consonant
    tagged = []
    for s, e, lbl in phone_segs:
        m, _ = map_phone_to_manner_checked(lbl, alphabet=alphabet)
        raw_low = lbl.strip().lower()
        low_nodig = re.sub(r"\d+$", "", raw_low.replace("*", "").strip())
        nfd = unicodedata.normalize("NFD", raw_low)
        base_low = _STRIP_RE.sub("", nfd)
        is_sil = m == MANNER_SIL
        is_syl_nasal = (m == MANNER_NASAL) and any(d in nfd for d in _SYLLABIC_DIACRITICS)
        is_nuc = (m == MANNER_VOWEL) or is_syl_nasal
        is_unrel = ("̚" in nfd) or (base_low == "ʔ")
        is_velar_nasal = (
            (m == MANNER_NASAL)
            and (base_low.startswith("ŋ") or low_nodig in _VELAR_NASAL_TOKENS)
        )
        is_coda_pref = (
            is_unrel
            or is_velar_nasal
            or (m == MANNER_NASAL and len(base_low) > 0 and base_low[0] in ("ŋ", "m", "n"))
            or (len(base_low) > 0 and base_low[0] in _CODA_CAPABLE_CHARS and m in (MANNER_STOP_CL, MANNER_LIQUID_GLIDE))
        )
        tagged.append((s, e, lbl, is_sil, is_nuc, is_coda_pref, is_unrel or is_velar_nasal))

    # Split into contiguous speech runs separated by silences (> 40 ms gap)
    runs: List[List[int]] = []
    cur: List[int] = []
    for idx, item in enumerate(tagged):
        s, e, _, is_sil, _, _, _ = item
        if is_sil:
            if cur:
                runs.append(cur)
                cur = []
        else:
            if cur and s - tagged[cur[-1]][1] > 0.040:
                runs.append(cur)
                cur = []
            cur.append(idx)
    if cur:
        runs.append(cur)

    syllables: List[Tuple[float, float]] = []
    for run in runs:
        # Group consecutive vowel phones into diphthong/triphthong nuclei (unless > 260 ms)
        nuclei: List[Tuple[int, int]] = []
        k = 0
        while k < len(run):
            if tagged[run[k]][4]:
                j = k
                while j + 1 < len(run) and tagged[run[j + 1]][4]:
                    if tagged[run[j + 1]][1] - tagged[run[k]][0] > 0.260:
                        break
                    j += 1
                nuclei.append((k, j))
                k = j + 1
            else:
                k += 1

        if not nuclei:
            continue

        # Determine split indices in `run` between consecutive nuclei
        syl_starts = [0]
        for ni in range(len(nuclei) - 1):
            left_end = nuclei[ni][1]
            right_start = nuclei[ni + 1][0]
            n_cons = right_start - left_end - 1
            if n_cons <= 0:
                split_pos = right_start
            elif n_cons == 1:
                c_item = tagged[run[left_end + 1]]
                # Unreleased stop coda (-p̚/-t̚/-k̚/-ʔ) or velar nasal (ŋ / ng / eng) MUST attach left!
                if c_item[6]:
                    split_pos = right_start
                else:
                    split_pos = left_end + 1
            else:
                # >= 2 intervocalic consonants: keep first coda-capable consonant left, rest onset right
                if tagged[run[left_end + 1]][5]:
                    split_pos = left_end + 2
                else:
                    split_pos = left_end + 1
            syl_starts.append(split_pos)

        for si in range(len(syl_starts)):
            p0 = syl_starts[si]
            p1 = (syl_starts[si + 1] - 1) if si + 1 < len(syl_starts) else (len(run) - 1)
            if p1 >= p0:
                t_s = tagged[run[p0]][0]
                t_e = tagged[run[p1]][1]
                if t_e > t_s + 0.030:
                    syllables.append((t_s, t_e))

    return syllables


def build_seg_v2_targets(
    num_frames: int,
    phone_segs: Sequence[Tuple[float, float, str]],
    syl_segs: Optional[Sequence[Tuple[float, float]]] = None,
    pcm_16k: Optional[np.ndarray] = None,
    alphabet: str = "auto",
    sigma_p_sec: float = 0.0045,
    sigma_s_sec: float = 0.0075,
    has_phone_sup: bool = True,
    has_syl_sup: bool = True,
    has_manner_sup: bool = True,
) -> dict[str, np.ndarray]:
    """
    Build all supervision tensors for `TGrid-Seg 2.0`:
      - `pbnd`:   [T, 2] float32 in [0, 1] (5 ms subframe Gaussian targets at +2.5ms, +7.5ms)
      - `sbnd`:   [T]    float32 in [0, 1] (10 ms syllable boundary Gaussian targets at +5ms)
      - `manner`: [T]    uint8   in 0..7
      - `attr`:   [T, 5] float32 in [0, 1] ([voicing, frication, occlusion, nasality, sonority])
      - `masks`:  [T, 4] uint8   ([pbnd_mask, sbnd_mask, manner_mask, attr_mask])
    """
    from dataset.ipa_manner_map import split_closure_burst

    pbnd = np.zeros((num_frames, 2), dtype=np.float32)
    sbnd = np.zeros((num_frames,), dtype=np.float32)
    manner = np.zeros((num_frames,), dtype=np.uint8)
    attr = np.zeros((num_frames, 5), dtype=np.float32)
    masks = np.zeros((num_frames, 4), dtype=np.uint8)

    if num_frames == 0:
        return {"pbnd": pbnd, "sbnd": sbnd, "manner": manner, "attr": attr, "masks": masks}

    # Filter original phone segments and resolve voiceless stops into STOP_CL + BURST_ASP
    orig_phones: List[Tuple[float, float, str, int]] = []
    resolved: List[Tuple[float, float, str, int]] = []
    for s, e, lbl in phone_segs:
        s_f, e_f = float(s), float(e)
        if e_f <= s_f + 0.002:
            continue
        m, _ = map_phone_to_manner_checked(lbl, alphabet=alphabet)
        orig_phones.append((s_f, e_f, lbl, m))
        if m == NEEDS_CLOSURE_BURST_SPLIT:
            if pcm_16k is not None and e_f - s_f >= 0.020:
                sub, _ = split_closure_burst(pcm_16k, s_f, e_f)
                for ss, se, sm in sub:
                    resolved.append((ss, se, lbl, sm))
            else:
                mid = s_f + 0.55 * (e_f - s_f)
                resolved.append((s_f, mid, lbl, MANNER_STOP_CL))
                resolved.append((mid, e_f, lbl, MANNER_BURST_ASP))
        else:
            resolved.append((s_f, e_f, lbl, m))

    # Fill frame-level manner & 5-dim continuous articulatory attributes aligned to frame centers
    # Frame `f` center = `(f + 0.5) * 0.010` s -> `[s, e)` maps to `[round(s / 0.010), round(e / 0.010))`
    for s, e, lbl, m in resolved:
        f_lo = max(0, int(round(s / 0.010)))
        f_hi = min(num_frames, int(round(e / 0.010)))
        if f_hi <= f_lo and e > s and num_frames > 0:
            mid_t = 0.5 * (s + e)
            f_near = min(num_frames - 1, max(0, int(math.floor(mid_t / 0.010))))
            if abs(mid_t - (f_near + 0.5) * 0.010) <= 0.005 and manner[f_near] == MANNER_SIL:
                f_lo, f_hi = f_near, f_near + 1
        if f_hi <= f_lo:
            continue
        a_vec = map_phone_to_articulatory(lbl, m, alphabet=alphabet)
        manner[f_lo:f_hi] = np.uint8(m)
        attr[f_lo:f_hi] = np.asarray(a_vec, dtype=np.float32)

    # Collect phone boundary times STRICTLY from `orig_phones` (NEVER injecting internal stop `t_burst`!)
    dur_sec = num_frames * 0.010
    phone_bnds: List[float] = []
    for i, (s, e, lbl, m) in enumerate(orig_phones):
        is_sil = m == MANNER_SIL
        if i == 0 and (not is_sil) and 0.015 < s < dur_sec - 0.010:
            phone_bnds.append(s)
        if i + 1 < len(orig_phones):
            ns, ne, nlbl, nm = orig_phones[i + 1]
            next_is_sil = nm == MANNER_SIL
            if is_sil and next_is_sil:
                continue
            if (not is_sil) and (not next_is_sil) and ns > e + 0.015:
                # Unlabeled pause gap between two non-silence phones: emit BOTH end `e` and onset `ns`!
                if 0.010 < e < dur_sec - 0.010:
                    phone_bnds.append(e)
                if 0.010 < ns < dur_sec - 0.010:
                    phone_bnds.append(ns)
            elif is_sil and (not next_is_sil) and ns > e + 0.015:
                if 0.010 < ns < dur_sec - 0.010:
                    phone_bnds.append(ns)
            else:
                if 0.010 < e < dur_sec - 0.010:
                    phone_bnds.append(e)
        elif (not is_sil) and 0.010 < e < dur_sec - 0.010:
            phone_bnds.append(e)

    # Render 5 ms subframe Gaussian phone boundaries
    if has_phone_sup and phone_bnds:
        uniq_bnds = sorted(set(round(tb, 6) for tb in phone_bnds))
        t_sub = (np.arange(num_frames * 2, dtype=np.float64) + 0.5) * 0.005
        p_flat = np.zeros((num_frames * 2,), dtype=np.float32)
        rad = int(np.ceil(3.5 * sigma_p_sec / 0.005)) + 1
        inv_2s2 = 0.5 / (sigma_p_sec * sigma_p_sec)
        for tb in uniq_bnds:
            c = int(round((tb - 0.0025) / 0.005))
            lo = max(0, c - rad)
            hi = min(num_frames * 2, c + rad + 1)
            if hi > lo:
                dt = t_sub[lo:hi] - tb
                g = np.exp(-dt * dt * inv_2s2).astype(np.float32)
                p_flat[lo:hi] = np.maximum(p_flat[lo:hi], g)
        pbnd = p_flat.reshape(num_frames, 2)
        masks[:, 0] = 1

    # Render 10 ms syllable boundaries
    if has_syl_sup and syl_segs:
        syl_bnds: List[float] = []
        for s, e in syl_segs:
            if 0.015 < s < dur_sec - 0.015:
                syl_bnds.append(float(s))
            if 0.015 < e < dur_sec - 0.015:
                syl_bnds.append(float(e))
        if syl_bnds:
            uniq_sbnds = sorted(set(round(tb, 6) for tb in syl_bnds))
            t_10 = (np.arange(num_frames, dtype=np.float64) + 0.5) * 0.010
            rad = int(np.ceil(3.5 * sigma_s_sec / 0.010)) + 1
            inv_2s2 = 0.5 / (sigma_s_sec * sigma_s_sec)
            for tb in uniq_sbnds:
                c = int(round((tb - 0.005) / 0.010))
                lo = max(0, c - rad)
                hi = min(num_frames, c + rad + 1)
                if hi > lo:
                    dt = t_10[lo:hi] - tb
                    g = np.exp(-dt * dt * inv_2s2).astype(np.float32)
                    sbnd[lo:hi] = np.maximum(sbnd[lo:hi], g)
            masks[:, 1] = 1

    if has_manner_sup:
        masks[:, 2] = 1
        masks[:, 3] = 1

    return {
        "pbnd": pbnd,
        "sbnd": sbnd,
        "manner": manner,
        "attr": attr,
        "masks": masks,
    }
