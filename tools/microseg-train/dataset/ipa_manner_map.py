"""
Language-agnostic IPA / ARPAbet / TIMIT / Pinyin -> 8 acoustic manner classes,
plus Auto Closure-Burst Sub-Segmentation and Temporal Gaussian Soft Label builder.

8 Manner Classes:
  0: SIL          - silence, noise, breath, paper rustle, mic pop
  1: STOP_CL      - stop/affricate closure hold, glottal stop, unreleased coda [-p̚, -t̚, -k̚, -ʔ]
  2: BURST_ASP    - stop/affricate release burst & aspiration (VOT)
  3: FRIC_VL      - voiceless fricatives & sibilants [f, s, ʂ, ɕ, ʃ, x, h, ɬ, θ, ç]
  4: OBS_VD       - voiced stops, voiced fricatives, voiced affricates [b, d, g, v, z, ʒ, ɦ, ...]
  5: NASAL        - nasal consonants & syllabic nasals [m, n, ɳ, ɲ, ŋ, m̩, n̩, ŋ̍]
  6: LIQUID_GLIDE - liquids, flaps, taps, glides [l, ɹ, ɻ, ɾ, j, w, ɥ]
  7: VOWEL        - vowels & non-nasal syllabic sonorants
"""
from __future__ import annotations

import re
import unicodedata
from typing import List, Optional, Tuple
import numpy as np

MANNER_SIL = 0
MANNER_STOP_CL = 1
MANNER_BURST_ASP = 2
MANNER_FRIC_VL = 3
MANNER_OBS_VD = 4
MANNER_NASAL = 5
MANNER_LIQUID_GLIDE = 6
MANNER_VOWEL = 7

# Special internal marker returned by map_phone_to_manner when a voiceless stop/affricate
# should be split into STOP_CL + BURST_ASP via acoustic burst detection
NEEDS_CLOSURE_BURST_SPLIT = -1

_NON_SPEECH_MARKERS = {
    "", "sil", "sp", "spn", "nsn", "pau", "h#", "epi", "#", "eps", "pad",
    "noise", "breath", "breathing", "laughter", "laugh", "cough",
    "music", "unk", "oov", "none", "del", "err", "err'",
    "sigh", "sneeze", "yawn", "click", "inaudible",
    "sil0", "sil1", "sil2",
}

# Spoken out-of-vocabulary / uncertain tokens that represent REAL speech (not silence)
# and should be masked out (mask=0) in v3 supervision rather than trained as MANNER_SIL!
_OOV_UNCERTAIN_TOKENS = {
    "spn", "[spn]", "<spn>", "unk", "[unk]", "<unk>",
    "oov", "[oov]", "<oov>", "err", "err'", "[err]", "<err>",
}

_SIL_TOKENS = {
    "", "sil", "[sil]", "sp", "spn", "[spn]", "nsn", "[nsn]", "pau", "h#", "epi", "#",
    "<sil>", "<eps>", "<s>", "</s>", "<unk>", "[unk]", "<sp>", "<spn>", "<nsn>",
    "noise", "[noise]", "<noise>", "breath", "[breath]", "<breath>",
    "laughter", "[laughter]", "<laughter>", "cough", "[cough]", "<cough>",
    "music", "[music]", "<music>", "unk", "oov", "none", "err", "err'",
    "sil0", "sil1", "sil2",
}

# TIMIT explicit closure tokens! (TIMIT already separates closures!)
_TIMIT_CLOSURES = {"pcl", "tcl", "kcl", "bcl", "dcl", "gcl", "q"}
_TIMIT_VL_RELEASES = {"p", "t", "k", "ch"}
_TIMIT_VD_RELEASES = {"b", "d", "g", "jh"}

