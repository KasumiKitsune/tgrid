/**
 * Phonetics Synth Lab — klatt-lf-synth v0.7.1 Dual-Delivery External-WASM Adapter
 *
 * Imports ONLY from `klatt-lf-synth/browser-wasm` and `klatt-lf-synth/klatt_lf_synth.wasm?url`
 * (NEVER importing Base64-inlined `klatt-lf-synth` or `klatt-lf-synth/browser`), keeping
 * standard Web, Tauri Desktop, and gzip-inlined Single-File Offline builds free of Base64 bloat.
 *
 * Provides:
 *  - Idempotent singleton `ensureKlattReady()` matching TGrid's `WebWasmBridge.ts` 3-target loader:
 *      1) `data:application/wasm+gzip;base64,...` -> native `DecompressionStream('gzip')`
 *      2) `data:application/wasm;base64,...` -> direct Base64 bytes -> `WebAssembly.compile`
 *      3) Standard HTTP / Tauri asset URL -> `WebAssembly.compileStreaming` with `fetch` fallback
 *      4) Node.js `file://` / filesystem path fallback for `node --test` unit suites
 *  - Static top-level-safe `VOICE_PROFILES`, `SUPPORTED_VOICES`, `DEFAULT_PRINCIPLES`,
 *    `VOWEL_FORMANTS`, `JAPANESE_VOWEL_FORMANTS`, `ENGLISH_VOWEL_FORMANTS`,
 *    `IPA_VOWEL_TABLE_FEMALE`, and `getLanguageFrontend()` so module evaluation NEVER crashes
 *    before async WASM initialization finishes.
 *  - Clean v0.5.1 -> v0.7.1 compatibility wrappers for Mandarin Hanzi alignment/polyphones,
 *    multilingual structured inputs, presets, VoicePrint APIs, and WebAudio audition controls.
 */

import {
  ALL_PHONETICS_LANGUAGES,
  MAX_SING_DURATION_SEC,
  MAX_SPEECH_DURATION_SEC,
  MAX_SYNTH_DURATION_SEC,
  SUPPORTED_LANGUAGES,
  SUPPORTED_VOICES,
  VOICE_PRINT_BASE_SR,
  VOICE_PRINT_FIR_TAPS,
  VOICE_PRINT_GCI_PHASE,
  VOICE_PRINT_RESIDUAL_LEN,
  activateAudioRuntime,
  compileIpaUtterance as wasmCompileIpaUtterance,
  compileMultilingualUtterance as wasmCompileMultilingualUtterance,
  detectLanguage as wasmDetectLanguage,
  disposeAudio,
  disposeAudioRuntime,
  extractPresetDisplaySub as wasmExtractPresetDisplaySub,
  extractVoicePrint as wasmExtractVoicePrint,
  getPlayGeneration,
  getPresets as wasmGetPresets,
  getStudioVoicePrint as wasmGetStudioVoicePrint,
  getStudioVoicePrints as wasmGetStudioVoicePrints,
  getSupportedVoices as wasmGetSupportedVoices,
  getVoiceProfiles as wasmGetVoiceProfiles,
  hanziToPinyin as wasmHanziToPinyin,
  init as wasmInit,
  initSync as wasmInitSync,
  isInitialized as wasmIsInitialized,
  isPlaying,
  isUniversalIpaString as wasmIsUniversalIpaString,
  playPcm,
  segmentCodeSwitchedUtterance as wasmSegmentCodeSwitchedUtterance,
  speak as wasmSpeak,
  stop,
  synthesize as wasmSynthesize,
  synthesizeAsync as wasmSynthesizeAsync,
  synthesizeFromPlan as wasmSynthesizeFromPlan,
  synthesizeIpa as wasmSynthesizeIpa,
  synthesizeIpaAsync as wasmSynthesizeIpaAsync,
  synthesizeMultilingualAsync as wasmSynthesizeMultilingualAsync,
  version as wasmVersion,
  xsampaToIpa as wasmXsampaToIpa,
} from 'klatt-lf-synth/browser-wasm';
import type {
  AsyncIpaSynthesisResult,
  AsyncSynthesisResult,
  CodeSwitchSpan,
  CompileIpaMeta,
  CompileIpaResult,
  CompileMultilingualMeta,
  CompileMultilingualResult,
  ConcaveCircumflexMode,
  ConsonantDescriptor,
  ExtractVoicePrintOptions,
  GroundTruth,
  GroundTruthEvent,
  GroundTruthPhone,
  GroundTruthSyllable,
  InitInput,
  IpaCompileOverrides as WasmIpaCompileOverrides,
  IpaSandhiMode,
  LanguagePresetPack,
  MultilingualCompileOverrides as WasmMultilingualCompileOverrides,
  MultilingualStructuredInput,
  NormalizedPresetGroup,
  PhoneticsLanguage,
  PhoneticsPrinciples,
  PhoneticsVoice,
  StopClosureInterval,
  SynthesisCurves,
  SynthesisKnot,
  SynthesisOutput,
  SynthesisPlan,
  SynthesizeIpaOptions as WasmSynthesizeIpaOptions,
  SynthesizeIpaResult,
  SynthesizeOptions as WasmSynthesizeOptions,
  SynthesizePlanOptions,
  SynthesizeResult,
  TargetGuide,
  TargetGuideSegment,
  ToneDiacriticMode,
  ToneNumberMode,
  VoiceGender,
  VoicePrint,
  VoiceProfile,
  VoiceSliceInput,
  VowelFormantShift,
} from 'klatt-lf-synth/browser-wasm';
import klattWasmUrl from 'klatt-lf-synth/klatt_lf_synth.wasm?url';
import {
  containsHanzi,
  formatResolutionForMandarinCompiler,
  getHanziResolver,
  parsePinyinSequence,
  type MandarinInputLike,
  type ParsedPinyinToken,
  type UtteranceResolution,
} from './hanziResolver';

export {
  ALL_PHONETICS_LANGUAGES,
  MAX_SING_DURATION_SEC,
  MAX_SPEECH_DURATION_SEC,
  MAX_SYNTH_DURATION_SEC,
  SUPPORTED_LANGUAGES,
  SUPPORTED_VOICES,
  VOICE_PRINT_BASE_SR,
  VOICE_PRINT_FIR_TAPS,
  VOICE_PRINT_GCI_PHASE,
  VOICE_PRINT_RESIDUAL_LEN,
  activateAudioRuntime,
  disposeAudio,
  disposeAudioRuntime,
  getPlayGeneration,
  isPlaying,
  playPcm,
  stop,
};

export type {
  AsyncIpaSynthesisResult,
  AsyncSynthesisResult,
  CodeSwitchSpan,
  CompileIpaMeta,
  CompileIpaResult,
  CompileMultilingualMeta,
  CompileMultilingualResult,
  ConcaveCircumflexMode,
  ConsonantDescriptor,
  ExtractVoicePrintOptions,
  GroundTruth,
  GroundTruthEvent,
  GroundTruthPhone,
  GroundTruthSyllable,
  IpaSandhiMode,
  LanguagePresetPack,
  MultilingualStructuredInput,
  NormalizedPresetGroup,
  PhoneticsLanguage,
  PhoneticsPrinciples,
  PhoneticsVoice,
  StopClosureInterval,
  SynthesisCurves,
  SynthesisKnot,
  SynthesisOutput,
  SynthesisPlan,
  SynthesizeIpaResult,
  SynthesizePlanOptions,
  SynthesizeResult,
  TargetGuide,
  TargetGuideSegment,
  ToneDiacriticMode,
  ToneNumberMode,
  VoiceGender,
  VoicePrint,
  VoiceProfile,
  VoiceSliceInput,
  VowelFormantShift,
};

