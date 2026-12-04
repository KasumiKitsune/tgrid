/**
 * klatt-lf-synth — Japanese Utterance Trajectory & Millisecond Ground-Truth Compiler
 *
 * Implements Tokyo pitch accent (頭高/中高/尾高/平板 + 初頭低下 + Fujisaki downstep),
 * 4-way homorganic moraic nasal allophony, high-vowel devoicing, medial velar lenition,
 * and gap-free monotonic ground-truth alignment tiers.
 */
import type { CompileJapaneseResult, JapaneseCompileOverrides, JapaneseInputLike } from './types.js';
export declare function compileJapaneseUtterance(input: JapaneseInputLike, overrides?: JapaneseCompileOverrides): CompileJapaneseResult;
export declare const compileUtterance: typeof compileJapaneseUtterance;
