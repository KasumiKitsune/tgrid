import type { VadPosteriorTrack } from '../bridge/types';

export type VadEngineMode = 'neural' | 'classic';
export type VadSensitivityPreset = 'tight' | 'standard' | 'loose' | 'custom';

export interface VadSegment {
  start: number;
  end: number;
}

export interface VadPostprocessParams {
  /** 检测引擎：神经 TGrid-VAD 1.0 或 传统双门限规则 */
  engineMode: VadEngineMode;
  /** 触发阈值（神经：p_vad 起点门限 0..1；规则：动态范围高门限比例） */
  highProbTh: number;
  /** 延展阈值（神经：滞回扩张门限 0..1；规则：动态范围低门限比例） */
  lowProbTh: number;
  /** 清擦音/送气保护门限（p_obstruent >= obsProtectTh 时保持延展，数值越低保护越强） */
  obsProtectTh: number;
  /** 词内塞音闭塞桥接上限（ms），<= 此长度且平均 P(STOP_CL) >= 0.35 的静默自动桥接 */
  maxStopGapMs: number;
  /** 塞音闭塞桥接概率下限，默认 0.35 */
  stopClosureProbTh?: number;
  /** 最短有声时长（ms），短于此时长的瞬态杂音被丢弃 */
  minSpeechMs: number;
  /** 最短停顿 / 合并间隙（ms），短于此时长的内部静默合并为同一语音段 */
  mergeGapMs: number;
  /** 可选内部停顿低谷切分阈值（ms），激活段内连续 >= splitGapMs 的低概率非闭塞低谷将被切开 */
  splitGapMs?: number;
  /** 内部停顿低谷语音概率门限，默认 0.32 */
  valleyProbTh?: number;
  /** 语音段首尾留白（ms） */
  padMs: number;
  /** 经典规则最低能量动态范围（dB），低于此值视为纯平稳底噪 */
  ruleMinDynDb?: number;
}

export interface RuleFeatureTrack {
  hopMs: number;
  frameMs: number;
  originSec: number;
  durationSec: number;
  numFrames: number;
  logE: Float32Array;
  zcr: Float32Array;
  noiseFloorDb: number;
  peakEnergyDb: number;
  /** 归一化至 0..255 的复合人声活跃度包络，供波形底部曲线实时预览 */
  pNorm: Uint8Array;
  /** 升级版经典声学特征（可选字段，保持 100% 向后兼容） */
  speechDb?: Float32Array;
  localSnrDb?: Float32Array;
  voicing?: Float32Array;
  sibilantScore?: Float32Array;
  formantRatioDb?: Float32Array;
  sfm?: Float32Array;
  crestDb?: Float32Array;
  onsetJumpDb?: Float32Array;
  specFlux?: Float32Array;
}

export interface RuleVadStageProgress {
  doneStages: number;
  totalStages: number;
  ratio: number;
}

export interface VadPostprocessContext {
  audioDuration: number;
  audioOffset?: number;
  scopeStart?: number;
  scopeEnd?: number;
}

export type VadPresetConfig = Omit<
  VadPostprocessParams,
  'engineMode' | 'stopClosureProbTh' | 'ruleMinDynDb' | 'splitGapMs' | 'valleyProbTh'
>;

export const VAD_PROB_FRAME_MS_SYMBOL = Symbol.for('tgrid.vad.frameMs');

export const VAD_PRESETS: Record<Exclude<VadSensitivityPreset, 'custom'>, VadPresetConfig> = {
  tight: {
    highProbTh: 0.56,
    lowProbTh: 0.24,
    obsProtectTh: 0.20,
    maxStopGapMs: 120,
    minSpeechMs: 80,
    mergeGapMs: 120,
    padMs: 15
  },
  standard: {
    highProbTh: 0.44,
    lowProbTh: 0.16,
    obsProtectTh: 0.12,
    maxStopGapMs: 160,
    minSpeechMs: 60,
    mergeGapMs: 180,
    padMs: 25
  },
  loose: {
    highProbTh: 0.30,
    lowProbTh: 0.10,
    obsProtectTh: 0.08,
    maxStopGapMs: 200,
    minSpeechMs: 40,
    mergeGapMs: 280,
    padMs: 40
  }
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

export function createDefaultVadParams(
  preset: Exclude<VadSensitivityPreset, 'custom'> = 'standard',
  engineMode: VadEngineMode = 'neural'
): VadPostprocessParams {
  return {
    engineMode,
    ...VAD_PRESETS[preset],
    stopClosureProbTh: 0.35,
    ruleMinDynDb: 4.5
  };
}

export function applyVadPreset(
  current: VadPostprocessParams,
  preset: Exclude<VadSensitivityPreset, 'custom'>
): VadPostprocessParams {
  return {
    ...current,
    ...VAD_PRESETS[preset]
  };
}

export function detectVadPreset(params: VadPostprocessParams): VadSensitivityPreset {
  const keys: Array<Exclude<VadSensitivityPreset, 'custom'>> = ['tight', 'standard', 'loose'];
  for (const key of keys) {
    const p = VAD_PRESETS[key];
    const sameCore =
      Math.abs(params.highProbTh - p.highProbTh) < 1e-4 &&
      Math.abs(params.lowProbTh - p.lowProbTh) < 1e-4 &&
      Math.abs(params.minSpeechMs - p.minSpeechMs) < 0.5 &&
      Math.abs(params.mergeGapMs - p.mergeGapMs) < 0.5 &&
      Math.abs(params.padMs - p.padMs) < 0.5;
    if (!sameCore) continue;
    if (params.engineMode === 'classic') return key;
    if (
      Math.abs(params.obsProtectTh - p.obsProtectTh) < 1e-4 &&
      Math.abs(params.maxStopGapMs - p.maxStopGapMs) < 0.5
    ) {
      return key;
    }
  }
  return 'custom';
}

function nextPow2(v: number): number {
  let p = 64;
  while (p < v) p <<= 1;
  return p;
}

function fftRadix2InPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wCos = Math.cos(ang);
    const wSin = Math.sin(ang);
    for (let start = 0; start < n; start += len) {
      let wr = 1.0;
      let wi = 0.0;
      for (let k = 0; k < half; k++) {
        const u = start + k;
        const v = u + half;
        const vr = re[v] * wr - im[v] * wi;
        const vi = re[v] * wi + im[v] * wr;
        const ur = re[u];
        const ui = im[u];
        re[u] = ur + vr;
        im[u] = ui + vi;
        re[v] = ur - vr;
        im[v] = ui - vi;
        const nwr = wr * wCos - wi * wSin;
        wi = wr * wSin + wi * wCos;
        wr = nwr;
      }
    }
  }
}

function quantileSorted(sorted: Float32Array, q: number): number {
  if (sorted.length === 0) return -100;
  const idx = clamp(Math.floor((sorted.length - 1) * q), 0, sorted.length - 1);
  return sorted[idx];
}

export function tagProbCurveFrameMs(curve: Uint8Array, frameMs: number): void {
  try {
    Object.defineProperty(curve, VAD_PROB_FRAME_MS_SYMBOL, {
      value: frameMs,
      enumerable: false,
      configurable: true
    });
  } catch {
    // Ignore if frozen or non-extensible
  }
}

