/**
 * klatt-lf-synth — Japanese Utterance Trajectory & Millisecond Ground-Truth Compiler
 *
 * Implements continuous 2nd-order critically-damped Fujisaki Tokyo pitch-accent contours
 * (頭高/中高/尾高/平板 + 初頭低下 + catathesis downstep), agile 20–23 ms alveolar tap [ɾ]
 * with landmark-preserved V-dip and zero [d] voice-bar boom, seamless high-vowel devoicing [i̥, ɯ̥],
 * 4-way homorganic moraic nasal allophony, crisp 12–16 ms post-geminate VOT,
 * and gap-free monotonic ground-truth alignment tiers.
 */
import type { CompileJapaneseResult, JapaneseCompileOverrides, JapaneseInputLike } from './types.js';
export declare function compileJapaneseUtterance(input: JapaneseInputLike, overrides?: JapaneseCompileOverrides): CompileJapaneseResult;
export declare const compileUtterance: typeof compileJapaneseUtterance;
