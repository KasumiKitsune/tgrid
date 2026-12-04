/**
 * Consumer Type-Check Verification Suite for `klatt-lf-synth`
 *
 * Verified via `tsc --noEmit` with strict mode, NodeNext module resolution,
 * and `verbatimModuleSyntax: true` across all public subpath exports.
 */

import {
  DEFAULT_PRINCIPLES,
  MAX_SYNTH_DURATION_SEC,
  synthesizeFromPlan,
  compileMultilingualUtterance,
  type PhoneticsPrinciples,
  type SynthesisPlan,
  type SynthesisOutput,
  type PhoneticsLanguage,
} from 'klatt-lf-synth';

import {
  runNormalFormResonator,
  runPoleZeroBranch,
  type SynthesisKnot,
  type SynthesisCurves,
  type SynthesizePlanOptions,
} from 'klatt-lf-synth/dsp';

import {
  SUPPORTED_LANGUAGES,
  LANGUAGE_FRONTENDS,
  normalizeLanguageCode,
  detectLanguage,
  getLanguageFrontend,
  extractPresetInput,
  extractPresetDisplaySub,
  compileMandarinUtterance,
  parsePinyinSequence,
  convertArabicNumberToMandarin,
  registerHanziResolver,
  MANDARIN_NEUTRAL_TONE_WORDS,
  MANDARIN_PRESETS,
  MANDARIN_PRACTICE_BANK,
  MANDARIN_VOWEL_FORMANTS,
  compileJapaneseUtterance,
  parseJapaneseSequence,
  JAPANESE_PRESETS,
  JAPANESE_PRACTICE_BANK,
  JAPANESE_VOWEL_FORMANTS,
  compileEnglishUtterance,
  parseEnglishSequence,
  ENGLISH_LEXICON,
  ENGLISH_PRESETS,
  ENGLISH_PRACTICE_BANK,
  ENGLISH_VOWEL_FORMANTS,
  type CompileMandarinResult,
  type CompileJapaneseResult,
  type CompileEnglishResult,
  type CompileMultilingualResult,
  type PhoneticsVoice,
} from 'klatt-lf-synth/frontends';

import {
  compileUtterance as compileZhSubpath,
  VOWEL_FORMANTS as ZH_FORMANTS_SUB,
  PRACTICE_BANK as ZH_BANK_SUB,
  PRESETS as ZH_PRESETS_SUB,
  type MandarinCompileOverrides,
} from 'klatt-lf-synth/frontends/mandarin';

import {
  compileUtterance as compileJaSubpath,
  VOWEL_FORMANTS as JA_FORMANTS_SUB,
  PRACTICE_BANK as JA_BANK_SUB,
  PRESETS as JA_PRESETS_SUB,
  type JapaneseCompileOverrides,
} from 'klatt-lf-synth/frontends/japanese';

import {
  compileUtterance as compileEnSubpath,
  VOWEL_FORMANTS as EN_FORMANTS_SUB,
  PRACTICE_BANK as EN_BANK_SUB,
  PRESETS as EN_PRESETS_SUB,
  type EnglishCompileOverrides,
} from 'klatt-lf-synth/frontends/english';

import {
  containsHanzi,
  resolveUtteranceInput,
  installHanziResolver,
  type UtteranceResolution,
  type PolyphoneOverrideInput,
} from 'klatt-lf-synth/hanzi';

import {
  isPlaying,
  getPlayGeneration,
  activateAudioRuntime,
  stop,
  playPcm,
  synthesizeAsync,
  synthesizeMultilingualAsync,
  disposeAudioRuntime,
  type AsyncSynthesisResult,
} from 'klatt-lf-synth/browser';

