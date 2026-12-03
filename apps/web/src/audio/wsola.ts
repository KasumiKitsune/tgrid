import { clampPlaybackRate } from './playbackRates.ts';

export const WSOLA_PROCESSOR_NAME = 'tgrid-wsola-processor';

export interface WsolaParams {
  sampleRate: number;
  winSize: number;
  synthesisHop: number;
  searchRadius: number;
  coarseStep: number;
}

export interface WsolaStreamOptions {
  channels: Float32Array[];
  mono?: Float32Array;
  sampleRate: number;
  startFrame: number;
  endFrame: number;
  loopStartFrame?: number;
  loop?: boolean;
  rate: number;
}

export interface WsolaRenderResult {
  framesWritten: number;
  ended: boolean;
  looped: boolean;
  loopWrapOffset: number;
}

/**
 * Compute sample-rate-adaptive WSOLA parameters:
 * - Hann window ~26 ms (within 24-28 ms), forced even for exact 50% COLA
 * - Synthesis hop = 50% of window (exact constant overlap-add envelope = 1.0)
 * - Search radius = ±12.5 ms (25 ms total span, covers pitch periods down to ~80 Hz)
 * - Coarse search stride targeting ~8 kHz effective rate for fast real-time NCC
 */
export function computeWsolaParams(sampleRate: number): WsolaParams {
  const sr = Math.max(4000, Math.round(Number.isFinite(sampleRate) ? sampleRate : 44100));
  const rawWin = Math.max(64, Math.round(sr * 0.026));
  const winSize = (rawWin & 1) === 0 ? rawWin : rawWin + 1;
  const synthesisHop = winSize >>> 1;
  const searchRadius = Math.max(32, Math.round(sr * 0.0125));
  const coarseStep = Math.max(1, Math.round(sr / 8000));
  return {
    sampleRate: sr,
    winSize,
    synthesisHop,
    searchRadius,
    coarseStep
  };
}

/**
 * Periodic Hann window satisfying exact 50% COLA: w[n] + w[n + N/2] === 1.
 */
export function createHannWindow(winSize: number): Float32Array {
  const win = new Float32Array(winSize);
  const scale = (2 * Math.PI) / winSize;
  for (let i = 0; i < winSize; i++) {
    win[i] = 0.5 * (1 - Math.cos(scale * i));
  }
  return win;
}

/**
 * Downmix multi-channel PCM into a single mono Float32Array for correlation search.
 */
export function downmixChannelsToMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0];
  const len = channels[0].length;
  const mono = new Float32Array(len);
  if (channels.length === 2) {
    const ch0 = channels[0];
    const ch1 = channels[1];
    for (let i = 0; i < len; i++) {
      mono[i] = 0.5 * (ch0[i] + ch1[i]);
    }
    return mono;
  }
  const inv = 1 / channels.length;
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    for (let i = 0; i < len; i++) {
      mono[i] += ch[i];
    }
  }
  for (let i = 0; i < len; i++) {
    mono[i] *= inv;
  }
  return mono;
}

/**
 * Resample a Float32Array channel from srcRate to dstRate using 4-point Catmull-Rom
 * cubic interpolation so buffers with mismatched sampleRate (e.g. Praat Sound objects)
 * run at exact pitch and duration inside the AudioContext's native sampleRate.
 */
export function resampleFloat32(
  src: Float32Array,
  srcRate: number,
  dstRate: number
): Float32Array {
  if (
    src.length === 0 ||
    !Number.isFinite(srcRate) ||
    !Number.isFinite(dstRate) ||
    srcRate <= 0 ||
    dstRate <= 0
  ) {
    return new Float32Array(0);
  }
  if (Math.abs(srcRate - dstRate) < 1) {
    return src.slice();
  }
  const ratio = srcRate / dstRate;
  const dstLen = Math.max(1, Math.round(src.length / ratio));
  const dst = new Float32Array(dstLen);
  const lastIdx = src.length - 1;
  for (let i = 0; i < dstLen; i++) {
    const pos = i * ratio;
    const i1 = Math.floor(pos);
    const t = pos - i1;
    const i0 = i1 > 0 ? i1 - 1 : 0;
    const i2 = i1 + 1 <= lastIdx ? i1 + 1 : lastIdx;
    const i3 = i1 + 2 <= lastIdx ? i1 + 2 : lastIdx;
    const y0 = src[i0];
    const y1 = src[i1 <= lastIdx ? i1 : lastIdx];
    const y2 = src[i2];
    const y3 = src[i3];
    const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const a2 = -0.5 * y0 + 0.5 * y2;
    const a3 = y1;
    dst[i] = ((a0 * t + a1) * t + a2) * t + a3;
  }
  return dst;
}

function readSampleBounded(
  arr: Float32Array,
  idx: number,
  boundMin: number,
  boundEnd: number
): number {
  if (idx < boundMin || idx >= boundEnd || idx < 0 || idx >= arr.length) return 0;
  return arr[idx];
}

function readLoopedTileSample(
  arr: Float32Array,
  loopStart: number,
  loopEnd: number,
  rawIdx: number,
  maxFadeFrames: number
): number {
  const loopLen = loopEnd - loopStart;
  if (loopLen <= 0 || arr.length === 0) return 0;
  const u = (((rawIdx - loopStart) % loopLen) + loopLen) % loopLen;
  const idx = loopStart + u;
  if (idx < 0 || idx >= arr.length || idx < loopStart || idx >= loopEnd) return 0;
  const s = arr[idx];
  if (loopLen < 4) return s;
  const fadeN = Math.min(maxFadeFrames, Math.max(1, Math.floor(loopLen * 0.15)));
  const dist = Math.min(u, loopLen - 1 - u);
  if (dist < fadeN) {
    const w = 0.5 * (1 - Math.cos((Math.PI * (dist + 0.5)) / fadeN));
    return s * w;
  }
  return s;
}

/**
 * Coarse-to-fine normalized cross-correlation (NCC) search for the best WSOLA alignment offset.
 * Strictly respects `[boundMin, boundEnd)` so samples outside the active selection never leak.
 */
