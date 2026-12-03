/**
 * Phonetics Synth Lab — Audio Playback Runtime & Multilingual Async Synthesis Scheduler
 *
 * Provides:
 *  - Lightweight WebAudio audition manager: playPcm, stop, isPlaying, disposeAudioRuntime
 *  - Async synthesis scheduler: synthesizeAsync(input, overrides, options)
 *    Supports Mandarin ('zh', default), Japanese ('ja'), and English ('en')
 *    via `overrides.lang` (or `'auto'` script detection).
 *  - Direct main-thread macrotask execution (avoiding nested Blob Worker stalls).
 */

import { DEFAULT_PRINCIPLES, synthesizeFromPlan } from './dspKernel.js';
import { compileMultilingualUtterance } from './languageRegistry.js';

// Injected by build.mjs when bundled into single-file main.js; empty in direct ESM dev mode.
const PSL_INLINE_WORKER_CODE = /* __PSL_WORKER_CODE__ */ '';

// ---------------------------------------------------------------------------
// 1. WebAudio Audition Player
// ---------------------------------------------------------------------------

let sharedAudioCtx = null;
let activeSource = null;
let activeGain = null;
let activeStateCb = null;
let playingFlag = false;
let playSeq = 0;

function getAudioContext() {
  if (typeof window === 'undefined' && typeof globalThis === 'undefined') return null;
  const g = typeof window !== 'undefined' ? window : globalThis;
  const Ctor = g.AudioContext || g.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

function cleanupCurrentNodes(notify = true) {
  const prevSource = activeSource;
  const prevGain = activeGain;
  const prevCb = activeStateCb;
  activeSource = null;
  activeGain = null;
  activeStateCb = null;
  const wasPlaying = playingFlag;
  playingFlag = false;

  if (prevSource) {
    try {
      prevSource.onended = null;
      prevSource.stop();
    } catch {
      // Ignore already stopped source
    }
    try {
      prevSource.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }
  if (prevGain) {
    try {
      prevGain.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }
  if (notify && wasPlaying && typeof prevCb === 'function') {
    try {
      prevCb(false);
    } catch {
      // Never let listener errors break cleanup
    }
  }
}

export function isPlaying() {
  return playingFlag;
}

export function stop() {
  playSeq++;
  cleanupCurrentNodes(true);
}

/**
 * Play mono audio samples via WebAudio with automatic AudioContext resume.
 *
 * @param {Float32Array} pcm
 * @param {number} sampleRate
 * @param {(playing: boolean) => void} [onStateChange]
 * @returns {Promise<boolean>} resolves to true when playback finishes naturally, false if interrupted/failed
 */
export async function playPcm(pcm, sampleRate = 24000, onStateChange = null) {
  if (!pcm || pcm.length === 0) return false;
  cleanupCurrentNodes(true);
  const mySeq = ++playSeq;

  const ctx = getAudioContext();
  if (!ctx) {
    if (typeof onStateChange === 'function') onStateChange(false);
    return false;
  }

  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  } catch {
    if (typeof onStateChange === 'function') onStateChange(false);
    return false;
  }

  if (mySeq !== playSeq) {
    return false;
  }

  const sr = Math.max(8000, Math.round(sampleRate || 24000));
  const audioBuf = ctx.createBuffer(1, pcm.length, sr);
  const chan = audioBuf.getChannelData(0);
  chan.set(pcm);

  const src = ctx.createBufferSource();
  src.buffer = audioBuf;

  const gain = ctx.createGain();
  gain.gain.value = 0.96;

  src.connect(gain);
  gain.connect(ctx.destination);

  activeSource = src;
  activeGain = gain;
  activeStateCb = typeof onStateChange === 'function' ? onStateChange : null;
  playingFlag = true;

  if (activeStateCb) {
    try {
      activeStateCb(true);
    } catch {
      // Ignore callback error
    }
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (natural) => {
      if (settled) return;
      settled = true;
      if (activeSource === src) {
        cleanupCurrentNodes(true);
      } else if (!natural && typeof onStateChange === 'function') {
        try {
          onStateChange(false);
        } catch {
          // Ignore
        }
      }
      resolve(natural);
    };

    src.onended = () => finish(mySeq === playSeq);
    try {
      src.start(0);
    } catch {
      finish(false);
    }
  });
}

// ---------------------------------------------------------------------------
// 2. Main-Thread Async Synthesis Scheduler (Multilingual zh / ja / en)
// ---------------------------------------------------------------------------

let synthWorker = null;
let synthWorkerUrl = null;
const pendingWorkerReqs = new Map();

function disposeWorker(rejectPending = false) {
  if (synthWorker) {
    try {
      synthWorker.terminate();
    } catch {
      // Ignore
    }
    synthWorker = null;
  }
  if (synthWorkerUrl) {
    try {
      URL.revokeObjectURL(synthWorkerUrl);
    } catch {
      // Ignore
    }
    synthWorkerUrl = null;
  }
  if (rejectPending && pendingWorkerReqs.size > 0) {
    for (const entry of pendingWorkerReqs.values()) {
      entry.fallback();
    }
    pendingWorkerReqs.clear();
  }
}

function runMainThreadAsync(input, overrides, options) {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        const compiled = compileMultilingualUtterance(input, overrides);
        const synth = synthesizeFromPlan(compiled.plan, {
          sampleRate: options.sampleRate ?? 24000,
          oversample: options.oversample ?? 4,
          principles: { ...DEFAULT_PRINCIPLES, ...(options.principles || {}) },
        });
        resolve({
          ...synth,
          plan: compiled.plan,
          groundTruth: compiled.groundTruth,
          tokens: compiled.tokens,
          meta: compiled.meta,
        });
      } catch (err) {
        reject(err);
      }
    }, 0);
  });
}

/**
 * Compile and synthesize an utterance asynchronously (`zh` default, `ja`, `en`, or `'auto'`).
 *
 * @param {string | object} input
 * @param {object} [overrides]
 * @param {{ sampleRate?: number, oversample?: number, principles?: object }} [options]
 * @returns {Promise<{
 *   pcm: Float32Array,
 *   sampleRate: number,
 *   duration: number,
 *   curves: { times: number[], f0: number[], f1: number[], f2: number[], f3: number[] },
 *   plan: object,
 *   groundTruth: object,
 *   tokens: Array<object>,
 *   meta: object
 * }>}
 */
export function synthesizeAsync(input, overrides = {}, options = {}) {
  void PSL_INLINE_WORKER_CODE;
  const safeOptions = {
    sampleRate: options.sampleRate ?? 24000,
    oversample: options.oversample ?? 4,
    principles: { ...DEFAULT_PRINCIPLES, ...(options.principles || {}) },
  };

  // Run directly via macrotask yield (~15-60ms pure JS) to avoid nested Blob Worker
  // stalls inside Tauri WebView2 / blob-loaded plugins while preserving UI responsiveness.
  return runMainThreadAsync(input, overrides, safeOptions);
}

/**
 * Explicit language-first async synthesis helper for T·Grid language tabs.
 */
export function synthesizeMultilingualAsync(lang, input, overrides = {}, options = {}) {
  return synthesizeAsync(input, { ...overrides, lang }, options);
}

/**
 * Release playback nodes, AudioContext, and inline Worker on plugin deactivation.
 */
export function disposeAudioRuntime() {
  stop();
  disposeWorker(false);
  if (sharedAudioCtx) {
    try {
      if (sharedAudioCtx.state !== 'closed') {
        void sharedAudioCtx.close();
      }
    } catch {
      // Ignore
    }
    sharedAudioCtx = null;
  }
}
