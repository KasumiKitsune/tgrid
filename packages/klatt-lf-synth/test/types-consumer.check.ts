/**
 * Consumer Type-Check Verification Suite for `klatt-lf-synth@0.5.1`
 *
 * Verified via `tsc -p tsconfig.check.json --noEmit` with strict mode, NodeNext
 * module resolution, and `verbatimModuleSyntax: true` across all 19 public subpaths.
 */

import {
  DEFAULT_PRINCIPLES,
  MAX_SYNTH_DURATION_SEC,
  MAX_SPEECH_DURATION_SEC,
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceProfile,
  resolveVoiceGender,
  synthesize,
  synthesizeToWav,
  synthesizeFromPlan,
  compileMultilingualUtterance,
  sing as singFromRoot,
  singToWav as singToWavFromRoot,
  encodeWav,
  groundTruthToTextGrid,
  groundTruthToTsv,
  type PhoneticsPrinciples,
  type SynthesisPlan,
  type SynthesisOutput,
  type SynthesizeOptions,
  type SynthesizeResult,
  type SynthesizeToWavResult,
  type PhoneticsLanguage,
  type VoiceGender,
  type VoiceProfile,
} from 'klatt-lf-synth';

import {
  SUPPORTED_VOICES as DSP_SUPPORTED_VOICES,
  VOICE_PROFILES as DSP_VOICE_PROFILES,
  isSupportedVoice as isSupportedVoiceDsp,
  resolveVoiceProfile as resolveVoiceProfileDsp,
  resolveVoiceGender as resolveVoiceGenderDsp,
  runNormalFormResonator,
  runPoleZeroBranch,
  type SynthesisKnot,
  type SynthesisCurves,
  type SynthesizePlanOptions,
  type VoiceGender as DspVoiceGender,
  type VoiceProfile as DspVoiceProfile,
} from 'klatt-lf-synth/dsp';

import {
  sing,
  singToWav,
  compileSingingScore,
  parseSingingDsl,
  detectSingingLanguage,
  resolveEnglishNoteLyrics,
  resolveMandarinSingingLyrics,
  computeErhuaSingingSplit,
  buildSmoothDynamicsContour,
  buildSingingPitchContour,
  type SingingLanguage,
  type SingingStyle,
  type MandarinSingingToneMode,
  type SingingNote,
  type VocalScore,
  type SingResult,
  type SingToWavResult,
  type PitchSampleAtTime,
  type CompiledPitchContour,
} from 'klatt-lf-synth/singing';

import {
  encodeWav as encodeWavSub,
  groundTruthToTextGrid as toTextGridSub,
  groundTruthToTsv as toTsvSub,
  type WavEncodeOptions,
  type TextGridExportOptions,
  type TsvExportOptions,
} from 'klatt-lf-synth/export';

import {
  SUPPORTED_LANGUAGES,
  SUPPORTED_VOICES as FE_SUPPORTED_VOICES,
  VOICE_PROFILES as FE_VOICE_PROFILES,
  isSupportedVoice as isSupportedVoiceFe,
  resolveVoiceProfile as resolveVoiceProfileFe,
  resolveVoiceGender as resolveVoiceGenderFe,
  LANGUAGE_FRONTENDS,
  normalizeLanguageCode,
  detectLanguage,
  getLanguageFrontend,
  compileMandarinUtterance,
  parsePinyinSequence,
  convertArabicNumberToMandarin,
  registerHanziResolver,
  MANDARIN_NEUTRAL_TONE_WORDS,
  MANDARIN_VOWEL_FORMANTS,
  compileJapaneseUtterance,
  parseJapaneseSequence,
  registerJapaneseLexicon,
  clearJapaneseLexicon,
  getJapaneseLexicon,
  JAPANESE_VOWEL_FORMANTS,
  compileEnglishUtterance,
  parseEnglishSequence,
  registerEnglishG2P,
  clearEnglishG2P,
  getEnglishG2P,
  ENGLISH_LEXICON,
  ENGLISH_VOWEL_FORMANTS,
  type CompileMandarinResult,
  type CompileJapaneseResult,
  type CompileEnglishResult,
  type CompileMultilingualResult,
  type PhoneticsVoice,
  type VoiceGender as FeVoiceGender,
  type VoiceProfile as FeVoiceProfile,
} from 'klatt-lf-synth/frontends';

