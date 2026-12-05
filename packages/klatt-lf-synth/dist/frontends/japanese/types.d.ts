/**
 * klatt-lf-synth — Japanese Phonetics Public & Internal Type Definitions
 */
import type { SynthesisPlan } from '../../dsp.js';
import type { GroundTruthEvent, GroundTruthPhone, GroundTruthSyllable, PhoneticsVoice, TargetGuide } from '../mandarin.js';
export type { JapanesePresetItem, JapanesePresetGroup, } from '../../presets/japanese.js';
export type FormantQuad = readonly [number, number, number, number];
export type JapanesePitchLabel = 'L' | 'H' | 'H*';
export type JapaneseLexiconResult = string | {
    kana: string;
    accent?: number | null;
};
export type JapaneseLexiconResolver = (surface: string) => JapaneseLexiconResult | null | undefined;
export type JapaneseInputLike = string | {
    kana?: string;
    phonetic?: string;
    romaji?: string;
    roman?: string;
    pinyin?: string;
    text?: string;
    input?: string;
};
export interface ParsedJapaneseToken {
    kind: 'syllable' | 'pause';
    unitType?: 'cv' | 'N';
    cons?: string;
    vowel?: string;
    kana?: string;
    romaji?: string;
    geminate?: boolean;
    long?: boolean;
    glottalCut?: boolean;
    moraCount?: number;
    wordMoras?: number;
    wordAccent?: number;
    moraPitches?: string[];
    accentedMoraOffset?: number;
    isApInitial?: boolean;
    isApFinal?: boolean;
    isPhraseInitial?: boolean;
    isPhraseFinal?: boolean;
    phrasePos?: number;
    phraseMoras?: number;
    downstepLevel?: number;
    devoiced?: boolean;
    isQuestionFinal?: boolean;
    durationSec?: number;
    isMajor?: boolean;
}
export interface JapaneseSyllableToken extends ParsedJapaneseToken {
    kind: 'syllable';
    unitType: 'cv' | 'N';
    cons: string;
    vowel: string;
    kana: string;
    romaji: string;
    geminate: boolean;
    long: boolean;
    moraCount: number;
    wordMoras: number;
    wordAccent: number;
    moraPitches: JapanesePitchLabel[];
    accentedMoraOffset: number;
    isApInitial: boolean;
    isApFinal: boolean;
}
export interface JapanesePauseToken extends ParsedJapaneseToken {
    kind: 'pause';
    durationSec: number;
    isMajor: boolean;
}
export interface MoraicNasalAllophone {
    phoneLabel: 'm' | 'n' | 'ŋ' | 'ɰ̃';
    vowelKey: string;
    wNas: number;
    nasZeroFemale: number;
}
export type JapaneseConsonantType = 'stop_voiceless' | 'stop_voiced' | 'affricate_voiceless' | 'affricate_voiced' | 'fricative_sib' | 'fricative_palatal' | 'fricative_bilabial' | 'fricative_voiced' | 'fricative_glottal' | 'nasal' | 'tap' | 'glide' | 'zero';
export interface JapaneseConsonantSpec {
    type: JapaneseConsonantType;
    phoneLabel: string;
    closureSec?: number;
    burstSec?: number;
    votSec?: number;
    fricSec?: number;
    aspSec?: number;
    holdSec?: number;
    tapSec?: number;
    attackMs?: number;
    ahLevel?: number;
    voicedStop?: number;
    voiceBarAv?: number;
    voiceMod?: number;
    holdAv?: number;
    wNas?: number;
    nasZeroHz?: number;
    locus: FormantQuad | null;
    bp?: readonly [number, number];
    zeroHz?: number;
    peaks?: readonly [number, number];
    bw?: readonly [number, number];
    w1?: number;
    w2?: number;
    jetMix?: number;
    jetLow?: number;
    jetShelfDb?: number;
    earDipDb?: number;
    hpStages?: number;
    lpStages?: number;
    softLpHz?: number;
    popBp?: readonly [number, number];
    popAmp?: number;
    stepMix?: number;
    burstPeakMul?: number;
    burstAmp?: number;
    fricAmp?: number;
    fricTailAmp?: number;
    onsetRd: number;
    locusWeight: number;
    transSec: number;
    palatalGlide?: boolean;
    medialLenition?: boolean;
    [key: string]: unknown;
}
export interface JapaneseCompileOverrides {
    lang?: 'ja' | string;
    voice?: PhoneticsVoice;
    f0Scale?: number;
    f0Span?: number;
    rdBias?: number;
    vtScale?: number;
    speed?: number;
    votBiasMs?: number;
    nasalBias?: number;
    devoicing?: boolean;
    vowelFormantShift?: {
        f1Scale?: number;
        f2Scale?: number;
        f3Scale?: number;
    };
    noiseFloorDb?: number | null;
    seed?: number;
}
export interface JapaneseGroundTruthSyllable extends GroundTruthSyllable {
    phonetic: string;
    romaji: string;
    pitch?: string;
    accented?: boolean;
    moraCount?: number;
    devoiced?: boolean;
}
export interface JapaneseGroundTruth {
    duration: number;
    syllables: JapaneseGroundTruthSyllable[];
    phones: GroundTruthPhone[];
    events: GroundTruthEvent[];
    targetGuide: TargetGuide;
}
export interface CompileJapaneseResult {
    plan: SynthesisPlan;
    groundTruth: JapaneseGroundTruth;
    tokens: ParsedJapaneseToken[];
    meta: {
        lang: 'ja';
        voice: PhoneticsVoice;
        f0Ref: number;
        vtScale: number;
        speed: number;
        devoicing: boolean;
        syllableCount: number;
        moraCount: number;
    };
}
