/**
 * klatt-lf-synth/frontends/ipa — Universal IPA Vowel & Consonant Klatt-LF Acoustic Map (v0.5.0)
 *
 * Provides:
 *  1. 36-vowel female 1.0x reference formant & bandwidth truth table (`IPA_VOWEL_TABLE_FEMALE`:
 *     32 standard/Sinological/Japanese monophthongs + 4 apical sibilant vowels `ɿ, ʅ, ʮ, ʯ`),
 *     scaled across all 6 `PhoneticsVoice` profiles via Fant non-uniform male ratios
 *     `[0.865, 0.848, 0.868, 0.858]` (with `0.89` F2 retention on back rounded `u, o`).
 *  2. 74-consonant cross-linguistic place/manner acoustic specification table
 *     (`IPA_CONSONANT_TABLE_FEMALE`) covering bilabial through glottal places, trills, taps,
 *     alveolo-palatals, uvulars, pharyngeals, and prenasalized stops.
 *  3. Four-way laryngeal VOT & phonation state machine (`[p]` short-lag, `[pʰ]` long-lag
 *     homorganic cascade aspiration, `[b]` neck-wall voice bar, `[bʱ]` slack/breathy voiced
 *     aspiration) and 12 orthogonal IPA diacritic/secondary-articulation operators.
 */
import { resolveVoiceProfile } from '../../dsp.js';
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const dbToLin = (db) => Math.pow(10.0, db / 20.0);
export function blendIpaFormants(a, b, wB) {
    const w = clamp(wB, 0.0, 1.0);
    const wA = 1.0 - w;
    return [
        a[0] * wA + b[0] * w,
        a[1] * wA + b[1] * w,
        a[2] * wA + b[2] * w,
        a[3] * wA + b[3] * w,
    ];
}
function freezeVowelTable(entries) {
    const out = {};
    for (const [k, v] of Object.entries(entries)) {
        out[k] = Object.freeze({
            f: Object.freeze([...v.f]),
            bw: Object.freeze([...v.bw]),
        });
    }
    return Object.freeze(out);
}
// ---------------------------------------------------------------------------
// 1. Universal IPA 36-Vowel Female 1.0x Reference Formant & Bandwidth Table
// ---------------------------------------------------------------------------
export const IPA_VOWEL_TABLE_FEMALE = freezeVowelTable({
    // Close (high) vowels
    i: { f: [300, 2810, 3480, 4215], bw: [68, 98, 152, 220] },
    y: { f: [308, 2140, 2480, 3900], bw: [70, 102, 146, 216] },
    ɨ: { f: [326, 1780, 2860, 4030], bw: [70, 102, 148, 218] },
    ʉ: { f: [330, 1480, 2620, 3940], bw: [70, 100, 146, 216] },
    ɯ: { f: [342, 1280, 2740, 3980], bw: [72, 104, 148, 218] },
    'ɯᵝ': { f: [338, 1445, 2775, 3990], bw: [70, 102, 148, 218] },
    u: { f: [335, 785, 2680, 3955], bw: [70, 96, 146, 216] },
    // Near-close (lax high) vowels
    ɪ: { f: [435, 2220, 2980, 4090], bw: [74, 102, 150, 220] },
    ʏ: { f: [440, 1790, 2560, 3930], bw: [74, 104, 148, 218] },
    ʊ: { f: [455, 1060, 2720, 3975], bw: [74, 100, 148, 218] },
    // Close-mid & Sinological mid vowels
    e: { f: [470, 2420, 3120, 4145], bw: [74, 102, 150, 220] },
    ᴇ: { f: [548, 2250, 3040, 4120], bw: [76, 104, 150, 220] },
    ø: { f: [475, 1840, 2540, 3935], bw: [75, 104, 148, 218] },
    ɘ: { f: [478, 1660, 2820, 4010], bw: [75, 104, 148, 218] },
    ɵ: { f: [482, 1360, 2640, 3950], bw: [75, 102, 146, 218] },
    ɤ: { f: [485, 1340, 2850, 4030], bw: [76, 104, 148, 220] },
    o: { f: [480, 885, 2760, 3980], bw: [74, 98, 148, 218] },
    // Central schwa & rhotacized schwa
    ə: { f: [515, 1560, 2760, 3980], bw: [76, 104, 148, 220] },
    ɚ: { f: [495, 1445, 1785, 3660], bw: [76, 106, 156, 222] },
    // Open-mid vowels
    ɛ: { f: [625, 2080, 2950, 4090], bw: [78, 104, 150, 222] },
    œ: { f: [630, 1670, 2580, 3950], bw: [78, 106, 148, 220] },
    ɜ: { f: [618, 1580, 2810, 4015], bw: [78, 106, 148, 220] },
    ɞ: { f: [622, 1330, 2640, 3960], bw: [78, 104, 148, 218] },
    ʌ: { f: [640, 1320, 2830, 4025], bw: [80, 106, 150, 220] },
    ɔ: { f: [630, 965, 2770, 3990], bw: [78, 102, 148, 220] },
    // Near-open & open (low) vowels
    æ: { f: [815, 1930, 2910, 4080], bw: [82, 106, 152, 222] },
    a: { f: [845, 1680, 3040, 4135], bw: [84, 106, 152, 224] },
    ɶ: { f: [835, 1460, 2710, 3985], bw: [84, 106, 150, 222] },
    ɐ: { f: [755, 1540, 2860, 4045], bw: [80, 106, 150, 222] },
    ᴀ: { f: [860, 1490, 3000, 4120], bw: [84, 106, 152, 224] },
    ɑ: { f: [855, 1220, 2820, 4040], bw: [84, 108, 150, 222] },
    ɒ: { f: [775, 1030, 2760, 3995], bw: [82, 104, 148, 220] },
    // Sinological apical sibilant vowels (dental / retroflex × unrounded / rounded)
    ɿ: { f: [338, 1680, 3280, 4200], bw: [72, 104, 154, 222] },
    ʅ: { f: [368, 1930, 2470, 3880], bw: [74, 106, 150, 218] },
    ʮ: { f: [342, 1340, 2820, 3980], bw: [72, 102, 148, 218] },
    ʯ: { f: [372, 1490, 2240, 3820], bw: [74, 104, 146, 216] },
});
const VOWEL_ALIASES = Object.freeze({
    'ɜ˞': 'ɚ',
    'ə˞': 'ɚ',
    ä: 'ᴀ',
    'e̞': 'ᴇ',
    'ɯ̽': 'ɯᵝ',
});
function normalizeVowelBase(base) {
    if (Object.hasOwn(IPA_VOWEL_TABLE_FEMALE, base))
        return base;
    if (Object.hasOwn(VOWEL_ALIASES, base))
        return VOWEL_ALIASES[base];
    const stripped = base.replace(/[\u0300-\u036F\u1DC0-\u1DFF]/g, '');
    if (Object.hasOwn(IPA_VOWEL_TABLE_FEMALE, stripped))
        return stripped;
    return 'ə';
}
/**
 * Resolves a vowel (or vocalic offglide) segment into speaker-scaled formants, bandwidths,
 * pole-zero nasalization, and LF glottal source parameters, applying all 12 diacritic operators.
 */
