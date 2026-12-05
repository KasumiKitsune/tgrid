/**
 * klatt-lf-synth/ipa — Standalone Universal Tonal IPA One-Call Synthesis Entrypoint
 *
 * Combines full `klatt-lf-synth/frontends/ipa` exports with synchronous one-call
 * `synthesizeIpa()` and `synthesizeIpaToWav()` helpers.
 */

import {
  adaptVoicePrintCompileOverrides,
  synthesizeFromPlan,
  type SynthesisOutput,
  type SynthesizePlanOptions,
} from './dsp.js';
import {
  encodeWav,
  groundTruthToTextGrid,
  groundTruthToTsv,
  type TextGridExportOptions,
  type TsvExportOptions,
  type WavEncodeOptions,
} from './export.js';
import {
  compileIpaUtterance,
  type CompileIpaResult,
  type IpaCompileOverrides,
  type IpaInputLike,
} from './frontends/ipa.js';

export type {
  IpaPresetItem,
  IpaPresetGroup,
  PhoneticsVoice,
  SynthesisKnot,
  SynthesisPlan,
  GroundTruthEvent,
  GroundTruthPhone,
  GroundTruthSyllable,
  TargetGuide,
  TargetGuideSegment,
  IpaInputFormat,
  ToneDiacriticMode,
  ToneNumberMode,
  ConcaveCircumflexMode,
  IpaSandhiMode,
  IpaSegmentCategory,
  IpaPhonationMode,
  NormalizedToneSpec,
  IpaSegmentModifiers,
  ParsedIpaSegment,
  ParsedIpaSyllableToken,
  IpaBoundaryKind,
  ParsedIpaPauseToken,
  ParsedIpaToken,
  IpaParseOptions,
  IpaStructuredInput,
  IpaInputLike,
  IpaProsodySample,
  IpaSyllableProsodySpan,
  IpaProsodyPlan,
  IpaProsodyOptions,
  IpaScheduledItem,
  IpaFormantQuad,
  IpaVowelAcousticTarget,
  IpaConsonantAcousticSpec,
  IpaCompileOverrides,
  IpaGroundTruth,
  CompileIpaResult,
} from './frontends/ipa.js';

export {
  DEFAULT_IPA_MODIFIERS,
  xsampaToIpa,
  isUniversalIpaString,
  parseIpaSequence,
  chaoLevelToSemitones,
  buildIpaProsodyPlan,
  IPA_VOWEL_TABLE_FEMALE,
  IPA_CONSONANT_TABLE_FEMALE,
  resolveIpaVowelTarget,
  resolveIpaConsonantSpec,
  compileIpaFromTokens,
  compileIpaUtterance,
  compileUtterance,
} from './frontends/ipa.js';

export const MAX_SPEECH_DURATION_SEC = 600.0;

export interface SynthesizeIpaOptions
  extends IpaCompileOverrides,
    SynthesizePlanOptions {}

export interface SynthesizeIpaResult
  extends SynthesisOutput,
    CompileIpaResult {}

export interface SynthesizeIpaToWavOptions
  extends SynthesizeIpaOptions,
    WavEncodeOptions {
  textGridOptions?: TextGridExportOptions;
  tsvOptions?: TsvExportOptions;
}

export interface SynthesizeIpaToWavResult extends SynthesizeIpaResult {
  wav: Uint8Array;
  textGrid: string;
  tsv: string;
}

/**
 * Compile and synthesize speech directly from universal tonal IPA or X-SAMPA input
 * in a single synchronous zero-dependency call.
 */
export function synthesizeIpa(
  input: IpaInputLike,
  options: SynthesizeIpaOptions = {}
): SynthesizeIpaResult {
  const customVpSource = options.voicePrint !== undefined ? options.voicePrint : options.voiceSlice;
  const adapted = adaptVoicePrintCompileOverrides(options, customVpSource);
  const compileOpts: IpaCompileOverrides = {
    ...options,
    ...(adapted.voice !== undefined ? { voice: adapted.voice } : {}),
    ...(options.f0 === undefined && adapted.f0Hz !== undefined ? { f0: adapted.f0Hz } : {}),
    ...(adapted.vtScale !== undefined ? { vtScale: adapted.vtScale } : {}),
  };
  const compiled = compileIpaUtterance(input, compileOpts);
  const rendered = synthesizeFromPlan(compiled.plan, {
    sampleRate: options.sampleRate,
    oversample: options.oversample,
    principles: options.principles,
    voicePrint: adapted.resolvedVoicePrint !== undefined ? adapted.resolvedVoicePrint : options.voicePrint,
    voiceSlice: adapted.resolvedVoicePrint !== undefined ? undefined : options.voiceSlice,
    isSinging: options.isSinging,
    maxDurationSec: options.maxDurationSec ?? MAX_SPEECH_DURATION_SEC,
  });
  return {
    ...compiled,
    ...rendered,
  };
}

/**
 * Compile, synthesize, and serialize paired `.wav` audio bytes + Praat `.TextGrid`
 * + `.tsv` ground-truth alignment labels from universal tonal IPA or X-SAMPA input.
 */
export function synthesizeIpaToWav(
  input: IpaInputLike,
  options: SynthesizeIpaToWavOptions = {}
): SynthesizeIpaToWavResult {
  const result = synthesizeIpa(input, options);
  const wav = encodeWav(result.pcm, {
    sampleRate: result.sampleRate,
    bitDepth: options.bitDepth,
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
