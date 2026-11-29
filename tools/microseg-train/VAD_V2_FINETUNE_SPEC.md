# TGrid-VAD 2.0 模型结构、输入输出协议与微调指南

本文档面向开发者与 AI 辅助微调工作流，完整给出 **TGrid-VAD 2.0**（`tgrid-vad-2.0.tgnn`，`194,676 B / 190.11 KiB`）的：
1. **输入声学特征（48 维双锚点 100 Hz 特征前端）精确数学定义**；
2. **模型网络拓扑与 `.tgnn v2` 二进制格式规范（逐字节布局 + 反量化公式 + CRC32 校验）**；
3. **输出 6 通道（50 Hz）到 3 通道（100 Hz）的精确标签含义与后处理协议**；
4. **基于现有 PyTorch 源码与权重（`.pt` 或 `.tgnn`）进行自定义语料微调、QAT 量化与重新打包的标准流程**。

> **配套现成代码与权重位置（均在 TGrid 仓库内，Python 与 Rust 端数值对拍误差 `< 6.2e-6`）**：
> - Rust 特征前端：`crates/tg-core/src/nn/features_v2.rs`
> - Python 特征前端（与 Rust 逐位对拍）：`tools/microseg-train/model/features_ref_v2.py`
> - Rust 推理引擎（`.tgnn v2`）：`crates/tg-core/src/nn/tgnn_v2.rs`
> - Python 模型 + BN 折叠 + QAT + NumPy 量化仿真：`tools/microseg-train/model/vad_net_v2.py`
> - `.tgnn v2` 打包与校验导出器：`tools/microseg-train/export_vad_v2_tgnn.py`
> - 训练脚本参考：`tools/microseg-train/train_vad_v2.py`
> - 浮点/QAT 检查点（推荐微调起点）：`tools/microseg-train/artifacts/tgrid-vad-2.0.pt`
> - 已量化部署权重（嵌入 Rust/WASM）：`crates/tg-core/src/nn/weights/tgrid-vad-2.0.tgnn`（同 `tools/microseg-train/artifacts/tgrid-vad-2.0.tgnn`）

---

## 1. 声音怎么变数字：48 维双锚点声学特征前端（100 Hz）

### 1.1 预处理与重采样
1. **输入 PCM**：单声道 `float32` 波形，幅值范围 `[-1.0, 1.0]`，任意采样率 `sr`。
2. **去直流 & 清洗**：将非有限值置 `0`，减去全段均值。
3. **重采样到 16 kHz**：
   - `sr == 16000` 时直通；
   - 其他采样率使用 16-tap Hann-Windowed Sinc（`features.rs::resample_to_16k` / `features_ref.py::resample_to_16k`）重采样到 `16,000 Hz`。
4. **帧网格（100 Hz，帧移 10 ms）**：
   - `HOP_SAMPLES = 160`（10 ms），`SUB_HOP_SAMPLES = 80`（5 ms），`WIN_SAMPLES = 400`（25 ms），`N_FFT = 512`（频率分辨率 `df = 31.25 Hz`）。
   - 总帧数：`T = max(1, (len(x_16k) + 80) // 160)`。
   - 波形左右零填充：`left_pad = 320`，`right_pad = 320 + 160 + 400`。
   - 第 `t` 帧中心采样点：`center[t] = t * 160 + 80 + 320`，覆盖 `[center - 200, center + 200)`（25 ms 窗，对应时间 `[10t, 10t+10) ms`，中心 `10t + 5 ms`）。
5. **加窗与功率谱**：
   - 周期 Hann 窗：`w[n] = 0.5 - 0.5 * cos(2π n / 400)`（`float32`）。
   - 单边功率谱：`power[k] = (Re^2 + Im^2) / (512 * sum(w^2))`，且中间频点 `1 <= k <= 255` 乘以 `2.0`。
   - 总有效频带：`60 Hz <= f <= 7800 Hz`（`tot_p = sum(power[tot_mask])`，`e_tot = 10 * log10(tot_p + 1e-10)`）。