# ARPAbet / CMUbet (L2-ARCTIC, TIMIT, MFA English)
_ARPA_VL_STOP_AFFR = {"p", "t", "k", "ch"}
_ARPA_VD_OBS = {"b", "d", "g", "jh", "v", "dh", "z", "zh"}
_ARPA_VL_FRIC = {"f", "th", "s", "sh", "hh", "h"}
_ARPA_NASAL = {"m", "n", "ng", "em", "en", "eng", "nx"}
_ARPA_LIQUID_GLIDE = {"l", "el", "r", "w", "y", "dx", "er", "axr"}
_ARPA_VOWEL = {
    "aa", "ae", "ah", "ao", "aw", "ax", "ax-h", "ay", "eh", "ey",
    "ih", "ix", "iy", "ow", "oy", "uh", "uw", "ux",
}

# Mandarin Pinyin initials / finals (AISHELL-3 / forced-alignment-chinese / THCHS-30)
_PINYIN_VL_STOP_AFFR = {"b", "p", "d", "t", "g", "k", "j", "q", "zh", "ch", "z", "c"}
_PINYIN_VL_FRIC = {"f", "h", "x", "sh", "s"}
_PINYIN_NASAL = {"m", "n", "ng"}
_PINYIN_LIQUID_GLIDE = {"l", "r", "y", "w"}

# IPA sets (by base character / prefix)
# Includes IPA affricate ligatures (ʦ ʧ ʨ / ʣ ʤ ʥ), Sinological alveolo-palatals (ȶ ȡ ȵ ȴ),
# epiglottals (ʡ ʜ ʢ), rare flaps/trills (ɺ ⱱ ʙ), and clicks (ǀ ǃ ǁ ǂ ʘ).
_IPA_VL_AFFR_LIGATURES = set("ʦʧʨ")
_IPA_VD_AFFR_LIGATURES = set("ʣʤʥ")
_IPA_CLICK_CHARS = set("ǀǃǁǂʘ")
_IPA_VL_STOP_CHARS = set("ptckqʈȶʡ") | _IPA_VL_AFFR_LIGATURES | _IPA_CLICK_CHARS
_IPA_GLOTTAL_OR_UNRELEASED = {"ʔ", "p̚", "t̚", "k̚", "q̚", "c̚"}
_IPA_VD_STOP_CHARS = set("bdgɡɖɟɢɓɗʄɠʛȡ") | _IPA_VD_AFFR_LIGATURES
_IPA_VD_FRIC_CHARS = set("vzʒʐʑðɣʁɦʕβʝɮʢ")
_IPA_VD_OBS_CHARS = _IPA_VD_STOP_CHARS | _IPA_VD_FRIC_CHARS
_IPA_VL_FRIC_CHARS = set("fsʃʂɕxχhθçɬɸħɧʍʜ")
_IPA_NASAL_CHARS = set("mnŋɲɳɴɱȵ")
_IPA_LIQUID_GLIDE_CHARS = set("lɭʎʟɫȴrɾɽɹɻʀɺⱱʙjwɥʋɰ")
_IPA_VOWEL_CHARS = set("aeiouyɑɒæɐəɚɛɜɝɞɪɨɯɵøœɶʉʊʌɔʏɤɿʅᴀᴇɪᴏᴜʮʯ\u1d7b\u1d7f")

# Combining voiceless diacritics: U+0325 (ring below, e.g. b̥, m̥) & U+030A (ring above, e.g. ɡ̊, ŋ̊)
_DEVOICED_DIACRITICS = ("\u0325", "\u030a")
_SYLLABIC_DIACRITICS = ("\u0329", "\u030d")

_STRIP_RE = re.compile(
    r"[\dˈˌːˑ̟̠̹̜̘̙̝̞̃̌̂́̀̄̆̈̽\u0325\u030a\u0329\u030d̯̪̺̻̼ʼʰʱʷʲˠˤ̚˞ʵᵊ͜͡˥˦˧˨˩⁰¹²³⁴⁵˘]+"
)


