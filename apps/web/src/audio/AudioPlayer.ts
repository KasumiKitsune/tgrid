import type { SoundObject } from '../bridge/types.ts';
import {
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  PLAYBACK_RATES,
  clampPlaybackRate,
  formatPlaybackRate,
  stepPlaybackRate,
  type PlaybackRate
} from './playbackRates.ts';
import {
  resolveFullPlaybackBounds,
  resolvePlaybackSpan,
  resolveSeekPlaybackSpan,
  type FullPlaybackBounds,
  type PlaybackRangeInput,
  type ResolvedPlaybackSpan
} from './playbackRange.ts';
import {
  WSOLA_PROCESSOR_NAME,
  computeWsolaParams,
  downmixChannelsToMono,
  ensureWsolaWorkletRegistered,
  isWsolaWorkletReady,
  resampleFloat32,
  wsolaTimeStretch
} from './wsola.ts';

export {
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  PLAYBACK_RATES,
  clampPlaybackRate,
  formatPlaybackRate,
  stepPlaybackRate,
  resolveFullPlaybackBounds,
  resolvePlaybackSpan,
  resolveSeekPlaybackSpan,
  type PlaybackRate,
  type FullPlaybackBounds,
  type PlaybackRangeInput,
  type ResolvedPlaybackSpan
};

export interface AudioPlaybackCallbacks {
  onTimeUpdate: (t: number, showPlayhead: boolean) => void;
  onPlayingChange: (playing: boolean) => void;
}

interface WorkletTimelineAnchor {
  ctxTime: number;
  mediaTime: number;
  rate: number;
  isLoopWrap?: boolean;
}

// Small schedule lookahead so the WebAudio render thread never misses or clips frame 0
const SCHEDULE_LOOKAHEAD_SEC = 0.02;

// Maximum source audio duration (seconds) stretched offline in one fallback chunk to prevent OOM
export const MAX_FALLBACK_CHUNK_SEC = 12;

// Maximum source audio duration (seconds) transferred to the WSOLA AudioWorklet in one chunk
// so long recordings (10–60+ min) start instantaneously with bounded RAM on non-1.0× playback.
export const MAX_WORKLET_CHUNK_SEC = 60;
export const MAX_WORKLET_RESAMPLE_CHUNK_SEC = 20;

const MIN_SAFE_SAMPLE_RATE = 8000;
const MAX_SAFE_SAMPLE_RATE = 192000;
const MAX_SAFE_CHANNELS = 32;

type ExtendedAudioContextState = AudioContextState | 'interrupted';

function getCtxState(ctx: AudioContext): ExtendedAudioContextState {
  return ctx.state as ExtendedAudioContextState;
}

/**
 * 将任意声道数的 AudioBuffer 均权下混为单声道 Float32Array。
 */
function downmixAudioBufferToMono(buffer: AudioBuffer, lengthOverride?: number): Float32Array {
  const len = lengthOverride ?? buffer.length;
  const nCh = buffer.numberOfChannels;
  if (nCh <= 0 || len <= 0) return new Float32Array(0);
  const ch0 = buffer.getChannelData(0);
  if (nCh === 1) {
    // Zero-copy view for mono audio (eliminates 1x full PCM Float32Array allocation on load)
    return len === ch0.length ? ch0 : ch0.subarray(0, len);
  }
  const mono = new Float32Array(len);
  if (nCh === 2) {
    const ch1 = buffer.getChannelData(1);
    for (let i = 0; i < len; i++) mono[i] = 0.5 * (ch0[i] + ch1[i]);
    return mono;
  }
  const inv = 1 / nCh;
  mono.set(len === ch0.length ? ch0 : ch0.subarray(0, len));
  for (let c = 1; c < nCh; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += ch[i];
  }
  for (let i = 0; i < len; i++) mono[i] *= inv;
  return mono;
}

/**
 * 无副作用的纯音频解码函数：将音频字节解码为 AudioBuffer 并下混为单声道 Float32Array，
 * 不会打断当前播放状态，也不会覆盖 AudioPlayer 内部缓冲。
 */
export async function decodeAudioPure(
  ctx: AudioContext,
  bytes: Uint8Array
): Promise<{ buffer: AudioBuffer; mono: Float32Array }> {
  const copy = bytes.slice().buffer;
  const buffer = await ctx.decodeAudioData(copy);
  const mono = downmixAudioBufferToMono(buffer);
  return { buffer, mono };
}