export function findBestWsolaOffset(
  mono: Float32Array,
  refStart: number,
  nominalStart: number,
  templateLen: number,
  searchRadius: number,
  minStart: number,
  maxStart: number,
  coarseStep: number,
  boundMin = 0,
  boundEnd = mono.length
): number {
  const clampedNominal = Math.max(minStart, Math.min(maxStart, Math.round(nominalStart)));
  const lo = Math.max(minStart, clampedNominal - searchRadius);
  const hi = Math.min(maxStart, clampedNominal + searchRadius);
  if (hi <= lo || templateLen <= 0) return clampedNominal;

  const effMin = Math.max(0, boundMin);
  const effEnd = Math.min(mono.length, boundEnd);
  if (effEnd <= effMin) return clampedNominal;

  const invRadius = 1 / Math.max(1, searchRadius);
  const PROXIMITY_WEIGHT = 0.025;

  // Coarse reference energy check
  let refEnergyCoarse = 0;
  for (let j = 0; j < templateLen; j += coarseStep) {
    const r = readSampleBounded(mono, refStart + j, effMin, effEnd);
    refEnergyCoarse += r * r;
  }
  if (refEnergyCoarse < 1e-10) {
    return clampedNominal;
  }

  // Stage 1: coarse search
  let bestCoarsePos = clampedNominal;
  let bestCoarseScore = -Infinity;
  const refInBounds = refStart >= effMin && refStart + templateLen <= effEnd;
  for (let pos = lo; pos <= hi; pos += coarseStep) {
    let dot = 0;
    let candEnergy = 0;
    if (refInBounds && pos >= effMin && pos + templateLen <= effEnd) {
      for (let j = 0; j < templateLen; j += coarseStep) {
        const r = mono[refStart + j];
        const c = mono[pos + j];
        dot += r * c;
        candEnergy += c * c;
      }
    } else {
      for (let j = 0; j < templateLen; j += coarseStep) {
        const r = readSampleBounded(mono, refStart + j, effMin, effEnd);
        const c = readSampleBounded(mono, pos + j, effMin, effEnd);
        dot += r * c;
        candEnergy += c * c;
      }
    }
    const denom = Math.sqrt(refEnergyCoarse * candEnergy) + 1e-9;
    const ncc = dot / denom;
    const score = ncc - PROXIMITY_WEIGHT * Math.abs(pos - clampedNominal) * invRadius;
    if (score > bestCoarseScore) {
      bestCoarseScore = score;
      bestCoarsePos = pos;
    }
  }

  // Stage 2: fine single-sample refinement around bestCoarsePos
  const fineLo = Math.max(lo, bestCoarsePos - coarseStep);
  const fineHi = Math.min(hi, bestCoarsePos + coarseStep);
  const fineStride = templateLen > 384 ? 2 : 1;

  let refEnergyFine = 0;
  for (let j = 0; j < templateLen; j += fineStride) {
    const r = readSampleBounded(mono, refStart + j, effMin, effEnd);
    refEnergyFine += r * r;
  }
  if (refEnergyFine < 1e-10) {
    return bestCoarsePos;
  }

  let bestPos = bestCoarsePos;
  let bestScore = -Infinity;
  for (let pos = fineLo; pos <= fineHi; pos++) {
    let dot = 0;
    let candEnergy = 0;
    if (refInBounds && pos >= effMin && pos + templateLen <= effEnd) {
      for (let j = 0; j < templateLen; j += fineStride) {
        const r = mono[refStart + j];
        const c = mono[pos + j];
        dot += r * c;
        candEnergy += c * c;
      }
    } else {
      for (let j = 0; j < templateLen; j += fineStride) {
        const r = readSampleBounded(mono, refStart + j, effMin, effEnd);
        const c = readSampleBounded(mono, pos + j, effMin, effEnd);
        dot += r * c;
        candEnergy += c * c;
      }
    }
    const denom = Math.sqrt(refEnergyFine * candEnergy) + 1e-9;
    const ncc = dot / denom;
    const score = ncc - PROXIMITY_WEIGHT * Math.abs(pos - clampedNominal) * invRadius;
    if (score > bestScore) {
      bestScore = score;
      bestPos = pos;
    }
  }

  return bestPos;
}

/**
 * Real-time streaming multi-channel WSOLA time-stretcher.
 * Uses a single mono correlation alignment across all channels (preserving stereo phase),
 * exact 50% Hann COLA overlap-add, adaptive window sizing for ultra-short plosives,
 * strict selection boundary isolation, seamless looping, and live rate switching.
 */
export class WsolaStream {
  private channels: Float32Array[];
  private mono: Float32Array;
  private sampleRate: number;
  private winSize: number;
  private hop: number;
  private searchRadius: number;
  private coarseStep: number;
  private win: Float32Array;
  private startFrame: number;
  private endFrame: number;
  private loopStartFrame: number;
  private loop: boolean;
  private rate: number;

  private analysisPos: number;
  private prevCenter: number;
  private hasLooped = false;
  private outChunk: Float32Array[];
  private outReadPos = 0;
  private outValidLen = 0;
  private finishAfterChunk = false;
  private ended = false;
  private pendingLoopWrapOffset = -1;
  private edgeFadeFrames: number;

  constructor(opts: WsolaStreamOptions) {
    this.channels = opts.channels;
    this.mono = opts.mono ?? downmixChannelsToMono(opts.channels);
    const params = computeWsolaParams(opts.sampleRate);
    this.sampleRate = params.sampleRate;
    this.coarseStep = params.coarseStep;

    this.startFrame = Math.round(opts.startFrame);
    this.endFrame = Math.round(opts.endFrame);
    const rawLoopStart =
      opts.loopStartFrame !== undefined && Number.isFinite(opts.loopStartFrame)
        ? Math.round(opts.loopStartFrame)
        : this.startFrame;
    this.loopStartFrame = rawLoopStart < this.endFrame ? rawLoopStart : this.startFrame;
    this.loop = Boolean(opts.loop);
    this.rate = clampPlaybackRate(opts.rate);

    const activeSpan = Math.max(
      0,
      this.loop
        ? Math.max(this.endFrame - this.startFrame, this.endFrame - this.loopStartFrame)
        : this.endFrame - this.startFrame
    );
    const effectiveWinSize =
      activeSpan > 0
        ? Math.max(
            32,
            Math.min(params.winSize, Math.floor(activeSpan / Math.max(1, this.rate)) & ~1)
          )
        : params.winSize;

    this.winSize = effectiveWinSize;
    this.hop = effectiveWinSize >>> 1;
    this.searchRadius =
      effectiveWinSize < params.winSize
        ? Math.max(
            8,
            Math.min(
              params.searchRadius,
              Math.round((params.searchRadius * effectiveWinSize) / params.winSize)
            )
          )
        : params.searchRadius;
    this.win = createHannWindow(this.winSize);
    this.edgeFadeFrames = Math.max(4, Math.min(this.hop, Math.round(this.sampleRate * 0.004)));

    this.analysisPos = this.startFrame;
    this.prevCenter = this.startFrame;
    const nCh = Math.max(1, this.channels.length);
    this.outChunk = [];
    for (let c = 0; c < nCh; c++) {
      this.outChunk.push(new Float32Array(this.hop));
    }
    if (this.endFrame <= this.startFrame) {
      this.ended = true;
    }
  }