import {
  compileUtterance as compileZhSubpath,
  VOWEL_FORMANTS as ZH_FORMANTS_SUB,
  type MandarinCompileOverrides,
} from 'klatt-lf-synth/frontends/mandarin';

import {
  compileUtterance as compileJaSubpath,
  VOWEL_FORMANTS as JA_FORMANTS_SUB,
  type JapaneseCompileOverrides,
} from 'klatt-lf-synth/frontends/japanese';

import {
  compileUtterance as compileEnSubpath,
  VOWEL_FORMANTS as EN_FORMANTS_SUB,
  type EnglishCompileOverrides,
} from 'klatt-lf-synth/frontends/english';

import {
  LANGUAGE_PRESETS,
  getLanguagePresets,
  extractPresetInput,
  extractPresetDisplaySub,
  MANDARIN_PRESETS,
  JAPANESE_PRESETS,
  ENGLISH_PRESETS,
  SINGING_PRESETS as AGG_SINGING_PRESETS,
  getSingingPresets as getSingingPresetsFromAgg,
  getSingingPresetById as getSingingPresetByIdFromAgg,
  type SingingPresetItem as AggSingingPresetItem,
} from 'klatt-lf-synth/presets';

import { PRESETS as ZH_PRESETS_SUB } from 'klatt-lf-synth/presets/mandarin';
import { PRESETS as JA_PRESETS_SUB } from 'klatt-lf-synth/presets/japanese';
import { PRESETS as EN_PRESETS_SUB } from 'klatt-lf-synth/presets/english';
import {
  SINGING_PRESETS,
  SINGING_PRESETS_BY_LANG,
  SINGING_PRESET_GROUPS,
  MANDARIN_SINGING_PRESETS,
  JAPANESE_SINGING_PRESETS,
  ENGLISH_SINGING_PRESETS,
  getSingingPresets,
  getSingingPresetById,
  type SingingPresetCategory,
  type SingingPresetItem,
  type SingingPresetGroup,
  type SingingPresetsByLang,
} from 'klatt-lf-synth/presets/singing';

import {
  containsHanzi,
  resolveUtteranceInput,
  resolveUtteranceInputAsync,
  installHanziResolver,
  registerPinyinEngine,
  getPinyinEngine,
  loadPinyinEngineAsync,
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
  singAsync,
  disposeAudioRuntime,
  type AsyncSynthesisResult,
  type AsyncSingResult,
} from 'klatt-lf-synth/browser';