export async function verifyPublicApiTypes(): Promise<void> {
  const principles: Readonly<PhoneticsPrinciples> = DEFAULT_PRINCIPLES;
  const maxDur: number = MAX_SYNTH_DURATION_SEC;
  const langs: readonly PhoneticsLanguage[] = SUPPORTED_LANGUAGES;
  const voice: PhoneticsVoice = 'female';
  void principles;
  void maxDur;
  void langs;

  // Mandarin compilation + Hanzi resolution
  installHanziResolver();
  const hasZh: boolean = containsHanzi('银行行长');
  const overridesMap: PolyphoneOverrideInput = new Map([[1, 'xing2']]);
  const resolved: UtteranceResolution = resolveUtteranceInput('银行行长', overridesMap);
  const zhOpts: MandarinCompileOverrides = { voice, speed: 1.0, toneSandhi: true };
  const zhRes: CompileMandarinResult = compileMandarinUtterance(resolved, zhOpts);
  const zhDirect: CompileMandarinResult = compileZhSubpath('ni3 hao3', zhOpts);
  const zhTokens = parsePinyinSequence('ba1 pa1');
  const numSyls = convertArabicNumberToMandarin('2026', { isYear: true });
  registerHanziResolver(null);
  void hasZh;
  void zhDirect;
  void zhTokens;
  void numSyls;
  void MANDARIN_NEUTRAL_TONE_WORDS;
  void MANDARIN_PRESETS;
  void MANDARIN_PRACTICE_BANK;
  void MANDARIN_VOWEL_FORMANTS;
  void ZH_FORMANTS_SUB;
  void ZH_BANK_SUB;
  void ZH_PRESETS_SUB;

  // Japanese & English frontends
  const jaOpts: JapaneseCompileOverrides = { voice: 'female', devoicing: true };
  const jaRes: CompileJapaneseResult = compileJapaneseUtterance('さくら', jaOpts);
  const jaDirect: CompileJapaneseResult = compileJaSubpath({ kana: 'さくら' }, jaOpts);
  const jaTokens = parseJapaneseSequence('こんにちは');
  void jaRes;
  void jaDirect;
  void jaTokens;
  void JAPANESE_PRESETS;
  void JAPANESE_PRACTICE_BANK;
  void JAPANESE_VOWEL_FORMANTS;
  void JA_FORMANTS_SUB;
  void JA_BANK_SUB;
  void JA_PRESETS_SUB;

  const enOpts: EnglishCompileOverrides = { voice: 'male', votBiasMs: 5 };
  const enRes: CompileEnglishResult = compileEnglishUtterance('/ˈʃiːp / ˈʃɪp/', enOpts);
  const enDirect: CompileEnglishResult = compileEnSubpath('sheep / ship', enOpts);
  const enTokens = parseEnglishSequence('SH IY1 P');
  void enRes;
  void enDirect;
  void enTokens;
  void ENGLISH_LEXICON;
  void ENGLISH_PRESETS;
  void ENGLISH_PRACTICE_BANK;
  void ENGLISH_VOWEL_FORMANTS;
  void EN_FORMANTS_SUB;
  void EN_BANK_SUB;
  void EN_PRESETS_SUB;

  // Registry helpers & narrowed language frontend overloads
  const code: PhoneticsLanguage | null = normalizeLanguageCode('en-US');
  const detected: PhoneticsLanguage = detectLanguage('Hello world');
  const enFe = getLanguageFrontend('en');
  const enViaFe: CompileEnglishResult = enFe.compileUtterance('sheep');
  const presetInput: string = extractPresetInput(ENGLISH_PRESETS[0].items[0], 'en');
  const presetSub: string = extractPresetDisplaySub(ENGLISH_PRESETS[0].items[0], 'en');
  const multiRes: CompileMultilingualResult = compileMultilingualUtterance('さくら', { lang: 'auto' });
  void code;
  void detected;
  void enViaFe;
  void presetInput;
  void presetSub;
  void multiRes;
  void LANGUAGE_FRONTENDS;

  // DSP synthesis & resonators
  const knot: SynthesisKnot = { t: 0, f0: 220, av: 0.8, f1: 500, f2: 1500, f3: 2500, f4: 3500 };
  const plan: SynthesisPlan = { ...zhRes.plan, knots: [knot, ...zhRes.plan.knots] };
  const synthOpts: SynthesizePlanOptions = { sampleRate: 24000, oversample: 4, principles: { eddyFlutter: true } };
  const out: SynthesisOutput = synthesizeFromPlan(plan, synthOpts);
  const curves: SynthesisCurves = out.curves;
  const buf = new Float64Array(64);
  runNormalFormResonator(buf, 500, 80, 24000, buf, null, null, 0);
  runPoleZeroBranch(buf, 480, 90, 900, 120, 24000, new Float64Array(64), buf);
  void curves;

  // Browser WebAudio runtime
  activateAudioRuntime();
  const playing: boolean = isPlaying();
  const gen: number = getPlayGeneration();
  const asyncOut: AsyncSynthesisResult = await synthesizeAsync('ba1', { lang: 'zh' }, { sampleRate: 24000 });
  const multiAsyncOut: AsyncSynthesisResult = await synthesizeMultilingualAsync('en', 'sheep');
  const played: boolean = await playPcm(asyncOut.pcm, asyncOut.sampleRate, (_p: boolean) => {});
  stop();
  disposeAudioRuntime();
  void playing;
  void gen;
  void multiAsyncOut;
  void played;

  // Negative type checks ensuring invalid voice or option types are rejected
  // @ts-expect-error invalid voice literal must fail typecheck
  compileMandarinUtterance('ba1', { voice: 'robot' });

  // @ts-expect-error invalid sampleRate type must fail typecheck
  synthesizeFromPlan(plan, { sampleRate: '24000' });
}
