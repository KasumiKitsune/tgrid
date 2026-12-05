/**
 * klatt-lf-synth/ipa — Standalone Universal Tonal IPA One-Call Synthesis Entrypoint
 *
 * Combines full `klatt-lf-synth/frontends/ipa` exports with synchronous one-call
 * `synthesizeIpa()` and `synthesizeIpaToWav()` helpers.
 */
import { type SynthesisOutput, type SynthesizePlanOptions } from './dsp.js';
import { type TextGridExportOptions, type TsvExportOptions, type WavEncodeOptions } from './export.js';
import { type CompileIpaResult, type IpaCompileOverrides, type IpaInputLike } from './frontends/ipa.js';
export type { IpaPresetItem, IpaPresetGroup, PhoneticsVoice, SynthesisKnot, SynthesisPlan, GroundTruthEvent, GroundTruthPhone, GroundTruthSyllable, TargetGuide, TargetGuideSegment, IpaInputFormat, ToneDiacriticMode, ToneNumberMode, ConcaveCircumflexMode, IpaSandhiMode, IpaSegmentCategory, IpaPhonationMode, NormalizedToneSpec, IpaSegmentModifiers, ParsedIpaSegment, ParsedIpaSyllableToken, IpaBoundaryKind, ParsedIpaPauseToken, ParsedIpaToken, IpaParseOptions, IpaStructuredInput, IpaInputLike, IpaProsodySample, IpaSyllableProsodySpan, IpaProsodyPlan, IpaProsodyOptions, IpaScheduledItem, IpaFormantQuad, IpaVowelAcousticTarget, IpaConsonantAcousticSpec, IpaCompileOverrides, IpaGroundTruth, CompileIpaResult, } from './frontends/ipa.js';
export { DEFAULT_IPA_MODIFIERS, xsampaToIpa, isUniversalIpaString, parseIpaSequence, chaoLevelToSemitones, buildIpaProsodyPlan, IPA_VOWEL_TABLE_FEMALE, IPA_CONSONANT_TABLE_FEMALE, resolveIpaVowelTarget, resolveIpaConsonantSpec, compileIpaFromTokens, compileIpaUtterance, compileUtterance, } from './frontends/ipa.js';
export declare const MAX_SPEECH_DURATION_SEC = 600;
export interface SynthesizeIpaOptions extends IpaCompileOverrides, SynthesizePlanOptions {
}
export interface SynthesizeIpaResult extends SynthesisOutput, CompileIpaResult {
}
export interface SynthesizeIpaToWavOptions extends SynthesizeIpaOptions, WavEncodeOptions {
    textGridOptions?: TextGridExportOptions;
    tsvOptions?: TsvExportOptions;
}
export interface SynthesizeIpaToWavResult extends SynthesizeIpaResult {
    wav: Uint8Array;
    textGrid: string;
    tsv: string;
}
/**
 * Compile and synthesize speech directly from universal tonal IPA or X-SAMPA input
 * in a single synchronous zero-dependency call.
 */
export declare function synthesizeIpa(input: IpaInputLike, options?: SynthesizeIpaOptions): SynthesizeIpaResult;
/**
 * Compile, synthesize, and serialize paired `.wav` audio bytes + Praat `.TextGrid`
 * + `.tsv` ground-truth alignment labels from universal tonal IPA or X-SAMPA input.
 */
export declare function synthesizeIpaToWav(input: IpaInputLike, options?: SynthesizeIpaToWavOptions): SynthesizeIpaToWavResult;
