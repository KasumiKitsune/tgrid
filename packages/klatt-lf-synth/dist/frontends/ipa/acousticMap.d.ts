/**
 * klatt-lf-synth/frontends/ipa — Universal IPA Vowel & Consonant Klatt-LF Acoustic Map (v0.5.0)
 *
 * Provides:
 *  1. 36-vowel female 1.0x reference formant & bandwidth truth table (`IPA_VOWEL_TABLE_FEMALE`:
 *     32 standard/Sinological/Japanese monophthongs + 4 apical sibilant vowels `ɿ, ʅ, ʮ, ʯ`),
 *     scaled across all 6 `PhoneticsVoice` profiles via Fant non-uniform male ratios
 *     `[0.865, 0.848, 0.868, 0.858]` (with `0.89` F2 retention on back rounded `u, o`).
 *  2. 74-consonant cross-linguistic place/manner acoustic specification table
 *     (`IPA_CONSONANT_TABLE_FEMALE`) covering bilabial through glottal places, trills, taps,
 *     alveolo-palatals, uvulars, pharyngeals, and prenasalized stops.
 *  3. Four-way laryngeal VOT & phonation state machine (`[p]` short-lag, `[pʰ]` long-lag
 *     homorganic cascade aspiration, `[b]` neck-wall voice bar, `[bʱ]` slack/breathy voiced
 *     aspiration) and 12 orthogonal IPA diacritic/secondary-articulation operators.
 */
import { type PhoneticsVoice } from '../../dsp.js';
import type { IpaConsonantAcousticSpec, IpaFormantQuad, IpaVowelAcousticTarget, ParsedIpaSegment } from './types.js';
export declare function blendIpaFormants(a: IpaFormantQuad, b: IpaFormantQuad, wB: number): IpaFormantQuad;
export declare const IPA_VOWEL_TABLE_FEMALE: Readonly<Record<string, {
    readonly f: IpaFormantQuad;
    readonly bw: IpaFormantQuad;
}>>;
/**
 * Resolves a vowel (or vocalic offglide) segment into speaker-scaled formants, bandwidths,
 * pole-zero nasalization, and LF glottal source parameters, applying all 12 diacritic operators.
 */
export declare function resolveIpaVowelTarget(seg: ParsedIpaSegment, voice?: PhoneticsVoice, vtScale?: number): IpaVowelAcousticTarget;
export declare const IPA_CONSONANT_TABLE_FEMALE: Readonly<Record<string, IpaConsonantAcousticSpec>>;
/**
 * Resolves a consonant segment into a fully speaker-scaled and coarticulated
 * `IpaConsonantAcousticSpec`, applying the 4-way laryngeal VOT/phonation matrix
 * and all 12 diacritic operators.
 */
export declare function resolveIpaConsonantSpec(seg: ParsedIpaSegment, voice?: PhoneticsVoice, vtScale?: number, followingFormants?: IpaFormantQuad): IpaConsonantAcousticSpec;
/**
 * Resolves syllabic sonorant nuclei (`[m̩, n̩, ŋ̩, l̩, ɹ̩, ɻ̩, ɲ̩, ɳ̩, ɴ̩]`) into vocalic
 * acoustic targets capable of carrying full lexical tone trajectories.
 */
export declare function resolveSyllabicSonorantTarget(seg: ParsedIpaSegment, voice?: PhoneticsVoice, vtScale?: number): IpaVowelAcousticTarget & {
    readonly wLat: number;
};
