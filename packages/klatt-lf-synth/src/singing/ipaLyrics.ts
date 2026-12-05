/**
 * klatt-lf-synth/singing — Universal Cross-Language IPA Lyric Decomposition & Singing Spec Adapter
 *
 * Bridges `src/frontends/ipa` (`parseIpaSequence`, `resolveIpaVowelTarget`, `resolveIpaConsonantSpec`)
 * into the P-Center / Saitou physical singing compiler (`src/singing/compiler.ts`):
 *  - Supports all 32+ IPA vowels (`y, ø, œ, ɯ, ɤ, ɿ, ʅ`, nasalized `ɑ̃, ɛ̃, ɔ̃, œ̃`) with high-pitch
 *    Cantor Digitalis / Sundberg `F1 >= F0 + 38 Hz` open-jaw tracking;
 *  - Preserves 4-way VOT & phonation contrasts (`p, pʰ, b, bʱ, tɕʰ, dʑʱ, kʷ`) pre-shifted before `beatTime`;
 *  - Sustains 85%–92% primary vowel nucleus and defers offglides + sonorant/checked codas
 *    (`-m, -n, -ɲ, -ŋ, -p̚, -t̚, -k̚, -ʔ`) to the tail of melisma (`-` / `~` / `ー`) chains;
 *  - Automatically strips IPA lexical pitch contours so F0 follows the musical score melody.
 */

import { resolveVoiceProfile, type PhoneticsVoice } from '../dsp.js';
import {
  DEFAULT_IPA_MODIFIERS,
  IPA_CONSONANT_TABLE_FEMALE,
  IPA_VOWEL_TABLE_FEMALE,
  isUniversalIpaString,
  parseIpaSequence,
  resolveIpaConsonantSpec,
  resolveIpaVowelTarget,
  type IpaConsonantAcousticSpec,
  type IpaFormantQuad,
  type IpaSegmentCategory,
  type IpaSegmentModifiers,
  type IpaVowelAcousticTarget,
  type ParsedIpaSegment,
  type ParsedIpaSyllableToken,
} from '../frontends/ipa/index.js';
import type { OnsetPitchCategory } from './pitchModel.js';
import type { SingingLanguage, SingingNote } from './types.js';

const MELISMA_SET: ReadonlySet<string> = new Set(['-', '~', 'ー', '_slur_']);
const CONT_PLUS_SET: ReadonlySet<string> = new Set(['+']);
const KANA_RE = /[\u3040-\u309F\u30A0-\u30FFー]/u;
const HANZI_RE = /\p{Script=Han}/u;
const PINYIN_DIACRITIC_RE = /[āáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜü]/i;

const TONE_STRIP_RE =
  /[\u02E5-\u02E9\uA708-\uA71C⁰¹²³⁴⁵ꜜꜛ↓↑↗↘\u1DC4-\u1DC9\u030B\u030F]|\d{1,3}(?=$|\s|[/\]|.])/gu;

const FALLBACK_VOWEL_FEMALE: Readonly<Record<string, IpaFormantQuad>> = Object.freeze({
  i: [300, 2810, 3480, 4215],
  y: [308, 2140, 2480, 3900],
  ɨ: [325, 1820, 2790, 3980],
  ʉ: [330, 1520, 2560, 3920],
  ɯ: [345, 1260, 2740, 3980],
  u: [335, 785, 2680, 3955],
  ɪ: [415, 2320, 3060, 4120],
  ʏ: [420, 1840, 2540, 3930],
  ʊ: [435, 980, 2720, 3970],
  e: [435, 2540, 3140, 4150],
  ø: [445, 1820, 2520, 3920],
  ɘ: [465, 1680, 2780, 3990],
  ɵ: [470, 1340, 2590, 3940],
  ɤ: [465, 1220, 2780, 3990],
  o: [460, 865, 2730, 3965],
  ə: [515, 1560, 2760, 3980],
  ɚ: [505, 1480, 1820, 3780],
  ɛ: [625, 2080, 2950, 4090],
  œ: [630, 1640, 2560, 3940],
  ɜ: [595, 1590, 2790, 4000],
  ɞ: [600, 1360, 2580, 3940],
  ʌ: [660, 1310, 2810, 4020],
  ɔ: [630, 965, 2770, 3990],
  æ: [790, 1960, 2940, 4100],
  ɐ: [745, 1560, 2840, 4040],
  a: [845, 1680, 3040, 4135],
  ɶ: [820, 1490, 2660, 3980],
  ᴀ: [855, 1520, 2920, 4080],
  ɑ: [855, 1220, 2820, 4040],
  ɒ: [760, 1020, 2790, 4000],
  ᴇ: [535, 2280, 3020, 4110],
  ɿ: [365, 1580, 2880, 4020],
  ʅ: [380, 1680, 2180, 3860],
  ʮ: [365, 1280, 2540, 3930],
  ʯ: [380, 1340, 2060, 3820],
});

const MODIFIER_CHARS = new Set([
  'ʰ',
  'ʱ',
  'ʷ',
  'ʲ',
  'ˠ',
  'ˤ',
  'ː',
  'ˑ',
  '̆',
  '\u0303',
  '\u031A',
  '\u0325',
  '\u030A',
  '\u0324',
  '\u0330',
  '\u0329',
  '\u030D',
  '\u032F',
  '\u0361',
  '\u035C',
  '˞',
  'ʼ',
]);