// Widened v0.5.1/Rust-compatible types (Rust `klatt-ipa::IpaInputFormat` accepts `'auto' | 'ipa' | 'xsampa'`)
export type IpaInputFormat = 'auto' | 'ipa' | 'xsampa';
export type MandarinGroundTruth = GroundTruth;
export type JapaneseGroundTruth = GroundTruth;
export type EnglishGroundTruth = GroundTruth;
export type IpaGroundTruth = GroundTruth;
export type MultilingualGroundTruth = GroundTruth;
export type CompileMandarinResult = CompileMultilingualResult;
export type CompileJapaneseResult = CompileMultilingualResult;
export type CompileEnglishResult = CompileMultilingualResult;

export interface MultilingualCompileOverrides
  extends Omit<WasmMultilingualCompileOverrides, 'format' | 'noiseFloorDb'> {
  format?: IpaInputFormat;
  noiseFloorDb?: number | null;
}

export interface MandarinCompileOverrides extends MultilingualCompileOverrides {}
export interface JapaneseCompileOverrides extends MultilingualCompileOverrides {}
export interface EnglishCompileOverrides extends MultilingualCompileOverrides {}

export interface IpaCompileOverrides
  extends Omit<WasmIpaCompileOverrides, 'format' | 'noiseFloorDb'> {
  format?: IpaInputFormat;
  noiseFloorDb?: number | null;
  vowelFormantShift?: VowelFormantShift;
}

export interface SynthesizeOptions
  extends MultilingualCompileOverrides,
    SynthesizePlanOptions {}

export interface SynthesizeIpaOptions
  extends IpaCompileOverrides,
    SynthesizePlanOptions {}

export interface PresetLikeObject extends MultilingualStructuredInput {
  [key: string]: unknown;
}

export type MultilingualCompileInput =
  | string
  | PresetLikeObject
  | UtteranceResolution
  | MandarinInputLike;

export type MandarinPresetItem = MultilingualStructuredInput;
export type MandarinPresetGroup = NormalizedPresetGroup;
export type JapanesePresetItem = MultilingualStructuredInput;
export type JapanesePresetGroup = NormalizedPresetGroup;
export type EnglishPresetItem = MultilingualStructuredInput;
export type EnglishPresetGroup = NormalizedPresetGroup;
export type IpaPresetItem = MultilingualStructuredInput;
export type IpaPresetGroup = NormalizedPresetGroup;

export type ParsedIpaToken = Record<string, unknown>;
export type FormantQuad = readonly [number, number, number, number];
export type IpaVowelEntry = { readonly f: FormantQuad; readonly bw: FormantQuad };

export interface LanguageFrontendDescriptor {
  readonly lang: PhoneticsLanguage;
  readonly name: string;
  readonly shortLabel: string;
  readonly compileUtterance: (
    input: MultilingualCompileInput,
    overrides?: MultilingualCompileOverrides | null
  ) => CompileMultilingualResult;
  readonly parseSequence: (input: unknown) => Array<Record<string, unknown>>;
  readonly vowelFormants:
    | typeof VOWEL_FORMANTS
    | typeof JAPANESE_VOWEL_FORMANTS
    | typeof ENGLISH_VOWEL_FORMANTS
    | typeof IPA_VOWEL_TABLE_FEMALE;
}

export interface LanguageFrontendMap {
  readonly zh: LanguageFrontendDescriptor;
  readonly ja: LanguageFrontendDescriptor;
  readonly en: LanguageFrontendDescriptor;
  readonly ipa: LanguageFrontendDescriptor;
}

// ---------------------------------------------------------------------------
// 1. Static Top-Level-Safe Constants & Physiological Voice Profiles
//    (Zero WASM calls required at import / module evaluation time)
// ---------------------------------------------------------------------------

export const DEFAULT_PRINCIPLES: Readonly<PhoneticsPrinciples> = Object.freeze({
  openPhaseBreath: true,
  fastLandmarks: true,
  piriformNotch: true,
  unvoicedPostMix: true,
  eddyFlutter: true,
  allPassPhase: true,
  studioVoicePrint: true,
});

export const VOICE_PROFILES: Readonly<Record<PhoneticsVoice, VoiceProfile>> = Object.freeze({
  female: Object.freeze({
    id: 'female' as const,
    gender: 'female' as const,
    labelZh: '标准女声',
    labelEn: 'Female Reference',
    f0Scale: 1.0,
    f0SpanMul: 1.0,
    formantScale: [1.0, 1.0, 1.0, 1.0] as [number, number, number, number],
    highFormantScale: 1.0,
    bwScale: [1.0, 1.0, 1.0, 1.0] as [number, number, number, number],
    rdOffset: 0.0,
    chestBodyMul: 1.0,
    presenceDbOffset: 0.0,
    larynxCoupling: 0.019,
  }),
  female_warm: Object.freeze({
    id: 'female_warm' as const,
    gender: 'female' as const,
    labelZh: '低共振女声（女中音）',
    labelEn: 'Female Mezzo (Longer Tract)',
    f0Scale: 0.885,
    f0SpanMul: 0.94,
    formantScale: [0.952, 0.93, 0.952, 0.948] as [number, number, number, number],
    highFormantScale: 0.942,
    bwScale: [1.07, 1.1, 1.08, 1.06] as [number, number, number, number],
    rdOffset: 0.065,
    chestBodyMul: 1.13,
    presenceDbOffset: -0.95,
    larynxCoupling: 0.017,
  }),
  female_bright: Object.freeze({
    id: 'female_bright' as const,
    gender: 'female' as const,
    labelZh: '高共振女声（女高音）',
    labelEn: 'Female Soprano (Shorter Tract)',
    f0Scale: 1.13,
    f0SpanMul: 1.08,
    formantScale: [1.06, 1.072, 1.055, 1.058] as [number, number, number, number],
    highFormantScale: 1.065,
    bwScale: [0.95, 0.94, 0.95, 0.96] as [number, number, number, number],
    rdOffset: -0.032,
    chestBodyMul: 0.89,
    presenceDbOffset: 1.15,
    larynxCoupling: 0.023,
  }),
  male: Object.freeze({
    id: 'male' as const,
    gender: 'male' as const,
    labelZh: '标准男声',
    labelEn: 'Male Reference (Baritone)',
    f0Scale: 1.0,
    f0SpanMul: 1.0,
    formantScale: [1.0, 1.0, 1.0, 1.0] as [number, number, number, number],
    highFormantScale: 1.0,
    bwScale: [1.0, 1.0, 1.0, 1.0] as [number, number, number, number],
    rdOffset: 0.0,
    chestBodyMul: 1.0,
    presenceDbOffset: 0.0,
    larynxCoupling: 0.017,
  }),
  male_bright: Object.freeze({
    id: 'male_bright' as const,
    gender: 'male' as const,
    labelZh: '高音域男声（男高音）',
    labelEn: 'Male Tenor (Shorter Tract)',
    f0Scale: 1.17,
    f0SpanMul: 1.07,
    formantScale: [1.062, 1.058, 1.048, 1.045] as [number, number, number, number],
    highFormantScale: 1.05,
    bwScale: [0.95, 0.95, 0.96, 0.97] as [number, number, number, number],
    rdOffset: -0.028,
    chestBodyMul: 0.88,
    presenceDbOffset: 1.15,
    larynxCoupling: 0.021,
  }),
  male_deep: Object.freeze({
    id: 'male_deep' as const,
    gender: 'male' as const,
    labelZh: '低音域男声（男低音）',
    labelEn: 'Male Bass-Baritone (Longer Tract)',
    f0Scale: 0.83,
    f0SpanMul: 0.95,
    formantScale: [0.928, 0.946, 0.93, 0.936] as [number, number, number, number],
    highFormantScale: 0.932,
    bwScale: [1.06, 1.07, 1.03, 1.02] as [number, number, number, number],
    rdOffset: -0.055,
    chestBodyMul: 1.15,
    presenceDbOffset: 0.45,
    larynxCoupling: 0.015,
  }),
});

