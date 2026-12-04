import {
  buildIpaOptionsFromConfig,
  countPinyinToneDiacritics,
  formatIpaTone,
  formatPinyinSyllable,
  parsePinyinSyllable,
  pinyinSyllableToIpa
} from './ipaRules.js';
import {
  applyMandarinSandhi,
  type SandhiSyllableInput,
  type SandhiSyllableOutput
} from './sandhi.js';
import {
  createDefaultMandarinConfig,
  DEFAULT_MANDARIN_CONFIG,
  getPresetIpaGranular,
  type AcousticSegmentClass,
  type ApicalVowelStyle,
  type ConvertedSyllableUnit,
  type ConvertPinyinResult,
  type ConvertTextOptions,
  type ConvertTextResult,
  type DigitMode,
  type ErhuaMode,
  type IpaConversionOptions,
  type IpaGranularConfig,
  type IpaPreset,
  type IpaToneStyle,
  type LatinInIpaMode,
  type MandarinConvertOptions,
  type MandarinIpaConfig,
  type MandarinIpaConfigOverrides,
  type MandarinTone,
  type NeutralToneConfig,
  type NeutralToneMark,
  type ParsedPinyinSyllable,
  type PinyinFormat,
  type PolyphoneCandidate,
  type PolyphoneOverrideMap,
  type PunctuationMode,
  type RetroflexStyle,
  type RInitialStyle,
  type SandhiConfig,
  type SyllableUnitKind,
  type ZeroInitialMode
} from './types.js';

export {
  applyMandarinSandhi,
  buildIpaOptionsFromConfig,
  createDefaultMandarinConfig,
  DEFAULT_MANDARIN_CONFIG,
  formatIpaTone,
  formatPinyinSyllable,
  getPresetIpaGranular,
  parsePinyinSyllable,
  pinyinSyllableToIpa
};

export type {
  AcousticSegmentClass,
  ApicalVowelStyle,
  ConvertedSyllableUnit,
  ConvertPinyinResult,
  ConvertTextOptions,
  ConvertTextResult,
  DigitMode,
  ErhuaMode,
  IpaConversionOptions,
  IpaGranularConfig,
  IpaPreset,
  IpaToneStyle,
  LatinInIpaMode,
  MandarinConvertOptions,
  MandarinIpaConfig,
  MandarinIpaConfigOverrides,
  MandarinTone,
  NeutralToneConfig,
  NeutralToneMark,
  ParsedPinyinSyllable,
  PinyinFormat,
  PolyphoneCandidate,
  PolyphoneOverrideMap,
  PunctuationMode,
  RetroflexStyle,
  RInitialStyle,
  SandhiConfig,
  SandhiSyllableInput,
  SandhiSyllableOutput,
  SyllableUnitKind,
  ZeroInitialMode
};

// ---------------------------------------------------------------------------
// Shared Silence & Punctuation Utilities (Zero External Dependencies)
// ---------------------------------------------------------------------------

