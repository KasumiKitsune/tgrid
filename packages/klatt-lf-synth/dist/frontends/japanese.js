/**
 * klatt-lf-synth — Japanese Phonetics Frontend & Ground-Truth Compiler
 *
 * Zero-dependency ES Module providing:
 *  - Pure-rule Hiragana, Katakana, Hepburn/Kunrei Romaji & core Kanji parser
 *  - Yōon (拗音), Sokuon (促音 っ/ッ), Chōon (长音 ー/おう/えい/āīūēō) & Moraic Nasal (ん/ン)
 *  - Accurate 5-vowel formant targets featuring unrounded/compressed Japanese /ɯ/ ([ɯᵝ])
 *  - Homorganic 4-way moraic nasal assimilation ([m], [n], [ŋ], [ɰ̃])
 *  - Place-accurate front/back velar allophones (き [kʲi] vs か [ka]), medium-short VOT,
 *    true voice-bar voiced stops (voicedStop + stopClosures) + intervocalic [ɣ~ŋ] lenition,
 *    bilabial [ɸ], palatal [ç], alveolo-palatal [ɕ/tɕ/dʑ] (dipole jet model), and 24 ms tap [ɾ]
 *  - Context-conditioned High-Vowel Devoicing (i̥ / ɯ̥) with A/B laboratory switch
 *  - Tokyo Pitch Accent (頭高 / 中高 / 尾高 / 平板 + 初頭低下 + downstep catathesis)
 */

const clamp = (v, lo, hi, fallback = lo) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return n < lo ? lo : n > hi ? hi : n;
};
const dbToLin = (db) => Math.pow(10.0, db / 20.0);

// ---------------------------------------------------------------------------
// 1. Dual-Gender Japanese 5-Vowel & Allophonic Formant Table (F1..F4 in Hz)
//    Note: Japanese /ɯ/ (う/ウ [ɯᵝ]) is unrounded/compressed, yielding
//    markedly higher F2 (Female ~1445 Hz, Male ~1235 Hz) than rounded [u].
// ---------------------------------------------------------------------------

export const JAPANESE_VOWEL_FORMANTS = Object.freeze({
  female: Object.freeze(Object.assign(Object.create(null), {
    a:         [825, 1485, 2960, 4100],
    i:         [312, 2775, 3455, 4200],
    u:         [344, 1445, 2765, 3985],
    e:         [512, 2230, 3070, 4120],
    o:         [492,  955, 2790, 3990],
    // Contextual vowel allophones & nasal targets
    u_coronal: [334, 1510, 2825, 4020],
    u_palatal: [328, 1680, 2920, 4060],
    a_palatal: [795, 1625, 3020, 4130],
    o_palatal: [482, 1085, 2830, 4010],
    N_m:       [295, 1120, 2560, 3920],
    N_n:       [318, 1865, 2940, 4050],
    N_np:      [305, 2240, 3120, 4110],
    N_ng:      [340, 1290, 2520, 3950],
    N_ng_i:    [320, 2180, 2660, 4020],
    N_uvular:  [392, 1285, 2685, 3965],
  })),
  male: Object.freeze(Object.assign(Object.create(null), {
    a:         [718, 1285, 2555, 3540],
    i:         [278, 2305, 3075, 3690],
    u:         [306, 1235, 2395, 3465],
    e:         [452, 1900, 2660, 3570],
    o:         [432,  835, 2450, 3470],
    // Contextual vowel allophones & nasal targets
    u_coronal: [298, 1288, 2445, 3500],
    u_palatal: [292, 1435, 2525, 3535],
    a_palatal: [692, 1405, 2605, 3565],
    o_palatal: [424,  945, 2485, 3490],
    N_m:       [260,  975, 2240, 3420],
    N_n:       [282, 1595, 2560, 3520],
    N_np:      [272, 1910, 2710, 3580],
    N_ng:      [302, 1110, 2210, 3445],
    N_ng_i:    [285, 1860, 2340, 3510],
    N_uvular:  [346, 1105, 2360, 3455],
  })),
});

export const VOWEL_FORMANTS = JAPANESE_VOWEL_FORMANTS;

// ---------------------------------------------------------------------------
// 2. Japanese Consonant Physical Acoustic Specifications (Female 1.0x base)
// ---------------------------------------------------------------------------

export const CONSONANT_SPECS_FEMALE = Object.freeze(Object.assign(Object.create(null), {
  // Voiceless stops: medium-short VOT (~25-40 ms word-initial)
  p: {
    type: 'stop_voiceless',
    phoneLabel: 'p',
    closureSec: 0.054,
    burstSec: 0.0065,
    votSec: 0.025,
    ahLevel: 0.34,
    locus: [242, 910, 2550, 3900],
    bp: [340, 2800],
    peaks: [800, 1740],
    bw: [320, 560],
    hpStages: 1,
    softLpHz: 3150,
    stepMix: 0.44,
    burstAmp: 0.260,
    onsetRd: 1.02,
    locusWeight: 0.70,
    transSec: 0.040,
  },
  p_i: {
    type: 'stop_voiceless',
    phoneLabel: 'p',
    closureSec: 0.054,
    burstSec: 0.0065,
    votSec: 0.027,
    ahLevel: 0.34,
    locus: [242, 1460, 2820, 4020],
    bp: [340, 2700],
    peaks: [880, 1980],
    bw: [320, 560],
    hpStages: 1,
    softLpHz: 3000,
    stepMix: 0.44,
    burstAmp: 0.248,
    onsetRd: 1.02,
    locusWeight: 0.74,
    transSec: 0.044,
  },
  pj: {
    type: 'stop_voiceless',
    phoneLabel: 'pʲ',
    closureSec: 0.054,
    burstSec: 0.007,
    votSec: 0.029,
    ahLevel: 0.36,
    locus: [245, 1680, 2920, 4060],
    bp: [360, 2950],
    peaks: [920, 2120],
    bw: [330, 580],
    hpStages: 1,
    softLpHz: 3250,
    stepMix: 0.42,
    burstAmp: 0.248,
    onsetRd: 1.03,
    locusWeight: 0.74,
    transSec: 0.052,
    palatalGlide: true,
  },
  t: {
    type: 'stop_voiceless',
    phoneLabel: 't',
    closureSec: 0.054,
    burstSec: 0.0065,
    votSec: 0.029,
    ahLevel: 0.38,
    locus: [268, 1940, 2980, 4080],
    bp: [2100, 6650],
    peaks: [3600, 5200],
    bw: [400, 700],
    hpStages: 2,
    softLpHz: 7250,
    stepMix: 0.20,
    burstAmp: 0.279,
    onsetRd: 1.03,
    locusWeight: 0.66,
    transSec: 0.038,
  },
  k: {
    type: 'stop_voiceless',
    phoneLabel: 'k',
    closureSec: 0.054,
    burstSec: 0.0085,
    votSec: 0.034,
    ahLevel: 0.42,
    locus: [295, 1760, 2220, 3960],
    bp: [1120, 4300],
    peaks: [1640, 2680],
    bw: [210, 430],
    hpStages: 1,
    softLpHz: 4500,
    stepMix: 0.20,
    burstAmp: 0.298,
    fricTailAmp: dbToLin(-22.0),
    onsetRd: 1.04,
    locusWeight: 0.72,
    transSec: 0.044,
  },
  k_i: {
    type: 'stop_voiceless',
    phoneLabel: 'k',
    closureSec: 0.054,
    burstSec: 0.0075,
    votSec: 0.040,
    ahLevel: 0.40,
    locus: [276, 2890, 3380, 4210],
    bp: [2450, 6900],
    peaks: [3320, 4820],
    bw: [340, 640],
    hpStages: 2,
    softLpHz: 7200,
    stepMix: 0.10,
    burstAmp: 0.273,
    fricTailAmp: dbToLin(-19.2),
    onsetRd: 1.05,
    locusWeight: 0.76,
    transSec: 0.042,
  },
  k_e: {
    type: 'stop_voiceless',
    phoneLabel: 'k',
    closureSec: 0.054,
    burstSec: 0.008,
    votSec: 0.035,
    ahLevel: 0.40,
    locus: [305, 2460, 3040, 4140],
    bp: [1850, 5800],
    peaks: [2620, 4050],
    bw: [280, 540],
    hpStages: 2,
    softLpHz: 6100,
    stepMix: 0.14,
    burstAmp: 0.285,
    fricTailAmp: dbToLin(-20.8),
    onsetRd: 1.04,
    locusWeight: 0.72,
    transSec: 0.042,
  },
  k_u: {
    type: 'stop_voiceless',
    phoneLabel: 'k',
    closureSec: 0.054,
    burstSec: 0.0085,
    votSec: 0.035,
    ahLevel: 0.42,
    locus: [288, 1580, 2420, 3960],
    bp: [1150, 4200],
    peaks: [1580, 2640],
    bw: [215, 440],
    hpStages: 1,
    softLpHz: 4400,
    stepMix: 0.20,
    burstAmp: 0.291,
    fricTailAmp: dbToLin(-22.0),
    onsetRd: 1.04,
    locusWeight: 0.70,
    transSec: 0.042,
  },
  k_o: {
    type: 'stop_voiceless',
    phoneLabel: 'k',
    closureSec: 0.054,
    burstSec: 0.0085,
    votSec: 0.033,
    ahLevel: 0.42,
    locus: [302, 1080, 2360, 3940],
    bp: [760, 3250],
    peaks: [1120, 2280],
    bw: [200, 410],
    hpStages: 1,
    softLpHz: 3500,
    stepMix: 0.22,
    burstAmp: 0.291,
    fricTailAmp: dbToLin(-22.5),
    onsetRd: 1.04,
    locusWeight: 0.70,
    transSec: 0.042,
  },
  kj: {
    type: 'stop_voiceless',
    phoneLabel: 'kʲ',
    closureSec: 0.054,
    burstSec: 0.0075,
    votSec: 0.040,
    ahLevel: 0.42,
    locus: [278, 2860, 3360, 4200],
    bp: [2400, 6800],
    peaks: [3280, 4780],
    bw: [340, 640],
    hpStages: 2,
    softLpHz: 7100,
    stepMix: 0.10,
    burstAmp: 0.273,
    fricTailAmp: dbToLin(-19.5),
    onsetRd: 1.05,
    locusWeight: 0.78,
    transSec: 0.054,
    palatalGlide: true,
  },

  // Voiced stops: physical low-frequency voice bar via voicedStop + stopClosures
  b: {
    type: 'stop_voiced',
    phoneLabel: 'b',
    closureSec: 0.046,
    burstSec: 0.006,
    votSec: 0.008,
    voicedStop: 0.85,
    voiceBarAv: 0.62,
    locus: [232, 900, 2540, 3890],
    bp: [320, 2450],
    peaks: [760, 1640],
    bw: [320, 540],
    hpStages: 1,
    softLpHz: 2700,
    stepMix: 0.38,
    burstAmp: 0.130,
    onsetRd: 0.94,
    locusWeight: 0.76,
    transSec: 0.042,
  },
  b_i: {
    type: 'stop_voiced',
    phoneLabel: 'b',
    closureSec: 0.046,
    burstSec: 0.006,
    votSec: 0.008,
    voicedStop: 0.85,
    voiceBarAv: 0.62,
    locus: [232, 1460, 2820, 4020],
    bp: [340, 2600],
    peaks: [860, 1940],
    bw: [320, 540],
    hpStages: 1,
    softLpHz: 2850,
    stepMix: 0.36,
    burstAmp: 0.124,
    onsetRd: 0.94,
    locusWeight: 0.78,
    transSec: 0.044,
  },
  bj: {
    type: 'stop_voiced',
    phoneLabel: 'bʲ',
    closureSec: 0.046,
    burstSec: 0.006,
    votSec: 0.009,
    voicedStop: 0.85,
    voiceBarAv: 0.62,
    locus: [236, 1680, 2920, 4050],
    bp: [360, 2800],
    peaks: [920, 2080],
    bw: [330, 560],
    hpStages: 1,
    softLpHz: 3000,
    stepMix: 0.36,
    burstAmp: 0.124,
    onsetRd: 0.94,
    locusWeight: 0.78,
    transSec: 0.052,
    palatalGlide: true,
  },
  d: {
    type: 'stop_voiced',
    phoneLabel: 'd',
    closureSec: 0.045,
    burstSec: 0.0055,
    votSec: 0.008,
    voicedStop: 0.85,
    voiceBarAv: 0.62,
    locus: [248, 1920, 2960, 4060],
    bp: [1750, 5600],
    peaks: [3200, 4700],
    bw: [420, 720],
    hpStages: 2,
    softLpHz: 5900,
    stepMix: 0.20,
    burstAmp: 0.136,
    onsetRd: 0.94,
    locusWeight: 0.74,
    transSec: 0.040,
  },
  g: {
    type: 'stop_voiced',
    phoneLabel: 'g',
    closureSec: 0.046,
    burstSec: 0.007,
    votSec: 0.009,
    voicedStop: 0.85,
    voiceBarAv: 0.64,
    locus: [262, 1820, 2180, 3950],
    bp: [1150, 3900],
    peaks: [1640, 2580],
    bw: [210, 430],
    hpStages: 1,
    softLpHz: 4100,
    stepMix: 0.14,
    burstAmp: 0.149,
    onsetRd: 0.95,
    locusWeight: 0.82,
    transSec: 0.048,
    medialLenition: true,
  },
  g_i: {
    type: 'stop_voiced',
    phoneLabel: 'g',
    closureSec: 0.046,
    burstSec: 0.0065,
    votSec: 0.010,
    voicedStop: 0.85,
    voiceBarAv: 0.64,
    locus: [258, 2860, 3350, 4190],
    bp: [2250, 6200],
    peaks: [3180, 4620],
    bw: [340, 620],
    hpStages: 2,
    softLpHz: 6500,
    stepMix: 0.10,
    burstAmp: 0.136,
    onsetRd: 0.95,
    locusWeight: 0.80,
    transSec: 0.044,
    medialLenition: true,
  },
  g_e: {
    type: 'stop_voiced',
    phoneLabel: 'g',
    closureSec: 0.046,
    burstSec: 0.0065,
    votSec: 0.009,
    voicedStop: 0.85,
    voiceBarAv: 0.64,
    locus: [268, 2420, 2980, 4120],
    bp: [1750, 5300],
    peaks: [2520, 3880],
    bw: [280, 520],
    hpStages: 2,
    softLpHz: 5600,
    stepMix: 0.12,
    burstAmp: 0.136,
    onsetRd: 0.95,
    locusWeight: 0.78,
    transSec: 0.044,
    medialLenition: true,
  },
  g_u: {
    type: 'stop_voiced',
    phoneLabel: 'g',
    closureSec: 0.046,
    burstSec: 0.007,
    votSec: 0.009,
    voicedStop: 0.85,
    voiceBarAv: 0.64,
    locus: [262, 1580, 2360, 3950],
    bp: [1100, 3900],
    peaks: [1560, 2560],
    bw: [215, 430],
    hpStages: 1,
    softLpHz: 4100,
    stepMix: 0.14,
    burstAmp: 0.143,
    onsetRd: 0.95,
    locusWeight: 0.78,
    transSec: 0.044,
    medialLenition: true,
  },
  g_o: {
    type: 'stop_voiced',
    phoneLabel: 'g',
    closureSec: 0.046,
    burstSec: 0.007,
    votSec: 0.009,
    voicedStop: 0.85,
    voiceBarAv: 0.64,
    locus: [268, 1120, 2320, 3930],
    bp: [760, 3150],
    peaks: [1120, 2240],
    bw: [200, 400],
    hpStages: 1,
    softLpHz: 3400,
    stepMix: 0.16,
    burstAmp: 0.149,
    onsetRd: 0.95,
    locusWeight: 0.78,
    transSec: 0.046,
    medialLenition: true,
  },
  gj: {
    type: 'stop_voiced',
    phoneLabel: 'gʲ',
    closureSec: 0.046,
    burstSec: 0.0065,
    votSec: 0.010,
    voicedStop: 0.85,
    voiceBarAv: 0.64,
    locus: [258, 2840, 3340, 4180],
    bp: [2200, 6100],
    peaks: [3150, 4580],
    bw: [340, 620],
    hpStages: 2,
    softLpHz: 6400,
    stepMix: 0.10,
    burstAmp: 0.130,
    onsetRd: 0.95,
    locusWeight: 0.82,
    transSec: 0.054,
    palatalGlide: true,
    medialLenition: true,
  },

  // Voiceless & Voiced Affricates (dipole jet model: crisp onset, zero whistle!)
  ts: {
    type: 'affricate_voiceless',
    phoneLabel: 'ts',
    closureSec: 0.050,
    fricSec: 0.040,
    aspSec: 0.007,
    ahLevel: 0.20,
    locus: [312, 1620, 2960, 4080],
    bp: [4650, 10300],
    zeroHz: 3550,
    peaks: [6250, 8350],
    bw: [960, 1340],
    w1: 0.46,
    w2: 0.31,
    jetMix: 0.29,
    jetLow: 5250,
    jetShelfDb: 2.4,
    earDipDb: -2.6,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 10800,
    popBp: [1850, 5200],
    popAmp: 0.16,
    fricAmp: dbToLin(-21.0),
    onsetRd: 1.04,
    locusWeight: 0.64,
    transSec: 0.038,
  },
  tɕ: {
    type: 'affricate_voiceless',
    phoneLabel: 'tɕ',
    closureSec: 0.050,
    fricSec: 0.034,
    aspSec: 0.007,
    ahLevel: 0.22,
    locus: [294, 2620, 3360, 4180],
    bp: [3150, 8500],
    zeroHz: 2280,
    peaks: [4420, 6220],
    bw: [820, 1180],
    w1: 0.46,
    w2: 0.32,
    jetMix: 0.26,
    jetLow: 3750,
    jetShelfDb: 0.8,
    earDipDb: -3.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 8850,
    popBp: [2250, 5800],
    popAmp: 0.27,
    fricAmp: dbToLin(-20.8),
    onsetRd: 1.04,
    locusWeight: 0.72,
    transSec: 0.048,
    palatalGlide: true,
  },
  dz: {
    type: 'affricate_voiced',
    phoneLabel: 'dz',
    closureSec: 0.028,
    fricSec: 0.056,
    voicedStop: 0.80,
    voiceBarAv: 0.50,
    voiceMod: 0.70,
    locus: [304, 1640, 2980, 4080],
    bp: [4800, 10250],
    zeroHz: 3600,
    peaks: [6380, 8480],
    bw: [960, 1340],
    w1: 0.46,
    w2: 0.31,
    jetMix: 0.29,
    jetLow: 5350,
    jetShelfDb: 2.2,
    earDipDb: -2.5,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 10600,
    fricAmp: dbToLin(-19.6),
    onsetRd: 0.96,
    locusWeight: 0.66,
    transSec: 0.038,
  },
  dʑ: {
    type: 'affricate_voiced',
    phoneLabel: 'dʑ',
    closureSec: 0.028,
    fricSec: 0.054,
    voicedStop: 0.80,
    voiceBarAv: 0.50,
    voiceMod: 0.72,
    locus: [292, 2560, 3320, 4160],
    bp: [3000, 8250],
    zeroHz: 2220,
    peaks: [4260, 6020],
    bw: [820, 1160],
    w1: 0.46,
    w2: 0.32,
    jetMix: 0.26,
    jetLow: 3620,
    jetShelfDb: 0.5,
    earDipDb: -3.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 8600,
    fricAmp: dbToLin(-20.4),
    onsetRd: 0.96,
    locusWeight: 0.72,
    transSec: 0.048,
    palatalGlide: true,
  },

  // Voiceless Fricatives: s, ɕ (sh), ç (hi), ɸ (fu), h (ha/he/ho)
  s: {
    type: 'fricative_sib',
    phoneLabel: 's',
    fricSec: 0.090,
    attackMs: 28,
    locus: [312, 1660, 3060, 4120],
    bp: [4850, 10500],
    zeroHz: 3750,
    peaks: [6550, 8650],
    bw: [980, 1380],
    w1: 0.45,
    w2: 0.31,
    jetMix: 0.29,
    jetLow: 5450,
    jetShelfDb: 2.5,
    earDipDb: -2.5,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 11000,
    fricAmp: dbToLin(-22.4),
    onsetRd: 1.08,
    locusWeight: 0.62,
    transSec: 0.036,
  },
  ɕ: {
    type: 'fricative_sib',
    phoneLabel: 'ɕ',
    fricSec: 0.094,
    attackMs: 32,
    locus: [302, 2580, 3340, 4170],
    bp: [3000, 8300],
    zeroHz: 2220,
    peaks: [4250, 6050],
    bw: [820, 1180],
    w1: 0.45,
    w2: 0.32,
    jetMix: 0.27,
    jetLow: 3650,
    jetShelfDb: 0.6,
    earDipDb: -3.5,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 8700,
    fricAmp: dbToLin(-23.2),
    onsetRd: 1.08,
    locusWeight: 0.70,
    transSec: 0.046,
    palatalGlide: true,
  },
  ç: {
    type: 'fricative_palatal',
    phoneLabel: 'ç',
    fricSec: 0.082,
    attackMs: 26,
    ahLevel: 0.26,
    locus: [298, 2680, 3400, 4180],
    bp: [2550, 6800],
    zeroHz: 1950,
    peaks: [3380, 4950],
    bw: [760, 1120],
    w1: 0.48,
    w2: 0.30,
    jetMix: 0.26,
    jetLow: 2950,
    jetShelfDb: -0.6,
    earDipDb: -3.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 7100,
    fricAmp: dbToLin(-25.4),
    onsetRd: 1.14,
    locusWeight: 0.72,
    transSec: 0.044,
    palatalGlide: true,
  },
  ɸ: {
    type: 'fricative_bilabial',
    phoneLabel: 'ɸ',
    fricSec: 0.078,
    attackMs: 24,
    ahLevel: 0.42,
    locus: [332, 1180, 2620, 3940],
    bp: [520, 3150],
    peaks: [1080, 2320],
    bw: [640, 1060],
    hpStages: 1,
    lpStages: 2,
    softLpHz: 3350,
    fricAmp: dbToLin(-30.4),
    onsetRd: 1.16,
    locusWeight: 0.62,
    transSec: 0.040,
  },
  h: {
    type: 'fricative_glottal',
    phoneLabel: 'h',
    fricSec: 0.072,
    attackMs: 24,
    ahLevel: 0.54,
    locus: null,
    bp: [760, 3500],
    peaks: [1380, 2680],
    bw: [520, 880],
    hpStages: 1,
    softLpHz: 4100,
    fricAmp: dbToLin(-25.8),
    onsetRd: 1.20,
    locusWeight: 0.25,
    transSec: 0.032,
  },

  // Nasals: m, n, ɲ (ny / ni)
  m: {
    type: 'nasal',
    phoneLabel: 'm',
    holdSec: 0.066,
    holdAv: 0.76,
    wNas: 0.92,
    nasZeroHz: 800,
    locus: [285, 1120, 2540, 3920],
    onsetRd: 1.18,
    locusWeight: 0.54,
    transSec: 0.042,
  },
  mj: {
    type: 'nasal',
    phoneLabel: 'mʲ',
    holdSec: 0.066,
    holdAv: 0.76,
    wNas: 0.92,
    nasZeroHz: 920,
    locus: [275, 1860, 2960, 4050],
    onsetRd: 1.18,
    locusWeight: 0.72,
    transSec: 0.052,
    palatalGlide: true,
  },
  n: {
    type: 'nasal',
    phoneLabel: 'n',
    holdSec: 0.064,
    holdAv: 0.68,
    wNas: 0.90,
    nasZeroHz: 1520,
    locus: [315, 1880, 2940, 4060],
    onsetRd: 1.16,
    locusWeight: 0.56,
    transSec: 0.040,
  },
  ɲ: {
    type: 'nasal',
    phoneLabel: 'ɲ',
    holdSec: 0.064,
    holdAv: 0.68,
    wNas: 0.90,
    nasZeroHz: 1680,
    locus: [285, 2520, 3260, 4140],
    onsetRd: 1.16,
    locusWeight: 0.74,
    transSec: 0.050,
    palatalGlide: true,
  },

  // Japanese Alveolar Tap / Flap [ɾ] (24 ms crisp tongue-tip tap!)
  ɾ: {
    type: 'tap',
    phoneLabel: 'ɾ',
    tapSec: 0.024,
    locus: [258, 1790, 2850, 4040],
    bp: [1450, 4700],
    peaks: [2280, 3680],
    bw: [540, 880],
    softLpHz: 5000,
    burstAmp: 0.074,
    onsetRd: 0.97,
    locusWeight: 0.70,
    transSec: 0.026,
  },
  ɾ_i: {
    type: 'tap',
    phoneLabel: 'ɾ',
    tapSec: 0.024,
    locus: [255, 2320, 3160, 4130],
    bp: [1750, 5200],
    peaks: [2680, 4120],
    bw: [560, 900],
    softLpHz: 5400,
    burstAmp: 0.068,
    onsetRd: 0.97,
    locusWeight: 0.72,
    transSec: 0.026,
  },
  ɾj: {
    type: 'tap',
    phoneLabel: 'ɾʲ',
    tapSec: 0.025,
    locus: [258, 2380, 3180, 4130],
    bp: [1750, 5200],
    peaks: [2680, 4120],
    bw: [560, 900],
    softLpHz: 5400,
    burstAmp: 0.068,
    onsetRd: 0.97,
    locusWeight: 0.76,
    transSec: 0.046,
    palatalGlide: true,
  },

  // Semivowels / Glides: j (やゆよ), w (わ [ɰᵝa])
  j: {
    type: 'glide',
    phoneLabel: 'j',
    holdSec: 0.046,
    holdAv: 0.68,
    locus: [308, 2720, 3410, 4180],
    onsetRd: 1.14,
    locusWeight: 0.65,
    transSec: 0.042,
  },
  w: {
    type: 'glide',
    phoneLabel: 'ɰ',
    holdSec: 0.044,
    holdAv: 0.68,
    locus: [345, 1080, 2720, 3960],
    onsetRd: 1.14,
    locusWeight: 0.62,
    transSec: 0.040,
  },

  zero: {
    type: 'zero',
    phoneLabel: '',
    locus: null,
    onsetRd: 1.12,
    locusWeight: 0.0,
    transSec: 0.022,
  },
}));

