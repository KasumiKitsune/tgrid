/**
 * klatt-lf-synth — Mandarin Hanzi-to-Pinyin & Polyphone Disambiguation Bridge
 *
 * Dual-mode synchronous & asynchronous peer-dependency bridge (`pinyin-pro` or
 * user-injected `registerPinyinEngine`) providing phrase-context polyphone
 * disambiguation, per-character candidate options, user polyphone overrides,
 * configurable lexical neutral-tone resolution, and Arabic number verbalization.
 */
type DefaultPinyinFn = typeof import('pinyin-pro').pinyin;
export interface PolyphoneCandidateOption {
    num: string;
    marked: string;
}
export type UtteranceItemKind = 'hanzi' | 'pause' | 'pinyin' | 'number';
export interface UtteranceResolvedItem {
    index: number;
    kind: UtteranceItemKind;
    char: string;
    pinyinNum: string;
    pinyinMarked: string;
    defaultNum: string;
    candidates: PolyphoneCandidateOption[];
    isPolyphone: boolean;
    overridden: boolean;
}
export interface UtteranceResolution {
    raw: string;
    hasHanzi: boolean;
    displayText: string;
    pinyin: string;
    markedPinyin: string;
    hanziCount: number;
    polyphoneCount: number;
    items: UtteranceResolvedItem[];
}
export type PolyphoneOverrideInput = Readonly<Record<string | number, string>> | ReadonlyMap<number | string, string>;
export interface ResolveUtteranceOptions {
    lexicalNeutralTone?: boolean;
}
export interface PinyinProAllEntry {
    origin: string;
    pinyin?: string;
    result?: string;
    isZh?: boolean;
    polyphonic?: string[];
    [key: string]: unknown;
}
export interface PinyinEngineOptions {
    multiple?: boolean;
    type?: 'string' | 'array' | 'all';
    toneType?: 'symbol' | 'num' | 'none';
    v?: boolean;
    toneSandhi?: boolean | {
        yi?: boolean;
        bu?: boolean;
        thirdTone?: boolean;
    };
}
export type CustomPinyinEngineFn = (word: string, options?: PinyinEngineOptions) => string | string[] | readonly PinyinProAllEntry[];
export type PinyinEngineFn = DefaultPinyinFn | CustomPinyinEngineFn;
/**
 * Inject a custom `pinyin-pro` (or compatible) engine function, or pass `null`
 * to restore the default `pinyin-pro` engine. Clears cached dictionary candidates.
 */
export declare function registerPinyinEngine(pinyinFn: PinyinEngineFn | null): void;
/**
 * Return the currently active Pinyin engine function.
 */
export declare function getPinyinEngine(): PinyinEngineFn;
/**
 * Asynchronously load and register a Pinyin engine (either via custom loader or dynamic `import('pinyin-pro')`)
 * and ensure the Hanzi resolver is installed on the Mandarin frontend.
 */
export declare function loadPinyinEngineAsync(loader?: () => Promise<PinyinEngineFn | {
    pinyin: PinyinEngineFn;
}>): Promise<PinyinEngineFn>;
/**
 * Check whether the given string contains at least one CJK Han ideograph.
 */
export declare function containsHanzi(input: string): boolean;
/**
 * Resolve raw Hanzi, Pinyin, or mixed text into normalized tone-number Pinyin,
 * diacritic Pinyin, and per-character polyphone metadata for Mandarin synthesis.
 */
export declare function resolveUtteranceInput(rawInput: string, polyphoneOverrides?: PolyphoneOverrideInput | null, options?: ResolveUtteranceOptions): UtteranceResolution;
/**
 * Asynchronous counterpart of `resolveUtteranceInput`, supporting lazy engine initialization
 * alongside identical polyphone override and lexical neutral-tone semantics.
 */
export declare function resolveUtteranceInputAsync(rawInput: string, polyphoneOverrides?: PolyphoneOverrideInput | null, options?: ResolveUtteranceOptions): Promise<UtteranceResolution>;
/**
 * Explicitly install or re-install `resolveUtteranceInput` as the active Hanzi resolver
 * for `compileMandarinUtterance` / `compileMultilingualUtterance`.
 */
export declare function installHanziResolver(): void;
export {};