export function extractRuleFeatureTrack(
  mono: Float32Array,
  sampleRate: number,
  originSec = 0,
  frameMs = 20,
  hopMs = 10,
  onProgress?: (progress: RuleVadStageProgress) => void
): RuleFeatureTrack {
  const safeOrigin = Number.isFinite(originSec) ? originSec : 0;
  const safeFrameMs = Number.isFinite(frameMs) && frameMs > 0 ? frameMs : 20;
  const safeHopMs = Number.isFinite(hopMs) && hopMs > 0 ? hopMs : 10;
  if (mono.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    const emptyNorm = new Uint8Array(0);
    tagProbCurveFrameMs(emptyNorm, safeFrameMs);
    return {
      hopMs: safeHopMs,
      frameMs: safeFrameMs,
      originSec: safeOrigin,
      durationSec: 0,
      numFrames: 0,
      logE: new Float32Array(0),
      zcr: new Float32Array(0),
      noiseFloorDb: -100,
      peakEnergyDb: -100,
      pNorm: emptyNorm
    };
  }

  const durationSec = mono.length / sampleRate;
  const winLen = Math.max(16, Math.round((safeFrameMs / 1000) * sampleRate));
  const hopLen = Math.max(8, Math.round((safeHopMs / 1000) * sampleRate));
  if (mono.length < winLen) {
    const emptyNorm = new Uint8Array(0);
    tagProbCurveFrameMs(emptyNorm, safeFrameMs);
    return {
      hopMs: safeHopMs,
      frameMs: safeFrameMs,
      originSec: safeOrigin,
      durationSec,
      numFrames: 0,
      logE: new Float32Array(0),
      zcr: new Float32Array(0),
      noiseFloorDb: -100,
      peakEnergyDb: -100,
      pNorm: emptyNorm
    };
  }

  const numFrames = Math.floor((mono.length - winLen) / hopLen) + 1;
  const logE = new Float32Array(numFrames);
  const zcr = new Float32Array(numFrames);
  const speechDb = new Float32Array(numFrames);
  const eLowArr = new Float32Array(numFrames);
  const eFormantArr = new Float32Array(numFrames);
  const eSibArr = new Float32Array(numFrames);
  const formantRatioDb = new Float32Array(numFrames);
  const sfm = new Float32Array(numFrames);
  const crestDb = new Float32Array(numFrames);
  const onsetJumpDb = new Float32Array(numFrames);
  const voicing = new Float32Array(numFrames);
  const specFlux = new Float32Array(numFrames);

  const nFft = Math.max(256, nextPow2(winLen));
  const halfFft = nFft >> 1;
  const df = sampleRate / nFft;
  const nyq = 0.5 * sampleRate;

  const hann = new Float32Array(winLen);
  let hannPow = 0;
  for (let i = 0; i < winLen; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, winLen - 1)));
    hann[i] = w;
    hannPow += w * w;
  }
  const specScale = 1.0 / Math.max(1e-9, nFft * hannPow);

  const kSub1 = Math.min(halfFft, Math.max(1, Math.floor(110 / df)));
  const kLow0 = Math.max(1, Math.ceil(115 / df));
  const kLow1 = Math.min(halfFft, Math.floor(420 / df));
  const kForm0 = Math.max(1, Math.ceil(360 / df));
  const kForm1 = Math.min(halfFft, Math.floor(Math.min(3500, 0.46 * sampleRate) / df));
  const kSib0 = Math.max(1, Math.ceil(Math.min(2400, 0.35 * sampleRate) / df));
  const kSib1 = Math.min(halfFft, Math.floor(Math.min(7600, 0.48 * sampleRate) / df));
  const kFlat0 = Math.max(1, Math.ceil(220 / df));
  const kFlat1 = Math.min(halfFft, Math.floor(Math.min(6000, 0.47 * sampleRate) / df));

  const bandEdges = [180, 340, 600, 1020, 1680, 2600, 3900, 5600, 7500].map((hz) =>
    clamp(Math.round(Math.min(hz, nyq * 0.95) / df), 1, halfFft)
  );
  const prevBands = new Float32Array(8);
  const curBands = new Float32Array(8);

  const fftRe = new Float32Array(nFft);
  const fftIm = new Float32Array(nFft);
  const pEven = new Float32Array(halfFft + 1);
  const pOdd = new Float32Array(halfFft + 1);

  // 1. Time-domain per-frame local DC removal + high-pass ZCR + 4-subframe crest factor
  const qLen = Math.max(4, winLen >> 2);
  for (let f = 0; f < numFrames; f++) {
    const base = f * hopLen;
    let mean = 0;
    for (let i = 0; i < winLen; i++) {
      const v = mono[base + i];
      mean += Number.isFinite(v) ? v : 0;
    }
    mean /= winLen;

    let sumSq = 0;
    let crossings = 0;
    let prevRaw = (Number.isFinite(mono[base]) ? mono[base] : 0) - mean;
    let prevHp = 0;
    sumSq += prevRaw * prevRaw;

    let maxSubSq = 0;
    for (let q = 0; q < 4; q++) {
      const qs = q * qLen;
      const qe = q === 3 ? winLen : (q + 1) * qLen;
      let subSq = 0;
      for (let i = qs; i < qe; i++) {
        const curRaw = (Number.isFinite(mono[base + i]) ? mono[base + i] : 0) - mean;
        if (i > 0) {
          sumSq += curRaw * curRaw;
          const curHp = curRaw - 0.82 * prevRaw;
          if (i > 1 && ((prevHp >= 0 && curHp < 0) || (prevHp < 0 && curHp >= 0))) crossings++;
          prevHp = curHp;
          prevRaw = curRaw;
        }
        subSq += curRaw * curRaw;
      }
      const subMean = subSq / Math.max(1, qe - qs);
      if (subMean > maxSubSq) maxSubSq = subMean;
    }

    const meanSq = sumSq / winLen;
    logE[f] = 10 * Math.log10(meanSq + 1e-10);
    zcr[f] = crossings / Math.max(1, winLen - 2);
    crestDb[f] = 10 * Math.log10((maxSubSq + 1e-12) / (meanSq + 1e-12));
  }
  onProgress?.({ doneStages: 1, totalStages: 5, ratio: 0.2 });

  // 2. Paired Real-FFT spectral band extraction
  const storeSpec = (fIdx: number, spec: Float32Array) => {
    let sSub = 0;
    for (let k = 1; k <= kSub1; k++) sSub += spec[k];
    let sLow = 0;
    for (let k = kLow0; k <= kLow1; k++) sLow += spec[k];
    let sForm = 0;
    for (let k = kForm0; k <= kForm1; k++) sForm += spec[k];
    let sSib = 0;
    for (let k = kSib0; k <= kSib1; k++) sSib += spec[k];

    let logSum = 0;
    let ariSum = 0;
    const nFlat = Math.max(1, kFlat1 - kFlat0 + 1);
    for (let k = kFlat0; k <= kFlat1; k++) {
      const p = spec[k] + 1e-14;
      logSum += Math.log(p);
      ariSum += p;
    }
    sfm[fIdx] = clamp(Math.exp(logSum / nFlat) / Math.max(1e-14, ariSum / nFlat), 0, 1);

    const dSub = 10 * Math.log10(sSub + 1e-10);
    const dLow = 10 * Math.log10(sLow + 1e-10);
    const dForm = 10 * Math.log10(sForm + 1e-10);
    const dSib = 10 * Math.log10(sSib + 1e-10);
    eLowArr[fIdx] = dLow;
    eFormantArr[fIdx] = dForm;
    eSibArr[fIdx] = dSib;
    formantRatioDb[fIdx] = Math.max(dForm, dSib + 3.0) - Math.max(dLow, dSub);
    speechDb[fIdx] = 10 * Math.log10(sLow * 0.55 + sForm + sSib * 2.2 + 1e-10);

    let fluxAcc = 0;
    for (let b = 0; b < 8; b++) {
      let bs = 0;
      const b0 = bandEdges[b];
      const b1 = Math.max(b0, bandEdges[b + 1]);
      for (let k = b0; k <= b1; k++) bs += spec[k];
      curBands[b] = 10 * Math.log10(bs + 1e-10);
      if (fIdx > 0) {
        const diff = curBands[b] - prevBands[b];
        fluxAcc += diff * diff;
      }
      prevBands[b] = curBands[b];
    }
    specFlux[fIdx] = Math.sqrt(fluxAcc / 8);
  };

  const fftMidFrame = numFrames >= 200 ? (numFrames >> 1) & ~1 : -1;
  for (let f = 0; f < numFrames; f += 2) {
    const hasOdd = f + 1 < numFrames;
    fftRe.fill(0);
    fftIm.fill(0);

    const b0 = f * hopLen;
    let m0 = 0;
    for (let i = 0; i < winLen; i++) m0 += Number.isFinite(mono[b0 + i]) ? mono[b0 + i] : 0;
    m0 /= winLen;
    for (let i = 0; i < winLen; i++) {
      const v = (Number.isFinite(mono[b0 + i]) ? mono[b0 + i] : 0) - m0;
      fftRe[i] = v * hann[i];
    }

    if (hasOdd) {
      const b1 = (f + 1) * hopLen;
      let m1 = 0;
      for (let i = 0; i < winLen; i++) m1 += Number.isFinite(mono[b1 + i]) ? mono[b1 + i] : 0;
      m1 /= winLen;
      for (let i = 0; i < winLen; i++) {
        const v = (Number.isFinite(mono[b1 + i]) ? mono[b1 + i] : 0) - m1;
        fftIm[i] = v * hann[i];
      }
    }

    fftRadix2InPlace(fftRe, fftIm);

    pEven[0] = fftRe[0] * fftRe[0] * specScale;
    pOdd[0] = fftIm[0] * fftIm[0] * specScale;
    pEven[halfFft] = fftRe[halfFft] * fftRe[halfFft] * specScale;
    pOdd[halfFft] = fftIm[halfFft] * fftIm[halfFft] * specScale;
    for (let k = 1; k < halfFft; k++) {
      const kp = nFft - k;
      const rk = fftRe[k]; const ik = fftIm[k];
      const rkp = fftRe[kp]; const ikp = fftIm[kp];
      const a0 = rk + rkp; const c0 = ik - ikp;
      pEven[k] = 0.5 * (a0 * a0 + c0 * c0) * specScale;
      if (hasOdd) {
        const a1 = ik + ikp; const c1 = rk - rkp;
        pOdd[k] = 0.5 * (a1 * a1 + c1 * c1) * specScale;
      }
    }

    storeSpec(f, pEven);
    if (hasOdd) storeSpec(f + 1, pOdd);
    if (f === fftMidFrame) {
      onProgress?.({ doneStages: 1, totalStages: 5, ratio: 0.38 });
    }
  }
  onProgress?.({ doneStages: 2, totalStages: 5, ratio: 0.55 });

  // 3. Adaptive sliding local noise/BGM floor + global anchor
  const sortedSp = Float32Array.from(speechDb).sort();
  const globalP10 = quantileSorted(sortedSp, 0.10);
  const globalP12 = quantileSorted(sortedSp, 0.12);
  const globalP30 = quantileSorted(sortedSp, 0.30);
  const globalP95 = quantileSorted(sortedSp, 0.95);
  // Continuous loud background bed (e.g., BGM or steady street noise) with foreground speech above it:
  // anchor floor to 32nd percentile of local window (median of musical bed rather than inter-beat troughs!)
  const continuousLoudBedWithFg = globalP10 > -45.5 && globalP95 - globalP30 >= 12.0;
  const floorQuantile = continuousLoudBedWithFg ? 0.32 : 0.15;
  const floorCapMax = continuousLoudBedWithFg
    ? Math.max(globalP30 + 2.5, globalP95 - 14.0)
    : Math.max(globalP12 + 7.5, globalP95 - 22.0);

  const sortedRawE = Float32Array.from(logE).sort();
  const noiseFloorDb = quantileSorted(sortedRawE, 0.15);
  const peakEnergyDb = quantileSorted(sortedRawE, 0.95);

  const localSnrDb = new Float32Array(numFrames);
  const halfWinF = Math.min(280, Math.max(40, Math.round(2800 / safeHopMs)));
  const strideF = 10;
  const anchorFrames: number[] = [];
  const anchorFloors: number[] = [];
  const scratch = new Float32Array(Math.ceil((2 * halfWinF + 1) / 3) + 2);
  for (let c = 0; c < numFrames; c += strideF) {
    const lo = Math.max(0, c - halfWinF);
    const hi = Math.min(numFrames - 1, c + halfWinF);
    let n = 0;
    for (let k = lo; k <= hi; k += 3) {
      scratch[n++] = speechDb[k];
    }
    const sub = scratch.subarray(0, n).slice().sort();
    const locQ = sub[Math.floor((n - 1) * floorQuantile)];
    anchorFrames.push(c);
    anchorFloors.push(Math.min(locQ, floorCapMax));
  }
  for (let f = 0; f < numFrames; f++) {
    const idx = Math.min(anchorFrames.length - 1, Math.floor(f / strideF));
    const idxNext = Math.min(anchorFrames.length - 1, idx + 1);
    const alpha = idxNext > idx ? (f - anchorFrames[idx]) / (anchorFrames[idxNext] - anchorFrames[idx]) : 0;
    const locFloor = anchorFloors[idx] * (1 - alpha) + anchorFloors[idxNext] * alpha;
    localSnrDb[f] = speechDb[f] - locFloor;
  }
  onProgress?.({ doneStages: 3, totalStages: 5, ratio: 0.72 });

  // 4. Fast 4 kHz downsampled normalized autocorrelation voicing (80..420 Hz)
  const decim = Math.max(1, Math.round(sampleRate / 4000));
  const fd = sampleRate / decim;
  const acWin = Math.max(28, Math.round(0.026 * fd));
  const tauMin = Math.max(2, Math.floor(fd / 420));
  const tauMax = Math.min(acWin - 4, Math.ceil(fd / 80));
  const uBuf = new Float32Array(acWin);

  for (let f = 0; f < numFrames; f++) {
    if (localSnrDb[f] < 2.0 || speechDb[f] < -62 || (speechDb[f] < -35 && formantRatioDb[f] < -10.5)) {
      voicing[f] = 0;
      continue;
    }
    const center = f * hopLen + (winLen >> 1);
    const start = center - ((acWin * decim) >> 1);
    let uMean = 0;
    for (let i = 0; i < acWin; i++) {
      let acc = 0;
      const bs = start + i * decim;
      for (let d = 0; d < decim; d++) {
        const idx = bs + d;
        if (idx >= 0 && idx < mono.length && Number.isFinite(mono[idx])) acc += mono[idx];
      }
      const v = acc / decim;
      uBuf[i] = v;
      uMean += v;
    }
    uMean /= acWin;
    let totE = 0;
    for (let i = 0; i < acWin; i++) {
      uBuf[i] -= uMean;
      totE += uBuf[i] * uBuf[i];
    }
    if (totE < 1e-11 || tauMin > tauMax) {
      voicing[f] = 0;
      continue;
    }
    let rMax = 0;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      const len = acWin - tau;
      let num = 0;
      let e1 = 0;
      let e2 = 0;
      for (let i = 0; i < len; i++) {
        const a = uBuf[i];
        const b = uBuf[i + tau];
        num += a * b;
        e1 += a * a;
        e2 += b * b;
      }
      const r = num / Math.sqrt(e1 * e2 + 1e-12);
      if (r > rMax) rMax = r;
    }
    voicing[f] = clamp((rMax - 0.35) / 0.40, 0, 1);
  }
  onProgress?.({ doneStages: 4, totalStages: 5, ratio: 0.9 });

  // 5. Dedicated anterior sibilant score ('嘘': zcr >= 0.41 & sibTilt >= 11.5 dB -> rejects oral breaths & sniffs!)
  const sibilantScore = new Float32Array(numFrames);
  const pNorm = new Uint8Array(numFrames);
  tagProbCurveFrameMs(pNorm, safeFrameMs);

  for (let f = 0; f < numFrames; f++) {
    const fBack = Math.max(0, f - 3);
    onsetJumpDb[f] = speechDb[f] - speechDb[fBack];

    const sibTilt = eSibArr[f] - Math.max(eLowArr[f], -75);
    const sibOverForm = eSibArr[f] - Math.max(eFormantArr[f] - 4.5, -75);
    if (
      crestDb[f] < 3.45 &&
      localSnrDb[f] >= 3.8 &&
      speechDb[f] >= -52.0 &&
      sibTilt >= 11.5 &&
      sibOverForm >= 0.5 &&
      zcr[f] >= 0.41
    ) {
      sibilantScore[f] = clamp(((sibTilt - 9.5) / 10.0) * ((localSnrDb[f] - 2.5) / 6.5), 0, 1);
    }

    const snrNorm = clamp(localSnrDb[f] / 18.0, 0, 1);
    const comp = clamp(0.45 * snrNorm + 0.40 * voicing[f] + 0.35 * sibilantScore[f], 0, 1);
    pNorm[f] = Math.round(comp * 255);
  }
  onProgress?.({ doneStages: 5, totalStages: 5, ratio: 1 });

  return {
    hopMs: safeHopMs,
    frameMs: safeFrameMs,
    originSec: safeOrigin,
    durationSec,
    numFrames,
    logE,
    zcr,
    noiseFloorDb,
    peakEnergyDb,
    pNorm,
    speechDb,
    localSnrDb,
    voicing,
    sibilantScore,
    formantRatioDb,
    sfm,
    crestDb,
    onsetJumpDb,
    specFlux
  };
}

