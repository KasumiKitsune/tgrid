/**
 * klatt-lf-synth — Public `/voiceprint` Subpath Barrel
 *
 * Exposes zero-dependency (<12 ms) human speech slice inverse-filtering voiceprint extraction,
 * 6 frozen `STUDIO_VOICE_PRINTS` acoustic profiles, and sample-rate-adaptive causal cavity FIR helpers.
 */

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
  VoicePrint,
  VoiceSliceInput,
  ExtractVoicePrintOptions,
} from './dsp/types.js';
