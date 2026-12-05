/**
 * klatt-lf-synth — Japanese Utterance Trajectory & Millisecond Ground-Truth Compiler
 *
 * Implements continuous 2nd-order critically-damped Fujisaki Tokyo pitch-accent contours
 * (頭高/中高/尾高/平板 + 初頭低下 + catathesis downstep), silent-pause Fujisaki F0 pre-positioning,
 * 0.5x–2.5x non-linear agile consonant scaling, accent-coupled dynamic Klatt `tiltDb`,
 * labiodental voiced fricative [v], crisp phrase-initial/post-nasal [dz, dʑ] & [kɯ] transients,
 * agile 20–23 ms alveolar tap [ɾ], seamless high-vowel devoicing [i̥, ɯ̥],
 * 4-way homorganic moraic nasal allophony, and gap-free monotonic ground-truth alignment tiers.
 */
import type { CompileJapaneseResult, JapaneseCompileOverrides, JapaneseInputLike } from './types.js';
export declare function compileJapaneseUtterance(input: JapaneseInputLike, overrides?: JapaneseCompileOverrides): CompileJapaneseResult;
export declare const compileUtterance: typeof compileJapaneseUtterance;