/**
 * 与 Rust `apply_vad_frame_and_hop` 完全一致的帧长平滑与帧移池化：
 * 默认 `frameMs = 20, hopMs = 10` 时为零开销恒等变换。
 */
export function applyPosteriorFrameAndHop(
  track: VadPosteriorTrack,
  frameMs = 20,
  hopMs = 10
): VadPosteriorTrack {
  const n = track.numFrames;
  if (n <= 0) return track;
  const baseHopMs = Number.isFinite(track.hopMs) && track.hopMs > 0 ? track.hopMs : 10;
  const safeFrameMs = Number.isFinite(frameMs) && frameMs > 0 ? clamp(frameMs, 10, 200) : 20;
  const safeHopMs = Number.isFinite(hopMs) && hopMs > 0 ? clamp(hopMs, baseHopMs, 100) : baseHopMs;
  const smoothRad = safeFrameMs > 25 ? Math.round((safeFrameMs - 20) / 20) : 0;
  const stride = Math.max(1, Math.round(safeHopMs / baseHopMs));

  if (smoothRad === 0 && stride === 1) {
    return track;
  }

  const smoothAndPool = (src: Uint8Array): Uint8Array => {
    let smoothed = src;
    if (smoothRad > 0) {
      smoothed = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const lo = Math.max(0, i - smoothRad);
        const hi = Math.min(n - 1, i + smoothRad);
        let sum = 0;
        for (let k = lo; k <= hi; k++) sum += src[k];
        smoothed[i] = Math.round(sum / (hi - lo + 1));
      }
    }
    if (stride === 1) return smoothed;
    const outLen = Math.ceil(n / stride);
    const pooled = new Uint8Array(outLen);
    for (let blk = 0; blk < outLen; blk++) {
      const lo = blk * stride;
      const hi = Math.min(n, lo + stride);
      let sum = 0;
      for (let k = lo; k < hi; k++) sum += smoothed[k];
      pooled[blk] = Math.round(sum / Math.max(1, hi - lo));
    }
    return pooled;
  };

  const pVad = smoothAndPool(track.pVad);
  const pObstruent = smoothAndPool(track.pObstruent);
  const pStopCl = smoothAndPool(track.pStopCl);
  return {
    hopMs: stride * baseHopMs,
    originSec: track.originSec,
    numFrames: pVad.length,
    pVad,
    pObstruent,
    pStopCl
  };
}

