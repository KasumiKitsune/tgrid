import type { SynthesisPlan } from './dspKernel.js';
import type {
  CompileMandarinResult,
  MandarinCompileOverrides,
  MandarinGroundTruth,
  MandarinPresetGroup,
  MandarinPresetItem,
  ParsedPinyinToken,
  PhoneticsVoice,
  PracticeQuizItem,
} from './mandarinFrontend.js';
import type {
  CompileJapaneseResult,
  JapaneseCompileOverrides,
  JapaneseGroundTruth,
  JapanesePresetGroup,
  JapanesePresetItem,
  ParsedJapaneseToken,
  JapanesePracticeQuizItem,
} from './japaneseFrontend.js';
import type {
  CompileEnglishResult,
  EnglishCompileOverrides,
  EnglishGroundTruth,
  EnglishPresetGroup,
  EnglishPresetItem,
  ParsedEnglishToken,
  EnglishPracticeQuizItem,
} from './englishFrontend.js';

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
  extends MandarinCompileOverrides,
    JapaneseCompileOverrides,
    EnglishCompileOverrides {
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