const VOWEL_BASES = new Set(Object.keys(FALLBACK_VOWEL_FEMALE));
const GLIDE_BASES = new Set(['j', 'w', 'ɥ', 'ɰ', 'ʋ']);
const LIQUID_BASES = new Set(['l', 'ɫ', 'ɭ', 'ʎ', 'ʟ', 'ɹ', 'ɻ']);
const NASAL_BASES = new Set(['m', 'ɱ', 'n', 'ɳ', 'ɲ', 'ŋ', 'ɴ', 'ȵ']);
const TRILL_BASES = new Set(['r', 'ʀ', 'ʙ']);
const TAP_BASES = new Set(['ɾ', 'ɽ', 'ⱱ']);
const FRICATIVE_BASES = new Set([
  'ɸ', 'β', 'f', 'v', 'θ', 'ð', 's', 'z', 'ʃ', 'ʒ', 'ʂ', 'ʐ',
  'ɕ', 'ʑ', 'ç', 'ʝ', 'x', 'ɣ', 'χ', 'ʁ', 'ħ', 'ʕ', 'h', 'ɦ', 'ɬ', 'ɮ',
]);
const AFFRICATE_BASES = new Set([
  'ts', 'dz', 'tʃ', 'dʒ', 'ʈʂ', 'ɖʐ', 'tɕ', 'dʑ', 'pf', 'bv',
]);
const VOICED_CONSONANT_BASES = new Set([
  'b', 'd', 'ɖ', 'ɟ', 'ɡ', 'g', 'ɢ',
  'm', 'ɱ', 'n', 'ɳ', 'ɲ', 'ŋ', 'ɴ', 'ȵ',
  'r', 'ʀ', 'ʙ', 'ɾ', 'ɽ', 'ⱱ',
  'β', 'v', 'ð', 'z', 'ʒ', 'ʐ', 'ʑ', 'ʝ', 'ɣ', 'ʁ', 'ʕ', 'ɦ', 'ɮ',
  'ʋ', 'ɹ', 'ɻ', 'j', 'ɰ', 'w', 'ɥ', 'l', 'ɫ', 'ɭ', 'ʎ', 'ʟ',
  'dz', 'dʒ', 'ɖʐ', 'dʑ', 'bv',
]);

const AFFRICATE_PAIRS: Readonly<Record<string, string>> = Object.freeze({
  't+s': 'ts',
  'd+z': 'dz',
  't+ʃ': 'tʃ',
  'd+ʒ': 'dʒ',
  'ʈ+ʂ': 'ʈʂ',
  'ɖ+ʐ': 'ɖʐ',
  't+ɕ': 'tɕ',
  'd+ʑ': 'dʑ',
});

export interface IpaSingingConsonantItem {
  readonly seg: ParsedIpaSegment;
  readonly spec: IpaConsonantAcousticSpec;
  readonly ipa: string;
  readonly unreleased: boolean;
  readonly sonorant: boolean;
}

export interface IpaSingingSyllableSpec {
  readonly displayText: string;
  readonly phoneticText: string;
  readonly stress: 0 | 1 | 2;
  readonly wordInitial: boolean;
  readonly wordFinal: boolean;
  readonly onset: readonly IpaSingingConsonantItem[];
  readonly medialSeg: ParsedIpaSegment | null;
  readonly medialVowelTarget: IpaVowelAcousticTarget | null;
  readonly nucleusSeg: ParsedIpaSegment;
  readonly primaryVowelTarget: IpaVowelAcousticTarget;
  readonly offglideSeg: ParsedIpaSegment | null;
  readonly offglideVowelTarget: IpaVowelAcousticTarget | null;
  readonly coda: readonly IpaSingingConsonantItem[];
}

export interface ResolvedIpaSingingNoteItem {
  readonly kind: 'lyric' | 'melisma' | 'rest';
  readonly displayText: string;
  readonly phoneticText: string;
  readonly syllable?: IpaSingingSyllableSpec;
  readonly isContinuationPlus?: boolean;
}

export interface IpaClusterSegmentPlan {
  readonly item: IpaSingingConsonantItem;
  readonly rawDurSec: number;
  readonly closureFrac: number;
}

export function isDelimitedIpaLyric(raw: string): boolean {
  const s = raw.trim();
  return (
    (s.startsWith('/') && s.endsWith('/') && s.length >= 3) ||
    (s.startsWith('[') && s.endsWith(']') && s.length >= 3)
  );
}

/**
 * Check whether a lyric string contains universal (non-American-English-subset) IPA features,
 * protecting plain ASCII `'q'` / `'y'` in un-delimited orthographic lyrics (`"sky"`, `"quick"`).
 */
export function isUniversalIpaSingingLyric(rawLyric: string): boolean {
  const s = String(rawLyric ?? '').trim();
  if (!s || MELISMA_SET.has(s) || CONT_PLUS_SET.has(s)) return false;
  if (KANA_RE.test(s) || HANZI_RE.test(s)) return false;
  if (!isDelimitedIpaLyric(s) && PINYIN_DIACRITIC_RE.test(s)) return false;
  const probe = isDelimitedIpaLyric(s) ? s : s.replace(/[qyQY]/g, '');
  return Boolean(probe && isUniversalIpaString(probe));
}