def is_oov_or_uncertain_token(raw: str) -> bool:
    """Return True if `raw` is a spoken OOV / uncertain marker (`spn`, `[spn]`, `<unk>`, `oov`, `err`)."""
    s = raw.strip().lower()
    if not s:
        return False
    if s in _OOV_UNCERTAIN_TOKENS:
        return True
    if len(s) >= 2 and ((s[0] == "[" and s[-1] == "]") or (s[0] == "<" and s[-1] == ">")):
        inner = s[1:-1].strip()
        if inner.startswith(("spn", "unk", "oov", "err")):
            return True
    return False


# Canonical 12-dim cross-lingual articulatory attribute names for SegNetV3
ARTICULATORY_ATTR_NAMES_12: Tuple[str, ...] = (
    "voicing",
    "frication",
    "occlusion",
    "nasality",
    "sonority",
    "aspirated",
    "sibilant",
    "labial",
    "coronal",
    "dorsal",
    "high_vowel",
    "back_vowel",
)
ARTICULATORY_DIM_V3: int = 12


def map_phone_to_articulatory_12(
    label: str,
    manner_id: Optional[int] = None,
    alphabet: str = "auto",
) -> Tuple[float, ...]:
    """Convenience re-export of the 12-dim cross-lingual articulatory mapper from `articulatory_map`."""
    from dataset.articulatory_map import map_phone_to_articulatory_12 as _impl

    if manner_id is None:
        m, _ = map_phone_to_manner_checked(label, alphabet=alphabet)
        manner_id = MANNER_BURST_ASP if m == NEEDS_CLOSURE_BURST_SPLIT else m
    return _impl(label, manner_id, alphabet=alphabet)


def is_bracketed_nonspeech_token(raw: str) -> bool:
    """Return True if `raw` is a `<...>` or `[...]` non-speech / unknown marker."""
    s = raw.strip()
    if len(s) >= 2 and s[0] == "<" and s[-1] == ">":
        return True
    if len(s) >= 2 and s[0] == "[" and s[-1] == "]":
        inner = s[1:-1].strip().lower()
        if not inner or inner in _NON_SPEECH_MARKERS or inner in ("s", "/s"):
            return True
        if inner.startswith(("sil", "noise", "unk", "spn", "nsn", "laugh", "cough", "breath", "music")):
            return True
    return False


