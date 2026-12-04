/**
 * klatt-lf-synth — Deterministic PRNG, Gaussian Noise & 4x Oversampled Fant LF Glottal Source
 */
import type { GlottalSourceOutput, GlottalSourceParams } from './types.js';
export declare function createPrng(seed?: number): () => number;
export declare function generateGaussianNoise(n: number, seed: number): Float64Array;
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
export declare function generateGlottalSource({ f0Arr, avArr, rdArr, creakArr, f0Ref, sr, oversample, seed, }: GlottalSourceParams): GlottalSourceOutput;