export function isSupportedVoice(voice: unknown): voice is PhoneticsVoice {
  return typeof voice === 'string' && Object.hasOwn(VOICE_PROFILES, voice);
}

export function resolveVoiceProfile(voice?: PhoneticsVoice | string | null): VoiceProfile {
  if (typeof voice === 'string' && Object.hasOwn(VOICE_PROFILES, voice)) {
    return VOICE_PROFILES[voice as PhoneticsVoice];
  }
  return VOICE_PROFILES.female;
}

export function resolveVoiceGender(voice?: PhoneticsVoice | string | null): VoiceGender {
  return resolveVoiceProfile(voice).gender;
}

// ---------------------------------------------------------------------------
// 2. Static Vowel Formant Tables (for 2D F1/F2 Vowel Quadrilateral Chart)
// ---------------------------------------------------------------------------

function frozenNullProto<T>(entries: Record<string, T>): Readonly<Record<string, T>> {
  return Object.freeze(Object.assign(Object.create(null) as Record<string, T>, entries));
}

export const VOWEL_FORMANTS: Readonly<
  Record<VoiceGender, Readonly<Record<string, FormantQuad>>>
> = Object.freeze({
  male: frozenNullProto<FormantQuad>({
    i:        [278, 2320, 3090, 3700],
    i_off:    [335, 2020, 2840, 3600],
    u:        [310,  700, 2420, 3440],
    u_off:    [365,  805, 2440, 3460],
    v:        [280, 1910, 2220, 3420],
    a_back:   [745, 1190, 2540, 3520],
    a_mid:    [750, 1310, 2560, 3540],
    a_front:  [725, 1460, 2610, 3560],
    o_round:  [420,  775, 2440, 3460],
    uo_o:     [460,  865, 2460, 3460],
    e_onset:  [385, 1060, 2510, 3490],
    e_mid:    [474, 1260, 2540, 3500],
    en_e:     [478, 1405, 2575, 3520],
    eng_e:    [486, 1150, 2495, 3480],
    eng_lab:  [474, 1055, 2465, 3460],
    ei_e:     [445, 1930, 2690, 3580],
    ui_e:     [430, 1760, 2620, 3550],
    ie_e:     [472, 1970, 2720, 3590],
    ve_e:     [480, 1835, 2580, 3540],
    ian_e:    [562, 1945, 2690, 3580],
    yuan_e:   [566, 1685, 2535, 3520],
    zhi_ir:   [332, 1660, 2140, 3400],
    zi_i:     [306, 1445, 2850, 3640],
    er_a:     [618, 1370, 1965, 3390],
    er_e:     [488, 1365, 1895, 3340],
    er_onset: [485, 1340, 1980, 3360],
    er_r:     [432, 1295, 1555, 3230],
    ou_o:     [445,  930, 2460, 3460],
    ou_u:     [365,  765, 2420, 3450],
    iu_o:     [385, 1180, 2480, 3470],
    ong_u:    [380,  805, 2435, 3460],
    ing_tr:   [432, 1390, 2510, 3500],
    n_coda:   [312, 1825, 2660, 3540],
    ng_coda:  [362, 1015, 2425, 3470],
  }),
  female: frozenNullProto<FormantQuad>({
    i:        [310, 2790, 3470, 4210],
    i_off:    [380, 2380, 3200, 4120],
    u:        [350,  775, 2700, 3960],
    u_off:    [410,  905, 2740, 3980],
    v:        [312, 2170, 2480, 3900],
    a_back:   [855, 1350, 2960, 4100],
    a_mid:    [860, 1490, 3000, 4120],
    a_front:  [830, 1660, 3060, 4140],
    o_round:  [480,  875, 2760, 3980],
    uo_o:     [525,  985, 2790, 4000],
    e_onset:  [435, 1190, 2870, 4040],
    e_mid:    [542, 1415, 2910, 4060],
    en_e:     [546, 1585, 2955, 4080],
    eng_e:    [554, 1285, 2855, 4020],
    eng_lab:  [538, 1175, 2815, 4000],
    ei_e:     [505, 2240, 3120, 4150],
    ui_e:     [485, 2020, 3020, 4100],
    ie_e:     [538, 2270, 3140, 4150],
    ve_e:     [546, 2095, 2930, 4080],
    ian_e:    [635, 2180, 3080, 4135],
    yuan_e:   [645, 1920, 2890, 4060],
    zhi_ir:   [368, 1930, 2470, 3880],
    zi_i:     [338, 1680, 3280, 4200],
    er_a:     [708, 1565, 2265, 3900],
    er_e:     [554, 1555, 2165, 3820],
    er_onset: [555, 1520, 2260, 3840],
    er_r:     [488, 1465, 1710, 3670],
    ou_o:     [505, 1060, 2790, 4000],
    ou_u:     [405,  855, 2730, 3970],
    iu_o:     [435, 1340, 2810, 4010],
    ong_u:    [422,  895, 2725, 3970],
    ing_tr:   [485, 1590, 2870, 4040],
    n_coda:   [346, 2080, 3040, 4080],
    ng_coda:  [400, 1130, 2715, 3970],
  }),
});

export const JAPANESE_VOWEL_FORMANTS: Readonly<
  Record<VoiceGender, Readonly<Record<string, FormantQuad>>>
> = Object.freeze({
  female: frozenNullProto<FormantQuad>({
    a:         [818, 1480, 2965, 4100],
    i:         [308, 2785, 3465, 4210],
    u:         [338, 1445, 2775, 3990],
    e:         [506, 2235, 3075, 4125],
    o:         [486,  955, 2795, 3995],
    u_coronal: [330, 1540, 2840, 4025],
    u_palatal: [324, 1715, 2940, 4065],
    a_palatal: [790, 1630, 3025, 4130],
    o_palatal: [478, 1090, 2835, 4015],
  }),
  male: frozenNullProto<FormantQuad>({
    a:         [712, 1280, 2560, 3540],
    i:         [275, 2315, 3085, 3700],
    u:         [302, 1235, 2405, 3470],
    e:         [448, 1905, 2665, 3575],
    o:         [428,  835, 2455, 3475],
    u_coronal: [294, 1310, 2460, 3505],
    u_palatal: [288, 1460, 2540, 3540],
    a_palatal: [688, 1410, 2610, 3565],
    o_palatal: [420,  950, 2490, 3495],
  }),
});

export const ENGLISH_VOWEL_FORMANTS: Readonly<
  Record<VoiceGender, Readonly<Record<string, FormantQuad>>>
> = Object.freeze({
  female: frozenNullProto<FormantQuad>({
    IY:  [286, 2860, 3510, 4230],
    UW:  [316,  850, 2650, 3950],
    AA:  [860, 1240, 2810, 4040],
    AO:  [635,  955, 2770, 3990],
    IH:  [448, 2145, 2960, 4085],
    EH:  [620, 2040, 2930, 4085],
    AE:  [875, 1910, 2890, 4075],
    AH:  [700, 1425, 2840, 4030],
    UH:  [478, 1205, 2740, 3980],
    AX:  [505, 1560, 2750, 3975],
    IX:  [428, 1960, 2880, 4035],
    ER:  [470, 1380, 1705, 3620],
    AXR: [490, 1435, 1805, 3660],
  }),
  male: frozenNullProto<FormantQuad>({
    IY:  [256, 2385, 3110, 3710],
    UW:  [280,  740, 2350, 3430],
    AA:  [740, 1090, 2490, 3510],
    AO:  [555,  840, 2460, 3470],
    IH:  [395, 1830, 2615, 3560],
    EH:  [540, 1735, 2570, 3545],
    AE:  [745, 1645, 2525, 3535],
    AH:  [610, 1220, 2510, 3500],
    UH:  [420, 1045, 2420, 3460],
    AX:  [458, 1385, 2435, 3460],
    IX:  [378, 1685, 2545, 3520],
    ER:  [416, 1205, 1495, 3190],
    AXR: [432, 1250, 1580, 3225],
  }),
});

