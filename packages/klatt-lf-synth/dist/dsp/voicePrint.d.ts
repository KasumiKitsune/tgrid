/**
 * klatt-lf-synth — Route 2 Realtime (<12 ms) Inverse-Filtering Acoustic VoicePrint Extractor,
 * 6 Frozen `STUDIO_VOICE_PRINTS`, & Sample-Rate-Adaptive 64-Tap Minimum-Phase Cavity FIR
 *
 * Pure TypeScript, zero external dependencies, browser/AudioWorklet & Node compatible:
 *  1. 4x-decimated coarse + full-rate parabolic-refined autocorrelation F0 estimator.
 *  2. 24th-order Levinson-Durbin LPC inverse filtering -> glottal flow derivative u'_g(t),
 *     GCI negative-peak phase alignment at `u_gci = 0.60`, and strict `H_3..H_{28}`
 *     orthogonal harmonic bandpass reconstruction (zero DC, zero `H_1/H_2`).
 *  3. Packed dual-frame Radix-2 1024-pt FFT real-cepstrum liftering (`0.42 - 1.90 ms`) +
 *     homomorphic minimum-phase causal 64-tap cavity FIR (`h[0]` main tap, right-half cosine
 *     fade strictly on tail taps `44..63`, `150 - 1200 Hz` unity linear gain `1.000`).
 */
import type { ExtractVoicePrintOptions, PhoneticsVoice, VoicePrint, VoiceSliceInput } from './types.js';
export declare const VOICE_PRINT_BASE_SR = 24000;
export declare const VOICE_PRINT_RESIDUAL_LEN = 256;
export declare const VOICE_PRINT_FIR_TAPS = 64;
export declare const VOICE_PRINT_GCI_PHASE = 0.6;
/**
 * Extract an acoustic `VoicePrint` directly from a mono speech waveform in `< 12 ms`.
 */
export declare function extractVoicePrint(pcm: Float32Array | Float64Array, sampleRate: number, options?: ExtractVoicePrintOptions): VoicePrint;
/**
 * Resample a causal minimum-phase `cavityFir64` from `firSr` to `targetSr`, preserving
 * physical frequency peaks/valleys in Hz, zero-latency minimum-phase `h[0]`, and `1.000`
 * unity linear gain across `150 - 1200 Hz`. Memoized per `(fir, targetSr)`.
 */
export declare function adaptCavityFirToSampleRate(fir: Float32Array, firSr: number, targetSr: number): Float32Array;
export declare const STUDIO_VOICE_PRINTS: Readonly<Record<PhoneticsVoice, VoicePrint>>;
/**
 * Resolve a `VoicePrint` from a `PhoneticsVoice` profile ID and optional custom `VoicePrint` or `VoiceSliceInput`.
 */
export declare function resolveVoicePrint(voice?: string | null, customPrintOrSlice?: VoicePrint | VoiceSliceInput | false | null): VoicePrint | null;
export interface AdaptedVoicePrintCompileParams {
    voice?: PhoneticsVoice;
    f0Scale?: number;
    f0Hz?: number;
    vtScale?: number;
    resolvedVoicePrint?: VoicePrint | false | null;
}
/**
 * Automatically adapt speaker `voice`, `f0Scale`, and covariant vocal-tract `vtScale`
 * when a custom human `VoiceSliceInput` or `VoicePrint` is supplied to high-level `synthesize*()` APIs,
 * while preserving 100% identity when built-in `STUDIO_VOICE_PRINTS` or explicit user scales are used.
 */
export declare function adaptVoicePrintCompileOverrides(overrides: {
    voice?: string;
    f0Scale?: number;
    vtScale?: number;
}, customPrintOrSlice?: VoicePrint | VoiceSliceInput | false | null): AdaptedVoicePrintCompileParams;
