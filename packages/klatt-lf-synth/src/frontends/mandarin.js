/**
 * klatt-lf-synth — Mandarin Phonetics Frontend & Ground-Truth Compiler
 *
 * Zero-dependency ES Module providing:
 *  - Tone-number & Unicode diacritic Pinyin parser with pause handling
 *  - Complete dual-gender Mandarin consonant & vowel physical tables
 *  - Context-sensitive allophones (retroflex rounding zh_u/ch_u/sh_u, palatal
 *    rounding j_v/q_v/x_v, alveolar s_u/z_u/c_u, labial/alveolar/velar loci)
 *  - Audible voiced locus-to-vowel & vowel-to-consonant coarticulation
 *  - PENTA-inspired tonal carryover coarticulation & expressive prosody
 *  - Acoustic parameter overrides & millisecond-accurate monotonic groundTruth timeline
 */

const clamp = (v, lo, hi, fallback = lo) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return n < lo ? lo : n > hi ? hi : n;
};
const dbToLin = (db) => Math.pow(10.0, db / 20.0);

// ---------------------------------------------------------------------------
// Dual-Gender Vowel & Coda Formant Target Table (F1, F2, F3, F4 in Hz)
// ---------------------------------------------------------------------------

export const VOWEL_FORMANTS = Object.freeze({
  male: Object.freeze(Object.assign(Object.create(null), {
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
    e_mid:    [468, 1250, 2540, 3500],
    en_e:     [460, 1385, 2570, 3520],
    eng_e:    [478, 1135, 2490, 3480],
    eng_lab:  [468, 1040, 2460, 3460],
    ei_e:     [445, 1930, 2690, 3580],
    ui_e:     [430, 1760, 2620, 3550],
    ie_e:     [465, 1960, 2720, 3590],
    ve_e:     [455, 1810, 2570, 3540],
    ian_e:    [508, 1900, 2680, 3580],
    yuan_e:   [545, 1610, 2500, 3520],
    zhi_ir:   [332, 1660, 2140, 3400],
    zi_i:     [306, 1445, 2850, 3640],
    er_onset: [485, 1340, 1980, 3360],
    er_r:     [425, 1275, 1575, 3240],
    ou_o:     [445,  930, 2460, 3460],
    ou_u:     [365,  765, 2420, 3450],
    iu_o:     [385, 1180, 2480, 3470],
    ong_u:    [365,  760, 2410, 3450],
    ing_tr:   [432, 1390, 2510, 3500],
    n_coda:   [315, 1810, 2650, 3540],
    ng_coda:  [365, 1020, 2420, 3470],
  })),
  female: Object.freeze(Object.assign(Object.create(null), {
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
    e_mid:    [535, 1400, 2910, 4060],
    en_e:     [525, 1565, 2950, 4080],
    eng_e:    [545, 1265, 2850, 4020],
    eng_lab:  [530, 1160, 2810, 4000],
    ei_e:     [505, 2240, 3120, 4150],
    ui_e:     [485, 2020, 3020, 4100],
    ie_e:     [530, 2260, 3140, 4150],
    ve_e:     [518, 2060, 2920, 4080],
    ian_e:    [580, 2180, 3100, 4140],
    yuan_e:   [620, 1830, 2860, 4060],
    zhi_ir:   [368, 1930, 2470, 3880],
    zi_i:     [338, 1680, 3280, 4200],
    er_onset: [555, 1520, 2260, 3840],
    er_r:     [485, 1440, 1785, 3680],
    ou_o:     [505, 1060, 2790, 4000],
    ou_u:     [405,  855, 2730, 3970],
    iu_o:     [435, 1340, 2810, 4010],
    ong_u:    [400,  845, 2700, 3960],
    ing_tr:   [485, 1590, 2870, 4040],
    n_coda:   [350, 2060, 3030, 4080],
    ng_coda:  [405, 1140, 2710, 3970],
  })),
});

// ---------------------------------------------------------------------------
// Consonant Acoustic Table (Female 14.3 cm base; Male frequency scaled by 0.85)
// ---------------------------------------------------------------------------

export const CONSONANT_SPECS_FEMALE = Object.assign(Object.create(null), {
  b: {
    type: 'stop_unasp',
    label: 'b',
    phoneLabel: 'p',
    closureSec: 0.048,
    burstSec: 0.008,
    votSec: 0.017,
    locus: [235, 900, 2560, 3900],
    bp: [360, 2900],
    peaks: [850, 1820],
    bw: [300, 520],
    hpStages: 1,
    softLpHz: 3200,
    stepMix: 0.46,
    burstAmp: 0.45,
    onsetRd: 0.94,
    locusWeight: 0.78,
    transSec: 0.046,
  },
  b_i: {
    type: 'stop_unasp',
    label: 'b',
    phoneLabel: 'p',
    closureSec: 0.048,
    burstSec: 0.008,
    votSec: 0.018,
    locus: [235, 1480, 2840, 4040],
    bp: [360, 2750],
    peaks: [960, 2120],
    bw: [300, 540],
    hpStages: 1,
    softLpHz: 3000,
    stepMix: 0.46,
    burstAmp: 0.42,
    onsetRd: 0.94,
    locusWeight: 0.80,
    transSec: 0.048,
  },
  b_u: {
    type: 'stop_unasp',
    label: 'b',
    phoneLabel: 'p',
    closureSec: 0.048,
    burstSec: 0.008,
    votSec: 0.017,
    locus: [230, 620, 2480, 3860],
    bp: [340, 2400],
    peaks: [740, 1480],
    bw: [280, 480],
    hpStages: 1,
    softLpHz: 2700,
    stepMix: 0.48,
    burstAmp: 0.44,
    onsetRd: 0.94,
    locusWeight: 0.78,
    transSec: 0.046,
  },
  p: {
    type: 'stop_asp',
    label: 'p',
    phoneLabel: 'pʰ',
    closureSec: 0.048,
    burstSec: 0.008,
    fricSec: 0.020,
    aspSec: 0.048,
    ahLevel: 0.78,
    locus: [250, 860, 2540, 3900],
    bp: [320, 2700],
    peaks: [780, 1720],
    bw: [340, 580],
    hpStages: 1,
    softLpHz: 3100,
    stepMix: 0.46,
    burstAmp: 0.50,
    fricAmp: dbToLin(-19.8),
    onsetRd: 1.12,
    locusWeight: 0.48,
    transSec: 0.040,
  },
  p_i: {
    type: 'stop_asp',
    label: 'p',
    phoneLabel: 'pʰ',
    closureSec: 0.048,
    burstSec: 0.008,
    fricSec: 0.022,
    aspSec: 0.046,
    ahLevel: 0.66,
    locus: [245, 1380, 2800, 4020],
    bp: [280, 2250],
    peaks: [740, 1620],
    bw: [320, 560],
    hpStages: 1,
    softLpHz: 2500,
    stepMix: 0.48,
    burstAmp: 0.48,
    fricAmp: dbToLin(-19.8),
    onsetRd: 1.12,
    locusWeight: 0.60,
    transSec: 0.046,
  },
  p_u: {
    type: 'stop_asp',
    label: 'p',
    phoneLabel: 'pʰ',
    closureSec: 0.048,
    burstSec: 0.008,
    fricSec: 0.020,
    aspSec: 0.048,
    ahLevel: 0.80,
    locus: [245, 620, 2480, 3880],
    bp: [300, 2300],
    peaks: [720, 1480],
    bw: [320, 540],
    hpStages: 1,
    softLpHz: 2650,
    stepMix: 0.48,
    burstAmp: 0.48,
    fricAmp: dbToLin(-19.8),
    onsetRd: 1.12,
    locusWeight: 0.48,
    transSec: 0.040,
  },
  m: {
    type: 'nasal',
    label: 'm',
    phoneLabel: 'm',
    holdSec: 0.086,
    holdAv: 0.78,
    wNas: 0.94,
    nasZeroHz: 780,
    locus: [295, 1180, 2520, 3940],
    onsetRd: 1.28,
    locusWeight: 0.46,
    transSec: 0.046,
  },
  m_i: {
    type: 'nasal',
    label: 'm',
    phoneLabel: 'm',
    holdSec: 0.082,
    holdAv: 0.74,
    wNas: 0.92,
    nasZeroHz: 920,
    locus: [250, 1480, 2820, 4020],
    onsetRd: 1.28,
    locusWeight: 0.52,
    transSec: 0.046,
  },
  m_u: {
    type: 'nasal',
    label: 'm',
    phoneLabel: 'm',
    holdSec: 0.084,
    holdAv: 0.76,
    wNas: 0.92,
    nasZeroHz: 760,
    locus: [245, 640, 2480, 3880],
    onsetRd: 1.28,
    locusWeight: 0.50,
    transSec: 0.044,
  },
  f: {
    type: 'fricative',
    label: 'f',
    phoneLabel: 'f',
    fricSec: 0.078,
    ahRelease: 0.10,
    locus: [300, 1000, 2580, 3960],
    bp: [1150, 5200],
    peaks: [1650, 3550],
    bw: [1050, 1750],
    hpStages: 1,
    softLpHz: 4850,
    fricAmp: dbToLin(-25.8),
    onsetRd: 1.12,
    locusWeight: 0.66,
    transSec: 0.042,
  },
  f_u: {
    type: 'fricative',
    label: 'f',
    phoneLabel: 'f',
    fricSec: 0.078,
    ahRelease: 0.14,
    locus: [295, 740, 2520, 3900],
    bp: [880, 3900],
    peaks: [1260, 2850],
    bw: [920, 1520],
    hpStages: 1,
    softLpHz: 3900,
    fricAmp: dbToLin(-26.4),
    onsetRd: 1.12,
    locusWeight: 0.66,
    transSec: 0.042,
  },
  d: {
    type: 'stop_unasp',
    label: 'd',
    phoneLabel: 't',
    closureSec: 0.046,
    burstSec: 0.007,
    votSec: 0.018,
    locus: [255, 2020, 3020, 4080],
    bp: [2050, 6600],
    peaks: [3500, 5100],
    bw: [380, 680],
    hpStages: 2,
    softLpHz: 7200,
    stepMix: 0.22,
    burstAmp: 0.46,
    onsetRd: 0.94,
    locusWeight: 0.76,
    transSec: 0.046,
  },
  d_i: {
    type: 'stop_unasp',
    label: 'd',
    phoneLabel: 't',
    closureSec: 0.046,
    burstSec: 0.0065,
    votSec: 0.017,
    locus: [250, 2240, 3160, 4120],
    bp: [2450, 6800],
    peaks: [3800, 5400],
    bw: [380, 680],
    hpStages: 2,
    softLpHz: 7400,
    stepMix: 0.20,
    burstAmp: 0.43,
    onsetRd: 0.94,
    locusWeight: 0.74,
    transSec: 0.044,
  },
  d_u: {
    type: 'stop_unasp',
    label: 'd',
    phoneLabel: 't',
    closureSec: 0.046,
    burstSec: 0.0075,
    votSec: 0.019,
    locus: [255, 1820, 2780, 3980],
    bp: [1650, 5400],
    peaks: [2680, 4150],
    bw: [360, 640],
    hpStages: 2,
    softLpHz: 5800,
    stepMix: 0.24,
    burstAmp: 0.46,
    onsetRd: 0.94,
    locusWeight: 0.78,
    transSec: 0.050,
  },
  t: {
    type: 'stop_asp',
    label: 't',
    phoneLabel: 'tʰ',
    closureSec: 0.046,
    burstSec: 0.007,
    fricSec: 0.012,
    aspSec: 0.054,
    ahLevel: 0.72,
    locus: [275, 2020, 3020, 4080],
    bp: [2100, 6600],
    peaks: [3550, 5150],
    bw: [400, 700],
    hpStages: 2,
    softLpHz: 7200,
    stepMix: 0.22,
    burstAmp: 0.48,
    fricAmp: dbToLin(-22.8),
    onsetRd: 1.10,
    locusWeight: 0.42,
    transSec: 0.038,
  },
  t_i: {
    type: 'stop_asp',
    label: 't',
    phoneLabel: 'tʰ',
    closureSec: 0.046,
    burstSec: 0.006,
    fricSec: 0.008,
    aspSec: 0.058,
    ahLevel: 0.68,
    locus: [280, 2120, 3060, 4100],
    bp: [2750, 6800],
    peaks: [3950, 5550],
    bw: [420, 720],
    hpStages: 2,
    softLpHz: 7200,
    stepMix: 0.20,
    burstAmp: 0.52,
    fricAmp: dbToLin(-23.5),
    onsetRd: 1.10,
    locusWeight: 0.44,
    transSec: 0.038,
  },
  t_u: {
    type: 'stop_asp',
    label: 't',
    phoneLabel: 'tʰ',
    closureSec: 0.046,
    burstSec: 0.007,
    fricSec: 0.012,
    aspSec: 0.054,
    ahLevel: 0.74,
    locus: [275, 1820, 2780, 3980],
    bp: [1700, 5400],
    peaks: [2720, 4200],
    bw: [380, 660],
    hpStages: 2,
    softLpHz: 5800,
    stepMix: 0.22,
    burstAmp: 0.48,
    fricAmp: dbToLin(-22.6),
    onsetRd: 1.10,
    locusWeight: 0.44,
    transSec: 0.040,
  },
  n: {
    type: 'nasal',
    label: 'n',
    phoneLabel: 'n',
    holdSec: 0.076,
    holdAv: 0.62,
    wNas: 0.90,
    nasZeroHz: 1480,
    locus: [325, 1880, 2940, 4060],
    onsetRd: 1.26,
    locusWeight: 0.54,
    transSec: 0.042,
  },
  n_i: {
    type: 'nasal',
    label: 'n',
    phoneLabel: 'n',
    holdSec: 0.074,
    holdAv: 0.62,
    wNas: 0.90,
    nasZeroHz: 1560,
    locus: [260, 2320, 3160, 4120],
    onsetRd: 1.26,
    locusWeight: 0.56,
    transSec: 0.042,
  },
  l: {
    type: 'lateral',
    label: 'l',
    phoneLabel: 'l',
    holdSec: 0.068,
    holdAv: 0.44,
    wLat: 0.92,
    locus: [295, 1580, 3060, 4100],
    onsetRd: 1.24,
    locusWeight: 0.70,
    transSec: 0.038,
  },
  l_i: {
    type: 'lateral',
    label: 'l',
    phoneLabel: 'l',
    holdSec: 0.066,
    holdAv: 0.52,
    wLat: 0.86,
    locus: [310, 2120, 3160, 4140],
    onsetRd: 1.24,
    locusWeight: 0.54,
    transSec: 0.036,
  },
  l_v: {
    type: 'lateral',
    label: 'l',
    phoneLabel: 'l',
    holdSec: 0.072,
    holdAv: 0.42,
    wLat: 0.94,
    locus: [290, 1660, 2880, 3980],
    onsetRd: 1.24,
    locusWeight: 0.74,
    transSec: 0.044,
  },
  g: {
    type: 'stop_unasp',
    label: 'g',
    phoneLabel: 'k',
    closureSec: 0.046,
    burstSec: 0.010,
    votSec: 0.022,
    locus: [275, 1740, 2180, 3960],
    bp: [960, 3900],
    peaks: [1640, 2620],
    bw: [195, 400],
    hpStages: 1,
    softLpHz: 4100,
    stepMix: 0.34,
    burstAmp: 0.48,
    onsetRd: 0.95,
    locusWeight: 0.82,
    transSec: 0.052,
  },
  g_u: {
    type: 'stop_unasp',
    label: 'g',
    phoneLabel: 'k',
    closureSec: 0.046,
    burstSec: 0.010,
    votSec: 0.022,
    locus: [275, 1080, 2320, 3900],
    bp: [700, 2900],
    peaks: [1080, 2220],
    bw: [170, 360],
    hpStages: 1,
    softLpHz: 3150,
    stepMix: 0.36,
    burstAmp: 0.50,
    onsetRd: 0.95,
    locusWeight: 0.82,
    transSec: 0.052,
  },
  k: {
    type: 'stop_asp',
    label: 'k',
    phoneLabel: 'kʰ',
    closureSec: 0.046,
    burstSec: 0.009,
    fricSec: 0.016,
    aspSec: 0.050,
    ahLevel: 0.72,
    locus: [300, 1720, 2220, 3960],
    bp: [960, 4100],
    peaks: [1620, 2680],
    bw: [215, 440],
    hpStages: 1,
    softLpHz: 4300,
    stepMix: 0.32,
    burstAmp: 0.50,
    fricAmp: dbToLin(-20.8),
    onsetRd: 1.10,
    locusWeight: 0.48,
    transSec: 0.042,
  },
  k_u: {
    type: 'stop_asp',
    label: 'k',
    phoneLabel: 'kʰ',
    closureSec: 0.046,
    burstSec: 0.009,
    fricSec: 0.016,
    aspSec: 0.050,
    ahLevel: 0.74,
    locus: [300, 940, 2400, 3900],
    bp: [660, 2950],
    peaks: [1020, 2240],
    bw: [205, 420],
    hpStages: 1,
    softLpHz: 3300,
    stepMix: 0.34,
    burstAmp: 0.48,
    fricAmp: dbToLin(-20.8),
    onsetRd: 1.10,
    locusWeight: 0.48,
    transSec: 0.042,
  },
  h_a: {
    type: 'glottal_fric',
    label: 'h',
    phoneLabel: 'x',
    fricSec: 0.076,
    ahLevel: 0.62,
    locus: [560, 1460, 2860, 4040],
    bp: [820, 3600],
    peaks: [1420, 2780],
    bw: [480, 860],
    hpStages: 1,
    softLpHz: 4300,
    fricAmp: dbToLin(-17.1),
    onsetRd: 1.24,
    locusWeight: 0.45,
    transSec: 0.036,
  },
  h_e: {
    type: 'glottal_fric',
    label: 'h',
    phoneLabel: 'x',
    fricSec: 0.076,
    ahLevel: 0.60,
    locus: [460, 1420, 2780, 4000],
    bp: [900, 3400],
    peaks: [1360, 2640],
    bw: [440, 800],
    hpStages: 1,
    softLpHz: 4100,
    fricAmp: dbToLin(-16.9),
    onsetRd: 1.24,
    locusWeight: 0.48,
    transSec: 0.038,
  },
  h_u: {
    type: 'glottal_fric',
    label: 'h',
    phoneLabel: 'x',
    fricSec: 0.076,
    ahLevel: 0.64,
    locus: [350, 840, 2600, 3940],
    bp: [600, 2700],
    peaks: [950, 2240],
    bw: [400, 720],
    hpStages: 1,
    softLpHz: 3400,
    fricAmp: dbToLin(-17.2),
    onsetRd: 1.24,
    locusWeight: 0.45,
    transSec: 0.036,
  },
  z: {
    type: 'affricate_unasp',
    label: 'z',
    phoneLabel: 'ts',
    closureSec: 0.043,
    burstSec: 0.003,
    fricSec: 0.031,
    locus: [308, 1680, 3180, 4180],
    bp: [5350, 10800],
    zeroHz: 4100,
    peaks: [7250, 9250],
    bw: [1020, 1420],
    w1: 0.45,
    w2: 0.32,
    jetMix: 0.29,
    jetLow: 5950,
    jetShelfDb: 2.8,
    earDipDb: -2.6,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 11300,
    burstAmp: 0.22,
    fricAmp: dbToLin(-15.5),
    onsetRd: 0.95,
    locusWeight: 0.66,
    transSec: 0.036,
  },
  z_u: {
    type: 'affricate_unasp',
    label: 'z',
    phoneLabel: 'ts',
    closureSec: 0.043,
    burstSec: 0.003,
    fricSec: 0.033,
    locus: [310, 1380, 2900, 4040],
    bp: [4450, 9800],
    zeroHz: 3350,
    peaks: [6050, 8050],
    bw: [900, 1280],
    w1: 0.46,
    w2: 0.30,
    jetMix: 0.28,
    jetLow: 4900,
    jetShelfDb: 2.2,
    earDipDb: -2.6,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 10300,
    burstAmp: 0.22,
    fricAmp: dbToLin(-15.3),
    onsetRd: 0.95,
    locusWeight: 0.72,
    transSec: 0.046,
  },
  c: {
    type: 'affricate_asp',
    label: 'c',
    phoneLabel: 'tsʰ',
    closureSec: 0.044,
    burstSec: 0.003,
    fricSec: 0.048,
    aspSec: 0.032,
    ahLevel: 0.44,
    locus: [316, 1660, 3140, 4160],
    bp: [5300, 10800],
    zeroHz: 4050,
    peaks: [7150, 9150],
    bw: [1020, 1420],
    w1: 0.45,
    w2: 0.32,
    jetMix: 0.29,
    jetLow: 5900,
    jetShelfDb: 2.8,
    earDipDb: -2.6,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 11300,
    burstAmp: 0.24,
    fricAmp: dbToLin(-14.5),
    onsetRd: 1.15,
    locusWeight: 0.48,
    transSec: 0.036,
  },
  c_u: {
    type: 'affricate_asp',
    label: 'c',
    phoneLabel: 'tsʰ',
    closureSec: 0.044,
    burstSec: 0.003,
    fricSec: 0.050,
    aspSec: 0.032,
    ahLevel: 0.42,
    locus: [316, 1360, 2880, 4020],
    bp: [4400, 9800],
    zeroHz: 3300,
    peaks: [5980, 7980],
    bw: [900, 1280],
    w1: 0.46,
    w2: 0.30,
    jetMix: 0.28,
    jetLow: 4850,
    jetShelfDb: 2.2,
    earDipDb: -2.6,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 10300,
    burstAmp: 0.24,
    fricAmp: dbToLin(-14.5),
    onsetRd: 1.15,
    locusWeight: 0.54,
    transSec: 0.044,
  },
  s: {
    type: 'fricative',
    label: 's',
    phoneLabel: 's',
    fricSec: 0.096,
    locus: [312, 1680, 3180, 4180],
    bp: [5400, 10900],
    zeroHz: 4150,
    peaks: [7300, 9300],
    bw: [1040, 1440],
    w1: 0.44,
    w2: 0.32,
    jetMix: 0.30,
    jetLow: 6000,
    jetShelfDb: 3.0,
    earDipDb: -2.4,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 11400,
    fricAmp: dbToLin(-15.9),
    onsetRd: 1.12,
    locusWeight: 0.62,
    transSec: 0.036,
  },
  s_u: {
    type: 'fricative',
    label: 's',
    phoneLabel: 's',
    fricSec: 0.096,
    locus: [314, 1360, 2900, 4040],
    bp: [4450, 9900],
    zeroHz: 3350,
    peaks: [6080, 8080],
    bw: [920, 1300],
    w1: 0.45,
    w2: 0.30,
    jetMix: 0.29,
    jetLow: 4900,
    jetShelfDb: 2.2,
    earDipDb: -2.5,
    hpStages: 2,
    lpStages: 1,
    softLpHz: 10400,
    fricAmp: dbToLin(-15.9),
    onsetRd: 1.12,
    locusWeight: 0.66,
    transSec: 0.044,
  },
  zh: {
    type: 'affricate_unasp',
    label: 'zh',
    phoneLabel: 'tʂ',
    closureSec: 0.044,
    burstSec: 0.003,
    fricSec: 0.031,
    locus: [348, 1840, 2320, 3860],
    bp: [2000, 6300],
    zeroHz: 1480,
    peaks: [2760, 4220],
    bw: [680, 1060],
    w1: 0.54,
    w2: 0.26,
    jetMix: 0.24,
    jetLow: 2300,
    jetShelfDb: -1.2,
    earDipDb: -3.5,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 6800,
    burstAmp: 0.22,
    fricAmp: dbToLin(-16.1),
    onsetRd: 0.95,
    locusWeight: 0.70,
    transSec: 0.044,
  },
  zh_u: {
    type: 'affricate_unasp',
    label: 'zh',
    phoneLabel: 'tʂ',
    closureSec: 0.044,
    burstSec: 0.003,
    fricSec: 0.034,
    locus: [330, 1420, 2180, 3820],
    bp: [1820, 5800],
    zeroHz: 1320,
    peaks: [2540, 3920],
    bw: [620, 980],
    w1: 0.54,
    w2: 0.28,
    jetMix: 0.22,
    jetLow: 2150,
    jetShelfDb: -0.6,
    earDipDb: -3.2,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 6300,
    burstAmp: 0.24,
    fricAmp: dbToLin(-16.5),
    onsetRd: 0.95,
    locusWeight: 0.78,
    transSec: 0.056,
  },
  ch: {
    type: 'affricate_asp',
    label: 'ch',
    phoneLabel: 'tʂʰ',
    closureSec: 0.045,
    burstSec: 0.003,
    fricSec: 0.048,
    aspSec: 0.034,
    ahLevel: 0.48,
    locus: [352, 1820, 2340, 3860],
    bp: [2000, 6400],
    zeroHz: 1480,
    peaks: [2800, 4280],
    bw: [700, 1080],
    w1: 0.52,
    w2: 0.28,
    jetMix: 0.24,
    jetLow: 2320,
    jetShelfDb: -1.0,
    earDipDb: -3.6,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 6900,
    burstAmp: 0.24,
    fricAmp: dbToLin(-16.1),
    onsetRd: 1.14,
    locusWeight: 0.52,
    transSec: 0.040,
  },
  ch_u: {
    type: 'affricate_asp',
    label: 'ch',
    phoneLabel: 'tʂʰ',
    closureSec: 0.045,
    burstSec: 0.003,
    fricSec: 0.050,
    aspSec: 0.034,
    ahLevel: 0.44,
    locus: [330, 1380, 2180, 3820],
    bp: [1820, 5900],
    zeroHz: 1320,
    peaks: [2580, 3980],
    bw: [620, 980],
    w1: 0.52,
    w2: 0.28,
    jetMix: 0.24,
    jetLow: 2180,
    jetShelfDb: -0.4,
    earDipDb: -3.2,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 6400,
    burstAmp: 0.24,
    fricAmp: dbToLin(-15.7),
    onsetRd: 1.14,
    locusWeight: 0.62,
    transSec: 0.052,
  },
  sh: {
    type: 'fricative',
    label: 'sh',
    phoneLabel: 'ʂ',
    fricSec: 0.095,
    locus: [354, 1840, 2340, 3860],
    bp: [2020, 6400],
    zeroHz: 1500,
    peaks: [2820, 4320],
    bw: [700, 1080],
    w1: 0.52,
    w2: 0.28,
    jetMix: 0.24,
    jetLow: 2350,
    jetShelfDb: -1.0,
    earDipDb: -3.6,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 6900,
    fricAmp: dbToLin(-17.7),
    onsetRd: 1.12,
    locusWeight: 0.66,
    transSec: 0.042,
  },
  sh_u: {
    type: 'fricative',
    label: 'sh',
    phoneLabel: 'ʂ',
    fricSec: 0.096,
    locus: [330, 1360, 2180, 3820],
    bp: [1840, 5900],
    zeroHz: 1320,
    peaks: [2560, 3960],
    bw: [620, 980],
    w1: 0.52,
    w2: 0.28,
    jetMix: 0.24,
    jetLow: 2180,
    jetShelfDb: -0.5,
    earDipDb: -3.2,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 6400,
    fricAmp: dbToLin(-16.9),
    onsetRd: 1.12,
    locusWeight: 0.72,
    transSec: 0.052,
  },
  r: {
    type: 'approximant',
    label: 'r',
    phoneLabel: 'ʐ',
    holdSec: 0.068,
    holdAv: 0.72,
    ahLevel: 0.05,
    locus: [342, 1680, 2000, 3780],
    bp: [1850, 4600],
    zeroHz: 1320,
    peaks: [2340, 3420],
    bw: [680, 1020],
    w1: 0.58,
    w2: 0.24,
    jetMix: 0.18,
    jetLow: 1960,
    jetShelfDb: -1.8,
    earDipDb: -2.8,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 4950,
    voiceMod: 0.88,
    fricAmp: dbToLin(-28.2),
    onsetRd: 1.15,
    locusWeight: 0.72,
    transSec: 0.046,
  },
  r_u: {
    type: 'approximant',
    label: 'r',
    phoneLabel: 'ʐ',
    holdSec: 0.068,
    holdAv: 0.72,
    ahLevel: 0.05,
    locus: [324, 1120, 1950, 3740],
    bp: [1550, 4150],
    zeroHz: 1120,
    peaks: [2000, 3000],
    bw: [620, 940],
    w1: 0.58,
    w2: 0.24,
    jetMix: 0.18,
    jetLow: 1720,
    jetShelfDb: -1.8,
    earDipDb: -2.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 4500,
    voiceMod: 0.88,
    fricAmp: dbToLin(-28.5),
    onsetRd: 1.15,
    locusWeight: 0.74,
    transSec: 0.048,
  },
  j_cons: {
    type: 'affricate_unasp',
    label: 'j',
    phoneLabel: 'tɕ',
    closureSec: 0.044,
    burstSec: 0.003,
    fricSec: 0.032,
    locus: [288, 2820, 3500, 4240],
    bp: [3300, 8500],
    zeroHz: 2420,
    peaks: [4680, 6450],
    bw: [820, 1180],
    w1: 0.46,
    w2: 0.32,
    jetMix: 0.26,
    jetLow: 3950,
    jetShelfDb: 0.6,
    earDipDb: -3.6,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 8800,
    burstAmp: 0.22,
    fricAmp: dbToLin(-17.1),
    onsetRd: 0.95,
    locusWeight: 0.72,
    transSec: 0.042,
  },
  j_v: {
    type: 'affricate_unasp',
    label: 'j',
    phoneLabel: 'tɕ',
    closureSec: 0.044,
    burstSec: 0.003,
    fricSec: 0.034,
    locus: [292, 2220, 2600, 3960],
    bp: [2800, 7600],
    zeroHz: 2020,
    peaks: [3880, 5450],
    bw: [740, 1060],
    w1: 0.48,
    w2: 0.30,
    jetMix: 0.26,
    jetLow: 3300,
    jetShelfDb: 0.6,
    earDipDb: -3.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 7900,
    burstAmp: 0.22,
    fricAmp: dbToLin(-16.7),
    onsetRd: 0.95,
    locusWeight: 0.72,
    transSec: 0.044,
  },
  q: {
    type: 'affricate_asp',
    label: 'q',
    phoneLabel: 'tɕʰ',
    closureSec: 0.044,
    burstSec: 0.003,
    fricSec: 0.048,
    aspSec: 0.034,
    ahLevel: 0.48,
    locus: [298, 2820, 3500, 4240],
    bp: [3300, 8500],
    zeroHz: 2420,
    peaks: [4720, 6500],
    bw: [840, 1200],
    w1: 0.46,
    w2: 0.32,
    jetMix: 0.26,
    jetLow: 4000,
    jetShelfDb: 0.6,
    earDipDb: -3.6,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 8800,
    burstAmp: 0.24,
    fricAmp: dbToLin(-15.7),
    onsetRd: 1.14,
    locusWeight: 0.52,
    transSec: 0.038,
  },
  q_v: {
    type: 'affricate_asp',
    label: 'q',
    phoneLabel: 'tɕʰ',
    closureSec: 0.044,
    burstSec: 0.003,
    fricSec: 0.050,
    aspSec: 0.034,
    ahLevel: 0.46,
    locus: [298, 2220, 2600, 3960],
    bp: [2800, 7600],
    zeroHz: 2020,
    peaks: [3920, 5500],
    bw: [760, 1080],
    w1: 0.48,
    w2: 0.30,
    jetMix: 0.26,
    jetLow: 3320,
    jetShelfDb: 0.6,
    earDipDb: -3.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 7900,
    burstAmp: 0.24,
    fricAmp: dbToLin(-15.5),
    onsetRd: 1.14,
    locusWeight: 0.52,
    transSec: 0.040,
  },
  x: {
    type: 'fricative',
    label: 'x',
    phoneLabel: 'ɕ',
    fricSec: 0.096,
    locus: [302, 2820, 3500, 4240],
    bp: [3350, 8600],
    zeroHz: 2460,
    peaks: [4780, 6550],
    bw: [840, 1200],
    w1: 0.44,
    w2: 0.32,
    jetMix: 0.28,
    jetLow: 4050,
    jetShelfDb: 0.8,
    earDipDb: -3.6,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 8900,
    fricAmp: dbToLin(-17.1),
    onsetRd: 1.12,
    locusWeight: 0.68,
    transSec: 0.042,
  },
  x_v: {
    type: 'fricative',
    label: 'x',
    phoneLabel: 'ɕ',
    fricSec: 0.096,
    locus: [300, 2220, 2600, 3960],
    bp: [2840, 7700],
    zeroHz: 2050,
    peaks: [3960, 5550],
    bw: [760, 1080],
    w1: 0.46,
    w2: 0.30,
    jetMix: 0.28,
    jetLow: 3360,
    jetShelfDb: 0.8,
    earDipDb: -3.4,
    hpStages: 2,
    lpStages: 2,
    softLpHz: 8000,
    fricAmp: dbToLin(-16.7),
    onsetRd: 1.12,
    locusWeight: 0.68,
    transSec: 0.042,
  },
  w: {
    type: 'glide',
    label: 'w',
    phoneLabel: 'w',
    holdSec: 0.052,
    holdAv: 0.64,
    locus: [325, 710, 2660, 3940],
    onsetRd: 1.26,
    locusWeight: 0.60,
    transSec: 0.040,
  },
  y: {
    type: 'glide',
    label: 'y',
    phoneLabel: 'j',
    holdSec: 0.050,
    holdAv: 0.66,
    locus: [312, 2740, 3420, 4180],
    onsetRd: 1.26,
    locusWeight: 0.60,
    transSec: 0.038,
  },
  y_v: {
    type: 'glide',
    label: 'y',
    phoneLabel: 'ɥ',
    holdSec: 0.050,
    holdAv: 0.66,
    locus: [305, 2160, 2480, 3900],
    onsetRd: 1.26,
    locusWeight: 0.58,
    transSec: 0.038,
  },
  y_iong: {
    type: 'glide',
    label: 'y',
    phoneLabel: 'j',
    holdSec: 0.052,
    holdAv: 0.64,
    locus: [310, 2220, 2620, 3960],
    onsetRd: 1.26,
    locusWeight: 0.58,
    transSec: 0.040,
  },
  glottal: {
    type: 'glottal_stop',
    label: '',
    holdSec: 0.024,
    holdAv: 0.14,
    locus: null,
    onsetRd: 1.32,
    locusWeight: 0.0,
    transSec: 0.025,
  },
});

