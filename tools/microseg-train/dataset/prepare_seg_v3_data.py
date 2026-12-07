"""
Cloud-oriented, resumable 10h-shard multi-teacher dataset & human-gold blind-eval builder
for `TGrid-Seg 3.0` (`SegNetV3-BiGRU-Pro`, <= 5 MB budget, 64-dim `features_v3`, 29-dim targets).

Key upgrades over `prepare_seg_v2_data.py`:
  1. ZERO 14M-frame cap: dynamic ~10h (`<= 3,600,000` frames) sharded memmaps with exact
     in-place `.npy` truncation, atomic `shard_XXX.done` sentinels, `--resume` restart safety,
     and optional Drive / zstd sync after every completed shard.
  2. Non-circular Human-Gold Blind Eval (`--mode build-blind`): strictly isolates manual gold
     (`TIMIT test`, `L2-ARCTIC` manual `/annotation/` with fixed spoken-phone triplets,
     `THCHS-30`/`AISHELL-3`, `DoReCo` fieldwork minority languages, local `01-14` Praat tracks)
     from consensus-aligned unseen dialects (`label_source` tagged explicitly) and emits BOTH
     constrained K-cut and unconstrained full-utterance boundary evaluation tasks.
  3. Replaces the 64%-accurate greedy CTC `wav2vec2-espeak` teacher with a 200 Hz SSL
     Multi-Teacher (`WavLM-Large` + `XLS-R-300M` weighted layers L6..L18, `--mode train-teacher`)
     + per-manner-pair lag-calibrated forced alignment consensus + zero-bias symmetric 5 ms
     acoustic refinement + whitened PCA `1024 -> 64` INT8 50 Hz hidden-state distillation cache.
  4. Full research/tool corpus scope (no NC exclusions; ALL bulk downloads strictly run in cloud
     via explicit `--mode` flags — local `--mode smoke-synthetic` runs 100% offline in < 5 s!).

Frozen Shard Schema (`#22` / `#25`):
  <out_dir>/manifest.json
  <out_dir>/<split>/shard_XXX/       (split in {"train", "val_gold", "val_dialect"})
    feats.npy          [N, 64]    float16
    pbnd.npy           [N, 2]     float16
    pbnd_dt.npy        [N, 2]     float16
    burst.npy          [N, 2]     float16
    sbnd.npy           [N]        float16
    sbnd_dt.npy        [N]        float16
    manner.npy         [N]        uint8
    attr.npy           [N, 12]    float16
    masks.npy          [N, 6]     uint8   ([pbnd_m, burst_m, sbnd_m, manner_m, attr_m, kd_m])
    spans.npy          [U, 2]     int64
    spans_50.npy       [U, 2]     int64   (len == (s1 - s0 + 1) // 2)
    utt_reliability.npy [U]       float32 (gold=1.0, mfa=0.8, consensus=0.5)
    utt_corpus_ids.npy [U]        int32
    kd_pbnd_logits.npy [N, 2]     float16 (optional when has_kd=true)
    kd_sbnd_logits.npy [N]        float16
    kd_uncert.npy      [N]        float16
    kd_ssl_pca.npy     [N_50, 64] int8
    kd_ssl_scale.npy   [64]       float32
    shard_meta.json
    shard_XXX.done
"""
from __future__ import annotations

import argparse
import email.utils
import gc
import hashlib
import io
import json
import logging
import math
import os
import random
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Sequence, Tuple, Union

import numpy as np
import soundfile as sf

try:
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
except ImportError:
    torch = None  # type: ignore[assignment]
    nn = None  # type: ignore[assignment]
    F = None  # type: ignore[assignment]

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from dataset.align_dialects_mms import (
    PerMannerPairLagCalibrator,
    cantonese_text_to_parsed_jyutping,
    classify_kespeech_dialect,
    extract_kespeech_speaker_and_uid,
    extract_mdcc_text,
    extract_minnan_speaker_id,
    extract_vivos_speaker_id,
    parse_french_word,
    parse_tailo_syllable,
    parse_viet_syllable,
)
from dataset.articulatory_map import (
    _is_timit_closure_release_pair,
    build_seg_v3_targets,
    refine_boundaries_5ms_acoustic,
    resolve_syllable_segments,
)
from dataset.augment_seg_v2 import (
    augment_seg_v2_utterance,
    generate_synthetic_rir_bank,
)
from dataset.ipa_manner_map import (
    ARTICULATORY_DIM_V3,
    MANNER_LIQUID_GLIDE,
    MANNER_NASAL,
    MANNER_SIL,
    MANNER_STOP_CL,
    MANNER_VOWEL,
    is_oov_or_uncertain_token,
    map_phone_to_manner_checked,
)
from dataset.prepare_corpora import (
    _sanitize_uid,
    decode_textgrid_bytes,
    is_esc50_human_row,
    is_gtzan_instrumental_row,
    parse_textgrid_str,
    safe_extract_tar,
    validate_zip_member,
    verify_file_sha256,
)
from dataset.prepare_seg_v2_data import (
    _truncate_npy_memmap_inplace,
    decode_audio_dict,
    fast_16k,
)


def split_val_and_blind_deterministic(
    items: Sequence[dict],
    corpus_namespace: str = "",
    blind_frac: float = 0.50,
) -> Tuple[List[dict], List[dict]]:
    """
    Cap-invariant, strictly deterministic speaker-hash partitioning into `(val_items, blind_items)`:
      - Assigns each speaker via `sha256(f"{corpus}:{speaker_id}")` independent of `max_val` or
        utterance count so calling across `build-blind`, `train-teacher`, and `extract-shards`
        with DIFFERENT `max_val` caps NEVER leaks a single blind speaker into `val_gold` or `train`!
      - Guarantees `set(val_spks).isdisjoint(set(blind_spks))` and `set(val_ids).isdisjoint(set(blind_ids))`.
    """
    val_items: List[dict] = []
    blind_items: List[dict] = []
    for idx, it in enumerate(items):
        ns = str(corpus_namespace or it.get("corpus") or "corpus").strip()
        spk = str(it.get("speaker_id") or "").strip()
        if not spk:
            uid = str(it.get("id") or f"item_{idx}").strip()
            parts = [p for p in re.split(r"[_\-]+", uid) if p]
            spk = f"{parts[0]}_{parts[1]}" if len(parts) >= 3 else uid
        digest = hashlib.sha256(f"tgrid_v3_split:{ns}:{spk}".encode("utf-8")).digest()
        h_norm = int.from_bytes(digest[:4], "big") / float(1 << 32)
        if h_norm < blind_frac:
            blind_items.append(it)
        else:
            val_items.append(it)
    return val_items, blind_items

logger = logging.getLogger(__name__)

FEATURE_DIM_V3 = 64
SSL_PCA_DIM = 64
DEFAULT_SHARD_MAX_FRAMES = 3_600_000  # 10.0 hours @ 100 Hz

# ---------------------------------------------------------------------------
# Preset Configurations (`--preset fast|full`, default `full`)
# ---------------------------------------------------------------------------

PRESET_CONFIGS: Dict[str, Dict[str, Any]] = {
    "fast": {
        # Single strongest SSL teacher (WavLM-Large only -> cuts teacher train/infer time in half!)
        # Balanced ~60-80h total across Tier-1 gold + all 7 key dialects (~50-70 min on Colab L4/A100).
        "secondary_ssl": None,
        "teacher_epochs": 5,
        "aug_copies": 1,
        "max_dialect_utts": 700,
        "noise_esc50": 300,
        "noise_gtzan": 150,
        "teacher_gold": {
            "timit_train": 1800,
            "timit_val": 240,
            "thchs30_train": 1200,
            "thchs30_val": 200,
            "aishell3_train_spks": 16,
            "aishell3_val_spks": 4,
            "aishell3_per_train": 50,
            "aishell3_per_val": 30,
            "l2a_per_train": 100,
            "l2a_per_val": 60,
            "ls_train": 800,
            "ls_val": 120,
        },
        "extract_gold": {
            "timit_train": 3600,
            "timit_val": 400,
            "thchs30_train": 2000,
            "thchs30_val": 240,
            "aishell3_train_spks": 36,
            "aishell3_val_spks": 6,
            "aishell3_per_train": 70,
            "aishell3_per_val": 45,
            "l2a_per_train": 180,
            "l2a_per_val": 120,
            "ls_train": 1600,
            "ls_val": 200,
            "vc_per_lang": 160,
        },
    },
    "full": {
        # Dual SSL teacher (WavLM-Large + XLS-R-300M) + full ~120-180h research corpus.
        "secondary_ssl": "facebook/wav2vec2-xls-r-300m",
        "teacher_epochs": 8,
        "aug_copies": 2,
        "max_dialect_utts": 2000,
        "noise_esc50": 520,
        "noise_gtzan": 260,
        "teacher_gold": {
            "timit_train": 2400,
            "timit_val": 260,
            "thchs30_train": 1600,
            "thchs30_val": 240,
            "aishell3_train_spks": 24,
            "aishell3_val_spks": 6,
            "aishell3_per_train": 60,
            "aishell3_per_val": 40,
            "l2a_per_train": 180,
            "l2a_per_val": 80,
            "ls_train": 1200,
            "ls_val": 160,
        },
        "extract_gold": {
            "timit_train": 4620,
            "timit_val": 400,
            "thchs30_train": 3600,
            "thchs30_val": 240,
            "aishell3_train_spks": 80,
            "aishell3_val_spks": 12,
            "aishell3_per_train": 85,
            "aishell3_per_val": 68,
            "l2a_per_train": 350,
            "l2a_per_val": 150,
            "ls_train": 3200,
            "ls_val": 300,
            "vc_per_lang": 400,
        },
    },
}


def resolve_preset_config(args: argparse.Namespace) -> Dict[str, Any]:
    """Resolve effective preset config applying explicit CLI overrides when provided."""
    preset = str(getattr(args, "preset", None) or "full").strip().lower()
    if preset not in PRESET_CONFIGS:
        raise ValueError(f"Unsupported preset {preset!r}; expected one of {tuple(PRESET_CONFIGS)}")
    base = PRESET_CONFIGS[preset]
    sec_arg = getattr(args, "secondary_ssl", None)
    if sec_arg is None:
        sec_ssl = base["secondary_ssl"]
    elif str(sec_arg).strip().lower() in ("none", "", "off", "false"):
        sec_ssl = None
    else:
        sec_ssl = str(sec_arg).strip()
    return {
        "preset": preset,
        "secondary_ssl": sec_ssl,
        "teacher_epochs": int(args.teacher_epochs) if getattr(args, "teacher_epochs", None) is not None else int(base["teacher_epochs"]),
        "aug_copies": int(args.aug_copies) if getattr(args, "aug_copies", None) is not None else int(base["aug_copies"]),
        "max_dialect_utts": int(args.max_dialect_utts) if getattr(args, "max_dialect_utts", None) is not None else int(base["max_dialect_utts"]),
        "noise_esc50": int(base["noise_esc50"]),
        "noise_gtzan": int(base["noise_gtzan"]),
        "teacher_gold": dict(base["teacher_gold"]),
        "extract_gold": dict(base["extract_gold"]),
    }


# ---------------------------------------------------------------------------
# Anti-429 HuggingFace Auth, Exponential Backoff & Resilient Stream Iterator
# ---------------------------------------------------------------------------

_HF_LOGGED_IN = False
_TOKEN_REDACT_RE = re.compile(r"hf_[A-Za-z0-9]{8,}")
_RETRY_AFTER_TEXT_RE = re.compile(r"retry[-_\s]+after\s*[:=]\s*(\d+(?:\.\d+)?)", re.IGNORECASE)
_TRANSIENT_HTTP_CODES = {429, 502, 503, 504}
_TRANSIENT_MSG_MARKERS = (
    "429",
    "too many requests",
    "rate limit",
    "502",
    "bad gateway",
    "503",
    "service unavailable",
    "504",
    "gateway timeout",
    "read timed out",
    "readtimeout",
    "connecttimeout",
    "connectionerror",
    "connection reset",
    "remotedisconnected",
    "remote end closed connection",
    "chunkedencodingerror",
    "protocolerror",
    "temporarily unavailable",
    "temporary failure in name resolution",
    "timed out",
)


def _redact_secrets(text: str) -> str:
    return _TOKEN_REDACT_RE.sub("hf_***REDACTED***", str(text))


def get_hf_token() -> Optional[str]:
    """Read HF auth token from `HF_TOKEN` or `HUGGING_FACE_HUB_TOKEN` (NEVER logs/prints token)."""
    raw = os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN") or ""
    tok = raw.strip().strip('"').strip("'")
    return tok if tok else None


def _parse_retry_after_value(raw_val: Any) -> Optional[float]:
    if raw_val is None:
        return None
    s = str(raw_val).strip()
    if not s:
        return None
    try:
        val = float(s)
        return val if math.isfinite(val) and val > 0.0 else None
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        delta = (dt - datetime.now(timezone.utc)).total_seconds()
        return float(delta) if math.isfinite(delta) and delta > 0.0 else None
    except Exception:
        return None


def _is_transient_hf_error(exc: BaseException) -> Tuple[bool, Optional[float]]:
    """
    Walk exception chain and classify transient HF / HTTP rate-limit & network errors
    (429 / 502 / 503 / 504 / ReadTimeout / ConnectionError), extracting `Retry-After` if present.
    """
    seen: set[int] = set()
    cur: Optional[BaseException] = exc
    transient = False
    retry_after: Optional[float] = None

    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        resp = getattr(cur, "response", None)
        status = getattr(resp, "status_code", None) if resp is not None else getattr(cur, "status_code", None)
        if isinstance(status, int) and status in _TRANSIENT_HTTP_CODES:
            transient = True

        headers = getattr(resp, "headers", None) if resp is not None else getattr(cur, "headers", None)
        if headers is not None and retry_after is None:
            ra_raw = None
            if hasattr(headers, "get"):
                ra_raw = headers.get("Retry-After") or headers.get("retry-after")
            elif isinstance(headers, dict):
                for hk, hv in headers.items():
                    if str(hk).lower() == "retry-after":
                        ra_raw = hv
                        break
            retry_after = _parse_retry_after_value(ra_raw)

        if isinstance(cur, (TimeoutError, ConnectionError)):
            transient = True
        cls_name = type(cur).__name__.lower()
        if any(k in cls_name for k in ("timeout", "connection", "protocol", "chunkedencoding", "sslerror")):
            transient = True

        msg = str(cur)
        msg_l = msg.lower()
        if any(m in msg_l for m in _TRANSIENT_MSG_MARKERS):
            transient = True
        if retry_after is None:
            m_ra = _RETRY_AFTER_TEXT_RE.search(msg)
            if m_ra:
                retry_after = _parse_retry_after_value(m_ra.group(1))

        cur = cur.__cause__ or cur.__context__

    return transient, retry_after


def _compute_backoff_sleep(
    attempt_idx: int,
    retry_after: Optional[float],
    base_sleep: float,
    max_sleep: float,
    rng: Optional[random.Random] = None,
) -> float:
    r = rng if rng is not None else random
    if retry_after is not None and retry_after > 0.0:
        base = min(float(max_sleep), max(1.0, float(retry_after)))
    else:
        base = min(float(max_sleep), float(base_sleep) * (2.0 ** max(0, int(attempt_idx))))
    jitter = base * r.uniform(0.05, 0.20)
    return min(float(max_sleep), base + jitter) if retry_after is None else min(float(max_sleep) * 1.1, base + jitter)


def hf_retry_call(
    fn: Callable[..., Any],
    *args: Any,
    max_retries: int = 8,
    base_sleep: float = 15.0,
    max_sleep: float = 180.0,
    desc: str = "",
    sleep_fn: Callable[[float], None] = time.sleep,
    rng: Optional[random.Random] = None,
    **kwargs: Any,
) -> Any:
    """
    Execute `fn(*args, **kwargs)` with jittered exponential backoff (`15 -> 30 -> 60 -> 120 -> 180s`)
    and `Retry-After` support on transient HTTP 429 / 502 / 503 / 504 / Timeout / Connection errors.
    """
    label = desc or getattr(fn, "__name__", "hf_call")
    for attempt in range(max_retries + 1):
        try:
            return fn(*args, **kwargs)
        except Exception as exc:
            is_trans, retry_after = _is_transient_hf_error(exc)
            if (not is_trans) or attempt >= max_retries:
                raise
            wait_s = _compute_backoff_sleep(attempt, retry_after, base_sleep, max_sleep, rng=rng)
            ra_note = f" (Retry-After={retry_after:.1f}s)" if retry_after is not None else ""
            print(
                f"[hf-retry] {label} transient error ({attempt + 1}/{max_retries}): "
                f"{_redact_secrets(str(exc))[:180]} -> sleeping {wait_s:.1f}s{ra_note}",
                flush=True,
            )
            sleep_fn(wait_s)
    raise RuntimeError(f"hf_retry_call exhausted retries for {label}")


class ResilientStreamIterator:
    """
    Wraps a streaming dataset factory `() -> Iterable` so transient mid-stream HTTP 429 / 503 /
    ReadTimeout / ConnectionError failures sleep with `Retry-After` + jittered exponential backoff
    and seamlessly resume at `yielded_count` (via `.skip(n)` on HF `IterableDataset` or fast-forward)
    without dropping or duplicating any item.
    """

    def __init__(
        self,
        stream_factory: Callable[[], Iterable[Any]],
        max_retries: int = 8,
        base_sleep: float = 15.0,
        max_sleep: float = 180.0,
        desc: str = "hf_stream",
        pace_every: int = 250,
        pace_sleep: float = 0.05,
        sleep_fn: Callable[[float], None] = time.sleep,
        rng: Optional[random.Random] = None,
    ) -> None:
        self.stream_factory = stream_factory
        self.max_retries = int(max_retries)
        self.base_sleep = float(base_sleep)
        self.max_sleep = float(max_sleep)
        self.desc = desc
        self.pace_every = int(pace_every)
        self.pace_sleep = float(pace_sleep)
        self.sleep_fn = sleep_fn
        self.rng = rng
        self.yielded_count = 0
        self.retry_events = 0

    def __iter__(self) -> Iterator[Any]:
        it: Optional[Iterator[Any]] = None
        consecutive_errors = 0

        while True:
            try:
                if it is None:
                    ds = self.stream_factory()
                    if self.yielded_count > 0:
                        if hasattr(ds, "skip") and callable(ds.skip):
                            ds = ds.skip(self.yielded_count)
                            it = iter(ds)
                        else:
                            it = iter(ds)
                            for _ in range(self.yielded_count):
                                next(it)
                    else:
                        it = iter(ds)
                item = next(it)
            except StopIteration:
                return
            except Exception as exc:
                is_trans, retry_after = _is_transient_hf_error(exc)
                if (not is_trans) or consecutive_errors >= self.max_retries:
                    raise
                wait_s = _compute_backoff_sleep(
                    consecutive_errors, retry_after, self.base_sleep, self.max_sleep, rng=self.rng
                )
                consecutive_errors += 1
                self.retry_events += 1
                ra_note = f" (Retry-After={retry_after:.1f}s)" if retry_after is not None else ""
                print(
                    f"[hf-stream-retry] {self.desc} at item #{self.yielded_count} "
                    f"({consecutive_errors}/{self.max_retries}): {_redact_secrets(str(exc))[:180]} "
                    f"-> sleeping {wait_s:.1f}s{ra_note}",
                    flush=True,
                )
                it = None
                self.sleep_fn(wait_s)
                continue

            self.yielded_count += 1
            consecutive_errors = 0
            if self.pace_every > 0 and self.pace_sleep > 0.0 and (self.yielded_count % self.pace_every == 0):
                self.sleep_fn(self.pace_sleep)
            yield item