### 1.2 32 通道加密高频梅尔滤波器组（60–7800 Hz）
- 在 HTK Mel 刻度下分段布点（共 34 个三角端点）：
  - `60–2000 Hz` 均匀取 15 个点（索引 `0..14`）；
  - `2000–7800 Hz` 均匀取 19 段（索引 `15..33`，对擦音/送气/弱清辅音高频加密）。
- 每个三角滤波器归一化权重和为 1，再乘以一阶预加重传递函数平方增益：
  $$g_{\text{pre}}(k) = 1 + 0.97^2 - 2 \cdot 0.97 \cdot \cos\left(\frac{2\pi k}{512}\right)$$
- 逐带对数能量：`mel_db[t, b] = 10 * log10(sum_k(power[t, k] * M[b, k]) + 1e-10)`。

### 1.3 双向滑动 P08 噪声底估计 & 全录音能量画像（双锚点）
这是 VAD 2.0 能在「强音紧邻 -40 dB 弱音」时不误杀弱音的关键设计：
1. **局部动态噪声底 `N_b(t)`（滑动 P08）**：
   - 窗半径 `NOISE_FLOOR_HALF_WIN = 400`（±4.0 s），锚点步长 `NOISE_FLOOR_STEP = 20`（0.2 s，末尾帧必为锚点）。
   - 在每个锚点的 `[max(0, t-400), min(T-1, t+400)]` 内取第 `floor((len - 1) * 0.08)` 小的值，锚点之间线性插值。
   - 同时对 35 条曲线计算滑动 P08：`mel_db[0..32]`（32 条）、`e_tot`、`sub_e_mean`、`sub_hf_mean`。
   - 通用 SNR 归一化函数：
     $$\text{snr\_norm}(v, N) = \frac{\text{clip}(v - N,\ -5.0,\ 45.0)}{35.0}$$
2. **全录音长程能量画像 `GlobalEnergyProfile`**（长音频分块推理时由全文件预扫描传入，避免单块归一化漂移）：
   - `prescan_global_energy_profile(pcm, sr)` 以 20 ms 窗 / 50 ms 步长扫描整条录音的去直流方差对数能量 `frame_db`，取 P10 为 `noise_floor_db`（限幅 `[-100, 0]`）、P95 为 `peak_ref_db`（限幅 `[-55, 0]`）。
   - 若未显式传入 `global_profile`，则直接从当前片段的 `e_tot` 取 P10 / P95（训练短窗 12 s 时可直接传 `None` 或传入模拟长录音的 `peak_ref_db`）。

### 1.4 完整 48 维通道索引表（`feats[t, 0..47]`，dtype `float32`）

| 通道索引 | 维度 | 物理含义 | 精确计算公式 |
| --- | :---: | --- | --- |
| `0..31` | 32 | 32 带逐带相对噪声底 Log-Mel SNR | `snr_norm(mel_db[:, b], N_mel[:, b])` |
| `32` | 1 | 绝对总能量（-70..0 dBFS） | `(clip(e_tot, -70, 0) + 70) / 70` |
| `33` | 1 | 全带局部 SNR | `snr_norm(e_tot, N_tot)` |
| `34` | 1 | 相对全录音/长程峰值参考 | `(clip(e_tot - clip(peak_ref_db, -55, 0), -55, 5) + 25) / 30` |
| `35` | 1 | 60–350 Hz 浊音杠能量占比 | `clip(sum(power[60..350Hz]) / (tot_p + 1e-12), 0, 1)` |
| `36` | 1 | 前 5 ms 子帧总能量 SNR | `snr_norm(sub_e0, N_sub_e)` |
| `37` | 1 | 后 5 ms 子帧总能量 SNR | `snr_norm(sub_e1, N_sub_e)` |
| `38` | 1 | 前 5 ms 子帧一阶差分高频 SNR | `snr_norm(sub_hf0, N_hf)`（`s[i] - s[i-1]` 均方能量 dB） |
| `39` | 1 | 后 5 ms 子帧一阶差分高频 SNR | `snr_norm(sub_hf1, N_hf)` |
| `40` | 1 | 跨帧 5 ms 正向能量跃变（`t=0` 为 `0`） | `clip(sub_e0[t] - sub_e1[t-1], 0, 30) / 30` |
| `41` | 1 | 帧内 5 ms 正向能量跃变 | `clip(sub_e1[t] - sub_e0[t], 0, 30) / 30` |
| `42` | 1 | 正梅尔谱通量（`t=0` 为 `0`） | `clip(sqrt(sum(max(0, ch[t,0:32] - ch[t-1,0:32])^2)) / 3.0, 0, 1)` |
| `43` | 1 | 高频/低频谱倾斜 | `clip((mean(mel_db[20:32]) - mean(mel_db[0:8])) / 30.0, -1, 1)` |
| `44` | 1 | 25 ms 归一化过零率 ZCR | `clip(zcr / 0.5, 0, 1)` |
| `45` | 1 | 噪声底门控 4 kHz 自相关 Voicing | 仅当 `e_tot > N_tot + 3 dB` 且 `e_tot > -68 dBFS` 时计算 4× 降采样（30 ms=120 点）在滞后 `tau ∈ [8..54]`（74–500 Hz）的最大归一化自相关 `r_max`，映射 `clip((r_max - 0.35) / 0.40, 0, 1)` |
| `46` | 1 | 频谱平坦度（Wiener Entropy） | `clip(exp(mean(log(power_tot + 1e-12))) / (mean(power_tot) + 1e-12), 0, 1)` |
| `47` | 1 | 归一化频谱重心 | `clip((sum(power_tot * freqs_tot) / (tot_p + 1e-12)) / 7800.0, 0, 1)` |