// ---------------------------------------------------------------------------
// Curated Mandarin Teaching Presets & Tiered Practice Bank
// ---------------------------------------------------------------------------

export const MANDARIN_PRESETS = Object.freeze([
  {
    group: '送气与不送气对比',
    description: '观察清塞音除阻冲直条与送气段（浊音起振时间）的声学差异',
    items: [
      { id: 'ba-pa', title: 'bā / pā（双唇清塞音）', text: '八 趴', pinyin: 'ba1 / pa1' },
      { id: 'da-ta', title: 'dā / tā（舌尖清塞音）', text: '搭 他', pinyin: 'da1 / ta1' },
      { id: 'ga-ka', title: 'gā / kā（舌根清塞音）', text: '嘎 咖', pinyin: 'ga1 / ka1' },
      { id: 'tian-qian', title: 'tián / qián（齐齿呼送气塞音与塞擦音）', text: '田 钱', pinyin: 'tian2 / qian2' },
    ],
  },
  {
    group: '三套咝音对比',
    description: '对比舌尖前、舌尖后（卷舌）与舌面擦音/塞擦音的高频能量中心',
    items: [
      { id: 'za-zha-jia', title: 'zā / zhā / jiā（三套不送气塞擦音）', text: '扎 渣 家', pinyin: 'za1 / zha1 / jia1' },
      { id: 'si-shi-xi', title: 'sī / shī / xī（三套清擦音）', text: '思 诗 西', pinyin: 'si1 / shi1 / xi1' },
      { id: 'ca-cha-qia', title: 'cā / chā / qiā（三套送气塞擦音）', text: '擦 插 掐', pinyin: 'ca1 / cha1 / qia1' },
    ],
  },
  {
    group: '四声与上声',
    description: '观察基频调型、上声连读变调及连续去声的自然下倾',
    items: [
      { id: 'ma-4tones', title: 'mā / má / mǎ / mà（四声全调型）', text: '妈 麻 马 骂', pinyin: 'ma1 / ma2 / ma3 / ma4' },
      { id: 'ni-hao', title: 'nǐ hǎo（双上声连读变调）', text: '你好', pinyin: 'ni3 hao3' },
      { id: 'shi-jie', title: 'shì jiè（双去声自然下倾）', text: '世界', pinyin: 'shi4 jie4' },
    ],
  },
  {
    group: '前后鼻韵尾',
    description: '观察元音向前后鼻韵尾过渡时 F2 走向与反共振谷的差异',
    items: [
      { id: 'ban-bang', title: 'bān / bāng（前鼻音与后鼻音）', text: '班 帮', pinyin: 'ban1 / bang1' },
      { id: 'xian-xiang', title: 'xiān / xiāng（齐齿呼前后鼻对照）', text: '先 香', pinyin: 'xian1 / xiang1' },
      { id: 'bin-bing', title: 'bīn / bīng（高元音前后鼻过渡）', text: '宾 兵', pinyin: 'bin1 / bing1' },
    ],
  },
  {
    group: '复元音与圆唇动程',
    description: '追踪三合复元音、圆唇化卷舌擦音与撮口呼第二、三共振峰动程',
    items: [
      { id: 'guai-huai', title: 'guāi / huài（三合复元音动程）', text: '乖 坏', pinyin: 'guai1 / huai4' },
      { id: 'shuang-lv', title: 'shuāng / lǜ（圆唇卷舌与撮口呼）', text: '双 绿', pinyin: 'shuang1 / lv4' },
      { id: 'dui-shui', title: 'duì / shuǐ（合口复韵母中元音过渡）', text: '对 水', pinyin: 'dui4 / shui3' },
    ],
  },
]);