  setRate(nextRate: number): void {
    this.rate = clampPlaybackRate(nextRate);
  }

  setLoop(nextLoop: boolean): void {
    this.loop = Boolean(nextLoop);
  }

  getAnalysisFrame(): number {
    return this.analysisPos;
  }

  getGroupDelaySeconds(): number {
    return 128 / this.sampleRate;
  }

  isEnded(): boolean {
    return this.ended;
  }

  private readBoundedEndSample(
    ch: Float32Array,
    idx: number,
    boundMin: number,
    boundEnd: number
  ): number {
    if (idx < boundMin || idx >= boundEnd || idx < 0 || idx >= ch.length) return 0;
    const distToEnd = boundEnd - idx;
    if (distToEnd <= this.edgeFadeFrames) {
      const fade = 0.5 * (1 - Math.cos((Math.PI * distToEnd) / this.edgeFadeFrames));
      return ch[idx] * fade;
    }
    return ch[idx];
  }

  private generateNextHop(): void {
    this.outReadPos = 0;
    this.outValidLen = 0;
    this.pendingLoopWrapOffset = -1;

    if (this.ended) return;
    if (this.finishAfterChunk) {
      this.ended = true;
      return;
    }

    const nCh = this.channels.length;
    const hop = this.hop;
    const win = this.win;
    const stepFrames = hop * this.rate;
    const nextNominal = this.analysisPos + stepFrames;
    const boundMin = this.hasLooped
      ? Math.min(this.startFrame, this.loopStartFrame)
      : this.startFrame;
    const boundEnd = this.endFrame;

    // Case 1: Normal interior hop strictly before endFrame
    if (nextNominal < boundEnd) {
      const minCand = boundMin;
      const maxCand =
        boundEnd - boundMin >= 2 * hop
          ? boundEnd - 2 * hop
          : Math.max(minCand, boundEnd - hop);
      const nomFirstHalf = Math.round(nextNominal) - hop;
      const bestFirstHalf = findBestWsolaOffset(
        this.mono,
        this.prevCenter,
        nomFirstHalf,
        hop,
        this.searchRadius,
        minCand,
        maxCand,
        this.coarseStep,
        boundMin,
        boundEnd
      );

      for (let c = 0; c < nCh; c++) {
        const ch = this.channels[c];
        const dst = this.outChunk[c];
        const effMin = Math.max(0, boundMin);
        const effEnd = Math.min(ch.length, boundEnd);
        const pStart = this.prevCenter;
        if (
          pStart >= effMin &&
          pStart + hop <= effEnd &&
          bestFirstHalf >= effMin &&
          bestFirstHalf + hop <= effEnd
        ) {
          for (let j = 0; j < hop; j++) {
            dst[j] = win[hop + j] * ch[pStart + j] + win[j] * ch[bestFirstHalf + j];
          }
        } else {
          for (let j = 0; j < hop; j++) {
            const sPrev =
              pStart + hop > boundEnd
                ? this.readBoundedEndSample(ch, pStart + j, boundMin, boundEnd)
                : readSampleBounded(ch, pStart + j, effMin, effEnd);
            const sNext = readSampleBounded(ch, bestFirstHalf + j, effMin, effEnd);
            dst[j] = win[hop + j] * sPrev + win[j] * sNext;
          }
        }
      }

      this.prevCenter = bestFirstHalf + hop;
      this.analysisPos = nextNominal;
      this.outValidLen = hop;
      return;
    }

    // Case 2: Reached endFrame with looping enabled -> seamless Hann crossfade wrap to loopStartFrame
    const loopLen = boundEnd - this.loopStartFrame;
    if (this.loop && loopLen > 0) {
      const preWrapMin = boundMin;
      this.hasLooped = true;

      const fracToEnd = Math.max(
        0,
        Math.min(1, (boundEnd - this.analysisPos) / Math.max(1e-6, stepFrames))
      );
      this.pendingLoopWrapOffset = Math.round(fracToEnd * hop);

      const overshoot = nextNominal - boundEnd;
      const wrappedNominal = this.loopStartFrame + (overshoot % loopLen);

      if (loopLen >= 2 * hop) {
        const wrapRadius = Math.min(this.searchRadius, Math.floor(loopLen / 4));
        const wrapMax = Math.max(this.loopStartFrame, boundEnd - 2 * hop);
        const wrapFirstHalf = findBestWsolaOffset(
          this.mono,
          this.prevCenter,
          this.loopStartFrame,
          hop,
          wrapRadius,
          this.loopStartFrame,
          wrapMax,
          this.coarseStep,
          this.loopStartFrame,
          boundEnd
        );

        const tailFitsClean = this.prevCenter >= preWrapMin && this.prevCenter + hop <= boundEnd;
        for (let c = 0; c < nCh; c++) {
          const ch = this.channels[c];
          const dst = this.outChunk[c];
          for (let j = 0; j < hop; j++) {
            const tailSample = tailFitsClean
              ? readSampleBounded(ch, this.prevCenter + j, preWrapMin, boundEnd)
              : this.readBoundedEndSample(ch, this.prevCenter + j, preWrapMin, boundEnd);
            const headSample = readSampleBounded(ch, wrapFirstHalf + j, this.loopStartFrame, boundEnd);
            dst[j] = win[hop + j] * tailSample + win[j] * headSample;
          }
        }
        this.prevCenter = wrapFirstHalf + hop;
      } else {
        for (let c = 0; c < nCh; c++) {
          const ch = this.channels[c];
          const dst = this.outChunk[c];
          for (let j = 0; j < hop; j++) {
            const tailSample =
              this.prevCenter + j < boundEnd
                ? this.readBoundedEndSample(ch, this.prevCenter + j, preWrapMin, boundEnd)
                : readLoopedTileSample(
                    ch,
                    this.loopStartFrame,
                    boundEnd,
                    this.prevCenter + j,
                    this.edgeFadeFrames
                  );
            const headSample = readLoopedTileSample(
              ch,
              this.loopStartFrame,
              boundEnd,
              this.loopStartFrame + j,
              this.edgeFadeFrames
            );
            dst[j] = win[hop + j] * tailSample + win[j] * headSample;
          }
        }
        this.prevCenter = this.loopStartFrame + (hop % loopLen);
      }

      this.analysisPos = wrappedNominal;
      this.outValidLen = hop;
      return;
    }

    // Case 3: Non-looping end -> preserve final burst transient at fast rates + smooth micro fade-out
    const remainingInput = Math.max(0, boundEnd - this.analysisPos);
    const remainingOut = Math.max(0, Math.min(hop, Math.round(remainingInput / this.rate)));
    if (remainingOut <= 0) {
      this.ended = true;
      return;
    }

    const useTailBlend = this.rate > 1.0 && this.prevCenter + remainingOut < boundEnd;
    if (useTailBlend) {
      const tailStart = Math.max(boundMin, boundEnd - remainingOut);
      const fadeLen = Math.min(this.edgeFadeFrames, Math.max(2, Math.floor(remainingOut * 0.25)));
      const fadeStart = remainingOut - fadeLen;
      for (let c = 0; c < nCh; c++) {
        const ch = this.channels[c];
        const dst = this.outChunk[c];
        for (let j = 0; j < remainingOut; j++) {
          const alpha = remainingOut > 1 ? j / (remainingOut - 1) : 1;
          const wHead = 0.5 * (1 + Math.cos(Math.PI * alpha));
          const wTail = 1 - wHead;
          const sHead = readSampleBounded(ch, this.prevCenter + j, boundMin, boundEnd);
          const sTail = readSampleBounded(ch, tailStart + j, boundMin, boundEnd);
          let s = wHead * sHead + wTail * sTail;
          if (j >= fadeStart && fadeLen > 0) {
            const t = (j - fadeStart + 1) / (fadeLen + 1);
            s *= 0.5 * (1 + Math.cos(Math.PI * t));
          }
          dst[j] = s;
        }
      }
    } else {
      const fadeLen = Math.min(remainingOut, this.edgeFadeFrames);
      const fadeStart = remainingOut - fadeLen;
      const tailHitsBound = this.prevCenter + remainingOut > boundEnd;
      for (let c = 0; c < nCh; c++) {
        const ch = this.channels[c];
        const dst = this.outChunk[c];
        for (let j = 0; j < remainingOut; j++) {
          let s = tailHitsBound
            ? this.readBoundedEndSample(ch, this.prevCenter + j, boundMin, boundEnd)
            : readSampleBounded(ch, this.prevCenter + j, boundMin, boundEnd);
          if (j >= fadeStart && fadeLen > 0) {
            const t = (j - fadeStart + 1) / (fadeLen + 1);
            s *= 0.5 * (1 + Math.cos(Math.PI * t));
          }
          dst[j] = s;
        }
      }
    }

    this.analysisPos = boundEnd;
    this.outValidLen = remainingOut;
    this.finishAfterChunk = true;
  }

