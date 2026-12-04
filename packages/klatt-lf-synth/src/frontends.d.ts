import type { SynthesisPlan } from './dsp.js';
import type {
  CompileMandarinResult,
  GroundTruthEvent,
  GroundTruthPhone,
  GroundTruthSyllable,
  MandarinCompileOverrides,
  MandarinGroundTruth,
  MandarinInputLike,
  MandarinNumberSyllable,
  MandarinPracticeQuizItem,
  MandarinPresetGroup,
  MandarinPresetItem,
  MandarinResolvedItemLike,
  ParsedPinyinToken,
  PhoneticsVoice,
  PracticeQuizItem,
  TargetGuide,
  TargetGuideSegment,
} from './frontends/mandarin.js';
import type {
  CompileJapaneseResult,
  JapaneseCompileOverrides,
  JapaneseGroundTruth,
  JapaneseGroundTruthSyllable,
  JapaneseInputLike,
  JapanesePracticeQuizItem,
  JapanesePresetGroup,
  JapanesePresetItem,
  ParsedJapaneseToken,
} from './frontends/japanese.js';
import type {
  CompileEnglishResult,
  EnglishCompileOverrides,
  EnglishGroundTruth,
  EnglishGroundTruthSyllable,
  EnglishInputLike,
  EnglishPracticeQuizItem,
  EnglishPresetGroup,
  EnglishPresetItem,
  ParsedEnglishToken,
} from './frontends/english.js';

export type {
  PhoneticsVoice,
  GroundTruthSyllable,
  GroundTruthPhone,
  GroundTruthEvent,
  TargetGuideSegment,
  TargetGuide,
  MandarinPresetItem,
  MandarinPresetGroup,
  PracticeQuizItem,
  MandarinPracticeQuizItem,
  ParsedPinyinToken,
  MandarinResolvedItemLike,
  MandarinInputLike,
  MandarinCompileOverrides,
  MandarinGroundTruth,
  CompileMandarinResult,
  MandarinNumberSyllable,
  JapanesePresetItem,
  JapanesePresetGroup,
  JapanesePracticeQuizItem,
  JapaneseInputLike,
  ParsedJapaneseToken,
  JapaneseCompileOverrides,
  JapaneseGroundTruthSyllable,
  JapaneseGroundTruth,
  CompileJapaneseResult,
  EnglishPresetItem,
  EnglishPresetGroup,
  EnglishPracticeQuizItem,
  EnglishInputLike,
  ParsedEnglishToken,
  EnglishCompileOverrides,
  EnglishGroundTruthSyllable,
  EnglishGroundTruth,
  CompileEnglishResult,
};

export {
  compileMandarinUtterance,
  parsePinyinSequence,
  convertArabicNumberToMandarin,
  registerHanziResolver,
  MANDARIN_NEUTRAL_TONE_WORDS,
  MANDARIN_PRESETS,
  MANDARIN_PRACTICE_BANK,
  MANDARIN_VOWEL_FORMANTS,
  MANDARIN_CONSONANT_SPECS_FEMALE,
} from './frontends/mandarin.js';

export {
  compileJapaneseUtterance,
  parseJapaneseSequence,
  JAPANESE_PRESETS,
  JAPANESE_PRACTICE_BANK,
  JAPANESE_VOWEL_FORMANTS,
  JAPANESE_CONSONANT_SPECS_FEMALE,
} from './frontends/japanese.js';

export {
  compileEnglishUtterance,
  parseEnglishSequence,
  ENGLISH_LEXICON,
  ENGLISH_PRESETS,
  ENGLISH_PRACTICE_BANK,
  ENGLISH_VOWEL_FORMANTS,
} from './frontends/english.js';

export type PhoneticsLanguage = 'zh' | 'ja' | 'en';

export type MultilingualPresetItem = MandarinPresetItem | JapanesePresetItem | EnglishPresetItem;

export interface MultilingualPresetGroup {
  group: string;
  desc: string;
  description: string;
  items: readonly MultilingualPresetItem[];
}

export type MultilingualPracticeQuizItem =
  | PracticeQuizItem
  | JapanesePracticeQuizItem
  | EnglishPracticeQuizItem;

