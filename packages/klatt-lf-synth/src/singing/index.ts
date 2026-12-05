/**
 * klatt-lf-synth/singing — Zero-Dependency Physical Trilingual Singing Voice Synthesis Module
 */

import { synthesizeFromPlan } from '../dsp.js';
import {
  encodeWav,
  groundTruthToTextGrid,
  groundTruthToTsv,
} from '../export.js';
import { compileSingingScore } from './compiler.js';
import type {
  SingOptions,
  SingResult,
  SingToWavOptions,
  SingToWavResult,
  SingingScoreInput,
} from './types.js';

export type {
  SingingLanguage,
  SingingStyle,
  MandarinSingingToneMode,
  VibratoConfig,
  SingingNote,
  VocalScore,
  SingingScoreInput,
  SingingNoteGroundTruth,
  SingingGroundTruth,
  CompileSingingMeta,
  CompileSingingResult,
  SingOptions,
  SingResult,
  SingToWavOptions,
  SingToWavResult,
} from './types.js';

export {
  midiToHz,
  hzToMidi,
  midiToCents,
  centsToHz,
  parsePitchToMidi,
  parseSingingDsl,
} from './pitchParser.js';

export {
  smoothMaxHz,
  tuneSingingFormants,
  computeSingingBandwidths,
  computeSingingGlottalParams,
} from './acoustics.js';

export {
  detectSingingLanguage,
  resolveEnglishNoteLyrics,
  applyEnglishCrossBeatLiaison,
  type EnglishSingingConsonantItem,
  type EnglishSingingSyllableSpec,
  type ResolvedEnglishNoteItem,
} from './englishLyrics.js';

export {
  SINGING_POLYPHONE_PHRASES,
  SINGING_HANZI_PINYIN,
  computeErhuaSingingSplit,
  decomposeMandarinSingingSyllable,
  resolveMandarinSingingLyrics,
  type MandarinSingingSyllableDecomp,
  type ResolvedMandarinSingingNote,
  type ErhuaSingingDurationSplit,
} from './mandarinSinging.js';

export {
  buildSmoothDynamicsContour,
  buildSingingPitchContour,
  type OnsetPitchCategory,
  type PitchModelNoteSpec,
  type PitchSampleAtTime,
  type CompiledPitchContour,
} from './pitchModel.js';

export { compileSingingScore } from './compiler.js';

export const MAX_SING_DURATION_SEC = 600.0;

export function sing(input: SingingScoreInput, options: SingOptions = {}): SingResult {
  const overrides: Record<string, unknown> = {};
  for (const key of [
    'voice',
    'style',
    'bpm',
    'lang',
    'f1Tracking',
    'transposeSemitones',
    'toneMode',
    'vtScale',
    'rdBias',
    'noiseFloorDb',
    'seed',
    'leadSilenceSec',
    'tailSilenceSec',
    'autoDynamics',
  ] as const) {
    if (options[key] !== undefined) {
      overrides[key] = options[key];
    }
  }
  const compiled = compileSingingScore(input, overrides);

  const rendered = synthesizeFromPlan(compiled.plan, {
    sampleRate: options.sampleRate ?? 24000,
    oversample: options.oversample,
    principles: options.principles,
    voicePrint: options.voicePrint,
    voiceSlice: options.voiceSlice,
    isSinging: options.isSinging ?? true,
    maxDurationSec: options.maxDurationSec ?? MAX_SING_DURATION_SEC,
  });

  return {
    ...compiled,
    ...rendered,
  };
}

export function singToWav(
  input: SingingScoreInput,
  options: SingToWavOptions = {}
): SingToWavResult {
  const result = sing(input, options);
  const wav = encodeWav(result.pcm, {
    sampleRate: result.sampleRate,
    bitDepth: options.bitDepth ?? 16,
    dither: options.dither,
  });
  const textGrid = groundTruthToTextGrid(result.groundTruth, options.textGridOptions);
  const tsv = groundTruthToTsv(result.groundTruth, options.tsvOptions);
  return {
    ...result,
    wav,
    textGrid,
    tsv,
  };
}
