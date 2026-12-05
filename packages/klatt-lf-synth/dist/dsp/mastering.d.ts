/**
 * klatt-lf-synth — Zero-Latency 64-Tap Causal Cavity FIR, Klatt Output Reconstruction,
 * Static Whole-Utterance Active-Voiced RMS Normalization & O(N) Lookahead Limiter
 */
import type { MasteringChainParams, StopClosureInterval, VoicePrint, VoiceProfile } from './types.js';
/**
 * Zero-allocation 64-tap causal minimum-phase cavity micro-resonance FIR convolution:
 *  - Uses `scratchIn` (caller's preallocated `scratchA`) as input copy so `sig` is written in-place.
 *  - Exploits `avArr` + 63-sample causal tail silent-span fast-path and dual-sample register reuse
 *    (`< 0.35 ms` per second @ 24 kHz).
 */
export declare function applyCausalCavityFir64InPlace(sig: Float64Array, scratchIn: Float64Array, avArr: Float64Array | null, voicePrint: VoicePrint, sr: number): void;
export declare function applyLookaheadLimiter(sig: Float64Array, sr: number, scratchA: Float64Array, scratchB: Float64Array): void;
export declare function applyFrameRmsLeveling(sig: Float64Array, sr: number, _scratchA: Float64Array, _scratchB: Float64Array, avArr?: Float64Array | null): number;
export declare function buildClosureMask(stopClosures: ReadonlyArray<StopClosureInterval> | null | undefined, n: number, sr: number): Float64Array;
export declare function generateStudioAmbientNoise(n: number, sr: number, seed: number): Float64Array;
export declare function applyAllPassPhaseRotator(sig: Float64Array, fRot: number, sr: number): void;
export declare function runMasteringChain({ voicedBody, avArr, openEnv, scratchA, scratchB, voice, sr, seed, noiseFloorDb, consonants, principles, tractTracks, voicePrint, isSinging, }: MasteringChainParams, profile?: VoiceProfile): Float64Array;
