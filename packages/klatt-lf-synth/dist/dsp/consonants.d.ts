/**
 * klatt-lf-synth — Unified Klatt Parallel Vocal-Tract Formant Bank (`-F2..F6 + AB`)
 * & Aerodynamic Front-Cavity Consonant Synthesizer (`LpNoiseSource` + 50% Glottal Modulation)
 */
import type { ParallelTractTracks } from './types.js';
export declare function rmsNormalizeSlice(buf: Float64Array, offset: number, len: number): number;
export declare function synthesizeConsonantTrack(consonants: ReadonlyArray<Record<string, unknown>> | null | undefined, n: number, sr: number, refRms: number, eddyFlutter: boolean, seed: number, openEnv?: Float64Array | null, tract?: ParallelTractTracks | null): Float64Array;
