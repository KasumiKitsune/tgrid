#!/usr/bin/env bash
# End-to-end resumable cloud training, multi-teacher sharding & parity pipeline
# for TGrid-Seg 3.0 (`SegNetV3-BiGRU-Pro`, .tgnn v3 arch_id=4, <= 4.9 MB)
# designed for Google Colab (T4 / L4 / A100) and Linux GPU hosts.
#
# Key guarantees:
#   - Isolated uv venv (/content/venv) + MPLBACKEND=Agg + anti-429 HF defaults (HF_TRANSFER=0)
#   - Silent ~/.config/hf_token.env loading (zero token echo) + persistent HF cache under WORK_ROOT
#   - --preset fast|full support across blind-eval, SSL teacher, sharding, and training
#   - Atomic per-shard (.done) and per-epoch (last.pt / best.pt) persistence to Drive/Tailscale
#   - Automatic GPU VRAM batch-size / grad-accum selection & BF16 AMP
#   - Full resumability across Colab disconnects or 12-hour runtime limits
set -euo pipefail

export MPLBACKEND=Agg
export HF_HUB_DISABLE_PROGRESS_BARS=1
export TOKENIZERS_PARALLELISM=false
export PYTHONUNBUFFERED=1
export OMP_NUM_THREADS=1
export OPENBLAS_NUM_THREADS=1
export MKL_NUM_THREADS=1
export PYTORCH_CUDA_ALLOC_CONF="${PYTORCH_CUDA_ALLOC_CONF:-expandable_segments:True}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

if [ -d "/content" ]; then
  DEFAULT_ROOT="/content/seg3_work"
  DEFAULT_VENV="/content/venv"
else
  DEFAULT_ROOT="$SCRIPT_DIR/work_v3"
  DEFAULT_VENV="$SCRIPT_DIR/.venv-v3"
fi

STAGE="${STAGE:-all}"
PRESET="${PRESET:-full}"
FAST_TRANSFER="${FAST_TRANSFER:-0}"
HF_TOKEN_FILE="${HF_TOKEN_FILE:-$HOME/.config/hf_token.env}"
WORK_ROOT="${WORK_ROOT:-$DEFAULT_ROOT}"
VENV_DIR="${VENV_DIR:-$DEFAULT_VENV}"
DATA_DIR="${DATA_DIR:-}"
TEACHER_DIR="${TEACHER_DIR:-}"
BLIND_DIR="${BLIND_DIR:-}"
OUT_DIR="${OUT_DIR:-}"
DRIVE_SYNC_DIR="${DRIVE_SYNC_DIR:-}"
TAILSCALE_SYNC="${TAILSCALE_SYNC:-}"
SYNC_INTERVAL_SEC="${SYNC_INTERVAL_SEC:-120}"
SMOKE_SYNTHETIC="${SMOKE_SYNTHETIC:-0}"
RESUME_TRAIN="${RESUME_TRAIN:-1}"

EPOCHS="${EPOCHS:-}"
QAT_EPOCHS="${QAT_EPOCHS:-10}"
STAGE_B_EPOCHS="${STAGE_B_EPOCHS:-4}"
STAGE_C_EPOCHS="${STAGE_C_EPOCHS:-4}"
BATCH_SIZE="${BATCH_SIZE:-0}"
GRAD_ACCUM="${GRAD_ACCUM:-0}"
SAMPLES_PER_EPOCH="${SAMPLES_PER_EPOCH:-}"
WIN_FRAMES="${WIN_FRAMES:-400}"
EXTRA_PREP_ARGS="${EXTRA_PREP_ARGS:-}"
EXTRA_TRAIN_ARGS="${EXTRA_TRAIN_ARGS:-}"
SEG_MAX_BYTES=4900000

