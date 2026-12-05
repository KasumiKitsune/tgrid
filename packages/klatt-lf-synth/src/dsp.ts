/**
 * klatt-lf-synth — Public `/dsp` Subpath Entrypoint
 */

export {
  DEFAULT_PRINCIPLES,
  MAX_SYNTH_DURATION_SEC,
  runNormalFormResonator,
  runPoleZeroBranch,
  synthesizeFromPlan,
} from './dsp/index.js';

export {
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceProfile,
  resolveVoiceGender,
} from './dsp/voices.js';

export {
  STUDIO_VOICE_PRINTS,
  VOICE_PRINT_BASE_SR,
  VOICE_PRINT_RESIDUAL_LEN,
  VOICE_PRINT_FIR_TAPS,
  VOICE_PRINT_GCI_PHASE,
  extractVoicePrint,
  resolveVoicePrint,
  adaptCavityFirToSampleRate,
  adaptVoicePrintCompileOverrides,
  type AdaptedVoicePrintCompileParams,
} from './dsp/voicePrint.js';

export type {
  VoiceGender,
  PhoneticsVoice,
  VoiceProfile,
  VoicePrint,
  VoiceSliceInput,
  ExtractVoicePrintOptions,
  PhoneticsPrinciples,
  SynthesisKnot,
  StopClosureInterval,
  SynthesisPlan,
  SynthesisCurves,
  SynthesisOutput,
  SynthesizePlanOptions,
  NumericSignal,
  TrajectoryMode,
  BiquadCoeffs,
  GlottalSourceParams,
  GlottalSourceOutput,
  ConsonantDescriptor,
  MasteringChainParams,
} from './dsp/types.js';