def configure_hf_environment(work_dir: Optional[Path] = None, do_login: bool = True) -> Optional[str]:
    """
    Set polite anti-429 HuggingFace timeouts and cache paths under `work_dir/hf_cache`, and
    authenticate once via `huggingface_hub.login(...)` if `HF_TOKEN` is set (NEVER logs token!).
    """
    global _HF_LOGGED_IN
    os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "120")
    os.environ.setdefault("HF_HUB_ETAG_TIMEOUT", "60")
    os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "0")
    if work_dir is not None:
        hf_cache = Path(work_dir) / "hf_cache"
        hf_cache.mkdir(parents=True, exist_ok=True)
        os.environ.setdefault("HF_HOME", str(hf_cache))
        os.environ.setdefault("HF_DATASETS_CACHE", str(hf_cache / "datasets"))
        os.environ.setdefault("TRANSFORMERS_CACHE", str(hf_cache / "transformers"))

    tok = get_hf_token()
    if tok and do_login and not _HF_LOGGED_IN:
        try:
            import huggingface_hub

            hf_retry_call(
                huggingface_hub.login,
                token=tok,
                add_to_git_credential=False,
                max_retries=4,
                base_sleep=5.0,
                max_sleep=30.0,
                desc="huggingface_hub.login",
            )
            _HF_LOGGED_IN = True
            print(f"[hf-auth] HuggingFace Hub login active via HF_TOKEN (len={len(tok)}).", flush=True)
        except Exception as e:
            print(
                f"[hf-auth] huggingface_hub.login warning ({_redact_secrets(str(e))[:160]}); "
                "continuing with per-call token=...",
                flush=True,
            )
    return tok


def hf_load_dataset(*args: Any, desc: str = "", **kwargs: Any) -> Any:
    """`datasets.load_dataset` wrapped with HF_TOKEN injection and 429 exponential backoff."""
    from datasets import load_dataset

    tok = get_hf_token()
    call_kw = dict(kwargs)
    if tok and "token" not in call_kw:
        call_kw["token"] = tok
    label = desc or f"load_dataset({args[0] if args else ''})"
    return hf_retry_call(load_dataset, *args, desc=label, **call_kw)


def hf_download_file(**kwargs: Any) -> str:
    """`huggingface_hub.hf_hub_download` wrapped with HF_TOKEN injection and 429 exponential backoff."""
    from huggingface_hub import hf_hub_download

    tok = get_hf_token()
    call_kw = dict(kwargs)
    if tok and "token" not in call_kw:
        call_kw["token"] = tok
    if "cache_dir" not in call_kw and os.environ.get("HF_HOME"):
        call_kw["cache_dir"] = str(Path(os.environ["HF_HOME"]) / "hub")
    label = f"hf_hub_download({call_kw.get('repo_id', '')}/{call_kw.get('filename', '')})"
    return str(hf_retry_call(hf_hub_download, desc=label, **call_kw))


def hf_iter_dataset(
    *args: Any,
    cast_audio: bool = True,
    desc: str = "",
    pace_every: int = 250,
    pace_sleep: float = 0.05,
    **kwargs: Any,
) -> ResilientStreamIterator:
    """Create a `ResilientStreamIterator` over a HuggingFace streaming dataset with token + 429 recovery."""
    tok = get_hf_token()
    call_kw = dict(kwargs)
    call_kw["streaming"] = True
    if tok and "token" not in call_kw:
        call_kw["token"] = tok
    label = desc or f"stream({args[0] if args else ''})"

    def _factory() -> Iterable[Any]:
        from datasets import Audio, load_dataset

        ds = load_dataset(*args, **call_kw)
        if cast_audio and hasattr(ds, "features") and ds.features:
            for cname, feat in ds.features.items():
                if isinstance(feat, Audio):
                    ds = ds.cast_column(cname, Audio(decode=False))
        return ds

    return ResilientStreamIterator(_factory, desc=label, pace_every=pace_every, pace_sleep=pace_sleep)


# ---------------------------------------------------------------------------
# OpenSLR / Direct Bulk Archive Downloader (`aria2c` + safe tar extraction)
# ---------------------------------------------------------------------------

def _download_archive_aria2c(
    urls: Sequence[str],
    dest_path: Path,
    timeout: int = 1200,
) -> bool:
    """
    Download or resume a bulk archive into `dest_path` using `aria2c -c -x 8 -s 8 --max-tries=5 --retry-wait=5`
    (falling back to `curl` / `urllib` if `aria2c` is absent). Reuses cached complete files cleanly.
    """
    dest = Path(dest_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    aria2_ctrl = dest.parent / (dest.name + ".aria2")
    if dest.is_file() and (not aria2_ctrl.exists()) and dest.stat().st_size > 1024:
        return True

    has_aria2 = shutil.which("aria2c") is not None
    has_curl = shutil.which("curl") is not None
    for url in urls:
        try:
            print(f"[bulk-archive] Downloading/resuming {dest.name} from {url} ...", flush=True)
            if has_aria2:
                subprocess.run(
                    [
                        "aria2c",
                        "-c",
                        "-x",
                        "8",
                        "-s",
                        "8",
                        "--max-tries=5",
                        "--retry-wait=5",
                        url,
                        "-d",
                        str(dest.parent),
                        "-o",
                        dest.name,
                    ],
                    check=True,
                    timeout=timeout,
                )
                if dest.is_file() and (not aria2_ctrl.exists()) and dest.stat().st_size > 1024:
                    return True
            elif has_curl:
                subprocess.run(
                    ["curl", "-fL", "-C", "-", "--retry", "5", "--retry-delay", "5", "-o", str(dest), url],
                    check=True,
                    timeout=timeout,
                )
                if dest.is_file() and dest.stat().st_size > 1024:
                    return True
            else:
                tmp = dest.with_suffix(dest.suffix + ".part")
                urllib.request.urlretrieve(url, str(tmp))
                os.replace(tmp, dest)
                if dest.is_file() and dest.stat().st_size > 1024:
                    return True
        except Exception as e:
            print(f"[bulk-archive] Mirror failed ({url}): {e}", flush=True)
    return False


def _safe_extract_regular_audio_from_tar(
    tar_path: Path,
    dest_root: Path,
    suffixes: Tuple[str, ...] = (".wav", ".flac"),
    path_contains: Optional[str] = None,
    member_filter: Optional[Callable[[str], bool]] = None,
) -> List[Path]:
    """
    Safely extract ONLY regular audio files from a tar/tgz archive (skipping symlinks/hardlinks/
    devices — critical for OpenSLR SLR18 `data_thchs30.tgz` which includes `train/*.wav -> ../data/`
    symlinks!) with strict path-traversal defense.
    """
    root_resolved = Path(dest_root).resolve()
    root_resolved.mkdir(parents=True, exist_ok=True)
    extracted: List[Path] = []
    sfx_l = tuple(s.lower() for s in suffixes)

    with tarfile.open(tar_path, "r:*") as tf:
        for member in tf:
            if not member.isfile():
                continue  # safely skip dirs, symlinks, hardlinks, devices
            norm = member.name.replace("\\", "/")
            if not norm.lower().endswith(sfx_l):
                continue
            if path_contains and (path_contains not in norm):
                continue
            if member_filter is not None and not member_filter(norm):
                continue
            if norm.startswith("/") or re.match(r"^[A-Za-z]:", norm):
                continue
            parts = [pt for pt in norm.split("/") if pt and pt != "."]
            if ".." in parts:
                continue
            dest = (root_resolved / Path(*parts)).resolve()
            if not dest.is_relative_to(root_resolved):
                continue
            if dest.is_file() and dest.stat().st_size > 44:
                extracted.append(dest)
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            src = tf.extractfile(member)
            if src is None:
                continue
            with src, open(dest, "wb") as out_f:
                shutil.copyfileobj(src, out_f, length=256 * 1024)
            extracted.append(dest)
    return extracted


# ---------------------------------------------------------------------------
# Feature Extraction Bridge (Rust feat-dump-cli v3 -> Python features_ref_v3)
# ---------------------------------------------------------------------------

def _fallback_extract_features_v3_synthetic(pcm_16k: np.ndarray) -> np.ndarray:
    """
    Lightweight 64-dim fallback used ONLY in `--mode smoke-synthetic` if `model/features_ref_v3.py`
    has not been created yet. Production shard extraction requires `model.features_ref_v3` or `--feat-cli`.
    """
    x = np.asarray(pcm_16k, dtype=np.float32).reshape(-1)
    n_frames = len(x) // 160
    if n_frames <= 0:
        return np.zeros((0, FEATURE_DIM_V3), dtype=np.float32)
    feats = np.zeros((n_frames, FEATURE_DIM_V3), dtype=np.float32)
    hop = 160
    win = 320
    hann = (0.5 * (1.0 - np.cos(2.0 * np.pi * np.arange(win) / win))).astype(np.float32)
    xp = np.pad(x, (80, 240), mode="constant")
    starts = np.arange(n_frames, dtype=np.int64) * hop
    idx = starts[:, None] + np.arange(win, dtype=np.int64)[None, :]
    frames = xp[idx] * hann[None, :]
    spec = np.abs(np.fft.rfft(frames, n=512, axis=1)) ** 2 + 1e-10
    log_s = 10.0 * np.log10(spec)
    # Bin 257 FFT bins into 40 coarse log bands for ch[0..40]
    edges = np.linspace(1, 256, 41, dtype=np.int64)
    for b in range(40):
        lo, hi = int(edges[b]), max(int(edges[b]) + 1, int(edges[b + 1]))
        feats[:, b] = np.clip((np.mean(log_s[:, lo:hi], axis=1) + 60.0) / 35.0, -0.2, 1.4)
    rms_db = 10.0 * np.log10(np.mean(frames ** 2, axis=1) + 1e-10)
    feats[:, 44] = np.clip((rms_db + 70.0) / 70.0, 0.0, 1.0)
    feats[:, 45] = np.clip((rms_db - np.percentile(rms_db, 8)) / 35.0, -0.2, 1.4)
    # 5ms subframe energies & signed diffs
    sub0 = x[: n_frames * 160].reshape(n_frames, 2, 80)
    e0 = 10.0 * np.log10(np.mean(sub0[:, 0, :] ** 2, axis=1) + 1e-10)
    e1 = 10.0 * np.log10(np.mean(sub0[:, 1, :] ** 2, axis=1) + 1e-10)
    feats[:, 48] = np.clip((e0 + 60.0) / 35.0, -0.2, 1.4)
    feats[:, 49] = np.clip((e1 + 60.0) / 35.0, -0.2, 1.4)
    feats[1:, 52] = np.tanh((e0[1:] - e1[:-1]) / 15.0)
    feats[:, 53] = np.tanh((e1 - e0) / 15.0)
    return feats.astype(np.float32)


class FeatureV3Extractor:
    """
    Unified 64-dim `features_v3` extractor supporting:
      1. Compiled Rust `feat-dump-cli` (`v3-f32 <in.f32> <sr> <out.f32> [nf pk dr]` and
         `v3-batch <manifest.tsv> [threads]`, 8-byte LE `(u32 n_frames, u32 dim)` header),
      2. Python reference `model.features_ref_v3.extract_features_v3`,
      3. Optional synthetic-smoke fallback (`allow_fallback=True` ONLY in `--mode smoke-synthetic`).
    """

    def __init__(self, feat_cli: Optional[str] = None, allow_fallback: bool = False):
        self.feat_cli = str(feat_cli).strip() if feat_cli else ""
        self._py_extract: Optional[Callable[..., np.ndarray]] = None
        self._py_prescan: Optional[Callable[..., Any]] = None
        self._using_fallback = False

        try:
            from model.features_ref_v3 import extract_features_v3 as _ext_v3  # type: ignore[import-not-found]
            self._py_extract = _ext_v3
            try:
                from model.features_ref_v3 import prescan_global_energy_profile as _pre_v3  # type: ignore[import-not-found]
                self._py_prescan = _pre_v3
            except ImportError:
                from model.features_ref_v2 import prescan_global_energy_profile as _pre_v2
                self._py_prescan = _pre_v2
        except ImportError:
            if not allow_fallback and not (self.feat_cli and os.path.isfile(self.feat_cli)):
                raise RuntimeError(
                    "Neither `model.features_ref_v3` nor a valid `--feat-cli` binary is available. "
                    "Pass `--feat-cli` or ensure `tools/microseg-train/model/features_ref_v3.py` exists."
                )
            self._using_fallback = True
            logger.warning("[features_v3] model.features_ref_v3 not found; using synthetic-smoke fallback extractor.")

    @staticmethod
    def _read_feat_dump_f32(path: Path) -> np.ndarray:
        raw = path.read_bytes()
        if len(raw) < 8:
            raise ValueError(f"feat_dump_cli output too short ({len(raw)} B): {path}")
        n_frames, dim = struct.unpack("<II", raw[:8])
        if dim != FEATURE_DIM_V3:
            raise ValueError(f"feat_dump_cli dim mismatch: expected {FEATURE_DIM_V3}, got {dim}")
        arr = np.frombuffer(raw[8:], dtype="<f4")
        if arr.size != n_frames * dim:
            raise ValueError(f"feat_dump_cli payload mismatch: {arr.size} != {n_frames}*{dim}")
        return arr.reshape(n_frames, dim).astype(np.float32, copy=True)

    @staticmethod
    def _format_profile_args(global_profile: Optional[Any]) -> List[str]:
        if global_profile is None:
            return []
        if isinstance(global_profile, (tuple, list)) and len(global_profile) == 3:
            nf, pk, dr = (float(global_profile[0]), float(global_profile[1]), float(global_profile[2]))
        else:
            nf = float(global_profile.noise_floor_db)
            pk = float(global_profile.peak_ref_db)
            dr = float(global_profile.dynamic_range_db)
        return [f"{nf:.9g}", f"{pk:.9g}", f"{dr:.9g}"]

    def extract(self, pcm_16k: np.ndarray, global_profile: Optional[Any] = None) -> np.ndarray:
        clean = np.clip(np.nan_to_num(pcm_16k, nan=0.0, posinf=0.99, neginf=-0.99), -0.99, 0.99).astype("<f4")
        prof_args = self._format_profile_args(global_profile)
        if self.feat_cli and os.path.isfile(self.feat_cli):
            try:
                with tempfile.TemporaryDirectory() as td:
                    in_f = Path(td) / "in.f32"
                    out_f = Path(td) / "out.f32"
                    in_f.write_bytes(clean.tobytes())
                    cmd = [self.feat_cli, "v3-f32", str(in_f), "16000", str(out_f)] + prof_args
                    subprocess.run(cmd, capture_output=True, check=True, timeout=30)
                    feats = self._read_feat_dump_f32(out_f)
                    return np.clip(np.nan_to_num(feats, nan=0.0, posinf=0.0, neginf=0.0), -65000.0, 65000.0)
            except Exception as e:
                logger.warning(f"[features_v3] feat_cli v3-f32 failed ({e}); falling back to Python extractor.")

        if self._py_extract is not None:
            feats = self._py_extract(clean, 16000, global_profile=global_profile)
            feats = np.asarray(feats, dtype=np.float32)
            if feats.ndim == 2 and feats.shape[1] == FEATURE_DIM_V3:
                return np.clip(np.nan_to_num(feats, nan=0.0, posinf=0.0, neginf=0.0), -65000.0, 65000.0)
            raise ValueError(f"Unexpected features_v3 shape: {feats.shape}")

        return _fallback_extract_features_v3_synthetic(clean)

    def extract_batch(
        self,
        pcms_16k: Sequence[np.ndarray],
        threads: Optional[int] = None,
        global_profiles: Optional[Sequence[Optional[Any]]] = None,
    ) -> List[np.ndarray]:
        """Multi-threaded Rust `v3-batch` extractor with seamless Python fallback."""
        if not pcms_16k:
            return []
        if self.feat_cli and os.path.isfile(self.feat_cli) and len(pcms_16k) >= 2:
            try:
                with tempfile.TemporaryDirectory() as td:
                    td_p = Path(td)
                    man_lines: List[str] = []
                    out_paths: List[Path] = []
                    for i, pcm in enumerate(pcms_16k):
                        clean = np.clip(np.nan_to_num(pcm, nan=0.0, posinf=0.99, neginf=-0.99), -0.99, 0.99).astype("<f4")
                        in_f = td_p / f"in_{i:05d}.f32"
                        out_f = td_p / f"out_{i:05d}.f32"
                        in_f.write_bytes(clean.tobytes())
                        g_prof = global_profiles[i] if (global_profiles is not None and i < len(global_profiles)) else None
                        p_args = self._format_profile_args(g_prof)
                        cols = [str(in_f), "16000", str(out_f)] + p_args
                        man_lines.append("\t".join(cols))
                        out_paths.append(out_f)
                    man_f = td_p / "manifest.tsv"
                    man_f.write_text("\n".join(man_lines) + "\n", encoding="utf-8")
                    cmd = [self.feat_cli, "v3-batch", str(man_f)]
                    if threads is not None and int(threads) > 0:
                        cmd.append(str(int(threads)))
                    subprocess.run(cmd, capture_output=True, check=True, timeout=max(60, len(pcms_16k) * 5))
                    return [
                        np.clip(np.nan_to_num(self._read_feat_dump_f32(op), nan=0.0, posinf=0.0, neginf=0.0), -65000.0, 65000.0)
                        for op in out_paths
                    ]
            except Exception as e:
                logger.warning(f"[features_v3] feat_cli v3-batch failed ({e}); falling back to per-item extraction.")
        return [
            self.extract(p, global_profile=(global_profiles[i] if global_profiles is not None and i < len(global_profiles) else None))
            for i, p in enumerate(pcms_16k)
        ]


# ---------------------------------------------------------------------------
# Hard-Example Detector & Phonetic Triplet Cleaner
# ---------------------------------------------------------------------------

def clean_l2arctic_spoken_label(raw_label: str) -> str:
    """
    Clean L2-ARCTIC `"TARGET,ACTUAL,err_type"` mispronunciation triplet to ACTUAL spoken phone,
    preventing evaluation/training misclassification (15.8% of L2-ARCTIC blind phone labels).
    """
    s = raw_label.strip()
    if "," not in s:
        return s
    parts = [p.strip() for p in s.split(",")]
    if len(parts) >= 2:
        actual = re.sub(r"[*`_)(\s]+", "", parts[1])
        return actual if actual else "sil"
    return s


def is_hard_phonetic_utterance(
    phone_segs: Sequence[Tuple[float, float, str]],
    dur_sec: float,
    alphabet: str = "auto",
) -> Tuple[bool, List[str]]:
    """
    Identify utterances containing high-value linguistic boundary failure modes for 2x upsampling:
      1. V–V hiatus / consecutive vowel boundary,
      2. Nasal / liquid -> vowel transition,
      3. Aspirated stop / affricate (`Cʰ|V`),
      4. Unreleased checked-tone stop coda (`-p̚/-t̚/-k̚/-ʔ`),
      5. Multi-pause continuous sentence (`dur >= 3.0 s` with internal pause).
    """
    reasons: List[str] = []
    manners: List[Tuple[int, str, float, float]] = []
    n_internal_sil = 0
    for idx, (s, e, lbl) in enumerate(phone_segs):
        m, _ = map_phone_to_manner_checked(lbl, alphabet=alphabet)
        manners.append((m, lbl, float(s), float(e)))
        if m == MANNER_SIL and 0 < idx < len(phone_segs) - 1 and (float(e) - float(s)) >= 0.080:
            n_internal_sil += 1
        if "̚" in lbl or lbl.strip() == "ʔ":
            if "checked_coda" not in reasons:
                reasons.append("checked_coda")
        if "ʰ" in lbl and "aspirated_stop" not in reasons:
            reasons.append("aspirated_stop")

    for i in range(len(manners) - 1):
        m0, l0, _, _ = manners[i]
        m1, l1, _, _ = manners[i + 1]
        if m0 == MANNER_VOWEL and m1 == MANNER_VOWEL and "vv_hiatus" not in reasons:
            reasons.append("vv_hiatus")
        if m0 in (MANNER_NASAL, MANNER_LIQUID_GLIDE) and m1 == MANNER_VOWEL and "sonorant_vowel" not in reasons:
            reasons.append("sonorant_vowel")
    if dur_sec >= 3.0 and n_internal_sil >= 1:
        reasons.append("multi_pause_long")

    # Prioritize true minority hard classes (V-V hiatus, checked coda, multi-pause, aspirated)
    is_hard = any(r in ("vv_hiatus", "checked_coda", "multi_pause_long", "aspirated_stop") for r in reasons)
    return is_hard, reasons


# ---------------------------------------------------------------------------
# Exact Sharded Memmap V3 Writer (`#22` / `#25` Frozen Schema) + Atomic Resume
# ---------------------------------------------------------------------------

def _sync_shard_directory(shard_dir: Path, sync_dir: Path, use_zstd: bool = False) -> None:
    """Copy or zstd-archive a completed shard directory atomically into `sync_dir` (e.g. Google Drive)."""
    rel_parent = shard_dir.parent.name  # train / val_gold / val_dialect
    dst_parent = Path(sync_dir) / rel_parent
    dst_parent.mkdir(parents=True, exist_ok=True)
    if use_zstd:
        tar_tmp = dst_parent / f"{shard_dir.name}.tar.zst.tmp"
        tar_dst = dst_parent / f"{shard_dir.name}.tar.zst"
        try:
            import zstandard as zstd  # type: ignore[import-not-found]
            cctx = zstd.ZstdCompressor(level=3, threads=-1)
            with open(tar_tmp, "wb") as raw_out:
                with cctx.stream_writer(raw_out) as zout:
                    with tarfile.open(fileobj=zout, mode="w|") as tf:
                        tf.add(shard_dir, arcname=shard_dir.name)
            os.replace(tar_tmp, tar_dst)
            return
        except ImportError:
            logger.warning("[sync] zstandard not installed; falling back to direct directory sync.")

    dst_dir = dst_parent / shard_dir.name
    tmp_dir = dst_parent / f"{shard_dir.name}.tmp_sync"
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir)
    shutil.copytree(shard_dir, tmp_dir)
    if dst_dir.exists():
        shutil.rmtree(dst_dir)
    os.replace(tmp_dir, dst_dir)