/**
 * Determine whether a single note inside a `zh` / `ja` / `en` score should render via
 * the universal IPA singing path (e.g. `{ pitch: 'G4', beats: 1, lyric: '[kʷɔːŋ]' }`).
 * In `'en'` scores, pure American English `/stɑːɹ/` or `/ˈdaɪ.mənd/` stays on the native `'en'` path.
 */
export function isCrossLanguageIpaNoteLyric(
  rawLyric: string,
  hostLang: SingingLanguage
): boolean {
  const s = String(rawLyric ?? '').trim();
  if (!s || MELISMA_SET.has(s) || CONT_PLUS_SET.has(s)) return false;
  const lower = s.toLowerCase();
  if (lower === 'r' || lower === 'rest' || lower === 'sil' || lower === 'br' || lower === 'breath') {
    return false;
  }
  if (hostLang === 'ipa') return true;
  if (hostLang === 'en') {
    return isUniversalIpaSingingLyric(s);
  }
  // For 'zh' and 'ja', any explicit [...] or /.../ phonetic bracket or universal IPA triggers IPA path
  if (isDelimitedIpaLyric(s)) {
    return true;
  }
  return isUniversalIpaSingingLyric(s);
}

function classifyBaseCategory(base: string): IpaSegmentCategory {
  if (VOWEL_BASES.has(base)) return 'vowel';
  if (AFFRICATE_BASES.has(base)) return 'affricate';
  if (FRICATIVE_BASES.has(base)) return 'fricative';
  if (NASAL_BASES.has(base)) return 'nasal';
  if (LIQUID_BASES.has(base)) return 'liquid';
  if (GLIDE_BASES.has(base)) return 'glide';
  if (TRILL_BASES.has(base)) return 'trill';
  if (TAP_BASES.has(base)) return 'tap';
  return 'stop';
}

function applyCharToModifiers(
  mods: IpaSegmentModifiers,
  ch: string
): IpaSegmentModifiers {
  switch (ch) {
    case 'ʰ':
      return { ...mods, aspirated: true };
    case 'ʱ':
    case '\u0324':
      return { ...mods, breathy: true };
    case '\u0330':
      return { ...mods, creaky: true };
    case '\u0325':
    case '\u030A':
      return { ...mods, voiceless: true };
    case '\u0303':
      return { ...mods, nasalized: true };
    case 'ʷ':
      return { ...mods, labialized: true };
    case 'ʲ':
      return { ...mods, palatalized: true };
    case 'ˠ':
      return { ...mods, velarized: true };
    case 'ˤ':
      return { ...mods, pharyngealized: true };
    case '˞':
      return { ...mods, rhotic: true };
    case '\u031A':
      return { ...mods, unreleased: true };
    case '\u0329':
    case '\u030D':
      return { ...mods, syllabic: true };
    case '\u032F':
      return { ...mods, nonSyllabic: true };
    case 'ː':
      return { ...mods, lengthMul: Math.max(mods.lengthMul, 1.65) };
    case 'ˑ':
      return { ...mods, lengthMul: Math.max(mods.lengthMul, 1.28) };
    case '̆':
      return { ...mods, lengthMul: 0.58 };
    default:
      return mods;
  }
}

function formatNormalizedSegmentIpa(seg: ParsedIpaSegment): string {
  let s = seg.base;
  if (seg.modifiers.nasalized) s += '\u0303';
  if (seg.modifiers.labialized) s += 'ʷ';
  if (seg.modifiers.palatalized) s += 'ʲ';
  if (seg.modifiers.velarized) s += 'ˠ';
  if (seg.modifiers.pharyngealized) s += 'ˤ';
  if (seg.modifiers.aspirated) s += 'ʰ';
  if (seg.modifiers.breathy) s += 'ʱ';
  if (seg.modifiers.rhotic) s += '˞';
  if (seg.modifiers.unreleased) s += '\u031A';
  if (seg.modifiers.lengthMul >= 1.5) s += 'ː';
  return s;
}

/**
 * Normalize a `ParsedIpaSyllableToken` produced by `parseIpaSequence`:
 * - When Track 1's full `tokenizer.ts` is active, segments already carry folded modifiers and
 *   canonical categories, so this preserves them verbatim.
 * - When running against the standalone stub `tokenizer.ts`, folds stray modifier characters
 *   (`ʰ, ʱ, ʷ, ː, \u0303, \u031A`), merges affricate pairs (`t+ɕ -> tɕ`), and assigns accurate categories.
 */