function freezeIpaVowelTable(
  entries: Record<string, { readonly f: FormantQuad; readonly bw: FormantQuad }>
): Readonly<Record<string, IpaVowelEntry>> {
  const out: Record<string, IpaVowelEntry> = Object.create(null);
  for (const [k, v] of Object.entries(entries)) {
    out[k] = Object.freeze({
      f: Object.freeze([...v.f]) as unknown as FormantQuad,
      bw: Object.freeze([...v.bw]) as unknown as FormantQuad,
    });
  }
  return Object.freeze(out);
}

export const IPA_VOWEL_TABLE_FEMALE: Readonly<Record<string, IpaVowelEntry>> = freezeIpaVowelTable({
  i:     { f: [300, 2810, 3480, 4215], bw: [68,  98, 152, 220] },
  y:     { f: [308, 2140, 2480, 3900], bw: [70, 102, 146, 216] },
  ɨ:     { f: [326, 1780, 2860, 4030], bw: [70, 102, 148, 218] },
  ʉ:     { f: [330, 1480, 2620, 3940], bw: [70, 100, 146, 216] },
  ɯ:     { f: [342, 1280, 2740, 3980], bw: [72, 104, 148, 218] },
  'ɯᵝ':  { f: [338, 1445, 2775, 3990], bw: [70, 102, 148, 218] },
  u:     { f: [335,  785, 2680, 3955], bw: [70,  96, 146, 216] },
  ɪ:     { f: [435, 2220, 2980, 4090], bw: [74, 102, 150, 220] },
  ʏ:     { f: [440, 1790, 2560, 3930], bw: [74, 104, 148, 218] },
  ʊ:     { f: [455, 1060, 2720, 3975], bw: [74, 100, 148, 218] },
  e:     { f: [470, 2420, 3120, 4145], bw: [74, 102, 150, 220] },
  ᴇ:     { f: [548, 2250, 3040, 4120], bw: [76, 104, 150, 220] },
  ø:     { f: [475, 1840, 2540, 3935], bw: [75, 104, 148, 218] },
  ɘ:     { f: [478, 1660, 2820, 4010], bw: [75, 104, 148, 218] },
  ɵ:     { f: [482, 1360, 2640, 3950], bw: [75, 102, 146, 218] },
  ɤ:     { f: [485, 1340, 2850, 4030], bw: [76, 104, 148, 220] },
  o:     { f: [480,  885, 2760, 3980], bw: [74,  98, 148, 218] },
  ə:     { f: [515, 1560, 2760, 3980], bw: [76, 104, 148, 220] },
  ɚ:     { f: [495, 1445, 1785, 3660], bw: [76, 106, 156, 222] },
  ɛ:     { f: [625, 2080, 2950, 4090], bw: [78, 104, 150, 222] },
  œ:     { f: [630, 1670, 2580, 3950], bw: [78, 106, 148, 220] },
  ɜ:     { f: [618, 1580, 2810, 4015], bw: [78, 106, 148, 220] },
  ɞ:     { f: [622, 1330, 2640, 3960], bw: [78, 104, 148, 218] },
  ʌ:     { f: [640, 1320, 2830, 4025], bw: [80, 106, 150, 220] },
  ɔ:     { f: [630,  965, 2770, 3990], bw: [78, 102, 148, 220] },
  æ:     { f: [815, 1930, 2910, 4080], bw: [82, 106, 152, 222] },
  a:     { f: [845, 1680, 3040, 4135], bw: [84, 106, 152, 224] },
  ɶ:     { f: [835, 1460, 2710, 3985], bw: [84, 106, 150, 222] },
  ɐ:     { f: [755, 1540, 2860, 4045], bw: [80, 106, 150, 222] },
  ᴀ:     { f: [860, 1490, 3000, 4120], bw: [84, 106, 152, 224] },
  ɑ:     { f: [855, 1220, 2820, 4040], bw: [84, 108, 150, 222] },
  ɒ:     { f: [775, 1030, 2760, 3995], bw: [82, 104, 148, 220] },
  ɿ:     { f: [338, 1680, 3280, 4200], bw: [72, 104, 154, 222] },
  ʅ:     { f: [368, 1930, 2470, 3880], bw: [74, 106, 150, 218] },
  ʮ:     { f: [342, 1340, 2820, 3980], bw: [72, 102, 148, 218] },
  ʯ:     { f: [372, 1490, 2240, 3820], bw: [74, 104, 146, 216] },
});

// ---------------------------------------------------------------------------
// 3. Three-Target External/Gzip WASM Loader (`ensureKlattReady`)
// ---------------------------------------------------------------------------

interface NodeProcessLike {
  versions?: { node?: string };
  getBuiltinModule?: (id: string) => Record<string, unknown> | undefined;
}

function getNodeProcess(): NodeProcessLike | null {
  const proc = (globalThis as unknown as { process?: NodeProcessLike }).process;
  if (proc?.versions?.node && typeof proc.getBuiltinModule === 'function') {
    return proc;
  }
  return null;
}

function decodeDataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const gBuf = (globalThis as unknown as { Buffer?: { from: (s: string, enc: string) => Uint8Array } }).Buffer;
  if (typeof gBuf?.from === 'function') {
    const buf = gBuf.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function isGzipMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function gunzipBytesNative(gzBytes: Uint8Array): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === 'function') {
    const copy = new Uint8Array(gzBytes.byteLength);
    copy.set(gzBytes);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  }
  const proc = getNodeProcess();
  if (proc) {
    const zlib = proc.getBuiltinModule?.('node:zlib') as
      | { gunzipSync?: (buf: Uint8Array) => Uint8Array }
      | undefined;
    if (typeof zlib?.gunzipSync === 'function') {
      const out = zlib.gunzipSync(gzBytes);
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
    }
  }
  throw new Error('DecompressionStream("gzip") is unavailable in this runtime');
}

function readWasmBytesInNode(hintUrl?: string | URL | null): Uint8Array<ArrayBuffer> | null {
  const proc = getNodeProcess();
  if (!proc) return null;
  try {
    const fsMod = proc.getBuiltinModule?.('node:fs') as
      | { readFileSync?: (p: string) => Uint8Array; existsSync?: (p: string) => boolean }
      | undefined;
    const urlMod = proc.getBuiltinModule?.('node:url') as
      | { fileURLToPath?: (u: string | URL) => string }
      | undefined;
    if (typeof fsMod?.readFileSync !== 'function') return null;

    const tryPath = (candidate: string | null | undefined): Uint8Array<ArrayBuffer> | null => {
      if (!candidate) return null;
      let filePath = candidate.endsWith('?url') ? candidate.slice(0, -4) : candidate;
      if (filePath.startsWith('file://') && typeof urlMod?.fileURLToPath === 'function') {
        filePath = urlMod.fileURLToPath(filePath);
      }
      if (typeof fsMod.existsSync === 'function' && !fsMod.existsSync(filePath)) {
        return null;
      }
      const buf = fsMod.readFileSync!(filePath);
      const copy = new Uint8Array(buf.byteLength);
      copy.set(buf);
      return copy;
    };

    if (hintUrl) {
      const s = hintUrl instanceof URL ? hintUrl.href : String(hintUrl);
      if (!s.startsWith('http://') && !s.startsWith('https://') && !s.startsWith('data:')) {
        const direct = tryPath(s);
        if (direct) return direct;
      }
    }

    const modMod = proc.getBuiltinModule?.('node:module') as
      | { createRequire?: (u: string) => { resolve: (id: string) => string } }
      | undefined;
    if (typeof modMod?.createRequire === 'function') {
      const req = modMod.createRequire(import.meta.url);
      // Dynamic join prevents static bundler resolution of Node-only fallback
      const pkgAsset = ['klatt-lf-synth', 'klatt_lf_synth.wasm'].join('/');
      const resolvedPath = req.resolve(pkgAsset);
      const fromPkg = tryPath(resolvedPath);
      if (fromPkg) return fromPkg;
    }
  } catch {
    // Ignore Node fallback errors and allow normal error reporting
  }
  return null;
}