class ShardedMemmapV3Writer:
    """
    Dynamic 10h-shard memmap writer strictly conforming to the frozen `#22`/`#25` schema.
    Automatically rolls over to `shard_001`, `shard_002`, ... with ZERO global frame limit,
    writes atomic `shard_XXX.done` sentinels, and supports `--resume` & `--sync-dir`.
    """

    def __init__(
        self,
        out_dir: Path,
        split_name: str,
        corpus_registry: List[str],
        max_frames_per_shard: int = DEFAULT_SHARD_MAX_FRAMES,
        has_kd: bool = False,
        ssl_scale: Optional[np.ndarray] = None,
        sync_dir: Optional[Path] = None,
        zstd_sync: bool = False,
        resume: bool = True,
    ):
        self.out_dir = Path(out_dir)
        self.split_name = _sanitize_uid(split_name)
        self.split_dir = self.out_dir / self.split_name
        self.split_dir.mkdir(parents=True, exist_ok=True)
        self.corpus_registry = corpus_registry
        self._corpus_to_id: Dict[str, int] = {c: i for i, c in enumerate(corpus_registry)}
        self.max_frames = max(1000, int(max_frames_per_shard))
        self.max_frames_50 = (self.max_frames + 1) // 2 + 16384
        self.has_kd = bool(has_kd)
        self.ssl_scale = (
            np.asarray(ssl_scale, dtype=np.float32).reshape(SSL_PCA_DIM)
            if ssl_scale is not None
            else np.ones((SSL_PCA_DIM,), dtype=np.float32) / 127.0
        )
        self.sync_dir = Path(sync_dir) if sync_dir else None
        self.zstd_sync = bool(zstd_sync)

        self.completed_shards: List[dict] = []
        self.shard_idx = 0
        if resume:
            for sdir in sorted(self.split_dir.glob("shard_*")):
                done_file = sdir / f"{sdir.name}.done"
                meta_file = sdir / "shard_meta.json"
                if done_file.is_file() and meta_file.is_file():
                    try:
                        m = json.loads(meta_file.read_text(encoding="utf-8"))
                        self.completed_shards.append(m)
                        num = int(sdir.name.split("_")[-1])
                        self.shard_idx = max(self.shard_idx, num + 1)
                    except Exception:
                        pass

        self._cur_dir: Optional[Path] = None
        self._cur_name: str = ""
        self._mm: Dict[str, Any] = {}
        self._paths: Dict[str, Path] = {}
        self.cursor = 0
        self.cursor_50 = 0
        self.utt_spans: List[Tuple[int, int]] = []
        self.utt_spans_50: List[Tuple[int, int]] = []
        self.utt_reliabilities: List[float] = []
        self.utt_corpus_ids: List[int] = []
        self.corpus_counts: Dict[str, int] = {}

    def _corpus_id(self, corpus_tag: str) -> int:
        if corpus_tag not in self._corpus_to_id:
            cid = len(self.corpus_registry)
            self.corpus_registry.append(corpus_tag)
            self._corpus_to_id[corpus_tag] = cid
        return self._corpus_to_id[corpus_tag]

    def _open_new_shard(self) -> None:
        self._cur_name = f"shard_{self.shard_idx:03d}"
        self._cur_dir = self.split_dir / self._cur_name
        # Remove any incomplete partial shard left by an interrupted cloud session
        if self._cur_dir.exists() and not (self._cur_dir / f"{self._cur_name}.done").is_file():
            shutil.rmtree(self._cur_dir)
        self._cur_dir.mkdir(parents=True, exist_ok=True)

        d = self._cur_dir
        specs: Dict[str, Tuple[Path, Any, Tuple[int, ...]]] = {
            "feats": (d / "feats.npy", np.float16, (self.max_frames, FEATURE_DIM_V3)),
            "pbnd": (d / "pbnd.npy", np.float16, (self.max_frames, 2)),
            "pbnd_dt": (d / "pbnd_dt.npy", np.float16, (self.max_frames, 2)),
            "burst": (d / "burst.npy", np.float16, (self.max_frames, 2)),
            "sbnd": (d / "sbnd.npy", np.float16, (self.max_frames,)),
            "sbnd_dt": (d / "sbnd_dt.npy", np.float16, (self.max_frames,)),
            "manner": (d / "manner.npy", np.uint8, (self.max_frames,)),
            "attr": (d / "attr.npy", np.float16, (self.max_frames, ARTICULATORY_DIM_V3)),
            "masks": (d / "masks.npy", np.uint8, (self.max_frames, 6)),
        }
        if self.has_kd:
            specs.update({
                "kd_pbnd_logits": (d / "kd_pbnd_logits.npy", np.float16, (self.max_frames, 2)),
                "kd_sbnd_logits": (d / "kd_sbnd_logits.npy", np.float16, (self.max_frames,)),
                "kd_uncert": (d / "kd_uncert.npy", np.float16, (self.max_frames,)),
                "kd_ssl_pca": (d / "kd_ssl_pca.npy", np.int8, (self.max_frames_50, SSL_PCA_DIM)),
            })

        self._paths = {k: p for k, (p, _, _) in specs.items()}
        self._mm = {
            k: np.lib.format.open_memmap(p, mode="w+", dtype=dt, shape=sh)
            for k, (p, dt, sh) in specs.items()
        }
        self.cursor = 0
        self.cursor_50 = 0
        self.utt_spans = []
        self.utt_spans_50 = []
        self.utt_reliabilities = []
        self.utt_corpus_ids = []
        self.corpus_counts = {}

    def flush_current_shard(self) -> Optional[dict]:
        if self._cur_dir is None:
            return None
        actual_n = self.cursor
        actual_n50 = self.cursor_50
        cur_dir = self._cur_dir
        cur_name = self._cur_name

        # Close all memmaps before truncating
        for k, mm in list(self._mm.items()):
            mm.flush()
            if getattr(mm, "_mmap", None) is not None:
                mm._mmap.close()
        self._mm.clear()
        gc.collect()

        if actual_n == 0:
            shutil.rmtree(cur_dir, ignore_errors=True)
            self._cur_dir = None
            return None

        for k, p in self._paths.items():
            rows = actual_n50 if k == "kd_ssl_pca" else actual_n
            _truncate_npy_memmap_inplace(p, rows)

        np.save(cur_dir / "spans.npy", np.asarray(self.utt_spans, dtype=np.int64))
        np.save(cur_dir / "spans_50.npy", np.asarray(self.utt_spans_50, dtype=np.int64))
        np.save(cur_dir / "utt_reliability.npy", np.asarray(self.utt_reliabilities, dtype=np.float32))
        np.save(cur_dir / "utt_corpus_ids.npy", np.asarray(self.utt_corpus_ids, dtype=np.int32))
        if self.has_kd:
            np.save(cur_dir / "kd_ssl_scale.npy", self.ssl_scale.astype(np.float32))

        meta = {
            "shard": cur_name,
            "split": self.split_name,
            "actual_frames": actual_n,
            "actual_frames_50": actual_n50,
            "num_utts": len(self.utt_spans),
            "hours": round(actual_n * 0.010 / 3600.0, 4),
            "has_kd": self.has_kd,
            "corpus_counts": dict(self.corpus_counts),
        }
        (cur_dir / "shard_meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
        # Atomic sentinel written strictly last!
        done_tmp = cur_dir / f"{cur_name}.done.tmp"
        done_final = cur_dir / f"{cur_name}.done"
        done_tmp.write_text(json.dumps({"completed_at": time.time(), "actual_frames": actual_n}), encoding="utf-8")
        os.replace(done_tmp, done_final)

        if self.sync_dir is not None:
            _sync_shard_directory(cur_dir, self.sync_dir, use_zstd=self.zstd_sync)

        self.completed_shards.append(meta)
        self.shard_idx += 1
        self._cur_dir = None
        print(f"[shard:{self.split_name}] Completed {cur_name}: {meta['num_utts']} utts, {meta['hours']:.3f}h (has_kd={self.has_kd})", flush=True)
        return meta

    def append_utterance(
        self,
        feats: np.ndarray,
        tgts: Dict[str, np.ndarray],
        corpus_tag: str,
        reliability: float = 1.0,
        kd_payload: Optional[Dict[str, np.ndarray]] = None,
    ) -> bool:
        t_len = int(feats.shape[0])
        if t_len < 20 or feats.shape[1] != FEATURE_DIM_V3:
            return False
        t_50 = (t_len + 1) // 2

        if self._cur_dir is None:
            self._open_new_shard()
        elif self.cursor + t_len > self.max_frames or self.cursor_50 + t_50 > self.max_frames_50:
            self.flush_current_shard()
            self._open_new_shard()

        if t_len > self.max_frames:
            return False

        s0, s1 = self.cursor, self.cursor + t_len
        h0, h1 = self.cursor_50, self.cursor_50 + t_50

        self._mm["feats"][s0:s1] = np.clip(np.nan_to_num(feats, nan=0.0, posinf=0.0, neginf=0.0), -65000.0, 65000.0).astype(np.float16)
        self._mm["pbnd"][s0:s1] = np.clip(np.nan_to_num(tgts["pbnd"], nan=0.0), 0.0, 1.0).astype(np.float16)
        self._mm["pbnd_dt"][s0:s1] = np.clip(np.nan_to_num(tgts["pbnd_dt"], nan=0.0), -1.0, 1.0).astype(np.float16)
        self._mm["burst"][s0:s1] = np.clip(np.nan_to_num(tgts["burst"], nan=0.0), 0.0, 1.0).astype(np.float16)
        self._mm["sbnd"][s0:s1] = np.clip(np.nan_to_num(tgts["sbnd"], nan=0.0), 0.0, 1.0).astype(np.float16)
        self._mm["sbnd_dt"][s0:s1] = np.clip(np.nan_to_num(tgts["sbnd_dt"], nan=0.0), -1.0, 1.0).astype(np.float16)
        self._mm["manner"][s0:s1] = tgts["manner"].astype(np.uint8)
        self._mm["attr"][s0:s1] = np.clip(np.nan_to_num(tgts["attr"], nan=0.0), 0.0, 1.0).astype(np.float16)

        masks_arr = tgts["masks"].astype(np.uint8).copy()
        if self.has_kd:
            if kd_payload is not None:
                def _fit_len(arr: np.ndarray, want: int) -> np.ndarray:
                    n = int(arr.shape[0])
                    if n >= want:
                        return arr[:want]
                    if n == 0:
                        return np.zeros((want,) + arr.shape[1:], dtype=arr.dtype)
                    pad_spec = [(0, want - n)] + [(0, 0)] * (arr.ndim - 1)
                    return np.pad(arr, pad_spec, mode="edge")

                self._mm["kd_pbnd_logits"][s0:s1] = np.clip(
                    np.nan_to_num(_fit_len(kd_payload["kd_pbnd_logits"], t_len), nan=0.0), -12.0, 12.0
                ).astype(np.float16)
                self._mm["kd_sbnd_logits"][s0:s1] = np.clip(
                    np.nan_to_num(_fit_len(kd_payload["kd_sbnd_logits"], t_len), nan=0.0), -12.0, 12.0
                ).astype(np.float16)
                self._mm["kd_uncert"][s0:s1] = np.clip(
                    np.nan_to_num(_fit_len(kd_payload["kd_uncert"], t_len), nan=0.0), 0.0, 1.0
                ).astype(np.float16)
                ssl_q = _fit_len(kd_payload["kd_ssl_pca"], t_50)
                self._mm["kd_ssl_pca"][h0:h1] = ssl_q.astype(np.int8)
                masks_arr[:, 5] = np.where(masks_arr[:, 0] > 0, 1, 0).astype(np.uint8)
            else:
                self._mm["kd_pbnd_logits"][s0:s1] = 0.0
                self._mm["kd_sbnd_logits"][s0:s1] = 0.0
                self._mm["kd_uncert"][s0:s1] = 0.0
                self._mm["kd_ssl_pca"][h0:h1] = 0
                masks_arr[:, 5] = 0
        else:
            masks_arr[:, 5] = 0

        self._mm["masks"][s0:s1] = masks_arr
        self.cursor = s1
        self.cursor_50 = h1
        self.utt_spans.append((s0, s1))
        self.utt_spans_50.append((h0, h1))
        self.utt_reliabilities.append(float(reliability))
        self.utt_corpus_ids.append(self._corpus_id(corpus_tag))
        self.corpus_counts[corpus_tag] = self.corpus_counts.get(corpus_tag, 0) + 1
        return True

    def finalize(self) -> List[dict]:
        self.flush_current_shard()
        return list(self.completed_shards)


# ---------------------------------------------------------------------------
# D0 Non-Circular Human-Gold Blind Eval Collector (Constrained + Unconstrained)
# ---------------------------------------------------------------------------

class BlindEvalV3Collector:
    """
    Writes strictly unseen WAVs + `blind_manifest_v3.jsonl` supporting:
      - Constrained K-cut phone & syllable tasks (`gt_cuts`, plus separate `burst_cuts`!),
      - Full-utterance unconstrained boundary detection tasks (`unconstrained_phone`, `unconstrained_syllable`),
      - Explicit `label_source` (`"manual"` | `"mfa"` | `"consensus"`) so human-gold metrics
        are NEVER polluted by teacher pseudo-labels,
      - Canonical TIMIT `cl+rel` merging in `gt_cuts` and L2-ARCTIC spoken-phone triplet cleaning!
    """

    def __init__(self, out_dir: Path):
        self.out_dir = Path(out_dir)
        self.wav_dir = self.out_dir / "wavs"
        self.wav_dir.mkdir(parents=True, exist_ok=True)
        self._wav_dir_resolved = self.wav_dir.resolve()
        self.tasks: List[dict] = []
        self.group_counts: Dict[str, int] = {}

    def add_utterance_tasks(
        self,
        uid: str,
        group: str,
        label_source: str,
        pcm_16k: np.ndarray,
        phone_segs: Sequence[Tuple[float, float, str]],
        syl_segs: Optional[Sequence[Tuple[float, float]]],
        alphabet: str = "auto",
        max_phone_tasks: int = 3,
        max_syl_tasks: int = 2,
        include_unconstrained: bool = True,
    ) -> None:
        safe_uid = _sanitize_uid(uid)
        wav_rel = f"wavs/{safe_uid}.wav"
        wav_path = self.out_dir / wav_rel
        if not wav_path.resolve().is_relative_to(self._wav_dir_resolved):
            raise ValueError(f"Unsafe blind eval wav path rejected: {uid!r}")
        wrote_wav = False

        def _ensure_wav() -> None:
            nonlocal wrote_wav
            if not wrote_wav:
                clean_w = np.clip(np.nan_to_num(pcm_16k, nan=0.0, posinf=0.99, neginf=-0.99), -0.99, 0.99)
                sf.write(str(wav_path), clean_w, 16000, subtype="PCM_16")
                wrote_wav = True

        # Canonicalize speech phones: clean L2-ARCTIC triplets, exclude OOV/SIL, merge TIMIT cl+rel!
        raw_clean: List[Tuple[float, float, str]] = []
        for s, e, lbl in phone_segs:
            s_f, e_f = float(s), float(e)
            if e_f <= s_f + 0.008 or is_oov_or_uncertain_token(lbl):
                continue
            clbl = clean_l2arctic_spoken_label(lbl) if alphabet in ("arpa", "auto") else lbl.strip()
            m, _ = map_phone_to_manner_checked(clbl, alphabet=alphabet)
            if m != MANNER_SIL:
                raw_clean.append((s_f, e_f, clbl))

        speech_phones: List[Tuple[float, float, str]] = []
        burst_times: List[float] = []
        idx_r = 0
        while idx_r < len(raw_clean):
            s, e, lbl = raw_clean[idx_r]
            if idx_r + 1 < len(raw_clean):
                ns, ne, nlbl = raw_clean[idx_r + 1]
                if _is_timit_closure_release_pair(lbl, e, nlbl, ns):
                    burst_times.append(0.5 * (e + ns))
                    speech_phones.append((s, ne, nlbl))
                    idx_r += 2
                    continue
            speech_phones.append((s, e, lbl))
            idx_r += 1

        # 1. Constrained K-cut phone split tasks
        if len(speech_phones) >= 3 and max_phone_tasks > 0:
            n_added = 0
            i = 0
            while i + 3 <= len(speech_phones) and n_added < max_phone_tasks:
                k = min(5, len(speech_phones) - i)
                chunk = speech_phones[i : i + k]
                ok = all(chunk[j + 1][0] - chunk[j][1] <= 0.080 for j in range(len(chunk) - 1))
                xmin, xmax = chunk[0][0], chunk[-1][1]
                if ok and 0.12 <= xmax - xmin <= 2.5:
                    gt_cuts = [0.5 * (chunk[j][1] + chunk[j + 1][0]) for j in range(len(chunk) - 1)]
                    in_bursts = [round(tb, 5) for tb in burst_times if xmin + 0.005 < tb < xmax - 0.005]
                    _ensure_wav()
                    self.tasks.append({
                        "group": group,
                        "label_source": label_source,
                        "wav": wav_rel,
                        "granularity": "phone",
                        "xmin": round(xmin, 5),
                        "xmax": round(xmax, 5),
                        "gt_cuts": [round(t, 5) for t in gt_cuts],
                        "burst_cuts": in_bursts,
                        "labels": [c[2] for c in chunk],
                    })
                    self.group_counts[f"{group}_phone"] = self.group_counts.get(f"{group}_phone", 0) + 1
                    n_added += 1
                    i += k
                else:
                    i += 1

        # 2. Constrained K-cut syllable split tasks
        clean_syls = [(float(s), float(e)) for s, e in (syl_segs or []) if float(e) > float(s) + 0.045]
        if len(clean_syls) >= 3 and max_syl_tasks > 0:
            n_added = 0
            i = 0
            while i + 3 <= len(clean_syls) and n_added < max_syl_tasks:
                k = min(6, len(clean_syls) - i)
                chunk = clean_syls[i : i + k]
                ok = all(chunk[j + 1][0] - chunk[j][1] <= 0.150 for j in range(len(chunk) - 1))
                xmin, xmax = chunk[0][0], chunk[-1][1]
                if ok and 0.35 <= xmax - xmin <= 5.5:
                    gt_cuts = [0.5 * (chunk[j][1] + chunk[j + 1][0]) for j in range(len(chunk) - 1)]
                    _ensure_wav()
                    self.tasks.append({
                        "group": group,
                        "label_source": label_source,
                        "wav": wav_rel,
                        "granularity": "syllable",
                        "xmin": round(xmin, 5),
                        "xmax": round(xmax, 5),
                        "gt_cuts": [round(t, 5) for t in gt_cuts],
                        "labels": [f"s{j}" for j in range(len(chunk))],
                    })
                    self.group_counts[f"{group}_syl"] = self.group_counts.get(f"{group}_syl", 0) + 1
                    n_added += 1
                    i += k
                else:
                    i += 1

        # 3. Unconstrained full-utterance boundary detection task (for Precision/Recall/Event-F1/R-val/OS!)
        if include_unconstrained and len(speech_phones) >= 4:
            dur_sec = len(pcm_16k) / 16000.0
            all_p_bnds: List[float] = []
            for idx_p, (s, e, _) in enumerate(speech_phones):
                if idx_p == 0 and 0.015 < s < dur_sec - 0.010:
                    all_p_bnds.append(s)
                if idx_p + 1 < len(speech_phones):
                    ns = speech_phones[idx_p + 1][0]
                    if ns > e + 0.015:
                        all_p_bnds.append(e)
                        all_p_bnds.append(ns)
                    else:
                        all_p_bnds.append(0.5 * (e + ns))
                elif e < dur_sec - 0.010:
                    all_p_bnds.append(e)
            uniq_p = sorted(set(round(t, 5) for t in all_p_bnds if 0.010 < t < dur_sec - 0.010))
            if len(uniq_p) >= 4:
                _ensure_wav()
                self.tasks.append({
                    "group": group,
                    "label_source": label_source,
                    "wav": wav_rel,
                    "granularity": "unconstrained_phone",
                    "xmin": 0.0,
                    "xmax": round(dur_sec, 5),
                    "gt_cuts": uniq_p,
                    "burst_cuts": [round(tb, 5) for tb in burst_times if 0.010 < tb < dur_sec - 0.010],
                    "labels": [c[2] for c in speech_phones],
                })
                self.group_counts[f"{group}_unconstrained_phone"] = (
                    self.group_counts.get(f"{group}_unconstrained_phone", 0) + 1
                )

    def finalize_bundle(self, tar_out_path: Path) -> dict:
        tar_p = Path(tar_out_path)
        tar_p.parent.mkdir(parents=True, exist_ok=True)
        manifest_path = self.out_dir / "blind_manifest_v3.jsonl"
        with open(manifest_path, "w", encoding="utf-8") as f:
            for t in self.tasks:
                f.write(json.dumps(t, ensure_ascii=False) + "\n")
        with tarfile.open(tar_p, "w:gz") as tf:
            tf.add(self.out_dir, arcname="blind_eval_v3")
        info = {
            "total_tasks": len(self.tasks),
            "groups": dict(sorted(self.group_counts.items())),
            "tar_path": str(tar_p),
            "tar_mb": round(tar_p.stat().st_size / (1024 * 1024), 2),
        }
        print(f"[blind-eval-v3] Saved {tar_p}: {info}", flush=True)
        return info


# ---------------------------------------------------------------------------
# Whitened PCA (1024 -> 64) + INT8 Quantizer for 50 Hz SSL Teacher States
# ---------------------------------------------------------------------------

class SslWhitenedPca64:
    """Streaming whitened PCA `D_in -> 64` + per-dim symmetric INT8 quantization (`[-127, 127]`)."""

    def __init__(self, out_dim: int = SSL_PCA_DIM, eps: float = 1e-4):
        self.out_dim = int(out_dim)
        self.eps = float(eps)
        self.mean: Optional[np.ndarray] = None
        self.proj: Optional[np.ndarray] = None  # [D_in, out_dim] float32 (already whitened!)
        self.scales: Optional[np.ndarray] = None  # [out_dim] float32

    def fit(self, samples_list: Sequence[np.ndarray]) -> dict:
        mat = np.concatenate([np.asarray(x, dtype=np.float64) for x in samples_list if len(x) > 0], axis=0)
        if mat.shape[0] < self.out_dim + 4:
            raise ValueError(f"Insufficient SSL frames ({mat.shape[0]}) to fit {self.out_dim}-dim PCA.")
        mean = np.mean(mat, axis=0)
        centered = mat - mean[None, :]
        cov = (centered.T @ centered) / max(1, mat.shape[0] - 1)
        eigvals, eigvecs = np.linalg.eigh(cov)
        order = np.argsort(eigvals)[::-1][: self.out_dim]
        top_vals = np.maximum(eigvals[order], self.eps)
        top_vecs = eigvecs[:, order]  # [D_in, out_dim]
        proj = (top_vecs / np.sqrt(top_vals)[None, :]).astype(np.float32)

        z = ((mat - mean[None, :]) @ proj.astype(np.float64)).astype(np.float32)
        p995 = np.percentile(np.abs(z), 99.5, axis=0)
        scales = np.maximum(p995 / 127.0, 1e-4).astype(np.float32)

        self.mean = mean.astype(np.float32)
        self.proj = proj
        self.scales = scales
        explained = float(np.sum(top_vals) / max(float(np.sum(np.maximum(eigvals, 0.0))), 1e-9))
        return {"n_frames": int(mat.shape[0]), "in_dim": int(mat.shape[1]), "explained_var": round(explained, 4)}

    def transform_int8(self, x_50hz: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        assert self.mean is not None and self.proj is not None and self.scales is not None
        z = (np.asarray(x_50hz, dtype=np.float32) - self.mean[None, :]) @ self.proj
        q = np.clip(np.round(z / self.scales[None, :]), -127.0, 127.0).astype(np.int8)
        return q, self.scales

    def save(self, path: Path) -> None:
        assert self.mean is not None and self.proj is not None and self.scales is not None
        np.savez(path, mean=self.mean, proj=self.proj, scales=self.scales)

    @classmethod
    def load(cls, path: Path) -> "SslWhitenedPca64":
        data = np.load(path)
        obj = cls(out_dim=int(data["scales"].shape[0]))
        obj.mean = data["mean"].astype(np.float32)
        obj.proj = data["proj"].astype(np.float32)
        obj.scales = data["scales"].astype(np.float32)
        return obj


# ---------------------------------------------------------------------------
# Tier-2 200 Hz SSL Multi-Teacher (`WavLM-Large` + `XLS-R-300M`, Layers L6..L18)
# ---------------------------------------------------------------------------

def peak_pick_event_f1(
    pred_probs_200hz: np.ndarray,
    gt_bnds_sec: Sequence[float],
    thresh: float = 0.35,
    min_dist_bins: int = 4,
    tol_sec: float = 0.020,
) -> Tuple[float, float, float, float]:
    """Peak-pick 200 Hz boundary probability curve and compute `(precision, recall, f1, r_val)`."""
    n = len(pred_probs_200hz)
    preds: List[float] = []
    if n >= 3:
        cand = [
            i for i in range(1, n - 1)
            if pred_probs_200hz[i] >= thresh
            and pred_probs_200hz[i] >= pred_probs_200hz[i - 1]
            and pred_probs_200hz[i] > pred_probs_200hz[i + 1]
        ]
        cand.sort(key=lambda idx: float(pred_probs_200hz[idx]), reverse=True)
        chosen: List[int] = []
        for c in cand:
            if all(abs(c - ch) >= min_dist_bins for ch in chosen):
                chosen.append(c)
        chosen.sort()
        preds = [(c + 0.5) * 0.005 for c in chosen]

    gts = sorted(float(t) for t in gt_bnds_sec)
    if not gts and not preds:
        return 1.0, 1.0, 1.0, 1.0
    if not gts or not preds:
        return 0.0, 0.0, 0.0, -1.0

    # Greedy 1-to-1 closest matching within ±tol_sec
    used_gt = set()
    hits = 0
    for pt in preds:
        best_j = -1
        best_d = tol_sec + 1e-9
        for j, gt in enumerate(gts):
            if j in used_gt:
                continue
            d = abs(pt - gt)
            if d <= tol_sec and d < best_d:
                best_d = d
                best_j = j
        if best_j >= 0:
            used_gt.add(best_j)
            hits += 1

    prec = hits / max(len(preds), 1)
    rec = hits / max(len(gts), 1)
    f1 = 2.0 * prec * rec / max(prec + rec, 1e-9)
    os_rate = (len(preds) - len(gts)) / max(len(gts), 1)
    r1 = math.sqrt((1.0 - rec) ** 2 + os_rate ** 2)
    r2 = (-os_rate + rec - 1.0) / math.sqrt(2.0)
    r_val = 1.0 - (abs(r1) + abs(r2)) / 2.0
    return prec, rec, f1, r_val


if nn is not None:
    class SslBoundaryDecoderHead(nn.Module):
        """
        Lightweight trainable 50 Hz -> 100 Hz / 200 Hz boundary + manner + 12-attr head on
        weighted intermediate layers L6..L18 of frozen `WavLM-Large` / `XLS-R-300M`.
        """

        def __init__(self, in_dim: int = 1024, num_layers: int = 13, hid: int = 256):
            super().__init__()
            self.layer_weights = nn.Parameter(torch.zeros(num_layers))
            self.in_norm = nn.LayerNorm(in_dim)
            self.proj = nn.Conv1d(in_dim, hid, kernel_size=1)
            self.conv1 = nn.Sequential(
                nn.Conv1d(hid, hid, kernel_size=5, padding=2, groups=hid),
                nn.Conv1d(hid, hid, kernel_size=1),
                nn.SiLU(),
            )
            self.up2 = nn.Conv1d(hid, hid * 2, kernel_size=1)
            self.refine = nn.Sequential(
                nn.Conv1d(hid, hid, kernel_size=5, padding=2, groups=hid),
                nn.Conv1d(hid, hid, kernel_size=1),
                nn.SiLU(),
            )
            # 25 logits @ 100 Hz: [0:2] pbnd_5ms, [2:4] burst_5ms, [4] sbnd_10ms, [5:13] manner, [13:25] attr_12
            self.head = nn.Conv1d(hid, 25, kernel_size=1)
            with torch.no_grad():
                self.head.bias[:5].fill_(-2.8)

        def fuse_layers(self, hidden_states: Sequence[torch.Tensor]) -> torch.Tensor:
            # hidden_states: list of `num_layers` tensors `[B, T_50, D]`
            w = torch.softmax(self.layer_weights, dim=0)
            stacked = torch.stack(list(hidden_states), dim=0)  # [L, B, T_50, D]
            return torch.einsum("l,lbtd->btd", w, stacked)

        def forward(self, fused_50hz: torch.Tensor, target_t100: int) -> torch.Tensor:
            h = self.in_norm(fused_50hz).transpose(1, 2)  # [B, D, T_50]
            h = F.silu(self.proj(h))
            h = h + self.conv1(h)
            u = F.silu(self.up2(h))  # [B, 2*H, T_50]
            B, C2, T50 = u.shape
            H = C2 // 2
            u = u.view(B, 2, H, T50).permute(0, 2, 3, 1).reshape(B, H, T50 * 2)
            if u.shape[-1] > target_t100:
                u = u[:, :, :target_t100]
            elif u.shape[-1] < target_t100:
                u = F.pad(u, (0, target_t100 - u.shape[-1]), mode="replicate")
            u = u + self.refine(u)
            return self.head(u).transpose(1, 2)  # [B, T_100, 25]


class SslMultiTeacher200Hz:
    """
    Cloud GPU 200 Hz SSL Multi-Teacher wrapping `microsoft/wavlm-large` + optional
    `facebook/wav2vec2-xls-r-300m` (frozen backbones, layers L6..L18 weighted fusion).
    Provides:
      - `train_on_gold(...)`: BF16 AMP training with peak-picked Event-F1@20ms checkpointing,
      - `fit_pca64(...)`: whitened PCA `1024 -> 64` for 50 Hz hidden-state KD,
      - `infer_utterance(...)`: returns soft `kd_pbnd_logits`, `kd_sbnd_logits`, `kd_uncert`,
        `kd_ssl_pca`, plus peak-picked 5 ms phone & 10 ms syllable boundary candidates!
    """

    def __init__(
        self,
        primary_model_id: str = "microsoft/wavlm-large",
        secondary_model_id: Optional[str] = "facebook/wav2vec2-xls-r-300m",
        layer_start: int = 6,
        layer_end: int = 18,
        device: Optional[str] = None,
    ):
        if torch is None:
            raise ImportError("PyTorch is required for SslMultiTeacher200Hz.")
        from transformers import AutoModel

        self.device = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))
        self.layer_start = int(layer_start)
        self.layer_end = int(layer_end)
        self.n_layers = self.layer_end - self.layer_start + 1

        tok = get_hf_token()
        hf_kw: Dict[str, Any] = {"token": tok} if tok else {}

        print(f"[ssl-teacher] Loading primary backbone {primary_model_id} on {self.device} ...", flush=True)
        self.primary = hf_retry_call(
            AutoModel.from_pretrained, primary_model_id, desc=f"AutoModel({primary_model_id})", **hf_kw
        ).eval().to(self.device)
        for p in self.primary.parameters():
            p.requires_grad = False
        self.d_primary = int(self.primary.config.hidden_size)
        self.primary_head = SslBoundaryDecoderHead(self.d_primary, self.n_layers, hid=256).to(self.device)

        self.secondary = None
        self.secondary_head = None
        self.d_secondary = 0
        if secondary_model_id:
            try:
                print(f"[ssl-teacher] Loading secondary backbone {secondary_model_id} on {self.device} ...", flush=True)
                self.secondary = hf_retry_call(
                    AutoModel.from_pretrained, secondary_model_id, desc=f"AutoModel({secondary_model_id})", **hf_kw
                ).eval().to(self.device)
                for p in self.secondary.parameters():
                    p.requires_grad = False
                self.d_secondary = int(self.secondary.config.hidden_size)
                self.secondary_head = SslBoundaryDecoderHead(self.d_secondary, self.n_layers, hid=256).to(self.device)
            except Exception as e:
                print(
                    f"[ssl-teacher] Secondary backbone skipped ({_redact_secrets(str(e))}); continuing with primary only.",
                    flush=True,
                )

        self.pca = SslWhitenedPca64(out_dim=SSL_PCA_DIM)

    @torch.no_grad()
    def _extract_backbone_layers(self, backbone: nn.Module, wav_b: torch.Tensor) -> List[torch.Tensor]:
        use_bf16 = self.device.type == "cuda" and torch.cuda.is_bf16_supported()
        with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_bf16):
            out = backbone(wav_b, output_hidden_states=True)
        hs = out.hidden_states[self.layer_start : self.layer_end + 1]
        return [h.float() for h in hs]

    def save_checkpoint(self, path: Path, extra: Optional[dict] = None) -> None:
        payload: Dict[str, Any] = {
            "primary_head": self.primary_head.state_dict(),
            "layer_start": self.layer_start,
            "layer_end": self.layer_end,
            "extra": extra or {},
        }
        if self.secondary_head is not None:
            payload["secondary_head"] = self.secondary_head.state_dict()
        tmp = path.with_suffix(".pt.tmp")
        torch.save(payload, tmp)
        os.replace(tmp, path)

    def load_checkpoint(self, path: Path) -> None:
        ckpt = torch.load(path, map_location=self.device, weights_only=True)
        self.primary_head.load_state_dict(ckpt["primary_head"])
        if self.secondary_head is not None and "secondary_head" in ckpt:
            self.secondary_head.load_state_dict(ckpt["secondary_head"])

    def train_on_gold(
        self,
        train_items: Sequence[dict],
        val_items: Sequence[dict],
        ckpt_dir: Path,
        epochs: int = 8,
        lr: float = 8e-4,
        resume: bool = True,
    ) -> dict:
        ckpt_dir.mkdir(parents=True, exist_ok=True)
        last_p = ckpt_dir / "teacher_last.pt"
        best_p = ckpt_dir / "teacher_best.pt"
        start_ep = 1
        best_f1 = -1.0

        if resume and last_p.is_file():
            ckpt = torch.load(last_p, map_location=self.device, weights_only=True)
            self.primary_head.load_state_dict(ckpt["primary_head"])
            if self.secondary_head is not None and "secondary_head" in ckpt:
                self.secondary_head.load_state_dict(ckpt["secondary_head"])
            start_ep = int(ckpt.get("extra", {}).get("epoch", 0)) + 1
            best_f1 = float(ckpt.get("extra", {}).get("best_f1", -1.0))
            print(f"[ssl-teacher] Resumed from epoch {start_ep - 1} (best_f1={best_f1:.4f})", flush=True)

        params = list(self.primary_head.parameters()) + (
            list(self.secondary_head.parameters()) if self.secondary_head is not None else []
        )
        opt = torch.optim.AdamW(params, lr=lr, weight_decay=1e-4)
        rng = np.random.default_rng(2026)

        for ep in range(start_ep, epochs + 1):
            self.primary_head.train()
            if self.secondary_head is not None:
                self.secondary_head.train()
            order = rng.permutation(len(train_items))
            tot_loss = 0.0
            n_steps = 0
            for idx in order:
                it = train_items[int(idx)]
                x16 = it["audio"]
                t100 = len(x16) // 160
                if t100 < 25:
                    continue
                tgts = build_seg_v3_targets(
                    num_frames=t100,
                    phone_segs=it["phones"],
                    syl_segs=it.get("syllables"),
                    pcm_16k=x16,
                    alphabet=it.get("alphabet", "auto"),
                    sigma_p_sec=float(it.get("sigma_p", 4.8)) / 1000.0,
                    sigma_s_sec=float(it.get("sigma_s", 8.0)) / 1000.0,
                )
                wav_norm = (x16 - float(np.mean(x16))) / (float(np.std(x16)) + 1e-6)
                wav_t = torch.from_numpy(wav_norm.astype(np.float32)).unsqueeze(0).to(self.device)

                pb_t = torch.from_numpy(tgts["pbnd"]).unsqueeze(0).to(self.device)
                bu_t = torch.from_numpy(tgts["burst"]).unsqueeze(0).to(self.device)
                sb_t = torch.from_numpy(tgts["sbnd"]).unsqueeze(0).to(self.device)
                ma_t = torch.from_numpy(tgts["manner"]).long().unsqueeze(0).to(self.device)
                at_t = torch.from_numpy(tgts["attr"]).unsqueeze(0).to(self.device)
                mk_t = torch.from_numpy(tgts["masks"]).float().unsqueeze(0).to(self.device)

                def _branch_loss(backbone: nn.Module, head: SslBoundaryDecoderHead) -> torch.Tensor:
                    hs = self._extract_backbone_layers(backbone, wav_t)
                    fused = head.fuse_layers(hs)
                    lg = head(fused, t100)
                    mp = mk_t[:, :, 0:1]
                    mb = mk_t[:, :, 1:2]
                    ms = mk_t[:, :, 2]
                    mm = mk_t[:, :, 3]
                    ma_m = mk_t[:, :, 4:5]
                    l_p = (F.binary_cross_entropy_with_logits(lg[:, :, 0:2], pb_t, reduction="none") * (1.0 + 2.5 * pb_t) * mp).sum() / mp.sum().clamp(min=1.0)
                    l_b = (F.binary_cross_entropy_with_logits(lg[:, :, 2:4], bu_t, reduction="none") * (1.0 + 2.0 * bu_t) * mb).sum() / mb.sum().clamp(min=1.0)
                    l_s = (F.binary_cross_entropy_with_logits(lg[:, :, 4], sb_t, reduction="none") * (1.0 + 2.5 * sb_t) * ms).sum() / ms.sum().clamp(min=1.0)
                    l_m = (F.cross_entropy(lg[:, :, 5:13].reshape(-1, 8), ma_t.reshape(-1), reduction="none") * mm.reshape(-1)).sum() / mm.sum().clamp(min=1.0)
                    l_a = (F.binary_cross_entropy_with_logits(lg[:, :, 13:25], at_t, reduction="none") * ma_m).sum() / (ma_m.sum().clamp(min=1.0) * 12.0)
                    return 2.5 * l_p + 1.0 * l_b + 2.0 * l_s + 0.8 * l_m + 0.8 * l_a

                opt.zero_grad(set_to_none=True)
                loss = _branch_loss(self.primary, self.primary_head)
                if self.secondary is not None and self.secondary_head is not None:
                    loss = loss + _branch_loss(self.secondary, self.secondary_head)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(params, 2.0)
                opt.step()
                tot_loss += float(loss.detach().item())
                n_steps += 1

            # Metric-aligned validation using peak-picked Event F1@20ms (never val_loss!)
            val_f1s: List[float] = []
            self.primary_head.eval()
            if self.secondary_head is not None:
                self.secondary_head.eval()
            for it in val_items[:120]:
                out = self.infer_utterance(it["audio"], return_pca=False)
                p200 = 1.0 / (1.0 + np.exp(-np.clip(out["kd_pbnd_logits"].reshape(-1), -12.0, 12.0)))
                gt_bnds = [float(e) for _, e, lbl in it["phones"][:-1] if map_phone_to_manner_checked(lbl, it.get("alphabet", "auto"))[0] != MANNER_SIL]
                _, _, f1, _ = peak_pick_event_f1(p200, gt_bnds, thresh=0.35, tol_sec=0.020)
                val_f1s.append(f1)
            mean_f1 = float(np.mean(val_f1s)) if val_f1s else 0.0
            print(f"[ssl-teacher ep {ep:02d}/{epochs}] loss={tot_loss/max(1,n_steps):.4f} val_event_F1@20ms={100*mean_f1:.2f}%", flush=True)
            self.save_checkpoint(last_p, extra={"epoch": ep, "best_f1": max(best_f1, mean_f1)})
            if mean_f1 >= best_f1:
                best_f1 = mean_f1
                self.save_checkpoint(best_p, extra={"epoch": ep, "best_f1": best_f1})

        if best_p.is_file():
            self.load_checkpoint(best_p)
        return {"best_val_event_f1_20ms": round(100.0 * best_f1, 2)}

    @torch.no_grad()
    def fit_pca64(self, items: Sequence[dict], max_utts: int = 400, save_path: Optional[Path] = None) -> dict:
        self.primary_head.eval()
        feats_50: List[np.ndarray] = []
        for it in items[:max_utts]:
            x16 = it["audio"]
            if len(x16) < 3200:
                continue
            wav_norm = (x16 - float(np.mean(x16))) / (float(np.std(x16)) + 1e-6)
            wav_t = torch.from_numpy(wav_norm.astype(np.float32)).unsqueeze(0).to(self.device)
            hs = self._extract_backbone_layers(self.primary, wav_t)
            fused = self.primary_head.fuse_layers(hs)[0].cpu().numpy()
            feats_50.append(fused)
        stats = self.pca.fit(feats_50)
        if save_path is not None:
            self.pca.save(save_path)
        print(f"[ssl-teacher] Fitted whitened PCA 1024->64: {stats}", flush=True)
        return stats

    @torch.no_grad()
    def infer_utterance(self, pcm_16k: np.ndarray, return_pca: bool = True) -> Dict[str, np.ndarray]:
        self.primary_head.eval()
        t100 = len(pcm_16k) // 160
        t50 = (t100 + 1) // 2
        wav_norm = (pcm_16k - float(np.mean(pcm_16k))) / (float(np.std(pcm_16k)) + 1e-6)
        wav_t = torch.from_numpy(wav_norm.astype(np.float32)).unsqueeze(0).to(self.device)

        hs1 = self._extract_backbone_layers(self.primary, wav_t)
        fused1 = self.primary_head.fuse_layers(hs1)
        lg1 = self.primary_head(fused1, t100)[0].cpu().numpy()  # [T_100, 25]

        if self.secondary is not None and self.secondary_head is not None:
            self.secondary_head.eval()
            hs2 = self._extract_backbone_layers(self.secondary, wav_t)
            fused2 = self.secondary_head.fuse_layers(hs2)
            lg2 = self.secondary_head(fused2, t100)[0].cpu().numpy()
            # Teacher ensemble average + per-frame inter-teacher agreement as uncertainty weight!
            pb_lg = 0.5 * (lg1[:, 0:2] + lg2[:, 0:2])
            sb_lg = 0.5 * (lg1[:, 4] + lg2[:, 4])
            p1 = 1.0 / (1.0 + np.exp(-np.clip(lg1[:, 0:2], -12.0, 12.0)))
            p2 = 1.0 / (1.0 + np.exp(-np.clip(lg2[:, 0:2], -12.0, 12.0)))
            agree = 1.0 - np.mean(np.abs(p1 - p2), axis=-1)
            uncert = np.clip(agree, 0.1, 1.0).astype(np.float32)
        else:
            pb_lg = lg1[:, 0:2]
            sb_lg = lg1[:, 4]
            p1 = 1.0 / (1.0 + np.exp(-np.clip(pb_lg, -12.0, 12.0)))
            # Self-certainty proxy (confident near 0 or 1)
            uncert = np.clip(1.0 - 2.0 * np.mean(p1 * (1.0 - p1), axis=-1), 0.2, 1.0).astype(np.float32)

        out: Dict[str, np.ndarray] = {
            "kd_pbnd_logits": np.clip(pb_lg, -12.0, 12.0).astype(np.float32),
            "kd_sbnd_logits": np.clip(sb_lg, -12.0, 12.0).astype(np.float32),
            "kd_uncert": uncert,
            "manner_logits": lg1[:, 5:13].astype(np.float32),
        }
        if return_pca and self.pca.proj is not None:
            h50 = fused1[0].cpu().numpy()
            if h50.shape[0] > t50:
                h50 = h50[:t50]
            elif h50.shape[0] < t50:
                h50 = np.pad(h50, ((0, t50 - h50.shape[0]), (0, 0)), mode="edge")
            q, sc = self.pca.transform_int8(h50)
            out["kd_ssl_pca"] = q
            out["kd_ssl_scale"] = sc
        return out


