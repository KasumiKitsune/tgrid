/**
 * klatt-lf-synth — Zero-Dependency Research Data Export Utilities (`/export`)
 *
 * Provides:
 *  - `encodeWav`: RIFF WAVE binary encoder supporting 16-bit PCM (with [-1, 1]
 *    clamping, symmetric quantization, and optional TPDF dither) and lossless
 *    32-bit IEEE Float (format code 3).
 *  - `groundTruthToTextGrid`: Praat UTF-8 Long Text `.TextGrid` serializer
 *    compatible with Mandarin / Japanese / English `groundTruth` timelines.
 *  - `groundTruthToTsv`: `start\tend\tlabel` TSV exporter compatible with
 *    Audacity Label Tracks and forced-alignment evaluation scripts.
 */
export interface WavEncodeOptions {
    sampleRate?: number;
    bitDepth?: 16 | 32;
    dither?: boolean;
}
export interface GroundTruthIntervalLike {
    xmin?: number;
    xmax?: number;
    start?: number;
    end?: number;
    text?: string;
    label?: string;
    pinyin?: string;
    phonetic?: string;
    kana?: string;
    romaji?: string;
    word?: string;
    role?: string;
}
export interface GroundTruthEventLike {
    t?: number;
    time?: number;
    number?: number;
    label?: string;
    mark?: string;
    text?: string;
    kind?: string;
}
export interface GroundTruthLike {
    duration?: number;
    xmin?: number;
    xmax?: number;
    syllables?: readonly GroundTruthIntervalLike[];
    moras?: readonly GroundTruthIntervalLike[];
    words?: readonly GroundTruthIntervalLike[];
    phones?: readonly GroundTruthIntervalLike[];
    events?: readonly GroundTruthEventLike[];
}
export interface TextGridExportOptions {
    xmin?: number;
    xmax?: number;
    includeEventsTier?: boolean;
    syllableTierName?: string;
    phoneTierName?: string;
    eventTierName?: string;
}
export interface TsvExportOptions {
    tier?: 'phones' | 'units';
    includeEmpty?: boolean;
}
/**
 * Encode mono PCM samples into a standard RIFF WAVE byte array.
 *
 * Defaults to `sampleRate = 44100` Hz and `bitDepth = 16` (format code `1`),
 * and supports `bitDepth = 32` (IEEE 754 Float32, format code `3`) for lossless
 * scientific preservation.
 */
export declare function encodeWav(pcm: Float32Array | Float64Array | ArrayLike<number>, optionsOrSampleRate?: WavEncodeOptions | number, maybeOptions?: Omit<WavEncodeOptions, 'sampleRate'>): Uint8Array;
/**
 * Serialize a `groundTruth` timeline into a standard Praat UTF-8 Long Text `.TextGrid`.
 */
export declare function groundTruthToTextGrid(groundTruth: GroundTruthLike, options?: TextGridExportOptions): string;
/**
 * Export `groundTruth` intervals as `start\tend\tlabel` TSV lines
 * compatible with Audacity Label Tracks and forced-alignment evaluation scripts.
 */
export declare function groundTruthToTsv(groundTruth: GroundTruthLike, options?: TsvExportOptions): string;