let klattInitPromise: Promise<void> | null = null;
const readyListeners = new Set<() => void>();

function notifyKlattReady(): void {
  for (const fn of Array.from(readyListeners)) {
    try {
      fn();
    } catch {
      // Never allow listener errors to disrupt WASM init
    }
  }
  readyListeners.clear();
}

export function isKlattReady(): boolean {
  return wasmIsInitialized();
}

export function onKlattReady(listener: () => void): () => void {
  if (wasmIsInitialized()) {
    listener();
    return () => {};
  }
  readyListeners.add(listener);
  return () => {
    readyListeners.delete(listener);
  };
}

async function doKlattInit(
  overrideSource?: InitInput | Uint8Array | ArrayBuffer | WebAssembly.Module | string | URL
): Promise<void> {
  if (wasmIsInitialized()) {
    notifyKlattReady();
    return;
  }

  // Direct pre-loaded bytes, WebAssembly.Module, Response, or Request
  if (
    overrideSource instanceof WebAssembly.Module ||
    (typeof Response === 'function' && overrideSource instanceof Response) ||
    (typeof Request === 'function' && overrideSource instanceof Request)
  ) {
    await wasmInit({ module_or_path: overrideSource });
    notifyKlattReady();
    return;
  }
  if (overrideSource instanceof ArrayBuffer || ArrayBuffer.isView(overrideSource)) {
    const u8 =
      overrideSource instanceof ArrayBuffer
        ? new Uint8Array(overrideSource)
        : new Uint8Array(overrideSource.buffer, overrideSource.byteOffset, overrideSource.byteLength);
    const rawBuf = isGzipMagic(u8)
      ? await gunzipBytesNative(u8)
      : u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    const mod =
      typeof WebAssembly.compile === 'function'
        ? await WebAssembly.compile(rawBuf as ArrayBuffer)
        : new Uint8Array(rawBuf as ArrayBuffer);
    await wasmInit({ module_or_path: mod });
    notifyKlattReady();
    return;
  }

  const rawUrl =
    overrideSource !== undefined && overrideSource !== null
      ? overrideSource instanceof URL
        ? overrideSource.href
        : String(overrideSource)
      : typeof klattWasmUrl === 'string'
        ? klattWasmUrl
        : String(klattWasmUrl ?? '');

  // Target 1 & 2: Single-file offline HTML mode (`data:application/wasm+gzip;base64,...` or plain `data:application/wasm;base64,...`)
  if (rawUrl.startsWith('data:')) {
    const decodedBytes = decodeDataUrlToBytes(rawUrl);
    const isGzipped =
      rawUrl.startsWith('data:application/wasm+gzip;base64,') || isGzipMagic(decodedBytes);
    const rawBuf = isGzipped
      ? await gunzipBytesNative(decodedBytes)
      : decodedBytes.buffer.slice(
          decodedBytes.byteOffset,
          decodedBytes.byteOffset + decodedBytes.byteLength
        );
    const mod =
      typeof WebAssembly.compile === 'function'
        ? await WebAssembly.compile(rawBuf as ArrayBuffer)
        : new Uint8Array(rawBuf as ArrayBuffer);
    await wasmInit({ module_or_path: mod });
    notifyKlattReady();
    return;
  }

  // Target 4: Node.js unit-test environment (`file://` URL or local filesystem path)
  if (getNodeProcess() && !rawUrl.startsWith('http://') && !rawUrl.startsWith('https://')) {
    const nodeBytes = readWasmBytesInNode(rawUrl);
    if (nodeBytes) {
      await wasmInit({ module_or_path: nodeBytes });
      notifyKlattReady();
      return;
    }
  }

  // Target 3: Standard Web / Vite Dev / Tauri Desktop URL streaming (exact WebWasmBridge.ts pattern)
  const fetchWasmBytes = async (): Promise<Uint8Array<ArrayBuffer>> => {
    const resp = await fetch(rawUrl);
    if (!resp.ok) {
      throw new Error(
        `Failed to fetch klatt-lf-synth WASM module: HTTP ${resp.status}${resp.statusText ? ` ${resp.statusText}` : ''}`
      );
    }
    return new Uint8Array(await resp.arrayBuffer());
  };

  const mod =
    typeof WebAssembly.compileStreaming === 'function'
      ? await WebAssembly.compileStreaming(fetch(rawUrl)).catch(() => fetchWasmBytes())
      : await fetchWasmBytes();

  await wasmInit({ module_or_path: mod });
  notifyKlattReady();
}

/**
 * Idempotent singleton initializer for the external `klatt_lf_synth.wasm` engine.
 * Safe to call concurrently; clears cached promise on failure so retries succeed cleanly.
 */
export function ensureKlattReady(
  overrideSource?: InitInput | Uint8Array | ArrayBuffer | WebAssembly.Module | string | URL
): Promise<void> {
  if (wasmIsInitialized()) {
    return Promise.resolve();
  }
  if (overrideSource !== undefined) {
    const p = doKlattInit(overrideSource).catch((err) => {
      if (klattInitPromise === p) klattInitPromise = null;
      throw err;
    });
    klattInitPromise = p;
    return p;
  }
  if (!klattInitPromise) {
    klattInitPromise = doKlattInit().catch((err) => {
      klattInitPromise = null;
      throw err;
    });
  }
  return klattInitPromise;
}

/**
 * Node-only synchronous fallback initializer so synchronous Node unit tests work
 * seamlessly even if called before `await ensureKlattReady()`. Complete no-op in browsers.
 */
function ensureKlattReadySyncIfNode(): void {
  if (wasmIsInitialized()) return;
  if (!getNodeProcess()) return;
  const bytes = readWasmBytesInNode(typeof klattWasmUrl === 'string' ? klattWasmUrl : null);
  if (bytes) {
    wasmInitSync({ module: bytes });
    notifyKlattReady();
  }
}

// ---------------------------------------------------------------------------
// 4. Language Normalization & Multilingual Input Normalization Helpers
// ---------------------------------------------------------------------------

const LANG_ALIASES: Readonly<Record<string, PhoneticsLanguage>> = frozenNullProto<PhoneticsLanguage>({
  zh: 'zh',
  'zh-cn': 'zh',
  'zh-hans': 'zh',
  'zh-hant': 'zh',
  cmn: 'zh',
  chinese: 'zh',
  mandarin: 'zh',
  ja: 'ja',
  'ja-jp': 'ja',
  jp: 'ja',
  jpn: 'ja',
  japanese: 'ja',
  en: 'en',
  'en-us': 'en',
  'en-gb': 'en',
  eng: 'en',
  english: 'en',
  ipa: 'ipa',
  xsampa: 'ipa',
  'x-sampa': 'ipa',
  phonetic: 'ipa',
});

const KANA_RE = /[\u3040-\u309F\u30A0-\u30FFー]/;

export function normalizeLanguageCode(lang?: string | null): PhoneticsLanguage | null {
  if (!lang || typeof lang !== 'string') return null;
  const key = lang.trim().toLowerCase();
  return Object.hasOwn(LANG_ALIASES, key) ? LANG_ALIASES[key]! : null;
}