# ---------------------------------------------------------------------------
# D1 Full-Research Cloud Corpus Loaders (OpenSLR Bulk Priority + Anti-429 HF)
# ---------------------------------------------------------------------------

def load_timit_v3(max_train: int = 4620, max_val: int = 400) -> Tuple[List[dict], List[dict]]:
    """
    Token-authenticated, 429-resilient TIMIT loader (`kylelovesllms/timit_asr`, cached in HF_HOME)
    preserving `speaker_id` and lexical `word_detail` for accurate English syllable boundaries.
    """
    from datasets import Audio

    print("[corpus] Loading TIMIT v3 (kylelovesllms/timit_asr, cached + 429-resilient) ...", flush=True)
    ds_tr = hf_load_dataset("kylelovesllms/timit_asr", split="train", desc="TIMIT/train").cast_column("audio", Audio(decode=False))
    ds_te = hf_load_dataset("kylelovesllms/timit_asr", split="test", desc="TIMIT/test").cast_column("audio", Audio(decode=False))

    def _parse(ds: Any, limit: int, tag: str) -> List[dict]:
        out: List[dict] = []
        for idx, row in enumerate(ds):
            if len(out) >= limit:
                break
            aud = row.get("audio")
            x16 = decode_audio_dict(aud)
            if x16 is None or len(x16) < 3200:
                continue
            ph_raw = row.get("phonetic_detail") or []
            phones: List[Tuple[float, float, str]] = []
            if isinstance(ph_raw, list) and ph_raw and isinstance(ph_raw[0], dict):
                max_t = max(float(p["stop"]) for p in ph_raw)
                scale = 1.0 / 16000.0 if max_t > 20.0 else 1.0
                for p in ph_raw:
                    s_t, e_t = float(p["start"]) * scale, float(p["stop"]) * scale
                    if e_t > s_t:
                        phones.append((s_t, e_t, str(p["utterance"])))
            if len(phones) < 4:
                continue
            w_raw = row.get("word_detail") or []
            words: Optional[List[Tuple[float, float, str]]] = None
            if isinstance(w_raw, list) and w_raw and isinstance(w_raw[0], dict):
                max_w = max(float(w["stop"]) for w in w_raw)
                wscale = 1.0 / 16000.0 if max_w > 20.0 else 1.0
                words = [
                    (float(w["start"]) * wscale, float(w["stop"]) * wscale, str(w["utterance"]))
                    for w in w_raw
                    if float(w["stop"]) > float(w["start"])
                ]
            spk = str(row.get("speaker_id") or "").strip()
            if not spk and isinstance(aud, dict) and aud.get("path"):
                p_obj = Path(str(aud["path"]))
                if p_obj.parent.name:
                    spk = p_obj.parent.name
            syls = resolve_syllable_segments(phones, word_segs=words, alphabet="timit", lang="en")
            out.append({
                "id": f"timit_{tag}_{idx}",
                "speaker_id": spk or f"timit_{tag}_s{idx // 8}",
                "corpus": "timit_en",
                "lang": "en",
                "alphabet": "timit",
                "label_source": "manual",
                "reliability": 1.0,
                "sigma_p": 4.5,
                "sigma_s": 8.0,
                "audio": x16,
                "phones": phones,
                "syllables": syls if len(syls) >= 2 else None,
            })
        return out

    tr = _parse(ds_tr, max_train, "tr")
    va = _parse(ds_te, max_val, "te")
    print(f"[corpus] TIMIT v3: train={len(tr)}, val={len(va)}", flush=True)
    return tr, va