function normalizeParsedSyllableToken(tok: ParsedIpaSyllableToken): ParsedIpaSyllableToken {
  const allRawSegs: ParsedIpaSegment[] = [
    ...tok.onset,
    ...tok.medial,
    tok.nucleus,
    ...tok.offglide,
    ...tok.coda,
  ];
  const needsStubCleanup =
    allRawSegs.some(
      (s) =>
        MODIFIER_CHARS.has(s.base) ||
        (s.category === 'stop' &&
          !['p', 'b', 't', 'd', 'ʈ', 'ɖ', 'c', 'ɟ', 'k', 'ɡ', 'g', 'q', 'ɢ', 'ʔ'].includes(s.base))
    ) ||
    (tok.onset.length >= 2 &&
      Object.hasOwn(AFFRICATE_PAIRS, `${tok.onset[0]!.base}+${tok.onset[1]!.base}`));

  if (!needsStubCleanup) {
    return tok;
  }

  const cleanedSeq: ParsedIpaSegment[] = [];
  for (let i = 0; i < allRawSegs.length; i++) {
    const cur = allRawSegs[i]!;
    if (cur.base === '\u0361' || cur.base === '\u035C') {
      continue;
    }
    if (MODIFIER_CHARS.has(cur.base)) {
      if (cleanedSeq.length > 0) {
        const prev = cleanedSeq[cleanedSeq.length - 1]!;
        const nextMods = applyCharToModifiers(prev.modifiers, cur.base);
        cleanedSeq[cleanedSeq.length - 1] = {
          ...prev,
          raw: prev.raw + cur.raw,
          voiced: nextMods.voiceless ? false : nextMods.breathy ? true : prev.voiced,
          modifiers: nextMods,
        };
      }
      continue;
    }

    const baseNorm = cur.base === 'g' ? 'ɡ' : cur.base;
    if (cleanedSeq.length > 0) {
      const prev = cleanedSeq[cleanedSeq.length - 1]!;
      const pairKey = `${prev.base}+${baseNorm}`;
      if (
        Object.hasOwn(AFFRICATE_PAIRS, pairKey) &&
        !prev.modifiers.aspirated &&
        !prev.modifiers.breathy &&
        !prev.modifiers.labialized
      ) {
        const affBase = AFFRICATE_PAIRS[pairKey]!;
        const mergedMods: IpaSegmentModifiers = {
          ...prev.modifiers,
          aspirated: prev.modifiers.aspirated || cur.modifiers.aspirated,
          breathy: prev.modifiers.breathy || cur.modifiers.breathy,
          labialized: prev.modifiers.labialized || cur.modifiers.labialized,
          palatalized: prev.modifiers.palatalized || cur.modifiers.palatalized,
        };
        cleanedSeq[cleanedSeq.length - 1] = {
          raw: prev.raw + cur.raw,
          base: affBase,
          category: 'affricate',
          voiced: VOICED_CONSONANT_BASES.has(affBase) || mergedMods.breathy,
          modifiers: mergedMods,
        };
        continue;
      }
    }

    const cat = classifyBaseCategory(baseNorm);
    const voiced =
      cat === 'vowel'
        ? !cur.modifiers.voiceless
        : (VOICED_CONSONANT_BASES.has(baseNorm) || cur.modifiers.breathy) &&
          !cur.modifiers.voiceless;
    cleanedSeq.push({
      ...cur,
      base: baseNorm,
      category: cat,
      voiced,
    });
  }

  let nucIdx = cleanedSeq.findIndex((s) => s.category === 'vowel' && !s.modifiers.nonSyllabic);
  if (nucIdx === -1) {
    nucIdx = cleanedSeq.findIndex((s) => s.modifiers.syllabic || s.category === 'nasal' || s.category === 'liquid');
  }
  if (nucIdx === -1) {
    const fallbackNuc: ParsedIpaSegment = {
      raw: 'a',
      base: 'a',
      category: 'vowel',
      voiced: true,
      modifiers: DEFAULT_IPA_MODIFIERS,
    };
    return {
      ...tok,
      onset: cleanedSeq,
      medial: [],
      nucleus: fallbackNuc,
      offglide: [],
      coda: [],
    };
  }

  const preNuc = cleanedSeq.slice(0, nucIdx);
  const nucSeg = cleanedSeq[nucIdx]!;
  const postNuc = cleanedSeq.slice(nucIdx + 1);

  const onset: ParsedIpaSegment[] = [];
  const medial: ParsedIpaSegment[] = [];
  for (let idx = 0; idx < preNuc.length; idx++) {
    const s = preNuc[idx]!;
    if (idx > 0 && idx === preNuc.length - 1 && s.category === 'glide') {
      medial.push(s);
    } else {
      onset.push(s);
    }
  }

  const offglide: ParsedIpaSegment[] = [];
  const coda: ParsedIpaSegment[] = [];
  for (const s of postNuc) {
    if (
      coda.length === 0 &&
      (s.category === 'vowel' || (s.category === 'glide' && offglide.length === 0))
    ) {
      const asVowel: ParsedIpaSegment =
        s.category === 'glide'
          ? {
              ...s,
              base: s.base === 'j' ? 'ɪ' : s.base === 'w' ? 'ʊ' : s.base === 'ɥ' ? 'ʏ' : 'ə',
              category: 'vowel',
              voiced: true,
            }
          : s;
      offglide.push(asVowel);
    } else {
      coda.push(s);
    }
  }

  return {
    ...tok,
    onset,
    medial,
    nucleus: nucSeg,
    offglide,
    coda,
  };
}

