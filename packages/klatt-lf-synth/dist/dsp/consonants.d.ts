/**
 * klatt-lf-synth — Click-Free Physical Front-Cavity Consonant Synthesizer
 */
export declare function rmsNormalizeSlice(buf: Float64Array, offset: number, len: number): number;
export declare function synthesizeConsonantTrack(consonants: ReadonlyArray<Record<string, unknown>> | null | undefined, n: number, sr: number, refRms: number, eddyFlutter: boolean, seed: number, openEnv?: Float64Array | null): Float64Array;
