#!/usr/bin/env bash
# End-to-end training & parity pipeline for TGrid-AcouSeg 2.0 (SegNetV2, .tgnn v2 arch=3)
# on Google Colab GPU or any Linux GPU host.
set -euo pipefail

export MPLBACKEND=Agg
export HF_HUB_DISABLE_PROGRESS_BARS=1
export TOKENIZERS_PARALLELISM=false
export OMP_NUM_THREADS=1
export OPENBLAS_NUM_THREADS=1
export MKL_NUM_THREADS=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -d "/content" ]; then
  DEFAULT_ROOT="/content"
else
  DEFAULT_ROOT="$SCRIPT_DIR"
fi
WORK_ROOT="${WORK_ROOT:-$DEFAULT_ROOT}"
DATA="${DATA_DIR:-$WORK_ROOT/seg2_data}"
BLIND="${BLIND_DIR:-$WORK_ROOT/seg2_blind_eval}"
WORK="${WORK_DIR:-$WORK_ROOT/seg2_work}"
OUT="${OUT_DIR:-$WORK_ROOT/seg2_artifacts}"
EXTRA_PREP_ARGS="${EXTRA_PREP_ARGS:-}"
mkdir -p "$WORK_ROOT" "$DATA" "$BLIND" "$WORK" "$OUT"

echo "=== [1/5] Environment, GPU & Disk Info ==="
nvidia-smi || true
df -h "$WORK_ROOT"
python3 --version
free -h || true

echo "=== [2/5] Install Python dependencies ==="
pip install -q -r "$SCRIPT_DIR/requirements.txt"

echo "=== [3/5] Prepare 3-layer multilingual & dialect 48-dim memmap shards ==="
cd "$SCRIPT_DIR"
if [ ! -f "$DATA/seg2_data_meta.json" ]; then
  # shellcheck disable=SC2086
  python3 dataset/prepare_seg_v2_data.py \
    --out-dir "$DATA" \
    --blind-dir "$BLIND" \
    --work-dir "$WORK" \
    --aug-copies 2 \
    $EXTRA_PREP_ARGS
else
  echo "Reusing cached SegNetV2 shards in $DATA:"
  cat "$DATA/seg2_data_meta.json"
fi

echo "=== [4/5] Train TGrid-AcouSeg 2.0 (FP32 -> Shallow-Frozen QAT Stage A -> Locked INT8 Stage B -> .tgnn v2) ==="
WORKERS=$(python3 -c "import os; print(max(2, min(4, os.cpu_count() or 2)))")
python3 train_seg_v2.py \
  --data-dir "$DATA" \
  --out-dir "$OUT" \
  --epochs "${EPOCHS:-42}" \
  --qat-epochs "${QAT_EPOCHS:-10}" \
  --stage-b-epochs "${STAGE_B_EPOCHS:-4}" \
  --freeze-shallow \
  --batch-size "${BATCH_SIZE:-32}" \
  --samples-per-epoch "${SAMPLES_PER_EPOCH:-16000}" \
  --num-workers "$WORKERS"

echo "=== [5/5] Verify Rust vs Python feature & parity check ==="
if command -v rustc >/dev/null 2>&1; then
  rustc --edition 2021 -O -o "$SCRIPT_DIR/feat-dump-cli/feat_dump_cli" "$SCRIPT_DIR/feat-dump-cli/main.rs"
  python3 "$SCRIPT_DIR/verify_rust_py_parity.py" "$SCRIPT_DIR/feat-dump-cli/feat_dump_cli"
else
  echo "[info] rustc not found in PATH; skipping feat_dump_cli parity step."
fi

ls -lh "$OUT"
echo "=== TGRID-ACOUSEG 2.0 (SegNetV2) PIPELINE DONE ==="
