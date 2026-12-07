"""
Lightweight Dialect Fine-Tuning for `TGrid-AcouSeg 2.0` (`SegNetV2`, `.tgnn v2` `arch=3`)
and legacy `TGrid-AcouSeg 1.0` (`MicroSegNet`, `.tgnn v1` `arch=1`).

Adapts the built-in `crates/tg-core/src/nn/weights/tgrid-seg-2.0.tgnn` (or any compatible `.tgnn` / `.pt`
checkpoint) to a user's annotated dialect corpus (paired `.wav` + `.TextGrid` files, supporting 1+ few-shot files):
  - Native `SegNetV2` support: freezes `stem` + first 4 ConvNeXt-SE blocks (`L00..L16`) with frozen norms
    locked in `.eval()`, unfreezing deep context blocks (`blocks[4..5]`), `skip_fuse`, and all three decoupled
    heads (`L17..L31`) under per-channel INT8 QAT.
  - Supports partial-tier TextGrids (syllable/Hanzi-only or phone-only), Praat Long & Short formats,
    multi-line & escaped-quote strings, `utf-8-sig` / `utf-16` / `gb18030` encodings, duplicate tier merging,
    non-zero `xmin` sliced TextGrid auto-alignment, and stereo Audio+EGG channel 1 selection.
  - Masks right-padded dummy frames (`frame_valid_mask = 0.0`) in both supervised loss and teacher KD anchor loss.
  - Exports an isomorphic `.tgnn v2` (or `.tgnn v1`) file with IEEE CRC32 checksum, directly loadable in T·Grid.

Example:
  python finetune_dialect.py \
    --input ./my_dialect_corpus \
    --output ./my_dialect_seg2.tgnn \
    --base-model ../../crates/tg-core/src/nn/weights/tgrid-seg-2.0.tgnn
"""
from __future__ import annotations

import argparse
import copy
import re
import struct
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, TensorDataset

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dataset.articulatory_map import build_seg_v2_targets, derive_syllables_from_ipa_phones
from dataset.augment_field import augment_utterance
from dataset.ipa_manner_map import build_frame_targets
from edit_tgnn_weights import (
    apply_head_calibration,
    compute_event_metrics,
    fit_binary_affine_calibration,
    load_tgnn as load_tgnn_unified,
)
from export_seg_v2_tgnn import load_seg_v2_tgnn_bytes, pack_seg_v2_tgnn_bytes
from export_tgnn import load_tgnn_into_model, pack_tgnn_bytes
from model.features_ref import extract_features, resample_to_16k
from model.features_ref_v2 import extract_features_v2, prescan_global_energy_profile
from model.losses import MicroSegLoss
from model.losses_seg_v2 import SegV2Loss
from model.microseg_net import MicroSegNet
from model.seg_net_v2 import (
    OP_CONCAT_SKIP_PW,
    RES_POP_ADD_AND_SAVE_SKIP,
    SegNetV2,
    forward_seg_v2_quantized_numpy,
    quantize_folded_seg_v2,
)
from model.vad_net_v2 import (
    OP_CONV_1D,
    OP_DEPTHWISE_1D,
    OP_LOCAL_SE,
    OP_POINTWISE_1D,
)
from train_qat import _boundary_f1, _peak_pick_1d, evaluate_model

_PHONE_TIER_HINTS = ("phone", "phon", "ipa", "seg", "initial", "final", "音素", "声韵", "音段")
_SYL_TIER_HINTS = ("syl", "word", "hanzi", "char", "pinyin", "gloss", "text", "orth", "音节", "词", "汉字", "拼音", "字")
_SIL_LABELS = {"", "sil", "sp", "spn", "nsn", "pau", "h#", "epi", "#", "<sil>", "<eps>", "<s>", "</s>"}


