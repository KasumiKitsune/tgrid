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
    ARTICULATORY_ATTR_NAMES_12,
    ARTICULATORY_DIM_V3,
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
    _IPA_CLICK_CHARS,
    _IPA_VD_AFFR_LIGATURES,
    _IPA_VL_AFFR_LIGATURES,
    _STRIP_RE,
    _SYLLABIC_DIACRITICS,
    is_bracketed_nonspeech_token,
    is_oov_or_uncertain_token,
    map_phone_to_manner_checked,
)

# IPA character sets for fine-grained articulatory decomposition (12 dims)
_VD_STOP_CHARS = set("bdgɡɖɟɢɓɗʄɠʛȡ") | _IPA_VD_AFFR_LIGATURES
_VD_FRIC_CHARS = set("vzʒʐʑðɣʁɦʕβʝɮʢ")
_AFFRICATE_FRIC_RELEASE_CHARS = set("sʃʂɕzʒʐʑfɬxθχ")
_GLIDE_CHARS = set("jwɥʋɰy")
_ONGLIDE_CHARS = set("jwɥ")
_CODA_CAPABLE_CHARS = set("mnŋɲɳɴɱlɭrɾɹɻptckqʔ")
_VOICED_CLOSURE_TOKENS = {"bcl", "dcl", "gcl"}
_TIMIT_CLOSURE_TOKENS = {"pcl", "tcl", "kcl", "bcl", "dcl", "gcl"}
_TIMIT_RELEASE_TOKENS = {"p", "t", "k", "ch", "b", "d", "g", "jh"}
_TIMIT_CLOSURE_COMPAT = {
    "pcl": {"p"},
    "tcl": {"t", "ch"},
    "kcl": {"k"},
    "bcl": {"b"},
    "dcl": {"d", "jh"},
    "gcl": {"g"},
}
_NASAL_TILDE = "\u0303"
_VELAR_NASAL_TOKENS = {"ŋ", "ng", "eng"}
_TONE_CHARS = set("˥˦˧˨˩")

# Extended place / manner / vowel-quality sets for 12-dim SegNetV3 articulatory targets
_SIBILANT_CHARS = set("szʃʒʂʐɕʑʦʣʧʤʨʥ")
_SIBILANT_ARPA = {"s", "z", "sh", "zh", "ch", "jh"}
_SIBILANT_PINYIN = {"z", "c", "s", "zh", "ch", "sh", "j", "q", "x"}

_LABIAL_CHARS = set("pbmfvwɥɸβʋɱɓʙⱱʘuoyøœɔʊɵɶɒ")
_LABIAL_ARPA = {"p", "b", "m", "f", "v", "w", "em", "uw", "uh", "ow", "ao", "oy", "aw", "pcl", "bcl"}
_LABIAL_PINYIN = {"b", "p", "m", "f", "w", "u", "o", "ü"}

_CORONAL_CHARS = set("tdnszθðʃʒʂʐɕʑlɭȴrɾɽɹɻɺʈɖɳȶȡȵɗʦʣʧʤʨʥɬɮǀǃǁǂ")
_CORONAL_ARPA = {
    "t", "d", "n", "s", "z", "th", "dh", "sh", "zh", "ch", "jh",
    "l", "el", "r", "er", "axr", "dx", "en", "nx", "tcl", "dcl",
}
_CORONAL_PINYIN = {"d", "t", "n", "l", "z", "c", "s", "zh", "ch", "sh", "r", "j", "q", "x"}

_DORSAL_CHARS = set("kgɡŋxɣcɟɲçʝjɥɰqɢɴχʁʎʟɠʛɫw")
_DORSAL_ARPA = {"k", "g", "ng", "eng", "y", "w", "kcl", "gcl"}
_DORSAL_PINYIN = {"g", "k", "h", "ng", "y", "w", "j", "q", "x"}

_HIGH_VOWEL_CHARS = set("iyɨʉɯuɪʏʊᵻᵿɿʅʮʯ")
_MID_VOWEL_CHARS = set("eøɘɵɤoəɛœɜɞʌɔɚɝ")
_LOW_VOWEL_CHARS = set("aæɐɑɒɶᴀ")
_BACK_VOWEL_CHARS = set("uɯʊoɤɔʌɑɒ")
_FRONT_VOWEL_CHARS = set("iyɪʏeøɛœæɶɿʅʮʯ")
_CENTRAL_VOWEL_CHARS = set("ɨʉɘɵəɜɞɐɚɝᵻᵿᴀa")

_ARPA_HIGH_VOWEL = {"iy": 1.0, "uw": 1.0, "ih": 0.85, "ix": 0.85, "uh": 0.85, "ux": 0.85}
_ARPA_MID_VOWEL = {"ey": 0.55, "ow": 0.55, "eh": 0.40, "ao": 0.40, "ah": 0.45, "ax": 0.50, "ax-h": 0.50, "er": 0.50, "axr": 0.50, "oy": 0.45}
_ARPA_BACK_VOWEL = {"uw": 1.0, "uh": 0.90, "ow": 1.0, "ao": 1.0, "aa": 0.95, "oy": 0.70, "ah": 0.60, "ax": 0.50, "ax-h": 0.50, "er": 0.50, "axr": 0.50, "ux": 0.65, "aw": 0.55}
_ARPA_FRONT_VOWEL = {"iy": 0.0, "ih": 0.05, "ix": 0.25, "ey": 0.05, "eh": 0.10, "ae": 0.10, "ay": 0.25}


