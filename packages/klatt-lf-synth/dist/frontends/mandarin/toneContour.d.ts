/**
 * klatt-lf-synth — Mandarin Tone Sandhi & PENTA Target-Approximation Prosody
 */
import type { ParsedPinyinToken, ToneContourSample } from './types.js';
export declare function applyToneSandhi(tokens: ParsedPinyinToken[], enabled: boolean, lexicalNeutralTone?: boolean): void;
/**
 * Evaluate canonical Mandarin tone target + Xu Yi PENTA asymptotic target approximation.
 *
 * Key prosodic properties:
 * 1. Double-T4 half-fall sandhi (`T4 + T4 -> 53 + 51`): pre-T4 falls only halfway to mid
 *    register (~42%-45% narrower drop), while the culminating T4 completes the full `51` fall.
 * 2. PENTA cross-syllable laryngeal inertia: the first ~30%-38% of each syllable smoothly
 *    carries over `prevEndSt` via a C1 Hermite curve before asymptotically converging onto
 *    the underlying tone target (`T4+T2` "问题" & `T2+T4` "不错/容易" form seamless arcs,
 *    while high-onset T1/T4 after low Half-T3 or neutral clitics reset cleanly).
 * 3. Phrase-medial tonal span compression (~24%-28% on content words, deeper on function words)
 *    while preserving 100% vivid teaching range on 1-2 syllable minimal pairs & 4-tone drills.
 * 4. Pure modal phonation: `creak = 0` across all connected phrases and phrase endings
 *    (only isolated 1-char citation T3 valley retains subtle `< 0.02` physiological cue);
 *    `rdMod` strictly bounded within `[-0.04, +0.04]`.
 */
export declare function evalToneContour(surfaceTone: number, u: number, prevTone: number, phrasePos: number, downstepLevel: number, isPhraseFinal: boolean, prevEndSt?: number | null, phraseLen?: number): ToneContourSample;