def _fallback_load_seg_v2_tgnn_into_model(
    path_or_bytes: Path | str | bytes,
    dropout: float = 0.05,
) -> Tuple[SegNetV2, str]:
    """
    Compact fallback dequantizing loader for `SegNetV2` `.tgnn v2` (`arch_id=3`)
    reusing `load_seg_v2_tgnn_bytes` when `export_seg_v2_tgnn.load_seg_v2_tgnn_into_model`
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
    if magic != b"TGNN" or ver != 2 or arch != 3:
        raise ValueError(f"Expected SegNetV2 .tgnn (ver=2, arch=3), got magic={magic!r}, ver={ver}, arch={arch}")
    model_tag = tag_raw.split(b"\x00", 1)[0].decode("utf-8", errors="replace")

    f_specs, scales, biases, weights_i8 = load_seg_v2_tgnn_bytes(raw)
    n_blocks = (len(f_specs) - 8) // 4
    exp_dim = f_specs[2].c_out if len(f_specs) > 2 else hid * 2
    se_mid = f_specs[4].c_out if len(f_specs) > 4 else 24
    se_pool = f_specs[4].kernel if len(f_specs) > 4 else 51
    dilations = tuple(int(f_specs[1 + 4 * b].dilation) for b in range(n_blocks))
    skip_idx = 1
    for b in range(n_blocks):
        if f_specs[4 + 4 * b].res_mode == RES_POP_ADD_AND_SAVE_SKIP:
            skip_idx = b
            break

    model = SegNetV2(
        in_dim=in_d,
        hidden_dim=hid,
        exp_dim=exp_dim,
        se_mid=se_mid,
        se_pool=se_pool,
        dilations=dilations,
        skip_block_idx=skip_idx,
        dropout=dropout,
    ).fold_bn_copy()

    m_specs = model.export_layer_specs()
    if len(m_specs) != len(f_specs):
        raise ValueError(f"SegNetV2 layer count mismatch: {len(m_specs)} vs {len(f_specs)}")

    p_idx = 0
    w_off = 0
    with torch.no_grad():
        for sp in m_specs:
            ci, co, k = sp.c_in, sp.c_out, sp.kernel
            mod = sp.module
            if sp.op_kind in (OP_POINTWISE_1D, OP_CONCAT_SKIP_PW):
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
            else:
                raise ValueError(f"Unsupported SegNetV2 op_kind={sp.op_kind}")
    return model, model_tag


def load_seg_v2_model_any(path_or_bytes: Path | str | bytes, dropout: float = 0.05) -> Tuple[SegNetV2, str]:
    try:
        from export_seg_v2_tgnn import load_seg_v2_tgnn_into_model  # type: ignore

        model, meta = load_seg_v2_tgnn_into_model(path_or_bytes, dropout=dropout)
        tag = meta if isinstance(meta, str) else str(meta.get("model_tag", "tgrid-seg-2.0"))
        return model, tag
    except ImportError:
        return _fallback_load_seg_v2_tgnn_into_model(path_or_bytes, dropout=dropout)


def _infer_seg_v2_dims_from_state(state: Dict[str, torch.Tensor]) -> Dict[str, Any]:
    """Dynamically infer SegNetV2 dimensions from a PyTorch state_dict (no hardcoded widths/depths)."""
    in_dim = int(state["stem.conv.weight"].shape[1]) if "stem.conv.weight" in state else 48
    hid = int(state["stem.conv.weight"].shape[0]) if "stem.conv.weight" in state else 144
    exp_dim = int(state["blocks.0.pw_exp.conv.weight"].shape[0]) if "blocks.0.pw_exp.conv.weight" in state else hid * 2
    se_mid = int(state["blocks.0.se.fc1.weight"].shape[0]) if "blocks.0.se.fc1.weight" in state else 24
    block_ids = sorted(
        {
            int(k.split(".")[1])
            for k in state.keys()
            if k.startswith("blocks.") and len(k.split(".")) > 2 and k.split(".")[1].isdigit()
        }
    )
    n_blocks = max(block_ids) + 1 if block_ids else 6
    default_dils = (1, 1, 2, 4, 8, 16, 32, 64)
    dilations = tuple(default_dils[min(i, len(default_dils) - 1)] for i in range(n_blocks))
    return {
        "in_dim": in_dim,
        "hidden_dim": hid,
        "exp_dim": exp_dim,
        "se_mid": se_mid,
        "dilations": dilations,
    }


def load_seg_v3_model_any(path_or_bytes: Path | str | bytes, dropout: float = 0.05) -> Tuple[nn.Module, str]:
    """Load a `.tgnn v3` (`arch_id=4`) binary into a BN-folded `SegNetV3` PyTorch model."""
    from export_seg_v3_tgnn import load_seg_v3_tgnn_into_model  # type: ignore

    model, meta = load_seg_v3_tgnn_into_model(path_or_bytes, dropout=dropout)
    tag = meta if isinstance(meta, str) else str(meta.get("model_tag", "tgrid-seg-3.0"))
    return model, tag


def load_base_segmentation_model(
    base_path: Path, dropout: float = 0.05
) -> Tuple[nn.Module, Dict[str, Any], bool]:
    """
    Auto-detect and load `.tgnn` (`SegNetV3` v3 `arch=4`, `SegNetV2` v2 `arch=3`, or `MicroSegNet` v1 `arch=1`)
    or `.pt` PyTorch checkpoint (`weights_only=True` preferred).
    Returns `(model, header_info, is_v2_or_v3)` where `header_info["version"]` is `1`, `2`, or `3`.
    """
    raw_head = base_path.read_bytes()[:64]
    if len(raw_head) >= 8 and raw_head[:4] == b"TGNN":
        _magic, ver, arch = struct.unpack("<4sHH", raw_head[:8])
        if ver == 3 and arch == 4:
            model_v3, tag = load_seg_v3_model_any(base_path, dropout=dropout)
            trunk_d = int(getattr(model_v3, "trunk_dim", getattr(model_v3, "hidden_dim", 192)))
            info = {
                "version": 3,
                "arch_id": 4,
                "hidden_dim": trunk_d,
                "model_tag": tag,
                "file_bytes": base_path.stat().st_size,
            }
            return model_v3, info, True
        if ver == 2 and arch == 3:
            model, tag = load_seg_v2_model_any(base_path, dropout=dropout)
            info = {
                "version": 2,
                "arch_id": 3,
                "hidden_dim": model.hidden_dim,
                "model_tag": tag,
                "file_bytes": base_path.stat().st_size,
            }
            return model, info, True
        if ver == 1 and arch == 1:
            model_v1, info_v1 = load_tgnn_into_model(base_path)
            return model_v1, info_v1, False
        raise ValueError(
            f"Unsupported .tgnn model (ver={ver}, arch={arch}) at {base_path}; "
            "expected SegNetV3 (ver=3, arch=4), SegNetV2 (ver=2, arch=3), or MicroSegNet (ver=1, arch=1)."
        )

    # PyTorch `.pt` / `.pth` checkpoint
    try:
        ckpt = torch.load(base_path, map_location="cpu", weights_only=True)
    except Exception:
        ckpt = torch.load(base_path, map_location="cpu", weights_only=False)

    state = ckpt["state_dict"] if isinstance(ckpt, dict) and "state_dict" in ckpt else ckpt
    if not isinstance(state, dict):
        raise ValueError(f"Unrecognized PyTorch checkpoint structure in {base_path}")

    has_bn = any(".bn.running_mean" in k for k in state.keys())
    if "down.conv.weight" in state or "head_phon_1.conv.weight" in state or "up_subpix.conv.weight" in state:
        from model.seg_net_v3 import SegNetV3  # type: ignore

        m_v3 = SegNetV3(dropout=dropout)
        if not has_bn and hasattr(m_v3, "fold_bn_for_export"):
            m_v3 = m_v3.fold_bn_for_export()
        m_v3.load_state_dict(state, strict=False)
        if has_bn and hasattr(m_v3, "fold_bn_for_export"):
            m_v3 = m_v3.fold_bn_for_export()
        trunk_d = int(getattr(m_v3, "trunk_dim", 192))
        return m_v3, {"version": 3, "arch_id": 4, "hidden_dim": trunk_d, "model_tag": base_path.stem, "file_bytes": base_path.stat().st_size}, True

    if "skip_fuse.conv.weight" in state or "head_phone_0.conv.weight" in state:
        dims = _infer_seg_v2_dims_from_state(state)
        m_v2 = SegNetV2(
            in_dim=dims["in_dim"],
            hidden_dim=dims["hidden_dim"],
            exp_dim=dims["exp_dim"],
            se_mid=dims["se_mid"],
            dilations=dims["dilations"],
            dropout=dropout,
        )
        if not has_bn:
            m_v2 = m_v2.fold_bn_copy()
        m_v2.load_state_dict(state, strict=True)
        if has_bn:
            m_v2 = m_v2.fold_bn_copy()
        return m_v2, {"version": 2, "arch_id": 3, "hidden_dim": dims["hidden_dim"], "model_tag": base_path.stem, "file_bytes": base_path.stat().st_size}, True

    hid_v1 = int(state["stem_pw.conv.weight"].shape[0]) if "stem_pw.conv.weight" in state else 96
    m_v1 = MicroSegNet(hidden_dim=hid_v1)
    if not has_bn:
        m_v1.fold_all_bn()
    m_v1.load_state_dict(state, strict=True)
    if has_bn:
        m_v1.fold_all_bn()
    return m_v1, {"version": 1, "arch_id": 1, "hidden_dim": hid_v1, "model_tag": base_path.stem, "file_bytes": base_path.stat().st_size}, False


def _decode_textgrid_bytes(raw: bytes) -> str:
    """Decode Praat TextGrid bytes supporting UTF-16 (LE/BE with or without BOM), UTF-8-SIG, and GB18030."""
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace")
    if len(raw) >= 8 and raw[1:8:2] == b"\x00\x00\x00\x00":
        return raw.decode("utf-16-le", errors="replace")
    if len(raw) >= 8 and raw[0:8:2] == b"\x00\x00\x00\x00":
        return raw.decode("utf-16-be", errors="replace")
    for enc in ("utf-8-sig", "gb18030", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8-sig", errors="replace")


def _merge_interval_lists(
    existing: List[Tuple[float, float, str]],
    incoming: List[Tuple[float, float, str]],
) -> List[Tuple[float, float, str]]:
    """Deduplicate and merge two IntervalTiers sharing the same tier name."""
    labeled: List[Tuple[float, float, str]] = []
    empty: List[Tuple[float, float, str]] = []
    seen = set()

    for ts, te, lbl in existing + incoming:
        if te <= ts:
            continue
        key = (round(ts, 5), round(te, 5), lbl)
        if key in seen:
            continue
        seen.add(key)
        if lbl.strip():
            labeled.append((ts, te, lbl))
        else:
            empty.append((ts, te, lbl))

    labeled.sort(key=lambda iv: (iv[0], iv[1]))
    dedup_labeled: List[Tuple[float, float, str]] = []
    for ts, te, lbl in labeled:
        if dedup_labeled and abs(dedup_labeled[-1][0] - ts) < 1e-4 and abs(dedup_labeled[-1][1] - te) < 1e-4:
            continue
        dedup_labeled.append((ts, te, lbl))

    # Keep empty intervals only where they do not overlap labeled intervals
    kept = list(dedup_labeled)
    for ts, te, lbl in empty:
        overlaps = any(min(te, lte) - max(ts, lts) > 1e-4 for lts, lte, _ in dedup_labeled)
        if not overlaps:
            kept.append((ts, te, lbl))
    kept.sort(key=lambda iv: (iv[0], iv[1]))
    return kept


_TG_TOKEN_RE = re.compile(
    r'"((?:[^"]|"")*)"'          # Group 1: Praat quoted string (supports multi-line & "" escapes)
    r"|\[[^\]]*\]"               # Bracketed array indices like [1] or [] -> ignored
    r"|![^\r\n]*"                # Praat ! line comments -> ignored
    r"|(<[^>]+>)"                # Group 2: <exists> / <absent> flags
    r"|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)"  # Group 3: numeric literal
)


def read_textgrid_file_with_bounds(
    path: Path,
) -> Tuple[Dict[str, List[Tuple[float, float, str]]], float, float]:
    """
    Unified Praat TextGrid parser supporting Standard Long Text, Compact Short Text,
    multi-line strings, escaped double quotes (`"" -> "`), duplicate tier name merging,
    PointTier (`TextTier`) skipping, and `utf-8-sig` / `utf-16` / `gb18030` encodings.
    Returns `(tiers_dict, tg_xmin, tg_xmax)`.
    """
    text = _decode_textgrid_bytes(path.read_bytes())

    # Extract ordered stream of Praat value tokens: ("str", val) | ("flag", val) | ("num", float_val)
    tokens: List[Tuple[str, Any]] = []
    for m in _TG_TOKEN_RE.finditer(text):
        if m.group(1) is not None:
            tokens.append(("str", m.group(1).replace('""', '"')))
        elif m.group(2) is not None:
            tokens.append(("flag", m.group(2)))
        elif m.group(3) is not None:
            try:
                tokens.append(("num", float(m.group(3))))
            except ValueError:
                pass

    tiers: Dict[str, List[Tuple[float, float, str]]] = {}
    tg_xmin = 0.0
    tg_xmax = 0.0

    # Locate header: ["ooTextFile", "TextGrid", xmin, xmax, "<exists>", size, ...]
    pos = 0
    if len(tokens) >= 6 and tokens[0][0] == "str" and tokens[1][0] == "str" and "TextGrid" in tokens[1][1]:
        pos = 2
    else:
        for idx in range(len(tokens) - 4):
            if tokens[idx][0] == "str" and "TextGrid" in tokens[idx][1]:
                pos = idx + 1
                break

    if pos + 3 < len(tokens) and tokens[pos][0] == "num" and tokens[pos + 1][0] == "num":
        tg_xmin = float(tokens[pos][1])
        tg_xmax = float(tokens[pos + 1][1])
        pos += 2
        if pos < len(tokens) and tokens[pos][0] == "flag":
            pos += 1
        if pos < len(tokens) and tokens[pos][0] == "num":
            pos += 1  # tier count

    tier_counter = 0
    n_tok = len(tokens)
    while pos < n_tok:
        kind, val = tokens[pos]
        if kind == "str" and val in ("IntervalTier", "TextTier"):
            t_cls = val
            if pos + 4 >= n_tok:
                break
            t_name = str(tokens[pos + 1][1]).strip() if tokens[pos + 1][0] == "str" else ""
            tier_counter += 1
            if not t_name:
                t_name = f"tier_{tier_counter}"
            t_xmin = float(tokens[pos + 2][1]) if tokens[pos + 2][0] == "num" else tg_xmin
            t_xmax = float(tokens[pos + 3][1]) if tokens[pos + 3][0] == "num" else tg_xmax
            if tg_xmax <= tg_xmin and t_xmax > t_xmin:
                tg_xmin, tg_xmax = t_xmin, t_xmax
            n_items = int(round(float(tokens[pos + 4][1]))) if tokens[pos + 4][0] == "num" else 0
            pos += 5

            if t_cls == "IntervalTier":
                ivs: List[Tuple[float, float, str]] = []
                for _ in range(n_items):
                    if pos + 2 >= n_tok:
                        break
                    if tokens[pos][0] != "num" or tokens[pos + 1][0] != "num" or tokens[pos + 2][0] != "str":
                        break
                    ts = float(tokens[pos][1])
                    te = float(tokens[pos + 1][1])
                    lbl = str(tokens[pos + 2][1]).strip()
                    pos += 3
                    if te > ts:
                        ivs.append((ts, te, lbl))
                if ivs:
                    if t_name in tiers:
                        tiers[t_name] = _merge_interval_lists(tiers[t_name], ivs)
                    else:
                        tiers[t_name] = ivs
            else:
                # PointTier / TextTier: each point is (number, mark)
                for _ in range(n_items):
                    if pos + 1 >= n_tok:
                        break
                    if tokens[pos][0] != "num" or tokens[pos + 1][0] != "str":
                        break
                    pos += 2
        else:
            pos += 1

    if tiers and tg_xmax <= tg_xmin:
        all_starts = [ts for ivs in tiers.values() for ts, _, _ in ivs]
        all_ends = [te for ivs in tiers.values() for _, te, _ in ivs]
        if all_starts and all_ends:
            tg_xmin = min(all_starts)
            tg_xmax = max(all_ends)

    return tiers, tg_xmin, tg_xmax


def read_textgrid_file(path: Path) -> Dict[str, List[Tuple[float, float, str]]]:
    """Parse Praat `.TextGrid` file and return `{tier_name: [(xmin, xmax, text), ...]}`."""
    tiers, _, _ = read_textgrid_file_with_bounds(path)
    return tiers


def align_nonzero_xmin_tiers(
    tiers: Dict[str, List[Tuple[float, float, str]]],
    tg_xmin: float,
    tg_xmax: float,
    audio_dur: float,
    source_name: str = "",
) -> Dict[str, List[Tuple[float, float, str]]]:
    """
    When a `.TextGrid` was exported from a Praat slice with 'Preserve times' (`xmin > 0`),
    shift all interval timestamps by `-xmin` if `(xmax - xmin)` matches `audio_dur`.
    """
    if not tiers:
        return tiers
    eff_xmin = tg_xmin
    eff_xmax = tg_xmax
    if eff_xmax <= eff_xmin:
        eff_xmin = min(ts for ivs in tiers.values() for ts, _, _ in ivs)
        eff_xmax = max(te for ivs in tiers.values() for _, te, _ in ivs)

    span = eff_xmax - eff_xmin
    tol = max(0.25, 0.05 * audio_dur)
    if eff_xmin > 0.0 and abs(span - audio_dur) <= tol and eff_xmax > audio_dur + 0.05:
        shifted: Dict[str, List[Tuple[float, float, str]]] = {}
        for k, ivs in tiers.items():
            new_ivs = []
            for ts, te, lbl in ivs:
                ns = max(0.0, ts - eff_xmin)
                ne = max(0.0, te - eff_xmin)
                if ne > ns + 1e-5:
                    new_ivs.append((ns, ne, lbl))
            if new_ivs:
                shifted[k] = new_ivs
        if source_name:
            print(
                f"[finetune] {source_name}: shifted sliced TextGrid timestamps by -{eff_xmin:.3f}s "
                f"(xmin={eff_xmin:.3f}, xmax={eff_xmax:.3f}, audio_dur={audio_dur:.3f}s)",
                flush=True,
            )
        return shifted
    return tiers


def select_mono_channel(pcm: np.ndarray, sr: int, name: str = "") -> Tuple[np.ndarray, bool]:
    """
    Convert multi-channel audio to mono while protecting fieldwork stereo recordings
    where Channel 2 is an Electroglottograph (EGG), DC-corrupted, or dead channel.
    Returns `(mono_f32, used_ch1_only)`.
    """
    if pcm.ndim == 1:
        return pcm.astype(np.float32, copy=False), False
    if pcm.shape[1] == 1:
        return pcm[:, 0].astype(np.float32, copy=False), False

    c0 = pcm[:, 0].astype(np.float64)
    c1 = pcm[:, 1].astype(np.float64)
    std0 = float(np.std(c0))
    std1 = float(np.std(c1))
    dc1 = float(np.abs(np.mean(c1)))

    # 1. Dead / silent second channel
    if std0 > 1e-4 and (std1 < 1e-5 or std1 < 0.02 * std0):
        if name:
            print(f"[finetune] {name}: Channel 2 is silent; using Channel 1 microphone signal only.", flush=True)
        return c0.astype(np.float32), True

    # 2. Strong DC offset on Channel 2 (typical uncoupled EGG / sensor rail)
    if std0 > 1e-4 and (dc1 > 0.08 or (std1 > 1e-6 and dc1 > 0.55 * std1)) and float(np.abs(np.mean(c0))) < 0.04:
        if name:
            print(f"[finetune] {name}: Channel 2 has strong DC offset ({dc1:.3f}); using Channel 1 microphone signal only.", flush=True)
        return c0.astype(np.float32), True

    # 3. EGG extreme low-pass glottal waveform check (virtually zero >900 Hz energy vs speech mic)
    if len(c0) >= 1024 and sr >= 8000 and std0 > 1e-4 and std1 > 1e-4:
        n_fft = min(len(c0), 65536)
        freqs = np.fft.rfftfreq(n_fft, d=1.0 / float(sr))
        p0 = np.abs(np.fft.rfft(c0[:n_fft] - np.mean(c0[:n_fft]))) ** 2
        p1 = np.abs(np.fft.rfft(c1[:n_fft] - np.mean(c1[:n_fft]))) ** 2
        band_all = (freqs >= 50.0) & (freqs <= min(7800.0, 0.48 * sr))
        band_hf = (freqs >= 900.0) & (freqs <= min(7800.0, 0.48 * sr))
        if np.any(band_hf):
            hf0 = float(np.sum(p0[band_hf]) / (np.sum(p0[band_all]) + 1e-12))
            hf1 = float(np.sum(p1[band_hf]) / (np.sum(p1[band_all]) + 1e-12))
            if hf1 < 0.025 and hf0 > max(0.06, 3.0 * hf1):
                if name:
                    print(
                        f"[finetune] {name}: Channel 2 detected as low-pass EGG signal "
                        f"(HF_ratio={hf1:.4f} vs mic={hf0:.4f}); using Channel 1 microphone signal only.",
                        flush=True,
                    )
                return c0.astype(np.float32), True

    return np.mean(pcm[:, :2], axis=1).astype(np.float32), False


def infer_tiers(
    tiers: Dict[str, List[Tuple[float, float, str]]],
    phone_tier_name: Optional[str] = None,
    syl_tier_name: Optional[str] = None,
) -> Tuple[Optional[List[Tuple[float, float, str]]], Optional[List[Tuple[float, float, str]]]]:
    """Select phone and/or syllable tiers by explicit name or acoustic-tier heuristics."""
    lower_map = {k.lower(): k for k in tiers}

    phones = None
    syls = None
    if phone_tier_name and phone_tier_name.lower() in lower_map:
        phones = tiers[lower_map[phone_tier_name.lower()]]
    if syl_tier_name and syl_tier_name.lower() in lower_map:
        syls = tiers[lower_map[syl_tier_name.lower()]]

    if phones is None:
        for k, ivs in tiers.items():
            kl = k.lower()
            if any(h in kl for h in _PHONE_TIER_HINTS):
                phones = ivs
                break
    if syls is None:
        for k, ivs in tiers.items():
            kl = k.lower()
            if any(h in kl for h in _SYL_TIER_HINTS) and ivs is not phones:
                syls = ivs
                break

    if phones is None and syls is None and tiers:
        ranked = []
        for k, ivs in tiers.items():
            non_empty = [te - ts for ts, te, lbl in ivs if lbl.strip().lower() not in _SIL_LABELS]
            if not non_empty:
                continue
            ranked.append((float(np.median(non_empty)), ivs))
        ranked.sort(key=lambda pair: pair[0])
        if len(ranked) == 1:
            med_dur, ivs = ranked[0]
            if med_dur <= 0.13:
                phones = ivs
            else:
                syls = ivs
        elif len(ranked) >= 2:
            phones = ranked[0][1]
            syls = ranked[-1][1]

    return phones, syls


def discover_pairs(input_dir: Path) -> List[Tuple[Path, Path]]:
    """Recursively find matching `(wav_path, textgrid_path)` pairs by stem."""
    wavs: Dict[str, Path] = {}
    tgs: Dict[str, Path] = {}
    for p in sorted(input_dir.rglob("*")):
        if not p.is_file():
            continue
        suf = p.suffix.lower()
        key = str(p.with_suffix("")).lower()
        if suf == ".wav":
            wavs[key] = p
        elif suf == ".textgrid":
            tgs[key] = p
    return [(wavs[k], tgs[k]) for k in sorted(wavs.keys()) if k in tgs]


def load_corpus_items(
    pairs: List[Tuple[Path, Path]],
    phone_tier: Optional[str],
    syl_tier: Optional[str],
    alphabet: str,
) -> List[dict]:
    items: List[dict] = []
    for wav_p, tg_p in pairs:
        try:
            pcm_raw, sr = sf.read(str(wav_p), dtype="float32")
            mono, _ = select_mono_channel(pcm_raw, int(sr), name=wav_p.name)
            x16 = resample_to_16k(mono, int(sr))
            if len(x16) < 1280:
                continue
            audio_dur = len(x16) / 16000.0

            tiers_raw, tg_xmin, tg_xmax = read_textgrid_file_with_bounds(tg_p)
            tiers = align_nonzero_xmin_tiers(tiers_raw, tg_xmin, tg_xmax, audio_dur, source_name=tg_p.name)
            phones, syls = infer_tiers(tiers, phone_tier, syl_tier)
            if not phones and not syls:
                continue

            items.append({
                "id": wav_p.stem,
                "audio": x16,
                "phones": phones or [],
                "syllables": syls,
                "has_phone_tier": bool(phones),
                "alphabet": alphabet,
            })
        except Exception as e:
            print(f"[warn] Skipped {wav_p.name}: {e}", flush=True)
    return items


def pack_items_to_tensors(
    items: List[dict],
    chunk_frames: int = 400,
    aug_copies: int = 2,
    is_train: bool = True,
    seed: int = 2026,
) -> TensorDataset:
    """Pack v1 `MicroSegNet` 32-dim features + targets + `frame_valid_mask`."""
    rng = np.random.default_rng(seed)
    feats_l, m_l, mm_l, p_l, pm_l, s_l, sm_l, v_l, vm_l, fvm_l = [], [], [], [], [], [], [], [], [], []

    def _append_clip(x16: np.ndarray, phones, syls, has_phone: bool, alpha: str):
        feat = extract_features(x16, 16000)
        t_len = feat.shape[0]
        if t_len < 6:
            return
        tgt = build_frame_targets(
            t_len,
            x16,
            phones,
            syllables=syls,
            alphabet=alpha,
            sigma_phone_ms=5.5,
            sigma_syl_ms=9.5,
            has_phone_tier=has_phone,
        )
        if t_len <= chunk_frames:
            pad_t = chunk_frames - t_len
            fvm = np.zeros((chunk_frames,), dtype=np.float32)
            fvm[:t_len] = 1.0
            feats_l.append(np.pad(feat, ((0, pad_t), (0, 0)), mode="edge"))
            m_l.append(np.pad(tgt["manner"], (0, pad_t), constant_values=0))
            mm_l.append(np.pad(tgt["manner_mask"], (0, pad_t), constant_values=0.0))
            p_l.append(np.pad(tgt["pbnd"], ((0, pad_t), (0, 0)), constant_values=0.0))
            pm_l.append(np.pad(tgt["pbnd_mask"], ((0, pad_t), (0, 0)), constant_values=0.0))
            s_l.append(np.pad(tgt["sbnd"], (0, pad_t), constant_values=0.0))
            sm_l.append(np.pad(tgt["sbnd_mask"], (0, pad_t), constant_values=0.0))
            v_l.append(np.pad(tgt["vad"], (0, pad_t), constant_values=0.0))
            vm_l.append(np.pad(tgt["vad_mask"], (0, pad_t), constant_values=0.0))
            fvm_l.append(fvm)
        else:
            stride = chunk_frames // 2 if is_train else chunk_frames
            starts = list(range(0, t_len - chunk_frames + 1, stride))
            if starts[-1] + chunk_frames < t_len:
                starts.append(t_len - chunk_frames)
            for st in starts:
                en = st + chunk_frames
                feats_l.append(feat[st:en])
                m_l.append(tgt["manner"][st:en])
                mm_l.append(tgt["manner_mask"][st:en])
                p_l.append(tgt["pbnd"][st:en])
                pm_l.append(tgt["pbnd_mask"][st:en])
                s_l.append(tgt["sbnd"][st:en])
                sm_l.append(tgt["sbnd_mask"][st:en])
                v_l.append(tgt["vad"][st:en])
                vm_l.append(tgt["vad_mask"][st:en])
                fvm_l.append(np.ones((chunk_frames,), dtype=np.float32))

    for it in items:
        _append_clip(it["audio"], it["phones"], it["syllables"], it["has_phone_tier"], it["alphabet"])
        if is_train and aug_copies > 0:
            for _ in range(aug_copies):
                y_aug, ph_aug, sy_aug = augment_utterance(it["audio"], it["phones"], it["syllables"], rng)
                _append_clip(y_aug, ph_aug, sy_aug, it["has_phone_tier"], it["alphabet"])

    if not feats_l:
        raise RuntimeError("No valid audio chunks (>= 60 ms) could be extracted from corpus items.")

    return TensorDataset(
        torch.from_numpy(np.stack(feats_l).astype(np.float32)),
        torch.from_numpy(np.stack(m_l).astype(np.int64)),
        torch.from_numpy(np.stack(mm_l).astype(np.float32)),
        torch.from_numpy(np.stack(p_l).astype(np.float32)),
        torch.from_numpy(np.stack(pm_l).astype(np.float32)),
        torch.from_numpy(np.stack(s_l).astype(np.float32)),
        torch.from_numpy(np.stack(sm_l).astype(np.float32)),
        torch.from_numpy(np.stack(v_l).astype(np.float32)),
        torch.from_numpy(np.stack(vm_l).astype(np.float32)),
        torch.from_numpy(np.stack(fvm_l).astype(np.float32)),
    )


def _extract_exact_interior_bounds_ms(
    segs: Optional[List[Tuple[float, float, str]]],
    dur_sec: float,
) -> np.ndarray:
    """Extract exact sorted interior TextGrid boundary timestamps (ms) without Gaussian peak merging."""
    if not segs:
        return np.zeros((0,), dtype=np.float64)
    raw_b: List[float] = []
    for ts, te, lbl in segs:
        if te <= ts or lbl.strip().lower() in _SIL_LABELS:
            continue
        if ts > 1e-4 and ts < dur_sec - 1e-4:
            raw_b.append(ts * 1000.0)
        if te > 1e-4 and te < dur_sec - 1e-4:
            raw_b.append(te * 1000.0)
    if not raw_b:
        return np.zeros((0,), dtype=np.float64)
    raw_b.sort()
    dedup = [raw_b[0]]
    for t in raw_b[1:]:
        if abs(t - dedup[-1]) > 0.2:
            dedup.append(t)
    return np.asarray(dedup, dtype=np.float64)


def _pad_features_quiet_tail(feat: np.ndarray, pad_t: int, rng: np.random.Generator) -> np.ndarray:
    """Pad short utterance tail with low-energy noise floor instead of flat edge-clamped DC cliff."""
    if pad_t <= 0:
        return feat
    d = feat.shape[1]
    e_col = 32 if d == 48 else (44 if d == 64 else 0)
    tail = feat[-min(6, len(feat)) :]
    quiet = tail[int(np.argmin(tail[:, e_col]))].astype(np.float32, copy=True)
    bridge = np.repeat(quiet[None, :], pad_t, axis=0)
    if d == 48:
        bridge[:, 0:32] *= 0.15
        bridge[:, 32] = np.minimum(bridge[:, 32] * 0.25, 0.08)
        bridge[:, 40:43] = 0.0
        bridge[:, 45] = 0.0
    elif d == 64:
        bridge[:, 0:40] *= 0.15
        bridge[:, 44] = np.minimum(bridge[:, 44] * 0.25, 0.08)
        bridge[:, 52:56] = 0.0
        bridge[:, 57:61] = 0.0
    bridge += rng.normal(0.0, 0.01, size=bridge.shape).astype(np.float32)
    return np.concatenate([feat, bridge.astype(np.float32)], axis=0)


def _collect_val_chunk_gt_bounds(
    items: List[dict],
    chunk_frames: int = 400,
) -> List[Tuple[np.ndarray, np.ndarray]]:
    """Mirror chunk slicing order of `pack_items_to_tensors_v2/v3(..., is_train=False)` to attach exact TextGrid GT ms."""
    chunk_bounds: List[Tuple[np.ndarray, np.ndarray]] = []
    for it in items:
        x16 = it["audio"]
        t_len = max(1, (len(x16) + 80) // 160)
        if t_len < 6:
            continue
        dur_sec = t_len * 0.010
        p_ms = _extract_exact_interior_bounds_ms(it["phones"], dur_sec) if it["has_phone_tier"] else np.zeros((0,), dtype=np.float64)
        if it["syllables"]:
            s_ms = _extract_exact_interior_bounds_ms(it["syllables"], dur_sec)
        elif it["has_phone_tier"] and it["phones"]:
            derived = derive_syllables_from_ipa_phones(it["phones"], alphabet=it["alphabet"])
            s_ms = _extract_exact_interior_bounds_ms([(ts, te, "s") for ts, te in derived], dur_sec)
        else:
            s_ms = np.zeros((0,), dtype=np.float64)

        if t_len <= chunk_frames:
            chunk_bounds.append((p_ms, s_ms))
        else:
            starts = list(range(0, t_len - chunk_frames + 1, chunk_frames))
            if starts[-1] + chunk_frames < t_len:
                starts.append(t_len - chunk_frames)
            for st in starts:
                lo_ms = st * 10.0
                hi_ms = (st + chunk_frames) * 10.0
                cp = p_ms[(p_ms > lo_ms + 0.5) & (p_ms < hi_ms - 0.5)] - lo_ms
                cs = s_ms[(s_ms > lo_ms + 0.5) & (s_ms < hi_ms - 0.5)] - lo_ms
                chunk_bounds.append((cp, cs))
    return chunk_bounds


def pack_items_to_tensors_v2(
    items: List[dict],
    chunk_frames: int = 400,
    aug_copies: int = 2,
    is_train: bool = True,
    seed: int = 2026,
) -> TensorDataset:
    """Pack v2 `SegNetV2` 48-dim dual-anchor features + targets + `frame_valid_mask`."""
    rng = np.random.default_rng(seed)
    feats_l, p_l, s_l, m_l, a_l, msk_l, fvm_l = [], [], [], [], [], [], []

    def _append_clip(x16: np.ndarray, phones, syls, has_phone: bool, alpha: str):
        prof = prescan_global_energy_profile(x16, 16000)
        feat = extract_features_v2(x16, 16000, global_profile=prof)
        t_len = feat.shape[0]
        if t_len < 6:
            return

        if syls:
            syl_segs = [
                (ts, te)
                for ts, te, lbl in syls
                if te > ts and lbl.strip().lower() not in _SIL_LABELS
            ]
        elif has_phone and phones:
            syl_segs = derive_syllables_from_ipa_phones(phones, alphabet=alpha)
        else:
            syl_segs = []

        tgt = build_seg_v2_targets(
            num_frames=t_len,
            phone_segs=phones if has_phone else [],
            syl_segs=syl_segs,
            pcm_16k=x16,
            alphabet=alpha,
            sigma_p_sec=0.0055,
            sigma_s_sec=0.0085,
            has_phone_sup=has_phone,
            has_syl_sup=bool(syl_segs),
            has_manner_sup=has_phone,
        )
        # Even if an utterance contains no internal syllable boundaries, mark sbnd_mask=1 when syls tier exists
        if syls is not None and len(syls) > 0:
            tgt["masks"][:, 1] = 1

        if t_len <= chunk_frames:
            pad_t = chunk_frames - t_len
            fvm = np.zeros((chunk_frames,), dtype=np.float32)
            fvm[:t_len] = 1.0
            feats_l.append(_pad_features_quiet_tail(feat, pad_t, rng))
            p_l.append(np.pad(tgt["pbnd"], ((0, pad_t), (0, 0)), constant_values=0.0))
            s_l.append(np.pad(tgt["sbnd"], (0, pad_t), constant_values=0.0))
            m_l.append(np.pad(tgt["manner"].astype(np.int64), (0, pad_t), constant_values=0))
            a_l.append(np.pad(tgt["attr"], ((0, pad_t), (0, 0)), constant_values=0.0))
            msk_l.append(np.pad(tgt["masks"].astype(np.float32), ((0, pad_t), (0, 0)), constant_values=0.0))
            fvm_l.append(fvm)
        else:
            stride = chunk_frames // 2 if is_train else chunk_frames
            starts = list(range(0, t_len - chunk_frames + 1, stride))
            if starts[-1] + chunk_frames < t_len:
                starts.append(t_len - chunk_frames)
            for st in starts:
                en = st + chunk_frames
                feats_l.append(feat[st:en])
                p_l.append(tgt["pbnd"][st:en])
                s_l.append(tgt["sbnd"][st:en])
                m_l.append(tgt["manner"][st:en].astype(np.int64))
                a_l.append(tgt["attr"][st:en])
                msk_l.append(tgt["masks"][st:en].astype(np.float32))
                fvm_l.append(np.ones((chunk_frames,), dtype=np.float32))

    for it in items:
        _append_clip(it["audio"], it["phones"], it["syllables"], it["has_phone_tier"], it["alphabet"])
        if is_train and aug_copies > 0:
            for _ in range(aug_copies):
                y_aug, ph_aug, sy_aug = augment_utterance(it["audio"], it["phones"], it["syllables"], rng)
                _append_clip(y_aug, ph_aug, sy_aug, it["has_phone_tier"], it["alphabet"])

    if not feats_l:
        raise RuntimeError("No valid audio chunks (>= 60 ms) could be extracted from corpus items.")

    return TensorDataset(
        torch.from_numpy(np.stack(feats_l).astype(np.float32)),
        torch.from_numpy(np.stack(p_l).astype(np.float32)),
        torch.from_numpy(np.stack(s_l).astype(np.float32)),
        torch.from_numpy(np.stack(m_l).astype(np.int64)),
        torch.from_numpy(np.stack(a_l).astype(np.float32)),
        torch.from_numpy(np.stack(msk_l).astype(np.float32)),
        torch.from_numpy(np.stack(fvm_l).astype(np.float32)),
    )


def pack_items_to_tensors_v3(
    items: List[dict],
    chunk_frames: int = 400,
    aug_copies: int = 2,
    is_train: bool = True,
    seed: int = 2026,
) -> TensorDataset:
    """Pack v3 `SegNetV3` 64-dim features + 29-dim targets + `frame_valid_mask`."""
    from dataset.articulatory_map import build_seg_v3_targets  # type: ignore
    from model.features_ref_v3 import extract_features_v3  # type: ignore

    rng = np.random.default_rng(seed)
    feats_l, p_l, pdt_l, bu_l, s_l, sdt_l, m_l, a_l, msk_l, fvm_l = [], [], [], [], [], [], [], [], [], []

    def _append_clip(x16: np.ndarray, phones, syls, has_phone: bool, alpha: str):
        prof = prescan_global_energy_profile(x16, 16000)
        feat = extract_features_v3(x16, 16000, global_profile=prof)
        t_len = feat.shape[0]
        if t_len < 6:
            return

        if syls:
            syl_segs = [(ts, te) for ts, te, lbl in syls if te > ts and lbl.strip().lower() not in _SIL_LABELS]
        elif has_phone and phones:
            syl_segs = derive_syllables_from_ipa_phones(phones, alphabet=alpha)
        else:
            syl_segs = []

        tgt = build_seg_v3_targets(
            num_frames=t_len,
            phone_segs=phones if has_phone else [],
            syl_segs=syl_segs,
            pcm_16k=x16,
            alphabet=alpha,
            has_phone_sup=has_phone,
            has_syl_sup=bool(syl_segs),
            has_manner_sup=has_phone,
        )
        if syls is not None and len(syls) > 0:
            tgt["masks"][:, 2] = 1

        if t_len <= chunk_frames:
            pad_t = chunk_frames - t_len
            fvm = np.zeros((chunk_frames,), dtype=np.float32)
            fvm[:t_len] = 1.0
            feats_l.append(_pad_features_quiet_tail(feat, pad_t, rng))
            p_l.append(np.pad(tgt["pbnd"], ((0, pad_t), (0, 0)), constant_values=0.0))
            pdt_l.append(np.pad(tgt["pbnd_dt"], ((0, pad_t), (0, 0)), constant_values=0.0))
            bu_l.append(np.pad(tgt["burst"], ((0, pad_t), (0, 0)), constant_values=0.0))
            s_l.append(np.pad(tgt["sbnd"], (0, pad_t), constant_values=0.0))
            sdt_l.append(np.pad(tgt["sbnd_dt"], (0, pad_t), constant_values=0.0))
            m_l.append(np.pad(tgt["manner"].astype(np.int64), (0, pad_t), constant_values=0))
            a_l.append(np.pad(tgt["attr"], ((0, pad_t), (0, 0)), constant_values=0.0))
            msk_l.append(np.pad(tgt["masks"].astype(np.float32), ((0, pad_t), (0, 0)), constant_values=0.0))
            fvm_l.append(fvm)
        else:
            stride = chunk_frames // 2 if is_train else chunk_frames
            starts = list(range(0, t_len - chunk_frames + 1, stride))
            if starts[-1] + chunk_frames < t_len:
                starts.append(t_len - chunk_frames)
            for st in starts:
                en = st + chunk_frames
                feats_l.append(feat[st:en])
                p_l.append(tgt["pbnd"][st:en])
                pdt_l.append(tgt["pbnd_dt"][st:en])
                bu_l.append(tgt["burst"][st:en])
                s_l.append(tgt["sbnd"][st:en])
                sdt_l.append(tgt["sbnd_dt"][st:en])
                m_l.append(tgt["manner"][st:en].astype(np.int64))
                a_l.append(tgt["attr"][st:en])
                msk_l.append(tgt["masks"][st:en].astype(np.float32))
                fvm_l.append(np.ones((chunk_frames,), dtype=np.float32))

    for it in items:
        _append_clip(it["audio"], it["phones"], it["syllables"], it["has_phone_tier"], it["alphabet"])
        if is_train and aug_copies > 0:
            for _ in range(aug_copies):
                y_aug, ph_aug, sy_aug = augment_utterance(it["audio"], it["phones"], it["syllables"], rng)
                _append_clip(y_aug, ph_aug, sy_aug, it["has_phone_tier"], it["alphabet"])

    if not feats_l:
        raise RuntimeError("No valid audio chunks (>= 60 ms) could be extracted from corpus items.")

    return TensorDataset(
        torch.from_numpy(np.stack(feats_l).astype(np.float32)),
        torch.from_numpy(np.stack(p_l).astype(np.float32)),
        torch.from_numpy(np.stack(pdt_l).astype(np.float32)),
        torch.from_numpy(np.stack(bu_l).astype(np.float32)),
        torch.from_numpy(np.stack(s_l).astype(np.float32)),
        torch.from_numpy(np.stack(sdt_l).astype(np.float32)),
        torch.from_numpy(np.stack(m_l).astype(np.int64)),
        torch.from_numpy(np.stack(a_l).astype(np.float32)),
        torch.from_numpy(np.stack(msk_l).astype(np.float32)),
        torch.from_numpy(np.stack(fvm_l).astype(np.float32)),
    )


def set_frozen_norms_eval(model: nn.Module) -> None:
    """Lock all normalization layers and fully-frozen submodules in `.eval()` mode."""
    for mod in model.modules():
        if isinstance(mod, (nn.BatchNorm1d, nn.BatchNorm2d, nn.LayerNorm, nn.GroupNorm)):
            mod.eval()
        else:
            params = list(mod.parameters(recurse=False))
            if params and all(not p.requires_grad for p in params):
                mod.eval()


def freeze_shallow_backbone(
    model: nn.Module,
    head_only: bool = False,
    unfreeze_gru2: bool = False,
) -> Tuple[int, int]:
    """
    Freeze shallow acoustic filter layers and lock their normalization layers in `.eval()`:
      - `SegNetV3` (v3): freezes `stem` + `hires_blocks` + `down` + `gru0` + `gru1`, unfreezing
        (`gru2` + `gru_proj` if `unfreeze_gru2=True`), `ctx_blocks` / `up_subpix` / `fuse*` / `refine`
        + all 3 heads (or heads-only if `head_only=True`).
      - `SegNetV2` (v2): freezes `stem` + `blocks[0..3]` (`L00..L16`), unfreezing `blocks[4..5]`,
        `skip_fuse`, and all 3 decoupled heads (`L17..L31`) (or heads-only if `head_only=True`).
      - `MicroSegNet` (v1): freezes `stem_pw` + `blocks[0..3]` (`L00..L12`), unfreezing `blocks[-1]`,
        `head_neck`, and `head_out` (`L13..L17`).
    """
    for p in model.parameters():
        p.requires_grad = False

    if isinstance(model, SegNetV2):
        heads: List[nn.Module] = [
            model.head_phone_0,
            model.head_phone_1,
            model.head_syl_0,
            model.head_syl_1,
            model.head_manner_0,
            model.head_manner_1,
        ]
        if head_only:
            unfreeze_mods = heads
        else:
            unfreeze_mods = [
                *list(model.blocks[min(4, len(model.blocks) - 1) :]),
                model.skip_fuse,
                *heads,
            ]
    elif isinstance(model, MicroSegNet):
        unfreeze_mods = [model.head_neck, model.head_out] if head_only else [model.blocks[-1], model.head_neck, model.head_out]
    elif hasattr(model, "head_phone_0") and hasattr(model, "head_phon_1"):
        # SegNetV3 Tier B
        v3_head_names = (
            "head_phone_0",
            "head_phone_1",
            "head_syl_0",
            "head_syl_1",
            "head_phon_0",
            "head_phon_1",
        )
        v3_deep_names = (
            ("gru2", "gru_proj", "ctx_blocks", "up_subpix", "fuse1", "fuse0", "refine")
            if unfreeze_gru2
            else ("ctx_blocks", "up_subpix", "fuse1", "fuse0", "refine")
        )
        names = v3_head_names if head_only else (*v3_deep_names, *v3_head_names)
        unfreeze_mods = [getattr(model, n) for n in names if hasattr(model, n)]
    else:
        raise TypeError(f"Unsupported model class: {type(model)}")

    for module in unfreeze_mods:
        for p in module.parameters():
            p.requires_grad = True

    set_frozen_norms_eval(model)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in model.parameters())
    return trainable, total


def _apply_l2_sp_anchor(
    model: nn.Module,
    init_params: Dict[str, torch.Tensor],
    lr: float,
    l2_sp_weight: float,
) -> None:
    """
    Decoupled L2-SP anchor pulling unfrozen weights back toward pretrained `w_init`
    (instead of standard AdamW decay toward 0.0, preventing few-shot catastrophic forgetting).
    """
    if l2_sp_weight <= 0.0 or lr <= 0.0:
        return
    w_step = min(0.5, float(lr) * float(l2_sp_weight))
    b_step = min(0.5, float(lr) * float(l2_sp_weight) * 0.1)
    with torch.no_grad():
        for name, p in model.named_parameters():
            if not p.requires_grad or name not in init_params:
                continue
            step = b_step if p.ndim <= 1 else w_step
            p.data.add_(init_params[name] - p.data, alpha=step)


def kd_anchor_loss(
    student_logits: torch.Tensor,
    teacher_logits: torch.Tensor,
    manner_mask: torch.Tensor,
    pbnd_mask: torch.Tensor,
    sbnd_mask: torch.Tensor,
    vad_mask: torch.Tensor,
    frame_valid_mask: Optional[torch.Tensor] = None,
) -> torch.Tensor:
    """
    v1 KD anchor loss (`MicroSegNet`): right-padded dummy frames (`frame_valid_mask <= 0.5`)
    receive strictly `0.0` weight via `torch.where`.
    """
    w_m = torch.where(manner_mask > 0.5, 0.15, 1.0)
    w_p = torch.where(pbnd_mask > 0.5, 0.15, 1.0)
    w_s = torch.where(sbnd_mask > 0.5, 0.15, 1.0)
    w_v = torch.where(vad_mask > 0.5, 0.15, 1.0)

    if frame_valid_mask is not None:
        valid = frame_valid_mask > 0.5
        w_m = torch.where(valid, w_m, torch.zeros_like(w_m))
        w_p = torch.where(valid.unsqueeze(-1), w_p, torch.zeros_like(w_p))
        w_s = torch.where(valid, w_s, torch.zeros_like(w_s))
        w_v = torch.where(valid, w_v, torch.zeros_like(w_v))

    t_prob = F.softmax(teacher_logits[:, :, 0:8], dim=-1)
    s_logp = F.log_softmax(student_logits[:, :, 0:8], dim=-1)
    kl_m = F.kl_div(s_logp, t_prob, reduction="none").sum(dim=-1)
    loss_m = (kl_m * w_m).sum() / w_m.sum().clamp(min=1.0)

    t_p = torch.sigmoid(teacher_logits[:, :, 8:10])
    bce_p = F.binary_cross_entropy_with_logits(student_logits[:, :, 8:10], t_p, reduction="none")
    loss_p = (bce_p * w_p).sum() / w_p.sum().clamp(min=1.0)

    t_s = torch.sigmoid(teacher_logits[:, :, 10])
    bce_s = F.binary_cross_entropy_with_logits(student_logits[:, :, 10], t_s, reduction="none")
    loss_s = (bce_s * w_s).sum() / w_s.sum().clamp(min=1.0)

    t_v = torch.sigmoid(teacher_logits[:, :, 11])
    bce_v = F.binary_cross_entropy_with_logits(student_logits[:, :, 11], t_v, reduction="none")
    loss_v = (bce_v * w_v).sum() / w_v.sum().clamp(min=1.0)

    return loss_m + loss_p + loss_s + loss_v


def kd_anchor_loss_v2(
    student_logits: torch.Tensor,
    teacher_logits: torch.Tensor,
    masks: torch.Tensor,
    frame_valid_mask: Optional[torch.Tensor] = None,
    pbnd_tgt: Optional[torch.Tensor] = None,
    sbnd_tgt: Optional[torch.Tensor] = None,
) -> torch.Tensor:
    """
    v2 KD anchor loss (`SegNetV2`, 16-dim output `[pbnd(2), sbnd(1), manner(8), attr(5)]`):
    Preserves unannotated heads (`weight = 1.0`), gently anchors annotated negative frames (`weight = 0.15`),
    zeros KD on user-annotated positive boundaries (`target >= 0.45`) so teacher never fights dialect edits,
    and assigns strictly `0.0` weight to right-padded dummy frames (`frame_valid_mask <= 0.5`).
    """
    w_p = torch.where(masks[:, :, 0:1] > 0.5, 0.15, 1.0).expand(-1, -1, 2)
    w_s = torch.where(masks[:, :, 1] > 0.5, 0.15, 1.0)
    w_m = torch.where(masks[:, :, 2] > 0.5, 0.15, 1.0)
    w_a = torch.where(masks[:, :, 3:4] > 0.5, 0.15, 1.0).expand(-1, -1, 5)

    if pbnd_tgt is not None:
        w_p = torch.where((masks[:, :, 0:1] > 0.5) & (pbnd_tgt >= 0.45), torch.zeros_like(w_p), w_p)
    if sbnd_tgt is not None:
        w_s = torch.where((masks[:, :, 1] > 0.5) & (sbnd_tgt >= 0.45), torch.zeros_like(w_s), w_s)

    if frame_valid_mask is not None:
        valid = frame_valid_mask > 0.5
        w_p = torch.where(valid.unsqueeze(-1), w_p, torch.zeros_like(w_p))
        w_s = torch.where(valid, w_s, torch.zeros_like(w_s))
        w_m = torch.where(valid, w_m, torch.zeros_like(w_m))
        w_a = torch.where(valid.unsqueeze(-1), w_a, torch.zeros_like(w_a))

    t_p = torch.sigmoid(teacher_logits[:, :, 0:2])
    bce_p = F.binary_cross_entropy_with_logits(student_logits[:, :, 0:2], t_p, reduction="none")
    loss_p = (bce_p * w_p).sum() / w_p.sum().clamp(min=1.0)

    t_s = torch.sigmoid(teacher_logits[:, :, 2])
    bce_s = F.binary_cross_entropy_with_logits(student_logits[:, :, 2], t_s, reduction="none")
    loss_s = (bce_s * w_s).sum() / w_s.sum().clamp(min=1.0)

    t_m = F.softmax(teacher_logits[:, :, 3:11], dim=-1)
    s_logm = F.log_softmax(student_logits[:, :, 3:11], dim=-1)
    kl_m = F.kl_div(s_logm, t_m, reduction="none").sum(dim=-1)
    loss_m = (kl_m * w_m).sum() / w_m.sum().clamp(min=1.0)

    t_a = torch.sigmoid(teacher_logits[:, :, 11:16])
    bce_a = F.binary_cross_entropy_with_logits(student_logits[:, :, 11:16], t_a, reduction="none")
    loss_a = (bce_a * w_a).sum() / w_a.sum().clamp(min=1.0)

    return loss_p + loss_s + loss_m + loss_a


def kd_anchor_loss_v3(
    student_logits: torch.Tensor,
    teacher_logits: torch.Tensor,
    masks: torch.Tensor,
    frame_valid_mask: Optional[torch.Tensor] = None,
    pbnd_tgt: Optional[torch.Tensor] = None,
    sbnd_tgt: Optional[torch.Tensor] = None,
) -> torch.Tensor:
    """
    v3 KD anchor loss (`SegNetV3`, 29-dim output):
      - Zeros KD on user-annotated positive phone/syl boundaries so teacher doesn't fight corrections.
      - Explicitly anchors `pbnd_dt[2:4]`, `conf[4]`, `burst[5:7]`, `sbnd_dt[8]` (per `#13` §3.6 guardrail!).
    `masks` follows `#22` 6-col schema: `[pbnd_m, burst_m, sbnd_m, manner_m, attr_m, kd_m]`.
    """
    valid = (frame_valid_mask > 0.5) if frame_valid_mask is not None else torch.ones_like(masks[:, :, 0], dtype=torch.bool)
    vf = valid.float()

    w_p = torch.where(masks[:, :, 0:1] > 0.5, 0.15, 1.0).expand(-1, -1, 2)
    if pbnd_tgt is not None:
        w_p = torch.where((masks[:, :, 0:1] > 0.5) & (pbnd_tgt >= 0.45), torch.zeros_like(w_p), w_p)
    w_p = w_p * vf.unsqueeze(-1)

    w_s = torch.where(masks[:, :, 2] > 0.5, 0.15, 1.0)
    if sbnd_tgt is not None:
        w_s = torch.where((masks[:, :, 2] > 0.5) & (sbnd_tgt >= 0.45), torch.zeros_like(w_s), w_s)
    w_s = w_s * vf

    w_m = torch.where(masks[:, :, 3] > 0.5, 0.15, 1.0) * vf
    w_a = torch.where(masks[:, :, 4:5] > 0.5, 0.15, 1.0).expand(-1, -1, 12) * vf.unsqueeze(-1)
    w_bu = torch.where(masks[:, :, 1:2] > 0.5, 0.25, 1.0).expand(-1, -1, 2) * vf.unsqueeze(-1)

    loss_p = (F.binary_cross_entropy_with_logits(student_logits[:, :, 0:2], torch.sigmoid(teacher_logits[:, :, 0:2]), reduction="none") * w_p).sum() / w_p.sum().clamp(min=1.0)
    loss_s = (F.binary_cross_entropy_with_logits(student_logits[:, :, 7], torch.sigmoid(teacher_logits[:, :, 7]), reduction="none") * w_s).sum() / w_s.sum().clamp(min=1.0)
    loss_bu = (F.binary_cross_entropy_with_logits(student_logits[:, :, 5:7], torch.sigmoid(teacher_logits[:, :, 5:7]), reduction="none") * w_bu).sum() / w_bu.sum().clamp(min=1.0)
    loss_conf = (F.binary_cross_entropy_with_logits(student_logits[:, :, 4], torch.sigmoid(teacher_logits[:, :, 4]), reduction="none") * vf).sum() / vf.sum().clamp(min=1.0)

    # Protect sub-frame offset calibration (`pbnd_dt[2:4]` & `sbnd_dt[8]`) via MSE on tanh outputs
    dt_p_mse = ((torch.tanh(student_logits[:, :, 2:4]) - torch.tanh(teacher_logits[:, :, 2:4])) ** 2) * vf.unsqueeze(-1)
    dt_s_mse = ((torch.tanh(student_logits[:, :, 8]) - torch.tanh(teacher_logits[:, :, 8])) ** 2) * vf
    loss_dt = (dt_p_mse.sum() / (vf.sum().clamp(min=1.0) * 2.0)) + (dt_s_mse.sum() / vf.sum().clamp(min=1.0))

    kl_m = F.kl_div(F.log_softmax(student_logits[:, :, 9:17], dim=-1), F.softmax(teacher_logits[:, :, 9:17], dim=-1), reduction="none").sum(dim=-1)
    loss_m = (kl_m * w_m).sum() / w_m.sum().clamp(min=1.0)
    loss_a = (F.binary_cross_entropy_with_logits(student_logits[:, :, 17:29], torch.sigmoid(teacher_logits[:, :, 17:29]), reduction="none") * w_a).sum() / w_a.sum().clamp(min=1.0)

    return loss_p + loss_s + 0.5 * loss_bu + 0.25 * loss_conf + 0.5 * loss_dt + loss_m + loss_a


def _composite_event_score(metrics: Dict[str, float]) -> float:
    """Metric-aligned checkpoint score combining event-level F1@20ms and OS-penalized R-value."""
    pf = float(metrics.get("phone_bnd_f1_20ms", 0.0))
    pr = float(metrics.get("phone_r_val_20ms", pf))
    sf = float(metrics.get("syl_bnd_f1_20ms", 0.0))
    sr = float(metrics.get("syl_r_val_20ms", sf))
    p_comb = 0.5 * (pf + pr)
    s_comb = 0.5 * (sf + sr)
    has_p = metrics.get("phone_gt_count", 0) > 0 or pf > 0.0
    has_s = metrics.get("syl_gt_count", 0) > 0 or sf > 0.0
    if has_p and has_s:
        return 0.55 * p_comb + 0.45 * s_comb
    if has_p:
        return p_comb
    if has_s:
        return s_comb
    return 0.0


@torch.no_grad()
def evaluate_seg_v2_model(
    model: SegNetV2,
    loader: DataLoader,
    criterion: SegV2Loss,
    device: torch.device,
    exact_gt_bounds: Optional[List[Tuple[np.ndarray, np.ndarray]]] = None,
) -> Dict[str, float]:
    """
    Evaluate `SegNetV2` on validation chunks, using exact TextGrid GT timestamps when provided
    (avoiding Gaussian target peak-merging of short phonemes <20 ms!) and reporting event F1, R-val & OS%.
    """
    model.eval()
    loss_sum = 0.0
    n_batches = 0
    manner_ok = 0
    manner_tot = 0
    p10_tp = p10_fp = p10_fn = 0
    p20_tp = p20_fp = p20_fn = 0
    s20_tp = s20_fp = s20_fn = 0
    p_errs: list[float] = []
    s_errs: list[float] = []
    chunk_cursor = 0

    for batch in loader:
        feats, p_t, s_t, m_t, a_t, msk, f_vm = [b.to(device) for b in batch]
        valid_f = f_vm > 0.5
        msk = torch.where(valid_f.unsqueeze(-1), msk, torch.zeros_like(msk))

        logits, trunk = model(feats, return_trunk=True)
        loss, _ = criterion(logits, trunk, p_t, s_t, m_t, a_t, msk)
        loss_sum += float(loss.item())
        n_batches += 1

        m_pred = logits[:, :, 3:11].argmax(dim=-1)
        m_valid = msk[:, :, 2] > 0.5
        manner_ok += int(((m_pred == m_t) & m_valid).sum().item())
        manner_tot += int(m_valid.sum().item())

        pb_prob = torch.sigmoid(logits[:, :, 0:2]).cpu().numpy()
        pb_gt = p_t.cpu().numpy()
        sb_prob = torch.sigmoid(logits[:, :, 2]).cpu().numpy()
        sb_gt = s_t.cpu().numpy()
        msk_np = msk.cpu().numpy()
        fvm_np = f_vm.cpu().numpy()

        for b in range(pb_prob.shape[0]):
            c_idx = chunk_cursor
            chunk_cursor += 1
            valid_len = int((fvm_np[b] > 0.5).sum())
            valid_len = min(valid_len, pb_prob.shape[1])
            if valid_len < 6:
                continue

            exact_p = exact_gt_bounds[c_idx][0] if (exact_gt_bounds is not None and c_idx < len(exact_gt_bounds)) else None
            exact_s = exact_gt_bounds[c_idx][1] if (exact_gt_bounds is not None and c_idx < len(exact_gt_bounds)) else None

            if msk_np[b, :valid_len, 0].sum() >= 6:
                pr5 = pb_prob[b, :valid_len].reshape(-1)
                pr_pks = _peak_pick_1d(pr5, threshold=0.30, min_dist=3) * 5.0 + 2.5
                if exact_p is not None and len(exact_p) > 0:
                    gt_pks = exact_p
                else:
                    gt5 = pb_gt[b, :valid_len].reshape(-1)
                    gt_pks = _peak_pick_1d(gt5, threshold=0.70, min_dist=2) * 5.0 + 2.5
                if len(gt_pks) > 0:
                    tp, fp, fn, _ = _boundary_f1(pr_pks, gt_pks, tol_ms=10.0)
                    p10_tp += tp; p10_fp += fp; p10_fn += fn
                    tp, fp, fn, errs = _boundary_f1(pr_pks, gt_pks, tol_ms=20.0)
                    p20_tp += tp; p20_fp += fp; p20_fn += fn
                    p_errs.extend(errs)

            if msk_np[b, :valid_len, 1].sum() >= 6:
                sp_pr = _peak_pick_1d(sb_prob[b, :valid_len], threshold=0.30, min_dist=4) * 10.0 + 5.0
                if exact_s is not None and len(exact_s) > 0:
                    sp_gt = exact_s
                else:
                    sp_gt = _peak_pick_1d(sb_gt[b, :valid_len], threshold=0.70, min_dist=3) * 10.0 + 5.0
                if len(sp_gt) > 0:
                    tp, fp, fn, errs = _boundary_f1(sp_pr, sp_gt, tol_ms=20.0)
                    s20_tp += tp; s20_fp += fp; s20_fn += fn
                    s_errs.extend(errs)

    p10_m = compute_event_metrics(p10_tp, p10_fp, p10_fn, [])
    p20_m = compute_event_metrics(p20_tp, p20_fp, p20_fn, p_errs)
    s20_m = compute_event_metrics(s20_tp, s20_fp, s20_fn, s_errs)

    return {
        "val_loss": round(loss_sum / max(1, n_batches), 4),
        "manner_acc_pct": round(100.0 * manner_ok / max(1, manner_tot), 2),
        "phone_bnd_f1_10ms": p10_m["f1"],
        "phone_bnd_f1_20ms": p20_m["f1"],
        "phone_bnd_p20": p20_m["precision"],
        "phone_bnd_r20": p20_m["recall"],
        "phone_r_val_20ms": p20_m["r_val"],
        "phone_os_pct": p20_m["os_pct"],
        "phone_matched_mae_ms": p20_m["mae_ms"],
        "phone_gt_count": int(p20_tp + p20_fn),
        "syl_bnd_f1_20ms": s20_m["f1"],
        "syl_r_val_20ms": s20_m["r_val"],
        "syl_os_pct": s20_m["os_pct"],
        "syl_gt_count": int(s20_tp + s20_fn),
    }


@torch.no_grad()
def evaluate_seg_v3_model(
    model: nn.Module,
    loader: DataLoader,
    device: torch.device,
    exact_gt_bounds: Optional[List[Tuple[np.ndarray, np.ndarray]]] = None,
) -> Dict[str, float]:
    """Evaluate `SegNetV3` (29-dim output with sub-frame offsets `pbnd_dt`/`sbnd_dt`) using exact GT ms."""
    model.eval()
    loss_sum = 0.0
    n_batches = 0
    manner_ok = 0
    manner_tot = 0
    p10_tp = p10_fp = p10_fn = 0
    p20_tp = p20_fp = p20_fn = 0
    s20_tp = s20_fp = s20_fn = 0
    p_errs: list[float] = []
    s_errs: list[float] = []
    chunk_cursor = 0

    for batch in loader:
        feats, p_t, pdt_t, bu_t, s_t, sdt_t, m_t, a_t, msk, f_vm = [b.to(device) for b in batch]
        valid_f = f_vm > 0.5
        msk = torch.where(valid_f.unsqueeze(-1), msk, torch.zeros_like(msk))

        out = model(feats)
        logits = out[0] if isinstance(out, tuple) else out
        # Masked Focal BCE summary loss
        p_bce = F.binary_cross_entropy_with_logits(logits[:, :, 0:2], p_t, reduction="none")
        s_bce = F.binary_cross_entropy_with_logits(logits[:, :, 7], s_t, reduction="none")
        m_p = msk[:, :, 0:1].expand_as(p_t)
        m_s = msk[:, :, 2]
        loss = (p_bce * m_p).sum() / m_p.sum().clamp(min=1.0) + (s_bce * m_s).sum() / m_s.sum().clamp(min=1.0)
        loss_sum += float(loss.item())
        n_batches += 1

        m_pred = logits[:, :, 9:17].argmax(dim=-1)
        m_valid = msk[:, :, 3] > 0.5
        manner_ok += int(((m_pred == m_t) & m_valid).sum().item())
        manner_tot += int(m_valid.sum().item())

        pb_prob = torch.sigmoid(logits[:, :, 0:2]).cpu().numpy()
        pb_dt = (torch.tanh(logits[:, :, 2:4]) * 2.5).cpu().numpy()
        sb_prob = torch.sigmoid(logits[:, :, 7]).cpu().numpy()
        sb_dt = (torch.tanh(logits[:, :, 8]) * 5.0).cpu().numpy()
        pb_gt = p_t.cpu().numpy()
        sb_gt = s_t.cpu().numpy()
        msk_np = msk.cpu().numpy()
        fvm_np = f_vm.cpu().numpy()

        for b in range(pb_prob.shape[0]):
            c_idx = chunk_cursor
            chunk_cursor += 1
            valid_len = min(int((fvm_np[b] > 0.5).sum()), pb_prob.shape[1])
            if valid_len < 6:
                continue
            exact_p = exact_gt_bounds[c_idx][0] if (exact_gt_bounds is not None and c_idx < len(exact_gt_bounds)) else None
            exact_s = exact_gt_bounds[c_idx][1] if (exact_gt_bounds is not None and c_idx < len(exact_gt_bounds)) else None

            if msk_np[b, :valid_len, 0].sum() >= 6:
                pr5 = pb_prob[b, :valid_len].reshape(-1)
                dt5 = pb_dt[b, :valid_len].reshape(-1)
                raw_idx = _peak_pick_1d(pr5, threshold=0.35, min_dist=4)
                pr_pks = np.asarray(
                    [idx * 5.0 + 2.5 + float(dt5[min(len(dt5) - 1, max(0, int(round(idx))))]) for idx in raw_idx],
                    dtype=np.float64,
                )
                gt_pks = exact_p if (exact_p is not None and len(exact_p) > 0) else (_peak_pick_1d(pb_gt[b, :valid_len].reshape(-1), threshold=0.70, min_dist=2) * 5.0 + 2.5)
                if len(gt_pks) > 0:
                    tp, fp, fn, _ = _boundary_f1(pr_pks, gt_pks, tol_ms=10.0)
                    p10_tp += tp; p10_fp += fp; p10_fn += fn
                    tp, fp, fn, errs = _boundary_f1(pr_pks, gt_pks, tol_ms=20.0)
                    p20_tp += tp; p20_fp += fp; p20_fn += fn
                    p_errs.extend(errs)

            if msk_np[b, :valid_len, 2].sum() >= 6:
                pr10 = sb_prob[b, :valid_len]
                dt10 = sb_dt[b, :valid_len]
                raw_idx = _peak_pick_1d(pr10, threshold=0.35, min_dist=6)
                sp_pr = np.asarray(
                    [idx * 10.0 + 5.0 + float(dt10[min(len(dt10) - 1, max(0, int(round(idx))))]) for idx in raw_idx],
                    dtype=np.float64,
                )
                sp_gt = exact_s if (exact_s is not None and len(exact_s) > 0) else (_peak_pick_1d(sb_gt[b, :valid_len], threshold=0.70, min_dist=3) * 10.0 + 5.0)
                if len(sp_gt) > 0:
                    tp, fp, fn, errs = _boundary_f1(sp_pr, sp_gt, tol_ms=20.0)
                    s20_tp += tp; s20_fp += fp; s20_fn += fn
                    s_errs.extend(errs)

    p10_m = compute_event_metrics(p10_tp, p10_fp, p10_fn, [])
    p20_m = compute_event_metrics(p20_tp, p20_fp, p20_fn, p_errs)
    s20_m = compute_event_metrics(s20_tp, s20_fp, s20_fn, s_errs)

    return {
        "val_loss": round(loss_sum / max(1, n_batches), 4),
        "manner_acc_pct": round(100.0 * manner_ok / max(1, manner_tot), 2),
        "phone_bnd_f1_10ms": p10_m["f1"],
        "phone_bnd_f1_20ms": p20_m["f1"],
        "phone_bnd_p20": p20_m["precision"],
        "phone_bnd_r20": p20_m["recall"],
        "phone_r_val_20ms": p20_m["r_val"],
        "phone_os_pct": p20_m["os_pct"],
        "phone_matched_mae_ms": p20_m["mae_ms"],
        "phone_gt_count": int(p20_tp + p20_fn),
        "syl_bnd_f1_20ms": s20_m["f1"],
        "syl_r_val_20ms": s20_m["r_val"],
        "syl_os_pct": s20_m["os_pct"],
        "syl_gt_count": int(s20_tp + s20_fn),
    }


def _calibrate_exported_tgnn_on_val(
    tgnn_bytes: bytes,
    val_ds: TensorDataset,
    exact_gt_bounds: List[Tuple[np.ndarray, np.ndarray]],
    version: int,
    out_tag: str,
) -> Tuple[bytes, Dict[str, Any]]:
    """
    Run True-INT8/FP16 quantized forward pass on validation chunks, fit per-channel `(T_c, Δb_c)`
    calibration, and fold directly into `.tgnn` weights/biases ONLY if event score improves
    (or ties with lower NLL) without regression.
    """
    from edit_tgnn_weights import _forward_model_quantized

    m_q = load_tgnn_unified(tgnn_bytes)
    logits_l: List[np.ndarray] = []
    pbnd_l: List[np.ndarray] = []
    sbnd_l: List[np.ndarray] = []
    msk_p_l: List[np.ndarray] = []
    msk_s_l: List[np.ndarray] = []

    for idx in range(len(val_ds)):
        row = val_ds[idx]
        if version == 2:
            feats_t, p_t, s_t, _m_t, _a_t, msk_t, fvm_t = row
            mp_col, ms_col = 0, 1
        else:
            feats_t, p_t, _pdt, _bu, s_t, _sdt, _m_t, _a_t, msk_t, fvm_t = row
            mp_col, ms_col = 0, 2
        vlen = int((fvm_t > 0.5).sum().item())
        if vlen < 6:
            continue
        x_np = feats_t[:vlen].numpy().astype(np.float32)
        lg = _forward_model_quantized(m_q, x_np)
        logits_l.append(lg)
        pbnd_l.append(p_t[:vlen].numpy().astype(np.float32))
        sbnd_l.append(s_t[:vlen].numpy().astype(np.float32))
        msk_p_l.append(msk_t[:vlen, mp_col].numpy().astype(np.float32))
        msk_s_l.append(msk_t[:vlen, ms_col].numpy().astype(np.float32))

    if not logits_l:
        return tgnn_bytes, {"applied": False, "reason": "no_val_chunks"}

    all_lg = np.concatenate(logits_l, axis=0)
    all_pb = np.concatenate(pbnd_l, axis=0)
    all_sb = np.concatenate(sbnd_l, axis=0)
    all_mp = np.concatenate(msk_p_l, axis=0)
    all_ms = np.concatenate(msk_s_l, axis=0)

    s_ch = 2 if version == 2 else 7
    temps = np.ones((m_q.out_dim,), dtype=np.float32)
    bdeltas = np.zeros((m_q.out_dim,), dtype=np.float32)

    nll_b_tot = 0.0
    nll_a_tot = 0.0
    if np.sum(all_mp > 0.5) >= 10:
        t0, db0, nb0, na0 = fit_binary_affine_calibration(all_lg[:, 0], all_pb[:, 0], all_mp)
        t1, db1, nb1, na1 = fit_binary_affine_calibration(all_lg[:, 1], all_pb[:, 1], all_mp)
        tp = 0.5 * (t0 + t1)
        temps[0] = tp; temps[1] = tp
        bdeltas[0] = db0; bdeltas[1] = db1
        nll_b_tot += 0.5 * (nb0 + nb1)
        nll_a_tot += 0.5 * (na0 + na1)
    if np.sum(all_ms > 0.5) >= 10:
        ts, dbs, nbs, nas = fit_binary_affine_calibration(all_lg[:, s_ch], all_sb, all_ms)
        temps[s_ch] = ts
        bdeltas[s_ch] = dbs
        nll_b_tot += nbs
        nll_a_tot += nas

    def _quant_event_score(t_vec: np.ndarray, b_vec: np.ndarray) -> float:
        p_tp = p_fp = p_fn = 0
        s_tp = s_fp = s_fn = 0
        for ci, lg in enumerate(logits_l):
            lg_c = lg / t_vec[None, :] + b_vec[None, :]
            ep, es = exact_gt_bounds[ci] if ci < len(exact_gt_bounds) else (np.zeros(0), np.zeros(0))
            if len(ep) > 0 and np.sum(msk_p_l[ci] > 0.5) >= 6:
                pr5 = (1.0 / (1.0 + np.exp(-np.clip(lg_c[:, 0:2], -25.0, 25.0)))).reshape(-1)
                pks = _peak_pick_1d(pr5, threshold=0.30, min_dist=3) * 5.0 + 2.5
                tp, fp, fn, _ = _boundary_f1(pks, ep, tol_ms=20.0)
                p_tp += tp; p_fp += fp; p_fn += fn
            if len(es) > 0 and np.sum(msk_s_l[ci] > 0.5) >= 6:
                pr10 = 1.0 / (1.0 + np.exp(-np.clip(lg_c[:, s_ch], -25.0, 25.0)))
                pks = _peak_pick_1d(pr10, threshold=0.30, min_dist=4) * 10.0 + 5.0
                tp, fp, fn, _ = _boundary_f1(pks, es, tol_ms=20.0)
                s_tp += tp; s_fp += fp; s_fn += fn
        return _composite_event_score({
            "phone_bnd_f1_20ms": compute_event_metrics(p_tp, p_fp, p_fn, [])["f1"],
            "phone_gt_count": p_tp + p_fn,
            "syl_bnd_f1_20ms": compute_event_metrics(s_tp, s_fp, s_fn, [])["f1"],
            "syl_gt_count": s_tp + s_fn,
        })

    sc_before = _quant_event_score(np.ones_like(temps), np.zeros_like(bdeltas))
    sc_after = _quant_event_score(temps, bdeltas)
    accepted = (sc_after > sc_before + 1e-4) or (abs(sc_after - sc_before) <= 1e-4 and nll_a_tot < nll_b_tot - 1e-5)
    if accepted:
        cal_m = apply_head_calibration(m_q, temps=temps, bias_deltas=bdeltas)
        cal_bytes = cal_m.to_bytes(model_tag=out_tag)
        load_tgnn_unified(cal_bytes)
        return cal_bytes, {
            "applied": True,
            "quant_event_f1_before": round(sc_before, 2),
            "quant_event_f1_after": round(sc_after, 2),
            "nll_before": round(nll_b_tot, 5),
            "nll_after": round(nll_a_tot, 5),
        }
    return tgnn_bytes, {
        "applied": False,
        "quant_event_f1_before": round(sc_before, 2),
        "quant_event_f1_after": round(sc_after, 2),
    }


def build_arg_parser() -> argparse.ArgumentParser:
    default_base = (
        Path(__file__).resolve().parent.parent.parent
        / "crates"
        / "tg-core"
        / "src"
        / "nn"
        / "weights"
        / "tgrid-seg-2.0.tgnn"
    )
    ap = argparse.ArgumentParser(
        description="Fine-tune TGrid-AcouSeg 3.0 (SegNetV3), 2.0 (SegNetV2), or 1.0 on a custom dialect TextGrid + WAV corpus"
    )
    ap.add_argument("--input", type=str, required=True, help="Directory containing paired .wav and .TextGrid files")
    ap.add_argument("--output", type=str, required=True, help="Output path for fine-tuned .tgnn weight file")
    ap.add_argument(
        "--base-model",
        type=str,
        default=str(default_base),
        help="Path to base .tgnn (v1/v2/v3) or .pt weight file (default: built-in tgrid-seg-2.0.tgnn)",
    )
    ap.add_argument("--tag", type=str, default="", help="ASCII model tag stored in .tgnn header (<=27 chars)")
    ap.add_argument("--phone-tier", type=str, default=None, help="Optional explicit phone/IPA tier name")
    ap.add_argument("--syllable-tier", type=str, default=None, help="Optional explicit syllable/word tier name")
    ap.add_argument("--alphabet", type=str, default="auto", choices=("auto", "ipa", "pinyin", "arpa"), help="Phone tier symbol set")
    ap.add_argument("--epochs", type=int, default=16, help="QAT fine-tuning epochs (recommended 12-20)")
    ap.add_argument("--batch-size", type=int, default=16)
    ap.add_argument("--lr", type=float, default=2.5e-4)
    ap.add_argument("--kd-weight", type=float, default=0.25, help="Knowledge distillation anchor weight lambda_kd")
    ap.add_argument("--l2-sp-weight", type=float, default=0.5, help="Decoupled L2-SP anchor toward pretrained w_init")
    ap.add_argument("--head-only", action="store_true", help="Freeze full trunk and fine-tune only decoupled heads")
    ap.add_argument("--unfreeze-gru2", action="store_true", help="Also unfreeze top BiGRU (gru2 + gru_proj) on SegNetV3")
    ap.add_argument("--pos-weight-phone", type=float, default=2.0, help="Positive boundary weight multiplier for SegNetV3 phone focal BCE")
    ap.add_argument("--pos-weight-syl", type=float, default=2.0, help="Positive boundary weight multiplier for SegNetV3 syllable focal BCE")
    ap.add_argument("--no-cle", action="store_true", help="Skip CLE re-scaling on SegNetV3 export (preserves exact base basis for TIES/Soup merging)")
    ap.add_argument("--save-fisher", type=str, default="", help="Optional .npz path to save empirical diagonal Fisher matrix keyed as L{idx:02d}.{tensor}")
    ap.add_argument("--no-calibrate", action="store_true", help="Skip True-INT8/FP16 post-export head calibration")
    ap.add_argument("--aug-copies", type=int, default=2, help="Fieldwork augmentation copies per training utterance")
    ap.add_argument("--val-ratio", type=float, default=0.15, help="Held-out validation ratio (default 0.15)")
    ap.add_argument("--seed", type=int, default=2026)
    return ap


def run_finetune_dialect(args: argparse.Namespace) -> Dict[str, Any]:
    t0 = time.time()
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    base_path = Path(args.base_model)
    if not base_path.exists():
        raise FileNotFoundError(f"Base model not found: {base_path}")

    pairs = discover_pairs(Path(args.input))
    if not pairs:
        raise RuntimeError(f"No paired (.wav + .TextGrid) files found in {args.input}.")

    items = load_corpus_items(pairs, args.phone_tier, args.syllable_tier, args.alphabet)
    if not items:
        raise RuntimeError(f"No valid annotated utterances parsed from {args.input}.")

    n_phone = sum(1 for it in items if it["has_phone_tier"])
    n_syl = sum(1 for it in items if it["syllables"])
    total_min = sum(len(it["audio"]) for it in items) / 16000.0 / 60.0
    print(
        f"[finetune] Loaded {len(items)} utterances ({total_min:.2f} min) | "
        f"phone_tier={n_phone}, syl_tier={n_syl} | device={device}",
        flush=True,
    )

    # Few-shot safe split: 1 item -> self-eval with warning; 2..4 items -> hold out 1 val; >=5 -> val_ratio
    rng = np.random.default_rng(args.seed)
    perm = rng.permutation(len(items))
    if len(items) == 1:
        print(
            "[warn] Only 1 valid utterance provided; using training utterance for self-validation.",
            flush=True,
        )
        train_items = list(items)
        val_items = list(items)
    elif len(items) <= 4:
        print(
            f"[warn] Few-shot corpus ({len(items)} utterances); holding out 1 utterance for validation.",
            flush=True,
        )
        val_items = [items[int(perm[0])]]
        train_items = [items[int(i)] for i in perm[1:]]
    else:
        n_val = min(len(items) - 1, max(1, int(round(len(items) * args.val_ratio))))
        val_items = [items[int(i)] for i in perm[:n_val]]
        train_items = [items[int(i)] for i in perm[n_val:]]
    print(f"[finetune] Split: train={len(train_items)} utts, val={len(val_items)} utts", flush=True)

    model, hdr, is_v2 = load_base_segmentation_model(base_path, dropout=0.05)
    model_ver = int(hdr.get("version", 2 if is_v2 else 1))
    default_tag = "seg-3.0-custom" if model_ver == 3 else ("seg-2.0-custom" if model_ver == 2 else "acouseg-1.0-custom")
    out_tag = args.tag.strip() if args.tag.strip() else default_tag

    teacher = copy.deepcopy(model).to(device).eval()
    for p in teacher.parameters():
        p.requires_grad = False

    head_only = bool(getattr(args, "head_only", False))
    unfreeze_gru2 = bool(getattr(args, "unfreeze_gru2", False))
    l2_sp_weight = float(getattr(args, "l2_sp_weight", 0.5))
    no_calibrate = bool(getattr(args, "no_calibrate", False))
    no_cle = bool(getattr(args, "no_cle", False))
    pos_w_phone = float(getattr(args, "pos_weight_phone", 2.0))
    pos_w_syl = float(getattr(args, "pos_weight_syl", 2.0))
    save_fisher_path = str(getattr(args, "save_fisher", "")).strip()

    trainable, total = freeze_shallow_backbone(model, head_only=head_only, unfreeze_gru2=unfreeze_gru2)
    if hasattr(model, "enable_qat"):
        model.enable_qat(True)  # type: ignore[operator]
    model.to(device)
    init_params = {name: p.detach().clone() for name, p in model.named_parameters() if p.requires_grad}

    print(
        f"[finetune] Base: {hdr['model_tag']} (v{model_ver} arch={hdr['arch_id']}, "
        f"h={hdr['hidden_dim']}, {hdr['file_bytes']} B) | "
        f"Trainable: {trainable:,} / {total:,} params ({100.0 * trainable / max(1, total):.1f}%) | L2-SP={l2_sp_weight}",
        flush=True,
    )

    # Zero standard weight decay: L2-SP anchor pulls toward pretrained `w_init`, NOT zero!
    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=args.lr,
        weight_decay=0.0,
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.epochs), eta_min=2e-5)
    calib_info: Dict[str, Any] = {"applied": False}

    if model_ver == 3:
        from export_seg_v3_tgnn import pack_seg_v3_tgnn_bytes  # type: ignore

        val_ds = pack_items_to_tensors_v3(val_items, aug_copies=0, is_train=False, seed=args.seed + 1)
        val_gt_bounds = _collect_val_chunk_gt_bounds(val_items)
        val_loader = DataLoader(val_ds, batch_size=min(args.batch_size, len(val_ds)), shuffle=False)

        before_metrics = evaluate_seg_v3_model(model, val_loader, device, exact_gt_bounds=val_gt_bounds)
        print(f"[before ] {before_metrics}", flush=True)

        best_score = _composite_event_score(before_metrics)
        best_loss = float(before_metrics["val_loss"])
        best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        train_ds_base = pack_items_to_tensors_v3(train_items, aug_copies=args.aug_copies, is_train=True, seed=args.seed)
        train_loader = DataLoader(train_ds_base, batch_size=min(args.batch_size, len(train_ds_base)), shuffle=True)

        use_bf16 = device.type == "cuda" and torch.cuda.is_bf16_supported()
        for ep in range(1, args.epochs + 1):
            model.train()
            set_frozen_norms_eval(model)
            tr_loss = 0.0
            nb = 0
            cur_lr = float(optimizer.param_groups[0]["lr"])
            for batch in train_loader:
                feats, p_t, pdt_t, bu_t, s_t, sdt_t, m_t, a_t, msk, f_vm = [b.to(device) for b in batch]
                valid_f = f_vm > 0.5
                msk_sup = torch.where(valid_f.unsqueeze(-1), msk, torch.zeros_like(msk))

                optimizer.zero_grad(set_to_none=True)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_bf16):
                    out = model(feats)
                    s_logits = (out[0] if isinstance(out, tuple) else out).float()

                # Supervised boundary + offset Huber loss (FP32)
                p_prob = torch.sigmoid(s_logits[:, :, 0:2])
                m_p = msk_sup[:, :, 0:1].expand_as(p_t)
                l_p = (((p_t - p_prob).abs() ** 1.5) * (1.0 + pos_w_phone * p_t) * F.binary_cross_entropy_with_logits(s_logits[:, :, 0:2], p_t, reduction="none") * m_p).sum() / m_p.sum().clamp(min=1.0)
                s_prob = torch.sigmoid(s_logits[:, :, 7])
                m_s = msk_sup[:, :, 2]
                l_s = (((s_t - s_prob).abs() ** 1.5) * (1.0 + pos_w_syl * s_t) * F.binary_cross_entropy_with_logits(s_logits[:, :, 7], s_t, reduction="none") * m_s).sum() / m_s.sum().clamp(min=1.0)
                p_pos_m = (p_t >= 0.65).float() * m_p
                l_pdt = (F.smooth_l1_loss(torch.tanh(s_logits[:, :, 2:4]), pdt_t, reduction="none") * p_pos_m).sum() / p_pos_m.sum().clamp(min=1.0)
                s_pos_m = (s_t >= 0.65).float() * m_s
                l_sdt = (F.smooth_l1_loss(torch.tanh(s_logits[:, :, 8]), sdt_t, reduction="none") * s_pos_m).sum() / s_pos_m.sum().clamp(min=1.0)
                sup_loss = 2.5 * l_p + 2.0 * l_s + 0.5 * l_pdt + 0.5 * l_sdt

                if args.kd_weight > 0.0:
                    with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_bf16):
                        t_out = teacher(feats)
                        t_logits = (t_out[0] if isinstance(t_out, tuple) else t_out).float()
                    kd = kd_anchor_loss_v3(s_logits, t_logits, msk_sup, frame_valid_mask=f_vm, pbnd_tgt=p_t, sbnd_tgt=s_t)
                    loss = sup_loss + args.kd_weight * kd
                else:
                    loss = sup_loss

                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.5)
                optimizer.step()
                _apply_l2_sp_anchor(model, init_params, cur_lr, l2_sp_weight)
                tr_loss += float(loss.item())
                nb += 1
            scheduler.step()

            if ep == 1 or ep % 2 == 0 or ep == args.epochs:
                val_m = evaluate_seg_v3_model(model, val_loader, device, exact_gt_bounds=val_gt_bounds)
                val_sc = _composite_event_score(val_m)
                print(
                    f"[ep {ep:02d}/{args.epochs}] train_loss={tr_loss / max(1, nb):.4f} "
                    f"val_loss={val_m['val_loss']:.4f} phone_F1@20ms={val_m['phone_bnd_f1_20ms']}% "
                    f"syl_F1@20ms={val_m['syl_bnd_f1_20ms']}% R={val_m['phone_r_val_20ms']}% MAE={val_m['phone_matched_mae_ms']}ms",
                    flush=True,
                )
                is_better = (val_sc > best_score + 1e-4) or (abs(val_sc - best_score) <= 1e-4 and val_m["val_loss"] < best_loss)
                if is_better:
                    best_score = val_sc
                    best_loss = float(val_m["val_loss"])
                    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        model.load_state_dict(best_state)
        after_metrics = evaluate_seg_v3_model(model, val_loader, device, exact_gt_bounds=val_gt_bounds)
        print(f"[after  ] {after_metrics}", flush=True)

        if save_fisher_path:
            # Empirical diagonal Fisher E[(dL/dtheta)^2] mapped to canonical tgnn layer keys L{idx:02d}.{key}
            model.eval()
            for p in model.parameters():
                p.grad = None
            fisher_acc: Dict[int, torch.Tensor] = {}
            n_f_batches = 0
            for batch in train_loader:
                feats, p_t, pdt_t, bu_t, s_t, sdt_t, m_t, a_t, msk, f_vm = [b.to(device) for b in batch]
                valid_f = f_vm > 0.5
                msk_sup = torch.where(valid_f.unsqueeze(-1), msk, torch.zeros_like(msk))
                model.zero_grad(set_to_none=True)
                out = model(feats)
                s_logits = (out[0] if isinstance(out, tuple) else out).float()
                m_p = msk_sup[:, :, 0:1].expand_as(p_t)
                m_s = msk_sup[:, :, 2]
                l_f = (
                    (F.binary_cross_entropy_with_logits(s_logits[:, :, 0:2], p_t, reduction="none") * m_p).sum() / m_p.sum().clamp(min=1.0)
                    + (F.binary_cross_entropy_with_logits(s_logits[:, :, 7], s_t, reduction="none") * m_s).sum() / m_s.sum().clamp(min=1.0)
                )
                l_f.backward()
                for p in model.parameters():
                    if p.requires_grad and p.grad is not None:
                        g2 = (p.grad.detach().float() ** 2).cpu()
                        pid = id(p)
                        fisher_acc[pid] = fisher_acc[pid] + g2 if pid in fisher_acc else g2
                n_f_batches += 1
            model.zero_grad(set_to_none=True)
            specs_f = model.export_layer_specs()
            fisher_npz: Dict[str, np.ndarray] = {}
            denom = float(max(1, n_f_batches))
            from model.seg_net_v3 import (
                V3_OP_BIGRU, V3_OP_CONCAT_SKIP_PW, V3_OP_CONV_1D, V3_OP_DW_1D,
                V3_OP_LOCAL_SE, V3_OP_PW_1D, V3_OP_RMSNORM, V3_OP_SUBPIX_UP2,
            )
            for li, sp in enumerate(specs_f):
                mod = sp.module
                if sp.op_kind in (V3_OP_PW_1D, V3_OP_CONCAT_SKIP_PW, V3_OP_SUBPIX_UP2):
                    if id(mod.conv.weight) in fisher_acc:
                        fisher_npz[f"L{li:02d}.W"] = (fisher_acc[id(mod.conv.weight)][:, :, 0] / denom).numpy()
                    if mod.conv.bias is not None and id(mod.conv.bias) in fisher_acc:
                        fisher_npz[f"L{li:02d}.b"] = (fisher_acc[id(mod.conv.bias)] / denom).numpy()
                elif sp.op_kind == V3_OP_DW_1D:
                    if id(mod.conv.weight) in fisher_acc:
                        fisher_npz[f"L{li:02d}.W"] = (fisher_acc[id(mod.conv.weight)][:, 0, :] / denom).numpy()
                    if mod.conv.bias is not None and id(mod.conv.bias) in fisher_acc:
                        fisher_npz[f"L{li:02d}.b"] = (fisher_acc[id(mod.conv.bias)] / denom).numpy()
                elif sp.op_kind == V3_OP_CONV_1D:
                    if id(mod.conv.weight) in fisher_acc:
                        g_ock = (fisher_acc[id(mod.conv.weight)] / denom).numpy()
                        fisher_npz[f"L{li:02d}.W"] = np.ascontiguousarray(np.transpose(g_ock, (0, 2, 1))).reshape(sp.out_c, sp.kernel * sp.in_c)
                    if mod.conv.bias is not None and id(mod.conv.bias) in fisher_acc:
                        fisher_npz[f"L{li:02d}.b"] = (fisher_acc[id(mod.conv.bias)] / denom).numpy()
                elif sp.op_kind == V3_OP_LOCAL_SE:
                    if id(mod.fc1.weight) in fisher_acc:
                        fisher_npz[f"L{li:02d}.W1"] = (fisher_acc[id(mod.fc1.weight)][:, :, 0] / denom).numpy()
                    if id(mod.fc1.bias) in fisher_acc:
                        fisher_npz[f"L{li:02d}.b1"] = (fisher_acc[id(mod.fc1.bias)] / denom).numpy()
                    if id(mod.fc2.weight) in fisher_acc:
                        fisher_npz[f"L{li:02d}.W2"] = (fisher_acc[id(mod.fc2.weight)][:, :, 0] / denom).numpy()
                    if id(mod.fc2.bias) in fisher_acc:
                        fisher_npz[f"L{li:02d}.b2"] = (fisher_acc[id(mod.fc2.bias)] / denom).numpy()
                elif sp.op_kind == V3_OP_BIGRU:
                    g = mod.gru
                    for k_n, p_t_g in (
                        ("W_ih_f", g.weight_ih_l0), ("W_hh_f", g.weight_hh_l0),
                        ("W_ih_b", g.weight_ih_l0_reverse), ("W_hh_b", g.weight_hh_l0_reverse),
                        ("b_ih_f", g.bias_ih_l0), ("b_hh_f", g.bias_hh_l0),
                        ("b_ih_b", g.bias_ih_l0_reverse), ("b_hh_b", g.bias_hh_l0_reverse),
                    ):
                        if id(p_t_g) in fisher_acc:
                            fisher_npz[f"L{li:02d}.{k_n}"] = (fisher_acc[id(p_t_g)] / denom).numpy()
                elif sp.op_kind == V3_OP_RMSNORM:
                    if id(mod.weight) in fisher_acc:
                        fisher_npz[f"L{li:02d}.gamma"] = (fisher_acc[id(mod.weight)] / denom).numpy()
            fp_out = Path(save_fisher_path)
            fp_out.parent.mkdir(parents=True, exist_ok=True)
            np.savez_compressed(str(fp_out), **fisher_npz)
            print(f"[fisher ] Saved {len(fisher_npz)} diagonal Fisher tensors -> {fp_out}", flush=True)

        model.cpu().eval()
        if hasattr(model, "enable_qat"):
            model.enable_qat(False)  # type: ignore[operator]
        tgnn_bytes = pack_seg_v3_tgnn_bytes(model, model_tag=out_tag, apply_cle=not no_cle)
        if not no_calibrate:
            tgnn_bytes, calib_info = _calibrate_exported_tgnn_on_val(tgnn_bytes, val_ds, val_gt_bounds, version=3, out_tag=out_tag)
            print(f"[calib  ] {calib_info}", flush=True)

    elif model_ver == 2:
        assert isinstance(model, SegNetV2)
        train_ds = pack_items_to_tensors_v2(train_items, aug_copies=args.aug_copies, is_train=True, seed=args.seed)
        val_ds = pack_items_to_tensors_v2(val_items, aug_copies=0, is_train=False, seed=args.seed + 1)
        val_gt_bounds = _collect_val_chunk_gt_bounds(val_items)
        train_loader = DataLoader(train_ds, batch_size=min(args.batch_size, len(train_ds)), shuffle=True)
        val_loader = DataLoader(val_ds, batch_size=min(args.batch_size, len(val_ds)), shuffle=False)

        criterion_v2 = SegV2Loss().to(device)
        before_metrics = evaluate_seg_v2_model(model, val_loader, criterion_v2, device, exact_gt_bounds=val_gt_bounds)
        print(f"[before ] {before_metrics}", flush=True)

        best_score = _composite_event_score(before_metrics)
        best_loss = float(before_metrics["val_loss"])
        best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        for ep in range(1, args.epochs + 1):
            model.train()
            set_frozen_norms_eval(model)
            tr_loss = 0.0
            nb = 0
            cur_lr = float(optimizer.param_groups[0]["lr"])
            for batch in train_loader:
                feats, p_t, s_t, m_t, a_t, msk, f_vm = [b.to(device) for b in batch]
                valid_f = f_vm > 0.5
                msk_sup = torch.where(valid_f.unsqueeze(-1), msk, torch.zeros_like(msk))

                optimizer.zero_grad(set_to_none=True)
                s_logits, s_trunk = model(feats, return_trunk=True)
                sup_loss, _ = criterion_v2(s_logits, s_trunk, p_t, s_t, m_t, a_t, msk_sup)
                if args.kd_weight > 0.0:
                    with torch.no_grad():
                        t_logits = teacher(feats)
                    kd = kd_anchor_loss_v2(
                        s_logits,
                        t_logits,
                        msk_sup,
                        frame_valid_mask=f_vm,
                        pbnd_tgt=p_t,
                        sbnd_tgt=s_t,
                    )
                    loss = sup_loss + args.kd_weight * kd
                else:
                    loss = sup_loss
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.5)
                optimizer.step()
                _apply_l2_sp_anchor(model, init_params, cur_lr, l2_sp_weight)
                tr_loss += float(loss.item())
                nb += 1
            scheduler.step()

            if ep == 1 or ep % 2 == 0 or ep == args.epochs:
                val_m = evaluate_seg_v2_model(model, val_loader, criterion_v2, device, exact_gt_bounds=val_gt_bounds)
                val_sc = _composite_event_score(val_m)
                print(
                    f"[ep {ep:02d}/{args.epochs}] train_loss={tr_loss / max(1, nb):.4f} "
                    f"val_loss={val_m['val_loss']:.4f} phone_F1@20ms={val_m['phone_bnd_f1_20ms']}% "
                    f"syl_F1@20ms={val_m['syl_bnd_f1_20ms']}% MAE={val_m['phone_matched_mae_ms']}ms",
                    flush=True,
                )
                # Metric-aligned event-F1 checkpoint gating (tie-broken by val_loss)
                is_better = (val_sc > best_score + 1e-4) or (
                    abs(val_sc - best_score) <= 1e-4 and val_m["val_loss"] <= best_loss
                )
                if is_better:
                    best_score = val_sc
                    best_loss = float(val_m["val_loss"])
                    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        model.load_state_dict(best_state)
        after_metrics = evaluate_seg_v2_model(model, val_loader, criterion_v2, device, exact_gt_bounds=val_gt_bounds)
        print(f"[after  ] {after_metrics}", flush=True)

        model.cpu().eval()
        model.enable_qat(False)
        tgnn_bytes = pack_seg_v2_tgnn_bytes(model, model_tag=out_tag)
        if not no_calibrate:
            tgnn_bytes, calib_info = _calibrate_exported_tgnn_on_val(tgnn_bytes, val_ds, val_gt_bounds, version=2, out_tag=out_tag)
            print(f"[calib  ] {calib_info}", flush=True)
    else:
        assert isinstance(model, MicroSegNet)
        train_ds = pack_items_to_tensors(train_items, aug_copies=args.aug_copies, is_train=True, seed=args.seed)
        val_ds = pack_items_to_tensors(val_items, aug_copies=0, is_train=False, seed=args.seed + 1)
        train_loader = DataLoader(train_ds, batch_size=min(args.batch_size, len(train_ds)), shuffle=True)
        val_loader = DataLoader(val_ds, batch_size=min(args.batch_size, len(val_ds)), shuffle=False)

        criterion_v1 = MicroSegLoss().to(device)
        before_metrics = evaluate_model(model, val_loader, criterion_v1, device)
        print(f"[before ] {before_metrics}", flush=True)

        best_score = _composite_event_score(before_metrics)
        best_loss = float(before_metrics["val_loss"])
        best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        for ep in range(1, args.epochs + 1):
            model.train()
            set_frozen_norms_eval(model)
            tr_loss = 0.0
            nb = 0
            cur_lr = float(optimizer.param_groups[0]["lr"])
            for batch in train_loader:
                feats, m_t, m_m, p_t, p_m, s_t, s_m, v_t, v_m, f_vm = [b.to(device) for b in batch]
                valid_f = f_vm > 0.5
                m_m_s = torch.where(valid_f, m_m, torch.zeros_like(m_m))
                p_m_s = torch.where(valid_f.unsqueeze(-1), p_m, torch.zeros_like(p_m))
                s_m_s = torch.where(valid_f, s_m, torch.zeros_like(s_m))
                v_m_s = torch.where(valid_f, v_m, torch.zeros_like(v_m))

                optimizer.zero_grad(set_to_none=True)
                s_logits = model(feats)
                sup_loss, _ = criterion_v1(s_logits, m_t, m_m_s, p_t, p_m_s, s_t, s_m_s, v_t, v_m_s)
                if args.kd_weight > 0.0:
                    with torch.no_grad():
                        t_logits = teacher(feats)
                    kd = kd_anchor_loss(s_logits, t_logits, m_m_s, p_m_s, s_m_s, v_m_s, frame_valid_mask=f_vm)
                    loss = sup_loss + args.kd_weight * kd
                else:
                    loss = sup_loss
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.5)
                optimizer.step()
                _apply_l2_sp_anchor(model, init_params, cur_lr, l2_sp_weight)
                tr_loss += float(loss.item())
                nb += 1
            scheduler.step()

            if ep == 1 or ep % 2 == 0 or ep == args.epochs:
                val_m = evaluate_model(model, val_loader, criterion_v1, device)
                val_sc = _composite_event_score(val_m)
                print(
                    f"[ep {ep:02d}/{args.epochs}] train_loss={tr_loss / max(1, nb):.4f} "
                    f"val_loss={val_m['val_loss']:.4f} phone_F1@20ms={val_m['phone_bnd_f1_20ms']}% "
                    f"syl_F1@20ms={val_m['syl_bnd_f1_20ms']}% MAE={val_m['phone_matched_mae_ms']}ms",
                    flush=True,
                )
                is_better = (val_sc > best_score + 1e-4) or (
                    abs(val_sc - best_score) <= 1e-4 and val_m["val_loss"] <= best_loss
                )
                if is_better:
                    best_score = val_sc
                    best_loss = float(val_m["val_loss"])
                    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        model.load_state_dict(best_state)
        after_metrics = evaluate_model(model, val_loader, criterion_v1, device)
        print(f"[after  ] {after_metrics}", flush=True)

        model.cpu().eval()
        model.enable_qat(False)
        tgnn_bytes = pack_tgnn_bytes(model, model_tag=out_tag)

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(tgnn_bytes)
    print(
        f"[export ] Wrote {out_path} ({len(tgnn_bytes):,} bytes, tag={out_tag!r}) in {time.time() - t0:.1f}s",
        flush=True,
    )
    return {
        "is_v2": is_v2,
        "version": model_ver,
        "output_path": str(out_path),
        "tgnn_bytes": len(tgnn_bytes),
        "model_tag": out_tag,
        "before_metrics": before_metrics,
        "after_metrics": after_metrics,
        "calibration": calib_info,
    }


def main() -> None:
    args = build_arg_parser().parse_args()
    run_finetune_dialect(args)


if __name__ == "__main__":
    main()