export function resolveIpaVowelTarget(seg, voice = 'female', vtScale = 1.0) {
    const profile = resolveVoiceProfile(voice);
    const normBase = normalizeVowelBase(seg.base);
    const entry = IPA_VOWEL_TABLE_FEMALE[normBase] ?? IPA_VOWEL_TABLE_FEMALE.a;
    const mods = seg.modifiers;
    let [f1, f2, f3, f4] = entry.f;
    let [b1, b2, b3, b4] = entry.bw;
    // 1. Secondary articulation & place diacritics in canonical female 1.0x Hz space
    if (mods.centralized) {
        f1 = 0.68 * f1 + 0.32 * 515.0;
        f2 = 0.68 * f2 + 0.32 * 1560.0;
        f3 = 0.68 * f3 + 0.32 * 2760.0;
    }
    if (mods.advanced) {
        f2 += 140.0;
        f3 += 45.0;
    }
    if (mods.retracted) {
        f2 -= 140.0;
        f3 -= 40.0;
    }
    if (mods.dental) {
        f2 = 0.85 * f2 + 0.15 * 1760.0;
    }
    if (mods.labialized) {
        // Lip protrusion & rounding lengthens front orifice -> lowers F2 & F3
        f2 = Math.min(f2 * 0.83, 0.72 * f2 + 0.28 * 860.0);
        f3 *= 0.90;
    }
    if (mods.palatalized) {
        // High-front tongue body gesture -> raises F2 toward 2450 Hz
        if (f2 < 2450.0) {
            f2 = f2 + 0.62 * (2450.0 - f2);
        }
        f3 = Math.max(f3, 0.75 * f3 + 0.25 * 3180.0);
    }
    if (mods.velarized) {
        // Dorsal backing toward soft palate -> lowers F2 toward 1050 Hz
        f1 += 28.0;
        f2 = f2 > 1050.0 ? 0.64 * 1050.0 + 0.36 * f2 : f2 * 0.94;
    }
    if (mods.pharyngealized) {
        // Pharyngeal root constriction -> raises F1, depresses F2
        f1 = Math.min(895.0, f1 + 115.0);
        f2 = f2 > 1080.0 ? 0.52 * f2 + 0.48 * 1080.0 : f2 * 0.93;
    }
    if (mods.rhotic || seg.base === 'ɜ˞' || seg.base === 'ə˞') {
        // Sublingual/postalveolar retroflexion -> pulls F3 sharply down toward 1710 Hz
        f3 = Math.min(f3, 0.86 * 1710.0 + 0.14 * Math.min(f3, 2050.0));
        f4 = Math.min(f4, 3660.0);
    }
    if (mods.nasalized) {
        // Authentic Romance/French nasal vowel opening: prevents [ɔ̃, ɛ̃, œ̃] from sounding muffled like [u/e]
        if (normBase === 'ɛ' || normBase === 'œ' || normBase === 'e' || normBase === 'ø') {
            f1 = Math.min(760.0, f1 + 48.0);
            f2 *= 0.94;
        }
        else if (normBase === 'ɔ' || normBase === 'o') {
            f1 = Math.max(f1, 615.0);
            f2 = Math.min(f2, 940.0);
        }
    }
    // Enforce strict monotonic formant separation before tract scaling
    f1 = clamp(f1, 225.0, 940.0);
    f2 = clamp(f2, Math.max(620.0, f1 + 185.0), 3150.0);
    f3 = clamp(f3, Math.max(1520.0, f2 + 210.0), 3780.0);
    f4 = clamp(f4, Math.max(3250.0, f3 + 320.0), 4550.0);
    // 2. Fant non-uniform male pharynx/oral scaling + 6-voice profile + vtScale
    const isBackRounded = (normBase === 'u' || normBase === 'o') && !mods.palatalized;
    const gMale = profile.gender === 'male'
        ? [0.865, isBackRounded ? 0.89 : 0.848, 0.868, 0.858]
        : [1.0, 1.0, 1.0, 1.0];
    const invVt = 1.0 / clamp(Number.isFinite(vtScale) ? vtScale : 1.0, 0.70, 1.40);
    const formants = [
        f1 * gMale[0] * invVt * profile.formantScale[0],
        f2 * gMale[1] * invVt * profile.formantScale[1],
        f3 * gMale[2] * invVt * profile.formantScale[2],
        f4 * gMale[3] * invVt * profile.formantScale[3],
    ];
    // 3. Bandwidth damping & phonation / nasalization operators
    if (mods.nasalized) {
        b1 += 26.0;
        b2 += 14.0;
    }
    if (mods.breathy || mods.voiceless) {
        b1 += 42.0;
        b2 += 18.0;
    }
    const bwGender = profile.gender === 'male' ? 0.91 : 1.0;
    const bandwidths = [
        b1 * bwGender * profile.bwScale[0],
        b2 * bwGender * profile.bwScale[1],
        b3 * bwGender * profile.bwScale[2],
        b4 * bwGender * profile.bwScale[3],
    ];
    let rdDelta = 0.0;
    let ahMin = 0.0;
    let creakMin = 0.0;
    if (mods.breathy) {
        rdDelta += 0.54;
        ahMin = Math.max(ahMin, 0.54);
    }
    if (mods.voiceless) {
        rdDelta += 0.60;
        ahMin = Math.max(ahMin, 0.62);
    }
    if (mods.creaky) {
        creakMin = 0.58;
        rdDelta -= 0.16;
    }
    // Adaptive nasal anti-formant placed cleanly above F1 so oral vowel openness stays unmistakable
    const rawNasZeroFem = mods.nasalized
        ? clamp(f1 * 1.38, 680.0, Math.min(1080.0, Math.max(900.0, 0.52 * (f1 + f2))))
        : 480.0;
    const nasScale = (profile.gender === 'male' ? 0.90 : 1.0) * invVt * profile.formantScale[0];
    return {
        formants,
        bandwidths,
        wNas: mods.nasalized ? 0.28 : 0.0,
        nasZeroHz: Math.round(rawNasZeroFem * nasScale),
        rdDelta,
        ahMin,
        creakMin,
        durationMul: clamp(Number.isFinite(mods.lengthMul) ? mods.lengthMul : 1.0, 0.35, 3.0),
    };
}
function makeSpec(base, seed) {
    const isVoiced = seed.voiced;
    const isStopOrAff = seed.category === 'stop' || seed.category === 'affricate';
    const isFricOrAff = seed.category === 'fricative' || seed.category === 'affricate';
    return Object.freeze({
        base,
        category: seed.category,
        voiced: isVoiced,
        phonation: seed.phonation ?? (isVoiced ? 'voiced' : 'modal'),
        closureSec: seed.closureSec ?? (isStopOrAff ? 0.045 : 0.0),
        burstSec: seed.burstSec ?? (seed.category === 'stop' ? 0.007 : seed.category === 'affricate' ? 0.006 : 0.0),
        fricSec: seed.fricSec ?? (seed.category === 'fricative' ? 0.088 : seed.category === 'affricate' ? 0.040 : 0.0),
        votSec: seed.votSec ?? (isStopOrAff ? (isVoiced ? 0.008 : 0.015) : 0.0),
        holdSec: seed.holdSec ?? (isStopOrAff || seed.category === 'fricative' ? 0.0 : 0.062),
        transSec: seed.transSec ?? 0.038,
        locus: Object.freeze([...seed.locus]),
        locusWeight: seed.locusWeight ?? 0.68,
        voicedStop: seed.voicedStop ?? (isVoiced && isStopOrAff ? 0.88 : 0.0),
        voiceBarAv: seed.voiceBarAv ?? (isVoiced && isStopOrAff ? 0.38 : 0.0),
        holdAv: seed.holdAv ?? (isVoiced && !isStopOrAff ? 0.70 : 0.0),
        ahLevel: seed.ahLevel ?? (isVoiced ? 0.04 : 0.14),
        onsetRdDelta: seed.onsetRdDelta ?? (isVoiced ? -0.04 : 0.0),
        f0PerturbSt: seed.f0PerturbSt ?? (isVoiced ? -0.35 : 0.26),
        wNas: seed.wNas ?? (seed.category === 'nasal' ? 0.90 : 0.0),
        nasZeroHz: seed.nasZeroHz ?? 480,
        wLat: seed.wLat ?? 0.0,
        trillRateHz: seed.trillRateHz ?? (seed.category === 'trill' ? 26.0 : 0.0),
        burstAmp: seed.burstAmp ?? (seed.category === 'stop' ? (isVoiced ? 0.22 : 0.36) : seed.category === 'affricate' ? 0.44 : 0.0),
        fricAmp: seed.fricAmp ?? (isFricOrAff ? 0.14 : 0.0),
        voiceMod: seed.voiceMod ?? (isVoiced ? 0.82 : 0.0),
        useJetModel: seed.useJetModel ?? false,
        bpLow: seed.bpLow ?? 1200,
        bpHigh: seed.bpHigh ?? 6800,
        ...(seed.zeroHz !== undefined ? { zeroHz: seed.zeroHz } : {}),
        peak1: seed.peak1 ?? 2800,
        peak2: seed.peak2 ?? 4800,
        bw1: seed.bw1 ?? 460,
        bw2: seed.bw2 ?? 780,
        w1: seed.w1 ?? 0.45,
        w2: seed.w2 ?? 0.32,
        jetMix: seed.jetMix ?? 0.28,
        ...(seed.jetLow !== undefined ? { jetLow: seed.jetLow } : {}),
        ...(seed.jetShelfDb !== undefined ? { jetShelfDb: seed.jetShelfDb } : {}),
        ...(seed.earDipDb !== undefined ? { earDipDb: seed.earDipDb } : {}),
        hpStages: seed.hpStages ?? 1,
        lpStages: seed.lpStages ?? 1,
        softLpHz: seed.softLpHz ?? 7200,
        stepMix: seed.stepMix ?? 0.24,
    });
}
const RAW_CONSONANT_LIST = [
    // =========================================================================
    // Bilabial: [p, b, m, ɸ, β, ʙ]
    // =========================================================================
    makeSpec('p', {
        category: 'stop',
        voiced: false,
        closureSec: 0.050,
        burstSec: 0.008,
        votSec: 0.012,
        locus: [240, 980, 2520, 3880],
        locusWeight: 0.66,
        bpLow: 300,
        bpHigh: 2250,
        peak1: 680,
        peak2: 1460,
        bw1: 360,
        bw2: 620,
        hpStages: 1,
        softLpHz: 2550,
        stepMix: 0.30,
        burstAmp: 0.24,
        transSec: 0.034,
    }),
    makeSpec('b', {
        category: 'stop',
        voiced: true,
        closureSec: 0.048,
        burstSec: 0.007,
        votSec: 0.008,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        locus: [235, 980, 2520, 3880],
        locusWeight: 0.66,
        bpLow: 280,
        bpHigh: 2100,
        peak1: 640,
        peak2: 1400,
        bw1: 360,
        bw2: 600,
        hpStages: 1,
        softLpHz: 2400,
        stepMix: 0.26,
        burstAmp: 0.16,
        transSec: 0.032,
    }),
    makeSpec('m', {
        category: 'nasal',
        voiced: true,
        holdSec: 0.072,
        holdAv: 0.75,
        wNas: 0.86,
        nasZeroHz: 780,
        locus: [280, 1120, 2540, 3920],
        locusWeight: 0.52,
        transSec: 0.040,
    }),
    makeSpec('ɸ', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.084,
        ahLevel: 0.16,
        useJetModel: false,
        locus: [295, 960, 2540, 3910],
        locusWeight: 0.66,
        bpLow: 620,
        bpHigh: 4100,
        peak1: 1180,
        peak2: 2650,
        bw1: 960,
        bw2: 1600,
        hpStages: 1,
        lpStages: 2,
        softLpHz: 4200,
        fricAmp: dbToLin(-24.2),
        transSec: 0.040,
    }),
    makeSpec('β', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.064,
        holdSec: 0.064,
        holdAv: 0.64,
        useJetModel: false,
        locus: [275, 950, 2530, 3900],
        locusWeight: 0.66,
        bpLow: 580,
        bpHigh: 3800,
        peak1: 1120,
        peak2: 2500,
        bw1: 940,
        bw2: 1550,
        hpStages: 1,
        lpStages: 2,
        softLpHz: 3900,
        voiceMod: 0.84,
        fricAmp: dbToLin(-26.0),
        transSec: 0.038,
    }),
    makeSpec('ʙ', {
        category: 'trill',
        voiced: true,
        holdSec: 0.100,
        holdAv: 0.78,
        voicedStop: 0.38,
        trillRateHz: 26.0,
        locus: [295, 960, 2540, 3900],
        locusWeight: 0.64,
        bpLow: 520,
        bpHigh: 2600,
        peak1: 820,
        peak2: 1750,
        softLpHz: 2900,
        burstAmp: 0.025,
        transSec: 0.030,
    }),
    // =========================================================================
    // Labiodental: [f, v, ʋ]
    // =========================================================================
    makeSpec('f', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.088,
        ahLevel: 0.12,
        useJetModel: true,
        locus: [300, 1100, 2560, 3920],
        locusWeight: 0.68,
        bpLow: 920,
        bpHigh: 5200,
        peak1: 1520,
        peak2: 3450,
        bw1: 1100,
        bw2: 1800,
        w1: 0.38,
        w2: 0.26,
        jetMix: 0.38,
        jetLow: 1120,
        jetShelfDb: -2.0,
        earDipDb: -2.4,
        hpStages: 1,
        lpStages: 2,
        softLpHz: 5200,
        fricAmp: dbToLin(-23.2),
        transSec: 0.042,
    }),
    makeSpec('v', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.068,
        holdSec: 0.068,
        holdAv: 0.62,
        useJetModel: true,
        locus: [275, 1080, 2550, 3900],
        locusWeight: 0.68,
        bpLow: 900,
        bpHigh: 4850,
        peak1: 1480,
        peak2: 3250,
        bw1: 1080,
        bw2: 1750,
        w1: 0.38,
        w2: 0.24,
        jetMix: 0.38,
        jetLow: 1080,
        jetShelfDb: -2.2,
        earDipDb: -2.4,
        hpStages: 1,
        lpStages: 2,
        softLpHz: 4900,
        voiceMod: 0.85,
        fricAmp: dbToLin(-24.8),
        transSec: 0.040,
    }),
    makeSpec('ʋ', {
        category: 'glide',
        voiced: true,
        holdSec: 0.052,
        holdAv: 0.74,
        locus: [315, 1080, 2520, 3910],
        locusWeight: 0.56,
        transSec: 0.036,
    }),
    // =========================================================================
    // Dental / Alveolar: [θ, ð, t, d, n, l, ɬ, ɮ, s, z, ts, dz, ɾ, r]
    // =========================================================================
    makeSpec('θ', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.088,
        ahLevel: 0.12,
        useJetModel: true,
        locus: [312, 1785, 2875, 4030],
        locusWeight: 0.72,
        bpLow: 1150,
        bpHigh: 6500,
        peak1: 1880,
        peak2: 4250,
        bw1: 1700,
        bw2: 2700,
        w1: 0.28,
        w2: 0.20,
        jetMix: 0.06,
        jetLow: 1550,
        jetShelfDb: -3.0,
        earDipDb: -3.2,
        hpStages: 1,
        lpStages: 2,
        softLpHz: 6400,
        fricAmp: dbToLin(-26.5),
        transSec: 0.042,
    }),
    makeSpec('ð', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.058,
        holdSec: 0.058,
        holdAv: 0.64,
        useJetModel: true,
        locus: [285, 1770, 2865, 4020],
        locusWeight: 0.72,
        bpLow: 1150,
        bpHigh: 6400,
        peak1: 1820,
        peak2: 4100,
        bw1: 1350,
        bw2: 2200,
        w1: 0.34,
        w2: 0.22,
        jetMix: 0.38,
        jetLow: 1500,
        jetShelfDb: -1.8,
        earDipDb: -3.0,
        hpStages: 1,
        lpStages: 2,
        softLpHz: 6500,
        voiceMod: 0.85,
        fricAmp: dbToLin(-27.0),
        transSec: 0.040,
    }),
    makeSpec('t', {
        category: 'stop',
        voiced: false,
        closureSec: 0.046,
        burstSec: 0.007,
        votSec: 0.014,
        locus: [265, 1980, 3020, 4080],
        locusWeight: 0.72,
        bpLow: 2150,
        bpHigh: 7200,
        peak1: 3750,
        peak2: 5500,
        bw1: 410,
        bw2: 720,
        hpStages: 2,
        softLpHz: 7600,
        stepMix: 0.22,
        burstAmp: 0.38,
        transSec: 0.040,
    }),
    makeSpec('d', {
        category: 'stop',
        voiced: true,
        closureSec: 0.044,
        burstSec: 0.0065,
        votSec: 0.009,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        locus: [248, 1960, 3000, 4060],
        locusWeight: 0.74,
        bpLow: 1950,
        bpHigh: 6500,
        peak1: 3420,
        peak2: 5050,
        bw1: 420,
        bw2: 720,
        hpStages: 2,
        softLpHz: 6900,
        stepMix: 0.22,
        burstAmp: 0.23,
        transSec: 0.038,
    }),
    makeSpec('n', {
        category: 'nasal',
        voiced: true,
        holdSec: 0.068,
        holdAv: 0.72,
        wNas: 0.90,
        nasZeroHz: 1480,
        locus: [305, 1860, 2940, 4060],
        locusWeight: 0.58,
        transSec: 0.034,
    }),
    makeSpec('l', {
        category: 'liquid',
        voiced: true,
        holdSec: 0.064,
        holdAv: 0.62,
        wLat: 0.88,
        locus: [305, 1560, 3040, 4100],
        locusWeight: 0.66,
        transSec: 0.036,
    }),
    makeSpec('ɬ', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.094,
        wLat: 0.76,
        useJetModel: true,
        locus: [315, 1680, 2980, 4080],
        locusWeight: 0.66,
        bpLow: 1850,
        bpHigh: 6900,
        zeroHz: 2150,
        peak1: 3050,
        peak2: 4950,
        bw1: 780,
        bw2: 1200,
        w1: 0.46,
        w2: 0.32,
        jetMix: 0.24,
        jetLow: 2350,
        jetShelfDb: -0.6,
        earDipDb: -2.8,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 7300,
        fricAmp: dbToLin(-17.8),
        transSec: 0.038,
    }),
    makeSpec('ɮ', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.074,
        holdSec: 0.074,
        holdAv: 0.56,
        wLat: 0.76,
        useJetModel: true,
        locus: [295, 1660, 2960, 4060],
        locusWeight: 0.66,
        bpLow: 1800,
        bpHigh: 6600,
        zeroHz: 2100,
        peak1: 2950,
        peak2: 4750,
        bw1: 780,
        bw2: 1200,
        w1: 0.46,
        w2: 0.32,
        jetMix: 0.24,
        jetLow: 2250,
        jetShelfDb: -0.8,
        earDipDb: -2.8,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 7000,
        voiceMod: 0.84,
        fricAmp: dbToLin(-19.5),
        transSec: 0.038,
    }),
    makeSpec('s', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.100,
        useJetModel: true,
        locus: [312, 1740, 3100, 4150],
        locusWeight: 0.62,
        bpLow: 4800,
        bpHigh: 10600,
        zeroHz: 3750,
        peak1: 6850,
        peak2: 8950,
        bw1: 1050,
        bw2: 1450,
        w1: 0.45,
        w2: 0.32,
        jetMix: 0.30,
        jetLow: 5400,
        jetShelfDb: 2.2,
        earDipDb: -2.5,
        hpStages: 2,
        lpStages: 1,
        softLpHz: 11000,
        fricAmp: dbToLin(-15.5),
        transSec: 0.036,
    }),
    makeSpec('z', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.076,
        holdSec: 0.076,
        holdAv: 0.60,
        ahLevel: 0.02,
        useJetModel: true,
        locus: [286, 1720, 3080, 4130],
        locusWeight: 0.62,
        bpLow: 4500,
        bpHigh: 10200,
        zeroHz: 3550,
        peak1: 6550,
        peak2: 8650,
        bw1: 1050,
        bw2: 1450,
        w1: 0.45,
        w2: 0.32,
        jetMix: 0.28,
        jetLow: 5100,
        jetShelfDb: 1.2,
        earDipDb: -2.5,
        hpStages: 2,
        lpStages: 1,
        softLpHz: 10600,
        voiceMod: 0.86,
        fricAmp: dbToLin(-20.8),
        transSec: 0.034,
    }),
    makeSpec('ts', {
        category: 'affricate',
        voiced: false,
        closureSec: 0.046,
        burstSec: 0.006,
        fricSec: 0.036,
        votSec: 0.011,
        useJetModel: true,
        locus: [308, 1680, 3160, 4170],
        locusWeight: 0.66,
        bpLow: 5100,
        bpHigh: 10800,
        zeroHz: 3950,
        peak1: 7050,
        peak2: 9100,
        bw1: 1020,
        bw2: 1420,
        w1: 0.45,
        w2: 0.32,
        jetMix: 0.29,
        jetLow: 5750,
        jetShelfDb: 2.6,
        earDipDb: -2.6,
        hpStages: 2,
        lpStages: 1,
        softLpHz: 11200,
        burstAmp: 0.48,
        fricAmp: dbToLin(-12.4),
        transSec: 0.036,
    }),
    makeSpec('dz', {
        category: 'affricate',
        voiced: true,
        closureSec: 0.044,
        burstSec: 0.0055,
        fricSec: 0.038,
        votSec: 0.008,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        useJetModel: true,
        locus: [284, 1660, 3120, 4140],
        locusWeight: 0.68,
        bpLow: 4700,
        bpHigh: 10300,
        zeroHz: 3650,
        peak1: 6650,
        peak2: 8750,
        bw1: 1020,
        bw2: 1420,
        w1: 0.45,
        w2: 0.32,
        jetMix: 0.29,
        jetLow: 5250,
        jetShelfDb: 1.8,
        earDipDb: -2.6,
        hpStages: 2,
        lpStages: 1,
        softLpHz: 10600,
        voiceMod: 0.84,
        burstAmp: 0.28,
        fricAmp: dbToLin(-15.2),
        transSec: 0.036,
    }),
    makeSpec('ɾ', {
        category: 'tap',
        voiced: true,
        holdSec: 0.028,
        holdAv: 0.72,
        voicedStop: 0.65,
        ahLevel: 0.0,
        locus: [340, 1720, 2580, 3980],
        locusWeight: 0.72,
        bpLow: 1800,
        bpHigh: 5200,
        peak1: 3100,
        peak2: 4650,
        softLpHz: 5600,
        burstSec: 0.004,
        burstAmp: 0.035,
        transSec: 0.018,
    }),
    makeSpec('r', {
        category: 'trill',
        voiced: true,
        holdSec: 0.108,
        holdAv: 0.82,
        voicedStop: 0.12,
        ahLevel: 0.0,
        trillRateHz: 28.5,
        locus: [340, 1720, 2580, 3980],
        locusWeight: 0.68,
        bpLow: 1800,
        bpHigh: 5200,
        peak1: 3050,
        peak2: 4650,
        softLpHz: 5800,
        burstSec: 0.004,
        burstAmp: 0.030,
        transSec: 0.026,
    }),
    // =========================================================================
    // Retroflex / Postalveolar: [ʈ, ɖ, ɳ, ɽ, ʂ, ʐ, ʈʂ, dʐ, ʃ, ʒ, tʃ, dʒ, ɹ, ɻ]
    // =========================================================================
    makeSpec('ʈ', {
        category: 'stop',
        voiced: false,
        closureSec: 0.046,
        burstSec: 0.007,
        votSec: 0.015,
        locus: [275, 1760, 2120, 3820],
        locusWeight: 0.74,
        bpLow: 1650,
        bpHigh: 5800,
        peak1: 2680,
        peak2: 4180,
        bw1: 390,
        bw2: 680,
        hpStages: 2,
        softLpHz: 6200,
        stepMix: 0.24,
        burstAmp: 0.38,
        transSec: 0.042,
    }),
    makeSpec('ɖ', {
        category: 'stop',
        voiced: true,
        closureSec: 0.044,
        burstSec: 0.0065,
        votSec: 0.009,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        locus: [255, 1740, 2100, 3800],
        locusWeight: 0.76,
        bpLow: 1550,
        bpHigh: 5400,
        peak1: 2560,
        peak2: 3980,
        bw1: 400,
        bw2: 680,
        hpStages: 2,
        softLpHz: 5800,
        stepMix: 0.24,
        burstAmp: 0.24,
        transSec: 0.040,
    }),
    makeSpec('ɳ', {
        category: 'nasal',
        voiced: true,
        holdSec: 0.070,
        holdAv: 0.72,
        wNas: 0.90,
        nasZeroHz: 1580,
        locus: [315, 1740, 2140, 3840],
        locusWeight: 0.62,
        transSec: 0.036,
    }),
    makeSpec('ɽ', {
        category: 'tap',
        voiced: true,
        holdSec: 0.028,
        holdAv: 0.72,
        voicedStop: 0.65,
        ahLevel: 0.0,
        locus: [340, 1660, 2060, 3800],
        locusWeight: 0.74,
        bpLow: 1600,
        bpHigh: 5000,
        peak1: 2520,
        peak2: 3920,
        softLpHz: 5400,
        burstSec: 0.004,
        burstAmp: 0.035,
        transSec: 0.020,
    }),
    makeSpec('ʂ', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.106,
        useJetModel: true,
        locus: [350, 1820, 2320, 3860],
        locusWeight: 0.68,
        bpLow: 2020,
        bpHigh: 6400,
        zeroHz: 1500,
        peak1: 2820,
        peak2: 4320,
        bw1: 700,
        bw2: 1080,
        w1: 0.52,
        w2: 0.28,
        jetMix: 0.24,
        jetLow: 2350,
        jetShelfDb: -1.0,
        earDipDb: -3.5,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 6900,
        fricAmp: dbToLin(-17.4),
        transSec: 0.042,
    }),
    makeSpec('ʐ', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.072,
        holdSec: 0.072,
        holdAv: 0.48,
        useJetModel: true,
        locus: [320, 1560, 1920, 3780],
        locusWeight: 0.66,
        bpLow: 2100,
        bpHigh: 5400,
        zeroHz: 1450,
        peak1: 2680,
        peak2: 3960,
        bw1: 660,
        bw2: 980,
        w1: 0.54,
        w2: 0.28,
        jetMix: 0.24,
        jetLow: 2300,
        jetShelfDb: -0.8,
        earDipDb: -2.6,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 5500,
        voiceMod: 0.86,
        fricAmp: dbToLin(-18.2),
        transSec: 0.034,
    }),
    makeSpec('ʈʂ', {
        category: 'affricate',
        voiced: false,
        closureSec: 0.047,
        burstSec: 0.006,
        fricSec: 0.032,
        votSec: 0.012,
        useJetModel: true,
        locus: [345, 1820, 2300, 3860],
        locusWeight: 0.70,
        bpLow: 2000,
        bpHigh: 6300,
        zeroHz: 1480,
        peak1: 2760,
        peak2: 4220,
        bw1: 680,
        bw2: 1060,
        w1: 0.54,
        w2: 0.26,
        jetMix: 0.24,
        jetLow: 2300,
        jetShelfDb: -1.2,
        earDipDb: -3.5,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 6800,
        burstAmp: 0.50,
        fricAmp: dbToLin(-12.4),
        transSec: 0.044,
    }),
    makeSpec('dʐ', {
        category: 'affricate',
        voiced: true,
        closureSec: 0.044,
        burstSec: 0.0055,
        fricSec: 0.036,
        votSec: 0.009,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        useJetModel: true,
        locus: [315, 1780, 2260, 3840],
        locusWeight: 0.72,
        bpLow: 1950,
        bpHigh: 6100,
        zeroHz: 1460,
        peak1: 2700,
        peak2: 4120,
        bw1: 680,
        bw2: 1060,
        w1: 0.54,
        w2: 0.26,
        jetMix: 0.24,
        jetLow: 2250,
        jetShelfDb: -1.2,
        earDipDb: -3.4,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 6500,
        voiceMod: 0.84,
        burstAmp: 0.28,
        fricAmp: dbToLin(-15.6),
        transSec: 0.042,
    }),
    makeSpec('ʃ', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.102,
        useJetModel: true,
        locus: [318, 2020, 2560, 3940],
        locusWeight: 0.62,
        bpLow: 2080,
        bpHigh: 7200,
        zeroHz: 1580,
        peak1: 2940,
        peak2: 4650,
        bw1: 720,
        bw2: 1100,
        w1: 0.48,
        w2: 0.32,
        jetMix: 0.28,
        jetLow: 2420,
        jetShelfDb: 0.2,
        earDipDb: -3.2,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 7600,
        fricAmp: dbToLin(-16.2),
        transSec: 0.040,
    }),
    makeSpec('ʒ', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.074,
        holdSec: 0.074,
        holdAv: 0.62,
        ahLevel: 0.02,
        useJetModel: true,
        locus: [290, 1990, 2540, 3920],
        locusWeight: 0.64,
        bpLow: 2000,
        bpHigh: 6900,
        zeroHz: 1540,
        peak1: 2860,
        peak2: 4520,
        bw1: 720,
        bw2: 1100,
        w1: 0.48,
        w2: 0.32,
        jetMix: 0.26,
        jetLow: 2360,
        jetShelfDb: 0.0,
        earDipDb: -3.2,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 7300,
        voiceMod: 0.86,
        fricAmp: dbToLin(-20.2),
        transSec: 0.036,
    }),
    makeSpec('tʃ', {
        category: 'affricate',
        voiced: false,
        closureSec: 0.047,
        burstSec: 0.006,
        fricSec: 0.044,
        votSec: 0.012,
        useJetModel: true,
        locus: [318, 2020, 2540, 3930],
        locusWeight: 0.62,
        bpLow: 2050,
        bpHigh: 7000,
        zeroHz: 1560,
        peak1: 2880,
        peak2: 4580,
        bw1: 700,
        bw2: 1080,
        w1: 0.48,
        w2: 0.32,
        jetMix: 0.28,
        jetLow: 2400,
        jetShelfDb: 0.4,
        earDipDb: -3.2,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 7500,
        burstAmp: 0.48,
        fricAmp: dbToLin(-13.4),
        transSec: 0.040,
    }),
    makeSpec('dʒ', {
        category: 'affricate',
        voiced: true,
        closureSec: 0.044,
        burstSec: 0.0055,
        fricSec: 0.046,
        votSec: 0.009,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        useJetModel: true,
        locus: [286, 2000, 2520, 3910],
        locusWeight: 0.66,
        bpLow: 2000,
        bpHigh: 6800,
        zeroHz: 1530,
        peak1: 2820,
        peak2: 4480,
        bw1: 720,
        bw2: 1100,
        w1: 0.48,
        w2: 0.32,
        jetMix: 0.28,
        jetLow: 2350,
        jetShelfDb: 0.0,
        earDipDb: -3.2,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 7200,
        voiceMod: 0.84,
        burstAmp: 0.28,
        fricAmp: dbToLin(-16.0),
        transSec: 0.040,
    }),
    makeSpec('ɹ', {
        category: 'liquid',
        voiced: true,
        holdSec: 0.058,
        holdAv: 0.72,
        locus: [345, 1220, 1705, 3610],
        locusWeight: 0.72,
        transSec: 0.042,
    }),
    makeSpec('ɻ', {
        category: 'liquid',
        voiced: true,
        holdSec: 0.058,
        holdAv: 0.72,
        locus: [340, 1420, 1690, 3640],
        locusWeight: 0.72,
        transSec: 0.042,
    }),
    // =========================================================================
    // Alveolo-palatal & Palatal: [ȶ, ȡ, ȵ, ȴ, c, ɟ, ɲ, ʎ, ç, ʝ, ɕ, ʑ, tɕ, dʑ, j, ɥ]
    // =========================================================================
    makeSpec('ȶ', {
        category: 'stop',
        voiced: false,
        closureSec: 0.046,
        burstSec: 0.007,
        votSec: 0.017,
        locus: [275, 2560, 3320, 4170],
        locusWeight: 0.74,
        bpLow: 2500,
        bpHigh: 7600,
        peak1: 3680,
        peak2: 5380,
        bw1: 420,
        bw2: 720,
        hpStages: 2,
        softLpHz: 7900,
        stepMix: 0.16,
        burstAmp: 0.37,
        transSec: 0.042,
    }),
    makeSpec('ȡ', {
        category: 'stop',
        voiced: true,
        closureSec: 0.044,
        burstSec: 0.0065,
        votSec: 0.009,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        locus: [255, 2540, 3300, 4150],
        locusWeight: 0.76,
        bpLow: 2300,
        bpHigh: 6900,
        peak1: 3480,
        peak2: 5080,
        bw1: 420,
        bw2: 720,
        hpStages: 2,
        softLpHz: 7200,
        stepMix: 0.16,
        burstAmp: 0.23,
        transSec: 0.040,
    }),
    makeSpec('ȵ', {
        category: 'nasal',
        voiced: true,
        holdSec: 0.070,
        holdAv: 0.72,
        wNas: 0.90,
        nasZeroHz: 1840,
        locus: [292, 2520, 3280, 4150],
        locusWeight: 0.64,
        transSec: 0.038,
    }),
    makeSpec('ȴ', {
        category: 'liquid',
        voiced: true,
        holdSec: 0.064,
        holdAv: 0.62,
        wLat: 0.86,
        locus: [300, 2380, 3220, 4140],
        locusWeight: 0.66,
        transSec: 0.038,
    }),
    makeSpec('c', {
        category: 'stop',
        voiced: false,
        closureSec: 0.046,
        burstSec: 0.008,
        votSec: 0.019,
        locus: [272, 2720, 3420, 4200],
        locusWeight: 0.76,
        bpLow: 2450,
        bpHigh: 7500,
        peak1: 3480,
        peak2: 5180,
        bw1: 380,
        bw2: 680,
        hpStages: 2,
        softLpHz: 7800,
        stepMix: 0.14,
        burstAmp: 0.38,
        transSec: 0.044,
    }),
    makeSpec('ɟ', {
        category: 'stop',
        voiced: true,
        closureSec: 0.044,
        burstSec: 0.007,
        votSec: 0.010,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        locus: [255, 2680, 3380, 4180],
        locusWeight: 0.78,
        bpLow: 2250,
        bpHigh: 6800,
        peak1: 3250,
        peak2: 4820,
        bw1: 380,
        bw2: 680,
        hpStages: 2,
        softLpHz: 7000,
        stepMix: 0.14,
        burstAmp: 0.24,
        transSec: 0.042,
    }),
    makeSpec('ɲ', {
        category: 'nasal',
        voiced: true,
        holdSec: 0.072,
        holdAv: 0.73,
        wNas: 0.90,
        nasZeroHz: 1960,
        locus: [288, 2680, 3380, 4180],
        locusWeight: 0.66,
        transSec: 0.040,
    }),
    makeSpec('ʎ', {
        category: 'liquid',
        voiced: true,
        holdSec: 0.066,
        holdAv: 0.64,
        wLat: 0.84,
        locus: [295, 2560, 3320, 4160],
        locusWeight: 0.68,
        transSec: 0.040,
    }),
    makeSpec('ç', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.096,
        useJetModel: true,
        locus: [290, 2720, 3420, 4200],
        locusWeight: 0.70,
        bpLow: 2650,
        bpHigh: 8200,
        zeroHz: 2100,
        peak1: 3850,
        peak2: 5850,
        bw1: 780,
        bw2: 1150,
        w1: 0.46,
        w2: 0.32,
        jetMix: 0.26,
        jetLow: 3150,
        jetShelfDb: 0.4,
        earDipDb: -3.2,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 8500,
        fricAmp: dbToLin(-17.2),
        transSec: 0.042,
    }),
    makeSpec('ʝ', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.074,
        holdSec: 0.074,
        holdAv: 0.60,
        useJetModel: true,
        locus: [278, 2700, 3400, 4190],
        locusWeight: 0.70,
        bpLow: 2500,
        bpHigh: 7800,
        zeroHz: 2050,
        peak1: 3700,
        peak2: 5600,
        bw1: 780,
        bw2: 1150,
        w1: 0.46,
        w2: 0.32,
        jetMix: 0.26,
        jetLow: 3000,
        jetShelfDb: 0.2,
        earDipDb: -3.2,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 8100,
        voiceMod: 0.85,
        fricAmp: dbToLin(-19.2),
        transSec: 0.040,
    }),
    makeSpec('ɕ', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.104,
        useJetModel: true,
        locus: [300, 2780, 3480, 4230],
        locusWeight: 0.68,
        bpLow: 3350,
        bpHigh: 8600,
        zeroHz: 2460,
        peak1: 4780,
        peak2: 6550,
        bw1: 840,
        bw2: 1200,
        w1: 0.44,
        w2: 0.32,
        jetMix: 0.28,
        jetLow: 4050,
        jetShelfDb: 0.8,
        earDipDb: -3.5,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 8900,
        fricAmp: dbToLin(-16.8),
        transSec: 0.042,
    }),
    makeSpec('ʑ', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.074,
        holdSec: 0.074,
        holdAv: 0.60,
        ahLevel: 0.02,
        useJetModel: true,
        locus: [284, 2740, 3440, 4200],
        locusWeight: 0.68,
        bpLow: 3200,
        bpHigh: 8300,
        zeroHz: 2380,
        peak1: 4620,
        peak2: 6350,
        bw1: 840,
        bw2: 1200,
        w1: 0.44,
        w2: 0.32,
        jetMix: 0.26,
        jetLow: 3900,
        jetShelfDb: 0.4,
        earDipDb: -3.4,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 8500,
        voiceMod: 0.86,
        fricAmp: dbToLin(-21.2),
        transSec: 0.036,
    }),
    makeSpec('tɕ', {
        category: 'affricate',
        voiced: false,
        closureSec: 0.047,
        burstSec: 0.006,
        fricSec: 0.032,
        votSec: 0.012,
        useJetModel: true,
        locus: [292, 2780, 3480, 4230],
        locusWeight: 0.72,
        bpLow: 3300,
        bpHigh: 8500,
        zeroHz: 2420,
        peak1: 4680,
        peak2: 6450,
        bw1: 820,
        bw2: 1180,
        w1: 0.46,
        w2: 0.32,
        jetMix: 0.26,
        jetLow: 3950,
        jetShelfDb: 0.6,
        earDipDb: -3.5,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 8800,
        burstAmp: 0.50,
        fricAmp: dbToLin(-12.4),
        transSec: 0.042,
    }),
    makeSpec('dʑ', {
        category: 'affricate',
        voiced: true,
        closureSec: 0.044,
        burstSec: 0.0055,
        fricSec: 0.038,
        votSec: 0.009,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        useJetModel: true,
        locus: [276, 2740, 3440, 4200],
        locusWeight: 0.74,
        bpLow: 3150,
        bpHigh: 8200,
        zeroHz: 2360,
        peak1: 4520,
        peak2: 6250,
        bw1: 820,
        bw2: 1180,
        w1: 0.46,
        w2: 0.32,
        jetMix: 0.26,
        jetLow: 3800,
        jetShelfDb: 0.4,
        earDipDb: -3.4,
        hpStages: 2,
        lpStages: 2,
        softLpHz: 8400,
        voiceMod: 0.84,
        burstAmp: 0.28,
        fricAmp: dbToLin(-15.4),
        transSec: 0.042,
    }),
    makeSpec('j', {
        category: 'glide',
        voiced: true,
        holdSec: 0.044,
        holdAv: 0.76,
        locus: [300, 2780, 3460, 4200],
        locusWeight: 0.58,
        transSec: 0.034,
    }),
    makeSpec('ɥ', {
        category: 'glide',
        voiced: true,
        holdSec: 0.062,
        holdAv: 0.78,
        ahLevel: 0.0,
        locus: [305, 2080, 2520, 3920],
        locusWeight: 0.72,
        transSec: 0.040,
    }),
    // =========================================================================
    // Velar: [k, ɡ, ŋ, x, ɣ, w, ɰ]
    // =========================================================================
    makeSpec('k', {
        category: 'stop',
        voiced: false,
        closureSec: 0.047,
        burstSec: 0.009,
        votSec: 0.020,
        locus: [280, 1740, 2240, 3960],
        locusWeight: 0.76,
        bpLow: 1020,
        bpHigh: 4500,
        peak1: 1720,
        peak2: 2960,
        bw1: 250,
        bw2: 480,
        hpStages: 1,
        softLpHz: 4800,
        stepMix: 0.32,
        burstAmp: 0.38,
        transSec: 0.046,
    }),
    makeSpec('ɡ', {
        category: 'stop',
        voiced: true,
        closureSec: 0.045,
        burstSec: 0.008,
        votSec: 0.011,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        locus: [256, 1720, 2220, 3940],
        locusWeight: 0.78,
        bpLow: 940,
        bpHigh: 4200,
        peak1: 1660,
        peak2: 2840,
        bw1: 250,
        bw2: 460,
        hpStages: 1,
        softLpHz: 4450,
        stepMix: 0.30,
        burstAmp: 0.24,
        transSec: 0.044,
    }),
    makeSpec('ŋ', {
        category: 'nasal',
        voiced: true,
        holdSec: 0.072,
        holdAv: 0.73,
        wNas: 0.90,
        nasZeroHz: 720,
        locus: [330, 1260, 2480, 3950],
        locusWeight: 0.62,
        transSec: 0.038,
    }),
    makeSpec('x', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.078,
        ahLevel: 0.30,
        useJetModel: false,
        locus: [420, 1460, 2660, 3980],
        locusWeight: 0.28,
        bpLow: 680,
        bpHigh: 2950,
        peak1: 1280,
        peak2: 2380,
        bw1: 620,
        bw2: 980,
        hpStages: 1,
        softLpHz: 3200,
        fricAmp: 0.022,
        transSec: 0.026,
    }),
    makeSpec('ɣ', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.066,
        holdSec: 0.066,
        holdAv: 0.64,
        ahLevel: 0.02,
        useJetModel: false,
        locus: [310, 1400, 2600, 3960],
        locusWeight: 0.58,
        bpLow: 820,
        bpHigh: 3600,
        peak1: 1400,
        peak2: 2620,
        bw1: 460,
        bw2: 820,
        hpStages: 1,
        softLpHz: 4000,
        voiceMod: 0.86,
        fricAmp: dbToLin(-23.5),
        transSec: 0.036,
    }),
    makeSpec('w', {
        category: 'glide',
        voiced: true,
        holdSec: 0.046,
        holdAv: 0.75,
        locus: [320, 740, 2660, 3940],
        locusWeight: 0.58,
        transSec: 0.034,
    }),
    makeSpec('ɰ', {
        category: 'glide',
        voiced: true,
        holdSec: 0.046,
        holdAv: 0.74,
        locus: [335, 1260, 2680, 3970],
        locusWeight: 0.56,
        transSec: 0.034,
    }),
    // =========================================================================
    // Uvular: [q, ɢ, ɴ, χ, ʁ, ʀ]
    // =========================================================================
    makeSpec('q', {
        category: 'stop',
        voiced: false,
        closureSec: 0.048,
        burstSec: 0.009,
        votSec: 0.022,
        locus: [395, 1080, 2680, 3940],
        locusWeight: 0.76,
        bpLow: 560,
        bpHigh: 3150,
        peak1: 960,
        peak2: 2120,
        bw1: 260,
        bw2: 520,
        hpStages: 1,
        softLpHz: 3450,
        stepMix: 0.36,
        burstAmp: 0.40,
        transSec: 0.046,
    }),
    makeSpec('ɢ', {
        category: 'stop',
        voiced: true,
        closureSec: 0.046,
        burstSec: 0.008,
        votSec: 0.012,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        locus: [375, 1080, 2660, 3930],
        locusWeight: 0.76,
        bpLow: 520,
        bpHigh: 2950,
        peak1: 920,
        peak2: 2040,
        bw1: 260,
        bw2: 500,
        hpStages: 1,
        softLpHz: 3250,
        stepMix: 0.34,
        burstAmp: 0.25,
        transSec: 0.044,
    }),
    makeSpec('ɴ', {
        category: 'nasal',
        voiced: true,
        holdSec: 0.074,
        holdAv: 0.73,
        wNas: 0.88,
        nasZeroHz: 640,
        locus: [388, 1160, 2680, 3960],
        locusWeight: 0.62,
        transSec: 0.040,
    }),
    makeSpec('χ', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.092,
        ahLevel: 0.34,
        useJetModel: false,
        locus: [435, 1120, 2680, 3950],
        locusWeight: 0.64,
        bpLow: 520,
        bpHigh: 3400,
        peak1: 980,
        peak2: 2250,
        bw1: 520,
        bw2: 920,
        hpStages: 1,
        softLpHz: 3700,
        fricAmp: dbToLin(-17.4),
        transSec: 0.042,
    }),
    makeSpec('ʁ', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.054,
        holdSec: 0.054,
        holdAv: 0.36,
        ahLevel: 0.04,
        onsetRdDelta: 0.08,
        useJetModel: false,
        locus: [475, 1280, 2660, 3940],
        locusWeight: 0.58,
        bpLow: 880,
        bpHigh: 3500,
        peak1: 1260,
        peak2: 2480,
        bw1: 520,
        bw2: 880,
        hpStages: 1,
        softLpHz: 3650,
        voiceMod: 0.86,
        fricAmp: 0.068,
        transSec: 0.028,
    }),
    makeSpec('ʀ', {
        category: 'trill',
        voiced: true,
        holdSec: 0.102,
        holdAv: 0.78,
        voicedStop: 0.34,
        ahLevel: 0.0,
        trillRateHz: 26.5,
        locus: [460, 1080, 2580, 3940],
        locusWeight: 0.66,
        bpLow: 900,
        bpHigh: 3200,
        peak1: 1150,
        peak2: 2350,
        softLpHz: 3500,
        burstSec: 0.004,
        burstAmp: 0.022,
        transSec: 0.030,
    }),
    // =========================================================================
    // Pharyngeal & Glottal: [ħ, ʕ, ʔ, h, ɦ]
    // =========================================================================
    makeSpec('ħ', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.090,
        ahLevel: 0.50,
        useJetModel: false,
        locus: [690, 1180, 2680, 3960],
        locusWeight: 0.68,
        bpLow: 680,
        bpHigh: 3800,
        peak1: 1160,
        peak2: 2480,
        bw1: 560,
        bw2: 960,
        hpStages: 1,
        softLpHz: 4100,
        fricAmp: dbToLin(-18.2),
        transSec: 0.042,
    }),
    makeSpec('ʕ', {
        category: 'fricative',
        voiced: true,
        fricSec: 0.068,
        holdSec: 0.068,
        holdAv: 0.66,
        onsetRdDelta: -0.10,
        useJetModel: false,
        locus: [675, 1180, 2660, 3950],
        locusWeight: 0.68,
        bpLow: 650,
        bpHigh: 3500,
        peak1: 1120,
        peak2: 2380,
        bw1: 540,
        bw2: 920,
        hpStages: 1,
        softLpHz: 3800,
        voiceMod: 0.85,
        fricAmp: dbToLin(-22.5),
        transSec: 0.040,
    }),
    makeSpec('ʔ', {
        category: 'stop',
        voiced: false,
        closureSec: 0.042,
        burstSec: 0.0,
        votSec: 0.0,
        burstAmp: 0.0,
        ahLevel: 0.0,
        onsetRdDelta: -0.18,
        f0PerturbSt: 0.12,
        locus: [500, 1550, 2760, 3980],
        locusWeight: 0.0,
        transSec: 0.022,
    }),
    makeSpec('h', {
        category: 'fricative',
        voiced: false,
        fricSec: 0.064,
        ahLevel: 0.24,
        onsetRdDelta: 0.22,
        useJetModel: false,
        locus: [515, 1560, 2760, 3980],
        locusWeight: 0.0,
        bpLow: 760,
        bpHigh: 3800,
        peak1: 1420,
        peak2: 2780,
        bw1: 580,
        bw2: 980,
        hpStages: 1,
        softLpHz: 4400,
        fricAmp: 0.0,
        transSec: 0.026,
    }),
    makeSpec('ɦ', {
        category: 'fricative',
        voiced: true,
        phonation: 'breathy',
        fricSec: 0.050,
        holdSec: 0.050,
        holdAv: 0.54,
        ahLevel: 0.08,
        onsetRdDelta: 0.34,
        f0PerturbSt: -0.45,
        useJetModel: false,
        locus: [515, 1560, 2760, 3980],
        locusWeight: 0.0,
        bpLow: 720,
        bpHigh: 3600,
        peak1: 1380,
        peak2: 2680,
        bw1: 580,
        bw2: 960,
        hpStages: 1,
        softLpHz: 4200,
        voiceMod: 0.86,
        fricAmp: 0.0,
        transSec: 0.024,
    }),
    // =========================================================================
    // Prenasalized Voiced Stops: [ᵐb, ⁿd, ᵑɡ]
    // =========================================================================
    makeSpec('ᵐb', {
        category: 'stop',
        voiced: true,
        closureSec: 0.068,
        burstSec: 0.0065,
        votSec: 0.008,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        holdAv: 0.74,
        wNas: 0.86,
        nasZeroHz: 780,
        locus: [250, 960, 2540, 3900],
        locusWeight: 0.66,
        bpLow: 550,
        bpHigh: 3000,
        peak1: 1050,
        peak2: 2050,
        bw1: 320,
        bw2: 540,
        hpStages: 1,
        softLpHz: 3400,
        stepMix: 0.22,
        burstAmp: 0.14,
        transSec: 0.034,
    }),
    makeSpec('ⁿd', {
        category: 'stop',
        voiced: true,
        closureSec: 0.066,
        burstSec: 0.0065,
        votSec: 0.009,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        holdAv: 0.72,
        wNas: 0.90,
        nasZeroHz: 1480,
        locus: [260, 1920, 2980, 4070],
        locusWeight: 0.72,
        bpLow: 1950,
        bpHigh: 6500,
        peak1: 3420,
        peak2: 5050,
        bw1: 420,
        bw2: 720,
        hpStages: 2,
        softLpHz: 6900,
        stepMix: 0.22,
        burstAmp: 0.23,
        transSec: 0.038,
    }),
    makeSpec('ᵑɡ', {
        category: 'stop',
        voiced: true,
        closureSec: 0.068,
        burstSec: 0.008,
        votSec: 0.011,
        voicedStop: 0.88,
        voiceBarAv: 0.38,
        holdAv: 0.72,
        wNas: 0.90,
        nasZeroHz: 720,
        locus: [268, 1700, 2240, 3950],
        locusWeight: 0.76,
        bpLow: 940,
        bpHigh: 4200,
        peak1: 1660,
        peak2: 2840,
        bw1: 250,
        bw2: 460,
        hpStages: 1,
        softLpHz: 4450,
        stepMix: 0.30,
        burstAmp: 0.24,
        transSec: 0.042,
    }),
];
export const IPA_CONSONANT_TABLE_FEMALE = Object.freeze(Object.fromEntries(RAW_CONSONANT_LIST.map((spec) => [spec.base, spec])));
const CONSONANT_ALIASES = Object.freeze({
    g: 'ɡ',
    ɫ: 'l',
    tʂ: 'ʈʂ',
    't͡s': 'ts',
    't͜s': 'ts',
    'd͡z': 'dz',
    'd͜z': 'dz',
    't͡ʃ': 'tʃ',
    't͜ʃ': 'tʃ',
    'd͡ʒ': 'dʒ',
    'd͜ʒ': 'dʒ',
    't͡ɕ': 'tɕ',
    't͜ɕ': 'tɕ',
    'd͡ʑ': 'dʑ',
    'd͜ʑ': 'dʑ',
    'ʈ͡ʂ': 'ʈʂ',
    'ʈ͜ʂ': 'ʈʂ',
    'd͡ʐ': 'dʐ',
    'd͜ʐ': 'dʐ',
    'ᵑg': 'ᵑɡ',
    mb: 'ᵐb',
    nd: 'ⁿd',
    ŋɡ: 'ᵑɡ',
    ŋg: 'ᵑɡ',
});
const ASPIRATED_VOT_BY_BASE = Object.freeze({
    p: { vot: 0.060, ah: 0.76 },
    t: { vot: 0.065, ah: 0.72 },
    ʈ: { vot: 0.068, ah: 0.73 },
    ȶ: { vot: 0.070, ah: 0.72 },
    c: { vot: 0.073, ah: 0.72 },
    k: { vot: 0.076, ah: 0.74 },
    q: { vot: 0.082, ah: 0.78 },
    ts: { vot: 0.058, ah: 0.74 },
    ʈʂ: { vot: 0.060, ah: 0.74 },
    tʃ: { vot: 0.060, ah: 0.72 },
    tɕ: { vot: 0.060, ah: 0.74 },
});
const BREATHY_VOT_BY_BASE = Object.freeze({
    b: 0.041,
    d: 0.043,
    ɖ: 0.044,
    ȡ: 0.044,
    ɟ: 0.045,
    ɡ: 0.046,
    ɢ: 0.048,
    dz: 0.028,
    dʐ: 0.028,
    dʒ: 0.028,
    dʑ: 0.028,
    ᵐb: 0.039,
    ⁿd: 0.041,
    ᵑɡ: 0.043,
});
const DORSAL_VELARS = new Set(['k', 'ɡ', 'ŋ', 'ᵑɡ']);
const BILABIAL_COART_BASES = new Set(['p', 'b', 'ᵐb']);
function normalizeConsonantBase(base) {
    if (Object.hasOwn(IPA_CONSONANT_TABLE_FEMALE, base))
        return base;
    const noTie = base.replace(/[\u0361\u035C]/g, '');
    if (Object.hasOwn(IPA_CONSONANT_TABLE_FEMALE, noTie))
        return noTie;
    if (Object.hasOwn(CONSONANT_ALIASES, base))
        return CONSONANT_ALIASES[base];
    if (Object.hasOwn(CONSONANT_ALIASES, noTie))
        return CONSONANT_ALIASES[noTie];
    return 't';
}
/**
 * Resolves a consonant segment into a fully speaker-scaled and coarticulated
 * `IpaConsonantAcousticSpec`, applying the 4-way laryngeal VOT/phonation matrix
 * and all 12 diacritic operators.
 */
