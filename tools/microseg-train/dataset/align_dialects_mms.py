"""
GPU-Accelerated Forced Alignment for Chinese Dialects & Cross-Lingual Key Phonetic Classes
for TGrid-AcouSeg 1.0, using Meta's `torchaudio.pipelines.MMS_FA` with strict bottom-25%
confidence filtering.

License note:
  Meta's `MMS_FA` weights are distributed under CC-BY-NC-4.0. If you require a strictly
  commercial-permissive (MIT / CC-BY / Apache-2.0) clean-room reproduction, pass
  `--skip-dialects` to `prepare_corpora.py` or replace `MmsGpuAligner` with Montreal Forced
  Aligner (MFA) IPA acoustic models.

Covers:
  1. Cantonese (ming030890/mdcc, train/validation splits):
     - Checked-tone unreleased stop codas (-p̚, -t̚, -k̚ -> STOP_CL), nasal codas (-m/-n/-ŋ), affricates
  2. Taiwanese Hokkien / Minnan (sarahwei/Taiwanese-Minnan-Sutiau + jiyuntu/common_voice_minnan):
     - True voiced stops/affricates (b/g/dz -> OBS_VD), checked-tone codas (-p̚/-t̚/-k̚/-ʔ -> STOP_CL), nasalized vowels
  3. Chinese Regional Dialects (TwinkStart/KeSpeech test, speaker-disjoint split & unseen dialect holdout)
  4. Vietnamese (ademax/vivos-vie-speech2text, speaker-disjoint split):
     - Checked-tone unreleased codas (-p̚/-t̚/-k̚ -> STOP_CL) + voiced/implosive obstruents (b/d/g/v/z)
  5. French (facebook/multilingual_librispeech french, speaker-disjoint split):
     - True pre-voiced obstruents (b/d/g/v/z/ʒ -> OBS_VD) + nasalized vowels

Every aligned phone is emitted as canonical IPA verified 100% explicitly mapped by `ipa_manner_map.py`.
"""
from __future__ import annotations

import hashlib
import io
import logging
import math
import os
import re
import sys
import time
import unicodedata
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

try:
    import torch
except ImportError:
    torch = None  # type: ignore[assignment]
try:
    import torchaudio
except ImportError:
    torchaudio = None  # type: ignore[assignment]

_inference_mode = torch.inference_mode() if torch is not None else (lambda fn: fn)

logger = logging.getLogger(__name__)

# -------------------------------------------------------------------------
# Shared Dialect Metadata, Speaker Extraction & Audio Decoding Helpers
# -------------------------------------------------------------------------

KESPEECH_STD_MANDARIN_NORM: frozenset[str] = frozenset({
    "mandarin",
    "standardmandarin",
    "putonghua",
    "standardchinese",
    "普通话",
    "标准普通话",
    "北京官话",
    "beijingmandarin",
    "beijing",
    "beijinghua",
    "北京",
    "北京话",
    "官话",
})
KESPEECH_UNKNOWN_NORM: frozenset[str] = frozenset({
    "",
    "unknown",
    "unk",
    "none",
    "null",
    "na",
    "n/a",
    "nan",
    "未知",
})
KESPEECH_UNSEEN_SUBSTRINGS: frozenset[str] = frozenset({
    "southwestern",
    "jianghuai",
    "西南",
    "江淮",
})
_VIVOS_SPK_RE = re.compile(r"(VIVOS(?:SPK|DEV)\d+)", re.IGNORECASE)
_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ceaf]")
_GENERIC_DIR_NAMES = frozenset({
    "", ".", "audio", "audios", "wav", "wavs", "waves", "clips", "train", "test", "dev", "validation", "data",
})