> **关键提醒**：做微调时**直接调用 `model.features_ref_v2.extract_features_v2(pcm, sr, global_profile)`**，不要自己重写特征提取，否则极易因为 Hann 窗周期性、P08 锚点插值或预加重增益不一致导致“对不上暗号”。

---

## 2. 模型网络结构与输出标签含义

### 2.1 网络拓扑（`VadNetV2`，共 13 个 `.tgnn v2` 层）
- **输入**：`[B, T, 48]`（100 Hz）
- **Layer 0（Stem 下采样）**：`Conv1d(48 -> 64, k=5, stride=2, replicate pad) + BN + ReLU6` → 降至 **50 Hz**（`T_50 = ceil(T / 2)`）
- **Layer 1–4（ConvNeXt-LocalSE Block 0，`dilation=1`）**：
  - `DWConv1d(64, k=5, d=1) + BN`（保存残差 `RES_PUSH_AND_KEEP`）
  - `PWConv1d(64 -> 96) + BN + ReLU6`
  - `PWConv1d(96 -> 64) + BN`
  - `LocalSE1d(c=64, mid=16, avg_pool_k=51, ReLU6 -> Sigmoid)` + 残差相加（`RES_POP_AND_ADD`）
- **Layer 5–8（ConvNeXt-LocalSE Block 1，`dilation=2`）**：同上，仅 `DWConv1d` 的 `dilation = 2`
- **Layer 9（BiGRU 0）**：`BiGRU(in=64, h_dir=64 -> out=128)`（50 Hz 双向长程上下文）
- **Layer 10（BiGRU 1）**：`BiGRU(in=128, h_dir=64 -> out=128)` + 自身残差（`RES_WRAP_RESIDUAL`）
- **Layer 11（Head 隐层）**：`PWConv1d(128 -> 64) + BN + ReLU6`
- **Layer 12（Subframe Head 输出层）**：`PWConv1d(64 -> 6)`（无 BN、无激活，输出原始 **Logits**）

### 2.2 输出 6 个数字代表什么（如何还原 100 Hz 的 3 个通道）
模型最后一层在 **50 Hz** 上对每个时间步 `m ∈ [0, T_50)` 输出 **6 个未经过 Sigmoid 的原始 Logits** `y[m, 0..5]`，分别对应 **2 个连续的 10 ms 子帧**（`f0 = 2*m` 和 `f1 = 2*m + 1`，截断到原长度 `T`）：