usage() {
  cat <<'EOF'
Usage: bash run_colab_seg_v3.sh [OPTIONS]
  --stage <all|env|build-blind|train-teacher|extract-shards|train|export|verify>
  --preset <fast|full>      Corpus/teacher/train preset (default: full; fast -> 1 teacher, 40 ep, 20k wins/ep)
  --fast-transfer           Opt-in HF_HUB_ENABLE_HF_TRANSFER=1 (default: 0 to avoid Colab shared-IP 429 bursts)
  --hf-token-file <path>    Silent HF token file to source (default: ~/.config/hf_token.env)
  --work-root <dir>         Working root on fast local disk (default: /content/seg3_work)
  --venv-dir <dir>          Isolated Python venv (default: /content/venv)
  --data-dir <dir>          Sharded memmap directory (default: <work-root>/shards)
  --teacher-dir <dir>       SSL teacher checkpoint dir (default: <work-root>/teacher)
  --blind-dir <dir>         Human-gold blind eval dir (default: <work-root>/blind_eval_v3)
  --out-dir <dir>           Student checkpoints & .tgnn output (default: <work-root>/artifacts)
  --drive-sync-dir <dir>    Persistent Google Drive mirror dir for atomic shard/ckpt sync
  --tailscale-sync <target> Optional rsync over Tailscale target (e.g. user@100.73.80.11:/path)
  --sync-interval <sec>     Periodic background sync interval in seconds (default: 120)
  --epochs <N>              Stage 1 BF16 pretraining epochs (default: 40 for fast, 60 for full)
  --qat-epochs <N>          Stage 2A QAT epochs (default: 10)
  --stage-b-epochs <N>      Stage 2B locked-INT8 scale/bias epochs (default: 4)
  --stage-c-epochs <N>      Stage 2C head calibration epochs (default: 4)
  --batch-size <N>          Micro-batch size (0 = auto by GPU VRAM)
  --grad-accum <N>          Gradient accumulation steps (0 = auto by GPU VRAM)
  --samples-per-epoch <N>   Windows per epoch (default: 20000 for fast, 32000 for full)
  --win-frames <N>          Window frames @ 100 Hz (default: 400)
  --smoke-synthetic         Zero-download synthetic smoke test through full v3 pipeline
  --no-resume               Disable automatic resume from existing last.pt
  -h, --help                Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --stage) STAGE="$2"; shift 2 ;;
    --preset) PRESET="$2"; shift 2 ;;
    --fast-transfer) FAST_TRANSFER=1; shift ;;
    --hf-token-file) HF_TOKEN_FILE="$2"; shift 2 ;;
    --work-root) WORK_ROOT="$2"; shift 2 ;;
    --venv-dir) VENV_DIR="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --teacher-dir) TEACHER_DIR="$2"; shift 2 ;;
    --blind-dir) BLIND_DIR="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --drive-sync-dir) DRIVE_SYNC_DIR="$2"; shift 2 ;;
    --tailscale-sync) TAILSCALE_SYNC="$2"; shift 2 ;;
    --sync-interval) SYNC_INTERVAL_SEC="$2"; shift 2 ;;
    --epochs) EPOCHS="$2"; shift 2 ;;
    --qat-epochs) QAT_EPOCHS="$2"; shift 2 ;;
    --stage-b-epochs) STAGE_B_EPOCHS="$2"; shift 2 ;;
    --stage-c-epochs) STAGE_C_EPOCHS="$2"; shift 2 ;;
    --batch-size) BATCH_SIZE="$2"; shift 2 ;;
    --grad-accum) GRAD_ACCUM="$2"; shift 2 ;;
    --samples-per-epoch) SAMPLES_PER_EPOCH="$2"; shift 2 ;;
    --win-frames) WIN_FRAMES="$2"; shift 2 ;;
    --smoke-synthetic) SMOKE_SYNTHETIC=1; shift ;;
    --no-resume) RESUME_TRAIN=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[error] Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

