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

export type {
  VoiceGender,
  PhoneticsVoice,
  VoiceProfile,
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