  /**
   * Render up to `count` frames into `outputs[c][offset .. offset + count - 1]`.
   */
  render(outputs: Float32Array[], offset = 0, count?: number): WsolaRenderResult {
    const outChCount = outputs.length;
    if (outChCount === 0) {
      return { framesWritten: 0, ended: this.ended, looped: false, loopWrapOffset: -1 };
    }
    const targetCount = count ?? outputs[0].length - offset;
    const srcChCount = this.channels.length;
    let written = 0;
    let looped = false;
    let loopWrapOffset = -1;

    while (written < targetCount && !this.ended) {
      if (this.outReadPos >= this.outValidLen) {
        this.generateNextHop();
        if (this.ended) break;
        if (this.pendingLoopWrapOffset >= 0 && !looped) {
          looped = true;
          loopWrapOffset = written + this.pendingLoopWrapOffset;
        }
      }
      const avail = this.outValidLen - this.outReadPos;
      const toCopy = Math.min(avail, targetCount - written);
      for (let c = 0; c < outChCount; c++) {
        const srcCh = this.outChunk[Math.min(c, srcChCount - 1)];
        const dstCh = outputs[c];
        const rBase = this.outReadPos;
        const wBase = offset + written;
        for (let i = 0; i < toCopy; i++) {
          dstCh[wBase + i] = srcCh[rBase + i];
        }
      }
      this.outReadPos += toCopy;
      written += toCopy;
      if (this.finishAfterChunk && this.outReadPos >= this.outValidLen) {
        this.ended = true;
      }
    }

    // Zero-fill any remaining tail in the output block
    if (written < targetCount) {
      const startZero = offset + written;
      const endZero = offset + targetCount;
      for (let c = 0; c < outChCount; c++) {
        outputs[c].fill(0, startZero, endZero);
      }
    }

    return {
      framesWritten: written,
      ended: this.ended,
      looped,
      loopWrapOffset
    };
  }
}

/**
 * Offline multi-channel WSOLA time-stretching (pitch-preserving).
 * Used both for pure-JS fallback when AudioWorklet is unavailable and for unit testing.
 */