def load_thchs30_v3(
    work_dir: Path,
    max_train: int = 3600,
    max_val: int = 240,
) -> Tuple[List[dict], List[dict]]:
    """
    THCHS-30 Mandarin IPA loader with **OpenSLR SLR18 bulk archive priority**
    (`aria2c -c -x 8 -s 8 --max-tries=5 --retry-wait=5`, cached in `work_dir/raw_cache`)
    paired with `anyspeech/THCHS-30-alignments`, falling back cleanly to 429-resilient
    HF streaming (`urarik/thchs30`) if OpenSLR mirrors are unavailable.
    Strict speaker separation: `A*/B*/C*` train vs `D*` val/blind.
    """
    print("[corpus] Loading THCHS-30 alignments (anyspeech/THCHS-30-alignments, cached) ...", flush=True)
    aln_ds = hf_load_dataset("anyspeech/THCHS-30-alignments", split="train", desc="THCHS-30-alignments")
    by_id = {row["id"]: row for row in aln_ds}

    def _build_record(stem: str, spk: str, x16: np.ndarray, a_row: dict) -> Optional[dict]:
        if len(x16) < 4800 or len(x16) > 16000 * 14:
            return None
        phones = [
            (float(s), float(e), str(p))
            for s, e, p in zip(a_row["start"], a_row["end"], a_row["phones"])
            if float(e) > float(s)
        ]
        if len(phones) < 4:
            return None
        words = [
            (float(s), float(e), str(w))
            for s, e, w in zip(a_row["word_start"], a_row["word_end"], a_row["words"])
            if float(e) > float(s) and str(w) != "[SIL]"
        ]
        syls = resolve_syllable_segments(phones, word_segs=words, alphabet="ipa", lang="zh")
        return {
            "id": f"thchs30_{_sanitize_uid(stem)}",
            "speaker_id": spk,
            "corpus": "thchs30_zh",
            "lang": "zh",
            "alphabet": "ipa",
            "label_source": "mfa",
            "reliability": 0.85,
            "sigma_p": 4.8,
            "sigma_s": 8.0,
            "audio": x16,
            "phones": phones,
            "syllables": syls if len(syls) >= 2 else None,
        }

    # Priority 1: Direct OpenSLR SLR18 bulk archive (`data_thchs30.tgz` -> cached local WAVs, 0 HF audio calls!)
    raw_cache = Path(work_dir) / "raw_cache"
    wav_root = raw_cache / "thchs30_wavs"
    done_marker = wav_root / ".extracted.done"
    if not done_marker.is_file():
        tgz_path = raw_cache / "data_thchs30.tgz"
        slr18_urls = (
            "https://www.openslr.org/resources/18/data_thchs30.tgz",
            "https://openslr.magicdatatech.com/resources/18/data_thchs30.tgz",
            "https://us.openslr.org/resources/18/data_thchs30.tgz",
        )
        if _download_archive_aria2c(slr18_urls, tgz_path, timeout=1200):
            try:
                print("[corpus] Extracting regular data/*.wav from OpenSLR SLR18 data_thchs30.tgz ...", flush=True)
                extracted = _safe_extract_regular_audio_from_tar(
                    tgz_path, wav_root, suffixes=(".wav",), path_contains="/data/"
                )
                if len(extracted) >= 1000:
                    done_marker.write_text(f"ok {len(extracted)}\n", encoding="utf-8")
                    try:
                        tgz_path.unlink()
                    except OSError:
                        pass
            except Exception as e:
                print(f"[corpus] OpenSLR SLR18 extraction failed ({e}); will fall back to HF stream.", flush=True)

    if done_marker.is_file():
        wav_files = sorted(wav_root.rglob("*.wav"))
        tr: List[dict] = []
        va: List[dict] = []
        for wp in wav_files:
            if len(tr) >= max_train and len(va) >= max_val:
                break
            stem = wp.stem
            a_row = by_id.get(stem)
            if a_row is None:
                continue
            spk = stem.split("_")[0]
            if spk.startswith(("A", "B", "C")):
                if len(tr) >= max_train:
                    continue
                x16 = decode_audio_dict(wp)
                if x16 is None:
                    continue
                rec = _build_record(stem, spk, x16, a_row)
                if rec is not None:
                    tr.append(rec)
            elif spk.startswith("D"):
                if len(va) >= max_val:
                    continue
                x16 = decode_audio_dict(wp)
                if x16 is None:
                    continue
                rec = _build_record(stem, spk, x16, a_row)
                if rec is not None:
                    va.append(rec)
        if tr or va:
            print(f"[corpus] THCHS-30 v3 (OpenSLR SLR18 cached): train={len(tr)}, val(D*)={len(va)}", flush=True)
            return tr, va

    # Priority 2: Resilient HF streaming fallback (`urarik/thchs30`)
    def _stream_hf(split_name: str, limit: int, prefixes: Tuple[str, ...]) -> List[dict]:
        out: List[dict] = []
        if limit <= 0:
            return out
        stream = hf_iter_dataset("urarik/thchs30", split=split_name, desc=f"urarik/thchs30:{split_name}")
        for row in stream:
            if len(out) >= limit:
                break
            aud = row.get("audio")
            ap = aud.get("path") if isinstance(aud, dict) else (str(aud) if aud else "")
            stem = Path(ap or "").stem
            a_row = by_id.get(stem)
            if a_row is None:
                continue
            spk = stem.split("_")[0]
            if not spk.startswith(prefixes):
                continue
            x16 = decode_audio_dict(aud)
            if x16 is None:
                continue
            rec = _build_record(stem, spk, x16, a_row)
            if rec is not None:
                out.append(rec)
        return out

    tr = _stream_hf("train", max_train, ("A", "B", "C"))
    va = _stream_hf("test", max_val, ("D",))
    if len(va) < max_val // 2:
        va.extend(_stream_hf("train", max_val - len(va), ("D",)))
    print(f"[corpus] THCHS-30 v3 (HF resilient fallback): train={len(tr)}, val(D*)={len(va)}", flush=True)
    return tr, va


def load_aishell3_v3(
    work_dir: Path,
    max_train_spks: int = 80,
    max_val_spks: int = 12,
    max_per_train: int = 85,
    max_per_val: int = 68,
) -> Tuple[List[dict], List[dict]]:
    """
    AISHELL-3 Mandarin IPA loader via **direct OpenSLR SLR93 + GitHub lars76 bulk archives**
    (ZERO HuggingFace API requests!) with cap-invariant SHA-256 speaker-hash train/val partitioning
    and persistent disk caching in `work_dir/raw_cache`.
    """
    raw_cache = Path(work_dir) / "raw_cache"
    raw_cache.mkdir(parents=True, exist_ok=True)
    tg_zip = raw_cache / "aishell3_textgrid_files.zip"
    tg_urls = (
        "https://github.com/lars76/forced-alignment-chinese/releases/download/textgrid_files/aishell3_textgrid_files.zip",
    )
    if not _download_archive_aria2c(tg_urls, tg_zip, timeout=300):
        print("[corpus] AISHELL-3 TextGrid archive unavailable; skipping AISHELL-3.", flush=True)
        return [], []
    try:
        verify_file_sha256(tg_zip)
    except Exception as e:
        print(f"[corpus] AISHELL-3 TextGrid checksum failed ({e}); skipping.", flush=True)
        return [], []

    spk_to_tgs: Dict[str, List[Tuple[str, str]]] = {}
    try:
        with zipfile.ZipFile(tg_zip, "r") as zf:
            for info in zf.infolist():
                validate_zip_member(info)
                name = info.filename
                if not name.endswith(".TextGrid") or "__MACOSX" in name:
                    continue
                stem = Path(name).stem
                m = re.match(r"^(SSB\d{4})", stem)
                if not m:
                    continue
                spk_to_tgs.setdefault(m.group(1), []).append((stem, name))
    except Exception as e:
        print(f"[corpus] AISHELL-3 TextGrid zip parse failed ({e}); skipping.", flush=True)
        return [], []

    # Cap-invariant deterministic SHA-256 speaker split (never leaks across fast/full or stages!)
    eligible_spks = sorted(s for s, lst in spk_to_tgs.items() if len(lst) >= 40)
    tr_pool: List[str] = []
    va_pool: List[str] = []
    for spk in eligible_spks:
        digest = hashlib.sha256(f"tgrid_v3_aishell3:{spk}".encode("utf-8")).digest()
        h_norm = int.from_bytes(digest[:4], "big") / float(1 << 32)
        if h_norm < 0.15:
            va_pool.append(spk)
        else:
            tr_pool.append(spk)
    train_spks = tr_pool[:max_train_spks]
    val_spks = va_pool[:max_val_spks]
    # Extract full superset of up to 80+12 speakers on first pull so stage transitions never re-download!
    extract_spks = set(tr_pool[: max(80, max_train_spks)]) | set(va_pool[: max(12, max_val_spks)])

    wav_root = raw_cache / "aishell3_wavs"
    done_marker = wav_root / ".extracted.done"
    if not done_marker.is_file():
        tgz_path = raw_cache / "data_aishell3.tgz"
        slr93_urls = (
            "https://www.openslr.org/resources/93/data_aishell3.tgz",
            "https://openslr.magicdatatech.com/resources/93/data_aishell3.tgz",
            "https://us.openslr.org/resources/93/data_aishell3.tgz",
        )
        if not _download_archive_aria2c(slr93_urls, tgz_path, timeout=1800):
            print("[corpus] OpenSLR SLR93 data_aishell3.tgz unavailable; skipping AISHELL-3.", flush=True)
            return [], []
        try:
            print(f"[corpus] Extracting {len(extract_spks)} speakers from OpenSLR SLR93 data_aishell3.tgz ...", flush=True)
            extracted = _safe_extract_regular_audio_from_tar(
                tgz_path,
                wav_root,
                suffixes=(".wav",),
                member_filter=lambda norm: any(f"/{spk}/" in norm for spk in extract_spks),
            )
            if len(extracted) >= 500:
                done_marker.write_text(f"ok {len(extracted)}\n", encoding="utf-8")
                try:
                    tgz_path.unlink()
                except OSError:
                    pass
        except Exception as e:
            print(f"[corpus] OpenSLR SLR93 extraction failed ({e}); skipping AISHELL-3.", flush=True)
            return [], []

    wav_map = {p.stem: p for p in wav_root.rglob("*.wav")}
    if not wav_map:
        return [], []

    def _collect(spks: Sequence[str], max_per_spk: int) -> List[dict]:
        items: List[dict] = []
        with zipfile.ZipFile(tg_zip, "r") as zf:
            for spk in spks:
                added = 0
                for stem, tg_member in sorted(spk_to_tgs.get(spk, [])):
                    if added >= max_per_spk:
                        break
                    wp = wav_map.get(stem)
                    if wp is None:
                        continue
                    try:
                        tiers = parse_textgrid_str(decode_textgrid_bytes(zf.read(tg_member)))
                        phones = tiers.get("phones") or tiers.get("phone")
                        lex_syls = tiers.get("pinyins") or tiers.get("hanzis")
                        words = tiers.get("words") or tiers.get("word")
                        if not phones or len(phones) < 4:
                            continue
                        x16 = decode_audio_dict(wp)
                        if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                            continue
                        syls = resolve_syllable_segments(
                            phones, lexical_syls=lex_syls, word_segs=words, alphabet="ipa", lang="zh"
                        )
                        items.append({
                            "id": f"aishell3_{_sanitize_uid(stem)}",
                            "speaker_id": spk,
                            "corpus": "aishell3_zh",
                            "lang": "zh",
                            "alphabet": "ipa",
                            "label_source": "mfa",
                            "reliability": 0.85,
                            "sigma_p": 5.0,
                            "sigma_s": 8.5,
                            "audio": x16,
                            "phones": phones,
                            "syllables": syls if len(syls) >= 2 else None,
                        })
                        added += 1
                    except Exception:
                        continue
        return items

    tr = _collect(train_spks, max_per_train)
    va = _collect(val_spks, max_per_val)
    print(f"[corpus] AISHELL-3 v3 (OpenSLR SLR93): train={len(tr)} ({len(train_spks)} spks), val={len(va)} ({len(val_spks)} spks)", flush=True)
    return tr, va


