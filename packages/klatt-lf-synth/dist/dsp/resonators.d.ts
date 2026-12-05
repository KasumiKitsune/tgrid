/**
 * klatt-lf-synth — Klatt Spectral Tilt (`LpFilter1`), Pitch-Synchronous Normal-Form
 * Cascade/Parallel Resonators, Exact-Cancellation Pole-Zero Branches & RBJ Filters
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
export declare function runKlattTiltFilter(input: NumericSignal, tiltDbArr: number | NumericSignal, sr: number, out?: Float64Array | null, periodBoundary?: Uint8Array | null): Float64Array;
/**
 * Klatt `outputLpFilter` (2-pole unity-DC resonator at 0 Hz with bandwidth = sr / 2):
 * Cleanly reconstructs the output waveform with zero mid-band coloration notches.
 */
export declare function runKlattOutputLpFilter(input: NumericSignal, sr: number, out?: Float64Array | null): Float64Array;
export declare function runNormalFormResonator(x: NumericSignal, fArr: number | NumericSignal, bwArr: number | NumericSignal, sr: number, out: Float64Array, openEnv?: Float64Array | null, avArr?: Float64Array | null, deltaBwOpen?: number, periodBoundary?: Uint8Array | null): Float64Array;
export declare function runPoleZeroBranch(x: NumericSignal, fpArr: number | NumericSignal, bwpArr: number | NumericSignal, fzArr: number | NumericSignal, bwzArr: number | NumericSignal, sr: number, uBuf: Float64Array, out: Float64Array, periodBoundary?: Uint8Array | null): Float64Array;
export declare function runWeightedPoleZeroInPlace(sig: Float64Array, weightArr: Float64Array, anchorF: number, anchorBW: number, poleF: number, poleBW: number, zeroFArrOrConst: number | Float64Array, zeroBW: number, attenMul: number, sr: number, periodBoundary: Uint8Array | null): void;
export declare function runKlattParallelResonator(xDiff: NumericSignal, fArr: number | NumericSignal, bwArr: number | NumericSignal, sr: number, out: Float64Array, periodBoundary?: Uint8Array | null, sign?: number): Float64Array;