| 50 Hz 输出位置 | 对应 100 Hz 帧号 | 通道名 | Sigmoid 后物理含义与训练标签定义 |
| :---: | :---: | --- | --- |
| `0` | `2*m`（偶数帧） | `logit_vad` | **`p_vad = sigmoid(logit_vad)`**：主语音活动概率。`1` = 人声（含强弱语音、语流内停顿保护），`0` = 静音 / 背景噪声 / 纯音乐 / 乐器 / 环境音。 |
| `1` | `2*m`（偶数帧） | `logit_obstruent` | **`p_obstruent = sigmoid(logit_obstruent)`**：清阻音/擦音/送气/爆破保护概率（如 `s/f/sh/x/h/pʰ/tʰ/kʰ`）。用于在前端动态门限迟滞后处理中防止切掉词首/词尾弱清辅音。 |
| `2` | `2*m`（偶数帧） | `logit_stop_cl` | **`p_stop_cl = sigmoid(logit_stop_cl)`**：词内塞音闭塞静默（Stop Closure，如 `p/t/k` 闭塞段）概率。用于在后处理中避免将词内短暂塞音闭塞误判为句间停顿而切碎词语。 |
| `3` | `2*m + 1`（奇数帧） | `logit_vad` | 下一 10 ms 帧的主语音活动 Logit |
| `4` | `2*m + 1`（奇数帧） | `logit_obstruent` | 下一 10 ms 帧的清阻音保护 Logit |
| `5` | `2*m + 1`（奇数帧） | `logit_stop_cl` | 下一 10 ms 帧的塞音闭塞保护 Logit |

**重要推理约定**：
- 模型所有卷积层使用 **Replicate 边界填充**（非零填充）；
- 前端/Rust 后处理（`crates/tg-core/src/nn/hybrid.rs::detect_speech_segments_vad_v2` 及 `apps/web/src/audio/vadPostprocess.ts`）读取 `p_vad / p_obstruent / p_stop_cl`（量化到 `0..255`），长音频采用 **2.0 s 重叠滑窗**并共享全录音 `GlobalEnergyProfile`。

---

## 3. `.tgnn v2` 二进制格式规范（用于无 `.pt` 时从 `.tgnn` 还原或校验）

所有多字节数值均为 **Little-Endian**：

1. **64 字节文件头**（`struct.unpack("<4sHHIHHHHHHIII28s", data[:64])`）：
   - `magic = b"TGNN"`，`version = 2`，`arch_id = 2`（VAD 2.0），`sample_rate = 16000`，`hop_samples = 160`
   - `in_dim = 48`，`out_dim = 6`，`hidden_dim = 64`，`num_layers = 13`，`reserved = 0`
   - `weight_bytes`（INT8 权重总字节数），`channel_count`（`scales` 和 `biases` 各自的元素个数）
   - `crc32_ieee`：对 **`data[64:]` 全部载荷**计算的 IEEE CRC32（`zlib.crc32(payload) & 0xFFFFFFFF`）
   - `model_tag`：28 字节 UTF-8 零填充字符串（如 `"tgrid-vad-2.0"`）
2. **载荷区（紧接 64 字节之后）**：
   - `LayerDescV2[num_layers]`：每层 20 字节 `<BBBBHHHHII`：
     `(op_kind, act_kind, res_mode, kernel, stride, dilation, c_in, c_out, param_idx, weight_off)`
     - `op_kind`：`0=POINTWISE_1D`, `1=DEPTHWISE_1D`, `2=CONV_1D`, `3=LOCAL_SE`, `4=BIGRU`
     - `act_kind`：`0=IDENTITY`, `1=RELU6`, `2=SILU`, `3=HARDSWISH`
     - `res_mode`：`0=NONE`, `1=PUSH_AND_KEEP`, `2=POP_AND_ADD`, `3=WRAP_RESIDUAL`
   - `scales[channel_count]`：`float32`（逐输出通道反量化比例因子 `s_o = max(|W_o|) / 127.0`）
   - `biases[channel_count]`：`float32`（已融合 BN 的偏置）
   - `weights[weight_bytes]`：`int8`（对称量化权重 `q = round(W / s_o) ∈ [-127, 127]`）