function selectConsonantSpecKey(cons, vowel) {
  if (cons === 'k') {
    if (vowel === 'i') return 'k_i';
    if (vowel === 'e') return 'k_e';
    if (vowel === 'u') return 'k_u';
    if (vowel === 'o') return 'k_o';
    return 'k';
  }
  if (cons === 'g') {
    if (vowel === 'i') return 'g_i';
    if (vowel === 'e') return 'g_e';
    if (vowel === 'u') return 'g_u';
    if (vowel === 'o') return 'g_o';
    return 'g';
  }
  if (cons === 'p' && vowel === 'i') return 'p_i';
  if (cons === 'b' && vowel === 'i') return 'b_i';
  if (cons === 'ɾ' && vowel === 'i') return 'ɾ_i';
  return cons;
}

// ---------------------------------------------------------------------------
// 3. Built-in Tokyo Pitch Accent Lexicon & Kanji Reading Normalizer
// ---------------------------------------------------------------------------

const KANJI_PHRASE_REPLACEMENTS = [
  ['おはようございます', 'おはよ=う ございま\'す'],
  ['ありがとうございます', 'あり\'がとう ございま\'す'],
  ['ありがとうございました', 'あり\'がとう ございま\'した'],
  ['こんにちは', 'こんにちは='],
  ['こんばんは', 'こんばんは='],
  ['いい天気ですね', 'い\'い て\'んきですね'],
  ['いい天気', 'い\'い て\'んき'],
  ['天気', 'て\'んき'],
  ['元気', 'げ\'んき'],
  ['先生', 'せんせ\'い'],
  ['学生', 'がくせい='],
  ['日本語', 'にほんご='],
  ['東京', 'とうきょう='],
  ['新幹線', 'しんか\'んせん'],
  ['行きます', 'いきま\'す'],
  ['咲きました', 'さきま\'した'],
  ['綺麗', 'き\'れい'],
  ['桜', 'さくら='],
  ['散歩', 'さんぽ='],
  ['案内', 'あんない='],
  ['日本', 'にほ\'ん'],
  ['今日', 'きょ\'う'],
  ['明日', 'あした\''],
  ['毎日', 'ま\'いにち'],
  ['大学', 'だいがく='],
  ['電車', 'でんしゃ='],
  ['好き', 'すき\''],
  ['春', 'は\'る'],
  ['夏', 'なつ\''],
  ['秋', 'あ\'き'],
  ['冬', 'ふゆ\''],
  ['雨', 'あ\'め'],
  ['飴', 'あめ='],
  ['箸', 'は\'し'],
  ['橋', 'はし\''],
  ['端', 'はし='],
  ['柿', 'かき='],
  ['牡蠣', 'か\'き'],
];

const TOKYO_ACCENT_LEXICON = new Map([
  ['こんにちは', { accent: 0, finalWa: true }],
  ['こんばんは', { accent: 0, finalWa: true }],
  ['わたしは', { accent: 0, finalWa: true }],
  ['きょうは', { accent: 1, finalWa: true }],
  ['これは', { accent: 0, finalWa: true }],
  ['それは', { accent: 0, finalWa: true }],
  ['ありがとうございます', { split: ['あり\'がとう', 'ございま\'す'] }],
  ['さくらがきれいにさきました', { split: ['さくら=が', 'き\'れいに', 'さきま\'した'] }],
  ['とうきょうからしんかんせんでいきます', { split: ['とうきょう=から', 'しんか\'んせんで', 'いきま\'す'] }],
  ['ありがとう', { accent: 2 }],
  ['ございます', { accent: 4 }],
  ['ございました', { accent: 4 }],
  ['おはよう', { accent: 0 }],
  ['さようなら', { accent: 4 }],
  ['すみません', { accent: 4 }],
  ['てんきですね', { accent: 1 }],
  ['てんき', { accent: 1 }],
  ['げんき', { accent: 1 }],
  ['きれい', { accent: 1 }],
  ['きれいに', { accent: 1 }],
  ['さくら', { accent: 0 }],
  ['さくらが', { accent: 0 }],
  ['さきました', { accent: 3 }],
  ['いきます', { accent: 3 }],
  ['いきました', { accent: 3 }],
  ['たべます', { accent: 3 }],
  ['のみます', { accent: 3 }],
  ['しんかんせん', { accent: 3 }],
  ['しんかんせんで', { accent: 3 }],
  ['とうきょう', { accent: 0 }],
  ['とうきょうから', { accent: 0 }],
  ['にほんご', { accent: 0 }],
  ['にほん', { accent: 2 }],
  ['せんせい', { accent: 3 }],
  ['がくせい', { accent: 0 }],
  ['さんぽ', { accent: 0 }],
  ['あんない', { accent: 3 }],
  ['おばさん', { accent: 0 }],
  ['おばあさん', { accent: 2 }],
  ['おじさん', { accent: 0 }],
  ['おじいさん', { accent: 2 }],
  ['おねえさん', { accent: 2 }],
  ['おにいさん', { accent: 2 }],
  ['きて', { accent: 1 }],
  ['きって', { accent: 0 }],
  ['さか', { accent: 2 }],
  ['さっか', { accent: 0 }],
  ['ざし', { accent: 1 }],
  ['ざっし', { accent: 0 }],
  ['かき', { accent: 0 }],
  ['がき', { accent: 0 }],
  ['すき', { accent: 2 }],
  ['すきです', { accent: 2 }],
  ['です', { accent: 1 }],
  ['ですね', { accent: 1 }],
  ['ます', { accent: 1 }],
  ['ました', { accent: 1 }],
  ['いい', { accent: 1 }],
  ['はる', { accent: 1 }],
  ['なつ', { accent: 2 }],
  ['あき', { accent: 1 }],
  ['ふゆ', { accent: 2 }],
  ['あめ', { accent: 0 }],
  ['はし', { accent: 0 }],
  ['らりるれろ', { accent: 0 }],
  ['あいうえお', { accent: 0 }],
  ['こーひー', { accent: 3 }],
  ['らーめん', { accent: 1 }],
]);

// ---------------------------------------------------------------------------
// 4. Pure-Rule Kana & Hepburn/Kunrei Romaji Mora Tokenizer
// ---------------------------------------------------------------------------

function katakanaToHiraganaPreserveChoon(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (str[i] === 'ヴ') {
      out += 'ゔ';
    } else if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCharCode(code - 0x60);
    } else {
      out += str[i];
    }
  }
  return out;
}

const KANA_DIGRAPHS = Object.freeze(Object.assign(Object.create(null), {
  きゃ: ['kj', 'a', 'kya'], きゅ: ['kj', 'u', 'kyu'], きょ: ['kj', 'o', 'kyo'],
  ぎゃ: ['gj', 'a', 'gya'], ぎゅ: ['gj', 'u', 'gyu'], ぎょ: ['gj', 'o', 'gyo'],
  しゃ: ['ɕ',  'a', 'sha'], しゅ: ['ɕ',  'u', 'shu'], しょ: ['ɕ',  'o', 'sho'],
  じゃ: ['dʑ', 'a', 'ja'],  じゅ: ['dʑ', 'u', 'ju'],  じょ: ['dʑ', 'o', 'jo'],
  ぢゃ: ['dʑ', 'a', 'ja'],  ぢゅ: ['dʑ', 'u', 'ju'],  ぢょ: ['dʑ', 'o', 'jo'],
  ちゃ: ['tɕ', 'a', 'cha'], ちゅ: ['tɕ', 'u', 'chu'], ちょ: ['tɕ', 'o', 'cho'],
  にゃ: ['ɲ',  'a', 'nya'], にゅ: ['ɲ',  'u', 'nyu'], にょ: ['ɲ',  'o', 'nyo'],
  ひゃ: ['ç',  'a', 'hya'], ひゅ: ['ç',  'u', 'hyu'], ひょ: ['ç',  'o', 'hyo'],
  びゃ: ['bj', 'a', 'bya'], びゅ: ['bj', 'u', 'byu'], びょ: ['bj', 'o', 'byo'],
  ぴゃ: ['pj', 'a', 'pya'], ぴゅ: ['pj', 'u', 'pyu'], ぴょ: ['pj', 'o', 'pyo'],
  みゃ: ['mj', 'a', 'mya'], みゅ: ['mj', 'u', 'myu'], みょ: ['mj', 'o', 'myo'],
  りゃ: ['ɾj', 'a', 'rya'], りゅ: ['ɾj', 'u', 'ryu'], りょ: ['ɾj', 'o', 'ryo'],
  ふぁ: ['ɸ',  'a', 'fa'],  ふぃ: ['ɸ',  'i', 'fi'],  ふぇ: ['ɸ',  'e', 'fe'],  ふぉ: ['ɸ',  'o', 'fo'],
  てぃ: ['t',  'i', 'ti'],  でぃ: ['d',  'i', 'di'],  とぅ: ['t',  'u', 'tu'],  どぅ: ['d',  'u', 'du'],
  しぇ: ['ɕ',  'e', 'she'], じぇ: ['dʑ', 'e', 'je'],  ちぇ: ['tɕ', 'e', 'che'],
  うぃ: ['w',  'i', 'wi'],  うぇ: ['w',  'e', 'we'],  うぉ: ['w',  'o', 'wo'],
  ゔぁ: ['b',  'a', 'va'],  ゔぃ: ['b',  'i', 'vi'],  ゔぇ: ['b',  'e', 've'],  ゔぉ: ['b',  'o', 'vo'],
}));

