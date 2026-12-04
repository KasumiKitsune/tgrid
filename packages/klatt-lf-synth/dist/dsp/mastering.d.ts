/**
 * klatt-lf-synth — 6-Step Anti-Masking Mastering Chain & O(N) Monotonic Deque 5 ms Lookahead Limiter
 */
import type { MasteringChainParams, StopClosureInterval, VoiceProfile } from './types.js';
export declare function applyLookaheadLimiter(sig: Float64Array, sr: number, scratchA: Float64Array, scratchB: Float64Array): void;
export declare function applyFrameRmsLeveling(voicedBody: Float64Array, sr: number, scratchA: Float64Array, scratchB: Float64Array, avArr?: Float64Array | null): number;
export declare function buildClosureMask(stopClosures: ReadonlyArray<StopClosureInterval> | null | undefined, n: number, sr: number): Float64Array;
export declare function applyCoprimeEarlyReflections(voicedBody: Float64Array, closureMask: Float64Array, sr: number): void;
export declare function generateStudioAmbientNoise(n: number, sr: number, seed: number): Float64Array;
export declare function applyAllPassPhaseRotator(sig: Float64Array, fRot: number, sr: number): void;
export declare function runMasteringChain({ voicedBody, closureMask, avArr, vStopArr, openEnv, scratchA, scratchB, voice, sr, seed, noiseFloorDb, stopClosures, consonants, principles, }: MasteringChainParams, profile?: VoiceProfile): Float64Array;