/**
 * 与 Rust `split_internal_vad_valleys` 完全对齐的激活段内部停顿低谷切分：
 * 将持续时长 `>= splitGapSec` 的低概率且非塞音闭塞静默低谷断开。
 */
function splitInternalVadValleys(
  active: Uint8Array,
  isValley: (localIdx: number) => boolean,
  stepSec: number,
  splitGapSec: number
): void {
  const n = active.length;
  if (
    n < 2 ||
    !Number.isFinite(stepSec) ||
    stepSec <= 0 ||
    !Number.isFinite(splitGapSec) ||
    splitGapSec <= 0
  ) {
    return;
  }
  const minValleyFrames = Math.max(1, Math.ceil(splitGapSec / stepSec - 1e-9));
  let i = 0;
  while (i < n) {
    if (active[i] === 0) {
      i++;
      continue;
    }
    const runStart = i;
    while (i < n && active[i] === 1) i++;
    const runEnd = i;
    if (runEnd - runStart <= minValleyFrames) continue;

    let hasNonValley = false;
    for (let k = runStart; k < runEnd; k++) {
      if (!isValley(k)) {
        hasNonValley = true;
        break;
      }
    }
    if (!hasNonValley) continue;

    let f = runStart;
    while (f < runEnd) {
      if (isValley(f)) {
        const vStart = f;
        while (f < runEnd && isValley(f)) f++;
        const vEnd = f;
        if (vEnd - vStart >= minValleyFrames) {
          for (let k = vStart; k < vEnd; k++) {
            active[k] = 0;
          }
        }
      } else {
        f++;
      }
    }
  }
}

