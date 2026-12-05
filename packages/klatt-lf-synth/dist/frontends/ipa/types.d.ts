/**
 * klatt-lf-synth/frontends/ipa — Frozen Type Contracts for Universal Tonal IPA Synthesis (v0.5.0)
 */
import type { PhoneticsVoice, SynthesisKnot, SynthesisPlan } from '../../dsp.js';
import type { GroundTruthEvent, GroundTruthPhone, GroundTruthSyllable, MandarinGroundTruth, TargetGuide, TargetGuideSegment } from '../mandarin/types.js';
export type { PhoneticsVoice, SynthesisKnot, SynthesisPlan, GroundTruthEvent, GroundTruthPhone, GroundTruthSyllable, TargetGuide, TargetGuideSegment, };
export type IpaInputFormat = 'auto' | 'ipa' | 'xsampa';
export type ToneDiacriticMode = 'ipa' | 'pinyin';
export type ToneNumberMode = 'chao' | 'mandarin';
export type ConcaveCircumflexMode = 'sinological' | 'strict-ipa';
export type IpaSandhiMode = 'none' | 'auto';
export type IpaSegmentCategory = 'vowel' | 'glide' | 'liquid' | 'nasal' | 'fricative' | 'affricate' | 'stop' | 'trill' | 'tap';
export type IpaPhonationMode = 'modal' | 'aspirated' | 'voiced' | 'breathy' | 'creaky' | 'voiceless';
export interface NormalizedToneSpec {
    readonly kind: 'level' | 'contour' | 'checked' | 'neutral' | 'accent' | 'unmarked';
    /** Normalized Chao 1.0..5.0 pitch target sequence (0..3 points). */
    readonly targets: readonly number[];
    /** Optional sandhi surface targets (e.g. from left-stem Chao letters ꜒..꜖) overriding citation `targets`. */
    readonly sandhiTargets?: readonly number[];
    /** True when closed by an unreleased oral stop [-p̚, -t̚, -k̚] or glottal stop [-ʔ]. */
    readonly isChecked: boolean;
    /** Pitch-accent downstep after this syllable/mora (`ꜜ` / `↓`). */
    readonly downstepAfter?: boolean;
    /** Pitch register upstep before this syllable (`ꜛ` / `↑`). */
    readonly upstepBefore?: boolean;
}
export interface IpaSegmentModifiers {
    readonly aspirated: boolean;
    readonly breathy: boolean;
    readonly creaky: boolean;
    readonly voiceless: boolean;
    readonly nasalized: boolean;
    readonly labialized: boolean;
    readonly palatalized: boolean;
    readonly velarized: boolean;
    readonly pharyngealized: boolean;
    readonly rhotic: boolean;
    readonly unreleased: boolean;
    readonly syllabic: boolean;
    readonly nonSyllabic: boolean;
    readonly centralized: boolean;
    readonly dental: boolean;
    readonly advanced: boolean;
    readonly retracted: boolean;
    /** Duration multiplier: 1.0 normal, 1.65 long `ː`, 1.28 half-long `ˑ`, 0.58 extra-short `̆`. */
    readonly lengthMul: number;
}
export interface ParsedIpaSegment {
    readonly raw: string;
    /** Canonical IPA base symbol key (e.g. 'i', 'y', 'ɯ', 'ɿ', 'p', 'tɕ', 'ʈʂ', 'ɸ', 'ʔ'). */
    readonly base: string;
    readonly category: IpaSegmentCategory;
    readonly voiced: boolean;
    readonly modifiers: IpaSegmentModifiers;
}
export interface ParsedIpaSyllableToken {
    readonly kind: 'syllable';
    readonly raw: string;
    readonly ipa: string;
    readonly onset: readonly ParsedIpaSegment[];
    readonly medial: readonly ParsedIpaSegment[];
    readonly nucleus: ParsedIpaSegment;
    readonly offglide: readonly ParsedIpaSegment[];
    readonly coda: readonly ParsedIpaSegment[];
    readonly stress: 0 | 1 | 2;
    readonly tone: NormalizedToneSpec;
    readonly wordInitial: boolean;
    readonly wordFinal: boolean;
}
export type IpaBoundaryKind = 'minor' | 'major' | 'question' | 'exclamation';
export interface ParsedIpaPauseToken {
    readonly kind: 'pause';
    readonly raw: string;
    readonly boundary: IpaBoundaryKind;
    readonly durationSec: number;
}
export type ParsedIpaToken = ParsedIpaSyllableToken | ParsedIpaPauseToken;
export interface IpaParseOptions {
    format?: IpaInputFormat;
    toneDiacriticMode?: ToneDiacriticMode;
    toneNumberMode?: ToneNumberMode;
    concaveCircumflexMode?: ConcaveCircumflexMode;
}
export interface IpaStructuredInput {
    ipa?: string;
    xsampa?: string;
    text?: string;
    input?: string;
    tokens?: readonly ParsedIpaToken[];
    [key: string]: unknown;
}
export type IpaInputLike = string | IpaStructuredInput | readonly ParsedIpaToken[];
export interface IpaProsodySample {
    /** Time offset from utterance start in seconds. */
    readonly t: number;
    /** Target fundamental frequency in Hz. */
    readonly f0Hz: number;
    /** Semitone offset relative to `f0Ref`. */
    readonly semitones: number;
    /** Prosodic Fant LF `Rd` delta from pitch/register covariation. */
    readonly rdDelta: number;
    /** Dynamic Klatt spectral tilt bias in dB (negative = brighter, positive = softer). */
    readonly tiltDb: number;
    /** Subtle low-tone subharmonic creakiness [0..1]. */
    readonly creak: number;
}
export interface IpaSyllableProsodySpan {
    readonly syllableIndex: number;
    readonly tokenIndex: number;
    readonly tStart: number;
    readonly tEnd: number;
    readonly onsetF0Hz: number;
    readonly meanF0Hz: number;
    readonly endF0Hz: number;
    readonly amplitudeMul: number;
    readonly samples: readonly IpaProsodySample[];
}
export interface IpaProsodyPlan {
    readonly spans: readonly IpaSyllableProsodySpan[];
    /** Lookup helper returning interpolated prosodic state at time `t` (seconds). */
    sampleAt(t: number): IpaProsodySample;
}
export interface IpaProsodyOptions {
    f0Ref: number;
    toneRangeSt?: number;
    declination?: boolean;
    sandhiMode?: IpaSandhiMode;
}
export interface IpaScheduledItem {
    readonly tokenIndex: number;
    readonly token: ParsedIpaToken;
    readonly tStart: number;
    readonly tEnd: number;
    /** Vowel/syllabic nucleus onset time (for syllables). */
    readonly tNucleusStart?: number;
}
export type IpaFormantQuad = readonly [number, number, number, number];
export interface IpaVowelAcousticTarget {
    readonly formants: IpaFormantQuad;
    readonly bandwidths: IpaFormantQuad;
    readonly wNas: number;
    readonly nasZeroHz: number;
    readonly rdDelta: number;
    readonly ahMin: number;
    readonly creakMin: number;
    readonly durationMul: number;
}
export interface IpaConsonantAcousticSpec {
    readonly base: string;
    readonly category: Exclude<IpaSegmentCategory, 'vowel'>;
    readonly voiced: boolean;
    readonly phonation: IpaPhonationMode;
    readonly closureSec: number;
    readonly burstSec: number;
    readonly fricSec: number;
    readonly votSec: number;
    readonly holdSec: number;
    readonly transSec: number;
    readonly locus: IpaFormantQuad;
    readonly locusWeight: number;
    readonly voicedStop: number;
    readonly voiceBarAv: number;
    readonly holdAv: number;
    readonly ahLevel: number;
    readonly onsetRdDelta: number;
    readonly f0PerturbSt: number;
    readonly wNas: number;
    readonly nasZeroHz: number;
    readonly wLat: number;
    readonly trillRateHz: number;
    readonly burstAmp: number;
    readonly fricAmp: number;
    readonly voiceMod: number;
    readonly useJetModel: boolean;
    readonly bpLow: number;
    readonly bpHigh: number;
    readonly zeroHz?: number;
    readonly peak1: number;
    readonly peak2: number;
    readonly bw1: number;
    readonly bw2: number;
    readonly w1: number;
    readonly w2: number;
    readonly jetMix: number;
    readonly jetLow?: number;
    readonly jetShelfDb?: number;
    readonly earDipDb?: number;
    readonly hpStages: number;
    readonly lpStages: number;
    readonly softLpHz: number;
    readonly stepMix: number;
}
export interface IpaCompileOverrides extends IpaParseOptions {
    voice?: PhoneticsVoice;
    f0?: number;
    vtScale?: number;
    speed?: number;
    rdBias?: number;
    seed?: number;
    noiseFloorDb?: number | null;
    toneRangeSt?: number;
    declination?: boolean;
    sandhiMode?: IpaSandhiMode;
}
export type IpaGroundTruth = MandarinGroundTruth;
export interface CompileIpaResult {
    plan: SynthesisPlan;
    groundTruth: IpaGroundTruth;
    tokens: ParsedIpaToken[];
    meta: {
        lang: 'ipa';
        voice: PhoneticsVoice;
        f0Ref: number;
        vtScale: number;
        speed: number;
        syllableCount: number;
        hasLexicalTone: boolean;
        format: IpaInputFormat;
    };
}