function resolveSingingVowelTarget(
  seg: ParsedIpaSegment,
  voice: PhoneticsVoice,
  vtScale: number
): IpaVowelAcousticTarget {
  const resolved = resolveIpaVowelTarget(seg, voice, vtScale);
  if (Object.hasOwn(IPA_VOWEL_TABLE_FEMALE, seg.base)) {
    return resolved;
  }

  const fallbackF = FALLBACK_VOWEL_FEMALE[seg.base];
  if (!fallbackF) {
    return resolved;
  }

  const profile = resolveVoiceProfile(voice);
  const gMale = profile.gender === 'male' ? [0.865, 0.848, 0.868, 0.858] : [1, 1, 1, 1];
  const invVt = 1.0 / Math.max(0.7, Math.min(1.4, vtScale));
  let f1 = fallbackF[0] * gMale[0]! * invVt * profile.formantScale[0];
  let f2 = fallbackF[1] * gMale[1]! * invVt * profile.formantScale[1];
  let f3 = fallbackF[2] * gMale[2]! * invVt * profile.formantScale[2];
  const f4 = fallbackF[3] * gMale[3]! * invVt * profile.formantScale[3];

  if (seg.modifiers.rhotic) {
    f3 = Math.min(f3, (profile.gender === 'male' ? 1680 : 1920) * invVt);
  }
  if (seg.modifiers.nasalized) {
    f1 = f1 * 1.05 + 25;
  }

  return {
    ...resolved,
    formants: [f1, f2, f3, f4],
    wNas: seg.modifiers.nasalized ? Math.max(resolved.wNas, 0.68) : resolved.wNas,
  };
}

function resolveSingingConsonantSpec(
  seg: ParsedIpaSegment,
  voice: PhoneticsVoice,
  vtScale: number,
  followingFormants: IpaFormantQuad,
  isCoda: boolean
): IpaConsonantAcousticSpec {
  const baseSpec = resolveIpaConsonantSpec(seg, voice, vtScale, followingFormants);
  if (Object.keys(IPA_CONSONANT_TABLE_FEMALE).length > 0) {
    return baseSpec;
  }

  const profile = resolveVoiceProfile(voice);
  const gScale = (profile.gender === 'male' ? 0.86 : 1.0) / Math.max(0.7, Math.min(1.4, vtScale));
  const [sF1, sF2, sF3, sF4] = profile.formantScale;
  const scaleQuad = (q: readonly [number, number, number, number]): IpaFormantQuad => [
    q[0] * gScale * sF1,
    q[1] * gScale * sF2,
    q[2] * gScale * sF3,
    q[3] * gScale * sF4,
  ];

  const b = seg.base;
  let rawLocus: [number, number, number, number] = [310, 1680, 2680, 3920];
  let bpLow = 1400;
  let bpHigh = 7200;
  let peak1 = 2800;
  let peak2 = 5200;

  if (['p', 'b', 'm', 'ɸ', 'β', 'ʙ', 'pf', 'bv'].includes(b)) {
    rawLocus = [265, 880, 2420, 3780];
    bpLow = 550;
    bpHigh = 3800;
    peak1 = 1150;
    peak2 = 2450;
  } else if (['f', 'v', 'ɱ', 'ⱱ'].includes(b)) {
    rawLocus = [290, 1080, 2480, 3820];
    bpLow = 1200;
    bpHigh = 8400;
    peak1 = 2200;
    peak2 = 5600;
  } else if (['t', 'd', 'n', 's', 'z', 'ts', 'dz', 'l', 'ɾ', 'r', 'ɬ', 'ɮ'].includes(b)) {
    rawLocus = [295, 1780, 2760, 3960];
    bpLow = ['s', 'z', 'ts', 'dz'].includes(b) ? 3800 : 1800;
    bpHigh = ['s', 'z', 'ts', 'dz'].includes(b) ? 9600 : 6800;
    peak1 = ['s', 'z', 'ts', 'dz'].includes(b) ? 5200 : 3200;
    peak2 = ['s', 'z', 'ts', 'dz'].includes(b) ? 7600 : 5100;
  } else if (['ʈ', 'ɖ', 'ɳ', 'ʂ', 'ʐ', 'ʈʂ', 'ɖʐ', 'ɭ', 'ɽ', 'ɻ', 'ɹ'].includes(b)) {
    rawLocus = [315, 1520, 2060, 3780];
    bpLow = 1850;
    bpHigh = 6800;
    peak1 = 2650;
    peak2 = 4450;
  } else if (['tɕ', 'dʑ', 'ɕ', 'ʑ', 'ɲ', 'ȵ', 'ç', 'ʝ', 'j', 'ɥ', 'ʎ', 'tʃ', 'dʒ', 'ʃ', 'ʒ'].includes(b)) {
    rawLocus = b === 'ɥ' ? [295, 2080, 2460, 3880] : [285, 2340, 3080, 4080];
    bpLow = 2400;
    bpHigh = 8200;
    peak1 = 3600;
    peak2 = 5800;
  } else if (['k', 'ɡ', 'ŋ', 'x', 'ɣ', 'w', 'ɰ', 'ɫ', 'ʟ'].includes(b)) {
    const velF2 = 0.48 * 1450 + 0.52 * followingFormants[1];
    rawLocus = b === 'w' ? [305, 760, 2440, 3820] : [295, velF2, 2380, 3860];
    bpLow = 1100;
    bpHigh = 4800;
    peak1 = Math.max(1250, Math.min(2600, velF2));
    peak2 = 2950;
  } else if (['q', 'ɢ', 'ɴ', 'χ', 'ʁ', 'ʀ'].includes(b)) {
    rawLocus = [385, 1080, 2580, 3860];
    bpLow = 850;
    bpHigh = 4200;
    peak1 = 1350;
    peak2 = 2850;
  } else if (['ʔ', 'h', 'ɦ', 'ħ', 'ʕ'].includes(b)) {
    return {
      ...baseSpec,
      locus: followingFormants,
      closureSec: b === 'ʔ' ? (isCoda ? 0.036 : 0.024) : 0,
      burstSec: 0,
      burstAmp: 0,
      unreleasedCheck: b === 'ʔ',
    } as IpaConsonantAcousticSpec;
  }

  if (seg.modifiers.labialized) {
    rawLocus = [rawLocus[0], Math.min(rawLocus[1], 920), Math.min(rawLocus[2], 2340), rawLocus[3]];
    peak1 = Math.min(peak1, 1650);
  }
  if (seg.modifiers.palatalized) {
    rawLocus = [rawLocus[0], Math.max(rawLocus[1], 2220), Math.max(rawLocus[2], 2950), rawLocus[3]];
  }
  if (seg.modifiers.velarized) {
    rawLocus = [340, 960, 2680, 3900];
  }

  return {
    ...baseSpec,
    locus: scaleQuad(rawLocus),
    bpLow,
    bpHigh,
    peak1,
    peak2,
  };
}