3. **权重排列与反量化**：
   - 任意输出行 `o` 的浮点权重：`W_fp32[o] = weights_i8[o].astype(float32) * scales[o]`；
   - `POINTWISE_1D`：`[c_out, c_in]`；
   - `DEPTHWISE_1D`：**转置存储为 `[kernel, c_out]`**（还原回 PyTorch `nn.Conv1d` 需转置回 `[c_out, 1, kernel]`）；
   - `CONV_1D`：**存储为 `[c_out, kernel, c_in]`**（还原回 PyTorch `nn.Conv1d` 需转置为 `[c_out, c_in, kernel]`）；
   - `LOCAL_SE`：连续存放 `fc1 [c_mid, c_in]` + `fc2 [c_in, c_mid]`（参数索引依次为 `c_mid` + `c_in`）；
   - `BIGRU`：依次存放前向 `weight_ih_l0 [3h, c_in]`、`weight_hh_l0 [3h, h]`，后向 `weight_ih_l0_reverse [3h, c_in]`、`weight_hh_l0_reverse [3h, h]`，参数索引依次为 4 组 `3h`（共 `12h`），门控顺序与 PyTorch `nn.GRU` 完全一致为 `[r, z, n]`。

---

## 4. 用自有语料微调 `TGrid-VAD 2.0` 的标准步骤

> **强烈建议**：优先从 **`tools/microseg-train/artifacts/tgrid-vad-2.0.pt`** 加载权重（BN 已折叠为纯 Conv+Bias，直接开启 `model.enable_qat(True)` 微调即可，无需从 INT8 反向拆包，精度损失为零）。

### 4.1 最小可运行微调模板（Python / PyTorch）
在 `tools/microseg-train/` 目录下运行：

```python
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F

from model.features_ref_v2 import extract_features_v2, prescan_global_energy_profile
from model.vad_net_v2 import VadNetV2
from export_vad_v2_tgnn import pack_vad_v2_tgnn_bytes, generate_vad_v2_parity_golden

device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

# 1. 加载已折叠 BN 的 QAT 权重（tgrid-vad-2.0.pt）
model = VadNetV2(dropout=0.05).fold_bn_copy()  # 去掉 BN，与 .pt 的 state_dict 键完全对齐
ckpt = torch.load("artifacts/tgrid-vad-2.0.pt", map_location="cpu")
state = ckpt["state_dict"] if isinstance(ckpt, dict) and "state_dict" in ckpt else ckpt
model.load_state_dict(state, strict=True)
model.to(device)
model.enable_qat(True)  # 开启逐通道对称 INT8 伪量化感知微调（含 BiGRU cuDNN 加速）

# 2. 对你的每条标注音频提取精确 48 维特征（100 Hz）
#    标注格式示例：speech_intervals = [(start_sec, end_sec), ...]
def build_sample(wav_path: str, speech_intervals: list[tuple[float, float]]):
    pcm, sr = sf.read(wav_path, dtype="float32")
    if pcm.ndim == 2:
        pcm = pcm.mean(axis=1)
    prof = prescan_global_energy_profile(pcm, sr)
    feats = extract_features_v2(pcm, sr, global_profile=prof)  # [T, 48]
    T = feats.shape[0]
    t_grid = (np.arange(T) + 0.5) * 0.010

    vad_tgt = np.zeros(T, dtype=np.float32)
    vad_mask = np.ones(T, dtype=np.float32)
    for s, e in speech_intervals:
        vad_tgt[(t_grid >= s) & (t_grid <= e)] = 1.0
        # 关键技巧：起止 ±30 ms 模糊过渡带置 mask=0，防止标注边界抖动导致“奶酪空洞”
        vad_mask[np.abs(t_grid - s) <= 0.030] = 0.0
        vad_mask[np.abs(t_grid - e) <= 0.030] = 0.0
    return feats, vad_tgt, vad_mask

# 3. 推荐微调超参数（小学习率防遗忘通用抗音乐/抗弱音能力！）
#    - 仅微调 p_vad 通道时：保留原始训练集的少量纯音乐/噪声负样本（至少占 20-30%）防误报反弹！
#    - 如果没有 obstruent / stop_cl 标签，对通道 1 和 2 使用原模型冻结输出做 KL/BCE 蒸馏锁住，防止破坏辅音保护头！
teacher = VadNetV2(dropout=0.0).fold_bn_copy()
teacher.load_state_dict(state, strict=True)
teacher.eval().to(device)

optimizer = torch.optim.AdamW(model.parameters(), lr=1e-4, weight_decay=1e-4)

def train_step(x_batch: torch.Tensor, vad_tgt: torch.Tensor, vad_mask: torch.Tensor):
    # x_batch: [B, T, 48], vad_tgt/vad_mask: [B, T]
    model.train()
    logits = model(x_batch)  # [B, T, 3] -> [vad, obstruent, stop_cl]
    with torch.no_grad():
        t_probs = torch.sigmoid(teacher(x_batch))

    # 主通道：针对你的目标域语料监督
    bce_vad = F.binary_cross_entropy_with_logits(logits[:, :, 0], vad_tgt, reduction="none")
    loss_vad = (bce_vad * vad_mask).sum() / vad_mask.sum().clamp(min=1.0)

    # 辅助通道：用原模型软标签蒸馏锁住 obstruent / stop_cl（避免无标签微调漂移）
    loss_obs = F.binary_cross_entropy_with_logits(logits[:, :, 1], t_probs[:, :, 1])
    loss_cl = F.binary_cross_entropy_with_logits(logits[:, :, 2], t_probs[:, :, 2])

    loss = loss_vad + 0.5 * loss_obs + 0.5 * loss_cl
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
    optimizer.step()
    return float(loss.item())

# 4. 导出新 `.tgnn v2`（自动完成逐通道 INT8 量化 + 写头 + CRC32 校验）
model.cpu().eval()
model.enable_qat(False)
tgnn_bytes = pack_vad_v2_tgnn_bytes(model, model_tag="tgrid-vad-2.0-ft")
assert len(tgnn_bytes) == 194676
Path("artifacts/tgrid-vad-2.0-ft.tgnn").write_bytes(tgnn_bytes)
# （可选）同步刷新 Rust 数值对拍测试固件
generate_vad_v2_parity_golden(model, Path("../../crates/tg-core/tests/fixtures/nn_parity_vad_v2_golden.bin"))
```

