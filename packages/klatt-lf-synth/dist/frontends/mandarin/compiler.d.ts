/**
 * klatt-lf-synth — Mandarin Utterance Acoustic Trajectory & Monotonic Ground-Truth Compiler
 */
import type { CompileMandarinResult, MandarinCompileOverrides, MandarinInputLike } from './types.js';
export declare function compileMandarinUtterance(input: MandarinInputLike, overrides?: MandarinCompileOverrides): CompileMandarinResult;
export declare const compileUtterance: typeof compileMandarinUtterance;
