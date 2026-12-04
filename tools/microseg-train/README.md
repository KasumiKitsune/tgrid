# T·Grid 双声学模型（`AcouSeg 2.0` + `VAD 1.0`）训练、微调与数值对拍工程

本目录包含 T·Grid 生产级双声学模型的完整数据构建、多阶段 INT8 量化感知训练（QAT）、方言与词表微调、`.tgnn v2` 二进制导出以及 Rust/Python 比特级数值对拍工具链：

1. **`TGrid-AcouSeg 2.0`（`SegNetV2`，`.tgnn v2` `arch_id = 3`）**：
   - 仓库内置权重：`crates/tg-core/src/nn/weights/tgrid-seg-2.0.tgnn`（`731,008 B / 713.88 KiB`，内部标签 `'tgrid-seg-2.0-pro'`）
   - 技术规范文档：**[`docs/ACOUSEG_MODEL_SPEC.md`](../../docs/ACOUSEG_MODEL_SPEC.md)**
2. **`TGrid-VAD 1.0`（`VadNetV2`，`.tgnn v2` `arch_id = 2`）**：
   - 仓库内置权重：`crates/tg-core/src/nn/weights/tgrid-vad-1.0.tgnn`（`194,676 B / 190.11 KiB`，内部标签 `'tgrid-vad-2.0-ultra'`）
   - 技术规范文档：**[`docs/VAD_MODEL_SPEC.md`](../../docs/VAD_MODEL_SPEC.md)** 及 **[`VAD_V2_FINETUNE_SPEC.md`](VAD_V2_FINETUNE_SPEC.md)**

> [!TIP]
> **应用内轻量微调 vs Python 全功能微调**：
> - 若只需用少量已核校文档或字表样本快速适配目标方言音系或话筒底噪，可直接在 T·Grid 软件内打开 **「方言模型适配」插件**（`tgrid.dialect-finetune`，快捷键 `Alt+6`，底层为纯 Rust `crates/tg-core/src/nn/finetune.rs`），无需安装任何 Python 依赖即可冻结主干微调输出头并即时热切换。
> - 若需解冻深层空洞卷积块或双层 BiGRU、执行在线波形增强、合成抗噪词表窗口或从零复现完整多阶段 INT8 QAT，请使用本目录下的 Python 工具链。

---

## 目录结构

```text
tools/microseg-train/
├── README.md                       # 本操作手册（v2 双模型主线 + v1 归档参考）
├── VAD_V2_FINETUNE_SPEC.md         # TGrid-VAD 1.0 (.tgnn v2) 特征、二进制布局与微调专项指南
├── requirements.txt                # Python 依赖清单（核心微调依赖 + Colab/GPU 全量训练依赖）
├── train_seg_v2.py                 # SegNetV2 训练主循环（FP32 -> 浅层冻结 QAT Stage A -> 离散网格 Stage B）
├── train_vad_v2.py                 # VadNetV2 训练主循环（FP32 -> 三阶段 QAT Stage A/B/C -> INT8 温度校准）
├── finetune_dialect.py             # 方言边界微调脚本（默认直接加载内置 tgrid-seg-2.0.tgnn，兼容 v1/v2/.pt）
├── finetune_vad_v2_wordlist.py     # VAD 词表与多方言微调脚本（默认直接加载内置 tgrid-vad-1.0.tgnn）
├── export_seg_v2_tgnn.py           # SegNetV2 .tgnn v2 (arch=3) 打包解包与黄金对拍固件生成
├── export_vad_v2_tgnn.py           # VadNetV2 .tgnn v2 (arch=2) 打包解包与黄金对拍固件生成
├── run_colab_seg_v2.sh             # SegNetV2 一键数据准备 + 多阶段训练 + Rust 对拍脚本
├── run_colab_vad_v2.sh             # VadNetV2 一键数据准备 + 三阶段训练导出脚本
├── verify_rust_py_parity.py        # 校验 Rust feat_dump_cli 与 Python 声学特征前端数值一致性
├── dataset/
│   ├── prepare_seg_v2_data.py      # SegNetV2 三层级多语种/方言 IPA 教师标定与 memmap 数据分片构建
│   ├── prepare_vad_v2_data.py      # VadNetV2 金标 + 多方言 + GTZAN/ESC-50/RIR memmap 分片构建
│   ├── articulatory_map.py         # 跨语种 5 维连续发音属性映射与 5 ms 声学边界精修
│   ├── augment_seg_v2.py           # 语速缩放、相位一致 VTLP、三段 EQ、RIR 与加噪增强
│   ├── ipa_manner_map.py           # IPA/ARPAbet/TIMIT/Pinyin -> 8 类物理发音方式与闭塞/除阻拆分
│   ├── augment_field.py            # 田野增强工具（供 finetune_dialect.py 与历史 v1 复用）
│   ├── align_dialects_mms.py       # MMS_FA 独立强制对齐工具（用于非循环盲测集校验与 v1 归档）
│   └── prepare_corpora.py          # [v1 归档] TGrid-AcouSeg 1.0 数据准备脚本
├── model/
│   ├── features_ref_v2.py          # 与 crates/tg-core/src/nn/features_v2.rs 逐公式对齐的 48 维参考前端
│   ├── seg_net_v2.py               # 32 层 SegNetV2 模型、BN 折叠与精确 NumPy INT8 推理仿真
│   ├── vad_net_v2.py               # 13 层 VadNetV2 (ConvNeXt-SE + BiGRU) 模型与 NumPy INT8 仿真
│   ├── losses_seg_v2.py            # SegNetV2 五项联合损失（含 144 维主干局部边界对比损失）
│   ├── features_ref.py             # [v1 归档] 32 维声学前端参考实现
│   ├── microseg_net.py             # [v1 归档] 18 层 MicroSegNet 模型
│   └── losses.py                   # [v1 归档] MicroSegLoss 损失函数
├── feat-dump-cli/
│   └── main.rs                     # 零依赖 Rust 批量特征导出 CLI（直接编译链接 tg-core 前端源码）
├── tests/
│   └── test_block7_train_finetune.py # 多阶段 QAT、方言/词表微调与文档 CLI 参数一致性回归单测
├── export_tgnn.py                  # [v1 归档] .tgnn v1 读写工具
├── regen_golden.py                 # [v1 归档] v1 黄金对拍向量重建工具
├── train_qat.py                    # [v1 归档] TGrid-AcouSeg 1.0 训练脚本
└── run_colab_pipeline.sh           # [v1 归档] TGrid-AcouSeg 1.0 Colab 训练脚本
```