export function resolveIpaConsonantSpec(seg, voice = 'female', vtScale = 1.0, followingFormants) {
    const profile = resolveVoiceProfile(voice);
    const invVt = 1.0 / clamp(Number.isFinite(vtScale) ? vtScale : 1.0, 0.70, 1.40);
    const normBase = normalizeConsonantBase(seg.base);
    const baseSpec = IPA_CONSONANT_TABLE_FEMALE[normBase] ?? IPA_CONSONANT_TABLE_FEMALE.t;
    const mods = seg.modifiers;
    const intrinsicDarkL = seg.base === 'ɫ';
    const lenMul = clamp(Number.isFinite(mods.lengthMul) ? mods.lengthMul : 1.0, 0.45, 2.6);
    const category = seg.category === 'vowel' ? 'glide' : baseSpec.category;
    const isStopOrAff = category === 'stop' || category === 'affricate';
    const isGlottalStop = normBase === 'ʔ';
    // 1. Laryngeal voicing & 4-way VOT / phonation state machine
    const voiced = !isGlottalStop && !mods.voiceless && (baseSpec.voiced || seg.voiced);
    let phonation = baseSpec.phonation;
    let closureSec = baseSpec.closureSec * lenMul;
    let burstSec = baseSpec.burstSec;
    let fricSec = baseSpec.fricSec * lenMul;
    let votSec = baseSpec.votSec;
    let holdSec = baseSpec.holdSec * lenMul;
    let transSec = baseSpec.transSec;
    let voicedStop = voiced ? baseSpec.voicedStop : 0.0;
    let voiceBarAv = voiced ? baseSpec.voiceBarAv : 0.0;
    let holdAv = voiced ? baseSpec.holdAv : 0.0;
    let ahLevel = baseSpec.ahLevel;
    let onsetRdDelta = baseSpec.onsetRdDelta;
    let f0PerturbSt = baseSpec.f0PerturbSt;
    let burstAmp = baseSpec.burstAmp;
    let fricAmp = baseSpec.fricAmp;
    let voiceMod = voiced ? baseSpec.voiceMod : 0.0;
    if (mods.voiceless) {
        phonation = 'voiceless';
        voicedStop = 0.0;
        voiceBarAv = 0.0;
        holdAv = 0.0;
        voiceMod = 0.0;
        ahLevel = Math.max(ahLevel, 0.36);
        onsetRdDelta = Math.max(onsetRdDelta, 0.16);
        f0PerturbSt = 0.30;
    }
    else if (isStopOrAff && !isGlottalStop) {
        if (voiced && (mods.breathy || mods.aspirated)) {
            // 4th way: Clean Wu "清音浊流" / slack-voiced [bʱ, dʱ, ɡʱ, dzʱ, dʑʱ] (clean seal + murmured release, zero stop hiss!)
            phonation = 'breathy';
            voicedStop = 0.12;
            voiceBarAv = 0.08;
            holdAv = 0.48;
            votSec = BREATHY_VOT_BY_BASE[normBase] ?? (category === 'affricate' ? 0.028 : 0.040);
            ahLevel = 0.09;
            voiceMod = 0.80;
            if (category === 'affricate') {
                onsetRdDelta = 0.36;
                f0PerturbSt = -0.88;
                closureSec = Math.max(closureSec, 0.050 * lenMul);
                fricSec = 0.046 * lenMul;
                burstAmp = baseSpec.burstAmp * 0.72;
                fricAmp = clamp(baseSpec.fricAmp * 0.62, 0.095, 0.120);
            }
            else {
                onsetRdDelta = 0.38;
                f0PerturbSt = -0.92;
                closureSec = Math.max(closureSec, 0.054 * lenMul);
                burstAmp = normBase === 'b' || normBase === 'ᵐb' ? 0.18 : baseSpec.burstAmp * 0.72;
                fricSec = 0.0;
                fricAmp = 0.0;
            }
        }
        else if (voiced) {
            // 3rd way: Pure voiced [b, d, ɡ, dz, dʑ] with pre-voiced neck-wall voice bar
            phonation = mods.creaky ? 'creaky' : 'voiced';
            voicedStop = 0.88;
            voiceBarAv = 0.38;
            votSec = baseSpec.votSec;
            onsetRdDelta = mods.creaky ? -0.18 : -0.04;
            f0PerturbSt = mods.creaky ? -0.60 : -0.38;
        }
        else if (mods.aspirated) {
            // 2nd way: Voiceless aspirated [pʰ, tʰ, kʰ, tsʰ, tɕʰ, ʈʂʰ] (55–85 ms VOT + homorganic ah)
            phonation = 'aspirated';
            const aspCfg = ASPIRATED_VOT_BY_BASE[normBase] ?? { vot: 0.068, ah: 0.74 };
            votSec = aspCfg.vot;
            ahLevel = aspCfg.ah;
            if (category === 'affricate') {
                fricSec = Math.max(fricSec, 0.040 * lenMul);
                burstAmp = Math.max(burstAmp, 0.56);
                fricAmp = Math.max(fricAmp, dbToLin(-11.2));
            }
            else {
                burstAmp *= 1.15;
                fricAmp = Math.max(fricAmp, dbToLin(-20.4));
            }
            onsetRdDelta = 0.14;
            f0PerturbSt = 0.42;
        }
        else {
            // 1st way: Voiceless unaspirated [p, t, k, ts, tɕ, ʈʂ] (short positive VOT 8–22 ms)
            phonation = 'modal';
        }
    }
    else {
        // Sonorants, fricatives, trills, taps
        if (mods.breathy) {
            phonation = 'breathy';
            ahLevel = normBase === 'ɦ' ? 0.08 : Math.max(ahLevel, 0.12);
            onsetRdDelta = normBase === 'ɦ' ? 0.34 : Math.max(onsetRdDelta, 0.36);
            voiceMod = Math.max(voiceMod, 0.85);
            f0PerturbSt -= 0.45;
        }
        else if (mods.aspirated && !voiced) {
            phonation = 'aspirated';
            ahLevel = Math.max(ahLevel, 0.68);
            onsetRdDelta = Math.max(onsetRdDelta, 0.14);
        }
        else if (mods.creaky) {
            phonation = 'creaky';
            onsetRdDelta -= 0.18;
            f0PerturbSt -= 0.45;
        }
    }
    // 2. Locus & secondary articulation operators in Female 1.0x Hz space
    let [lf1, lf2, lf3, lf4] = baseSpec.locus;
    let locusWeight = baseSpec.locusWeight;
    let bpLow = baseSpec.bpLow;
    let bpHigh = baseSpec.bpHigh;
    let zeroHz = baseSpec.zeroHz;
    let peak1 = baseSpec.peak1;
    let peak2 = baseSpec.peak2;
    let jetLow = baseSpec.jetLow;
    let softLpHz = baseSpec.softLpHz;
    // Unscale followingFormants back to female 1.0x reference for clean coarticulation math
    const locusScaleF1 = (profile.gender === 'male' ? 0.865 : 1.0) * invVt * profile.formantScale[0];
    const locusScaleF2 = (profile.gender === 'male' ? 0.848 : 1.0) * invVt * profile.formantScale[1];
    const locusScaleF3 = (profile.gender === 'male' ? 0.868 : 1.0) * invVt * profile.formantScale[2];
    const locusScaleF4 = (profile.gender === 'male' ? 0.858 : 1.0) * invVt * profile.formantScale[3];
    const followFem = followingFormants
        ? [
            followingFormants[0] / locusScaleF1,
            followingFormants[1] / locusScaleF2,
            followingFormants[2] / locusScaleF3,
            followingFormants[3] / locusScaleF4,
        ]
        : null;
    if (locusWeight <= 0.01 && followFem) {
        // Glottal [ʔ, h, ɦ] adopt adjacent vocal-tract shape directly
        [lf1, lf2, lf3, lf4] = followFem;
    }
    else if (BILABIAL_COART_BASES.has(normBase) &&
        followFem &&
        followFem[1] > 1700.0 &&
        !mods.labialized &&
        !mods.velarized &&
        !mods.palatalized) {
        // Unconstrained tongue body during bilabial closure before front vowels [i, e, ɛ, y, ø]:
        // Preserve true labial upward scoop (~62% of vowel F2 over 26 ms) while keeping low labial burst intact!
        lf2 = Math.max(lf2, followFem[1] * 0.62);
        lf3 = 0.45 * lf3 + 0.55 * followFem[2];
        locusWeight = Math.min(locusWeight, 0.62);
        transSec = Math.min(transSec, 0.026);
    }
    else if (normBase === 'm' && followFem && followFem[1] > 1700.0 && !mods.palatalized) {
        // Bilabial [m] keeps closed-lip murmur resonance during hold, with agile 26 ms release into front vowels
        transSec = Math.min(transSec, 0.026);
    }
    else if ((normBase === 'x' || normBase === 'ɣ') && followFem) {
        lf1 = 0.35 * lf1 + 0.65 * followFem[0];
        lf2 = 0.28 * lf2 + 0.72 * followFem[1];
        peak1 = clamp(0.35 * peak1 + 0.65 * followFem[1], 920.0, 2050.0);
    }
    else if (DORSAL_VELARS.has(normBase) && followFem) {
        // Contextual velar pinch: front vowels pull velar locus/burst high, rounded back vowels pull low
        lf2 = 0.56 * lf2 + 0.44 * followFem[1];
        lf3 = 0.78 * lf3 + 0.22 * followFem[2];
        const f2Ratio = clamp(followFem[1] / 1650.0, 0.68, 1.55);
        peak1 *= Math.pow(f2Ratio, 0.65);
        peak2 *= Math.pow(f2Ratio, 0.50);
        bpLow *= Math.pow(f2Ratio, 0.55);
        softLpHz *= Math.pow(f2Ratio, 0.45);
    }
    if (mods.dental) {
        lf2 = 0.72 * lf2 + 0.28 * 1760.0;
        peak1 *= 0.92;
        peak2 *= 0.94;
    }
    if (mods.advanced) {
        lf2 += 120.0;
        peak1 *= 1.06;
        peak2 *= 1.05;
    }
    if (mods.retracted) {
        lf2 -= 125.0;
        lf3 -= 90.0;
        peak1 *= 0.92;
        peak2 *= 0.93;
    }
    if (mods.labialized) {
        lf2 = Math.min(lf2 * 0.80, 0.68 * lf2 + 0.32 * 840.0);
        lf3 *= 0.90;
        bpLow *= 0.84;
        bpHigh *= 0.88;
        peak1 *= 0.84;
        peak2 *= 0.86;
        if (zeroHz !== undefined)
            zeroHz *= 0.84;
        if (jetLow !== undefined)
            jetLow *= 0.84;
        softLpHz *= 0.86;
        transSec = Math.max(transSec, 0.044);
    }
    if (mods.palatalized) {
        lf2 = 0.24 * lf2 + 0.76 * 2450.0;
        lf3 = Math.max(lf3, 3080.0);
        peak1 = Math.max(peak1, peak1 * 1.12);
        transSec = Math.max(transSec, 0.048);
    }
    if (mods.velarized || intrinsicDarkL) {
        lf1 += 42.0;
        lf2 = 0.20 * lf2 + 0.80 * 1050.0;
        lf3 = Math.min(lf3, 2880.0);
        transSec = Math.max(transSec, 0.044);
    }
    if (mods.pharyngealized) {
        lf1 = Math.max(lf1 + 115.0, 480.0);
        lf2 = 0.42 * lf2 + 0.58 * 1060.0;
        peak1 *= 0.88;
        transSec = Math.max(transSec, 0.046);
    }
    if (mods.rhotic) {
        lf3 = Math.min(lf3, 1710.0);
        lf4 = Math.min(lf4, 3660.0);
    }
    // 3. Nasalization & unreleased stop operators
    let wNas = baseSpec.wNas;
    let nasZeroHz = baseSpec.nasZeroHz;
    if (mods.nasalized) {
        wNas = Math.max(wNas, 0.68);
        if (baseSpec.wNas <= 0.01) {
            nasZeroHz = 480;
        }
    }
    if (mods.unreleased) {
        burstSec = 0.0;
        burstAmp = 0.0;
        votSec = 0.0;
        if (category === 'stop') {
            fricSec = 0.0;
            fricAmp = 0.0;
            ahLevel = 0.0;
        }
    }
    // 4. Scale locus & turbulence frequencies to target speaker vocal tract
    const scaledLocus = [
        clamp(lf1, 200.0, 900.0) * locusScaleF1,
        clamp(lf2, 580.0, 3150.0) * locusScaleF2,
        clamp(lf3, 1500.0, 3750.0) * locusScaleF3,
        clamp(lf4, 3200.0, 4500.0) * locusScaleF4,
    ];
    const consFreqScale = (profile.gender === 'male' ? 0.91 : 1.0) * invVt * profile.highFormantScale;
    const scaleTurbHz = (hz, lo, hi) => clamp(hz * consFreqScale, lo, hi);
    const scaledBpLow = scaleTurbHz(bpLow, 220.0, 9200.0);
    const scaledBpHigh = scaleTurbHz(bpHigh, scaledBpLow + 350.0, 11600.0);
    const nasScale = (profile.gender === 'male' ? 0.90 : 1.0) * invVt * profile.formantScale[0];
    return {
        base: normBase,
        category,
        voiced,
        phonation,
        closureSec,
        burstSec,
        fricSec,
        votSec,
        holdSec,
        transSec,
        locus: scaledLocus,
        locusWeight,
        voicedStop,
        voiceBarAv,
        holdAv,
        ahLevel,
        onsetRdDelta,
        f0PerturbSt,
        wNas,
        nasZeroHz: Math.round(nasZeroHz * (mods.nasalized && baseSpec.wNas <= 0.01 ? 1.0 : nasScale)),
        wLat: baseSpec.wLat,
        trillRateHz: baseSpec.trillRateHz,
        burstAmp,
        fricAmp,
        voiceMod,
        useJetModel: baseSpec.useJetModel,
        bpLow: scaledBpLow,
        bpHigh: scaledBpHigh,
        ...(zeroHz !== undefined ? { zeroHz: scaleTurbHz(zeroHz, 260.0, 9600.0) } : {}),
        peak1: scaleTurbHz(peak1, 320.0, 10200.0),
        peak2: scaleTurbHz(peak2, 520.0, 11200.0),
        bw1: baseSpec.bw1 * (profile.gender === 'male' ? 0.94 : 1.0),
        bw2: baseSpec.bw2 * (profile.gender === 'male' ? 0.94 : 1.0),
        w1: baseSpec.w1,
        w2: baseSpec.w2,
        jetMix: baseSpec.jetMix,
        ...(jetLow !== undefined ? { jetLow: scaleTurbHz(jetLow, 420.0, 9600.0) } : {}),
        ...(baseSpec.jetShelfDb !== undefined ? { jetShelfDb: baseSpec.jetShelfDb } : {}),
        ...(baseSpec.earDipDb !== undefined ? { earDipDb: baseSpec.earDipDb } : {}),
        hpStages: baseSpec.hpStages,
        lpStages: baseSpec.lpStages,
        softLpHz: scaleTurbHz(softLpHz, 1200.0, 11800.0),
        stepMix: baseSpec.stepMix,
    };
}
/**
 * Resolves syllabic sonorant nuclei (`[m̩, n̩, ŋ̩, l̩, ɹ̩, ɻ̩, ɲ̩, ɳ̩, ɴ̩]`) into vocalic
 * acoustic targets capable of carrying full lexical tone trajectories.
 */
export function resolveSyllabicSonorantTarget(seg, voice = 'female', vtScale = 1.0) {
    const profile = resolveVoiceProfile(voice);
    const cSpec = resolveIpaConsonantSpec(seg, voice, vtScale);
    const bwGender = profile.gender === 'male' ? 0.91 : 1.0;
    const mods = seg.modifiers;
    const baseBw = [
        (76 + (mods.breathy ? 40 : 0)) * bwGender * profile.bwScale[0],
        104 * bwGender * profile.bwScale[1],
        148 * bwGender * profile.bwScale[2],
        218 * bwGender * profile.bwScale[3],
    ];
    return {
        formants: cSpec.locus,
        bandwidths: baseBw,
        wNas: cSpec.wNas,
        nasZeroHz: cSpec.nasZeroHz,
        wLat: cSpec.wLat,
        rdDelta: (mods.breathy ? 0.50 : 0.04) - (mods.creaky ? 0.16 : 0.0),
        ahMin: mods.voiceless ? 0.58 : mods.breathy ? 0.48 : 0.0,
        creakMin: mods.creaky ? 0.58 : 0.0,
        durationMul: clamp(Number.isFinite(mods.lengthMul) ? mods.lengthMul : 1.0, 0.35, 3.0),
    };
}
