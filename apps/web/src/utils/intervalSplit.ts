let cachedGraphemeSegmenter: Intl.Segmenter | null | undefined;

function getGraphemeSegmenter(): Intl.Segmenter | null {
  if (cachedGraphemeSegmenter !== undefined) {
    return cachedGraphemeSegmenter;
  }
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      cachedGraphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      return cachedGraphemeSegmenter;
    } catch {
      cachedGraphemeSegmenter = null;
      return null;
    }
  }
  cachedGraphemeSegmenter = null;
  return null;
}

/**
 * IPA post-posed spacing modifiers (aspiration, palatalization, labialization,
 * rhotic hook U+02DE `˞`, length, ejective, nasal/lateral release, glottalization,
 * unreleased corner, brevity, etc.) that belong to the immediately preceding
 * base phonetic symbol rather than standing alone.
 */
const IPA_POST_MODIFIER_BASE_RE =
  /^[ʰʱʲʳʴʵʶʷʸˠˡˢˣˤːˑʼⁿᵐᵑᶿᶹˀˁᶣᶢᶭᶠᵈᵗᶮᶯ˞̚˘]+$/;

/** Chao five-level tone letters (left-attaching to preceding phone/syllable). */
const CHAO_TONE_UNIT_RE = /^[˥˦˧˨˩]+$/;

/** Pre-posed IPA primary & secondary stress marks (right-attaching to following phone). */
const IPA_PRE_STRESS_RE = /^[ˈˌ]+$/;

/** Pre-nasalized superscripts that right-attach when immediately preceding a stop. */
const PRE_NASAL_SUPER_SET = new Set(['ᵐ', 'ⁿ', 'ᵑ', 'ᶮ', 'ᶯ']);

/** Oral stops that can host pre-nasalization or initial pre-aspiration. */
const STOP_BASE_SET = new Set([
  'p', 't', 'ʈ', 'c', 'k', 'q', 'ʡ', 'ʔ',
  'b', 'd', 'ɖ', 'ɟ', 'g', 'ɡ', 'ɢ', 'ɓ', 'ɗ', 'ᶑ', 'ʄ', 'ɠ', 'ʛ'
]);

/** Common IPA vowels for contextual pre-nasalization detection. */
const VOWEL_BASE_SET = new Set([
  'a', 'e', 'i', 'o', 'u', 'y',
  'ɪ', 'ʏ', 'ʊ', 'ø', 'ɘ', 'ɵ', 'ɤ', 'ə', 'ɛ', 'œ', 'ɜ', 'ɞ',
  'ʌ', 'ɔ', 'æ', 'ɐ', 'ɶ', 'ɑ', 'ɒ', 'ɨ', 'ʉ', 'ɯ',
  'ɚ', 'ɝ', 'ɿ', 'ʅ', 'ʮ', 'ʯ'
]);

/**
 * Common tie-bar-less affricates kept intact as a single phonetic segment
 * unless the fricative carries a syllabic diacritic (U+0329 / U+030D).
 */
const IMPLICIT_AFFRICATES = new Set([
  'ts', 'dz', 'tʂ', 'dʐ', 'ʈʂ', 'ɖʐ', 'tɕ', 'dʑ', 'tʃ', 'dʒ',
  'pf', 'bv', 'tɬ', 'dɮ', 'cç', 'ɟʝ'
]);

const SYLLABIC_DIACRITIC_RE = /[\u0329\u030D]/;

/** Matches a unit composed solely of Unicode punctuation characters. */
const PUNCTUATION_UNIT_RE = /^\p{P}+$/u;

/** Strips leading and trailing Unicode punctuation while keeping interior punctuation (e.g. don't). */
const EDGE_PUNCTUATION_RE = /^\p{P}+|\p{P}+$/gu;

export type PunctuationMode = 'ignore' | 'attach-prev' | 'keep';

export type SplitDelimiterPreset =
  | 'whitespace'
  | 'comma'
  | 'enum-comma'
  | 'slash'
  | 'pipe'
  | 'semicolon'
  | 'hyphen'
  | 'custom';

export interface CharSplitOptions {
  punctuation?: PunctuationMode;
}

export interface DelimiterSplitOptions {
  preset?: SplitDelimiterPreset;
  customDelimiter?: string;
  stripEdgePunctuation?: boolean;
}

export interface ResolvedSplitSource {
  text: string;
  usedDecodedPraat: boolean;
}

