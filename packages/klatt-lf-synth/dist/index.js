/**
 * klatt-lf-synth — Physical Fant LF + Klatt Vocal Tract Speech Synthesizer
 *
 * Zero-dependency universal main entry combining:
 *  - High-level one-call `synthesize()` and `synthesizeToWav()` helpers
 *  - `./dsp`: 4x-oversampled Fant LF glottal source + normal-form Klatt vocal tract
 *  - `./frontends`: Mandarin, Japanese, and English trajectory & ground-truth compilers
 *  - `./export`: RIFF WAVE (`encodeWav`), Praat `.TextGrid` (`groundTruthToTextGrid`), & TSV exporters
 */
import { synthesizeFromPlan, } from './dsp.js';
import { compileMultilingualUtterance, } from './frontends.js';
import { encodeWav, groundTruthToTextGrid, groundTruthToTsv, } from './export.js';
export * from './dsp.js';
export * from './frontends.js';
export * from './export.js';
export * from './singing.js';
/**
 * Compile and synthesize speech from Pinyin, Kana/Romaji, IPA, ARPAbet, or lexicon text
 * in a single synchronous zero-dependency call. Defaults to `lang: 'auto'` script detection
 * when `options.lang` is omitted.
 */
export function synthesize(input, options = {}) {
    const compileOverrides = {
        ...options,
        lang: options.lang ?? 'auto',
    };
    const compiled = compileMultilingualUtterance(input, compileOverrides);
    const rendered = synthesizeFromPlan(compiled.plan, {
        sampleRate: options.sampleRate,
        oversample: options.oversample,
        principles: options.principles,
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
export function synthesizeToWav(input, options = {}) {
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
