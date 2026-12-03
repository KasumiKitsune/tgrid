/**
 * Phonetics Synth Lab — English Phonetics Frontend & Ground-Truth Compiler
 *
 * Zero-dependency ES Module providing:
 *  1. Three-layer input parser:
 *     - Standard IPA (/ʃiːp / ʃɪp/, /ˈθɪŋk / ˈðɪs/, /ˈlaɪt / ˈɹaɪt/, ˈ/ˌ/ː)
 *     - ARPAbet sequences (SH IY1 P / SH IH1 P, B AH0 N AE1 N AH0)
 *     - Curated ~340-word English phonetics teaching lexicon + morphophonemic
 *       inflection analyzer & lightweight fallback G2P (never throws on any input)
 *  2. High-precision American English dual-gender acoustic trajectories:
 *     - Four-way fricative place contrast: diffuse flat interdental /θ, ð/ vs
 *       labial-lowered /f, v/ vs crisp alveolar jet /s, z/ vs rounded /ʃ, ʒ/
 *     - True pitch-synchronous aerodynamic voiced fricatives (/ð, v, z, ʒ/)
 *     - Liquid triplet: deep-F3 bunched/retroflex /ɹ/ vs clear onset /l/ vs
 *       velarized dark coda [ɫ]
 *     - Positional stop allophones: stressed aspirated [pʰ, tʰ, kʰ] (62–82 ms),
 *       post-/s/ & weak-medial de-aspirated [p, t, k] (14–22 ms), voiced-bar
 *       /b, d, g/, context-adaptive velar pinch (/ŋ, k, ɡ/), cross-word C+V
 *       linking, and pre-fortis clipping (+38–44% vowel lengthening before voiced codas)
 *     - Tense/lax vowels, 5 dynamic diphthongs (/eɪ, aɪ, ɔɪ, aʊ, oʊ/), rhotics
 *       (/ɜ˞, ɚ/), schwa centralization (/ə/), and stress-timed H* L-L% prosody
 *  3. Strict T·Grid FRONTEND_CONTRACT compliance (seamless 0..duration coverage,
 *     zero "(闭)" labels, merged silences, exact boundaryCount, full lab overrides).
 */

const clamp = (v, lo, hi, fallback = lo) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return n < lo ? lo : n > hi ? hi : n;
};
const dbToLin = (db) => Math.pow(10.0, db / 20.0);

// ---------------------------------------------------------------------------
// 1. Dual-Gender English Vowel & Sonorant Coda Formant Table (F1, F2, F3, F4 Hz)
// ---------------------------------------------------------------------------

export const ENGLISH_VOWEL_FORMANTS = Object.freeze({
  female: Object.freeze(Object.assign(Object.create(null), {
    // Tense monophthongs (with subtle natural onglide/target pairs)
    IY_on:   [320, 2660, 3360, 4180],
    IY:      [290, 2840, 3490, 4220],
    UW_on:   [355, 1140, 2700, 3970],
    UW:      [320,  860, 2650, 3950],
    AA:      [855, 1245, 2810, 4040],
    AO:      [630,  955, 2770, 3990],

    // Lax monophthongs
    IH:      [445, 2120, 2950, 4080],
    IH_off:  [468, 1960, 2890, 4050],
    EH:      [615, 2030, 2920, 4080],
    AE:      [865, 1875, 2880, 4070],
    AE_off:  [825, 1760, 2840, 4050],
    AH:      [695, 1420, 2840, 4030],
    UH:      [475, 1210, 2740, 3980],

    // Unstressed reduced central schwa & weak high-front
    AX:      [510, 1550, 2740, 3970],
    IX:      [430, 1940, 2870, 4030],

    // Rhotic vowels (/ɜ˞/ stressed, /ɚ/ unstressed)
    ER_on:   [520, 1510, 2040, 3730],
    ER:      [480, 1430, 1800, 3660],
    AXR:     [495, 1465, 1890, 3690],

    // Five major diphthongs (/eɪ, aɪ, ɔɪ, aʊ, oʊ/)
    EY_1:    [515, 2210, 3040, 4120],
    EY_2:    [345, 2690, 3370, 4190],
    AY_1:    [855, 1480, 2910, 4080],
    AY_2:    [380, 2490, 3230, 4150],
    OY_1:    [595,  960, 2760, 3980],
    OY_2:    [375, 2460, 3210, 4140],
    AW_1:    [850, 1520, 2890, 4060],
    AW_2:    [408,  935, 2710, 3970],
    OW_1:    [535, 1140, 2790, 4000],
    OW_2:    [368,  850, 2690, 3960],

    // Liquid & nasal dorsal/coronal reference targets
    R_LOCUS:    [340, 1260, 1820, 3680],
    L_CLEAR:    [315, 1480, 3040, 4100],
    L_DARK:     [395,  975, 2940, 4040],
    M_CODA:     [310, 1160, 2560, 3940],
    N_CODA:     [340, 1920, 2960, 4060],
    NG_FRONT:   [365, 2060, 2420, 3980],
    NG_BACK:    [385, 1140, 2560, 3960],
  })),

  male: Object.freeze(Object.assign(Object.create(null), {
    // Tense monophthongs
    IY_on:   [282, 2230, 2990, 3660],
    IY:      [260, 2365, 3095, 3700],
    UW_on:   [312,  970, 2390, 3450],
    UW:      [284,  750, 2350, 3430],
    AA:      [735, 1090, 2490, 3510],
    AO:      [552,  840, 2460, 3470],

    // Lax monophthongs
    IH:      [392, 1805, 2605, 3555],
    IH_off:  [412, 1670, 2555, 3525],
    EH:      [535, 1720, 2560, 3540],
    AE:      [735, 1615, 2510, 3530],
    AE_off:  [705, 1520, 2480, 3510],
    AH:      [605, 1215, 2510, 3500],
    UH:      [418, 1050, 2420, 3460],

    // Unstressed reduced central schwa & weak high-front
    AX:      [462, 1375, 2430, 3455],
    IX:      [380, 1670, 2535, 3515],

    // Rhotic vowels (/ɜ˞/ stressed, /ɚ/ unstressed)
    ER_on:   [455, 1310, 1770, 3290],
    ER:      [425, 1245, 1570, 3220],
    AXR:     [438, 1275, 1645, 3250],

    // Five major diphthongs (/eɪ, aɪ, ɔɪ, aʊ, oʊ/)
    EY_1:    [450, 1910, 2680, 3580],
    EY_2:    [305, 2270, 2975, 3660],
    AY_1:    [740, 1270, 2540, 3540],
    AY_2:    [335, 2100, 2865, 3620],
    OY_1:    [520,  845, 2450, 3470],
    OY_2:    [330, 2080, 2845, 3610],
    AW_1:    [735, 1300, 2530, 3520],
    AW_2:    [358,  810, 2410, 3450],
    OW_1:    [465,  980, 2460, 3470],
    OW_2:    [325,  745, 2400, 3440],

    // Liquid & nasal dorsal/coronal reference targets
    R_LOCUS:    [295, 1085, 1580, 3180],
    L_CLEAR:    [275, 1260, 2620, 3560],
    L_DARK:     [345,  835, 2540, 3480],
    M_CODA:     [272, 1000, 2280, 3440],
    N_CODA:     [298, 1640, 2600, 3530],
    NG_FRONT:   [318, 1760, 2110, 3470],
    NG_BACK:    [338,  980, 2260, 3450],
  })),
});

export const VOWEL_FORMANTS = ENGLISH_VOWEL_FORMANTS;

const VOWEL_DEFS = Object.freeze(Object.assign(Object.create(null), {
  IY:  { ipa: 'iː', baseSec: 0.178, tense: true,  segs: [{ k: 'IY_on', w: 0.32 }, { k: 'IY', w: 0.68 }] },
  IH:  { ipa: 'ɪ',  baseSec: 0.104, tense: false, segs: [{ k: 'IH', w: 0.72 }, { k: 'IH_off', w: 0.28 }] },
  EH:  { ipa: 'ɛ',  baseSec: 0.122, tense: false, segs: [{ k: 'EH', w: 1.0 }] },
  AE:  { ipa: 'æ',  baseSec: 0.160, tense: false, segs: [{ k: 'AE', w: 0.72 }, { k: 'AE_off', w: 0.28 }] },
  AA:  { ipa: 'ɑː', baseSec: 0.170, tense: true,  segs: [{ k: 'AA', w: 1.0 }] },
  AO:  { ipa: 'ɔː', baseSec: 0.170, tense: true,  segs: [{ k: 'AO', w: 1.0 }] },
  AH:  { ipa: 'ʌ',  baseSec: 0.118, tense: false, segs: [{ k: 'AH', w: 1.0 }] },
  UH:  { ipa: 'ʊ',  baseSec: 0.106, tense: false, segs: [{ k: 'UH', w: 1.0 }] },
  UW:  { ipa: 'uː', baseSec: 0.174, tense: true,  segs: [{ k: 'UW_on', w: 0.30 }, { k: 'UW', w: 0.70 }] },
  AX:  { ipa: 'ə',  baseSec: 0.072, tense: false, reduced: true, segs: [{ k: 'AX', w: 1.0 }] },
  IX:  { ipa: 'ɨ',  baseSec: 0.074, tense: false, reduced: true, segs: [{ k: 'IX', w: 1.0 }] },
  ER:  { ipa: 'ɜ˞', baseSec: 0.176, tense: true,  rhotic: true, segs: [{ k: 'ER_on', w: 0.32 }, { k: 'ER', w: 0.68 }] },
  AXR: { ipa: 'ɚ',  baseSec: 0.088, tense: false, reduced: true, rhotic: true, segs: [{ k: 'AXR', w: 1.0 }] },
  EY:  { ipa: 'eɪ', baseSec: 0.186, tense: true,  diphthong: true, segs: [{ k: 'EY_1', w: 0.50 }, { k: 'EY_2', w: 0.50 }] },
  AY:  { ipa: 'aɪ', baseSec: 0.198, tense: true,  diphthong: true, segs: [{ k: 'AY_1', w: 0.52 }, { k: 'AY_2', w: 0.48 }] },
  OY:  { ipa: 'ɔɪ', baseSec: 0.200, tense: true,  diphthong: true, segs: [{ k: 'OY_1', w: 0.50 }, { k: 'OY_2', w: 0.50 }] },
  AW:  { ipa: 'aʊ', baseSec: 0.198, tense: true,  diphthong: true, segs: [{ k: 'AW_1', w: 0.52 }, { k: 'AW_2', w: 0.48 }] },
  OW:  { ipa: 'oʊ', baseSec: 0.188, tense: true,  diphthong: true, segs: [{ k: 'OW_1', w: 0.48 }, { k: 'OW_2', w: 0.52 }] },
}));

// ---------------------------------------------------------------------------
// 2. English Consonant Acoustic Specifications (Female Base; Scaled for Male)
// ---------------------------------------------------------------------------

const CONSONANT_SPECS = Object.freeze(Object.assign(Object.create(null), {
  // Voiceless aspirated stops (stressed onset: VOT 67–76 ms)
  P_ASP: {
    kind: 'stop_asp',
    ipa: 'pʰ',
    voiced: false,
    obstruent: true,
    closureSec: 0.052,
    burstSec: 0.008,
    fricSec: 0.020,
    aspSec: 0.040, // total VOT = 8 + 20 + 40 = 68 ms
    ahLevel: 0.52,
    locusF: [260,  960, 2580, 3920],
    locusM: [224,  820, 2240, 3420],
    bp: [420, 3500],
    peaks: [920, 1920],
    bw: [360, 620],
    hpStages: 1,
    softLpHz: 3600,
    stepMix: 0.40,
    burstAmp: 0.330,
    fricAmp: dbToLin(-22.2),
    onsetRd: 1.12,
    locusWeight: 0.44,
    transSec: 0.038,
  },
  T_ASP: {
    kind: 'stop_asp',
    ipa: 'tʰ',
    voiced: false,
    obstruent: true,
    closureSec: 0.050,
    burstSec: 0.007,
    fricSec: 0.018,
    aspSec: 0.047, // total VOT = 7 + 18 + 47 = 72 ms
    ahLevel: 0.60,
    locusF: [275, 1980, 3020, 4080],
    locusM: [238, 1700, 2600, 3540],
    bp: [2250, 7100],
    peaks: [3750, 5500],
    bw: [420, 720],
    hpStages: 2,
    softLpHz: 7700,
    stepMix: 0.22,
    burstAmp: 0.323,
    fricAmp: dbToLin(-23.6),
    onsetRd: 1.10,
    locusWeight: 0.46,
    transSec: 0.038,
  },
  K_ASP: {
    kind: 'stop_asp',
    ipa: 'kʰ',
    voiced: false,
    obstruent: true,
    velar: true,
    closureSec: 0.050,
    burstSec: 0.009,
    fricSec: 0.019,
    aspSec: 0.048, // total VOT = 9 + 19 + 48 = 76 ms
    ahLevel: 0.60,
    locusF: [295, 1720, 2540, 3960],
    locusM: [255, 1460, 2200, 3460],
    bp: [1050, 4600],
    peaks: [1760, 3050],
    bw: [260, 500],
    hpStages: 1,
    softLpHz: 4800,
    stepMix: 0.30,
    burstAmp: 0.323,
    fricAmp: dbToLin(-23.2),
    onsetRd: 1.10,
    locusWeight: 0.48,
    transSec: 0.042,
  },

  // Voiceless unaspirated stops (post-/s/ clusters & weak non-initial medial: VOT 15–20 ms)
  P_UNASP: {
    kind: 'stop_unasp',
    ipa: 'p',
    voiced: false,
    obstruent: true,
    closureSec: 0.044,
    burstSec: 0.008,
    votSec: 0.016,
    locusF: [245, 940, 2560, 3920],
    locusM: [212, 805, 2220, 3420],
    bp: [350, 2950],
    peaks: [860, 1840],
    bw: [310, 530],
    hpStages: 1,
    softLpHz: 3300,
    stepMix: 0.44,
    burstAmp: 0.290,
    onsetRd: 0.94,
    locusWeight: 0.74,
    transSec: 0.042,
  },
  T_UNASP: {
    kind: 'stop_unasp',
    ipa: 't',
    voiced: false,
    obstruent: true,
    closureSec: 0.040,
    burstSec: 0.007,
    votSec: 0.018,
    locusF: [260, 1980, 3020, 4080],
    locusM: [226, 1700, 2600, 3540],
    bp: [2150, 6900],
    peaks: [3650, 5300],
    bw: [390, 680],
    hpStages: 2,
    softLpHz: 7500,
    stepMix: 0.22,
    burstAmp: 0.290,
    onsetRd: 0.94,
    locusWeight: 0.72,
    transSec: 0.040,
  },
  K_UNASP: {
    kind: 'stop_unasp',
    ipa: 'k',
    voiced: false,
    obstruent: true,
    velar: true,
    closureSec: 0.044,
    burstSec: 0.009,
    votSec: 0.020,
    locusF: [275, 1720, 2540, 3960],
    locusM: [240, 1460, 2200, 3460],
    bp: [1020, 4400],
    peaks: [1720, 2980],
    bw: [240, 480],
    hpStages: 1,
    softLpHz: 4600,
    stepMix: 0.32,
    burstAmp: 0.304,
    onsetRd: 0.95,
    locusWeight: 0.74,
    transSec: 0.044,
  },

  // Voiced stops (rich neck-wall voice bar + gentle lenis release + strong upward F1/F2 locus)
  B: {
    kind: 'stop_voiced',
    ipa: 'b',
    voiced: true,
    obstruent: true,
    closureSec: 0.052,
    burstSec: 0.0065,
    votSec: 0.010,
    locusF: [215, 890, 2540, 3900],
    locusM: [186, 760, 2200, 3410],
    bp: [300, 2400],
    peaks: [740, 1600],
    bw: [320, 540],
    hpStages: 1,
    softLpHz: 2700,
    stepMix: 0.36,
    burstAmp: 0.165,
    onsetRd: 0.90,
    locusWeight: 0.86,
    transSec: 0.050,
  },
  D: {
    kind: 'stop_voiced',
    ipa: 'd',
    voiced: true,
    obstruent: true,
    closureSec: 0.048,
    burstSec: 0.0065,
    votSec: 0.011,
    locusF: [230, 1960, 3000, 4060],
    locusM: [198, 1680, 2590, 3530],
    bp: [1900, 6000],
    peaks: [3300, 4850],
    bw: [400, 700],
    hpStages: 2,
    softLpHz: 6500,
    stepMix: 0.20,
    burstAmp: 0.178,
    onsetRd: 0.90,
    locusWeight: 0.82,
    transSec: 0.048,
  },
  G: {
    kind: 'stop_voiced',
    ipa: 'ɡ',
    voiced: true,
    obstruent: true,
    velar: true,
    closureSec: 0.050,
    burstSec: 0.008,
    votSec: 0.013,
    locusF: [245, 1720, 2520, 3940],
    locusM: [212, 1460, 2180, 3440],
    bp: [900, 3950],
    peaks: [1620, 2820],
    bw: [240, 460],
    hpStages: 1,
    softLpHz: 4200,
    stepMix: 0.28,
    burstAmp: 0.191,
    onsetRd: 0.91,
    locusWeight: 0.82,
    transSec: 0.050,
  },

  // Postalveolar affricates (/tʃ/, /dʒ/)
  CH: {
    kind: 'affricate_voiceless',
    ipa: 'tʃ',
    voiced: false,
    obstruent: true,
    sibilant: true,
    closureSec: 0.045,
    fricSec: 0.052,
    aspSec: 0.024,
    ahLevel: 0.40,
    locusF: [320, 1980, 2520, 3920],
    locusM: [275, 1690, 2190, 3430],
    bp: [2100, 6700],
    zeroHz: 1580,
    peaks: [2920, 4520],
    bw: [720, 1100],
    w1: 0.48,
    w2: 0.30,
    jetMix: 0.26,
    jetLow: 2420,
    jetShelfDb: -0.6,
    earDipDb: -3.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 7100,
    fricAmp: dbToLin(-18.2),
    onsetRd: 1.10,
    locusWeight: 0.58,
    transSec: 0.042,
  },
  JH: {
    kind: 'affricate_voiced',
    ipa: 'dʒ',
    voiced: true,
    obstruent: true,
    sibilant: true,
    closureSec: 0.042,
    fricSec: 0.046,
    locusF: [285, 1960, 2500, 3900],
    locusM: [248, 1680, 2170, 3410],
    bp: [2050, 6500],
    zeroHz: 1550,
    peaks: [2860, 4420],
    bw: [740, 1120],
    w1: 0.48,
    w2: 0.30,
    jetMix: 0.26,
    jetLow: 2380,
    jetShelfDb: -0.8,
    earDipDb: -3.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 6900,
    voiceMod: 0.84,
    fricAmp: dbToLin(-20.6),
    onsetRd: 0.95,
    locusWeight: 0.68,
    transSec: 0.044,
  },

  // Four-way fricative place contrast:
  // 1) Interdental /θ, ð/: broadband flat diffuse airflow (1550-9600 Hz, CVR ~ -24.4 dB) + F2 ~1780 Hz
  TH: {
    kind: 'fricative',
    ipa: 'θ',
    voiced: false,
    obstruent: true,
    sibilant: false,
    fricSec: 0.096,
    ahRelease: 0.08,
    locusF: [308, 1785, 2870, 4040],
    locusM: [266, 1525, 2495, 3520],
    bp: [1580, 9600],
    peaks: [3100, 6900],
    bw: [1600, 2600],
    w1: 0.18,
    w2: 0.20,
    jetMix: 0.66,
    jetLow: 2200,
    jetShelfDb: 2.4,
    earDipDb: -2.6,
    hpStages: 1,
    lpStages: 1,
    softLpHz: 9700,
    fricAmp: dbToLin(-23.4),
    onsetRd: 1.08,
    locusWeight: 0.74,
    transSec: 0.048,
  },
  DH: {
    kind: 'fricative',
    ipa: 'ð',
    voiced: true,
    obstruent: true,
    sibilant: false,
    fricSec: 0.064,
    locusF: [272, 1765, 2855, 4020],
    locusM: [238, 1505, 2480, 3500],
    bp: [1500, 8600],
    peaks: [2900, 6300],
    bw: [1500, 2450],
    w1: 0.20,
    w2: 0.20,
    jetMix: 0.64,
    jetLow: 1850,
    jetShelfDb: 1.4,
    earDipDb: -2.6,
    hpStages: 1,
    lpStages: 1,
    softLpHz: 8800,
    voiceMod: 0.85,
    fricAmp: dbToLin(-25.2),
    onsetRd: 0.95,
    locusWeight: 0.78,
    transSec: 0.046,
  },

  // 2) Labiodental /f, v/: darker mid-low diffuse airflow + strong labial downward F2 (~1070 Hz)
  F: {
    kind: 'fricative',
    ipa: 'f',
    voiced: false,
    obstruent: true,
    sibilant: false,
    fricSec: 0.088,
    ahRelease: 0.08,
    locusF: [302, 1070, 2550, 3920],
    locusM: [260,  915, 2220, 3430],
    bp: [960, 4900],
    peaks: [1520, 3350],
    bw: [1100, 1800],
    w1: 0.36,
    w2: 0.26,
    jetMix: 0.42,
    jetLow: 1120,
    jetShelfDb: -2.2,
    earDipDb: -2.4,
    hpStages: 1,
    lpStages: 2,
    softLpHz: 4950,
    fricAmp: dbToLin(-23.4),
    onsetRd: 1.10,
    locusWeight: 0.80,
    transSec: 0.052,
  },
  V: {
    kind: 'fricative',
    ipa: 'v',
    voiced: true,
    obstruent: true,
    sibilant: false,
    fricSec: 0.070,
    locusF: [272, 1060, 2540, 3900],
    locusM: [238,  910, 2210, 3410],
    bp: [940, 4650],
    peaks: [1480, 3200],
    bw: [1080, 1750],
    w1: 0.38,
    w2: 0.24,
    jetMix: 0.42,
    jetLow: 1080,
    jetShelfDb: -2.4,
    earDipDb: -2.4,
    hpStages: 1,
    lpStages: 2,
    softLpHz: 4700,
    voiceMod: 0.85,
    fricAmp: dbToLin(-25.0),
    onsetRd: 0.95,
    locusWeight: 0.80,
    transSec: 0.050,
  },

  // 3) Alveolar sibilant /s, z/: crisp 7800+ Hz obstacle jet
  S: {
    kind: 'fricative',
    ipa: 's',
    voiced: false,
    obstruent: true,
    sibilant: true,
    fricSec: 0.096,
    ahRelease: 0.11,
    locusF: [310, 1840, 3020, 4120],
    locusM: [268, 1580, 2610, 3580],
    bp: [5450, 11300],
    zeroHz: 4250,
    peaks: [7980, 9800],
    bw: [1160, 1580],
    w1: 0.42,
    w2: 0.32,
    jetMix: 0.30,
    jetLow: 6350,
    jetShelfDb: 3.2,
    earDipDb: -2.5,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 11700,
    fricAmp: dbToLin(-16.4),
    onsetRd: 1.09,
    locusWeight: 0.64,
    transSec: 0.038,
  },
  Z: {
    kind: 'fricative',
    ipa: 'z',
    voiced: true,
    obstruent: true,
    sibilant: true,
    fricSec: 0.080,
    locusF: [280, 1820, 3000, 4100],
    locusM: [244, 1560, 2590, 3560],
    bp: [5250, 11000],
    zeroHz: 4100,
    peaks: [7820, 9600],
    bw: [1150, 1560],
    w1: 0.42,
    w2: 0.32,
    jetMix: 0.30,
    jetLow: 6150,
    jetShelfDb: 2.8,
    earDipDb: -2.5,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 11400,
    voiceMod: 0.83,
    fricAmp: dbToLin(-20.6),
    onsetRd: 0.96,
    locusWeight: 0.66,
    transSec: 0.038,
  },

  // 4) Postalveolar rounded sibilant /ʃ, ʒ/
  SH: {
    kind: 'fricative',
    ipa: 'ʃ',
    voiced: false,
    obstruent: true,
    sibilant: true,
    fricSec: 0.098,
    ahRelease: 0.11,
    locusF: [322, 1980, 2520, 3920],
    locusM: [278, 1690, 2190, 3430],
    bp: [2120, 6800],
    zeroHz: 1600,
    peaks: [2900, 4500],
    bw: [720, 1120],
    w1: 0.48,
    w2: 0.30,
    jetMix: 0.26,
    jetLow: 2450,
    jetShelfDb: -0.8,
    earDipDb: -3.5,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 7100,
    fricAmp: dbToLin(-19.4),
    onsetRd: 1.09,
    locusWeight: 0.66,
    transSec: 0.042,
  },
  ZH: {
    kind: 'fricative',
    ipa: 'ʒ',
    voiced: true,
    obstruent: true,
    sibilant: true,
    fricSec: 0.082,
    locusF: [288, 1960, 2500, 3900],
    locusM: [250, 1675, 2175, 3410],
    bp: [2060, 6600],
    zeroHz: 1560,
    peaks: [2840, 4420],
    bw: [740, 1120],
    w1: 0.48,
    w2: 0.30,
    jetMix: 0.26,
    jetLow: 2400,
    jetShelfDb: -1.0,
    earDipDb: -3.5,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 6900,
    voiceMod: 0.83,
    fricAmp: dbToLin(-21.4),
    onsetRd: 0.96,
    locusWeight: 0.68,
    transSec: 0.042,
  },

  // Glottal aspirate /h/
  HH: {
    kind: 'glottal_fric',
    ipa: 'h',
    voiced: false,
    obstruent: true,
    fricSec: 0.070,
    ahLevel: 0.58,
    fricAmp: dbToLin(-22.6),
    onsetRd: 1.22,
    locusWeight: 0.25,
    transSec: 0.032,
  },

  // Nasals (/m, n, ŋ/)
  M: {
    kind: 'nasal',
    ipa: 'm',
    voiced: true,
    sonorant: true,
    holdSec: 0.076,
    holdAv: 0.72,
    wNas: 0.93,
    nasZeroF: 780,
    nasZeroM: 670,
    locusF: [295, 1140, 2540, 3940],
    locusM: [255,  980, 2210, 3440],
    onsetRd: 1.20,
    locusWeight: 0.56,
    transSec: 0.044,
  },
  N: {
    kind: 'nasal',
    ipa: 'n',
    voiced: true,
    sonorant: true,
    holdSec: 0.072,
    holdAv: 0.68,
    wNas: 0.90,
    nasZeroF: 1520,
    nasZeroM: 1310,
    locusF: [320, 1900, 2960, 4060],
    locusM: [278, 1630, 2580, 3530],
    onsetRd: 1.18,
    locusWeight: 0.56,
    transSec: 0.042,
  },
  NG: {
    kind: 'nasal',
    ipa: 'ŋ',
    voiced: true,
    sonorant: true,
    velarNasal: true,
    holdSec: 0.088,
    holdAv: 0.70,
    wNas: 0.91,
    nasZeroF: 720,
    nasZeroM: 620,
    locusF: [365, 1960, 2420, 3980],
    locusM: [318, 1680, 2110, 3470],
    onsetRd: 1.16,
    locusWeight: 0.66,
    transSec: 0.050,
  },

  // Liquids: Clear /l/ vs Dark [ɫ] vs American bunched/retroflex /ɹ/
  L_CLEAR: {
    kind: 'lateral_clear',
    ipa: 'l',
    voiced: true,
    sonorant: true,
    holdSec: 0.068,
    holdAv: 0.56,
    wLat: 0.85,
    locusF: [315, 1480, 3040, 4100],
    locusM: [275, 1260, 2620, 3560],
    onsetRd: 1.12,
    locusWeight: 0.72,
    transSec: 0.032,
  },
  L_DARK: {
    kind: 'lateral_dark',
    ipa: 'ɫ',
    voiced: true,
    sonorant: true,
    holdSec: 0.088,
    holdAv: 0.64,
    wLat: 0.75,
    locusF: [395,  975, 2940, 4040],
    locusM: [345,  835, 2540, 3480],
    onsetRd: 1.12,
    locusWeight: 0.80,
    transSec: 0.058,
  },
  R: {
    kind: 'approximant_r',
    ipa: 'ɹ',
    voiced: true,
    sonorant: true,
    holdSec: 0.068,
    holdAv: 0.72,
    locusF: [340, 1260, 1820, 3680],
    locusM: [295, 1085, 1580, 3180],
    onsetRd: 1.06,
    locusWeight: 0.85,
    transSec: 0.056,
  },

  // Glides (/w, j/)
  W: {
    kind: 'glide',
    ipa: 'w',
    voiced: true,
    sonorant: true,
    holdSec: 0.056,
    holdAv: 0.64,
    locusF: [320,  720, 2640, 3940],
    locusM: [280,  630, 2340, 3440],
    onsetRd: 1.15,
    locusWeight: 0.68,
    transSec: 0.044,
  },
  Y: {
    kind: 'glide',
    ipa: 'j',
    voiced: true,
    sonorant: true,
    holdSec: 0.054,
    holdAv: 0.66,
    locusF: [300, 2760, 3420, 4180],
    locusM: [265, 2300, 3020, 3660],
    onsetRd: 1.15,
    locusWeight: 0.66,
    transSec: 0.042,
  },
  // American English alveolar flap /ɾ/ (ARPAbet DX)
  DX: {
    kind: 'tap',
    ipa: 'ɾ',
    voiced: true,
    sonorant: false,
    obstruent: false,
    tapSec: 0.024,
    locusF: [258, 1820, 2900, 4040],
    locusM: [224, 1560, 2520, 3520],
    bp: [1450, 4700],
    peaks: [2280, 3680],
    bw: [540, 880],
    softLpHz: 5000,
    burstAmp: 0.072,
    onsetRd: 0.96,
    locusWeight: 0.72,
    transSec: 0.026,
  },
}));