function isUtteranceResolutionObj(val: unknown): val is UtteranceResolution {
  return (
    typeof val === 'object' &&
    val !== null &&
    Array.isArray((val as UtteranceResolution).items) &&
    typeof (val as UtteranceResolution).pinyin === 'string' &&
    typeof (val as UtteranceResolution).hasHanzi === 'boolean'
  );
}

function alignMandarinPinyinWithText(pinyinStr: string, displayText: string): string {
  const py = pinyinStr.trim();
  const txt = displayText.trim();
  if (!py || !txt || !containsHanzi(txt) || containsHanzi(py)) {
    return py;
  }
  const hanziChars = Array.from(txt).filter((ch) => containsHanzi(ch));
  if (hanziChars.length === 0) return py;

  const toks = parsePinyinSequence(py);
  const sylCount = toks.filter((t) => t.kind === 'syllable').length;
  if (sylCount !== hanziChars.length) {
    return py;
  }

  let hzIdx = 0;
  const parts: string[] = [];
  for (const tk of toks) {
    if (tk.kind === 'pause') {
      parts.push(tk.text || '/');
    } else if (tk.pinyin) {
      parts.push(`${hanziChars[hzIdx++]!}(${tk.pinyin})`);
    }
  }
  return parts.join(' ');
}

function isPureMandarinHanziForAuto(text: string): boolean {
  if (!containsHanzi(text)) return false;
  if (KANA_RE.test(text)) return false;
  if (/[A-Za-z]/.test(text)) return false;
  if (/[\/\[\]]/.test(text)) return false;
  return true;
}

function resolveMandarinStringWithActiveResolver(
  rawStr: string,
  lexicalNeutralTone?: boolean
): string {
  const trimmed = rawStr.trim();
  if (!trimmed || !containsHanzi(trimmed)) return trimmed;
  // Already contains explicit `汉(py)` inline annotations
  if (/[^\x00-\x7F][\(\[][a-zA-Z0-9:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ]+[\)\]]/.test(trimmed)) {
    return trimmed;
  }
  const resolver = getHanziResolver();
  if (!resolver) {
    // No external resolver registered -> let Rust klatt-mandarin built-in lexicon resolve it
    return trimmed;
  }
  const res = resolver(trimmed, { lexicalNeutralTone });
  if (!res) return trimmed;
  if (typeof res === 'string') return res.trim() || trimmed;
  if (isUtteranceResolutionObj(res)) {
    return formatResolutionForMandarinCompiler(res) || res.pinyin || trimmed;
  }
  return trimmed;
}

function prepareMultilingualCall(
  input: MultilingualCompileInput,
  overrides: MultilingualCompileOverrides | null | undefined,
  defaultLangMode: 'zh' | 'auto'
): {
  preparedInput: string;
  effectiveOverrides: MultilingualCompileOverrides;
} {
  const baseOv: MultilingualCompileOverrides = overrides ? { ...overrides } : {};
  const rawLangStr = typeof baseOv.lang === 'string' ? baseOv.lang.trim().toLowerCase() : '';
  const explicitLang = normalizeLanguageCode(rawLangStr);
  const isAutoOrMix = rawLangStr === 'auto' || rawLangStr === 'mix' || rawLangStr === 'mixed';
  const objLang =
    input && typeof input === 'object' && !Array.isArray(input) && typeof (input as PresetLikeObject).lang === 'string'
      ? normalizeLanguageCode((input as PresetLikeObject).lang)
      : null;

  const targetLang: PhoneticsLanguage | null =
    explicitLang ?? objLang ?? (isAutoOrMix ? null : defaultLangMode === 'zh' ? 'zh' : null);

  let inferredFormat = baseOv.format;
  let prepared = '';

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (targetLang === 'zh') {
      prepared = resolveMandarinStringWithActiveResolver(trimmed, baseOv.lexicalNeutralTone);
    } else if (targetLang === null && isPureMandarinHanziForAuto(trimmed)) {
      prepared = resolveMandarinStringWithActiveResolver(trimmed, baseOv.lexicalNeutralTone);
      if (getHanziResolver()) {
        baseOv.lang = 'zh';
      }
    } else {
      prepared = trimmed;
    }
  } else if (isUtteranceResolutionObj(input)) {
    prepared = input.hasHanzi
      ? formatResolutionForMandarinCompiler(input)
      : String(input.pinyin || input.raw || '').trim();
    if (!baseOv.lang) {
      baseOv.lang = 'zh';
    }
  } else if (input && typeof input === 'object') {
    const obj = input as PresetLikeObject;
    const strOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    const inp = strOf(obj.input);
    const py = strOf(obj.pinyin);
    const txt = strOf(obj.text);
    const kana = strOf(obj.kana);
    const romaji = strOf(obj.romaji);
    const ipa = strOf(obj.ipa);
    const xsampa = strOf(obj.xsampa);
    const arpabet = strOf(obj.arpabet);

    if (xsampa && !ipa && !inferredFormat) {
      inferredFormat = 'xsampa';
    }

    if (targetLang === 'ipa' || rawLangStr === 'xsampa' || rawLangStr === 'x-sampa') {
      prepared = inp || ipa || xsampa || py || txt;
    } else if (targetLang === 'ja') {
      prepared = inp || kana || romaji || py || txt;
    } else if (targetLang === 'en') {
      if (inp) {
        prepared = inp;
      } else if (py) {
        prepared = py;
      } else if (txt && !containsHanzi(txt) && !KANA_RE.test(txt)) {
        prepared = txt;
      } else {
        prepared = ipa || arpabet || txt;
      }
    } else {
      // Mandarin or auto
      const rawZh = inp || py || txt || kana || romaji || ipa || xsampa || arpabet;
      if (rawZh && containsHanzi(rawZh) && !KANA_RE.test(rawZh)) {
        prepared = resolveMandarinStringWithActiveResolver(rawZh, baseOv.lexicalNeutralTone);
      } else if (py && txt && containsHanzi(txt)) {
        prepared = alignMandarinPinyinWithText(py, txt);
      } else {
        prepared = rawZh;
      }
    }
  }

  if (inferredFormat && !baseOv.format) {
    baseOv.format = inferredFormat;
  }

  // Strip null `noiseFloorDb` (Rust Option<f64> accepts undefined/omitted cleanly)
  if (baseOv.noiseFloorDb === null) {
    delete baseOv.noiseFloorDb;
  }

  return { preparedInput: prepared, effectiveOverrides: baseOv };
}

// ---------------------------------------------------------------------------
// 5. Compilation, Synthesis & VoicePrint Wrappers
// ---------------------------------------------------------------------------

export function compileMultilingualUtterance(
  input: MultilingualCompileInput,
  overrides?: MultilingualCompileOverrides | null
): CompileMultilingualResult {
  ensureKlattReadySyncIfNode();
  const { preparedInput, effectiveOverrides } = prepareMultilingualCall(input, overrides, 'zh');
  return wasmCompileMultilingualUtterance(
    preparedInput,
    effectiveOverrides as WasmMultilingualCompileOverrides
  );
}

export function compileMandarinUtterance(
  input: MultilingualCompileInput,
  overrides?: MandarinCompileOverrides | null
): CompileMandarinResult {
  return compileMultilingualUtterance(input, { ...(overrides || {}), lang: 'zh' });
}

export function compileJapaneseUtterance(
  input: MultilingualCompileInput,
  overrides?: JapaneseCompileOverrides | null
): CompileJapaneseResult {
  return compileMultilingualUtterance(input, { ...(overrides || {}), lang: 'ja' });
}

export function compileEnglishUtterance(
  input: MultilingualCompileInput,
  overrides?: EnglishCompileOverrides | null
): CompileEnglishResult {
  return compileMultilingualUtterance(input, { ...(overrides || {}), lang: 'en' });
}