export const PRACTICE_BANK = Object.freeze({
  L1: Object.freeze([
    {
      id: 'l1-ba-pa',
      level: 'L1',
      title: '入门 · 双唇清塞音送气对立 bā pā',
      text: '八趴',
      pinyin: 'ba1 pa1',
      focusHint: '重点定位清不送气塞音 p (b) 的除阻冲直条，以及送气音 pʰ (p) 除阻后较长的送气段与浊音起振点。',
      overrides: { voice: 'female', speed: 0.92 },
    },
    {
      id: 'l1-da-ta',
      level: 'L1',
      title: '入门 · 舌尖清塞音送气对立 dā tā',
      text: '搭他',
      pinyin: 'da1 ta1',
      focusHint: '对比舌尖清不送气塞音 t (d) 的短促起振与送气音 tʰ (t) 除阻后的明显无周期送气段，闭塞阶段保持留空。',
      overrides: { voice: 'male', speed: 0.92 },
    },
    {
      id: 'l1-ge-ke',
      level: 'L1',
      title: '入门 · 舌根清塞音送气对立 gē kē',
      text: '哥科',
      pinyin: 'ge1 ke1',
      focusHint: '观察舌根清不送气塞音 k (g) 与送气音 kʰ (k) 的除阻爆破频率集中区，再向后央元音 ɤ (e) 过渡。',
      overrides: { voice: 'female', speed: 0.93 },
    },
    {
      id: 'l1-bo-po',
      level: 'L1',
      title: '入门 · 圆唇双唇清塞音 bō pō',
      text: '波坡',
      pinyin: 'bo1 po1',
      focusHint: '体会双唇清塞音 p / pʰ 后接圆唇复合韵母 uo (o) 时，元音前段第二共振峰较低并逐步展开的轨迹。',
      overrides: { voice: 'male', speed: 0.93 },
    },
    {
      id: 'l1-fa-hua',
      level: 'L1',
      title: '入门 · 唇齿与舌根擦音 fā huā',
      text: '发花',
      pinyin: 'fa1 hua1',
      focusHint: '区分唇齿清擦音 f 的宽频弱擦声与舌根清擦音 x (h) 较柔和的圆唇化摩擦起音边界。',
      overrides: { voice: 'female', speed: 0.94 },
    },
    {
      id: 'l1-sha-la',
      level: 'L1',
      title: '入门 · 卷舌擦音与边音 shā lā',
      text: '沙拉',
      pinyin: 'sha1 la1',
      focusHint: '对比卷舌清擦音 ʂ (sh) 的中高频湍流噪声带与边音 l 的浊音共振杠，准确切出声韵交界。',
      overrides: { voice: 'male', speed: 0.95 },
    },
    {
      id: 'l1-si-shi',
      level: 'L1',
      title: '入门 · 平翘舌擦音与舌尖元音 sī shī',
      text: '思诗',
      pinyin: 'si1 shi1',
      focusHint: '观察舌尖前擦音 s 极高频能量重心与卷舌擦音 ʂ (sh) 略低能量重心的差异，切分后接舌尖元音 ɿ / ʅ。',
      overrides: { voice: 'female', speed: 0.94 },
    },
    {
      id: 'l1-xi-fei',
      level: 'L1',
      title: '入门 · 舌面擦音与复韵母 xī fēi',
      text: '西飞',
      pinyin: 'xi1 fei1',
      focusHint: '对比舌面清擦音 ɕ (x) 的集中高频擦声与唇齿擦音 f 的弱噪声带，感受复韵母 eɪ 由前中向高前滑移的共振峰走势。',
      overrides: { voice: 'male', speed: 0.96 },
    },
    {
      id: 'l1-ma-na',
      level: 'L1',
      title: '入门 · 双唇与舌尖鼻声母 mā ná',
      text: '妈拿',
      pinyin: 'ma1 na2',
      focusHint: '在鼻声母 m 与 n 转入开口元音 a 的瞬间，观察低频鼻音杠切入高能量口腔元音共振峰的边界。',
      overrides: { voice: 'female', speed: 0.94 },
    },
    {
      id: 'l1-ni-li',
      level: 'L1',
      title: '入门 · 鼻音与边音齐齿对比 ní lí',
      text: '泥梨',
      pinyin: 'ni2 li2',
      focusHint: '识别舌尖鼻音 n 与边音 l 接高前元音 i 时的共振峰强弱台阶：n 高频明显更暗，l 与元音过渡更平滑。',
      overrides: { voice: 'male', speed: 0.95 },
    },
    {
      id: 'l1-mu-lu',
      level: 'L1',
      title: '入门 · 鼻音与边音合口对比 mù lù',
      text: '木路',
      pinyin: 'mu4 lu4',
      focusHint: '感受双唇鼻音 m 与边音 l 接圆唇高后元音 u 时的去声下降基频，定位声母释放进入元音的起点。',
      overrides: { voice: 'female', speed: 0.95 },
    },
    {
      id: 'l1-da-hai',
      level: 'L1',
      title: '入门 · 塞音擦音与复韵母 dà hǎi',
      text: '大海',
      pinyin: 'da4 hai3',
      focusHint: '先定位舌尖清不送气塞音 t (d) 的闭塞留空与除阻起振，再观察词中舌根擦音 x (h) 与复韵母 aɪ 的滑移轨迹。',
      overrides: { voice: 'male', speed: 0.94 },
    },
    {
      id: 'l1-wu-yu',
      level: 'L1',
      title: '入门 · 圆唇半元音与高元音 wū yú',
      text: '乌鱼',
      pinyin: 'wu1 yu2',
      focusHint: '对比合口半元音 w 接高后圆唇元音 u（第二共振峰极低）与撮口半元音 ɥ (y) 接高前圆唇元音 y（第二共振峰较高）的差异。',
      overrides: { voice: 'female', speed: 0.95 },
    },
    {
      id: 'l1-da-bai-mao',
      level: 'L1',
      title: '入门 · 三音节与复韵母过渡 dà bái māo',
      text: '大白猫',
      pinyin: 'da4 bai2 mao1',
      focusHint: '三字入门短语：依次切出两个清不送气塞音 t (d)、p (b) 的闭塞与除阻，并感受复韵母 aɪ 与 ɑʊ 相反的第二共振峰走向。',
      overrides: { voice: 'male', speed: 0.98 },
    },
  ]),
  L2: Object.freeze([
    {
      id: 'l2-tian-qian',
      level: 'L2',
      title: '进阶 · 送气塞音与舌面塞擦音 tián qián',
      text: '田钱',
      pinyin: 'tian2 qian2',
      focusHint: '对比舌尖送气塞音 tʰ (t) 的纯气流送气段与舌面送气塞擦音 tɕʰ (q) 的高频擦声送气复合段，并切出词尾前鼻韵尾 n。',
      overrides: { voice: 'female', speed: 0.98 },
    },
    {
      id: 'l2-za-zha-jia',
      level: 'L2',
      title: '进阶 · 三套不送气塞擦音 zā zhā jiā',
      text: '扎渣家',
      pinyin: 'za1 zha1 jia1',
      focusHint: '连续区分舌尖前 ts (z)、卷舌 tʂ (zh) 与舌面 tɕ (j) 三套不送气塞擦音：先留空闭塞，再切出除阻至摩擦结束点。',
      overrides: { voice: 'male', speed: 0.97 },
    },
    {
      id: 'l2-ca-cha-qia',
      level: 'L2',
      title: '进阶 · 三套送气塞擦音 cā chā qiā',
      text: '擦插掐',
      pinyin: 'ca1 cha1 qia1',
      focusHint: '重点分辨 tsʰ (c)、tʂʰ (ch)、tɕʰ (q) 除阻后的强高频摩擦衔接送气段，将边界定在周期性浊音条纹建立处。',
      overrides: { voice: 'female', speed: 0.98 },
    },
    {
      id: 'l2-si-shi-xi',
      level: 'L2',
      title: '进阶 · 三套清擦音高频对立 sī shī xī',
      text: '丝师西',
      pinyin: 'si1 shi1 xi1',
      focusHint: '横向对比 s（高频尖锐）、ʂ（中高频偏厚）、ɕ（中上高频集中）三套清擦音的频谱重心，以及 ɿ / ʅ / i 元音共振峰。',
      overrides: { voice: 'male', speed: 0.99 },
    },
    {
      id: 'l2-zhi-chi',
      level: 'L2',
      title: '进阶 · 卷舌塞擦音送气对立 zhī chī',
      text: '知吃',
      pinyin: 'zhi1 chi1',
      focusHint: '同部位卷舌塞擦音对立：不送气 tʂ (zh) 摩擦短促即进入舌尖后元音 ʅ，送气 tʂʰ (ch) 除阻后有明显摩擦与送气延续。',
      overrides: { voice: 'female', speed: 0.97 },
    },
    {
      id: 'l2-ban-bang',
      level: 'L2',
      title: '进阶 · 前后鼻韵尾对比 bān bāng',
      text: '班帮',
      pinyin: 'ban1 bang1',
      focusHint: '聚焦元音转入前鼻尾 n 与后鼻尾 ŋ (-ng) 时的高频能量跌落点，体会低元音 a 向 ɑ 的音色与第二共振峰走向差异。',
      overrides: { voice: 'male', speed: 0.98 },
    },
    {
      id: 'l2-xian-xiang',
      level: 'L2',
      title: '进阶 · 齐齿呼前后鼻过渡 xiān xiāng',
      text: '先香',
      pinyin: 'xian1 xiang1',
      focusHint: '观察舌面擦音 ɕ (x) 后的韵母动程差异：xiān 中 iɛ 向高前鼻尾 n 靠拢，xiāng 中 iɑ 向低后鼻尾 ŋ 跌落。',
      overrides: { voice: 'female', speed: 0.99 },
    },
    {
      id: 'l2-zhen-zheng',
      level: 'L2',
      title: '进阶 · 央元音前后鼻韵尾 zhēn zhēng',
      text: '真征',
      pinyin: 'zhen1 zheng1',
      focusHint: '在相近的央元音 ə 环境中辨别前鼻音 n 与后鼻音 ŋ：注意词尾鼻化过渡时第二共振峰的一升一降。',
      overrides: { voice: 'male', speed: 1.00 },
    },
    {
      id: 'l2-wen-weng',
      level: 'L2',
      title: '进阶 · 合口呼前后鼻对比 wēn wēng',
      text: '温翁',
      pinyin: 'wen1 weng1',
      focusHint: '切分半元音滑音 w 起头后，对比央元音 ə 分别过渡到前鼻尾 n（F2 上扬）与后鼻尾 ŋ（F2 保持低位）的界限。',
      overrides: { voice: 'female', speed: 0.99 },
    },
    {
      id: 'l2-ri-er',
      level: 'L2',
      title: '进阶 · 卷舌浊擦音与卷舌元音 rì / ěr',
      text: '日耳',
      pinyin: 'ri4 / er3',
      focusHint: '观察卷舌浊擦音 ʐ (r) 兼有低频浊音杠与中高频摩擦的特征，以及停顿后卷舌元音 ɚ (er) 第三共振峰显著下压的轨迹。',
      overrides: { voice: 'male', speed: 0.96 },
    },
    {
      id: 'l2-re-cha',
      level: 'L2',
      title: '进阶 · 卷舌浊擦与送气塞擦 rè chá',
      text: '热茶',
      pinyin: 're4 cha2',
      focusHint: '对比词首卷舌浊擦音 ʐ (r) 全程带声带周期振动与词中送气卷舌塞擦音 tʂʰ (ch) 先闭塞除阻、无周期摩擦送气再起振的差异。',
      overrides: { voice: 'female', speed: 1.00 },
    },
    {
      id: 'l2-ni-hao',
      level: 'L2',
      title: '进阶 · 双上声变调与舌根擦音 nǐ hǎo',
      text: '你好',
      pinyin: 'ni3 hao3',
      focusHint: '观察双上声连读时首字自动转为阳平升调、词内舌根擦音 x (h) 呈现的柔和气流过渡，以及复韵母 ɑʊ 的开口收拢。',
      overrides: { voice: 'male', speed: 1.00 },
    },
    {
      id: 'l2-shi-jie',
      level: 'L2',
      title: '进阶 · 擦音塞擦与去声降阶 shì jiè',
      text: '世界',
      pinyin: 'shi4 jie4',
      focusHint: '先定位卷舌清擦音 ʂ (sh) 与舌尖后元音 ʅ，再切出舌面不送气塞擦音 tɕ (j) 前的闭塞空白，体会双去声的自然降阶。',
      overrides: { voice: 'female', speed: 1.01 },
    },
    {
      id: 'l2-piao-liang',
      level: 'L2',
      title: '进阶 · 三合复韵母与轻声 piào liang',
      text: '漂亮',
      pinyin: 'piao4 liang5',
      focusHint: '完整切分送气双唇塞音 pʰ (p)、三合复元音 iɑʊ (iao) 弧形轨迹、边音 l 及能量短弱的轻声后鼻音节。',
      overrides: { voice: 'male', speed: 1.02 },
    },
  ]),
  L3: Object.freeze([
    {
      id: 'l3-ni-hao-shi-jie',
      level: 'L3',
      title: '综合 · 四字问候语流 nǐ hǎo shì jiè',
      text: '你好世界',
      pinyin: 'ni3 hao3 shi4 jie4',
      focusHint: '综合切分鼻音 n、舌根擦音 x (h)、卷舌擦音 ʂ (sh) 与舌面塞擦音 tɕ (j)，体会双上声变调与去声降阶衔接。',
      overrides: { voice: 'female', speed: 1.03, noiseFloorDb: -50 },
    },
    {
      id: 'l3-tian-qi-zhen-hao',
      level: 'L3',
      title: '综合 · 日常短句语流 tiān qì zhēn hǎo',
      text: '天气真好',
      pinyin: 'tian1 qi4 zhen1 hao3',
      focusHint: '在自然语流速度下连续分辨送气塞音 tʰ、送气舌面塞擦音 tɕʰ、不送气卷舌塞擦音 tʂ 与前鼻韵尾 n 的边界。',
      overrides: { voice: 'male', speed: 1.06, noiseFloorDb: -49 },
    },
    {
      id: 'l3-shuang-shou-geng-tian',
      level: 'L3',
      title: '综合 · 圆唇擦音与前后鼻衔接 shuāng shǒu gēng tián',
      text: '双手耕田',
      pinyin: 'shuang1 shou3 geng1 tian2',
      focusHint: '对比圆唇化卷舌擦音 ʂ (sh) 在 shuāng 与 shǒu 中的能量分布，以及舌根后鼻音 ŋ (-ng) 与舌尖前鼻音 n (-n) 的过渡。',
      overrides: { voice: 'female', speed: 1.04, noiseFloorDb: -50 },
    },
    {
      id: 'l3-zhi-shi-gai-bian',
      level: 'L3',
      title: '综合 · 六字自然语流 zhī shi gǎi biàn shì jiè',
      text: '知识改变世界',
      pinyin: 'zhi1 shi5 gai3 bian4 shi4 jie4',
      focusHint: '包含轻声短化音节 shi、两个不送气清塞音闭塞段 k / p 与多组卷舌/舌面咝音，考验连贯语流下的精确切分。',
      overrides: { voice: 'male', speed: 1.08, noiseFloorDb: -49 },
    },
    {
      id: 'l3-pu-tong-hua-ce-shi',
      level: 'L3',
      title: '综合 · 普通话水平测试语料',
      text: '普通话水平测试',
      pinyin: 'pu3 tong1 hua4 shui3 ping2 ce4 shi4',
      focusHint: '七音节标准测试语料：覆盖双唇与舌尖送气塞音 pʰ / tʰ、舌根擦音 x (h)、舌尖前送气塞擦音 tsʰ (c) 及多处后鼻韵尾 ŋ。',
      overrides: { voice: 'female', speed: 1.07 },
    },
    {
      id: 'l3-sheng-mu-yun-mu-qie-fen',
      level: 'L3',
      title: '综合 · 声母韵母切分语料',
      text: '声母韵母切分',
      pinyin: 'sheng1 mu3 yun4 mu3 qie1 fen1',
      focusHint: '包含卷舌擦音 ʂ、双唇鼻音 m、撮口半元音 ɥ、送气舌面塞擦音 tɕʰ (q) 与唇齿擦音 f，注意辨别前鼻音 n 与后鼻音 ŋ。',
      overrides: { voice: 'male', speed: 1.04 },
    },
    {
      id: 'l3-qian-hou-bi-yun-wei',
      level: 'L3',
      title: '综合 · 前后鼻韵尾对照语料',
      text: '前后鼻韵尾对照',
      pinyin: 'qian2 hou4 bi2 yun4 wei3 dui4 zhao4',
      focusHint: '依次切分送气舌面塞擦音 tɕʰ、舌根擦音 x、清不送气塞音 p / t、半元音 ɥ / w 与卷舌塞擦音 tʂ，聚焦三合/二合复韵母与前鼻尾 n。',
      overrides: { voice: 'female', speed: 1.05 },
    },
    {
      id: 'l3-ping-qiao-she-xun-lian',
      level: 'L3',
      title: '综合 · 平翘舌与送气综合训练',
      text: '平翘舌综合训练',
      pinyin: 'ping2 qiao4 she2 zong1 he2 xun4 lian4',
      focusHint: '同一语流中交替出现送气音 pʰ / tɕʰ、卷舌擦音 ʂ (sh)、舌尖前塞擦音 ts (z)、舌面擦音 ɕ (x) 与边音 l，注意前后鼻韵尾收束。',
      overrides: { voice: 'male', speed: 1.06 },
    },
    {
      id: 'l3-si-sheng-diao-zhi',
      level: 'L3',
      title: '综合 · 声调调值分析语料',
      text: '四声调值分析',
      pinyin: 'si4 sheng1 diao4 zhi2 fen1 xi1',
      focusHint: '依次呈现去声、阴平与阳平连读调型，练习舌尖前擦音 s、卷舌擦音 ʂ、卷舌塞擦音 tʂ 与舌面擦音 ɕ 的连续切分。',
      overrides: { voice: 'female', speed: 1.05 },
    },
    {
      id: 'l3-shan-qing-shui-xiu',
      level: 'L3',
      title: '综合 · 七字写景短句山青水秀风光好',
      text: '山青水秀风光好',
      pinyin: 'shan1 qing1 shui3 xiu4 feng1 guang1 hao3',
      focusHint: '较快自然语速下的七字连读：重点捕捉送气塞擦音 tɕʰ (q) 的摩擦与送气、复韵母 ueɪ / ioʊ 动程以及舌根清塞音 k (g) 闭塞。',
      overrides: { voice: 'male', speed: 1.11 },
    },
    {
      id: 'l3-chun-mian-bu-jue-xiao',
      level: 'L3',
      title: '综合 · 五言诗句春眠不觉晓',
      text: '春眠不觉晓',
      pinyin: 'chun1 mian2 bu4 jue2 xiao3',
      focusHint: '五言诗节奏朗读：感受送气卷舌塞擦音 tʂʰ (ch) 圆唇摩擦、鼻音 m 能量台阶、清塞音 p 除阻及撮口音节 tɕyɛ 与三合元音 iɑʊ。',
      overrides: { voice: 'female', speed: 0.99 },
    },
    {
      id: 'l3-chuang-qian-ming-yue-guang',
      level: 'L3',
      title: '综合 · 五言诗句窗前明月光',
      text: '窗前明月光',
      pinyin: 'chuang1 qian2 ming2 yue4 guang1',
      focusHint: '五言诗连读韵律：连续切分圆唇卷舌送气塞擦音 tʂʰ (ch)、舌面送气塞擦音 tɕʰ (q)、鼻音 m、撮口半元音 ɥ (yu) 与舌根清塞音 k (g)。',
      overrides: { voice: 'male', speed: 0.98 },
    },
    {
      id: 'l3-hai-shang-sheng-ming-yue',
      level: 'L3',
      title: '综合 · 五言诗句海上生明月',
      text: '海上生明月',
      pinyin: 'hai3 shang4 sheng1 ming2 yue4',
      focusHint: '对比半上声后的两次卷舌清擦音 ʂ (sh)、连续三个后鼻韵尾 ŋ (-ng) 的高频跌落点，以及句末撮口韵母 yɛ。',
      overrides: { voice: 'female', speed: 1.01 },
    },
    {
      id: 'l3-ke-xue-tan-suo',
      level: 'L3',
      title: '综合 · 七字现代短语科学探索无止境',
      text: '科学探索无止境',
      pinyin: 'ke1 xue2 tan4 suo3 wu2 zhi3 jing4',
      focusHint: '高语速七字综合挑战：接连出现舌根与舌尖送气塞音 kʰ / tʰ、清擦音 ɕ / s、半元音 w 与卷舌/舌面不送气塞擦音 tʂ / tɕ。',
      overrides: { voice: 'male', speed: 1.13, noiseFloorDb: -50 },
    },
  ]),
});

// ---------------------------------------------------------------------------
// Pinyin Diacritic & Tone-Number Parser
// ---------------------------------------------------------------------------

const DIACRITIC_MAP = Object.assign(Object.create(null), {
  'ā': ['a', 1], 'á': ['a', 2], 'ǎ': ['a', 3], 'à': ['a', 4],
  'ō': ['o', 1], 'ó': ['o', 2], 'ǒ': ['o', 3], 'ò': ['o', 4],
  'ē': ['e', 1], 'é': ['e', 2], 'ě': ['e', 3], 'è': ['e', 4],
  'ī': ['i', 1], 'í': ['i', 2], 'ǐ': ['i', 3], 'ì': ['i', 4],
  'ū': ['u', 1], 'ú': ['u', 2], 'ǔ': ['u', 3], 'ù': ['u', 4],
  'ǖ': ['v', 1], 'ǘ': ['v', 2], 'ǚ': ['v', 3], 'ǜ': ['v', 4],
  'ü': ['v', 0], 'ń': ['n', 2], 'ň': ['n', 3], 'ǹ': ['n', 4], 'ḿ': ['m', 2],
});

const TONE_MARKS = Object.assign(Object.create(null), {
  a: ['a', 'ā', 'á', 'ǎ', 'à', 'a'],
  o: ['o', 'ō', 'ó', 'ǒ', 'ò', 'o'],
  e: ['e', 'ē', 'é', 'ě', 'è', 'e'],
  i: ['i', 'ī', 'í', 'ǐ', 'ì', 'i'],
  u: ['u', 'ū', 'ú', 'ǔ', 'ù', 'u'],
  v: ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ', 'ü'],
  n: ['n', 'n', 'ń', 'ň', 'ǹ', 'n'],
  m: ['m', 'm', 'ḿ', 'm', 'm', 'm'],
});

const INITIALS_ORDERED = [
  'zh', 'ch', 'sh',
  'b', 'p', 'm', 'f',
  'd', 't', 'n', 'l',
  'g', 'k', 'h',
  'j', 'q', 'x',
  'r', 'z', 'c', 's',
  'y', 'w',
];

function formatMarkedPinyin(base, tone) {
  const t = clamp(tone | 0, 1, 5);
  const orthoBase = /^[jqxy]v/.test(base) ? base[0] + 'u' + base.slice(2) : base;
  const display = orthoBase.replace(/v/g, 'ü');
  if (t === 5) return display;

  const vowels = 'aoeiuv';
  let idx = -1;
  for (const v of ['a', 'o', 'e']) {
    const pos = orthoBase.indexOf(v);
    if (pos >= 0) {
      idx = pos;
      break;
    }
  }
  if (idx < 0) {
    for (let i = orthoBase.length - 1; i >= 0; i--) {
      if (vowels.includes(orthoBase[i])) {
        idx = i;
        break;
      }
    }
  }
  if (idx < 0) {
    for (const ch of ['n', 'm']) {
      const pos = orthoBase.indexOf(ch);
      if (pos >= 0) {
        idx = pos;
        break;
      }
    }
  }
  if (idx < 0) return display;
  const ch = orthoBase[idx];
  const marked = TONE_MARKS[ch] ? TONE_MARKS[ch][t] : ch;
  return (orthoBase.slice(0, idx) + marked + orthoBase.slice(idx + 1)).replace(/v/g, 'ü');
}

