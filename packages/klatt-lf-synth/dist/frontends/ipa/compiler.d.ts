/**
 * klatt-lf-synth/frontends/ipa — Universal Tonal IPA Trajectory & Ground-Truth Compiler (v0.5.0)
 *
 * Implements a two-stage acoustic synthesis architecture:
 *  1. Segmental Duration & Sub-Syllabic Landmark Scheduler (`IpaScheduledItem[]`):
 *     Computes physiologically grounded durations across multi-consonant onset clusters,
 *     prenasalized stops, trills, taps, medials, nuclei (checked 52%, neutral 58%, primary
 *     stress 1.20x, phrase-final 1.18x, length diacritics, and non-linear [0.5x..2.5x] agile
 *     consonant scaling with 0.35x floor), relaxed offglides, and codas.
 *  2. Continuous Klatt-LF Trajectory & Monotonic Ground-Truth Synthesizer:
 *     Integrates `buildIpaProsodyPlan` (5–10 ms dense qTA pitch, Rd, spectral tilt, and creak
 *     sampling with `pitchSmoothSec = 0.0045`), pre-phonatory >= 25 ms silent F0/formant
 *     presetting across lead/pause spans, high-pitch vowel F1 >= 1.065 F0 anti-muffle tracking,
 *     4-way VOT release aerodynamics, ~26 Hz periodic trill tap envelopes, unreleased checked
 *     stop place convergence (`[-p̚, -t̚, -k̚]`), and pressed glottal coda cutoff (`[-ʔ]`).
 */
import type { CompileIpaResult, IpaCompileOverrides, IpaInputLike, ParsedIpaToken } from './types.js';
export declare function compileIpaFromTokens(tokens: readonly ParsedIpaToken[], overrides?: IpaCompileOverrides): CompileIpaResult;
export declare function compileIpaUtterance(input: IpaInputLike, overrides?: IpaCompileOverrides): CompileIpaResult;