case "$PRESET" in
  fast)
    EPOCHS="${EPOCHS:-40}"
    SAMPLES_PER_EPOCH="${SAMPLES_PER_EPOCH:-20000}"
    ;;
  full)
    EPOCHS="${EPOCHS:-60}"
    SAMPLES_PER_EPOCH="${SAMPLES_PER_EPOCH:-32000}"
    ;;
  *)
    echo "[error] Invalid --preset: $PRESET (expected fast or full)" >&2
    exit 2
    ;;
esac

# Anti-429 HF defaults & persistent session cache under WORK_ROOT
export HF_HUB_ENABLE_HF_TRANSFER="${HF_HUB_ENABLE_HF_TRANSFER:-$FAST_TRANSFER}"
if [ "$FAST_TRANSFER" -eq 1 ]; then
  export HF_HUB_ENABLE_HF_TRANSFER=1
fi
export HF_HUB_DOWNLOAD_TIMEOUT="${HF_HUB_DOWNLOAD_TIMEOUT:-120}"
export HF_HUB_ETAG_TIMEOUT="${HF_HUB_ETAG_TIMEOUT:-60}"
export HF_HOME="${HF_HOME:-$WORK_ROOT/hf_cache}"
export HF_DATASETS_CACHE="${HF_DATASETS_CACHE:-$WORK_ROOT/hf_cache/datasets}"
export TRANSFORMERS_CACHE="${TRANSFORMERS_CACHE:-$WORK_ROOT/hf_cache/transformers}"

DATA_DIR="${DATA_DIR:-$WORK_ROOT/shards}"
TEACHER_DIR="${TEACHER_DIR:-$WORK_ROOT/teacher}"
BLIND_DIR="${BLIND_DIR:-$WORK_ROOT/blind_eval_v3}"
OUT_DIR="${OUT_DIR:-$WORK_ROOT/artifacts}"
BIN_DIR="$WORK_ROOT/bin"
mkdir -p "$WORK_ROOT" "$DATA_DIR" "$TEACHER_DIR" "$BLIND_DIR" "$OUT_DIR" "$BIN_DIR" "$HF_HOME" "$HF_DATASETS_CACHE" "$TRANSFORMERS_CACHE"

log() {
  printf '[%s][seg-v3] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

load_hf_token_silent() {
  local had_xtrace=0
  case "$-" in
    *x*) had_xtrace=1; set +x ;;
  esac
  if [ -n "$HF_TOKEN_FILE" ] && [ -f "$HF_TOKEN_FILE" ]; then
    if grep -Eq '^[[:space:]]*(export[[:space:]]+)?(HF_TOKEN|HUGGING_FACE_HUB_TOKEN)=' "$HF_TOKEN_FILE"; then
      # shellcheck disable=SC1090
      source "$HF_TOKEN_FILE" >/dev/null 2>&1 || true
    else
      local raw_tok
      raw_tok="$(grep -Ev '^[[:space:]]*(#|$)' "$HF_TOKEN_FILE" | head -n 1 | tr -d '\r\n' || true)"
      if [ -n "$raw_tok" ]; then
        export HF_TOKEN="$raw_tok"
      fi
    fi
  fi
  if [ -n "${HF_TOKEN:-}" ] && [ -z "${HUGGING_FACE_HUB_TOKEN:-}" ]; then
    export HUGGING_FACE_HUB_TOKEN="$HF_TOKEN"
  elif [ -n "${HUGGING_FACE_HUB_TOKEN:-}" ] && [ -z "${HF_TOKEN:-}" ]; then
    export HF_TOKEN="$HUGGING_FACE_HUB_TOKEN"
  fi
  if [ -n "${HF_TOKEN:-}" ]; then
    local tok_len="${#HF_TOKEN}"
    local preview="****"
    if [ "$tok_len" -ge 6 ]; then
      preview="${HF_TOKEN:0:3}***${HF_TOKEN: -2}"
    fi
    log "hf_token_loaded=true (len=${tok_len}, preview=${preview})"
  else
    log "hf_token_loaded=false (unauthenticated HF pulls may hit shared-IP 429 limits)"
  fi
  if [ "$had_xtrace" -eq 1 ]; then
    set -x
  fi
}