function resolveEffectiveDocScope(ctx: VadPostprocessContext): {
  audioOffset: number;
  effDocStart: number;
  effDocEnd: number;
  winAudioStart: number;
  winAudioEnd: number;
} | null {
  if (!Number.isFinite(ctx.audioDuration) || ctx.audioDuration <= 0) return null;
  const audioOffset = Number.isFinite(ctx.audioOffset ?? 0) ? (ctx.audioOffset ?? 0) : 0;
  const docAudioMin = audioOffset;
  const docAudioMax = audioOffset + ctx.audioDuration;
  const effDocStart =
    ctx.scopeStart !== undefined && Number.isFinite(ctx.scopeStart)
      ? Math.max(docAudioMin, ctx.scopeStart)
      : docAudioMin;
  const effDocEnd =
    ctx.scopeEnd !== undefined && Number.isFinite(ctx.scopeEnd)
      ? Math.min(docAudioMax, ctx.scopeEnd)
      : docAudioMax;
  if (effDocEnd <= effDocStart + 1e-6) return null;
  return {
    audioOffset,
    effDocStart,
    effDocEnd,
    winAudioStart: effDocStart - audioOffset,
    winAudioEnd: effDocEnd - audioOffset
  };
}

function finalizeRunsInDocScope(
  rawDocSegments: VadSegment[],
  effDocStart: number,
  effDocEnd: number,
  params: VadPostprocessParams
): VadSegment[] {
  if (rawDocSegments.length === 0) return [];
  const rawMergeGapMs = Math.max(0, finiteOr(params.mergeGapMs, 180));
  const splitGapMs =
    params.splitGapMs !== undefined && Number.isFinite(params.splitGapMs) && params.splitGapMs > 0
      ? params.splitGapMs
      : 0;
  const effMergeGapMs = splitGapMs > 0 ? Math.min(rawMergeGapMs, splitGapMs) : rawMergeGapMs;
  const mergeGapSec = effMergeGapMs / 1000;
  const minSpeechSec = Math.max(0, finiteOr(params.minSpeechMs, 60)) / 1000;
  const padSec = Math.max(0, finiteOr(params.padMs, 25)) / 1000;

  const merged: VadSegment[] = [];
  for (const seg of rawDocSegments) {
    if (!Number.isFinite(seg.start) || !Number.isFinite(seg.end) || seg.end <= seg.start) continue;
    const prev = merged[merged.length - 1];
    if (prev && seg.start - prev.end < mergeGapSec - 1e-9) {
      prev.end = Math.max(prev.end, seg.end);
    } else {
      merged.push({ start: seg.start, end: seg.end });
    }
  }

  const filtered = merged.filter((seg) => seg.end - seg.start >= minSpeechSec - 1e-9);
  if (filtered.length === 0) return [];

  const padded: VadSegment[] = [];
  for (let i = 0; i < filtered.length; i++) {
    const seg = filtered[i];
    let start = clamp(seg.start - padSec, effDocStart, effDocEnd);
    const end = clamp(seg.end + padSec, effDocStart, effDocEnd);
    if (end <= start + 1e-6) continue;
    const prev = padded[padded.length - 1];
    if (prev && start <= prev.end) {
      const gapMid =
        i > 0
          ? clamp(0.5 * (filtered[i - 1].end + seg.start), prev.start, end)
          : clamp(0.5 * (prev.end + start), prev.start, end);
      prev.end = clamp(Math.min(prev.end, gapMid), prev.start, end);
      start = clamp(Math.max(start, prev.end), prev.end, end);
    }
    if (end > start + 1e-6) {
      padded.push({ start, end });
    }
  }

  return padded.filter((s) => s.end - s.start > 1e-6);
}

export function postprocessNeuralTrack(
  track: VadPosteriorTrack,
  params: VadPostprocessParams,
  ctx: VadPostprocessContext
): VadSegment[] {
  if (!track || track.numFrames <= 0 || track.pVad.length === 0) return [];
  const scope = resolveEffectiveDocScope(ctx);
  if (!scope) return [];

  const hopSec = (Number.isFinite(track.hopMs) && track.hopMs > 0 ? track.hopMs : 10) / 1000;
  const fStart = clamp(
    Math.floor((scope.winAudioStart - track.originSec) / hopSec + 1e-6),
    0,
    track.numFrames
  );
  const fEnd = clamp(
    Math.ceil((scope.winAudioEnd - track.originSec) / hopSec - 1e-6),
    fStart,
    track.numFrames
  );
  const len = fEnd - fStart;
  if (len <= 0) return [];

  const highProb = clamp(finiteOr(params.highProbTh, 0.44), 0.01, 0.99);
  const lowProb = clamp(Math.min(finiteOr(params.lowProbTh, 0.16), highProb), 0.01, highProb);
  const obsProb = clamp(finiteOr(params.obsProtectTh, 0.12), 0.01, 1.0);

  const hiQ = Math.round(highProb * 255);
  const loQ = Math.round(lowProb * 255);
  const obsQ = Math.round(obsProb * 255);
  const useObsProtect = obsProb < 0.995;

  const pVad = track.pVad;
  const pObs = track.pObstruent;
  const pStop = track.pStopCl;

  const active = new Uint8Array(len);

  for (let i = 0; i < len; i++) {
    const gf = fStart + i;
    if (pVad[gf] < hiQ || active[i]) continue;
    active[i] = 1;

    for (let l = i - 1; l >= 0 && !active[l]; l--) {
      const gl = fStart + l;
      if (pVad[gl] >= loQ || (useObsProtect && pObs[gl] >= obsQ)) {
        active[l] = 1;
      } else {
        break;
      }
    }
    for (let r = i + 1; r < len && !active[r]; r++) {
      const gr = fStart + r;
      if (pVad[gr] >= loQ || (useObsProtect && pObs[gr] >= obsQ)) {
        active[r] = 1;
      } else {
        break;
      }
    }
  }

  const splitGapSec =
    params.splitGapMs !== undefined && Number.isFinite(params.splitGapMs) && params.splitGapMs > 0
      ? params.splitGapMs / 1000
      : 0;
  const rawMaxStopMs = Math.max(0, finiteOr(params.maxStopGapMs, 160));
  const effMaxStopMs =
    splitGapSec > 0 ? Math.min(rawMaxStopMs, splitGapSec * 1000 * 0.99) : rawMaxStopMs;
  const maxStopGapFrames =
    splitGapSec > 0
      ? Math.max(0, Math.floor(effMaxStopMs / (hopSec * 1000) + 1e-6))
      : Math.max(0, Math.round(effMaxStopMs / (hopSec * 1000)));
  const stopClThQ = clamp(finiteOr(params.stopClosureProbTh, 0.35), 0.05, 0.99) * 255;

  if (maxStopGapFrames > 0) {
    let i = 0;
    while (i < len) {
      if (!active[i]) {
        const gStart = i;
        while (i < len && !active[i]) i++;
        const gEnd = i;
        const gap = gEnd - gStart;
        if (gStart > 0 && gEnd < len && gap <= maxStopGapFrames) {
          let sumStop = 0;
          for (let k = gStart; k < gEnd; k++) {
            sumStop += pStop[fStart + k];
          }
          if (sumStop / gap >= stopClThQ) {
            for (let k = gStart; k < gEnd; k++) {
              active[k] = 1;
            }
          }
        }
      } else {
        i++;
      }
    }
  }

  if (splitGapSec > 0) {
    const valleyThQ = clamp(finiteOr(params.valleyProbTh, 0.32), 0.01, 0.99) * 255;
    splitInternalVadValleys(
      active,
      (localIdx) => {
        const gf = fStart + localIdx;
        return pVad[gf] < valleyThQ && pStop[gf] < stopClThQ;
      },
      hopSec,
      splitGapSec
    );
  }

  const rawDoc: VadSegment[] = [];
  let inRun = false;
  let runStart = 0;
  for (let i = 0; i <= len; i++) {
    const on = i < len && active[i] === 1;
    if (on && !inRun) {
      inRun = true;
      runStart = i;
    } else if (!on && inRun) {
      inRun = false;
      const t0 = Math.max(
        scope.effDocStart,
        track.originSec + (fStart + runStart) * hopSec + scope.audioOffset
      );
      const t1 = Math.min(
        scope.effDocEnd,
        track.originSec + (fStart + i) * hopSec + scope.audioOffset
      );
      if (t1 > t0 + 1e-6) {
        rawDoc.push({ start: t0, end: t1 });
      }
    }
  }

  return finalizeRunsInDocScope(rawDoc, scope.effDocStart, scope.effDocEnd, params);
}

