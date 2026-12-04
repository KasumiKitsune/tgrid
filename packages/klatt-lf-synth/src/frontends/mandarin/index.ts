/**
 * klatt-lf-synth — Modular Mandarin Phonetics Frontend Barrel
 */

export type {
  PhoneticsVoice,
  FormantTuple,
  MutableFormantTuple,
  ConsonantMannerType,
  ConsonantSpec,
  ParsedPinyinToken,
  MandarinResolvedItemLike,
  MandarinInputLike,
  MandarinParseOptions,
  HanziResolverResultLike,
  HanziResolverFn,
  MandarinNumberSyllable,
  FinalSegmentSpec,
  DecomposedFinal,
  ToneContourSample,
  MandarinCompileOverrides,
  GroundTruthSyllable,
  GroundTruthPhone,
  GroundTruthEvent,
  TargetGuideSegment,
  TargetGuide,
  MandarinGroundTruth,
  CompileMandarinMeta,
  CompileMandarinResult,
} from './types.js';

export type {
  MandarinPresetItem,
  MandarinPresetGroup,
  PracticeQuizItem,
  MandarinPracticeQuizItem,
} from '../../presets/mandarin.js';

export {
  VOWEL_FORMANTS,
  MANDARIN_VOWEL_FORMANTS,
  CONSONANT_SPECS_FEMALE,
  MANDARIN_CONSONANT_SPECS_FEMALE,
} from './acousticTables.js';

export {
  MANDARIN_NEUTRAL_TONE_WORDS,
  convertArabicNumberToMandarin,
  registerHanziResolver,
  clearHanziResolver,
  getHanziResolver,
  parsePinyinSequence,
  formatMarkedPinyin,
  decomposeFinal,
  getVowelPhoneIpa,
  selectInitialCode,
} from './parser.js';

export {
  applyToneSandhi,
  evalToneContour,
} from './toneContour.js';

export {
  compileMandarinUtterance,
  compileUtterance,
} from './compiler.js';