export function wsolaTimeStretch(
  channels: Float32Array[],
  sampleRate: number,
  rate: number,
  options?: { startFrame?: number; endFrame?: number }
): Float32Array[] {
  if (channels.length === 0) return [];
  const safeRate = clampPlaybackRate(rate);
  const totalLen = channels[0].length;
  const startFrame = Math.max(0, Math.min(totalLen, Math.round(options?.startFrame ?? 0)));
  const endFrame = Math.max(
    startFrame,
    Math.min(totalLen, Math.round(options?.endFrame ?? totalLen))
  );
  const inputSpan = endFrame - startFrame;
  if (inputSpan <= 0) {
    return channels.map(() => new Float32Array(0));
  }
  if (Math.abs(safeRate - 1.0) < 1e-6) {
    return channels.map((ch) => ch.slice(startFrame, endFrame));
  }

  const expectedOutLen = Math.max(1, Math.round(inputSpan / safeRate));
  const stream = new WsolaStream({
    channels,
    sampleRate,
    startFrame,
    endFrame,
    loopStartFrame: startFrame,
    loop: false,
    rate: safeRate
  });

  const outputs = channels.map(() => new Float32Array(expectedOutLen));
  const blockSize = 1024;
  let cursor = 0;
  while (cursor < expectedOutLen && !stream.isEnded()) {
    const n = Math.min(blockSize, expectedOutLen - cursor);
    const res = stream.render(outputs, cursor, n);
    cursor += res.framesWritten;
    if (res.framesWritten === 0) break;
  }

  if (cursor < expectedOutLen) {
    return outputs.map((ch) => ch.subarray(0, cursor));
  }
  return outputs;
}

/**
 * Offline mono WSOLA convenience helper.
 */
export function wsolaTimeStretchMono(
  mono: Float32Array,
  sampleRate: number,
  rate: number,
  options?: { startFrame?: number; endFrame?: number }
): Float32Array {
  const res = wsolaTimeStretch([mono], sampleRate, rate, options);
  return res[0] ?? new Float32Array(0);
}

/**
 * Build self-contained inline JavaScript source for the WSOLA AudioWorkletProcessor.
 * Zero external imports and zero SharedArrayBuffer — compatible with Web, Tauri, and dist-singlefile.
 */