export function postprocessRuleTrack(
  track: RuleFeatureTrack,
  params: VadPostprocessParams,
  ctx: VadPostprocessContext
): VadSegment[] {
  if (!track || track.numFrames <= 0 || track.logE.length === 0) return [];
  const scope = resolveEffectiveDocScope(ctx);
  if (!scope) return [];

  const hopSec = (Number.isFinite(track.hopMs) && track.hopMs > 0 ? track.hopMs : 10) / 1000;
  const winSec = (Number.isFinite(track.frameMs) && track.frameMs > 0 ? track.frameMs : 20) / 1000;
  const halfOverhangSec = 0.5 * Math.max(0, winSec - hopSec);
  const fStart = clamp(
    Math.floor((scope.winAudioStart - track.originSec) / hopSec + 1e-6),
    0,
    track.numFrames
  );
  const fEnd = clamp(
    Math.ceil((scope.winAudioEnd - track.originSec) / hopSec - 1e-6),
    fStart,
    track.numFrames
  );
  const len = fEnd - fStart;
  if (len <= 0) return [];

  const minDyn = Math.max(0, finiteOr(params.ruleMinDynDb, 4.5));

  const hasRichDsp =
    Boolean(track.localSnrDb) &&
    Boolean(track.voicing) &&
    Boolean(track.sibilantScore) &&
    Boolean(track.formantRatioDb) &&
    Boolean(track.crestDb) &&
    Boolean(track.speechDb);

  // Legacy path if caller constructs bare synthetic RuleFeatureTrack
  if (!hasRichDsp) {
    const logE = track.logE;
    const zcr = track.zcr;
    let noiseFloor = track.noiseFloorDb;
    let peakEnergy = track.peakEnergyDb;
    if (len >= 20 && (fStart > 0 || fEnd < track.numFrames)) {
      const localSorted = Float32Array.from(logE.subarray(fStart, fEnd)).sort();
      const localFloor = localSorted[Math.floor((len - 1) * 0.15)];
      const localPeak = localSorted[Math.floor((len - 1) * 0.95)];
      if (localPeak - localFloor >= minDyn) {
        noiseFloor = localFloor;
        peakEnergy = localPeak;
      }
    }
    const dyn = peakEnergy - noiseFloor;
    if (!Number.isFinite(dyn) || dyn < minDyn) return [];

    const highRatio = clamp(finiteOr(params.highProbTh, 0.44), 0.08, 0.92);
    const lowRatio = clamp(Math.min(finiteOr(params.lowProbTh, 0.16), highRatio), 0.04, highRatio);
    const highTh = noiseFloor + clamp(dyn * highRatio, 4.5, 22.0);
    const lowTh = Math.min(highTh, noiseFloor + clamp(dyn * lowRatio, 2.0, 12.0));

    let noiseZcrSum = 0;
    let noiseZcrCount = 0;
    for (let i = 0; i < len; i++) {
      const gf = fStart + i;
      if (logE[gf] <= lowTh) {
        noiseZcrSum += zcr[gf];
        noiseZcrCount++;
      }
    }
    const baseZcr = noiseZcrCount > 0 ? noiseZcrSum / noiseZcrCount : 0.08;
    const zcrTh = clamp(baseZcr * 1.8 + 0.06, 0.18, 0.45);
    const zcrEnergyFloor = noiseFloor + 2.0;

    const active = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      const gf = fStart + i;
      if (logE[gf] < highTh || active[i]) continue;
      active[i] = 1;
      for (let l = i - 1; l >= 0 && !active[l]; l--) {
        const gl = fStart + l;
        if (logE[gl] >= lowTh || (logE[gl] >= zcrEnergyFloor && zcr[gl] >= zcrTh)) active[l] = 1;
        else break;
      }
      for (let r = i + 1; r < len && !active[r]; r++) {
        const gr = fStart + r;
        if (logE[gr] >= lowTh || (logE[gr] >= zcrEnergyFloor && zcr[gr] >= zcrTh)) active[r] = 1;
        else break;
      }
    }

    const rawDoc: VadSegment[] = [];
    let inRun = false;
    let runStart = 0;
    for (let i = 0; i <= len; i++) {
      const on = i < len && active[i] === 1;
      if (on && !inRun) {
        inRun = true;
        runStart = i;
      } else if (!on && inRun) {
        inRun = false;
        const t0 = Math.max(
          scope.effDocStart,
          track.originSec + (fStart + runStart) * hopSec + halfOverhangSec + scope.audioOffset
        );
        const t1 = Math.min(
          scope.effDocEnd,
          track.originSec + (fStart + i) * hopSec + halfOverhangSec + scope.audioOffset
        );
        if (t1 > t0 + 1e-6) rawDoc.push({ start: t0, end: t1 });
      }
    }
    return finalizeRunsInDocScope(rawDoc, scope.effDocStart, scope.effDocEnd, params);
  }

  // Calibrated Spectral-Periodicity-Prosody Classic VAD (Round 4 Pareto)
  const spDb = track.speechDb!;
  const snr = track.localSnrDb!;
  const vox = track.voicing!;
  const sib = track.sibilantScore!;
  const fRatio = track.formantRatioDb!;
  const sfm = track.sfm!;
  const crest = track.crestDb!;
  const jump = track.onsetJumpDb!;
  const zcr = track.zcr;

  const sortedSnr = Float32Array.from(snr.subarray(fStart, fEnd)).sort();
  const p96Snr = quantileSorted(sortedSnr, 0.96);
  const top5Snr = sortedSnr.length > 0 ? sortedSnr[Math.max(0, sortedSnr.length - 5)] : -100;
  const dynSnr = Math.max(p96Snr, top5Snr);
  if (!Number.isFinite(dynSnr) || dynSnr < minDyn) return [];

  const sortedSp = Float32Array.from(spDb.subarray(fStart, fEnd)).sort();
  const p10Sp = quantileSorted(sortedSp, 0.10);
  const p30Sp = quantileSorted(sortedSp, 0.30);
  const p50Sp = quantileSorted(sortedSp, 0.50);
  const p90Sp = quantileSorted(sortedSp, 0.90);
  const p92Sp = quantileSorted(sortedSp, 0.92);
  const p95Sp = quantileSorted(sortedSp, 0.95);

  const hasContinuousBed = p10Sp > -45.5;
  const hasFgOverBed = hasContinuousBed && p95Sp - p30Sp >= 12.0;

  // Pure stationary instrumental music guard: continuous harmonic bed without foreground speech contrast or sibilants
  if (hasContinuousBed && p92Sp - p30Sp < 11.2 && p90Sp - p50Sp < 7.2) {
    let sibCount = 0;
    let voxCount = 0;
    for (let i = 0; i < len; i++) {
      const gf = fStart + i;
      if (sib[gf] >= 0.42) sibCount++;
      if (vox[gf] >= 0.30) voxCount++;
    }
    if (sibCount < 3 && voxCount / len >= 0.32) {
      return [];
    }
  }

  const highRatio = clamp(finiteOr(params.highProbTh, 0.44), 0.10, 0.90);
  const lowRatio = clamp(Math.min(finiteOr(params.lowProbTh, 0.16), highRatio), 0.04, highRatio);
  const snrSeed = clamp(3.5 + highRatio * 9.5, 4.8, 9.8);
  const snrHold = Math.min(snrSeed - 1.2, clamp(1.8 + lowRatio * 10.5, 2.5, 5.8));

  const active = new Uint8Array(len);
  const maxConsonantExt = Math.max(3, Math.round(90 / (hopSec * 1000))); // <= 90ms adjacent voiceless consonant protection

  for (let i = 0; i < len; i++) {
    if (active[i]) continue;
    const gf = fStart + i;
    const s = snr[gf];
    const v = vox[gf];
    const sb = sib[gf];
    const cr = crest[gf];

    // 1. Harmonic voiced speech seed (rejects sub-400Hz desk thumps; adapts to BGM vs noisy DC/hum)
    const isVoicedSeed =
      !(spDb[gf] < -33.0 && fRatio[gf] < -9.0) &&
      ((v >= 0.40 && s >= (hasFgOverBed ? Math.max(6.2, snrSeed - 0.8) : 4.2)) ||
        (v >= 0.24 && s >= snrSeed + 1.4 && fRatio[gf] >= -8.5));
    // 2. Dedicated anterior sibilant ('嘘' / 'Shh')
    const isSibSeed = sb >= 0.42 && cr < 3.4 && (!hasFgOverBed || s >= 6.2);
    // 3. Articulated unvoiced whisper seed (preserves -44 dBFS quiet whispers while rejecting mechanical clicks)
    const isWhisperSeed =
      !hasFgOverBed &&
      s >= Math.max(4.4, snrSeed - 2.8) &&
      spDb[gf] >= -52.5 &&
      sfm[gf] < 0.62 &&
      cr < 3.05 &&
      fRatio[gf] >= -8.5 &&
      zcr[gf] >= 0.12;

    if (!isVoicedSeed && !isSibSeed && !isWhisperSeed) continue;
    active[i] = 1;

    let extL = 0;
    for (let l = i - 1; l >= 0 && !active[l]; l--) {
      const gl = fStart + l;
      if (crest[gl] > 3.75) break;
      const core =
        (vox[gl] >= 0.22 && snr[gl] >= (hasFgOverBed ? snrHold + 1.2 : Math.max(2.3, snrHold - 1.1))) ||
        (!hasFgOverBed && isWhisperSeed && snr[gl] >= snrHold + 0.4 && crest[gl] < 3.2 && fRatio[gl] >= -9.5 && zcr[gl] >= 0.10) ||
        (isSibSeed && sib[gl] >= 0.22);
      if (core) {
        active[l] = 1;
        extL = 0;
      } else if (
        extL < maxConsonantExt &&
        snr[gl] >= (hasFgOverBed ? snrHold + 2.0 : snrHold) &&
        fRatio[gl] >= -9.5 &&
        crest[gl] < 3.55
      ) {
        active[l] = 1;
        extL++;
      } else {
        break;
      }
    }

    let extR = 0;
    for (let r = i + 1; r < len && !active[r]; r++) {
      const gr = fStart + r;
      if (crest[gr] > 3.75) break;
      const core =
        (vox[gr] >= 0.22 && snr[gr] >= (hasFgOverBed ? snrHold + 1.2 : Math.max(2.3, snrHold - 1.1))) ||
        (!hasFgOverBed && isWhisperSeed && snr[gr] >= snrHold + 0.4 && crest[gr] < 3.2 && fRatio[gr] >= -9.5 && zcr[gr] >= 0.10) ||
        (isSibSeed && sib[gr] >= 0.22);
      if (core) {
        active[r] = 1;
        extR = 0;
      } else if (
        extR < maxConsonantExt &&
        snr[gr] >= (hasFgOverBed ? snrHold + 2.0 : snrHold) &&
        fRatio[gr] >= -9.5 &&
        crest[gr] < 3.55
      ) {
        active[r] = 1;
        extR++;
      } else {
        break;
      }
    }
  }

  // STEP A: Pre-bridge isolated micro-transient & mechanical desk-thud filter (< 50 ms clicks or < 160 ms low-ZCR thuds)
  const minMicroFrames = Math.max(3, Math.round(50 / (hopSec * 1000)));
  let p = 0;
  while (p < len) {
    if (active[p] === 1) {
      const s0 = p;
      while (p < len && active[p] === 1) p++;
      const s1 = p;
      const rFrames = s1 - s0;
      const leftClear = s0 === 0 || (s0 >= 3 && active[s0 - 1] === 0 && active[s0 - 2] === 0 && active[s0 - 3] === 0);
      const rightClear = s1 === len || (s1 + 2 < len && active[s1] === 0 && active[s1 + 1] === 0 && active[s1 + 2] === 0);

      let drop = false;
      if (rFrames < minMicroFrames && leftClear && rightClear) {
        drop = true;
      } else if (rFrames * hopSec * 1000 < 175 && leftClear && rightClear) {
        let maxZ = 0;
        let sumFr = 0;
        let sumV = 0;
        let maxCr = 0;
        for (let k = s0; k < s1; k++) {
          const gk = fStart + k;
          if (zcr[gk] > maxZ) maxZ = zcr[gk];
          sumFr += fRatio[gk];
          sumV += vox[gk];
          if (crest[gk] > maxCr) maxCr = crest[gk];
        }
        // Mechanical keyboard / desk knock / mouse click: low ZCR + low formant ratio or sharp crest without strong voicing
        if ((maxZ < 0.11 && sumFr / rFrames < -5.5 && sumV / rFrames < 0.50) || (maxCr > 3.25 && sumV / rFrames < 0.35)) {
          drop = true;
        }
      }
      if (drop) {
        for (let k = s0; k < s1; k++) active[k] = 0;
      }
    } else {
      p++;
    }
  }

  // STEP B: Prosody-preserving intra-clause gap bridging (up to mergeGapMs) BEFORE segment-level vetting
  // Keeps whispered & modal multi-word clauses 100% intact with zero internal holes!
  const rawMergeMs = Math.max(0, finiteOr(params.mergeGapMs, 180));
  const effClauseMergeMs =
    params.splitGapMs !== undefined && Number.isFinite(params.splitGapMs) && params.splitGapMs > 0
      ? Math.min(rawMergeMs, params.splitGapMs)
      : rawMergeMs;
  const clauseBridgeF = Math.max(2, Math.round(effClauseMergeMs / (hopSec * 1000)));
  let g = 0;
  while (g < len) {
    if (active[g] === 0) {
      const g0 = g;
      while (g < len && active[g] === 0) g++;
      const g1 = g;
      if (g0 > 0 && g1 < len && g1 - g0 <= clauseBridgeF) {
        let hasImpulse = false;
        for (let k = g0; k < g1; k++) {
          if (crest[fStart + k] > 3.75) hasImpulse = true;
        }
        if (!hasImpulse) {
          for (let k = g0; k < g1; k++) active[k] = 1;
        }
      }
    } else {
      g++;
    }
  }

  // STEP C: Utterance-level acoustic-phonetic vetter + outer breath-overhang polish
  const rawDoc: VadSegment[] = [];
  const maxTrimF = Math.max(2, Math.round(110 / (hopSec * 1000)));
  let idx = 0;
  while (idx < len) {
    if (active[idx] === 1) {
      let r0 = idx;
      while (idx < len && active[idx] === 1) idx++;
      let r1 = idx;

      let voicedCount = 0;
      let curVRun = 0;
      let maxVRun = 0;
      for (let k = r0; k < r1; k++) {
        if (vox[fStart + k] >= 0.35) {
          voicedCount++;
          curVRun++;
          if (curVRun > maxVRun) maxVRun = curVRun;
        } else {
          curVRun = 0;
        }
      }

      // Trim only outermost unvoiced low-SNR breath overhangs on voiced utterances (never touches internal frames!)
      if (voicedCount >= 6) {
        let trimmedL = 0;
        while (
          trimmedL < maxTrimF &&
          r0 < r1 - 5 &&
          vox[fStart + r0] < 0.16 &&
          sib[fStart + r0] < 0.25 &&
          snr[fStart + r0] < snrSeed + 2.5
        ) {
          r0++;
          trimmedL++;
        }
        let trimmedR = 0;
        while (
          trimmedR < maxTrimF &&
          r1 > r0 + 5 &&
          vox[fStart + r1 - 1] < 0.16 &&
          sib[fStart + r1 - 1] < 0.25 &&
          snr[fStart + r1 - 1] < snrSeed + 2.5
        ) {
          r1--;
          trimmedR++;
        }
      }

      const rLen = r1 - r0;
      const durMs = rLen * hopSec * 1000;
      const maxVoicedIslandMs = maxVRun * hopSec * 1000;
      if (rLen <= 1) continue;

      let sumVox = 0;
      let sumFr = 0;
      let sibFrames = 0;
      let maxCrest = 0;
      let maxJump = 0;
      const zVals = new Float32Array(rLen);
      let maxSnr = -100;

      const inLo = rLen >= 7 ? r0 + 2 : r0;
      const inHi = rLen >= 7 ? r1 - 2 : r1;
      const inCrVals = new Float32Array(Math.max(1, inHi - inLo));

      for (let k = r0; k < r1; k++) {
        const gk = fStart + k;
        sumVox += vox[gk];
        sumFr += fRatio[gk];
        if (sib[gk] >= 0.38) sibFrames++;
        if (crest[gk] > maxCrest) maxCrest = crest[gk];
        if (jump[gk] > maxJump) maxJump = jump[gk];
        zVals[k - r0] = zcr[gk];
        if (snr[gk] > maxSnr) maxSnr = snr[gk];
        if (k >= inLo && k < inHi) {
          inCrVals[k - inLo] = crest[gk];
        }
      }
      zVals.sort();
      inCrVals.sort();
      const meanVox = sumVox / rLen;
      const meanFr = sumFr / rLen;
      const medZcr = quantileSorted(zVals, 0.50);
      const zSpan = quantileSorted(zVals, 0.90) - quantileSorted(zVals, 0.10);
      const inP90Crest = quantileSorted(inCrVals, 0.90);

      // 1. Dedicated Anterior Sibilant Pass ('嘘' / 'Shh': >= 100ms of anterior sibilance)
      const isDedicatedSibilant = (sibFrames >= 10 || sibFrames >= Math.max(6, Math.floor(rLen * 0.45))) && durMs >= 95;

      if (!isDedicatedSibilant) {
        // 2. Sub-formant mechanical desk/keyboard click-train guard (5.0 dB zero-overlap margin below all human speech/whispers!)
        if (meanFr < -6.2 && medZcr < 0.085 && meanVox < 0.55) {
          continue;
        }

        // 3. Purely unvoiced run: preserve articulated human whispers (never penalizing onsetJumpDb from quiet room tone!);
        // reject only spiky coughs/sniffs (inP90Crest > 3.20) and short unarticulated single breath puffs!
        if (voicedCount < 4 && meanVox < 0.16) {
          if (durMs < 200) continue;
          if (durMs < 620 && inP90Crest > 3.20) continue;
          if (durMs < 460 && zSpan < 0.105 && sibFrames < 3) continue;
        }

        // 4. Patchily-voiced non-speech burst (cough / throat-clear / brief chuckle bark)
        if (
          durMs < 1150 &&
          meanVox < 0.36 &&
          maxVoicedIslandMs < 90 &&
          (maxJump > 22.0 || maxCrest > 4.3) &&
          sibFrames < 3
        ) {
          continue;
        }

        // 5. Residual background music chord bleed when foreground speech bed is active
        if (hasFgOverBed && maxSnr < snrSeed + 2.8 && sibFrames < 2 && meanVox < 0.55) {
          continue;
        }
      }

      // Map active run [r0, r1) to exact rLen * hopSec span centered on analysis window centers:
      // frame f window [f*hop, f*hop+win] has center f*hop + 0.5*win, so its hop cell is
      // [f*hop + 0.5*(win-hop), (f+1)*hop + 0.5*(win-hop)].
      const t0 = Math.max(
        scope.effDocStart,
        track.originSec + (fStart + r0) * hopSec + halfOverhangSec + scope.audioOffset
      );
      const t1 = Math.min(
        scope.effDocEnd,
        track.originSec + (fStart + r1) * hopSec + halfOverhangSec + scope.audioOffset
      );
      if (t1 > t0 + 1e-6) {
        rawDoc.push({ start: t0, end: t1 });
      }
    } else {
      idx++;
    }
  }

  return finalizeRunsInDocScope(rawDoc, scope.effDocStart, scope.effDocEnd, params);
}

export function postprocessVadTracks(input: {
  neuralTrack: VadPosteriorTrack | null;
  ruleTrack: RuleFeatureTrack | null;
  params: VadPostprocessParams;
  ctx: VadPostprocessContext;
}): VadSegment[] {
  if (input.params.engineMode === 'neural') {
    if (input.neuralTrack && input.neuralTrack.numFrames > 0) {
      return postprocessNeuralTrack(input.neuralTrack, input.params, input.ctx);
    }
    return [];
  }
  if (input.ruleTrack && input.ruleTrack.numFrames > 0) {
    return postprocessRuleTrack(input.ruleTrack, input.params, input.ctx);
  }
  return [];
}