atomic_copy_file() {
  local src="$1"
  local dst="$2"
  [ -f "$src" ] || return 0
  mkdir -p "$(dirname "$dst")" || return 0
  local tmp="${dst}.tmp.$$.${RANDOM}"
  if cp -f "$src" "$tmp" 2>/dev/null; then
    mv -f "$tmp" "$dst" 2>/dev/null || rm -f "$tmp" 2>/dev/null || true
  else
    rm -f "$tmp" 2>/dev/null || true
  fi
  return 0
}

sync_to_persistent() {
  local target_root="$DRIVE_SYNC_DIR"
  if [ -n "$target_root" ] && [ -d "$(dirname "$target_root")" ]; then
    mkdir -p "$target_root/shards" "$target_root/teacher" "$target_root/artifacts" "$target_root/blind_eval_v3"
    # Sync ONLY completed shards (atomic .done sentinel must exist)
    if [ -d "$DATA_DIR" ]; then
      while IFS= read -r -d '' done_file; do
        local shard_dir rel_shard dst_shard
        shard_dir="$(dirname "$done_file")"
        rel_shard="${shard_dir#"$DATA_DIR"/}"
        dst_shard="$target_root/shards/$rel_shard"
        if [ ! -f "$dst_shard/$(basename "$done_file")" ]; then
          mkdir -p "$dst_shard"
          if command -v rsync >/dev/null 2>&1; then
            rsync -a --exclude '*.done' "$shard_dir/" "$dst_shard/" || true
          else
            cp -rn "$shard_dir/." "$dst_shard/" 2>/dev/null || cp -r "$shard_dir/." "$dst_shard/" || true
          fi
          atomic_copy_file "$done_file" "$dst_shard/$(basename "$done_file")"
        fi
      done < <(find "$DATA_DIR" -type f -name 'shard_*.done' -print0 2>/dev/null || true)
      atomic_copy_file "$DATA_DIR/manifest.json" "$target_root/shards/manifest.json"
    fi
    # Sync teacher & student checkpoints + artifacts atomically
    for f in teacher_best.pt teacher_last.pt ssl_pca.npz teacher_meta.json; do
      atomic_copy_file "$TEACHER_DIR/$f" "$target_root/teacher/$f"
    done
    for f in last.pt best.pt tgrid-seg-3.0.pt tgrid-seg-3.0.tgnn nn_parity_seg_v3_golden.bin train_log_seg_v3.json; do
      atomic_copy_file "$OUT_DIR/$f" "$target_root/artifacts/$f"
    done
    atomic_copy_file "$OUT_DIR/blind_eval_bundle_v3.tar.gz" "$target_root/blind_eval_v3/blind_eval_bundle_v3.tar.gz"
  fi

  if [ -n "$TAILSCALE_SYNC" ] && command -v rsync >/dev/null 2>&1; then
    rsync -az --partial "$OUT_DIR/" "${TAILSCALE_SYNC%/}/artifacts/" 2>/dev/null || true
    if [ -f "$DATA_DIR/manifest.json" ]; then
      rsync -az --partial "$DATA_DIR/manifest.json" "${TAILSCALE_SYNC%/}/shards/" 2>/dev/null || true
    fi
  fi
}

