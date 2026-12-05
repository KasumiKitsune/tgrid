/**
 * klatt-lf-synth — Unified Zero-Dependency Mandarin Hanzi & Polyphone Lexicon
 *
 * Shared across `mandarin/parser.ts` (speech) and `singing/mandarinSinging.ts` (singing):
 *  - 3,793 Hanzi characters (exact GB2312 Level-1 3,755 standard characters + classical poetic vocabulary)
 *    packed by tone-numbered Pinyin and lazily unpacked on first access into frozen null-prototype maps.
 *  - Unified context-sensitive polyphone phrases strictly distinguishing `lexicalNeutralTone: true`,
 *    `lexicalNeutralTone: false` (citation tones), and singing lyric polyphones.
 */
export declare const MANDARIN_NEUTRAL_TONE_WORDS: Readonly<Record<string, readonly [string, string]>>;
export declare function getBuiltinHanziMap(lexicalNeutralTone?: boolean): Readonly<Record<string, string>>;
export declare function getBuiltinSingingHanziMap(): Readonly<Record<string, string>>;
export declare function getBuiltinSingingPolyphonePhrases(): Readonly<Record<string, readonly string[]>>;
export declare function getBuiltinSingingPhraseBuckets(): ReadonlyArray<readonly string[]>;
export declare function getBuiltinSpeechPhrases(lexicalNeutralTone?: boolean): Readonly<Record<string, readonly string[]>>;
export declare function getBuiltinSpeechPhraseKeys(lexicalNeutralTone?: boolean): readonly string[];
export declare const SINGING_HANZI_PINYIN: Readonly<Record<string, string>>;
export declare const SINGING_POLYPHONE_PHRASES: Readonly<Record<string, readonly string[]>>;
export declare function applyContextualPolyphoneRules(chars: readonly string[], pinyins: string[], locked: readonly boolean[]): void;
