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

/**
 * 将任意声道数的 AudioBuffer 均权下混为单声道 Float32Array。
 */
function downmixAudioBufferToMono(buffer: AudioBuffer, lengthOverride?: number): Float32Array {
  const len = lengthOverride ?? buffer.length;
  const nCh = buffer.numberOfChannels;
  const mono = new Float32Array(len);
  if (nCh <= 0 || len <= 0) return mono;
  const ch0 = buffer.getChannelData(0);
  if (nCh === 1) {
    mono.set(len === ch0.length ? ch0 : ch0.subarray(0, len));
    return mono;
  }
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
  private clockMode: 'audio' | 'worklet' | 'wall' = 'wall';
  private playStartWall = 0;
  private playStartTime = 0;
  private playEndTime = 0;
  private playLoopStartTime = 0;
  private audioAnchorCtxTime = 0;
  private audioScheduledAtCtxTime = 0;
  private workletAnchors: WorkletTimelineAnchor[] = [];
  private workletGroupDelaySec = 0;
  private workletEndedAtCtxTime: number | null = null;
  private workletActiveAnchorRef: WorkletTimelineAnchor | null = null;
  private lastReportedTime = 0;
  private rafId: number | null = null;
  private callbacks: AudioPlaybackCallbacks;

  constructor(callbacks: AudioPlaybackCallbacks, initialVolume = 0.9) {
    this.callbacks = callbacks;
    this.volume = Math.max(0, Math.min(1, initialVolume));
  }

  ensureContext(autoResume = false): AudioContext {
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      try {
        this.ctx = new AC({ latencyHint: 'interactive' });
      } catch {
        this.ctx = new AC();
      }
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.volume;
      this.gainNode.connect(this.ctx.destination);
      // Warm up the inline WSOLA AudioWorkletProcessor once per AudioContext
      void ensureWsolaWorkletRegistered(this.ctx);
    }
    if (autoResume && this.ctx.state === 'suspended') {
      void this.ctx.resume();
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
    this.loop = Boolean(next);
    if (this.workletNode) {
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
          // Bound high-res interpolation so a stalled hardware stream can never run away
          const perfDelta = (performance.now() - ts.performanceTime) / 1000;
          const clampedDelta = Math.max(-0.05, Math.min(0.25, perfDelta));
          const est = ts.contextTime + clampedDelta;
          const lag = rawCtx - est;
          if (Number.isFinite(est) && lag >= -0.05 && lag <= 2.5) {
            return Math.min(rawCtx, Math.max(0, est));
          }
        }
      } catch {
        // Fall through to latency-compensated currentTime
      }
    }

    return Math.max(0, rawCtx - this.getReportedLatency(ctx));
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

    if (this.loop && this.playEndTime > this.playLoopStartTime) {
      if (raw >= this.playEndTime) {
        const span = this.playEndTime - this.playLoopStartTime;
        const wrapped = this.playLoopStartTime + ((raw - this.playEndTime) % span);
        return { time: wrapped, allowReset: true };
      }
      return { time: raw, allowReset: switchedToLoopAnchor };
    }

    return { time: Math.min(this.playEndTime, raw), allowReset: false };
  }

  getCurrentPlaybackTime(): number {
    if (!this.playing) return this.lastReportedTime;
    if (this.clockMode === 'worklet' && this.ctx) {
      if (this.ctx.state !== 'running') return this.lastReportedTime;
      const audibleCtx = this.getAudibleCtxTime(this.ctx);
      const { time, allowReset } = this.evaluateWorkletPlaybackTime(audibleCtx);
      return allowReset ? time : Math.max(this.lastReportedTime, time);
    }
    if (this.clockMode === 'audio' && this.ctx) {
      if (this.ctx.state !== 'running') return this.lastReportedTime;
      const audibleCtx = this.getAudibleCtxTime(this.ctx);
      const elapsed = Math.max(0, audibleCtx - this.audioAnchorCtxTime) * this.rate;
      return Math.min(this.playEndTime, Math.max(this.lastReportedTime, this.playStartTime + elapsed));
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

    const cur = this.getCurrentPlaybackTime();
    const endT = this.playEndTime;
    const loopStartT = this.playLoopStartTime;
    const isTargetUnity = Math.abs(safeRate - 1.0) < 1e-6;
    this.rate = safeRate;

    // Live rate change inside active WSOLA Worklet (stay in Worklet while rate !== 1.0)
    if (this.clockMode === 'worklet' && this.workletNode && !isTargetUnity) {
      try {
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

    // Switching between 1.0× passthrough and WSOLA (or fallback stretched buffer): preserve loopStartT
    if (endT > cur + 0.002) {
      this.startInternal(cur, endT, loopStartT, true);
    } else if (this.loop && endT > loopStartT + 0.002) {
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
    const channels = Array.isArray(soundOrChannels)
      ? soundOrChannels
      : soundOrChannels.channels;
    const sampleRate = Array.isArray(soundOrChannels)
      ? (sampleRateArg ?? 16000)
      : Math.round(1 / Math.max(1e-9, soundOrChannels.dx));
    const ctx = this.ensureContext(false);
    const ny = Math.max(1, channels.length);
    const nx = channels[0]?.length || 0;
    const buffer = ctx.createBuffer(ny, Math.max(1, nx), Math.max(1000, Math.round(sampleRate)));
    for (let ch = 0; ch < ny; ch++) {
      const dst = buffer.getChannelData(ch);
      const src = channels[ch] || [];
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
      this.buffer = decoded.buffer;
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
      this.buffer = decoded.buffer;
      this.offset = offset;
    }
    return decoded;
  }

  setBuffer(buffer: AudioBuffer | null, offset = 0): void {
    this.stop(false);
    this.buffer = buffer;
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
      this.ctx = null;
      if (typeof ctxToClose.close === 'function') {
        void ctxToClose.close().catch(() => {});
      }
    }
  }

  private teardownActiveNodes(): void {
    this.playToken++;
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
    this.workletAnchors = [];
    this.workletEndedAtCtxTime = null;
    this.workletActiveAnchorRef = null;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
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
    this.audioAnchorCtxTime = anchorCtx;
    this.audioScheduledAtCtxTime = nowCtx;

    const expectedEndCtx = anchorCtx + (endT - startT);

    const tick = () => {
      if (!this.playing || token !== this.playToken) return;

      if (ctx.state !== 'running') {
        this.rafId = requestAnimationFrame(tick);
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

    this.rafId = requestAnimationFrame(tick);
  }

  /**
   * Pure-JS WSOLA fallback when AudioWorklet is unavailable: synthesizes a pitch-preserving
   * time-stretched AudioBuffer for [startT, endT] and plays it at 1.0× via AudioBufferSourceNode.
   */
  private scheduleWsolaFallbackPlayback(
    ctx: AudioContext,
    token: number,
    startT: number,
    endT: number,
    loopStartT: number
  ): void {
    if (token !== this.playToken || !this.playing || !this.buffer) return;
    const buf = this.buffer;
    const rate = this.rate;
    const bufStart = Math.max(0, startT - this.offset);
    const bufDur = Math.max(
      0,
      Math.min(buf.duration - bufStart, endT - Math.max(startT, this.offset))
    );
    const delay = Math.max(0, (this.offset - startT) / rate);

    if (bufDur <= 0.001) {
      this.startWallClockLoop(token);
      return;
    }

    const sr = buf.sampleRate;
    const nCh = Math.max(1, buf.numberOfChannels);
    const startIdx = Math.max(0, Math.min(buf.length, Math.floor(bufStart * sr)));
    const endIdx = Math.max(startIdx, Math.min(buf.length, Math.ceil((bufStart + bufDur) * sr)));
    const srcChannels: Float32Array[] = [];
    for (let c = 0; c < nCh; c++) {
      srcChannels.push(buf.getChannelData(c).subarray(startIdx, endIdx));
    }

    const stretched = wsolaTimeStretch(srcChannels, sr, rate);
    const outLen = stretched[0]?.length ?? 0;
    if (outLen <= 0) {
      this.startWallClockLoop(token);
      return;
    }

    const stretchedBuf = ctx.createBuffer(nCh, outLen, sr);
    for (let c = 0; c < nCh; c++) {
      stretchedBuf.getChannelData(c).set(stretched[c]);
    }

    const nowCtx = ctx.currentTime;
    const anchorCtx = nowCtx + SCHEDULE_LOOKAHEAD_SEC;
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
    this.audioAnchorCtxTime = anchorCtx;
    this.audioScheduledAtCtxTime = nowCtx;

    const expectedEndCtx = anchorCtx + (endT - startT) / rate;

    const tick = () => {
      if (!this.playing || token !== this.playToken) return;

      if (ctx.state !== 'running') {
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      const rawCtx = ctx.currentTime;
      const audibleCtx = this.getAudibleCtxTime(ctx);
      const elapsed = Math.max(0, audibleCtx - anchorCtx) * rate;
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

    this.rafId = requestAnimationFrame(tick);
  }

  /**
   * Real-time streaming pitch-preserving WSOLA via inline Blob-URL AudioWorkletNode.
   * Supports seamless audio-thread looping to loopStartFrame and live rate switching.
   */
  private scheduleWsolaWorkletPlayback(
    ctx: AudioContext,
    token: number,
    startT: number,
    endT: number,
    loopStartT: number
  ): void {
    if (token !== this.playToken || !this.playing || !this.buffer) return;
    const buf = this.buffer;
    const targetSr = ctx.sampleRate;
    const bufSr = buf.sampleRate;
    const nCh = Math.max(1, buf.numberOfChannels);
    const params = computeWsolaParams(targetSr);

    let node: AudioWorkletNode;
    try {
      node = new AudioWorkletNode(ctx, WSOLA_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [nCh]
      });
    } catch {
      this.scheduleWsolaFallbackPlayback(ctx, token, startT, endT, loopStartT);
      return;
    }

    const marginBuf = Math.ceil(((params.winSize + params.searchRadius) / targetSr) * bufSr) + 16;
    const minNeededT = Math.min(startT, loopStartT);
    const rawMinBuf = Math.floor((minNeededT - this.offset) * bufSr);
    const rawMaxBuf = Math.ceil((endT - this.offset) * bufSr);
    const sliceStartBuf = Math.max(0, Math.min(buf.length, rawMinBuf - marginBuf));
    const sliceEndBuf = Math.max(sliceStartBuf, Math.min(buf.length, rawMaxBuf + marginBuf));
    const sliceOriginSec = this.offset + sliceStartBuf / bufSr;

    const needsResample = Math.abs(bufSr - targetSr) >= 1;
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
    const endFrame = Math.round((endT - sliceOriginSec) * targetSr);
    const loopStartFrame = Math.round((loopStartT - sliceOriginSec) * targetSr);

    const nowCtx = ctx.currentTime;
    const anchorCtx = nowCtx + SCHEDULE_LOOKAHEAD_SEC;

    node.connect(this.gainNode!);
    this.workletNode = node;
    this.clockMode = 'worklet';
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
        | { type: 'started'; ctxTime: number }
        | { type: 'rateChanged'; ctxTime: number; mediaTime: number; rate: number }
        | { type: 'looped'; ctxTime: number; mediaTime: number; rate: number }
        | { type: 'ended'; ctxTime: number }
        | null;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'started' && Number.isFinite(msg.ctxTime)) {
        if (this.workletAnchors.length > 0 && Math.abs(msg.ctxTime - this.workletAnchors[0].ctxTime) > 0.002) {
          this.workletAnchors[0].ctxTime = msg.ctxTime;
          this.audioAnchorCtxTime = msg.ctxTime;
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
        loop: this.loop,
        rate: this.rate,
        targetStartCtxTime: anchorCtx
      },
      transferables
    );

    const tick = () => {
      if (!this.playing || token !== this.playToken) return;

      if (ctx.state !== 'running') {
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      const rawCtx = ctx.currentTime;
      const audibleCtx = this.getAudibleCtxTime(ctx);

      if (this.workletEndedAtCtxTime !== null) {
        const endAudibleTarget = this.workletEndedAtCtxTime + this.workletGroupDelaySec;
        const safetyEndCtx =
          this.workletEndedAtCtxTime + Math.min(2.5, this.getReportedLatency(ctx) + 0.35);
        if (audibleCtx >= endAudibleTarget || rawCtx >= safetyEndCtx) {
          this.lastReportedTime = endT;
          this.callbacks.onTimeUpdate(endT, true);
          this.stop(false);
          return;
        }
      }

      const { time, allowReset } = this.evaluateWorkletPlaybackTime(audibleCtx);
      const cur = allowReset ? time : Math.max(this.lastReportedTime, time);

      // Non-loop safety guard in case the Worklet ended message was delayed
      if (!this.loop && this.workletAnchors.length > 0) {
        const lastAnchor = this.workletAnchors[this.workletAnchors.length - 1];
        const expectedEndCtx =
          lastAnchor.ctxTime + Math.max(0, endT - lastAnchor.mediaTime) / Math.max(0.25, lastAnchor.rate);
        const safetyEndCtx = expectedEndCtx + Math.min(2.5, this.getReportedLatency(ctx) + 0.45);
        if (rawCtx >= safetyEndCtx) {
          this.lastReportedTime = endT;
          this.callbacks.onTimeUpdate(endT, true);
          this.stop(false);
          return;
        }
      }

      if (Math.abs(cur - this.lastReportedTime) > 1e-6) {
        this.lastReportedTime = cur;
        this.callbacks.onTimeUpdate(cur, true);
      }
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private startWallClockLoop(token: number): void {
    this.clockMode = 'wall';
    this.playStartWall = performance.now() / 1000;

    const tick = () => {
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
          if (ctx.state !== 'running') {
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
        const spanMin = Math.min(startT, effectiveLoopStart);
        const overlapStart = Math.max(spanMin, this.offset);
        const overlapEnd = Math.min(endT, this.offset + this.buffer.duration);

        if (overlapEnd - overlapStart > 0.001) {
          const ctx = this.ensureContext(false);
          const needsResume = ctx.state !== 'running';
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