restore_from_persistent() {
  local target_root="$DRIVE_SYNC_DIR"
  if [ -z "$target_root" ] || [ ! -d "$target_root" ]; then
    return 0
  fi
  log "Restoring completed shards & checkpoints from $target_root ..."
  if [ -d "$target_root/shards" ]; then
    while IFS= read -r -d '' done_file; do
      local src_shard rel_shard dst_shard
      src_shard="$(dirname "$done_file")"
      rel_shard="${src_shard#"$target_root/shards"/}"
      dst_shard="$DATA_DIR/$rel_shard"
      if [ ! -f "$dst_shard/$(basename "$done_file")" ]; then
        mkdir -p "$dst_shard"
        if command -v rsync >/dev/null 2>&1; then
          rsync -a "$src_shard/" "$dst_shard/"
        else
          cp -r "$src_shard/." "$dst_shard/"
        fi
      fi
    done < <(find "$target_root/shards" -type f -name 'shard_*.done' -print0 2>/dev/null || true)
    atomic_copy_file "$target_root/shards/manifest.json" "$DATA_DIR/manifest.json"
  fi
  for f in teacher_best.pt teacher_last.pt ssl_pca.npz teacher_meta.json; do
    if [ ! -f "$TEACHER_DIR/$f" ] && [ -f "$target_root/teacher/$f" ]; then
      atomic_copy_file "$target_root/teacher/$f" "$TEACHER_DIR/$f"
    fi
  done
  for f in last.pt best.pt tgrid-seg-3.0.pt tgrid-seg-3.0.tgnn train_log_seg_v3.json; do
    if [ ! -f "$OUT_DIR/$f" ] && [ -f "$target_root/artifacts/$f" ]; then
      atomic_copy_file "$target_root/artifacts/$f" "$OUT_DIR/$f"
    fi
  done
  if [ ! -f "$OUT_DIR/blind_eval_bundle_v3.tar.gz" ] && [ -f "$target_root/blind_eval_v3/blind_eval_bundle_v3.tar.gz" ]; then
    atomic_copy_file "$target_root/blind_eval_v3/blind_eval_bundle_v3.tar.gz" "$OUT_DIR/blind_eval_bundle_v3.tar.gz"
  fi
}

SYNC_BG_PID=""
cleanup() {
  local rc=$?
  if [ -n "$SYNC_BG_PID" ] && kill -0 "$SYNC_BG_PID" 2>/dev/null; then
    kill "$SYNC_BG_PID" 2>/dev/null || true
    wait "$SYNC_BG_PID" 2>/dev/null || true
  fi
  sync_to_persistent || true
  exit "$rc"
}
trap cleanup EXIT

start_bg_sync() {
  if [ -z "$DRIVE_SYNC_DIR" ] && [ -z "$TAILSCALE_SYNC" ]; then
    return 0
  fi
  (
    while true; do
      sleep "$SYNC_INTERVAL_SEC"
      sync_to_persistent || true
    done
  ) &
  SYNC_BG_PID=$!
}