export function compileIpaUtterance(
  input: MultilingualCompileInput,
  overrides?: IpaCompileOverrides | null
): CompileIpaResult {
  ensureKlattReadySyncIfNode();
  const { preparedInput, effectiveOverrides } = prepareMultilingualCall(
    input,
    { ...(overrides || {}), lang: 'ipa' },
    'zh'
  );
  const ipaOv: Record<string, unknown> = { ...effectiveOverrides };
  if (overrides?.vowelFormantShift && !ipaOv.formantShift) {
    ipaOv.formantShift = overrides.vowelFormantShift;
  }
  return wasmCompileIpaUtterance(preparedInput, ipaOv as WasmIpaCompileOverrides);
}

export function synthesizeFromPlan(
  plan: SynthesisPlan,
  options?: SynthesizePlanOptions | null
): SynthesisOutput {
  ensureKlattReadySyncIfNode();
  return wasmSynthesizeFromPlan(plan, options ?? null);
}

export function synthesize(
  input: MultilingualCompileInput,
  options?: SynthesizeOptions | null
): SynthesizeResult {
  ensureKlattReadySyncIfNode();
  const { preparedInput, effectiveOverrides } = prepareMultilingualCall(input, options, 'auto');
  return wasmSynthesize(preparedInput, effectiveOverrides as WasmSynthesizeOptions);
}

export function speak(
  input: MultilingualCompileInput,
  options?: SynthesizeOptions | null
): SynthesizeResult {
  ensureKlattReadySyncIfNode();
  const { preparedInput, effectiveOverrides } = prepareMultilingualCall(input, options, 'auto');
  return wasmSpeak(preparedInput, effectiveOverrides as WasmSynthesizeOptions);
}

export function synthesizeIpa(
  input: MultilingualCompileInput,
  options?: SynthesizeIpaOptions | null
): SynthesizeIpaResult {
  ensureKlattReadySyncIfNode();
  const { preparedInput, effectiveOverrides } = prepareMultilingualCall(
    input,
    { ...(options || {}), lang: 'ipa' },
    'zh'
  );
  const ipaOpts: Record<string, unknown> = { ...effectiveOverrides };
  if (options?.vowelFormantShift && !ipaOpts.formantShift) {
    ipaOpts.formantShift = options.vowelFormantShift;
  }
  return wasmSynthesizeIpa(preparedInput, ipaOpts as WasmSynthesizeIpaOptions);
}

export async function synthesizeAsync(
  input: MultilingualCompileInput,
  overrides?: SynthesizeOptions | MultilingualCompileOverrides | null,
  options?: SynthesizePlanOptions | null
): Promise<AsyncSynthesisResult> {
  await ensureKlattReady();
  const { preparedInput, effectiveOverrides } = prepareMultilingualCall(input, overrides, 'auto');
  return wasmSynthesizeAsync(
    preparedInput,
    effectiveOverrides as WasmSynthesizeOptions | WasmMultilingualCompileOverrides | null,
    options ?? null
  );
}

export async function synthesizeMultilingualAsync(
  lang: PhoneticsLanguage | 'auto' | 'mix' | string,
  input: MultilingualCompileInput,
  overrides?: SynthesizeOptions | MultilingualCompileOverrides | null,
  options?: SynthesizePlanOptions | null
): Promise<AsyncSynthesisResult> {
  await ensureKlattReady();
  const { preparedInput, effectiveOverrides } = prepareMultilingualCall(
    input,
    { ...(overrides || {}), lang },
    'auto'
  );
  return wasmSynthesizeMultilingualAsync(
    effectiveOverrides.lang ?? lang,
    preparedInput,
    effectiveOverrides as WasmSynthesizeOptions | WasmMultilingualCompileOverrides | null,
    options ?? null
  );
}

export async function synthesizeIpaAsync(
  input: MultilingualCompileInput,
  overrides?: SynthesizeIpaOptions | IpaCompileOverrides | null,
  planOptions?: SynthesizePlanOptions | null
): Promise<AsyncIpaSynthesisResult> {
  await ensureKlattReady();
  const { preparedInput, effectiveOverrides } = prepareMultilingualCall(
    input,
    { ...(overrides || {}), lang: 'ipa' },
    'zh'
  );
  const ipaOv: Record<string, unknown> = { ...effectiveOverrides };
  if (overrides?.vowelFormantShift && !ipaOv.formantShift) {
    ipaOv.formantShift = overrides.vowelFormantShift;
  }
  return wasmSynthesizeIpaAsync(
    preparedInput,
    ipaOv as WasmIpaCompileOverrides | null,
    planOptions ?? null
  );
}

export function detectLanguage(
  input: MultilingualCompileInput | null | undefined,
  hint?: string | null
): PhoneticsLanguage {
  const normHint = normalizeLanguageCode(hint);
  if (normHint) return normHint;
  ensureKlattReadySyncIfNode();
  return wasmDetectLanguage(input as string | MultilingualStructuredInput | null | undefined, hint ?? null);
}

export function segmentCodeSwitchedUtterance(text: string): CodeSwitchSpan[] {
  ensureKlattReadySyncIfNode();
  return wasmSegmentCodeSwitchedUtterance(text);
}

export function hanziToPinyin(text: string): string {
  ensureKlattReadySyncIfNode();
  return wasmHanziToPinyin(text);
}

export function xsampaToIpa(xsampa: string): string {
  ensureKlattReadySyncIfNode();
  return wasmXsampaToIpa(xsampa);
}

export function isUniversalIpaString(text: string): boolean {
  ensureKlattReadySyncIfNode();
  return wasmIsUniversalIpaString(text);
}

export function extractVoicePrint(
  pcm: Float32Array | Float64Array | ArrayLike<number>,
  sampleRateOrOptions?: number | ExtractVoicePrintOptions | null,
  options?: ExtractVoicePrintOptions | null
): VoicePrint {
  ensureKlattReadySyncIfNode();
  return wasmExtractVoicePrint(pcm, sampleRateOrOptions ?? null, options ?? null);
}

export function getStudioVoicePrint(voice?: PhoneticsVoice | string | null): VoicePrint {
  ensureKlattReadySyncIfNode();
  return wasmGetStudioVoicePrint(voice ?? null);
}

export function getStudioVoicePrints(): Record<PhoneticsVoice, VoicePrint> {
  ensureKlattReadySyncIfNode();
  return wasmGetStudioVoicePrints();
}

export function getSupportedVoices(): PhoneticsVoice[] {
  if (!wasmIsInitialized()) {
    return [...SUPPORTED_VOICES];
  }
  return wasmGetSupportedVoices();
}

export function getVoiceProfiles(): VoiceProfile[] {
  if (!wasmIsInitialized()) {
    return SUPPORTED_VOICES.map((v) => VOICE_PROFILES[v]);
  }
  return wasmGetVoiceProfiles();
}

export function version(): string {
  ensureKlattReadySyncIfNode();
  return wasmVersion();
}

// ---------------------------------------------------------------------------
// 6. Lightweight Language Frontend Registry & Sequence Shims
// ---------------------------------------------------------------------------

function parseFallbackTokens(
  input: unknown,
  field: 'romaji' | 'ipa'
): Array<Record<string, unknown>> {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return [];
  const parts = raw
    .replace(/\s*\/\s*/g, ' / ')
    .split(/\s+/)
    .filter(Boolean);
  return parts.map((p) => (p === '/' ? { kind: 'pause' } : { kind: 'syllable', [field]: p }));
}

export function parseIpaSequence(input: unknown): ParsedIpaToken[] {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return [];
  ensureKlattReadySyncIfNode();
  if (wasmIsInitialized()) {
    try {
      return wasmCompileIpaUtterance(raw).tokens;
    } catch {
      // Fall through to lightweight split
    }
  }
  return parseFallbackTokens(raw, 'ipa');
}