def load_noise_bank_v3(max_esc50: int = 520, max_gtzan: int = 260) -> List[np.ndarray]:
    """429-resilient, token-authenticated non-human ESC-50 + instrumental GTZAN noise bank loader."""
    bank: List[np.ndarray] = []
    t0 = time.time()
    try:
        for row in hf_iter_dataset("ashraq/esc50", split="train", desc="ashraq/esc50"):
            if len(bank) >= max_esc50:
                break
            if is_esc50_human_row(row):
                continue
            x = decode_audio_dict(row.get("audio"))
            if x is not None and len(x) >= 16000:
                bank.append(x[: 16000 * 5])
    except Exception as e:
        print(f"[noise-v3] ESC-50 warning: {_redact_secrets(str(e))}", flush=True)

    n_esc = len(bank)
    try:
        from datasets import Audio, load_dataset

        genre_feat = None
        tok = get_hf_token()
        kw: Dict[str, Any] = {"split": "train", "streaming": True}
        if tok:
            kw["token"] = tok

        def _gtzan_factory() -> Iterable[Any]:
            nonlocal genre_feat
            ds = load_dataset("sanchit-gandhi/gtzan", **kw)
            if hasattr(ds, "features") and ds.features:
                genre_feat = ds.features.get("genre")
                if "audio" in ds.features:
                    ds = ds.cast_column("audio", Audio(decode=False))
            return ds

        for row in ResilientStreamIterator(_gtzan_factory, desc="sanchit-gandhi/gtzan"):
            if len(bank) - n_esc >= max_gtzan:
                break
            if not is_gtzan_instrumental_row(row, genre_feat=genre_feat):
                continue
            x = decode_audio_dict(row.get("audio"))
            if x is not None and len(x) >= 16000 * 4:
                bank.append(x[: 16000 * 6])
    except Exception as e:
        print(f"[noise-v3] GTZAN warning: {_redact_secrets(str(e))}", flush=True)

    print(
        f"[noise-v3] Loaded {n_esc} non-human ESC-50 + {len(bank) - n_esc} instrumental GTZAN clips in {time.time() - t0:.1f}s",
        flush=True,
    )
    return bank


def load_librispeech_mfa_v3(
    max_train: int = 3000,
    max_val: int = 300,
    work_dir: Optional[Path] = None,
) -> Tuple[List[dict], List[dict]]:
    """
    LibriSpeech MFA loader supporting:
      1. Direct OpenSLR SLR12 bulk archive priority (`train-clean-100.tar.gz` / `dev-clean.tar.gz`
         via `aria2c -c -x 8 -s 8`) when local MFA TextGrids are configured under
         `work_dir/raw_cache/librispeech_alignments` or `LIBRISPEECH_ALIGNMENTS_DIR`,
      2. 429-resilient `ResilientStreamIterator` fallback over `gilkeyio/librispeech-alignments`
         supporting BOTH `list[dict]` and `dict[list]` HuggingFace schemas.
    """
    # Priority 1: OpenSLR SLR12 bulk archive if local MFA TextGrids are available/configured
    aln_dir_env = os.environ.get("LIBRISPEECH_ALIGNMENTS_DIR", "").strip()
    aln_dir = Path(aln_dir_env) if aln_dir_env else (Path(work_dir) / "raw_cache" / "librispeech_alignments" if work_dir else None)
    if work_dir is not None and aln_dir is not None and aln_dir.is_dir():
        raw_cache = Path(work_dir) / "raw_cache"
        tgs_by_stem = {p.stem: p for p in aln_dir.rglob("*.TextGrid")}
        if tgs_by_stem:
            def _load_slr12_split(arc_name: str, limit: int, split_tag: str) -> List[dict]:
                if limit <= 0:
                    return []
                out_s: List[dict] = []
                ext_dir = raw_cache / f"librispeech_{split_tag}"
                done_m = ext_dir / ".extracted.done"
                if not done_m.is_file():
                    tgz = raw_cache / arc_name
                    urls = (
                        f"https://www.openslr.org/resources/12/{arc_name}",
                        f"https://openslr.magicdatatech.com/resources/12/{arc_name}",
                        f"https://us.openslr.org/resources/12/{arc_name}",
                    )
                    if _download_archive_aria2c(urls, tgz, timeout=1800):
                        flacs = _safe_extract_regular_audio_from_tar(tgz, ext_dir, suffixes=(".flac", ".wav"))
                        if flacs:
                            done_m.write_text(f"ok {len(flacs)}\n", encoding="utf-8")
                            try:
                                tgz.unlink()
                            except OSError:
                                pass
                if not done_m.is_file():
                    return []
                for idx, ap in enumerate(sorted(ext_dir.rglob("*.flac"))):
                    if len(out_s) >= limit:
                        break
                    tg_p = tgs_by_stem.get(ap.stem)
                    if tg_p is None:
                        continue
                    try:
                        tiers = parse_textgrid_str(decode_textgrid_bytes(tg_p.read_bytes()))
                        phones = tiers.get("phones") or tiers.get("phone") or []
                        words = tiers.get("words") or tiers.get("word")
                        if len(phones) < 5:
                            continue
                        x16 = decode_audio_dict(ap)
                        if x16 is None or len(x16) < 4000 or len(x16) > 16000 * 15:
                            continue
                        syls = resolve_syllable_segments(phones, word_segs=words, alphabet="arpa", lang="en")
                        spk = ap.stem.split("-")[0]
                        out_s.append({
                            "id": f"ls_{split_tag}_{_sanitize_uid(ap.stem)}",
                            "speaker_id": spk,
                            "corpus": "librispeech_en",
                            "lang": "en",
                            "alphabet": "arpa",
                            "label_source": "mfa",
                            "reliability": 0.85,
                            "sigma_p": 5.0,
                            "sigma_s": 8.0,
                            "audio": x16,
                            "phones": phones,
                            "syllables": syls if len(syls) >= 2 else None,
                        })
                    except Exception:
                        continue
                return out_s

            tr_s = _load_slr12_split("train-clean-100.tar.gz", max_train, "train_clean_100")
            va_s = _load_slr12_split("dev-clean.tar.gz", max_val, "dev_clean")
            if tr_s or va_s:
                print(f"[corpus] LibriSpeech MFA v3 (OpenSLR SLR12): train={len(tr_s)}, val={len(va_s)}", flush=True)
                return tr_s, va_s

    def _parse_spans(field: Any, lbl_keys: Tuple[str, ...]) -> List[Tuple[float, float, str]]:
        out: List[Tuple[float, float, str]] = []
        if isinstance(field, list) and field and isinstance(field[0], dict):
            for entry in field:
                s = float(entry.get("start", entry.get("begin", 0.0)))
                e = float(entry.get("end", entry.get("stop", 0.0)))
                lbl = ""
                for k in lbl_keys:
                    if k in entry and entry[k] is not None:
                        lbl = str(entry[k])
                        break
                if e > s:
                    out.append((s, e, lbl))
        elif isinstance(field, dict) and ("start" in field or "begin" in field):
            s_key = "start" if "start" in field else "begin"
            e_key = "end" if "end" in field else "stop"
            l_key = next((k for k in lbl_keys if k in field), None)
            if l_key is not None and e_key in field:
                for s, e, lbl in zip(field[s_key], field[e_key], field[l_key]):
                    if float(e) > float(s):
                        out.append((float(s), float(e), str(lbl)))
        return out

    def _stream(split_name: str, limit: int) -> List[dict]:
        out: List[dict] = []
        for repo in ("gilkeyio/librispeech-alignments",):
            try:
                stream = hf_iter_dataset(repo, split=split_name, desc=f"{repo}:{split_name}")
                for idx, row in enumerate(stream):
                    if len(out) >= limit:
                        break
                    x16 = decode_audio_dict(row.get("audio"))
                    if x16 is None or len(x16) < 4000 or len(x16) > 16000 * 15:
                        continue
                    ph_raw = row.get("phonemes") or row.get("phones") or row.get("phone_alignments")
                    phones = _parse_spans(ph_raw, ("utterance", "phoneme", "phone", "label", "text"))
                    if len(phones) < 5:
                        continue
                    w_raw = row.get("words") or row.get("word_alignments")
                    words = _parse_spans(w_raw, ("utterance", "word", "label", "text"))
                    syls = resolve_syllable_segments(phones, word_segs=words, alphabet="arpa", lang="en")
                    spk = str(row.get("speaker_id") or "").strip()
                    if not spk and row.get("id"):
                        spk = str(row["id"]).split("-")[0]
                    out.append({
                        "id": f"ls_{_sanitize_uid(split_name)}_{idx}",
                        "speaker_id": spk or f"ls_{split_name}_s{idx // 10}",
                        "corpus": "librispeech_en",
                        "lang": "en",
                        "alphabet": "arpa",
                        "label_source": "mfa",
                        "reliability": 0.85,
                        "sigma_p": 5.0,
                        "sigma_s": 8.0,
                        "audio": x16,
                        "phones": phones,
                        "syllables": syls if len(syls) >= 2 else None,
                    })
                if out:
                    break
            except Exception as e:
                print(f"[corpus] LibriSpeech MFA ({repo}/{split_name}) error: {_redact_secrets(str(e))}", flush=True)
        return out

    tr = _stream("train_clean_100", max_train)
    va = _stream("dev_clean", max_val)
    print(f"[corpus] LibriSpeech MFA v3: train={len(tr)}, val={len(va)}", flush=True)
    return tr, va


def load_l2arctic_v3(
    work_dir: Path,
    train_spks: Sequence[str] = (
        "ABA", "ASI", "BWC", "EBVS", "ERMS", "HJK", "HKK", "HQTV", "LXC", "MBMPS",
        "NCC", "NJS", "PNV", "RRBI", "SKA", "SVBI", "TNI", "YBAA", "ZHAA", "YKWK",
    ),
    val_spks: Sequence[str] = ("TXHC", "THV", "YDCK", "ZHG"),
    max_per_train: int = 350,
    max_per_val: int = 180,
    manual_only_for_val: bool = True,
) -> Tuple[List[dict], List[dict]]:
    """
    All-24-speaker L2-ARCTIC v5.0 loader prioritizing manual `/annotation/` TextGrids,
    cleaning `"target,actual,err"` triplets to spoken phones, preserving word tiers,
    reusing locally cached speaker zips (zero redundant HF HEAD requests), and retrying on 429!
    """
    zip_root = Path(work_dir) / "l2arctic_zips"
    zip_root.mkdir(parents=True, exist_ok=True)
    zip_dir = str(zip_root)

    def _load_spk(spk: str, limit: int, require_manual: bool) -> List[dict]:
        out: List[dict] = []
        safe_spk = _sanitize_uid(spk)
        local_zip = zip_root / f"{safe_spk}.zip"
        try:
            if local_zip.is_file() and zipfile.is_zipfile(local_zip):
                zpath = str(local_zip)
            else:
                zpath = hf_download_file(
                    repo_id="chikingsley/l2-arctic-release-v5.0",
                    filename=f"{safe_spk}.zip",
                    repo_type="dataset",
                    local_dir=zip_dir,
                )
            verify_file_sha256(Path(zpath))
            with zipfile.ZipFile(zpath, "r") as zf:
                for info in zf.infolist():
                    validate_zip_member(info)
                names = zf.namelist()
                ann = {Path(n).stem: n for n in names if "/annotation/" in n.lower() and n.endswith(".TextGrid")}
                auto = {Path(n).stem: n for n in names if "/textgrid/" in n.lower() and n.endswith(".TextGrid")}
                wavs = {Path(n).stem: n for n in names if n.endswith(".wav") and "__MACOSX" not in n}
                pool = set(ann) if require_manual else (set(ann) | set(auto))
                stems = sorted(set(wavs) & pool, key=lambda s: (0 if s in ann else 1, s))
                for st in stems[:limit]:
                    is_manual = st in ann
                    tg_m = ann.get(st) or auto[st]
                    tiers = parse_textgrid_str(decode_textgrid_bytes(zf.read(tg_m)))
                    phones_raw = tiers.get("phones") or tiers.get("phone")
                    words = tiers.get("words") or tiers.get("word")
                    if not phones_raw or len(phones_raw) < 4:
                        continue
                    phones = [(s, e, clean_l2arctic_spoken_label(lb)) for s, e, lb in phones_raw]
                    x16 = decode_audio_dict({"bytes": zf.read(wavs[st])})
                    if x16 is None or len(x16) < 3200:
                        continue
                    syls = resolve_syllable_segments(phones, word_segs=words, alphabet="arpa", lang="en")
                    out.append({
                        "id": f"l2a_{safe_spk}_{_sanitize_uid(st)}",
                        "speaker_id": safe_spk,
                        "corpus": "l2arctic_en",
                        "lang": "en",
                        "alphabet": "arpa",
                        "label_source": "manual" if is_manual else "mfa",
                        "reliability": 1.0 if is_manual else 0.80,
                        "sigma_p": 4.5 if is_manual else 5.5,
                        "sigma_s": 8.0,
                        "audio": x16,
                        "phones": phones,
                        "syllables": syls if len(syls) >= 2 else None,
                    })
        except Exception as e:
            print(f"[corpus] L2-ARCTIC {spk} skipped: {_redact_secrets(str(e))}", flush=True)
        return out

    tr = [it for spk in train_spks for it in _load_spk(spk, max_per_train, False)]
    va = [it for spk in val_spks for it in _load_spk(spk, max_per_val, manual_only_for_val)]
    print(f"[corpus] L2-ARCTIC v3: train={len(tr)}, val_manual={len(va)}", flush=True)
    return tr, va


def load_local_praat_dir(
    praat_dir: Path,
    corpus_tag: str = "manual_praat",
    lang: str = "zh",
    alphabet: str = "auto",
    label_source: str = "manual",
) -> List[dict]:
    """
    Load paired `.wav` + `.TextGrid` files from a local or mounted directory
    (e.g., TGrid's `01-14` manual Praat tracks, DoReCo manual TextGrids, or Buckeye exports).
    """
    out: List[dict] = []
    root = Path(praat_dir)
    if not root.is_dir():
        return out
    tgs = {p.stem: p for p in root.rglob("*.TextGrid")}
    for wp in sorted(root.rglob("*.wav")):
        tg_p = tgs.get(wp.stem)
        if tg_p is None:
            continue
        try:
            tiers = parse_textgrid_str(decode_textgrid_bytes(tg_p.read_bytes()))
            phones = (
                tiers.get("phone_ipa")
                or tiers.get("phones")
                or tiers.get("phone")
                or tiers.get("ipa")
                or tiers.get("segments")
            )
            syls_tier = (
                tiers.get("syllable_ipa")
                or tiers.get("syllables")
                or tiers.get("syllable")
                or tiers.get("pinyins")
                or tiers.get("hanzis")
            )
            words_tier = tiers.get("words") or tiers.get("word")
            if not phones or len(phones) < 3:
                continue
            x16 = decode_audio_dict(wp)
            if x16 is None or len(x16) < 3200:
                continue
            syls = resolve_syllable_segments(
                phones, lexical_syls=syls_tier, word_segs=words_tier, alphabet=alphabet, lang=lang
            )
            out.append({
                "id": f"{_sanitize_uid(corpus_tag)}_{_sanitize_uid(wp.stem)}",
                "speaker_id": _sanitize_uid(wp.parent.name or wp.stem),
                "corpus": corpus_tag,
                "lang": lang,
                "alphabet": alphabet,
                "label_source": label_source,
                "reliability": 1.0 if label_source == "manual" else 0.80,
                "sigma_p": 4.5,
                "sigma_s": 7.5,
                "audio": x16,
                "phones": phones,
                "syllables": syls if len(syls) >= 2 else None,
            })
        except Exception as e:
            print(f"[corpus] Praat dir skipped {wp.name}: {e}", flush=True)
    print(f"[corpus] Loaded {len(out)} manual Praat items from {root}", flush=True)
    return out


def load_voxcommunis_v3(
    langs: Sequence[str] = ("fr", "de", "ja", "ko", "ru", "vi", "tr", "ar", "zh-HK", "zh-TW", "id"),
    max_per_lang: int = 400,
) -> Tuple[List[dict], List[dict]]:
    """Stream `pacscilab/VoxCommunis` multilingual MFA-aligned speech with 429 recovery & cap-invariant splits."""
    tr_all: List[dict] = []
    va_all: List[dict] = []
    for lang in langs:
        by_spk: Dict[str, List[dict]] = {}
        try:
            stream = hf_iter_dataset("pacscilab/VoxCommunis", lang, split="train", desc=f"VoxCommunis:{lang}")
            cnt = 0
            for idx, row in enumerate(stream):
                if cnt >= max_per_lang:
                    break
                x16 = decode_audio_dict(row.get("audio"))
                if x16 is None or len(x16) < 4000 or len(x16) > 16000 * 14:
                    continue
                tg_raw = row.get("textgrid") or row.get("alignment")
                phones: List[Tuple[float, float, str]] = []
                words = None
                if isinstance(tg_raw, (str, bytes)):
                    tiers = parse_textgrid_str(tg_raw)
                    phones = tiers.get("phones") or tiers.get("phone") or []
                    words = tiers.get("words") or tiers.get("word")
                if len(phones) < 4:
                    continue
                spk = str(row.get("client_id") or row.get("speaker_id") or f"vc_{lang}_s{idx // 8}")
                syls = resolve_syllable_segments(phones, word_segs=words, alphabet="ipa", lang=lang)
                by_spk.setdefault(spk, []).append({
                    "id": f"vc_{_sanitize_uid(lang)}_{idx}",
                    "speaker_id": spk,
                    "corpus": f"voxcommunis_{_sanitize_uid(lang)}",
                    "lang": lang,
                    "alphabet": "ipa",
                    "label_source": "mfa",
                    "reliability": 0.80,
                    "sigma_p": 5.2,
                    "sigma_s": 8.0,
                    "audio": x16,
                    "phones": phones,
                    "syllables": syls if len(syls) >= 2 else None,
                })
                cnt += 1
        except Exception as e:
            print(f"[corpus] VoxCommunis({lang}) skipped: {_redact_secrets(str(e))}", flush=True)
            continue

        # Cap-invariant SHA-256 speaker-hash train/val split
        for s in sorted(by_spk.keys()):
            digest = hashlib.sha256(f"tgrid_v3_vc:{lang}:{s}".encode("utf-8")).digest()
            h_norm = int.from_bytes(digest[:4], "big") / float(1 << 32)
            if h_norm < 0.15:
                va_all.extend(by_spk[s])
            else:
                tr_all.extend(by_spk[s])
    print(f"[corpus] VoxCommunis v3: train={len(tr_all)}, val={len(va_all)}", flush=True)
    return tr_all, va_all