def _compute_5_core_articulatory(
    raw: str,
    low: str,
    nfd: str,
    has_devoiced: bool,
    base_low: str,
    manner_id: int,
    alphabet: str,
) -> Tuple[float, float, float, float, float]:
    if manner_id == MANNER_STOP_CL:
        # Voiced stop closure (bcl/dcl/gcl) carries glottal pre-voicing ONLY if not devoiced
        if not has_devoiced and (
            low in _VOICED_CLOSURE_TOKENS or (len(base_low) > 0 and base_low[0] in _VD_STOP_CHARS)
        ):
            return (0.70, 0.0, 1.0, 0.0, 0.08)
        return (0.0, 0.0, 1.0, 0.0, 0.0)

    if manner_id == MANNER_BURST_ASP:
        # Voiceless stop release / affricate burst + aspiration (including ligatures ʦ, ʧ, ʨ and devoiced dz̥, dʒ̥,
        # lateral/velar/dental/uvular affricates tɬ, kx, tθ, qχ; single-letter c/q are affricates ONLY in Pinyin!)
        is_affr = (
            (len(base_low) >= 1 and base_low[0] in (_IPA_VL_AFFR_LIGATURES | _IPA_VD_AFFR_LIGATURES))
            or (len(base_low) >= 2 and any(ch in _AFFRICATE_FRIC_RELEASE_CHARS for ch in base_low[1:]))
        )
        is_pinyin_affr = alphabet == "pinyin" and low in ("q", "c", "j", "z", "zh", "ch")
        if is_affr or is_pinyin_affr or low in ("ch", "ts", "tsh", "tʂ", "tɕ"):
            return (0.0, 0.85, 0.50, 0.0, 0.05)
        return (0.0, 0.65, 0.45, 0.0, 0.05)

    if manner_id == MANNER_FRIC_VL:
        return (0.0, 1.0, 0.0, 0.0, 0.10)

    if manner_id == MANNER_OBS_VD:
        voicing = 0.0 if has_devoiced else 0.90
        base = re.sub(r"[^a-zɡɖɟɢɓɗʄɠʛȡʣʤʥʒʐʑðɣʁɦʕβʝɮʢ]+", "", base_low)
        if (
            low in ("jh", "dz", "dʒ", "dʑ", "dʐ")
            or (len(base) >= 1 and base[0] in _IPA_VD_AFFR_LIGATURES)
            or (len(base) >= 2 and base[0] in _VD_STOP_CHARS and base[1] in _VD_FRIC_CHARS)
        ):
            return (voicing, 0.85, 0.55, 0.0, 0.22)
        if (len(base) > 0 and base[0] in _VD_FRIC_CHARS) or low in ("v", "dh", "z", "zh", "hv"):
            return (voicing, 0.95, 0.0, 0.0, 0.30)
        # True voiced stop (b, d, g, ɡ, ɓ, ɗ, ȡ)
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