setup_env() {
  log "=== [Stage: env] Hardware, Disk & Isolated Python Venv ==="
  nvidia-smi || true
  df -h "$WORK_ROOT"
  free -h || true

  if [ "$(id -u)" -eq 0 ] && command -v apt-get >/dev/null 2>&1; then
    local need_pkgs=()
    command -v aria2c >/dev/null 2>&1 || need_pkgs+=(aria2)
    command -v rsync >/dev/null 2>&1 || need_pkgs+=(rsync)
    command -v tmux >/dev/null 2>&1 || need_pkgs+=(tmux)
    if [ "${#need_pkgs[@]}" -gt 0 ]; then
      log "Installing system tools: ${need_pkgs[*]}"
      DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y -qq "${need_pkgs[@]}" || true
    fi
  fi

  if ! command -v uv >/dev/null 2>&1; then
    export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
  fi
  if ! command -v uv >/dev/null 2>&1; then
    log "Installing uv ..."
    pip install -q uv || (curl -LsSf https://astral.sh/uv/install.sh | sh)
    export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
  fi

  if [ ! -x "$VENV_DIR/bin/python" ]; then
    log "Creating isolated uv venv (inheriting Colab system CUDA torch if present): $VENV_DIR"
    uv venv --system-site-packages "$VENV_DIR"
  fi
  PY="$VENV_DIR/bin/python"

  # Ensure core requirements + cloud compression/utility tools (opt-in hf_transfer only if --fast-transfer)
  local extra_pkgs=(zstandard pyyaml tqdm)
  if [ "$FAST_TRANSFER" -eq 1 ]; then
    extra_pkgs+=(hf_transfer)
  fi
  if ! "$PY" -c "import torch" >/dev/null 2>&1; then
    log "PyTorch not found in venv/system; installing torch + torchaudio ..."
    uv pip install --python "$PY" torch torchaudio
  fi
  uv pip install --python "$PY" -q -r "$SCRIPT_DIR/requirements.txt" "${extra_pkgs[@]}"

  "$PY" - <<'PYEOF'
import os, torch
print(f"[env] Python={os.sys.version.split()[0]} PyTorch={torch.__version__} CUDA={torch.cuda.is_available()}")
if torch.cuda.is_available():
    p = torch.cuda.get_device_properties(0)
    print(f"[env] GPU={p.name} VRAM={p.total_memory/1024**3:.1f}GB BF16={torch.cuda.is_bf16_supported()}")
PYEOF
}

resolve_python() {
  if [ -x "$VENV_DIR/bin/python" ]; then
    PY="$VENV_DIR/bin/python"
  else
    PY="$(command -v python3)"
  fi
}

auto_tune_batch() {
  if [ "$BATCH_SIZE" -gt 0 ] && [ "$GRAD_ACCUM" -gt 0 ]; then
    return 0
  fi
  local vram_mb=0
  if command -v nvidia-smi >/dev/null 2>&1; then
    vram_mb="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | head -n 1 | tr -dc '0-9' || echo 0)"
  fi
  vram_mb="${vram_mb:-0}"
  if [ "$vram_mb" -ge 38000 ]; then
    [ "$BATCH_SIZE" -gt 0 ] || BATCH_SIZE=64
    [ "$GRAD_ACCUM" -gt 0 ] || GRAD_ACCUM=1
  elif [ "$vram_mb" -ge 20000 ]; then
    [ "$BATCH_SIZE" -gt 0 ] || BATCH_SIZE=32
    [ "$GRAD_ACCUM" -gt 0 ] || GRAD_ACCUM=2
  elif [ "$vram_mb" -ge 12000 ]; then
    [ "$BATCH_SIZE" -gt 0 ] || BATCH_SIZE=24
    [ "$GRAD_ACCUM" -gt 0 ] || GRAD_ACCUM=2
  else
    [ "$BATCH_SIZE" -gt 0 ] || BATCH_SIZE=16
    [ "$GRAD_ACCUM" -gt 0 ] || GRAD_ACCUM=2
  fi
  log "Auto-selected training schedule for VRAM=${vram_mb}MiB: batch_size=${BATCH_SIZE}, grad_accum=${GRAD_ACCUM}"
}

build_feat_dump_cli_if_possible() {
  FEAT_CLI=""
  if command -v rustc >/dev/null 2>&1 && [ -f "$SCRIPT_DIR/feat-dump-cli/main.rs" ]; then
    local out_bin="$BIN_DIR/feat_dump_cli"
    if [ ! -x "$out_bin" ]; then
      log "Compiling Rust feat_dump_cli -> $out_bin"
      rustc --edition 2021 -O -o "$out_bin" "$SCRIPT_DIR/feat-dump-cli/main.rs" || true
    fi
    if [ -x "$out_bin" ]; then
      FEAT_CLI="$out_bin"
    fi
  fi
}

run_stage_build_blind() {
  log "=== [Stage: build-blind] Building non-circular human-gold blind eval bundle ==="
  cd "$SCRIPT_DIR"
  if [ -f "$OUT_DIR/blind_eval_bundle_v3.tar.gz" ] && [ "$SMOKE_SYNTHETIC" -eq 0 ]; then
    log "Reusing cached blind eval bundle: $OUT_DIR/blind_eval_bundle_v3.tar.gz"
    return 0
  fi
  local cmd=("$PY" dataset/prepare_seg_v3_data.py --mode build-blind --preset "$PRESET" --out-dir "$DATA_DIR" --blind-dir "$BLIND_DIR" --blind-out "$OUT_DIR/blind_eval_bundle_v3.tar.gz" --work-dir "$WORK_ROOT/prep_cache")
  if [ "$SMOKE_SYNTHETIC" -eq 1 ]; then
    cmd+=(--smoke-synthetic)
  fi
  # shellcheck disable=SC2086
  "${cmd[@]}" $EXTRA_PREP_ARGS
  sync_to_persistent || true
}

run_stage_train_teacher() {
  log "=== [Stage: train-teacher] Training 200 Hz SSL multi-teacher boundary head ==="
  cd "$SCRIPT_DIR"
  if [ -f "$TEACHER_DIR/teacher_best.pt" ] && [ "$SMOKE_SYNTHETIC" -eq 0 ]; then
    log "Reusing cached SSL teacher checkpoint: $TEACHER_DIR/teacher_best.pt"
    return 0
  fi
  local cmd=("$PY" dataset/prepare_seg_v3_data.py --mode train-teacher --preset "$PRESET" --out-dir "$DATA_DIR" --teacher-dir "$TEACHER_DIR" --work-dir "$WORK_ROOT/prep_cache")
  if [ "$SMOKE_SYNTHETIC" -eq 1 ]; then
    cmd+=(--smoke-synthetic)
  fi
  # shellcheck disable=SC2086
  "${cmd[@]}" $EXTRA_PREP_ARGS
  sync_to_persistent || true
}

run_stage_extract_shards() {
  log "=== [Stage: extract-shards] Extracting resumable 10h SegNetV3 shards (64-dim + KD + PCA-64 INT8) ==="
  cd "$SCRIPT_DIR"
  if [ -f "$DATA_DIR/manifest.json" ] && [ "$SMOKE_SYNTHETIC" -eq 0 ]; then
    log "Reusing cached extracted shards: $DATA_DIR/manifest.json"
    return 0
  fi
  build_feat_dump_cli_if_possible
  local cmd=("$PY" dataset/prepare_seg_v3_data.py --mode extract-shards --preset "$PRESET" --out-dir "$DATA_DIR" --teacher-dir "$TEACHER_DIR" --blind-dir "$BLIND_DIR" --work-dir "$WORK_ROOT/prep_cache")
  if [ -n "$FEAT_CLI" ]; then
    cmd+=(--feat-cli "$FEAT_CLI")
  fi
  if [ "$SMOKE_SYNTHETIC" -eq 1 ]; then
    cmd+=(--smoke-synthetic)
  fi
  # shellcheck disable=SC2086
  "${cmd[@]}" $EXTRA_PREP_ARGS
  sync_to_persistent || true
}

run_stage_train() {
  log "=== [Stage: train] Training SegNetV3-BiGRU-Pro (BF16 Pretrain+KD -> QAT A/B/C -> .tgnn v3) ==="
  cd "$SCRIPT_DIR"
  auto_tune_batch
  local workers
  workers="$("$PY" -c 'import os; print(max(2, min(8, os.cpu_count() or 2)))')"
  local cmd=(
    "$PY" train_seg_v3.py
    --data-dir "$DATA_DIR"
    --out-dir "$OUT_DIR"
    --epochs "$EPOCHS"
    --qat-epochs "$QAT_EPOCHS"
    --stage-b-epochs "$STAGE_B_EPOCHS"
    --stage-c-epochs "$STAGE_C_EPOCHS"
    --batch-size "$BATCH_SIZE"
    --grad-accum "$GRAD_ACCUM"
    --samples-per-epoch "$SAMPLES_PER_EPOCH"
    --win-frames "$WIN_FRAMES"
    --num-workers "$workers"
  )
  if [ "$SMOKE_SYNTHETIC" -eq 1 ]; then
    cmd+=(--smoke-synthetic)
  elif [ "$RESUME_TRAIN" -eq 1 ] && [ -f "$OUT_DIR/last.pt" ]; then
    log "Resuming training from checkpoint: $OUT_DIR/last.pt"
    cmd+=(--resume "$OUT_DIR/last.pt")
  fi
  # shellcheck disable=SC2086
  "${cmd[@]}" $EXTRA_TRAIN_ARGS
  sync_to_persistent || true
}

run_stage_export() {
  log "=== [Stage: export] Validating .tgnn v3 size budget (<= 4.9 MB) & golden fixture ==="
  cd "$SCRIPT_DIR"
  local tgnn_path="$OUT_DIR/tgrid-seg-3.0.tgnn"
  local golden_path="$OUT_DIR/nn_parity_seg_v3_golden.bin"
  if [ ! -f "$tgnn_path" ] && [ -f "$OUT_DIR/best.pt" ]; then
    "$PY" export_seg_v3_tgnn.py --ckpt "$OUT_DIR/best.pt" --out-tgnn "$tgnn_path" --golden-out "$golden_path"
  elif [ -f "$tgnn_path" ] && [ ! -f "$golden_path" ]; then
    "$PY" export_seg_v3_tgnn.py --from-tgnn "$tgnn_path" --golden-out "$golden_path"
  fi
  if [ -f "$tgnn_path" ]; then
    local sz
    sz="$(wc -c < "$tgnn_path" | tr -dc '0-9')"
    log "Exported $tgnn_path: ${sz} bytes (budget <= ${SEG_MAX_BYTES} bytes)"
    if [ "$sz" -le 64 ] || [ "$sz" -gt "$SEG_MAX_BYTES" ]; then
      echo "[error] Exported .tgnn v3 size ${sz} B exceeds 4.9 MB budget!" >&2
      exit 1
    fi
    sha256sum "$tgnn_path" || true
  fi
  sync_to_persistent || true
}

run_stage_verify() {
  log "=== [Stage: verify] Running Rust vs Python v3 frontend & model parity check ==="
  cd "$SCRIPT_DIR"
  build_feat_dump_cli_if_possible
  if [ -n "$FEAT_CLI" ]; then
    "$PY" "$SCRIPT_DIR/verify_rust_py_parity.py" --v3 "$FEAT_CLI"
  else
    log "rustc not found on cloud host; skipping feat_dump_cli parity (run locally on workstation)."
  fi
  ls -lh "$OUT_DIR"
}

main() {
  load_hf_token_silent
  log "Config: stage=${STAGE} preset=${PRESET} epochs=${EPOCHS} samples_per_epoch=${SAMPLES_PER_EPOCH} HF_TRANSFER=${HF_HUB_ENABLE_HF_TRANSFER} HF_HOME=${HF_HOME}"
  if [ "$STAGE" = "env" ] || [ "$STAGE" = "all" ]; then
    setup_env
  else
    resolve_python
  fi
  restore_from_persistent
  start_bg_sync

  case "$STAGE" in
    env) ;;
    build-blind) run_stage_build_blind ;;
    train-teacher) run_stage_train_teacher ;;
    extract-shards) run_stage_extract_shards ;;
    train) run_stage_train ;;
    export) run_stage_export ;;
    verify) run_stage_verify ;;
    all)
      run_stage_build_blind
      run_stage_train_teacher
      run_stage_extract_shards
      run_stage_train
      run_stage_export
      run_stage_verify
      ;;
    *)
      echo "[error] Unknown --stage: $STAGE" >&2
      exit 2
      ;;
  esac
  log "=== TGRID-SEG 3.0 PIPELINE STAGE '$STAGE' COMPLETE ==="
}

main