function normalizeSyllableToken(rawToken) {
  let hanzi = '';
  let body = rawToken.trim();

  const annotMatch = body.match(/^([^\x00-\x7F]+)[\(\[]([a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5]+)[\)\]]$/);
  if (annotMatch) {
    hanzi = annotMatch[1];
    body = annotMatch[2];
  }

  let tone = 0;
  let ascii = '';
  const normalizedBody = body.normalize('NFC').toLowerCase().replace(/u:/g, 'v');
  for (const ch of normalizedBody) {
    if (DIACRITIC_MAP[ch]) {
      const [baseCh, t] = DIACRITIC_MAP[ch];
      ascii += baseCh;
      if (t > 0) tone = t;
    } else if (ch >= 'a' && ch <= 'z') {
      ascii += ch;
    } else if (ch >= '1' && ch <= '5') {
      tone = Number(ch);
    }
  }

  if (!ascii) return null;
  if (tone === 0) tone = 5;

  let initial = '';
  let final = ascii;
  for (const ini of INITIALS_ORDERED) {
    if (ascii.startsWith(ini) && ascii.length > ini.length) {
      initial = ini;
      final = ascii.slice(ini.length);
      break;
    }
  }

  if (initial === 'y') {
    if (final.startsWith('u')) {
      final = 'v' + final.slice(1);
    } else if (final === 'i' || final === 'in' || final === 'ing') {
      // yi -> i, yin -> in, ying -> ing
    } else if (!final.startsWith('i')) {
      final = 'i' + final;
    }
  } else if (initial === 'w') {
    if (final === 'u') {
      // wu -> u
    } else if (!final.startsWith('u')) {
      final = 'u' + final;
    }
  } else if (initial === 'j' || initial === 'q' || initial === 'x') {
    if (final.startsWith('u')) {
      final = 'v' + final.slice(1);
    }
  }

  const marked = formatMarkedPinyin(ascii, tone);
  return {
    kind: 'syllable',
    raw: rawToken,
    hanzi,
    pinyin: ascii + tone,
    marked,
    initial,
    final,
    tone,
    surfaceTone: tone,
  };
}

const HANZI_CHAR_RE = /\p{Script=Han}/u;

const ZH_DIGIT_TABLE = Object.freeze([
  ['零', 'ling2'],
  ['一', 'yi1'],
  ['二', 'er4'],
  ['三', 'san1'],
  ['四', 'si4'],
  ['五', 'wu3'],
  ['六', 'liu4'],
  ['七', 'qi1'],
  ['八', 'ba1'],
  ['九', 'jiu3'],
]);

function makeMandarinNumSyllable(char, pinyinNum) {
  const m = pinyinNum.match(/^([a-z]+)([1-5])$/);
  const marked = m ? formatMarkedPinyin(m[1], Number(m[2])) : pinyinNum;
  return { char, pinyinNum, pinyinMarked: marked };
}

function intUnder10000ToMandarin(n, forceLeadingOneForTen = false) {
  const out = [];
  const qian = Math.floor(n / 1000);
  const bai = Math.floor((n % 1000) / 100);
  const shi = Math.floor((n % 100) / 10);
  const ge = n % 10;
  let needZero = false;

  if (qian > 0) {
    out.push(makeMandarinNumSyllable(ZH_DIGIT_TABLE[qian][0], ZH_DIGIT_TABLE[qian][1]));
    out.push(makeMandarinNumSyllable('千', 'qian1'));
  }
  if (bai > 0) {
    out.push(makeMandarinNumSyllable(ZH_DIGIT_TABLE[bai][0], ZH_DIGIT_TABLE[bai][1]));
    out.push(makeMandarinNumSyllable('百', 'bai3'));
  } else if (qian > 0 && (shi > 0 || ge > 0)) {
    needZero = true;
  }
  if (shi > 0) {
    if (needZero) {
      out.push(makeMandarinNumSyllable('零', 'ling2'));
      needZero = false;
    }
    if (shi > 1 || qian > 0 || bai > 0 || forceLeadingOneForTen) {
      out.push(makeMandarinNumSyllable(ZH_DIGIT_TABLE[shi][0], ZH_DIGIT_TABLE[shi][1]));
    }
    out.push(makeMandarinNumSyllable('十', 'shi2'));
  } else if ((qian > 0 || bai > 0) && ge > 0) {
    needZero = true;
  }
  if (ge > 0) {
    if (needZero) {
      out.push(makeMandarinNumSyllable('零', 'ling2'));
    }
    out.push(makeMandarinNumSyllable(ZH_DIGIT_TABLE[ge][0], ZH_DIGIT_TABLE[ge][1]));
  }
  return out;
}

export function convertArabicNumberToMandarin(numStr, options = {}) {
  const raw = String(numStr ?? '').trim();
  if (!raw) return [];
  const isYear = Boolean(options.isYear);

  if (isYear && /^\d{4}$/.test(raw)) {
    return Array.from(raw).map((d) => {
      const [ch, py] = ZH_DIGIT_TABLE[Number(d)];
      return makeMandarinNumSyllable(ch, py);
    });
  }

  const out = [];
  let body = raw;
  if (body.startsWith('-')) {
    out.push(makeMandarinNumSyllable('负', 'fu4'));
    body = body.slice(1);
  }
  const dotIdx = body.indexOf('.');
  const intPart = dotIdx >= 0 ? body.slice(0, dotIdx) : body;
  const fracPart = dotIdx >= 0 ? body.slice(dotIdx + 1) : '';

  if (/^\d+$/.test(intPart)) {
    if (intPart.length > 8 || (intPart.length > 1 && intPart.startsWith('0'))) {
      for (const d of intPart) {
        const [ch, py] = ZH_DIGIT_TABLE[Number(d)];
        out.push(makeMandarinNumSyllable(ch, py));
      }
    } else {
      const val = Number(intPart);
      if (val === 0) {
        out.push(makeMandarinNumSyllable('零', 'ling2'));
      } else if (val < 10000) {
        out.push(...intUnder10000ToMandarin(val, false));
      } else {
        const wan = Math.floor(val / 10000);
        const rem = val % 10000;
        out.push(...intUnder10000ToMandarin(wan, false));
        out.push(makeMandarinNumSyllable('万', 'wan4'));
        if (rem > 0) {
          if (rem < 1000) out.push(makeMandarinNumSyllable('零', 'ling2'));
          out.push(...intUnder10000ToMandarin(rem, true));
        }
      }
    }
  }

  if (fracPart && /^\d+$/.test(fracPart)) {
    out.push(makeMandarinNumSyllable('点', 'dian3'));
    for (const d of fracPart) {
      const [ch, py] = ZH_DIGIT_TABLE[Number(d)];
      out.push(makeMandarinNumSyllable(ch, py));
    }
  }
  return out;
}

export const MANDARIN_NEUTRAL_TONE_WORDS = Object.freeze(
  Object.assign(Object.create(null), {
    东西: ['dong1', 'xi5'],
    知道: ['zhi1', 'dao5'],
    先生: ['xian1', 'sheng5'],
    朋友: ['peng2', 'you5'],
    地方: ['di4', 'fang5'],
    玻璃: ['bo1', 'li5'],
    葡萄: ['pu2', 'tao5'],
    时候: ['shi2', 'hou5'],
    什么: ['shen2', 'me5'],
    怎么: ['zen3', 'me5'],
    喜欢: ['xi3', 'huan5'],
    明白: ['ming2', 'bai5'],
  })
);

let externalHanziResolver = null;

export function registerHanziResolver(resolverFn) {
  externalHanziResolver = typeof resolverFn === 'function' ? resolverFn : null;
}

const FALLBACK_HANZI_PHRASES = Object.freeze(
  Object.assign(Object.create(null), {
    ...MANDARIN_NEUTRAL_TONE_WORDS,
    银行行长: ['yin2', 'hang2', 'hang2', 'zhang3'],
    音乐快乐: ['yin1', 'yue4', 'kuai4', 'le4'],
    重要重来: ['zhong4', 'yao4', 'chong2', 'lai2'],
    长大长短: ['zhang3', 'da4', 'chang2', 'duan3'],
    纸老虎: ['zhi3', 'lao3', 'hu3'],
    我很好: ['wo3', 'hen3', 'hao3'],
    买水果: ['mai3', 'shui3', 'guo3'],
    展览馆: ['zhan3', 'lan3', 'guan3'],
    看不见: ['kan4', 'bu5', 'jian4'],
    听不见: ['ting1', 'bu5', 'jian4'],
    对不起: ['dui4', 'bu5', 'qi3'],
    来不及: ['lai2', 'bu5', 'ji2'],
    差不多: ['cha4', 'bu5', 'duo1'],
    了不起: ['liao3', 'bu5', 'qi3'],
    你好: ['ni3', 'hao3'],
    世界: ['shi4', 'jie4'],
    一个: ['yi1', 'ge4'],
    一起: ['yi1', 'qi3'],
    一天: ['yi1', 'tian1'],
    不对: ['bu4', 'dui4'],
    不要: ['bu4', 'yao4'],
    不是: ['bu4', 'shi4'],
    不错: ['bu4', 'cuo4'],
    银行: ['yin2', 'hang2'],
    行长: ['hang2', 'zhang3'],
    音乐: ['yin1', 'yue4'],
    快乐: ['kuai4', 'le4'],
    重要: ['zhong4', 'yao4'],
    重来: ['chong2', 'lai2'],
    长大: ['zhang3', 'da4'],
    长短: ['chang2', 'duan3'],
    厉害: ['li4', 'hai4'],
    妈妈: ['ma1', 'ma5'],
    爸爸: ['ba4', 'ba5'],
    中国: ['zhong1', 'guo2'],
    普通话: ['pu3', 'tong1', 'hua4'],
    北京: ['bei3', 'jing1'],
    上海: ['shang4', 'hai3'],
  })
);

const FALLBACK_HANZI_PHRASE_KEYS = Object.freeze(
  Object.keys(FALLBACK_HANZI_PHRASES).sort((a, b) => b.length - a.length)
);

const FALLBACK_HANZI_CHARS = Object.freeze(
  Object.assign(Object.create(null), {
    你: 'ni3', 好: 'hao3', 世: 'shi4', 界: 'jie4', 我: 'wo3', 很: 'hen3',
    纸: 'zhi3', 老: 'lao3', 虎: 'hu3', 买: 'mai3', 水: 'shui3', 果: 'guo3',
    展: 'zhan3', 览: 'lan3', 馆: 'guan3', 看: 'kan4', 不: 'bu4', 见: 'jian4',
    听: 'ting1', 对: 'dui4', 起: 'qi3', 一: 'yi1', 个: 'ge4', 天: 'tian1',
    年: 'nian2', 月: 'yue4', 日: 'ri4', 块: 'kuai4', 东: 'dong1', 西: 'xi1',
    知: 'zhi1', 道: 'dao4', 先: 'xian1', 生: 'sheng1', 朋: 'peng2', 友: 'you3',
    地: 'di4', 方: 'fang1', 玻: 'bo1', 璃: 'li2', 葡: 'pu2', 萄: 'tao2',
    时: 'shi2', 候: 'hou4', 什: 'shen2', 么: 'me5', 怎: 'zen3', 喜: 'xi3',
    欢: 'huan1', 明: 'ming2', 白: 'bai2', 厉: 'li4', 害: 'hai4', 他: 'ta1',
    她: 'ta1', 它: 'ta1', 去: 'qu4', 了: 'le5', 的: 'de5', 得: 'de5',
    说: 'shuo1', 是: 'shi4', 错: 'cuo4', 要: 'yao4', 银: 'yin2', 行: 'xing2',
    长: 'chang2', 音: 'yin1', 乐: 'le4', 快: 'kuai4', 重: 'zhong4', 大: 'da4',
    短: 'duan3', 春: 'chun1', 眠: 'mian2', 觉: 'jue2', 晓: 'xiao3', 处: 'chu4',
    闻: 'wen2', 啼: 'ti2', 鸟: 'niao3', 妈: 'ma1', 爸: 'ba4', 人: 'ren2',
    中: 'zhong1', 国: 'guo2', 学: 'xue2', 校: 'xiao4', 语: 'yu3', 合: 'he2',
    成: 'cheng2', 实: 'shi2', 验: 'yan4', 室: 'shi4', 零: 'ling2', 二: 'er4',
    三: 'san1', 四: 'si4', 五: 'wu3', 六: 'liu4', 七: 'qi1', 八: 'ba1',
    九: 'jiu3', 十: 'shi2', 百: 'bai3', 千: 'qian1', 万: 'wan4', 点: 'dian3',
    负: 'fu4', 吗: 'ma5', 呢: 'ne5', 吧: 'ba5', 啊: 'a5', 来: 'lai2',
    及: 'ji2', 差: 'cha4', 多: 'duo1', 少: 'shao3', 小: 'xiao3', 雨: 'yu3',
    伞: 'san3', 打: 'da3', 有: 'you3', 理: 'li3', 想: 'xiang3', 领: 'ling3',
    导: 'dao3', 绿: 'lv4', 茶: 'cha2', 女: 'nv3', 儿: 'er2', 花: 'hua1',
    玩: 'wan2', 趴: 'pa1', 试: 'shi4', 第: 'di4', 在: 'zai4', 和: 'he2',
    们: 'men5', 这: 'zhe4', 那: 'na4', 里: 'li3', 外: 'wai4', 上: 'shang4',
    下: 'xia4', 前: 'qian2', 后: 'hou4', 左: 'zuo3', 右: 'you4', 吃: 'chi1',
    喝: 'he1', 走: 'zou3', 跑: 'pao3', 写: 'xie3', 读: 'du2', 书: 'shu1',
    字: 'zi4', 词: 'ci2', 句: 'ju4', 话: 'hua4', 声: 'sheng1', 调: 'diao4',
    爱: 'ai4', 家: 'jia1', 门: 'men2', 山: 'shan1', 风: 'feng1', 云: 'yun2',
    电: 'dian4', 车: 'che1', 路: 'lu4', 桥: 'qiao2', 河: 'he2', 海: 'hai3',
    光: 'guang1', 心: 'xin1', 手: 'shou3', 口: 'kou3', 目: 'mu4', 耳: 'er3',
  })
);

function fallbackResolveHanziToTokens(rawStr) {
  const s = String(rawStr || '');
  const tokens = [];
  let i = 0;

  const pushPause = (ch) => {
    if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
      const isMajor = /[。\.?!？！\n;；]/.test(ch);
      const isComma = /[,，、]/.test(ch);
      tokens.push({ kind: 'pause', durationSec: isMajor ? 0.33 : isComma ? 0.23 : 0.13 });
    }
  };

  while (i < s.length) {
    const ch = s[i];
    if (/^[\s]+$/.test(ch)) {
      i++;
      continue;
    }
    if (/^[\/,，、;；|。\.?!？！\n]+$/.test(ch)) {
      pushPause(ch);
      i++;
      continue;
    }

    // Match Arabic numbers (year before 年 or cardinal)
    const numMatch = s.slice(i).match(/^\d+(?:\.\d+)?/);
    if (numMatch) {
      const numText = numMatch[0];
      const nextCh = s[i + numText.length] || '';
      const isYear = /^\d{4}$/.test(numText) && nextCh === '年';
      const numSyls = convertArabicNumberToMandarin(numText, { isYear });
      for (const ns of numSyls) {
        const parsed = normalizeSyllableToken(ns.pinyinNum);
        if (parsed) {
          parsed.hanzi = ns.char;
          tokens.push(parsed);
        }
      }
      i += numText.length;
      continue;
    }

    // Match Hanzi phrases longest-first, then single Hanzi
    if (HANZI_CHAR_RE.test(ch)) {
      let matchedPhrase = null;
      for (const pk of FALLBACK_HANZI_PHRASE_KEYS) {
        if (s.startsWith(pk, i)) {
          matchedPhrase = pk;
          break;
        }
      }
      if (matchedPhrase) {
        const pyArr = FALLBACK_HANZI_PHRASES[matchedPhrase];
        const pChars = Array.from(matchedPhrase);
        for (let k = 0; k < pChars.length; k++) {
          const parsed = normalizeSyllableToken(pyArr[k]);
          if (parsed) {
            parsed.hanzi = pChars[k];
            tokens.push(parsed);
          }
        }
        i += matchedPhrase.length;
        continue;
      }
      if (Object.hasOwn(FALLBACK_HANZI_CHARS, ch)) {
        const parsed = normalizeSyllableToken(FALLBACK_HANZI_CHARS[ch]);
        if (parsed) {
          parsed.hanzi = ch;
          tokens.push(parsed);
        }
      }
      i++;
      continue;
    }

    // Non-Hanzi Latin span: only accept explicit tone-marked/numbered Pinyin (skip AI, LA, he, go)
    const latMatch = s.slice(i).match(/^[a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5-]+/);
    if (latMatch) {
      const span = latMatch[0];
      i += span.length;
      const subParts = span.split('-').filter(Boolean);
      for (const sp of subParts) {
        if (/^[A-Z]+$/.test(sp)) continue;
        const hasExplicitTone = /[1-5]$/.test(sp) || /[āáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ]/i.test(sp);
        if (!hasExplicitTone) continue;
        const parsed = normalizeSyllableToken(sp);
        if (parsed) {
          tokens.push(parsed);
        }
      }
      continue;
    }

    i++;
  }

  while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
    tokens.pop();
  }
  return tokens;
}

function buildTokensFromResolvedItems(items) {
  const tokens = [];
  for (const it of items) {
    if (!it) continue;
    if (it.kind === 'pause') {
      if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
        const ch = String(it.char || '/');
        const isMajor = /[。\.?!？！\n;；]/.test(ch);
        const isComma = /[,，、]/.test(ch);
        tokens.push({ kind: 'pause', durationSec: isMajor ? 0.33 : isComma ? 0.23 : 0.13 });
      }
      continue;
    }
    const pyParts = String(it.pinyinNum || '').trim().split(/\s+/).filter(Boolean);
    for (let k = 0; k < pyParts.length; k++) {
      const parsed = normalizeSyllableToken(pyParts[k]);
      if (parsed) {
        if ((it.kind === 'hanzi' || it.kind === 'number') && k === 0 && it.char) {
          parsed.hanzi = it.char;
        }
        tokens.push(parsed);
      }
    }
  }
  while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
    tokens.pop();
  }
  return tokens;
}