def map_phone_to_articulatory_12(
    label: str,
    manner_id: int,
    alphabet: str = "auto",
) -> Tuple[float, ...]:
    """
    Map `(phoneme_label, resolved_manner_id)` to 12 continuous cross-lingual articulatory attributes in [0, 1]:
      0: voicing, 1: frication, 2: occlusion, 3: nasality, 4: sonority,
      5: aspirated, 6: sibilant, 7: labial, 8: coronal, 9: dorsal,
      10: high_vowel, 11: back_vowel
    """
    raw = label.strip()
    if not raw or manner_id == MANNER_SIL or is_bracketed_nonspeech_token(raw):
        return (0.0,) * ARTICULATORY_DIM_V3

    if alphabet in ("arpa", "auto") and "," in raw:
        parts = [p.strip() for p in raw.split(",")]
        if len(parts) >= 2:
            if is_bracketed_nonspeech_token(parts[1]):
                return (0.0,) * ARTICULATORY_DIM_V3
            raw = re.sub(r"[*`_)(\s]+", "", parts[1])

    low = re.sub(r"\d+$", "", raw.lower().replace("*", "").strip())
    nfd = unicodedata.normalize("NFD", raw)
    has_devoiced = any(d in nfd for d in _DEVOICED_DIACRITICS)
    base_low = _STRIP_RE.sub("", unicodedata.normalize("NFD", low))

    core5 = _compute_5_core_articulatory(raw, low, nfd, has_devoiced, base_low, manner_id, alphabet)

    # 5: aspirated (explicit ʰ/ʱ, Pinyin aspirated initials p/t/k/c/ch/q, English voiceless stop releases, glottal h)
    aspirated = 0.0
    if "ʰ" in nfd or "ʱ" in nfd:
        aspirated = 1.0 if manner_id != MANNER_STOP_CL else 0.15
    elif alphabet == "pinyin" and low in ("p", "t", "k", "c", "ch", "q"):
        aspirated = 1.0 if manner_id == MANNER_BURST_ASP else 0.15
    elif alphabet in ("arpa", "timit") and low in ("p", "t", "k", "ch") and manner_id == MANNER_BURST_ASP:
        aspirated = 0.75
    elif low in ("h", "hh", "ɦ", "hv") or (len(base_low) > 0 and base_low[0] in ("h", "ɦ")):
        aspirated = 0.85

    # 6: sibilant
    sibilant = 0.0
    if manner_id in (MANNER_FRIC_VL, MANNER_OBS_VD, MANNER_BURST_ASP):
        if alphabet in ("arpa", "timit") and low in _SIBILANT_ARPA:
            sibilant = 1.0
        elif alphabet == "pinyin" and low in _SIBILANT_PINYIN:
            sibilant = 1.0
        elif any(ch in _SIBILANT_CHARS for ch in base_low):
            sibilant = 1.0

    # 7..9: place features (labial, coronal, dorsal)
    labial = 0.0
    coronal = 0.0
    dorsal = 0.0
    if alphabet in ("arpa", "timit"):
        if low in _LABIAL_ARPA:
            labial = 1.0
        if low in _CORONAL_ARPA:
            coronal = 1.0
        if low in _DORSAL_ARPA:
            dorsal = 1.0
    elif alphabet == "pinyin":
        if low in _LABIAL_PINYIN:
            labial = 1.0
        if low in _CORONAL_PINYIN:
            coronal = 1.0
        if low in _DORSAL_PINYIN:
            dorsal = 1.0
    else:
        if "ʷ" in nfd or any(ch in _LABIAL_CHARS for ch in base_low):
            labial = 1.0 if manner_id != MANNER_VOWEL else 0.85
        if any(ch in _CORONAL_CHARS for ch in base_low):
            coronal = 1.0
        if "ʲ" in nfd or "ˠ" in nfd or any(ch in _DORSAL_CHARS for ch in base_low):
            dorsal = 1.0

    # 10..11: high_vowel & back_vowel (populated for vowels & glides; 0 for obstruents/sil)
    high_v = 0.0
    back_v = 0.0
    if manner_id == MANNER_VOWEL:
        if alphabet in ("arpa", "timit"):
            if low in _ARPA_HIGH_VOWEL:
                high_v = _ARPA_HIGH_VOWEL[low]
            elif low in _ARPA_MID_VOWEL:
                high_v = _ARPA_MID_VOWEL[low]
            else:
                high_v = 0.0
            if low in _ARPA_BACK_VOWEL:
                back_v = _ARPA_BACK_VOWEL[low]
            elif low in _ARPA_FRONT_VOWEL:
                back_v = _ARPA_FRONT_VOWEL[low]
            else:
                back_v = 0.50
        else:
            v_chars = [ch for ch in base_low if ch in (_HIGH_VOWEL_CHARS | _MID_VOWEL_CHARS | _LOW_VOWEL_CHARS)]
            if v_chars:
                h_vals = [
                    1.0 if c in _HIGH_VOWEL_CHARS else (0.45 if c in _MID_VOWEL_CHARS else 0.0)
                    for c in v_chars
                ]
                b_vals = [
                    1.0 if c in _BACK_VOWEL_CHARS else (0.0 if c in _FRONT_VOWEL_CHARS else 0.50)
                    for c in v_chars
                ]
                high_v = float(sum(h_vals) / len(h_vals))
                back_v = float(sum(b_vals) / len(b_vals))
    elif manner_id == MANNER_LIQUID_GLIDE:
        if low in ("w", "ɰ") or (len(base_low) > 0 and base_low[0] in ("w", "ɰ")):
            high_v, back_v = 0.85, 0.90
        elif low in ("y", "j", "ɥ") or (len(base_low) > 0 and base_low[0] in ("j", "ɥ")):
            high_v, back_v = 0.85, 0.05

    return (
        core5[0], core5[1], core5[2], core5[3], core5[4],
        aspirated, sibilant, labial, coronal, dorsal, high_v, back_v,
    )


