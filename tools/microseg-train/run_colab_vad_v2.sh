#!/usr/bin/env bash
# End-to-end training pipeline for TGrid-VAD 2.0 on Google Colab GPU (zero-OOM, fast memmap).
set -euo pipefail

export MPLBACKEND=Agg
export HF_HUB_DISABLE_PROGRESS_BARS=1
export TOKENIZERS_PARALLELISM=false
export OMP_NUM_THREADS=1
export OPENBLAS_NUM_THREADS=1
export MKL_NUM_THREADS=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA="${DATA_DIR:-/content/vad2_data}"
OUT="${OUT_DIR:-/content/vad2_out}"
mkdir -p "$DATA" "$OUT"

echo "=== [1/4] GPU, CPU & Disk Info ==="
nvidia-smi || true
df -h /content
python3 -c "import os; print('os.cpu_count =', os.cpu_count())"
free -h

echo "=== [2/4] Install dependencies (silero-vad, datasets, soundfile, scipy) ==="
pip install -q "datasets>=2.19,<4.0" soundfile scipy silero-vad huggingface_hub

echo "=== [3/4] Prepare clean Silero-v5 + Gold + GTZAN/ESC-50 + RIR cache ==="
cd "$SCRIPT_DIR"
if [ ! -f "$DATA/vad2_manifest.json" ]; then
  python3 dataset/prepare_vad_v2_data.py \
    --work-dir "$DATA" \
    --max-thchs-tr 1600 \
    --max-libri-tr 1600 \
    --max-dialect-per 400
else
  echo "Reusing cached dataset in $DATA:"
  cat "$DATA/vad2_manifest.json"
fi

echo "=== [4/4] Train TGrid-VAD 2.0 (Precompute 16k x 12s -> FP32 -> INT8 QAT -> Cal -> .tgnn v2) ==="
WORKERS=$(python3 -c "import os; print(max(2, min(8, os.cpu_count() or 2)))")
python3 train_vad_v2.py \
  --data-dir "$DATA" \
  --out-dir "$OUT" \
  --batch-size 64 \
  --precompute-windows 16000 \
  --fp32-epochs 26 \
  --qat-epochs 8 \
  --workers "$WORKERS" \
  --val-windows 720 \
  --lr 2.5e-3 \
  --model-tag tgrid-vad-2.0

cp "$DATA/vad2_manifest.json" "$OUT/vad2_manifest.json"
ls -lh "$OUT"
echo "=== TGRID-VAD 2.0 COLAB PIPELINE DONE ==="