def load_dialect_unaligned_stream_v3(
    source_name: str,
    max_utts: int = 1200,
    unseen_kespeech: Tuple[str, ...] = ("Southwestern", "Jiang-Huai"),
) -> Tuple[List[dict], List[dict], List[dict]]:
    """
    429-resilient cloud streamer for Chinese/minority dialects (`cantonese_mdcc`, `hokkien_minnan`,
    `kespeech`, `wenetspeech_wu`, `vietnamese_vivos`, `mls_fr_de_es`).
    Returns speaker-disjoint `(train_raw, val_raw, blind_raw)` records before multi-teacher consensus!
    """
    by_spk: Dict[str, List[dict]] = {}
    blind_raw: List[dict] = []
    unseen_spks: set[str] = set()

    try:
        if source_name == "kespeech":
            stream = hf_iter_dataset("TwinkStart/KeSpeech", split="test", desc="TwinkStart/KeSpeech")
            cnt = 0
            for idx, row in enumerate(stream):
                if cnt >= max_utts:
                    break
                d_cls, _raw, norm_d = classify_kespeech_dialect(row, unseen_dialects=unseen_kespeech)
                if d_cls == "skip":
                    continue
                x16 = decode_audio_dict(row.get("audio"))
                if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                    continue
                spk, uid = extract_kespeech_speaker_and_uid(row, idx)
                txt = str(row.get("Text") or row.get("text") or row.get("transcript") or "").strip()
                rec = {
                    "id": f"ks_{_sanitize_uid(uid)}",
                    "speaker_id": spk,
                    "corpus": f"kespeech_{norm_d}",
                    "lang": "zh_dialect",
                    "audio": x16,
                    "text": txt,
                }
                if d_cls == "unseen":
                    blind_raw.append(rec)
                    unseen_spks.add(spk)
                else:
                    by_spk.setdefault(spk, []).append(rec)
                cnt += 1
        elif source_name == "cantonese_mdcc":
            for split_n, lim, target in [("train", int(max_utts * 0.8), "tr"), ("validation", int(max_utts * 0.2), "hold")]:
                stream = hf_iter_dataset("ming030890/mdcc", split=split_n, desc=f"mdcc:{split_n}")
                cnt = 0
                for idx, row in enumerate(stream):
                    if cnt >= lim:
                        break
                    x16 = decode_audio_dict(row.get("audio"))
                    if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                        continue
                    spk = str(row.get("client_id") or row.get("speaker_id") or f"mdcc_{split_n}_g{idx % 12:02d}")
                    rec = {
                        "id": f"mdcc_{split_n}_{idx}",
                        "speaker_id": spk,
                        "corpus": "cantonese_mdcc",
                        "lang": "yue",
                        "audio": x16,
                        "text": extract_mdcc_text(row),
                    }
                    if target == "hold":
                        blind_raw.append(rec)
                    else:
                        by_spk.setdefault(spk, []).append(rec)
                    cnt += 1
        elif source_name == "hokkien_minnan":
            cnt = 0
            for repo, col, tag_p, lim in [
                ("jiyuntu/common_voice_minnan", "tailo", "minnan_cv", int(max_utts * 0.65)),
                ("sarahwei/Taiwanese-Minnan-Sutiau", "minnan roman", "minnan_st", max_utts),
            ]:
                if cnt >= max_utts:
                    break
                try:
                    stream = hf_iter_dataset(repo, split="train", desc=repo)
                    sub_cnt = 0
                    for idx, row in enumerate(stream):
                        if cnt >= max_utts or sub_cnt >= lim:
                            break
                        x16 = decode_audio_dict(row.get("audio") or row.get("path"))
                        if x16 is None or len(x16) < 4000 or len(x16) > 16000 * 14:
                            continue
                        uid = f"{tag_p}_{idx}"
                        spk = extract_minnan_speaker_id(row, tag_p, idx, uid)
                        by_spk.setdefault(spk, []).append({
                            "id": uid,
                            "speaker_id": spk,
                            "corpus": "hokkien_minnan",
                            "lang": "nan",
                            "audio": x16,
                            "text": str(row.get(col) or "").strip(),
                        })
                        cnt += 1
                        sub_cnt += 1
                except Exception as sub_e:
                    print(f"[dialect-v3] {repo} skipped: {_redact_secrets(str(sub_e))}", flush=True)
        elif source_name == "vietnamese_vivos":
            stream = hf_iter_dataset("ademax/vivos-vie-speech2text", split="train", desc="vivos-vie")
            cnt = 0
            for idx, row in enumerate(stream):
                if cnt >= max_utts:
                    break
                x16 = decode_audio_dict(row.get("audio"))
                if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                    continue
                spk = extract_vivos_speaker_id(row, idx)
                by_spk.setdefault(spk, []).append({
                    "id": f"vivos_{_sanitize_uid(spk)}_{idx}",
                    "speaker_id": spk,
                    "corpus": "vietnamese_vivos",
                    "lang": "vi",
                    "audio": x16,
                    "text": str(row.get("transcription") or row.get("sentence") or "").strip(),
                })
                cnt += 1
        elif source_name in ("mls_french", "mls_german", "mls_spanish"):
            mls_lang = source_name.split("_", 1)[1]
            is_unseen_lang = (mls_lang == "spanish")
            splits_cfg = [("dev", min(max_utts, 300), "blind")] if is_unseen_lang else [
                ("train", int(max_utts * 0.85), "tr"),
                ("dev", int(max_utts * 0.15), "va"),
            ]
            for split_n, lim, role in splits_cfg:
                try:
                    stream = hf_iter_dataset(
                        "facebook/multilingual_librispeech", mls_lang, split=split_n, desc=f"mls:{mls_lang}/{split_n}"
                    )
                    cnt = 0
                    for idx, row in enumerate(stream):
                        if cnt >= lim:
                            break
                        x16 = decode_audio_dict(row.get("audio"))
                        if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 13:
                            continue
                        spk = str(row.get("speaker_id") or f"mls_{mls_lang}_{split_n}_s{idx // 8}")
                        rec = {
                            "id": f"mls_{mls_lang}_{split_n}_{idx}",
                            "speaker_id": spk,
                            "corpus": source_name,
                            "lang": mls_lang[:2],
                            "audio": x16,
                            "text": str(row.get("transcript") or "").strip(),
                        }
                        if role == "blind":
                            blind_raw.append(rec)
                            unseen_spks.add(spk)
                        else:
                            by_spk.setdefault(spk, []).append(rec)
                        cnt += 1
                except Exception as sub_e:
                    print(f"[dialect-v3] MLS {mls_lang}/{split_n} skipped: {_redact_secrets(str(sub_e))}", flush=True)
        elif source_name == "wenetspeech_wu":
            stream = hf_iter_dataset("wenet-e2e/WenetSpeech-Wu", split="train", desc="WenetSpeech-Wu")
            cnt = 0
            for idx, row in enumerate(stream):
                if cnt >= max_utts:
                    break
                x16 = decode_audio_dict(row.get("audio"))
                if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                    continue
                spk = str(row.get("speaker_id") or row.get("spk") or f"wu_s{idx // 10:04d}")
                by_spk.setdefault(spk, []).append({
                    "id": f"wu_{idx}",
                    "speaker_id": spk,
                    "corpus": "wenetspeech_wu",
                    "lang": "wuu",
                    "audio": x16,
                    "text": str(row.get("text") or row.get("transcript") or "").strip(),
                })
                cnt += 1
    except Exception as e:
        print(f"[dialect-v3] {source_name} skipped: {_redact_secrets(str(e))}", flush=True)

    # Cap-invariant speaker-hash split into (train, val) excluding any unseen/blind speakers!
    tr_raw: List[dict] = []
    va_raw: List[dict] = []
    for spk in sorted(s for s in by_spk.keys() if s not in unseen_spks):
        digest = hashlib.sha256(f"tgrid_v3_dia:{source_name}:{spk}".encode("utf-8")).digest()
        h_norm = int.from_bytes(digest[:4], "big") / float(1 << 32)
        if h_norm < 0.15:
            va_raw.extend(by_spk[spk])
        else:
            tr_raw.extend(by_spk[spk])
    return tr_raw, va_raw, blind_raw


# ---------------------------------------------------------------------------
# Multi-Teacher Consensus Labeling (SSL 200 Hz Teacher + Optional Forced Align)
# ---------------------------------------------------------------------------

def decode_consensus_segments_from_teacher(
    pcm_16k: np.ndarray,
    teacher_out: Dict[str, np.ndarray],
    fa_phones: Optional[Sequence[Tuple[float, float, str]]] = None,
    min_consensus_f1: float = 0.55,
) -> Optional[Tuple[List[Tuple[float, float, str]], List[Tuple[float, float]], float]]:
    """
    Convert 200 Hz SSL teacher probabilities into clean, zero-bias refined phone & syllable
    segments. When an independent forced alignment `fa_phones` is available, computes boundary
    agreement F1@20ms and rejects utterances below `min_consensus_f1` (bottom-tier noise filter!).
    """
    dur_sec = len(pcm_16k) / 16000.0
    p_lg = teacher_out["kd_pbnd_logits"].reshape(-1)
    p200 = 1.0 / (1.0 + np.exp(-np.clip(p_lg, -12.0, 12.0)))
    m_lg = teacher_out["manner_logits"]  # [T_100, 8]
    m_ids = np.argmax(m_lg, axis=-1)

    # Peak-pick phone boundaries at 5 ms resolution
    cand = [
        i for i in range(1, len(p200) - 1)
        if p200[i] >= 0.32 and p200[i] >= p200[i - 1] and p200[i] > p200[i + 1]
    ]
    cand.sort(key=lambda idx: float(p200[idx]), reverse=True)
    chosen: List[int] = []
    for c in cand:
        if all(abs(c - ch) >= 4 for ch in chosen):  # >= 20 ms spacing
            chosen.append(c)
    chosen.sort()
    bnds = [0.0] + [(c + 0.5) * 0.005 for c in chosen if 0.015 < (c + 0.5) * 0.005 < dur_sec - 0.015] + [dur_sec]

    if len(bnds) < 5:
        return None

    # Optional consensus gating against independent forced aligner (MFA / lag-calibrated MMS_FA)
    agreement = float(np.mean(teacher_out["kd_uncert"]))
    if fa_phones and len(fa_phones) >= 4:
        fa_bnds = [float(e) for _, e, lbl in fa_phones[:-1] if map_phone_to_manner_checked(lbl)[0] != MANNER_SIL]
        _, _, f1_agree, _ = peak_pick_event_f1(p200, fa_bnds, thresh=0.32, tol_sec=0.020)
        if f1_agree < min_consensus_f1:
            return None
        agreement = 0.5 * (agreement + f1_agree)

    manner_to_canon_ipa = {0: "sil", 1: "ʔ", 2: "p", 3: "s", 4: "b", 5: "n", 6: "l", 7: "a"}
    segs: List[Tuple[float, float, str]] = []
    for a, b in zip(bnds[:-1], bnds[1:]):
        if b <= a + 0.012:
            continue
        f0 = max(0, int(round(a / 0.010)))
        f1 = min(len(m_ids), max(f0 + 1, int(round(b / 0.010))))
        dom_m = int(Counter(m_ids[f0:f1].tolist()).most_common(1)[0][0])
        segs.append((a, b, manner_to_canon_ipa.get(dom_m, "a")))

    segs = refine_boundaries_5ms_acoustic(segs, pcm_16k, max_shift_sec=0.015, min_seg_dur=0.015)
    syls = resolve_syllable_segments(segs, alphabet="ipa")
    return segs, syls, agreement


# ---------------------------------------------------------------------------
# 100% Offline Synthetic Smoke Generator (`--mode smoke-synthetic`)
# ---------------------------------------------------------------------------

def _synth_phonetic_utterance(
    rng: np.random.Generator,
    idx: int,
    alphabet: str = "ipa",
    include_oov: bool = False,
) -> dict:
    """
    Generate realistic synthetic phonetic speech waveform (sil -> stop closure + HF burst ->
    vowel -> nasal -> vowel -> fricative -> vowel -> sil) with exact known boundaries.
    """
    sr = 16000
    parts_pcm: List[np.ndarray] = []
    phones: List[Tuple[float, float, str]] = []
    words: List[Tuple[float, float, str]] = []
    t_cur = 0.0

    def _add_seg(dur: float, kind: str, lbl: str) -> Tuple[float, float]:
        nonlocal t_cur
        n = int(round(dur * sr))
        t = np.arange(n, dtype=np.float64) / sr
        if kind == "sil":
            w = 1e-4 * rng.standard_normal(n)
        elif kind == "stop_cl":
            w = 3e-4 * rng.standard_normal(n)
        elif kind == "burst":
            w = 0.35 * rng.standard_normal(n) * np.exp(-t / 0.018)
        elif kind == "fric":
            raw = rng.standard_normal(n)
            w = 0.18 * np.diff(raw, prepend=raw[0])
        elif kind == "nasal":
            f0 = float(rng.uniform(130.0, 210.0))
            w = 0.18 * np.sin(2 * np.pi * f0 * t) + 0.06 * np.sin(2 * np.pi * 2 * f0 * t)
        else:  # vowel
            f0 = float(rng.uniform(130.0, 230.0))
            f1 = float(rng.uniform(350.0, 750.0))
            f2 = float(rng.uniform(1100.0, 2400.0))
            w = (
                0.24 * np.sin(2 * np.pi * f0 * t)
                + 0.16 * np.sin(2 * np.pi * f1 * t)
                + 0.10 * np.sin(2 * np.pi * f2 * t)
            )
        parts_pcm.append(w.astype(np.float32))
        s_t = t_cur
        e_t = t_cur + n / float(sr)
        phones.append((s_t, e_t, lbl))
        t_cur = e_t
        return s_t, e_t

    _add_seg(0.10, "sil", "sil")
    if alphabet == "timit":
        w0_s, _ = _add_seg(0.06, "stop_cl", "pcl")
        _add_seg(0.04, "burst", "p")
        _, w0_e = _add_seg(0.14, "vowel", "aa")
        words.append((w0_s, w0_e, "pa"))
        w1_s, _ = _add_seg(0.07, "nasal", "m")
        _, w1_e = _add_seg(0.14, "vowel", "iy")
        words.append((w1_s, w1_e, "mi"))
        w2_s, _ = _add_seg(0.09, "fric", "s")
        _, w2_e = _add_seg(0.15, "vowel", "uw")
        words.append((w2_s, w2_e, "su"))
    else:
        w0_s = t_cur
        # Voiceless stop (split acoustically into closure + burst!)
        n_cl = int(round(0.055 * sr))
        n_bu = int(round(0.045 * sr))
        t_bu = np.arange(n_bu, dtype=np.float64) / sr
        stop_w = np.concatenate([
            3e-4 * rng.standard_normal(n_cl),
            0.35 * rng.standard_normal(n_bu) * np.exp(-t_bu / 0.020),
        ]).astype(np.float32)
        parts_pcm.append(stop_w)
        phones.append((t_cur, t_cur + len(stop_w) / sr, "pʰ"))
        t_cur += len(stop_w) / sr
        _, w0_e = _add_seg(0.14, "vowel", "a")
        words.append((w0_s, w0_e, "巴"))
        if include_oov:
            _add_seg(0.10, "vowel", "[spn]")
        w1_s, _ = _add_seg(0.07, "nasal", "m")
        _, w1_e = _add_seg(0.14, "vowel", "i")
        words.append((w1_s, w1_e, "米"))
        w2_s, _ = _add_seg(0.09, "fric", "s")
        _, w2_e = _add_seg(0.14, "vowel", "u")
        words.append((w2_s, w2_e, "苏"))
        w3_s, _ = _add_seg(0.07, "stop_cl", "k̚")
        words[-1] = (w2_s, t_cur, "苏")
    _add_seg(0.10, "sil", "sil")

    pcm = np.clip(np.concatenate(parts_pcm), -0.99, 0.99).astype(np.float32)
    syls = resolve_syllable_segments(phones, word_segs=words, alphabet=alphabet, lang="en" if alphabet == "timit" else "zh")
    return {
        "id": f"synth_{alphabet}_{idx:03d}",
        "speaker_id": f"spk_{idx % 4:02d}",
        "corpus": f"synth_{alphabet}",
        "lang": "en" if alphabet == "timit" else "zh",
        "alphabet": alphabet,
        "label_source": "manual",
        "reliability": 1.0,
        "sigma_p": 4.5,
        "sigma_s": 7.5,
        "audio": pcm,
        "phones": phones,
        "syllables": syls,
    }


