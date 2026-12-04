/**
 * klatt-lf-synth — English Phonetics Frontend Entrypoint (`klatt-lf-synth/frontends/english`)
 *
 * Re-exports all core English frontend functions, acoustic tables, lexicon,
 * pluggable G2P hooks, and types without bundling host preset/quiz copy.
 */
export { ENGLISH_VOWEL_FORMANTS, VOWEL_FORMANTS, ENGLISH_CONSONANT_SPECS, CONSONANT_SPECS, ENGLISH_LEXICON, registerEnglishG2P, clearEnglishG2P, getEnglishG2P, parseEnglishSequence, compileEnglishUtterance, compileUtterance, } from './english/index.js';