export function parsePinyinSequence(input) {
  let rawStr = '';
  let hanziChars = [];

  if (typeof input === 'string') {
    rawStr = input;
  } else if (input && typeof input === 'object') {
    if (Array.isArray(input.items) && input.items.length > 0) {
      return buildTokensFromResolvedItems(input.items);
    }
    rawStr = String(input.pinyin || input.input || input.text || '');
    if (typeof input.text === 'string') {
      hanziChars = Array.from(input.text.replace(/\s+/g, '')).filter((c) => HANZI_CHAR_RE.test(c));
    }
  }

  // If rawStr itself contains Hanzi (e.g. direct compileMandarinUtterance("你好世界") or "2026年"),
  // resolve per-character with exact hanzi binding rather than stripping Hanzi!
  if (HANZI_CHAR_RE.test(rawStr) && !/[^\x00-\x7F]+[\(\[]/.test(rawStr)) {
    if (externalHanziResolver) {
      const resolved = externalHanziResolver(rawStr);
      if (resolved && Array.isArray(resolved.items) && resolved.items.length > 0) {
        return buildTokensFromResolvedItems(resolved.items);
      }
    }
    return fallbackResolveHanziToTokens(rawStr);
  }

  const tokens = [];
  const parts = rawStr
    .trim()
    .split(/([\/,，、;；|。\.?!？！\n]+|\s+)/)
    .filter((p) => p.length > 0);

  for (const part of parts) {
    if (/^[\/,，、;；|。\.?!？！\n]+$/.test(part)) {
      if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
        const isMajor = /[。\.?!？！\n;；]/.test(part);
        const isComma = /[,，、]/.test(part);
        tokens.push({ kind: 'pause', durationSec: isMajor ? 0.33 : (isComma ? 0.23 : 0.13) });
      }
      continue;
    }
    if (/^\s+$/.test(part)) continue;

    // Standalone Arabic numbers in pure numeric/pinyin input (not tone-numbered pinyin)
    if (/^\d+(?:\.\d+)?$/.test(part)) {
      const numSyls = convertArabicNumberToMandarin(part, { isYear: false });
      for (const ns of numSyls) {
        const parsed = normalizeSyllableToken(ns.pinyinNum);
        if (parsed) {
          parsed.hanzi = ns.char;
          tokens.push(parsed);
        }
      }
      continue;
    }

    const subParts = part.split('-').filter(Boolean);
    for (const sp of subParts) {
      const parsed = normalizeSyllableToken(sp);
      if (parsed) {
        tokens.push(parsed);
      }
    }
  }

  while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
    tokens.pop();
  }

  // Only bind hanziChars from input.text when syllable count matches 1-to-1 (prevents misaligned subtitles!)
  if (hanziChars.length > 0) {
    const sylTokens = tokens.filter((t) => t.kind === 'syllable');
    if (sylTokens.length === hanziChars.length) {
      for (let k = 0; k < sylTokens.length; k++) {
        if (!sylTokens[k].hanzi) {
          sylTokens[k].hanzi = hanziChars[k];
        }
      }
    }
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Final Decomposition into Ordered Vowel / Coda Trajectory Segments
// ---------------------------------------------------------------------------

function decomposeFinal(initial, final, surfaceTone = 1) {
  const isLabial = initial === 'b' || initial === 'p' || initial === 'm' || initial === 'f' || initial === 'w';
  const isRetroflex = initial === 'zh' || initial === 'ch' || initial === 'sh' || initial === 'r';
  const isAlveolarSib = initial === 'z' || initial === 'c' || initial === 's';
  const isDipTone34 = surfaceTone === 3 || surfaceTone === 30 || surfaceTone === 4;
  const medSec = !initial ? 0.068 : (initial === 'y' || initial === 'w' ? 0.022 : 0.050);

  if (final === 'i' && isRetroflex) return { segments: [{ v: 'zhi_ir', w: 1.0 }], coda: null };
  if (final === 'i' && isAlveolarSib) return { segments: [{ v: 'zi_i', w: 1.0 }], coda: null };
  if (final === 'er') return { segments: [{ v: 'er_onset', w: 0.34 }, { v: 'er_r', w: 0.66 }], coda: null };

  if (final === 'o') {
    if (isLabial) {
      return { segments: [{ v: 'u', w: 0.24, fixedSec: 0.050 }, { v: 'uo_o', w: 0.76 }], coda: null };
    }
    return { segments: [{ v: 'u_off', w: 0.22, fixedSec: 0.042 }, { v: 'o_round', w: 0.78 }], coda: null };
  }

  // Standard Mandarin open-syllable 'e' is dynamic back unrounded [ɯ̽ -> ɤ], not flat schwa!
  if (final === 'e') {
    return { segments: [{ v: 'e_onset', w: 0.36 }, { v: 'e_mid', w: 0.64 }], coda: null };
  }

  const map = Object.assign(Object.create(null), {
    a:     { segments: [{ v: 'a_mid', w: 1.0 }], coda: null },
    i:     { segments: [{ v: 'i', w: 1.0 }], coda: null },
    u:     { segments: [{ v: 'u', w: 1.0 }], coda: null },
    v:     { segments: [{ v: 'v', w: 1.0 }], coda: null },

    ai:    { segments: [{ v: 'a_front', w: 0.56 }, { v: 'i_off', w: 0.44 }], coda: null },
    ei:    { segments: [{ v: 'ei_e', w: 0.54 }, { v: 'i', w: 0.46 }], coda: null },
    ao:    { segments: [{ v: 'a_back', w: 0.56 }, { v: 'u_off', w: 0.44 }], coda: null },
    ou:    { segments: [{ v: 'ou_o', w: 0.52 }, { v: 'ou_u', w: 0.48 }], coda: null },

    an:    { segments: [{ v: 'a_front', w: 1.0 }], coda: 'n' },
    en:    { segments: [{ v: 'en_e', w: 1.0 }], coda: 'n' },
    ang:   { segments: [{ v: 'a_back', w: 1.0 }], coda: 'ng' },
    eng:   { segments: [{ v: isLabial ? 'eng_lab' : 'eng_e', w: 1.0 }], coda: 'ng' },
    ong:   { segments: [{ v: 'ong_u', w: 1.0 }], coda: 'ng' },

    ia:    { segments: [{ v: 'i', w: 0.26, fixedSec: medSec }, { v: 'a_mid', w: 0.74 }], coda: null },
    ie:    { segments: [{ v: 'i', w: 0.26, fixedSec: medSec }, { v: 'ie_e', w: 0.74 }], coda: null },
    io:    { segments: [{ v: 'i', w: 0.22, fixedSec: medSec }, { v: 'o_round', w: 0.78 }], coda: null },
    iao:   { segments: [{ v: 'i', w: 0.22, fixedSec: medSec * 0.92 }, { v: 'a_back', w: 0.46 }, { v: 'u_off', w: 0.32 }], coda: null },
    iu:    isDipTone34
             ? { segments: [{ v: 'i', w: 0.25, fixedSec: medSec * 0.92 }, { v: 'ou_o', w: 0.34 }, { v: 'ou_u', w: 0.41 }], coda: null }
             : { segments: [{ v: 'i', w: 0.30, fixedSec: medSec }, { v: 'iu_o', w: 0.26 }, { v: 'ou_u', w: 0.44 }], coda: null },
    iou:   { segments: [{ v: 'i', w: 0.25, fixedSec: medSec * 0.92 }, { v: 'ou_o', w: 0.34 }, { v: 'ou_u', w: 0.41 }], coda: null },
    ian:   { segments: [{ v: 'i', w: 0.25, fixedSec: medSec }, { v: 'ian_e', w: 0.75 }], coda: 'n' },
    in:    { segments: [{ v: 'i', w: 1.0 }], coda: 'n' },
    iang:  { segments: [{ v: 'i', w: 0.25, fixedSec: medSec }, { v: 'a_back', w: 0.75 }], coda: 'ng' },
    ing:   { segments: [{ v: 'i', w: 0.56 }, { v: 'ing_tr', w: 0.44 }], coda: 'ng' },
    iong:  { segments: [{ v: 'v', w: 0.25, fixedSec: medSec * 0.92 }, { v: 'ong_u', w: 0.75 }], coda: 'ng' },

    ua:    { segments: [{ v: 'u', w: 0.26, fixedSec: medSec }, { v: 'a_mid', w: 0.74 }], coda: null },
    uo:    { segments: [{ v: 'u', w: 0.26, fixedSec: medSec }, { v: 'uo_o', w: 0.74 }], coda: null },
    uai:   { segments: [{ v: 'u', w: 0.22, fixedSec: medSec * 0.92 }, { v: 'a_front', w: 0.46 }, { v: 'i_off', w: 0.32 }], coda: null },
    ui:    isDipTone34
             ? { segments: [{ v: 'u', w: 0.24, fixedSec: medSec * 0.92 }, { v: 'ei_e', w: 0.40 }, { v: 'i_off', w: 0.36 }], coda: null }
             : { segments: [{ v: 'u', w: 0.28, fixedSec: medSec }, { v: 'ui_e', w: 0.30 }, { v: 'i', w: 0.42 }], coda: null },
    uei:   { segments: [{ v: 'u', w: 0.24, fixedSec: medSec * 0.92 }, { v: 'ei_e', w: 0.40 }, { v: 'i_off', w: 0.36 }], coda: null },
    uan:   { segments: [{ v: 'u', w: 0.25, fixedSec: medSec }, { v: 'a_front', w: 0.75 }], coda: 'n' },
    un:    isDipTone34
             ? { segments: [{ v: 'u', w: 0.30, fixedSec: 0.050 }, { v: 'en_e', w: 0.70 }], coda: 'n' }
             : { segments: [{ v: 'u', w: 0.38, fixedSec: 0.054 }, { v: 'en_e', w: 0.62 }], coda: 'n' },
    uen:   { segments: [{ v: 'u', w: 0.30, fixedSec: 0.050 }, { v: 'en_e', w: 0.70 }], coda: 'n' },
    uang:  { segments: [{ v: 'u', w: 0.25, fixedSec: medSec }, { v: 'a_back', w: 0.75 }], coda: 'ng' },
    ueng:  { segments: [{ v: 'u', w: 0.26, fixedSec: 0.052 }, { v: 'eng_lab', w: 0.74 }], coda: 'ng' },

    ve:    { segments: [{ v: 'v', w: 0.28, fixedSec: medSec }, { v: 've_e', w: 0.72 }], coda: null },
    van:   { segments: [{ v: 'v', w: 0.28, fixedSec: medSec }, { v: 'yuan_e', w: 0.72 }], coda: 'n' },
    vn:    { segments: [{ v: 'v', w: 1.0 }], coda: 'n' },
  });

  if (Object.hasOwn(map, final)) return map[final];
  return { segments: [{ v: 'a_mid', w: 1.0 }], coda: null };
}

const LABIAL_INITIALS = new Set(['b', 'p', 'm', 'f']);
const ALVEOLAR_SIB_INITIALS = new Set(['z', 'c', 's']);
const RETROFLEX_INITIALS = new Set(['zh', 'ch', 'sh', 'r']);

const VOWEL_IPA_BY_FINAL = Object.freeze(Object.assign(Object.create(null), {
  a: 'a',
  o: 'o',
  e: 'ɤ',
  i: 'i',
  u: 'u',
  v: 'y',
  er: 'ɚ',
  ê: 'ɛ',
  m: 'm̩',
  n: 'n̩',
  ng: 'ŋ̍',
  ai: 'aɪ',
  ei: 'eɪ',
  ao: 'ɑʊ',
  ou: 'oʊ',
  ia: 'ia',
  ie: 'iɛ',
  io: 'o',
  iao: 'iɑʊ',
  iu: 'ioʊ',
  iou: 'ioʊ',
  ua: 'ua',
  uo: 'uo',
  uai: 'uaɪ',
  ui: 'ueɪ',
  uei: 'ueɪ',
  ve: 'yɛ',
  an: 'a',
  en: 'ə',
  ang: 'ɑ',
  eng: 'ə',
  ong: 'ʊ',
  ian: 'iɛ',
  in: 'i',
  iang: 'iɑ',
  ing: 'i',
  iong: 'iʊ',
  uan: 'ua',
  un: 'uə',
  uen: 'uə',
  uang: 'uɑ',
  ueng: 'uə',
  van: 'yɛ',
  vn: 'y',
}));

const GLIDE_VOWEL_IPA_BY_FINAL = Object.freeze(Object.assign(Object.create(null), {
  i: 'i',
  ia: 'a',
  ie: 'ɛ',
  io: 'o',
  iao: 'ɑʊ',
  iu: 'oʊ',
  iou: 'oʊ',
  ian: 'ɛ',
  in: 'i',
  iang: 'ɑ',
  ing: 'i',
  iong: 'ʊ',
  v: 'y',
  ve: 'ɛ',
  van: 'ɛ',
  vn: 'y',
  u: 'u',
  ua: 'a',
  uo: 'o',
  uai: 'aɪ',
  ui: 'eɪ',
  uei: 'eɪ',
  uan: 'a',
  un: 'ə',
  uen: 'ə',
  uang: 'ɑ',
  ueng: 'ə',
}));

/**
 * Map a parsed Mandarin initial + final pair to its IPA vowel-nucleus label.
 */
function getVowelPhoneIpa(initial, final) {
  if (final === 'i') {
    if (ALVEOLAR_SIB_INITIALS.has(initial)) return 'ɿ';
    if (RETROFLEX_INITIALS.has(initial)) return 'ʅ';
  }
  if (final === 'o' && LABIAL_INITIALS.has(initial)) {
    return 'uo';
  }
  if ((initial === 'y' || initial === 'w') && Object.hasOwn(GLIDE_VOWEL_IPA_BY_FINAL, final)) {
    return GLIDE_VOWEL_IPA_BY_FINAL[final];
  }
  return (Object.hasOwn(VOWEL_IPA_BY_FINAL, final) ? VOWEL_IPA_BY_FINAL[final] : null) || final.replace(/v/g, 'y');
}

function selectInitialCode(initial, final) {
  if (!initial) return 'glottal';
  const startsWithU = final.startsWith('u') || final === 'ong';
  const startsWithI = final.startsWith('i');
  const startsWithV = final.startsWith('v');
  const startsWithE = final === 'e' || final === 'en' || final === 'eng' || final === 'ei';

  if (initial === 'b') return startsWithI ? 'b_i' : startsWithU ? 'b_u' : 'b';
  if (initial === 'p') return startsWithI ? 'p_i' : startsWithU ? 'p_u' : 'p';
  if (initial === 'm') return startsWithI ? 'm_i' : startsWithU ? 'm_u' : 'm';
  if (initial === 'f') return startsWithU ? 'f_u' : 'f';

  if (initial === 'd') return startsWithI ? 'd_i' : startsWithU ? 'd_u' : 'd';
  if (initial === 't') return startsWithI ? 't_i' : startsWithU ? 't_u' : 't';
  if (initial === 'n') return startsWithI || startsWithV ? 'n_i' : 'n';
  if (initial === 'l') return startsWithV ? 'l_v' : startsWithI ? 'l_i' : 'l';

  if (initial === 'g' && startsWithU) return 'g_u';
  if (initial === 'k' && startsWithU) return 'k_u';

  if (initial === 'zh' && startsWithU) return 'zh_u';
  if (initial === 'ch' && startsWithU) return 'ch_u';
  if (initial === 'sh' && startsWithU) return 'sh_u';
  if (initial === 'r' && startsWithU) return 'r_u';

  if (initial === 'z' && startsWithU) return 'z_u';
  if (initial === 'c' && startsWithU) return 'c_u';
  if (initial === 's' && startsWithU) return 's_u';

  if (initial === 'j') return startsWithV ? 'j_v' : 'j_cons';
  if (initial === 'q') return startsWithV ? 'q_v' : 'q';
  if (initial === 'x') return startsWithV ? 'x_v' : 'x';

  if (initial === 'y') {
    if (startsWithV) return 'y_v';
    if (final === 'iong') return 'y_iong';
    return 'y';
  }

  if (initial === 'h') return startsWithU ? 'h_u' : startsWithE ? 'h_e' : 'h_a';
  if (Object.hasOwn(CONSONANT_SPECS_FEMALE, initial)) return initial;
  return 'glottal';
}

// ---------------------------------------------------------------------------
// Mandarin Tone Contour Generator (PENTA-Inspired Target Approximation)
// ---------------------------------------------------------------------------

const FOOT_1_PLUS_2_LEAD_HANZI = new Set([
  '我', '你', '他', '她', '它', '很', '也', '只', '纸', '买', '打', '小', '老', '好',
  '有', '给', '想', '请', '找', '写', '讲', '洗', '养', '选', '管', '满', '总', '挺',
]);

const FOOT_1_PLUS_2_LEAD_PINYIN = new Set([
  'wo3', 'ni3', 'hen3', 'ye3', 'zhi3', 'mai3', 'da3', 'xiao3', 'lao3', 'hao3',
  'you3', 'gei3', 'xiang3', 'qing3', 'zhao3', 'xie3', 'jiang3', 'xi3', 'yang3',
]);

const FOOT_2_PLUS_1_COMPOUNDS_HANZI = new Set([
  '展览馆', '演讲稿', '选举法', '管理法', '手写体', '水果摊', '五百五', '总统府',
  '总理府', '辅导员', '保管员', '表演者', '洗脸水',
]);

const FOOT_2_PLUS_1_COMPOUNDS_PINYIN = new Set([
  'zhan3 lan3 guan3', 'yan3 jiang3 gao3', 'xuan3 ju3 fa3', 'guan3 li3 fa3',
  'shou3 xie3 ti3', 'shui3 guo3 tan1', 'wu3 bai3 wu3', 'zong3 tong3 fu3',
  'zong3 li3 fu3', 'xi3 lian3 shui3',
]);

const BU_NEUTRAL_COMPLEMENTS_PINYIN = new Set([
  'kan4 bu4 jian4', 'kan4 bu5 jian4',
  'ting1 bu4 jian4', 'ting1 bu5 jian4',
  'dui4 bu4 qi3', 'dui4 bu5 qi3',
  'lai2 bu4 ji2', 'lai2 bu5 ji2',
  'cha4 bu4 duo1', 'cha4 bu5 duo1',
  'liao3 bu4 qi3', 'liao3 bu5 qi3',
  'shuo1 bu4 ding4', 'shuo1 bu5 ding4',
  'mai3 bu4 qi3', 'mai3 bu5 qi3',
  'ji4 bu4 de2', 'ji4 bu5 de2',
  'she3 bu4 de2', 'she3 bu5 de2',
  'chi1 bu4 xia4', 'chi1 bu5 xia4',
  'shou4 bu4 liao3', 'shou4 bu5 liao3',
]);

const NEUTRAL_TONE_PINYIN_PAIRS = Object.freeze(
  Object.assign(Object.create(null), {
    'dong1 xi1': true,
    'zhi1 dao4': true,
    'xian1 sheng1': true,
    'peng2 you3': true,
    'di4 fang1': true,
    'bo1 li2': true,
    'pu2 tao2': true,
    'shi2 hou4': true,
    'shen2 me5': true,
    'zen3 me5': true,
    'xi3 huan1': true,
    'ming2 bai2': true,
  })
);

function isThreeSylOnePlusTwo(grp) {
  const hzStr = grp.map((t) => t.hanzi || '').join('');
  const pyStr = grp.map((t) => t.pinyin || '').join(' ');
  if (hzStr.length === 3) {
    if (FOOT_2_PLUS_1_COMPOUNDS_HANZI.has(hzStr)) return false;
    if (FOOT_1_PLUS_2_LEAD_HANZI.has(grp[0].hanzi)) return true;
  }
  if (FOOT_2_PLUS_1_COMPOUNDS_PINYIN.has(pyStr)) return false;
  if (FOOT_1_PLUS_2_LEAD_PINYIN.has(grp[0].pinyin)) return true;
  return false;
}

function applyToneSandhi(tokens, enabled) {
  const groups = [];
  let cur = [];
  for (const tok of tokens) {
    if (tok.kind === 'pause') {
      if (cur.length > 0) groups.push(cur);
      cur = [];
    } else {
      cur.push(tok);
    }
  }
  if (cur.length > 0) groups.push(cur);

  for (const grp of groups) {
    const L = grp.length;
    for (let i = 0; i < L; i++) {
      grp[i].surfaceTone = grp[i].tone;
      grp[i].isPhraseInitial = i === 0;
      grp[i].isPhraseFinal = i === L - 1;
      grp[i].phraseLen = L;
      grp[i].phrasePos = L > 1 ? i / (L - 1) : 0.0;
      grp[i].downstepLevel = 0;
      grp[i].footRole = 'medial';
    }

    // Assign prosodic foot boundaries (1+2 vs 2+1 for 3-syl, 2+2 for 4-syl, clitic-aware for 5+)
    if (L === 1) {
      grp[0].footRole = 'mono';
    } else if (L === 2) {
      grp[0].footRole = 'foot_ini';
      grp[1].footRole = grp[1].tone === 5 ? 'clitic' : 'foot_fin';
    } else if (L === 3) {
      if (isThreeSylOnePlusTwo(grp)) {
        grp[0].footRole = 'foot_mono';
        grp[1].footRole = grp[1].tone === 5 ? 'clitic' : 'foot_ini';
        grp[2].footRole = grp[2].tone === 5 ? 'clitic' : 'foot_fin';
      } else {
        grp[0].footRole = 'foot_ini';
        grp[1].footRole = grp[1].tone === 5 ? 'clitic' : 'foot_fin';
        grp[2].footRole = grp[2].tone === 5 ? 'clitic' : 'foot_mono';
      }
    } else if (L === 4) {
      grp[0].footRole = 'foot_ini';
      grp[1].footRole = grp[1].tone === 5 ? 'clitic' : 'foot_fin';
      grp[2].footRole = 'foot_ini';
      grp[3].footRole = grp[3].tone === 5 ? 'clitic' : 'foot_fin';
    } else {
      let k = 0;
      while (k < L) {
        if (grp[k].tone === 5) {
          grp[k].footRole = 'clitic';
          k++;
        } else if (k + 1 < L && grp[k + 1].tone === 5) {
          grp[k].footRole = 'foot_ini';
          grp[k + 1].footRole = 'clitic';
          k += 2;
        } else if (L - k === 3) {
          if (isThreeSylOnePlusTwo([grp[k], grp[k + 1], grp[k + 2]])) {
            grp[k].footRole = 'foot_mono';
            grp[k + 1].footRole = 'foot_ini';
            grp[k + 2].footRole = 'foot_fin';
          } else {
            grp[k].footRole = 'foot_ini';
            grp[k + 1].footRole = 'foot_fin';
            grp[k + 2].footRole = 'foot_mono';
          }
          k += 3;
        } else if (k + 1 < L) {
          grp[k].footRole = 'foot_ini';
          grp[k + 1].footRole = 'foot_fin';
          k += 2;
        } else {
          grp[k].footRole = 'foot_fin';
          k++;
        }
      }
    }

    if (enabled) {
      // 1) High-frequency lexical neutral-tone words (轻声词)
      for (let i = 0; i < L - 1; i++) {
        const pairHz = (grp[i].hanzi || '') + (grp[i + 1].hanzi || '');
        const pairPy = `${grp[i].pinyin} ${grp[i + 1].pinyin}`;
        if (
          (pairHz.length === 2 && Object.hasOwn(MANDARIN_NEUTRAL_TONE_WORDS, pairHz)) ||
          (!grp[i].hanzi && !grp[i + 1].hanzi && Object.hasOwn(NEUTRAL_TONE_PINYIN_PAIRS, pairPy))
        ) {
          grp[i + 1].surfaceTone = 5;
          grp[i + 1].footRole = 'clitic';
        }
      }

      // 2) "不" (bu4) sandhi: A-不-A / V-不-C neutral tone, and bu4 + T4 -> bu2
      for (let i = 0; i < L; i++) {
        const isBu = (grp[i].pinyin === 'bu4' || grp[i].pinyin === 'bu5') && (!grp[i].hanzi || grp[i].hanzi === '不');
        if (!isBu) continue;
        if (i > 0 && i < L - 1) {
          const triPy = `${grp[i - 1].pinyin} ${grp[i].pinyin} ${grp[i + 1].pinyin}`;
          if (grp[i - 1].pinyin === grp[i + 1].pinyin || BU_NEUTRAL_COMPLEMENTS_PINYIN.has(triPy)) {
            grp[i].surfaceTone = 5;
            grp[i].footRole = 'clitic';
            continue;
          }
        }
        if (grp[i].tone === 4 && i + 1 < L && grp[i + 1].surfaceTone === 4) {
          grp[i].surfaceTone = 2;
        }
      }

      // 3) "一" (yi1) sandhi: V-一-V -> neutral, yi1 + T4 -> yi2, yi1 + T1/2/3 -> yi4
      for (let i = 0; i < L - 1; i++) {
        const isYi = grp[i].pinyin === 'yi1' && grp[i].tone === 1 && (!grp[i].hanzi || grp[i].hanzi === '一');
        if (!isYi) continue;
        const prev = i > 0 ? grp[i - 1] : null;
        const next = grp[i + 1];
        // Ordinal (第一) or counting (一二三) keeps citation Tone 1
        if (prev && (prev.hanzi === '第' || prev.pinyin === 'di4')) continue;
        if (next && (next.hanzi === '二' || next.pinyin === 'er4') && (i === 0 || prev?.hanzi === '零')) continue;
        if (prev && next && prev.pinyin === next.pinyin) {
          grp[i].surfaceTone = 5;
          grp[i].footRole = 'clitic';
        } else if (next.surfaceTone === 4 || (next.surfaceTone === 5 && (next.hanzi === '个' || next.pinyin === 'ge5'))) {
          grp[i].surfaceTone = 2;
        } else if (next.surfaceTone === 1 || next.surfaceTone === 2 || next.surfaceTone === 3) {
          grp[i].surfaceTone = 4;
        }
      }

      // 4) Cyclic foot-domain T3 sandhi genuinely driven by footRole:
      //    Pass A (intra-foot): T3 + T3 within the same prosodic foot -> T2 + T3
      for (let i = 0; i < L - 1; i++) {
        const sameFoot =
          grp[i].footRole !== 'foot_fin' &&
          grp[i].footRole !== 'foot_mono' &&
          grp[i + 1].footRole !== 'foot_ini';
        if (sameFoot && grp[i].surfaceTone === 3 && grp[i + 1].surfaceTone === 3) {
          grp[i].surfaceTone = 2;
        }
      }
      //    Pass B (cross-foot): remaining adjacent T3 + T3 across foot boundary -> T2 + T3
      //    (In [1+2] like 纸老虎/我很好/买水果, Pass A already made syl[1]=2, so syl[0]=3 stays Half-T3!)
      for (let i = 0; i < L - 1; i++) {
        if (grp[i].surfaceTone === 3 && grp[i + 1].surfaceTone === 3) {
          grp[i].surfaceTone = 2;
        }
      }
      //    Pass C (Half-T3): any non-phrase-final T3 becomes Half-T3 (30 = 21 low dipping)
      for (let i = 0; i < L - 1; i++) {
        if (grp[i].surfaceTone === 3) {
          grp[i].surfaceTone = 30;
        }
      }

      // 5) Prosodic-foot-aware T4 downstep
      let t4Run = 0;
      for (let i = 0; i < L; i++) {
        if ((grp[i].footRole === 'foot_ini' || grp[i].footRole === 'foot_mono') && t4Run > 0) {
          t4Run = 0.35;
        }
        if (grp[i].surfaceTone === 4) {
          grp[i].downstepLevel = t4Run;
          t4Run += 1.0;
        } else {
          t4Run = 0;
        }
      }
    }
  }
}

/**
 * Evaluate canonical Mandarin tone target + PENTA laryngeal carryover inertia.
 * Specifically guards low Half-T3/T3 from high carryover contamination so "ni3 hao3"
 * hits an authentic low [21] valley rather than sounding like falling Tone 4 ("ni3 hao4").
 */
function evalToneContour(
  surfaceTone,
  u,
  prevTone,
  phrasePos,
  downstepLevel,
  isPhraseFinal,
  prevEndSt = null,
  phraseLen = 1
) {
  let st = 0.0;
  let rdMod = 0.0;
  let creak = 0.0;

  const isConn = phraseLen >= 3;
  const spanScale = isConn ? (isPhraseFinal ? 0.80 : 0.70) : 1.0;
  const decl = (isConn ? -1.25 : -0.72) * phrasePos;

  switch (surfaceTone) {
    case 1: // 55 high level (warm human micro-arch, gentle settle)
      st = 3.20 + 0.22 * Math.sin(Math.PI * u) - 0.18 * u;
      rdMod = -0.04;
      break;
    case 2: // 35 mid-rising (natural scoop at u=0.18, decisive convex climb right to u=1.0)
      st = -1.05 - 0.42 * Math.sin(Math.PI * Math.min(1.0, u * 1.65)) + 4.55 * Math.pow(u, 1.28);
      rdMod = 0.04 - 0.08 * u;
      break;
    case 30: // Half-T3 (21 low dipping: enters low register rapidly, smooth low valley)
      st = -2.05 - 2.35 * Math.sin(0.5 * Math.PI * Math.pow(u, 0.78));
      rdMod = 0.18 + 0.14 * u;
      creak = u > 0.42 ? 0.14 * Math.sin(Math.PI * ((u - 0.42) / 0.58)) : 0.0;
      break;
    case 3: // Full T3 (213/214: deep low valley at u=0.56, graceful non-theatrical phrase-final rebound)
      if (u < 0.56) {
        const p = u / 0.56;
        st = -1.45 - 2.95 * Math.sin(0.5 * Math.PI * p);
        rdMod = 0.16 + 0.22 * p;
        creak = p > 0.48 ? 0.18 * ((p - 0.48) / 0.52) : 0.0;
      } else {
        const p = (u - 0.56) / 0.44;
        const rebound = isPhraseFinal ? 2.15 : 1.75;
        st = -4.40 + rebound * Math.pow(p, 1.30);
        rdMod = 0.38 - 0.16 * p;
        creak = Math.max(0.0, 0.18 * (1.0 - p * 1.8));
      }
      break;
    case 4: { // 51 high-falling (natural convex peak around u=0.14 then crisp authoritative fall)
      const stepDrop = Math.min(2.25, downstepLevel * 1.35);
      const convexRise = 0.52 * Math.sin(Math.PI * Math.min(1.0, u / 0.26));
      const fall = 6.65 * Math.pow(Math.max(0.0, u - 0.05) / 0.95, 1.15);
      st = 3.90 - stepDrop + convexRise - fall;
      rdMod = -0.06 + 0.24 * u;
      break;
    }
    case 5:
    default: {
      // Mandarin neutral-tone targets conditioned on preceding tone
      if (prevTone === 3 || prevTone === 30) {
        st = 0.4 + 1.1 * Math.sin(0.5 * Math.PI * u);
      } else if (prevTone === 1) {
        st = 0.2 - 2.1 * u;
      } else if (prevTone === 2) {
        st = 0.6 - 2.2 * u;
      } else {
        st = -2.1 - 1.5 * u;
      }
      rdMod = 0.28;
      break;
    }
  }

  let outSt = st * spanScale + decl;
  // PENTA laryngeal carryover: smooth physiological glide in connected phrases while keeping T3 valley clear!
  if (prevEndSt !== null) {
    const isLowTarget = surfaceTone === 3 || surfaceTone === 30;
    const carrySpan = isLowTarget ? (isConn ? 0.24 : 0.18) : (isConn ? 0.44 : 0.30);
    const carryMaxW = isLowTarget ? (isConn ? 0.30 : 0.20) : (isConn ? 0.54 : 0.38);
    if (u < carrySpan) {
      const wCarry = carryMaxW * Math.pow(1.0 - u / carrySpan, 1.85);
      outSt = outSt * (1.0 - wCarry) + prevEndSt * wCarry;
    }
  }

  return { st: outSt, rdMod, creak };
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

// ---------------------------------------------------------------------------
// Main Utterance Compiler
// ---------------------------------------------------------------------------

export function compileMandarinUtterance(input, overrides = {}) {
  const voice = overrides.voice === 'male' ? 'male' : 'female';
  const f0Scale = clamp(overrides.f0Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f0Span = clamp(overrides.f0Span ?? 1.0, 0.5, 1.6, 1.0);
  const rdBias = clamp(overrides.rdBias ?? 0.0, -0.5, 0.7, 0.0);
  const vtScale = clamp(overrides.vtScale ?? 1.0, 0.82, 1.18, 1.0);
  const speed = clamp(overrides.speed ?? 1.0, 0.6, 1.4, 1.0);
  const votBiasSec = clamp(overrides.votBiasMs ?? 0.0, -30, 40, 0.0) * 0.001;
  const nasalBias = clamp(overrides.nasalBias ?? 0.0, -0.4, 0.4, 0.0);
  const toneSandhi = overrides.toneSandhi !== false;
  const noiseFloorDb =
    typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
      ? overrides.noiseFloorDb
      : null;

  const vShift = overrides.vowelFormantShift || {};
  const f1Mul = clamp(vShift.f1Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f2Mul = clamp(vShift.f2Scale ?? 1.0, 0.7, 1.4, 1.0);
  const f3Mul = clamp(vShift.f3Scale ?? 1.0, 0.75, 1.3, 1.0);

  const invVt = 1.0 / vtScale;
  const locusFreqScale = (voice === 'male' ? 0.85 : 1.0) * invVt;
  const consFreqScale = (voice === 'male' ? 0.91 : 1.0) * invVt;
  const f0RefBase = voice === 'male' ? 136.0 : 232.0;
  const f0Ref = f0RefBase * f0Scale;
  const baseRd = voice === 'male' ? 0.90 : 0.96;
  const bwBase = voice === 'male' ? [66, 90, 132, 195] : [72, 100, 148, 220];
  const vowelTable = VOWEL_FORMANTS[voice];
  const nasZeroN = (voice === 'male' ? 1320.0 : 1540.0) * invVt;
  const nasZeroNg = (voice === 'male' ? 620.0 : 720.0) * invVt;

  const tokens = parsePinyinSequence(input);
  if (tokens.length === 0) {
    throw new Error('无法解析普通话输入：未找到有效汉字或带调拼音，请检查输入（如“你好世界”或“ni3 hao3”）。');
  }
  applyToneSandhi(tokens, toneSandhi);

  let seed = overrides.seed ?? 20260417;
  if (overrides.seed === undefined) {
    const sigStr = tokens.map((t) => (t.kind === 'syllable' ? t.pinyin : '|')).join(' ');
    let h = 2166136261;
    for (let i = 0; i < sigStr.length; i++) {
      h ^= sigStr.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    seed = h >>> 0;
  }

  const knots = [];
  const landmarks = [];
  const stopClosures = [];
  const consonants = [];
  const syllablesGT = [];
  const phonesGT = [];
  const eventsGT = [];

  const getVowelFormants = (key, applyVowelShift = true) => {
    const raw = vowelTable[key] || vowelTable.a_back;
    return [
      raw[0] * invVt * (applyVowelShift ? f1Mul : 1.0),
      raw[1] * invVt * (applyVowelShift ? f2Mul : 1.0),
      raw[2] * invVt * (applyVowelShift ? f3Mul : 1.0),
      raw[3] * invVt,
    ];
  };

  const f0FromSt = (st) => clamp(f0Ref * Math.pow(2.0, (st * f0Span) / 12.0), 62.0, 560.0);

  const pushKnot = (t, props) => {
    const f = props.formants;
    knots.push({
      t,
      f0: props.f0 ?? f0Ref,
      av: clamp(props.av ?? 0.0, 0.0, 1.15),
      rd: clamp((props.rd ?? baseRd) + rdBias, 0.55, 2.45),
      ah: clamp(props.ah ?? 0.0, 0.0, 1.1),
      wNas: clamp((props.wNas ?? 0.0) + (props.allowNasalBias ? nasalBias : 0.0), 0.0, 1.0),
      nasZeroHz: props.nasZeroHz ?? nasZeroN,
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

  const leadSil = 0.080;
  const tailSil = 0.110;
  let cursor = leadSil;
  let prevTone = 1;
  let prevEndSt = null;
  let prevEndedVoiced = false;
  let prevHadNasalCoda = false;
  let prevFormants = getVowelFormants('eng_e', false);

  const firstSyl = tokens.find((tk) => tk.kind === 'syllable');
  const firstDecomp = decomposeFinal(firstSyl.initial, firstSyl.final, firstSyl.surfaceTone);
  const firstVFormants = getVowelFormants(firstDecomp.segments[0].v);
  pushKnot(0.0, { f0: f0Ref, av: 0.0, rd: 1.40, formants: firstVFormants });

  const targetGuideSegments = [];

  const addPhone = (xmin, xmax, text, role) => {
    if (xmax - xmin < 1e-4) return;
    if (phonesGT.length > 0 && xmin > phonesGT[phonesGT.length - 1].xmax + 1e-4) {
      const last = phonesGT[phonesGT.length - 1];
      if (last.role === 'silence' && last.text === '') {
        last.xmax = xmin;
      } else {
        phonesGT.push({
          xmin: last.xmax,
          xmax: xmin,
          text: '',
          role: 'silence',
        });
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

  const isVoicelessOnsetType = (type) =>
    type === 'stop_unasp' ||
    type === 'stop_asp' ||
    type === 'affricate_unasp' ||
    type === 'affricate_asp' ||
    type === 'fricative' ||
    type === 'glottal_fric';

  for (let tokIdx = 0; tokIdx < tokens.length; tokIdx++) {
    const tok = tokens[tokIdx];

    if (tok.kind === 'pause') {
      const pauseDur = tok.durationSec / speed;
      const tPauseStart = cursor;
      const tPauseEnd = cursor + pauseDur;
      pushKnot(tPauseStart + 0.006, { f0: f0Ref * 0.92, av: 0.0, ah: 0.0, rd: 1.45, formants: prevFormants });
      pushKnot(tPauseEnd - 0.006, { f0: f0Ref * 0.94, av: 0.0, ah: 0.0, rd: 1.45, formants: prevFormants });
      addPhone(tPauseStart, tPauseEnd, '', 'silence');
      cursor = tPauseEnd;
      prevEndedVoiced = false;
      prevHadNasalCoda = false;
      prevEndSt = null;
      continue;
    }

    const iniCode = selectInitialCode(tok.initial, tok.final);
    const spec = CONSONANT_SPECS_FEMALE[iniCode];
    const phoneLabel = spec.phoneLabel || spec.label;
    const decomp = decomposeFinal(tok.initial, tok.final, tok.surfaceTone);
    const segs = decomp.segments;
    const coda = decomp.coda;

    const nextTok = tokens[tokIdx + 1];
    const hasNextInPhrase = nextTok && nextTok.kind === 'syllable';
    const nextIsZeroInitial = hasNextInPhrase && !nextTok.initial;
    const nextSpec = hasNextInPhrase
      ? CONSONANT_SPECS_FEMALE[selectInitialCode(nextTok.initial, nextTok.final)]
      : null;
    const nextStartsVoiceless = Boolean(nextSpec && isVoicelessOnsetType(nextSpec.type));
    const nextLocusForm = nextSpec && nextSpec.locus
      ? [
          nextSpec.locus[0] * locusFreqScale,
          nextSpec.locus[1] * locusFreqScale,
          nextSpec.locus[2] * locusFreqScale,
          nextSpec.locus[3] * locusFreqScale,
        ]
      : null;

    // Prosodic foot rhythm & phrase-medial elasticity (eliminates metronomic one-by-one chanting!)
    const isConnectedPhrase = tok.phraseLen >= 3;
    const isNeutral = tok.surfaceTone === 5;
    const nextIsClitic = Boolean(hasNextInPhrase && nextTok.surfaceTone === 5);

    let rhymeBase = 0.206;
    if (isNeutral) {
      rhymeBase = tok.isPhraseFinal ? 0.115 : 0.098;
    } else if (tok.surfaceTone === 3) {
      rhymeBase = tok.isPhraseFinal ? 0.268 : 0.208;
    } else if (tok.surfaceTone === 4) {
      rhymeBase = tok.isPhraseFinal ? 0.218 : 0.182;
    } else if (tok.isPhraseFinal) {
      rhymeBase = 0.244;
    } else if (isConnectedPhrase) {
      if (nextIsClitic) rhymeBase = 0.180;
      else if (tok.footRole === 'foot_fin') rhymeBase = 0.206;
      else if (tok.footRole === 'foot_ini') rhymeBase = 0.184;
      else rhymeBase = 0.178;
    }
    if (coda) rhymeBase += isNeutral ? 0.028 : (tok.isPhraseFinal ? 0.054 : 0.044);
    if (segs.length >= 3) rhymeBase += 0.028;
    const rhymeDur = rhymeBase / speed;

    // Phrase-medial consonant fluidity & neutral-tone lenition (preserves exact VOT on 2-syl stop drills!)
    const consDurMul = isNeutral
      ? 0.68
      : isConnectedPhrase && !tok.isPhraseInitial
        ? (tok.footRole === 'foot_ini' ? 0.86 : 0.78)
        : 1.0;
    const consAmpMul = isNeutral ? 0.50 : (isConnectedPhrase && !tok.isPhraseInitial ? 0.92 : 1.0);
    const scaleDur = (sec) => Math.max(0.003, sec / speed);
    const scaleConsDur = (sec) => Math.max(0.003, (sec * consDurMul) / speed);
    const firstVForm = getVowelFormants(segs[0].v);

    // Dynamic context-aware locus: blend static consonant locus slightly toward upcoming vowel F2/F3
    const rawLocus = spec.locus
      ? [
          spec.locus[0] * locusFreqScale,
          spec.locus[1] * locusFreqScale,
          spec.locus[2] * locusFreqScale,
          spec.locus[3] * locusFreqScale,
        ]
      : firstVForm;
    // Velar stops adapt F2 locus strongly toward following vowel ("velar pinch")
    const isVelar = iniCode === 'g' || iniCode === 'k';
    const locusForm = isVelar
      ? [
          rawLocus[0],
          0.58 * rawLocus[1] + 0.42 * firstVForm[1],
          0.82 * rawLocus[2] + 0.18 * firstVForm[2],
          rawLocus[3],
        ]
      : rawLocus;

    const toneStart = evalToneContour(
      tok.surfaceTone,
      0.0,
      prevTone,
      tok.phrasePos,
      tok.downstepLevel,
      tok.isPhraseFinal,
      prevEndSt,
      tok.phraseLen
    );
    const f0Start = f0FromSt(toneStart.st);

    let tSylAudibleStart = cursor;
    let tVoicingOnset = cursor;
    let onsetF0Boost = 1.0;

    const anchorSilenceBefore = (tOnset, formants) => {
      if (!prevEndedVoiced) {
        pushKnot(Math.max(0.002, tOnset - 0.004), {
          f0: f0Start,
          av: 0.0,
          ah: 0.0,
          rd: spec.onsetRd,
          wNas: 0.0,
          wLat: 0.0,
          formants,
        });
      }
    };

    // Coarticulated noise pole targets at vowel release: preserve front-cavity sibilant place identity!
    const coartPeak1End = spec.peaks
      ? 0.90 * (spec.peaks[0] * consFreqScale) + 0.10 * Math.max(spec.peaks[0] * 0.78 * consFreqScale, firstVForm[2])
      : undefined;
    const coartPeak2End = spec.peaks
      ? 0.92 * (spec.peaks[1] * consFreqScale) + 0.08 * Math.max(spec.peaks[1] * 0.82 * consFreqScale, firstVForm[3])
      : undefined;

    // ---------------------------------------------------------------------
    // A. Initial Consonant Phase
    // ---------------------------------------------------------------------
    if (spec.type === 'stop_unasp') {
      const clDur = scaleConsDur(spec.closureSec * (isConnectedPhrase && !tok.isPhraseInitial ? 0.92 : 1.0));
      const burstDur = scaleDur(spec.burstSec);
      const votDur = clamp(scaleDur(spec.votSec ?? 0.018), 0.016, 0.026);
      const tClStart = cursor;
      const tRel = tClStart + clDur;
      const tVoi = tRel + votDur;

      stopClosures.push({ start: tClStart, end: tRel });
      pushKnot(tClStart + 0.002, { f0: f0Start, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel - 0.002, { f0: f0Start * 1.02, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel + burstDur * 0.75, {
        f0: f0Start * 1.02,
        av: 0.0,
        ah: 0.22,
        rd: spec.onsetRd,
        formants: locusForm,
      });
      pushKnot(tVoi - 0.002, {
        f0: f0Start * 1.02,
        av: 0.0,
        ah: 0.08,
        rd: spec.onsetRd,
        formants: blendFormants(locusForm, firstVForm, 0.10),
      });

      const burstPeak1 = isVelar ? Math.max(950 * consFreqScale, locusForm[1] * 1.02) : spec.peaks[0] * consFreqScale;
      const burstPeak2 = isVelar ? locusForm[2] * 1.04 : spec.peaks[1] * consFreqScale;

      consonants.push({
        start: tRel,
        end: tRel + burstDur,
        kind: 'burst',
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        peak1: burstPeak1,
        peak2: burstPeak2,
        bw1: (spec.bw ? spec.bw[0] : 300) * consFreqScale,
        bw2: (spec.bw ? spec.bw[1] : 520) * consFreqScale,
        hpStages: spec.hpStages ?? 1,
        softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
        stepMix: spec.stepMix ?? 0.35,
        ampRel: spec.burstAmp * consAmpMul,
        attackMs: 0.85,
      });

      landmarks.push(tClStart, tRel, tVoi);
      addEvent(tRel, '除阻', `${phoneLabel} 除阻`);
      addEvent(tVoi, '浊音起振', `${tok.marked} 浊音起振`);

      addPhone(tRel, tVoi, phoneLabel, 'stop_release');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'stop_release',
        hint: '除阻冲直条 → 元音起振',
      });
      tSylAudibleStart = tRel;
      tVoicingOnset = tVoi;
      onsetF0Boost = 1.020;
    } else if (spec.type === 'stop_asp') {
      const clDur = scaleConsDur(spec.closureSec);
      const burstDur = scaleDur(spec.burstSec);
      const fricDur = spec.fricSec > 0 ? scaleDur(spec.fricSec) : 0;
      const aspDur = Math.max(0.015, scaleDur(spec.aspSec) + votBiasSec);
      const tClStart = cursor;
      const tRel = tClStart + clDur;
      const tVoi = tRel + burstDur + fricDur + aspDur;

      stopClosures.push({ start: tClStart, end: tRel });
      pushKnot(tClStart + 0.002, { f0: f0Start, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel - 0.002, { f0: f0Start * 1.025, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });

      const burstPeak1 = isVelar ? Math.max(950 * consFreqScale, locusForm[1] * 1.02) : spec.peaks[0] * consFreqScale;
      const burstPeak2 = isVelar ? locusForm[2] * 1.04 : spec.peaks[1] * consFreqScale;

      consonants.push({
        start: tRel,
        end: tRel + burstDur,
        kind: 'burst',
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        peak1: burstPeak1,
        peak2: burstPeak2,
        bw1: (spec.bw ? spec.bw[0] : 300) * consFreqScale,
        bw2: (spec.bw ? spec.bw[1] : 520) * consFreqScale,
        hpStages: spec.hpStages ?? 1,
        softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
        stepMix: spec.stepMix ?? 0.32,
        ampRel: spec.burstAmp * consAmpMul,
        attackMs: 0.85,
      });
      if (fricDur > 0.002 && spec.fricAmp > 0) {
        consonants.push({
          start: tRel + burstDur * 0.45,
          end: tRel + burstDur + fricDur + 0.008,
          kind: 'affricate',
          bpLow: spec.bp[0] * consFreqScale,
          bpHigh: spec.bp[1] * consFreqScale,
          peak1: burstPeak1,
          peak2: burstPeak2,
          bw1: (spec.bw ? spec.bw[0] : 320) * consFreqScale,
          bw2: (spec.bw ? spec.bw[1] : 540) * consFreqScale,
          hpStages: spec.hpStages ?? 1,
          softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
          ampRel: spec.fricAmp * consAmpMul,
          attackMs: 2.2,
          crestFrac: 0.22,
          endFloor: 0.10,
        });
      }
      const isPalatalizedLabial = iniCode === 'p_i';
      const tAspMid = tRel + (tVoi - tRel) * 0.48;
      pushKnot(tRel + burstDur * 0.65, {
        f0: f0Start * 1.025,
        av: 0.0,
        ah: spec.ahLevel,
        rd: 1.52,
        formants: locusForm,
      });
      pushKnot(tAspMid, {
        f0: f0Start * 1.022,
        av: 0.0,
        ah: spec.ahLevel * 0.92,
        rd: 1.46,
        formants: blendFormants(locusForm, firstVForm, isPalatalizedLabial ? 0.22 : 0.34),
      });
      pushKnot(tVoi - 0.003, {
        f0: f0Start * 1.02,
        av: 0.0,
        ah: spec.ahLevel * 0.58,
        rd: 1.34,
        formants: blendFormants(locusForm, firstVForm, isPalatalizedLabial ? 0.42 : 0.56),
      });

      landmarks.push(tClStart, tRel, tVoi);
      addEvent(tRel, '除阻', `${phoneLabel} 除阻`);
      addEvent(tVoi, '浊音起振', `${phoneLabel} 送气结束 / 浊音起振`);

      addPhone(tRel, tVoi, phoneLabel, 'aspiration');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'aspiration',
        hint: '除阻冲直条 → 送气结束 / 元音起振',
      });
      tSylAudibleStart = tRel;
      tVoicingOnset = tVoi;
      onsetF0Boost = 1.026;
    } else if (spec.type === 'affricate_unasp') {
      const clDur = scaleConsDur(spec.closureSec * (isConnectedPhrase && !tok.isPhraseInitial ? 0.90 : 1.0));
      const burstDur = scaleConsDur(spec.burstSec);
      const fricDur = Math.max(0.018, scaleConsDur(spec.fricSec) + votBiasSec * 0.35);
      const tClStart = cursor;
      const tRel = tClStart + clDur;
      const tVoi = tRel + burstDur + fricDur;

      stopClosures.push({ start: tClStart, end: tRel });
      pushKnot(tClStart + 0.002, { f0: f0Start, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel - 0.002, { f0: f0Start * 1.02, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(Math.max(tRel + 0.006, tVoi - 0.012), {
        f0: f0Start * 1.02,
        av: 0.0,
        ah: 0.14 * consAmpMul,
        rd: 1.18,
        formants: blendFormants(locusForm, firstVForm, 0.16),
      });
      pushKnot(tVoi - 0.002, {
        f0: f0Start * 1.02,
        av: 0.0,
        ah: 0.10 * consAmpMul,
        rd: spec.onsetRd,
        formants: blendFormants(locusForm, firstVForm, 0.30),
      });

      consonants.push({
        start: tRel,
        end: tVoi + 0.006,
        kind: 'affricate',
        useJetModel: true,
        manner: 'affricate_unasp',
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
        peak1: spec.peaks[0] * consFreqScale,
        peak2: spec.peaks[1] * consFreqScale,
        peak1End: coartPeak1End,
        peak2End: coartPeak2End,
        glideStart: 0.34,
        bw1: (spec.bw ? spec.bw[0] : 640) * consFreqScale,
        bw2: (spec.bw ? spec.bw[1] : 1020) * consFreqScale,
        w1: spec.w1 ?? 0.46,
        w2: spec.w2 ?? 0.30,
        jetMix: spec.jetMix ?? 0.28,
        jetLow: spec.jetLow ? spec.jetLow * consFreqScale : undefined,
        jetShelfDb: spec.jetShelfDb ?? 2.2,
        earDipDb: spec.earDipDb ?? -2.6,
        hpStages: spec.hpStages ?? 2,
        lpStages: spec.lpStages ?? 1,
        softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
        ampRel: spec.fricAmp * consAmpMul,
        attackMs: 1.5,
        crestFrac: 0.22,
        endFloor: 0.12,
      });

      landmarks.push(tClStart, tRel, tVoi);
      addEvent(tRel, '除阻', `${phoneLabel} 除阻`);
      addEvent(tVoi, '摩擦结束', `${phoneLabel} 摩擦结束 / 浊音起振`);

      addPhone(tRel, tVoi, phoneLabel, 'affricate_release');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'affricate_release',
        hint: '除阻冲直条 → 摩擦结束 / 元音起振',
      });
      tSylAudibleStart = tRel;
      tVoicingOnset = tVoi;
      onsetF0Boost = 1.020;
    } else if (spec.type === 'affricate_asp') {
      const clDur = scaleConsDur(spec.closureSec);
      const burstDur = scaleConsDur(spec.burstSec);
      const fricDur = scaleConsDur(spec.fricSec);
      const aspDur = Math.max(0.016, scaleConsDur(spec.aspSec) + votBiasSec);
      const tClStart = cursor;
      const tRel = tClStart + clDur;
      const tFricEnd = tRel + burstDur + fricDur;
      const tVoi = tFricEnd + aspDur;

      stopClosures.push({ start: tClStart, end: tRel });
      pushKnot(tClStart + 0.002, { f0: f0Start, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel - 0.002, { f0: f0Start * 1.025, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      pushKnot(tRel + (burstDur + fricDur) * 0.55, {
        f0: f0Start * 1.022,
        av: 0.0,
        ah: spec.ahLevel * 0.28 * consAmpMul,
        rd: 1.44,
        formants: locusForm,
      });
      pushKnot(tFricEnd, {
        f0: f0Start * 1.02,
        av: 0.0,
        ah: spec.ahLevel * consAmpMul,
        rd: 1.50,
        formants: blendFormants(locusForm, firstVForm, 0.26),
      });
      pushKnot(tVoi - 0.003, {
        f0: f0Start * 1.02,
        av: 0.0,
        ah: spec.ahLevel * 0.46 * consAmpMul,
        rd: 1.32,
        formants: blendFormants(locusForm, firstVForm, 0.58),
      });

      const consEnd = tVoi + 0.006;
      const holdFrac = clamp((tFricEnd - tRel) / Math.max(0.015, consEnd - tRel), 0.46, 0.74);

      consonants.push({
        start: tRel,
        end: consEnd,
        kind: 'affricate',
        useJetModel: true,
        manner: 'affricate_asp',
        holdFrac,
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
        peak1: spec.peaks[0] * consFreqScale,
        peak2: spec.peaks[1] * consFreqScale,
        peak1End: coartPeak1End,
        peak2End: coartPeak2End,
        glideStart: 0.30,
        bw1: (spec.bw ? spec.bw[0] : 660) * consFreqScale,
        bw2: (spec.bw ? spec.bw[1] : 1050) * consFreqScale,
        w1: spec.w1 ?? 0.46,
        w2: spec.w2 ?? 0.30,
        jetMix: spec.jetMix ?? 0.28,
        jetLow: spec.jetLow ? spec.jetLow * consFreqScale : undefined,
        jetShelfDb: spec.jetShelfDb ?? 2.2,
        earDipDb: spec.earDipDb ?? -2.8,
        hpStages: spec.hpStages ?? 2,
        lpStages: spec.lpStages ?? 1,
        softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
        ampRel: spec.fricAmp * consAmpMul,
        attackMs: 1.5,
        endFloor: 0.20,
      });

      landmarks.push(tClStart, tRel, tFricEnd, tVoi);
      addEvent(tRel, '除阻', `${phoneLabel} 除阻`);
      addEvent(tFricEnd, '摩擦结束', `${phoneLabel} 摩擦转送气`);
      addEvent(tVoi, '浊音起振', `${phoneLabel} 浊音起振`);

      addPhone(tRel, tVoi, phoneLabel, 'aspiration');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'aspiration',
        hint: '除阻冲直条 → 摩擦送气结束 / 元音起振',
      });
      tSylAudibleStart = tRel;
      tVoicingOnset = tVoi;
      onsetF0Boost = 1.024;
    } else if (spec.type === 'fricative') {
      const isSibFric = spec.label === 's' || spec.label === 'sh' || spec.label === 'x';
      const isLabiodental = tok.initial === 'f';
      const fricDur = scaleConsDur(spec.fricSec);
      const tStart = cursor;
      const tEnd = tStart + fricDur;
      const ahRel = spec.ahRelease ?? 0.10;

      anchorSilenceBefore(tStart, locusForm);
      pushKnot(tStart + 0.003, { f0: f0Start, av: 0.0, ah: 0.0, rd: spec.onsetRd, formants: locusForm });
      if (isSibFric) {
        pushKnot(Math.max(tStart + 0.010, tEnd - 0.022), {
          f0: f0Start * 1.012,
          av: 0.0,
          ah: 0.16 * consAmpMul,
          rd: 1.24,
          formants: blendFormants(locusForm, firstVForm, 0.15),
        });
      } else {
        pushKnot(tEnd - 0.014, {
          f0: f0Start * 1.01,
          av: 0.0,
          ah: 0.0,
          rd: spec.onsetRd,
          formants: blendFormants(locusForm, firstVForm, 0.15),
        });
      }
      pushKnot(tEnd - 0.003, {
        f0: f0Start * 1.018,
        av: 0.0,
        ah: isSibFric ? 0.14 * consAmpMul : ahRel,
        rd: spec.onsetRd,
        formants: blendFormants(locusForm, firstVForm, isSibFric ? 0.34 : 0.28),
      });

      const preOverlap = isSibFric && prevEndedVoiced ? 0.010 : 0.0;
      consonants.push({
        start: Math.max(0.0, tStart - preOverlap),
        end: tEnd + (isSibFric ? 0.011 : 0.008),
        kind: 'fricative',
        useJetModel: isSibFric,
        manner: isSibFric ? 'fricative_sib' : undefined,
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
        peak1: spec.peaks[0] * consFreqScale,
        peak2: spec.peaks[1] * consFreqScale,
        peak1End: coartPeak1End,
        peak2End: coartPeak2End,
        glideStart: 0.42,
        bw1: (spec.bw ? spec.bw[0] : 380) * consFreqScale,
        bw2: (spec.bw ? spec.bw[1] : 680) * consFreqScale,
        w1: spec.w1,
        w2: spec.w2,
        jetMix: spec.jetMix,
        jetLow: spec.jetLow ? spec.jetLow * consFreqScale : undefined,
        jetShelfDb: spec.jetShelfDb,
        earDipDb: spec.earDipDb,
        hpStages: spec.hpStages ?? 2,
        lpStages: spec.lpStages ?? (isSibFric ? 1 : 2),
        softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
        ampRel: spec.fricAmp * consAmpMul,
        attackMs: isSibFric ? (prevEndedVoiced ? 20 : 28) : (isLabiodental ? 22 : 18),
        releaseMs: isSibFric ? 23 : (isLabiodental ? 20 : 16),
      });

      landmarks.push(tStart, tEnd);
      addEvent(tEnd, '摩擦结束', `${phoneLabel} 摩擦结束 / 浊音起振`);
      addPhone(tStart, tEnd, phoneLabel, 'fricative');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'fricative',
        hint: '高频擦音起 → 擦音结束 / 元音起振',
      });
      tSylAudibleStart = tStart;
      tVoicingOnset = tEnd;
      onsetF0Boost = 1.018;
    } else if (spec.type === 'glottal_fric') {
      const fricDur = scaleConsDur(spec.fricSec);
      const tStart = cursor;
      const tEnd = tStart + fricDur;
      const intervocalic = prevEndedVoiced;

      anchorSilenceBefore(tStart, locusForm);
      if (intervocalic) {
        landmarks.push(tStart);
        pushKnot(tStart + 0.005, {
          f0: f0Start * 0.99,
          av: 0.0,
          ah: spec.ahLevel * 0.85,
          rd: 1.75,
          formants: locusForm,
        });
        pushKnot(tStart + fricDur * 0.52, {
          f0: f0Start,
          av: 0.0,
          ah: spec.ahLevel * 1.08,
          rd: 1.80,
          formants: blendFormants(locusForm, firstVForm, 0.35),
        });
        pushKnot(tEnd - 0.004, {
          f0: f0Start * 1.008,
          av: 0.05,
          ah: spec.ahLevel * 0.68,
          rd: 1.52,
          formants: blendFormants(locusForm, firstVForm, 0.62),
        });
      } else {
        pushKnot(tStart + 0.008, {
          f0: f0Start,
          av: 0.0,
          ah: spec.ahLevel * 0.85,
          rd: 1.52,
          formants: locusForm,
        });
        pushKnot(tStart + fricDur * 0.52, {
          f0: f0Start,
          av: 0.0,
          ah: spec.ahLevel,
          rd: 1.48,
          formants: blendFormants(locusForm, firstVForm, 0.32),
        });
        pushKnot(tEnd - 0.005, {
          f0: f0Start * 1.01,
          av: 0.0,
          ah: spec.ahLevel * 0.68,
          rd: 1.36,
          formants: blendFormants(locusForm, firstVForm, 0.58),
        });
        landmarks.push(tStart);
      }

      consonants.push({
        start: tStart,
        end: tEnd + 0.006,
        kind: 'fricative',
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        peak1: spec.peaks[0] * consFreqScale,
        peak2: spec.peaks[1] * consFreqScale,
        peak1End: firstVForm[1],
        peak2End: firstVForm[2],
        glideStart: 0.28,
        bw1: (spec.bw ? spec.bw[0] : 420) * consFreqScale,
        bw2: (spec.bw ? spec.bw[1] : 740) * consFreqScale,
        hpStages: 1,
        softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
        voiceMod: 0.0,
        ampRel: spec.fricAmp * consAmpMul * (intervocalic ? 0.92 : 1.0),
        attackMs: 24,
        releaseMs: 22,
      });

      landmarks.push(tEnd);
      addEvent(tEnd, '摩擦结束', `${phoneLabel} 擦音结束`);
      addPhone(tStart, tEnd, phoneLabel, 'fricative');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'fricative',
        hint: '舌根气流擦音起 → 元音共振峰亮起',
      });
      tSylAudibleStart = tStart;
      tVoicingOnset = tEnd;
      onsetF0Boost = 1.010;
    } else if (spec.type === 'nasal') {
      const nasalHoldMul = isNeutral ? 0.74 : (tok.isPhraseInitial ? 1.06 : 0.94);
      const holdDur = scaleDur(spec.holdSec * nasalHoldMul);
      const tStart = cursor;
      const tRel = tStart + holdDur;
      const nz = spec.nasZeroHz * consFreqScale;
      const sonScale = isNeutral ? 0.65 : 1.0;

      anchorSilenceBefore(tStart, locusForm);
      pushKnot(tStart + 0.006, {
        f0: f0Start * (prevEndedVoiced ? 0.985 : 0.965),
        av: spec.holdAv * sonScale * (prevEndedVoiced ? 0.80 : 0.86),
        rd: baseRd + 0.16,
        wNas: spec.wNas,
        nasZeroHz: nz,
        formants: locusForm,
      });
      pushKnot(tStart + holdDur * 0.52, {
        f0: f0Start * 0.988,
        av: spec.holdAv * sonScale * 1.02,
        rd: baseRd + 0.10,
        wNas: spec.wNas,
        nasZeroHz: nz,
        formants: locusForm,
      });
      pushKnot(tRel - 0.005, {
        f0: f0Start * 0.995,
        av: spec.holdAv * sonScale * 0.98,
        rd: baseRd + 0.08,
        wNas: spec.wNas * 0.84,
        nasZeroHz: nz,
        formants: blendFormants(locusForm, firstVForm, 0.22),
      });

      if (!prevEndedVoiced) landmarks.push(tStart);
      addEvent(tRel, '浊音起振', `${phoneLabel} 声韵交界`);
      addPhone(tStart, tRel, phoneLabel, 'sonorant_initial');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'sonorant_initial',
        hint: '低频鼻音杠起 → 元音能量骤增',
      });
      tSylAudibleStart = tStart;
      tVoicingOnset = tRel;
    } else if (spec.type === 'lateral') {
      const holdDur = scaleConsDur(spec.holdSec);
      const tStart = cursor;
      const tRel = tStart + holdDur;
      const sonScale = isNeutral ? 0.66 : 1.0;

      anchorSilenceBefore(tStart, locusForm);
      pushKnot(tStart + 0.006, {
        f0: f0Start * (prevEndedVoiced ? 0.99 : 0.97),
        av: spec.holdAv * sonScale,
        rd: spec.onsetRd,
        wLat: spec.wLat,
        formants: locusForm,
      });
      pushKnot(tRel - 0.004, {
        f0: f0Start,
        av: spec.holdAv * sonScale * 1.02,
        rd: spec.onsetRd - 0.04,
        wLat: spec.wLat,
        formants: locusForm,
      });

      if (!prevEndedVoiced) landmarks.push(tStart);
      landmarks.push(tRel);
      addEvent(tRel, '浊音起振', `${phoneLabel} 舌尖释放`);
      addPhone(tStart, tRel, phoneLabel, 'sonorant_initial');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'sonorant_initial',
        hint: '边音共振杠起 → 舌尖释放进入元音',
      });
      tSylAudibleStart = tStart;
      tVoicingOnset = tRel;
    } else if (spec.type === 'approximant') {
      const holdDur = scaleConsDur(spec.holdSec);
      const tStart = cursor;
      const tRel = tStart + holdDur;
      const sonScale = isNeutral ? 0.68 : 1.0;
      const rLocus = [
        locusForm[0],
        0.72 * locusForm[1] + 0.28 * firstVForm[1],
        locusForm[2],
        locusForm[3],
      ];

      anchorSilenceBefore(tStart, rLocus);
      pushKnot(tStart + 0.006, {
        f0: f0Start * 0.975,
        av: spec.holdAv * sonScale * 0.88,
        ah: spec.ahLevel ?? 0.05,
        rd: baseRd + 0.08,
        formants: rLocus,
      });
      pushKnot(tRel - 0.004, {
        f0: f0Start,
        av: spec.holdAv * sonScale * 1.06,
        ah: (spec.ahLevel ?? 0.05) * 0.6,
        rd: baseRd + 0.02,
        formants: blendFormants(rLocus, firstVForm, 0.28),
      });
      const rTailOverlap = tok.final === 'i' ? 0.022 : 0.016;
      consonants.push({
        start: tStart,
        end: tRel + rTailOverlap,
        kind: 'fricative',
        useJetModel: true,
        manner: 'approximant_r',
        bpLow: spec.bp[0] * consFreqScale,
        bpHigh: spec.bp[1] * consFreqScale,
        zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
        peak1: spec.peaks[0] * consFreqScale,
        peak2: spec.peaks[1] * consFreqScale,
        peak1End: Math.max(1600 * consFreqScale, firstVForm[2]),
        peak2End: firstVForm[3],
        glideStart: 0.35,
        bw1: (spec.bw ? spec.bw[0] : 600) * consFreqScale,
        bw2: (spec.bw ? spec.bw[1] : 920) * consFreqScale,
        w1: spec.w1 ?? 0.54,
        w2: spec.w2 ?? 0.26,
        jetMix: spec.jetMix ?? 0.20,
        jetLow: spec.jetLow ? spec.jetLow * consFreqScale : undefined,
        jetShelfDb: spec.jetShelfDb ?? -1.8,
        earDipDb: spec.earDipDb ?? -2.4,
        hpStages: 2,
        lpStages: 2,
        softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
        voiceMod: spec.voiceMod ?? 0.88,
        ampRel: spec.fricAmp * consAmpMul,
        attackMs: 22,
        releaseMs: 28,
      });

      if (!prevEndedVoiced) landmarks.push(tStart);
      addEvent(tRel, '浊音起振', `${phoneLabel} 声韵交界`);
      addPhone(tStart, tRel, phoneLabel, 'sonorant_initial');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'sonorant_initial',
        hint: '卷舌浊擦/通音起 → 稳定元音共振峰',
      });
      tSylAudibleStart = tStart;
      tVoicingOnset = tRel;
    } else if (spec.type === 'glide') {
      const isHomorganic =
        (tok.initial === 'y' && (tok.final === 'i' || tok.final === 'in' || tok.final === 'ing' || tok.final === 'v' || tok.final === 'vn')) ||
        (tok.initial === 'w' && tok.final === 'u');
      const holdDur = scaleDur(isHomorganic ? spec.holdSec * 0.82 : spec.holdSec);
      const tStart = cursor;
      const tRel = tStart + holdDur;
      const sonScale = isNeutral ? 0.66 : 1.0;

      anchorSilenceBefore(tStart, locusForm);
      const onsetDipAv = prevEndedVoiced ? 0.34 : (isHomorganic ? 0.56 : spec.holdAv * 0.85);
      pushKnot(tStart + 0.006, {
        f0: f0Start * 0.985,
        av: onsetDipAv * sonScale,
        rd: baseRd + (prevEndedVoiced ? 0.22 : 0.10),
        wNas: 0.0,
        formants: locusForm,
      });
      pushKnot(tRel - 0.006, {
        f0: f0Start,
        av: (isHomorganic ? 0.80 : spec.holdAv * 1.15) * sonScale,
        rd: baseRd + 0.04,
        wNas: 0.0,
        formants: blendFormants(locusForm, firstVForm, 0.35),
      });

      if (!prevEndedVoiced) landmarks.push(tStart);
      addPhone(tStart, tRel, phoneLabel, 'sonorant_initial');
      targetGuideSegments.push({
        label: phoneLabel,
        pinyinPart: tok.initial,
        role: 'sonorant_initial',
        hint: '声母半元音滑音起 → 稳定元音共振峰',
      });
      tSylAudibleStart = tStart;
      tVoicingOnset = tRel;
    } else {
      const gapDur = prevHadNasalCoda || prevEndedVoiced ? scaleDur(0.040) : 0.008;
      const tStart = cursor;
      const tVoi = tStart + gapDur;
      if (gapDur > 0.015) {
        pushKnot(tStart + gapDur * 0.42, {
          f0: f0Start * 0.96,
          av: 0.04,
          rd: baseRd + 0.42,
          ah: 0.03,
          wNas: 0.0,
          formants: blendFormants(prevFormants, firstVForm, 0.55),
        });
        pushKnot(tVoi - 0.004, {
          f0: f0Start * 0.99,
          av: 0.18,
          rd: baseRd + 0.20,
          ah: 0.02,
          wNas: 0.0,
          formants: firstVForm,
        });
      } else {
        anchorSilenceBefore(tVoi, firstVForm);
        landmarks.push(tVoi);
      }
      tSylAudibleStart = tVoi;
      tVoicingOnset = tVoi;
    }

    // ---------------------------------------------------------------------
    // B. Vowel Nucleus / Continuous Diphthong Trajectory + Locus Transitions
    // ---------------------------------------------------------------------
    const tRhymeEnd = tVoicingOnset + rhymeDur;
    const codaFrac = coda === 'ng' ? 0.37 : 0.32;
    const codaMin = coda === 'ng' ? 0.078 : 0.068;
    const codaDur = coda ? Math.max(codaMin / speed, rhymeDur * codaFrac) : 0.0;
    const tVowelEnd = tRhymeEnd - codaDur;
    const vowelDur = Math.max(0.055, tVowelEnd - tVoicingOnset);

    let fixedTotal = 0.0;
    let flexWeight = 0.0;
    for (const sg of segs) {
      if (sg.fixedSec) fixedTotal += Math.min(sg.fixedSec / speed, vowelDur * 0.34);
      else flexWeight += sg.w;
    }
    const remDur = Math.max(0.02, vowelDur - fixedTotal);

    const segIntervals = [];
    let vCursor = tVoicingOnset;
    for (let sIdx = 0; sIdx < segs.length; sIdx++) {
      const sg = segs[sIdx];
      const dur = sg.fixedSec
        ? Math.min(sg.fixedSec / speed, vowelDur * 0.34)
        : (remDur * sg.w) / Math.max(1e-6, flexWeight);
      const cFrac = sIdx === 0 && segs.length > 1 && !tok.initial ? 0.56 : 0.45;
      segIntervals.push({ v: sg.v, start: vCursor, end: vCursor + dur, center: vCursor + cFrac * dur });
      vCursor += dur;
    }

    // Smooth continuous cosine interpolation across diphthong/triphthong targets
    // PLUS audible consonant-to-vowel onset locus transition & vowel-to-consonant anticipation!
    const locusWeight = spec.locusWeight ?? 0.55;
    const transDur = Math.min(vowelDur * 0.46, scaleDur(spec.transSec ?? 0.040));
    const anticDur = !coda && nextLocusForm ? Math.min(vowelDur * 0.28, 0.034 / speed) : 0.0;
    const codaTargetForm = coda ? getVowelFormants(coda === 'ng' ? 'ng_coda' : 'n_coda', false) : null;

    const sampleBaseVowelAt = (t) => {
      if (segIntervals.length === 1) return getVowelFormants(segIntervals[0].v);
      if (t <= segIntervals[0].center) return getVowelFormants(segIntervals[0].v);
      const lastIdx = segIntervals.length - 1;
      if (t >= segIntervals[lastIdx].center) return getVowelFormants(segIntervals[lastIdx].v);
      for (let i = 0; i < lastIdx; i++) {
        const c0 = segIntervals[i].center;
        const c1 = segIntervals[i + 1].center;
        if (t >= c0 && t <= c1) {
          const u = (t - c0) / Math.max(1e-4, c1 - c0);
          const w = 0.5 - 0.5 * Math.cos(Math.PI * u);
          return blendFormants(getVowelFormants(segIntervals[i].v), getVowelFormants(segIntervals[i + 1].v), w);
        }
      }
      return firstVForm;
    };

    const sampleVowelFormantsAt = (t) => {
      let f = sampleBaseVowelAt(t);
      const dtOn = t - tVoicingOnset;
      if (dtOn < transDur && locusWeight > 0.01 && spec.locus) {
        const u = clamp(dtOn / Math.max(1e-4, transDur), 0.0, 1.0);
        // F1 rises slightly faster (jaw/oral opening) than tongue-body F2/F3
        const wLocusF1 = locusWeight * Math.pow(1.0 - u, 1.75);
        const wLocusF23 = locusWeight * Math.pow(1.0 - u, 1.35);
        f = [
          f[0] * (1.0 - wLocusF1) + locusForm[0] * wLocusF1,
          f[1] * (1.0 - wLocusF23) + locusForm[1] * wLocusF23,
          f[2] * (1.0 - wLocusF23) + locusForm[2] * wLocusF23,
          f[3] * (1.0 - wLocusF23) + locusForm[3] * wLocusF23,
        ];
      }
      const dtEnd = tVowelEnd - t;
      if (codaTargetForm) {
        const codaTransDur = Math.min(vowelDur * 0.42, 0.058 / speed);
        if (dtEnd < codaTransDur) {
          const u = 1.0 - clamp(dtEnd / codaTransDur, 0.0, 1.0);
          const wCoda = 0.42 * (0.5 - 0.5 * Math.cos(Math.PI * u));
          f = blendFormants(f, codaTargetForm, wCoda);
        }
      } else if (anticDur > 0.005 && dtEnd < anticDur && nextLocusForm) {
        const u = 1.0 - clamp(dtEnd / anticDur, 0.0, 1.0);
        const wAntic = 0.28 * (0.5 - 0.5 * Math.cos(Math.PI * u));
        f = blendFormants(f, nextLocusForm, wAntic);
      }
      return f;
    };

    // Expressive prosodic syllable amplitude contour (foot stress/unstress + soft neutral tone)
    const footStress =
      tok.surfaceTone === 5
        ? 0.35
        : tok.isPhraseFinal
          ? 0.90
          : tok.footRole === 'foot_ini'
            ? 0.96
            : tok.footRole === 'foot_fin'
              ? 0.91
              : 0.88;
    const avPeak = footStress;
    const isNasalInitial = spec.type === 'nasal';
    const iniNasZero = isNasalInitial ? spec.nasZeroHz * consFreqScale : nasZeroN;
    const needsCleanEnd = !hasNextInPhrase || nextStartsVoiceless;
    const numVKnots = 8;
    for (let k = 0; k <= numVKnots; k++) {
      const frac = k / numVKnots;
      const tK = tVoicingOnset + frac * vowelDur;
      const uRhyme = clamp((tK - tVoicingOnset) / Math.max(1e-4, rhymeDur), 0, 1);
      const tc = evalToneContour(
        tok.surfaceTone,
        uRhyme,
        prevTone,
        tok.phrasePos,
        tok.downstepLevel,
        tok.isPhraseFinal,
        prevEndSt,
        tok.phraseLen
      );

      const dtOnset = tK - tVoicingOnset;
      const microBoost = dtOnset < 0.024 ? 1.0 + (onsetF0Boost - 1.0) * (1.0 - dtOnset / 0.024) : 1.0;
      const f0K = f0FromSt(tc.st) * microBoost;

      // Continuous Kurowski-Blumstein velopharyngeal carryover across labial/alveolar release (eliminates [b] percept!)
      const carryNas = isNasalInitial && dtOnset < 0.062
        ? 0.78 * Math.pow(1.0 - dtOnset / 0.062, 1.65)
        : 0.0;
      const preNas = coda && frac > 0.62 ? Math.pow((frac - 0.62) / 0.38, 1.25) * 0.42 : 0.0;
      const wNasK = Math.max(carryNas, preNas);
      const nasZ = carryNas > preNas ? iniNasZero : (coda === 'ng' ? nasZeroNg : nasZeroN);

      // Natural human teardrop/bell vocal envelope (blooms around u=0.30, gently relaxes toward offset)
      const rise = 1.0 - (isNasalInitial ? 0.26 : 0.36) * Math.exp(-frac / (isNasalInitial ? 0.18 : 0.14));
      const relax = frac > 0.34 ? 1.0 - (coda ? 0.14 : 0.28) * Math.pow((frac - 0.34) / 0.66, 1.35) : 1.0;
      const toneTailDrop = tok.surfaceTone === 4 ? 1.0 - 0.18 * Math.pow(frac, 1.5) : 1.0;
      let avK = avPeak * rise * relax * toneTailDrop;
      let ahK = 0.0;
      if (k === 0) {
        const softStart = spec.type === 'glottal_stop' || spec.type === 'stop_asp' || spec.type === 'affricate_asp' || spec.type === 'fricative' || spec.type === 'glottal_fric';
        avK = isNasalInitial ? Math.min(avPeak * 0.84, spec.holdAv * 1.04) : avPeak * (softStart ? 0.52 : 0.66);
      } else if (k === numVKnots && !coda) {
        if (needsCleanEnd) {
          const taperDt = Math.min(hasNextInPhrase ? 0.018 : 0.028, vowelDur * 0.20);
          const tTaper = tK - taperDt;
          pushKnot(tTaper, {
            f0: f0K,
            av: avPeak * (hasNextInPhrase ? 0.44 : 0.36),
            rd: baseRd + tc.rdMod + (hasNextInPhrase ? 0.12 : 0.28),
            ah: hasNextInPhrase ? 0.0 : 0.07,
            wNas: 0.0,
            nasZeroHz: nasZ,
            allowNasalBias: true,
            wLat: 0.0,
            creak: tc.creak,
            formants: sampleVowelFormantsAt(tTaper),
          });
          avK = 0.0;
          ahK = hasNextInPhrase ? 0.0 : 0.05;
        } else {
          avK = avPeak * 0.48;
        }
      }

      const f0EffortRd = -0.05 * ((tc.st || 0.0) / 3.0);
      const rdK =
        k === 0 && (spec.type.startsWith('stop') || spec.type.startsWith('affricate'))
          ? Math.max(spec.onsetRd, baseRd - 0.18)
          : baseRd + tc.rdMod + f0EffortRd + (frac > 0.72 ? 0.08 * ((frac - 0.72) / 0.28) : 0.0) + (k === numVKnots && !hasNextInPhrase ? 0.24 : 0.0);

      pushKnot(tK, {
        f0: f0K,
        av: avK,
        rd: rdK,
        ah: ahK,
        wNas: wNasK,
        nasZeroHz: nasZ,
        allowNasalBias: !needsCleanEnd || k < numVKnots,
        wLat: 0.0,
        creak: tc.creak,
        formants: sampleVowelFormantsAt(tK),
      });
    }

    const vowelIpa = getVowelPhoneIpa(tok.initial, tok.final);
    const rawVowelPinyin = (
      coda ? tok.final.slice(0, tok.final.length - coda.length) || segs[0].v : tok.final
    ).replace(/v/g, 'ü');
    addPhone(tVoicingOnset, tVowelEnd, vowelIpa, 'vowel');
    targetGuideSegments.push({
      label: vowelIpa,
      pinyinPart: rawVowelPinyin,
      role: 'vowel',
      hint: coda ? '元音首条周期竖纹 → 高频变暗转入鼻尾' : '元音首条周期竖纹 → 尾音结束',
    });

    // Nasal Coda (n / ŋ)
    if (coda) {
      const codaIpa = coda === 'ng' ? 'ŋ' : 'n';
      const codaKey = coda === 'ng' ? 'ng_coda' : 'n_coda';
      const codaForm = getVowelFormants(codaKey, false);
      const nasZ = coda === 'ng' ? nasZeroNg : nasZeroN;

      addEvent(tVowelEnd, '鼻音起', `${codaIpa} 鼻韵尾起`);

      const tcMid = evalToneContour(
        tok.surfaceTone,
        0.78,
        prevTone,
        tok.phrasePos,
        tok.downstepLevel,
        tok.isPhraseFinal,
        prevEndSt,
        tok.phraseLen
      );
      const tcEnd = evalToneContour(
        tok.surfaceTone,
        0.98,
        prevTone,
        tok.phrasePos,
        tok.downstepLevel,
        tok.isPhraseFinal,
        prevEndSt,
        tok.phraseLen
      );

      pushKnot(tVowelEnd + 0.014, {
        f0: f0FromSt(tcMid.st),
        av: avPeak * 0.55,
        rd: baseRd + tcMid.rdMod + 0.12,
        wNas: 0.88,
        nasZeroHz: nasZ,
        allowNasalBias: true,
        creak: tcMid.creak,
        formants: blendFormants(sampleVowelFormantsAt(tVowelEnd), codaForm, 0.68),
      });
      pushKnot(tRhymeEnd - 0.016, {
        f0: f0FromSt(tcEnd.st),
        av: needsCleanEnd ? avPeak * 0.25 : avPeak * 0.32,
        rd: baseRd + tcEnd.rdMod + 0.22,
        wNas: 0.90,
        nasZeroHz: nasZ,
        allowNasalBias: true,
        creak: tcEnd.creak,
        formants: codaForm,
      });

      if (needsCleanEnd) {
        pushKnot(tRhymeEnd, {
          f0: f0FromSt(tcEnd.st),
          av: 0.0,
          ah: 0.0,
          rd: baseRd + tcEnd.rdMod + 0.20,
          wNas: 0.0,
          nasZeroHz: nasZ,
          formants: codaForm,
        });
      } else if (nextIsZeroInitial) {
        pushKnot(tRhymeEnd + 0.008, {
          f0: f0FromSt(tcEnd.st),
          av: 0.04,
          rd: 1.48,
          wNas: 0.0,
          nasZeroHz: nasZ,
          formants: codaForm,
        });
      }

      addPhone(tVowelEnd, tRhymeEnd, codaIpa, 'coda_nasal');
      targetGuideSegments.push({
        label: codaIpa,
        pinyinPart: coda,
        role: 'coda_nasal',
        hint: '高频能量跌落 → 鼻韵尾收束',
      });
      addEvent(tRhymeEnd, '元音结束', `${tok.marked} 音节结束`);
      prevFormants = codaForm;
      prevEndSt = tcEnd.st;
    } else {
      const tcFinal = evalToneContour(
        tok.surfaceTone,
        1.0,
        prevTone,
        tok.phrasePos,
        tok.downstepLevel,
        tok.isPhraseFinal,
        prevEndSt,
        tok.phraseLen
      );
      addEvent(tRhymeEnd, '元音结束', `${tok.marked} 元音结束`);
      prevFormants = sampleVowelFormantsAt(tRhymeEnd);
      prevEndSt = tcFinal.st;
    }

    if (needsCleanEnd) {
      landmarks.push(tRhymeEnd);
    }

    syllablesGT.push({
      xmin: tSylAudibleStart,
      xmax: tRhymeEnd,
      text: tok.hanzi || tok.marked,
      pinyin: tok.marked,
      rawPinyin: tok.pinyin,
      tone: tok.tone,
      surfaceTone: tok.surfaceTone === 30 ? 3 : tok.surfaceTone,
    });

    if (!hasNextInPhrase) {
      pushKnot(tRhymeEnd + 0.006, {
        f0: f0Ref * 0.88,
        av: 0.0,
        ah: 0.0,
        rd: 1.48,
        wNas: 0.0,
        formants: prevFormants,
      });
    }

    cursor = tRhymeEnd;
    prevTone = tok.surfaceTone;
    prevEndedVoiced = true;
    prevHadNasalCoda = Boolean(coda);
  }

  const totalDuration = cursor + tailSil;
  pushKnot(totalDuration, {
    f0: f0Ref * 0.88,
    av: 0.0,
    ah: 0.0,
    rd: 1.48,
    wNas: 0.0,
    formants: prevFormants,
  });

  addPhone(cursor, totalDuration, '', 'silence');

  const fullSyllables = [];
  let sCur = 0.0;
  for (const sy of syllablesGT) {
    if (sy.xmin > sCur + 1e-4) {
      fullSyllables.push({ xmin: sCur, xmax: sy.xmin, text: '', pinyin: '', tone: 0 });
    }
    const xmin = fullSyllables.length > 0 ? fullSyllables[fullSyllables.length - 1].xmax : sy.xmin;
    fullSyllables.push({ ...sy, xmin });
    sCur = sy.xmax;
  }
  if (totalDuration > sCur + 1e-4) {
    fullSyllables.push({ xmin: sCur, xmax: totalDuration, text: '', pinyin: '', tone: 0 });
  }

  if (phonesGT.length > 0) {
    phonesGT[phonesGT.length - 1].xmax = totalDuration;
  }
  if (fullSyllables.length > 0) {
    fullSyllables[fullSyllables.length - 1].xmax = totalDuration;
  }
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
    ruleSummary: '静音与塞音闭塞留空，只需切出以上各音段的起止边界（清塞音从除阻冲直条开始）',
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
      lang: 'zh',
      voice,
      f0Ref,
      vtScale,
      speed,
      toneSandhi,
      syllableCount: syllablesGT.length,
    },
  };
}

// Standardized prefixed & uniform aliases for subpath and barrel consumers
export const MANDARIN_VOWEL_FORMANTS = VOWEL_FORMANTS;
export const MANDARIN_CONSONANT_SPECS_FEMALE = CONSONANT_SPECS_FEMALE;
export const PRESETS = MANDARIN_PRESETS;
export const MANDARIN_PRACTICE_BANK = PRACTICE_BANK;
export const compileUtterance = compileMandarinUtterance;