const WHOLE_SILENCE_TAG_RE =
  /^(?:sil|sp|pau|nsn|unk|<sil>|<sp>|<pau>|<unk>|<nsn>|\[sil\]|\[sp\]|\[pau\]|\[sigh\]|\[breath\]|\[noise\]|\[cough\]|\[laugh\]|\[pause\]|#|_|\.{2,})$/i;

const INLINE_SILENCE_TAG_RE =
  /^(?:<(?:sil|sp|pau|unk|nsn)>|\[(?:sil|sp|pau|sigh|breath|noise|cough|laugh|pause)\])/i;

const PUNCT_RE = /^\p{P}$/u;

const PINYIN_TOKEN_CHAR_RE =
  /[A-Za-züÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜêếềńňǹḿ0-9:'\u0304\u030c˥˦˧˨˩-]/u;

export function isWholeSilenceTag(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length === 0 || WHOLE_SILENCE_TAG_RE.test(trimmed);
}

export function applyPunctuationModeToUnits(
  units: readonly ConvertedSyllableUnit[],
  mode: PunctuationMode
): ConvertedSyllableUnit[] {
  if (mode === 'keep') {
    return units.map((u) => ({ ...u }));
  }
  if (mode === 'ignore') {
    return units.filter((u) => u.kind !== 'punctuation').map((u) => ({ ...u }));
  }

  // 'attach-prev'
  const out: ConvertedSyllableUnit[] = [];
  let pendingLeading = '';
  for (const unit of units) {
    if (unit.kind === 'punctuation') {
      if (out.length > 0) {
        const last = out[out.length - 1];
        last.sourceText += unit.sourceText;
        if (last.pinyin) last.pinyin += unit.pinyin;
        if (last.ipa) last.ipa += unit.ipa;
      } else {
        pendingLeading += unit.sourceText;
      }
    } else {
      const cloned: ConvertedSyllableUnit = { ...unit };
      if (pendingLeading) {
        cloned.sourceText = pendingLeading + cloned.sourceText;
        if (cloned.pinyin) cloned.pinyin = pendingLeading + cloned.pinyin;
        if (cloned.ipa) cloned.ipa = pendingLeading + cloned.ipa;
        pendingLeading = '';
      }
      out.push(cloned);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Explicit Chao Tone Parsing Helpers
// ---------------------------------------------------------------------------

export interface ExplicitToneParse {
  tone: MandarinTone;
  isHalfThird: boolean;
}

export function parseExplicitChaoTone(str: string): ExplicitToneParse | null {
  switch (str) {
    case '˥˥':
    case '˥':
      return { tone: 1, isHalfThird: false };
    case '˧˥':
    case '˨˥':
      return { tone: 2, isHalfThird: false };
    case '˨˩˦':
    case '˨˩˧':
      return { tone: 3, isHalfThird: false };
    case '˨˩':
    case '˩˩':
      return { tone: 3, isHalfThird: true };
    case '˥˩':
    case '˥˨':
    case '˦˩':
      return { tone: 4, isHalfThird: false };
    default:
      return null;
  }
}

export function parseExplicitMultiDigitChao(str: string): ExplicitToneParse | null {
  switch (str) {
    case '55':
      return { tone: 1, isHalfThird: false };
    case '35':
      return { tone: 2, isHalfThird: false };
    case '214':
      return { tone: 3, isHalfThird: false };
    case '21':
      return { tone: 3, isHalfThird: true };
    case '51':
      return { tone: 4, isHalfThird: false };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Pure Pinyin Word / Sequence Parser & Converter (Zero Dependencies)
// ---------------------------------------------------------------------------

interface ParsedPieceSyllable {
  raw: string;
  bare: string;
  initial: string;
  final: string;
  tone: MandarinTone;
  isErhua: boolean;
  lockedTone: boolean;
  explicitHalfThird: boolean;
}

const AOE_ZERO_FINALS = new Set([
  'a', 'o', 'e', 'ê', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'er'
]);

function tryParseSinglePinyinPiece(raw: string): ParsedPieceSyllable | null {
  const s = raw.trim();
  if (!s || countPinyinToneDiacritics(s) > 1) return null;

  // 1. Explicit Chao tone letters (e.g. ma˥˥, wo˨˩)
  const chaoMatch = /^(.+?)([˥˦˧˨˩]+)$/u.exec(s);
  if (chaoMatch) {
    const chao = parseExplicitChaoTone(chaoMatch[2]);
    const base = parsePinyinSyllable(chaoMatch[1]);
    if (chao && base.isValid && !/[0-9]/.test(chaoMatch[1])) {
      return {
        raw: s,
        bare: base.bare,
        initial: base.initial,
        final: base.final,
        tone: chao.tone,
        isErhua: base.isErhua,
        lockedTone: true,
        explicitHalfThird: chao.isHalfThird
      };
    }
    return null;
  }

  // 2. Explicit 5-level multi-digit Chao numbers (55, 35, 214, 21, 51)
  const multiNumMatch = /^([A-Za-züÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜêếềńňǹḿ:'\u0304\u030c]+?)(214|55|35|21|51)$/u.exec(s);
  if (multiNumMatch) {
    const chao = parseExplicitMultiDigitChao(multiNumMatch[2]);
    const base = parsePinyinSyllable(multiNumMatch[1]);
    if (chao && base.isValid && !/[0-9]/.test(multiNumMatch[1])) {
      return {
        raw: s,
        bare: base.bare,
        initial: base.initial,
        final: base.final,
        tone: chao.tone,
        isErhua: base.isErhua,
        lockedTone: true,
        explicitHalfThird: chao.isHalfThird
      };
    }
  }

  // 3. Reject digits appearing in the middle of a syllable (except trailing [0-5], [0-5]r, [0-5]'r)
  const withoutValidTrailingDigit = s.replace(/[0-5](?:'?r)?$/i, '');
  if (/[0-9]/.test(withoutValidTrailingDigit)) {
    return null;
  }

  const parsed = parsePinyinSyllable(s);
  if (!parsed.isValid) return null;

  return {
    raw: s,
    bare: parsed.bare,
    initial: parsed.initial,
    final: parsed.final,
    tone: parsed.tone,
    isErhua: parsed.isErhua,
    lockedTone: false,
    explicitHalfThird: false
  };
}

function segmentPinyinPiece(piece: string): ParsedPieceSyllable[] | null {
  const single = tryParseSinglePinyinPiece(piece);
  if (single) return [single];

  // Dynamic programming over code-unit indices to split connected multi-syllable Pinyin words
  // such as "nǐhǎo", "ni3hao3", "lǎohǔ", "zhǎnlǎnguǎn", "zhuōzi".
  const n = piece.length;
  if (n < 2) return null;

  interface DpState {
    cost: number;
    syllables: ParsedPieceSyllable[];
  }

  const dp: Array<DpState | null> = new Array(n + 1).fill(null);
  dp[0] = { cost: 0, syllables: [] };

  for (let p = 0; p < n; p++) {
    const cur = dp[p];
    if (!cur) continue;
    const maxEnd = Math.min(n, p + 10);
    for (let q = maxEnd; q > p; q--) {
      const slice = piece.slice(p, q);
      if (slice.startsWith("'") || slice.endsWith("'")) continue;
      const syl = tryParseSinglePinyinPiece(slice);
      if (!syl) continue;

      // Base cost = 10 per syllable (strongly favors minimal syllable count / maximal onset+rime),
      // +2 if a mid-word syllable uses erhua before the end of the connected word,
      // +3 if a non-initial syllable starts with zero-initial a/o/e without an apostrophe.
      let stepCost = 10;
      if (syl.isErhua && q < n) stepCost += 2;
      if (p > 0 && syl.initial === '' && AOE_ZERO_FINALS.has(syl.final)) stepCost += 3;
      if (['m', 'n', 'ng', 'hm', 'hng'].includes(syl.bare)) stepCost += 6;

      const nextCost = cur.cost + stepCost;
      const existing = dp[q];
      if (!existing || nextCost < existing.cost) {
        dp[q] = {
          cost: nextCost,
          syllables: [...cur.syllables, syl]
        };
      }
    }
  }

  return dp[n]?.syllables ?? null;
}

function parsePinyinWordToken(word: string): ParsedPieceSyllable[] | null {
  const trimmed = word.replace(/^['-]+|['-]+$/g, '');
  if (!trimmed) return null;

  // Check if the entire word is already a single valid syllable (e.g. "é'r", "e2'r", "huār")
  const direct = tryParseSinglePinyinPiece(trimmed);
  if (direct) return [direct];

  // Split on syllable-separating apostrophes or hyphens while keeping erhua "'r" intact
  const parts = trimmed.split(/(?:'(?!r[0-5]?(?:$|'))|-)+/i).filter(Boolean);
  if (parts.length === 0) return null;

  const collected: ParsedPieceSyllable[] = [];
  for (const part of parts) {
    const segs = segmentPinyinPiece(part);
    if (!segs) return null;
    collected.push(...segs);
  }
  return collected.length > 0 ? collected : null;
}

interface PinyinSeqToken {
  kind: ConvertedSyllableUnit['kind'] | 'break';
  sourceText: string;
  sourceCharStart: number;
  sourceCharEnd: number;
  bare: string;
  tone: MandarinTone;
  isErhua: boolean;
  lockedTone: boolean;
  explicitHalfThird: boolean;
  wordId?: number;
  posInWord?: number;
  wordLength?: number;
}

/**
 * Zero-dependency multi-syllable Pinyin phrase/sentence converter.
 * Parses space-, apostrophe-, or connected multi-syllable Pinyin strings,
 * runs prosodic tone sandhi (`applyMandarinSandhi`), and formats both Pinyin and IPA.
 */
export function convertPinyinSequence(
  pinyinText: string,
  overrides?: MandarinIpaConfigOverrides
): ConvertPinyinResult {
  const config = createDefaultMandarinConfig(overrides);
  const trimmed = pinyinText.trim();
  if (!trimmed) {
    return {
      sourceText: pinyinText,
      pinyinText: '',
      ipaText: '',
      syllables: []
    };
  }

  if (WHOLE_SILENCE_TAG_RE.test(trimmed)) {
    return {
      sourceText: pinyinText,
      pinyinText: trimmed,
      ipaText: trimmed,
      syllables: [
        {
          kind: 'silence',
          sourceText: trimmed,
          pinyin: trimmed,
          ipa: trimmed,
          durationWeight: 1.0,
          acousticClass: 'other'
        }
      ]
    };
  }

  const chars = Array.from(pinyinText);
  const intermediate: PinyinSeqToken[] = [];
  let nextWordId = 1;
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];

    // Whitespace: single space separates Pinyin words; newline/tab/multi-space emits prosodic domain break
    if (/^\s+$/.test(ch)) {
      const wsStart = i;
      while (i < chars.length && /^\s+$/.test(chars[i])) i++;
      const ws = chars.slice(wsStart, i).join('');
      if (ws.includes('\n') || ws.includes('\r') || ws.includes('\t') || ws.length >= 2) {
        intermediate.push({
          kind: 'break',
          sourceText: ws,
          sourceCharStart: wsStart,
          sourceCharEnd: i,
          bare: '',
          tone: 0,
          isErhua: false,
          lockedTone: true,
          explicitHalfThird: false
        });
      }
      continue;
    }

    // Inline silence tags (<sil>, <pau>, [sigh], etc.)
    if (ch === '<' || ch === '[') {
      const rest = chars.slice(i).join('');
      const tagMatch = rest.match(INLINE_SILENCE_TAG_RE);
      if (tagMatch) {
        const tagLen = Array.from(tagMatch[0]).length;
        intermediate.push({
          kind: 'silence',
          sourceText: tagMatch[0],
          sourceCharStart: i,
          sourceCharEnd: i + tagLen,
          bare: '',
          tone: 0,
          isErhua: false,
          lockedTone: true,
          explicitHalfThird: false
        });
        i += tagLen;
        continue;
      }
    }

    // Pure numeric token
    if (/[0-9]/.test(ch)) {
      const start = i;
      let j = i;
      while (
        j < chars.length &&
        (/[0-9]/.test(chars[j]) ||
          (chars[j] === '.' && j + 1 < chars.length && /[0-9]/.test(chars[j + 1])))
      ) {
        j++;
      }
      const numStr = chars.slice(start, j).join('');
      intermediate.push({
        kind: 'digit',
        sourceText: numStr,
        sourceCharStart: start,
        sourceCharEnd: j,
        bare: '',
        tone: 0,
        isErhua: false,
        lockedTone: true,
        explicitHalfThird: false
      });
      i = j;
      continue;
    }

    // Pinyin word or Latin token
    if (PINYIN_TOKEN_CHAR_RE.test(ch) && ch !== "'" && ch !== ':' && ch !== '-') {
      const start = i;
      let j = i;
      while (j < chars.length && PINYIN_TOKEN_CHAR_RE.test(chars[j])) {
        j++;
      }
      while (j > start + 1 && /[':-]/.test(chars[j - 1])) {
        j--;
      }
      const rawWord = chars.slice(start, j).join('');
      const parsedSyllables = parsePinyinWordToken(rawWord);

      if (parsedSyllables && parsedSyllables.length > 0) {
        const wid = nextWordId++;
        const wLen = parsedSyllables.length;
        for (let p = 0; p < wLen; p++) {
          const ps = parsedSyllables[p];
          intermediate.push({
            kind: 'hanzi',
            sourceText: ps.raw,
            sourceCharStart: start,
            sourceCharEnd: j,
            bare: ps.bare,
            tone: ps.tone,
            isErhua: ps.isErhua,
            lockedTone: ps.lockedTone,
            explicitHalfThird: ps.explicitHalfThird,
            wordId: wid,
            posInWord: p,
            wordLength: wLen
          });
        }
      } else {
        intermediate.push({
          kind: 'latin',
          sourceText: rawWord,
          sourceCharStart: start,
          sourceCharEnd: j,
          bare: '',
          tone: 0,
          isErhua: false,
          lockedTone: true,
          explicitHalfThird: false
        });
      }
      i = j;
      continue;
    }

    // Punctuation
    if (PUNCT_RE.test(ch)) {
      intermediate.push({
        kind: 'punctuation',
        sourceText: ch,
        sourceCharStart: i,
        sourceCharEnd: i + 1,
        bare: '',
        tone: 0,
        isErhua: false,
        lockedTone: true,
        explicitHalfThird: false
      });
      i++;
      continue;
    }

    // Other character
    intermediate.push({
      kind: 'other',
      sourceText: ch,
      sourceCharStart: i,
      sourceCharEnd: i + 1,
      bare: '',
      tone: 0,
      isErhua: false,
      lockedTone: true,
      explicitHalfThird: false
    });
    i++;
  }

  const sandhiInputs: SandhiSyllableInput[] = intermediate.map((tok) => ({
    char: '',
    bare: tok.bare,
    tone: tok.tone,
    isHanzi: false,
    isDomainBreak: tok.kind !== 'hanzi',
    wordId: tok.wordId,
    posInWord: tok.posInWord,
    wordLength: tok.wordLength,
    lockedTone: tok.lockedTone,
    explicitHalfThird: tok.explicitHalfThird
  }));
  const sandhiOutputs = applyMandarinSandhi(sandhiInputs, config.sandhi);

  const baseIpaOptions = buildIpaOptionsFromConfig(config);
  const rawUnits: ConvertedSyllableUnit[] = [];
  let prevTone: MandarinTone | undefined;

  for (let idx = 0; idx < intermediate.length; idx++) {
    const tok = intermediate[idx];
    const so = sandhiOutputs[idx];

    if (tok.kind === 'break') {
      prevTone = undefined;
      continue;
    }

    if (tok.kind === 'hanzi') {
      const pinyinOut = formatPinyinSyllable(
        { bare: tok.bare, tone: so.tone, isErhua: tok.isErhua },
        config.pinyinFormat,
        config.neutralTone.mark
      );
      const baseParsed = parsePinyinSyllable(tok.bare);
      const parsedFull: ParsedPinyinSyllable = {
        ...baseParsed,
        raw:
          tok.bare +
          (tok.isErhua ? (tok.bare === 'e' ? "'r" : 'r') : '') +
          String(so.tone),
        tone: so.tone,
        isErhua: tok.isErhua
      };
      const ipaOut = parsedFull.isValid
        ? pinyinSyllableToIpa(parsedFull, {
            ...baseIpaOptions,
            isHalfThird: so.isHalfThird,
            prevTone
          })
        : tok.sourceText;

      prevTone = so.tone;

      rawUnits.push({
        kind: 'hanzi',
        sourceText: tok.sourceText,
        pinyin: pinyinOut,
        ipa: ipaOut,
        tone: so.tone,
        isHalfThird: so.isHalfThird,
        isErhua: tok.isErhua,
        durationWeight: so.tone === 0 ? 0.72 : tok.isErhua ? 1.15 : 1.0,
        acousticClass: 'syllable',
        sourceCharStart: tok.sourceCharStart,
        sourceCharEnd: tok.sourceCharEnd
      });
    } else if (tok.kind === 'latin') {
      prevTone = undefined;
      rawUnits.push({
        kind: 'latin',
        sourceText: tok.sourceText,
        pinyin: tok.sourceText,
        ipa: config.latinInIpa === 'keep' ? tok.sourceText : '',
        durationWeight: Math.max(0.8, Math.min(2.2, tok.sourceText.length * 0.45)),
        acousticClass: 'syllable',
        sourceCharStart: tok.sourceCharStart,
        sourceCharEnd: tok.sourceCharEnd
      });
    } else if (tok.kind === 'digit' || tok.kind === 'silence' || tok.kind === 'other') {
      prevTone = undefined;
      rawUnits.push({
        kind: tok.kind,
        sourceText: tok.sourceText,
        pinyin: tok.sourceText,
        ipa: tok.sourceText,
        durationWeight: 0.9,
        acousticClass: 'other',
        sourceCharStart: tok.sourceCharStart,
        sourceCharEnd: tok.sourceCharEnd
      });
    } else if (tok.kind === 'punctuation') {
      prevTone = undefined;
      rawUnits.push({
        kind: 'punctuation',
        sourceText: tok.sourceText,
        pinyin: tok.sourceText,
        ipa: tok.sourceText,
        durationWeight: 0.35,
        acousticClass: 'other',
        sourceCharStart: tok.sourceCharStart,
        sourceCharEnd: tok.sourceCharEnd
      });
    }
  }

  const finalUnits = applyPunctuationModeToUnits(rawUnits, config.punctuationMode);
  const pinyinParts = finalUnits.map((u) => u.pinyin).filter((s) => s.length > 0);
  const ipaParts = finalUnits.map((u) => u.ipa).filter((s) => s.length > 0);

  return {
    sourceText: pinyinText,
    pinyinText: pinyinParts.join(' '),
    ipaText: ipaParts.join(' '),
    syllables: finalUnits
  };
}

/**
 * Convenience zero-dependency helper returning only the converted IPA string for a Pinyin sequence.
 */
export function pinyinToIpa(
  pinyinText: string,
  overrides?: MandarinIpaConfigOverrides
): string {
  return convertPinyinSequence(pinyinText, overrides).ipaText;
}