---

## 快速上手一：直接基于仓库内置 `.tgnn` 本地微调（CPU 即可运行）

仅需安装核心轻量依赖即可在普通笔记本 CPU 上运行微调：

```bash
cd tools/microseg-train
pip install numpy scipy soundfile torch
```

### 1. 微调声学边界分割模型 `TGrid-AcouSeg 2.0`（`finetune_dialect.py`）

将配对的 `.wav` 与同名 `.TextGrid` 放入同一目录（支持 1 条以上少样本、仅含音节/汉字层或音素+音节双层标注、Praat 长/短格式、`utf-8-sig`/`utf-16`/`gb18030` 编码、非零 `xmin` 切片自动平移对齐及双声道 Audio+EGG 自动只取第 1 声道）：

```bash
python finetune_dialect.py \
  --input ./my_dialect_corpus \
  --output ./artifacts/my_dialect_seg2.tgnn \
  --base-model ../../crates/tg-core/src/nn/weights/tgrid-seg-2.0.tgnn \
  --tag seg-2.0-dialect \
  --epochs 16 \
  --kd-weight 0.25
```

常用可选参数：
- `--phone-tier <层名>` / `--syllable-tier <层名>`：显式指定音素层或音节/词/汉字层名称（省略时自动识别并合并同名层）。
- `--alphabet auto|ipa|pinyin|arpa`：指定音素层符号体系（默认 `auto`）。
- `--aug-copies 2`：每条训练语句生成的田野声学增强副本数。

### 2. 微调语音端点检测模型 `TGrid-VAD 1.0`（`finetune_vad_v2_wordlist.py`）

```bash
# 离线快速冒烟微调验证（无需联网下载数据集）
python finetune_vad_v2_wordlist.py \
  --base-model ../../crates/tg-core/src/nn/weights/tgrid-vad-1.0.tgnn \
  --out-dir ./artifacts/vad2_ft_smoke \
  --epochs 2 \
  --smoke-test

# 基于本地已构建的 vad_v2 分片目录执行完整词表与多方言微调
python finetune_vad_v2_wordlist.py \
  --base-model ../../crates/tg-core/src/nn/weights/tgrid-vad-1.0.tgnn \
  --data-dir ./data/vad_v2 \
  --out-dir ./artifacts/vad2_ft_out \
  --epochs 12 \
  --lr 2.5e-4
```

---

## 快速上手二：在 Google Colab / Linux GPU 上完整复现 v2 双模型

安装完整训练依赖：

```bash
cd tools/microseg-train
pip install -r requirements.txt
```