// ---------------------------------------------------------------------------
// 3. Curated ~340-Word English Teaching Lexicon (ARPAbet with Stress 0/1/2)
// ---------------------------------------------------------------------------

export const ENGLISH_LEXICON = Object.freeze(Object.assign(Object.create(null), {
  // --- Stops, VOT, & Post-/s/ De-aspiration Minimal Pairs ---
  pat: 'P AE1 T',
  bat: 'B AE1 T',
  mat: 'M AE1 T',
  pie: 'P AY1',
  buy: 'B AY1',
  by: 'B AY1',
  bye: 'B AY1',
  spy: 'S P AY1',
  pin: 'P IH1 N',
  bin: 'B IH1 N',
  spin: 'S P IH1 N',
  peak: 'P IY1 K',
  beak: 'B IY1 K',
  speak: 'S P IY1 K',
  pill: 'P IH1 L',
  bill: 'B IH1 L',
  spill: 'S P IH1 L',
  tie: 'T AY1',
  die: 'D AY1',
  sty: 'S T AY1',
  top: 'T AA1 P',
  stop: 'S T AA1 P',
  tin: 'T IH1 N',
  din: 'D IH1 N',
  ten: 'T EH1 N',
  den: 'D EH1 N',
  time: 'T AY1 M',
  dime: 'D AY1 M',
  stay: 'S T EY1',
  day: 'D EY1',
  coat: 'K OW1 T',
  goat: 'G OW1 T',
  sky: 'S K AY1',
  key: 'K IY1',
  ski: 'S K IY1',
  kin: 'K IH1 N',
  skin: 'S K IH1 N',
  cool: 'K UW1 L',
  school: 'S K UW1 L',
  cold: 'K OW1 L D',
  gold: 'G OW1 L D',
  came: 'K EY1 M',
  game: 'G EY1 M',

  // --- Pre-fortis Clipping Minimal Pairs (Voiceless vs Voiced Coda) ---
  beat: 'B IY1 T',
  bead: 'B IY1 D',
  bit: 'B IH1 T',
  bid: 'B IH1 D',
  cap: 'K AE1 P',
  cab: 'K AE1 B',
  cup: 'K AH1 P',
  cub: 'K AH1 B',
  tap: 'T AE1 P',
  tab: 'T AE1 B',
  seat: 'S IY1 T',
  seed: 'S IY1 D',
  bet: 'B EH1 T',
  bed: 'B EH1 D',
  set: 'S EH1 T',
  said: 'S EH1 D',
  mate: 'M EY1 T',
  made: 'M EY1 D',
  late: 'L EY1 T',
  laid: 'L EY1 D',
  sight: 'S AY1 T',
  side: 'S AY1 D',
  white: 'W AY1 T',
  wide: 'W AY1 D',
  back: 'B AE1 K',
  bag: 'B AE1 G',
  dock: 'D AA1 K',
  dog: 'D AO1 G',
  lock: 'L AA1 K',
  log: 'L AO1 G',
  pick: 'P IH1 K',
  pig: 'P IH1 G',
  rope: 'R OW1 P',
  robe: 'R OW1 B',
  safe: 'S EY1 F',
  save: 'S EY1 V',
  leaf: 'L IY1 F',
  leave: 'L IY1 V',
  life: 'L AY1 F',
  live: 'L AY1 V',
  half: 'HH AE1 F',
  have: 'HH AE1 V',
  price: 'P R AY1 S',
  prize: 'P R AY1 Z',
  eyes: 'AY1 Z',
  peace: 'P IY1 S',
  peas: 'P IY1 Z',
  use: 'Y UW1 Z',

  // --- Interdental /θ, ð/ vs /s, z, ʃ, ʒ, f, v/ Fricative Contrasts ---
  think: 'TH IH1 NG K',
  sink: 'S IH1 NG K',
  fink: 'F IH1 NG K',
  zinc: 'Z IH1 NG K',
  thank: 'TH AE1 NG K',
  sank: 'S AE1 NG K',
  thin: 'TH IH1 N',
  shin: 'SH IH1 N',
  sin: 'S IH1 N',
  fin: 'F IH1 N',
  thick: 'TH IH1 K',
  sick: 'S IH1 K',
  thumb: 'TH AH1 M',
  sum: 'S AH1 M',
  some: 'S AH1 M',
  bath: 'B AE1 TH',
  bass: 'B AE1 S',
  path: 'P AE1 TH',
  pass: 'P AE1 S',
  math: 'M AE1 TH',
  mass: 'M AE1 S',
  mouth: 'M AW1 TH',
  mouse: 'M AW1 S',
  three: 'TH R IY1',
  free: 'F R IY1',
  tree: 'T R IY1',
  thought: 'TH AO1 T',
  taught: 'T AO1 T',
  fought: 'F AO1 T',
  this: 'DH IH1 S',
  dis: 'D IH1 S',
  zis: 'Z IH1 S',
  these: 'DH IY1 Z',
  that: 'DH AE1 T',
  sat: 'S AE1 T',
  vat: 'V AE1 T',
  chat: 'CH AE1 T',
  than: 'DH AE1 N',
  dan: 'D AE1 N',
  fan: 'F AE1 N',
  van: 'V AE1 N',
  pan: 'P AE1 N',
  man: 'M AE1 N',
  they: 'DH EY1',
  there: 'DH EH1 R',
  their: 'DH EH1 R',
  then: 'DH EH1 N',
  breathe: 'B R IY1 DH',
  breeze: 'B R IY1 Z',
  breath: 'B R EH1 TH',
  sip: 'S IH1 P',
  zip: 'Z IH1 P',
  ship: 'SH IH1 P',
  chip: 'CH IH1 P',
  tip: 'T IH1 P',
  dip: 'D IH1 P',
  lip: 'L IH1 P',
  rip: 'R IH1 P',
  sheep: 'SH IY1 P',
  cheap: 'CH IY1 P',
  jeep: 'JH IY1 P',
  deep: 'D IY1 P',
  keep: 'K IY1 P',
  sue: 'S UW1',
  zoo: 'Z UW1',
  shoe: 'SH UW1',
  chew: 'CH UW1',
  see: 'S IY1',
  sea: 'S IY1',
  she: 'SH IY1',
  fee: 'F IY1',
  tea: 'T IY1',
  fast: 'F AE1 S T',
  vast: 'V AE1 S T',
  fine: 'F AY1 N',
  vine: 'V AY1 N',
  fail: 'F EY1 L',
  veil: 'V EY1 L',
  vision: 'V IH1 ZH AH0 N',
  measure: 'M EH1 ZH ER0',
  pleasure: 'P L EH1 ZH ER0',
  usual: 'Y UW1 ZH UW0 AH0 L',
  beige: 'B EY1 ZH',

  // --- Liquid Triplet: /ɹ/ vs Clear /l/ vs Dark [ɫ] ---
  light: 'L AY1 T',
  right: 'R AY1 T',
  night: 'N AY1 T',
  fight: 'F AY1 T',
  might: 'M AY1 T',
  lice: 'L AY1 S',
  rice: 'R AY1 S',
  nice: 'N AY1 S',
  ice: 'AY1 S',
  mice: 'M AY1 S',
  lead: 'L IY1 D',
  read: 'R IY1 D',
  need: 'N IY1 D',
  feed: 'F IY1 D',
  speed: 'S P IY1 D',
  feel: 'F IY1 L',
  fill: 'F IH1 L',
  fell: 'F EH1 L',
  fall: 'F AO1 L',
  full: 'F UH1 L',
  fool: 'F UW1 L',
  pool: 'P UW1 L',
  pull: 'P UH1 L',
  pole: 'P OW1 L',
  pale: 'P EY1 L',
  peel: 'P IY1 L',
  milk: 'M IH1 L K',
  silk: 'S IH1 L K',
  ball: 'B AO1 L',
  call: 'K AO1 L',
  tall: 'T AO1 L',
  wall: 'W AO1 L',
  small: 'S M AO1 L',
  all: 'AO1 L',
  hall: 'HH AO1 L',
  bell: 'B EH1 L',
  tell: 'T EH1 L',
  well: 'W EH1 L',
  sell: 'S EH1 L',
  shell: 'SH EH1 L',
  hill: 'HH IH1 L',
  will: 'W IH1 L',
  still: 'S T IH1 L',
  mill: 'M IH1 L',
  girl: 'G ER1 L',
  world: 'W ER1 L D',
  pearl: 'P ER1 L',
  hold: 'HH OW1 L D',
  old: 'OW1 L D',
  told: 'T OW1 L D',
  clear: 'K L IH1 R',
  near: 'N IH1 R',
  hear: 'HH IH1 R',
  here: 'HH IH1 R',
  fear: 'F IH1 R',
  year: 'Y IH1 R',
  dear: 'D IH1 R',
  air: 'EH1 R',
  care: 'K EH1 R',
  share: 'SH EH1 R',
  pair: 'P EH1 R',
  fair: 'F EH1 R',
  star: 'S T AA1 R',
  car: 'K AA1 R',
  far: 'F AA1 R',
  hard: 'HH AA1 R D',
  dark: 'D AA1 R K',
  park: 'P AA1 R K',
  part: 'P AA1 R T',
  start: 'S T AA1 R T',
  art: 'AA1 R T',
  more: 'M AO1 R',
  door: 'D AO1 R',
  four: 'F AO1 R',
  floor: 'F L AO1 R',
  north: 'N AO1 R TH',
  red: 'R EH1 D',
  led: 'L EH1 D',
  road: 'R OW1 D',
  load: 'L OW1 D',
  rock: 'R AA1 K',
  long: 'L AO1 NG',
  wrong: 'R AO1 NG',

  // --- Full Vowel Space & Five Diphthongs ---
  bait: 'B EY1 T',
  but: 'B AH1 T',
  bot: 'B AA1 T',
  boot: 'B UW1 T',
  book: 'B UH1 K',
  boat: 'B OW1 T',
  bought: 'B AO1 T',
  bite: 'B AY1 T',
  bout: 'B AW1 T',
  boy: 'B OY1',
  heat: 'HH IY1 T',
  hit: 'HH IH1 T',
  hate: 'HH EY1 T',
  hat: 'HH AE1 T',
  hut: 'HH AH1 T',
  hot: 'HH AA1 T',
  hoot: 'HH UW1 T',
  hook: 'HH UH1 K',
  food: 'F UW1 D',
  foot: 'F UH1 T',
  luke: 'L UW1 K',
  look: 'L UH1 K',
  suit: 'S UW1 T',
  soot: 'S UH1 T',
  caught: 'K AO1 T',
  cot: 'K AA1 T',
  law: 'L AO1',
  low: 'L OW1',
  loud: 'L AW1 D',
  now: 'N AW1',
  how: 'HH AW1',
  house: 'HH AW1 S',
  out: 'AW1 T',
  down: 'D AW1 N',
  town: 'T AW1 N',
  sound: 'S AW1 N D',
  voice: 'V OY1 S',
  choice: 'CH OY1 S',
  noise: 'N OY1 Z',
  coin: 'K OY1 N',
  join: 'JH OY1 N',
  toy: 'T OY1',
  joy: 'JH OY1',
  point: 'P OY1 N T',
  oil: 'OY1 L',
  bird: 'B ER1 D',
  word: 'W ER1 D',
  work: 'W ER1 K',
  heard: 'HH ER1 D',
  turn: 'T ER1 N',
  learn: 'L ER1 N',
  burn: 'B ER1 N',
  first: 'F ER1 S T',
  nurse: 'N ER1 S',
  earth: 'ER1 TH',
  shirt: 'SH ER1 T',
  her: 'HH ER1',

  // --- Affricates & Nasals ---
  chin: 'CH IH1 N',
  gin: 'JH IH1 N',
  choke: 'CH OW1 K',
  joke: 'JH OW1 K',
  batch: 'B AE1 CH',
  badge: 'B AE1 JH',
  catch: 'K AE1 CH',
  rich: 'R IH1 CH',
  ridge: 'R IH1 JH',
  edge: 'EH1 JH',
  age: 'EY1 JH',
  page: 'P EY1 JH',
  stage: 'S T EY1 JH',
  large: 'L AA1 R JH',
  judge: 'JH AH1 JH',
  church: 'CH ER1 CH',
  watch: 'W AA1 CH',
  wash: 'W AA1 SH',
  choose: 'CH UW1 Z',
  juice: 'JH UW1 S',
  shoes: 'SH UW1 Z',
  ram: 'R AE1 M',
  ran: 'R AE1 N',
  rang: 'R AE1 NG',
  sun: 'S AH1 N',
  sung: 'S AH1 NG',
  sing: 'S IH1 NG',
  king: 'K IH1 NG',
  thing: 'TH IH1 NG',
  wing: 'W IH1 NG',
  fang: 'F AE1 NG',
  ban: 'B AE1 N',
  bang: 'B AE1 NG',
  song: 'S AO1 NG',
  strong: 'S T R AO1 NG',
  young: 'Y AH1 NG',
  spring: 'S P R IH1 NG',

  // --- Multi-Syllable Stress, Schwa Reduction & Connected Speech Showcase ---
  banana: 'B AH0 N AE1 N AH0',
  today: 'T AH0 D EY1',
  about: 'AH0 B AW1 T',
  support: 'S AH0 P AO1 R T',
  photograph: 'F OW1 T AH0 G R AE2 F',
  photography: 'F AH0 T AA1 G R AH0 F IY0',
  photographic: 'F OW2 T AH0 G R AE1 F IH0 K',
  university: 'Y UW2 N AH0 V ER1 S AH0 T IY0',
  computer: 'K AH0 M P Y UW1 T ER0',
  phonetics: 'F AH0 N EH1 T IH0 K S',
  phonetic: 'F AH0 N EH1 T IH0 K',
  synthesis: 'S IH1 N TH AH0 S IH0 S',
  practice: 'P R AE1 K T IH0 S',
  language: 'L AE1 NG G W IH0 JH',
  english: 'IH1 NG G L IH0 SH',
  hello: 'HH EH0 L OW1',
  good: 'G UH1 D',
  morning: 'M AO1 R N IH0 NG',
  you: 'Y UW1',
  your: 'Y AO1 R',
  weather: 'W EH1 DH ER0',
  meet: 'M IY1 T',
  great: 'G R EY1 T',
  speech: 'S P IY1 CH',
  studio: 'S T UW1 D IY0 OW0',
  model: 'M AA1 D AH0 L',
  human: 'HH Y UW1 M AH0 N',
  natural: 'N AE1 CH ER0 AH0 L',
  physical: 'F IH1 Z IH0 K AH0 L',
  acoustic: 'AH0 K UW1 S T IH0 K',
  resonance: 'R EH1 Z AH0 N AH0 N S',
  frequency: 'F R IY1 K W AH0 N S IY0',
  consonant: 'K AA1 N S AH0 N AH0 N T',
  vowel: 'V AW1 AH0 L',
  syllable: 'S IH1 L AH0 B AH0 L',
  sentence: 'S EH1 N T AH0 N S',
  accent: 'AE1 K S EH2 N T',
  rhythm: 'R IH1 DH AH0 M',
  contrast: 'K AA1 N T R AE2 S T',
  minimal: 'M IH1 N AH0 M AH0 L',
  listen: 'L IH1 S AH0 N',
  water: 'W AO1 T ER0',
  better: 'B EH1 T ER0',
  letter: 'L EH1 T ER0',
  little: 'L IH1 T AH0 L',
  people: 'P IY1 P AH0 L',
  apple: 'AE1 P AH0 L',
  simple: 'S IH1 M P AH0 L',
  important: 'IH0 M P AO1 R T AH0 N T',
  together: 'T AH0 G EH1 DH ER0',
  tomorrow: 'T AH0 M AA1 R OW2',
  beautiful: 'B Y UW1 T AH0 F AH0 L',
  wonderful: 'W AH1 N D ER0 F AH0 L',
  open: 'OW1 P AH0 N',
  close: 'K L OW1 S',
  front: 'F R AH1 N T',
  high: 'HH AY1',
  tense: 'T EH1 N S',
  lax: 'L AE1 K S',
  voiced: 'V OY1 S T',
  voiceless: 'V OY1 S L AH0 S',
  nasal: 'N EY1 Z AH0 L',
  lateral: 'L AE1 T ER0 AH0 L',
  science: 'S AY1 AH0 N S',
  music: 'M Y UW1 Z IH0 K',
  student: 'S T UW1 D AH0 N T',
  teacher: 'T IY1 CH ER0',
  lab: 'L AE1 B',

  // --- Common Function & Everyday Words ---
  i: 'AY1',
  me: 'M IY1',
  my: 'M AY1',
  we: 'W IY1',
  our: 'AW1 ER0',
  he: 'HH IY1',
  him: 'HH IH1 M',
  his: 'HH IH1 Z',
  it: 'IH1 T',
  its: 'IH1 T S',
  them: 'DH EH1 M',
  a: 'EY1',
  an: 'AE1 N',
  the: 'DH IY1',
  to: 'T UW1',
  two: 'T UW1',
  too: 'T UW1',
  of: 'AH1 V',
  in: 'IH1 N',
  on: 'AA1 N',
  at: 'AE1 T',
  for: 'F AO1 R',
  from: 'F R AH1 M',
  with: 'W IH1 DH',
  and: 'AE1 N D',
  or: 'AO1 R',
  as: 'AE1 Z',
  is: 'IH1 Z',
  are: 'AA1 R',
  was: 'W AA1 Z',
  were: 'W ER1',
  be: 'B IY1',
  can: 'K AE1 N',
  do: 'D UW1',
  not: 'N AA1 T',
  no: 'N OW1',
  yes: 'Y EH1 S',
  so: 'S OW1',
  very: 'V EH1 R IY0',
  just: 'JH AH1 S T',
  one: 'W AH1 N',
  five: 'F AY1 V',
  // --- Expanded Core Everyday Lexicon ---
  go: 'G OW1',
  going: 'G OW1 IH0 NG',
  what: 'W AH1 T',
  where: 'W EH1 R',
  when: 'W EH1 N',
  why: 'W AY1',
  who: 'HH UW1',
  want: 'W AA1 N T',
  ready: 'R EH1 D IY0',
  give: 'G IH1 V',
  love: 'L AH1 V',
  come: 'K AH1 M',
  done: 'D AH1 N',
  move: 'M UW1 V',
  know: 'N OW1',
  walk: 'W AO1 K',
  talk: 'T AO1 K',
  table: 'T EY1 B AX0 L',
  orange: 'AO1 R AX0 N JH',
  oranges: 'AO1 R AX0 N JH IH0 Z',
  mother: 'M AH1 DH AXR0',
  father: 'F AA1 DH AXR0',
  brother: 'B R AH1 DH AXR0',
  sister: 'S IH1 S T AXR0',
  would: 'W UH1 D',
  could: 'K UH1 D',
  should: 'SH UH1 D',
  though: 'DH OW1',
  through: 'TH R UW1',
  tough: 'T AH1 F',
  cough: 'K AO1 F',
  enough: 'IH0 N AH1 F',
  nation: 'N EY1 SH AX0 N',
  education: 'EH2 JH AX0 K EY1 SH AX0 N',
  information: 'IH2 N F AXR0 M EY1 SH AX0 N',
  doubt: 'D AW1 T',
  debt: 'D EH1 T',
  island: 'AY1 L AX0 N D',
  often: 'AO1 F AX0 N',
  friend: 'F R EH1 N D',
  apples: 'AE1 P AX0 L Z',
  constructor: 'K AX0 N S T R AH1 K T AXR0',
  apt: 'AE1 P T',
  act: 'AE1 K T',
  kept: 'K EH1 P T',
  football: 'F UH1 T B AO2 L',
  after: 'AE1 F T AXR0',
  again: 'AX0 G EH1 N',
  against: 'AX0 G EH1 N S T',
  also: 'AO1 L S OW0',
  always: 'AO1 L W EY2 Z',
  any: 'EH1 N IY0',
  because: 'B IH0 K AO1 Z',
  before: 'B IH0 F AO1 R',
  between: 'B IH0 T W IY1 N',
  both: 'B OW1 TH',
  child: 'CH AY1 L D',
  children: 'CH IH1 L D R AX0 N',
  city: 'S IH1 T IY0',
  country: 'K AH1 N T R IY0',
  different: 'D IH1 F AXR0 AX0 N T',
  does: 'D AH1 Z',
  each: 'IY1 CH',
  even: 'IY1 V AX0 N',
  every: 'EH1 V R IY0',
  family: 'F AE1 M AX0 L IY0',
  few: 'F Y UW1',
  find: 'F AY1 N D',
  get: 'G EH1 T',
  group: 'G R UW1 P',
  hand: 'HH AE1 N D',
  has: 'HH AE1 Z',
  had: 'HH AE1 D',
  into: 'IH1 N T UW0',
  kind: 'K AY1 N D',
  last: 'L AE1 S T',
  make: 'M EY1 K',
  many: 'M EH1 N IY0',
  may: 'M EY1',
  most: 'M OW1 S T',
  much: 'M AH1 CH',
  must: 'M AH1 S T',
  name: 'N EY1 M',
  never: 'N EH1 V AXR0',
  new: 'N UW1',
  next: 'N EH1 K S T',
  number: 'N AH1 M B AXR0',
  only: 'OW1 N L IY0',
  other: 'AH1 DH AXR0',
  over: 'OW1 V AXR0',
  own: 'OW1 N',
  place: 'P L EY1 S',
  put: 'P UH1 T',
  question: 'K W EH1 S CH AX0 N',
  same: 'S EY1 M',
  say: 'S EY1',
  seem: 'S IY1 M',
  something: 'S AH1 M TH IH0 NG',
  study: 'S T AH1 D IY0',
  such: 'S AH1 CH',
  take: 'T EY1 K',
  those: 'DH OW1 Z',
  under: 'AH1 N D AXR0',
  until: 'AX0 N T IH1 L',
  up: 'AH1 P',
  way: 'W EY1',
  which: 'W IH1 CH',
  while: 'W AY1 L',
  without: 'W IH0 DH AW1 T',
  woman: 'W UH1 M AX0 N',
  women: 'W IH1 M AX0 N',
  write: 'R AY1 T',
  zero: 'Z IH1 R OW0',
}));

