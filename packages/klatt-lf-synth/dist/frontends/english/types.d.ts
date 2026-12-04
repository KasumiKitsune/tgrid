/**
 * klatt-lf-synth — English Phonetics Frontend Public & Internal Types
 */
import type { SynthesisPlan } from '../../dsp.js';
import type { GroundTruthEvent, GroundTruthPhone, GroundTruthSyllable, PhoneticsVoice, TargetGuide, TargetGuideSegment } from '../mandarin.js';
export type { PhoneticsVoice, GroundTruthSyllable, GroundTruthPhone, GroundTruthEvent, TargetGuide, TargetGuideSegment, };
export type { EnglishPresetItem, EnglishPresetGroup, EnglishPracticeQuizItem, } from '../../presets/english.js';
export type EnglishG2PResult = string | readonly string[];
export type EnglishG2PResolver = (word: string) => EnglishG2PResult | null | undefined;
export type EnglishInputLike = string | {
    ipa?: string;
    arpabet?: string;
    phonetic?: string;
    pinyin?: string;
    text?: string;
    input?: string;
};
export interface ParsedEnglishToken {
    kind: 'syllable' | 'pause';
    word?: string;
    syllableIndex?: number;
    wordSylCount?: number;
    wordInitial?: boolean;
    wordFinal?: boolean;
    stress?: number;
    onset?: string[];
    onsetForceAsp?: boolean[];
    nucleus?: string;
    coda?: string[];
    ipa?: string;
    arpabet?: string;
    syllableText?: string;
    inQuestionPhrase?: boolean;
    isWhQuestion?: boolean;
    isPhraseInitial?: boolean;
    isPhraseFinal?: boolean;
    phraseLen?: number;
    phrasePos?: number;
    isNuclear?: boolean;
    isPostNuclear?: boolean;
    isFinalPhrase?: boolean;
    accentRank?: number;
    durationSec?: number;
}
export interface EnglishCompileOverrides {
    lang?: 'en' | string;
    voice?: PhoneticsVoice;
    f0Scale?: number;
    f0Span?: number;
    rdBias?: number;
    vtScale?: number;
    speed?: number;
    votBiasMs?: number;
    nasalBias?: number;
    vowelFormantShift?: {
        f1Scale?: number;
        f2Scale?: number;
        f3Scale?: number;
    };
    noiseFloorDb?: number | null;
    seed?: number;
}
export interface EnglishGroundTruthSyllable extends GroundTruthSyllable {
    phonetic: string;
    stress: number;
    word?: string;
    wordInitial?: boolean;
    wordFinal?: boolean;
    ipa?: string;
    arpabet?: string;
}
export interface EnglishGroundTruth {
    duration: number;
    syllables: EnglishGroundTruthSyllable[];
    phones: GroundTruthPhone[];
    events: GroundTruthEvent[];
    targetGuide: TargetGuide;
}
export interface CompileEnglishResult {
    plan: SynthesisPlan;
    groundTruth: EnglishGroundTruth;
    tokens: ParsedEnglishToken[];
    meta: {
        lang: 'en';
        voice: PhoneticsVoice;
        f0Ref: number;
        vtScale: number;
        speed: number;
        syllableCount: number;
    };
}
export type FormantQuad = readonly [number, number, number, number];
export interface EnglishVowelSegmentWeight {
    readonly k: string;
    readonly w: number;
}
export interface EnglishVowelDef {
    readonly ipa: string;
    readonly baseSec: number;
    readonly tense: boolean;
    readonly reduced?: boolean;
    readonly rhotic?: boolean;
    readonly diphthong?: boolean;
    readonly segs: readonly EnglishVowelSegmentWeight[];
}
export type EnglishConsonantKind = 'stop_asp' | 'stop_unasp' | 'stop_voiced' | 'affricate_voiceless' | 'affricate_voiced' | 'fricative' | 'glottal_fric' | 'nasal' | 'lateral_clear' | 'lateral_dark' | 'approximant_r' | 'glide' | 'tap';
export interface EnglishConsonantSpec {
    readonly kind: EnglishConsonantKind;
    readonly ipa: string;
    readonly voiced: boolean;
    readonly obstruent?: boolean;
    readonly sonorant?: boolean;
    readonly sibilant?: boolean;
    readonly velar?: boolean;
    readonly velarNasal?: boolean;
    readonly closureSec?: number;
    readonly burstSec?: number;
    readonly fricSec?: number;
    readonly aspSec?: number;
    readonly votSec?: number;
    readonly holdSec?: number;
    readonly tapSec?: number;
    readonly holdAv?: number;
    readonly ahLevel?: number;
    readonly ahRelease?: number;
    readonly wNas?: number;
    readonly nasZeroF?: number;
    readonly nasZeroM?: number;
    readonly wLat?: number;
    readonly locusF?: FormantQuad;
    readonly locusM?: FormantQuad;
    readonly bp?: readonly [number, number];
    readonly zeroHz?: number;
    readonly peaks?: readonly [number, number];
    readonly bw?: readonly [number, number];
    readonly w1?: number;
    readonly w2?: number;
    readonly jetMix?: number;
    readonly jetLow?: number;
    readonly jetShelfDb?: number;
    readonly earDipDb?: number;
    readonly hpStages?: number;
    readonly lpStages?: number;
    readonly softLpHz?: number;
    readonly stepMix?: number;
    readonly voiceMod?: number;
    readonly burstAmp?: number;
    readonly fricAmp?: number;
    readonly onsetRd: number;
    readonly locusWeight?: number;
    readonly transSec?: number;
}
export interface EnglishPitchSample {
    st: number;
    rdMod: number;
    creak: number;
}