export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private ctxStateListener: (() => void) | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private gainNode: GainNode | null = null;
  private offset = 0;
  private playing = false;
  private loop = false;
  private rate = 1.0;
  private volume = 0.9;

  private playToken = 0;
  private clockMode: 'pending' | 'audio' | 'worklet' | 'wall' = 'pending';
  private playStartWall = 0;
  private playStartTime = 0;
  private playEndTime = 0;
  private playLoopStartTime = 0;
  private audioAnchorCtxTime = 0;
  private audioScheduledAtCtxTime = 0;
  private workletSliceOriginSec = 0;
  private workletChunkEndT = 0;
  private workletIsChunked = false;
  private workletAnchors: WorkletTimelineAnchor[] = [];
  private workletGroupDelaySec = 0;
  private workletEndedAtCtxTime: number | null = null;
  private workletActiveAnchorRef: WorkletTimelineAnchor | null = null;
  private lastReportedTime = 0;
  private rafId: number | null = null;
  private activeTickFn: (() => void) | null = null;
  private callbacks: AudioPlaybackCallbacks;

  constructor(callbacks: AudioPlaybackCallbacks, initialVolume = 0.9) {
    this.callbacks = callbacks;
    this.volume = Math.max(0, Math.min(1, initialVolume));
  }

  private detachContextListener(ctx: AudioContext): void {
    const listener = this.ctxStateListener;
    if (!listener) return;
    this.ctxStateListener = null;
    try {
      if (typeof ctx.removeEventListener === 'function') {
        ctx.removeEventListener('statechange', listener);
      } else if (ctx.onstatechange === listener) {
        ctx.onstatechange = null;
      }
    } catch {
      // ignore
    }
  }

  private attachContextListener(ctx: AudioContext): void {
    const listener = () => {
      if (this.ctx !== ctx || !this.playing) return;
      const st = getCtxState(ctx);
      if (st === 'closed') {
        this.stop(false);
        return;
      }
      if (st === 'running') {
        if (this.rafId === null && this.activeTickFn) {
          this.rafId = requestAnimationFrame(this.activeTickFn);
        }
      } else if (st === 'suspended' || st === 'interrupted') {
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      }
    };
    this.ctxStateListener = listener;
    try {
      if (typeof ctx.addEventListener === 'function') {
        ctx.addEventListener('statechange', listener);
      } else {
        ctx.onstatechange = listener;
      }
    } catch {
      // ignore
    }
  }

  ensureContext(autoResume = false): AudioContext {
    if (this.ctx && getCtxState(this.ctx) === 'closed') {
      this.detachContextListener(this.ctx);
      if (this.gainNode) {
        try {
          this.gainNode.disconnect();
        } catch {
          // ignore
        }
        this.gainNode = null;
      }
      this.ctx = null;
    }

    if (!this.ctx) {
      const g = globalThis as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
        window?: { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
      };
      const AC =
        g.AudioContext ||
        g.webkitAudioContext ||
        g.window?.AudioContext ||
        g.window?.webkitAudioContext;
      if (!AC) {
        throw new Error('Web Audio API AudioContext is unavailable in this environment');
      }
      try {
        this.ctx = new AC({ latencyHint: 'interactive' });
      } catch {
        this.ctx = new AC();
      }
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.volume;
      this.gainNode.connect(this.ctx.destination);
      this.attachContextListener(this.ctx);
      // Warm up the inline WSOLA AudioWorkletProcessor once per AudioContext
      void ensureWsolaWorkletRegistered(this.ctx);
    }

    if (autoResume) {
      const st = getCtxState(this.ctx);
      if (st === 'suspended' || st === 'interrupted') {
        void this.ctx.resume().catch(() => {});
      }
    }
    return this.ctx;
  }

  getBuffer(): AudioBuffer | null {
    return this.buffer;
  }

  getOffset(): number {
    return this.offset;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getRate(): number {
    return this.rate;
  }

  setLoop(next: boolean): void {
    const nextLoop = Boolean(next);
    const prevLoop = this.loop;
    this.loop = nextLoop;

    // If loop was dynamically enabled during non-loop Worklet playback whose sliced buffer
    // started after playLoopStartTime, smoothly reschedule so [playLoopStartTime, endT] is present
    // (when the loop span fits in a single native-looping chunk; chunked playback handles looping in JS).
    if (
      nextLoop &&
      !prevLoop &&
      this.playing &&
      this.clockMode === 'worklet' &&
      this.workletNode &&
      !this.workletIsChunked &&
      this.playLoopStartTime < this.workletSliceOriginSec - 1e-4
    ) {
      const cur = this.getCurrentPlaybackTime();
      if (this.playEndTime > cur + 0.002) {
        this.startInternal(cur, this.playEndTime, this.playLoopStartTime, true);
        return;
      }
      if (this.playEndTime > this.playLoopStartTime + 0.002) {
        this.startInternal(this.playLoopStartTime, this.playEndTime, this.playLoopStartTime, true);
        return;
      }
    }

    if (this.workletNode && !this.workletIsChunked) {
      try {
        this.workletNode.port.postMessage({ type: 'setLoop', loop: this.loop });
      } catch {
        // ignore if port already closed
      }
    }
  }

  setVolume(val: number): void {
    const safeVol = Math.max(0, Math.min(1, val));
    this.volume = safeVol;
    if (this.gainNode) {
      this.gainNode.gain.value = safeVol;
    }
  }

  private getReportedLatency(ctx: AudioContext): number {
    const baseLat =
      typeof ctx.baseLatency === 'number' && Number.isFinite(ctx.baseLatency) && ctx.baseLatency > 0
        ? ctx.baseLatency
        : 0;
    const outLat =
      typeof ctx.outputLatency === 'number' &&
      Number.isFinite(ctx.outputLatency) &&
      ctx.outputLatency > 0
        ? ctx.outputLatency
        : 0;
    return Math.min(2.0, baseLat + outLat);
  }

  /**
   * Returns the AudioContext timestamp of the audio frame currently audible at the
   * output hardware (speakers/headphones). Uses hardware `getOutputTimestamp()` when
   * available and primed, falling back to `ctx.currentTime - (baseLatency + outputLatency)`.
   * Never advances while the audio render thread has not yet started moving `ctx.currentTime`.
   */
  private getAudibleCtxTime(ctx: AudioContext): number {
    const rawCtx = ctx.currentTime;
    // Before the audio thread processes its first quantum after scheduling, stay at anchor
    if (rawCtx <= this.audioScheduledAtCtxTime + 1e-6) {
      return Math.min(rawCtx, this.audioAnchorCtxTime);
    }

    const reportedLat = this.getReportedLatency(ctx);
    const maxTrustLag = Math.max(0.35, Math.min(0.8, reportedLat + 0.15));

    if (typeof ctx.getOutputTimestamp === 'function') {
      try {
        const ts = ctx.getOutputTimestamp();
        if (
          ts &&
          typeof ts.contextTime === 'number' &&
          typeof ts.performanceTime === 'number' &&
          Number.isFinite(ts.contextTime) &&
          Number.isFinite(ts.performanceTime) &&
          ts.contextTime > 0 &&
          ts.performanceTime > 0
        ) {
          // Only trust fresh hardware timestamps; stale performanceTime after suspend/resume
          // on Windows WASAPI/WebView2 must NOT freeze the playhead behind ctx.currentTime.
          const perfDelta = (performance.now() - ts.performanceTime) / 1000;
          if (perfDelta >= -0.05 && perfDelta <= 0.3) {
            const est = ts.contextTime + Math.max(0, perfDelta);
            const lag = rawCtx - est;
            if (Number.isFinite(est) && lag >= -0.05 && lag <= maxTrustLag) {
              return Math.min(rawCtx, Math.max(0, est));
            }
          }
        }
      } catch {
        // Fall through to latency-compensated currentTime
      }
    }

    return Math.max(0, rawCtx - Math.min(0.5, reportedLat));
  }

  private evaluateWorkletPlaybackTime(audibleCtx: number): { time: number; allowReset: boolean } {
    const anchors = this.workletAnchors;
    if (anchors.length === 0) {
      return { time: this.lastReportedTime, allowReset: false };
    }

    const effectiveAudible = audibleCtx - this.workletGroupDelaySec;
    let activeIdx = 0;
    for (let i = 1; i < anchors.length; i++) {
      if (anchors[i].ctxTime <= effectiveAudible + 1e-6) {
        activeIdx = i;
      } else {
        break;
      }
    }

    // Prune already-passed anchors so the queue stays bounded
    if (activeIdx > 0) {
      anchors.splice(0, activeIdx);
    }

    const anchor = anchors[0];
    const switchedToLoopAnchor =
      anchor !== this.workletActiveAnchorRef && Boolean(anchor.isLoopWrap);
    this.workletActiveAnchorRef = anchor;

    const elapsed = Math.max(0, effectiveAudible - anchor.ctxTime) * anchor.rate;
    const raw = anchor.mediaTime + elapsed;

    if (this.loop && !this.workletIsChunked && this.playEndTime > this.playLoopStartTime) {
      if (raw >= this.playEndTime) {
        const span = this.playEndTime - this.playLoopStartTime;
        const wrapped = this.playLoopStartTime + ((raw - this.playEndTime) % span);
        return { time: wrapped, allowReset: true };
      }
      return { time: raw, allowReset: switchedToLoopAnchor };
    }

    const activeEndT = this.workletIsChunked ? this.workletChunkEndT : this.playEndTime;
    return { time: Math.min(activeEndT, raw), allowReset: false };
  }

  getCurrentPlaybackTime(): number {
    if (!this.playing || this.clockMode === 'pending') return this.lastReportedTime;
    if (this.clockMode === 'worklet' && this.ctx) {
      if (getCtxState(this.ctx) !== 'running') return this.lastReportedTime;
      const audibleCtx = this.getAudibleCtxTime(this.ctx);
      const { time, allowReset } = this.evaluateWorkletPlaybackTime(audibleCtx);
      return allowReset ? time : Math.max(this.lastReportedTime, time);
    }
    if (this.clockMode === 'audio' && this.ctx) {
      if (getCtxState(this.ctx) !== 'running') return this.lastReportedTime;
      const audibleCtx = this.getAudibleCtxTime(this.ctx);
      const elapsed = Math.max(0, audibleCtx - this.audioAnchorCtxTime) * this.rate;
      return Math.min(
        this.playEndTime,
        Math.max(this.lastReportedTime, this.playStartTime + elapsed)
      );
    }
    const elapsed = Math.max(0, performance.now() / 1000 - this.playStartWall) * this.rate;
    return Math.min(this.playEndTime, Math.max(this.lastReportedTime, this.playStartTime + elapsed));
  }

  setRate(val: number): void {
    const safeRate = clampPlaybackRate(val);
    if (Math.abs(safeRate - this.rate) < 1e-6) return;
    if (!this.playing) {
      this.rate = safeRate;
      return;
    }

    const wasPending = this.clockMode === 'pending';
    const cur = this.getCurrentPlaybackTime();
    const endT = this.playEndTime;
    const loopStartT = this.playLoopStartTime;
    const isTargetUnity = Math.abs(safeRate - 1.0) < 1e-6;
    this.rate = safeRate;

    // Live rate change inside active WSOLA Worklet (stay in Worklet while rate !== 1.0)
    if (this.clockMode === 'worklet' && this.workletNode && !isTargetUnity) {
      try {
        // Also update the initial anchor if still in SCHEDULE_LOOKAHEAD_SEC pre-start window
        if (this.workletAnchors.length === 1 && this.ctx) {
          const effectiveAudible =
            this.getAudibleCtxTime(this.ctx) - this.workletGroupDelaySec;
          if (effectiveAudible <= this.workletAnchors[0].ctxTime + 1e-6) {
            this.workletAnchors[0].rate = safeRate;
          }
        }
        this.workletNode.port.postMessage({ type: 'setRate', rate: safeRate });
        return;
      } catch {
        // Fall through to reschedule
      }
    }

    // Live rate change in wall-clock mode (no AudioBuffer): re-anchor smoothly, keeping loopStartT
    if (this.clockMode === 'wall') {
      this.playStartTime = cur;
      this.playStartWall = performance.now() / 1000;
      this.lastReportedTime = cur;
      return;
    }

    // Pending async startup or switching between 1.0× passthrough and WSOLA: preserve loopStartT
    const minRem = wasPending ? 0 : 0.002;
    if (endT > cur + minRem) {
      this.startInternal(cur, endT, loopStartT, true);
    } else if (this.loop && endT > loopStartT + minRem) {
      this.startInternal(loopStartT, endT, loopStartT, true);
    }
  }

  async decodeAudioDataOnly(
    bytes: Uint8Array
  ): Promise<{ buffer: AudioBuffer; mono: Float32Array }> {
    const ctx = this.ensureContext(false);
    return decodeAudioPure(ctx, bytes);
  }

  soundObjectToBuffer(
    sound: Pick<SoundObject, 'channels' | 'dx'>
  ): { buffer: AudioBuffer; mono: Float32Array };
  soundObjectToBuffer(
    channels: number[][],
    sampleRate: number
  ): { buffer: AudioBuffer; mono: Float32Array };
  soundObjectToBuffer(
    soundOrChannels: Pick<SoundObject, 'channels' | 'dx'> | number[][],
    sampleRateArg?: number
  ): { buffer: AudioBuffer; mono: Float32Array } {
    const rawChannels = Array.isArray(soundOrChannels)
      ? soundOrChannels
      : soundOrChannels.channels;
    const rawSrCandidate = Array.isArray(soundOrChannels)
      ? (sampleRateArg ?? 16000)
      : typeof soundOrChannels.dx === 'number' &&
          Number.isFinite(soundOrChannels.dx) &&
          soundOrChannels.dx > 0
        ? 1 / soundOrChannels.dx
        : 16000;
    const validRawSr =
      typeof rawSrCandidate === 'number' &&
      Number.isFinite(rawSrCandidate) &&
      rawSrCandidate > 0
        ? rawSrCandidate
        : 16000;
    const targetSr = Math.max(
      MIN_SAFE_SAMPLE_RATE,
      Math.min(MAX_SAFE_SAMPLE_RATE, Math.round(validRawSr))
    );

    const ctx = this.ensureContext(false);
    const srcChCount = Array.isArray(rawChannels)
      ? Math.min(MAX_SAFE_CHANNELS, rawChannels.length)
      : 0;
    const ny = Math.max(1, srcChCount);

    let rawNx = 0;
    for (let ch = 0; ch < srcChCount; ch++) {
      const len = rawChannels[ch]?.length ?? 0;
      if (len > rawNx) rawNx = len;
    }

    const needsResample =
      rawNx > 0 && (validRawSr < MIN_SAFE_SAMPLE_RATE || validRawSr > MAX_SAFE_SAMPLE_RATE);

    if (needsResample) {
      const safeSrcSr = Math.max(100, validRawSr);
      const resampledChannels: Float32Array[] = [];
      for (let ch = 0; ch < ny; ch++) {
        const src = rawChannels[ch] || [];
        const tmp = new Float32Array(rawNx);
        for (let i = 0; i < rawNx; i++) tmp[i] = src[i] ?? 0;
        resampledChannels.push(resampleFloat32(tmp, safeSrcSr, targetSr));
      }
      const nx = resampledChannels[0]?.length ?? 0;
      const buffer = ctx.createBuffer(ny, Math.max(1, nx), targetSr);
      for (let ch = 0; ch < ny; ch++) {
        buffer.getChannelData(ch).set(resampledChannels[ch]);
      }
      if (nx === 0) {
        try {
          Object.defineProperty(buffer, 'duration', { value: 0, configurable: true });
        } catch {
          // ignore if non-configurable
        }
        return { buffer, mono: new Float32Array(0) };
      }
      const mono = downmixAudioBufferToMono(buffer, nx);
      return { buffer, mono };
    }

    const nx = rawNx;
    const buffer = ctx.createBuffer(ny, Math.max(1, nx), targetSr);
    if (nx === 0) {
      for (let ch = 0; ch < ny; ch++) {
        buffer.getChannelData(ch).fill(0);
      }
      try {
        Object.defineProperty(buffer, 'duration', { value: 0, configurable: true });
      } catch {
        // ignore if non-configurable
      }
      return { buffer, mono: new Float32Array(0) };
    }

    for (let ch = 0; ch < ny; ch++) {
      const dst = buffer.getChannelData(ch);
      const src = rawChannels[ch] || [];
      for (let i = 0; i < nx; i++) dst[i] = src[i] ?? 0;
    }
    const mono = downmixAudioBufferToMono(buffer, nx);
    return { buffer, mono };
  }

  async decodeAudioBytes(
    bytes: Uint8Array,
    offset = 0,
    opts?: { activate?: boolean }
  ): Promise<{ buffer: AudioBuffer; mono: Float32Array }> {
    const decoded = await this.decodeAudioDataOnly(bytes);
    if (opts?.activate !== false) {
      this.stop(false);
      this.buffer = decoded.buffer.length > 0 && decoded.buffer.duration > 0 ? decoded.buffer : null;
      this.offset = offset;
    }
    return decoded;
  }

  loadFromSoundObject(
    channels: number[][],
    sampleRate: number,
    offset = 0,
    opts?: { activate?: boolean }
  ): { buffer: AudioBuffer; mono: Float32Array } {
    const decoded = this.soundObjectToBuffer(channels, sampleRate);
    if (opts?.activate !== false) {
      this.stop(false);
      this.buffer = decoded.mono.length > 0 && decoded.buffer.duration > 0 ? decoded.buffer : null;
      this.offset = offset;
    }
    return decoded;
  }

  setBuffer(buffer: AudioBuffer | null, offset = 0): void {
    this.stop(false);
    this.buffer = buffer && buffer.length > 0 && buffer.duration > 0 ? buffer : null;
    this.offset = offset;
  }

  clear(): void {
    this.stop(true);
    this.buffer = null;
    this.offset = 0;
  }

  dispose(): void {
    this.clear();
    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {
        // ignore
      }
      this.gainNode = null;
    }
    if (this.ctx) {
      const ctxToClose = this.ctx;
      this.detachContextListener(ctxToClose);
      this.ctx = null;
      if (typeof ctxToClose.close === 'function') {
        void ctxToClose.close().catch(() => {});
      }
    }
  }

  private cleanupSourceOnly(): void {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        // ignore
      }
      try {
        this.source.disconnect();
      } catch {
        // ignore
      }
      this.source = null;
    }
    this.activeTickFn = null;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private cleanupWorkletOnly(): void {
    this.activeTickFn = null;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.workletNode) {
      const node = this.workletNode;
      this.workletNode = null;
      try {
        node.port.onmessage = null;
        node.port.postMessage({ type: 'dispose' });
      } catch {
        // ignore
      }
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    this.workletSliceOriginSec = 0;
    this.workletChunkEndT = 0;
    this.workletIsChunked = false;
    this.workletAnchors = [];
    this.workletEndedAtCtxTime = null;
    this.workletActiveAnchorRef = null;
  }

  private teardownActiveNodes(): void {
    this.playToken++;
    this.clockMode = 'pending';
    this.cleanupSourceOnly();
    this.cleanupWorkletOnly();
  }

  private startContextDrivenTick(ctx: AudioContext, tick: () => void): void {
    this.activeTickFn = tick;
    const st = getCtxState(ctx);
    if (st === 'closed') {
      this.stop(false);
      return;
    }
    if (st === 'running') {
      this.rafId = requestAnimationFrame(tick);
    }
  }

  /**
   * Native 1.0× zero-overhead passthrough via AudioBufferSourceNode.
   */
  private scheduleNativePassthrough(
    ctx: AudioContext,
    token: number,
    startT: number,
    endT: number,
    loopStartT: number,
    bufStart: number,
    bufDur: number,
    delay: number
  ): void {
    if (token !== this.playToken || !this.playing || !this.buffer) return;
    if (getCtxState(ctx) === 'closed') {
      this.stop(false);
      return;
    }

    const nowCtx = ctx.currentTime;
    const anchorCtx = nowCtx + SCHEDULE_LOOKAHEAD_SEC;
    const srcStartCtx = anchorCtx + delay;
    const srcStopCtx = srcStartCtx + bufDur;

    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = 1.0;
    src.connect(this.gainNode!);
    src.start(srcStartCtx, bufStart);
    src.stop(srcStopCtx);
    this.source = src;

    this.clockMode = 'audio';
    this.playStartTime = startT;
    this.audioAnchorCtxTime = anchorCtx;
    this.audioScheduledAtCtxTime = nowCtx;

    const expectedEndCtx = anchorCtx + (endT - startT);

    const tick = () => {
      this.rafId = null;
      if (!this.playing || token !== this.playToken) return;

      const st = getCtxState(ctx);
      if (st === 'closed') {
        this.stop(false);
        return;
      }
      if (st !== 'running') {
        this.activeTickFn = tick;
        return;
      }

      const rawCtx = ctx.currentTime;
      const audibleCtx = this.getAudibleCtxTime(ctx);
      const elapsed = Math.max(0, audibleCtx - anchorCtx);
      const cur = Math.max(this.lastReportedTime, startT + elapsed);
      const safetyEndCtx = expectedEndCtx + Math.min(2.5, this.getReportedLatency(ctx) + 0.35);

      if (cur >= endT || rawCtx >= safetyEndCtx) {
        if (this.loop) {
          this.startInternal(loopStartT, endT, loopStartT, true);
          return;
        }
        this.lastReportedTime = endT;
        this.callbacks.onTimeUpdate(endT, true);
        this.stop(false);
        return;
      }

      if (Math.abs(cur - this.lastReportedTime) > 1e-6) {
        this.lastReportedTime = cur;
        this.callbacks.onTimeUpdate(cur, true);
      }
      this.rafId = requestAnimationFrame(tick);
    };

    this.startContextDrivenTick(ctx, tick);
  }

  /**
   * Pure-JS WSOLA fallback when AudioWorklet is unavailable: synthesizes pitch-preserving
   * time-stretched chunks capped at MAX_FALLBACK_CHUNK_SEC (12s) and chains them seamlessly
   * to prevent OOM on long recordings.
   */
  private scheduleWsolaFallbackPlayback(
    ctx: AudioContext,
    token: number,
    startT: number,
    endT: number,
    loopStartT: number,
    isContinuation = false
  ): void {
    if (token !== this.playToken || !this.playing || !this.buffer) return;
    if (getCtxState(ctx) === 'closed') {
      this.stop(false);
      return;
    }

    const buf = this.buffer;
    const rate = this.rate;
    const audioStartT = Math.max(startT, this.offset);
    const bufStart = Math.max(0, startT - this.offset);
    const fullBufDur = Math.max(0, Math.min(buf.duration - bufStart, endT - audioStartT));
    const delay = Math.max(0, (this.offset - startT) / rate);

    if (fullBufDur <= 0.001) {
      this.playStartTime = startT;
      this.startWallClockLoop(token);
      return;
    }

    const isPartialChunk = fullBufDur > MAX_FALLBACK_CHUNK_SEC + 1e-6;
    const chunkBufDur = isPartialChunk ? MAX_FALLBACK_CHUNK_SEC : fullBufDur;
    const chunkEndT = isPartialChunk ? Math.min(endT, audioStartT + chunkBufDur) : endT;

    const sr = buf.sampleRate;
    const nCh = Math.max(1, Math.min(MAX_SAFE_CHANNELS, buf.numberOfChannels));
    const startIdx = Math.max(0, Math.min(buf.length, Math.round(bufStart * sr)));
    const endIdx = Math.max(startIdx, Math.min(buf.length, Math.round((bufStart + chunkBufDur) * sr)));
    const srcChannels: Float32Array[] = [];
    for (let c = 0; c < nCh; c++) {
      srcChannels.push(buf.getChannelData(c).subarray(startIdx, endIdx));
    }

    const stretched = wsolaTimeStretch(srcChannels, sr, rate);
    const outLen = stretched[0]?.length ?? 0;
    if (outLen <= 0) {
      this.playStartTime = startT;
      this.startWallClockLoop(token);
      return;
    }

    const stretchedBuf = ctx.createBuffer(nCh, outLen, sr);
    for (let c = 0; c < nCh; c++) {
      stretchedBuf.getChannelData(c).set(stretched[c]);
    }

    const nowCtx = ctx.currentTime;
    const anchorCtx = nowCtx + (isContinuation ? 0 : SCHEDULE_LOOKAHEAD_SEC);
    const srcStartCtx = anchorCtx + delay;
    const srcStopCtx = srcStartCtx + stretchedBuf.duration;

    const src = ctx.createBufferSource();
    src.buffer = stretchedBuf;
    src.playbackRate.value = 1.0;
    src.connect(this.gainNode!);
    src.start(srcStartCtx, 0);
    src.stop(srcStopCtx);
    this.source = src;

    this.clockMode = 'audio';
    this.playStartTime = startT;
    this.playEndTime = endT;
    this.playLoopStartTime = loopStartT;
    this.audioAnchorCtxTime = anchorCtx;
    this.audioScheduledAtCtxTime = nowCtx;

    const expectedChunkEndCtx = anchorCtx + (chunkEndT - startT) / rate;

    const tick = () => {
      this.rafId = null;
      if (!this.playing || token !== this.playToken) return;

      const st = getCtxState(ctx);
      if (st === 'closed') {
        this.stop(false);
        return;
      }
      if (st !== 'running') {
        this.activeTickFn = tick;
        return;
      }

      const rawCtx = ctx.currentTime;
      const audibleCtx = this.getAudibleCtxTime(ctx);
      const elapsed = Math.max(0, audibleCtx - anchorCtx) * rate;
      const cur = Math.max(this.lastReportedTime, startT + elapsed);
      const safetyChunkEndCtx =
        expectedChunkEndCtx + Math.min(2.5, this.getReportedLatency(ctx) + 0.35);

      if (cur >= chunkEndT || rawCtx >= safetyChunkEndCtx) {
        if (isPartialChunk && chunkEndT < endT - 1e-6) {
          this.cleanupSourceOnly();
          this.lastReportedTime = chunkEndT;
          this.callbacks.onTimeUpdate(chunkEndT, true);
          this.scheduleWsolaFallbackPlayback(ctx, token, chunkEndT, endT, loopStartT, true);
          return;
        }
        if (this.loop) {
          this.startInternal(loopStartT, endT, loopStartT, true);
          return;
        }
        this.lastReportedTime = endT;
        this.callbacks.onTimeUpdate(endT, true);
        this.stop(false);
        return;
      }

      if (Math.abs(cur - this.lastReportedTime) > 1e-6) {
        this.lastReportedTime = cur;
        this.callbacks.onTimeUpdate(cur, true);
      }
      this.rafId = requestAnimationFrame(tick);
    };

    this.startContextDrivenTick(ctx, tick);
  }

  /**
   * Real-time streaming pitch-preserving WSOLA via inline Blob-URL AudioWorkletNode.
   * Supports seamless audio-thread looping to loopStartFrame, bounded chunking for long audio,
   * and live rate switching.
   */
  private scheduleWsolaWorkletPlayback(
    ctx: AudioContext,
    token: number,
    startT: number,
    endT: number,
    loopStartT: number,
    isContinuation = false
  ): void {
    if (token !== this.playToken || !this.playing || !this.buffer) return;
    if (getCtxState(ctx) === 'closed') {
      this.stop(false);
      return;
    }

    const buf = this.buffer;
    const targetSr = ctx.sampleRate;
    const bufSr = buf.sampleRate;
    const nCh = Math.max(1, Math.min(MAX_SAFE_CHANNELS, buf.numberOfChannels));
    const params = computeWsolaParams(targetSr);

    let node: AudioWorkletNode;
    try {
      node = new AudioWorkletNode(ctx, WSOLA_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [nCh]
      });
    } catch {
      this.scheduleWsolaFallbackPlayback(ctx, token, startT, endT, loopStartT, isContinuation);
      return;
    }

    const needsResample = Math.abs(bufSr - targetSr) >= 1;
    const maxChunkSec = needsResample ? MAX_WORKLET_RESAMPLE_CHUNK_SEC : MAX_WORKLET_CHUNK_SEC;
    const fullRequiredSpan = this.loop
      ? endT - Math.min(startT, loopStartT)
      : endT - startT;
    const isChunked = fullRequiredSpan > maxChunkSec + 1e-6;
    const chunkEndT = isChunked ? Math.min(endT, startT + maxChunkSec) : endT;
    const workletLoop = !isChunked && this.loop;

    const marginBuf = Math.ceil(((params.winSize + params.searchRadius) / targetSr) * bufSr) + 16;
    const minNeededT = workletLoop ? Math.min(startT, loopStartT) : startT;
    const rawMinBuf = Math.floor((minNeededT - this.offset) * bufSr);
    const rawMaxBuf = Math.ceil((chunkEndT - this.offset) * bufSr);
    const sliceStartBuf = Math.max(0, Math.min(buf.length, rawMinBuf - marginBuf));
    const sliceEndBuf = Math.max(sliceStartBuf, Math.min(buf.length, rawMaxBuf + marginBuf));
    const sliceOriginSec = this.offset + sliceStartBuf / bufSr;

    const channels: Float32Array[] = [];
    const transferables: Transferable[] = [];
    for (let c = 0; c < nCh; c++) {
      const slice = buf.getChannelData(c).slice(sliceStartBuf, sliceEndBuf);
      const ready = needsResample ? resampleFloat32(slice, bufSr, targetSr) : slice;
      channels.push(ready);
      transferables.push(ready.buffer);
    }

    let mono: Float32Array | null = null;
    if (nCh > 1) {
      mono = downmixChannelsToMono(channels);
      transferables.push(mono.buffer);
    }

    const startFrame = Math.round((startT - sliceOriginSec) * targetSr);
    const endFrame = Math.round((chunkEndT - sliceOriginSec) * targetSr);
    const loopStartFrame = Math.round(((workletLoop ? loopStartT : startT) - sliceOriginSec) * targetSr);

    const nowCtx = ctx.currentTime;
    const anchorCtx = nowCtx + (isContinuation ? 0 : SCHEDULE_LOOKAHEAD_SEC);

    node.connect(this.gainNode!);
    this.workletNode = node;
    this.clockMode = 'worklet';
    this.workletSliceOriginSec = sliceOriginSec;
    this.workletChunkEndT = chunkEndT;
    this.workletIsChunked = isChunked;
    this.audioAnchorCtxTime = anchorCtx;
    this.audioScheduledAtCtxTime = nowCtx;
    this.workletGroupDelaySec = 128 / targetSr;
    this.workletEndedAtCtxTime = null;

    const initialAnchor: WorkletTimelineAnchor = {
      ctxTime: anchorCtx,
      mediaTime: startT,
      rate: this.rate
    };
    this.workletAnchors = [initialAnchor];
    this.workletActiveAnchorRef = initialAnchor;

    node.port.onmessage = (ev: MessageEvent) => {
      if (token !== this.playToken || !this.playing) return;
      const msg = ev.data as
        | { type: 'started'; ctxTime: number; rate?: number }
        | { type: 'rateChanged'; ctxTime: number; mediaTime: number; rate: number }
        | { type: 'looped'; ctxTime: number; mediaTime: number; rate: number }
        | { type: 'ended'; ctxTime: number }
        | null;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'started' && Number.isFinite(msg.ctxTime)) {
        if (this.workletAnchors.length > 0) {
          if (Math.abs(msg.ctxTime - this.workletAnchors[0].ctxTime) > 0.002) {
            this.workletAnchors[0].ctxTime = msg.ctxTime;
            this.audioAnchorCtxTime = msg.ctxTime;
          }
          if (typeof msg.rate === 'number' && Number.isFinite(msg.rate)) {
            this.workletAnchors[0].rate = clampPlaybackRate(msg.rate);
          }
        }
      } else if (
        msg.type === 'rateChanged' &&
        Number.isFinite(msg.ctxTime) &&
        Number.isFinite(msg.mediaTime) &&
        Number.isFinite(msg.rate)
      ) {
        this.workletAnchors.push({
          ctxTime: msg.ctxTime,
          mediaTime: msg.mediaTime,
          rate: msg.rate
        });
      } else if (
        msg.type === 'looped' &&
        Number.isFinite(msg.ctxTime) &&
        Number.isFinite(msg.mediaTime) &&
        Number.isFinite(msg.rate)
      ) {
        this.workletAnchors.push({
          ctxTime: msg.ctxTime,
          mediaTime: msg.mediaTime,
          rate: msg.rate,
          isLoopWrap: true
        });
      } else if (msg.type === 'ended' && Number.isFinite(msg.ctxTime)) {
        this.workletEndedAtCtxTime = msg.ctxTime;
      }
    };

    node.port.postMessage(
      {
        type: 'start',
        channels,
        mono,
        startFrame,
        endFrame,
        loopStartFrame,
        sliceOriginSec,
        loop: workletLoop,
        rate: this.rate,
        targetStartCtxTime: anchorCtx
      },
      transferables
    );

    const finishOrChainChunk = () => {
      if (isChunked && chunkEndT < endT - 1e-6) {
        this.cleanupWorkletOnly();
        this.lastReportedTime = chunkEndT;
        this.callbacks.onTimeUpdate(chunkEndT, true);
        this.scheduleWsolaWorkletPlayback(ctx, token, chunkEndT, endT, loopStartT, true);
        return;
      }
      if (this.loop) {
        this.startInternal(loopStartT, endT, loopStartT, true);
        return;
      }
      this.lastReportedTime = endT;
      this.callbacks.onTimeUpdate(endT, true);
      this.stop(false);
    };

    const tick = () => {
      this.rafId = null;
      if (!this.playing || token !== this.playToken) return;

      const st = getCtxState(ctx);
      if (st === 'closed') {
        this.stop(false);
        return;
      }
      if (st !== 'running') {
        this.activeTickFn = tick;
        return;
      }

      const rawCtx = ctx.currentTime;
      const audibleCtx = this.getAudibleCtxTime(ctx);

      if (this.workletEndedAtCtxTime !== null) {
        const endAudibleTarget = this.workletEndedAtCtxTime + this.workletGroupDelaySec;
        const safetyEndCtx =
          this.workletEndedAtCtxTime + Math.min(2.5, this.getReportedLatency(ctx) + 0.35);
        if (audibleCtx >= endAudibleTarget || rawCtx >= safetyEndCtx) {
          finishOrChainChunk();
          return;
        }
      }

      const { time, allowReset } = this.evaluateWorkletPlaybackTime(audibleCtx);
      const cur = allowReset ? time : Math.max(this.lastReportedTime, time);

      // Non-loop / chunked-boundary safety guard in case the Worklet ended message was delayed
      if ((!this.loop || isChunked) && this.workletAnchors.length > 0) {
        const lastAnchor = this.workletAnchors[this.workletAnchors.length - 1];
        const expectedEndCtx =
          lastAnchor.ctxTime +
          Math.max(0, chunkEndT - lastAnchor.mediaTime) / Math.max(0.25, lastAnchor.rate);
        const safetyEndCtx = expectedEndCtx + Math.min(2.5, this.getReportedLatency(ctx) + 0.45);
        if (rawCtx >= safetyEndCtx || (isChunked && chunkEndT < endT - 1e-6 && cur >= chunkEndT - 1e-6)) {
          finishOrChainChunk();
          return;
        }
      }

      if (Math.abs(cur - this.lastReportedTime) > 1e-6) {
        this.lastReportedTime = cur;
        this.callbacks.onTimeUpdate(cur, true);
      }
      this.rafId = requestAnimationFrame(tick);
    };

    this.startContextDrivenTick(ctx, tick);
  }

  private startWallClockLoop(token: number): void {
    this.clockMode = 'wall';
    this.playStartWall = performance.now() / 1000;

    const tick = () => {
      this.rafId = null;
      if (!this.playing || token !== this.playToken) return;
      const elapsed = Math.max(0, performance.now() / 1000 - this.playStartWall) * this.rate;
      const cur = Math.max(this.lastReportedTime, this.playStartTime + elapsed);
      if (cur >= this.playEndTime) {
        if (this.loop) {
          this.startInternal(this.playLoopStartTime, this.playEndTime, this.playLoopStartTime, true);
          return;
        }
        this.lastReportedTime = this.playEndTime;
        this.callbacks.onTimeUpdate(this.playEndTime, true);
        this.stop(false);
        return;
      }
      if (Math.abs(cur - this.lastReportedTime) > 1e-6) {
        this.lastReportedTime = cur;
        this.callbacks.onTimeUpdate(cur, true);
      }
      this.rafId = requestAnimationFrame(tick);
    };

    this.activeTickFn = tick;
    this.rafId = requestAnimationFrame(tick);
  }

  private startInternal(
    startT: number,
    endT: number,
    loopStartT: number,
    suppressPlayingFlicker: boolean
  ): void {
    if (!Number.isFinite(startT) || !Number.isFinite(endT) || endT <= startT) return;
    const effectiveLoopStart =
      Number.isFinite(loopStartT) && loopStartT < endT ? loopStartT : startT;

    const wasPlaying = this.playing;
    this.teardownActiveNodes();

    const token = ++this.playToken;
    this.playing = true;
    this.clockMode = 'pending';
    this.playStartTime = startT;
    this.playEndTime = endT;
    this.playLoopStartTime = effectiveLoopStart;
    this.lastReportedTime = startT;

    if (!wasPlaying || !suppressPlayingFlicker) {
      if (!wasPlaying) {
        this.callbacks.onPlayingChange(true);
      }
    }
    this.callbacks.onTimeUpdate(startT, true);

    if (this.buffer) {
      const isUnityRate = Math.abs(this.rate - 1.0) < 1e-6;

      if (isUnityRate) {
        const bufStart = Math.max(0, startT - this.offset);
        const bufDur = Math.max(
          0,
          Math.min(this.buffer.duration - bufStart, endT - Math.max(startT, this.offset))
        );
        const delay = Math.max(0, this.offset - startT);

        if (bufDur > 0.001) {
          const ctx = this.ensureContext(false);
          if (getCtxState(ctx) !== 'running') {
            const resumePromise = ctx.resume();
            void resumePromise.then(
              () => {
                if (token !== this.playToken || !this.playing) return;
                this.scheduleNativePassthrough(
                  ctx,
                  token,
                  startT,
                  endT,
                  effectiveLoopStart,
                  bufStart,
                  bufDur,
                  delay
                );
              },
              () => {
                if (token === this.playToken && this.playing) {
                  this.stop(false);
                }
              }
            );
            return;
          }
          this.scheduleNativePassthrough(
            ctx,
            token,
            startT,
            endT,
            effectiveLoopStart,
            bufStart,
            bufDur,
            delay
          );
          return;
        }
      } else {
        // Non-1.0× pitch-preserving WSOLA path
        const spanMin = this.loop ? Math.min(startT, effectiveLoopStart) : startT;
        const overlapStart = Math.max(spanMin, this.offset);
        const overlapEnd = Math.min(endT, this.offset + this.buffer.duration);

        if (overlapEnd - overlapStart > 0.001) {
          const ctx = this.ensureContext(false);
          const needsResume = getCtxState(ctx) !== 'running';
          const workletReadyNow = isWsolaWorkletReady(ctx);

          if (!needsResume && workletReadyNow) {
            this.scheduleWsolaWorkletPlayback(ctx, token, startT, endT, effectiveLoopStart);
            return;
          }

          const resumePromise = needsResume ? ctx.resume() : Promise.resolve();
          const regPromise = ensureWsolaWorkletRegistered(ctx);
          void Promise.all([resumePromise, regPromise]).then(
            ([, workletOk]) => {
              if (token !== this.playToken || !this.playing) return;
              if (workletOk) {
                this.scheduleWsolaWorkletPlayback(ctx, token, startT, endT, effectiveLoopStart);
              } else {
                this.scheduleWsolaFallbackPlayback(ctx, token, startT, endT, effectiveLoopStart);
              }
            },
            () => {
              if (token === this.playToken && this.playing) {
                this.stop(false);
              }
            }
          );
          return;
        }
      }
    }

    this.startWallClockLoop(token);
  }

  /**
   * Start playback from `startT` to `endT`.
   * When looping is enabled, reaching `endT` wraps seamlessly to `loopStartT` (defaults to `startT`).
   */
  start(startT: number, endT: number, loopStartT?: number): void {
    const resolvedLoopStart =
      loopStartT !== undefined && Number.isFinite(loopStartT) && loopStartT < endT
        ? loopStartT
        : startT;
    this.startInternal(startT, endT, resolvedLoopStart, false);
  }

  stop(resetTime = false, resetTarget = 0): void {
    this.teardownActiveNodes();
    const wasPlaying = this.playing;
    this.playing = false;
    if (wasPlaying) this.callbacks.onPlayingChange(false);
    if (resetTime) {
      this.lastReportedTime = resetTarget;
      this.callbacks.onTimeUpdate(resetTarget, false);
    }
  }
}