def run_smoke_synthetic(
    out_dir: Path,
    blind_dir: Path,
    blind_out: Path,
    feat_cli: Optional[str] = None,
    sync_dir: Optional[Path] = None,
    preset: str = "full",
) -> dict:
    """
    100% offline synthetic end-to-end verification of the exact `#22`/`#25` v3 shard schema,
    augmentation, OOV masking, TIMIT closure-burst unification, KD tensors, and blind bundle.
    Downloads ZERO bytes from the internet!
    """
    rng = np.random.default_rng(20260401)
    extractor = FeatureV3Extractor(feat_cli=feat_cli, allow_fallback=True)
    rir_bank = generate_synthetic_rir_bank(n_rirs=8, sr=16000, seed=7)
    corpus_registry: List[str] = []
    ssl_scale = np.full((SSL_PCA_DIM,), 0.02, dtype=np.float32)

    splits_meta: Dict[str, List[dict]] = {}
    for split_name, n_utts, do_aug, has_kd in [
        ("train", 8, True, True),
        ("val_gold", 4, False, False),
        ("val_dialect", 4, False, True),
    ]:
        writer = ShardedMemmapV3Writer(
            out_dir=out_dir,
            split_name=split_name,
            corpus_registry=corpus_registry,
            max_frames_per_shard=450,  # small cap to verify multi-shard rollover in smoke mode!
            has_kd=has_kd,
            ssl_scale=ssl_scale,
            sync_dir=sync_dir,
            resume=False,
        )
        for i in range(n_utts):
            alpha = "timit" if (i % 2 == 0) else "ipa"
            it = _synth_phonetic_utterance(rng, i, alphabet=alpha, include_oov=(i == 1))
            views = [(it["audio"], it["phones"], it["syllables"])]
            if do_aug:
                xa, pa, sa = augment_seg_v2_utterance(it["audio"], it["phones"], it["syllables"], rng, rir_bank, None, strong=True)
                views.append((xa, pa, sa))
            for pcm, ph, sy in views:
                feats = extractor.extract(pcm)
                t_len = feats.shape[0]
                t_50 = (t_len + 1) // 2
                tgts = build_seg_v3_targets(
                    num_frames=t_len,
                    phone_segs=ph,
                    syl_segs=sy,
                    pcm_16k=pcm,
                    alphabet=alpha,
                    has_kd_sup=has_kd,
                )
                kd_payload = None
                if has_kd:
                    # Synthetic smooth teacher logits derived from target + noise
                    pb_p = np.clip(tgts["pbnd"], 1e-3, 1.0 - 1e-3)
                    sb_p = np.clip(tgts["sbnd"], 1e-3, 1.0 - 1e-3)
                    kd_payload = {
                        "kd_pbnd_logits": np.log(pb_p / (1.0 - pb_p)).astype(np.float32),
                        "kd_sbnd_logits": np.log(sb_p / (1.0 - sb_p)).astype(np.float32),
                        "kd_uncert": np.full((t_len,), 0.88, dtype=np.float32),
                        "kd_ssl_pca": rng.integers(-64, 64, size=(t_50, SSL_PCA_DIM), dtype=np.int8),
                    }
                writer.append_utterance(
                    feats=feats,
                    tgts=tgts,
                    corpus_tag=it["corpus"],
                    reliability=it["reliability"],
                    kd_payload=kd_payload,
                )
        splits_meta[split_name] = writer.finalize()

    # Build synthetic blind eval v3 bundle
    blind_col = BlindEvalV3Collector(blind_dir)
    for i in range(4):
        alpha = "timit" if (i % 2 == 0) else "ipa"
        it = _synth_phonetic_utterance(rng, 100 + i, alphabet=alpha, include_oov=False)
        blind_col.add_utterance_tasks(
            uid=it["id"],
            group="en_real" if alpha == "timit" else "zh_real",
            label_source="manual",
            pcm_16k=it["audio"],
            phone_segs=it["phones"],
            syl_segs=it["syllables"],
            alphabet=alpha,
        )
    blind_meta = blind_col.finalize_bundle(blind_out)

    manifest = {
        "version": "seg_v3",
        "mode": "smoke-synthetic",
        "preset": str(preset),
        "feature_dim": FEATURE_DIM_V3,
        "attr_dim": ARTICULATORY_DIM_V3,
        "ssl_pca_dim": SSL_PCA_DIM,
        "corpus_names": corpus_registry,
        "splits": {k: [s["shard"] for s in v] for k, v in splits_meta.items()},
        "shard_details": splits_meta,
        "blind_eval": blind_meta,
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[smoke-synthetic] Wrote v3 manifest (preset={preset}) -> {out_dir / 'manifest.json'}", flush=True)
    return manifest


# ---------------------------------------------------------------------------
# Cloud Modes (`build-blind`, `train-teacher`, `extract-shards`)
# ---------------------------------------------------------------------------

def run_build_blind(args: argparse.Namespace) -> dict:
    """Build non-circular human-gold blind evaluation bundle (cloud execution)."""
    cfg = resolve_preset_config(args)
    blind_col = BlindEvalV3Collector(Path(args.blind_dir))
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    configure_hf_environment(work_dir)
    print(f"[build-blind] Running with preset={cfg['preset']}", flush=True)

    # 1. TIMIT test (deterministic cap-invariant speaker-hash blind partition, merged cl+rel + burst_cuts)
    try:
        _, timit_va = load_timit_v3(max_train=10, max_val=400)
        _, timit_bl = split_val_and_blind_deterministic(timit_va, corpus_namespace="timit_en")
        for it in timit_bl[:120]:
            blind_col.add_utterance_tasks(
                it["id"], "en_timit_manual", "manual", it["audio"], it["phones"], it["syllables"], alphabet="timit"
            )
    except Exception as e:
        print(f"[build-blind] TIMIT skipped: {_redact_secrets(str(e))}", flush=True)

    # 2. L2-ARCTIC strictly manual /annotation/ TextGrids (all 4 held-out speakers, triplets cleaned!)
    try:
        _, l2a_va = load_l2arctic_v3(work_dir, train_spks=(), max_per_val=120, manual_only_for_val=True)
        _, l2a_bl = split_val_and_blind_deterministic(l2a_va, corpus_namespace="l2arctic_en")
        for it in l2a_bl[:120]:
            blind_col.add_utterance_tasks(
                it["id"], "en_l2arctic_manual", "manual", it["audio"], it["phones"], it["syllables"], alphabet="arpa"
            )
    except Exception as e:
        print(f"[build-blind] L2-ARCTIC skipped: {_redact_secrets(str(e))}", flush=True)

    # 3. THCHS-30 D* unseen speakers (OpenSLR SLR18 bulk archive first -> HF resilient fallback!)
    try:
        _, zh_va = load_thchs30_v3(work_dir, max_train=0, max_val=240)
        _, zh_bl = split_val_and_blind_deterministic(zh_va, corpus_namespace="thchs30_zh")
        for it in zh_bl[:110]:
            blind_col.add_utterance_tasks(
                it["id"], "zh_thchs30_mfa", "mfa", it["audio"], it["phones"], it["syllables"], alphabet="ipa"
            )
    except Exception as e:
        print(f"[build-blind] THCHS-30 skipped: {_redact_secrets(str(e))}", flush=True)

    # 4. Optional local manual Praat tracks (e.g. TGrid 01-14 & DoReCo manual fieldwork!)
    if args.manual_praat_dir:
        for it in load_local_praat_dir(Path(args.manual_praat_dir), corpus_tag="tgrid_manual_01_14"):
            blind_col.add_utterance_tasks(
                it["id"], "manual_praat_gold", "manual", it["audio"], it["phones"], it["syllables"], alphabet="auto"
            )
    if args.doreco_dir:
        doreco_all = load_local_praat_dir(Path(args.doreco_dir), corpus_tag="doreco_fieldwork", lang="multi", alphabet="ipa")
        _, doreco_bl = split_val_and_blind_deterministic(doreco_all, corpus_namespace="doreco_multi", blind_frac=0.35)
        for it in doreco_bl:
            blind_col.add_utterance_tasks(
                it["id"], "doreco_unseen_manual", "manual", it["audio"], it["phones"], it["syllables"], alphabet="ipa"
            )

    blind_out = Path(args.blind_out) if args.blind_out else (Path(args.out_dir) / "blind_eval_bundle_v3.tar.gz")
    info = blind_col.finalize_bundle(blind_out)
    info["preset"] = cfg["preset"]
    return info


def run_train_teacher(args: argparse.Namespace) -> dict:
    """Train 200 Hz SSL Teacher (`WavLM-Large` in `fast`, `WavLM-Large + XLS-R-300M` in `full`) on Tier-1 gold."""
    cfg = resolve_preset_config(args)
    tg = cfg["teacher_gold"]
    work_dir = Path(args.work_dir)
    ckpt_dir = Path(args.teacher_ckpt_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    configure_hf_environment(work_dir)
    print(
        f"[train-teacher] preset={cfg['preset']} primary={args.primary_ssl} "
        f"secondary={cfg['secondary_ssl']} epochs={cfg['teacher_epochs']}",
        flush=True,
    )

    tr_gold: List[dict] = []
    va_gold: List[dict] = []

    gold_specs = [
        ("timit_en", lambda: load_timit_v3(max_train=tg["timit_train"], max_val=tg["timit_val"])),
        ("thchs30_zh", lambda: load_thchs30_v3(work_dir, max_train=tg["thchs30_train"], max_val=tg["thchs30_val"])),
        (
            "aishell3_zh",
            lambda: load_aishell3_v3(
                work_dir,
                max_train_spks=tg["aishell3_train_spks"],
                max_val_spks=tg["aishell3_val_spks"],
                max_per_train=tg["aishell3_per_train"],
                max_per_val=tg["aishell3_per_val"],
            ),
        ),
        (
            "l2arctic_en",
            lambda: load_l2arctic_v3(work_dir, max_per_train=tg["l2a_per_train"], max_per_val=tg["l2a_per_val"]),
        ),
        (
            "librispeech_en",
            lambda: load_librispeech_mfa_v3(max_train=tg["ls_train"], max_val=tg["ls_val"], work_dir=work_dir),
        ),
    ]
    for ns, loader_fn in gold_specs:
        try:
            tr_part, va_part = loader_fn()
            va_keep, _ = split_val_and_blind_deterministic(va_part, corpus_namespace=ns)
            tr_gold.extend(tr_part)
            va_gold.extend(va_keep)
        except Exception as e:
            print(f"[train-teacher] Corpus {ns} skipped: {_redact_secrets(str(e))}", flush=True)

    if args.doreco_dir:
        doreco_all = load_local_praat_dir(Path(args.doreco_dir), corpus_tag="doreco_gold", lang="multi", alphabet="ipa")
        doreco_dev, _ = split_val_and_blind_deterministic(doreco_all, corpus_namespace="doreco_multi", blind_frac=0.35)
        d_tr, d_va = split_val_and_blind_deterministic(doreco_dev, corpus_namespace="doreco_multi_trval", blind_frac=0.20)
        tr_gold.extend(d_tr)
        va_gold.extend(d_va)

    if not tr_gold:
        raise RuntimeError("[train-teacher] No Tier-1 gold training utterances loaded; cannot train SSL teacher.")

    teacher = SslMultiTeacher200Hz(
        primary_model_id=args.primary_ssl,
        secondary_model_id=cfg["secondary_ssl"],
    )
    train_stats = teacher.train_on_gold(
        tr_gold, va_gold, ckpt_dir=ckpt_dir, epochs=cfg["teacher_epochs"], resume=args.resume
    )
    pca_stats = teacher.fit_pca64(tr_gold, max_utts=400, save_path=ckpt_dir / "ssl_pca.npz")
    summary = {
        "preset": cfg["preset"],
        "primary_ssl": args.primary_ssl,
        "secondary_ssl": cfg["secondary_ssl"],
        "train_gold_utts": len(tr_gold),
        "val_gold_utts": len(va_gold),
        "train": train_stats,
        "pca": pca_stats,
    }
    (ckpt_dir / "teacher_meta.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary


def run_extract_shards(args: argparse.Namespace) -> dict:
    """
    Full cloud sharded dataset extractor (10h shards, zero 14M cap, atomic `.done`, optional Drive sync,
    OpenSLR bulk archive priority, anti-429 HF retries, and `--preset fast|full` balanced caps).
    """
    cfg = resolve_preset_config(args)
    eg = cfg["extract_gold"]
    aug_copies = int(cfg["aug_copies"])
    max_dialect_utts = int(cfg["max_dialect_utts"])

    out_dir = Path(args.out_dir)
    work_dir = Path(args.work_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    configure_hf_environment(work_dir)
    print(
        f"[extract-shards] preset={cfg['preset']} secondary_ssl={cfg['secondary_ssl']} "
        f"aug_copies={aug_copies} max_dialect_utts={max_dialect_utts}",
        flush=True,
    )

    rng = np.random.default_rng(20260401)
    extractor = FeatureV3Extractor(feat_cli=args.feat_cli, allow_fallback=False)
    rir_bank = generate_synthetic_rir_bank(n_rirs=260, sr=16000, seed=2026)
    noise_bank = load_noise_bank_v3(max_esc50=cfg["noise_esc50"], max_gtzan=cfg["noise_gtzan"])

    teacher: Optional[SslMultiTeacher200Hz] = None
    has_kd = False
    ssl_scale = None
    best_teacher_pt = Path(args.teacher_ckpt_dir) / "teacher_best.pt"
    pca_npz = Path(args.teacher_ckpt_dir) / "ssl_pca.npz"
    if not pca_npz.is_file():
        pca_npz = Path(args.teacher_ckpt_dir) / "ssl_pca_64.npz"
    if best_teacher_pt.is_file() and pca_npz.is_file():
        teacher = SslMultiTeacher200Hz(
            primary_model_id=args.primary_ssl,
            secondary_model_id=cfg["secondary_ssl"],
        )
        teacher.load_checkpoint(best_teacher_pt)
        teacher.pca = SslWhitenedPca64.load(pca_npz)
        ssl_scale = teacher.pca.scales
        has_kd = True

    corpus_registry: List[str] = []
    sync_dir = Path(args.sync_dir) if args.sync_dir else None
    tr_writer = ShardedMemmapV3Writer(
        out_dir, "train", corpus_registry, max_frames_per_shard=args.shard_max_frames,
        has_kd=has_kd, ssl_scale=ssl_scale, sync_dir=sync_dir, zstd_sync=args.zstd_sync, resume=args.resume,
    )
    va_gold_writer = ShardedMemmapV3Writer(
        out_dir, "val_gold", corpus_registry, max_frames_per_shard=args.shard_max_frames,
        has_kd=False, sync_dir=sync_dir, zstd_sync=args.zstd_sync, resume=args.resume,
    )
    va_dia_writer = ShardedMemmapV3Writer(
        out_dir, "val_dialect", corpus_registry, max_frames_per_shard=args.shard_max_frames,
        has_kd=has_kd, ssl_scale=ssl_scale, sync_dir=sync_dir, zstd_sync=args.zstd_sync, resume=args.resume,
    )

    def _emit_items(items: Sequence[dict], writer: ShardedMemmapV3Writer, is_train: bool) -> int:
        n_ok = 0
        for it in items:
            x = it["audio"]
            ph = it["phones"]
            sy = it.get("syllables")
            alpha = it.get("alphabet", "auto")
            sp = float(it.get("sigma_p", 4.8)) / 1000.0
            ss = float(it.get("sigma_s", 8.0)) / 1000.0
            rel = float(it.get("reliability", 1.0))
            tag = it["corpus"]
            if writer.has_kd:
                kd_clean = it.get("kd_cached")
                if kd_clean is None and teacher is not None:
                    kd_clean = teacher.infer_utterance(x, return_pca=True)
            else:
                kd_clean = None

            # Hard-example mining: +1 extra view for V-V hiatus / checked codas / multi-pause / aspirated stops
            is_hard, _ = is_hard_phonetic_utterance(ph, len(x) / 16000.0, alphabet=alpha)
            copies = (aug_copies + (1 if is_hard else 0)) if is_train else 0

            # Clean/mild view
            x0, p0, s0 = augment_seg_v2_utterance(x, ph, sy, rng, None, None, strong=False) if is_train else (x, ph, sy)
            f0 = extractor.extract(x0)
            t0 = build_seg_v3_targets(
                f0.shape[0], p0, s0, x0, alpha,
                sigma_p_sec=sp, sigma_s_sec=ss,
                has_syl_sup=(s0 is not None and len(s0) >= 2),
                has_kd_sup=(kd_clean is not None),
            )
            if writer.append_utterance(f0, t0, tag, reliability=rel, kd_payload=kd_clean):
                n_ok += 1

            for _ in range(copies):
                xa, pa, sa = augment_seg_v2_utterance(x, ph, sy, rng, rir_bank, noise_bank, strong=True)
                fa = extractor.extract(xa)
                # Note: speed-perturbed views only get KD if teacher runs on augmented audio or length matches
                kd_aug = kd_clean if (kd_clean is not None and fa.shape[0] == f0.shape[0]) else None
                ta = build_seg_v3_targets(
                    fa.shape[0], pa, sa, xa, alpha,
                    sigma_p_sec=sp, sigma_s_sec=ss,
                    has_syl_sup=(sa is not None and len(sa) >= 2),
                    has_kd_sup=(kd_aug is not None),
                )
                if writer.append_utterance(fa, ta, tag, reliability=rel, kd_payload=kd_aug):
                    n_ok += 1
        return n_ok

    # Tier-1 Gold & MFA Corpora (OpenSLR bulk archive priority + deterministic cap-invariant val/blind split!)
    for ns, loader_fn in [
        ("timit_en", lambda: load_timit_v3(max_train=eg["timit_train"], max_val=eg["timit_val"])),
        ("thchs30_zh", lambda: load_thchs30_v3(work_dir, max_train=eg["thchs30_train"], max_val=eg["thchs30_val"])),
        (
            "aishell3_zh",
            lambda: load_aishell3_v3(
                work_dir,
                max_train_spks=eg["aishell3_train_spks"],
                max_val_spks=eg["aishell3_val_spks"],
                max_per_train=eg["aishell3_per_train"],
                max_per_val=eg["aishell3_per_val"],
            ),
        ),
        (
            "l2arctic_en",
            lambda: load_l2arctic_v3(work_dir, max_per_train=eg["l2a_per_train"], max_per_val=eg["l2a_per_val"]),
        ),
        (
            "librispeech_en",
            lambda: load_librispeech_mfa_v3(max_train=eg["ls_train"], max_val=eg["ls_val"], work_dir=work_dir),
        ),
        ("voxcommunis", lambda: load_voxcommunis_v3(max_per_lang=eg["vc_per_lang"])),
    ]:
        try:
            tr_p, va_p = loader_fn()
            va_keep, _ = split_val_and_blind_deterministic(va_p, corpus_namespace=ns)
            _emit_items(tr_p, tr_writer, is_train=True)
            _emit_items(va_keep, va_gold_writer, is_train=False)
            del tr_p, va_p, va_keep
            gc.collect()
        except Exception as e:
            print(f"[extract-shards] Skipping Tier-1 corpus {ns}: {_redact_secrets(str(e))}", flush=True)

    # Tier-2 Full-Research Chinese Dialects & Cross-Lingual Corpora via Multi-Teacher Consensus
    if teacher is not None:
        dialect_sources = (
            "cantonese_mdcc",
            "hokkien_minnan",
            "kespeech",
            "wenetspeech_wu",
            "vietnamese_vivos",
            "mls_french",
            "mls_german",
        )
        for src in dialect_sources:
            try:
                tr_raw, va_raw, _ = load_dialect_unaligned_stream_v3(src, max_utts=max_dialect_utts)
            except Exception as e:
                print(f"[extract-shards] Skipping dialect stream {src}: {_redact_secrets(str(e))}", flush=True)
                continue
            for pool, writer, is_tr in [(tr_raw, tr_writer, True), (va_raw, va_dia_writer, False)]:
                aligned_items = []
                for rec in pool:
                    t_out = teacher.infer_utterance(rec["audio"], return_pca=True)
                    dec = decode_consensus_segments_from_teacher(rec["audio"], t_out)
                    if dec is None:
                        continue
                    segs, syls, agree = dec
                    aligned_items.append({
                        **rec,
                        "alphabet": "ipa",
                        "reliability": 0.50 * agree + 0.25,
                        "sigma_p": 5.5,
                        "sigma_s": 8.5,
                        "phones": segs,
                        "syllables": syls,
                        "kd_cached": t_out,
                    })
                _emit_items(aligned_items, writer, is_train=is_tr)
            del tr_raw, va_raw
            gc.collect()

    tr_shards = tr_writer.finalize()
    vg_shards = va_gold_writer.finalize()
    vd_shards = va_dia_writer.finalize()
    manifest = {
        "version": "seg_v3",
        "mode": "extract-shards",
        "preset": cfg["preset"],
        "secondary_ssl": cfg["secondary_ssl"],
        "feature_dim": FEATURE_DIM_V3,
        "attr_dim": ARTICULATORY_DIM_V3,
        "ssl_pca_dim": SSL_PCA_DIM,
        "corpus_names": corpus_registry,
        "splits": {
            "train": [s["shard"] for s in tr_shards],
            "val_gold": [s["shard"] for s in vg_shards],
            "val_dialect": [s["shard"] for s in vd_shards],
        },
        "shard_details": {"train": tr_shards, "val_gold": vg_shards, "val_dialect": vd_shards},
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------

def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Cloud-oriented resumable 10h-shard multi-teacher dataset pipeline for TGrid-Seg 3.0"
    )
    ap.add_argument(
        "--mode",
        type=str,
        choices=("smoke-synthetic", "build-blind", "train-teacher", "extract-shards"),
        default="smoke-synthetic",
        help="Execution mode (default: smoke-synthetic — 100%% offline, 0 bulk downloads!)",
    )
    ap.add_argument(
        "--preset",
        type=str,
        choices=("fast", "full"),
        default="full",
        help="Training/data budget preset: 'fast' (WavLM-Large only, ~60-80h balanced corpus) or 'full' (WavLM-Large+XLS-R-300M, ~120-180h).",
    )
    ap.add_argument("--out-dir", type=str, default="/content/seg3_data")
    ap.add_argument("--blind-dir", type=str, default="/content/seg3_blind_eval")
    ap.add_argument("--blind-out", type=str, default=None)
    ap.add_argument("--work-dir", type=str, default="/content/seg3_work")
    ap.add_argument("--teacher-ckpt-dir", "--teacher-dir", dest="teacher_ckpt_dir", type=str, default="/content/seg3_teacher")
    ap.add_argument(
        "--smoke-synthetic",
        action="store_true",
        help="Run offline synthetic smoke mode for the selected stage (zero network downloads!)",
    )
    ap.add_argument("--feat-cli", type=str, default=None, help="Optional path to Rust feat_dump_cli binary")
    ap.add_argument("--sync-dir", type=str, default=None, help="Optional Google Drive / backup dir synced after each shard")
    ap.add_argument("--zstd-sync", action="store_true", help="Compress synced shards as .tar.zst")
    ap.add_argument("--resume", action=argparse.BooleanOptionalAction, default=True)
    ap.add_argument("--shard-max-frames", type=int, default=DEFAULT_SHARD_MAX_FRAMES)
    ap.add_argument("--aug-copies", type=int, default=None, help="Override augmented views per utterance (default from --preset)")
    ap.add_argument("--max-dialect-utts", type=int, default=None, help="Override max utterances per dialect stream (default from --preset)")
    ap.add_argument("--teacher-epochs", type=int, default=None, help="Override SSL teacher training epochs (default from --preset)")
    ap.add_argument("--primary-ssl", type=str, default="microsoft/wavlm-large")
    ap.add_argument("--secondary-ssl", type=str, default=None, help="Override secondary SSL backbone ('none' disables; default from --preset)")
    ap.add_argument("--manual-praat-dir", type=str, default=None)
    ap.add_argument("--doreco-dir", type=str, default=None)
    return ap


def main() -> None:
    args = build_arg_parser().parse_args()
    cfg = resolve_preset_config(args)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    blind_out = Path(args.blind_out) if args.blind_out else (out_dir / "blind_eval_bundle_v3.tar.gz")

    if args.mode == "smoke-synthetic" or args.smoke_synthetic:
        if args.mode == "train-teacher" and args.smoke_synthetic:
            # Lightweight offline synthetic teacher checkpoint + PCA artifact for Colab smoke pipeline
            t_dir = Path(args.teacher_ckpt_dir)
            t_dir.mkdir(parents=True, exist_ok=True)
            rng = np.random.default_rng(20260401)
            pca = SslWhitenedPca64(out_dim=SSL_PCA_DIM)
            pca_stats = pca.fit([rng.standard_normal((256, 128)).astype(np.float32)])
            pca.save(t_dir / "ssl_pca.npz")
            meta = {
                "mode": "smoke-synthetic",
                "preset": cfg["preset"],
                "primary_ssl": args.primary_ssl,
                "secondary_ssl": cfg["secondary_ssl"],
                "train": {"best_val_event_f1_20ms": 95.0},
                "pca": pca_stats,
            }
            (t_dir / "teacher_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
            if torch is not None:
                torch.save({"mode": "smoke-synthetic", "extra": meta}, t_dir / "teacher_best.pt")
                torch.save({"mode": "smoke-synthetic", "extra": meta}, t_dir / "teacher_last.pt")
            print(f"[smoke-synthetic] Wrote synthetic teacher artifacts (preset={cfg['preset']}) -> {t_dir}", flush=True)
            return
        run_smoke_synthetic(
            out_dir=out_dir,
            blind_dir=Path(args.blind_dir),
            blind_out=blind_out,
            feat_cli=args.feat_cli,
            sync_dir=Path(args.sync_dir) if args.sync_dir else None,
            preset=cfg["preset"],
        )
    elif args.mode == "build-blind":
        run_build_blind(args)
    elif args.mode == "train-teacher":
        run_train_teacher(args)
    elif args.mode == "extract-shards":
        run_extract_shards(args)


if __name__ == "__main__":
    main()
