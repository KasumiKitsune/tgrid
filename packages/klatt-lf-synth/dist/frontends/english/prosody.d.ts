/**
 * klatt-lf-synth — English Stress-Timed Prosody & Pierrehumbert Intonation Planner
 *
 * Implements autosegmental-metrical (Pierrehumbert) English intonation:
 *  - Phrase-initial unstressed anacrusis soft low lead-in (-1.05 to -0.30 st)
 *  - Arched pre-nuclear pitch accents (L+H* / H*) with early-mid vowel peak & U-shaped sagging transitions
 *  - Non-final comma/slash continuation tune (H* L-H% gentle dip + audible continuation lift)
 *  - Sentence-final declarative & Wh-question tune (Wh high focus + H* L-L% crisp nuclear fall,
 *    with pre-fortis tonal compression before voiceless obstruent codas)
 *  - Yes/No question tune (L* nuclear low scoop + continuous H-H% rising boundary)
 *  - Stress- & boundary-coupled dynamic Klatt `tiltDb` (bright -1.8..-2.8 dB on primary/focus stress,
 *    warm +2.5..+5.5 dB damping on unstressed schwa & declarative L-L% tails)
 */
import type { EnglishPitchSample, ParsedEnglishToken } from './types.js';
export interface EnglishSubglottalSample {
    readonly gainMul: number;
    readonly durMul: number;
    readonly tiltDeltaDb: number;
    readonly rdDelta: number;
}
export declare function annotateEnglishProsody(tokens: ParsedEnglishToken[]): void;
export declare function evalEnglishPitchContour(syl: ParsedEnglishToken, u: number, prevEndSt: number | null): EnglishPitchSample;
/**
 * Breath-Group Subglottal Pressure Arch + Function-Word Prosodic Embedding
 * for connected multi-word English clauses (`phraseWordCount >= 4`).
 */
export declare function evalEnglishSubglottalArch(syl: ParsedEnglishToken, u: number): EnglishSubglottalSample;
