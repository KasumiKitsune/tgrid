/**
 * klatt-lf-synth/singing — P-Center Pre-Utterance Scheduler & Multilingual Singing Trajectory Compiler
 *
 * Core Principles:
 *  1. Vowel Onset = Musical Beat (Sundberg & Bauer-Huppmann 2007): Initial consonants and
 *     English 2–3 consonant clusters (`st-, sk-, tw-, str-, fl-, br-`) are pre-shifted before
 *     `beatTime` (borrowing up to 42% of the preceding note's tail or rest).
 *  2. Sub-Syllabic Elastic Budgeting: Consonants and medials (`i/u/ü`, `/j/`) are hard-capped
 *     and never stretch with whole notes; 85–92% of duration (and 100% of multi-note melisma)
 *     stays locked on the primary vowel nucleus (`AY_1, EY_1, OW_1, AW_1, OY_1`, `AA`),
 *     deferring off-glides, rhotic coloring, and codas to the final 50–110 ms of the last melisma note.
 *  3. Source-Filter High-Pitch Coupling & Closed-Consonant Low-F1 Law: Open vowels apply
 *     Cantor Digitalis / Sundberg smooth `F1 >= F0 + 38 Hz` open-jaw tuning, anti-collision `B1/B2`
 *     floors, and AM-FM coupled `Rd/AV`, whereas closed/constricted consonants strictly keep
 *     `f1Tracking = false` with anatomical low `F1` (`220–360 Hz`) until `tBeat`.
 */
import type { CompileSingingResult, SingingScoreInput, VocalScore } from './types.js';
export declare function compileSingingScore(input: SingingScoreInput, overrides?: Partial<Omit<VocalScore, 'notes'>>): CompileSingingResult;
