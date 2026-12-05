/**
 * klatt-lf-synth — Universal Tonal IPA Phonetics Frontend Barrel Module
 */
export { DEFAULT_IPA_MODIFIERS, xsampaToIpa, isUniversalIpaString, parseIpaSequence, } from './tokenizer.js';
export { chaoLevelToSemitones, buildIpaProsodyPlan, } from './prosody.js';
export { IPA_VOWEL_TABLE_FEMALE, IPA_CONSONANT_TABLE_FEMALE, resolveIpaVowelTarget, resolveIpaConsonantSpec, } from './acousticMap.js';
export { compileIpaFromTokens, compileIpaUtterance, compileIpaUtterance as compileUtterance, } from './compiler.js';
