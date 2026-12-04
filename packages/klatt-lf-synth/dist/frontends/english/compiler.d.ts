/**
 * klatt-lf-synth — English Utterance Acoustic Trajectory & Ground-Truth Compiler
 *
 * Compiles parsed English syllables & pauses into physical Klatt + Fant LF
 * vocal-tract synthesis plans and strictly monotonic, gapless millisecond-level
 * ground-truth annotations.
 */
import type { CompileEnglishResult, EnglishCompileOverrides, EnglishInputLike } from './types.js';
export declare function compileEnglishUtterance(input: EnglishInputLike, overrides?: EnglishCompileOverrides): CompileEnglishResult;
export declare const compileUtterance: typeof compileEnglishUtterance;
