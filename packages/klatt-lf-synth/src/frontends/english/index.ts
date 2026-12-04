/**
 * klatt-lf-synth — English Phonetics Frontend Barrel Module
 */

export type {
  PhoneticsVoice,
  GroundTruthSyllable,
  GroundTruthPhone,
  GroundTruthEvent,
  TargetGuide,
  TargetGuideSegment,
  EnglishPresetItem,
  EnglishPresetGroup,
  EnglishPracticeQuizItem,
  EnglishG2PResult,
  EnglishG2PResolver,
  EnglishInputLike,
  ParsedEnglishToken,
  EnglishCompileOverrides,
  EnglishGroundTruthSyllable,
  EnglishGroundTruth,
  CompileEnglishResult,
  FormantQuad,
  EnglishVowelSegmentWeight,
  EnglishVowelDef,
  EnglishConsonantKind,
  EnglishConsonantSpec,
  EnglishPitchSample,
} from './types.js';

export {
  ENGLISH_VOWEL_FORMANTS,
  VOWEL_FORMANTS,
  VOWEL_DEFS,
  ENGLISH_CONSONANT_SPECS,
  CONSONANT_SPECS,
} from './acousticTables.js';

export {
  ENGLISH_LEXICON,
  registerEnglishG2P,
  clearEnglishG2P,
  getEnglishG2P,
} from './lexicon.js';

export { parseEnglishSequence } from './parser.js';

export { annotateEnglishProsody, evalEnglishPitchContour } from './prosody.js';

export { compileEnglishUtterance, compileUtterance } from './compiler.js';