export function buildWsolaWorkletSource(processorName = WSOLA_PROCESSOR_NAME): string {
  return `
const MIN_RATE = 0.25;
const MAX_RATE = 3.0;
const PROXIMITY_WEIGHT = 0.025;

function clampRate(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 1.0;
  return Math.max(MIN_RATE, Math.min(MAX_RATE, v));
}

function readBounded(arr, idx, boundMin, boundEnd) {
  if (idx < boundMin || idx >= boundEnd || idx < 0 || idx >= arr.length) return 0;
  return arr[idx];
}

function readLoopedTile(arr, loopStart, loopEnd, rawIdx, maxFadeFrames) {
  const loopLen = loopEnd - loopStart;
  if (loopLen <= 0 || arr.length === 0) return 0;
  const u = (((rawIdx - loopStart) % loopLen) + loopLen) % loopLen;
  const idx = loopStart + u;
  if (idx < 0 || idx >= arr.length || idx < loopStart || idx >= loopEnd) return 0;
  const s = arr[idx];
  if (loopLen < 4) return s;
  const fadeN = Math.min(maxFadeFrames, Math.max(1, Math.floor(loopLen * 0.15)));
  const dist = Math.min(u, loopLen - 1 - u);
  if (dist < fadeN) {
    return s * 0.5 * (1 - Math.cos((Math.PI * (dist + 0.5)) / fadeN));
  }
  return s;
}

function createHann(winSize) {
  const win = new Float32Array(winSize);
  const scale = (2 * Math.PI) / winSize;
  for (let i = 0; i < winSize; i++) {
    win[i] = 0.5 * (1 - Math.cos(scale * i));
  }
  return win;
}

function findBestOffset(mono, refStart, nominalStart, templateLen, searchRadius, minStart, maxStart, coarseStep, boundMin, boundEnd) {
  const clampedNom = Math.max(minStart, Math.min(maxStart, Math.round(nominalStart)));
  const lo = Math.max(minStart, clampedNom - searchRadius);
  const hi = Math.min(maxStart, clampedNom + searchRadius);
  if (hi <= lo || templateLen <= 0) return clampedNom;

  const effMin = Math.max(0, boundMin);
  const effEnd = Math.min(mono.length, boundEnd);
  if (effEnd <= effMin) return clampedNom;

  const invRadius = 1 / Math.max(1, searchRadius);
  const refInBounds = refStart >= effMin && refStart + templateLen <= effEnd;

  let refEnergyCoarse = 0;
  for (let j = 0; j < templateLen; j += coarseStep) {
    const r = readBounded(mono, refStart + j, effMin, effEnd);
    refEnergyCoarse += r * r;
  }
  if (refEnergyCoarse < 1e-10) return clampedNom;

  let bestCoarsePos = clampedNom;
  let bestCoarseScore = -Infinity;
  for (let pos = lo; pos <= hi; pos += coarseStep) {
    let dot = 0;
    let candEnergy = 0;
    if (refInBounds && pos >= effMin && pos + templateLen <= effEnd) {
      for (let j = 0; j < templateLen; j += coarseStep) {
        const r = mono[refStart + j];
        const c = mono[pos + j];
        dot += r * c;
        candEnergy += c * c;
      }
    } else {
      for (let j = 0; j < templateLen; j += coarseStep) {
        const r = readBounded(mono, refStart + j, effMin, effEnd);
        const c = readBounded(mono, pos + j, effMin, effEnd);
        dot += r * c;
        candEnergy += c * c;
      }
    }
    const ncc = dot / (Math.sqrt(refEnergyCoarse * candEnergy) + 1e-9);
    const score = ncc - PROXIMITY_WEIGHT * Math.abs(pos - clampedNom) * invRadius;
    if (score > bestCoarseScore) {
      bestCoarseScore = score;
      bestCoarsePos = pos;
    }
  }

  const fineLo = Math.max(lo, bestCoarsePos - coarseStep);
  const fineHi = Math.min(hi, bestCoarsePos + coarseStep);
  const fineStride = templateLen > 384 ? 2 : 1;

  let refEnergyFine = 0;
  for (let j = 0; j < templateLen; j += fineStride) {
    const r = readBounded(mono, refStart + j, effMin, effEnd);
    refEnergyFine += r * r;
  }
  if (refEnergyFine < 1e-10) return bestCoarsePos;

  let bestPos = bestCoarsePos;
  let bestScore = -Infinity;
  for (let pos = fineLo; pos <= fineHi; pos++) {
    let dot = 0;
    let candEnergy = 0;
    if (refInBounds && pos >= effMin && pos + templateLen <= effEnd) {
      for (let j = 0; j < templateLen; j += fineStride) {
        const r = mono[refStart + j];
        const c = mono[pos + j];
        dot += r * c;
        candEnergy += c * c;
      }
    } else {
      for (let j = 0; j < templateLen; j += fineStride) {
        const r = readBounded(mono, refStart + j, effMin, effEnd);
        const c = readBounded(mono, pos + j, effMin, effEnd);
        dot += r * c;
        candEnergy += c * c;
      }
    }
    const ncc = dot / (Math.sqrt(refEnergyFine * candEnergy) + 1e-9);
    const score = ncc - PROXIMITY_WEIGHT * Math.abs(pos - clampedNom) * invRadius;
    if (score > bestScore) {
      bestScore = score;
      bestPos = pos;
    }
  }

  return bestPos;
}

class TGridWsolaProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.disposed = false;
    this.startedNotified = false;
    this.channels = null;
    this.mono = null;
    this.sr = sampleRate;
    const rawWin = Math.max(64, Math.round(this.sr * 0.026));
    this.baseWinSize = (rawWin & 1) === 0 ? rawWin : rawWin + 1;
    this.baseSearchRadius = Math.max(32, Math.round(this.sr * 0.0125));
    this.coarseStep = Math.max(1, Math.round(this.sr / 8000));
    this.winSize = this.baseWinSize;
    this.hop = this.winSize >>> 1;
    this.searchRadius = this.baseSearchRadius;
    this.win = createHann(this.winSize);
    this.edgeFadeFrames = Math.max(4, Math.min(this.hop, Math.round(this.sr * 0.004)));

    this.startFrame = 0;
    this.endFrame = 0;
    this.loopStartFrame = 0;
    this.sliceOriginSec = 0;
    this.loop = false;
    this.rate = 1.0;
    this.targetStartCtxTime = 0;

    this.analysisPos = 0;
    this.prevCenter = 0;
    this.hasLooped = false;
    this.outChunk = null;
    this.outReadPos = 0;
    this.outValidLen = 0;
    this.finishAfterChunk = false;
    this.ended = false;
    this.pendingLoopWrapOffset = -1;

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'start') {
        this.channels = msg.channels || null;
        this.mono = msg.mono || (this.channels && this.channels[0]) || null;
        this.startFrame = Math.round(msg.startFrame || 0);
        this.endFrame = Math.round(msg.endFrame || 0);
        const rawLoop = typeof msg.loopStartFrame === 'number' ? Math.round(msg.loopStartFrame) : this.startFrame;
        this.loopStartFrame = rawLoop < this.endFrame ? rawLoop : this.startFrame;
        this.sliceOriginSec = typeof msg.sliceOriginSec === 'number' ? msg.sliceOriginSec : 0;
        this.loop = Boolean(msg.loop);
        this.rate = clampRate(msg.rate);
        this.targetStartCtxTime = typeof msg.targetStartCtxTime === 'number' ? msg.targetStartCtxTime : currentTime;

        const activeSpan = Math.max(
          0,
          this.loop
            ? Math.max(this.endFrame - this.startFrame, this.endFrame - this.loopStartFrame)
            : this.endFrame - this.startFrame
        );
        const effWin =
          activeSpan > 0
            ? Math.max(32, Math.min(this.baseWinSize, Math.floor(activeSpan / Math.max(1, this.rate)) & ~1))
            : this.baseWinSize;
        if (effWin !== this.winSize) {
          this.winSize = effWin;
          this.hop = effWin >>> 1;
          this.searchRadius =
            effWin < this.baseWinSize
              ? Math.max(8, Math.min(this.baseSearchRadius, Math.round((this.baseSearchRadius * effWin) / this.baseWinSize)))
              : this.baseSearchRadius;
          this.win = createHann(this.winSize);
          this.edgeFadeFrames = Math.max(4, Math.min(this.hop, Math.round(this.sr * 0.004)));
        }

        this.analysisPos = this.startFrame;
        this.prevCenter = this.startFrame;
        this.hasLooped = false;
        const nCh = this.channels ? this.channels.length : 1;
        this.outChunk = [];
        for (let c = 0; c < nCh; c++) {
          this.outChunk.push(new Float32Array(this.hop));
        }
        this.outReadPos = 0;
        this.outValidLen = 0;
        this.finishAfterChunk = false;
        this.ended = this.endFrame <= this.startFrame;
        this.startedNotified = false;
        this.pendingLoopWrapOffset = -1;
        this.active = !this.ended && Boolean(this.channels && this.channels.length > 0);
      } else if (msg.type === 'setRate') {
        const nextRate = clampRate(msg.rate);
        if (Math.abs(nextRate - this.rate) >= 1e-6) {
          const unreadFrames = Math.max(0, this.outValidLen - this.outReadPos);
          const boundMin = this.hasLooped
            ? Math.min(this.startFrame, this.loopStartFrame)
            : this.startFrame;
          const anchorFrame = Math.max(boundMin, Math.min(this.endFrame, this.analysisPos));
          this.rate = nextRate;
          if (this.active && this.startedNotified && !this.ended) {
            this.port.postMessage({
              type: 'rateChanged',
              ctxTime: currentTime + unreadFrames / this.sr,
              mediaTime: this.sliceOriginSec + anchorFrame / this.sr,
              rate: this.rate
            });
          }
        }
      } else if (msg.type === 'setLoop') {
        this.loop = Boolean(msg.loop);
      } else if (msg.type === 'stop' || msg.type === 'dispose') {
        this.active = false;
        this.ended = true;
        this.channels = null;
        this.mono = null;
        this.outChunk = null;
        if (msg.type === 'dispose') {
          this.disposed = true;
        }
      }
    };
  }

  readBoundedEnd(ch, idx, boundMin, boundEnd) {
    if (idx < boundMin || idx >= boundEnd || idx < 0 || idx >= ch.length) return 0;
    const dist = boundEnd - idx;
    if (dist <= this.edgeFadeFrames) {
      const fade = 0.5 * (1 - Math.cos((Math.PI * dist) / this.edgeFadeFrames));
      return ch[idx] * fade;
    }
    return ch[idx];
  }

  generateNextHop() {
    this.outReadPos = 0;
    this.outValidLen = 0;
    this.pendingLoopWrapOffset = -1;
    if (this.ended || !this.channels || !this.mono || !this.outChunk) return;
    if (this.finishAfterChunk) {
      this.ended = true;
      return;
    }

    const nCh = this.channels.length;
    const hop = this.hop;
    const win = this.win;
    const stepFrames = hop * this.rate;
    const nextNominal = this.analysisPos + stepFrames;
    const boundMin = this.hasLooped
      ? Math.min(this.startFrame, this.loopStartFrame)
      : this.startFrame;
    const boundEnd = this.endFrame;

    if (nextNominal < boundEnd) {
      const minCand = boundMin;
      const maxCand =
        boundEnd - boundMin >= 2 * hop
          ? boundEnd - 2 * hop
          : Math.max(minCand, boundEnd - hop);
      const nomFirstHalf = Math.round(nextNominal) - hop;
      const bestFirstHalf = findBestOffset(
        this.mono,
        this.prevCenter,
        nomFirstHalf,
        hop,
        this.searchRadius,
        minCand,
        maxCand,
        this.coarseStep,
        boundMin,
        boundEnd
      );

      for (let c = 0; c < nCh; c++) {
        const ch = this.channels[c];
        const dst = this.outChunk[c];
        const effMin = Math.max(0, boundMin);
        const effEnd = Math.min(ch.length, boundEnd);
        const pStart = this.prevCenter;
        if (
          pStart >= effMin &&
          pStart + hop <= effEnd &&
          bestFirstHalf >= effMin &&
          bestFirstHalf + hop <= effEnd
        ) {
          for (let j = 0; j < hop; j++) {
            dst[j] = win[hop + j] * ch[pStart + j] + win[j] * ch[bestFirstHalf + j];
          }
        } else {
          for (let j = 0; j < hop; j++) {
            const sPrev =
              pStart + hop > boundEnd
                ? this.readBoundedEnd(ch, pStart + j, boundMin, boundEnd)
                : readBounded(ch, pStart + j, effMin, effEnd);
            const sNext = readBounded(ch, bestFirstHalf + j, effMin, effEnd);
            dst[j] = win[hop + j] * sPrev + win[j] * sNext;
          }
        }
      }

      this.prevCenter = bestFirstHalf + hop;
      this.analysisPos = nextNominal;
      this.outValidLen = hop;
      return;
    }

    const loopLen = boundEnd - this.loopStartFrame;
    if (this.loop && loopLen > 0) {
      const preWrapMin = boundMin;
      this.hasLooped = true;

      const frac = Math.max(0, Math.min(1, (boundEnd - this.analysisPos) / Math.max(1e-6, stepFrames)));
      this.pendingLoopWrapOffset = Math.round(frac * hop);
      const overshoot = nextNominal - boundEnd;
      const wrappedNominal = this.loopStartFrame + (overshoot % loopLen);

      if (loopLen >= 2 * hop) {
        const wrapRadius = Math.min(this.searchRadius, Math.floor(loopLen / 4));
        const wrapMax = Math.max(this.loopStartFrame, boundEnd - 2 * hop);
        const wrapFirstHalf = findBestOffset(
          this.mono,
          this.prevCenter,
          this.loopStartFrame,
          hop,
          wrapRadius,
          this.loopStartFrame,
          wrapMax,
          this.coarseStep,
          this.loopStartFrame,
          boundEnd
        );

        const tailFitsClean = this.prevCenter >= preWrapMin && this.prevCenter + hop <= boundEnd;
        for (let c = 0; c < nCh; c++) {
          const ch = this.channels[c];
          const dst = this.outChunk[c];
          for (let j = 0; j < hop; j++) {
            const tailSample = tailFitsClean
              ? readBounded(ch, this.prevCenter + j, preWrapMin, boundEnd)
              : this.readBoundedEnd(ch, this.prevCenter + j, preWrapMin, boundEnd);
            const headSample = readBounded(ch, wrapFirstHalf + j, this.loopStartFrame, boundEnd);
            dst[j] = win[hop + j] * tailSample + win[j] * headSample;
          }
        }
        this.prevCenter = wrapFirstHalf + hop;
      } else {
        for (let c = 0; c < nCh; c++) {
          const ch = this.channels[c];
          const dst = this.outChunk[c];
          for (let j = 0; j < hop; j++) {
            const tailSample =
              this.prevCenter + j < boundEnd
                ? this.readBoundedEnd(ch, this.prevCenter + j, preWrapMin, boundEnd)
                : readLoopedTile(ch, this.loopStartFrame, boundEnd, this.prevCenter + j, this.edgeFadeFrames);
            const headSample = readLoopedTile(
              ch,
              this.loopStartFrame,
              boundEnd,
              this.loopStartFrame + j,
              this.edgeFadeFrames
            );
            dst[j] = win[hop + j] * tailSample + win[j] * headSample;
          }
        }
        this.prevCenter = this.loopStartFrame + (hop % loopLen);
      }

      this.analysisPos = wrappedNominal;
      this.outValidLen = hop;
      return;
    }

    const remainingInput = Math.max(0, boundEnd - this.analysisPos);
    const remainingOut = Math.max(0, Math.min(hop, Math.round(remainingInput / this.rate)));
    if (remainingOut <= 0) {
      this.ended = true;
      return;
    }

    const useTailBlend = this.rate > 1.0 && this.prevCenter + remainingOut < boundEnd;
    if (useTailBlend) {
      const tailStart = Math.max(boundMin, boundEnd - remainingOut);
      const fadeLen = Math.min(this.edgeFadeFrames, Math.max(2, Math.floor(remainingOut * 0.25)));
      const fadeStart = remainingOut - fadeLen;
      for (let c = 0; c < nCh; c++) {
        const ch = this.channels[c];
        const dst = this.outChunk[c];
        for (let j = 0; j < remainingOut; j++) {
          const alpha = remainingOut > 1 ? j / (remainingOut - 1) : 1;
          const wHead = 0.5 * (1 + Math.cos(Math.PI * alpha));
          const wTail = 1 - wHead;
          const sHead = readBounded(ch, this.prevCenter + j, boundMin, boundEnd);
          const sTail = readBounded(ch, tailStart + j, boundMin, boundEnd);
          let s = wHead * sHead + wTail * sTail;
          if (j >= fadeStart && fadeLen > 0) {
            const t = (j - fadeStart + 1) / (fadeLen + 1);
            s *= 0.5 * (1 + Math.cos(Math.PI * t));
          }
          dst[j] = s;
        }
      }
    } else {
      const fadeLen = Math.min(remainingOut, this.edgeFadeFrames);
      const fadeStart = remainingOut - fadeLen;
      const tailHitsBound = this.prevCenter + remainingOut > boundEnd;
      for (let c = 0; c < nCh; c++) {
        const ch = this.channels[c];
        const dst = this.outChunk[c];
        for (let j = 0; j < remainingOut; j++) {
          let s = tailHitsBound
            ? this.readBoundedEnd(ch, this.prevCenter + j, boundMin, boundEnd)
            : readBounded(ch, this.prevCenter + j, boundMin, boundEnd);
          if (j >= fadeStart && fadeLen > 0) {
            const t = (j - fadeStart + 1) / (fadeLen + 1);
            s *= 0.5 * (1 + Math.cos(Math.PI * t));
          }
          dst[j] = s;
        }
      }
    }

    this.analysisPos = boundEnd;
    this.outValidLen = remainingOut;
    this.finishAfterChunk = true;
  }

  process(_inputs, outputs) {
    if (this.disposed) return false;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const blockLen = out[0].length;

    if (!this.active || this.ended || !this.channels || !this.outChunk) {
      for (let c = 0; c < out.length; c++) out[c].fill(0);
      return true;
    }

    let startOffset = 0;
    if (!this.startedNotified) {
      const blockEndCtx = currentTime + blockLen / this.sr;
      if (blockEndCtx <= this.targetStartCtxTime) {
        for (let c = 0; c < out.length; c++) out[c].fill(0);
        return true;
      }
      if (this.targetStartCtxTime > currentTime) {
        startOffset = Math.min(blockLen - 1, Math.max(0, Math.round((this.targetStartCtxTime - currentTime) * this.sr)));
        for (let c = 0; c < out.length; c++) out[c].fill(0, 0, startOffset);
      }
      this.startedNotified = true;
      this.port.postMessage({
        type: 'started',
        ctxTime: currentTime + startOffset / this.sr,
        rate: this.rate
      });
    }

    const srcChCount = this.channels.length;
    let written = 0;
    const targetCount = blockLen - startOffset;

    while (written < targetCount && !this.ended) {
      if (this.outReadPos >= this.outValidLen) {
        this.generateNextHop();
        if (this.ended) break;
        if (this.pendingLoopWrapOffset >= 0) {
          const wrapSampleInBlock = startOffset + written + this.pendingLoopWrapOffset;
          this.port.postMessage({
            type: 'looped',
            ctxTime: currentTime + wrapSampleInBlock / this.sr,
            mediaTime: this.sliceOriginSec + this.loopStartFrame / this.sr,
            rate: this.rate
          });
          this.pendingLoopWrapOffset = -1;
        }
      }

      const avail = this.outValidLen - this.outReadPos;
      const toCopy = Math.min(avail, targetCount - written);
      const rBase = this.outReadPos;
      const wBase = startOffset + written;
      for (let c = 0; c < out.length; c++) {
        const srcCh = this.outChunk[Math.min(c, srcChCount - 1)];
        const dstCh = out[c];
        for (let i = 0; i < toCopy; i++) {
          dstCh[wBase + i] = srcCh[rBase + i];
        }
      }
      this.outReadPos += toCopy;
      written += toCopy;
      if (this.finishAfterChunk && this.outReadPos >= this.outValidLen) {
        this.ended = true;
      }
    }

    if (written < targetCount) {
      const zStart = startOffset + written;
      for (let c = 0; c < out.length; c++) {
        out[c].fill(0, zStart, blockLen);
      }
    }

    if (this.ended && this.active) {
      this.active = false;
      this.port.postMessage({
        type: 'ended',
        ctxTime: currentTime + (startOffset + written) / this.sr
      });
    }

    return true;
  }
}

registerProcessor(${JSON.stringify(processorName)}, TGridWsolaProcessor);
`;
}

