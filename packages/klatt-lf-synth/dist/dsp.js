/**
 * klatt-lf-synth — Public `/dsp` Subpath Entrypoint
 */
export { DEFAULT_PRINCIPLES, MAX_SYNTH_DURATION_SEC, runNormalFormResonator, runPoleZeroBranch, synthesizeFromPlan, } from './dsp/index.js';
export { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceProfile, resolveVoiceGender, } from './dsp/voices.js';
export { STUDIO_VOICE_PRINTS, VOICE_PRINT_BASE_SR, VOICE_PRINT_RESIDUAL_LEN, VOICE_PRINT_FIR_TAPS, VOICE_PRINT_GCI_PHASE, extractVoicePrint, resolveVoicePrint, adaptCavityFirToSampleRate, adaptVoicePrintCompileOverrides, } from './dsp/voicePrint.js';