function parseJapaneseSequenceShim(input: unknown): Array<Record<string, unknown>> {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return [];
  ensureKlattReadySyncIfNode();
  if (wasmIsInitialized()) {
    try {
      return wasmCompileMultilingualUtterance(raw, { lang: 'ja' }).tokens;
    } catch {
      // Fall through to lightweight split
    }
  }
  return parseFallbackTokens(raw, 'romaji');
}

function parseEnglishSequenceShim(input: unknown): Array<Record<string, unknown>> {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return [];
  ensureKlattReadySyncIfNode();
  if (wasmIsInitialized()) {
    try {
      return wasmCompileMultilingualUtterance(raw, { lang: 'en' }).tokens;
    } catch {
      // Fall through to lightweight split
    }
  }
  return parseFallbackTokens(raw, 'ipa');
}

export const LANGUAGE_FRONTENDS: LanguageFrontendMap = Object.freeze(
  Object.assign(Object.create(null) as LanguageFrontendMap, {
    zh: Object.freeze({
      lang: 'zh' as const,
      name: '普通话',
      shortLabel: '普通话',
      compileUtterance: compileMandarinUtterance,
      parseSequence: (input: unknown) =>
        parsePinyinSequence(input as MandarinInputLike) as unknown as Array<Record<string, unknown>>,
      vowelFormants: VOWEL_FORMANTS,
    }),
    ja: Object.freeze({
      lang: 'ja' as const,
      name: '日语',
      shortLabel: '日语',
      compileUtterance: compileJapaneseUtterance,
      parseSequence: parseJapaneseSequenceShim,
      vowelFormants: JAPANESE_VOWEL_FORMANTS,
    }),
    en: Object.freeze({
      lang: 'en' as const,
      name: '英语',
      shortLabel: '英语',
      compileUtterance: compileEnglishUtterance,
      parseSequence: parseEnglishSequenceShim,
      vowelFormants: ENGLISH_VOWEL_FORMANTS,
    }),
    ipa: Object.freeze({
      lang: 'ipa' as const,
      name: '国际音标',
      shortLabel: 'IPA',
      compileUtterance: compileIpaUtterance,
      parseSequence: parseIpaSequence,
      vowelFormants: IPA_VOWEL_TABLE_FEMALE,
    }),
  })
);

export function getLanguageFrontend<L extends PhoneticsLanguage>(lang: L): LanguageFrontendMap[L];
export function getLanguageFrontend(lang?: string | null): LanguageFrontendDescriptor;
export function getLanguageFrontend(lang: string | null = 'zh'): LanguageFrontendDescriptor {
  const code = normalizeLanguageCode(lang) || 'zh';
  return LANGUAGE_FRONTENDS[code];
}

// ---------------------------------------------------------------------------
// 7. Pedagogical Preset Helpers (WASM-Backed with Safe Pre-Init Fallbacks)
// ---------------------------------------------------------------------------

const LANG_DISPLAY_INFO: Readonly<Record<PhoneticsLanguage, { name: string; shortLabel: string }>> =
  Object.freeze({
    zh: { name: '普通话', shortLabel: '普通话' },
    ja: { name: '日语', shortLabel: '日语' },
    en: { name: '英语', shortLabel: '英语' },
    ipa: { name: '国际音标', shortLabel: 'IPA' },
  });

const presetPackCache = new Map<PhoneticsLanguage, LanguagePresetPack>();

function emptyPresetPack(lang: PhoneticsLanguage): LanguagePresetPack {
  const meta = LANG_DISPLAY_INFO[lang];
  return {
    lang,
    name: meta.name,
    shortLabel: meta.shortLabel,
    presets: [],
  };
}

export function getLanguagePresets(lang?: PhoneticsLanguage | string | null): LanguagePresetPack {
  const code = normalizeLanguageCode(lang) || 'zh';
  const cached = presetPackCache.get(code);
  if (cached) return cached;

  ensureKlattReadySyncIfNode();
  if (!wasmIsInitialized()) {
    return emptyPresetPack(code);
  }
  const pack = wasmGetPresets(code);
  presetPackCache.set(code, pack);
  return pack;
}

export function getPresets(lang: 'all' | '*'): Record<PhoneticsLanguage, LanguagePresetPack>;
export function getPresets(lang?: PhoneticsLanguage | string | null): LanguagePresetPack;
export function getPresets(
  lang?: PhoneticsLanguage | 'all' | '*' | string | null
): LanguagePresetPack | Record<PhoneticsLanguage, LanguagePresetPack> {
  if (lang === 'all' || lang === '*') {
    return getAllPresets();
  }
  return getLanguagePresets(lang);
}

export function getAllPresets(): Record<PhoneticsLanguage, LanguagePresetPack> {
  ensureKlattReadySyncIfNode();
  if (!wasmIsInitialized()) {
    return {
      zh: emptyPresetPack('zh'),
      ja: emptyPresetPack('ja'),
      en: emptyPresetPack('en'),
      ipa: emptyPresetPack('ipa'),
    };
  }
  const all = wasmGetPresets('all');
  for (const code of ALL_PHONETICS_LANGUAGES) {
    if (all[code]) {
      presetPackCache.set(code, all[code]);
    }
  }
  return all;
}

export function extractPresetInput(
  item: string | PresetLikeObject | null | undefined,
  lang: string | null = null
): string {
  if (typeof item === 'string') return item.trim();
  if (!item || typeof item !== 'object') return '';
  if (typeof item.input === 'string' && item.input.trim()) {
    return item.input.trim();
  }

  const code = normalizeLanguageCode(lang) || normalizeLanguageCode(item.lang);
  if (code === 'zh') {
    return String(item.pinyin || item.text || '').trim();
  }
  if (code === 'ja') {
    return String(item.kana || item.romaji || item.text || '').trim();
  }
  if (code === 'en') {
    const rawText = typeof item.text === 'string' ? item.text.trim() : '';
    if (rawText && !containsHanzi(rawText) && !KANA_RE.test(rawText)) {
      return rawText;
    }
    return String(item.ipa || item.arpabet || rawText || '').trim();
  }
  if (code === 'ipa') {
    return String(item.ipa || item.xsampa || item.text || '').trim();
  }

  return String(
    item.pinyin ||
      item.kana ||
      item.romaji ||
      item.xsampa ||
      item.ipa ||
      item.arpabet ||
      item.text ||
      ''
  ).trim();
}

export function extractPresetDisplaySub(
  item: PresetLikeObject | null | undefined,
  lang: string | null = null
): string {
  if (!item || typeof item !== 'object') return '';
  ensureKlattReadySyncIfNode();
  if (wasmIsInitialized()) {
    return wasmExtractPresetDisplaySub(item, lang ?? null);
  }

  // Safe pre-WASM-init fallback
  const code =
    normalizeLanguageCode(lang) ||
    normalizeLanguageCode(item.lang) ||
    (item.pinyin ? 'zh' : item.kana || item.romaji ? 'ja' : item.xsampa ? 'ipa' : 'zh');
  if (code === 'zh') {
    const py = String(item.pinyin || item.input || '').trim();
    const toks = parsePinyinSequence(py);
    const parts: string[] = [];
    for (const tk of toks) {
      if (tk.kind === 'pause') parts.push('/');
      else if (tk.marked) parts.push(tk.marked);
    }
    return parts.join(' ') || py;
  }
  if (code === 'ja') {
    return String(item.romaji || item.kana || item.input || '').trim();
  }
  if (code === 'en') {
    return String(item.ipa || item.arpabet || item.text || item.input || '').trim();
  }
  return String(item.ipa || item.xsampa || item.text || item.input || '').trim();
}
