import { installHanziResolver } from 'klatt-lf-synth/hanzi';
import './runtime';

installHanziResolver();

export {
  DEFAULT_PRINCIPLES,
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceProfile,
  resolveVoiceGender,
  synthesizeFromPlan,
  type PhoneticsPrinciples,
  type SynthesisCurves,
  type SynthesisOutput,
  type SynthesisPlan,
  type SynthesizePlanOptions,
  type VoiceGender,
  type VoiceProfile
} from 'klatt-lf-synth/dsp';
export {
  VOWEL_FORMANTS,
  compileMandarinUtterance,
  parsePinyinSequence,
  type CompileMandarinResult,
  type GroundTruthEvent,
  type GroundTruthPhone,
  type GroundTruthSyllable,
  type MandarinCompileOverrides,
  type MandarinGroundTruth,
  type ParsedPinyinToken,
  type PhoneticsVoice,
  type TargetGuide,
  type TargetGuideSegment
} from 'klatt-lf-synth/frontends/mandarin';
export {
  IPA_VOWEL_TABLE_FEMALE,
  compileIpaUtterance,
  compileMultilingualUtterance,
  getLanguageFrontend,
  parseIpaSequence,
  xsampaToIpa,
  type CompileIpaResult,
  type CompileMultilingualResult,
  type IpaCompileOverrides,
  type IpaGroundTruth,
  type IpaInputFormat,
  type MultilingualCompileInput,
  type MultilingualCompileOverrides,
  type MultilingualGroundTruth,
  type ParsedIpaToken,
  type PhoneticsLanguage
} from 'klatt-lf-synth/frontends';
export {
  IPA_PRESETS,
  LANGUAGE_PRESETS,
  extractPresetDisplaySub,
  extractPresetInput,
  getLanguagePresets,
  type IpaPresetGroup,
  type IpaPresetItem
} from 'klatt-lf-synth/presets';
export {
  MANDARIN_PRESETS,
  type MandarinPresetGroup,
  type MandarinPresetItem
} from 'klatt-lf-synth/presets/mandarin';
export {
  ENGLISH_PRACTICE_BANK,
  JAPANESE_PRACTICE_BANK,
  MANDARIN_PRACTICE_BANK,
  PRACTICE_BANK,
  PRACTICE_BANKS_BY_LANG,
  getLanguagePracticeBank,
  type EnglishPracticeQuizItem,
  type JapanesePracticeQuizItem,
  type MandarinPracticeQuizItem,
  type MultilingualPracticeQuizItem,
  type PracticeBankLevels,
  type PracticeBanksByLang,
  type PracticeQuizItem
} from './practiceBank.js';
export {
  containsHanzi,
  installHanziResolver,
  resolveUtteranceInput,
  type PolyphoneCandidateOption,
  type PolyphoneOverrideInput,
  type UtteranceItemKind,
  type UtteranceResolution,
  type UtteranceResolvedItem
} from 'klatt-lf-synth/hanzi';
export {
  buildDiffIntervals,
  buildGradingOverlayStyle,
  gradeAnnotation,
  type BoundaryMatchRecord,
  type CategoryFeedbackItem,
  type ExtraBoundaryRecord,
  type GradeAnnotationResult,
  type GradeIntervalInput,
  type PracticeDifficultyLevel
} from './gradingEngine.js';
export {
  disposeAudioRuntime,
  isPlaying,
  playPcm,
  stop,
  synthesizeAsync,
  type AsyncSynthesisResult
} from 'klatt-lf-synth/browser';
export {
  importDemoToCanvas,
  openAcousticLabModal,
  writeDemoReferenceTiers,
  type PendingDemoWrite
} from './labModal.js';
export {
  buildRibbonGroups,
  createPluginController,
  mountSidebarPanel,
  type PhoneticsControllerState,
  type PhoneticsPluginController,
  type PhoneticsPracticeSession
} from './uiPanel.js';
export { RIBBON_ICONS, UI_ICONS, renderIcon } from './icons.js';
export { PhoneticsSynthLabPanel } from './PhoneticsSynthLabPanel';
export { PhoneticsSynthLabRibbon } from './PhoneticsSynthLabRibbon';
export { getPhoneticsSynthLabController } from './controller';
export {
  PHONETICS_SYNTH_LAB_ID,
  PhoneticsSynthLabLazyPanel,
  PhoneticsSynthLabLazyRibbon,
  phoneticsSynthLabPlugin
} from './plugin';