def map_phone_to_articulatory(
    label: str,
    manner_id: int,
    alphabet: str = "auto",
) -> Tuple[float, float, float, float, float]:
    """
    Backward-compatible 5-dim continuous articulatory attribute mapper for `TGrid-Seg 2.0`:
      `(voicing, frication, occlusion, nasality, sonority)`.
    """
    a12 = map_phone_to_articulatory_12(label, manner_id, alphabet=alphabet)
    return (a12[0], a12[1], a12[2], a12[3], a12[4])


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
    # 8 coarse spectral bands covering 125 Hz .. 7800 Hz
    edges = [2, 5, 10, 18, 30, 48, 74, 100, 126]
    band_pow = np.empty((n_sub, 8), dtype=np.float64)
    for b in range(8):
        band_pow[:, b] = np.mean(spec[:, edges[b] : edges[b + 1]], axis=1)
    # Adaptive noise floor (~-45 dB below utterance p95) avoids -100 dB digital-silence saturation
    p95_pow = float(np.percentile(band_pow, 95)) if band_pow.size > 0 else 1e-6
    floor_pow = max(p95_pow * 3e-5, 1e-8)
    bands_log = 10.0 * np.log10(band_pow + floor_pow)
    # Global broadband energy profile (Parseval-guaranteed monotonic across step edges, zero spectral-splash horns!)
    frame_pow = np.mean(frames * frames, axis=1)
    p95_fp = float(np.percentile(frame_pow, 95)) if frame_pow.size > 0 else 1e-6
    e_lin = np.clip(frame_pow / max(p95_fp, 1e-8), 0.0, 2.0)

    # Zero-bias strictly disjoint symmetric difference centered at `t_i = i * 5.0 ms`:
    # Frame `i-1` covers `[t_i - 10ms, t_i]` and frame `i+1` covers `[t_i, t_i + 10ms]`.
    d1_log = np.zeros_like(bands_log)
    d1_elin = np.zeros_like(e_lin)
    if n_sub >= 3:
        d1_log[1:-1] = np.abs(bands_log[2:] - bands_log[:-2])
        d1_elin[1:-1] = np.abs(e_lin[2:] - e_lin[:-2])

    # Emphasize upper-mid / high-frequency transitions (stop bursts, fricative edges, nasal releases)
    w = np.array([0.8, 1.0, 1.1, 1.2, 1.3, 1.3, 1.2, 1.0], dtype=np.float64)
    raw_log = (d1_log @ w) / float(np.sum(w))
    p95_log = float(np.percentile(raw_log, 95)) if raw_log.size > 0 else 1.0
    p95_elin = float(np.percentile(d1_elin, 95)) if d1_elin.size > 0 else 0.1
    norm_log = raw_log / max(p95_log, 1.5)
    norm_elin = d1_elin / max(p95_elin, 0.10)
    raw = 0.50 * norm_log + 0.50 * norm_elin
    return np.maximum(raw, 0.0).astype(np.float32)


