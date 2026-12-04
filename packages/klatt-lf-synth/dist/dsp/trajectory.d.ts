/**
 * klatt-lf-synth — PCHIP Monotonic Interpolation & Multi-Scale Biomechanical Trajectory Smoother
 */
import type { TrajectoryMode } from './types.js';
export declare function boxBlurPass(src: Float64Array, dst: Float64Array, radius: number): void;
export declare function gaussianSmooth3Pass(src: Float64Array, sigmaSamples: number, scratchA: Float64Array, scratchB: Float64Array): Float64Array;
export declare function pchipEval(ts: Float64Array | ArrayLike<number>, ys: Float64Array | ArrayLike<number>, numSamples: number, sr: number): Float64Array;
export declare function buildLandmarkMask(landmarks: ReadonlyArray<number> | null | undefined, numSamples: number, sr: number, sigma?: number): Float64Array;
export declare function makeDualScaleTrack(ts: Float64Array, ys: Float64Array, numSamples: number, sr: number, lmMask: Float64Array | null, fastLandmarks: boolean, scratchA: Float64Array, scratchB: Float64Array, mode?: TrajectoryMode): Float64Array;