const KANA_MONOGRAPHS = Object.freeze(Object.assign(Object.create(null), {
  あ: ['zero', 'a', 'a'],   い: ['zero', 'i', 'i'],   う: ['zero', 'u', 'u'],   え: ['zero', 'e', 'e'],   お: ['zero', 'o', 'o'],
  か: ['k',    'a', 'ka'],  き: ['k',    'i', 'ki'],  く: ['k',    'u', 'ku'],  け: ['k',    'e', 'ke'],  こ: ['k',    'o', 'ko'],
  が: ['g',    'a', 'ga'],  ぎ: ['g',    'i', 'gi'],  ぐ: ['g',    'u', 'gu'],  げ: ['g',    'e', 'ge'],  ご: ['g',    'o', 'go'],
  さ: ['s',    'a', 'sa'],  し: ['ɕ',    'i', 'shi'], す: ['s',    'u', 'su'],  せ: ['s',    'e', 'se'],  そ: ['s',    'o', 'so'],
  ざ: ['dz',   'a', 'za'],  じ: ['dʑ',   'i', 'ji'],  ず: ['dz',   'u', 'zu'],  ぜ: ['dz',   'e', 'ze'],  ぞ: ['dz',   'o', 'zo'],
  た: ['t',    'a', 'ta'],  ち: ['tɕ',   'i', 'chi'], つ: ['ts',   'u', 'tsu'], て: ['t',    'e', 'te'],  と: ['t',    'o', 'to'],
  だ: ['d',    'a', 'da'],  ぢ: ['dʑ',   'i', 'ji'],  づ: ['dz',   'u', 'zu'],  で: ['d',    'e', 'de'],  ど: ['d',    'o', 'do'],
  な: ['n',    'a', 'na'],  に: ['ɲ',    'i', 'ni'],  ぬ: ['n',    'u', 'nu'],  ね: ['n',    'e', 'ne'],  の: ['n',    'o', 'no'],
  は: ['h',    'a', 'ha'],  ひ: ['ç',    'i', 'hi'],  ふ: ['ɸ',    'u', 'fu'],  へ: ['h',    'e', 'he'],  ほ: ['h',    'o', 'ho'],
  ば: ['b',    'a', 'ba'],  び: ['b',    'i', 'bi'],  ぶ: ['b',    'u', 'bu'],  べ: ['b',    'e', 'be'],  ぼ: ['b',    'o', 'bo'],
  ぱ: ['p',    'a', 'pa'],  ぴ: ['p',    'i', 'pi'],  ぷ: ['p',    'u', 'pu'],  ぺ: ['p',    'e', 'pe'],  ぽ: ['p',    'o', 'po'],
  ま: ['m',    'a', 'ma'],  み: ['m',    'i', 'mi'],  む: ['m',    'u', 'mu'],  め: ['m',    'e', 'me'],  も: ['m',    'o', 'mo'],
  や: ['j',    'a', 'ya'],  ゆ: ['j',    'u', 'yu'],  よ: ['j',    'o', 'yo'],
  ら: ['ɾ',    'a', 'ra'],  り: ['ɾ',    'i', 'ri'],  る: ['ɾ',    'u', 'ru'],  れ: ['ɾ',    'e', 're'],  ろ: ['ɾ',    'o', 'ro'],
  わ: ['w',    'a', 'wa'],  ゐ: ['zero', 'i', 'i'],   ゑ: ['zero', 'e', 'e'],   を: ['zero', 'o', 'o'],
  ゔ: ['b',    'u', 'vu'],
  ぁ: ['zero', 'a', 'a'],   ぃ: ['zero', 'i', 'i'],   ぅ: ['zero', 'u', 'u'],   ぇ: ['zero', 'e', 'e'],   ぉ: ['zero', 'o', 'o'],
}));