function stripCombiningToBase(unit: string): string {
  return unit.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

function isPostModifierUnit(unit: string): boolean {
  if (!unit) return false;
  if (IPA_POST_MODIFIER_BASE_RE.test(unit)) return true;
  const base = unit.normalize('NFD').replace(/\p{M}+/gu, '');
  return base.length > 0 && IPA_POST_MODIFIER_BASE_RE.test(base);
}

function isChaoToneUnit(unit: string): boolean {
  if (!unit) return false;
  if (CHAO_TONE_UNIT_RE.test(unit)) return true;
  const base = unit.normalize('NFD').replace(/\p{M}+/gu, '');
  return base.length > 0 && CHAO_TONE_UNIT_RE.test(base);
}

/**
 * Resolve the effective text used for splitting.
 * When Praat trigraph codes have a translated IPA form, split on the translated IPA.
 */
export function resolveSplitSourceText(
  rawText: string,
  decodedPraatText?: string | null
): ResolvedSplitSource {
  if (typeof decodedPraatText === 'string' && decodedPraatText !== rawText) {
    return { text: decodedPraatText, usedDecodedPraat: true };
  }
  return { text: rawText, usedDecodedPraat: false };
}

export function isPunctuationUnit(unit: string): boolean {
  return unit.length > 0 && PUNCTUATION_UNIT_RE.test(unit);
}

/**
 * Split text into character / phonetic units:
 * - Preserves surrogate pairs & combining diacritics via Intl.Segmenter.
 * - Keeps explicit IPA tie-bar affricates/co-articulations (U+0361 / U+035C) joined.
 * - Keeps common implicit IPA affricates (ts, dz, tʂ, dʐ, tɕ, dʑ, tʃ, dʒ, ...) intact
 *   unless the fricative bears a syllabic diacritic (e.g. dz̩ -> ['d', 'z̩']).
 * - Right-attaches pre-posed stress marks ('ˈ', 'ˌ') & pre-nasal superscripts to the following phone.
 * - Left-attaches IPA post-posed modifiers (including rhotic hook '˞' & nasalized modifiers 'ɑ˞̃', 'aː̃')
 *   and continuous Chao tone letters ([˥˦˧˨˩]+) to the preceding base symbol.
 * - Ignores whitespace.
 * - Handles punctuation via `options.punctuation` (defaults to 'ignore').
 */
export function splitTextIntoChars(
  text: string,
  options?: CharSplitOptions
): string[] {
  if (!text) return [];
  const punctuationMode: PunctuationMode = options?.punctuation ?? 'ignore';
  const segmenter = getGraphemeSegmenter();
  const rawGraphemes = segmenter
    ? Array.from(segmenter.segment(text), (item) => item.segment)
    : Array.from(text);

  // Step 1: Join explicit IPA tie-bars (U+0361 / U+035C) with the immediately following non-whitespace grapheme.
  // Note: Intl.Segmenter groups a trailing tie-bar with the preceding grapheme (g.endsWith('\u0361'));
  // fallback Array.from leaves '\u0361' as its own element, so handle both shapes cleanly.
  const tieJoined: string[] = [];
  for (let i = 0; i < rawGraphemes.length; i++) {
    let g = rawGraphemes[i];
    if ((g === '\u0361' || g === '\u035C') && tieJoined.length > 0) {
      tieJoined[tieJoined.length - 1] += g;
      if (i + 1 < rawGraphemes.length && !/^\s+$/.test(rawGraphemes[i + 1])) {
        tieJoined[tieJoined.length - 1] += rawGraphemes[++i];
      }
      continue;
    }
    while (
      (g.endsWith('\u0361') || g.endsWith('\u035C')) &&
      i + 1 < rawGraphemes.length &&
      !/^\s+$/.test(rawGraphemes[i + 1])
    ) {
      g += rawGraphemes[++i];
    }
    tieJoined.push(g);
  }

  // Step 2: Strip whitespace, right-attach pre-posed stress/pre-nasal marks,
  // merge non-syllabic implicit affricates, and left-attach IPA post-modifiers & Chao tones.
  const units: string[] = [];
  const unitBases: string[] = [];
  let afterWhitespace = true;
  let pendingPrefix = '';

  const flushDanglingPrefix = () => {
    if (!pendingPrefix) return;
    if (!afterWhitespace && units.length > 0 && !isPunctuationUnit(units[units.length - 1])) {
      units[units.length - 1] += pendingPrefix;
    } else {
      units.push(pendingPrefix);
      unitBases.push('');
    }
    pendingPrefix = '';
  };

  for (let i = 0; i < tieJoined.length; i++) {
    const unit = tieJoined[i];
    if (!unit || /^\s+$/.test(unit)) {
      flushDanglingPrefix();
      afterWhitespace = true;
      continue;
    }

    if (isPunctuationUnit(unit)) {
      // Allow ':' after a vowel to attach as IPA length mark when in phonetic context?
      // Keep standard punctuation behavior for '.', ',', '/', etc. so punctuation modes stay exact.
      flushDanglingPrefix();
      units.push(unit);
      unitBases.push('');
      afterWhitespace = false;
      continue;
    }

    // Pre-posed primary/secondary stress marks ('ˈ', 'ˌ') right-attach to following phonetic unit
    if (IPA_PRE_STRESS_RE.test(unit)) {
      pendingPrefix += unit;
      afterWhitespace = false;
      continue;
    }

    const next = i + 1 < tieJoined.length ? tieJoined[i + 1] : '';
    const nextIsNonWs = Boolean(next && !/^\s+$/.test(next) && !isPunctuationUnit(next));
    const nextBase = nextIsNonWs ? stripCombiningToBase(next) : '';

    // Pre-nasal superscripts (ᵐb, ⁿd, ᵑɡ) or word/token-initial pre-aspiration (ʰp) before a stop
    if (
      PRE_NASAL_SUPER_SET.has(unit) &&
      nextIsNonWs &&
      STOP_BASE_SET.has(nextBase) &&
      (afterWhitespace ||
        units.length === 0 ||
        pendingPrefix.length > 0 ||
        VOWEL_BASE_SET.has(unitBases[unitBases.length - 1] ?? ''))
    ) {
      pendingPrefix += unit;
      afterWhitespace = false;
      continue;
    }
    if (
      unit === 'ʰ' &&
      (afterWhitespace || units.length === 0 || pendingPrefix.length > 0) &&
      nextIsNonWs &&
      STOP_BASE_SET.has(nextBase)
    ) {
      pendingPrefix += unit;
      afterWhitespace = false;
      continue;
    }

    // Left-attach IPA post-posed modifiers (including rhotic hook '˞', '˞̃', 'ː̃') and Chao tone letters ([˥˦˧˨˩]+)
    if (
      !afterWhitespace &&
      pendingPrefix.length === 0 &&
      units.length > 0 &&
      !isPunctuationUnit(units[units.length - 1]) &&
      (isPostModifierUnit(unit) || isChaoToneUnit(unit))
    ) {
      units[units.length - 1] += unit;
      afterWhitespace = false;
      continue;
    }

    // Implicit affricate (ts, dz, tʂ, dʐ, tɕ, dʑ, tʃ, dʒ, ...) when adjacent without whitespace
    // and when neither half carries a syllabic diacritic (so dz̩ -> ['d', 'z̩'] stays separate).
    const curBase = stripCombiningToBase(unit);
    if (
      nextIsNonWs &&
      !unit.includes('\u0361') &&
      !unit.includes('\u035C') &&
      !next.includes('\u0361') &&
      !next.includes('\u035C') &&
      !SYLLABIC_DIACRITIC_RE.test(unit) &&
      !SYLLABIC_DIACRITIC_RE.test(next) &&
      IMPLICIT_AFFRICATES.has(curBase + nextBase)
    ) {
      units.push(pendingPrefix + unit + next);
      unitBases.push(curBase + nextBase);
      pendingPrefix = '';
      afterWhitespace = false;
      i++; // consumed next
      continue;
    }

    units.push(pendingPrefix + unit);
    unitBases.push(curBase);
    pendingPrefix = '';
    afterWhitespace = false;
  }

  flushDanglingPrefix();

  if (punctuationMode === 'keep') {
    return units;
  }

  if (punctuationMode === 'ignore') {
    return units.filter((u) => !isPunctuationUnit(u));
  }

  // punctuationMode === 'attach-prev'
  const out: string[] = [];
  let pendingLeadingPunct = '';
  for (const unit of units) {
    if (isPunctuationUnit(unit)) {
      if (out.length > 0) {
        out[out.length - 1] += unit;
      } else {
        pendingLeadingPunct += unit;
      }
    } else {
      out.push(pendingLeadingPunct ? pendingLeadingPunct + unit : unit);
      pendingLeadingPunct = '';
    }
  }
  if (pendingLeadingPunct && out.length > 0) {
    out[out.length - 1] += pendingLeadingPunct;
  }
  return out;
}

/**
 * Split text into tokens using a preset delimiter or custom literal delimiter.
 * Trims surrounding whitespace on every token, drops empty tokens, and optionally
 * strips leading/trailing punctuation while preserving interior punctuation (e.g. don't).
 */
export function splitTextByDelimiter(
  text: string,
  options?: DelimiterSplitOptions
): string[] {
  if (!text) return [];
  const preset: SplitDelimiterPreset = options?.preset ?? 'whitespace';
  const stripEdgePunctuation = Boolean(options?.stripEdgePunctuation);

  let rawParts: string[];
  switch (preset) {
    case 'whitespace':
      rawParts = text.split(/\s+/);
      break;
    case 'comma':
      rawParts = text.split(/[,，]+/);
      break;
    case 'enum-comma':
      rawParts = text.split(/[、]+/);
      break;
    case 'slash':
      rawParts = text.split(/[/／]+/);
      break;
    case 'pipe':
      rawParts = text.split(/[|｜]+/);
      break;
    case 'semicolon':
      rawParts = text.split(/[;；]+/);
      break;
    case 'hyphen':
      rawParts = text.split(/[-—–]+/);
      break;
    case 'custom': {
      const delim = options?.customDelimiter ?? '';
      if (delim.length === 0) return [];
      rawParts = text.split(delim);
      break;
    }
  }

  const out: string[] = [];
  for (const part of rawParts) {
    let token = part.trim();
    if (!token) continue;
    if (stripEdgePunctuation) {
      token = token.replace(EDGE_PUNCTUATION_RE, '').trim();
      if (!token) continue;
    }
    out.push(token);
  }
  return out;
}

export function roundSplitTimeClean(t: number): number {
  return Number(t.toFixed(6));
}

export function computeEqualSplitCuts(
  xmin: number,
  xmax: number,
  count: number
): number[] | null {
  if (
    !Number.isFinite(xmin) ||
    !Number.isFinite(xmax) ||
    xmax <= xmin ||
    !Number.isInteger(count) ||
    count < 2
  ) {
    return null;
  }

  const step = (xmax - xmin) / count;
  if (step <= 1e-7) return null;

  const useRound = step >= 1e-4;
  const cuts: number[] = [xmin];
  for (let k = 1; k < count; k++) {
    const rawT = xmin + step * k;
    const t = useRound ? roundSplitTimeClean(rawT) : rawT;
    if (t <= cuts[cuts.length - 1] || t >= xmax) {
      return null;
    }
    cuts.push(t);
  }
  cuts.push(xmax);
  return cuts;
}

export interface EqualSplitSegment {
  xmin: number;
  xmax: number;
  text: string;
}

export function buildEqualIntervals(
  xmin: number,
  xmax: number,
  texts: readonly string[]
): EqualSplitSegment[] | null {
  const count = texts.length;
  const cuts = computeEqualSplitCuts(xmin, xmax, count);
  if (!cuts) return null;
  return Array.from({ length: count }, (_, k) => ({
    xmin: cuts[k],
    xmax: cuts[k + 1],
    text: texts[k]
  }));
}

export type CharSplitResult =
  | { ok: true; chars: string[]; segments: EqualSplitSegment[] }
  | { ok: false; reason: 'insufficient-chars' | 'too-short'; chars: string[] };

export function buildCharSplitIntervals(
  xmin: number,
  xmax: number,
  text: string,
  options?: CharSplitOptions
): CharSplitResult {
  const chars = splitTextIntoChars(text, options);
  if (chars.length < 2) {
    return { ok: false, reason: 'insufficient-chars', chars };
  }
  const segments = buildEqualIntervals(xmin, xmax, chars);
  if (!segments) {
    return { ok: false, reason: 'too-short', chars };
  }
  return { ok: true, chars, segments };
}

export type DelimiterSplitResult =
  | { ok: true; tokens: string[]; segments: EqualSplitSegment[] }
  | { ok: false; reason: 'insufficient-tokens' | 'too-short'; tokens: string[] };

export function buildDelimiterSplitIntervals(
  xmin: number,
  xmax: number,
  text: string,
  options?: DelimiterSplitOptions
): DelimiterSplitResult {
  const tokens = splitTextByDelimiter(text, options);
  if (tokens.length < 2) {
    return { ok: false, reason: 'insufficient-tokens', tokens };
  }
  const segments = buildEqualIntervals(xmin, xmax, tokens);
  if (!segments) {
    return { ok: false, reason: 'too-short', tokens };
  }
  return { ok: true, tokens, segments };
}
