import type { PhoneticsVoice, SynthesisPlan } from '../../dsp.js';
export type { MandarinPresetItem, MandarinPresetGroup, PracticeQuizItem, MandarinPracticeQuizItem, } from '../../presets/mandarin.js';
export type { PhoneticsVoice };
export type FormantTuple = readonly [number, number, number, number];
export type MutableFormantTuple = [number, number, number, number];
export type ConsonantMannerType = 'stop_unasp' | 'stop_asp' | 'affricate_unasp' | 'affricate_asp' | 'fricative' | 'glottal_fric' | 'nasal' | 'lateral' | 'approximant' | 'glide' | 'glottal_stop';
export interface ConsonantSpec {
    readonly type: ConsonantMannerType;
    readonly label: string;
    readonly phoneLabel?: string;
    readonly closureSec?: number;
    readonly burstSec?: number;
    readonly votSec?: number;
    readonly fricSec?: number;
    readonly aspSec?: number;
    readonly holdSec?: number;
    readonly holdAv?: number;
    readonly ahLevel?: number;
    readonly ahRelease?: number;
    readonly wNas?: number;
    readonly nasZeroHz?: number;
    readonly wLat?: number;
    readonly locus: FormantTuple | null;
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
    readonly locusWeight: number;
    readonly transSec: number;
    readonly [key: string]: unknown;
}
export interface ParsedPinyinToken {
    kind: 'syllable' | 'pause';
    raw?: string;
    hanzi?: string;
    pinyin?: string;
    marked?: string;
    initial?: string;
    final?: string;
    tone?: number;
    surfaceTone?: number;
    footRole?: string;
    text?: string;
    durationSec?: number;
    isPhraseInitial?: boolean;
    isPhraseFinal?: boolean;
    phraseLen?: number;
    phrasePos?: number;
    downstepLevel?: number;
}
export interface MandarinResolvedItemLike {
    kind: 'hanzi' | 'pause' | 'pinyin' | 'number' | string;
    char?: string;
    pinyinNum?: string;
    pinyinMarked?: string;
    defaultNum?: string;
    candidates?: ReadonlyArray<{
        num: string;
        marked: string;
    }>;
    overridden?: boolean;
}
export type MandarinInputLike = string | {
    pinyin?: string;
    input?: string;
    text?: string;
    items?: readonly MandarinResolvedItemLike[];
};
export interface MandarinParseOptions {
    lexicalNeutralTone?: boolean;
}
export interface HanziResolverResultLike {
    items?: readonly MandarinResolvedItemLike[];
}
export type HanziResolverFn = (rawInput: string, options?: MandarinParseOptions) => HanziResolverResultLike | null | undefined;
export interface MandarinNumberSyllable {
    char: string;
    pinyinNum: string;
    pinyinMarked: string;
}
export interface FinalSegmentSpec {
    v: string;
    w: number;
    fixedSec?: number;
}
export interface DecomposedFinal {
    segments: FinalSegmentSpec[];
    coda: 'n' | 'ng' | null;
}
export interface ToneContourSample {
    st: number;
    rdMod: number;
    creak: number;
}
export interface MandarinCompileOverrides {
    lang?: 'zh' | string;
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
    toneSandhi?: boolean;
    lexicalNeutralTone?: boolean;
    noiseFloorDb?: number | null;
    seed?: number;
}
export interface GroundTruthSyllable {
    xmin: number;
    xmax: number;
    text: string;
    pinyin: string;
    tone: number;
    surfaceTone?: number;
    rawPinyin?: string;
    phonetic?: string;
}
export interface GroundTruthPhone {
    xmin: number;
    xmax: number;
    text: string;
    role: string;
}
export interface GroundTruthEvent {
    t: number;
    kind: string;
    label: string;
}
export interface TargetGuideSegment {
    label: string;
    pinyinPart: string;
    role: string;
    hint: string;
}
export interface TargetGuide {
    segments: TargetGuideSegment[];
    segmentCount?: number;
    boundaryCount: number;
    summary: string;
    ruleSummary: string;
}
export interface MandarinGroundTruth {
    duration: number;
    syllables: GroundTruthSyllable[];
    phones: GroundTruthPhone[];
    events: GroundTruthEvent[];
    targetGuide: TargetGuide;
}
export interface CompileMandarinMeta {
    lang: 'zh';
    voice: PhoneticsVoice;
    f0Ref: number;
    vtScale: number;
    speed: number;
    toneSandhi: boolean;
    lexicalNeutralTone: boolean;
    syllableCount: number;
}
export interface CompileMandarinResult {
    plan: SynthesisPlan;
    groundTruth: MandarinGroundTruth;
    tokens: ParsedPinyinToken[];
    meta: CompileMandarinMeta;
}
