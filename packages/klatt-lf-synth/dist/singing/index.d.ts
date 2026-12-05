/**
 * klatt-lf-synth/singing — Zero-Dependency Physical Trilingual Singing Voice Synthesis Module
 */
import type { SingOptions, SingResult, SingToWavOptions, SingToWavResult, SingingScoreInput } from './types.js';
export type { SingingLanguage, SingingStyle, MandarinSingingToneMode, VibratoConfig, SingingNote, VocalScore, SingingScoreInput, SingingNoteGroundTruth, SingingGroundTruth, CompileSingingMeta, CompileSingingResult, SingOptions, SingResult, SingToWavOptions, SingToWavResult, } from './types.js';
export { midiToHz, hzToMidi, midiToCents, centsToHz, parsePitchToMidi, parseSingingDsl, } from './pitchParser.js';
export { smoothMaxHz, tuneSingingFormants, computeSingingBandwidths, computeSingingGlottalParams, } from './acoustics.js';
export { detectSingingLanguage, resolveEnglishNoteLyrics, applyEnglishCrossBeatLiaison, type EnglishSingingConsonantItem, type EnglishSingingSyllableSpec, type ResolvedEnglishNoteItem, } from './englishLyrics.js';
export { SINGING_POLYPHONE_PHRASES, SINGING_HANZI_PINYIN, computeErhuaSingingSplit, decomposeMandarinSingingSyllable, resolveMandarinSingingLyrics, type MandarinSingingSyllableDecomp, type ResolvedMandarinSingingNote, type ErhuaSingingDurationSplit, } from './mandarinSinging.js';
export { buildSmoothDynamicsContour, buildSingingPitchContour, type OnsetPitchCategory, type PitchModelNoteSpec, type PitchSampleAtTime, type CompiledPitchContour, } from './pitchModel.js';
export { compileSingingScore } from './compiler.js';
export declare const MAX_SING_DURATION_SEC = 120;
export declare function sing(input: SingingScoreInput, options?: SingOptions): SingResult;
export declare function singToWav(input: SingingScoreInput, options?: SingToWavOptions): SingToWavResult;