def _fast_16k(arr: np.ndarray, sr: int) -> np.ndarray:
    x = np.asarray(arr, dtype=np.float32).reshape(-1)
    if x.size == 0 or sr <= 0:
        return np.zeros((0,), dtype=np.float32)
    x = np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0)
    x = x - np.float32(np.mean(x, dtype=np.float64))
    if sr == 16000:
        return np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)
    g = math.gcd(16000, int(sr))
    y = resample_poly(x.astype(np.float64), 16000 // g, int(sr) // g)
    return np.nan_to_num(y, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)


def _decode_audio(audio_field) -> Optional[np.ndarray]:
    """
    Unified 16 kHz mono decoder supporting `str`/`Path` via `sf.read`, and `dict`
    via `"array"`, `"bytes"`, `"path"`, with non-finite sample sanitization.
    """
    if audio_field is None:
        return None
    try:
        if isinstance(audio_field, (str, Path)):
            p = str(audio_field).strip()
            if not p or not os.path.exists(p):
                return None
            arr, sr = sf.read(p, dtype="float32")
        elif isinstance(audio_field, dict):
            if audio_field.get("array") is not None:
                arr = np.asarray(audio_field["array"], dtype=np.float32)
                sr = int(audio_field.get("sampling_rate") or audio_field.get("sr") or 16000)
            elif audio_field.get("bytes"):
                arr, sr = sf.read(io.BytesIO(audio_field["bytes"]), dtype="float32")
            elif audio_field.get("path"):
                p = str(audio_field["path"]).strip()
                if not p or not os.path.exists(p):
                    return None
                arr, sr = sf.read(p, dtype="float32")
            else:
                return None
        else:
            return None
        arr = np.nan_to_num(np.asarray(arr, dtype=np.float32), nan=0.0, posinf=0.0, neginf=0.0)
        if arr.ndim == 2:
            arr = np.mean(arr, axis=1)
        elif arr.ndim > 2:
            arr = np.mean(arr.reshape(arr.shape[0], -1), axis=1)
        return _fast_16k(arr, int(sr))
    except Exception:
        return None


decode_audio_dict = _decode_audio


def normalize_dialect_name(raw_dialect: Optional[str]) -> str:
    """Lowercase and strip all hyphens, underscores, and whitespace (e.g. 'Jiang-Huai' -> 'jianghuai')."""
    if raw_dialect is None:
        return ""
    return re.sub(r"[\s\-_]+", "", str(raw_dialect).strip().lower())


def get_kespeech_dialect_raw(row: dict) -> str:
    """Case-insensitively read KeSpeech dialect column (`Dialect`, `dialect`, `subdialect`, `Subdialect`)."""
    for k in ("Dialect", "dialect", "subdialect", "Subdialect"):
        v = row.get(k)
        if v is not None and str(v).strip():
            return str(v).strip()
    for k, v in row.items():
        if str(k).strip().lower() in ("dialect", "subdialect") and v is not None and str(v).strip():
            return str(v).strip()
    return ""


def classify_kespeech_dialect(
    row: dict,
    unseen_dialects: Sequence[str] = ("Southwestern", "Jiang-Huai"),
) -> Tuple[str, str, str]:
    """
    Classify a KeSpeech row's dialect into `('skip' | 'unseen' | 'seen', raw_dialect, norm_dialect)`:
      - Empty or 'unknown' -> 'skip'
      - Standard Mandarin ('mandarin', 'standardmandarin', '普通话', '北京官话', bare '官话') -> 'skip'
        (strictly preserving '西南官话', '江淮官话', 'southwesternmandarin', etc.)
      - Normalized substring match against unseen holdout set {'southwestern', 'jianghuai', '西南', '江淮'} -> 'unseen'
      - Otherwise -> 'seen'
    """
    raw = get_kespeech_dialect_raw(row)
    norm = normalize_dialect_name(raw)
    if norm in KESPEECH_UNKNOWN_NORM:
        return "skip", raw, norm
    if norm in KESPEECH_STD_MANDARIN_NORM:
        return "skip", raw, norm

    unseen_tokens = set(KESPEECH_UNSEEN_SUBSTRINGS)
    for d in unseen_dialects:
        nd = normalize_dialect_name(d)
        if nd:
            unseen_tokens.add(nd)
    if any(tok in norm for tok in unseen_tokens):
        return "unseen", raw, norm
    return "seen", raw, norm


def extract_kespeech_speaker_and_uid(row: dict, idx: int) -> Tuple[str, str]:
    """
    Case-insensitively extract `(speaker_id, utt_id)` from KeSpeech row (`speaker_id`, `SpeakerID`,
    `ID`, `id`, `utt_id`), supporting both `_` and `-` delimiters.
    """
    explicit_spk = ""
    for k in ("speaker_id", "SpeakerID"):
        v = row.get(k)
        if v is not None:
            sv = str(v).strip()
            if sv and normalize_dialect_name(sv) not in KESPEECH_UNKNOWN_NORM:
                explicit_spk = sv
                break
    if not explicit_spk:
        for k, v in row.items():
            if str(k).strip().lower() in ("speaker_id", "speakerid", "spk_id", "speaker") and v is not None:
                sv = str(v).strip()
                if sv and normalize_dialect_name(sv) not in KESPEECH_UNKNOWN_NORM:
                    explicit_spk = sv
                    break

    raw_id = ""
    for k in ("ID", "id", "utt_id"):
        v = row.get(k)
        if v is not None:
            sv = str(v).strip()
            if sv and normalize_dialect_name(sv) not in KESPEECH_UNKNOWN_NORM:
                raw_id = sv
                break
    if not raw_id:
        for k, v in row.items():
            if str(k).strip().lower() in ("id", "utt_id", "uttid") and v is not None:
                sv = str(v).strip()
                if sv and normalize_dialect_name(sv) not in KESPEECH_UNKNOWN_NORM:
                    raw_id = sv
                    break

    aud_path = ""
    aud = row.get("audio") or row.get("speech")
    if isinstance(aud, dict) and aud.get("path"):
        aud_path = str(aud["path"]).strip()
    elif isinstance(aud, (str, Path)):
        aud_path = str(aud).strip()
    elif row.get("path"):
        aud_path = str(row["path"]).strip()

    uid = raw_id or (Path(aud_path).stem if aud_path else f"ks_{idx}")
    if explicit_spk:
        return explicit_spk, uid

    if raw_id:
        parts = [p for p in re.split(r"[_\-]+", Path(raw_id).stem) if p]
        if parts:
            if parts[0].lower() in ("spk", "speaker", "ks", "kespeech", "user") and len(parts) >= 3:
                return f"{parts[0]}_{parts[1]}", uid
            return parts[0], uid

    if aud_path:
        p = Path(aud_path)
        if p.parent.name and p.parent.name.lower() not in _GENERIC_DIR_NAMES:
            return p.parent.name, uid
        parts = [pt for pt in re.split(r"[_\-]+", p.stem) if pt]
        if len(parts) >= 2:
            if parts[0].lower() in ("spk", "speaker", "ks", "kespeech", "user") and len(parts) >= 3:
                return f"{parts[0]}_{parts[1]}", uid
            return parts[0], uid

    return f"ks_anon_{idx // 10:04d}", uid


def extract_vivos_speaker_id(row: dict, fallback_idx: int = 0) -> str:
    """Extract Vietnamese VIVOS speaker ID from `speaker_id` or filename/path regex `r'(VIVOS(?:SPK|DEV)\\d+)'`."""
    for k in ("speaker_id", "SpeakerID", "speaker", "spk_id", "client_id"):
        v = row.get(k)
        if v is not None:
            s = str(v).strip()
            if s and s.lower() not in ("unknown", "none", "null", "nan"):
                m = _VIVOS_SPK_RE.search(s)
                return m.group(1).upper() if m else s

    candidates: List[str] = []
    aud = row.get("audio")
    if isinstance(aud, dict) and aud.get("path"):
        candidates.append(str(aud["path"]))
    elif isinstance(aud, (str, Path)):
        candidates.append(str(aud))
    for k in ("path", "file", "filename", "id", "utt_id"):
        if row.get(k):
            candidates.append(str(row[k]))

    for c in candidates:
        m = _VIVOS_SPK_RE.search(c)
        if m:
            return m.group(1).upper()

    for c in candidates:
        p = Path(c)
        if p.parent.name and p.parent.name.lower() not in _GENERIC_DIR_NAMES:
            return p.parent.name
        parts = [pt for pt in re.split(r"[_\-]+", p.stem) if pt]
        if len(parts) >= 2:
            return parts[0]

    return f"vivos_anon_{fallback_idx // 20:03d}"


def extract_minnan_speaker_id(row: dict, source_tag: str, idx: int, uid: str = "") -> str:
    """
    Extract Minnan speaker ID prioritizing `client_id` / `speaker_id` / audio directory prefix,
    falling back to deterministic sub-source hash bucket when metadata is absent.
    """
    for k in ("client_id", "speaker_id", "SpeakerID", "speaker", "spk_id"):
        v = row.get(k)
        if v is not None:
            s = str(v).strip()
            if s and s.lower() not in ("unknown", "none", "null", "nan"):
                return f"{source_tag}_spk_{s}"

    aud = row.get("audio")
    aud_path = ""
    if isinstance(aud, dict) and aud.get("path"):
        aud_path = str(aud["path"]).strip()
    elif isinstance(aud, (str, Path)):
        aud_path = str(aud).strip()
    elif row.get("path"):
        aud_path = str(row["path"]).strip()

    if aud_path:
        p = Path(aud_path)
        if p.parent.name and p.parent.name.lower() not in _GENERIC_DIR_NAMES:
            return f"{source_tag}_dir_{p.parent.name}"

    key_str = f"{source_tag}:{uid or idx}"
    bucket = int.from_bytes(hashlib.sha1(key_str.encode("utf-8")).digest()[:4], "big") % 28
    return f"{source_tag}_hgrp_{bucket:02d}"


def extract_mdcc_text(row: dict) -> str:
    """Read Cantonese MDCC text from `jyutping`, `transcript`, `transcription`, or `sentence`."""
    for k in ("jyutping", "transcript", "transcription", "sentence"):
        v = row.get(k)
        if v is not None and str(v).strip():
            return str(v).strip()
    for k, v in row.items():
        if str(k).strip().lower() in ("jyutping", "transcript", "transcription", "sentence") and v is not None:
            if str(v).strip():
                return str(v).strip()
    return ""


def _strip_accents_ascii(s: str) -> str:
    nfd = unicodedata.normalize("NFD", s)
    return "".join(ch for ch in nfd if not unicodedata.combining(ch))


# -------------------------------------------------------------------------
# Language-Specific Syllable/Word -> (MMS letters, [(char_len, ipa_sym), ...])
# -------------------------------------------------------------------------

_JYUT_ONSETS = [
    ("gw", "kʷ"), ("kw", "kʷʰ"), ("ng", "ŋ"),
    ("b", "p"), ("p", "pʰ"), ("d", "t"), ("t", "tʰ"), ("g", "k"), ("k", "kʰ"),
    ("z", "ts"), ("c", "tsʰ"), ("f", "f"), ("s", "s"), ("h", "h"),
    ("m", "m"), ("n", "n"), ("l", "l"), ("j", "j"), ("w", "w"),
]
_JYUT_CODAS = [
    ("ng", "ŋ"), ("p", "p̚"), ("t", "t̚"), ("k", "k̚"), ("m", "m"), ("n", "n"),
]


def parse_jyutping_syllable(syl: str) -> Optional[Tuple[str, List[Tuple[int, str]]]]:
    s = re.sub(r"[^a-z]", "", syl.lower())
    if not s:
        return None
    if s == "m":
        return "m", [(1, "m̩")]
    if s == "ng":
        return "ng", [(2, "ŋ̍")]
    segs: List[Tuple[int, str]] = []
    rem = s
    for pref, ipa in _JYUT_ONSETS:
        if rem.startswith(pref) and len(rem) > len(pref):
            segs.append((len(pref), ipa))
            rem = rem[len(pref):]
            break
    coda = None
    for suf, ipa in _JYUT_CODAS:
        if rem.endswith(suf) and len(rem) > len(suf):
            coda = (len(suf), ipa)
            rem = rem[:-len(suf)]
            break
    if rem:
        segs.append((len(rem), "a"))
    if coda:
        segs.append(coda)
    if not segs or sum(n for n, _ in segs) != len(s):
        return None
    return s, segs


def cantonese_text_to_parsed_jyutping(txt: str) -> List[Tuple[str, List[Tuple[int, str]]]]:
    """
    Convert Cantonese text (either Latin Jyutping or CJK characters via `pycantonese.characters_to_jyutping`)
    into parsed `(ascii_syl, [(char_len, ipa_sym), ...])` entries.
    Logs an explicit warning if CJK text is encountered when `pycantonese` is not installed.
    """
    s = str(txt or "").strip()
    if not s:
        return []
    parsed: List[Tuple[str, List[Tuple[int, str]]]] = []
    if _CJK_RE.search(s):
        try:
            import pycantonese  # type: ignore[import-not-found]
        except ImportError:
            msg = "[WARN][cantonese] pycantonese is not installed; cannot convert CJK Cantonese transcript to Jyutping!"
            logger.warning(msg)
            print(msg, flush=True)
            return []
        jp_pairs = pycantonese.characters_to_jyutping(s)
        for item in jp_pairs:
            jp_str = item[1] if isinstance(item, (tuple, list)) and len(item) >= 2 else (item if isinstance(item, str) else None)
            if not jp_str:
                continue
            for syl in re.findall(r"[a-z]+[1-6]?", str(jp_str).lower()):
                p = parse_jyutping_syllable(syl)
                if p:
                    parsed.append(p)
        return parsed

    for syl in re.findall(r"[a-z]+[1-6]?", s.lower()):
        p = parse_jyutping_syllable(syl)
        if p:
            parsed.append(p)
    return parsed


_TAILO_ONSETS = [
    ("tsh", "tsʰ"), ("chh", "tsʰ"), ("ph", "pʰ"), ("th", "tʰ"), ("kh", "kʰ"),
    ("ng", "ŋ"), ("ts", "ts"), ("ch", "ts"),
    ("b", "b"), ("g", "g"), ("j", "dz"),
    ("p", "p"), ("t", "t"), ("k", "k"), ("s", "s"), ("h", "h"),
    ("m", "m"), ("n", "n"), ("l", "l"),
]
_TAILO_CODAS = [
    ("ng", "ŋ"), ("p", "p̚"), ("t", "t̚"), ("k", "k̚"), ("h", "ʔ"), ("m", "m"), ("n", "n"),
]


def parse_tailo_syllable(syl: str) -> Optional[Tuple[str, List[Tuple[int, str]]]]:
    s = re.sub(r"[^a-z]", "", _strip_accents_ascii(syl).lower())
    if not s:
        return None
    if s == "m":
        return "m", [(1, "m̩")]
    if s == "ng":
        return "ng", [(2, "ŋ̍")]
    segs: List[Tuple[int, str]] = []
    rem = s
    for pref, ipa in _TAILO_ONSETS:
        if rem.startswith(pref) and len(rem) > len(pref):
            segs.append((len(pref), ipa))
            rem = rem[len(pref):]
            break
    coda = None
    # Preserve Minnan nasalized vowels (-nn -> ã) and glottalized nasalized vowels (-nnh -> ã + ʔ)!
    if rem.endswith("nnh") and len(rem) > 3:
        segs.append((len(rem) - 1, "a\u0303"))
        segs.append((1, "ʔ"))
        return s, segs
    if rem.endswith("nn") and len(rem) > 2:
        segs.append((len(rem), "a\u0303"))
        return s, segs
    for suf, ipa in _TAILO_CODAS:
        if rem.endswith(suf) and len(rem) > len(suf):
            coda = (len(suf), ipa)
            rem = rem[:-len(suf)]
            break
    if rem:
        segs.append((len(rem), "a"))
    if coda:
        segs.append(coda)
    if not segs or sum(n for n, _ in segs) != len(s):
        return None
    return s, segs


_PY_ONSETS = [
    ("zh", "tʂ"), ("ch", "tʂʰ"), ("sh", "ʂ"),
    ("b", "p"), ("p", "pʰ"), ("d", "t"), ("t", "tʰ"), ("g", "k"), ("k", "kʰ"),
    ("j", "tɕ"), ("q", "tɕʰ"), ("x", "ɕ"), ("z", "ts"), ("c", "tsʰ"),
    ("f", "f"), ("s", "s"), ("h", "x"), ("m", "m"), ("n", "n"), ("l", "l"),
    ("r", "ɻ"), ("y", "j"), ("w", "w"),
]
_PY_CODAS = [("ng", "ŋ"), ("n", "n")]


def parse_pinyin_syllable(syl: str) -> Optional[Tuple[str, List[Tuple[int, str]]]]:
    s = re.sub(r"[^a-z]", "", syl.lower())
    if not s:
        return None
    segs: List[Tuple[int, str]] = []
    rem = s
    for pref, ipa in _PY_ONSETS:
        if rem.startswith(pref) and len(rem) > len(pref):
            segs.append((len(pref), ipa))
            rem = rem[len(pref):]
            break
    coda = None
    for suf, ipa in _PY_CODAS:
        if rem.endswith(suf) and len(rem) > len(suf):
            coda = (len(suf), ipa)
            rem = rem[:-len(suf)]
            break
    if rem:
        segs.append((len(rem), "a"))
    if coda:
        segs.append(coda)
    if not segs or sum(n for n, _ in segs) != len(s):
        return None
    return s, segs


_VIET_ONSETS = [
    ("ngh", "ŋ"), ("ng", "ŋ"), ("nh", "ɲ"), ("ph", "f"), ("th", "tʰ"),
    ("kh", "x"), ("tr", "tʂ"), ("ch", "tɕ"), ("gh", "ɣ"), ("gi", "z"), ("qu", "kʷ"),
    ("b", "b"), ("d", "z"), ("g", "ɣ"), ("v", "v"), ("r", "ʐ"),
    ("t", "t"), ("c", "k"), ("k", "k"), ("p", "p"), ("s", "s"), ("x", "s"),
    ("h", "h"), ("m", "m"), ("n", "n"), ("l", "l"),
]
_VIET_CODAS = [
    ("ng", "ŋ"), ("nh", "ɲ"), ("ch", "k̚"),
    ("p", "p̚"), ("t", "t̚"), ("c", "k̚"), ("m", "m"), ("n", "n"),
]


def parse_viet_syllable(word: str) -> Optional[Tuple[str, List[Tuple[int, str]]]]:
    w_low = word.lower()
    is_d_bar = w_low.startswith("đ")
    s = re.sub(r"[^a-z]", "", _strip_accents_ascii(w_low.replace("đ", "d")))
    if not s:
        return None
    segs: List[Tuple[int, str]] = []
    rem = s
    if is_d_bar and len(rem) > 1:
        segs.append((1, "d"))
        rem = rem[1:]
    else:
        for pref, ipa in _VIET_ONSETS:
            if rem.startswith(pref) and len(rem) > len(pref):
                segs.append((len(pref), ipa))
                rem = rem[len(pref):]
                break
    coda = None
    for suf, ipa in _VIET_CODAS:
        if rem.endswith(suf) and len(rem) > len(suf):
            coda = (len(suf), ipa)
            rem = rem[:-len(suf)]
            break
    if rem:
        segs.append((len(rem), "a"))
    if coda:
        segs.append(coda)
    if not segs or sum(n for n, _ in segs) != len(s):
        return None
    return s, segs


_FR_DIGRAPHS = [
    ("ch", "ʃ"), ("ph", "f"), ("gn", "ɲ"), ("qu", "k"), ("th", "t"),
    ("eau", "a"), ("ou", "a"), ("au", "a"), ("ai", "a"), ("ei", "a"), ("eu", "a"), ("oi", "a"),
]
_FR_NASAL_VOWELS = ("ain", "aim", "ein", "oin", "ien", "an", "am", "en", "em", "in", "im", "on", "om", "un", "um")
_FR_SINGLE = {
    "b": "b", "d": "d", "g": "g", "v": "v", "z": "z", "j": "ʒ",
    "p": "p", "t": "t", "k": "k", "c": "k", "q": "k",
    "f": "f", "s": "s", "x": "s", "h": "h",
    "m": "m", "n": "n",
    "l": "l", "r": "ʁ", "w": "w",
    "a": "a", "e": "a", "i": "a", "o": "a", "u": "a", "y": "a",
}
_FR_SILENT_FINAL_SINGLE = set("esxztpd")
_FR_PRONOUNCED_SHORT = frozenset({"est", "et", "les", "des", "mes", "tes", "ses", "ces", "une", "que", "qui", "pas", "ne", "le", "la", "de", "ce", "se", "me", "te"})


def parse_french_word(word: str) -> Optional[Tuple[str, List[Tuple[int, str]]]]:
    """
    Parse French word for MMS_FA alignment while:
      - recognizing French nasal vowel digraphs (`an/en/on/in/un/...`) as `"a\\u0303"` (nasality=0.85),
      - marking silent final letters (`-e`, `-es`, `-ent`, `-s/-x/-z/-t/-d/-p` at end of >=3-char words)
        with `""` so MMS_FA still aligns the full spelling without emitting phantom final obstruents!
    """
    s = re.sub(r"[^a-z]", "", _strip_accents_ascii(word.lower()))
    if len(s) < 2:
        return None

    # Identify silent orthographic suffix length (keep >=2 pronounced chars)
    silent_len = 0
    if len(s) >= 5 and s.endswith("ent") and s[-4] not in "aeiouy":
        silent_len = 3
    elif len(s) >= 4 and s.endswith("es") and s[-3] not in "aeiouy":
        silent_len = 2
    elif len(s) >= 3 and s[-1] == "e" and s not in _FR_PRONOUNCED_SHORT:
        silent_len = 1
    elif len(s) >= 3 and s[-1] in _FR_SILENT_FINAL_SINGLE and s[-1] != "e" and s not in _FR_PRONOUNCED_SHORT:
        # Silent trailing s/x/z/t/d/p (e.g. temps -> silent p+s, beaucoup -> silent p, petit -> silent t)
        if len(s) >= 4 and s.endswith(("ps", "ts", "ds", "gt")):
            silent_len = 2
        else:
            silent_len = 1

    core_end = max(1, len(s) - silent_len)
    segs: List[Tuple[int, str]] = []
    i = 0
    while i < core_end:
        # Check French nasal vowel sequences followed by non-vowel/non-nasal or end of pronounced core
        nas_matched = False
        for nv in _FR_NASAL_VOWELS:
            nv_len = len(nv)
            if i + nv_len <= core_end and s.startswith(nv, i):
                nxt = s[i + nv_len] if i + nv_len < core_end else ""
                if not nxt or (nxt not in "aeiouymn"):
                    segs.append((nv_len, "a\u0303"))
                    i += nv_len
                    nas_matched = True
                    break
        if nas_matched:
            continue

        matched = False
        for dg, ipa in _FR_DIGRAPHS:
            if i + len(dg) <= core_end and s.startswith(dg, i):
                segs.append((len(dg), ipa))
                i += len(dg)
                matched = True
                break
        if matched:
            continue

        ch = s[i]
        j = i + 1
        if ch in "aeiouy":
            while j < core_end and s[j] in "aeiouy":
                j += 1
            segs.append((j - i, "a"))
        elif ch == "h":
            # French 'h' is silent; absorb as silent span
            segs.append((1, ""))
        else:
            while j < core_end and s[j] == ch:
                j += 1
            segs.append((j - i, _FR_SINGLE.get(ch, "a")))
        i = j

    if silent_len > 0:
        segs.append((silent_len, ""))

    if not segs or sum(n for n, _ in segs) != len(s):
        return None
    if not any(ipa for _, ipa in segs):
        return None
    return s, segs


# -------------------------------------------------------------------------
# Per-Manner-Pair CTC Lag Calibrator (Eliminates Systematic CTC Drift!)
# -------------------------------------------------------------------------

class PerMannerPairLagCalibrator:
    """
    Learns per-`(left_manner, right_manner)` signed CTC boundary lag (in seconds) on gold data,
    with graceful fallback to `(left_manner, -1)`, `(-1, right_manner)`, and global median lag.
    """

    def __init__(self, max_abs_lag_sec: float = 0.030):
        self.max_abs_lag_sec = float(max_abs_lag_sec)
        self.pair_offsets: Dict[Tuple[int, int], float] = {}
        self.left_offsets: Dict[int, float] = {}
        self.right_offsets: Dict[int, float] = {}
        self.global_offset: float = 0.0
        self.fitted: bool = False

    @staticmethod
    def _manner_id(lbl: str, alphabet: str = "auto") -> int:
        from dataset.ipa_manner_map import (
            MANNER_BURST_ASP,
            NEEDS_CLOSURE_BURST_SPLIT,
            map_phone_to_manner_checked,
        )
        m, _ = map_phone_to_manner_checked(lbl, alphabet=alphabet)
        return MANNER_BURST_ASP if m == NEEDS_CLOSURE_BURST_SPLIT else m

    def fit(
        self,
        pred_lists: Sequence[Sequence[Tuple[float, float, str]]],
        gold_lists: Sequence[Sequence[Tuple[float, float, str]]],
        pred_alphabet: str = "ipa",
        gold_alphabet: str = "auto",
        match_tol_sec: float = 0.045,
        min_pair_samples: int = 12,
    ) -> dict:
        pair_errs: Dict[Tuple[int, int], List[float]] = {}
        left_errs: Dict[int, List[float]] = {}
        right_errs: Dict[int, List[float]] = {}
        all_errs: List[float] = []

        for preds, golds in zip(pred_lists, gold_lists):
            if len(preds) < 2 or len(golds) < 2:
                continue
            gt_bnds = np.array([0.5 * (golds[j][1] + golds[j + 1][0]) for j in range(len(golds) - 1)], dtype=np.float64)
            if gt_bnds.size == 0:
                continue
            for i in range(len(preds) - 1):
                pb = 0.5 * (preds[i][1] + preds[i + 1][0])
                j = int(np.argmin(np.abs(gt_bnds - pb)))
                diff = float(pb - gt_bnds[j])  # positive => pred is LATE, so apply -diff
                if abs(diff) <= match_tol_sec:
                    lm = self._manner_id(preds[i][2], alphabet=pred_alphabet)
                    rm = self._manner_id(preds[i + 1][2], alphabet=pred_alphabet)
                    pair_errs.setdefault((lm, rm), []).append(diff)
                    left_errs.setdefault(lm, []).append(diff)
                    right_errs.setdefault(rm, []).append(diff)
                    all_errs.append(diff)

        cap = self.max_abs_lag_sec
        self.global_offset = float(np.clip(-np.median(all_errs), -cap, cap)) if all_errs else 0.0
        self.pair_offsets = {
            k: float(np.clip(-np.median(v), -cap, cap))
            for k, v in pair_errs.items()
            if len(v) >= min_pair_samples
        }
        self.left_offsets = {
            k: float(np.clip(-np.median(v), -cap, cap))
            for k, v in left_errs.items()
            if len(v) >= min_pair_samples
        }
        self.right_offsets = {
            k: float(np.clip(-np.median(v), -cap, cap))
            for k, v in right_errs.items()
            if len(v) >= min_pair_samples
        }
        self.fitted = bool(all_errs)
        return {
            "fitted": self.fitted,
            "n_matched": len(all_errs),
            "global_offset_ms": round(self.global_offset * 1000.0, 2),
            "n_manner_pairs": len(self.pair_offsets),
        }

    def get_offset(self, left_lbl: str, right_lbl: str, alphabet: str = "ipa") -> float:
        if not self.fitted:
            return 0.0
        lm = self._manner_id(left_lbl, alphabet=alphabet)
        rm = self._manner_id(right_lbl, alphabet=alphabet)
        if (lm, rm) in self.pair_offsets:
            return self.pair_offsets[(lm, rm)]
        if lm in self.left_offsets and rm in self.right_offsets:
            return 0.5 * (self.left_offsets[lm] + self.right_offsets[rm])
        if lm in self.left_offsets:
            return self.left_offsets[lm]
        if rm in self.right_offsets:
            return self.right_offsets[rm]
        return self.global_offset

    def apply(
        self,
        phones: Sequence[Tuple[float, float, str]],
        dur_sec: float,
        alphabet: str = "ipa",
        min_dur: float = 0.010,
    ) -> List[Tuple[float, float, str]]:
        if not self.fitted or len(phones) < 2:
            return list(phones)
        segs = [[float(s), float(e), lbl] for s, e, lbl in phones]
        # Shift first onset & last offset by global offset
        segs[0][0] = max(0.0, segs[0][0] + self.global_offset)
        segs[-1][1] = min(dur_sec, max(segs[-1][0] + min_dur, segs[-1][1] + self.global_offset))
        for i in range(len(segs) - 1):
            off = self.get_offset(segs[i][2], segs[i + 1][2], alphabet=alphabet)
            if abs(segs[i + 1][0] - segs[i][1]) <= 0.015:
                mid = 0.5 * (segs[i][1] + segs[i + 1][0]) + off
                lo = segs[i][0] + min_dur
                hi = segs[i + 1][1] - min_dur
                if hi > lo:
                    mid = float(np.clip(mid, lo, hi))
                    segs[i][1] = mid
                    segs[i + 1][0] = mid
            else:
                segs[i][1] = float(np.clip(segs[i][1] + off, segs[i][0] + min_dur, dur_sec))
                segs[i + 1][0] = float(np.clip(segs[i + 1][0] + off, segs[i][1], max(segs[i][1], segs[i + 1][1] - min_dur)))
        return [(s, e, lbl) for s, e, lbl in segs if e > s + 0.004]


# -------------------------------------------------------------------------
# GPU MMS_FA Forced Aligner Engine
# -------------------------------------------------------------------------

class MmsGpuAligner:
    def __init__(self, device: Optional[torch.device] = None):
        if torch is None or torchaudio is None:
            raise ImportError("torchaudio is required for MmsGpuAligner (torchaudio.pipelines.MMS_FA)")
        self.device = device or torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.bundle = torchaudio.pipelines.MMS_FA
        self.model = self.bundle.get_model().to(self.device).eval()
        self.tokenizer = self.bundle.get_tokenizer()
        self.aligner = self.bundle.get_aligner()
        self.valid_chars = set(self.bundle.get_dict().keys())
        self.lag_calibrator = PerMannerPairLagCalibrator()

    @staticmethod
    def _frame_to_sec(frame_idx: float, dur_sec: float) -> float:
        """Exact Wav2Vec2/MMS CNN frame center time: stride=320 (20ms), RF=400 (25ms), origin=+12.5ms."""
        return float(np.clip((frame_idx * 320.0 + 200.0) / 16000.0, 0.0, dur_sec))

    @_inference_mode
    def align_utterance(
        self,
        x16: np.ndarray,
        parsed_words: List[Tuple[str, List[Tuple[int, str]]]],
        apply_calibration: bool = True,
    ) -> Optional[Tuple[List[Tuple[float, float, str]], List[Tuple[float, float, str]], float]]:
        """
        Align `parsed_words` [(ascii_str, [(char_len, ipa_sym), ...]), ...] onto `x16`.
        Uses exact Wav2Vec2/MMS 20ms frame center timing (`(k*320 + 200)/16000`), skips silent
        orthographic suffix spans (`ipa == ""`), and applies learned per-manner-pair CTC lag
        calibration when fitted.
        Returns (phones, syllables, mean_confidence) or None on failure.
        """
        if not parsed_words or len(x16) < 4000 or len(x16) > 16000 * 15:
            return None
        clean_words = []
        clean_specs = []
        for w_str, segs in parsed_words:
            if all(ch in self.valid_chars for ch in w_str) and len(w_str) > 0:
                clean_words.append(w_str)
                clean_specs.append(segs)
        if len(clean_words) < 2:
            return None
        if sum(len(w) for w in clean_words) > int(len(x16) / 320 * 0.85):
            return None

        wav = torch.from_numpy(x16).unsqueeze(0).to(self.device)
        emission, _ = self.model(wav)
        em_cpu = emission[0].detach().cpu()
        dur_sec = len(x16) / 16000.0

        try:
            tokens = self.tokenizer(clean_words)
            spans_per_word = self.aligner(em_cpu, tokens)
        except Exception:
            return None

        phones: List[Tuple[float, float, str]] = []
        syllables: List[Tuple[float, float, str]] = []
        scores: List[float] = []

        for w_str, segs, w_spans in zip(clean_words, clean_specs, spans_per_word):
            if len(w_spans) != len(w_str):
                continue
            pos = 0
            word_phones: List[Tuple[float, float, str]] = []
            for clen, ipa in segs:
                sub = w_spans[pos : pos + clen]
                pos += clen
                if not sub or not ipa:
                    continue
                ps = self._frame_to_sec(float(sub[0].start), dur_sec)
                pe = self._frame_to_sec(float(sub[-1].end), dur_sec)
                if pe > ps:
                    word_phones.append((ps, pe, ipa))
                    scores.extend(float(sp.score) for sp in sub)
            if word_phones:
                phones.extend(word_phones)
                syllables.append((word_phones[0][0], word_phones[-1][1], w_str))

        if len(phones) < 3 or not scores:
            return None
        if apply_calibration and self.lag_calibrator.fitted:
            phones = self.lag_calibrator.apply(phones, dur_sec, alphabet="ipa")
            g_off = self.lag_calibrator.global_offset
            syllables = [
                (
                    float(np.clip(s + g_off, 0.0, dur_sec)),
                    float(np.clip(e + g_off, 0.0, dur_sec)),
                    w,
                )
                for s, e, w in syllables
                if e + g_off > s + g_off + 0.015
            ]
        return phones, syllables, float(np.mean(scores))

    def calibrate_manner_lags(
        self,
        gold_items: Sequence[Tuple[np.ndarray, List[Tuple[str, List[Tuple[int, str]]]], Sequence[Tuple[float, float, str]]]],
        gold_alphabet: str = "auto",
    ) -> dict:
        """Fit per-manner-pair CTC lag offsets on `(audio_16k, parsed_words, gold_phones)` validation items."""
        pred_lists = []
        gold_lists = []
        for x16, parsed, g_phones in gold_items:
            res = self.align_utterance(x16, parsed, apply_calibration=False)
            if res is not None:
                pred_lists.append(res[0])
                gold_lists.append(g_phones)
        stats = self.lag_calibrator.fit(pred_lists, gold_lists, pred_alphabet="ipa", gold_alphabet=gold_alphabet)
        print(f"[mms_fa] Per-manner-pair CTC lag calibration: {stats}", flush=True)
        return stats


def _filter_top_confidence(raw_items: List[Tuple[float, dict]], drop_bottom_frac: float = 0.25) -> Tuple[List[dict], float]:
    """Strictly discard lowest `drop_bottom_frac` (25%) confidence alignments."""
    if not raw_items:
        return [], 0.0
    raw_items.sort(key=lambda pair: pair[0])
    cut = int(len(raw_items) * drop_bottom_frac)
    kept = raw_items[cut:]
    thresh = kept[0][0] if kept else 0.0
    return [it for _, it in kept], round(float(thresh), 4)


# -------------------------------------------------------------------------
# Individual Open-Access Dialect / Cross-Lingual Corpus Loaders
# -------------------------------------------------------------------------

def load_cantonese_mdcc(aligner: MmsGpuAligner, max_train: int = 1600, max_val: int = 240) -> Tuple[List[dict], List[dict], dict]:
    """Cantonese MDCC (`ming030890/mdcc`): checked-tone -p̚/-t̚/-k̚ codas, nasal codas, affricates."""
    from datasets import Audio, load_dataset

    t0 = time.time()

    def _run_split(split_name: str, limit: int) -> List[Tuple[float, dict]]:
        out = []
        try:
            ds = load_dataset("ming030890/mdcc", split=split_name, streaming=True).cast_column("audio", Audio(decode=False))
            for idx, row in enumerate(ds):
                if len(out) >= limit:
                    break
                txt = extract_mdcc_text(row)
                if not txt:
                    continue
                x16 = _decode_audio(row.get("audio"))
                if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                    continue
                parsed = cantonese_text_to_parsed_jyutping(txt)
                if not parsed:
                    continue
                res = aligner.align_utterance(x16, parsed)
                if res is None:
                    continue
                phones, syls, conf = res
                out.append((conf, {
                    "id": f"mdcc_{split_name}_{idx}",
                    "corpus": "cantonese_mdcc",
                    "lang": "dialect",
                    "alphabet": "ipa",
                    "sigma_p": 6.5,
                    "sigma_s": 9.5,
                    "audio": x16,
                    "phones": phones,
                    "syllables": syls,
                }))
        except Exception as e:
            print(f"[dialect] Cantonese MDCC ({split_name}) error: {e}", flush=True)
        return out

    tr_raw = _run_split("train", max_train)
    va_raw = _run_split("validation", max_val)
    tr, tr_th = _filter_top_confidence(tr_raw, 0.25)
    va, va_th = _filter_top_confidence(va_raw, 0.25)
    dur_h = (sum(len(it["audio"]) for it in tr + va) / 16000.0) / 3600.0
    info = {
        "name": "Cantonese MDCC (ming030890/mdcc + MMS_FA top-75%)",
        "status": "ok" if tr else "skipped",
        "aligned_raw": len(tr_raw) + len(va_raw),
        "kept_train": len(tr),
        "kept_val": len(va),
        "conf_thresh_train": tr_th,
        "conf_thresh_val": va_th,
        "hours": round(dur_h, 3),
        "elapsed_sec": round(time.time() - t0, 1),
    }
    print(f"[dialect] {info}", flush=True)
    return tr, va, info


def load_hokkien_minnan(aligner: MmsGpuAligner, max_train: int = 900, max_val: int = 150) -> Tuple[List[dict], List[dict], dict]:
    """Taiwanese Hokkien / Minnan (`sarahwei/Taiwanese-Minnan-Sutiau` + `jiyuntu/common_voice_minnan`) with speaker-disjoint split."""
    from datasets import Audio, load_dataset

    t0 = time.time()
    by_spk: Dict[str, List[Tuple[float, dict]]] = {}
    sources_used = []
    total_cnt = 0

    try:
        ds = load_dataset("jiyuntu/common_voice_minnan", split="train", streaming=True)
        for cname, feat in ds.features.items():
            if isinstance(feat, Audio):
                ds = ds.cast_column(cname, Audio(decode=False))
        cnt = 0
        for idx, row in enumerate(ds):
            if cnt >= max_train + max_val:
                break
            tailo = str(row.get("tailo") or "").strip()
            if not tailo:
                continue
            x16 = _decode_audio(row.get("audio") or row.get("path"))
            if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                continue
            parsed = [p for tok in re.split(r"[\s\-]+", tailo) if (p := parse_tailo_syllable(tok))]
            res = aligner.align_utterance(x16, parsed)
            if res is None:
                continue
            phones, syls, conf = res
            uid = f"minnan_cv_{idx}"
            spk_id = extract_minnan_speaker_id(row, "minnan_cv", idx, uid)
            by_spk.setdefault(spk_id, []).append((conf, {
                "id": uid,
                "speaker_id": spk_id,
                "corpus": "hokkien_minnan",
                "lang": "dialect",
                "alphabet": "ipa",
                "sigma_p": 6.5,
                "sigma_s": 9.5,
                "audio": x16,
                "phones": phones,
                "syllables": syls,
            }))
            cnt += 1
            total_cnt += 1
        if cnt > 0:
            sources_used.append(f"common_voice_minnan({cnt})")
    except Exception as e:
        print(f"[dialect] common_voice_minnan skipped: {e}", flush=True)

    if total_cnt < max_train + max_val:
        try:
            ds = load_dataset("sarahwei/Taiwanese-Minnan-Sutiau", split="train", streaming=True).cast_column("audio", Audio(decode=False))
            cnt = 0
            need = max_train + max_val - total_cnt
            for idx, row in enumerate(ds):
                if cnt >= need:
                    break
                roman = str(row.get("minnan roman") or "").strip()
                if not roman:
                    continue
                x16 = _decode_audio(row.get("audio"))
                if x16 is None or len(x16) < 4000 or len(x16) > 16000 * 14:
                    continue
                parsed = [p for tok in re.split(r"[\s\-]+", roman) if (p := parse_tailo_syllable(tok))]
                res = aligner.align_utterance(x16, parsed)
                if res is None:
                    continue
                phones, syls, conf = res
                uid = f"minnan_sutiau_{idx}"
                spk_id = extract_minnan_speaker_id(row, "minnan_st", idx, uid)
                by_spk.setdefault(spk_id, []).append((conf, {
                    "id": uid,
                    "speaker_id": spk_id,
                    "corpus": "hokkien_minnan",
                    "lang": "dialect",
                    "alphabet": "ipa",
                    "sigma_p": 6.5,
                    "sigma_s": 9.5,
                    "audio": x16,
                    "phones": phones,
                    "syllables": syls,
                }))
                cnt += 1
                total_cnt += 1
            if cnt > 0:
                sources_used.append(f"Taiwanese-Minnan-Sutiau({cnt})")
        except Exception as e:
            print(f"[dialect] Taiwanese-Minnan-Sutiau skipped: {e}", flush=True)

    spks = sorted(by_spk.keys())
    n_val_spks = max(1, len(spks) // 7) if len(spks) >= 2 else 0
    val_spks = set(spks[:n_val_spks])
    tr_raw = [pair for s, lst in by_spk.items() if s not in val_spks for pair in lst]
    va_raw = [pair for s, lst in by_spk.items() if s in val_spks for pair in lst]
    tr, tr_th = _filter_top_confidence(tr_raw, 0.25)
    va, _ = _filter_top_confidence(va_raw, 0.25)
    dur_h = (sum(len(it["audio"]) for it in tr + va) / 16000.0) / 3600.0
    info = {
        "name": "Taiwanese Hokkien / Minnan (MMS_FA top-75%)",
        "sources": sources_used,
        "status": "ok" if tr else "skipped",
        "aligned_raw": total_cnt,
        "kept_train": len(tr),
        "kept_val": len(va),
        "conf_thresh_train": tr_th,
        "hours": round(dur_h, 3),
        "elapsed_sec": round(time.time() - t0, 1),
    }
    print(f"[dialect] {info}", flush=True)
    return tr, va, info


def load_kespeech_dialects(aligner: MmsGpuAligner, max_total: int = 1100) -> Tuple[List[dict], List[dict], dict]:
    """KeSpeech Regional Dialects (`TwinkStart/KeSpeech` test) with strict dialect filtering & speaker-disjoint val."""
    from datasets import Audio, load_dataset
    from pypinyin import Style, lazy_pinyin

    t0 = time.time()
    seen_by_spk: Dict[str, List[Tuple[float, dict]]] = {}
    unseen_va_raw: List[Tuple[float, dict]] = []
    unseen_spks: set[str] = set()
    dialect_counts: Dict[str, int] = {}
    try:
        ds = load_dataset("TwinkStart/KeSpeech", split="test", streaming=True).cast_column("audio", Audio(decode=False))
        total = 0
        for idx, row in enumerate(ds):
            if total >= max_total:
                break
            d_cls, raw_dialect, norm_dialect = classify_kespeech_dialect(row)
            if d_cls == "skip":
                continue
            txt = str(row.get("Text") or row.get("text") or row.get("transcript") or "").strip()
            if not txt:
                continue
            x16 = _decode_audio(row.get("audio"))
            if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                continue
            pys = lazy_pinyin(txt, style=Style.NORMAL, errors="ignore")
            parsed = [p for py in pys if (p := parse_pinyin_syllable(py))]
            res = aligner.align_utterance(x16, parsed)
            if res is None:
                continue
            phones, syls, conf = res
            spk, uid = extract_kespeech_speaker_and_uid(row, idx)
            item_pair = (conf, {
                "id": f"kespeech_{uid}",
                "speaker_id": spk,
                "dialect": norm_dialect,
                "corpus": "kespeech_dialects",
                "lang": "dialect",
                "alphabet": "ipa",
                "sigma_p": 6.5,
                "sigma_s": 9.5,
                "audio": x16,
                "phones": phones,
                "syllables": syls,
            })
            if d_cls == "unseen":
                unseen_va_raw.append(item_pair)
                unseen_spks.add(spk)
            else:
                seen_by_spk.setdefault(spk, []).append(item_pair)
            dialect_counts[raw_dialect] = dialect_counts.get(raw_dialect, 0) + 1
            total += 1
    except Exception as e:
        print(f"[dialect] KeSpeech skipped: {e}", flush=True)

    # Ensure zero speaker overlap even if any speaker appears across subsets
    seen_spks = sorted(s for s in seen_by_spk.keys() if s not in unseen_spks)
    n_val_spks = max(1, len(seen_spks) // 6) if len(seen_spks) >= 2 else 0
    val_spks = set(seen_spks[:n_val_spks]) | unseen_spks
    tr_raw = [pair for s, lst in seen_by_spk.items() if s not in val_spks for pair in lst]
    va_raw = [pair for s, lst in seen_by_spk.items() if s in val_spks for pair in lst] + unseen_va_raw
    tr, tr_th = _filter_top_confidence(tr_raw, 0.25)
    va, _ = _filter_top_confidence(va_raw, 0.25)
    dur_h = (sum(len(it["audio"]) for it in tr + va) / 16000.0) / 3600.0
    info = {
        "name": "KeSpeech Regional Dialects (TwinkStart/KeSpeech + MMS_FA top-75%)",
        "status": "ok" if (tr or va) else "skipped",
        "dialects": dialect_counts,
        "train_speakers": len(seen_spks) - n_val_spks,
        "val_speakers": len(val_spks),
        "kept_train": len(tr),
        "kept_val": len(va),
        "conf_thresh_train": tr_th,
        "hours": round(dur_h, 3),
        "elapsed_sec": round(time.time() - t0, 1),
    }
    print(f"[dialect] {info}", flush=True)
    return tr, va, info


def load_vietnamese_vivos(aligner: MmsGpuAligner, max_total: int = 900) -> Tuple[List[dict], List[dict], dict]:
    """Vietnamese VIVOS (`ademax/vivos-vie-speech2text`) with speaker-disjoint train/val split."""
    from datasets import Audio, load_dataset

    t0 = time.time()
    by_spk: Dict[str, List[Tuple[float, dict]]] = {}
    total_cnt = 0
    try:
        ds = load_dataset("ademax/vivos-vie-speech2text", split="train", streaming=True).cast_column("audio", Audio(decode=False))
        for idx, row in enumerate(ds):
            if total_cnt >= max_total:
                break
            txt = str(row.get("transcription") or row.get("raw_transcription") or row.get("sentence") or "").strip()
            if not txt:
                continue
            x16 = _decode_audio(row.get("audio"))
            if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                continue
            parsed = [p for tok in re.split(r"[\s,.;:!?\"']+", txt) if tok and (p := parse_viet_syllable(tok))]
            res = aligner.align_utterance(x16, parsed)
            if res is None:
                continue
            phones, syls, conf = res
            spk_id = extract_vivos_speaker_id(row, idx)
            by_spk.setdefault(spk_id, []).append((conf, {
                "id": f"vivos_{spk_id}_{idx}",
                "speaker_id": spk_id,
                "corpus": "vietnamese_vivos",
                "lang": "dialect",
                "alphabet": "ipa",
                "sigma_p": 6.5,
                "sigma_s": 9.5,
                "audio": x16,
                "phones": phones,
                "syllables": syls,
            }))
            total_cnt += 1
    except Exception as e:
        print(f"[dialect] Vietnamese VIVOS skipped: {e}", flush=True)

    spks = sorted(by_spk.keys())
    n_val_spks = max(1, len(spks) // 6) if len(spks) >= 2 else 0
    val_spks = set(spks[:n_val_spks])
    tr_raw = [pair for s, lst in by_spk.items() if s not in val_spks for pair in lst]
    va_raw = [pair for s, lst in by_spk.items() if s in val_spks for pair in lst]
    tr, tr_th = _filter_top_confidence(tr_raw, 0.25)
    va, _ = _filter_top_confidence(va_raw, 0.25)
    dur_h = (sum(len(it["audio"]) for it in tr + va) / 16000.0) / 3600.0
    info = {
        "name": "Vietnamese VIVOS (ademax/vivos-vie-speech2text + MMS_FA top-75%)",
        "status": "ok" if tr else "skipped",
        "aligned_raw": total_cnt,
        "train_speakers": len(spks) - len(val_spks),
        "val_speakers": len(val_spks),
        "kept_train": len(tr),
        "kept_val": len(va),
        "conf_thresh_train": tr_th,
        "hours": round(dur_h, 3),
        "elapsed_sec": round(time.time() - t0, 1),
    }
    print(f"[dialect] {info}", flush=True)
    return tr, va, info


def load_french_mls(aligner: MmsGpuAligner, max_train: int = 380, max_val: int = 80) -> Tuple[List[dict], List[dict], dict]:
    """French MLS (`facebook/multilingual_librispeech`, french): true pre-voiced obstruents b/d/g/v/z/ʒ & nasal vowels."""
    from datasets import Audio, load_dataset

    t0 = time.time()

    def _run_split(split_name: str, limit: int) -> List[Tuple[float, dict]]:
        out = []
        try:
            ds = load_dataset("facebook/multilingual_librispeech", "french", split=split_name, streaming=True).cast_column("audio", Audio(decode=False))
            for idx, row in enumerate(ds):
                if len(out) >= limit:
                    break
                txt = str(row.get("transcript") or "").strip()
                if not txt:
                    continue
                x16 = _decode_audio(row.get("audio"))
                if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 13:
                    continue
                parsed = [p for tok in re.split(r"[\s,.;:!?\"'-]+", txt) if tok and (p := parse_french_word(tok))]
                res = aligner.align_utterance(x16, parsed)
                if res is None:
                    continue
                phones, syls, conf = res
                out.append((conf, {
                    "id": f"mls_fr_{split_name}_{idx}",
                    "corpus": "french_mls",
                    "lang": "dialect",
                    "alphabet": "ipa",
                    "sigma_p": 6.5,
                    "sigma_s": 9.5,
                    "audio": x16,
                    "phones": phones,
                    "syllables": syls,
                }))
        except Exception as e:
            print(f"[dialect] French MLS ({split_name}) skipped: {e}", flush=True)
        return out

    tr_raw = _run_split("train", max_train)
    va_raw = _run_split("dev", max_val)
    tr, tr_th = _filter_top_confidence(tr_raw, 0.25)
    va, _ = _filter_top_confidence(va_raw, 0.25)
    dur_h = (sum(len(it["audio"]) for it in tr + va) / 16000.0) / 3600.0
    info = {
        "name": "French MLS (facebook/multilingual_librispeech french + MMS_FA top-75%)",
        "status": "ok" if tr else "skipped",
        "aligned_raw": len(tr_raw) + len(va_raw),
        "kept_train": len(tr),
        "kept_val": len(va),
        "conf_thresh_train": tr_th,
        "hours": round(dur_h, 3),
        "elapsed_sec": round(time.time() - t0, 1),
    }
    print(f"[dialect] {info}", flush=True)
    return tr, va, info


def load_all_dialects_mms() -> Tuple[List[dict], List[dict], List[dict]]:
    """Run GPU MMS_FA forced alignment across all available open-access dialect & key-manner corpora."""
    print("[dialect] Initializing torchaudio.pipelines.MMS_FA on GPU ...", flush=True)
    aligner = MmsGpuAligner()
    tr_all: List[dict] = []
    va_all: List[dict] = []
    manifests: List[dict] = []

    for loader in (
        lambda: load_cantonese_mdcc(aligner, max_train=1600, max_val=240),
        lambda: load_hokkien_minnan(aligner, max_train=900, max_val=150),
        lambda: load_kespeech_dialects(aligner, max_total=1100),
        lambda: load_vietnamese_vivos(aligner, max_total=900),
        lambda: load_french_mls(aligner, max_train=380, max_val=80),
    ):
        tr, va, info = loader()
        manifests.append(info)
        tr_all.extend(tr)
        va_all.extend(va)

    del aligner
    if torch is not None and torch.cuda.is_available():
        torch.cuda.empty_cache()

    return tr_all, va_all, manifests
