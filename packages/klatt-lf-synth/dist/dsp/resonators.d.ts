/**
 * klatt-lf-synth — RBJ Biquad Filters, Normal-Form Complex-Pole Resonators & Pole-Zero Branches
 */
import type { BiquadCoeffs, NumericSignal } from './types.js';
export declare const TWO_PI: number;
export declare function clamp(v: number, lo: number, hi: number): number;
export declare function biquadCoeffsHPF(fc: number, sr: number, q?: number): BiquadCoeffs;
export declare function biquadCoeffsLPF(fc: number, sr: number, q?: number): BiquadCoeffs;
export declare function biquadCoeffsHighShelf(fc: number, sr: number, gainDb: number, q?: number): BiquadCoeffs;
export declare function biquadCoeffsPeakEQ(fc: number, sr: number, gainDb: number, q?: number): BiquadCoeffs;
export declare function runBiquad(input: NumericSignal, coeffs: BiquadCoeffs, out?: Float64Array | null): Float64Array;
export declare function runBandpass(input: NumericSignal, fLow: number, fHigh: number, sr: number, out?: Float64Array | null, hpStages?: number, lpStages?: number): Float64Array;
export declare function runNormalFormResonator(x: NumericSignal, fArr: number | NumericSignal, bwArr: number | NumericSignal, sr: number, out: Float64Array, openEnv?: Float64Array | null, avArr?: Float64Array | null, deltaBwOpen?: number): Float64Array;
export declare function runPoleZeroBranch(x: NumericSignal, fpArr: number | NumericSignal, bwpArr: number | NumericSignal, fzArr: number | NumericSignal, bwzArr: number | NumericSignal, sr: number, uBuf: Float64Array, out: Float64Array): Float64Array;
