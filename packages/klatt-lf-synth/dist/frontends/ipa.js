/**
 * klatt-lf-synth — Universal Tonal IPA Phonetics Frontend Entrypoint (`klatt-lf-synth/frontends/ipa`)
 *
 * Re-exports all core IPA frontend tokenizers, Chao 5-level & pitch-accent prosody planners,
 * 32-vowel / 4-way VOT acoustic maps, trajectory compilers, and types with 100% `.js`/`.d.ts` parity.
 */
export { DEFAULT_IPA_MODIFIERS, xsampaToIpa, isUniversalIpaString, parseIpaSequence, chaoLevelToSemitones, buildIpaProsodyPlan, IPA_VOWEL_TABLE_FEMALE, IPA_CONSONANT_TABLE_FEMALE, resolveIpaVowelTarget, resolveIpaConsonantSpec, compileIpaFromTokens, compileIpaUtterance, compileUtterance, } from './ipa/index.js';
