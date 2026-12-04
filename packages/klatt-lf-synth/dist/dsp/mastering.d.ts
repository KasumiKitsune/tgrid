/**
 * klatt-lf-synth — Zero-Coloration Klatt Output Reconstruction, Static Whole-Utterance
 * Active-Voiced RMS Normalization & O(N) Monotonic-Deque 5 ms Lookahead Limiter
 */
import type { MasteringChainParams, StopClosureInterval, VoiceProfile } from './types.js';
export declare function applyLookaheadLimiter(sig: Float64Array, sr: number, scratchA: Float64Array, scratchB: Float64Array): void;
export declare function applyFrameRmsLeveling(sig: Float64Array, sr: number, _scratchA: Float64Array, _scratchB: Float64Array, avArr?: Float64Array | null): number;
export declare function buildClosureMask(stopClosures: ReadonlyArray<StopClosureInterval> | null | undefined, n: number, sr: number): Float64Array;
export declare function generateStudioAmbientNoise(n: number, sr: number, seed: number): Float64Array;
export declare function applyAllPassPhaseRotator(sig: Float64Array, fRot: number, sr: number): void;
export declare function runMasteringChain({ voicedBody, avArr, openEnv, scratchA, scratchB, voice, sr, seed, noiseFloorDb, consonants, principles, tractTracks, }: MasteringChainParams, profile?: VoiceProfile): Float64Array;