export type MultilingualGroundTruth =
  | MandarinGroundTruth
  | JapaneseGroundTruth
  | EnglishGroundTruth;

export interface MultilingualCompileOverrides
  extends Omit<MandarinCompileOverrides, 'lang'>,
    Omit<JapaneseCompileOverrides, 'lang'>,
    Omit<EnglishCompileOverrides, 'lang'> {
  lang?: PhoneticsLanguage | 'auto' | string;
}

export type MultilingualCompileInput =
  | string
  | {
      lang?: PhoneticsLanguage | string;
      input?: string;
      pinyin?: string;
      kana?: string;
      romaji?: string;
      roman?: string;
      ipa?: string;
      arpabet?: string;
      phonetic?: string;
      text?: string;
      items?: readonly MandarinResolvedItemLike[];
    };

export type CompileMultilingualResult =
  | CompileMandarinResult
  | CompileJapaneseResult
  | CompileEnglishResult;

export interface LanguageFrontendEntry<
  TLang extends PhoneticsLanguage = PhoneticsLanguage,
  TPresetGroup = MultilingualPresetGroup,
  TPracticeItem = MultilingualPracticeQuizItem,
  TToken = ParsedPinyinToken | ParsedJapaneseToken | ParsedEnglishToken,
  TResult = CompileMultilingualResult
> {
  readonly lang: TLang;
  readonly name: string;
  readonly shortLabel: string;
  compileUtterance(input: MultilingualCompileInput, overrides?: MultilingualCompileOverrides): TResult;
  parseSequence(input: MultilingualCompileInput): TToken[];
  readonly vowelFormants: Readonly<
    Record<PhoneticsVoice, Readonly<Record<string, readonly [number, number, number, number]>>>
  >;
  readonly presets: readonly TPresetGroup[];
  readonly practiceBank: Readonly<{
    L1: readonly TPracticeItem[];
    L2: readonly TPracticeItem[];
    L3: readonly TPracticeItem[];
  }>;
}

export declare const SUPPORTED_LANGUAGES: readonly PhoneticsLanguage[];

export declare const LANGUAGE_FRONTENDS: Readonly<{
  zh: LanguageFrontendEntry<
    'zh',
    MandarinPresetGroup & { desc: string; description: string },
    PracticeQuizItem,
    ParsedPinyinToken,
    CompileMandarinResult
  >;
  ja: LanguageFrontendEntry<
    'ja',
    JapanesePresetGroup & { desc: string; description: string },
    JapanesePracticeQuizItem,
    ParsedJapaneseToken,
    CompileJapaneseResult
  >;
  en: LanguageFrontendEntry<
    'en',
    EnglishPresetGroup & { desc: string; description: string },
    EnglishPracticeQuizItem,
    ParsedEnglishToken,
    CompileEnglishResult
  >;
}>;

export declare function normalizeLanguageCode(lang: unknown): PhoneticsLanguage | null;

export declare function detectLanguage(
  input: MultilingualCompileInput,
  explicitLang?: string | null
): PhoneticsLanguage;

export declare function getLanguageFrontend(lang: 'zh'): (typeof LANGUAGE_FRONTENDS)['zh'];
export declare function getLanguageFrontend(lang: 'ja'): (typeof LANGUAGE_FRONTENDS)['ja'];
export declare function getLanguageFrontend(lang: 'en'): (typeof LANGUAGE_FRONTENDS)['en'];
export declare function getLanguageFrontend(lang?: string): LanguageFrontendEntry;

export declare function extractPresetInput(
  item: MultilingualCompileInput | MultilingualPresetItem | MultilingualPracticeQuizItem,
  lang?: string | null
): string;

export declare function extractPresetDisplaySub(
  item: MultilingualCompileInput | MultilingualPresetItem | MultilingualPracticeQuizItem,
  lang?: string | null
): string;

export declare function compileMultilingualUtterance(
  input: MultilingualCompileInput,
  overrides?: MultilingualCompileOverrides
): CompileMultilingualResult & { plan: SynthesisPlan; groundTruth: MultilingualGroundTruth };