def refine_boundaries_5ms_acoustic(
    segments: List[Tuple[float, float, str]],
    pcm_16k: np.ndarray,
    max_shift_sec: float = 0.020,
    min_seg_dur: float = 0.015,
) -> List[Tuple[float, float, str]]:
    """
    Snap internal boundaries between consecutive IPA teacher segments within `±max_shift_sec`
    to the strongest zero-bias 5 ms acoustic spectral-change peak (Gaussian-weighted around
    the teacher boundary, with 3-point parabolic sub-frame refinement centered at `i * 0.005 s`),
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
        lo_idx = max(1, int(np.floor(lo_t / 0.005)))
        hi_idx = min(n_sub - 2, int(np.ceil(hi_t / 0.005)))
        if hi_idx <= lo_idx:
            continue

        idxs = np.arange(lo_idx, hi_idx + 1, dtype=np.int64)
        # Frame `idx` in compute_5ms_acoustic_change_curve is centered at `idx * 0.005 s`!
        ts = idxs * 0.005
        prior = np.exp(-0.5 * ((ts - t0) / sigma) ** 2)
        scores = flux[idxs] * prior
        best_rel = int(np.argmax(scores))
        best_idx = int(idxs[best_rel])
        if float(flux[best_idx]) >= 0.25:
            t_snap = float(np.clip(best_idx * 0.005, lo_t, hi_t))
            segs[i][1] = t_snap
            segs[i + 1][0] = t_snap

    return [(s, e, lbl) for s, e, lbl in segs if e > s + 0.004]


def _is_timit_closure_release_pair(lbl_a: str, e_a: float, lbl_b: str, s_b: float) -> bool:
    """Return True if `(lbl_a, lbl_b)` is an adjacent TIMIT stop closure + compatible release."""
    if abs(s_b - e_a) > 0.015:
        return False
    la = lbl_a.strip().lower()
    lb = lbl_b.strip().lower()
    compat = _TIMIT_CLOSURE_COMPAT.get(la)
    return compat is not None and lb in compat


def derive_syllables_from_ipa_phones(
    phone_segs: Sequence[Tuple[float, float, str]],
    alphabet: str = "auto",
) -> List[Tuple[float, float]]:
    """
    Derive syllable boundary timestamps from a sequence of IPA / ARPAbet / TIMIT phone segments
    using universal sonority-nucleus grouping + Maximal Onset Principle:
      - Pre-groups TIMIT `(closure, release)` pairs (e.g. `pcl + p`) into a single atomic stop consonant
        so intervocalic stops NEVER split between closure and burst.
      - Preserves `C + on-glide (j/w/ɥ)` complex onsets (Mandarin `m+j`, `l+j`, `k+w`, etc.).
      - Respects Chinese/SE-Asian unreleased codas `-p̚/-t̚/-k̚/-ʔ` and velar nasal codas `-ŋ/-ng/-eng`.
      - Prevents collapsing V–V hiatuses in ARPAbet/TIMIT (diphthongs are already single tokens) and
        in IPA when segments carry distinct tones or are already multi-vowel diphthongs.
    Returns list of `(syl_start_sec, syl_end_sec)`.
    """
    if not phone_segs:
        return []

    # 1. Pre-merge TIMIT closure+release pairs into single atomic consonant segments for syllabification
    merged_segs: List[Tuple[float, float, str]] = []
    idx_raw = 0
    n_raw = len(phone_segs)
    while idx_raw < n_raw:
        s, e, lbl = phone_segs[idx_raw]
        s_f, e_f = float(s), float(e)
        if e_f <= s_f + 1e-5:
            idx_raw += 1
            continue
        if idx_raw + 1 < n_raw:
            ns, ne, nlbl = phone_segs[idx_raw + 1]
            if _is_timit_closure_release_pair(lbl, e_f, nlbl, float(ns)):
                merged_segs.append((s_f, float(ne), nlbl))
                idx_raw += 2
                continue
        merged_segs.append((s_f, e_f, lbl))
        idx_raw += 1

    # 2. Tag each segment with phonological properties
    # Tuple fields:
    #   (s, e, lbl, is_sil, is_nuc, is_coda_pref, is_strict_coda, is_onglide, is_complex_v, tone_sig)
    tagged = []
    is_arpa_like = alphabet in ("arpa", "timit")
    for s, e, lbl in merged_segs:
        m, _ = map_phone_to_manner_checked(lbl, alphabet=alphabet)
        raw_low = lbl.strip().lower()
        low_nodig = re.sub(r"\d+$", "", raw_low.replace("*", "").strip())
        nfd = unicodedata.normalize("NFD", raw_low)
        base_low = _STRIP_RE.sub("", nfd)
        is_sil = (m == MANNER_SIL) or is_oov_or_uncertain_token(lbl)
        is_syl_nasal = (m == MANNER_NASAL) and any(d in nfd for d in _SYLLABIC_DIACRITICS)
        is_nuc = (m == MANNER_VOWEL) or is_syl_nasal
        is_unrel = ("̚" in nfd) or (base_low == "ʔ")
        is_velar_nasal = (
            (m == MANNER_NASAL)
            and (base_low.startswith("ŋ") or low_nodig in _VELAR_NASAL_TOKENS)
        )
        is_strict_coda = is_unrel or is_velar_nasal
        is_onglide = (
            (m == MANNER_LIQUID_GLIDE)
            and (
                (len(base_low) > 0 and base_low[0] in _ONGLIDE_CHARS)
                or low_nodig in ("w", "y", "j", "ɥ")
            )
        )
        is_coda_pref = (
            is_strict_coda
            or (m == MANNER_NASAL and len(base_low) > 0 and base_low[0] in ("ŋ", "m", "n"))
            or (
                len(base_low) > 0
                and base_low[0] in _CODA_CAPABLE_CHARS
                and m in (MANNER_STOP_CL, MANNER_LIQUID_GLIDE)
                and not is_onglide
            )
        )
        # Detect diphthongs/triphthongs already represented as a single multi-letter vowel symbol, or tone marks
        tone_sig = "".join(ch for ch in raw_low if ch in _TONE_CHARS)
        is_complex_v = is_arpa_like or (len(base_low) >= 2)
        tagged.append((
            s, e, lbl, is_sil, is_nuc, is_coda_pref, is_strict_coda, is_onglide, is_complex_v, tone_sig
        ))

    # 3. Split into contiguous speech runs separated by silences (> 40 ms gap)
    runs: List[List[int]] = []
    cur: List[int] = []
    for idx, item in enumerate(tagged):
        s, e, _, is_sil, _, _, _, _, _, _ = item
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
        # 4. Group consecutive monophthong vowel phones into diphthong nuclei ONLY when phonologically valid:
        #    - Never merge ARPAbet/TIMIT vowels (diphthongs are already atomic tokens -> consecutive vowels are hiatus!)
        #    - Never merge if either vowel is already a complex diphthong/triphthong or carries a different tone!
        nuclei: List[Tuple[int, int]] = []
        k = 0
        while k < len(run):
            if tagged[run[k]][4]:
                j = k
                while j + 1 < len(run) and tagged[run[j + 1]][4]:
                    cur_item = tagged[run[j]]
                    nxt_item = tagged[run[j + 1]]
                    if cur_item[8] or nxt_item[8]:
                        break
                    if cur_item[9] and nxt_item[9] and cur_item[9] != nxt_item[9]:
                        break
                    if nxt_item[1] - tagged[run[k]][0] > 0.220:
                        break
                    j += 1
                nuclei.append((k, j))
                k = j + 1
            else:
                k += 1

        if not nuclei:
            continue

        # 5. Determine split indices in `run` between consecutive nuclei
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
                c1 = tagged[run[left_end + 1]]
                c2 = tagged[run[left_end + 2]]
                # Keep `C1 + on-glide (j/w/ɥ)` together as complex onset (Mandarin m+j, l+j, n+w, p+j, k+w)
                # UNLESS C1 is a strict coda (-p̚/-t̚/-k̚/-ʔ or velar nasal ŋ/ng)!
                if n_cons == 2 and c2[7] and not c1[6]:
                    split_pos = left_end + 1
                elif c1[5]:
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


_MONOSYLLABIC_LANGS = frozenset({
    "zh", "yue", "nan", "wuu", "hak", "vi", "th", "canto", "cantonese", "minnan", "hokkien", "wu", "hakka", "mandarin",
})


def resolve_syllable_segments(
    phone_segs: Sequence[Tuple[float, float, str]],
    lexical_syls: Optional[Sequence[Tuple[float, float, ...]]] = None,
    word_segs: Optional[Sequence[Tuple[float, float, ...]]] = None,
    alphabet: str = "auto",
    lang: str = "",
) -> List[Tuple[float, float]]:
    """
    Resolve gold/high-precision syllable boundaries with priority:
      1. Explicit lexical/character syllable tier (`lexical_syls`, e.g. Mandarin/Cantonese/Minnan/Wu/Vi tokens);
      2. Word tier (`word_segs`):
         - For monosyllabic languages (`zh/yue/nan/wuu/hak/vi`), single-syllable word/char tokens are used directly
           (multi-character words are subdivided using `phone_segs` strictly inside the word span!).
         - For polysyllabic languages (`en/fr/de/es/...`), every word boundary is treated as a GUARANTEED
           syllable boundary, and `derive_syllables_from_ipa_phones` runs strictly *within* each word span
           so cross-word codas (`an apple`, `sam1 oi3`) and cross-word hiatuses NEVER merge or mis-split!
      3. Fallback to fixed `derive_syllables_from_ipa_phones`.
    """
    def _clean_iv_list(raw_ivs: Optional[Sequence[Tuple[float, float, ...]]]) -> List[Tuple[float, float, str]]:
        out: List[Tuple[float, float, str]] = []
        if not raw_ivs:
            return out
        for iv in raw_ivs:
            s, e = float(iv[0]), float(iv[1])
            lbl = str(iv[2]).strip() if len(iv) >= 3 else "s"
            if e <= s + 0.025:
                continue
            low = lbl.lower()
            if not lbl or low in ("sil", "[sil]", "sp", "spn", "[spn]", "pau", "h#", "<unk>", "[unk]", "nsn"):
                continue
            if is_bracketed_nonspeech_token(lbl) or is_oov_or_uncertain_token(lbl):
                continue
            out.append((s, e, lbl))
        return out

    clean_lex = _clean_iv_list(lexical_syls)
    if len(clean_lex) >= 2:
        return [(s, e) for s, e, _ in clean_lex]

    clean_words = _clean_iv_list(word_segs)
    if clean_words:
        lang_low = lang.strip().lower()
        syls_out: List[Tuple[float, float]] = []
        for ws, we, wlbl in clean_words:
            # Check if token is a single CJK char or monosyllabic romanization
            cjk_chars = re.findall(r"[\u3400-\u4dbf\u4e00-\u9fff]", wlbl)
            is_single_syl_tok = (
                (len(cjk_chars) == 1)
                or (lang_low in _MONOSYLLABIC_LANGS and len(cjk_chars) == 0 and len(wlbl.split()) == 1)
            )
            if is_single_syl_tok:
                syls_out.append((ws, we))
                continue
            # Otherwise subdivide strictly within [ws, we] using contained phone segments
            sub_phones = [
                (max(float(ps), ws), min(float(pe), we), plbl)
                for ps, pe, plbl in phone_segs
                if min(float(pe), we) - max(float(ps), ws) >= 0.010
            ]
            if sub_phones:
                sub_syls = derive_syllables_from_ipa_phones(sub_phones, alphabet=alphabet)
                if sub_syls:
                    # Snap outer edges to exact lexical word boundaries [ws, we]
                    sub_syls[0] = (ws, sub_syls[0][1])
                    sub_syls[-1] = (sub_syls[-1][0], we)
                    syls_out.extend((a, b) for a, b in sub_syls if b > a + 0.025)
                    continue
            syls_out.append((ws, we))
        if len(syls_out) >= 2:
            return syls_out

    return derive_syllables_from_ipa_phones(phone_segs, alphabet=alphabet)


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


def _render_gaussian_and_dt(
    bnd_times: Sequence[float],
    num_bins: int,
    step_sec: float,
    sigma_sec: float,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Render continuous Gaussian boundary target `[num_bins]` in [0, 1] and normalized sub-bin
    offset `dt` `[num_bins]` in [-1.0, +1.0] where `dt = (t_nearest_bnd - t_bin_center) / (0.5 * step_sec)`.
    """
    prob = np.zeros((num_bins,), dtype=np.float32)
    dt_out = np.zeros((num_bins,), dtype=np.float32)
    if num_bins == 0 or not bnd_times:
        return prob, dt_out

    uniq_bnds = sorted(set(round(float(tb), 6) for tb in bnd_times))
    t_centers = (np.arange(num_bins, dtype=np.float64) + 0.5) * step_sec
    rad = int(np.ceil(3.5 * sigma_sec / step_sec)) + 1
    inv_2s2 = 0.5 / (sigma_sec * sigma_sec)
    half_step = 0.5 * step_sec
    best_dist = np.full((num_bins,), 1e9, dtype=np.float64)

    for tb in uniq_bnds:
        c = int(round((tb - half_step) / step_sec))
        lo = max(0, c - rad)
        hi = min(num_bins, c + rad + 1)
        if hi <= lo:
            continue
        diff = tb - t_centers[lo:hi]  # signed offset: positive if true bnd is after bin center
        g = np.exp(-(diff * diff) * inv_2s2).astype(np.float32)
        prob[lo:hi] = np.maximum(prob[lo:hi], g)

        # Assign exact sub-frame offset dt for bins closest to this boundary (within ±1 bin)
        ad = np.abs(diff)
        closer = (ad < best_dist[lo:hi]) & (g >= 0.35)
        if np.any(closer):
            sub_idx = np.arange(lo, hi, dtype=np.int64)[closer]
            best_dist[sub_idx] = ad[closer]
            dt_out[sub_idx] = np.clip(diff[closer] / half_step, -1.0, 1.0).astype(np.float32)

    return prob, dt_out


