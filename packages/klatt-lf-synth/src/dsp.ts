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

export type {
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