const workletRegPromises = new WeakMap<AudioContext, Promise<boolean>>();
const workletReadyContexts = new WeakSet<AudioContext>();

export function isWsolaWorkletReady(ctx: AudioContext): boolean {
  return workletReadyContexts.has(ctx);
}

/**
 * Register the inline Blob-URL WSOLA AudioWorkletProcessor once per AudioContext.
 * Immediately revokes the Blob URL after addModule settles to prevent leaks.
 */
export function ensureWsolaWorkletRegistered(ctx: AudioContext): Promise<boolean> {
  if (workletReadyContexts.has(ctx)) {
    return Promise.resolve(true);
  }
  const existing = workletRegPromises.get(ctx);
  if (existing) return existing;

  const canWorklet =
    typeof AudioWorkletNode !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    Boolean(ctx.audioWorklet && typeof ctx.audioWorklet.addModule === 'function');

  if (!canWorklet) {
    const p = Promise.resolve(false);
    workletRegPromises.set(ctx, p);
    return p;
  }

  const source = buildWsolaWorkletSource(WSOLA_PROCESSOR_NAME);
  let blobUrl: string | null = null;
  try {
    const blob = new Blob([source], { type: 'application/javascript' });
    blobUrl = URL.createObjectURL(blob);
  } catch {
    const p = Promise.resolve(false);
    workletRegPromises.set(ctx, p);
    return p;
  }

  const urlToRevoke = blobUrl;
  const regPromise = ctx.audioWorklet
    .addModule(urlToRevoke)
    .then(
      () => {
        workletReadyContexts.add(ctx);
        return true;
      },
      () => false
    )
    .finally(() => {
      try {
        URL.revokeObjectURL(urlToRevoke);
      } catch {
        // ignore revoke errors
      }
    });

  workletRegPromises.set(ctx, regPromise);
  return regPromise;
}