export async function verifyPublicApiTypes(): Promise<void> {
  const principles: Readonly<PhoneticsPrinciples> = DEFAULT_PRINCIPLES;
  const maxDur: number = MAX_SYNTH_DURATION_SEC;
  const langs: readonly PhoneticsLanguage[] = SUPPORTED_LANGUAGES;
  const voice: PhoneticsVoice = 'female';
  void principles;
  void maxDur;
  void langs;

  // 6 human voice voice profiles & profile registry across root, /dsp, and /frontends
  const allVoices: readonly PhoneticsVoice[] = [
    'female',
    'female_warm',
    'female_bright',
    'male',
    'male_bright',
    'male_deep',
  ];
  const voicesRoot: readonly PhoneticsVoice[] = SUPPORTED_VOICES;
  const voicesDsp: readonly PhoneticsVoice[] = DSP_SUPPORTED_VOICES;
  const voicesFe: readonly PhoneticsVoice[] = FE_SUPPORTED_VOICES;
  void voicesRoot;
  void voicesDsp;
  void voicesFe;
  void DSP_VOICE_PROFILES;
  void FE_VOICE_PROFILES;

  for (const v of allVoices) {
    const prof: VoiceProfile = VOICE_PROFILES[v];
    const dspProf: DspVoiceProfile = resolveVoiceProfileDsp(v);
    const feProf: FeVoiceProfile = resolveVoiceProfileFe(v);
    const rootProf: VoiceProfile = resolveVoiceProfile(v);
    const g1: VoiceGender = resolveVoiceGender(v);
    const g2: DspVoiceGender = resolveVoiceGenderDsp(v);
    const g3: FeVoiceGender = resolveVoiceGenderFe(v);
    const okRoot: boolean = isSupportedVoice(v);
    const okDsp: boolean = isSupportedVoiceDsp(v);
    const okFe: boolean = isSupportedVoiceFe(v);
    void prof;
    void dspProf;
    void feProf;
    void rootProf;
    void g1;
    void g2;
    void g3;
    void okRoot;
    void okDsp;
    void okFe;
  }

  // High-level one-liner API + export formatters
  const sOpts: SynthesizeOptions = { lang: 'auto', voice: 'female_warm', sampleRate: 24000 };
  const sRes: SynthesizeResult = synthesize('ni3 hao3', sOpts);
  const wavRes: SynthesizeToWavResult = synthesizeToWav('Hello world', {
    voice: 'male_deep',
    bitDepth: 16,
    dither: false,
    textGridOptions: { includeEventsTier: true },
    tsvOptions: { tier: 'phones', includeEmpty: false },
  });
  const wavOpts: WavEncodeOptions = { sampleRate: 24000, bitDepth: 32 };
  const tgOpts: TextGridExportOptions = { syllableTierName: 'words' };
  const tsvOpts: TsvExportOptions = { tier: 'units' };
  const wavBytes: Uint8Array = encodeWav(sRes.pcm, wavOpts);
  const wavBytes2: Uint8Array = encodeWavSub(sRes.pcm, wavOpts);
  const tgStr: string = groundTruthToTextGrid(sRes.groundTruth, tgOpts);
  const tgStr2: string = toTextGridSub(sRes.groundTruth, tgOpts);
  const tsvStr: string = groundTruthToTsv(sRes.groundTruth, tsvOpts);
  const tsvStr2: string = toTsvSub(sRes.groundTruth, tsvOpts);
  void wavRes;
  void wavBytes;
  void wavBytes2;
  void tgStr;
  void tgStr2;
  void tsvStr;
  void tsvStr2;

  // Mandarin compilation + Hanzi resolution + lexicalNeutralTone
  installHanziResolver();
  registerPinyinEngine(getPinyinEngine());
  await loadPinyinEngineAsync();
  const hasZh: boolean = containsHanzi('银行行长');
  const overridesMap: PolyphoneOverrideInput = new Map([[1, 'xing2']]);
  const resolved: UtteranceResolution = resolveUtteranceInput('银行行长', overridesMap);
  const resolvedAsync: UtteranceResolution = await resolveUtteranceInputAsync('东西', null);
  const zhOpts: MandarinCompileOverrides = {
    voice,
    speed: 1.0,
    toneSandhi: true,
    lexicalNeutralTone: false,
  };
  const zhRes: CompileMandarinResult = compileMandarinUtterance(resolved, zhOpts);
  const zhDirect: CompileMandarinResult = compileZhSubpath('ni3 hao3', { voice: 'female_bright' });
  const zhTokens = parsePinyinSequence('ba1 pa1');
  const numSyls = convertArabicNumberToMandarin('2026', { isYear: true });
  registerHanziResolver(null);
  void hasZh;
  void resolvedAsync;
  void zhDirect;
  void zhTokens;
  void numSyls;
  void MANDARIN_NEUTRAL_TONE_WORDS;
  void MANDARIN_VOWEL_FORMANTS;
  void ZH_FORMANTS_SUB;

  // Japanese & English frontends + pluggable lexicon / G2P hooks
  registerJapaneseLexicon((s) => (s.startsWith('東京') ? { kana: 'とうきょう', accent: 0, length: 2 } : null));
  void getJapaneseLexicon();
  clearJapaneseLexicon();
  const jaOpts: JapaneseCompileOverrides = { voice: 'female_bright', devoicing: true };
  const jaRes: CompileJapaneseResult = compileJapaneseUtterance('さくら', jaOpts);
  const jaDirect: CompileJapaneseResult = compileJaSubpath({ kana: 'さくら' }, { voice: 'male_bright' });
  const jaTokens = parseJapaneseSequence('こんにちは');
  void jaRes;
  void jaDirect;
  void jaTokens;
  void JAPANESE_VOWEL_FORMANTS;
  void JA_FORMANTS_SUB;

  registerEnglishG2P((w) => (w === 'klatt' ? 'K L AE1 T' : null));
  void getEnglishG2P();
  clearEnglishG2P();
  const enOpts: EnglishCompileOverrides = { voice: 'male_deep', votBiasMs: 5 };
  const enRes: CompileEnglishResult = compileEnglishUtterance('/ˈʃiːp / ˈʃɪp/', enOpts);
  const enDirect: CompileEnglishResult = compileEnSubpath('sheep / ship', { voice: 'female_warm' });
  const enTokens = parseEnglishSequence('SH IY1 P');
  void enRes;
  void enDirect;
  void enTokens;
  void ENGLISH_LEXICON;
  void ENGLISH_VOWEL_FORMANTS;
  void EN_FORMANTS_SUB;

  // Opt-in presets, practice banks & trilingual singing score presets (/presets & /presets/singing)
  const zhPresetPack = getLanguagePresets('zh');
  const presetInput: string = extractPresetInput(ENGLISH_PRESETS[0]!.items[0], 'en');
  const presetSub: string = extractPresetDisplaySub(ENGLISH_PRESETS[0]!.items[0], 'en');
  const zhSongs: readonly SingingPresetItem[] = getSingingPresets('zh');
  const molihua: SingingPresetItem | undefined = getSingingPresetById('zh_molihua');
  const molihuaAgg: AggSingingPresetItem | undefined = getSingingPresetByIdFromAgg('zh_molihua');
  const cat: SingingPresetCategory = zhSongs[0]!.category;
  const groups: readonly SingingPresetGroup[] = SINGING_PRESET_GROUPS;
  const byLang: SingingPresetsByLang = SINGING_PRESETS_BY_LANG;
  void LANGUAGE_PRESETS;
  void zhPresetPack;
  void presetInput;
  void presetSub;
  void MANDARIN_PRESETS;
  void JAPANESE_PRESETS;
  void ENGLISH_PRESETS;
  void ZH_PRESETS_SUB;
  void JA_PRESETS_SUB;
  void EN_PRESETS_SUB;
  void SINGING_PRESETS;
  void MANDARIN_SINGING_PRESETS;
  void JAPANESE_SINGING_PRESETS;
  void ENGLISH_SINGING_PRESETS;
  void AGG_SINGING_PRESETS;
  void getSingingPresetsFromAgg;
  void molihua;
  void molihuaAgg;
  void cat;
  void groups;
  void byLang;

  // Registry helpers & narrowed language frontend overloads
  const code: PhoneticsLanguage | null = normalizeLanguageCode('en-US');
  const detected: PhoneticsLanguage = detectLanguage('Hello world');
  const enFe = getLanguageFrontend('en');
  const enViaFe: CompileEnglishResult = enFe.compileUtterance('sheep');
  const multiRes: CompileMultilingualResult = compileMultilingualUtterance('さくら', {
    lang: 'auto',
    voice: 'male_bright',
  });
  void code;
  void detected;
  void enViaFe;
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

  // Browser WebAudio runtime + async speech & singing schedulers
  activateAudioRuntime();
  const playing: boolean = isPlaying();
  const gen: number = getPlayGeneration();
  const asyncOut: AsyncSynthesisResult = await synthesizeAsync('ba1', { lang: 'zh', voice: 'female_warm' }, { sampleRate: 24000 });
  const multiAsyncOut: AsyncSynthesisResult = await synthesizeMultilingualAsync('en', 'sheep', { voice: 'male_deep' });
  const asyncSingOut: AsyncSingResult = await singAsync('@bpm 88 @lang zh @tonemode ornamental G4/1 茉 A4/1^ 花', {
    voice: 'female_warm',
    sampleRate: 24000,
  });
  const played: boolean = await playPcm(asyncOut.pcm, asyncOut.sampleRate, (_p: boolean) => {});
  stop();
  disposeAudioRuntime();
  void playing;
  void gen;
  void multiAsyncOut;
  void asyncSingOut;
  void played;

  // Singing synthesis API (zh / ja / en, ornamental phrasing & root re-exports)
  const enLang: SingingLanguage = detectSingingLanguage([{ lyric: 'twinkle' }, { lyric: '+' }, { lyric: 'star' }]);
  const enResolved = resolveEnglishNoteLyrics(
    [{ pitch: 'C4', lyric: 'twinkle' }, { pitch: 'C4', lyric: '+' }],
    [60, 60]
  );
  const styleVal: SingingStyle = 'classical';
  const toneModeVal: MandarinSingingToneMode = 'ornamental';
  const expressiveNote: SingingNote = {
    pitch: 'G4',
    beats: 1.5,
    lyric: '月',
    ornament: true,
    sigh: true,
  };
  const scoreObj: VocalScore = parseSingingDsl('@bpm 90 @lang zh @tonemode ornamental G4/1 茉 A4/1^ 莉');
  const enScoreObj: VocalScore = parseSingingDsl('@bpm 96 @lang en C4/1 Twinkle C4/1 + G4/2 star');
  const singComp = compileSingingScore({ ...scoreObj, style: styleVal, toneMode: toneModeVal, notes: [expressiveNote] });
  const enSingComp = compileSingingScore(enScoreObj);
  const singOut: SingResult = sing(scoreObj, { voice: 'female', sampleRate: 24000 });
  const singWav: SingToWavResult = singToWav('@bpm 88 @lang ja A4/1 さ A4/1 く B4/2 ら');
  const rootSingOut: SingResult = singFromRoot(scoreObj);
  const rootSingWav: SingToWavResult = singToWavFromRoot(enScoreObj);
  const contour: CompiledPitchContour = buildSingingPitchContour(
    [{ beatTime: 0, endTime: 0.6, midi: 67, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced', lexicalTone: 2 }],
    0.6,
    'classical',
    true,
    'ornamental'
  );
  const sample0: PitchSampleAtTime = contour.sampleAt(0.1);
  void enLang;
  void enResolved;
  void singComp;
  void enSingComp;
  void singOut;
  void singWav;
  void rootSingOut;
  void rootSingWav;
  void sample0;
  void resolveMandarinSingingLyrics(['长', '-', '亭']);
  void computeErhuaSingingSplit(0.6);
  void buildSmoothDynamicsContour;

  // Negative type checks ensuring invalid voice, bitDepth, or decoupled presets fail typecheck
  // @ts-expect-error invalid voice literal must fail typecheck
  compileMandarinUtterance('ba1', { voice: 'robot' });

  // @ts-expect-error invalid voice literal must fail typecheck on English frontend
  compileEnglishUtterance('sheep', { voice: 'robot' });

  // @ts-expect-error invalid voice literal must fail typecheck on Japanese frontend
  compileJapaneseUtterance('さくら', { voice: 'robot' });

  // @ts-expect-error invalid WAV bitDepth literal must fail typecheck
  encodeWav(sRes.pcm, { bitDepth: 24 });

  // @ts-expect-error presets are decoupled from /frontends descriptor in v0.2.0+
  void enFe.presets;
}

// v0.4.1 zero-offset alignment & Japanese single-note moraic split type check
const _v041Aligned = sing(
  '@bpm 154\n@lang ja\n@leadsilence 0\n@tailsilence 0.16\nD4/0.5:せん F4/0.5:ぼん G4/0.75:ざ G4/0.75:く A4/2:ら',
  { leadSilenceSec: 0, tailSilenceSec: 0.16, autoDynamics: true, voice: 'female_bright', style: 'pop' }
);
void _v041Aligned;

// v0.4.2 speech backport type check
const maxSpeechDur: number = MAX_SPEECH_DURATION_SEC;
void maxSpeechDur;

// v0.5.0 Universal Tonal IPA & IPA Singing consumer type check
import {
  synthesizeIpa,
  synthesizeIpaToWav,
  compileIpaUtterance,
  parseIpaSequence,
  type CompileIpaResult,
  type SynthesizeIpaResult,
} from 'klatt-lf-synth/ipa';
import { resolveIpaVowelTarget } from 'klatt-lf-synth/frontends/ipa';
import { IPA_PRESETS, type IpaPresetGroup } from 'klatt-lf-synth/presets/ipa';

const ipaGroups: readonly IpaPresetGroup[] = IPA_PRESETS;
const ipaParsed = parseIpaSequence('/tɕin˥ tʰjɛn˥/');
const ipaComp: CompileIpaResult = compileIpaUtterance(ipaParsed, { voice: 'female', toneRangeSt: 11.0 });
const ipaSynth: SynthesizeIpaResult = synthesizeIpa('/ma˥˥ ma˧˥ ma˨˩˦ ma˥˩/');
const ipaWav = synthesizeIpaToWav('/sɪk˥ sɛk˧ sɪk˨/');
void ipaGroups;
void ipaComp;
void ipaSynth;
void ipaWav;
void resolveIpaVowelTarget;

// v0.5.1 Realtime Acoustic VoicePrint & Slice Cloning consumer type check
import {
  STUDIO_VOICE_PRINTS,
  VOICE_PRINT_BASE_SR,
  VOICE_PRINT_RESIDUAL_LEN,
  VOICE_PRINT_FIR_TAPS,
  VOICE_PRINT_GCI_PHASE,
  extractVoicePrint,
  resolveVoicePrint,
  adaptCavityFirToSampleRate,
  adaptVoicePrintCompileOverrides,
  type AdaptedVoicePrintCompileParams,
  type VoicePrint,
  type VoiceSliceInput,
  type ExtractVoicePrintOptions,
} from 'klatt-lf-synth/voiceprint';

const vpSlice: VoiceSliceInput = { pcm: new Float32Array(24000), sampleRate: 24000 };
const vpOpts: ExtractVoicePrintOptions = { id: 'custom', residualMix: 0.16, cavityMix: 1.0, flutterCents: 3.8 };
const customVp: VoicePrint = extractVoicePrint(vpSlice.pcm, vpSlice.sampleRate, vpOpts);
const resolvedVp: VoicePrint | null = resolveVoicePrint('female_warm', vpSlice);
const adaptedFir: Float32Array = adaptCavityFirToSampleRate(STUDIO_VOICE_PRINTS.female.cavityFir64, VOICE_PRINT_BASE_SR, 48000);
const clonedSpeech = synthesize('春风拂过江南水乡', { voice: 'female', voiceSlice: vpSlice, voicePrint: customVp });
void VOICE_PRINT_RESIDUAL_LEN;
void VOICE_PRINT_FIR_TAPS;
void VOICE_PRINT_GCI_PHASE;
void resolvedVp;
void adaptedFir;
void clonedSpeech;

const adaptedParams: AdaptedVoicePrintCompileParams = adaptVoicePrintCompileOverrides({}, vpSlice);
void adaptedParams;