const ROMAJI_CV_TABLE = [
  ['shya', 'ɕ', 'a', 'しゃ', 'sha'], ['shyu', 'ɕ', 'u', 'しゅ', 'shu'], ['shyo', 'ɕ', 'o', 'しょ', 'sho'],
  ['chya', 'tɕ', 'a', 'ちゃ', 'cha'], ['chyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['chyo', 'tɕ', 'o', 'ちょ', 'cho'],
  ['kya', 'kj', 'a', 'きゃ', 'kya'], ['kyu', 'kj', 'u', 'きゅ', 'kyu'], ['kyo', 'kj', 'o', 'きょ', 'kyo'],
  ['gya', 'gj', 'a', 'ぎゃ', 'gya'], ['gyu', 'gj', 'u', 'ぎゅ', 'gyu'], ['gyo', 'gj', 'o', 'ぎょ', 'gyo'],
  ['sha', 'ɕ',  'a', 'しゃ', 'sha'], ['shu', 'ɕ',  'u', 'しゅ', 'shu'], ['sho', 'ɕ',  'o', 'しょ', 'sho'], ['she', 'ɕ', 'e', 'しぇ', 'she'], ['shi', 'ɕ', 'i', 'し', 'shi'],
  ['sya', 'ɕ',  'a', 'しゃ', 'sha'], ['syu', 'ɕ',  'u', 'しゅ', 'shu'], ['syo', 'ɕ',  'o', 'しょ', 'sho'],
  ['cha', 'tɕ', 'a', 'ちゃ', 'cha'], ['chu', 'tɕ', 'u', 'ちゅ', 'chu'], ['cho', 'tɕ', 'o', 'ちょ', 'cho'], ['che', 'tɕ', 'e', 'ちぇ', 'che'], ['chi', 'tɕ', 'i', 'ち', 'chi'],
  ['tya', 'tɕ', 'a', 'ちゃ', 'cha'], ['tyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['tyo', 'tɕ', 'o', 'ちょ', 'cho'],
  ['cya', 'tɕ', 'a', 'ちゃ', 'cha'], ['cyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['cyo', 'tɕ', 'o', 'ちょ', 'cho'],
  ['tsu', 'ts', 'u', 'つ',   'tsu'], ['tsa', 'ts', 'a', 'つぁ', 'tsa'], ['tsi', 'ts', 'i', 'つぃ', 'tsi'], ['tse', 'ts', 'e', 'つぇ', 'tse'], ['tso', 'ts', 'o', 'つぉ', 'tso'],
  ['jya', 'dʑ', 'a', 'じゃ', 'ja'],  ['jyu', 'dʑ', 'u', 'じゅ', 'ju'],  ['jyo', 'dʑ', 'o', 'じょ', 'jo'],
  ['zya', 'dʑ', 'a', 'じゃ', 'ja'],  ['zyu', 'dʑ', 'u', 'じゅ', 'ju'],  ['zyo', 'dʑ', 'o', 'じょ', 'jo'],
  ['dya', 'dʑ', 'a', 'ぢゃ', 'ja'],  ['dyu', 'dʑ', 'u', 'ぢゅ', 'ju'],  ['dyo', 'dʑ', 'o', 'ぢょ', 'jo'],
  ['nya', 'ɲ',  'a', 'にゃ', 'nya'], ['nyu', 'ɲ',  'u', 'にゅ', 'nyu'], ['nyo', 'ɲ',  'o', 'にょ', 'nyo'],
  ['hya', 'ç',  'a', 'ひゃ', 'hya'], ['hyu', 'ç',  'u', 'ひゅ', 'hyu'], ['hyo', 'ç',  'o', 'ひょ', 'hyo'],
  ['bya', 'bj', 'a', 'びゃ', 'bya'], ['byu', 'bj', 'u', 'びゅ', 'byu'], ['byo', 'bj', 'o', 'びょ', 'byo'],
  ['pya', 'pj', 'a', 'ぴゃ', 'pya'], ['pyu', 'pj', 'u', 'ぴゅ', 'pyu'], ['pyo', 'pj', 'o', 'ぴょ', 'pyo'],
  ['mya', 'mj', 'a', 'みゃ', 'mya'], ['myu', 'mj', 'u', 'みゅ', 'myu'], ['myo', 'mj', 'o', 'みょ', 'myo'],
  ['rya', 'ɾj', 'a', 'りゃ', 'rya'], ['ryu', 'ɾj', 'u', 'りゅ', 'ryu'], ['ryo', 'ɾj', 'o', 'りょ', 'ryo'],
  ['ja',  'dʑ', 'a', 'じゃ', 'ja'],  ['ju',  'dʑ', 'u', 'じゅ', 'ju'],  ['jo',  'dʑ', 'o', 'じょ', 'jo'],  ['je', 'dʑ', 'e', 'じぇ', 'je'],  ['ji', 'dʑ', 'i', 'じ', 'ji'],
  ['ka',  'k',  'a', 'か',   'ka'],  ['ki',  'k',  'i', 'き',   'ki'],  ['ku',  'k',  'u', 'く',   'ku'],  ['ke', 'k',  'e', 'け',   'ke'],  ['ko', 'k',  'o', 'こ', 'ko'],
  ['ga',  'g',  'a', 'が',   'ga'],  ['gi',  'g',  'i', 'ぎ',   'gi'],  ['gu',  'g',  'u', 'ぐ',   'gu'],  ['ge', 'g',  'e', 'げ',   'ge'],  ['go', 'g',  'o', 'ご', 'go'],
  ['sa',  's',  'a', 'さ',   'sa'],  ['si',  'ɕ',  'i', 'し',   'shi'], ['su',  's',  'u', 'す',   'su'],  ['se', 's',  'e', 'せ',   'se'],  ['so', 's',  'o', 'そ', 'so'],
  ['za',  'dz', 'a', 'ざ',   'za'],  ['zi',  'dʑ', 'i', 'じ',   'ji'],  ['zu',  'dz', 'u', 'ず',   'zu'],  ['ze', 'dz', 'e', 'ぜ',   'ze'],  ['zo', 'dz', 'o', 'ぞ', 'zo'],
  ['ta',  't',  'a', 'た',   'ta'],  ['ti',  'tɕ', 'i', 'ち',   'chi'], ['tu',  'ts', 'u', 'つ',   'tsu'], ['te', 't',  'e', 'て',   'te'],  ['to', 't',  'o', 'と', 'to'],
  ['da',  'd',  'a', 'だ',   'da'],  ['di',  'dʑ', 'i', 'ぢ',   'ji'],  ['du',  'dz', 'u', 'づ',   'zu'],  ['de', 'd',  'e', 'で',   'de'],  ['do', 'd',  'o', 'ど', 'do'],
  ['na',  'n',  'a', 'な',   'na'],  ['ni',  'ɲ',  'i', 'に',   'ni'],  ['nu',  'n',  'u', 'ぬ',   'nu'],  ['ne', 'n',  'e', 'ね',   'ne'],  ['no', 'n',  'o', 'の', 'no'],
  ['ha',  'h',  'a', 'は',   'ha'],  ['hi',  'ç',  'i', 'ひ',   'hi'],  ['hu',  'ɸ',  'u', 'ふ',   'fu'],  ['he', 'h',  'e', 'へ',   'he'],  ['ho', 'h',  'o', 'ほ', 'ho'],
  ['fa',  'ɸ',  'a', 'ふぁ', 'fa'],  ['fi',  'ɸ',  'i', 'ふぃ', 'fi'],  ['fu',  'ɸ',  'u', 'ふ',   'fu'],  ['fe', 'ɸ',  'e', 'ふぇ', 'fe'],  ['fo', 'ɸ',  'o', 'ふぉ', 'fo'],
  ['ba',  'b',  'a', 'ば',   'ba'],  ['bi',  'b',  'i', 'び',   'bi'],  ['bu',  'b',  'u', 'ぶ',   'bu'],  ['be', 'b',  'e', 'べ',   'be'],  ['bo', 'b',  'o', 'ぼ', 'bo'],
  ['pa',  'p',  'a', 'ぱ',   'pa'],  ['pi',  'p',  'i', 'ぴ',   'pi'],  ['pu',  'p',  'u', 'ぷ',   'pu'],  ['pe', 'p',  'e', 'ぺ',   'pe'],  ['po', 'p',  'o', 'ぽ', 'po'],
  ['ma',  'm',  'a', 'ま',   'ma'],  ['mi',  'm',  'i', 'み',   'mi'],  ['mu',  'm',  'u', 'む',   'mu'],  ['me', 'm',  'e', 'め',   'me'],  ['mo', 'm',  'o', 'も', 'mo'],
  ['ya',  'j',  'a', 'や',   'ya'],  ['yu',  'j',  'u', 'ゆ',   'yu'],  ['yo',  'j',  'o', 'よ',   'yo'],
  ['ra',  'ɾ',  'a', 'ら',   'ra'],  ['ri',  'ɾ',  'i', 'り',   'ri'],  ['ru',  'ɾ',  'u', 'る',   'ru'],  ['re', 'ɾ',  'e', 'れ',   're'],  ['ro', 'ɾ',  'o', 'ろ', 'ro'],
  ['la',  'ɾ',  'a', 'ら',   'ra'],  ['li',  'ɾ',  'i', 'り',   'ri'],  ['lu',  'ɾ',  'u', 'る',   'ru'],  ['le', 'ɾ',  'e', 'れ',   're'],  ['lo', 'ɾ',  'o', 'ろ', 'ro'],
  ['wa',  'w',  'a', 'わ',   'wa'],  ['wi',  'w',  'i', 'うぃ', 'wi'],  ['we',  'w',  'e', 'うぇ', 'we'],  ['wo', 'zero', 'o', 'を',  'o'],
  ['va',  'b',  'a', 'ゔぁ', 'va'],  ['vi',  'b',  'i', 'ゔぃ', 'vi'],  ['vu',  'b',  'u', 'ゔ',   'vu'],  ['ve', 'b',  'e', 'ゔぇ', 've'],  ['vo', 'b',  'o', 'ゔぉ', 'vo'],
  ['a', 'zero', 'a', 'あ', 'a'], ['i', 'zero', 'i', 'い', 'i'], ['u', 'zero', 'u', 'う', 'u'], ['e', 'zero', 'e', 'え', 'e'], ['o', 'zero', 'o', 'お', 'o'],
];

const MACRON_MAP = Object.freeze(Object.assign(Object.create(null), {
  ā: 'a', â: 'a',
  ī: 'i', î: 'i',
  ū: 'u', û: 'u',
  ē: 'e', ê: 'e',
  ō: 'o', ô: 'o',
}));

const ACCENT_CHARS = new Set(["'", '’', '↓', '＼', '˥', '*']);

const JAPANESE_KANJI_RE = /\p{Script=Han}/u;
const JAPANESE_KANJI_GLOBAL_RE = /\p{Script=Han}/gu;

const KANJI_PHRASE_REPLACEMENTS_SORTED = Object.freeze(
  [...KANJI_PHRASE_REPLACEMENTS].sort((a, b) => b[0].length - a[0].length)
);

function preprocessKanjiAndSplits(raw) {
  let s = String(raw || '');
  for (const [k, v] of KANJI_PHRASE_REPLACEMENTS_SORTED) {
    if (!s.includes(k)) continue;
    const kChars = Array.from(k);
    const startsWithKanji = JAPANESE_KANJI_RE.test(kChars[0]);
    const endsWithKanji = JAPANESE_KANJI_RE.test(kChars[kChars.length - 1]);

    let out = '';
    let pos = 0;
    while (pos < s.length) {
      const idx = s.indexOf(k, pos);
      if (idx < 0) {
        out += s.slice(pos);
        break;
      }
      const prevChar = idx > 0 ? s[idx - 1] : '';
      const nextChar = idx + k.length < s.length ? s[idx + k.length] : '';
      const leftBlocked = startsWithKanji && prevChar && JAPANESE_KANJI_RE.test(prevChar);
      const rightBlocked = endsWithKanji && nextChar && JAPANESE_KANJI_RE.test(nextChar);
      if (leftBlocked || rightBlocked) {
        out += s.slice(pos, idx + 1);
        pos = idx + 1;
      } else {
        out += s.slice(pos, idx) + v;
        pos = idx + k.length;
      }
    }
    s = out;
  }
  return s;
}

function expandKnownConnectedPhrases(word) {
  const cleanHira = katakanaToHiraganaPreserveChoon(word).replace(/['’↓＼˥*=]/g, '');
  const entry = TOKYO_ACCENT_LEXICON.get(cleanHira);
  if (entry && entry.split && !/['’↓＼˥*=]/.test(word)) {
    return entry.split;
  }
  return [word];
}

function parseWordToMoras(rawWord) {
  let w = rawWord.trim();
  if (!w) return [];

  let forceHeiban = false;
  if (w.endsWith('=')) {
    forceHeiban = true;
    w = w.slice(0, -1);
  }
  if (!w) return [];

  const isAsciiWord = /^[a-zA-ZāīūēōâîûêôĀĪŪĒŌ'’↓＼˥*\-=]+$/.test(w);
  const rawMoras = [];

  if (isAsciiWord) {
    const s = w.toLowerCase();
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '=') {
        forceHeiban = true;
        i++;
        continue;
      }
      if (ch === '-') {
        if (rawMoras.length > 0 && rawMoras[rawMoras.length - 1].vowel) {
          rawMoras.push({ type: 'R', kana: 'ー', romaji: 'ー', accentAfter: false });
        }
        i++;
        continue;
      }
      if (ACCENT_CHARS.has(ch)) {
        if (rawMoras.length > 0) rawMoras[rawMoras.length - 1].accentAfter = true;
        i++;
        continue;
      }

      let normRest = '';
      const macronAtPos = new Set();
      for (let p = i; p < Math.min(s.length, i + 6); p++) {
        const c = s[p];
        if (MACRON_MAP[c]) {
          macronAtPos.add(normRest.length);
          normRest += MACRON_MAP[c];
        } else {
          normRest += c;
        }
      }

      if (
        normRest.startsWith('tch') ||
        normRest.startsWith('cch') ||
        (normRest.length >= 2 &&
          normRest[0] === normRest[1] &&
          'kstpzdgbcfhj'.includes(normRest[0]))
      ) {
        rawMoras.push({ type: 'Q', kana: 'っ', romaji: 'Q', accentAfter: false });
        i += 1;
        continue;
      }

      if (ch === 'm' && i + 1 < s.length && 'bpm'.includes(s[i + 1])) {
        rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
        i += 1;
        continue;
      }

      if (ch === 'n') {
        const nextCh = s[i + 1] || '';
        const nextNorm = MACRON_MAP[nextCh] || nextCh;
        if (!nextCh) {
          rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
          i += 1;
          continue;
        }
        if (ACCENT_CHARS.has(nextCh)) {
          const afterTick = s[i + 2] || '';
          const afterNorm = MACRON_MAP[afterTick] || afterTick;
          const isDisambiguator = 'aiueoy'.includes(afterNorm);
          rawMoras.push({
            type: 'N',
            kana: 'ん',
            romaji: 'n',
            accentAfter: !isDisambiguator,
          });
          i += 2;
          continue;
        }
        if (!'aiueoy'.includes(nextNorm)) {
          rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
          i += 1;
          continue;
        }
      }

      let matched = null;
      for (const entry of ROMAJI_CV_TABLE) {
        if (normRest.startsWith(entry[0])) {
          matched = entry;
          break;
        }
      }
      if (matched) {
        const [pat, cons, vowel, kana, rom] = matched;
        const hadMacron = macronAtPos.has(pat.length - 1);
        i += pat.length;
        let accentOnFirst = false;
        while (i < s.length && ACCENT_CHARS.has(s[i])) {
          accentOnFirst = true;
          i++;
        }
        rawMoras.push({
          type: 'cv',
          cons,
          vowel,
          kana,
          romaji: rom || pat,
          accentAfter: accentOnFirst,
        });
        if (hadMacron) {
          rawMoras.push({ type: 'R', kana: 'ー', romaji: vowel, accentAfter: false });
        }
      } else {
        i++;
      }
    }
  } else {
    const origChars = Array.from(w);
    const hiraStr = katakanaToHiraganaPreserveChoon(w);
    const hiraChars = Array.from(hiraStr);
    let i = 0;
    while (i < hiraChars.length) {
      const ch = hiraChars[i];
      if (ch === '=') {
        forceHeiban = true;
        i++;
        continue;
      }
      if (ACCENT_CHARS.has(ch)) {
        if (rawMoras.length > 0) rawMoras[rawMoras.length - 1].accentAfter = true;
        i++;
        continue;
      }
      if (ch === 'っ') {
        rawMoras.push({ type: 'Q', kana: origChars[i], romaji: 'Q', accentAfter: false });
        i++;
        continue;
      }
      if (ch === 'ん') {
        let acc = false;
        const disp = origChars[i];
        i++;
        while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
          acc = true;
          i++;
        }
        rawMoras.push({ type: 'N', kana: disp, romaji: 'n', accentAfter: acc });
        continue;
      }
      if (ch === 'ー') {
        let acc = false;
        i++;
        while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
          acc = true;
          i++;
        }
        rawMoras.push({ type: 'R', kana: 'ー', romaji: 'ー', accentAfter: acc });
        continue;
      }

      const two = i + 1 < hiraChars.length ? ch + hiraChars[i + 1] : '';
      if (two && KANA_DIGRAPHS[two]) {
        const [cons, vowel, rom] = KANA_DIGRAPHS[two];
        const disp = origChars[i] + origChars[i + 1];
        i += 2;
        let acc = false;
        while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
          acc = true;
          i++;
        }
        rawMoras.push({ type: 'cv', cons, vowel, kana: disp, romaji: rom, accentAfter: acc });
        continue;
      }

      if (KANA_MONOGRAPHS[ch]) {
        const [cons, vowel, rom] = KANA_MONOGRAPHS[ch];
        const disp = origChars[i];
        i += 1;
        let acc = false;
        while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
          acc = true;
          i++;
        }
        rawMoras.push({ type: 'cv', cons, vowel, kana: disp, romaji: rom, accentAfter: acc });
        continue;
      }

      i++;
    }
  }

  if (rawMoras.length === 0) return [];

  const cleanKanaKey = katakanaToHiraganaPreserveChoon(
    rawMoras.map((m) => m.kana).join('')
  );
  const lexEntry = TOKYO_ACCENT_LEXICON.get(cleanKanaKey);
  if (lexEntry && lexEntry.finalWa) {
    const lastM = rawMoras[rawMoras.length - 1];
    if (lastM.type === 'cv' && lastM.cons === 'h' && lastM.vowel === 'a') {
      lastM.cons = 'w';
      lastM.romaji = 'wa';
    }
  }

  let explicitAccent = null;
  for (let idx = 0; idx < rawMoras.length; idx++) {
    if (rawMoras[idx].accentAfter) {
      explicitAccent = idx + 1;
      break;
    }
  }

  const totalMoras = rawMoras.length;
  let accentKernel = 0;
  if (forceHeiban) {
    accentKernel = 0;
  } else if (explicitAccent !== null) {
    accentKernel = explicitAccent;
  } else if (lexEntry && typeof lexEntry.accent === 'number') {
    accentKernel = lexEntry.accent;
  } else {
    accentKernel = 0;
  }

  const moraPitches = new Array(totalMoras);
  for (let mIdx = 0; mIdx < totalMoras; mIdx++) {
    const pos = mIdx + 1;
    if (totalMoras === 1) {
      moraPitches[mIdx] = accentKernel === 1 ? 'H*' : 'H';
    } else if (accentKernel === 1) {
      moraPitches[mIdx] = pos === 1 ? 'H*' : 'L';
    } else if (accentKernel === 0) {
      moraPitches[mIdx] = pos === 1 ? 'L' : 'H';
    } else {
      if (pos === 1) moraPitches[mIdx] = 'L';
      else if (pos < accentKernel) moraPitches[mIdx] = 'H';
      else if (pos === accentKernel) moraPitches[mIdx] = 'H*';
      else moraPitches[mIdx] = 'L';
    }
  }

  const syllables = [];
  let pendingGeminate = false;
  let pendingGemPitch = null;
  let pendingGemKana = '';

  for (let idx = 0; idx < rawMoras.length; idx++) {
    const rm = rawMoras[idx];
    const mPitch = moraPitches[idx];

    if (rm.type === 'Q') {
      pendingGeminate = true;
      pendingGemPitch = mPitch;
      pendingGemKana += rm.kana;
      continue;
    }

    if (rm.type === 'R') {
      if (syllables.length > 0 && syllables[syllables.length - 1].unitType === 'cv') {
        const prev = syllables[syllables.length - 1];
        prev.long = true;
        prev.moraCount += 1;
        prev.moraPitches.push(mPitch);
        prev.kana += rm.kana;
        prev.romaji += prev.vowel;
        if (mPitch === 'H*') prev.accentedMoraOffset = prev.moraPitches.length - 1;
      }
      continue;
    }

    if (rm.type === 'N') {
      syllables.push({
        kind: 'syllable',
        unitType: 'N',
        cons: 'N',
        vowel: '',
        geminate: false,
        long: false,
        moraCount: 1,
        moraPitches: [mPitch],
        accentedMoraOffset: mPitch === 'H*' ? 0 : -1,
        wordAccent: accentKernel,
        wordMoras: totalMoras,
        kana: rm.kana,
        romaji: 'n',
      });
      continue;
    }

    if (
      !pendingGeminate &&
      rm.cons === 'zero' &&
      syllables.length > 0 &&
      syllables[syllables.length - 1].unitType === 'cv' &&
      !syllables[syllables.length - 1].long
    ) {
      const prev = syllables[syllables.length - 1];
      const sameVowel = prev.vowel === rm.vowel;
      const isOu = prev.vowel === 'o' && rm.vowel === 'u';
      const isEi = prev.vowel === 'e' && rm.vowel === 'i';
      if (sameVowel || isOu || isEi) {
        prev.long = true;
        prev.moraCount += 1;
        prev.moraPitches.push(mPitch);
        prev.kana += rm.kana;
        prev.romaji += rm.romaji;
        if (mPitch === 'H*') prev.accentedMoraOffset = prev.moraPitches.length - 1;
        continue;
      }
    }

    const gemConsRom = pendingGeminate
      ? rm.romaji.startsWith('ch')
        ? 't' + rm.romaji
        : rm.romaji[0] + rm.romaji
      : rm.romaji;

    const pitches = pendingGeminate ? [pendingGemPitch, mPitch] : [mPitch];
    syllables.push({
      kind: 'syllable',
      unitType: 'cv',
      cons: rm.cons,
      vowel: rm.vowel,
      geminate: pendingGeminate,
      long: false,
      moraCount: pendingGeminate ? 2 : 1,
      moraPitches: pitches,
      accentedMoraOffset: pitches.indexOf('H*'),
      wordAccent: accentKernel,
      wordMoras: totalMoras,
      kana: pendingGemKana + rm.kana,
      romaji: gemConsRom,
    });
    pendingGeminate = false;
    pendingGemPitch = null;
    pendingGemKana = '';
  }

  if (pendingGeminate && syllables.length > 0) {
    const last = syllables[syllables.length - 1];
    last.glottalCut = true;
    last.kana += pendingGemKana;
  }

  for (let k = 0; k < syllables.length; k++) {
    syllables[k].isApInitial = k === 0;
    syllables[k].isApFinal = k === syllables.length - 1;
  }

  return syllables;
}

export function parseJapaneseSequence(input) {
  let rawStr = '';
  if (typeof input === 'string') {
    rawStr = input;
  } else if (input && typeof input === 'object') {
    rawStr = String(
      input.kana || input.phonetic || input.romaji || input.roman || input.pinyin || input.text || ''
    );
  }

  const prepped = preprocessKanjiAndSplits(rawStr);
  const unsupportedKanji = prepped.match(JAPANESE_KANJI_GLOBAL_RE);
  if (unsupportedKanji && unsupportedKanji.length > 0) {
    const uniq = Array.from(new Set(unsupportedKanji)).slice(0, 4);
    throw new Error(
      `暂不支持该日语汉字（如“${uniq.join('”“')}”），请改用平假名、片假名或罗马音输入。`
    );
  }
  const parts = prepped
    .trim()
    .split(/([\/,，、;；|。\.?!？！\n]+|\s+)/)
    .filter((p) => p.length > 0);

  const tokens = [];
  for (const part of parts) {
    if (/^[\/,，、;；|。\.?!？！\n]+$/.test(part)) {
      const isQuestion = /[?？]/.test(part);
      if (isQuestion && tokens.length > 0 && tokens[tokens.length - 1].kind === 'syllable') {
        tokens[tokens.length - 1].isQuestionFinal = true;
      }
      if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
        const isMajor = /[。\.?!？！\n;；]/.test(part);
        const isComma = /[,，、]/.test(part);
        tokens.push({
          kind: 'pause',
          durationSec: isMajor ? 0.34 : (isComma ? 0.24 : 0.13),
          isMajor,
        });
      }
      continue;
    }
    if (/^\s+$/.test(part)) continue;

    const subWords = expandKnownConnectedPhrases(part);
    for (const sw of subWords) {
      const syls = parseWordToMoras(sw);
      for (const sy of syls) {
        tokens.push(sy);
      }
    }
  }

  while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
    tokens.pop();
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// 5. Phonological Context Resolution
// ---------------------------------------------------------------------------

const VOICELESS_OBSTRUENTS = new Set([
  'p', 'pj', 't', 'k', 'kj', 'ts', 'tɕ', 's', 'ɕ', 'ç', 'ɸ', 'h',
]);

function resolveMoraicNasalAllophone(nextSyl) {
  if (!nextSyl || nextSyl.kind !== 'syllable') {
    return { phoneLabel: 'ɰ̃', vowelKey: 'N_uvular', wNas: 0.76, nasZeroFemale: 1180 };
  }
  const c = nextSyl.cons;
  if (c === 'p' || c === 'pj' || c === 'b' || c === 'bj' || c === 'm' || c === 'mj') {
    return { phoneLabel: 'm', vowelKey: 'N_m', wNas: 0.92, nasZeroFemale: 790 };
  }
  if (c === 'tɕ' || c === 'dʑ' || c === 'ɲ') {
    return { phoneLabel: 'n', vowelKey: 'N_np', wNas: 0.90, nasZeroFemale: 1640 };
  }
  if (c === 't' || c === 'd' || c === 'n' || c === 'ɾ' || c === 'ɾj' || c === 'ts' || c === 'dz') {
    return { phoneLabel: 'n', vowelKey: 'N_n', wNas: 0.90, nasZeroFemale: 1520 };
  }
  if (c === 'k' || c === 'kj' || c === 'g' || c === 'gj') {
    const frontVelar = nextSyl.vowel === 'i' || c === 'kj' || c === 'gj';
    return {
      phoneLabel: 'ŋ',
      vowelKey: frontVelar ? 'N_ng_i' : 'N_ng',
      wNas: 0.90,
      nasZeroFemale: 2180,
    };
  }
  return { phoneLabel: 'ɰ̃', vowelKey: 'N_uvular', wNas: 0.76, nasZeroFemale: 1180 };
}

function annotatePhraseProsodyAndDevoicing(tokens, devoicingEnabled) {
  const phrases = [];
  let cur = [];
  for (const t of tokens) {
    if (t.kind === 'pause') {
      if (cur.length > 0) phrases.push(cur);
      cur = [];
    } else {
      cur.push(t);
    }
  }
  if (cur.length > 0) phrases.push(cur);

  for (const phr of phrases) {
    const totalSyls = phr.length;
    const totalMorasInPhrase = phr.reduce((acc, s) => acc + s.moraCount, 0);

    // Pass 1: Phrase boundary & downstep metadata
    let catathesisSteps = 0;
    let seenAccentInCurrentAp = false;
    for (let i = 0; i < totalSyls; i++) {
      const sy = phr[i];
      if (sy.isApInitial && i > 0) {
        catathesisSteps += seenAccentInCurrentAp ? 1.0 : 0.42;
      }
      if (sy.isApInitial) {
        seenAccentInCurrentAp = false;
      }
      sy.isPhraseInitial = i === 0;
      sy.isPhraseFinal = i === totalSyls - 1;
      sy.phrasePos = totalSyls > 1 ? i / (totalSyls - 1) : 0.0;
      sy.phraseMoras = totalMorasInPhrase;
      sy.downstepLevel = catathesisSteps;
      sy.devoiced = false;
      if (sy.moraPitches.includes('H*')) seenAccentInCurrentAp = true;
    }

    // Pass 2: Context-sensitive High-Vowel Devoicing
    let prevDevoiced = false;
    for (let i = 0; i < totalSyls; i++) {
      const sy = phr[i];
      if (
        devoicingEnabled &&
        !prevDevoiced &&
        totalMorasInPhrase >= 2 &&
        sy.unitType === 'cv' &&
        !sy.long &&
        (sy.vowel === 'i' || sy.vowel === 'u') &&
        VOICELESS_OBSTRUENTS.has(sy.cons)
      ) {
        const vowelPitch = sy.moraPitches[sy.moraPitches.length - 1];
        const isLowMora = vowelPitch === 'L';
        const nextSy = phr[i + 1];
        const prevSy = i > 0 ? phr[i - 1] : null;
        const beforeVoiceless =
          Boolean(nextSy && nextSy.unitType === 'cv' && !nextSy.geminate && VOICELESS_OBSTRUENTS.has(nextSy.cons));
        const isFinalSu = sy.isPhraseFinal && sy.cons === 's' && sy.vowel === 'u' && i > 0;
        const isCopulaBeforeParticle =
          sy.cons === 's' &&
          sy.vowel === 'u' &&
          Boolean(prevSy && (prevSy.romaji === 'de' || prevSy.romaji === 'ma')) &&
          Boolean(nextSy && nextSy.isPhraseFinal && (nextSy.romaji === 'ne' || nextSy.romaji === 'yo' || nextSy.romaji === 'ka'));

        if (isLowMora && (beforeVoiceless || isFinalSu || isCopulaBeforeParticle)) {
          sy.devoiced = true;
        }
      }
      prevDevoiced = sy.devoiced;
    }
  }
}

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

function evalJapanesePitchSt(sy, u, prevEndSt) {
  const isSentence = (sy.phraseMoras ?? 2) >= 4;
  // Fujisaki catathesis: in connected sentences, post-focus APs compress strongly instead of jumping back up!
  const dsLevel = sy.downstepLevel || 0;
  const accentComp = isSentence ? Math.pow(0.46, dsLevel) : 1.0;
  const decl = (isSentence ? -1.35 : -0.75) * sy.phrasePos - Math.min(2.1, dsLevel * (isSentence ? 0.95 : 1.05));
  const vowelPitches = sy.geminate ? sy.moraPitches.slice(1) : sy.moraPitches;

  const mapPitchBaseSt = (p) => {
    if (isSentence) {
      if (p === 'H*') return 0.35 + 1.65 * accentComp;
      if (p === 'H') return 0.20 + 1.15 * accentComp;
      if (sy.isApInitial && dsLevel === 0) return -0.70;
      if (sy.isApInitial && dsLevel > 0) return -0.35;
      return -1.55;
    }
    // Crisp pedagogical contrast on isolated 1-3 mora minimal-pair drills (は'し / はし' / はし=)
    if (p === 'H*') return 3.35;
    if (p === 'H') return 2.05;
    if (sy.isApInitial && sy.wordAccent === 0) return -1.05;
    if (sy.isApInitial && sy.wordAccent > 1) return -1.75;
    return -3.15;
  };

  let st = 0.0;
  let rdMod = 0.0;
  let creak = 0.0;

  if (vowelPitches.length === 1) {
    const p0 = vowelPitches[0];
    const base = mapPitchBaseSt(p0);
    if (p0 === 'H*') {
      if (sy.wordAccent === 1 && sy.isApInitial) {
        const arch = (isSentence ? 0.28 : 0.48) * accentComp * Math.sin(Math.PI * Math.min(1.0, u / 0.65));
        const earlyFall = (isSentence ? 0.85 : 1.45) * accentComp * Math.pow(Math.max(0.0, u - 0.36) / 0.64, 1.30);
        st = base + (isSentence ? 0.18 : 0.42) * accentComp + arch - earlyFall;
        rdMod = -0.04;
      } else if (sy.isPhraseFinal && sy.wordAccent === sy.wordMoras && sy.wordMoras >= 2) {
        const peakArch = (isSentence ? 0.35 : 0.65) * Math.sin(Math.PI * Math.min(1.0, u / 0.52));
        const odakaTail = (isSentence ? 1.35 : 2.25) * Math.pow(Math.max(0.0, u - 0.38) / 0.62, 1.30);
        st = base + peakArch - odakaTail;
        rdMod = -0.03 + 0.08 * u;
      } else {
        st = base + (isSentence ? 0.20 : 0.34) * accentComp * Math.sin(Math.PI * u) - (isSentence ? 0.38 : 0.55) * Math.pow(u, 1.5);
        rdMod = -0.03;
      }
    } else if (p0 === 'H') {
      const gentleFinalSettle = sy.isPhraseFinal && isSentence ? -0.55 * Math.pow(u, 1.3) : (sy.isPhraseFinal ? 0.18 * u : 0.0);
      st = base + 0.12 * Math.sin(Math.PI * u) + gentleFinalSettle;
      rdMod = -0.02;
    } else {
      const postAccentDrop = !sy.isApInitial ? (isSentence ? -0.32 : -0.55) * Math.pow(u, 0.85) : 0.25 * u;
      st = base + postAccentDrop;
      rdMod = 0.07 + (sy.isPhraseFinal ? 0.10 * u : 0.03 * u);
      if (sy.isPhraseFinal && u > 0.68) {
        creak = 0.06 * ((u - 0.68) / 0.32);
      }
    }
  } else {
    const p1 = vowelPitches[0];
    const p2 = vowelPitches[1];
    const s1 = mapPitchBaseSt(p1) + (p1 === 'H*' ? 0.28 * accentComp : 0.0);
    const s2 = mapPitchBaseSt(p2) + (p2 === 'L' && p1 === 'H*' ? -0.28 * accentComp : 0.0);
    const w2 = 0.5 - 0.5 * Math.cos(Math.PI * clamp((u - 0.18) / 0.62, 0.0, 1.0));
    st = s1 * (1.0 - w2) + s2 * w2 + 0.14 * Math.sin(Math.PI * Math.min(1.0, u * 1.4));
    rdMod = p2 === 'L' ? 0.08 * w2 : -0.02;
  }

  if (sy.isQuestionFinal) {
    st += (isSentence ? 3.2 : 4.0) * Math.pow(Math.max(0.0, u - 0.32) / 0.68, 1.35);
    rdMod -= 0.04 * u;
  } else if (sy.isPhraseFinal && sy.kana === 'ね' && sy.phraseMoras >= 4) {
    st += 0.95 * Math.sin(Math.PI * Math.pow(u, 0.82));
  }

  let outSt = st + decl;
  const carrySpan = isSentence ? 0.44 : 0.24;
  const carryWeight = isSentence ? 0.54 : 0.30;
  if (prevEndSt !== null && u < carrySpan) {
    const wCarry = carryWeight * Math.pow(1.0 - u / carrySpan, 1.85);
    outSt = outSt * (1.0 - wCarry) + prevEndSt * wCarry;
  }
  return { st: outSt, rdMod, creak };
}

function selectVowelKey(cons, vowel) {
  if (vowel === 'u') {
    if (cons === 'ɕ' || cons === 'tɕ' || cons === 'dʑ' || cons === 'ç' || cons === 'j' || cons.endsWith('j') || cons === 'ɲ') {
      return 'u_palatal';
    }
    if (cons === 's' || cons === 'ts' || cons === 'dz' || cons === 't' || cons === 'd' || cons === 'n' || cons === 'ɾ') {
      return 'u_coronal';
    }
    return 'u';
  }
  if (vowel === 'a' && (cons === 'ɕ' || cons === 'tɕ' || cons === 'dʑ' || cons === 'ç' || cons.endsWith('j') || cons === 'ɲ')) {
    return 'a_palatal';
  }
  if (vowel === 'o' && (cons === 'ɕ' || cons === 'tɕ' || cons === 'dʑ' || cons === 'ç' || cons.endsWith('j') || cons === 'ɲ')) {
    return 'o_palatal';
  }
  return vowel || 'a';
}

// ---------------------------------------------------------------------------
// 6. Main Japanese Utterance Compiler
// ---------------------------------------------------------------------------

export function compileJapaneseUtterance(input, overrides = {}) {
  const voice = overrides.voice === 'male' ? 'male' : 'female';
  const f0Scale = clamp(overrides.f0Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f0Span = clamp(overrides.f0Span ?? 1.0, 0.5, 1.6, 1.0);
  const rdBias = clamp(overrides.rdBias ?? 0.0, -0.5, 0.7, 0.0);
  const vtScale = clamp(overrides.vtScale ?? 1.0, 0.82, 1.18, 1.0);
  const speed = clamp(overrides.speed ?? 1.0, 0.6, 1.4, 1.0);
  const votBiasSec = clamp(overrides.votBiasMs ?? 0.0, -30, 40, 0.0) * 0.001;
  const nasalBias = clamp(overrides.nasalBias ?? 0.0, -0.4, 0.4, 0.0);
  const devoicing = overrides.devoicing !== false;

  const noiseFloorDb =
    typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
      ? clamp(overrides.noiseFloorDb, -66.0, -48.0, -56.0)
      : null;

  const vShift = overrides.vowelFormantShift || {};
  const f1Mul = clamp(vShift.f1Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f2Mul = clamp(vShift.f2Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f3Mul = clamp(vShift.f3Scale ?? 1.0, 0.75, 1.3, 1.0);

  const invVt = 1.0 / vtScale;
  const locusFreqScale = (voice === 'male' ? 0.85 : 1.0) * invVt;
  const consFreqScale = (voice === 'male' ? 0.90 : 1.0) * invVt;
  const f0RefBase = voice === 'male' ? 132.0 : 228.0;
  const f0Ref = f0RefBase * f0Scale;
  const baseRd = voice === 'male' ? 0.90 : 0.96;
  const bwBase = voice === 'male' ? [66, 90, 132, 195] : [72, 100, 148, 220];
  const vowelTable = JAPANESE_VOWEL_FORMANTS[voice];
  const defaultNasZero = (voice === 'male' ? 1300.0 : 1520.0) * invVt;

  const tokens = parseJapaneseSequence(input);
  if (tokens.length === 0) {
    throw new Error('无法解析日语输入：未找到有效平假名、片假名或罗马音，请检查输入（如“こんにちは”或“sakura”）。');
  }
  annotatePhraseProsodyAndDevoicing(tokens, devoicing);

  let seed = overrides.seed;
  if (seed === undefined || seed === null) {
    const sigStr = tokens.map((t) => (t.kind === 'syllable' ? `${t.romaji}:${t.moraPitches.join('')}` : '|')).join(' ');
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

  const getVowelFormants = (key, applyVowelShift = true) => {
    const raw = vowelTable[key] || vowelTable.a;
    return [
      raw[0] * invVt * (applyVowelShift ? f1Mul : 1.0),
      raw[1] * invVt * (applyVowelShift ? f2Mul : 1.0),
      raw[2] * invVt * (applyVowelShift ? f3Mul : 1.0),
      raw[3] * invVt,
    ];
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

  const addPhone = (xmin, xmax, text, role) => {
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
      }
    }
  };

  const addEvent = (t, kind, label) => {
    eventsGT.push({ t, kind, label });
  };

  const leadSil = 0.075;
  const tailSil = 0.105;
  let cursor = leadSil;
  let prevEndedVoiced = false;
  let prevEndSt = null;

  const firstSyl = tokens.find((tk) => tk.kind === 'syllable');
  const firstFormants =
    firstSyl && firstSyl.unitType === 'cv'
      ? getVowelFormants(selectVowelKey(firstSyl.cons, firstSyl.vowel))
      : getVowelFormants('a');
  let prevFormants = firstFormants;

  pushKnot(0.0, { f0: f0Ref, av: 0.0, rd: 1.38, formants: firstFormants });

  let totalMoraCount = 0;

  for (let tokIdx = 0; tokIdx < tokens.length; tokIdx++) {
    const tok = tokens[tokIdx];

    if (tok.kind === 'pause') {
      const pauseDur = tok.durationSec / speed;
      const tP0 = cursor;
      const tP1 = cursor + pauseDur;
      pushKnot(tP0 + 0.006, { f0: f0Ref * 0.92, av: 0.0, ah: 0.0, rd: 1.44, formants: prevFormants });
      pushKnot(tP1 - 0.006, { f0: f0Ref * 0.94, av: 0.0, ah: 0.0, rd: 1.44, formants: prevFormants });
      addPhone(tP0, tP1, '', 'silence');
      cursor = tP1;
      prevEndedVoiced = false;
      prevEndSt = null;
      continue;
    }

    totalMoraCount += tok.moraCount;
    const nextTok = tokens[tokIdx + 1];
    const hasNextInPhrase = Boolean(nextTok && nextTok.kind === 'syllable');
    const nextHasGeminate = Boolean(hasNextInPhrase && nextTok.geminate);
    const nextStartsVoiceless =
      hasNextInPhrase &&
      nextTok.unitType === 'cv' &&
      (VOICELESS_OBSTRUENTS.has(nextTok.cons) || nextTok.geminate);

    const baseMoraRaw = tok.phraseMoras >= 6 ? 0.136 : tok.phraseMoras >= 4 ? 0.145 : 0.155;
    const baseMora = baseMoraRaw / speed;
    const scaleDur = (sec) => Math.max(0.003, sec / speed);

    const pStr = tok.moraPitches.join('');
    const toneCode = pStr.includes('H*')
      ? 4
      : pStr.startsWith('L') && pStr.includes('H')
        ? 2
        : pStr.includes('H')
          ? 1
          : 3;

    // -------------------------------------------------------------------
    // Case 1: Moraic Nasal ん / ン (1 full mora, 4-way homorganic allophony)
    // -------------------------------------------------------------------
    if (tok.unitType === 'N') {
      const nasInfo = resolveMoraicNasalAllophone(hasNextInPhrase ? nextTok : null);
      const nasForm = getVowelFormants(nasInfo.vowelKey, false);
      const nasZ = nasInfo.nasZeroFemale * consFreqScale;
      const nDur = baseMora * (tok.isPhraseFinal ? 1.05 : 0.92);
      const tStart = cursor;
      const tEnd = tStart + nDur;

      const tc0 = evalJapanesePitchSt(tok, 0.12, prevEndSt);
      const tcMid = evalJapanesePitchSt(tok, 0.52, prevEndSt);
      const tcEnd = evalJapanesePitchSt(tok, 0.94, prevEndSt);

      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tStart - 0.004), {
          f0: f0FromSt(tc0.st),
          av: 0.0,
          rd: baseRd + 0.18,
          wNas: 0.0,
          formants: nasForm,
        });
        landmarks.push(tStart);
      }

      addEvent(tStart, '鼻音起', `ん [${nasInfo.phoneLabel}] 拨音起`);
      if (tok.moraPitches[0] === 'H*') {
        addEvent(tStart + nDur * 0.65, '音调降阶', `${tok.kana} 音调核降阶`);
      }

      const cleanEnd = !hasNextInPhrase || nextStartsVoiceless;
      pushKnot(tStart + 0.012, {
        f0: f0FromSt(tc0.st),
        av: 0.68,
        rd: baseRd + 0.12,
        wNas: nasInfo.wNas * 0.88,
        nasZeroHz: nasZ,
        allowNasalBias: true,
        formants: blendFormants(prevFormants, nasForm, 0.68),
      });
      pushKnot(tStart + nDur * 0.54, {
        f0: f0FromSt(tcMid.st),
        av: nasInfo.phoneLabel === 'ɰ̃' ? 0.56 : 0.66,
        rd: baseRd + 0.14,
        wNas: nasInfo.wNas,
        nasZeroHz: nasZ,
        allowNasalBias: true,
        formants: nasForm,
      });
      pushKnot(tEnd - 0.014, {
        f0: f0FromSt(tcEnd.st),
        av: cleanEnd ? 0.28 : 0.50,
        rd: baseRd + 0.20,
        wNas: nasInfo.wNas,
        nasZeroHz: nasZ,
        allowNasalBias: true,
        formants: nasForm,
      });

      if (cleanEnd) {
        pushKnot(tEnd, {
          f0: f0FromSt(tcEnd.st),
          av: 0.0,
          ah: 0.0,
          rd: baseRd + 0.24,
          wNas: 0.0,
          nasZeroHz: nasZ,
          formants: nasForm,
        });
        landmarks.push(tEnd);
      }

      addEvent(tEnd, '元音结束', `${tok.kana} 拨音结束`);
      addPhone(tStart, tEnd, nasInfo.phoneLabel, 'moraic_nasal');
      targetGuideSegments.push({
        label: nasInfo.phoneLabel,
        pinyinPart: 'n',
        role: 'coda',
        hint: `拨音 ん 同化为 [${nasInfo.phoneLabel}] 鼻共振段`,
      });

      syllablesGT.push({
        xmin: tStart,
        xmax: tEnd,
        text: tok.kana,
        pinyin: tok.romaji,
        phonetic: nasInfo.phoneLabel,
        romaji: tok.romaji,
        pitch: pStr,
        accented: pStr.includes('H*'),
        moraCount: 1,
        tone: toneCode,
      });

      cursor = tEnd;
      prevEndedVoiced = !cleanEnd;
      prevFormants = nasForm;
      prevEndSt = tcEnd.st;
      continue;
    }

    // -------------------------------------------------------------------
    // Case 2: CV / CjV / Geminate (っ+CV) / Long-Vowel (CVː) Unit
    // -------------------------------------------------------------------
    const specKey = selectConsonantSpecKey(tok.cons, tok.vowel);
    const spec = CONSONANT_SPECS_FEMALE[specKey] || CONSONANT_SPECS_FEMALE.zero;
    const phoneLabel = spec.phoneLabel;
    const vKey = selectVowelKey(tok.cons, tok.vowel);
    const mainVForm = getVowelFormants(vKey);
    const palatalStartForm = spec.palatalGlide ? getVowelFormants('i') : null;

    const locusForm = spec.locus
      ? [
          spec.locus[0] * locusFreqScale,
          spec.locus[1] * locusFreqScale,
          spec.locus[2] * locusFreqScale,
          spec.locus[3] * locusFreqScale,
        ]
      : mainVForm;

    const nextSpec =
      hasNextInPhrase && nextTok.unitType === 'cv'
        ? CONSONANT_SPECS_FEMALE[selectConsonantSpecKey(nextTok.cons, nextTok.vowel)]
        : null;
    const nextLocusForm =
      nextSpec && nextSpec.locus
        ? [
            nextSpec.locus[0] * locusFreqScale,
            nextSpec.locus[1] * locusFreqScale,
            nextSpec.locus[2] * locusFreqScale,
            nextSpec.locus[3] * locusFreqScale,
          ]
        : hasNextInPhrase && nextTok.unitType === 'N'
          ? getVowelFormants(resolveMoraicNasalAllophone(tokens[tokIdx + 2]).vowelKey, false)
          : null;

    const tcOnset = evalJapanesePitchSt(tok, 0.0, prevEndSt);
    const f0Onset = f0FromSt(tcOnset.st);

    const medialConsScale = !tok.isPhraseInitial && tok.phraseMoras >= 5 && !tok.geminate ? 0.88 : 1.0;

    let tSylStart = cursor;
    let tVoicingOnset = cursor;
    let consConsumedInMora = 0.0;
    let onsetF0Micro = 1.0;

    // ----- A. Consonant Phase -----
    if (spec.type === 'stop_voiceless') {
      const singleCl = scaleDur(spec.closureSec * medialConsScale);
      const clDur = tok.geminate ? baseMora * 0.90 + singleCl * 0.85 : singleCl;
      const burstDur = scaleDur(spec.burstSec);
      const votBase = spec.votSec * (tok.isPhraseInitial ? 1.0 : 0.86);
      const votTotal = clamp(scaleDur(votBase) + votBiasSec, 0.010, 0.082);

      const tClStart = cursor;
      const tRel = tClStart + clDur;
      const tVoi = tRel + votTotal;

      stopClosures.push({ start: tClStart, end: tRel });
      if (tok.geminate || prevEndedVoiced) {
        addEvent(tClStart, '闭塞起', tok.geminate ? `っ${phoneLabel} 促音闭塞起` : `${phoneLabel} 闭塞起`);
      }

      pushKnot(tClStart + 0.002, { f0: f0Onset, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel - 0.002, { f0: f0Onset * 1.03, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel + burstDur * 0.7, {
        f0: f0Onset * 1.03,
        av: 0.0,
        ah: spec.ahLevel * (tok.devoiced ? 1.12 : 1.0),
        rd: 1.30,
        formants: locusForm,
      });
      pushKnot(tVoi - 0.002, {
        f0: f0Onset * 1.025,
        av: 0.0,
        ah: tok.devoiced ? 0.38 : spec.ahLevel * 0.45,
        rd: spec.onsetRd,
        formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.34),
      });

      consonants.push({
        start: tRel,
        end: tRel + burstDur,
        kind: 'burst',
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        peak1: spec.peaks[0] * consFreqScale,
        peak2: spec.peaks[1] * consFreqScale,
        bw1: spec.bw[0] * consFreqScale,
        bw2: spec.bw[1] * consFreqScale,
        hpStages: spec.hpStages ?? 1,
        softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
        stepMix: spec.stepMix ?? 0.22,
        ampRel: spec.burstAmp * (tok.geminate ? 1.10 : 1.0),
        attackMs: 0.85,
      });

      if (spec.fricTailAmp && votTotal > 0.018) {
        consonants.push({
          start: tRel + burstDur * 0.5,
          end: Math.min(tVoi + 0.003, tRel + burstDur + 0.020),
          kind: 'affricate',
          useJetModel: specKey === 'k_i' || specKey === 'kj' || specKey === 'k_e',
          manner: 'affricate_unasp',
          bpLow: spec.bp[0] * consFreqScale,
          bpHigh: spec.bp[1] * consFreqScale,
          peak1: spec.peaks[0] * consFreqScale,
          peak2: spec.peaks[1] * consFreqScale,
          bw1: spec.bw[0] * 1.25 * consFreqScale,
          bw2: spec.bw[1] * 1.25 * consFreqScale,
          hpStages: spec.hpStages ?? 1,
          softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
          ampRel: spec.fricTailAmp,
          attackMs: 1.5,
          endFloor: 0.12,
        });
      }

      landmarks.push(tClStart, tRel, tVoi);
      addEvent(tRel, '除阻', `${phoneLabel} 除阻`);
      if (!tok.devoiced) {
        addEvent(tVoi, '浊音起振', `${tok.kana} 浊音起振`);
      }

      addPhone(tRel, tVoi, phoneLabel, 'stop_release');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.cons,
        role: 'initial',
        hint: tok.geminate ? '促音长闭塞后除阻冲直条 → 中短送气' : '除阻冲直条 → 中短 VOT 起振',
      });

      tSylStart = tok.geminate ? tClStart : tRel;
      tVoicingOnset = tVoi;
      consConsumedInMora = votTotal + (tok.isPhraseInitial ? 0.0 : singleCl * 0.30);
      onsetF0Micro = 1.032;
    } else if (spec.type === 'stop_voiced') {
      const isSoftMedialG = Boolean(spec.medialLenition && prevEndedVoiced && !tok.geminate);

      if (isSoftMedialG) {
        const lenDur = scaleDur(0.042);
        const tStart = cursor;
        const tMid = tStart + lenDur * 0.52;
        const tVoi = tStart + lenDur;
        const velNasZ = 2150 * consFreqScale;

        pushKnot(tStart + 0.004, {
          f0: f0Onset * 0.975,
          av: 0.52,
          rd: baseRd + 0.08,
          voicedStop: 0.28,
          wNas: 0.40,
          nasZeroHz: velNasZ,
          formants: blendFormants(prevFormants, locusForm, 0.72),
        });
        pushKnot(tMid, {
          f0: f0Onset * 0.97,
          av: 0.44,
          rd: baseRd + 0.10,
          voicedStop: 0.34,
          wNas: 0.46,
          nasZeroHz: velNasZ,
          formants: locusForm,
        });
        pushKnot(tVoi - 0.003, {
          f0: f0Onset * 0.985,
          av: 0.74,
          rd: spec.onsetRd,
          voicedStop: 0.0,
          wNas: 0.18,
          nasZeroHz: velNasZ,
          formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.32),
        });

        landmarks.push(tStart, tVoi);
        addEvent(tStart, '浊音起振', `${phoneLabel} 词中柔和通音起`);
        addEvent(tVoi, '除阻', `${phoneLabel} 软腭通音释放`);

        addPhone(tStart, tVoi, phoneLabel, 'voiced_stop');
        targetGuideSegments.push({
          label: phoneLabel,
          pinyinPart: tok.cons,
          role: 'initial',
          hint: '词中柔和软腭通音/鼻化 [ɣ~ŋ] 过渡段',
        });

        tSylStart = tStart;
        tVoicingOnset = tVoi;
        consConsumedInMora = lenDur * 0.45;
        onsetF0Micro = 0.985;
      } else {
        const clBase = spec.closureSec * medialConsScale;
        const clDur = tok.geminate ? baseMora * 0.88 + scaleDur(clBase) : scaleDur(clBase);
        const burstDur = scaleDur(spec.burstSec);
        const votDur = scaleDur(spec.votSec);

        const tClStart = cursor;
        const tRel = tClStart + clDur;
        const tVoi = tRel + votDur;

        stopClosures.push({ start: tClStart, end: tRel });

        if (!prevEndedVoiced) {
          pushKnot(Math.max(0.002, tClStart - 0.004), {
            f0: f0Onset * 0.94,
            av: 0.0,
            voicedStop: 0.0,
            rd: spec.onsetRd,
            formants: locusForm,
          });
        }

        pushKnot(tClStart + 0.005, {
          f0: f0Onset * 0.94,
          av: spec.voiceBarAv,
          rd: baseRd + 0.06,
          voicedStop: spec.voicedStop,
          formants: locusForm,
        });
        pushKnot(tRel - 0.003, {
          f0: f0Onset * 0.95,
          av: spec.voiceBarAv * 0.96,
          rd: baseRd + 0.04,
          voicedStop: spec.voicedStop,
          formants: locusForm,
        });
        pushKnot(tVoi, {
          f0: f0Onset * 0.968,
          av: 0.74,
          rd: spec.onsetRd,
          voicedStop: 0.0,
          formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.24),
        });

        consonants.push({
          start: tRel,
          end: tRel + burstDur,
          kind: 'burst',
          bpLow: spec.bp[0] * consFreqScale,
          bpHigh: spec.bp[1] * consFreqScale,
          peak1: spec.peaks[0] * consFreqScale,
          peak2: spec.peaks[1] * consFreqScale,
          bw1: spec.bw[0] * consFreqScale,
          bw2: spec.bw[1] * consFreqScale,
          hpStages: spec.hpStages ?? 1,
          softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
          stepMix: spec.stepMix ?? 0.20,
          ampRel: spec.burstAmp,
          attackMs: 0.9,
        });

        landmarks.push(tClStart, tRel, tVoi);
        addEvent(tClStart, '浊音起振', `${phoneLabel} 浊声杠起振`);
        addEvent(tRel, '除阻', `${phoneLabel} 浊塞音除阻`);

        addPhone(tClStart, tVoi, phoneLabel, 'voiced_stop');
        targetGuideSegments.push({
          label: phoneLabel,
          pinyinPart: tok.cons,
          role: 'initial',
          hint: '低频浊声杠（Voice Bar）→ 除阻入元音',
        });

        tSylStart = tClStart;
        tVoicingOnset = tVoi;
        consConsumedInMora = votDur + scaleDur(clBase) * 0.32;
        onsetF0Micro = 0.968;
      }
    } else if (spec.type === 'affricate_voiceless') {
      const singleCl = scaleDur(spec.closureSec * medialConsScale);
      const clDur = tok.geminate ? baseMora * 0.88 + singleCl * 0.85 : singleCl;
      const fricDur = Math.max(0.026, scaleDur(spec.fricSec * medialConsScale) + votBiasSec * 0.5);
      const aspDur = Math.max(0.005, scaleDur(spec.aspSec) + votBiasSec * 0.5);

      const tClStart = cursor;
      const tRel = tClStart + clDur;
      const tFricEnd = tRel + fricDur;
      const tVoi = tFricEnd + aspDur;

      stopClosures.push({ start: tClStart, end: tRel });
      if (tok.geminate || prevEndedVoiced) {
        addEvent(tClStart, '闭塞起', tok.geminate ? `っ${phoneLabel} 促音闭塞起` : `${phoneLabel} 闭塞起`);
      }

      pushKnot(tClStart + 0.002, { f0: f0Onset, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel - 0.002, { f0: f0Onset * 1.025, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tFricEnd, {
        f0: f0Onset * 1.025,
        av: 0.0,
        ah: spec.ahLevel,
        rd: 1.28,
        formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.25),
      });
      pushKnot(tVoi - 0.002, {
        f0: f0Onset * 1.02,
        av: 0.0,
        ah: tok.devoiced ? 0.38 : spec.ahLevel * 0.45,
        rd: spec.onsetRd,
        formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.45),
      });

      // Warm mid-band oral pressure step pop (distinguishes ちゃ/つ cleanly from しゃ/す without HF click!)
      consonants.push({
        start: tRel,
        end: tRel + 0.0045,
        kind: 'burst',
        bpLow: spec.popBp[0] * consFreqScale,
        bpHigh: spec.popBp[1] * consFreqScale,
        peak1: (spec.popBp[0] * 1.35) * consFreqScale,
        peak2: (spec.popBp[1] * 0.85) * consFreqScale,
        bw1: 420 * consFreqScale,
        bw2: 720 * consFreqScale,
        hpStages: 1,
        softLpHz: (spec.popBp[1] * 1.05) * consFreqScale,
        stepMix: 0.30,
        ampRel: spec.popAmp * (tok.geminate ? 1.12 : 1.0),
        attackMs: 0.8,
      });

      consonants.push({
        start: tRel,
        end: tVoi + 0.004,
        kind: 'affricate',
        useJetModel: true,
        manner: 'affricate_unasp',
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
        ampRel: spec.fricAmp * (tok.geminate ? 1.08 : 1.0),
        attackMs: 1.0,
        endFloor: 0.12,
      });

      landmarks.push(tClStart, tRel, tVoi);
      addEvent(tRel, '除阻', `${phoneLabel} 塞擦除阻`);
      addEvent(tVoi, '摩擦结束', `${phoneLabel} 摩擦结束`);

      addPhone(tRel, tVoi, phoneLabel, 'affricate_release');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.romaji.slice(0, -1),
        role: 'initial',
        hint: '塞擦除阻冲直条 → 高频咝音摩擦段',
      });

      tSylStart = tok.geminate ? tClStart : tRel;
      tVoicingOnset = tVoi;
      consConsumedInMora = (tVoi - tRel) * 0.72;
      onsetF0Micro = 1.028;
    } else if (spec.type === 'affricate_voiced') {
      const isLenitedMedial = prevEndedVoiced && !tok.geminate;
      const clDur = isLenitedMedial
        ? scaleDur(0.012)
        : tok.geminate
          ? baseMora * 0.85 + scaleDur(spec.closureSec)
          : scaleDur(spec.closureSec);
      const fricDur = scaleDur(spec.fricSec * (isLenitedMedial ? 0.96 : 1.0));
      const tClStart = cursor;
      const tRel = tClStart + clDur;
      const tVoi = tRel + fricDur;

      if (!isLenitedMedial) {
        stopClosures.push({ start: tClStart, end: tRel });
      }
      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tClStart - 0.004), {
          f0: f0Onset * 0.95,
          av: 0.0,
          rd: spec.onsetRd,
          formants: locusForm,
        });
      }
      pushKnot(tClStart + 0.004, {
        f0: f0Onset * 0.96,
        av: isLenitedMedial ? 0.40 : spec.voiceBarAv,
        rd: baseRd + 0.08,
        voicedStop: isLenitedMedial ? 0.25 : spec.voicedStop,
        formants: locusForm,
      });
      pushKnot(tRel + fricDur * 0.5, {
        f0: f0Onset * 0.97,
        av: 0.38,
        rd: baseRd + 0.10,
        voicedStop: 0.0,
        formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.32),
      });

      consonants.push({
        start: tRel,
        end: tVoi + 0.008,
        kind: isLenitedMedial ? 'fricative' : 'affricate',
        useJetModel: true,
        manner: isLenitedMedial ? 'fricative_sib' : 'affricate_unasp',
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
        voiceMod: spec.voiceMod,
        ampRel: spec.fricAmp,
        attackMs: isLenitedMedial ? 14 : 1.5,
        releaseMs: 16,
      });

      landmarks.push(tClStart, tRel, tVoi);
      addEvent(tClStart, '浊音起振', `${phoneLabel} 浊塞擦起振`);
      addEvent(tVoi, '摩擦结束', `${phoneLabel} 浊擦除阻`);

      addPhone(tClStart, tVoi, phoneLabel, 'voiced_affricate');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.romaji.slice(0, -1),
        role: 'initial',
        hint: '低频浊音与高频咝音同步叠加段',
      });

      tSylStart = tClStart;
      tVoicingOnset = tVoi;
      consConsumedInMora = (tVoi - tClStart) * 0.56;
      onsetF0Micro = 0.974;
    } else if (
      spec.type === 'fricative_sib' ||
      spec.type === 'fricative_palatal' ||
      spec.type === 'fricative_bilabial' ||
      spec.type === 'fricative_glottal'
    ) {
      const singleFric = scaleDur(spec.fricSec * medialConsScale);
      const fricDur = tok.geminate ? singleFric * 2.06 : singleFric;
      const tStart = cursor;
      const tEnd = tStart + fricDur;
      const dispLabel = tok.geminate ? `${phoneLabel}ː` : phoneLabel;

      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tStart - 0.004), {
          f0: f0Onset,
          av: 0.0,
          ah: 0.0,
          rd: spec.onsetRd,
          formants: locusForm,
        });
      }

      const ahMid = spec.ahLevel ?? 0.14;
      pushKnot(tStart + 0.006, {
        f0: f0Onset,
        av: 0.0,
        ah: ahMid * 0.65,
        rd: 1.32,
        formants: locusForm,
      });
      pushKnot(tStart + fricDur * 0.55, {
        f0: f0Onset * 1.015,
        av: 0.0,
        ah: ahMid,
        rd: 1.30,
        formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.28),
      });
      pushKnot(tEnd - 0.003, {
        f0: f0Onset * 1.02,
        av: 0.0,
        ah: tok.devoiced ? 0.38 : ahMid * 0.55,
        rd: spec.onsetRd,
        formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.48),
      });

      const useJet = spec.type === 'fricative_sib' || spec.type === 'fricative_palatal';
      const suShift = tok.cons === 's' && tok.vowel === 'u' ? 0.89 : 1.0;

      consonants.push({
        start: tStart,
        end: tEnd + 0.008,
        kind: 'fricative',
        useJetModel: useJet,
        manner: useJet ? 'fricative_sib' : undefined,
        bpLow: spec.bp[0] * suShift * consFreqScale,
        bpHigh: spec.bp[1] * suShift * consFreqScale,
        zeroHz: spec.zeroHz ? spec.zeroHz * suShift * consFreqScale : undefined,
        peak1: spec.peaks[0] * suShift * consFreqScale,
        peak2: spec.peaks[1] * suShift * consFreqScale,
        peak1End: spec.type === 'fricative_glottal' ? mainVForm[1] : undefined,
        peak2End: spec.type === 'fricative_glottal' ? mainVForm[2] : undefined,
        bw1: spec.bw[0] * consFreqScale,
        bw2: spec.bw[1] * consFreqScale,
        w1: spec.w1,
        w2: spec.w2,
        jetMix: spec.jetMix,
        jetLow: spec.jetLow ? spec.jetLow * suShift * consFreqScale : undefined,
        jetShelfDb: spec.jetShelfDb,
        earDipDb: spec.earDipDb,
        hpStages: spec.hpStages ?? 1,
        lpStages: spec.lpStages ?? 2,
        softLpHz: spec.softLpHz * suShift * consFreqScale,
        ampRel: spec.fricAmp * (tok.geminate ? 1.06 : 1.0),
        attackMs: tok.geminate ? 20 : (spec.attackMs ?? 26),
        releaseMs: 20,
      });

      landmarks.push(tStart, tEnd);
      addEvent(tEnd, '摩擦结束', `${dispLabel} 摩擦结束`);
      addPhone(tStart, tEnd, dispLabel, 'fricative');
      targetGuideSegments.push({
        label: dispLabel,
        pinyinPart: tok.romaji.slice(0, -1) || 'h',
        role: 'initial',
        hint:
          spec.type === 'fricative_bilabial'
            ? '柔和宽带双唇气流 [ɸ] → 元音起振'
            : spec.type === 'fricative_palatal'
              ? '硬腭清擦音 [ç] → 元音起振'
              : '清擦音湍流结束 → 元音周期起振',
      });

      tSylStart = tStart;
      tVoicingOnset = tEnd;
      consConsumedInMora = singleFric * 0.42;
      onsetF0Micro = 1.020;
    } else if (spec.type === 'nasal') {
      const holdDur = scaleDur(spec.holdSec * medialConsScale);
      const tStart = cursor;
      const tEnd = tStart + holdDur;
      const nz = spec.nasZeroHz * consFreqScale;

      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tStart - 0.004), {
          f0: f0Onset * 0.97,
          av: 0.0,
          rd: spec.onsetRd,
          wNas: 0.0,
          formants: locusForm,
        });
        landmarks.push(tStart);
      }
      pushKnot(tStart + 0.006, {
        f0: f0Onset * 0.98,
        av: spec.holdAv * 0.88,
        rd: baseRd + 0.12,
        wNas: spec.wNas,
        nasZeroHz: nz,
        formants: locusForm,
      });
      pushKnot(tEnd - 0.004, {
        f0: f0Onset * 0.995,
        av: spec.holdAv,
        rd: baseRd + 0.08,
        wNas: spec.wNas * 0.85,
        nasZeroHz: nz,
        formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.24),
      });

      landmarks.push(tEnd);
      addEvent(tEnd, '浊音起振', `${phoneLabel} 鼻音释放`);
      addPhone(tStart, tEnd, phoneLabel, 'sonorant_initial');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.cons,
        role: 'initial',
        hint: '鼻音共振杠 → 口腔释放能量跃升',
      });

      tSylStart = tStart;
      tVoicingOnset = tEnd;
      consConsumedInMora = holdDur * 0.42;
    } else if (spec.type === 'tap') {
      const tapDur = clamp(scaleDur(spec.tapSec), 0.021, 0.028);
      const tStart = cursor;
      const tMid = tStart + tapDur * 0.50;
      const tEnd = tStart + tapDur;

      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tStart - 0.004), {
          f0: f0Onset * 0.97,
          av: 0.0,
          rd: spec.onsetRd,
          formants: locusForm,
        });
      }

      pushKnot(tStart + 0.002, {
        f0: f0Onset * 0.985,
        av: prevEndedVoiced ? 0.38 : 0.42,
        rd: baseRd + 0.04,
        voicedStop: 0.52,
        wLat: 0.15,
        formants: blendFormants(prevFormants, locusForm, 0.80),
      });
      pushKnot(tMid, {
        f0: f0Onset * 0.98,
        av: 0.22,
        rd: baseRd + 0.06,
        voicedStop: 0.62,
        wLat: 0.20,
        formants: locusForm,
      });
      pushKnot(tEnd - 0.001, {
        f0: f0Onset * 0.996,
        av: 0.80,
        rd: spec.onsetRd,
        voicedStop: 0.0,
        wLat: 0.0,
        formants: blendFormants(locusForm, palatalStartForm || mainVForm, 0.34),
      });

      consonants.push({
        start: tEnd - 0.003,
        end: tEnd + 0.004,
        kind: 'burst',
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        peak1: spec.peaks[0] * consFreqScale,
        peak2: spec.peaks[1] * consFreqScale,
        bw1: spec.bw[0] * consFreqScale,
        bw2: spec.bw[1] * consFreqScale,
        softLpHz: spec.softLpHz * consFreqScale,
        stepMix: 0.16,
        ampRel: spec.burstAmp,
        attackMs: 0.8,
      });

      landmarks.push(tStart, tMid, tEnd);
      addEvent(tEnd, '闪音触拍', `${phoneLabel} 舌尖闪音释放`);
      addPhone(tStart, tEnd, phoneLabel, 'tap');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: 'r',
        role: 'initial',
        hint: '约 24 ms 极短舌尖触拍能量下陷 → 迅速恢复元音',
      });

      tSylStart = tStart;
      tVoicingOnset = tEnd;
      consConsumedInMora = tapDur * 0.65;
    } else if (spec.type === 'glide') {
      const holdDur = scaleDur(spec.holdSec * medialConsScale);
      const tStart = cursor;
      const tEnd = tStart + holdDur;

      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tStart - 0.004), {
          f0: f0Onset * 0.98,
          av: 0.0,
          rd: spec.onsetRd,
          formants: locusForm,
        });
        landmarks.push(tStart);
      }
      pushKnot(tStart + 0.006, {
        f0: f0Onset * 0.99,
        av: prevEndedVoiced ? 0.44 : spec.holdAv * 0.86,
        rd: baseRd + 0.10,
        formants: locusForm,
      });
      pushKnot(tEnd - 0.005, {
        f0: f0Onset,
        av: spec.holdAv * 1.08,
        rd: baseRd + 0.03,
        formants: blendFormants(locusForm, mainVForm, 0.38),
      });

      addEvent(tEnd, '浊音起振', `${phoneLabel} 半元音过渡`);
      addPhone(tStart, tEnd, phoneLabel, 'glide');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.romaji[0],
        role: 'initial',
        hint: '半元音共振峰平滑滑入核心元音',
      });

      tSylStart = tStart;
      tVoicingOnset = tEnd;
      consConsumedInMora = holdDur * 0.48;
    } else {
      const tVoi = cursor;
      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tVoi - 0.004), {
          f0: f0Onset,
          av: 0.0,
          rd: 1.24,
          formants: mainVForm,
        });
        landmarks.push(tVoi);
      }
      addEvent(tVoi, '浊音起振', `${tok.kana} 元音起振`);
      tSylStart = tVoi;
      tVoicingOnset = tVoi;
    }

    // ----- B. Vowel Nucleus (1-mora short vs 2-mora long vs Devoiced) -----
    const vowelMoras = tok.long ? 2 : 1;
    let vowelDur;
    if (tok.devoiced) {
      vowelDur = Math.max(0.042 / speed, (baseMora - consConsumedInMora) * 0.58);
    } else if (tok.long) {
      const singleVDur = Math.max(0.088 / speed, baseMora - consConsumedInMora);
      vowelDur = singleVDur + baseMora * (tok.isPhraseFinal ? 1.12 : 1.04);
    } else {
      const preSokuonClip = nextHasGeminate ? 0.85 : 1.0;
      const phraseFinalStretch = tok.isPhraseFinal && tok.phraseMoras >= 3 ? 1.14 : 1.0;
      vowelDur = Math.max(0.072 / speed, (baseMora - consConsumedInMora) * preSokuonClip * phraseFinalStretch);
    }
    const tVowelEnd = tVoicingOnset + vowelDur;

    const baseVDisp = tok.vowel === 'u' ? 'ɯ' : tok.vowel;
    const vowelPhoneText = tok.devoiced
      ? `${baseVDisp}\u0325`
      : tok.long
        ? `${baseVDisp}ː`
        : baseVDisp;

    if (tok.devoiced) {
      addEvent(tVoicingOnset, '元音清化', `${tok.kana} [${vowelPhoneText}] 高元音清化`);
      pushKnot(tVoicingOnset + 0.006, {
        f0: f0Onset,
        av: 0.0,
        ah: 0.10,
        rd: 1.55,
        formants: blendFormants(locusForm, mainVForm, 0.65),
      });
      pushKnot(tVoicingOnset + vowelDur * 0.52, {
        f0: f0Onset,
        av: 0.0,
        ah: 0.07,
        rd: 1.58,
        formants: mainVForm,
      });
      pushKnot(tVowelEnd - 0.004, {
        f0: f0Onset,
        av: 0.0,
        ah: hasNextInPhrase ? 0.08 : 0.03,
        rd: 1.52,
        formants: nextLocusForm ? blendFormants(mainVForm, nextLocusForm, 0.30) : mainVForm,
      });
      landmarks.push(tVowelEnd);
      addEvent(tVowelEnd, '元音结束', `${tok.kana} 清化元音结束`);
      addPhone(tVoicingOnset, tVowelEnd, vowelPhoneText, 'devoiced_vowel');
      targetGuideSegments.push({
        label: vowelPhoneText,
        pinyinPart: tok.vowel,
        role: 'final',
        hint: '高元音清化段（无声带基频横杠，保留清晰元音共振峰气声）',
      });
      prevEndedVoiced = false;
      prevEndSt = evalJapanesePitchSt(tok, 1.0, prevEndSt).st;
    } else {
      const isSeamlessHiatus = spec.type === 'zero' && prevEndedVoiced;
      const locusWeight = isSeamlessHiatus ? 0.62 : (spec.locusWeight ?? 0.55);
      const transDur = Math.min(vowelDur * 0.44, scaleDur(isSeamlessHiatus ? 0.048 : (spec.transSec ?? 0.038)));
      const effectiveStartForm = isSeamlessHiatus ? prevFormants : locusForm;
      const glideDur = palatalStartForm ? Math.min(vowelDur * 0.36, scaleDur(0.052)) : 0.0;
      const anticDur = nextLocusForm ? Math.min(vowelDur * 0.26, scaleDur(nextHasGeminate ? 0.040 : 0.030)) : 0.0;

      const sampleFormantsAt = (t) => {
        let f = mainVForm;
        const dtOn = t - tVoicingOnset;
        if (palatalStartForm && dtOn < glideDur) {
          const ug = clamp(dtOn / Math.max(1e-4, glideDur), 0.0, 1.0);
          const wg = 0.5 - 0.5 * Math.cos(Math.PI * ug);
          f = blendFormants(palatalStartForm, mainVForm, wg);
        }
        if (dtOn < transDur && locusWeight > 0.01 && (spec.locus || isSeamlessHiatus)) {
          const u = clamp(dtOn / Math.max(1e-4, transDur), 0.0, 1.0);
          const wF1 = locusWeight * Math.pow(1.0 - u, 1.65);
          const wF23 = locusWeight * Math.pow(1.0 - u, 1.30);
          f = [
            f[0] * (1.0 - wF1) + effectiveStartForm[0] * wF1,
            f[1] * (1.0 - wF23) + effectiveStartForm[1] * wF23,
            f[2] * (1.0 - wF23) + effectiveStartForm[2] * wF23,
            f[3] * (1.0 - wF23) + effectiveStartForm[3] * wF23,
          ];
        }
        const dtEnd = tVowelEnd - t;
        if (anticDur > 0.005 && dtEnd < anticDur && nextLocusForm) {
          const u = 1.0 - clamp(dtEnd / anticDur, 0.0, 1.0);
          const wAnt = (nextHasGeminate ? 0.38 : 0.25) * (0.5 - 0.5 * Math.cos(Math.PI * u));
          f = blendFormants(f, nextLocusForm, wAnt);
        }
        return f;
      };

      const isNasalOnset = spec.type === 'nasal';
      const iniNasZero = isNasalOnset ? spec.nasZeroHz * consFreqScale : defaultNasZero;
      const needsCleanEnd = !hasNextInPhrase || nextStartsVoiceless || Boolean(tok.glottalCut);
      const hasAccentStar = tok.moraPitches.includes('H*');
      const avPeak = hasAccentStar ? 0.95 : tok.isPhraseFinal ? 0.88 : 0.91;

      if (hasAccentStar) {
        const starFrac = vowelMoras === 2 && tok.accentedMoraOffset === 0 ? 0.42 : 0.65;
        addEvent(tVoicingOnset + vowelDur * starFrac, '音调降阶', `${tok.kana} 音调核降阶`);
      }

      const numKnots = tok.long ? 10 : 7;
      for (let k = 0; k <= numKnots; k++) {
        const frac = k / numKnots;
        const tK = tVoicingOnset + frac * vowelDur;
        const tc = evalJapanesePitchSt(tok, frac, prevEndSt);
        const dtOn = tK - tVoicingOnset;
        const microF0 = dtOn < 0.024 ? 1.0 + (onsetF0Micro - 1.0) * (1.0 - dtOn / 0.024) : 1.0;
        const f0K = f0FromSt(tc.st) * microF0;

        const carryNas = isNasalOnset && dtOn < 0.052 ? 0.72 * Math.pow(1.0 - dtOn / 0.052, 1.65) : 0.0;
        const preNas =
          hasNextInPhrase && nextTok.unitType === 'N' && frac > 0.68
            ? 0.34 * Math.pow((frac - 0.68) / 0.32, 1.25)
            : 0.0;
        const wNasK = Math.max(carryNas, preNas);

        const rise = isSeamlessHiatus
          ? 0.88 + 0.12 * Math.sin(Math.PI * Math.min(1.0, frac * 1.5))
          : 1.0 - (isNasalOnset ? 0.22 : 0.32) * Math.exp(-frac / 0.14);
        const relax =
          nextHasGeminate || tok.glottalCut
            ? 1.0
            : frac > 0.38
              ? 1.0 - (tok.isPhraseFinal ? 0.26 : 0.14) * Math.pow((frac - 0.38) / 0.62, 1.35)
              : 1.0;

        let avK = avPeak * rise * relax;
        let ahK = 0.0;
        let rdExtra = 0.0;

        if (k === 0) {
          if (isSeamlessHiatus) {
            avK = tok.isApInitial ? avPeak * 0.52 : avPeak * 0.80;
            rdExtra = tok.isApInitial ? 0.12 : 0.02;
          } else {
            avK = isNasalOnset ? avPeak * 0.84 : avPeak * 0.64;
          }
        } else if (k === numKnots && needsCleanEnd) {
          if (nextHasGeminate || tok.glottalCut) {
            const cutDt = Math.min(0.011, vowelDur * 0.16);
            const tCut = tK - cutDt;
            pushKnot(tCut, {
              f0: f0K,
              av: avPeak * 0.74,
              rd: baseRd + tc.rdMod - 0.06,
              ah: 0.0,
              wNas: 0.0,
              creak: 0.08,
              formants: sampleFormantsAt(tCut),
            });
            avK = 0.0;
            ahK = 0.0;
            rdExtra = -0.04;
          } else {
            const taperDt = Math.min(hasNextInPhrase ? 0.016 : 0.028, vowelDur * 0.20);
            const tTaper = tK - taperDt;
            pushKnot(tTaper, {
              f0: f0K,
              av: avPeak * (hasNextInPhrase ? 0.44 : 0.34),
              rd: baseRd + tc.rdMod + (hasNextInPhrase ? 0.10 : 0.24),
              ah: hasNextInPhrase ? 0.0 : 0.05,
              wNas: 0.0,
              creak: tc.creak,
              formants: sampleFormantsAt(tTaper),
            });
            avK = 0.0;
            ahK = hasNextInPhrase ? 0.0 : 0.04;
            rdExtra = hasNextInPhrase ? 0.10 : 0.24;
          }
        } else if (k === numKnots) {
          const nextIsZeroSameAp =
            hasNextInPhrase && nextTok.unitType === 'cv' && nextTok.cons === 'zero' && !nextTok.isApInitial;
          avK = nextIsZeroSameAp ? avPeak * 0.82 : avPeak * 0.56;
        }

        const f0EffortRd = -0.045 * (tc.st / 3.0);
        pushKnot(tK, {
          f0: f0K,
          av: avK,
          rd: baseRd + tc.rdMod + f0EffortRd + rdExtra,
          ah: ahK,
          wNas: wNasK,
          nasZeroHz: iniNasZero,
          allowNasalBias: !needsCleanEnd || k < numKnots,
          creak: tc.creak,
          formants: sampleFormantsAt(tK),
        });
      }

      if (needsCleanEnd) {
        landmarks.push(tVowelEnd);
      }

      addEvent(tVowelEnd, '元音结束', `${tok.kana} 元音结束`);
      addPhone(tVoicingOnset, tVowelEnd, vowelPhoneText, 'vowel');
      targetGuideSegments.push({
        label: vowelPhoneText,
        pinyinPart: tok.long ? tok.vowel + tok.vowel : tok.vowel,
        role: 'final',
        hint: tok.long
          ? '双拍长元音稳态共振峰段（约 2 倍单拍时长）'
          : nextHasGeminate
            ? '促音前短促截断元音 → 紧接静默闭塞'
            : '元音周期共振峰稳态段',
      });

      prevEndedVoiced = !needsCleanEnd;
      prevFormants = sampleFormantsAt(tVowelEnd);
      prevEndSt = evalJapanesePitchSt(tok, 1.0, prevEndSt).st;
    }

    syllablesGT.push({
      xmin: tSylStart,
      xmax: tVowelEnd,
      text: tok.kana,
      pinyin: tok.romaji,
      phonetic: tok.romaji,
      romaji: tok.romaji,
      pitch: pStr,
      accented: pStr.includes('H*'),
      moraCount: tok.moraCount,
      devoiced: tok.devoiced,
      tone: toneCode,
    });

    if (!hasNextInPhrase) {
      pushKnot(tVowelEnd + 0.006, {
        f0: f0Ref * 0.88,
        av: 0.0,
        ah: 0.0,
        rd: 1.44,
        wNas: 0.0,
        formants: prevFormants,
      });
    }

    cursor = tVowelEnd;
  }

  const totalDuration = cursor + tailSil;
  pushKnot(totalDuration, {
    f0: f0Ref * 0.88,
    av: 0.0,
    ah: 0.0,
    rd: 1.45,
    wNas: 0.0,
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
        romaji: '',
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
      romaji: '',
      tone: 0,
    });
  }

  const mergedPhones = [];
  for (const ph of phonesGT) {
    const prev = mergedPhones[mergedPhones.length - 1];
    if (prev && prev.role === 'silence' && ph.role === 'silence') {
      prev.xmax = ph.xmax;
    } else {
      mergedPhones.push({ ...ph });
    }
  }
  if (mergedPhones.length > 0) {
    mergedPhones[0].xmin = 0.0;
    mergedPhones[mergedPhones.length - 1].xmax = totalDuration;
  }
  if (fullSyllables.length > 0) {
    fullSyllables[0].xmin = 0.0;
    fullSyllables[fullSyllables.length - 1].xmax = totalDuration;
  }

  eventsGT.sort((a, b) => a.t - b.t);

  let boundaryCount = 0;
  let lastBnd = -1;
  for (let i = 0; i < mergedPhones.length - 1; i++) {
    const t = mergedPhones[i].xmax;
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
    ruleSummary: '静音与清塞音/促音闭塞留空，依次切出各可听音段的起止边界（注意促音闭塞、浊声杠与长音双拍时长）',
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
    phones: mergedPhones,
    events: eventsGT,
    targetGuide,
  };

  return {
    plan,
    groundTruth,
    tokens,
    meta: {
      lang: 'ja',
      voice,
      f0Ref,
      vtScale,
      speed,
      devoicing,
      syllableCount: syllablesGT.length,
      moraCount: totalMoraCount,
    },
  };
}