function buildIpaSingingSyllableSpec(
  rawTok: ParsedIpaSyllableToken,
  displayText: string,
  voice: PhoneticsVoice,
  vtScale: number
): IpaSingingSyllableSpec {
  const tok = normalizeParsedSyllableToken(rawTok);

  const primaryVowelTarget = resolveSingingVowelTarget(tok.nucleus, voice, vtScale);

  // If syllable has no consonant onset and 1 glide medial (e.g. /ja/, /ɥi/, /wa/),
  // place the glide into pre-utterance `onset` so primary vowel nucleus starts cleanly on `beatTime`.
  let onsetSegs = [...tok.onset];
  let medialSeg: ParsedIpaSegment | null = tok.medial[0] ?? null;
  if (onsetSegs.length === 0 && tok.medial.length > 0) {
    onsetSegs = [...tok.medial];
    medialSeg = null;
  }

  const medialVowelTarget = medialSeg
    ? resolveSingingVowelTarget(
        {
          ...medialSeg,
          base:
            medialSeg.base === 'j'
              ? 'i'
              : medialSeg.base === 'ɥ'
                ? 'y'
                : medialSeg.base === 'w'
                  ? 'u'
                  : medialSeg.base,
          category: 'vowel',
        },
        voice,
        vtScale
      )
    : null;

  const offglideSeg = tok.offglide[0] ?? null;
  const offglideVowelTarget = offglideSeg
    ? resolveSingingVowelTarget(offglideSeg, voice, vtScale)
    : null;

  const refOnsetFormants = medialVowelTarget
    ? medialVowelTarget.formants
    : primaryVowelTarget.formants;

  const onset: IpaSingingConsonantItem[] = onsetSegs.map((seg) => {
    const spec = resolveSingingConsonantSpec(seg, voice, vtScale, refOnsetFormants, false);
    const sonorant =
      seg.category === 'nasal' ||
      seg.category === 'liquid' ||
      seg.category === 'glide' ||
      seg.category === 'trill' ||
      seg.category === 'tap';
    return {
      seg,
      spec,
      ipa: formatNormalizedSegmentIpa(seg),
      unreleased: Boolean(seg.modifiers.unreleased),
      sonorant,
    };
  });

  const refCodaFormants = offglideVowelTarget
    ? offglideVowelTarget.formants
    : primaryVowelTarget.formants;
  const isCheckedSyllable = Boolean(tok.tone?.isChecked);

  const coda: IpaSingingConsonantItem[] = tok.coda.map((seg, idx) => {
    const isLastCoda = idx === tok.coda.length - 1;
    const isOralOrGlottalStop = seg.category === 'stop';
    const unreleased =
      Boolean(seg.modifiers.unreleased) ||
      seg.base === 'ʔ' ||
      (isCheckedSyllable && isLastCoda && isOralOrGlottalStop);
    const patchedSeg: ParsedIpaSegment =
      unreleased && !seg.modifiers.unreleased && seg.base !== 'ʔ'
        ? { ...seg, modifiers: { ...seg.modifiers, unreleased: true } }
        : seg;
    const spec = resolveSingingConsonantSpec(patchedSeg, voice, vtScale, refCodaFormants, true);
    const sonorant =
      patchedSeg.category === 'nasal' ||
      patchedSeg.category === 'liquid' ||
      patchedSeg.category === 'glide' ||
      patchedSeg.category === 'trill' ||
      patchedSeg.category === 'tap';
    return {
      seg: patchedSeg,
      spec,
      ipa: patchedSeg.base === 'ʔ' ? 'ʔ' : formatNormalizedSegmentIpa(patchedSeg),
      unreleased,
      sonorant,
    };
  });

  const medIpa = medialSeg ? formatNormalizedSegmentIpa(medialSeg) : '';
  const nucIpa = formatNormalizedSegmentIpa(tok.nucleus);
  const offIpa = offglideSeg ? formatNormalizedSegmentIpa(offglideSeg) : '';
  const phoneticText = `${onset.map((c) => c.ipa).join('')}${medIpa}${nucIpa}${offIpa}${coda.map((c) => c.ipa).join('')}`;

  return {
    displayText,
    phoneticText: phoneticText || nucIpa,
    stress: tok.stress ?? 1,
    wordInitial: tok.wordInitial,
    wordFinal: tok.wordFinal,
    onset,
    medialSeg,
    medialVowelTarget,
    nucleusSeg: tok.nucleus,
    primaryVowelTarget,
    offglideSeg,
    offglideVowelTarget,
    coda,
  };
}

