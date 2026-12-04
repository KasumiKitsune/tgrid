/**
 * klatt-lf-synth — Zero-Dependency Physical Speech Synthesis & Ground-Truth Engine
 *
 * Aggregates the pure physical vocal-tract DSP kernel (`./dsp`) and the
 * Mandarin / Japanese / English phonetic trajectory & ground-truth compilers (`./frontends`).
 */

export * from './dsp.js';
export * from './frontends.js';
