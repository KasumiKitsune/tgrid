/**
 * klatt-lf-synth/singing — Physical Source-Filter Singing Coupling Rules
 *
 * Implements:
 *  1. Cantor Digitalis (Feugère et al. 2017, Eq. 25) & Sundberg (1978, 2004) smooth
 *     open-jaw F1–F0 resonance tuning:
 *     - Female: smooth `F1 >= F0 + 38 Hz` tracking above 160 Hz.
 *     - Male: strictly preserves close-vowel (/i/ ~278 Hz, /u/ ~310 Hz) speech F1 across
 *       low/mid chest register `G2–A3` (98–220 Hz), smoothly engaging `F1 >= F0 + 34 Hz`
 *       open-jaw resonance tuning across `C4–A4` (262–440 Hz) + coupled F2 relaxation.
 *  2. Male Tenor Mix epilaryngeal overtone ring (`2.8–3.26 kHz` F3/F4 clustering on high
 *     `C4–A4` strong dynamics while preserving low-F3 rhotic `[ɚ]` on erhua codas).
 *  3. High-pitch harmonic-formant collision protection (`B1/B2` proportional floor)
 *     eliminating vibrato/portamento "wolf-tone" amplitude pumping.
 *  4. Henrich et al. (2005) & Fant (1995) vocal effort (`pp..ff`) and M1/M2 register
 *     passaggio co-variation for LF `Rd` and `AV`, calibrated so high-register strong
 *     singing (`dynamics >= 0.78`, `f0 > f0Ref * 1.15`) releases octave attenuation and
 *     projects naturally with 4.0–6.5 dB macro-dynamic contrast over low-register soft phrases.
 */
import type { VoiceGender } from '../dsp.js';
import type { SingingStyle } from './types.js';
export type SingingFormantQuad = [number, number, number, number];
/**
 * Overflow-safe smooth maximum `~ max(a, b)` with softness `k` (Hz^-1).
 * Guarantees smooth first derivatives when pitch glides across `F0 + margin == F1_speech`.
 */
export declare function smoothMaxHz(a: number, b: number, k?: number): number;
export interface TuneSingingFormantsOptions {
    baseFormants: readonly [number, number, number, number];
    f0Hz: number;
    dynamics: number;
    gender: VoiceGender;
    style: SingingStyle;
    f1Tracking: boolean;
    /** Instantaneous normalized vibrato wave in [-1, +1] for subtle laryngeal shimmer. */
    vibSignal?: number;
}
export declare function tuneSingingFormants({ baseFormants, f0Hz, dynamics, gender, style, f1Tracking, vibSignal, }: TuneSingingFormantsOptions): SingingFormantQuad;
/**
 * Compute formant bandwidths with high-pitch harmonic-collision protection.
 * Note: `synthesizeFromPlan` adds physiological wall loss (+50..90 Hz) and open-glottis
 * damping (+32 Hz), so a gentle proportional floor on `kBW1, kBW2` cleanly bridges
 * sparse high-F0 harmonics without muffling low/mid singing clarity.
 */
export declare function computeSingingBandwidths(bwBase: readonly [number, number, number, number], f0Hz: number, f1Tracking: boolean): SingingFormantQuad;
export interface SingingGlottalState {
    av: number;
    rd: number;
}
/**
 * Map vocal effort `dynamics` (`pp..ff`), pitch `f0Hz` across M1/M2 passaggio,
 * singing `style`, and instantaneous vibrato wave `vibSignal` to Fant LF `av` and `rd`.
 */
export declare function computeSingingGlottalParams(f0Hz: number, f0Ref: number, dynamics: number, gender: VoiceGender, baseRd: number, style: SingingStyle, vibSignal?: number): SingingGlottalState;
