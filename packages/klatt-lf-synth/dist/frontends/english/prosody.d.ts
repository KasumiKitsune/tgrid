/**
 * klatt-lf-synth — English Stress-Timed Prosody & Pierrehumbert Intonation Planner
 *
 * Annotates prosodic phrases (stepping-head accents, nuclear H* accent, post-nuclear
 * L-L% tail) and evaluates smooth pitch/voice-quality contours across declarative
 * and yes/no question phrases.
 */
import type { EnglishPitchSample, ParsedEnglishToken } from './types.js';
export declare function annotateEnglishProsody(tokens: ParsedEnglishToken[]): void;
export declare function evalEnglishPitchContour(syl: ParsedEnglishToken, u: number, prevEndSt: number | null): EnglishPitchSample;
