/**
 * klatt-lf-synth — Modular Japanese Phonetics Frontend Barrel
 */

export type {
  FormantQuad,
  JapanesePitchLabel,
  JapaneseLexiconResult,
  JapaneseLexiconResolver,
  JapaneseInputLike,
  ParsedJapaneseToken,
  JapaneseSyllableToken,
  JapanesePauseToken,
  MoraicNasalAllophone,
  JapaneseConsonantType,
  JapaneseConsonantSpec,
  JapaneseCompileOverrides,
  JapaneseGroundTruthSyllable,
  JapaneseGroundTruth,
  CompileJapaneseResult,
} from './types.js';

export type {
  JapanesePresetItem,
  JapanesePresetGroup,
  JapanesePracticeQuizItem,
} from '../../presets/japanese.js';

export {
  JAPANESE_VOWEL_FORMANTS,
  VOWEL_FORMANTS,
  CONSONANT_SPECS_FEMALE,
  JAPANESE_CONSONANT_SPECS_FEMALE,
  selectConsonantSpecKey,
  selectVowelKey,
} from './acousticTables.js';

export {
  registerJapaneseLexicon,
  clearJapaneseLexicon,
  getJapaneseLexicon,
  TOKYO_ACCENT_LEXICON,
  KANJI_PHRASE_REPLACEMENTS,
  katakanaToHiraganaPreserveChoon,
  type TokyoAccentLexiconEntry,
} from './lexicon.js';

export {
  parseJapaneseSequence,
  parseWordToMoras,
  resolveMoraicNasalAllophone,
  annotatePhraseProsodyAndDevoicing,
  isJapaneseSyllableToken,
  isJapanesePauseToken,
} from './parser.js';

export {
  compileJapaneseUtterance,
  compileUtterance,
} from './compiler.js';
