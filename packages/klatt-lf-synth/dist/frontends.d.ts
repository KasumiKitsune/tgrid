/**
 * klatt-lf-synth — Unified Multilingual Phonetics Frontend Registry (zh / ja / en)
 *
 * Pure zero-dependency acoustic trajectory & ground-truth compiler registry.
 * Pedagogical demo presets and tiered segmentation quiz banks live in the opt-in
 * `klatt-lf-synth/presets` subpath so core synthesis bundles stay lean.
 */
import { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceProfile, resolveVoiceGender, type SynthesisPlan, type VoiceGender, type VoiceProfile } from './dsp.js';
import { compileMandarinUtterance, parsePinyinSequence, convertArabicNumberToMandarin, registerHanziResolver, clearHanziResolver, getHanziResolver, MANDARIN_NEUTRAL_TONE_WORDS, VOWEL_FORMANTS as MANDARIN_VOWEL_FORMANTS, CONSONANT_SPECS_FEMALE as MANDARIN_CONSONANT_SPECS_FEMALE, type CompileMandarinResult, type GroundTruthEvent, type GroundTruthPhone, type GroundTruthSyllable, type HanziResolverFn, type MandarinCompileOverrides, type MandarinGroundTruth, type MandarinInputLike, type ParsedPinyinToken, type PhoneticsVoice, type TargetGuide, type TargetGuideSegment } from './frontends/mandarin.js';
import { compileJapaneseUtterance, parseJapaneseSequence, registerJapaneseLexicon, clearJapaneseLexicon, getJapaneseLexicon, JAPANESE_VOWEL_FORMANTS, JAPANESE_CONSONANT_SPECS_FEMALE, type CompileJapaneseResult, type JapaneseCompileOverrides, type JapaneseGroundTruth, type JapaneseLexiconResolver, type JapaneseLexiconResult, type ParsedJapaneseToken } from './frontends/japanese.js';
import { compileEnglishUtterance, parseEnglishSequence, registerEnglishG2P, clearEnglishG2P, getEnglishG2P, ENGLISH_LEXICON, ENGLISH_VOWEL_FORMANTS, ENGLISH_CONSONANT_SPECS, type CompileEnglishResult, type EnglishCompileOverrides, type EnglishG2PResolver, type EnglishG2PResult, type EnglishGroundTruth, type EnglishInputLike, type ParsedEnglishToken } from './frontends/english.js';
export type { MandarinPresetGroup, MandarinPresetItem, PracticeQuizItem, MandarinPracticeQuizItem, } from './presets/mandarin.js';
export type { JapanesePresetGroup, JapanesePresetItem, JapanesePracticeQuizItem, } from './presets/japanese.js';
export type { EnglishPresetGroup, EnglishPresetItem, EnglishPracticeQuizItem, } from './presets/english.js';
export type PhoneticsLanguage = 'zh' | 'ja' | 'en';
export type MultilingualGroundTruth = MandarinGroundTruth | JapaneseGroundTruth | EnglishGroundTruth;
export interface MultilingualCompileOverrides extends MandarinCompileOverrides, JapaneseCompileOverrides, EnglishCompileOverrides {
    lang?: PhoneticsLanguage | 'auto' | string;
}
export interface MultilingualStructuredInput {
    lang?: string;
    text?: string;
    input?: string;
    pinyin?: string;
    kana?: string;
    romaji?: string;
    ipa?: string;
    arpabet?: string;
    items?: readonly unknown[];
    tokens?: readonly unknown[];
    [key: string]: unknown;
}
export type MultilingualCompileInput = string | MultilingualStructuredInput | MandarinInputLike | EnglishInputLike | readonly (ParsedPinyinToken | ParsedJapaneseToken | ParsedEnglishToken)[];
export interface CompileMultilingualResult {
    plan: SynthesisPlan;
    groundTruth: MultilingualGroundTruth;
    tokens: ParsedPinyinToken[] | ParsedJapaneseToken[] | ParsedEnglishToken[];
    meta: {
        lang: PhoneticsLanguage;
        voice: PhoneticsVoice;
        f0Ref: number;
        vtScale: number;
        speed: number;
        syllableCount: number;
        toneSandhi?: boolean;
        lexicalNeutralTone?: boolean;
        devoicing?: boolean;
        moraCount?: number;
    };
}
export interface LanguageFrontendDescriptor<TCompileResult = CompileMandarinResult | CompileJapaneseResult | CompileEnglishResult, TToken = ParsedPinyinToken | ParsedJapaneseToken | ParsedEnglishToken, TVowelMap = typeof MANDARIN_VOWEL_FORMANTS | typeof JAPANESE_VOWEL_FORMANTS | typeof ENGLISH_VOWEL_FORMANTS> {
    readonly lang: PhoneticsLanguage;
    readonly name: string;
    readonly shortLabel: string;
    readonly compileUtterance: (input: any, overrides?: any) => TCompileResult;
    readonly parseSequence: (input: any) => TToken[];
    readonly vowelFormants: TVowelMap;
}
export interface LanguageFrontendMap {
    readonly zh: LanguageFrontendDescriptor<CompileMandarinResult, ParsedPinyinToken, typeof MANDARIN_VOWEL_FORMANTS>;
    readonly ja: LanguageFrontendDescriptor<CompileJapaneseResult, ParsedJapaneseToken, typeof JAPANESE_VOWEL_FORMANTS>;
    readonly en: LanguageFrontendDescriptor<CompileEnglishResult, ParsedEnglishToken, typeof ENGLISH_VOWEL_FORMANTS>;
}
export declare const SUPPORTED_LANGUAGES: readonly PhoneticsLanguage[];
export declare const LANGUAGE_FRONTENDS: LanguageFrontendMap;
export declare function normalizeLanguageCode(lang?: string | null): PhoneticsLanguage | null;
export declare function detectLanguage(input: MultilingualCompileInput | null | undefined, explicitLang?: string | null): PhoneticsLanguage;
export declare function getLanguageFrontend<L extends PhoneticsLanguage>(lang: L): LanguageFrontendMap[L];
export declare function getLanguageFrontend(lang?: string | null): LanguageFrontendDescriptor;
export declare function compileMultilingualUtterance(input: MultilingualCompileInput, overrides?: MultilingualCompileOverrides): CompileMultilingualResult;
export { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceProfile, resolveVoiceGender, compileMandarinUtterance, parsePinyinSequence, convertArabicNumberToMandarin, registerHanziResolver, clearHanziResolver, getHanziResolver, MANDARIN_NEUTRAL_TONE_WORDS, MANDARIN_VOWEL_FORMANTS, MANDARIN_CONSONANT_SPECS_FEMALE, compileJapaneseUtterance, parseJapaneseSequence, registerJapaneseLexicon, clearJapaneseLexicon, getJapaneseLexicon, JAPANESE_VOWEL_FORMANTS, JAPANESE_CONSONANT_SPECS_FEMALE, compileEnglishUtterance, parseEnglishSequence, registerEnglishG2P, clearEnglishG2P, getEnglishG2P, ENGLISH_LEXICON, ENGLISH_VOWEL_FORMANTS, ENGLISH_CONSONANT_SPECS, };
export type { VoiceGender, VoiceProfile, CompileMandarinResult, GroundTruthEvent, GroundTruthPhone, GroundTruthSyllable, HanziResolverFn, MandarinCompileOverrides, MandarinGroundTruth, MandarinInputLike, ParsedPinyinToken, PhoneticsVoice, TargetGuide, TargetGuideSegment, CompileJapaneseResult, JapaneseCompileOverrides, JapaneseGroundTruth, JapaneseLexiconResolver, JapaneseLexiconResult, ParsedJapaneseToken, CompileEnglishResult, EnglishCompileOverrides, EnglishG2PResolver, EnglishG2PResult, EnglishGroundTruth, EnglishInputLike, ParsedEnglishToken, };
