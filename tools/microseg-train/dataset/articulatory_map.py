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

import re
import unicodedata
from typing import List, Optional, Sequence, Tuple

import numpy as np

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
    map_phone_to_manner_checked,
)

# IPA character sets for fine-grained articulatory decomposition
_VD_STOP_CHARS = set("bdgɡɖɟɢɓɗʄɠʛ")
_VD_FRIC_CHARS = set("vzʒʐʑðɣʁɦʕβʝɮ")
_GLIDE_CHARS = set("jwɥʋɰy")
_CODA_CAPABLE_CHARS = set("mnŋɲɳɴɱlɭrɾɹɻptckqʔ")
_VOICED_CLOSURE_TOKENS = {"bcl", "dcl", "gcl"}
_NASAL_TILDE = "\u0303"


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
    if alphabet in ("arpa", "auto") and "," in raw:
        parts = [p.strip() for p in raw.split(",")]
        if len(parts) >= 2:
            raw = re.sub(r"[*`_)(\s]+", "", parts[1])
    low = re.sub(r"\d+$", "", raw.lower().replace("*", "").strip())
    nfd = unicodedata.normalize("NFD", raw)

    if manner_id == MANNER_SIL:
        return (0.0, 0.0, 0.0, 0.0, 0.0)

    if manner_id == MANNER_STOP_CL:
        # Voiced stop closure (bcl/dcl/gcl) carries glottal pre-voicing
        if low in _VOICED_CLOSURE_TOKENS or (len(nfd) > 0 and nfd[0] in _VD_STOP_CHARS):
            return (0.70, 0.0, 1.0, 0.0, 0.08)
        return (0.0, 0.0, 1.0, 0.0, 0.0)

    if manner_id == MANNER_BURST_ASP:
        # Voiceless stop release / affricate burst + aspiration
        is_affr = len(low) >= 2 and any(ch in "sʃʂɕzʒʐʑf" for ch in low[1:])
        if is_affr or low in ("ch", "ts", "tsh", "tʂ", "tɕ", "q", "c"):
            return (0.0, 0.85, 0.50, 0.0, 0.05)
        return (0.0, 0.65, 0.45, 0.0, 0.05)

    if manner_id == MANNER_FRIC_VL:
        return (0.0, 1.0, 0.0, 0.0, 0.10)

    if manner_id == MANNER_OBS_VD:
        # Distinguish voiced stop vs voiced affricate vs voiced fricative
        base = re.sub(r"[^a-zɡɖɟɢɓɗʄɠʛʒʐʑðɣʁɦʕβʝɮ]+", "", nfd.lower())
        if low in ("jh", "dz", "dʒ", "dʑ", "dʐ") or (
            len(base) >= 2 and base[0] in _VD_STOP_CHARS and base[1] in _VD_FRIC_CHARS
        ):
            return (0.90, 0.85, 0.55, 0.0, 0.22)
        if (len(base) > 0 and base[0] in _VD_FRIC_CHARS) or low in ("v", "dh", "z", "zh", "hv"):
            return (0.90, 0.95, 0.0, 0.0, 0.30)
        # True voiced stop (b, d, g, ɡ, ɓ, ɗ)
        return (0.90, 0.25, 0.75, 0.0, 0.20)

    if manner_id == MANNER_NASAL:
        # Syllabic nasal (m̩, ŋ̍, em, en, eng) has higher sonority
        is_syl_nasal = ("\u0329" in nfd) or ("\u030d" in nfd) or low in ("em", "en", "eng")
        return (1.0, 0.0, 0.65, 1.0, 0.85 if is_syl_nasal else 0.70)

    if manner_id == MANNER_LIQUID_GLIDE:
        is_glide = low in ("w", "y", "j", "ɥ", "ʋ", "ɰ") or (len(nfd) > 0 and nfd[0] in _GLIDE_CHARS)
        if is_glide:
            return (1.0, 0.0, 0.0, 0.0, 0.90)
        return (1.0, 0.05, 0.15, 0.0, 0.82)

    # MANNER_VOWEL
    # Check nasalized vowels (combining tilde \u0303 like ã/ẽ/õ/ɑ̃/ɛ̃/ɔ̃/œ̃ or Minnan -nn)
    is_nasalized = (_NASAL_TILDE in nfd) or low.endswith("nn")
    if is_nasalized:
        return (1.0, 0.0, 0.0, 0.85, 0.95)
    return (1.0, 0.0, 0.0, 0.0, 1.0)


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
    xp = np.pad(pcm_16k.astype(np.float64), (pad, pad + win), mode="constant")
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
    # Normalize robustly by 95th percentile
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
        # Only refine contiguous / near-contiguous boundaries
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
    Derive syllable boundary timestamps from a sequence of IPA phone segments using universal
    sonority-nucleus grouping + Maximal Onset Principle (respecting Chinese/SE-Asian unreleased
    codas `-p̚/-t̚/-k̚/-ʔ` and nasal codas `-m/-n/-ŋ`).
    Returns list of `(syl_start_sec, syl_end_sec)`.
    """
    if not phone_segs:
        return []

    # Tag each segment as silence, nucleus (vowel / syllabic nasal), or consonant
    tagged = []
    for s, e, lbl in phone_segs:
        m, _ = map_phone_to_manner_checked(lbl, alphabet=alphabet)
        nfd = unicodedata.normalize("NFD", lbl.strip())
        is_sil = m == MANNER_SIL
        is_syl_nasal = (m == MANNER_NASAL) and ("\u0329" in nfd or "\u030d" in nfd)
        is_nuc = (m == MANNER_VOWEL) or is_syl_nasal
        is_unrel = ("̚" in nfd) or nfd.startswith("ʔ")
        is_coda_pref = is_unrel or (m == MANNER_NASAL and len(nfd) > 0 and nfd[0] in ("ŋ", "m", "n"))
        tagged.append((s, e, lbl, is_sil, is_nuc, is_coda_pref))

    # Split into contiguous speech runs separated by silences (> 25 ms)
    runs: List[List[int]] = []
    cur: List[int] = []
    for idx, item in enumerate(tagged):
        s, e, _, is_sil, _, _ = item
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
        # Group consecutive vowel phones into diphthong/triphthong nuclei (unless > 280 ms)
        nuclei: List[Tuple[int, int]] = []  # (start_pos_in_run, end_pos_in_run inclusive)
        k = 0
        while k < len(run):
            if tagged[run[k]][4]:
                j = k
                while j + 1 < len(run) and tagged[run[j + 1]][4]:
                    # Don't merge across an absurdly long vowel hiatus (> 260 ms)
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
                # Unreleased stop coda (-p̚/-t̚/-k̚/-ʔ) or velar nasal ŋ attaches left; otherwise maximal onset right
                if c_item[5] and (c_item[2].startswith("ŋ") or "̚" in unicodedata.normalize("NFD", c_item[2]) or c_item[2].startswith("ʔ")):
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

    # Resolve voiceless stops into STOP_CL + BURST_ASP if pcm_16k is provided
    resolved: List[Tuple[float, float, str, int]] = []
    for s, e, lbl in phone_segs:
        if e <= s + 0.002:
            continue
        m, _ = map_phone_to_manner_checked(lbl, alphabet=alphabet)
        if m == NEEDS_CLOSURE_BURST_SPLIT:
            if pcm_16k is not None and e - s >= 0.020:
                sub, _ = split_closure_burst(pcm_16k, s, e)
                for ss, se, sm in sub:
                    resolved.append((ss, se, lbl, sm))
            else:
                mid = s + 0.55 * (e - s)
                resolved.append((s, mid, lbl, MANNER_STOP_CL))
                resolved.append((mid, e, lbl, MANNER_BURST_ASP))
        else:
            resolved.append((s, e, lbl, m))

    # Fill frame-level manner & 5-dim continuous articulatory attributes
    for s, e, lbl, m in resolved:
        f_lo = max(0, int(np.floor(s / 0.010)))
        f_hi = min(num_frames, int(np.ceil(e / 0.010)))
        if f_hi <= f_lo:
            continue
        a_vec = map_phone_to_articulatory(lbl, m, alphabet=alphabet)
        manner[f_lo:f_hi] = np.uint8(m)
        attr[f_lo:f_hi] = np.asarray(a_vec, dtype=np.float32)

    # Collect phone boundary times (excluding outer 0.0 / end edges unless speech starts/ends inside)
    dur_sec = num_frames * 0.010
    phone_bnds: List[float] = []
    for i, (s, e, lbl, m) in enumerate(resolved):
        if i == 0 and m != MANNER_SIL and s > 0.015:
            phone_bnds.append(s)
        if e > 0.010 and e < dur_sec - 0.010:
            # Emit boundary if next segment differs or is separated
            if i + 1 < len(resolved):
                ns, ne, nlbl, nm = resolved[i + 1]
                if not (m == MANNER_SIL and nm == MANNER_SIL):
                    phone_bnds.append(e)
            elif m != MANNER_SIL:
                phone_bnds.append(e)

    # Render 5 ms subframe Gaussian phone boundaries
    if has_phone_sup and phone_bnds:
        t_sub = (np.arange(num_frames * 2, dtype=np.float64) + 0.5) * 0.005
        p_flat = np.zeros((num_frames * 2,), dtype=np.float32)
        rad = int(np.ceil(3.5 * sigma_p_sec / 0.005)) + 1
        inv_2s2 = 0.5 / (sigma_p_sec * sigma_p_sec)
        for tb in phone_bnds:
            c = int(round(tb / 0.005))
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
            if s > 0.015 and s < dur_sec - 0.015:
                syl_bnds.append(s)
            if e > 0.015 and e < dur_sec - 0.015:
                syl_bnds.append(e)
        if syl_bnds:
            t_10 = (np.arange(num_frames, dtype=np.float64) + 0.5) * 0.010
            rad = int(np.ceil(3.5 * sigma_s_sec / 0.010)) + 1
            inv_2s2 = 0.5 / (sigma_s_sec * sigma_s_sec)
            for tb in syl_bnds:
                c = int(round(tb / 0.010))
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
