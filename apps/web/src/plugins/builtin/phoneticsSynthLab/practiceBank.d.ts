import type { PhoneticsLanguage } from 'klatt-lf-synth/frontends';
import type { MandarinCompileOverrides } from 'klatt-lf-synth/frontends/mandarin';
import type { JapaneseCompileOverrides } from 'klatt-lf-synth/frontends/japanese';
import type { EnglishCompileOverrides } from 'klatt-lf-synth/frontends/english';

export interface PracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  pinyin: string;
  focusHint: string;
  overrides?: MandarinCompileOverrides;
}

export type MandarinPracticeQuizItem = PracticeQuizItem;

export interface JapanesePracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  kana: string;
  romaji: string;
  focusHint: string;
  overrides?: JapaneseCompileOverrides;
}

export interface EnglishPracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  ipa?: string;
  focusHint: string;
  overrides?: EnglishCompileOverrides;
}

export type MultilingualPracticeQuizItem =
  | PracticeQuizItem
  | JapanesePracticeQuizItem
  | EnglishPracticeQuizItem;

export interface PracticeBankLevels<TQuiz = MultilingualPracticeQuizItem> {
  readonly L1: readonly TQuiz[];
  readonly L2: readonly TQuiz[];
  readonly L3: readonly TQuiz[];
}

export interface PracticeBanksByLang {
  readonly zh: PracticeBankLevels<PracticeQuizItem>;
  readonly ja: PracticeBankLevels<JapanesePracticeQuizItem>;
  readonly en: PracticeBankLevels<EnglishPracticeQuizItem>;
}

export declare const MANDARIN_PRACTICE_BANK: PracticeBankLevels<PracticeQuizItem>;
export declare const PRACTICE_BANK: typeof MANDARIN_PRACTICE_BANK;
export declare const JAPANESE_PRACTICE_BANK: PracticeBankLevels<JapanesePracticeQuizItem>;
export declare const ENGLISH_PRACTICE_BANK: PracticeBankLevels<EnglishPracticeQuizItem>;
export declare const PRACTICE_BANKS_BY_LANG: PracticeBanksByLang;

export declare function getLanguagePracticeBank<L extends PhoneticsLanguage>(
  lang: L
): PracticeBanksByLang[L];
export declare function getLanguagePracticeBank(lang?: string | null): PracticeBankLevels;