### 1. 一键或分步复现 `TGrid-AcouSeg 2.0`（`SegNetV2`）

```bash
# 一键运行数据构建 -> 多阶段 QAT 训练 -> Rust 特征对拍
bash run_colab_seg_v2.sh

# 或分步执行：
python dataset/prepare_seg_v2_data.py \
  --out-dir ./data/seg2 \
  --blind-dir ./data/seg2_blind_eval \
  --work-dir ./data/seg2_work \
  --aug-copies 2

python train_seg_v2.py \
  --data-dir ./data/seg2 \
  --out-dir ./artifacts/seg2 \
  --epochs 42 \
  --qat-epochs 10 \
  --stage-b-epochs 4 \
  --freeze-shallow
```

### 2. 一键或分步复现 `TGrid-VAD 1.0`（`VadNetV2`）

```bash
# 一键运行数据分片准备 -> 12s 窗口预计算 -> 三阶段 INT8 QAT 与温度校准
bash run_colab_vad_v2.sh

# 或分步执行：
python dataset/prepare_vad_v2_data.py \
  --work-dir ./data/vad_v2 \
  --max-thchs-tr 1600 \
  --max-libri-tr 1600 \
  --max-dialect-per 400

python train_vad_v2.py \
  --data-dir ./data/vad_v2 \
  --out-dir ./artifacts/vad_v2 \
  --fp32-epochs 28 \
  --qat-epochs 8 \
  --stage-b-epochs 4 \
  --stage-c-epochs 4 \
  --out-tgnn ./artifacts/vad_v2/tgrid-vad-1.0.tgnn
```

---

## Rust `feat-dump-cli` 编译、v2 特征导出与数值对拍验证

`feat-dump-cli/main.rs` 直接挂载 `crates/tg-core/src/nn/` 特征源码，需指定 **`--edition 2021`** 编译：

```bash
# 1. 编译零依赖 Rust 特征导出 CLI（必须携带 --edition 2021）
rustc --edition 2021 -O \
  -o tools/microseg-train/feat-dump-cli/feat_dump_cli \
  tools/microseg-train/feat-dump-cli/main.rs

# 2. 运行 Python vs Rust 多采样率（16 kHz / 44.1 kHz / 8 kHz）声学特征一致性对拍
python tools/microseg-train/verify_rust_py_parity.py \
  tools/microseg-train/feat-dump-cli/feat_dump_cli
```

`feat_dump_cli` 支持 v1（32 维：`wav`、`f32`、`batch`）与 v2（48 维双锚点：`wav-v2`、`f32-v2`、`batch-v2`，合并子代理 2 分支后直接可用）子命令，确保离线训练特征与桌面/WASM 线上推理零偏差。

若需刷新 `crates/tg-core/tests/fixtures/` 下的 `.tgnn v2` 黄金对拍固件并执行全工作区 Rust 测试：

```bash
python tools/microseg-train/export_seg_v2_tgnn.py \
  --from-tgnn crates/tg-core/src/nn/weights/tgrid-seg-2.0.tgnn \
  --golden-out crates/tg-core/tests/fixtures/nn_parity_seg_v2_golden.bin

python tools/microseg-train/export_vad_v2_tgnn.py \
  --from-tgnn crates/tg-core/src/nn/weights/tgrid-vad-1.0.tgnn \
  --golden-out crates/tg-core/tests/fixtures/nn_parity_vad_v2_golden.bin

cargo test --workspace
```

---

## 历史 v1 归档说明（`TGrid-AcouSeg 1.0`）

早期 `MicroSegNet`（`32` 维前端、`18` 层 ConvNeXt-1D、`.tgnn v1`）保留于 `dataset/prepare_corpora.py`、`train_qat.py` 与 `run_colab_pipeline.sh` 中仅供历史实验对照（运行 `EXTRA_PREP_ARGS="--skip-dialects" bash run_colab_pipeline.sh` 可跳过 `MMS_FA` 复现 v1）。所有新开发与方言适配请统一使用上文 v2 模型与脚本。

---

## `.gitignore` 本地隔离说明

根目录 `.gitignore` 已自动忽略 `tools/microseg-train/` 下的实验缓存与大体积中间文件（`artifacts/`、`data/`、`cache/`、`checkpoints/`、`tmp/`、`runs/`、`*.pt`、`*.pth`、`*.npz`、`*.npy`、`*.fp16`、`*.u8`、`*.f16`、`*.f32`、`*.wav`、`*.tar.gz` 等），而正式发布的内置权重 `crates/tg-core/src/nn/weights/*.tgnn` 随源码受控追踪。
