/**
 * klatt-lf-synth — Deterministic PRNG, Klatt `LpNoiseSource`, & Streaming-Block
 * 4x Oversampled GCI-Phase-Locked Hybrid Fant LF + Mucosal Residual Glottal Source
 * with C^infinity Physiological 1/f Laryngeal Micro-Flutter
 */
import type { GlottalSourceOutput, GlottalSourceParams } from './types.js';
export declare function createPrng(seed?: number): () => number;
export declare function generateGaussianNoise(n: number, seed: number): Float64Array;
/**
 * Sample-rate-invariant Klatt `klsyn88` / `chdh/klatt-syn` aerodynamic low-pass turbulence source:
 * Matches the 10 kHz Klatt `y[n] = x[n] + 0.75 * y[n-1]` spectrum across arbitrary sample rates
 * (`g(1000 Hz) ~= 0.423215`, `f_-3dB ~= 466.8 Hz`, smooth -6 dB/oct roll-off, zero digital white-noise hiss).
 */
export declare class LpNoiseSource {
    private readonly rand;
    private readonly b;
    private readonly dcComp;
    private y1;
    constructor(sr: number, seed?: number);
    next(): number;
    resetState(): void;
    fill(out: Float64Array): Float64Array;
}
export interface LfCycleParams {
    rdSafe: number;
    te: number;
    tp: number;
    Tr: number;
    ta: number;
    eps: number;
    alpha: number;
    wg: number;
    sinWgTe: number;
    expNegU: number;
}
export declare function solveLfCycleParams(rd: number): LfCycleParams;
export declare function designLowpassSincFIR(taps: number, cutoffNorm: number): Float64Array;
export declare function generateGlottalSource({ f0Arr, avArr, rdArr, creakArr, f0Ref, sr, oversample, seed, voicePrint, isSinging, }: GlottalSourceParams): GlottalSourceOutput;