export const compileUtterance = compileJapaneseUtterance;

// ---------------------------------------------------------------------------
// 7. Curated Japanese Teaching Presets & Tiered Practice Bank
// ---------------------------------------------------------------------------

export const JAPANESE_PRESETS = Object.freeze([
  Object.freeze({
    group: '五元音与不圆唇 /ɯ/',
    description: '观察日语五元音共振峰格局，重点对比扁唇不圆唇「う [ɯᵝ]」较高的 F2（女声 ~1445 Hz）',
    items: Object.freeze([
      Object.freeze({
        id: 'ja-5vowels',
        title: 'あ い う え お（五元音标准格局）',
        text: 'あ / い / う / え / お',
        kana: 'あ / い / う / え / お',
        romaji: 'a / i / u / e / o',
      }),
      Object.freeze({
        id: 'ja-u-contrast',
        title: 'う / お / い（不圆唇 [ɯᵝ] 与圆唇 [o] 对照）',
        text: 'う / お / い',
        kana: 'う / お / い',
        romaji: 'u / o / i',
      }),
      Object.freeze({
        id: 'ja-sakura-vowels',
        title: 'さくら（三拍平板型元音与闪音衔接）',
        text: 'さくら',
        kana: 'さくら=',
        romaji: 'sakura=',
      }),
    ]),
  }),
  Object.freeze({
    group: '促音 っ 与长音 ー 拍长对立',
    description: '对比日语等时拍（Mora）韵律下促音双倍闭塞/擦音张力与长元音双拍时长',
    items: Object.freeze([
      Object.freeze({
        id: 'ja-kite-kitte',
        title: 'きて / きって（单塞音 vs 促音闭塞延长）',
        text: 'きて / きって',
        kana: "き'て / きって",
        romaji: "ki'te / kitte",
      }),
      Object.freeze({
        id: 'ja-saka-sakka',
        title: 'さか / さっか（词中 k vs kk 静默闭塞比）',
        text: 'さか / さっか',
        kana: "さか' / さっか=",
        romaji: "saka' / sakka=",
      }),
      Object.freeze({
        id: 'ja-obasan-obaasan',
        title: 'おばさん / おばあさん（短元音 vs 双拍长元音）',
        text: 'おばさん / おばあさん',
        kana: "おばさん= / おば'あさん",
        romaji: "obasan= / oba'asan",
      }),
      Object.freeze({
        id: 'ja-zashi-zasshi',
        title: 'ざし / ざっし（擦音持阻促音延长 [ɕː]）',
        text: 'ざし / ざっし',
        kana: "ざ'し / ざっし=",
        romaji: "za'shi / zasshi=",
      }),
    ]),
  }),
  Object.freeze({
    group: '东京方言高低音调核（Pitch Accent）',
    description: '观察头高型（HL）、尾高型（LH*）与平板型（LH）的基频降阶核及初头低下现象',
    items: Object.freeze([
      Object.freeze({
        id: 'ja-hashi-3way',
        title: "は'し / はし' / はし=（筷子・桥・边缘）",
        text: '箸 / 橋 / 端',
        kana: "は'し / はし' / はし=",
        romaji: "ha'shi / hashi' / hashi=",
      }),
      Object.freeze({
        id: 'ja-hashiga-3way',
        title: "は'しが / はし'が / はし=が（接助词后尾高与平板分流）",
        text: '箸が / 橋が / 端が',
        kana: "は'しが / はし'が / はし=が",
        romaji: "ha'shiga / hashi'ga / hashi=ga",
      }),
      Object.freeze({
        id: 'ja-ame-pair',
        title: "あ'め / あめ=（雨 [HL] vs 糖 [LH]）",
        text: '雨 / 飴',
        kana: "あ'め / あめ=",
        romaji: "a'me / ame=",
      }),
    ]),
  }),
  Object.freeze({
    group: '清浊塞音 VOT 与浊声杠对立',
    description: '观察日语音首清塞音弱送气中短 VOT（~30–40 ms）与浊塞音低频浊声杠（Voice Bar）',
    items: Object.freeze([
      Object.freeze({
        id: 'ja-kaki-gaki',
        title: 'かき / がき（清塞音 k vs 浊塞音 g 浊声杠）',
        text: '柿 / ガキ',
        kana: 'かき= / がき=',
        romaji: 'kaki= / gaki=',
      }),
      Object.freeze({
        id: 'ja-tada-paba',
        title: 'た / だ / ぱ / ば（舌尖与双唇清浊塞音对照）',
        text: 'た / だ / ぱ / ば',
        kana: 'た / だ / ぱ / ば',
        romaji: 'ta / da / pa / ba',
      }),
      Object.freeze({
        id: 'ja-arigatou',
        title: "ありがと'う（词中 が 柔和鼻化/通音化与长音降阶）",
        text: 'ありがとう',
        kana: "ありがと'う",
        romaji: "arigato'u",
      }),
    ]),
  }),
  Object.freeze({
    group: '特色擦音・塞擦音・闪音与拗音',
    description: '对比齿龈/龈腭咝音、双唇擦音 ふ [ɸ]、硬腭擦音 ひ [ç]、24ms 舌尖闪音 [ɾ] 及拗音滑音',
    items: Object.freeze([
      Object.freeze({
        id: 'ja-sibilants-affricates',
        title: 'さ / しゃ / た / ちゃ / つ（齿龈与龈腭咝音塞擦音）',
        text: 'さ / しゃ / た / ちゃ / つ',
        kana: 'さ / しゃ / た / ちゃ / つ',
        romaji: 'sa / sha / ta / cha / tsu',
      }),
      Object.freeze({
        id: 'ja-fu-hi-ha',
        title: 'ふ / ひ / は（[ɸɯ]・[çi]・[ha] 三种同位擦音）',
        text: 'ふ / ひ / は',
        kana: 'ふ / ひ / は',
        romaji: 'fu / hi / ha',
      }),
      Object.freeze({
        id: 'ja-rarirurero',
        title: 'らりるれろ（极短促舌尖闪音 [ɾ] 连读）',
        text: 'らりるれろ',
        kana: 'らりるれろ',
        romaji: 'rarirurero',
      }),
      Object.freeze({
        id: 'ja-yoon',
        title: 'きゃ / しゃ / ちゃ / にゃ / りゃ（拗音硬腭滑音）',
        text: 'きゃ / しゃ / ちゃ / にゃ / りゃ',
        kana: 'きゃ / しゃ / ちゃ / にゃ / りゃ',
        romaji: 'kya / sha / cha / nya / rya',
      }),
    ]),
  }),
  Object.freeze({
    group: '拨音 ん 协同同化与高元音清化',
    description: '观察拨音 ん 四种同部位鼻音同位音 [m/n/ŋ/ɰ̃]，以及清辅音间高元音 i̥/ɯ̥ 自然清化',
    items: Object.freeze([
      Object.freeze({
        id: 'ja-moraic-n-4way',
        title: 'さんぽ / あんない / てんき / にほん（拨音四向同化）',
        text: '散歩 / 案内 / 天気 / 日本',
        kana: "さんぽ= / あんな'い / て'んき / にほ'ん",
        romaji: "sanpo= / anna'i / te'nki / niho'n",
      }),
      Object.freeze({
        id: 'ja-devoicing-trio',
        title: 'すき / です / ます（高元音 [ɯ̥] 清化现象）',
        text: '好き / です / ます',
        kana: "すき' / で'す / ま'す",
        romaji: "suki' / de'su / ma'su",
      }),
      Object.freeze({
        id: 'ja-konnichiwa-tenki',
        title: 'こんにちは、いい天気ですね（日常自然问候语流）',
        text: 'こんにちは、いい天気ですね',
        kana: "こんにち'は、い'い て'んきですね",
        romaji: "konnichi'wa, i'i te'nki desu ne",
      }),
    ]),
  }),
]);

