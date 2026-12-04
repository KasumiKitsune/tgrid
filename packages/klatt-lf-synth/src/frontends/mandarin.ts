/**
 * klatt-lf-synth — Mandarin Phonetics Frontend & Ground-Truth Compiler (`klatt-lf-synth/frontends/mandarin`)
 *
 * Pure zero-dependency Mandarin frontend entry point. Pedagogical quiz presets
 * live in `klatt-lf-synth/presets/mandarin` (`src/presets/mandarin.ts`); type
 * aliases are re-exported here for type-only downstream compatibility.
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
} from './mandarin/index.js';

export type {
  MandarinPresetItem,
  MandarinPresetGroup,
  PracticeQuizItem,
  MandarinPracticeQuizItem,
} from '../presets/mandarin.js';

export {
  VOWEL_FORMANTS,
  MANDARIN_VOWEL_FORMANTS,
  CONSONANT_SPECS_FEMALE,
  MANDARIN_CONSONANT_SPECS_FEMALE,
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
  applyToneSandhi,
  evalToneContour,
  compileMandarinUtterance,
  compileUtterance,
} from './mandarin/index.js';
