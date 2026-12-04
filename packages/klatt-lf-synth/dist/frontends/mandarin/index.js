/**
 * klatt-lf-synth — Modular Mandarin Phonetics Frontend Barrel
 */
export { VOWEL_FORMANTS, MANDARIN_VOWEL_FORMANTS, CONSONANT_SPECS_FEMALE, MANDARIN_CONSONANT_SPECS_FEMALE, } from './acousticTables.js';
export { MANDARIN_NEUTRAL_TONE_WORDS, convertArabicNumberToMandarin, registerHanziResolver, clearHanziResolver, getHanziResolver, parsePinyinSequence, formatMarkedPinyin, decomposeFinal, getVowelPhoneIpa, selectInitialCode, } from './parser.js';
export { applyToneSandhi, evalToneContour, } from './toneContour.js';
export { compileMandarinUtterance, compileUtterance, } from './compiler.js';