function parseRawIpaLyricToSyllableTokens(rawLyric: string): ParsedIpaSyllableToken[] {
  const trimmed = String(rawLyric ?? '').trim();
  const strippedOuter = trimmed.replace(/^[/[]+|[/\]]+$/g, '').trim();
  // Strip lexical tone marks/digits before segmental singing tokenization while preserving checked stops
  const toneStripped = strippedOuter.replace(TONE_STRIP_RE, '').replace(/\./g, ' ').trim();
  const safeInput = toneStripped || strippedOuter || 'a';

  try {
    const parsed = parseIpaSequence(safeInput);
    const syls = parsed.filter((t): t is ParsedIpaSyllableToken => t.kind === 'syllable');
    if (syls.length > 0) {
      return syls;
    }
  } catch {
    // Fallback below
  }

  const fallback = parseIpaSequence('a').filter(
    (t): t is ParsedIpaSyllableToken => t.kind === 'syllable'
  );
  return fallback;
}

/**
 * Parse a single IPA note lyric (e.g. `"[kʷɔːŋ]"`, `"/sakɯɾa/"`, `"[bʱa]"`) into an `IpaSingingSyllableSpec`.
 */
export function parseSingleIpaSingingLyric(
  rawLyric: string,
  voice: PhoneticsVoice = 'female',
  vtScale = 1.0
): IpaSingingSyllableSpec {
  const syls = parseRawIpaLyricToSyllableTokens(rawLyric);
  const disp = String(rawLyric ?? '').trim() || 'a';
  if (syls.length === 1) {
    return buildIpaSingingSyllableSpec(syls[0]!, disp, voice, vtScale);
  }
  // Merge multiple syllables onto a single note when no '+' continuation is provided
  const first = normalizeParsedSyllableToken(syls[0]!);
  const last = normalizeParsedSyllableToken(syls[syls.length - 1]!);
  const merged: ParsedIpaSyllableToken = {
    ...first,
    offglide: first.offglide.length > 0 ? first.offglide : last.nucleus !== first.nucleus && first.coda.length === 0 ? [last.nucleus] : [],
    coda: [...first.coda, ...last.coda],
    wordInitial: true,
    wordFinal: true,
  };
  return buildIpaSingingSyllableSpec(merged, disp, voice, vtScale);
}

/**
 * Resolve an entire `VocalScore` (`lang: 'ipa'`) into per-note IPA singing specs,
 * supporting `+` multi-syllable continuation and `-` / `~` / `ー` melisma ties.
 */
export function resolveIpaNoteLyrics(
  notes: readonly SingingNote[],
  parsedMidis: readonly (number | null)[],
  voice: PhoneticsVoice = 'female',
  vtScale = 1.0
): ResolvedIpaSingingNoteItem[] {
  const n = notes.length;
  const out: Array<ResolvedIpaSingingNoteItem | null> = new Array(n).fill(null);

  const isRest = (idx: number): boolean => {
    if (parsedMidis[idx] === null) return true;
    const l = String(notes[idx]!.lyric ?? '').trim().toLowerCase();
    return l === 'r' || l === 'rest' || l === 'sil';
  };

  let i = 0;
  while (i < n) {
    const note = notes[i]!;
    const rawLyric = String(note.lyric ?? '').trim();

    if (isRest(i)) {
      out[i] = {
        kind: 'rest',
        displayText: note.breath ? 'breath' : '',
        phoneticText: '',
      };
      i++;
      continue;
    }

    if (MELISMA_SET.has(rawLyric)) {
      out[i] = {
        kind: 'melisma',
        displayText: '-',
        phoneticText: '-',
      };
      i++;
      continue;
    }

    if (CONT_PLUS_SET.has(rawLyric)) {
      out[i] = {
        kind: 'melisma',
        displayText: '-',
        phoneticText: '-',
        isContinuationPlus: true,
      };
      i++;
      continue;
    }

    const slotIndices: number[] = [i];
    let scan = i + 1;
    while (scan < n && !isRest(scan)) {
      const scanLyr = String(notes[scan]!.lyric ?? '').trim();
      if (CONT_PLUS_SET.has(scanLyr)) {
        slotIndices.push(scan);
        scan++;
      } else if (MELISMA_SET.has(scanLyr)) {
        out[scan] = {
          kind: 'melisma',
          displayText: '-',
          phoneticText: '-',
        };
        scan++;
      } else {
        break;
      }
    }

    const sylTokens = parseRawIpaLyricToSyllableTokens(rawLyric || 'a');
    const dispHead = rawLyric || 'a';

    if (slotIndices.length === 1) {
      const spec = parseSingleIpaSingingLyric(dispHead, voice, vtScale);
      out[i] = {
        kind: 'lyric',
        displayText: dispHead,
        phoneticText: spec.phoneticText,
        syllable: spec,
      };
    } else {
      for (let sIdx = 0; sIdx < slotIndices.length; sIdx++) {
        const nIdx = slotIndices[sIdx]!;
        if (sIdx < sylTokens.length) {
          const disp = sIdx === 0 ? dispHead : `${dispHead}(${sIdx + 1})`;
          const spec = buildIpaSingingSyllableSpec(sylTokens[sIdx]!, disp, voice, vtScale);
          out[nIdx] = {
            kind: 'lyric',
            displayText: disp,
            phoneticText: spec.phoneticText,
            syllable: spec,
            isContinuationPlus: sIdx > 0,
          };
        } else {
          out[nIdx] = {
            kind: 'melisma',
            displayText: '-',
            phoneticText: '-',
            isContinuationPlus: true,
          };
        }
      }
    }

    i = scan;
  }

  return out.map(
    (it) =>
      it ?? {
        kind: 'rest',
        displayText: '',
        phoneticText: '',
      }
  );
}

