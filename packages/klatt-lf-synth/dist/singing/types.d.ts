/**
 * klatt-lf-synth/singing — Public & Internal Type Definitions for Physical Singing Synthesis
 */
import type { PhoneticsVoice, SynthesisOutput, SynthesisPlan, SynthesizePlanOptions } from '../dsp.js';
import type { TextGridExportOptions, TsvExportOptions, WavEncodeOptions } from '../export.js';
import type { GroundTruthEvent, GroundTruthPhone } from '../frontends/mandarin.js';
export type SingingLanguage = 'zh' | 'ja' | 'en' | 'ipa';
export type SingingStyle = 'pop' | 'ballad' | 'classical';
export type MandarinSingingToneMode = 'neutral' | 'ornamental';
export interface VibratoConfig {
    enabled: boolean;
    /** Vibrato oscillation rate in Hz (typical pop: 5.2–6.0 Hz, classical: 5.6–6.5 Hz). */
    rateHz: number;
    /** Zero-to-peak vibrato extent in cents (typical pop: 26–42 cents, classical: 42–58 cents). */
    depthCents: number;
    /** Delay from note beat onset before vibrato begins to emerge (seconds). */
    delaySec: number;
    /** Raised-cosine fade-in duration after `delaySec` (seconds). */
    fadeInSec: number;
    /** Raised-cosine fade-out duration before note pitch change or release (seconds). */
    fadeOutSec: number;
}
export interface SingingNote {
    /**
     * Scientific pitch ('C4', 'F#4', 'Bb4', 'D5'), Jianpu degree ('1'..'7' when parsed via DSL),
     * MIDI note number (36..96), raw frequency in Hz (>114), or null / 0 / 'R' / 'rest' for silence.
     */
    pitch: string | number | null;
    /** Musical duration in beats (at `score.bpm`). Defaults to `1` when `durationSec` is omitted. */
    beats?: number;
    /** Explicit duration in seconds (overrides `beats` when provided). */
    durationSec?: number;
    /**
     * Lyric unit for this note:
     *  - Mandarin: single Hanzi ('茉', '春') or Pinyin ('mo4', 'chun1', 'hua')
     *  - Japanese: single Mora Kana ('さ', 'きゃ', 'ん', 'っ', 'ー'), compound trailing Moras
     *    ('せん', 'ぼん', 'こっ', 'わんっ', 'シー', 'シーン'), two-mora vowel/CV compounds
     *    ('だい', 'かい', 'アイ', 'せい', 'エム', 'ここ'), or Romaji ('sa', 'kya', 'sen', 'dai')
     *  - English: single word ('star', 'sky'), syllable ('twin', 'kle'), multi-syllable word
     *    paired with '+' on subsequent notes ('twinkle', '+'), '/IPA/', or ARPAbet ('S K AY1')
     *  - Universal IPA (`lang: 'ipa'` or inline `[...]` / `/.../` on any note in `zh/ja/en`):
     *    cross-language IPA syllables ('[kʷɔːŋ]', '/sakɯɾa/', '[bʱa]', '/bɔ̃/', '[sɪk̚]')
     *  - Syllable continuation: '+' (assigns next syllable of a multi-syllable English or IPA word)
     *  - Melisma / tie continuation: '-' or '~' or 'ー' (sustains previous vowel nucleus)
     *  - Rest / breath: '' or 'R' or 'rest'
     */
    lyric?: string;
    /** Vocal effort / dynamics in [0.08, 1.0] (pp ~ 0.25, mp ~ 0.50, mf ~ 0.70, f ~ 0.85, ff ~ 0.96). */
    dynamics?: number;
    /** Smooth legato connection from the preceding pitched note (default: true). */
    legato?: boolean;
    /** Expressive slower pitch glide from the preceding pitched note (default: false). */
    portamento?: boolean;
    /** Synthesize a natural voiceless inhalation breath during this rest before the next phrase. */
    breath?: boolean;
    /**
     * Per-note Mandarin lexical-tone ornament override ("依字行腔"):
     *  - `true`: force lexical-tone onset/tail ornament on this syllable even in `'neutral'` mode
     *  - `false`: suppress lexical-tone ornament on this syllable even in `'ornamental'` mode
     */
    ornament?: boolean;
    /**
     * Per-note phrase-final breathy sigh release ("句尾叹息落尾"):
     *  - `true`: apply gentle terminal pitch drop and breathy `Rd` relaxation at the end of this syllable span
     *  - `false`: suppress automatic phrase-final sigh release
     */
    sigh?: boolean;
    /** Per-note vibrato override (`false` disables vibrato on this note). */
    vibrato?: boolean | Partial<VibratoConfig>;
    /** Pre-utterance consonant speed factor (1.0 = natural, >1.0 = tighter/shorter consonant up to ~2.8x). */
    consonantVelocity?: number;
}
export interface VocalScore {
    /** Tempo in beats per minute (default: 92). */
    bpm?: number;
    /** Lyric language ('zh' | 'ja' | 'en' | 'ipa' | 'auto'; defaults to 'auto' script/lexicon detection). */
    lang?: SingingLanguage | 'auto';
    /** Vocal-tract & register profile from the 6 built-in voice presets (default: 'female'). */
    voice?: PhoneticsVoice;
    /** Vocal tract & vibrato singing style preset (default: 'pop'). */
    style?: SingingStyle;
    /** Mandarin lexical tone interaction mode ('neutral' 100% melody pitch, or 'ornamental' grace scoop). */
    toneMode?: MandarinSingingToneMode;
    /** Enable Cantor Digitalis / Sundberg high-pitch F1 >= F0 + 38 Hz open-jaw resonance tuning (default: true). */
    f1Tracking?: boolean;
    /** Enable automatic tessitura & phrase breath-arch dynamics for notes omitting explicit `dynamics` (default: true). */
    autoDynamics?: boolean;
    /** Semitone shift applied to all pitched notes (e.g. -12 for male octave shift). */
    transposeSemitones?: number;
    /** Global default vibrato settings across sustained notes. */
    vibrato?: boolean | Partial<VibratoConfig>;
    /** Optional vocal tract length scale multiplier (0.82..1.18, default 1.0). */
    vtScale?: number;
    /** Optional global Fant LF Rd offset (-0.4..+0.6, default 0.0). */
    rdBias?: number;
    /** Optional studio room floor in dBFS (null = pure dry studio silence). */
    noiseFloorDb?: number | null;
    /** Deterministic PRNG seed. */
    seed?: number;
    /** Leading silence before Beat 0 in seconds (default: 0.145; set to 0 for zero-offset beat alignment). */
    leadSilenceSec?: number;
    /** Trailing silence after the final beat in seconds (default: 0.22). */
    tailSilenceSec?: number;
    /** Ordered sequence of musical notes and rests. */
    notes: readonly SingingNote[];
}
export type SingingScoreInput = VocalScore | string;
export interface SingingNoteGroundTruth {
    index: number;
    /** Audible start time in seconds (includes pre-utterance consonant before `beatTime`). */
    xmin: number;
    /** Exact musical beat onset time in seconds (anchored to Vowel Onset / P-Center). */
    beatTime: number;
    /** Effective end time in seconds (after accounting for next note's consonant pre-utterance). */
    xmax: number;
    /** Display lyric text. */
    text: string;
    /** Phonetic / romaji / pinyin / IPA transcription. */
    phonetic: string;
    /** Target MIDI note number (or null for rest). */
    midi: number | null;
    /** Target fundamental frequency in Hz (0 for rest). */
    f0Hz: number;
    /** Pre-utterance consonant lead time before `beatTime` in seconds. */
    preUtteranceSec: number;
    /** Whether this note sustains the preceding note's vowel nucleus (melisma / tie). */
    isMelisma: boolean;
    /** Whether this note is a rest / breath interval. */
    isRest: boolean;
}
export interface SingingGroundTruth {
    duration: number;
    syllables: SingingNoteGroundTruth[];
    phones: GroundTruthPhone[];
    events: GroundTruthEvent[];
}
export interface CompileSingingMeta {
    lang: SingingLanguage;
    voice: PhoneticsVoice;
    style: SingingStyle;
    bpm: number;
    f0Ref: number;
    f1Tracking: boolean;
    noteCount: number;
    pitchedNoteCount: number;
    toneMode?: MandarinSingingToneMode;
}
export interface CompileSingingResult {
    plan: SynthesisPlan;
    groundTruth: SingingGroundTruth;
    score: VocalScore;
    meta: CompileSingingMeta;
}
export interface SingOptions extends SynthesizePlanOptions {
    voice?: PhoneticsVoice;
    style?: SingingStyle;
    bpm?: number;
    lang?: SingingLanguage | 'auto';
    f1Tracking?: boolean;
    autoDynamics?: boolean;
    transposeSemitones?: number;
    toneMode?: MandarinSingingToneMode;
    vtScale?: number;
    rdBias?: number;
    noiseFloorDb?: number | null;
    seed?: number;
    leadSilenceSec?: number;
    tailSilenceSec?: number;
}
export interface SingResult extends SynthesisOutput, CompileSingingResult {
}
export interface SingToWavOptions extends SingOptions, WavEncodeOptions {
    textGridOptions?: TextGridExportOptions;
    tsvOptions?: TsvExportOptions;
}
export interface SingToWavResult extends SingResult {
    wav: Uint8Array;
    textGrid: string;
    tsv: string;
}