def map_phone_to_manner_checked(label: str, alphabet: str = "auto") -> Tuple[int, bool]:
    """
    Map a phoneme symbol (TIMIT, ARPAbet, IPA, or Mandarin Pinyin) to:
      (manner_id, matched_explicitly)
    where manner_id is 0..7 or -1 (NEEDS_CLOSURE_BURST_SPLIT for voiceless stop/affricate).
    """
    raw = label.strip()
    if not raw:
        return MANNER_SIL, True

    # 1. Prioritize `<...>` and `[...]` non-speech / unknown markers BEFORE stripping punctuation!
    if is_bracketed_nonspeech_token(raw):
        return MANNER_SIL, False

    # L2-ARCTIC manual mispronunciation annotation format: "CPL,PPL,err_type"
    if alphabet in ("arpa", "auto") and "," in raw:
        parts = [p.strip() for p in raw.split(",")]
        if len(parts) >= 2:
            actual_raw = parts[1].strip()
            if is_bracketed_nonspeech_token(actual_raw):
                return MANNER_SIL, False
            actual = re.sub(r"[*`_)(\s]+", "", actual_raw)
            if not actual or actual.lower() in _NON_SPEECH_MARKERS:
                return MANNER_SIL, True
            raw = actual

    if is_bracketed_nonspeech_token(raw):
        return MANNER_SIL, False

    if alphabet in ("arpa", "timit"):
        raw = re.sub(r"[*`_)(\s]+", "", raw)
    else:
        raw = raw.replace("*", "").strip()
    low = raw.lower()
    if not raw or low in _SIL_TOKENS or low in _NON_SPEECH_MARKERS:
        return MANNER_SIL, True

    # TIMIT explicit closures & releases
    if alphabet == "timit":
        if low in _TIMIT_CLOSURES:
            return MANNER_STOP_CL, True
        if low in _TIMIT_VL_RELEASES:
            return MANNER_BURST_ASP, True
        if low in _TIMIT_VD_RELEASES:
            return MANNER_OBS_VD, True
        if low == "hv":
            return MANNER_OBS_VD, True
        if low == "dx":
            return MANNER_LIQUID_GLIDE, True

    # Strip stress / tone digits for ARPAbet & Pinyin (e.g., AA1 -> aa, ER0 -> er)
    low_nodig = re.sub(r"\d+$", "", low)

    if alphabet in ("timit", "arpa"):
        if low_nodig in _ARPA_VL_STOP_AFFR:
            return NEEDS_CLOSURE_BURST_SPLIT, True
        if low_nodig in _ARPA_VD_OBS:
            return MANNER_OBS_VD, True
        if low_nodig in _ARPA_VL_FRIC:
            return MANNER_FRIC_VL, True
        if low_nodig in _ARPA_NASAL:
            return MANNER_NASAL, True
        if low_nodig in _ARPA_LIQUID_GLIDE:
            return MANNER_LIQUID_GLIDE, True
        if low_nodig in _ARPA_VOWEL:
            return MANNER_VOWEL, True
        return MANNER_SIL, False

    if alphabet == "pinyin":
        if low_nodig in _PINYIN_VL_STOP_AFFR:
            return NEEDS_CLOSURE_BURST_SPLIT, True
        if low_nodig in _PINYIN_VL_FRIC:
            return MANNER_FRIC_VL, True
        if low_nodig in _PINYIN_NASAL:
            return MANNER_NASAL, True
        if low_nodig in _PINYIN_LIQUID_GLIDE:
            return MANNER_LIQUID_GLIDE, True
        if low_nodig and low_nodig[0] in "aeiouvü":
            return MANNER_VOWEL, True
        return MANNER_SIL, False

    # IPA / Auto mode
    nfd = unicodedata.normalize("NFD", raw)
    has_devoiced = any(d in nfd for d in _DEVOICED_DIACRITICS)
    has_syllabic = any(d in nfd for d in _SYLLABIC_DIACRITICS)

    base = _STRIP_RE.sub("", nfd)

    if "̚" in nfd or base == "ʔ":
        return MANNER_STOP_CL, True

    if has_syllabic:
        base_core = base.lstrip("ʔ")
        if base_core and base_core[0] in _IPA_NASAL_CHARS:
            return MANNER_NASAL, True
        return MANNER_VOWEL, True

    if alphabet != "ipa" and not has_devoiced and (
        raw.isupper()
        or (
            len(low_nodig) >= 2
            and low_nodig in (
                _ARPA_VOWEL | _ARPA_VL_FRIC | _ARPA_VD_OBS | _ARPA_VL_STOP_AFFR | _ARPA_NASAL | _ARPA_LIQUID_GLIDE
            )
        )
    ):
        if low_nodig in _ARPA_VL_STOP_AFFR:
            return NEEDS_CLOSURE_BURST_SPLIT, True
        if low_nodig in _ARPA_VD_OBS:
            return MANNER_OBS_VD, True
        if low_nodig in _ARPA_VL_FRIC:
            return MANNER_FRIC_VL, True
        if low_nodig in _ARPA_NASAL:
            return MANNER_NASAL, True
        if low_nodig in _ARPA_LIQUID_GLIDE:
            return MANNER_LIQUID_GLIDE, True
        if low_nodig in _ARPA_VOWEL:
            return MANNER_VOWEL, True

    if not base:
        return MANNER_SIL, True

    if base.startswith("ʔ") and len(base) >= 2:
        base = base.lstrip("ʔ")
        if not base:
            return MANNER_STOP_CL, True

    ch = base[0]

    if ch in _IPA_NASAL_CHARS and len(base) >= 2 and base[1] in (_IPA_VD_OBS_CHARS | _IPA_VL_STOP_CHARS):
        if base[1] in _IPA_VL_STOP_CHARS or (base[1] in _IPA_VD_STOP_CHARS and has_devoiced):
            return NEEDS_CLOSURE_BURST_SPLIT, True
        if base[1] in _IPA_VD_FRIC_CHARS and has_devoiced:
            return MANNER_FRIC_VL, True
        return MANNER_OBS_VD, True

    if ch in _IPA_VL_STOP_CHARS:
        return NEEDS_CLOSURE_BURST_SPLIT, True
    if ch in _IPA_VD_STOP_CHARS:
        if has_devoiced:
            return NEEDS_CLOSURE_BURST_SPLIT, True
        return MANNER_OBS_VD, True
    if ch in _IPA_VD_FRIC_CHARS:
        if has_devoiced:
            return MANNER_FRIC_VL, True
        return MANNER_OBS_VD, True
    if ch in _IPA_VL_FRIC_CHARS:
        return MANNER_FRIC_VL, True
    if ch in _IPA_NASAL_CHARS:
        return MANNER_NASAL, True
    if ch in _IPA_LIQUID_GLIDE_CHARS:
        return MANNER_LIQUID_GLIDE, True
    if ch in _IPA_VOWEL_CHARS:
        return MANNER_VOWEL, True
    return MANNER_SIL, False