const FUNCTION_WEAK_FORMS = Object.freeze(Object.assign(Object.create(null), {
  a:    'AX0',
  an:   'AX0 N',
  the:  'DH AX0',
  to:   'T AX0',
  of:   'AX0 V',
  and:  'AX0 N D',
  for:  'F AXR0',
  from: 'F R AX0 M',
  at:   'AE0 T',
  in:   'IH0 N',
  is:   'IH0 Z',
  was:  'W AX0 Z',
  are:  'AXR0',
  were: 'W AXR0',
  can:  'K AX0 N',
  or:   'AXR0',
  as:   'AX0 Z',
  with: 'W IH0 DH',
  you:  'Y UW0',
  your: 'Y AXR0',
}));

// ---------------------------------------------------------------------------
// 4. Teaching Presets (>= 5 Groups) & Tiered Practice Bank (L1 / L2 / L3)
// ---------------------------------------------------------------------------

export const ENGLISH_PRESETS = Object.freeze([
  {
    group: '松紧元音与前元音时长对比',
    description: '观察松紧元音 /iː/ vs /ɪ/、/uː/ vs /ʊ/ 共振峰分布，以及词尾清浊塞音前的元音时长剪切（Pre-fortis Clipping）',
    items: [
      { id: 'en-sheep-ship', title: 'sheep / ship（紧长 /iː/ vs 松短 /ɪ/）', text: 'sheep / ship', ipa: '/ˈʃiːp / ˈʃɪp/' },
      { id: 'en-pool-pull', title: 'pool / pull（圆唇后元音 /uː/ vs /ʊ/ + 词尾暗 [ɫ]）', text: 'pool / pull', ipa: '/ˈpuːɫ / ˈpʊɫ/' },
      { id: 'en-beat-bead', title: 'beat / bead（清浊词尾前元音时长对比）', text: 'beat / bead', ipa: '/ˈbiːt / ˈbiːd/' },
      { id: 'en-cap-cab', title: 'cap / cab（低前元音 /æ/ 与词尾清浊对比）', text: 'cap / cab', ipa: '/ˈkʰæp / ˈkʰæb/' },
    ],
  },
  {
    group: '塞音送气与 /s/ 复辅音去送气',
    description: '对比词首送气清塞音 [pʰ, tʰ, kʰ]、浊塞音声杠 [b, d, ɡ] 以及 /s/ 后复辅音自动去送气 [sp, st, sk]',
    items: [
      { id: 'en-pat-bat-spy', title: 'pat / bat / spy（送气 [pʰ] · 浊音 [b] · 去送气 [sp]）', text: 'pat / bat / spy' },
      { id: 'en-tie-die-sty', title: 'tie / die / sty（齿龈塞音三向 VOT 对立）', text: 'tie / die / sty' },
      { id: 'en-coat-goat-sky', title: 'coat / goat / sky（软腭塞音与 /sk/ 复辅音）', text: 'coat / goat / sky' },
    ],
  },
  {
    group: '齿间擦音与咝音四向对立',
    description: '攻克英语标志性低幅弥散齿间擦音 /θ, ð/ 与高频尖锐齿龈咝音 /s, z/、唇齿音 /f, v/ 及龈后圆唇 /ʃ/',
    items: [
      { id: 'en-think-sink-fink', title: 'think / sink / fink（/θ/ vs /s/ vs /f/ 频谱与 F2 音征）', text: 'think / sink / fink' },
      { id: 'en-this-dis-zis', title: 'this / dis / zis（真浊齿间擦音 /ð/ vs /d/ vs /z/）', text: 'this / dis / zis' },
      { id: 'en-thin-shin-sin', title: 'thin / shin / sin（齿间 /θ/ · 龈后圆唇 /ʃ/ · 齿龈 /s/）', text: 'thin / shin / sin' },
      { id: 'en-fan-van-sip-zip', title: 'fan / van / sip / zip（唇齿与齿龈清浊擦音配对）', text: 'fan / van / sip / zip' },
    ],
  },
  {
    group: '流音王牌：卷舌 /ɹ/ 与明暗边音 /l ~ ɫ/',
    description: '观察美式近音 /ɹ/ 标志性第三共振峰 F3 深度下探（~1800 Hz），对比词首明边音 Clear /l/ 与词尾软腭化暗边音 Dark [ɫ]',
    items: [
      { id: 'en-light-right', title: 'light / right（词首明边音 /l/ vs 美式近音 /ɹ/ F3 落差）', text: 'light / right', ipa: '/ˈlaɪt / ˈɹaɪt/' },
      { id: 'en-lead-read-feel', title: 'lead / read / feel（明边音 · 近音 · 词尾暗边音 [ɫ]）', text: 'lead / read / feel' },
      { id: 'en-milk-ball-world', title: 'milk / ball / world（词尾软腭化暗边音与卷舌韵尾）', text: 'milk / ball / world' },
    ],
  },
  {
    group: '五大双元音饱满动程',
    description: '追踪英语五大双元音 /eɪ, aɪ, ɔɪ, aʊ, oʊ/ 在第一、二共振峰平面上的大幅平滑滑音轨迹',
    items: [
      { id: 'en-bait-bite-boy', title: 'bait / bite / boy（前滑双元音 /eɪ, aɪ, ɔɪ/）', text: 'bait / bite / boy' },
      { id: 'en-bout-boat-bought', title: 'bout / boat / bought（后圆唇双元音 /aʊ, oʊ/ vs /ɔː/）', text: 'bout / boat / bought' },
      { id: 'en-voice-choice-loud', title: 'voice / choice / loud（浊擦音/塞擦音 + 双元音动程）', text: 'voice / choice / loud' },
    ],
  },
  {
    group: '多音节重音移位与央元音弱读',
    description: '体验英语 Stress-Timed 重音等时波浪律动：主重音 H* 语调峰与非重读音节 /ə/ 的时长压缩与中心弱化',
    items: [
      { id: 'en-photo-family', title: 'photograph / photography / photographic（重音移位三联词）', text: 'photograph / photography / photographic' },
      { id: 'en-banana-support', title: 'banana / today / support（首尾央元音 /ə/ 弱读对比）', text: 'banana / today / support' },
      { id: 'en-hello-sentence', title: 'Hello world, nice to meet you（日常自然连读语流）', text: 'Hello world, nice to meet you' },
    ],
  },
]);

export const PRESETS = ENGLISH_PRESETS;

export const ENGLISH_PRACTICE_BANK = Object.freeze({
  L1: Object.freeze([
    {
      id: 'en-l1-sheep-ship',
      level: 'L1',
      title: '入门 1：松紧高前元音 sheep / ship',
      text: 'sheep / ship',
      ipa: '/ˈʃiːp / ˈʃɪp/',
      focusHint: '定位龈后擦音 ʃ 的高频杂音结束点，对比紧长元音 iː 与松短元音 ɪ 的共振峰高度与时长。',
      overrides: { voice: 'female', speed: 0.94 },
    },
    {
      id: 'en-l1-pat-bat',
      level: 'L1',
      title: '入门 2：送气清塞音与浊塞音 pat / bat',
      text: 'pat / bat',
      ipa: '/ˈpʰæt / ˈbæt/',
      focusHint: '观察 pat 除阻后的长送气段（pʰ），对比 bat 闭塞期的低频浊音声杠与短促释放。',
      overrides: { voice: 'male', speed: 0.94 },
    },
    {
      id: 'en-l1-light-right',
      level: 'L1',
      title: '入门 3：边音与美式近音 light / right',
      text: 'light / right',
      ipa: '/ˈlaɪt / ˈɹaɪt/',
      focusHint: '观察 light 词首 l 的舌尖释放突变，对比 right 词首 ɹ 极低的第三共振峰（F3）平滑上滑进入双元音 aɪ。',
      overrides: { voice: 'female', speed: 0.95 },
    },
    {
      id: 'en-l1-beat-bead',
      level: 'L1',
      title: '入门 4：词尾清浊与前元音时长 beat / bead',
      text: 'beat / bead',
      ipa: '/ˈbiːt / ˈbiːd/',
      focusHint: '重点测量清塞音尾 t 前被剪切的较短 iː，对比浊塞音尾 d 前明显延长的饱满 iː。',
      overrides: { voice: 'female', speed: 0.95 },
    },
  ]),
  L2: Object.freeze([
    {
      id: 'en-l2-think-sink',
      level: 'L2',
      title: '进阶 1：齿间擦音与鼻塞复韵尾 think / sink',
      text: 'think / sink',
      ipa: '/ˈθɪŋk / ˈsɪŋk/',
      focusHint: '对比 θ 低幅平坦的弥散摩擦与 s 7800Hz+ 强咝音，并切分后鼻音 ŋ 到软腭清塞音 k 的闭塞除阻。',
      overrides: { voice: 'female', speed: 0.98 },
    },
    {
      id: 'en-l2-pie-spy',
      level: 'L2',
      title: '进阶 2：/s/ 后复辅音去送气 pie / spy',
      text: 'pie / spy',
      ipa: '/ˈpʰaɪ / ˈspaɪ/',
      focusHint: '对比词首 pʰ 约 68 ms 的强送气段，以及 spy 中 s 闭塞后仅约 16 ms 的不送气短除阻 p。',
      overrides: { voice: 'male', speed: 0.98 },
    },
    {
      id: 'en-l2-banana-today',
      level: 'L2',
      title: '进阶 3：多音节重音与央元音弱读 banana / today',
      text: 'banana / today',
      ipa: '/bəˈnænə / təˈdeɪ/',
      focusHint: '观察非重读音节 ə 的超短时长与低能量，对比主重音音节 næ 与 deɪ 的饱满共振峰与基频拱峰。',
      overrides: { voice: 'female', speed: 1.0 },
    },
    {
      id: 'en-l2-feel-milk',
      level: 'L2',
      title: '进阶 4：词尾软腭化暗边音 feel / milk',
      text: 'feel / milk',
      ipa: '/ˈfiːɫ / ˈmɪɫk/',
      focusHint: '追踪前元音向词尾暗边音 ɫ 过渡时第二共振峰 F2 向 950 Hz 大幅下沉的软腭化轨迹。',
      overrides: { voice: 'male', speed: 0.98 },
    },
  ]),
  L3: Object.freeze([
    {
      id: 'en-l3-hello-world',
      level: 'L3',
      title: '综合 1：经典日常问候语流',
      text: 'Hello world, nice to meet you',
      focusHint: '在连续语流中切分喉擦音 h、卷舌长元音 ɜ˞ + ɫd 韵尾，以及弱读功能词 tə 的自然过渡。',
      overrides: { voice: 'female', speed: 1.02, noiseFloorDb: -52 },
    },
    {
      id: 'en-l3-think-light-right',
      level: 'L3',
      title: '综合 2：齿间音与流音全明星短句',
      text: 'Think about this light and right voice',
      focusHint: '综合检验 θ/ð 清浊齿间擦音、ə 弱读连读、l/ɹ 流音 F3 对立以及双元音 ɔɪ 的切分精度。',
      overrides: { voice: 'male', speed: 1.02, noiseFloorDb: -50 },
    },
    {
      id: 'en-l3-photo-shift',
      level: 'L3',
      title: '综合 3：多音节重音移位对比',
      text: 'photograph / photography',
      focusHint: '对比 photograph 首音节重读与 photography 第二音节强送气 tʰɑː 重读导致的整词节奏重组。',
      overrides: { voice: 'female', speed: 1.0, noiseFloorDb: -52 },
    },
    {
      id: 'en-l3-phonetics-practice',
      level: 'L3',
      title: '综合 4：语音合成专业术语语流',
      text: 'English phonetics synthesis practice',
      focusHint: '挑战多音节学术词汇中的复辅音 pʰɹ/ŋɡl、齿间擦音 θ 与交替重音等时律动切分。',
      overrides: { voice: 'female', speed: 1.02, noiseFloorDb: -50 },
    },
  ]),
});

export const PRACTICE_BANK = ENGLISH_PRACTICE_BANK;

// ---------------------------------------------------------------------------
// 5. Three-Layer Parser: IPA + ARPAbet + Lexicon / Fallback G2P + Syllabifier
// ---------------------------------------------------------------------------

const ARPABET_VOWELS = new Set([
  'AA', 'AE', 'AH', 'AO', 'AW', 'AX', 'AXR', 'AY',
  'EH', 'ER', 'EY', 'IH', 'IX', 'IY', 'OW', 'OY', 'UH', 'UW',
]);

const ARPABET_CONSONANTS = new Set([
  'P', 'B', 'T', 'D', 'K', 'G', 'CH', 'JH',
  'F', 'V', 'TH', 'DH', 'S', 'Z', 'SH', 'ZH', 'HH',
  'M', 'N', 'NG', 'L', 'L_DARK', 'R', 'W', 'Y', 'DX',
]);

const VALID_ONSET_2 = new Set([
  'P_L', 'P_R', 'B_L', 'B_R', 'T_R', 'D_R', 'K_L', 'K_R', 'G_L', 'G_R',
  'F_L', 'F_R', 'TH_R', 'SH_R', 'T_W', 'D_W', 'K_W', 'G_W', 'S_W', 'TH_W',
  'S_P', 'S_T', 'S_K', 'S_M', 'S_N', 'S_L', 'S_F',
  'P_Y', 'B_Y', 'T_Y', 'D_Y', 'K_Y', 'G_Y', 'F_Y', 'V_Y', 'M_Y', 'N_Y', 'HH_Y', 'HH_W',
]);

const VALID_ONSET_3 = new Set([
  'S_P_R', 'S_P_L', 'S_T_R', 'S_K_R', 'S_K_W', 'S_K_Y', 'S_P_Y', 'S_T_Y',
]);

function isValidEnglishOnset(consList) {
  const len = consList.length;
  if (len === 0) return true;
  if (len === 1) return consList[0] !== 'NG' && consList[0] !== 'L_DARK';
  if (len === 2) return VALID_ONSET_2.has(`${consList[0]}_${consList[1]}`);
  if (len === 3) return VALID_ONSET_3.has(`${consList[0]}_${consList[1]}_${consList[2]}`);
  return false;
}