export const PRESETS = JAPANESE_PRESETS;

export const JAPANESE_PRACTICE_BANK = Object.freeze({
  L1: Object.freeze([
    Object.freeze({
      id: 'ja-l1-kaki-gaki',
      level: 'L1',
      title: '入门 1：清浊塞音与浊声杠 かき・がき',
      text: 'かき がき',
      kana: 'かき= / がき=',
      romaji: 'kaki= / gaki=',
      focusHint: '对比清塞音 k 的无声闭塞+中短送气除阻，与浊塞音 g 闭塞期明显的低频浊声杠（Voice Bar）。',
      overrides: Object.freeze({ voice: 'female', speed: 0.94 }),
    }),
    Object.freeze({
      id: 'ja-l1-kite-kitte',
      level: 'L1',
      title: '入门 2：单辅音与促音拍长 きて・きって',
      text: 'きて きって',
      kana: "き'て / きって",
      romaji: "ki'te / kitte",
      focusHint: '观察促音「っ」前元音的干脆截断与约 2 倍时长的静默闭塞段，切分时静默闭塞留空。',
      overrides: Object.freeze({ voice: 'female', speed: 0.95 }),
    }),
    Object.freeze({
      id: 'ja-l1-ame-accent',
      level: 'L1',
      title: "入门 3：东京高低音调 あ'め・あめ",
      text: '雨 飴',
      kana: "あ'め / あめ=",
      romaji: "a'me / ame=",
      focusHint: '追踪头高型「雨 (HL)」的基频骤降与平板型「飴 (LH)」的句首上升（初头低下），切出元音与鼻声母 m。',
      overrides: Object.freeze({ voice: 'male', speed: 0.94 }),
    }),
    Object.freeze({
      id: 'ja-l1-rariru',
      level: 'L1',
      title: '入门 4：舌尖闪音 らりる',
      text: 'らりる',
      kana: 'らりる',
      romaji: 'rariru',
      focusHint: '精准定位约 24 ms 的极短促舌尖闪音 [ɾ] 能量下陷槽，以及「る」中不圆唇元音 [ɯ] 的高 F2。',
      overrides: Object.freeze({ voice: 'female', speed: 0.94 }),
    }),
  ]),
  L2: Object.freeze([
    Object.freeze({
      id: 'ja-l2-obasan-obaasan',
      level: 'L2',
      title: '进阶 1：短元音与长元音拍长 おばさん・おばあさん',
      text: 'おばさん おばあさん',
      kana: "おばさん= / おば'あさん",
      romaji: "obasan= / oba'asan",
      focusHint: '对比单拍 [a] 与双拍长元音 [aː] 的稳态时长比，并切出词尾柔和鼻化拨音 [ɰ̃]。',
      overrides: Object.freeze({ voice: 'female', speed: 0.98 }),
    }),
    Object.freeze({
      id: 'ja-l2-sanpo-tenki',
      level: 'L2',
      title: '进阶 2：拨音同部位同化 さんぽ・てんき',
      text: '散歩 天気',
      kana: "さんぽ= て'んき",
      romaji: "sanpo= te'nki",
      focusHint: '观察拨音「ん」在双唇音 p 前同化为低反共振 [m]，在软腭音 k 前同化为 [ŋ] 的频谱差异。',
      overrides: Object.freeze({ voice: 'male', speed: 0.98 }),
    }),
    Object.freeze({
      id: 'ja-l2-fuyu-haru',
      level: 'L2',
      title: '进阶 3：双唇擦音与闪音 ふゆ・はる',
      text: '冬 春',
      kana: "ふゆ' は'る",
      romaji: "fuyu' ha'ru",
      focusHint: '区分柔和宽带双唇擦音 ふ [ɸ] 与声门擦音 は [h]，以及半元音 [j] 和闪音 [ɾ] 的平滑过渡。',
      overrides: Object.freeze({ voice: 'female', speed: 0.98 }),
    }),
    Object.freeze({
      id: 'ja-l2-suki-desu',
      level: 'L2',
      title: '进阶 4：高元音清化 すき・です',
      text: '好きです',
      kana: "すき' で'す",
      romaji: "suki' de'su",
      focusHint: '注意清辅音间「す [sɯ̥]」与词尾「す [sɯ̥]」无基频周期竖纹但保留清晰共振峰气声的清化元音段。',
      overrides: Object.freeze({ voice: 'female', speed: 1.0, devoicing: true }),
    }),
  ]),
  L3: Object.freeze([
    Object.freeze({
      id: 'ja-l3-konnichiwa',
      level: 'L3',
      title: '综合 1：日常问候自然句 こんにちは、いい天気ですね',
      text: 'こんにちは、いい天気ですね',
      kana: "こんにち'は、い'い て'んきですね",
      romaji: "konnichi'wa, i'i te'nki desu ne",
      focusHint: '综合切分拨音同化、龈腭塞擦音 [tɕ]、双拍长音 [iː]、清化元音 [ɯ̥] 及句末助词「ね」的自然语调。',
      overrides: Object.freeze({ voice: 'female', speed: 1.02, noiseFloorDb: -50 }),
    }),
    Object.freeze({
      id: 'ja-l3-arigatou',
      level: 'L3',
      title: '综合 2：致谢敬语语流 ありがとうございます',
      text: 'ありがとうございます',
      kana: "ありがと'う ございま'す",
      romaji: "arigato'u gozaima'su",
      focusHint: '在男声自然语流中定位闪音 [ɾ]、词中柔和浊塞音 [g]、双拍长音 [oː]、浊塞擦音 [dz] 与词尾清化 [ɯ̥]。',
      overrides: Object.freeze({ voice: 'male', speed: 1.02, noiseFloorDb: -50 }),
    }),
    Object.freeze({
      id: 'ja-l3-sakura',
      level: 'L3',
      title: '综合 3：春日叙事长句 さくらがきれいにさきました',
      text: 'さくらがきれいにさきました',
      kana: "さくら=が き'れいに さきま'した",
      romaji: "sakura=ga ki'reini sakima'shita",
      focusHint: '体会「さくらが(LHHH) → きれいに(H*LLL) → さきました(LHH*LL)」的连读降阶（Catathesis）与「し」清化。',
      overrides: Object.freeze({ voice: 'female', speed: 1.03, noiseFloorDb: -49 }),
    }),
    Object.freeze({
      id: 'ja-l3-tokyo-shinkansen',
      level: 'L3',
      title: '综合 4：出行长句 とうきょうからしんかんせんでいきます',
      text: '東京から新幹線で行きます',
      kana: "とうきょう=から しんか'んせんで いきま'す",
      romaji: "toukyou=kara shinka'nsende ikima'su",
      focusHint: '高密度综合挑战：包含拗音长音 [kʲoː]、两处不同部位拨音（[ŋ] 与 [n]）、闪音及句末清化。',
      overrides: Object.freeze({ voice: 'male', speed: 1.04, noiseFloorDb: -49 }),
    }),
  ]),
});

export const PRACTICE_BANK = JAPANESE_PRACTICE_BANK;

export const JAPANESE_CONSONANT_SPECS_FEMALE = CONSONANT_SPECS_FEMALE;
