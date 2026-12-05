/**
 * klatt-lf-synth/singing — Zero-Dependency Physical Trilingual Singing Voice Synthesis Module
 */
import { synthesizeFromPlan } from '../dsp.js';
import { encodeWav, groundTruthToTextGrid, groundTruthToTsv, } from '../export.js';
import { compileSingingScore } from './compiler.js';
export { midiToHz, hzToMidi, midiToCents, centsToHz, parsePitchToMidi, parseSingingDsl, } from './pitchParser.js';
export { smoothMaxHz, tuneSingingFormants, computeSingingBandwidths, computeSingingGlottalParams, } from './acoustics.js';
export { detectSingingLanguage, resolveEnglishNoteLyrics, applyEnglishCrossBeatLiaison, } from './englishLyrics.js';
export { SINGING_POLYPHONE_PHRASES, SINGING_HANZI_PINYIN, computeErhuaSingingSplit, decomposeMandarinSingingSyllable, resolveMandarinSingingLyrics, } from './mandarinSinging.js';
export { buildSmoothDynamicsContour, buildSingingPitchContour, } from './pitchModel.js';
export { compileSingingScore } from './compiler.js';
export const MAX_SING_DURATION_SEC = 600.0;
export function sing(input, options = {}) {
    const overrides = {};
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
    ]) {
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
export function singToWav(input, options = {}) {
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