const IPA_TOKEN_LIST = [
  ['t͡ʃ', { type: 'C', sym: 'CH' }],
  ['t͜ʃ', { type: 'C', sym: 'CH' }],
  ['d͡ʒ', { type: 'C', sym: 'JH' }],
  ['d͜ʒ', { type: 'C', sym: 'JH' }],
  ['tʃ',  { type: 'C', sym: 'CH' }],
  ['dʒ',  { type: 'C', sym: 'JH' }],
  ['pʰ',  { type: 'C', sym: 'P', forceAsp: true }],
  ['tʰ',  { type: 'C', sym: 'T', forceAsp: true }],
  ['kʰ',  { type: 'C', sym: 'K', forceAsp: true }],
  ['hw',  { type: 'CC', syms: ['HH', 'W'] }],

  ['eɪ',  { type: 'V', sym: 'EY' }],
  ['aɪ',  { type: 'V', sym: 'AY' }],
  ['ɑɪ',  { type: 'V', sym: 'AY' }],
  ['ɔɪ',  { type: 'V', sym: 'OY' }],
  ['oɪ',  { type: 'V', sym: 'OY' }],
  ['aʊ',  { type: 'V', sym: 'AW' }],
  ['ɑʊ',  { type: 'V', sym: 'AW' }],
  ['oʊ',  { type: 'V', sym: 'OW' }],
  ['əʊ',  { type: 'V', sym: 'OW' }],
  ['ɜ˞ː', { type: 'V', sym: 'ER' }],
  ['ɝː',  { type: 'V', sym: 'ER' }],
  ['ɜ˞',  { type: 'V', sym: 'ER' }],
  ['ɜː',  { type: 'V', sym: 'ER' }],
  ['ə˞',  { type: 'V', sym: 'AXR' }],
  ['ɚ',   { type: 'V', sym: 'AXR', defaultStress: 0 }],
  ['ɝ',   { type: 'V', sym: 'ER' }],
  ['iː',  { type: 'V', sym: 'IY' }],
  ['uː',  { type: 'V', sym: 'UW' }],
  ['ɑː',  { type: 'V', sym: 'AA' }],
  ['ɔː',  { type: 'V', sym: 'AO' }],
  ['æː',  { type: 'V', sym: 'AE' }],

  ['ɪ',   { type: 'V', sym: 'IH' }],
  ['i',   { type: 'V', sym: 'IY' }],
  ['ɛ',   { type: 'V', sym: 'EH' }],
  ['e',   { type: 'V', sym: 'EH' }],
  ['æ',   { type: 'V', sym: 'AE' }],
  ['ɑ',   { type: 'V', sym: 'AA' }],
  ['ɒ',   { type: 'V', sym: 'AA' }],
  ['a',   { type: 'V', sym: 'AE' }],
  ['ɔ',   { type: 'V', sym: 'AO' }],
  ['ʌ',   { type: 'V', sym: 'AH' }],
  ['ɐ',   { type: 'V', sym: 'AH' }],
  ['ə',   { type: 'V', sym: 'AX', defaultStress: 0 }],
  ['ɜ',   { type: 'V', sym: 'ER' }],
  ['ʊ',   { type: 'V', sym: 'UH' }],
  ['u',   { type: 'V', sym: 'UW' }],
  ['o',   { type: 'V', sym: 'OW' }],
  ['ɨ',   { type: 'V', sym: 'IX', defaultStress: 0 }],

  ['ʃ',   { type: 'C', sym: 'SH' }],
  ['ʒ',   { type: 'C', sym: 'ZH' }],
  ['θ',   { type: 'C', sym: 'TH' }],
  ['ð',   { type: 'C', sym: 'DH' }],
  ['ŋ',   { type: 'C', sym: 'NG' }],
  ['ɹ',   { type: 'C', sym: 'R' }],
  ['ɻ',   { type: 'C', sym: 'R' }],
  ['r',   { type: 'C', sym: 'R' }],
  ['ɫ',   { type: 'C', sym: 'L_DARK' }],
  ['l',   { type: 'C', sym: 'L' }],
  ['ɡ',   { type: 'C', sym: 'G' }],
  ['g',   { type: 'C', sym: 'G' }],
  ['ɾ',   { type: 'C', sym: 'DX' }],
  ['ʍ',   { type: 'C', sym: 'W' }],
  ['p',   { type: 'C', sym: 'P' }],
  ['b',   { type: 'C', sym: 'B' }],
  ['t',   { type: 'C', sym: 'T' }],
  ['d',   { type: 'C', sym: 'D' }],
  ['k',   { type: 'C', sym: 'K' }],
  ['f',   { type: 'C', sym: 'F' }],
  ['v',   { type: 'C', sym: 'V' }],
  ['s',   { type: 'C', sym: 'S' }],
  ['z',   { type: 'C', sym: 'Z' }],
  ['h',   { type: 'C', sym: 'HH' }],
  ['ɦ',   { type: 'C', sym: 'HH' }],
  ['m',   { type: 'C', sym: 'M' }],
  ['n',   { type: 'C', sym: 'N' }],
  ['w',   { type: 'C', sym: 'W' }],
  ['j',   { type: 'C', sym: 'Y' }],
];

const IPA_SPECIAL_RE = /[ʃʒθðŋɹɻɫɪɛæɑɒɔʊʌɐəɜɚɝˈˌːɡɾ͜͡]/;

function isAspiratedOnsetStop(sym, idxInOnset, onsetArr, stress, forceAsp, wordInitial) {
  if (sym !== 'P' && sym !== 'T' && sym !== 'K') return false;
  const afterS = idxInOnset > 0 && onsetArr[idxInOnset - 1] === 'S';
  if (afterS) return false;
  if (forceAsp) return true;
  if (stress > 0) return true;
  if (wordInitial && idxInOnset === 0) return true;
  return false;
}

function formatPhoneIpa(sym, position = 'onset', afterS = false, stressed = true, wordInitial = true, forceAsp = false) {
  if (VOWEL_DEFS[sym]) return VOWEL_DEFS[sym].ipa;
  if (sym === 'P' || sym === 'T' || sym === 'K') {
    const asp = position === 'onset' && !afterS && (forceAsp || stressed || wordInitial);
    const base = sym.toLowerCase();
    return asp ? `${base}ʰ` : base;
  }
  if (sym === 'L') return position === 'coda' ? 'ɫ' : 'l';
  if (sym === 'L_DARK') return 'ɫ';
  if (CONSONANT_SPECS[sym]) return CONSONANT_SPECS[sym].ipa;
  return sym.toLowerCase();
}

function syllabifyWordPhones(items, displayWord = '') {
  const vIndices = [];
  for (let i = 0; i < items.length; i++) {
    if (items[i].type === 'V') vIndices.push(i);
  }
  if (vIndices.length === 0) {
    items = [...items, { type: 'V', sym: 'AX', stress: 0 }];
    vIndices.push(items.length - 1);
  }

  const hasAnyExplicitStress = vIndices.some((idx) => items[idx].stress !== undefined);
  if (!hasAnyExplicitStress) {
    if (vIndices.length === 1) {
      const vIt = items[vIndices[0]];
      vIt.stress = vIt.defaultStress !== undefined ? vIt.defaultStress : 1;
    } else {
      let assigned = false;
      for (const idx of vIndices) {
        if (items[idx].sym !== 'AX' && items[idx].sym !== 'AXR' && items[idx].defaultStress !== 0) {
          items[idx].stress = 1;
          assigned = true;
          break;
        } else {
          items[idx].stress = 0;
        }
      }
      if (!assigned) items[vIndices[0]].stress = 1;
    }
  } else {
    for (const idx of vIndices) {
      if (items[idx].stress === undefined) {
        items[idx].stress = items[idx].defaultStress !== undefined ? items[idx].defaultStress : 0;
      }
    }
  }

  const numSyl = vIndices.length;
  const syllables = Array.from({ length: numSyl }, (_, k) => {
    const vItem = items[vIndices[k]];
    let vSym = vItem.sym;
    const stress = vItem.stress ?? 0;
    if (vSym === 'AH' && stress === 0) vSym = 'AX';
    if (vSym === 'ER' && stress === 0) vSym = 'AXR';
    if (vSym === 'AX' && stress > 0) vSym = 'AH';
    if (vSym === 'AXR' && stress > 0) vSym = 'ER';
    return {
      kind: 'syllable',
      word: displayWord,
      syllableIndex: k,
      wordSylCount: numSyl,
      wordInitial: k === 0,
      wordFinal: k === numSyl - 1,
      stress,
      onset: [],
      onsetForceAsp: [],
      nucleus: vSym,
      coda: [],
    };
  });

  for (let i = 0; i < vIndices[0]; i++) {
    syllables[0].onset.push(items[i].sym);
    syllables[0].onsetForceAsp.push(Boolean(items[i].forceAsp));
  }

  for (let k = 0; k < numSyl - 1; k++) {
    const cStart = vIndices[k] + 1;
    const cEnd = vIndices[k + 1];
    const cluster = items.slice(cStart, cEnd);
    if (cluster.length === 0) continue;

    let explicitSplit = -1;
    for (let m = 0; m < cluster.length; m++) {
      if (cluster[m].sylBreakBefore) {
        explicitSplit = m;
        break;
      }
    }
    if (explicitSplit < 0 && items[cEnd].sylBreakBeforeOnly) {
      explicitSplit = cluster.length;
    }

    let splitIdx = 0;
    if (explicitSplit >= 0 && isValidEnglishOnset(cluster.slice(explicitSplit).map((c) => c.sym))) {
      splitIdx = explicitSplit;
    } else {
      splitIdx = cluster.length;
      for (let m = 0; m < cluster.length; m++) {
        const cand = cluster.slice(m).map((c) => c.sym);
        if (isValidEnglishOnset(cand)) {
          splitIdx = m;
          break;
        }
      }
    }

    for (let m = 0; m < splitIdx; m++) {
      syllables[k].coda.push(cluster[m].sym);
    }
    for (let m = splitIdx; m < cluster.length; m++) {
      syllables[k + 1].onset.push(cluster[m].sym);
      syllables[k + 1].onsetForceAsp.push(Boolean(cluster[m].forceAsp));
    }
  }

  for (let i = vIndices[numSyl - 1] + 1; i < items.length; i++) {
    syllables[numSyl - 1].coda.push(items[i].sym);
  }

  for (let k = 0; k < numSyl; k++) {
    const s = syllables[k];
    for (let c = 0; c < s.coda.length; c++) {
      if (s.coda[c] === 'L') s.coda[c] = 'L_DARK';
    }
    const stressMark = s.stress === 1 ? 'ˈ' : s.stress === 2 ? 'ˌ' : '';
    const onsetIpa = s.onset
      .map((sym, idx) =>
        formatPhoneIpa(
          sym,
          'onset',
          idx > 0 && s.onset[idx - 1] === 'S',
          s.stress > 0,
          s.wordInitial && idx === 0,
          s.onsetForceAsp[idx]
        )
      )
      .join('');
    const nucIpa = formatPhoneIpa(s.nucleus, 'nucleus', false, s.stress > 0, false, false);
    const codaIpa = s.coda.map((sym) => formatPhoneIpa(sym, 'coda', false, s.stress > 0, false, false)).join('');
    s.ipa = `${stressMark}${onsetIpa}${nucIpa}${codaIpa}`;
    s.arpabet = [...s.onset, `${s.nucleus}${s.stress}`, ...s.coda.map((c) => (c === 'L_DARK' ? 'L' : c))].join(' ');
    s.syllableText =
      numSyl === 1
        ? displayWord || s.ipa
        : displayWord
          ? k === 0
            ? displayWord
            : `${displayWord}(${k + 1})`
          : s.ipa;
  }

  return syllables;
}

function parseIpaWord(rawIpa, displayWord = '') {
  const s = rawIpa.replace(/^[/[\]]+|[/[\]]+$/g, '').trim();
  if (!s) return [];

  const items = [];
  let pendingStress = undefined;
  let pendingBreak = false;
  let i = 0;

  while (i < s.length) {
    const ch = s[i];
    if (ch === 'ˈ' || ch === "'") {
      pendingStress = 1;
      pendingBreak = items.some((it) => it.type === 'V');
      i++;
      continue;
    }
    if (ch === 'ˌ') {
      pendingStress = 2;
      pendingBreak = items.some((it) => it.type === 'V');
      i++;
      continue;
    }
    if (ch === '.' || ch === '-') {
      pendingBreak = true;
      i++;
      continue;
    }
    if (ch === 'ː' || ch === ':') {
      if (items.length > 0 && items[items.length - 1].type === 'V') {
        const prev = items[items.length - 1];
        if (prev.sym === 'IH') prev.sym = 'IY';
        else if (prev.sym === 'UH') prev.sym = 'UW';
      }
      i++;
      continue;
    }
    if (ch === '˞') {
      if (items.length > 0 && items[items.length - 1].type === 'V') {
        const prev = items[items.length - 1];
        prev.sym = prev.sym === 'AX' ? 'AXR' : 'ER';
      }
      i++;
      continue;
    }

    let matched = false;
    for (const [pat, info] of IPA_TOKEN_LIST) {
      if (s.startsWith(pat, i)) {
        if (info.type === 'CC') {
          info.syms.forEach((sym, idx) => {
            items.push({
              type: 'C',
              sym,
              sylBreakBefore: idx === 0 ? pendingBreak : false,
            });
          });
          pendingBreak = false;
        } else if (info.type === 'C') {
          items.push({
            type: 'C',
            sym: info.sym,
            forceAsp: info.forceAsp,
            sylBreakBefore: pendingBreak,
          });
          pendingBreak = false;
        } else {
          items.push({
            type: 'V',
            sym: info.sym,
            stress: pendingStress,
            defaultStress: info.defaultStress,
            sylBreakBeforeOnly: pendingBreak,
          });
          pendingStress = undefined;
          pendingBreak = false;
        }
        i += pat.length;
        matched = true;
        break;
      }
    }
    if (!matched) i++;
  }

  if (items.length === 0) return [];
  return syllabifyWordPhones(items, displayWord || rawIpa.replace(/^[/[\]]+|[/[\]]+$/g, ''));
}

function parseArpabetTokens(arpaTokens, displayWords = []) {
  const items = [];
  for (const raw of arpaTokens) {
    const clean = raw.toUpperCase().replace(/[^A-Z0-9_]/g, '');
    if (!clean) continue;
    const m = clean.match(/^([A-Z_]+)([012])?$/);
    if (!m) continue;
    let base = m[1];
    const stressDigit = m[2] !== undefined ? Number(m[2]) : undefined;
    // Preserve DX as alveolar flap /ɾ/
    if (ARPABET_VOWELS.has(base)) {
      const stress = stressDigit !== undefined ? stressDigit : (base === 'AX' || base === 'AXR' ? 0 : 1);
      items.push({ type: 'V', sym: base, stress });
    } else if (ARPABET_CONSONANTS.has(base)) {
      items.push({ type: 'C', sym: base });
    }
  }
  if (items.length === 0) return [];
  const label = displayWords.length === 1 ? displayWords[0] : '';
  return syllabifyWordPhones(items, label);
}

function parseArpabetString(arpaStr, displayWord = '') {
  return parseArpabetTokens(arpaStr.trim().split(/\s+/), displayWord ? [displayWord] : []);
}

const EN_NUM_ONES = [
  'Z IH1 R OW0', 'W AH1 N', 'T UW1', 'TH R IY1', 'F AO1 R',
  'F AY1 V', 'S IH1 K S', 'S EH1 V AX0 N', 'EY1 T', 'N AY1 N',
  'T EH1 N', 'IH0 L EH1 V AX0 N', 'T W EH1 L V', 'TH ER1 T IY1 N',
  'F AO1 R T IY1 N', 'F IH0 F T IY1 N', 'S IH0 K S T IY1 N',
  'S EH1 V AX0 N T IY1 N', 'EY0 T IY1 N', 'N AY0 N T IY1 N',
];
const EN_NUM_TENS = [
  '', '', 'T W EH1 N T IY0', 'TH ER1 T IY0', 'F AO1 R T IY0',
  'F IH1 F T IY0', 'S IH1 K S T IY0', 'S EH1 V AX0 N T IY0',
  'EY1 T IY0', 'N AY1 N T IY0',
];

function englishNumberToArpabet(numStr) {
  const digits = String(numStr || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length > 4 || (digits.length > 1 && digits.startsWith('0'))) {
    return Array.from(digits).map((d) => EN_NUM_ONES[Number(d)]).join(' ');
  }
  const n = Number(digits);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 20) return EN_NUM_ONES[n];
  if (n < 100) {
    const t = Math.floor(n / 10);
    const o = n % 10;
    return o === 0 ? EN_NUM_TENS[t] : `${EN_NUM_TENS[t]} ${EN_NUM_ONES[o]}`;
  }
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const rem = n % 100;
    const head = `${EN_NUM_ONES[h]} HH AH1 N D R AX0 D`;
    return rem === 0 ? head : `${head} ${englishNumberToArpabet(String(rem))}`;
  }
  const th = Math.floor(n / 1000);
  const rem = n % 1000;
  const head = `${EN_NUM_ONES[th]} TH AW1 Z AX0 N D`;
  return rem === 0 ? head : `${head} ${englishNumberToArpabet(String(rem))}`;
}