def map_phone_to_manner(label: str, alphabet: str = "auto") -> int:
    cls, _ = map_phone_to_manner_checked(label, alphabet=alphabet)
    return cls


def split_closure_burst(
    x_16k: np.ndarray,
    t_start: float,
    t_end: float,
) -> Tuple[List[Tuple[float, float, int]], Optional[float]]:
    dur = t_end - t_start
    if dur < 0.020:
        return [(t_start, t_end, MANNER_BURST_ASP)], None

    s0 = max(0, int(round(t_start * 16000.0)))
    s1 = min(len(x_16k), int(round(t_end * 16000.0)))
    seg = x_16k[s0:s1].astype(np.float64)
    if len(seg) < 160:
        return [(t_start, t_end, MANNER_BURST_ASP)], None

    step = 40
    win = 80
    diff = np.diff(seg, prepend=seg[0])
    n_pos = max(1, (len(seg) - win) // step + 1)
    hf_db = np.empty(n_pos, dtype=np.float64)
    for i in range(n_pos):
        sl = diff[i * step : i * step + win]
        hf_db[i] = 10.0 * np.log10(np.mean(sl * sl) + 1e-10)

    if n_pos < 4:
        return [(t_start, t_end, MANNER_BURST_ASP)], None

    delta_hf = np.zeros(n_pos, dtype=np.float64)
    delta_hf[2:] = hf_db[2:] - np.minimum(hf_db[:-2], hf_db[1:-1])

    lo_i = max(1, int(0.10 * n_pos))
    hi_i = max(lo_i + 1, int(0.90 * n_pos))
    best_rel = int(np.argmax(delta_hf[lo_i:hi_i])) + lo_i
    best_jump = float(delta_hf[best_rel])

    pre_min = float(np.min(hf_db[:best_rel]))
    post_max = float(np.max(hf_db[best_rel:]))

    if best_jump >= 6.0 and (post_max - pre_min) >= 8.0:
        t_burst = t_start + (best_rel * step) / 16000.0
        if t_burst - t_start >= 0.010 and t_end - t_burst >= 0.008:
            return [(t_start, t_burst, MANNER_STOP_CL), (t_burst, t_end, MANNER_BURST_ASP)], t_burst

    seg_rms_db = 10.0 * np.log10(np.mean(seg * seg) + 1e-10)
    if seg_rms_db < -42.0 or (post_max - pre_min) < 5.0 and float(np.max(hf_db)) < -38.0:
        return [(t_start, t_end, MANNER_STOP_CL)], None

    return [(t_start, t_end, MANNER_BURST_ASP)], None


def build_frame_targets(
    num_frames: int,
    x_16k: np.ndarray,
    phones: List[Tuple[float, float, str]],
    syllables: Optional[List[Tuple[float, float, str]]] = None,
    alphabet: str = "auto",
    sigma_phone_ms: float = 6.0,
    sigma_syl_ms: float = 10.0,
    has_phone_tier: bool = True,
) -> dict[str, np.ndarray]:
    manner = np.zeros((num_frames,), dtype=np.int64)
    manner_mask = np.ones((num_frames,), dtype=np.float32) if has_phone_tier else np.zeros((num_frames,), dtype=np.float32)
    pbnd = np.zeros((num_frames, 2), dtype=np.float32)
    pbnd_mask = np.ones((num_frames, 2), dtype=np.float32) if has_phone_tier else np.zeros((num_frames, 2), dtype=np.float32)
    sbnd = np.zeros((num_frames,), dtype=np.float32)
    sbnd_mask = np.zeros((num_frames,), dtype=np.float32)
    vad = np.zeros((num_frames,), dtype=np.float32)
    vad_mask = np.ones((num_frames,), dtype=np.float32)

    if num_frames == 0:
        return dict(
            manner=manner, manner_mask=manner_mask,
            pbnd=pbnd, pbnd_mask=pbnd_mask,
            sbnd=sbnd, sbnd_mask=sbnd_mask,
            vad=vad, vad_mask=vad_mask,
        )

    t_10ms = (np.arange(num_frames, dtype=np.float64) * 0.010) + 0.005
    t_5ms = (np.arange(num_frames * 2, dtype=np.float64) * 0.005) + 0.0025

    expanded_segs: List[Tuple[float, float, int, bool]] = []
    phone_bnds: List[float] = []

    if has_phone_tier and phones:
        valid_phones = [(ts, te, lbl) for ts, te, lbl in phones if te > ts]
        dur_sec = num_frames * 0.010
        for idx_p, (ts, te, lbl) in enumerate(valid_phones):
            cls = map_phone_to_manner(lbl, alphabet=alphabet)
            nfd_lbl = unicodedata.normalize("NFD", lbl.strip())
            is_syl_nasal = (cls == MANNER_NASAL) and any(d in nfd_lbl for d in _SYLLABIC_DIACRITICS)
            if cls == NEEDS_CLOSURE_BURST_SPLIT:
                sub_segs, _t_burst = split_closure_burst(x_16k, ts, te)
                for ss, se, sc in sub_segs:
                    expanded_segs.append((ss, se, sc, False))
            else:
                expanded_segs.append((ts, te, cls, cls == MANNER_VOWEL or is_syl_nasal))

            if idx_p == 0 and cls != MANNER_SIL and ts > 0.005:
                phone_bnds.append(ts)
            if idx_p + 1 < len(valid_phones):
                nts, _, nlbl = valid_phones[idx_p + 1]
                ncls = map_phone_to_manner(nlbl, alphabet=alphabet)
                if not (cls == MANNER_SIL and ncls == MANNER_SIL):
                    if te > 0.005 and te < dur_sec - 0.005:
                        phone_bnds.append(te)
                    if cls != MANNER_SIL and ncls != MANNER_SIL and nts > te + 0.015 and nts < dur_sec - 0.005:
                        phone_bnds.append(nts)
            elif cls != MANNER_SIL and te < dur_sec - 0.005:
                phone_bnds.append(te)

        for (ts, te, cls, _) in expanded_segs:
            f0 = max(0, int(round(ts / 0.010)))
            f1 = min(num_frames, int(round(te / 0.010)))
            if f1 > f0:
                manner[f0:f1] = cls
                if cls != MANNER_SIL:
                    vad[f0:f1] = 1.0

        if phone_bnds:
            b_arr = np.unique(np.round(np.array(phone_bnds, dtype=np.float64), 4))
            sig_p = sigma_phone_ms / 1000.0
            inv_2sig2 = 1.0 / (2.0 * sig_p * sig_p)
            pb_flat = np.zeros((num_frames * 2,), dtype=np.float32)
            rad = int(np.ceil(3.5 * sig_p / 0.005)) + 1
            for tb in b_arr:
                c_idx = int(round((tb - 0.0025) / 0.005))
                lo = max(0, c_idx - rad)
                hi = min(num_frames * 2, c_idx + rad + 1)
                if hi > lo:
                    dt = t_5ms[lo:hi] - tb
                    g = np.exp(-(dt * dt) * inv_2sig2).astype(np.float32)
                    pb_flat[lo:hi] = np.maximum(pb_flat[lo:hi], g)
            pbnd = pb_flat.reshape(num_frames, 2)

    syl_bnds: List[float] = []
    if syllables:
        sbnd_mask[:] = 1.0
        for (ts, te, lbl) in syllables:
            if te <= ts or not lbl.strip():
                continue
            if ts > 0.005:
                syl_bnds.append(ts)
            if te < num_frames * 0.010 - 0.005:
                syl_bnds.append(te)
            if not has_phone_tier:
                f0 = max(0, int(round(ts / 0.010)))
                f1 = min(num_frames, int(round(te / 0.010)))
                if f1 > f0:
                    vad[f0:f1] = 1.0
    elif has_phone_tier and expanded_segs:
        sbnd_mask[:] = 1.0
        vowel_indices = [i for i, (_, _, _, is_nuc) in enumerate(expanded_segs) if is_nuc]
        for vi_idx in range(len(vowel_indices)):
            cur_v = vowel_indices[vi_idx]
            if vi_idx == 0:
                j = cur_v
                while j > 0 and expanded_segs[j - 1][2] != MANNER_SIL:
                    j -= 1
                if expanded_segs[j][0] > 0.005:
                    syl_bnds.append(expanded_segs[j][0])
            else:
                prev_v = vowel_indices[vi_idx - 1]
                inter = list(range(prev_v + 1, cur_v))
                if not inter:
                    syl_bnds.append(expanded_segs[cur_v][0])
                else:
                    sil_pos = [idx for idx in inter if expanded_segs[idx][2] == MANNER_SIL]
                    if sil_pos:
                        onset_idx = sil_pos[-1] + 1
                        if onset_idx < len(expanded_segs):
                            syl_bnds.append(expanded_segs[onset_idx][0])
                    else:
                        onset_idx = cur_v - 1
                        if (
                            expanded_segs[onset_idx][2] == MANNER_BURST_ASP
                            and onset_idx - 1 > prev_v
                            and expanded_segs[onset_idx - 1][2] == MANNER_STOP_CL
                        ):
                            onset_idx -= 1
                        syl_bnds.append(expanded_segs[onset_idx][0])

    if syl_bnds:
        s_arr = np.unique(np.round(np.array(syl_bnds, dtype=np.float64), 4))
        sig_s = sigma_syl_ms / 1000.0
        inv_2sig2 = 1.0 / (2.0 * sig_s * sig_s)
        rad = int(np.ceil(3.5 * sig_s / 0.010)) + 1
        for tb in s_arr:
            c_idx = int(round((tb - 0.005) / 0.010))
            lo = max(0, c_idx - rad)
            hi = min(num_frames, c_idx + rad + 1)
            if hi > lo:
                dt = t_10ms[lo:hi] - tb
                g = np.exp(-(dt * dt) * inv_2sig2).astype(np.float32)
                sbnd[lo:hi] = np.maximum(sbnd[lo:hi], g)

    return dict(
        manner=manner,
        manner_mask=manner_mask,
        pbnd=pbnd,
        pbnd_mask=pbnd_mask,
        sbnd=sbnd,
        sbnd_mask=sbnd_mask,
        vad=vad,
        vad_mask=vad_mask,
    )