### 4.2 将微调后的 `.tgnn` 放回 T·Grid 生效与验收
1. 覆盖权重文件：`crates/tg-core/src/nn/weights/tgrid-vad-2.0.tgnn`（文件大小必须保持严格合法，CRC32 自动由 `pack_vad_v2_tgnn_bytes` 写入）。
2. 运行对拍与黄金压测验收：
   ```powershell
   cargo test -p tg-core --test nn_parity_test
   cargo run --release -p tg-core --example vad_v2_bench -- . crates/tg-core/src/nn/weights/tgrid-vad-2.0.tgnn
   ```
3. 重新编译 WASM 与前端单文件包：
   ```powershell
   npm run build:wasm
   npm --workspace apps/web run build:singlefile
   ```

### 4.3 微调避坑清单
1. **必须混入负样本**：如果只用人声片段微调，BiGRU 偏置会迅速漂移导致纯音乐/背景杂音重新出现误报；务必保留 ≥25% 纯静音/环境噪声/纯音乐负样本（`vad_tgt = 0`）。
2. **用长窗（6–12 秒）而非 1 秒短切片段**：BiGRU 依赖长程上下文区分持续性音乐与间歇性语音，且 `features_v2` 的 P08 噪声底窗宽为 ±4 s；短于 4 s 的片段容易让噪声底锚点退化。
3. **用教师蒸馏锁住通道 1/2**：自定义语料通常只有语音起止标注（无音素级清阻音/塞音闭塞标注），上述模板中的 `loss_obs` / `loss_cl` 蒸馏项可无损保留原模型的清辅音防切头尾能力。
4. **学习率控制在 `5e-5 ~ 1.5e-4`**：`VadNetV2` 仅 190 KiB，过大学习率（如 `1e-3`）会在 2–3 个 epoch 内覆盖掉原有泛化能力。