function fallbackEnglishWordToArpabet(rawWord) {
  const trimmedRaw = String(rawWord || '').trim();
  if (/^\d+$/.test(trimmedRaw)) {
    return englishNumberToArpabet(trimmedRaw);
  }
  const w = trimmedRaw.toLowerCase().replace(/[^a-z']/g, '');
  if (!w) return '';

  const cleanW = w.replace(/'s$/, 's');
  if (Object.hasOwn(ENGLISH_LEXICON, cleanW)) return ENGLISH_LEXICON[cleanW];

  if (cleanW.length > 3 && cleanW.endsWith('es')) {
    const stem1 = cleanW.slice(0, -2);
    const stem2 = cleanW.slice(0, -1);
    if (Object.hasOwn(ENGLISH_LEXICON, stem1) && /(SH|CH|S|Z|ZH|JH)$/.test(ENGLISH_LEXICON[stem1])) {
      return `${ENGLISH_LEXICON[stem1]} IH0 Z`;
    }
    if (Object.hasOwn(ENGLISH_LEXICON, stem2)) {
      const baseArpa = ENGLISH_LEXICON[stem2];
      if (/(SH|CH|S|Z|ZH|JH)$/.test(baseArpa)) return `${baseArpa} IH0 Z`;
      if (/(P|T|K|F|TH)$/.test(baseArpa)) return `${baseArpa} S`;
      return `${baseArpa} Z`;
    }
  }
  if (cleanW.length > 2 && cleanW.endsWith('s') && !cleanW.endsWith('ss')) {
    const stem = cleanW.slice(0, -1);
    if (Object.hasOwn(ENGLISH_LEXICON, stem)) {
      const baseArpa = ENGLISH_LEXICON[stem];
      if (/(SH|CH|S|Z|ZH|JH)$/.test(baseArpa)) return `${baseArpa} IH0 Z`;
      if (/(P|T|K|F|TH)$/.test(baseArpa)) return `${baseArpa} S`;
      return `${baseArpa} Z`;
    }
  }
  if (cleanW.length > 3 && cleanW.endsWith('ed')) {
    const stem = cleanW.slice(0, -2);
    const stemE = cleanW.slice(0, -1);
    const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
      ? ENGLISH_LEXICON[stem]
      : Object.hasOwn(ENGLISH_LEXICON, stemE)
        ? ENGLISH_LEXICON[stemE]
        : null;
    if (baseArpa) {
      if (/(T|D)$/.test(baseArpa)) return `${baseArpa} IH0 D`;
      if (/(P|K|F|TH|S|SH|CH)$/.test(baseArpa)) return `${baseArpa} T`;
      return `${baseArpa} D`;
    }
  }
  if (cleanW.length > 4 && cleanW.endsWith('ing')) {
    const stem = cleanW.slice(0, -3);
    const stemE = `${stem}e`;
    const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
      ? ENGLISH_LEXICON[stem]
      : Object.hasOwn(ENGLISH_LEXICON, stemE)
        ? ENGLISH_LEXICON[stemE]
        : null;
    if (baseArpa) return `${baseArpa} IH0 NG`;
  }

  const phones = [];
  const hasSyllabicLe = cleanW.length >= 4 && /[bptdgkfvzc]le$/.test(cleanW);
  const hasNgeEnding = cleanW.length >= 4 && /nge$/.test(cleanW);
  const hasConsSilentE =
    !hasSyllabicLe &&
    !hasNgeEnding &&
    cleanW.length >= 4 &&
    cleanW.endsWith('e') &&
    !cleanW.endsWith('ee') &&
    !cleanW.endsWith('ie') &&
    !cleanW.endsWith('ye') &&
    /[aeiouy]/.test(cleanW.slice(0, -1));
  const hasMagicE =
    !hasSyllabicLe &&
    !hasNgeEnding &&
    cleanW.length >= 4 &&
    cleanW.endsWith('e') &&
    !cleanW.endsWith('ee') &&
    /[aeiouy][^aeiouy]e$/.test(cleanW);

  let scanLen = cleanW.length;
  let trailingSuffixPhones = null;
  if (hasSyllabicLe) {
    scanLen = cleanW.length - 2; // stop before 'le'; C before 'le' is scanned normally, then append AX0 L
    trailingSuffixPhones = ['AX0', 'L'];
  } else if (hasNgeEnding) {
    scanLen = cleanW.length - 3;
    trailingSuffixPhones = ['N', 'JH'];
  } else if (hasMagicE || hasConsSilentE) {
    scanLen = cleanW.length - 1;
  }

  const DIGRAPHS = [
    ['tch', ['CH']],
    ['dge', ['JH']],
    ['igh', ['AY1']],
    ['eigh', ['EY1']],
    ['ough', ['AO1']],
    ['tion', ['SH', 'AX0', 'N']],
    ['sion', ['ZH', 'AX0', 'N']],
    ['ture', ['CH', 'AXR0']],
    ['sh', ['SH']],
    ['ch', ['CH']],
    ['th', ['TH']],
    ['ph', ['F']],
    ['wh', ['W']],
    ['qu', ['K', 'W']],
    ['ck', ['K']],
    ['ng', ['NG']],
    ['nk', ['NG', 'K']],
    ['kn', ['N']],
    ['wr', ['R']],
    ['ee', ['IY1']],
    ['ea', ['IY1']],
    ['oo', ['UW1']],
    ['ai', ['EY1']],
    ['ay', ['EY1']],
    ['oa', ['OW1']],
    ['oi', ['OY1']],
    ['oy', ['OY1']],
    ['ou', ['AW1']],
    ['ow', ['AW1']],
    ['au', ['AO1']],
    ['aw', ['AO1']],
    ['ar', ['AA1', 'R']],
    ['or', ['AO1', 'R']],
    ['er', ['ER1']],
    ['ir', ['ER1']],
    ['ur', ['ER1']],
  ];

  let tionStartPhoneIdx = -1;
  let i = 0;
  while (i < scanLen) {
    let hit = false;
    for (const [dg, out] of DIGRAPHS) {
      const extraAllow = dg === 'dge' || dg === 'ture' ? 1 : 0;
      if (cleanW.startsWith(dg, i) && i + dg.length <= scanLen + extraAllow) {
        if (dg === 'tion' || dg === 'sion') {
          tionStartPhoneIdx = phones.length;
        }
        phones.push(...out);
        i += dg.length;
        hit = true;
        break;
      }
    }
    if (hit) continue;

    const ch = cleanW[i];
    if (!'aeiouy'.includes(ch) && i + 1 < scanLen && cleanW[i + 1] === ch) {
      i++;
      continue;
    }

    const isOpenBeforeSyllabicLe =
      hasSyllabicLe &&
      i === scanLen - 2 &&
      (i === 0 || !'aeiouy'.includes(cleanW[i - 1])) &&
      !'aeiouy'.includes(cleanW[i + 1]);
    const isLastVowelBeforeMagicE = (hasMagicE && i === scanLen - 2) || isOpenBeforeSyllabicLe;

    switch (ch) {
      case 'a': phones.push(isLastVowelBeforeMagicE ? 'EY1' : 'AE1'); break;
      case 'e': phones.push(isLastVowelBeforeMagicE ? 'IY1' : 'EH1'); break;
      case 'i': phones.push(isLastVowelBeforeMagicE ? 'AY1' : 'IH1'); break;
      case 'o': phones.push(isLastVowelBeforeMagicE ? 'OW1' : 'AA1'); break;
      case 'u': phones.push(isLastVowelBeforeMagicE ? 'UW1' : 'AH1'); break;
      case 'y':
        phones.push(i === 0 ? 'Y' : i === cleanW.length - 1 && cleanW.length > 3 ? 'IY0' : 'AY1');
        break;
      case 'b': phones.push('B'); break;
      case 'c': phones.push(i + 1 < cleanW.length && 'eiy'.includes(cleanW[i + 1]) ? 'S' : 'K'); break;
      case 'd': phones.push('D'); break;
      case 'f': phones.push('F'); break;
      case 'g': phones.push(i + 1 < cleanW.length && 'eiy'.includes(cleanW[i + 1]) && (hasConsSilentE || hasMagicE) && i === scanLen - 1 ? 'JH' : 'G'); break;
      case 'h': phones.push('HH'); break;
      case 'j': phones.push('JH'); break;
      case 'k': phones.push('K'); break;
      case 'l': phones.push('L'); break;
      case 'm': phones.push('M'); break;
      case 'n': phones.push('N'); break;
      case 'p': phones.push('P'); break;
      case 'r': phones.push('R'); break;
      case 's': phones.push('S'); break;
      case 't': phones.push('T'); break;
      case 'v': phones.push('V'); break;
      case 'w': phones.push('W'); break;
      case 'x': phones.push('K', 'S'); break;
      case 'z': phones.push('Z'); break;
      default: break;
    }
    i++;
  }

  if (trailingSuffixPhones) {
    phones.push(...trailingSuffixPhones);
  }

  // Assign primary stress: for -tion/-sion words, stress the syllable immediately preceding -tion/-sion!
  if (tionStartPhoneIdx > 0) {
    let penultVowelIdx = -1;
    for (let k = tionStartPhoneIdx - 1; k >= 0; k--) {
      if (/[012]$/.test(phones[k])) {
        penultVowelIdx = k;
        break;
      }
    }
    if (penultVowelIdx >= 0) {
      const pBase = phones[penultVowelIdx].slice(0, -1);
      // Lengthen 'a' before -tion (e.g. rotation, celebration -> EY1)
      phones[penultVowelIdx] = pBase === 'AE' ? 'EY1' : `${pBase}1`;
      let seenEarlier = false;
      for (let k = 0; k < phones.length; k++) {
        if (k === penultVowelIdx) continue;
        if (/[12]$/.test(phones[k])) {
          const vBase = phones[k].slice(0, -1);
          if (!seenEarlier && k < penultVowelIdx - 1) {
            phones[k] = `${vBase}2`;
            seenEarlier = true;
          } else {
            phones[k] = vBase === 'ER' ? 'AXR0' : vBase === 'AE' || vBase === 'AA' || vBase === 'AH' ? 'AX0' : `${vBase}0`;
          }
        }
      }
    }
  } else {
    let seenPrimary = false;
    for (let k = 0; k < phones.length; k++) {
      if (/1$/.test(phones[k])) {
        if (!seenPrimary) {
          seenPrimary = true;
        } else {
          const vBase = phones[k].slice(0, -1);
          phones[k] = vBase === 'ER' ? 'AXR0' : vBase === 'AE' || vBase === 'AA' || vBase === 'AH' ? 'AX0' : `${vBase}0`;
        }
      }
    }
  }

  if (phones.length === 0) return '';
  if (phones.every((p) => !/[012]$/.test(p))) {
    phones.push('AX0');
  }
  return phones.join(' ');
}

function isArpabetSpan(words) {
  if (words.length === 0) return false;
  if (words.some((w) => /^[A-Za-z]{2,3}[012]$/.test(w))) return true;
  if (words.length >= 2 && words.every((w) => w === w.toUpperCase())) {
    const allValid = words.every((w) => {
      const m = w.match(/^([A-Z]+)([012])?$/);
      return Boolean(m && (ARPABET_VOWELS.has(m[1]) || ARPABET_CONSONANTS.has(m[1])));
    });
    const hasDistinctiveArpa = words.some((w) =>
      /^(SH|ZH|TH|DH|HH|NG|IY|IH|EY|EH|AE|AA|AO|OW|OY|AW|AY|UH|UW|ER|AX|AXR|CH|JH)$/.test(w)
    );
    if (allValid && hasDistinctiveArpa) return true;
  }
  return false;
}

const WH_QUESTION_WORDS = new Set([
  'what', 'where', 'who', 'whom', 'whose', 'when', 'why', 'which', 'how',
  "what's", "where's", "who's", "when's", "why's", "how's",
  'whats', 'wheres', 'whos', 'whens', 'whys', 'hows',
]);

export function parseEnglishSequence(input) {
  let rawStr = '';
  let displayWordsHint = [];

  if (typeof input === 'string') {
    rawStr = input;
  } else if (input && typeof input === 'object') {
    rawStr = String(input.ipa || input.arpabet || input.phonetic || input.pinyin || input.text || '');
    if (typeof input.text === 'string' && rawStr !== input.text) {
      displayWordsHint = input.text
        .split(/[\s/,;|.?!，。？！；、]+/)
        .map((w) => w.trim())
        .filter(Boolean);
    }
  }

  let s = rawStr.trim();
  if (!s) return [];

  if ((s.startsWith('/') && s.endsWith('/') && s.length > 2) || (s.startsWith('[') && s.endsWith(']') && s.length > 2)) {
    s = s.slice(1, -1).trim();
  }

  const rawClauses = s.split(/(\s+\/\s+|[,，、;；|。?!？！\n]+|\.(?=\s|$))/);
  const tokens = [];
  let hintWordCursor = 0;

  for (let cIdx = 0; cIdx < rawClauses.length; cIdx++) {
    const piece = rawClauses[cIdx];
    if (!piece || !piece.trim()) continue;

    if (/^(\s*\/\s*|[,，、;；|。?!？！\n]+|\.)$/.test(piece)) {
      const isQuestion = /[?？]/.test(piece);
      if (isQuestion && tokens.length > 0) {
        let clauseStart = tokens.length;
        for (let j = tokens.length - 1; j >= 0; j--) {
          if (tokens[j].kind === 'pause') break;
          clauseStart = j;
        }
        const firstClauseWord =
          clauseStart < tokens.length
            ? String(tokens[clauseStart].word || '').toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '')
            : '';
        const isWhQuestion = WH_QUESTION_WORDS.has(firstClauseWord);
        for (let j = clauseStart; j < tokens.length; j++) {
          if (isWhQuestion) {
            tokens[j].isWhQuestion = true;
          } else {
            tokens[j].inQuestionPhrase = true;
          }
        }
      }
      if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
        const isSlash = piece.includes('/');
        const isMajor = /[.。?!？！\n;；]/.test(piece);
        tokens.push({ kind: 'pause', durationSec: isSlash ? 0.175 : isMajor ? 0.170 : 0.135 });
      }
      continue;
    }

    const words = piece
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) continue;

    if (isArpabetSpan(words)) {
      const hint = hintWordCursor < displayWordsHint.length ? [displayWordsHint[hintWordCursor++]] : [];
      const syls = parseArpabetTokens(words, hint);
      tokens.push(...syls);
      continue;
    }

    const isConnectedClause = words.length >= 2;
    const isIpaClause = IPA_SPECIAL_RE.test(piece) || /^[/[]/.test(rawStr.trim());

    for (let wIdx = 0; wIdx < words.length; wIdx++) {
      const rawW = words[wIdx];
      const stripped = rawW.replace(/^[/[\]]+|[/[\]]+$/g, '');
      if (!stripped) continue;

      if (isIpaClause || /^[/[].*[/\]]$/.test(rawW) || IPA_SPECIAL_RE.test(stripped)) {
        const disp = hintWordCursor < displayWordsHint.length ? displayWordsHint[hintWordCursor++] : stripped;
        const syls = parseIpaWord(stripped, disp);
        tokens.push(...syls);
        continue;
      }

      const lower = stripped.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '');
      if (!lower) continue;

      let nextStartsWithVowel = false;
      if (wIdx + 1 < words.length) {
        const nextClean = words[wIdx + 1].toLowerCase().replace(/[^a-z]/g, '');
        const nextLex = Object.hasOwn(ENGLISH_LEXICON, nextClean) ? ENGLISH_LEXICON[nextClean] : null;
        if (nextLex) {
          const firstSym = nextLex.split(/\s+/)[0].replace(/[012]$/, '');
          nextStartsWithVowel = ARPABET_VOWELS.has(firstSym);
        } else {
          nextStartsWithVowel = /^[aeiou]/.test(nextClean);
        }
      }

      let arpa = null;
      const isClauseFinal = wIdx === words.length - 1;
      if (isConnectedClause && !isClauseFinal && Object.hasOwn(FUNCTION_WEAK_FORMS, lower)) {
        if (lower === 'the' && nextStartsWithVowel) arpa = 'DH IY0';
        else if (lower === 'to' && nextStartsWithVowel) arpa = 'T UW0';
        else arpa = FUNCTION_WEAK_FORMS[lower];
      } else if (Object.hasOwn(ENGLISH_LEXICON, lower)) {
        arpa = ENGLISH_LEXICON[lower];
      } else {
        arpa = fallbackEnglishWordToArpabet(lower);
      }

      if (!arpa) continue;
      const syls = parseArpabetString(arpa, stripped);
      tokens.push(...syls);
    }
  }

  while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
    tokens.pop();
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// 6. English Prosodic Phrase & Pierrehumbert H* L-L% Intonation Planner
// ---------------------------------------------------------------------------

function annotateEnglishProsody(tokens) {
  const phrases = [];
  let cur = [];
  for (const tk of tokens) {
    if (tk.kind === 'pause') {
      if (cur.length > 0) phrases.push(cur);
      cur = [];
    } else {
      cur.push(tk);
    }
  }
  if (cur.length > 0) phrases.push(cur);

  for (let pIdx = 0; pIdx < phrases.length; pIdx++) {
    const grp = phrases[pIdx];
    const L = grp.length;
    const isFinalPhrase = pIdx === phrases.length - 1;

    let nuclearIdx = -1;
    for (let i = L - 1; i >= 0; i--) {
      if (grp[i].stress === 1) {
        nuclearIdx = i;
        break;
      }
    }
    if (nuclearIdx < 0) nuclearIdx = L - 1;

    let accentRank = 0;
    for (let i = 0; i < L; i++) {
      const s = grp[i];
      s.isPhraseInitial = i === 0;
      s.isPhraseFinal = i === L - 1;
      s.phraseLen = L;
      s.phrasePos = L > 1 ? i / (L - 1) : 0.0;
      s.isNuclear = i === nuclearIdx;
      s.isPostNuclear = i > nuclearIdx;
      s.isFinalPhrase = isFinalPhrase;
      if (s.stress === 1 && i <= nuclearIdx) {
        s.accentRank = accentRank++;
      } else {
        s.accentRank = accentRank;
      }
    }
  }
}

function evalEnglishPitchContour(syl, u, prevEndSt) {
  const isConnected = (syl.phraseLen || 1) >= 3;
  const decl = (isConnected ? -0.95 : -0.65) * syl.phrasePos;
  let st = 0.0;
  let rdMod = 0.0;
  let creak = 0.0;

  // Natural Stepping-Head + Smooth Bridge + Single Nuclear Fall (eliminates word-by-word pogo humps!)
  if (syl.inQuestionPhrase && syl.isPhraseFinal) {
    st = -0.8 + 3.6 * Math.pow(u, 1.35);
    rdMod = 0.02;
  } else if (syl.isNuclear) {
    const headLevel = syl.accentRank === 0 ? 1.95 : Math.max(0.85, 1.80 - 0.38 * syl.accentRank);
    if (syl.isPhraseFinal) {
      const crest = 0.35 * Math.sin(Math.PI * Math.min(1.0, u / 0.45));
      // Comma continuation falls gently (-2.1 st); final period falls cleanly (-3.6 st)
      const fallDepth = syl.isFinalPhrase ? 3.65 : 2.15;
      const fall = fallDepth * Math.pow(Math.max(0.0, u - 0.20) / 0.80, 1.25);
      st = headLevel + crest - fall;
      rdMod = -0.03 + 0.14 * u;
      if (syl.isFinalPhrase && u > 0.78) {
        creak = 0.05 * ((u - 0.78) / 0.22);
      }
    } else {
      // Nuclear stress followed by unstressed tail (e.g., BA-na-na, PHO-to-graph, MEET you)
      const crest = 0.42 * Math.sin(Math.PI * Math.min(1.0, u / 0.55));
      const glideDown = (syl.isFinalPhrase ? 1.85 : 1.15) * Math.pow(Math.max(0.0, u - 0.30) / 0.70, 1.25);
      st = headLevel + crest - glideDown;
      rdMod = -0.03 + 0.05 * u;
    }
  } else if (syl.isPostNuclear) {
    const tailStart = syl.isFinalPhrase ? -1.15 : -0.45;
    const tailEnd = syl.isPhraseFinal ? (syl.isFinalPhrase ? -2.35 : -0.85) : (syl.isFinalPhrase ? -1.75 : -0.65);
    st = tailStart + (tailEnd - tailStart) * Math.pow(u, 0.90);
    rdMod = 0.09 + 0.08 * u;
    if (syl.isPhraseFinal && syl.isFinalPhrase && u > 0.74) {
      creak = 0.05 * ((u - 0.74) / 0.26);
    }
  } else if (syl.stress === 1) {
    // Stepping Head: smooth sustained plateau with gentle micro-arch (NOT a steep sine hump!)
    const headBase = Math.max(0.95, 1.85 - 0.36 * syl.accentRank);
    st = headBase + 0.32 * Math.sin(Math.PI * Math.pow(u, 0.85)) - 0.18 * u;
    rdMod = -0.03;
  } else if (syl.stress === 2) {
    const secBase = Math.max(0.55, 1.25 - 0.30 * syl.accentRank);
    st = secBase + 0.22 * Math.sin(Math.PI * u) - 0.12 * u;
    rdMod = 0.01;
  } else {
    // Unstressed syllable: before first accent = gentle anacrusis lead-in;
    // between accents = stays smoothly bridged on the stepping head (NO deep valley dip!)
    if (syl.accentRank === 0) {
      st = -0.55 + 0.85 * Math.pow(u, 0.85);
    } else {
      const bridgeLevel = Math.max(0.65, 1.45 - 0.36 * syl.accentRank);
      st = bridgeLevel - 0.18 * Math.sin(Math.PI * u);
    }
    rdMod = 0.08;
  }

  let outSt = st + decl;
  const carrySpan = isConnected ? 0.45 : 0.28;
  const carryW = isConnected ? 0.56 : 0.34;
  if (prevEndSt !== null && u < carrySpan) {
    const wCarry = carryW * Math.pow(1.0 - u / carrySpan, 1.85);
    outSt = outSt * (1.0 - wCarry) + prevEndSt * wCarry;
  }
  return { st: outSt, rdMod, creak };
}

// ---------------------------------------------------------------------------
// 7. Main English Utterance Compiler
// ---------------------------------------------------------------------------

function blendFormants(fA, fB, wB) {
  const w = clamp(wB, 0.0, 1.0);
  const wA = 1.0 - w;
  return [
    fA[0] * wA + fB[0] * w,
    fA[1] * wA + fB[1] * w,
    fA[2] * wA + fB[2] * w,
    fA[3] * wA + fB[3] * w,
  ];
}

function resolveOnsetSpecKey(sym, idxInOnset, onsetArr, stress, forceAsp = false, wordInitial = true) {
  if (sym === 'P' || sym === 'T' || sym === 'K') {
    const asp = isAspiratedOnsetStop(sym, idxInOnset, onsetArr, stress, forceAsp, wordInitial);
    return asp ? `${sym}_ASP` : `${sym}_UNASP`;
  }
  if (sym === 'L') return 'L_CLEAR';
  if (sym === 'L_DARK') return 'L_DARK';
  return CONSONANT_SPECS[sym] ? sym : 'T_UNASP';
}

function resolveCodaSpecKey(sym) {
  if (sym === 'P') return 'P_UNASP';
  if (sym === 'T') return 'T_UNASP';
  if (sym === 'K') return 'K_UNASP';
  if (sym === 'L' || sym === 'L_DARK') return 'L_DARK';
  return CONSONANT_SPECS[sym] ? sym : 'T_UNASP';
}

export function compileEnglishUtterance(input, overrides = {}) {
  const voice = overrides.voice === 'male' ? 'male' : 'female';
  const f0Scale = clamp(overrides.f0Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f0Span = clamp(overrides.f0Span ?? 1.0, 0.5, 1.6, 1.0);
  const rdBias = clamp(overrides.rdBias ?? 0.0, -0.5, 0.7, 0.0);
  const vtScale = clamp(overrides.vtScale ?? 1.0, 0.82, 1.18, 1.0);
  const speed = clamp(overrides.speed ?? 1.0, 0.6, 1.4, 1.0);
  const votBiasSec = clamp(overrides.votBiasMs ?? 0.0, -30, 40, 0.0) * 0.001;
  const nasalBias = clamp(overrides.nasalBias ?? 0.0, -0.4, 0.4, 0.0);
  const noiseFloorDb =
    typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
      ? Math.min(-48.0, overrides.noiseFloorDb)
      : null;

  const vShift = overrides.vowelFormantShift || {};
  const f1Mul = clamp(vShift.f1Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f2Mul = clamp(vShift.f2Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f3Mul = clamp(vShift.f3Scale ?? 1.0, 0.75, 1.3, 1.0);

  const invVt = 1.0 / vtScale;
  const consFreqScale = (voice === 'male' ? 0.90 : 1.0) * invVt;
  const f0RefBase = voice === 'male' ? 122.0 : 212.0;
  const f0Ref = f0RefBase * f0Scale;
  const baseRd = voice === 'male' ? 0.88 : 0.95;
  const bwBase = voice === 'male' ? [66, 92, 134, 198] : [72, 100, 148, 220];
  const vowelTable = ENGLISH_VOWEL_FORMANTS[voice];
  const defaultNasZero = (voice === 'male' ? 1310.0 : 1520.0) * invVt;

  const tokens = parseEnglishSequence(input);
  if (tokens.length === 0) {
    throw new Error('无法解析英语输入：未找到有效英文单词、数字、IPA 或 ARPAbet 音标，请检查输入（如“Hello world”或“/ˈʃiːp/”）。');
  }
  annotateEnglishProsody(tokens);

  let seed = overrides.seed;
  if (seed === undefined) {
    const sigStr = tokens.map((t) => (t.kind === 'syllable' ? t.arpabet : '|')).join(' ');
    let h = 2166136261;
    for (let i = 0; i < sigStr.length; i++) {
      h ^= sigStr.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    seed = h >>> 0;
  } else {
    seed = seed | 0;
  }

  const knots = [];
  const landmarks = [];
  const stopClosures = [];
  const consonants = [];
  const syllablesGT = [];
  const phonesGT = [];
  const eventsGT = [];
  const targetGuideSegments = [];

  const getVowelFormants = (key, applyShift = true) => {
    const raw = vowelTable[key] || vowelTable.AX;
    return [
      raw[0] * invVt * (applyShift ? f1Mul : 1.0),
      raw[1] * invVt * (applyShift ? f2Mul : 1.0),
      raw[2] * invVt * (applyShift ? f3Mul : 1.0),
      raw[3] * invVt,
    ];
  };

  const f2FrontPivot = (voice === 'male' ? 1420.0 : 1680.0) * invVt;

  const getSpecLocus = (spec, refVowelForm) => {
    if (spec.velarNasal) {
      const isFront = refVowelForm[1] >= f2FrontPivot;
      const ngBase = getVowelFormants(isFront ? 'NG_FRONT' : 'NG_BACK', false);
      return [
        ngBase[0],
        0.65 * ngBase[1] + 0.35 * refVowelForm[1],
        ngBase[2],
        ngBase[3],
      ];
    }
    const raw = voice === 'male' ? spec.locusM : spec.locusF;
    if (!raw) return refVowelForm;
    const scaled = [raw[0] * invVt, raw[1] * invVt, raw[2] * invVt, raw[3] * invVt];
    if (spec.velar) {
      // Pure velar locus: tracks front/back F2 cleanly while keeping F3 high enough to prevent palatal [kj]
      return [
        scaled[0],
        0.46 * scaled[1] + 0.54 * refVowelForm[1],
        0.72 * scaled[2] + 0.28 * refVowelForm[2],
        scaled[3],
      ];
    }
    if (spec.kind === 'approximant_r') {
      return [
        scaled[0],
        0.74 * scaled[1] + 0.26 * refVowelForm[1],
        scaled[2], // Keep signature deep F3 intact!
        scaled[3],
      ];
    }
    return scaled;
  };

  const f0FromSt = (st) => clamp(f0Ref * Math.pow(2.0, (st * f0Span) / 12.0), 58.0, 560.0);

  const pushKnot = (t, props) => {
    const f = props.formants;
    knots.push({
      t,
      f0: props.f0 ?? f0Ref,
      av: clamp(props.av ?? 0.0, 0.0, 1.15),
      rd: clamp((props.rd ?? baseRd) + rdBias, 0.55, 2.45),
      ah: clamp(props.ah ?? 0.0, 0.0, 1.1),
      wNas: clamp((props.wNas ?? 0.0) + (props.allowNasalBias ? nasalBias : 0.0), 0.0, 1.0),
      nasZeroHz: props.nasZeroHz ?? defaultNasZero,
      wLat: clamp(props.wLat ?? 0.0, 0.0, 1.0),
      voicedStop: clamp(props.voicedStop ?? 0.0, 0.0, 1.0),
      creak: clamp(props.creak ?? 0.0, 0.0, 1.0),
      f1: f[0],
      f2: f[1],
      f3: f[2],
      f4: f[3],
      bw1: props.bw1 ?? bwBase[0],
      bw2: props.bw2 ?? bwBase[1],
      bw3: props.bw3 ?? bwBase[2],
      bw4: props.bw4 ?? bwBase[3],
    });
  };

  const addPhone = (xmin, xmax, text, role, guideInfo = null) => {
    if (xmax - xmin < 1e-4) return;
    if (phonesGT.length > 0 && xmin > phonesGT[phonesGT.length - 1].xmax + 1e-4) {
      const last = phonesGT[phonesGT.length - 1];
      if (last.role === 'silence' && last.text === '') {
        last.xmax = xmin;
      } else {
        phonesGT.push({ xmin: last.xmax, xmax: xmin, text: '', role: 'silence' });
      }
    } else if (phonesGT.length === 0 && xmin > 1e-4) {
      phonesGT.push({ xmin: 0.0, xmax: xmin, text: '', role: 'silence' });
    }
    const last = phonesGT.length > 0 ? phonesGT[phonesGT.length - 1] : null;
    const start = last ? last.xmax : xmin;
    if (xmax > start + 1e-4) {
      if (role === 'silence' && text === '' && last && last.role === 'silence' && last.text === '') {
        last.xmax = xmax;
      } else {
        phonesGT.push({ xmin: start, xmax, text, role });
        if (role !== 'silence' && guideInfo) {
          targetGuideSegments.push(guideInfo);
        }
      }
    }
  };

  const addEvent = (t, kind, label) => {
    eventsGT.push({ t, kind, label });
  };

  const scaleDur = (sec) => Math.max(0.004, sec / speed);

  const leadSil = 0.080;
  const tailSil = 0.115;
  let cursor = leadSil;
  let prevEndSt = null;
  let prevEndedVoiced = false;
  let prevEndedWithCodaLink = false;
  const schwaNeutralForm = getVowelFormants('AX', false);
  let prevFormants = schwaNeutralForm;

  const firstSyl = tokens.find((tk) => tk.kind === 'syllable');
  const firstVDef = VOWEL_DEFS[firstSyl.nucleus] || VOWEL_DEFS.AX;
  pushKnot(0.0, { f0: f0Ref, av: 0.0, rd: 1.40, formants: getVowelFormants(firstVDef.segs[0].k) });

  for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
    const tok = tokens[tIdx];

    if (tok.kind === 'pause') {
      const pauseDur = scaleDur(tok.durationSec);
      const tP0 = cursor;
      const tP1 = cursor + pauseDur;
      pushKnot(tP0 + 0.006, { f0: f0Ref * 0.90, av: 0.0, ah: 0.0, rd: 1.46, formants: prevFormants });
      pushKnot(tP1 - 0.006, { f0: f0Ref * 0.93, av: 0.0, ah: 0.0, rd: 1.44, formants: prevFormants });
      addPhone(tP0, tP1, '', 'silence');
      cursor = tP1;
      prevEndSt = null;
      prevEndedVoiced = false;
      prevEndedWithCodaLink = false;
      continue;
    }

    const syl = tok;
    const prevTok = tIdx > 0 ? tokens[tIdx - 1] : null;
    const nextTok = tokens[tIdx + 1];
    const hasNextInPhrase = Boolean(nextTok && nextTok.kind === 'syllable');
    const isConnected = syl.phraseLen >= 3;
    const isUnstressed = syl.stress === 0;
    const isPrimary = syl.stress === 1;

    const vDef = VOWEL_DEFS[syl.nucleus] || VOWEL_DEFS.AX;
    const firstVForm = getVowelFormants(vDef.segs[0].k);
    const lastVForm = getVowelFormants(vDef.segs[vDef.segs.length - 1].k);

    const pitchOnset = evalEnglishPitchContour(syl, 0.0, prevEndSt);
    const f0SylStart = f0FromSt(pitchOnset.st);

    const codaSpecs = syl.coda.map((cSym) => CONSONANT_SPECS[resolveCodaSpecKey(cSym)]);
    const hasVoicelessCodaObstruent = codaSpecs.some((sp) => sp.obstruent && !sp.voiced);
    const hasVoicedCodaObstruent = !hasVoicelessCodaObstruent && codaSpecs.some((sp) => sp.obstruent && sp.voiced);
    const hasAnyCoda = syl.coda.length > 0;

    let vowelSec = vDef.baseSec;
    if (isPrimary) {
      vowelSec *= 1.08;
    } else if (syl.stress === 2) {
      vowelSec *= 0.90;
    } else {
      vowelSec = vDef.reduced ? vDef.baseSec : Math.min(0.092, vDef.baseSec * 0.56);
      if (syl.isPhraseFinal && !hasAnyCoda) vowelSec *= 1.18;
    }

    if (hasVoicelessCodaObstruent) {
      vowelSec *= 0.78;
    } else if (hasVoicedCodaObstruent) {
      vowelSec *= 1.11; // +42.3% pre-voiced lengthening!
    } else if (!hasAnyCoda && syl.isPhraseFinal && !isUnstressed) {
      vowelSec *= 1.14;
    } else if (isConnected && !syl.isPhraseFinal && isPrimary) {
      vowelSec *= 0.91;
    }

    const vowelDur = scaleDur(Math.max(0.050, vowelSec));

    const onsetLen = syl.onset.length;
    const onsetClusterMul = onsetLen >= 3 ? 0.68 : onsetLen === 2 ? 0.78 : 1.0;
    const onsetStressMul = isUnstressed ? 0.74 : isConnected && !syl.isPhraseInitial ? 0.88 : 1.0;
    const consAmpMul = isUnstressed ? 0.70 : 1.0;

    let tSylStart = null;
    let onsetF0Boost = 1.0;
    let lastOnsetSpec = null;
    let lastOnsetLocus = firstVForm;

    const anchorSilenceIfNeeded = (tAnchor, form) => {
      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tAnchor - 0.004), {
          f0: f0SylStart,
          av: 0.0,
          ah: 0.0,
          rd: 1.32,
          formants: form,
        });
      }
    };

    // -----------------------------------------------------------------------
    // A. Syllable Onset Consonants
    // -----------------------------------------------------------------------
    if (onsetLen === 0) {
      if (prevEndedWithCodaLink) {
        // Seamless English C+V resyllabification ("Think_about", "light_and"): zero glottal break!
        landmarks.push(cursor);
      } else if (prevEndedVoiced) {
        const hiatusDur = scaleDur(isUnstressed ? 0.014 : 0.028);
        const tH0 = cursor;
        const tH1 = cursor + hiatusDur;
        pushKnot(tH0 + hiatusDur * 0.45, {
          f0: f0SylStart * 0.98,
          av: isUnstressed ? 0.34 : 0.14,
          rd: baseRd + 0.28,
          ah: 0.015,
          formants: blendFormants(prevFormants, firstVForm, 0.55),
        });
        cursor = tH1;
      } else {
        anchorSilenceIfNeeded(cursor, firstVForm);
        landmarks.push(cursor);
      }
      tSylStart = cursor;
      prevEndedWithCodaLink = false;
    } else {
      prevEndedWithCodaLink = false;
      for (let cIdx = 0; cIdx < onsetLen; cIdx++) {
        const cSym = syl.onset[cIdx];
        const forceAsp = syl.onsetForceAsp && syl.onsetForceAsp[cIdx];
        const isWordIniC = syl.wordInitial && cIdx === 0;
        const specKey = resolveOnsetSpecKey(cSym, cIdx, syl.onset, syl.stress, forceAsp, isWordIniC);
        const spec = CONSONANT_SPECS[specKey];

        let nextTargetForm = firstVForm;
        if (cIdx + 1 < onsetLen) {
          const nextSpecKey = resolveOnsetSpecKey(syl.onset[cIdx + 1], cIdx + 1, syl.onset, syl.stress, false, false);
          nextTargetForm = getSpecLocus(CONSONANT_SPECS[nextSpecKey], firstVForm);
        }
        const locusForm = getSpecLocus(spec, nextTargetForm);
        const durMul = onsetClusterMul * onsetStressMul;

        if (spec.kind === 'stop_asp') {
          const clDur = scaleDur(spec.closureSec * durMul);
          const burstDur = scaleDur(spec.burstSec);
          const fricDur = scaleDur(spec.fricSec * (isUnstressed ? 0.65 : 1.0));
          const aspBase = spec.aspSec * (isUnstressed ? 0.38 : 1.0) * (onsetLen > 1 ? 0.76 : 1.0);
          const aspDur = Math.max(0.012, scaleDur(aspBase) + (isUnstressed ? votBiasSec * 0.45 : votBiasSec));

          const tCl0 = cursor;
          const tRel = tCl0 + clDur;
          const tVoi = tRel + burstDur + fricDur + aspDur;

          stopClosures.push({ start: tCl0, end: tRel });
          pushKnot(tCl0 + 0.002, { f0: f0SylStart, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
          pushKnot(tRel - 0.002, { f0: f0SylStart * 1.032, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });

          const bPeak1 = spec.velar ? clamp(locusForm[1] * 1.06, 1100 * consFreqScale, 2450 * consFreqScale) : spec.peaks[0] * consFreqScale;
          const bPeak2 = spec.velar ? spec.peaks[1] * consFreqScale : spec.peaks[1] * consFreqScale;

          consonants.push({
            start: tRel,
            end: tRel + burstDur,
            kind: 'burst',
            bpLow: spec.bp[0] * consFreqScale,
            bpHigh: spec.bp[1] * consFreqScale,
            peak1: bPeak1,
            peak2: bPeak2,
            bw1: spec.bw[0] * consFreqScale,
            bw2: spec.bw[1] * consFreqScale,
            hpStages: spec.hpStages,
            softLpHz: spec.softLpHz * consFreqScale,
            stepMix: spec.stepMix,
            ampRel: spec.burstAmp * consAmpMul,
            attackMs: 0.85,
          });

          if (fricDur > 0.003) {
            consonants.push({
              start: tRel + burstDur * 0.45,
              end: tRel + burstDur + fricDur + 0.006,
              kind: 'affricate',
              bpLow: spec.bp[0] * consFreqScale,
              bpHigh: spec.bp[1] * consFreqScale,
              peak1: bPeak1,
              peak2: bPeak2,
              bw1: spec.bw[0] * consFreqScale,
              bw2: spec.bw[1] * consFreqScale,
              hpStages: spec.hpStages,
              softLpHz: spec.softLpHz * consFreqScale,
              ampRel: spec.fricAmp * consAmpMul,
              attackMs: 1.9,
              crestFrac: 0.24,
              endFloor: 0.12,
            });
          }

          // Lips/tongue open rapidly into upcoming vowel posture during [pʰ, tʰ, kʰ] aspiration!
          pushKnot(tRel + burstDur * 0.7, {
            f0: f0SylStart * 1.032,
            av: 0.0,
            ah: spec.ahLevel * consAmpMul,
            rd: 1.48,
            formants: blendFormants(locusForm, nextTargetForm, 0.25),
          });
          pushKnot(tRel + (tVoi - tRel) * 0.50, {
            f0: f0SylStart * 1.026,
            av: 0.0,
            ah: spec.ahLevel * 0.88 * consAmpMul,
            rd: 1.42,
            formants: blendFormants(locusForm, nextTargetForm, 0.55),
          });
          pushKnot(tVoi - 0.003, {
            f0: f0SylStart * 1.022,
            av: 0.0,
            ah: spec.ahLevel * 0.48 * consAmpMul,
            rd: 1.30,
            formants: blendFormants(locusForm, nextTargetForm, 0.78),
          });

          landmarks.push(tCl0, tRel, tVoi);
          addEvent(tRel, '除阻', `${spec.ipa} 除阻`);
          addEvent(tVoi, '浊音起振', `${spec.ipa} 送气结束 / 浊音起振`);
          addPhone(tRel, tVoi, spec.ipa, 'aspiration', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'onset',
            hint: '清塞音除阻冲直条 → 送气气流结束起振',
          });

          if (tSylStart === null) tSylStart = tRel;
          cursor = tVoi;
          prevEndedVoiced = false;
          onsetF0Boost = 1.032;
        } else if (spec.kind === 'stop_unasp') {
          const isIntervocalicTap =
            cSym === 'T' &&
            isUnstressed &&
            !syl.wordInitial &&
            onsetLen === 1 &&
            prevEndedVoiced &&
            prevTok &&
            prevTok.kind === 'syllable' &&
            prevTok.coda.length === 0;

          const clDur = isIntervocalicTap ? scaleDur(0.024) : scaleDur(spec.closureSec * durMul);
          const burstDur = scaleDur(spec.burstSec * (isIntervocalicTap ? 0.8 : 1.0));
          const rawVot = scaleDur(spec.votSec * (isIntervocalicTap ? 0.72 : 1.0)) + votBiasSec * 0.25;
          const votDur = isIntervocalicTap
            ? clamp(scaleDur(0.012), 0.010, 0.016)
            : votBiasSec === 0
              ? clamp(scaleDur(spec.votSec), 0.014, 0.022)
              : clamp(rawVot, 0.010, 0.036);

          const tCl0 = cursor;
          const tRel = tCl0 + clDur;
          const tVoi = tRel + votDur;

          stopClosures.push({ start: tCl0, end: tRel });
          pushKnot(tCl0 + 0.002, {
            f0: f0SylStart,
            av: isIntervocalicTap ? 0.34 : 0.0,
            ah: 0.0,
            rd: spec.onsetRd,
            voicedStop: isIntervocalicTap ? 0.82 : 0.0,
            formants: locusForm,
          });
          pushKnot(tRel - 0.002, {
            f0: f0SylStart * 1.01,
            av: isIntervocalicTap ? 0.30 : 0.0,
            ah: 0.0,
            rd: spec.onsetRd,
            voicedStop: isIntervocalicTap ? 0.78 : 0.0,
            formants: locusForm,
          });
          pushKnot(tRel + burstDur * 0.65, {
            f0: f0SylStart * 1.015,
            av: isIntervocalicTap ? 0.42 : 0.0,
            ah: isIntervocalicTap ? 0.04 : 0.15,
            rd: spec.onsetRd,
            voicedStop: 0.0,
            formants: locusForm,
          });
          pushKnot(tVoi - 0.002, {
            f0: f0SylStart * 1.015,
            av: isIntervocalicTap ? 0.50 : 0.0,
            ah: isIntervocalicTap ? 0.02 : 0.05,
            rd: spec.onsetRd,
            voicedStop: 0.0,
            formants: blendFormants(locusForm, nextTargetForm, 0.22),
          });

          const bPeak1 = spec.velar ? clamp(locusForm[1] * 1.06, 1100 * consFreqScale, 2450 * consFreqScale) : spec.peaks[0] * consFreqScale;
          const bPeak2 = spec.peaks[1] * consFreqScale;

          consonants.push({
            start: tRel,
            end: tRel + burstDur,
            kind: 'burst',
            bpLow: spec.bp[0] * consFreqScale,
            bpHigh: spec.bp[1] * consFreqScale,
            peak1: bPeak1,
            peak2: bPeak2,
            bw1: spec.bw[0] * consFreqScale,
            bw2: spec.bw[1] * consFreqScale,
            hpStages: spec.hpStages,
            softLpHz: spec.softLpHz * consFreqScale,
            stepMix: spec.stepMix,
            ampRel: spec.burstAmp * consAmpMul * (isIntervocalicTap ? 0.55 : 1.0),
            attackMs: 0.85,
          });

          landmarks.push(tCl0, tRel, tVoi);
          addEvent(tRel, '除阻', `${spec.ipa} 去送气除阻`);
          addEvent(tVoi, '浊音起振', `${spec.ipa} 短 VOT 起振`);
          const phStart = isIntervocalicTap ? tCl0 : tRel;
          addPhone(phStart, tVoi, spec.ipa, 'stop_release', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'onset',
            hint: '不送气短除阻冲直条 → 立即起振',
          });

          if (tSylStart === null) tSylStart = phStart;
          cursor = tVoi;
          prevEndedVoiced = isIntervocalicTap;
          onsetF0Boost = isIntervocalicTap ? 1.0 : 1.020;
        } else if (spec.kind === 'tap') {
          const tapDur = clamp(scaleDur(spec.tapSec || 0.024), 0.018, 0.032);
          const t0 = cursor;
          const tMid = t0 + tapDur * 0.50;
          const t1 = t0 + tapDur;

          pushKnot(t0 + 0.003, {
            f0: f0SylStart * 0.99,
            av: 0.44,
            rd: spec.onsetRd,
            formants: blendFormants(prevFormants, locusForm, 0.70),
          });
          pushKnot(tMid, {
            f0: f0SylStart * 0.985,
            av: 0.30,
            rd: spec.onsetRd + 0.06,
            voicedStop: 0.55,
            formants: locusForm,
          });
          pushKnot(t1 - 0.002, {
            f0: f0SylStart,
            av: 0.56,
            rd: spec.onsetRd,
            voicedStop: 0.0,
            formants: blendFormants(locusForm, nextTargetForm, 0.42),
          });

          consonants.push({
            start: tMid,
            end: tMid + scaleDur(0.006),
            kind: 'burst',
            bpLow: spec.bp[0] * consFreqScale,
            bpHigh: spec.bp[1] * consFreqScale,
            peak1: spec.peaks[0] * consFreqScale,
            peak2: spec.peaks[1] * consFreqScale,
            bw1: spec.bw[0] * consFreqScale,
            bw2: spec.bw[1] * consFreqScale,
            hpStages: 1,
            softLpHz: spec.softLpHz * consFreqScale,
            stepMix: 0.18,
            ampRel: spec.burstAmp * consAmpMul,
            attackMs: 1.0,
          });

          landmarks.push(t0, t1);
          addEvent(tMid, '闪音', 'ɾ 齿龈闪音轻弹');
          addPhone(t0, t1, 'ɾ', 'tap', {
            label: 'ɾ',
            pinyinPart: 'ɾ',
            role: 'onset',
            hint: '约 24 ms 极短浊音凹陷 → 齿龈闪音 /ɾ/',
          });

          if (tSylStart === null) tSylStart = t0;
          cursor = t1;
          prevEndedVoiced = true;
          onsetF0Boost = 1.0;
        } else if (spec.kind === 'stop_voiced') {
          const clDur = scaleDur(spec.closureSec * (syl.isPhraseInitial ? 1.08 : durMul));
          const burstDur = scaleDur(spec.burstSec);
          const votDur = clamp(scaleDur(spec.votSec), 0.009, 0.015);

          const tCl0 = cursor;
          const tRel = tCl0 + clDur;
          const tVoi = tRel + votDur;
          const vBarAv = prevEndedVoiced ? 0.50 : 0.42;

          anchorSilenceIfNeeded(tCl0, locusForm);
          stopClosures.push({ start: tCl0, end: tRel });
          pushKnot(tCl0 + 0.004, {
            f0: f0SylStart * 0.955,
            av: vBarAv,
            ah: 0.0,
            rd: baseRd + 0.06,
            voicedStop: 0.94,
            formants: locusForm,
          });
          pushKnot(tRel - 0.003, {
            f0: f0SylStart * 0.962,
            av: vBarAv * 0.96,
            ah: 0.0,
            rd: baseRd + 0.05,
            voicedStop: 0.92,
            formants: locusForm,
          });
          pushKnot(tRel + 0.002, {
            f0: f0SylStart * 0.970,
            av: 0.48,
            ah: 0.0,
            rd: spec.onsetRd,
            voicedStop: 0.0,
            formants: locusForm,
          });
          pushKnot(tVoi - 0.002, {
            f0: f0SylStart * 0.980,
            av: 0.68,
            ah: 0.0,
            rd: spec.onsetRd,
            voicedStop: 0.0,
            formants: blendFormants(locusForm, nextTargetForm, 0.18),
          });

          const bPeak1 = spec.velar ? clamp(locusForm[1] * 1.04, 1000 * consFreqScale, 2350 * consFreqScale) : spec.peaks[0] * consFreqScale;
          const bPeak2 = spec.peaks[1] * consFreqScale;

          consonants.push({
            start: tRel,
            end: tRel + burstDur,
            kind: 'burst',
            bpLow: spec.bp[0] * consFreqScale,
            bpHigh: spec.bp[1] * consFreqScale,
            peak1: bPeak1,
            peak2: bPeak2,
            bw1: spec.bw[0] * consFreqScale,
            bw2: spec.bw[1] * consFreqScale,
            hpStages: spec.hpStages,
            softLpHz: spec.softLpHz * consFreqScale,
            stepMix: spec.stepMix,
            ampRel: spec.burstAmp * consAmpMul,
            attackMs: 0.95,
          });

          landmarks.push(tCl0, tRel, tVoi);
          addEvent(tCl0, '闭塞起', `${spec.ipa} 浊闭塞声杠起`);
          addEvent(tRel, '除阻', `${spec.ipa} 浊塞音除阻`);
          addEvent(tVoi, '浊音起振', `${spec.ipa} 进入元音`);
          addPhone(tCl0, tVoi, spec.ipa, 'voiced_stop', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'onset',
            hint: '低频浊音声杠 → 柔和除阻进入元音',
          });

          if (tSylStart === null) tSylStart = tCl0;
          cursor = tVoi;
          prevEndedVoiced = true;
          onsetF0Boost = 0.972;
        } else if (spec.kind === 'affricate_voiceless' || spec.kind === 'affricate_voiced') {
          const isVoiced = spec.voiced;
          const clDur = scaleDur(spec.closureSec * durMul);
          const fricDur = scaleDur(spec.fricSec * durMul);
          const aspDur = isVoiced ? 0.0 : Math.max(0.010, scaleDur(spec.aspSec * durMul) + votBiasSec * 0.6);

          const tCl0 = cursor;
          const tRel = tCl0 + clDur;
          const tEnd = tRel + fricDur + aspDur;

          if (isVoiced) anchorSilenceIfNeeded(tCl0, locusForm);
          stopClosures.push({ start: tCl0, end: tRel });

          if (isVoiced) {
            pushKnot(tCl0 + 0.004, {
              f0: f0SylStart * 0.96,
              av: prevEndedVoiced ? 0.48 : 0.38,
              rd: baseRd + 0.08,
              voicedStop: 0.90,
              formants: locusForm,
            });
            pushKnot(tRel - 0.003, {
              f0: f0SylStart * 0.965,
              av: 0.38,
              rd: baseRd + 0.08,
              voicedStop: 0.86,
              formants: locusForm,
            });
            pushKnot(tRel + fricDur * 0.5, {
              f0: f0SylStart * 0.975,
              av: 0.44,
              rd: baseRd + 0.10,
              voicedStop: 0.40,
              formants: blendFormants(locusForm, nextTargetForm, 0.20),
            });
            pushKnot(tEnd - 0.003, {
              f0: f0SylStart * 0.985,
              av: 0.58,
              rd: spec.onsetRd,
              voicedStop: 0.0,
              formants: blendFormants(locusForm, nextTargetForm, 0.38),
            });
          } else {
            pushKnot(tCl0 + 0.002, { f0: f0SylStart, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
            pushKnot(tRel - 0.002, { f0: f0SylStart * 1.025, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
            pushKnot(tRel + fricDur * 0.65, {
              f0: f0SylStart * 1.02,
              av: 0.0,
              ah: spec.ahLevel * 0.55 * consAmpMul,
              rd: 1.44,
              formants: locusForm,
            });
            pushKnot(tEnd - 0.003, {
              f0: f0SylStart * 1.02,
              av: 0.0,
              ah: spec.ahLevel * 0.48 * consAmpMul,
              rd: 1.30,
              formants: blendFormants(locusForm, nextTargetForm, 0.48),
            });
          }

          consonants.push({
            start: tRel,
            end: tEnd + 0.006,
            kind: 'affricate',
            useJetModel: true,
            manner: isVoiced ? 'affricate_unasp' : 'affricate_asp',
            holdFrac: 0.62,
            bpLow: spec.bp[0] * consFreqScale,
            bpHigh: spec.bp[1] * consFreqScale,
            zeroHz: spec.zeroHz * consFreqScale,
            peak1: spec.peaks[0] * consFreqScale,
            peak2: spec.peaks[1] * consFreqScale,
            bw1: spec.bw[0] * consFreqScale,
            bw2: spec.bw[1] * consFreqScale,
            w1: spec.w1,
            w2: spec.w2,
            jetMix: spec.jetMix,
            jetLow: spec.jetLow * consFreqScale,
            jetShelfDb: spec.jetShelfDb,
            earDipDb: spec.earDipDb,
            hpStages: spec.hpStages,
            lpStages: spec.lpStages,
            softLpHz: spec.softLpHz * consFreqScale,
            voiceMod: isVoiced ? spec.voiceMod : 0.0,
            ampRel: spec.fricAmp * consAmpMul,
            attackMs: 1.5,
            endFloor: 0.16,
          });

          landmarks.push(tCl0, tRel, tEnd);
          addEvent(tRel, '除阻', `${spec.ipa} 破擦除阻`);
          addEvent(tEnd, '摩擦结束', `${spec.ipa} 摩擦结束`);
          if (!isVoiced) addEvent(tEnd, '浊音起振', `${spec.ipa} 浊音起振`);

          const phStart = isVoiced ? tCl0 : tRel;
          addPhone(phStart, tEnd, spec.ipa, isVoiced ? 'voiced_affricate' : 'affricate_release', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'onset',
            hint: isVoiced ? '浊闭塞声杠 → 龈后浊擦释放' : '闭塞除阻 → 龈后强咝摩擦结束',
          });

          if (tSylStart === null) tSylStart = phStart;
          cursor = tEnd;
          prevEndedVoiced = isVoiced;
          onsetF0Boost = isVoiced ? 0.985 : 1.024;
        } else if (spec.kind === 'fricative') {
          const isVoiced = spec.voiced;
          // Degeminate slightly if previous syllable ended with identical sibilant ("phonetics synthesis")
          const prevSameFric =
            cIdx === 0 &&
            prevTok &&
            prevTok.kind === 'syllable' &&
            prevTok.coda.length > 0 &&
            prevTok.coda[prevTok.coda.length - 1] === cSym;
          const fricDur = scaleDur(spec.fricSec * durMul * (prevSameFric ? 0.68 : 1.0));
          const t0 = cursor;
          const t1 = t0 + fricDur;

          anchorSilenceIfNeeded(t0, locusForm);
          if (isVoiced) {
            const vAv = isUnstressed ? 0.36 : 0.45;
            pushKnot(t0 + 0.004, {
              f0: f0SylStart * 0.965,
              av: vAv,
              ah: 0.03,
              rd: baseRd + 0.12,
              voicedStop: 0.44,
              bw1: bwBase[0] + 65,
              bw2: bwBase[1] + 75,
              formants: locusForm,
            });
            pushKnot(t0 + fricDur * 0.58, {
              f0: f0SylStart * 0.972,
              av: vAv * 1.05,
              ah: 0.03,
              rd: baseRd + 0.10,
              voicedStop: 0.40,
              bw1: bwBase[0] + 60,
              bw2: bwBase[1] + 70,
              formants: blendFormants(locusForm, nextTargetForm, 0.16),
            });
            pushKnot(t1 - 0.003, {
              f0: f0SylStart * 0.985,
              av: vAv * 1.24,
              ah: 0.02,
              rd: spec.onsetRd,
              voicedStop: 0.0,
              formants: blendFormants(locusForm, nextTargetForm, 0.30),
            });
          } else {
            pushKnot(t0 + 0.004, { f0: f0SylStart, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
            pushKnot(t1 - 0.016, {
              f0: f0SylStart * 1.015,
              av: 0.0,
              ah: (spec.ahRelease ?? 0.08) * 0.7 * consAmpMul,
              rd: 1.24,
              formants: blendFormants(locusForm, nextTargetForm, 0.16),
            });
            pushKnot(t1 - 0.003, {
              f0: f0SylStart * 1.02,
              av: 0.0,
              ah: (spec.ahRelease ?? 0.08) * consAmpMul,
              rd: spec.onsetRd,
              formants: blendFormants(locusForm, nextTargetForm, 0.32),
            });
          }

          const nextIsStop = cIdx + 1 < onsetLen && ['P', 'T', 'K'].includes(syl.onset[cIdx + 1]);
          const tailOverlap = nextIsStop ? 0.002 : 0.008;

          consonants.push({
            start: t0,
            end: t1 + tailOverlap,
            kind: 'fricative',
            useJetModel: true,
            manner: 'fricative_sib',
            bpLow: spec.bp[0] * consFreqScale,
            bpHigh: spec.bp[1] * consFreqScale,
            zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
            peak1: spec.peaks[0] * consFreqScale,
            peak2: spec.peaks[1] * consFreqScale,
            bw1: spec.bw[0] * consFreqScale,
            bw2: spec.bw[1] * consFreqScale,
            w1: spec.w1,
            w2: spec.w2,
            jetMix: spec.jetMix,
            jetLow: spec.jetLow * consFreqScale,
            jetShelfDb: spec.jetShelfDb,
            earDipDb: spec.earDipDb,
            hpStages: spec.hpStages,
            lpStages: spec.lpStages,
            softLpHz: spec.softLpHz * consFreqScale,
            voiceMod: isVoiced ? spec.voiceMod : 0.0,
            ampRel: spec.fricAmp * consAmpMul,
            attackMs: spec.ipa === 'ð' ? 12 : (prevEndedVoiced || prevSameFric ? 15 : 22),
            releaseMs: nextIsStop ? 10 : (spec.ipa === 'ð' ? 14 : 20),
          });

          landmarks.push(t0, t1);
          addEvent(t1, '摩擦结束', `${spec.ipa} 摩擦结束`);
          if (!isVoiced && !nextIsStop) addEvent(t1, '浊音起振', `${spec.ipa} 浊音起振`);
          addPhone(t0, t1, spec.ipa, isVoiced ? 'voiced_fricative' : 'fricative', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'onset',
            hint: isVoiced ? '声带振动叠加调制擦音 → 进入元音' : '湍流擦音起 → 擦音结束',
          });

          if (tSylStart === null) tSylStart = t0;
          cursor = t1;
          prevEndedVoiced = isVoiced;
          onsetF0Boost = isVoiced ? 0.985 : 1.020;
        } else if (spec.kind === 'glottal_fric') {
          const fricDur = scaleDur(spec.fricSec * durMul);
          const t0 = cursor;
          const t1 = t0 + fricDur;
          const hForm = [
            Math.max(480 * invVt, nextTargetForm[0] * 0.95),
            nextTargetForm[1],
            nextTargetForm[2],
            nextTargetForm[3],
          ];

          anchorSilenceIfNeeded(t0, hForm);
          const intervocalic = prevEndedVoiced;
          pushKnot(t0 + 0.006, {
            f0: f0SylStart,
            av: intervocalic ? 0.14 : 0.0,
            ah: spec.ahLevel * 0.85 * consAmpMul,
            rd: intervocalic ? 1.72 : 1.50,
            formants: hForm,
          });
          pushKnot(t0 + fricDur * 0.55, {
            f0: f0SylStart,
            av: intervocalic ? 0.16 : 0.0,
            ah: spec.ahLevel * consAmpMul,
            rd: intervocalic ? 1.68 : 1.46,
            formants: hForm,
          });
          pushKnot(t1 - 0.004, {
            f0: f0SylStart * 1.008,
            av: intervocalic ? 0.28 : 0.04,
            ah: spec.ahLevel * 0.62 * consAmpMul,
            rd: 1.36,
            formants: nextTargetForm,
          });

          consonants.push({
            start: t0,
            end: t1 + 0.006,
            kind: 'fricative',
            bpLow: 650 * consFreqScale,
            bpHigh: 3800 * consFreqScale,
            peak1: clamp(nextTargetForm[1], 800, 3200),
            peak2: clamp(nextTargetForm[2], 1800, 4200),
            bw1: 520 * consFreqScale,
            bw2: 880 * consFreqScale,
            hpStages: 1,
            softLpHz: 4400 * consFreqScale,
            ampRel: spec.fricAmp * consAmpMul,
            attackMs: 22,
            releaseMs: 20,
          });

          landmarks.push(t0, t1);
          addEvent(t1, '摩擦结束', `h 气息擦音结束`);
          addEvent(t1, '浊音起振', `h 转入元音起振`);
          addPhone(t0, t1, 'h', 'fricative', {
            label: 'h',
            pinyinPart: 'h',
            role: 'onset',
            hint: '声门气息共振擦音 → 元音起振',
          });

          if (tSylStart === null) tSylStart = t0;
          cursor = t1;
          prevEndedVoiced = false;
          onsetF0Boost = 1.010;
        } else if (spec.kind === 'nasal') {
          const holdDur = scaleDur(spec.holdSec * durMul);
          const t0 = cursor;
          const t1 = t0 + holdDur;
          const nz = (voice === 'male' ? spec.nasZeroM : spec.nasZeroF) * invVt;
          const avScale = isUnstressed ? 0.72 : 1.0;

          anchorSilenceIfNeeded(t0, locusForm);
          pushKnot(t0 + 0.005, {
            f0: f0SylStart * 0.975,
            av: spec.holdAv * avScale * 0.88,
            rd: baseRd + 0.14,
            wNas: spec.wNas,
            nasZeroHz: nz,
            formants: locusForm,
          });
          pushKnot(t0 + holdDur * 0.55, {
            f0: f0SylStart * 0.985,
            av: spec.holdAv * avScale,
            rd: baseRd + 0.10,
            wNas: spec.wNas,
            nasZeroHz: nz,
            formants: locusForm,
          });
          pushKnot(t1 - 0.004, {
            f0: f0SylStart * 0.995,
            av: spec.holdAv * avScale * 0.98,
            rd: baseRd + 0.08,
            wNas: spec.wNas * 0.82,
            nasZeroHz: nz,
            formants: blendFormants(locusForm, nextTargetForm, 0.22),
          });

          if (!prevEndedVoiced) landmarks.push(t0);
          landmarks.push(t1);
          addEvent(t1, '浊音起振', `${spec.ipa} 鼻音释放进入元音`);
          addPhone(t0, t1, spec.ipa, 'sonorant_initial', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'onset',
            hint: '鼻腔低频共振杠 → 口腔打开进入元音',
          });

          if (tSylStart === null) tSylStart = t0;
          cursor = t1;
          prevEndedVoiced = true;
        } else if (spec.kind === 'lateral_clear' || spec.kind === 'lateral_dark') {
          const holdDur = scaleDur(spec.holdSec * durMul);
          const t0 = cursor;
          const t1 = t0 + holdDur;
          const avScale = isUnstressed ? 0.72 : 1.0;

          anchorSilenceIfNeeded(t0, locusForm);
          pushKnot(t0 + 0.005, {
            f0: f0SylStart * 0.98,
            av: spec.holdAv * avScale,
            rd: spec.onsetRd,
            wLat: spec.wLat,
            formants: locusForm,
          });
          pushKnot(t1 - 0.004, {
            f0: f0SylStart * 0.995,
            av: spec.holdAv * avScale * 1.04,
            rd: spec.onsetRd - 0.03,
            wLat: spec.wLat,
            formants: locusForm,
          });

          if (!prevEndedVoiced) landmarks.push(t0);
          landmarks.push(t1);
          addEvent(t1, '浊音起振', `${spec.ipa} 边音释放`);
          addPhone(t0, t1, spec.ipa, 'sonorant_initial', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'onset',
            hint: '舌侧边音共振杠 → 舌尖利落释放',
          });

          if (tSylStart === null) tSylStart = t0;
          cursor = t1;
          prevEndedVoiced = true;
        } else if (spec.kind === 'approximant_r' || spec.kind === 'glide') {
          const holdDur = scaleDur(spec.holdSec * durMul);
          const t0 = cursor;
          const t1 = t0 + holdDur;
          const avScale = isUnstressed ? 0.74 : 1.0;

          anchorSilenceIfNeeded(t0, locusForm);
          pushKnot(t0 + 0.005, {
            f0: f0SylStart * 0.98,
            av: spec.holdAv * avScale * (prevEndedVoiced ? 0.85 : 0.88),
            ah: spec.kind === 'approximant_r' ? 0.015 : 0.0,
            rd: spec.onsetRd,
            formants: locusForm,
          });
          pushKnot(t0 + holdDur * 0.55, {
            f0: f0SylStart * 0.99,
            av: spec.holdAv * avScale,
            ah: spec.kind === 'approximant_r' ? 0.012 : 0.0,
            rd: spec.onsetRd - 0.03,
            formants: locusForm,
          });
          pushKnot(t1 - 0.004, {
            f0: f0SylStart,
            av: spec.holdAv * avScale * 1.08,
            rd: baseRd + 0.02,
            formants: blendFormants(locusForm, nextTargetForm, 0.28),
          });

          if (!prevEndedVoiced) landmarks.push(t0);
          addEvent(t1, '浊音起振', `${spec.ipa} 滑音过渡`);
          addPhone(t0, t1, spec.ipa, 'sonorant_initial', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'onset',
            hint: spec.kind === 'approximant_r'
              ? 'F3 深度下探近音 → 平滑上滑进入元音'
              : '半元音滑音起 → 平滑进入元音核',
          });

          if (tSylStart === null) tSylStart = t0;
          cursor = t1;
          prevEndedVoiced = true;
        }

        lastOnsetSpec = spec;
        lastOnsetLocus = locusForm;
      }
    }

    // -----------------------------------------------------------------------
    // B. Vowel Nucleus / Diphthong / Schwa Reduction Trajectory
    // -----------------------------------------------------------------------
    const tVowelStart = cursor;
    const tVowelEnd = tVowelStart + vowelDur;

    const centralizeW = isUnstressed ? (vDef.reduced ? 0.44 : 0.32) : 0.0;
    const sampleCoreVowelFormants = (uFrac) => {
      let baseF;
      if (vDef.segs.length === 1) {
        baseF = getVowelFormants(vDef.segs[0].k);
      } else {
        const c0 = 0.24;
        const c1 = 0.80;
        if (uFrac <= c0) {
          baseF = getVowelFormants(vDef.segs[0].k);
        } else if (uFrac >= c1) {
          baseF = getVowelFormants(vDef.segs[1].k);
        } else {
          const gu = (uFrac - c0) / (c1 - c0);
          const w = 0.5 - 0.5 * Math.cos(Math.PI * gu);
          baseF = blendFormants(getVowelFormants(vDef.segs[0].k), getVowelFormants(vDef.segs[1].k), w);
        }
      }
      if (centralizeW > 0.01) {
        baseF = blendFormants(baseF, schwaNeutralForm, centralizeW);
      }
      return baseF;
    };

    let anticForm = null;
    let anticWeight = 0.28;
    let anticSpan = Math.min(vowelDur * 0.32, scaleDur(0.040));
    if (syl.coda.length > 0) {
      const firstCodaSpec = codaSpecs[0];
      anticForm = getSpecLocus(firstCodaSpec, lastVForm);
      if (firstCodaSpec.kind === 'lateral_dark') {
        anticWeight = 0.64;
        anticSpan = Math.min(vowelDur * 0.46, scaleDur(0.062));
      } else if (firstCodaSpec.kind === 'approximant_r') {
        anticWeight = 0.64;
        anticSpan = Math.min(vowelDur * 0.48, scaleDur(0.060));
      } else if (firstCodaSpec.velarNasal) {
        anticWeight = 0.56;
        anticSpan = Math.min(vowelDur * 0.44, scaleDur(0.052));
      } else if (firstCodaSpec.kind === 'nasal') {
        anticWeight = 0.42;
        anticSpan = Math.min(vowelDur * 0.38, scaleDur(0.048));
      } else {
        anticWeight = 0.36;
        anticSpan = Math.min(vowelDur * 0.34, scaleDur(0.042));
      }
    } else if (hasNextInPhrase && nextTok.onset.length > 0) {
      const nextC0Key = resolveOnsetSpecKey(nextTok.onset[0], 0, nextTok.onset, nextTok.stress, false, nextTok.wordInitial);
      anticForm = getSpecLocus(CONSONANT_SPECS[nextC0Key], lastVForm);
      anticWeight = 0.24;
      anticSpan = Math.min(vowelDur * 0.26, scaleDur(0.032));
    }

    const onsetTransDur = lastOnsetSpec
      ? Math.min(vowelDur * 0.46, scaleDur(lastOnsetSpec.transSec ?? 0.042))
      : 0.0;
    const onsetLocusW = lastOnsetSpec ? (lastOnsetSpec.locusWeight ?? 0.60) : 0.0;

    const sampleFullVowelFormantsAt = (t) => {
      const uFrac = clamp((t - tVowelStart) / Math.max(1e-4, vowelDur), 0.0, 1.0);
      let f = sampleCoreVowelFormants(uFrac);

      const dtOn = t - tVowelStart;
      if (onsetTransDur > 0.004 && dtOn < onsetTransDur && onsetLocusW > 0.01) {
        const u = clamp(dtOn / onsetTransDur, 0.0, 1.0);
        const wF1 = onsetLocusW * Math.pow(1.0 - u, 1.75);
        const wF23 = onsetLocusW * Math.pow(1.0 - u, 1.32);
        f = [
          f[0] * (1.0 - wF1) + lastOnsetLocus[0] * wF1,
          f[1] * (1.0 - wF23) + lastOnsetLocus[1] * wF23,
          f[2] * (1.0 - wF23) + lastOnsetLocus[2] * wF23,
          f[3] * (1.0 - wF23) + lastOnsetLocus[3] * wF23,
        ];
      }

      const dtEnd = tVowelEnd - t;
      if (anticForm && anticSpan > 0.004 && dtEnd < anticSpan) {
        const u = 1.0 - clamp(dtEnd / anticSpan, 0.0, 1.0);
        const wA = anticWeight * (0.5 - 0.5 * Math.cos(Math.PI * u));
        f = blendFormants(f, anticForm, wA);
      }
      return f;
    };

    let estSonorantCodaDur = 0.0;
    for (const csp of codaSpecs) {
      if (csp.sonorant) {
        estSonorantCodaDur += scaleDur(csp.holdSec * (hasVoicelessCodaObstruent ? 0.78 : 0.98));
      } else {
        break;
      }
    }
    const totalVoicedRhyme = vowelDur + estSonorantCodaDur;

    const avPeak = isPrimary
      ? (syl.isPhraseFinal ? 0.92 : 0.96)
      : syl.stress === 2
        ? 0.80
        : 0.46;

    const onsetWasNasal = Boolean(lastOnsetSpec && lastOnsetSpec.kind === 'nasal');
    const firstCodaIsNasal = Boolean(codaSpecs[0] && codaSpecs[0].kind === 'nasal');
    const firstCodaIsVoicelessStop = Boolean(
      codaSpecs[0] && (codaSpecs[0].kind === 'stop_unasp' || codaSpecs[0].kind === 'affricate_voiceless')
    );

    let nextOnsetIsVoiceless = false;
    if (hasNextInPhrase && nextTok.onset.length > 0) {
      const nKey = resolveOnsetSpecKey(nextTok.onset[0], 0, nextTok.onset, nextTok.stress, false, nextTok.wordInitial);
      nextOnsetIsVoiceless = !CONSONANT_SPECS[nKey].voiced;
    }

    const vowelNeedsCleanMuteEnd =
      (!hasAnyCoda && (!hasNextInPhrase || nextOnsetIsVoiceless)) ||
      firstCodaIsVoicelessStop ||
      Boolean(codaSpecs[0] && codaSpecs[0].obstruent && !codaSpecs[0].voiced);

    const numVKnots = 8;
    for (let k = 0; k <= numVKnots; k++) {
      const frac = k / numVKnots;
      const tK = tVowelStart + frac * vowelDur;
      const uRhyme = clamp((tK - tVowelStart) / Math.max(1e-4, totalVoicedRhyme), 0.0, 1.0);
      const pc = evalEnglishPitchContour(syl, uRhyme, prevEndSt);

      const dtOn = tK - tVowelStart;
      const f0Perturb = dtOn < 0.028 ? 1.0 + (onsetF0Boost - 1.0) * (1.0 - dtOn / 0.028) : 1.0;
      const f0K = f0FromSt(pc.st) * f0Perturb;

      const carryNas = onsetWasNasal && dtOn < 0.052 ? 0.68 * Math.pow(1.0 - dtOn / 0.052, 1.6) : 0.0;
      const preNas = firstCodaIsNasal && frac > 0.56 ? 0.48 * Math.pow((frac - 0.56) / 0.44, 1.2) : 0.0;
      const wNasK = Math.max(carryNas, preNas);
      const nasZ = firstCodaIsNasal && preNas >= carryNas
        ? (voice === 'male' ? codaSpecs[0].nasZeroM : codaSpecs[0].nasZeroF) * invVt
        : lastOnsetSpec && onsetWasNasal
          ? (voice === 'male' ? lastOnsetSpec.nasZeroM : lastOnsetSpec.nasZeroF) * invVt
          : defaultNasZero;

      const rise = 1.0 - (prevEndedVoiced ? 0.20 : 0.32) * Math.exp(-frac / 0.14);
      const relax = frac > 0.38 ? 1.0 - (hasAnyCoda ? 0.12 : 0.24) * Math.pow((frac - 0.38) / 0.62, 1.35) : 1.0;
      let avK = avPeak * rise * relax;
      let ahK = 0.0;

      if (k === 0) {
        avK = prevEndedVoiced ? Math.max(avPeak * 0.70, 0.40) : avPeak * 0.56;
      } else if (k === numVKnots && vowelNeedsCleanMuteEnd) {
        const taperDt = Math.min(firstCodaIsVoicelessStop ? 0.014 : 0.024, vowelDur * 0.20);
        const tTaper = tK - taperDt;
        pushKnot(tTaper, {
          f0: f0K,
          av: avPeak * (firstCodaIsVoicelessStop ? 0.48 : 0.36),
          rd: baseRd + pc.rdMod + (firstCodaIsVoicelessStop ? 0.04 : 0.22),
          ah: !hasAnyCoda && !hasNextInPhrase ? 0.05 : 0.0,
          wNas: wNasK,
          nasZeroHz: nasZ,
          allowNasalBias: true,
          creak: firstCodaIsVoicelessStop ? 0.06 : pc.creak,
          formants: sampleFullVowelFormantsAt(tTaper),
        });
        avK = 0.0;
        ahK = !hasAnyCoda && !hasNextInPhrase ? 0.04 : 0.0;
      }

      const f0EffortRd = -0.05 * (pc.st / 3.0);
      const rdK = baseRd + pc.rdMod + f0EffortRd + (isUnstressed ? 0.12 : 0.0);

      pushKnot(tK, {
        f0: f0K,
        av: avK,
        rd: rdK,
        ah: ahK,
        wNas: avK > 0.02 ? wNasK : 0.0,
        nasZeroHz: nasZ,
        allowNasalBias: avK > 0.02,
        wLat: 0.0,
        creak: pc.creak,
        formants: sampleFullVowelFormantsAt(tK),
      });
    }

    const vowelIpa = vDef.ipa;
    addPhone(tVowelStart, tVowelEnd, vowelIpa, 'vowel', {
      label: vowelIpa,
      pinyinPart: vowelIpa,
      role: 'nucleus',
      hint: vDef.diphthong
        ? '元音起振 → 双元音共振峰平滑滑动'
        : isUnstressed
          ? '弱读短元音核心段'
          : '元音稳定共振峰核心段',
    });

    cursor = tVowelEnd;
    prevFormants = sampleFullVowelFormantsAt(tVowelEnd);
    prevEndedVoiced = !vowelNeedsCleanMuteEnd;

    if (!hasAnyCoda) {
      addEvent(tVowelEnd, '元音结束', `${syl.ipa} 元音结束`);
      const pcEnd = evalEnglishPitchContour(syl, 1.0, prevEndSt);
      prevEndSt = pcEnd.st;
      if (vowelNeedsCleanMuteEnd) landmarks.push(tVowelEnd);
    }

    // -----------------------------------------------------------------------
    // C. Syllable Coda Consonants
    // -----------------------------------------------------------------------
    const codaLen = syl.coda.length;
    const codaClusterMul = codaLen >= 3 ? 0.68 : codaLen === 2 ? 0.84 : 1.0;

    for (let cIdx = 0; cIdx < codaLen; cIdx++) {
      const spec = codaSpecs[cIdx];
      const isLastCoda = cIdx === codaLen - 1;
      const nextCodaSpec = !isLastCoda ? codaSpecs[cIdx + 1] : null;
      const nextCodaVoiceless = Boolean(nextCodaSpec && !nextCodaSpec.voiced);

      let nextSylStartsVoicelessOrPause = !hasNextInPhrase;
      let nextSylStartsConsonant = false;
      const nextSylStartsVowel = Boolean(hasNextInPhrase && nextTok.onset.length === 0);
      if (hasNextInPhrase && nextTok.onset.length > 0) {
        nextSylStartsConsonant = true;
        const nSpec = CONSONANT_SPECS[
          resolveOnsetSpecKey(nextTok.onset[0], 0, nextTok.onset, nextTok.stress, false, nextTok.wordInitial)
        ];
        nextSylStartsVoicelessOrPause = !nSpec.voiced;
      }
      const needsCleanEnd = isLastCoda ? nextSylStartsVoicelessOrPause : nextCodaVoiceless;

      const codaForm = getSpecLocus(spec, prevFormants);
      const uPitch = clamp(0.75 + 0.25 * ((cIdx + 1) / codaLen), 0.0, 1.0);
      const pcCoda = evalEnglishPitchContour(syl, uPitch, prevEndSt);
      const f0Coda = f0FromSt(pcCoda.st);

      if (spec.kind === 'nasal') {
        const clipMul = hasVoicelessCodaObstruent ? 0.78 : syl.isPhraseFinal && isLastCoda ? 1.12 : 0.96;
        const holdDur = scaleDur(spec.holdSec * codaClusterMul * clipMul);
        const t0 = cursor;
        const t1 = t0 + holdDur;
        const nz = (voice === 'male' ? spec.nasZeroM : spec.nasZeroF) * invVt;

        addEvent(t0, '鼻音起', `${spec.ipa} 鼻韵尾起`);
        pushKnot(t0 + 0.010, {
          f0: f0Coda,
          av: avPeak * 0.62,
          rd: baseRd + pcCoda.rdMod + 0.10,
          wNas: spec.wNas,
          nasZeroHz: nz,
          allowNasalBias: true,
          creak: pcCoda.creak,
          formants: blendFormants(prevFormants, codaForm, 0.76),
        });
        pushKnot(t1 - 0.010, {
          f0: f0Coda * 0.985,
          av: needsCleanEnd ? avPeak * 0.34 : avPeak * 0.48,
          rd: baseRd + pcCoda.rdMod + 0.18,
          wNas: spec.wNas,
          nasZeroHz: nz,
          allowNasalBias: true,
          creak: pcCoda.creak,
          formants: codaForm,
        });
        if (needsCleanEnd) {
          pushKnot(t1, {
            f0: f0Coda * 0.98,
            av: 0.0,
            rd: baseRd + 0.24,
            wNas: 0.0,
            nasZeroHz: nz,
            formants: codaForm,
          });
          landmarks.push(t1);
        }

        addPhone(t0, t1, spec.ipa, 'coda_nasal', {
          label: spec.ipa,
          pinyinPart: spec.ipa,
          role: 'coda',
          hint: '高频消退 → 鼻韵尾共振收束',
        });
        if (isLastCoda) addEvent(t1, '元音结束', `${syl.ipa} 音节结束`);
        cursor = t1;
        prevFormants = codaForm;
        prevEndedVoiced = !needsCleanEnd;
        if (isLastCoda && nextSylStartsVowel) prevEndedWithCodaLink = true;
      } else if (spec.kind === 'lateral_dark') {
        const clipMul = hasVoicelessCodaObstruent ? 0.78 : syl.isPhraseFinal && isLastCoda ? 1.16 : 1.0;
        const holdDur = scaleDur(spec.holdSec * codaClusterMul * clipMul);
        const t0 = cursor;
        const t1 = t0 + holdDur;

        pushKnot(t0 + 0.010, {
          f0: f0Coda,
          av: avPeak * 0.68,
          rd: baseRd + pcCoda.rdMod + 0.06,
          wLat: spec.wLat,
          creak: pcCoda.creak,
          formants: blendFormants(prevFormants, codaForm, 0.80),
        });
        pushKnot(t1 - 0.012, {
          f0: f0Coda * 0.985,
          av: needsCleanEnd ? avPeak * 0.36 : avPeak * 0.50,
          rd: baseRd + pcCoda.rdMod + 0.16,
          wLat: spec.wLat,
          creak: pcCoda.creak,
          formants: codaForm,
        });
        if (needsCleanEnd) {
          pushKnot(t1, {
            f0: f0Coda * 0.98,
            av: 0.0,
            rd: baseRd + 0.24,
            wLat: 0.0,
            formants: codaForm,
          });
          landmarks.push(t1);
        }

        addPhone(t0, t1, 'ɫ', 'coda_lateral', {
          label: 'ɫ',
          pinyinPart: 'ɫ',
          role: 'coda',
          hint: 'F2 下沉至软腭区 → 词尾暗边音 [ɫ] 共鸣',
        });
        if (isLastCoda) addEvent(t1, '元音结束', `${syl.ipa} 暗边音结束`);
        cursor = t1;
        prevFormants = codaForm;
        prevEndedVoiced = !needsCleanEnd;
        if (isLastCoda && nextSylStartsVowel) prevEndedWithCodaLink = true;
      } else if (spec.kind === 'approximant_r') {
        const clipMul = hasVoicelessCodaObstruent ? 0.76 : syl.isPhraseFinal && isLastCoda ? 1.12 : 0.96;
        const holdDur = scaleDur(spec.holdSec * codaClusterMul * clipMul);
        const t0 = cursor;
        const t1 = t0 + holdDur;

        pushKnot(t0 + 0.010, {
          f0: f0Coda,
          av: avPeak * 0.70,
          rd: baseRd + pcCoda.rdMod + 0.06,
          creak: pcCoda.creak,
          formants: blendFormants(prevFormants, codaForm, 0.78),
        });
        pushKnot(t1 - 0.010, {
          f0: f0Coda * 0.985,
          av: needsCleanEnd ? avPeak * 0.34 : avPeak * 0.52,
          rd: baseRd + pcCoda.rdMod + 0.16,
          creak: pcCoda.creak,
          formants: codaForm,
        });
        if (needsCleanEnd) {
          pushKnot(t1, {
            f0: f0Coda * 0.98,
            av: 0.0,
            rd: baseRd + 0.24,
            formants: codaForm,
          });
          landmarks.push(t1);
        }

        addPhone(t0, t1, 'ɹ', 'coda_approximant', {
          label: 'ɹ',
          pinyinPart: 'ɹ',
          role: 'coda',
          hint: 'F3 深度下探 → 美式儿化韵尾收束',
        });
        if (isLastCoda) addEvent(t1, '元音结束', `${syl.ipa} 卷舌尾结束`);
        cursor = t1;
        prevFormants = codaForm;
        prevEndedVoiced = !needsCleanEnd;
        if (isLastCoda && nextSylStartsVowel) prevEndedWithCodaLink = true;
      } else if (spec.kind === 'stop_unasp') {
        if (cIdx === 0) addEvent(cursor, '元音结束', `${vowelIpa} 闭塞截断`);
        const isPreConsonantal = !isLastCoda || (hasNextInPhrase && nextSylStartsConsonant);
        const isCodaLinkToVowel = isLastCoda && nextSylStartsVowel;
        const clDur = scaleDur((isCodaLinkToVowel ? 0.028 : isPreConsonantal ? 0.042 : 0.050) * codaClusterMul);

        if (isPreConsonantal) {
          // True phonetic unreleased stop (失爆): hold closure without burst before following consonant (apt, act, kept, football)
          const tCl0 = cursor;
          const tEnd = tCl0 + clDur;
          stopClosures.push({ start: tCl0, end: tEnd });
          pushKnot(tCl0 + 0.002, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.32, formants: codaForm });
          pushKnot(tEnd - 0.002, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.32, formants: codaForm });
          landmarks.push(tCl0, tEnd);
          addEvent(tCl0, '失爆', `${spec.ipa}̚ 辅音前不除阻`);
          addPhone(tCl0, tEnd, `${spec.ipa}̚`, 'coda_stop_unreleased', {
            label: `${spec.ipa}̚`,
            pinyinPart: `${spec.ipa}̚`,
            role: 'coda',
            hint: '辅音前词尾清塞音失爆（无除阻脉冲）',
          });
          cursor = tEnd;
          prevFormants = codaForm;
          prevEndedVoiced = false;
        } else {
          const relDur = scaleDur(isCodaLinkToVowel ? 0.015 : 0.028);
          const tCl0 = cursor;
          const tRel = tCl0 + clDur;
          const tEnd = tRel + relDur;

          stopClosures.push({ start: tCl0, end: tRel });
          pushKnot(tCl0 + 0.002, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.32, formants: codaForm });
          pushKnot(tRel - 0.002, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.32, formants: codaForm });
          pushKnot(tRel + relDur * 0.35, {
            f0: f0Coda,
            av: 0.0,
            ah: isCodaLinkToVowel ? 0.10 : 0.14,
            rd: 1.36,
            formants: codaForm,
          });
          pushKnot(tEnd, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.40, formants: codaForm });

          const bPeak1 = spec.velar ? clamp(codaForm[1] * 1.05, 1050 * consFreqScale, 2400 * consFreqScale) : spec.peaks[0] * consFreqScale;
          const bPeak2 = spec.peaks[1] * consFreqScale;
          const relAmpMul = isCodaLinkToVowel ? 0.42 : 0.64;

          consonants.push({
            start: tRel,
            end: tRel + scaleDur(spec.burstSec),
            kind: 'burst',
            bpLow: spec.bp[0] * consFreqScale,
            bpHigh: spec.bp[1] * consFreqScale,
            peak1: bPeak1,
            peak2: bPeak2,
            bw1: spec.bw[0] * consFreqScale,
            bw2: spec.bw[1] * consFreqScale,
            hpStages: spec.hpStages,
            softLpHz: spec.softLpHz * consFreqScale,
            stepMix: spec.stepMix * 0.8,
            ampRel: (spec.burstAmp * relAmpMul) * (isLastCoda && !hasNextInPhrase ? 0.36 : 0.20),
            attackMs: 0.9,
          });

          landmarks.push(tCl0, tRel);
          addEvent(tRel, '除阻', `${spec.ipa} 词尾轻除阻`);
          addPhone(tRel, tEnd, spec.ipa, 'coda_stop_release', {
            label: spec.ipa,
            pinyinPart: spec.ipa,
            role: 'coda',
            hint: '词尾无声闭塞后轻巧除阻脉冲',
          });

          cursor = tEnd;
          prevFormants = codaForm;
          prevEndedVoiced = false;
          if (isCodaLinkToVowel) prevEndedWithCodaLink = true;
        }
      } else if (spec.kind === 'stop_voiced') {
        if (cIdx === 0) addEvent(cursor, '元音结束', `${vowelIpa} 转入浊闭塞`);
        const isPreConsonantal = !isLastCoda || (hasNextInPhrase && nextSylStartsConsonant);
        const isCodaLinkToVowel = isLastCoda && nextSylStartsVowel;
        const clDur = scaleDur((isCodaLinkToVowel ? 0.028 : isPreConsonantal ? 0.032 : 0.044) * codaClusterMul);
        const relDur = scaleDur(isPreConsonantal ? 0.012 : 0.018);
        const tCl0 = cursor;
        const tRel = tCl0 + clDur;
        const tEnd = tRel + relDur;

        stopClosures.push({ start: tCl0, end: tRel });
        pushKnot(tCl0 + 0.004, {
          f0: f0Coda * 0.97,
          av: 0.46,
          rd: baseRd + 0.14,
          voicedStop: 0.90,
          formants: codaForm,
        });
        pushKnot(tRel - 0.003, {
          f0: f0Coda * 0.95,
          av: 0.36,
          rd: baseRd + 0.18,
          voicedStop: 0.86,
          formants: codaForm,
        });
        pushKnot(tRel + 0.003, {
          f0: f0Coda * 0.94,
          av: needsCleanEnd ? 0.16 : 0.38,
          rd: baseRd + 0.22,
          voicedStop: 0.0,
          formants: codaForm,
        });
        if (needsCleanEnd) {
          pushKnot(tEnd, { f0: f0Coda * 0.93, av: 0.0, rd: 1.42, voicedStop: 0.0, formants: codaForm });
        }

        const bPeak1 = spec.velar ? clamp(codaForm[1] * 1.04, 1000 * consFreqScale, 2350 * consFreqScale) : spec.peaks[0] * consFreqScale;
        const bPeak2 = spec.peaks[1] * consFreqScale;

        consonants.push({
          start: tRel,
          end: tRel + scaleDur(spec.burstSec),
          kind: 'burst',
          bpLow: spec.bp[0] * consFreqScale,
          bpHigh: spec.bp[1] * consFreqScale,
          peak1: bPeak1,
          peak2: bPeak2,
          bw1: spec.bw[0] * consFreqScale,
          bw2: spec.bw[1] * consFreqScale,
          hpStages: spec.hpStages,
          softLpHz: spec.softLpHz * consFreqScale,
          stepMix: spec.stepMix * 0.75,
          ampRel: spec.burstAmp * (isPreConsonantal ? 0.32 : 0.56),
          attackMs: 1.0,
        });

        landmarks.push(tCl0, tRel, tEnd);
        addEvent(tRel, '除阻', `${spec.ipa} 词尾浊除阻`);
        addPhone(tCl0, tEnd, spec.ipa, 'coda_voiced_stop', {
          label: spec.ipa,
          pinyinPart: spec.ipa,
          role: 'coda',
          hint: '词尾浊塞音低频声杠 → 柔和释放',
        });

        cursor = tEnd;
        prevFormants = codaForm;
        prevEndedVoiced = !needsCleanEnd;
        if (isCodaLinkToVowel) prevEndedWithCodaLink = true;
      } else if (spec.kind === 'fricative' || spec.kind === 'affricate_voiceless' || spec.kind === 'affricate_voiced') {
        if (cIdx === 0) addEvent(cursor, '元音结束', `${vowelIpa} 进入韵尾擦音`);
        const isAff = spec.kind.startsWith('affricate');
        const isVoiced = spec.voiced;
        const nextSameSibilant =
          isLastCoda &&
          hasNextInPhrase &&
          nextTok.onset.length > 0 &&
          nextTok.onset[0] === syl.coda[cIdx];
        const clDur = isAff ? scaleDur(0.040 * codaClusterMul) : 0.0;
        const fricBase = isAff
          ? spec.fricSec
          : spec.fricSec * (nextSameSibilant ? 0.58 : isVoiced ? 0.88 : hasNextInPhrase ? 0.82 : 1.04);
        const fricDur = scaleDur(fricBase * codaClusterMul);

        const t0 = cursor;
        const tRel = t0 + clDur;
        const t1 = tRel + fricDur;

        if (isAff) {
          stopClosures.push({ start: t0, end: tRel });
          pushKnot(t0 + 0.003, {
            f0: f0Coda * 0.97,
            av: isVoiced ? 0.40 : 0.0,
            rd: baseRd + 0.12,
            voicedStop: isVoiced ? 0.88 : 0.0,
            formants: codaForm,
          });
          pushKnot(tRel - 0.002, {
            f0: f0Coda * 0.96,
            av: isVoiced ? 0.34 : 0.0,
            rd: baseRd + 0.14,
            voicedStop: isVoiced ? 0.84 : 0.0,
            formants: codaForm,
          });
          addEvent(tRel, '除阻', `${spec.ipa} 词尾破擦除阻`);
        }

        if (isVoiced) {
          pushKnot(tRel + 0.004, {
            f0: f0Coda * 0.96,
            av: 0.40,
            rd: baseRd + 0.14,
            voicedStop: 0.42,
            bw1: bwBase[0] + 65,
            bw2: bwBase[1] + 75,
            formants: codaForm,
          });
          pushKnot(t1 - 0.006, {
            f0: f0Coda * 0.94,
            av: needsCleanEnd ? 0.18 : 0.34,
            rd: baseRd + 0.22,
            voicedStop: 0.36,
            formants: codaForm,
          });
          if (needsCleanEnd) {
            pushKnot(t1, { f0: f0Coda * 0.93, av: 0.0, rd: 1.42, voicedStop: 0.0, formants: codaForm });
          }
        } else {
          pushKnot(tRel + 0.003, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.32, formants: codaForm });
          pushKnot(t1, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.38, formants: codaForm });
        }

        consonants.push({
          start: tRel,
          end: t1,
          kind: isAff ? 'affricate' : 'fricative',
          useJetModel: true,
          manner: isAff ? 'affricate_unasp' : 'fricative_sib',
          bpLow: spec.bp[0] * consFreqScale,
          bpHigh: spec.bp[1] * consFreqScale,
          zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
          peak1: spec.peaks[0] * consFreqScale,
          peak2: spec.peaks[1] * consFreqScale,
          bw1: spec.bw[0] * consFreqScale,
          bw2: spec.bw[1] * consFreqScale,
          w1: spec.w1,
          w2: spec.w2,
          jetMix: spec.jetMix,
          jetLow: spec.jetLow * consFreqScale,
          jetShelfDb: spec.jetShelfDb,
          earDipDb: spec.earDipDb,
          hpStages: spec.hpStages,
          lpStages: spec.lpStages,
          softLpHz: spec.softLpHz * consFreqScale,
          voiceMod: isVoiced ? spec.voiceMod : 0.0,
          ampRel: spec.fricAmp * 0.88,
          attackMs: isAff ? 1.5 : 16,
          releaseMs: nextSameSibilant ? 12 : 22,
        });

        landmarks.push(t0, t1);
        addEvent(t1, '摩擦结束', `${spec.ipa} 词尾摩擦结束`);
        const phStart = isAff && !isVoiced ? tRel : t0;
        addPhone(phStart, t1, spec.ipa, isVoiced ? 'coda_voiced_fricative' : 'coda_fricative', {
          label: spec.ipa,
          pinyinPart: spec.ipa,
          role: 'coda',
          hint: isVoiced ? '词尾浊擦音（声带调制湍流）收束' : '词尾清擦音湍流收束',
        });

        cursor = t1;
        prevFormants = codaForm;
        prevEndedVoiced = isVoiced && !needsCleanEnd;
        if (isLastCoda && nextSylStartsVowel) prevEndedWithCodaLink = true;
      }

      prevEndSt = pcCoda.st;
    }

    const sylToneNum = syl.stress === 1 ? 1 : syl.stress === 2 ? 2 : 5;
    syllablesGT.push({
      xmin: tSylStart ?? tVowelStart,
      xmax: cursor,
      text: syl.syllableText || syl.ipa,
      pinyin: syl.ipa,
      phonetic: syl.ipa,
      arpabet: syl.arpabet,
      stress: syl.stress,
      tone: sylToneNum,
    });

    if (!hasNextInPhrase) {
      pushKnot(cursor + 0.006, {
        f0: f0Ref * 0.86,
        av: 0.0,
        ah: 0.0,
        rd: 1.46,
        wNas: 0.0,
        wLat: 0.0,
        voicedStop: 0.0,
        formants: prevFormants,
      });
    }
  }

  const totalDuration = cursor + tailSil;
  pushKnot(totalDuration, {
    f0: f0Ref * 0.86,
    av: 0.0,
    ah: 0.0,
    rd: 1.48,
    wNas: 0.0,
    wLat: 0.0,
    voicedStop: 0.0,
    formants: prevFormants,
  });

  addPhone(cursor, totalDuration, '', 'silence');

  const fullSyllables = [];
  let sCur = 0.0;
  for (const sy of syllablesGT) {
    if (sy.xmin > sCur + 1e-4) {
      fullSyllables.push({
        xmin: sCur,
        xmax: sy.xmin,
        text: '',
        pinyin: '',
        phonetic: '',
        stress: 0,
        tone: 0,
      });
    }
    const xmin = fullSyllables.length > 0 ? fullSyllables[fullSyllables.length - 1].xmax : sy.xmin;
    fullSyllables.push({ ...sy, xmin });
    sCur = sy.xmax;
  }
  if (totalDuration > sCur + 1e-4) {
    fullSyllables.push({
      xmin: sCur,
      xmax: totalDuration,
      text: '',
      pinyin: '',
      phonetic: '',
      stress: 0,
      tone: 0,
    });
  }

  if (phonesGT.length > 0) phonesGT[phonesGT.length - 1].xmax = totalDuration;
  if (fullSyllables.length > 0) fullSyllables[fullSyllables.length - 1].xmax = totalDuration;
  eventsGT.sort((a, b) => a.t - b.t);

  let boundaryCount = 0;
  let lastBnd = -1;
  for (let i = 0; i < phonesGT.length - 1; i++) {
    const t = phonesGT[i].xmax;
    if (t <= 0.002 || t >= totalDuration - 0.002) continue;
    if (lastBnd >= 0 && t - lastBnd <= 0.001) continue;
    boundaryCount++;
    lastBnd = t;
  }

  const targetGuide = {
    segments: targetGuideSegments,
    segmentCount: targetGuideSegments.length,
    boundaryCount,
    summary: `本题目标：切出 ${targetGuideSegments.length} 个音段（共 ${boundaryCount} 条边界），静音与闭塞留空`,
    ruleSummary:
      '静音与清塞音闭塞留空，按音段顺序切出辅音释放/摩擦、元音核及韵尾边界（注意 /s/ 后清塞音去送气短 VOT 与词尾清浊前元音时长差异）',
  };

  const plan = {
    duration: totalDuration,
    voice,
    f0Ref,
    vtScale,
    seed,
    noiseFloorDb,
    knots,
    landmarks: landmarks.sort((a, b) => a - b),
    stopClosures,
    consonants,
  };

  const groundTruth = {
    duration: totalDuration,
    syllables: fullSyllables,
    phones: phonesGT,
    events: eventsGT,
    targetGuide,
  };

  return {
    plan,
    groundTruth,
    tokens,
    meta: {
      lang: 'en',
      voice,
      f0Ref,
      vtScale,
      speed,
      syllableCount: syllablesGT.length,
    },
  };
}

export const compileUtterance = compileEnglishUtterance;
