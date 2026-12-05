/**
 * klatt-lf-synth — Physical Fant LF + Klatt Vocal Tract Speech Synthesizer
 *
 * Zero-dependency universal main entry combining:
 *  - High-level one-call `synthesize()`, `synthesizeToWav()`, `synthesizeIpa()`, and `synthesizeIpaToWav()` helpers
 *  - `./dsp`: 4x-oversampled Fant LF glottal source + normal-form Klatt vocal tract
 *  - `./frontends`: Mandarin, Japanese, English, and universal tonal IPA trajectory & ground-truth compilers
 *  - `./export`: RIFF WAVE (`encodeWav`), Praat `.TextGrid` (`groundTruthToTextGrid`), & TSV exporters
 */

import {
  adaptVoicePrintCompileOverrides,
  synthesizeFromPlan,
  type SynthesisOutput,
  type SynthesizePlanOptions,
} from './dsp.js';
import {
  compileMultilingualUtterance,
  type CompileMultilingualResult,
  type MultilingualCompileInput,
  type MultilingualCompileOverrides,
} from './frontends.js';
import {
  encodeWav,
  groundTruthToTextGrid,
  groundTruthToTsv,
  type TextGridExportOptions,
  type TsvExportOptions,
  type WavEncodeOptions,
} from './export.js';

export * from './dsp.js';
export * from './frontends.js';
export * from './export.js';
export * from './singing.js';
export {
  synthesizeIpa,
  synthesizeIpaToWav,
  type SynthesizeIpaOptions,
  type SynthesizeIpaResult,
  type SynthesizeIpaToWavOptions,
  type SynthesizeIpaToWavResult,
} from './ipa.js';

export const MAX_SPEECH_DURATION_SEC = 600.0;

export interface SynthesizeOptions
  extends MultilingualCompileOverrides,
    SynthesizePlanOptions {}

export interface SynthesizeResult
  extends SynthesisOutput,
    CompileMultilingualResult {}

export interface SynthesizeToWavOptions
  extends SynthesizeOptions,
    WavEncodeOptions {
  textGridOptions?: TextGridExportOptions;
  tsvOptions?: TsvExportOptions;
}

export interface SynthesizeToWavResult extends SynthesizeResult {
  wav: Uint8Array;
  textGrid: string;
  tsv: string;
}

/**
 * Compile and synthesize speech from Pinyin, Kana/Romaji, universal tonal IPA, X-SAMPA,
 * ARPAbet, or lexicon text in a single synchronous zero-dependency call.
 * Defaults to `lang: 'auto'` script/phonetic detection when `options.lang` is omitted.
 */
export function synthesize(
  input: MultilingualCompileInput,
  options: SynthesizeOptions = {}
): SynthesizeResult {
  const customVpSource = options.voicePrint !== undefined ? options.voicePrint : options.voiceSlice;
  const adapted = adaptVoicePrintCompileOverrides(options, customVpSource);
  const compileOverrides: MultilingualCompileOverrides = {
    ...options,
    lang: options.lang ?? 'auto',
    ...(adapted.voice !== undefined ? { voice: adapted.voice } : {}),
    ...(adapted.f0Scale !== undefined ? { f0Scale: adapted.f0Scale } : {}),
    ...(adapted.vtScale !== undefined ? { vtScale: adapted.vtScale } : {}),
  };
  const compiled = compileMultilingualUtterance(input, compileOverrides);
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
 * + `.tsv` ground-truth alignment labels in a single call.
 */
export function synthesizeToWav(
  input: MultilingualCompileInput,
  options: SynthesizeToWavOptions = {}
): SynthesizeToWavResult {
  const result = synthesize(input, options);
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