/**
 * Estimate pre-utterance segment durations for an IPA onset consonant cluster (`0..3` consonants).
 */
export function buildIpaOnsetClusterPlan(
  syl: IpaSingingSyllableSpec | undefined,
  consonantVelocity: number
): {
  segments: IpaClusterSegmentPlan[];
  rawPreSec: number;
  category: OnsetPitchCategory;
  startsVoiceless: boolean;
} {
  if (!syl || syl.onset.length === 0) {
    return { segments: [], rawPreSec: 0.0, category: 'zero', startsVoiceless: false };
  }

  const velScale = Math.max(
    0.52,
    Math.min(1.65, 1.0 / Math.max(0.5, Math.min(2.4, consonantVelocity)))
  );
  const len = syl.onset.length;
  const clusterMul = len >= 3 ? 0.66 : len === 2 ? 0.78 : 1.0;
  const segments: IpaClusterSegmentPlan[] = [];
  let totalSec = 0.0;

  for (let idx = 0; idx < len; idx++) {
    const item = syl.onset[idx]!;
    const { seg, spec } = item;
    let rawDur = 0.048;
    let closureFrac = 0.0;

    if (seg.base === 'ʔ') {
      rawDur = 0.024 * velScale;
      closureFrac = 1.0;
    } else if (seg.category === 'stop') {
      if (seg.modifiers.breathy) {
        const cl = 0.036 * clusterMul;
        const vot = 0.028 * clusterMul;
        rawDur = (cl + vot) * velScale;
        closureFrac = cl / (cl + vot);
      } else if (seg.modifiers.aspirated) {
        const cl = 0.038 * clusterMul;
        const vot = Math.max(0.042, spec.votSec * 0.85) * clusterMul;
        rawDur = (cl + vot) * velScale;
        closureFrac = cl / (cl + vot);
      } else if (spec.voiced) {
        const cl = 0.036 * clusterMul;
        const vot = 0.010;
        rawDur = (cl + vot) * velScale;
        closureFrac = cl / (cl + vot);
      } else {
        const cl = 0.032 * clusterMul;
        const vot = 0.013;
        rawDur = (cl + vot) * velScale;
        closureFrac = cl / (cl + vot);
      }
    } else if (seg.category === 'affricate') {
      const cl = 0.032 * clusterMul;
      const fr = (seg.modifiers.aspirated ? 0.060 : 0.044) * clusterMul;
      rawDur = (cl + fr) * velScale;
      closureFrac = cl / (cl + fr);
    } else if (seg.category === 'fricative') {
      const baseFric = spec.voiced ? 0.054 : 0.072;
      rawDur = baseFric * clusterMul * velScale;
    } else if (seg.category === 'nasal' || seg.category === 'liquid') {
      rawDur = 0.054 * clusterMul * velScale;
    } else if (seg.category === 'trill') {
      rawDur = 0.068 * velScale;
    } else if (seg.category === 'tap') {
      rawDur = 0.024 * velScale;
    } else {
      // glide
      rawDur = (idx > 0 ? 0.030 : 0.042) * velScale;
    }

    segments.push({ item, rawDurSec: rawDur, closureFrac });
    totalSec += rawDur;
  }

  const first = segments[0]!.item;
  const last = segments[segments.length - 1]!.item;
  const startsVoiceless = !first.spec.voiced;
  const category: OnsetPitchCategory = !last.spec.voiced
    ? 'voiceless'
    : last.seg.category === 'glide' && len === 1
      ? 'zero'
      : 'voiced';

  return {
    segments,
    rawPreSec: totalSec,
    category,
    startsVoiceless,
  };
}