def build_seg_v3_targets(
    num_frames: int,
    phone_segs: Sequence[Tuple[float, float, str]],
    syl_segs: Optional[Sequence[Tuple[float, float]]] = None,
    pcm_16k: Optional[np.ndarray] = None,
    alphabet: str = "auto",
    sigma_p_sec: float = 0.0045,
    sigma_b_sec: float = 0.0040,
    sigma_s_sec: float = 0.0075,
    has_phone_sup: bool = True,
    has_syl_sup: bool = True,
    has_manner_sup: bool = True,
    has_kd_sup: bool = False,
) -> dict[str, np.ndarray]:
    """
    Build unified supervision tensors for `TGrid-Seg 3.0` (`SegNetV3-BiGRU-Pro`, 29-dim output):
      - `pbnd`:    [T, 2]  float32 in [0, 1]  (5 ms phone boundaries; TIMIT `cl+rel` MERGED!)
      - `pbnd_dt`: [T, 2]  float32 in [-1, 1] (normalized offset `(t_bnd - t_sub_center) / 2.5 ms`)
      - `burst`:   [T, 2]  float32 in [0, 1]  (5 ms stop release bursts `STOP_CL -> BURST_ASP`!)
      - `sbnd`:    [T]     float32 in [0, 1]  (10 ms syllable boundaries)
      - `sbnd_dt`: [T]     float32 in [-1, 1] (normalized offset `(t_bnd - t_center) / 5.0 ms`)
      - `manner`:  [T]     uint8   in 0..7
      - `attr`:    [T, 12] float32 in [0, 1]  (12-dim cross-lingual articulatory attributes)
      - `masks`:   [T, 6]  uint8   ([pbnd_m, burst_m, sbnd_m, manner_m, attr_m, kd_m])
    Strictly masks spoken OOV / uncertain tokens (`spn`, `[spn]`, `<unk>`, `oov`, `err`) with `mask = 0`!
    """
    from dataset.ipa_manner_map import split_closure_burst

    pbnd = np.zeros((num_frames, 2), dtype=np.float32)
    pbnd_dt = np.zeros((num_frames, 2), dtype=np.float32)
    burst = np.zeros((num_frames, 2), dtype=np.float32)
    sbnd = np.zeros((num_frames,), dtype=np.float32)
    sbnd_dt = np.zeros((num_frames,), dtype=np.float32)
    manner = np.zeros((num_frames,), dtype=np.uint8)
    attr = np.zeros((num_frames, ARTICULATORY_DIM_V3), dtype=np.float32)
    masks = np.zeros((num_frames, 6), dtype=np.uint8)

    if num_frames == 0:
        return {
            "pbnd": pbnd, "pbnd_dt": pbnd_dt, "burst": burst,
            "sbnd": sbnd, "sbnd_dt": sbnd_dt,
            "manner": manner, "attr": attr, "masks": masks,
        }

    # 1. Parse phone segments, separate OOV/uncertain spans, resolve closure-burst splits & collect bursts
    orig_phones: List[Tuple[float, float, str, int, bool]] = []  # (s, e, lbl, manner_raw, is_oov)
    resolved: List[Tuple[float, float, str, int, bool]] = []
    burst_bnds: List[float] = []
    oov_spans: List[Tuple[float, float]] = []

    for s, e, lbl in phone_segs:
        s_f, e_f = float(s), float(e)
        if e_f <= s_f + 0.002:
            continue
        is_oov = is_oov_or_uncertain_token(lbl)
        if is_oov:
            oov_spans.append((s_f, e_f))
            orig_phones.append((s_f, e_f, lbl, MANNER_SIL, True))
            resolved.append((s_f, e_f, lbl, MANNER_SIL, True))
            continue

        m, _ = map_phone_to_manner_checked(lbl, alphabet=alphabet)
        orig_phones.append((s_f, e_f, lbl, m, False))
        if m == NEEDS_CLOSURE_BURST_SPLIT:
            if pcm_16k is not None and e_f - s_f >= 0.020:
                sub, t_burst = split_closure_burst(pcm_16k, s_f, e_f)
                for ss, se, sm in sub:
                    resolved.append((ss, se, lbl, sm, False))
                if t_burst is not None and 0.010 < t_burst < num_frames * 0.010 - 0.010:
                    burst_bnds.append(float(t_burst))
            else:
                mid = s_f + 0.55 * (e_f - s_f)
                resolved.append((s_f, mid, lbl, MANNER_STOP_CL, False))
                resolved.append((mid, e_f, lbl, MANNER_BURST_ASP, False))
        else:
            # Also detect voiced stop release bursts in non-TIMIT corpora for `burst` head supervision
            if (
                m == MANNER_OBS_VD
                and alphabet != "timit"
                and pcm_16k is not None
                and e_f - s_f >= 0.025
            ):
                low_base = _STRIP_RE.sub("", unicodedata.normalize("NFD", lbl.strip().lower()))
                if low_base and low_base[0] in _VD_STOP_CHARS and low_base[0] not in _IPA_VD_AFFR_LIGATURES:
                    _, t_burst = split_closure_burst(pcm_16k, s_f, e_f)
                    if t_burst is not None and 0.010 < t_burst < num_frames * 0.010 - 0.010:
                        burst_bnds.append(float(t_burst))
            resolved.append((s_f, e_f, lbl, m, False))

    # 2. Fill frame-level manner & 12-dim articulatory attributes (aligned to frame centers `(f + 0.5) * 10 ms`)
    for s, e, lbl, m, is_oov in resolved:
        if is_oov:
            continue
        f_lo = max(0, int(round(s / 0.010)))
        f_hi = min(num_frames, int(round(e / 0.010)))
        if f_hi <= f_lo and e > s and num_frames > 0:
            mid_t = 0.5 * (s + e)
            f_near = min(num_frames - 1, max(0, int(math.floor(mid_t / 0.010))))
            if abs(mid_t - (f_near + 0.5) * 0.010) <= 0.005 and manner[f_near] == MANNER_SIL:
                f_lo, f_hi = f_near, f_near + 1
        if f_hi <= f_lo:
            continue
        a12 = map_phone_to_articulatory_12(lbl, m, alphabet=alphabet)
        manner[f_lo:f_hi] = np.uint8(m)
        attr[f_lo:f_hi] = np.asarray(a12, dtype=np.float32)

    # 3. Unify Stop Schema for `pbnd` vs `burst`:
    #    Merge adjacent TIMIT `(closure, release)` pairs into a single primary phone for `pbnd`,
    #    while recording their internal `closure | release` transition as a gold `burst` boundary!
    dur_sec = num_frames * 0.010
    canonical_phones: List[Tuple[float, float, str, int, bool]] = []
    idx_p = 0
    while idx_p < len(orig_phones):
        s, e, lbl, m, is_oov = orig_phones[idx_p]
        if (not is_oov) and idx_p + 1 < len(orig_phones):
            ns, ne, nlbl, nm, n_oov = orig_phones[idx_p + 1]
            if (not n_oov) and _is_timit_closure_release_pair(lbl, e, nlbl, ns):
                t_b = 0.5 * (e + ns)
                if 0.010 < t_b < dur_sec - 0.010:
                    burst_bnds.append(t_b)
                canonical_phones.append((s, ne, nlbl, nm, False))
                idx_p += 2
                continue
        canonical_phones.append((s, e, lbl, m, is_oov))
        idx_p += 1

    # 4. Collect primary phone boundaries from `canonical_phones` (never emitting OOV edge boundaries!)
    phone_bnds: List[float] = []
    for i, (s, e, lbl, m, is_oov) in enumerate(canonical_phones):
        if is_oov:
            continue
        is_sil = m == MANNER_SIL
        if i == 0 and (not is_sil) and 0.015 < s < dur_sec - 0.010:
            phone_bnds.append(s)
        if i + 1 < len(canonical_phones):
            ns, ne, nlbl, nm, n_oov = canonical_phones[i + 1]
            if n_oov:
                continue
            next_is_sil = nm == MANNER_SIL
            if is_sil and next_is_sil:
                continue
            if (not is_sil) and (not next_is_sil) and ns > e + 0.015:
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

    # 5. Render 5 ms phone boundaries + sub-frame offsets & 5 ms burst boundaries
    if has_phone_sup and phone_bnds:
        p_flat, pdt_flat = _render_gaussian_and_dt(phone_bnds, num_frames * 2, 0.005, sigma_p_sec)
        pbnd = p_flat.reshape(num_frames, 2)
        pbnd_dt = pdt_flat.reshape(num_frames, 2)
        masks[:, 0] = 1

    if has_phone_sup and (pcm_16k is not None or alphabet == "timit"):
        if burst_bnds:
            b_flat, _ = _render_gaussian_and_dt(burst_bnds, num_frames * 2, 0.005, sigma_b_sec)
            burst = b_flat.reshape(num_frames, 2)
        masks[:, 1] = 1

    # 6. Render 10 ms syllable boundaries + sub-frame offsets
    if has_syl_sup and syl_segs:
        syl_bnds: List[float] = []
        for s, e in syl_segs:
            if 0.015 < s < dur_sec - 0.015:
                syl_bnds.append(float(s))
            if 0.015 < e < dur_sec - 0.015:
                syl_bnds.append(float(e))
        if syl_bnds:
            sbnd, sbnd_dt = _render_gaussian_and_dt(syl_bnds, num_frames, 0.010, sigma_s_sec)
            masks[:, 2] = 1

    if has_manner_sup:
        masks[:, 3] = 1
        masks[:, 4] = 1
    if has_kd_sup:
        masks[:, 5] = 1

    # 7. Strictly zero ALL supervision masks on spoken OOV / uncertain spans (±1 border frame)!
    for os_t, oe_t in oov_spans:
        f_lo = max(0, int(math.floor(os_t / 0.010)) - 1)
        f_hi = min(num_frames, int(math.ceil(oe_t / 0.010)) + 1)
        if f_hi > f_lo:
            masks[f_lo:f_hi, :] = 0

    return {
        "pbnd": pbnd,
        "pbnd_dt": pbnd_dt,
        "burst": burst,
        "sbnd": sbnd,
        "sbnd_dt": sbnd_dt,
        "manner": manner,
        "attr": attr,
        "masks": masks,
    }
