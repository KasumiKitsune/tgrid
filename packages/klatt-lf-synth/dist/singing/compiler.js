/**
 * klatt-lf-synth/singing — P-Center Pre-Utterance Scheduler & Multilingual Singing Trajectory Compiler
 *
 * Core Principles:
 *  1. Vowel Onset = Musical Beat (Sundberg & Bauer-Huppmann 2007): Initial consonants and
 *     English 2–3 consonant clusters (`st-, sk-, tw-, str-, fl-, br-`) are pre-shifted before
 *     `beatTime` (borrowing up to 42% of the preceding note's tail or rest).
 *  2. Sub-Syllabic Elastic Budgeting: Consonants and medials (`i/u/ü`, `/j/`) are hard-capped
 *     and never stretch with whole notes; 85–92% of duration (and 100% of multi-note melisma)
 *     stays locked on the primary vowel nucleus (`AY_1, EY_1, OW_1, AW_1, OY_1`, `AA`),
 *     deferring off-glides, rhotic coloring, and codas to the final 50–110 ms of the last melisma note.
 *  3. Source-Filter High-Pitch Coupling & Closed-Consonant Low-F1 Law: Open vowels apply
 *     Cantor Digitalis / Sundberg smooth `F1 >= F0 + 38 Hz` open-jaw tuning, anti-collision `B1/B2`
 *     floors, and AM-FM coupled `Rd/AV`, whereas closed/constricted consonants strictly keep
 *     `f1Tracking = false` with anatomical low `F1` (`220–360 Hz`) until `tBeat`.
 */
import { resolveVoiceProfile, } from '../dsp.js';
import { CONSONANT_SPECS as EN_CONSONANTS, ENGLISH_VOWEL_FORMANTS as EN_VOWELS, VOWEL_DEFS as EN_VOWEL_DEFS, } from '../frontends/english/acousticTables.js';
import { CONSONANT_SPECS_FEMALE as JA_CONSONANTS, JAPANESE_VOWEL_FORMANTS as JA_VOWELS, selectConsonantSpecKey as selectJaConsKey, selectVowelKey as selectJaVowelKey, } from '../frontends/japanese/acousticTables.js';
import { parseWordToMoras, resolveMoraicNasalAllophone, } from '../frontends/japanese/parser.js';
import { CONSONANT_SPECS_FEMALE as ZH_CONSONANTS, VOWEL_FORMANTS as ZH_VOWELS, blendFormants, } from '../frontends/mandarin/acousticTables.js';
import { getVowelPhoneIpa, selectInitialCode, } from '../frontends/mandarin/parser.js';
import { computeErhuaSingingSplit, resolveMandarinSingingLyrics, } from './mandarinSinging.js';
import { computeSingingBandwidths, computeSingingGlottalParams, tuneSingingFormants, } from './acoustics.js';
import { ENGLISH_CLOSED_CONSONANT_SPECS, ENGLISH_SINGING_EXTRA_VOWELS, MELISMA_LYRIC_TOKENS, applyEnglishCrossBeatLiaison, buildEnglishOnsetClusterPlan, detectSingingLanguage, getEnglishConsonantLocus, resolveEnglishNoteLyrics, } from './englishLyrics.js';
import { buildSingingPitchContour, } from './pitchModel.js';
import { midiToHz, parsePitchToMidi, parseSingingDsl } from './pitchParser.js';
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const cosSmooth = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0.0, 1.0));
const dbToGain = (db) => Math.pow(10.0, db / 20.0);
const GEMINATE_TOKENS = new Set(['っ', 'ッ', 'Q', 'q']);
function parseJapaneseLyricNote(rawLyric) {
    const trimmed = rawLyric.trim();
    if (GEMINATE_TOKENS.has(trimmed)) {
        return {
            lang: 'ja',
            kind: 'geminate_beat',
            displayText: 'っ',
            phoneticText: 'Q',
        };
    }
    const moras = parseWordToMoras(trimmed);
    const first = moras[0];
    if (!first) {
        return {
            lang: 'ja',
            kind: 'lyric',
            displayText: trimmed || 'あ',
            phoneticText: 'a',
            jaUnitType: 'cv',
            jaCons: 'zero',
            jaVowel: 'a',
            jaVowelKey: 'a',
            jaPalatalMedial: false,
            jaGeminate: false,
        };
    }
    if (first.unitType === 'N') {
        return {
            lang: 'ja',
            kind: 'lyric',
            displayText: first.kana || 'ん',
            phoneticText: 'N',
            jaUnitType: 'N',
            jaCons: 'N',
            jaVowel: '',
            jaVowelKey: 'N_uvular',
            jaSylToken: first,
        };
    }
    const specKey = selectJaConsKey(first.cons, first.vowel);
    const spec = JA_CONSONANTS[specKey];
    const vKey = selectJaVowelKey(first.cons, first.vowel);
    return {
        lang: 'ja',
        kind: 'lyric',
        displayText: first.kana || trimmed,
        phoneticText: first.romaji || first.vowel,
        jaUnitType: 'cv',
        jaCons: first.cons,
        jaVowel: first.vowel,
        jaVowelKey: vKey,
        jaPalatalMedial: Boolean(spec?.palatalGlide),
        jaGeminate: Boolean(first.geminate),
        jaSylToken: first,
    };
}
function estimateRawPreUtteranceSec(sub, consonantVelocity, prevWasGeminateBeat) {
    const velScale = clamp(1.0 / clamp(consonantVelocity, 0.5, 2.0), 0.55, 1.65);
    if (sub.kind !== 'lyric') {
        return {
            rawPreSec: 0.0,
            category: 'none',
            startsVoiceless: sub.kind === 'geminate_beat',
        };
    }
    if (sub.lang === 'en') {
        const plan = buildEnglishOnsetClusterPlan(sub.enSyl, consonantVelocity);
        return {
            rawPreSec: plan.rawPreSec,
            category: plan.category,
            startsVoiceless: plan.startsVoiceless,
        };
    }
    if (sub.lang === 'zh') {
        const ini = sub.zhInitial ?? '';
        const fin = sub.zhFinal ?? 'a';
        if (!ini) {
            return { rawPreSec: 0.0, category: 'zero', startsVoiceless: false };
        }
        const code = selectInitialCode(ini, fin);
        const sp = ZH_CONSONANTS[code] ?? ZH_CONSONANTS.glottal;
        switch (sp.type) {
            case 'stop_unasp':
                return {
                    rawPreSec: ((sp.closureSec ?? 0.044) * 0.90 + (sp.votSec ?? 0.017)) * velScale,
                    category: 'voiceless',
                    startsVoiceless: true,
                };
            case 'stop_asp':
                return {
                    rawPreSec: ((sp.closureSec ?? 0.044) * 0.88 +
                        (sp.burstSec ?? 0.008) +
                        (sp.aspSec ?? 0.044) * 0.88) *
                        velScale,
                    category: 'voiceless',
                    startsVoiceless: true,
                };
            case 'affricate_unasp':
                return {
                    rawPreSec: ((sp.closureSec ?? 0.042) * 0.88 +
                        (sp.burstSec ?? 0.006) +
                        (sp.fricSec ?? 0.028) * 0.92) *
                        velScale,
                    category: 'voiceless',
                    startsVoiceless: true,
                };
            case 'affricate_asp':
                return {
                    rawPreSec: ((sp.closureSec ?? 0.042) * 0.86 +
                        (sp.burstSec ?? 0.006) +
                        (sp.fricSec ?? 0.028) * 0.88 +
                        (sp.aspSec ?? 0.042) * 0.86) *
                        velScale,
                    category: 'voiceless',
                    startsVoiceless: true,
                };
            case 'fricative':
                return {
                    rawPreSec: (sp.fricSec ?? 0.092) * 0.88 * velScale,
                    category: 'voiceless',
                    startsVoiceless: true,
                };
            case 'glottal_fric':
                return {
                    rawPreSec: (sp.fricSec ?? 0.068) * 0.88 * velScale,
                    category: 'voiceless',
                    startsVoiceless: true,
                };
            case 'nasal':
            case 'lateral':
            case 'approximant':
                return {
                    rawPreSec: (sp.holdSec ?? 0.062) * 0.88 * velScale,
                    category: 'voiced',
                    startsVoiceless: false,
                };
            case 'glide':
                return {
                    rawPreSec: (sp.holdSec ?? 0.038) * 0.85 * velScale,
                    category: 'zero',
                    startsVoiceless: false,
                };
            default:
                return { rawPreSec: 0.0, category: 'zero', startsVoiceless: false };
        }
    }
    // Japanese
    if (sub.jaUnitType === 'N') {
        return { rawPreSec: 0.0, category: 'voiced', startsVoiceless: false };
    }
    const cons = sub.jaCons ?? 'zero';
    const vowel = sub.jaVowel ?? 'a';
    if (cons === 'zero') {
        return { rawPreSec: 0.0, category: 'zero', startsVoiceless: false };
    }
    const specKey = selectJaConsKey(cons, vowel);
    const sp = JA_CONSONANTS[specKey];
    if (!sp)
        return { rawPreSec: 0.0, category: 'zero', startsVoiceless: false };
    const isGem = Boolean(sub.jaGeminate) || prevWasGeminateBeat;
    switch (sp.type) {
        case 'stop_voiceless': {
            const cl = prevWasGeminateBeat
                ? 0.018
                : isGem
                    ? 0.095
                    : (sp.closureSec ?? 0.042) * 0.88;
            const vot = isGem ? 0.014 : (sp.votSec ?? 0.024) * 0.90;
            return { rawPreSec: (cl + vot) * velScale, category: 'voiceless', startsVoiceless: true };
        }
        case 'stop_voiced':
            return {
                rawPreSec: ((sp.closureSec ?? 0.036) * 0.86 + (sp.votSec ?? 0.007)) * velScale,
                category: 'voiced',
                startsVoiceless: false,
            };
        case 'affricate_voiceless': {
            const cl = prevWasGeminateBeat ? 0.016 : isGem ? 0.088 : (sp.closureSec ?? 0.034) * 0.86;
            return {
                rawPreSec: (cl + (sp.fricSec ?? 0.048) * 0.88 + 0.005) * velScale,
                category: 'voiceless',
                startsVoiceless: true,
            };
        }
        case 'affricate_voiced':
            return {
                rawPreSec: (0.016 + (sp.fricSec ?? 0.046) * 0.88) * velScale,
                category: 'voiced',
                startsVoiceless: false,
            };
        case 'fricative_sib':
        case 'fricative_palatal':
        case 'fricative_bilabial':
        case 'fricative_glottal':
            return {
                rawPreSec: (sp.fricSec ?? 0.074) * (isGem && !prevWasGeminateBeat ? 1.45 : 0.88) * velScale,
                category: 'voiceless',
                startsVoiceless: true,
            };
        case 'nasal':
            return {
                rawPreSec: (sp.holdSec ?? 0.054) * 0.88 * velScale,
                category: 'voiced',
                startsVoiceless: false,
            };
        case 'tap':
            return {
                rawPreSec: 0.022 * velScale,
                category: 'voiced',
                startsVoiceless: false,
            };
        case 'glide':
            return {
                rawPreSec: (sp.holdSec ?? 0.038) * 0.86 * velScale,
                category: 'zero',
                startsVoiceless: false,
            };
        default:
            return { rawPreSec: 0.0, category: 'zero', startsVoiceless: false };
    }
}
export function compileSingingScore(input, overrides = {}) {
    const parsedScore = typeof input === 'string' ? parseSingingDsl(input) : input;
    if (!parsedScore || !Array.isArray(parsedScore.notes) || parsedScore.notes.length === 0) {
        throw new Error('compileSingingScore requires at least one note in `score.notes`.');
    }
    const cleanOverrides = {};
    for (const [k, v] of Object.entries(overrides)) {
        if (v !== undefined) {
            cleanOverrides[k] = v;
        }
    }
    const score = {
        ...parsedScore,
        ...cleanOverrides,
        notes: parsedScore.notes,
    };
    const bpm = clamp(Number(score.bpm ?? 92), 24, 300);
    const secPerBeat = 60.0 / bpm;
    const rawLang = score.lang ?? 'auto';
    const lang = rawLang === 'zh' || rawLang === 'ja' || rawLang === 'en'
        ? rawLang
        : detectSingingLanguage(score.notes);
    const profile = resolveVoiceProfile(score.voice);
    const voice = profile.id;
    const gender = profile.gender;
    const style = score.style ?? 'pop';
    const toneMode = score.toneMode ?? 'neutral';
    const f1Tracking = score.f1Tracking !== false;
    const transpose = Number.isFinite(score.transposeSemitones) ? Number(score.transposeSemitones) : 0;
    const vtScale = clamp(Number(score.vtScale ?? 1.0), 0.82, 1.18);
    const rdBias = clamp(Number(score.rdBias ?? 0.0), -0.45, 0.65);
    const noiseFloorDb = typeof score.noiseFloorDb === 'number' && Number.isFinite(score.noiseFloorDb)
        ? score.noiseFloorDb
        : null;
    const invVt = 1.0 / vtScale;
    const [pF1, pF2, pF3, pF4] = profile.formantScale;
    const [pBw1, pBw2, pBw3, pBw4] = profile.bwScale;
    const planVtScale = voice === 'female' || voice === 'male'
        ? vtScale
        : clamp(vtScale / profile.highFormantScale, 0.76, 1.28);
    const locusBaseScale = (gender === 'male' ? 0.85 : 1.0) * invVt;
    const consFreqScale = (gender === 'male' ? 0.90 : 1.0) * invVt * profile.highFormantScale;
    const baseRd = (gender === 'male' ? 0.92 : 0.96) + profile.rdOffset;
    const computeExpressiveGlottal = (f0Hz, dyn, vibSignal, rdDelta) => {
        const modBaseRd = rdDelta === 0.0 ? baseRd : clamp(baseRd + rdDelta, 0.58, 1.95);
        const g = computeSingingGlottalParams(f0Hz, f0Ref, dyn, gender, modBaseRd, style, vibSignal);
        if (rdDelta === 0.0)
            return g;
        const gNeutral = computeSingingGlottalParams(f0Hz, f0Ref, dyn, gender, baseRd, style, vibSignal);
        return {
            av: g.av,
            rd: clamp(gNeutral.rd + rdDelta, 0.60, 2.25),
        };
    };
    const bwBase = gender === 'male'
        ? [66 * pBw1, 90 * pBw2, 132 * pBw3, 195 * pBw4]
        : [72 * pBw1, 100 * pBw2, 148 * pBw3, 220 * pBw4];
    const openGlotBw1 = (gender === 'male' ? 202.0 : 222.0) * pBw1;
    const openGlotBw2 = (gender === 'male' ? 150.0 : 168.0) * pBw2;
    const zhVowels = ZH_VOWELS[gender];
    const jaVowels = JA_VOWELS[gender];
    const enVowels = EN_VOWELS[gender];
    const enExtraVowels = ENGLISH_SINGING_EXTRA_VOWELS[gender];
    const nasZeroN = (gender === 'male' ? 1320.0 : 1540.0) * invVt * pF2;
    const nasZeroNg = (gender === 'male' ? 620.0 : 720.0) * invVt * pF1;
    const nasZeroM = (gender === 'male' ? 670.0 : 780.0) * invVt * pF1;
    const getRawSpeechFormants = (key) => {
        const src = lang === 'zh'
            ? (zhVowels[key] ?? zhVowels.a_mid)
            : lang === 'ja'
                ? (jaVowels[key] ?? jaVowels.a)
                : (enVowels[key] ?? enExtraVowels[key] ?? enVowels.AA);
        return [
            src[0] * invVt * pF1,
            src[1] * invVt * pF2,
            src[2] * invVt * pF3,
            src[3] * invVt * pF4,
        ];
    };
    const scaleLocus = (loc) => [
        loc[0] * locusBaseScale * pF1,
        loc[1] * locusBaseScale * pF2,
        loc[2] * locusBaseScale * pF3,
        loc[3] * locusBaseScale * pF4,
    ];
    // Helper enforcing anatomical low F1 (215–358 Hz) for closed/constricted English consonants
    const tuneClosedEnglishFormants = (rawLoc, f0Hz, dynamics, vibSignal = 0.0) => {
        const t = tuneSingingFormants({
            baseFormants: rawLoc,
            f0Hz,
            dynamics: Math.min(dynamics, 0.65),
            gender,
            style,
            f1Tracking: false,
            vibSignal,
        });
        t[0] = clamp(t[0], gender === 'male' ? 195.0 : 220.0, 358.0);
        return t;
    };
    // -------------------------------------------------------------------------
    // Pass 1: Build Musical Timeline, Parse Lyrics, Multi-Syllable `+` & Liaison
    // -------------------------------------------------------------------------
    const leadSil = 0.145;
    const tailSil = 0.160;
    let beatCursor = leadSil;
    const items = [];
    let activeLyricSpec = null;
    const parsedMidis = score.notes.map((n) => {
        const rawM = parsePitchToMidi(n.pitch, 60);
        return rawM !== null ? rawM + transpose : null;
    });
    const legatoFlags = score.notes.map((n) => n.legato !== false);
    const zhResolvedLyrics = lang === 'zh'
        ? resolveMandarinSingingLyrics(score.notes.map((nt, idx) => {
            const m = parsedMidis[idx];
            const lyr = String(nt.lyric ?? '').trim();
            if (m === null || lyr.toLowerCase() === 'r' || lyr.toLowerCase() === 'rest') {
                return nt.breath ? '换气' : '';
            }
            if (MELISMA_LYRIC_TOKENS.has(lyr))
                return '-';
            return lyr || '啊';
        }))
        : null;
    const enResolvedNotes = lang === 'en' ? resolveEnglishNoteLyrics(score.notes, parsedMidis) : null;
    if (enResolvedNotes) {
        applyEnglishCrossBeatLiaison(enResolvedNotes, legatoFlags);
    }
    for (let i = 0; i < score.notes.length; i++) {
        const rawNote = score.notes[i];
        const durSec = typeof rawNote.durationSec === 'number' && rawNote.durationSec > 0
            ? rawNote.durationSec
            : Math.max(0.05, (rawNote.beats ?? 1.0) * secPerBeat);
        const midi = parsedMidis[i];
        const rawLyric = String(rawNote.lyric ?? '').trim();
        let subSpec;
        if (lang === 'en' && enResolvedNotes) {
            const r = enResolvedNotes[i];
            if (r.kind === 'rest') {
                subSpec = {
                    lang: 'en',
                    kind: 'rest',
                    displayText: rawNote.breath ? 'breath' : '',
                    phoneticText: '',
                };
            }
            else if (r.kind === 'melisma') {
                if (activeLyricSpec) {
                    subSpec = {
                        lang: 'en',
                        kind: 'melisma',
                        displayText: '-',
                        phoneticText: '-',
                    };
                }
                else {
                    // Fallback if score starts with '-'
                    const fallbackEn = resolveEnglishNoteLyrics([{ pitch: midi ?? 60, lyric: 'ah' }], [midi ?? 60])[0];
                    subSpec = {
                        lang: 'en',
                        kind: 'lyric',
                        displayText: 'ah',
                        phoneticText: fallbackEn.phoneticText,
                        enSyl: fallbackEn.syllable,
                    };
                    activeLyricSpec = subSpec;
                }
            }
            else {
                subSpec = {
                    lang: 'en',
                    kind: 'lyric',
                    displayText: r.displayText,
                    phoneticText: r.phoneticText,
                    enSyl: r.syllable,
                    enLiaisonLabel: r.liaisonEventLabel,
                };
                activeLyricSpec = subSpec;
            }
        }
        else if (midi === null || rawLyric.toLowerCase() === 'r' || rawLyric.toLowerCase() === 'rest') {
            subSpec = {
                lang,
                kind: 'rest',
                displayText: rawNote.breath ? '换气' : '',
                phoneticText: '',
            };
        }
        else if (MELISMA_LYRIC_TOKENS.has(rawLyric) && activeLyricSpec) {
            subSpec = {
                lang,
                kind: 'melisma',
                displayText: '-',
                phoneticText: '-',
            };
        }
        else if (lang === 'ja' && GEMINATE_TOKENS.has(rawLyric)) {
            subSpec = parseJapaneseLyricNote(rawLyric);
        }
        else if (lang === 'zh' && zhResolvedLyrics) {
            const zr = zhResolvedLyrics[i];
            subSpec = {
                lang: 'zh',
                kind: 'lyric',
                displayText: zr.displayText,
                phoneticText: zr.phoneticText,
                zhInitial: zr.initial,
                zhFinal: zr.final,
                zhLexicalTone: zr.lexicalTone,
                zhMedialKey: zr.medialKey,
                zhNucleusKey: zr.nucleusKey,
                zhOffglideKey: zr.offglideKey,
                zhCoda: zr.coda,
                zhIsErhua: zr.isErhua,
            };
            activeLyricSpec = subSpec;
        }
        else {
            subSpec = parseJapaneseLyricNote(rawLyric || 'あ');
            if (subSpec.kind === 'lyric') {
                activeLyricSpec = subSpec;
            }
        }
        const tBeat = beatCursor;
        const tNomEnd = tBeat + durSec;
        beatCursor = tNomEnd;
        let defaultDyn = 0.72;
        if (lang === 'en' &&
            rawNote.dynamics === undefined &&
            subSpec.kind === 'lyric' &&
            subSpec.enSyl &&
            subSpec.enSyl.stress === 0 &&
            !subSpec.enSyl.wordInitial) {
            defaultDyn = 0.67;
        }
        else if (lang === 'zh' &&
            rawNote.dynamics === undefined &&
            subSpec.kind === 'lyric' &&
            subSpec.zhLexicalTone === 5 &&
            (rawNote.ornament !== undefined ? rawNote.ornament : toneMode === 'ornamental')) {
            defaultDyn = 0.63;
        }
        items.push({
            index: i,
            beatTime: tBeat,
            nominalEnd: tNomEnd,
            effectiveEnd: tNomEnd,
            preUtteranceSec: 0.0,
            midi: subSpec.kind === 'rest' || subSpec.kind === 'geminate_beat' ? null : midi,
            f0TargetHz: midi !== null && subSpec.kind !== 'rest' && subSpec.kind !== 'geminate_beat'
                ? midiToHz(midi)
                : 0.0,
            dynamics: clamp(rawNote.dynamics ?? defaultDyn, 0.10, 1.0),
            legato: rawNote.legato !== false,
            portamento: Boolean(rawNote.portamento),
            breath: Boolean(rawNote.breath),
            ornament: rawNote.ornament,
            sigh: rawNote.sigh,
            vibrato: rawNote.vibrato,
            consonantVelocity: clamp(rawNote.consonantVelocity ?? 1.0, 0.5, 2.0),
            spec: subSpec,
            sustainedSpec: subSpec.kind === 'lyric'
                ? subSpec
                : subSpec.kind === 'melisma'
                    ? activeLyricSpec
                    : null,
            defersTailToMelisma: false,
            onsetCategory: 'none',
            prevEndedVoicedToMe: false,
        });
    }
    // Mark `defersTailToMelisma` & compute P-Center `preUtteranceSec` with headroom clamping
    for (let i = 0; i < items.length; i++) {
        const cur = items[i];
        const nxt = i + 1 < items.length ? items[i + 1] : null;
        if (nxt && nxt.spec.kind === 'melisma' && cur.sustainedSpec) {
            cur.defersTailToMelisma = true;
        }
        const prev = i > 0 ? items[i - 1] : null;
        const prevWasGemBeat = Boolean(prev && prev.spec.kind === 'geminate_beat');
        const { rawPreSec, category } = estimateRawPreUtteranceSec(cur.spec, cur.consonantVelocity, prevWasGemBeat);
        cur.onsetCategory = category;
        if (rawPreSec > 0.001) {
            let maxHeadroom;
            if (!prev) {
                maxHeadroom = Math.min(0.130, leadSil - 0.015);
            }
            else if (prev.spec.kind === 'rest' || prev.spec.kind === 'geminate_beat') {
                const prevDur = prev.nominalEnd - prev.beatTime;
                maxHeadroom = Math.min(0.135, Math.max(0.018, prevDur - 0.015));
            }
            else {
                const prevDur = prev.nominalEnd - prev.beatTime;
                const prevHasEnCoda = Boolean(prev.sustainedSpec?.lang === 'en' &&
                    !prev.defersTailToMelisma &&
                    (prev.sustainedSpec.enSyl?.coda.length ?? 0) > 0);
                const borrowFrac = prevHasEnCoda ? 0.38 : 0.42;
                maxHeadroom = Math.min(0.118, Math.max(0.020, prevDur * borrowFrac));
            }
            const preSec = Math.min(rawPreSec, maxHeadroom);
            cur.preUtteranceSec = preSec;
            if (prev) {
                prev.effectiveEnd = Math.max(prev.beatTime + 0.028, cur.beatTime - preSec);
            }
        }
    }
    const totalDuration = beatCursor + tailSil;
    // Compute reference F0 from median of pitched notes (or voice default)
    const pitchedMidis = items
        .filter((it) => it.midi !== null)
        .map((it) => it.midi)
        .sort((a, b) => a - b);
    const medianMidi = pitchedMidis.length > 0
        ? pitchedMidis[pitchedMidis.length >> 1]
        : gender === 'male'
            ? 55
            : 64;
    const f0Ref = clamp(midiToHz(medianMidi), 65.0, 780.0);
    // Deterministic seed
    let seed = score.seed ?? 20261204;
    if (score.seed === undefined) {
        let h = 2166136261;
        for (const it of items) {
            const s = `${it.midi ?? 0}:${it.spec.displayText}`;
            for (let c = 0; c < s.length; c++) {
                h ^= s.charCodeAt(c);
                h = Math.imul(h, 16777619);
            }
        }
        seed = h >>> 0;
    }
    // -------------------------------------------------------------------------
    // Pass 2: Synthesize Continuous Saitou 2nd-Order Pitch & AM-FM Vibrato Curve
    // -------------------------------------------------------------------------
    const pitchSpecs = items.map((it) => ({
        beatTime: it.beatTime,
        endTime: it.nominalEnd,
        midi: it.midi,
        isMelisma: it.spec.kind === 'melisma',
        portamento: it.portamento,
        legato: it.legato,
        onsetCategory: it.onsetCategory,
        dynamics: it.dynamics,
        lexicalTone: it.spec.zhLexicalTone,
        ornament: it.ornament,
        sigh: it.sigh,
        vibrato: it.vibrato,
    }));
    const pitchContour = buildSingingPitchContour(pitchSpecs, totalDuration, style, score.vibrato, toneMode, seed, gender);
    // -------------------------------------------------------------------------
    // Pass 3: Emit Pre-Utterance Consonants, Tuned Vowel Nuclei & Melisma Codas
    // -------------------------------------------------------------------------
    const knots = [];
    const landmarks = [];
    const stopClosures = [];
    const consonants = [];
    const notesGT = [];
    const phonesGT = [];
    const eventsGT = [];
    const pushKnot = (rawT, props) => {
        const minT = knots.length > 0 ? knots[knots.length - 1].t + 1e-4 : 0.0;
        const t = Math.max(minT, rawT);
        const bws = props.bw ?? [bwBase[0], bwBase[1], bwBase[2], bwBase[3]];
        knots.push({
            t,
            f0: props.f0,
            av: clamp(props.av, 0.0, 1.15),
            rd: clamp(props.rd + rdBias, 0.55, 2.45),
            ah: clamp(props.ah ?? 0.0, 0.0, 1.1),
            wNas: clamp(props.wNas ?? 0.0, 0.0, 1.0),
            nasZeroHz: props.nasZeroHz ?? nasZeroN,
            wLat: clamp(props.wLat ?? 0.0, 0.0, 1.0),
            voicedStop: clamp(props.voicedStop ?? 0.0, 0.0, 1.0),
            creak: 0.0,
            f1: props.formants[0],
            f2: props.formants[1],
            f3: props.formants[2],
            f4: props.formants[3],
            bw1: bws[0],
            bw2: bws[1],
            bw3: bws[2],
            bw4: bws[3],
        });
    };
    const addPhone = (xmin, xmax, text, role) => {
        if (xmax - xmin < 1e-4)
            return;
        if (phonesGT.length > 0 && xmin > phonesGT[phonesGT.length - 1].xmax + 1e-4) {
            const last = phonesGT[phonesGT.length - 1];
            if (last.role === 'silence' && last.text === '') {
                last.xmax = xmin;
            }
            else {
                phonesGT.push({ xmin: last.xmax, xmax: xmin, text: '', role: 'silence' });
            }
        }
        else if (phonesGT.length === 0 && xmin > 1e-4) {
            phonesGT.push({ xmin: 0.0, xmax: xmin, text: '', role: 'silence' });
        }
        const last = phonesGT.length > 0 ? phonesGT[phonesGT.length - 1] : null;
        const start = last ? last.xmax : xmin;
        if (xmax > start + 1e-4) {
            phonesGT.push({ xmin: start, xmax, text, role });
        }
    };
    const getPrimarySpeechFormants = (sub) => {
        if (!sub) {
            return getRawSpeechFormants(lang === 'zh' ? 'a_mid' : lang === 'ja' ? 'a' : 'AA');
        }
        if (sub.lang === 'zh') {
            const k = sub.zhMedialKey ?? sub.zhNucleusKey ?? 'a_mid';
            return getRawSpeechFormants(k);
        }
        if (sub.lang === 'ja') {
            return getRawSpeechFormants(sub.jaVowelKey ?? 'a');
        }
        const enK = sub.enSyl?.primaryVowelKey ?? 'AA';
        return getRawSpeechFormants(enK);
    };
    // Anchor t = 0
    const firstPitchedItem = items.find((it) => it.sustainedSpec !== null);
    const initBaseForm = getPrimarySpeechFormants(firstPitchedItem?.sustainedSpec ?? null);
    const initP0 = pitchContour.sampleAt(0.0);
    const initForm = tuneSingingFormants({
        baseFormants: initBaseForm,
        f0Hz: initP0.f0Hz,
        dynamics: 0.65,
        gender,
        style,
        f1Tracking,
        vibSignal: 0.0,
    });
    let prevFormants = initForm;
    let prevEndedVoiced = false;
    let prevEndAv = 0.0;
    pushKnot(0.0, {
        f0: initP0.f0Hz,
        av: 0.0,
        rd: baseRd + 0.18,
        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
        formants: initForm,
    });
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const prevIt = i > 0 ? items[i - 1] : null;
        const nextIt = i + 1 < items.length ? items[i + 1] : null;
        const prevWasGemBeat = Boolean(prevIt && prevIt.spec.kind === 'geminate_beat');
        // Check whether the NEXT item begins with a voiceless obstruction or rest
        const nextPreInfo = nextIt
            ? estimateRawPreUtteranceSec(nextIt.spec, nextIt.consonantVelocity, it.spec.kind === 'geminate_beat')
            : { rawPreSec: 0, category: 'none', startsVoiceless: true };
        const nextIsVoicedContinuation = Boolean(nextIt &&
            nextIt.legato &&
            nextIt.midi !== null &&
            !nextPreInfo.startsVoiceless &&
            nextIt.spec.kind !== 'rest' &&
            nextIt.spec.kind !== 'geminate_beat');
        // -----------------------------------------------------------------------
        // Case A: Musical Rest or Inhalation Breath
        // -----------------------------------------------------------------------
        if (it.spec.kind === 'rest') {
            const tStart = it.beatTime;
            const tEnd = it.effectiveEnd;
            const dur = Math.max(0.01, tEnd - tStart);
            const pMid = pitchContour.sampleAt(tStart + dur * 0.5);
            if (it.breath && dur >= 0.14) {
                const brDur = Math.min(0.26, dur * 0.72);
                const tBrStart = Math.max(tStart + 0.015, tEnd - brDur - 0.018);
                const tBrEnd = Math.max(tBrStart + 0.06, tEnd - 0.016);
                const brForm = gender === 'male' ? [510, 1360, 2480, 3500] : [575, 1540, 2860, 4020];
                pushKnot(tBrStart, {
                    f0: pMid.f0Hz,
                    av: 0.0,
                    ah: 0.0,
                    rd: 1.55,
                    bw: [openGlotBw1 * 1.15, openGlotBw2 * 1.15, bwBase[2], bwBase[3]],
                    formants: brForm,
                });
                pushKnot(0.5 * (tBrStart + tBrEnd), {
                    f0: pMid.f0Hz,
                    av: 0.0,
                    ah: 0.055,
                    rd: 1.62,
                    bw: [openGlotBw1 * 1.25, openGlotBw2 * 1.25, bwBase[2], bwBase[3]],
                    formants: brForm,
                });
                pushKnot(tBrEnd, {
                    f0: pMid.f0Hz,
                    av: 0.0,
                    ah: 0.0,
                    rd: 1.50,
                    bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                    formants: brForm,
                });
                consonants.push({
                    start: tBrStart,
                    end: tBrEnd,
                    kind: 'fricative',
                    useJetModel: false,
                    bpLow: 420 * consFreqScale,
                    bpHigh: 3300 * consFreqScale,
                    peak1: brForm[1],
                    peak2: brForm[2],
                    bw1: 520 * consFreqScale,
                    bw2: 860 * consFreqScale,
                    hpStages: 1,
                    lpStages: 2,
                    softLpHz: 2250 * consFreqScale,
                    ampRel: 0.0095,
                    attackMs: Math.round((tBrEnd - tBrStart) * 420),
                    releaseMs: Math.round((tBrEnd - tBrStart) * 420),
                });
                addPhone(tBrStart, tBrEnd, 'h', 'breath_inhale');
                eventsGT.push({ t: tBrStart, kind: '换气', label: '乐句吸气' });
            }
            else {
                pushKnot(tStart + 0.010, {
                    f0: pMid.f0Hz,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.16,
                    bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                    formants: prevFormants,
                });
                addPhone(tStart, tEnd, '', 'silence');
            }
            notesGT.push({
                index: i,
                xmin: tStart,
                beatTime: tStart,
                xmax: tEnd,
                text: it.spec.displayText,
                phonetic: '',
                midi: null,
                f0Hz: 0,
                preUtteranceSec: 0,
                isMelisma: false,
                isRest: true,
            });
            prevEndedVoiced = false;
            prevEndAv = 0.0;
            continue;
        }
        // -----------------------------------------------------------------------
        // Case B: Standalone Japanese Sokuon Geminate Closure Beat (`っ`)
        // -----------------------------------------------------------------------
        if (it.spec.kind === 'geminate_beat') {
            const tStart = it.beatTime;
            const tEnd = it.effectiveEnd;
            const pAt = pitchContour.sampleAt(tStart);
            stopClosures.push({ start: tStart, end: tEnd });
            pushKnot(tStart + 0.004, {
                f0: pAt.f0Hz,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.14,
                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                formants: prevFormants,
            });
            pushKnot(Math.max(tStart + 0.010, tEnd - 0.004), {
                f0: pAt.f0Hz,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.14,
                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                formants: prevFormants,
            });
            addPhone(tStart, tEnd, 'Q', 'sokuon_closure');
            notesGT.push({
                index: i,
                xmin: tStart,
                beatTime: tStart,
                xmax: tEnd,
                text: 'っ',
                phonetic: 'Q',
                midi: null,
                f0Hz: 0,
                preUtteranceSec: 0,
                isMelisma: false,
                isRest: true,
            });
            prevEndedVoiced = false;
            prevEndAv = 0.0;
            continue;
        }
        // -----------------------------------------------------------------------
        // Case C: Pitched Lyric Note or Melisma Continuation
        // -----------------------------------------------------------------------
        const activeSub = it.sustainedSpec;
        const isMelisma = it.spec.kind === 'melisma';
        const tBeat = it.beatTime;
        const tConsStart = tBeat - it.preUtteranceSec;
        const tRimeEnd = Math.max(tBeat + 0.032, it.effectiveEnd);
        const rimeDur = tRimeEnd - tBeat;
        const pBeat = pitchContour.sampleAt(tBeat);
        const firstSpeechVowel = getPrimarySpeechFormants(activeSub);
        const tunedOnsetVowel = tuneSingingFormants({
            baseFormants: firstSpeechVowel,
            f0Hz: pBeat.f0Hz,
            dynamics: it.dynamics,
            gender,
            style,
            f1Tracking,
            vibSignal: pBeat.vibSignal,
        });
        // =======================================================================
        // Branch C-EN: English Singing Synthesis (Clusters, 86/14 Diphthongs, Codas)
        // =======================================================================
        if (activeSub.lang === 'en') {
            const enSyl = activeSub.enSyl;
            let onsetLocusForm = null;
            let onsetLocusWeight = 0.0;
            let onsetTransSec = 0.0;
            let onsetAhCarry = 0.0;
            let isNasalOnset = false;
            let iniNasZero = nasZeroN;
            let breathyOnsetFromH = false;
            if (!isMelisma && it.spec.enLiaisonLabel) {
                eventsGT.push({
                    t: tConsStart,
                    kind: '连诵',
                    label: it.spec.enLiaisonLabel,
                });
            }
            // 1. English Pre-Utterance Onset Cluster Synthesis in [tConsStart, tBeat]
            if (!isMelisma && it.preUtteranceSec > 0.003 && enSyl.onset.length > 0) {
                const preDur = it.preUtteranceSec;
                const clusterPlan = buildEnglishOnsetClusterPlan(enSyl, it.consonantVelocity);
                const segs = clusterPlan.segments;
                const scaleRatio = preDur / Math.max(1e-4, clusterPlan.rawPreSec);
                let segCursor = tConsStart;
                for (let cIdx = 0; cIdx < segs.length; cIdx++) {
                    const seg = segs[cIdx];
                    const cItem = seg.item;
                    const sp = seg.spec;
                    const isLastInCluster = cIdx === segs.length - 1;
                    const tSeg0 = segCursor;
                    const tSeg1 = isLastInCluster ? tBeat : segCursor + seg.rawDurSec * scaleRatio;
                    const segDur = Math.max(0.008, tSeg1 - tSeg0);
                    segCursor = tSeg1;
                    const pSegMid = pitchContour.sampleAt(0.5 * (tSeg0 + tSeg1));
                    const pSegEnd = pitchContour.sampleAt(tSeg1);
                    const afterS = cIdx > 0 && segs[cIdx - 1].item.sym === 'S';
                    const nextInCluster = !isLastInCluster ? segs[cIdx + 1] : null;
                    const rawLoc = getEnglishConsonantLocus(sp, firstSpeechVowel, gender, invVt, profile.formantScale);
                    const closedLoc = ENGLISH_CLOSED_CONSONANT_SPECS.has(cItem.specKey)
                        ? tuneClosedEnglishFormants(rawLoc, pSegMid.f0Hz, it.dynamics, 0.0)
                        : rawLoc;
                    const nextTargetForm = nextInCluster
                        ? (() => {
                            const nxtRaw = getEnglishConsonantLocus(nextInCluster.spec, firstSpeechVowel, gender, invVt, profile.formantScale);
                            return ENGLISH_CLOSED_CONSONANT_SPECS.has(nextInCluster.item.specKey)
                                ? tuneClosedEnglishFormants(nxtRaw, pSegEnd.f0Hz, it.dynamics, 0.0)
                                : nxtRaw;
                        })()
                        : tunedOnsetVowel;
                    if (sp.kind === 'stop_asp' || sp.kind === 'stop_unasp') {
                        // Post-/s/ de-aspiration rule: S + P/T/K is ALWAYS unaspirated (~28ms cl + ~12ms VOT)
                        const isAsp = sp.kind === 'stop_asp' && !afterS && !cItem.fromLiaison;
                        const votMax = afterS ? 0.014 : isAsp ? 0.044 : 0.017;
                        const votMin = afterS ? 0.009 : isAsp ? 0.016 : 0.010;
                        const votDur = clamp(segDur * (1.0 - seg.closureFrac), votMin, Math.min(votMax, segDur * 0.55));
                        const tRel = Math.max(tSeg0 + 0.010, tSeg1 - votDur);
                        const burstDur = clamp(sp.burstSec ?? 0.008, 0.005, Math.max(0.005, votDur * 0.65));
                        stopClosures.push({ start: tSeg0, end: tRel });
                        pushKnot(tSeg0 + 0.002, {
                            f0: pSegMid.f0Hz,
                            av: 0.0,
                            ah: 0.0,
                            rd: sp.onsetRd,
                            bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                            formants: blendFormants(prevFormants, rawLoc, 0.30),
                        });
                        pushKnot(tRel - 0.002, {
                            f0: pSegEnd.f0Hz,
                            av: 0.0,
                            ah: 0.0,
                            rd: sp.onsetRd,
                            bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                            formants: blendFormants(rawLoc, nextTargetForm, 0.16),
                        });
                        const ahPeak = isAsp ? (sp.ahLevel ?? 0.56) * 0.78 : afterS ? 0.10 : 0.14;
                        pushKnot(tRel + (tSeg1 - tRel) * 0.45, {
                            f0: pSegEnd.f0Hz,
                            av: 0.0,
                            ah: ahPeak,
                            rd: isAsp ? 1.38 : sp.onsetRd,
                            bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                            formants: blendFormants(rawLoc, nextTargetForm, isAsp ? 0.44 : 0.25),
                        });
                        pushKnot(tSeg1 - 0.002, {
                            f0: pSegEnd.f0Hz,
                            av: 0.0,
                            ah: ahPeak * 0.34,
                            rd: isAsp ? 1.22 : sp.onsetRd,
                            bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                            formants: blendFormants(rawLoc, nextTargetForm, isAsp ? 0.68 : 0.34),
                        });
                        const bp = sp.bp ?? [1000, 4400];
                        const peaks = sp.peaks ?? [1750, 3050];
                        const bw = sp.bw ?? [340, 560];
                        const bPeak1 = sp.velar
                            ? clamp(rawLoc[1] * 1.06, 1180 * consFreqScale, 2500 * consFreqScale)
                            : peaks[0] * consFreqScale;
                        const bPeak2 = sp.velar ? rawLoc[2] : peaks[1] * consFreqScale;
                        consonants.push({
                            start: tRel,
                            end: tRel + (sp.velar ? Math.max(burstDur, 0.0095) : burstDur),
                            kind: 'burst',
                            bpLow: (sp.velar ? 1150 : bp[0]) * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            peak1: bPeak1,
                            peak2: bPeak2,
                            bw1: (sp.velar ? 220 : bw[0]) * consFreqScale,
                            bw2: (sp.velar ? 440 : bw[1]) * consFreqScale,
                            hpStages: sp.velar ? 2 : (sp.hpStages ?? 1),
                            softLpHz: (sp.softLpHz ?? 4800) * consFreqScale,
                            stepMix: sp.velar ? 0.12 : (sp.stepMix ?? 0.34),
                            burstPeakMul: sp.velar ? 1.65 : 1.50,
                            ampRel: (sp.burstAmp ?? 0.35) * (cItem.fromLiaison ? 0.85 : 1.0),
                            attackMs: 0.55,
                        });
                        if ((isAsp && votDur > 0.018) || sp.velar) {
                            consonants.push({
                                start: tRel + burstDur * 0.40,
                                end: tSeg1 + 0.002,
                                kind: 'affricate',
                                bpLow: bp[0] * consFreqScale,
                                bpHigh: bp[1] * consFreqScale,
                                peak1: bPeak1,
                                peak2: bPeak2,
                                bw1: (sp.velar ? 235 : bw[0]) * consFreqScale,
                                bw2: (sp.velar ? 480 : bw[1]) * consFreqScale,
                                hpStages: sp.hpStages ?? 1,
                                softLpHz: (sp.softLpHz ?? 4800) * consFreqScale,
                                ampRel: sp.velar && !isAsp
                                    ? 0.082
                                    : (sp.fricAmp ?? 0.085) * (nextInCluster ? 0.95 : 0.85),
                                attackMs: 1.4,
                                crestFrac: 0.24,
                                endFloor: 0.12,
                            });
                        }
                        landmarks.push(tSeg0, tRel, tSeg1);
                        addPhone(cItem.fromLiaison ? tSeg0 : tRel, tSeg1, cItem.ipa, isAsp ? 'aspiration' : 'stop_release');
                        prevFormants = blendFormants(rawLoc, nextTargetForm, isAsp ? 0.68 : 0.34);
                        prevEndedVoiced = false;
                        if (isLastInCluster) {
                            onsetLocusForm = rawLoc;
                            onsetLocusWeight = isAsp ? 0.28 : 0.48;
                            onsetTransSec = Math.min(rimeDur * 0.30, sp.transSec ?? 0.034);
                            onsetAhCarry = isAsp ? ahPeak * 0.16 : 0.02;
                        }
                    }
                    else if (sp.kind === 'stop_voiced') {
                        const votDur = clamp(segDur * 0.24, 0.008, 0.012);
                        const tRel = Math.max(tSeg0 + 0.010, tSeg1 - votDur);
                        const burstDur = clamp(sp.burstSec ?? 0.007, 0.005, votDur);
                        const gState = computeSingingGlottalParams(pSegMid.f0Hz, f0Ref, it.dynamics * 0.85, gender, baseRd, style, 0.0);
                        const vBarAv = clamp(gState.av * 0.56, 0.34, 0.46);
                        stopClosures.push({ start: tSeg0, end: tRel });
                        pushKnot(tSeg0 + 0.003, {
                            f0: pSegMid.f0Hz,
                            av: prevEndedVoiced ? 0.40 * prevEndAv + 0.60 * vBarAv : vBarAv * 0.80,
                            rd: gState.rd + 0.06,
                            voicedStop: 0.88,
                            bw: computeSingingBandwidths(bwBase, pSegMid.f0Hz, false),
                            formants: closedLoc,
                        });
                        pushKnot(tRel - 0.002, {
                            f0: pSegEnd.f0Hz,
                            av: vBarAv * 0.94,
                            rd: gState.rd + 0.05,
                            voicedStop: 0.84,
                            bw: computeSingingBandwidths(bwBase, pSegEnd.f0Hz, false),
                            formants: closedLoc,
                        });
                        pushKnot(tSeg1 - 0.002, {
                            f0: pSegEnd.f0Hz,
                            av: vBarAv * 1.15,
                            rd: gState.rd + 0.02,
                            voicedStop: 0.0,
                            bw: computeSingingBandwidths(bwBase, pSegEnd.f0Hz, false),
                            formants: closedLoc,
                        });
                        const bp = sp.bp ?? [900, 3950];
                        const peaks = sp.peaks ?? [1620, 2820];
                        const bw = sp.bw ?? [300, 520];
                        const bPeak1 = sp.velar
                            ? clamp(closedLoc[1] * 1.04, 1000 * consFreqScale, 2350 * consFreqScale)
                            : peaks[0] * consFreqScale;
                        consonants.push({
                            start: tRel,
                            end: tRel + burstDur,
                            kind: 'burst',
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            peak1: bPeak1,
                            peak2: peaks[1] * consFreqScale,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            hpStages: sp.hpStages ?? 1,
                            softLpHz: (sp.softLpHz ?? 4200) * consFreqScale,
                            stepMix: sp.stepMix ?? 0.32,
                            burstPeakMul: 1.25,
                            ampRel: (sp.burstAmp ?? 0.22) * 0.92,
                            attackMs: 0.65,
                        });
                        landmarks.push(tSeg0, tRel, tSeg1);
                        addPhone(tSeg0, tSeg1, cItem.ipa, 'voiced_stop');
                        prevFormants = closedLoc;
                        prevEndedVoiced = true;
                        prevEndAv = vBarAv * 1.15;
                        if (isLastInCluster) {
                            onsetLocusForm = closedLoc;
                            onsetLocusWeight = 0.52;
                            onsetTransSec = Math.min(rimeDur * 0.30, sp.transSec ?? 0.036);
                        }
                    }
                    else if (sp.kind === 'affricate_voiceless' || sp.kind === 'affricate_voiced') {
                        const isVoiced = sp.voiced;
                        const tRel = tSeg0 + Math.max(0.012, segDur * seg.closureFrac);
                        const bp = sp.bp ?? [2050, 7000];
                        const peaks = sp.peaks ?? [2880, 4580];
                        const bw = sp.bw ?? [700, 1080];
                        stopClosures.push({ start: tSeg0, end: tRel });
                        if (isVoiced) {
                            const vAv = 0.38;
                            pushKnot(tSeg0 + 0.003, {
                                f0: pSegMid.f0Hz,
                                av: vAv,
                                rd: baseRd + 0.08,
                                voicedStop: 0.86,
                                bw: computeSingingBandwidths(bwBase, pSegMid.f0Hz, false),
                                formants: closedLoc,
                            });
                            pushKnot(tRel + (tSeg1 - tRel) * 0.5, {
                                f0: pSegEnd.f0Hz,
                                av: vAv * 1.05,
                                rd: baseRd + 0.09,
                                voicedStop: 0.36,
                                bw: computeSingingBandwidths(bwBase, pSegEnd.f0Hz, false),
                                formants: closedLoc,
                            });
                            pushKnot(tSeg1 - 0.0025, {
                                f0: pSegEnd.f0Hz,
                                av: vAv * 1.18,
                                rd: sp.onsetRd,
                                voicedStop: 0.0,
                                bw: computeSingingBandwidths(bwBase, pSegEnd.f0Hz, false),
                                formants: closedLoc,
                            });
                        }
                        else {
                            const ahLvl = (sp.ahLevel ?? 0.38) * 0.75;
                            pushKnot(tSeg0 + 0.002, {
                                f0: pSegMid.f0Hz,
                                av: 0.0,
                                ah: 0.0,
                                rd: sp.onsetRd,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: rawLoc,
                            });
                            pushKnot(tRel + (tSeg1 - tRel) * 0.55, {
                                f0: pSegEnd.f0Hz,
                                av: 0.0,
                                ah: ahLvl * 0.65,
                                rd: 1.38,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: blendFormants(rawLoc, nextTargetForm, 0.34),
                            });
                            pushKnot(tSeg1 - 0.0025, {
                                f0: pSegEnd.f0Hz,
                                av: 0.0,
                                ah: ahLvl * 0.45,
                                rd: 1.24,
                                bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                                formants: blendFormants(rawLoc, nextTargetForm, 0.56),
                            });
                            onsetAhCarry = ahLvl * 0.16;
                        }
                        consonants.push({
                            start: tRel,
                            end: tSeg1 + 0.003,
                            kind: 'affricate',
                            useJetModel: true,
                            manner: 'affricate_unasp',
                            holdFrac: 0.58,
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            zeroHz: (sp.zeroHz ?? 1560) * consFreqScale,
                            peak1: peaks[0] * consFreqScale,
                            peak2: peaks[1] * consFreqScale,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            w1: sp.w1,
                            w2: sp.w2,
                            jetMix: sp.jetMix,
                            jetLow: (sp.jetLow ?? 2400) * consFreqScale,
                            jetShelfDb: sp.jetShelfDb,
                            earDipDb: sp.earDipDb,
                            hpStages: sp.hpStages ?? 2,
                            lpStages: sp.lpStages ?? 2,
                            softLpHz: (sp.softLpHz ?? 7400) * consFreqScale,
                            voiceMod: isVoiced ? (sp.voiceMod ?? 0.84) : 0.0,
                            ampRel: (sp.fricAmp ?? 0.20) * 0.86,
                            attackMs: 1.4,
                            endFloor: 0.16,
                        });
                        landmarks.push(tSeg0, tRel, tSeg1);
                        addPhone(isVoiced ? tSeg0 : tRel, tSeg1, cItem.ipa, isVoiced ? 'voiced_affricate' : 'affricate_release');
                        prevFormants = isVoiced ? closedLoc : rawLoc;
                        prevEndedVoiced = isVoiced;
                        prevEndAv = isVoiced ? 0.45 : 0.0;
                        if (isLastInCluster) {
                            onsetLocusForm = isVoiced ? closedLoc : rawLoc;
                            onsetLocusWeight = 0.44;
                            onsetTransSec = Math.min(rimeDur * 0.30, sp.transSec ?? 0.038);
                        }
                    }
                    else if (sp.kind === 'fricative') {
                        const isVoiced = sp.voiced;
                        const nextIsStop = Boolean(nextInCluster &&
                            (nextInCluster.spec.kind === 'stop_unasp' ||
                                nextInCluster.spec.kind === 'stop_asp' ||
                                nextInCluster.spec.kind === 'stop_voiced'));
                        const bp = sp.bp ?? [1500, 8000];
                        const peaks = sp.peaks ?? [3000, 6000];
                        const bw = sp.bw ?? [1100, 1600];
                        if (isVoiced) {
                            const vAv = sp.ipa === 'ð' ? 0.40 : 0.44;
                            const vStopAmt = sp.ipa === 'ð' ? 0.24 : 0.34;
                            pushKnot(tSeg0 + 0.004, {
                                f0: pSegMid.f0Hz,
                                av: prevEndedVoiced ? 0.35 * prevEndAv + 0.65 * vAv : vAv * 0.78,
                                ah: 0.015,
                                rd: baseRd + 0.06,
                                voicedStop: vStopAmt,
                                bw: [bwBase[0] + 44, bwBase[1] + 54, bwBase[2], bwBase[3]],
                                formants: closedLoc,
                            });
                            pushKnot(tSeg0 + segDur * 0.56, {
                                f0: pSegEnd.f0Hz,
                                av: vAv * 1.04,
                                ah: 0.015,
                                rd: baseRd + 0.05,
                                voicedStop: vStopAmt * 0.80,
                                bw: [bwBase[0] + 40, bwBase[1] + 50, bwBase[2], bwBase[3]],
                                formants: closedLoc,
                            });
                            pushKnot(tSeg1 - 0.0025, {
                                f0: pSegEnd.f0Hz,
                                av: vAv * 1.18,
                                ah: 0.008,
                                rd: sp.onsetRd,
                                voicedStop: 0.0,
                                bw: computeSingingBandwidths(bwBase, pSegEnd.f0Hz, false),
                                formants: closedLoc,
                            });
                        }
                        else {
                            const ahRel = (sp.ahRelease ?? 0.08) * 0.80;
                            pushKnot(tSeg0 + 0.004, {
                                f0: pSegMid.f0Hz,
                                av: 0.0,
                                ah: 0.0,
                                rd: sp.onsetRd,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: blendFormants(prevFormants, rawLoc, 0.32),
                            });
                            pushKnot(tSeg0 + segDur * 0.52, {
                                f0: pSegEnd.f0Hz,
                                av: 0.0,
                                ah: ahRel * 0.65,
                                rd: 1.24,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: blendFormants(rawLoc, nextTargetForm, 0.24),
                            });
                            pushKnot(tSeg1 - 0.002, {
                                f0: pSegEnd.f0Hz,
                                av: 0.0,
                                ah: nextIsStop ? 0.0 : ahRel * 0.50,
                                rd: sp.onsetRd,
                                bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                                formants: blendFormants(rawLoc, nextTargetForm, nextIsStop ? 0.20 : 0.46),
                            });
                            if (!nextIsStop)
                                onsetAhCarry = ahRel * 0.25;
                        }
                        consonants.push({
                            start: tSeg0,
                            end: tSeg1 + (nextIsStop ? 0.001 : 0.004),
                            kind: 'fricative',
                            useJetModel: Boolean(sp.sibilant),
                            manner: sp.sibilant ? 'fricative_sib' : undefined,
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            zeroHz: sp.zeroHz ? sp.zeroHz * consFreqScale : undefined,
                            peak1: peaks[0] * consFreqScale,
                            peak2: peaks[1] * consFreqScale,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            w1: sp.w1,
                            w2: sp.w2,
                            jetMix: sp.jetMix,
                            jetLow: (sp.jetLow ?? 2200) * consFreqScale,
                            jetShelfDb: sp.jetShelfDb,
                            earDipDb: sp.earDipDb,
                            hpStages: sp.hpStages ?? 1,
                            lpStages: sp.lpStages ?? 2,
                            softLpHz: (sp.softLpHz ?? 9000) * consFreqScale,
                            voiceMod: isVoiced ? (sp.voiceMod ?? 0.84) : 0.0,
                            ampRel: (sp.fricAmp ?? 0.09) * 0.84,
                            attackMs: sp.ipa === 'ð' ? 12 : 18,
                            releaseMs: nextIsStop ? 8 : 16,
                        });
                        landmarks.push(tSeg0, tSeg1);
                        addPhone(tSeg0, tSeg1, cItem.ipa, isVoiced ? 'voiced_fricative' : 'fricative');
                        prevFormants = isVoiced ? closedLoc : rawLoc;
                        prevEndedVoiced = isVoiced;
                        prevEndAv = isVoiced ? 0.48 : 0.0;
                        if (isLastInCluster) {
                            onsetLocusForm = isVoiced ? closedLoc : rawLoc;
                            onsetLocusWeight = 0.42;
                            onsetTransSec = Math.min(rimeDur * 0.30, sp.transSec ?? 0.036);
                        }
                    }
                    else if (sp.kind === 'glottal_fric') {
                        // Cavity-shaped breathy vowel onset (/h/ in "how", "high")
                        const ahLvl = (sp.ahLevel ?? 0.46) * 0.82;
                        const hForm = nextTargetForm;
                        pushKnot(tSeg0 + 0.004, {
                            f0: pSegMid.f0Hz,
                            av: prevEndedVoiced ? 0.16 : 0.0,
                            ah: ahLvl * 0.70,
                            rd: 1.32,
                            bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                            formants: prevEndedVoiced ? blendFormants(prevFormants, hForm, 0.72) : hForm,
                        });
                        pushKnot(tSeg0 + segDur * 0.48, {
                            f0: pSegEnd.f0Hz,
                            av: prevEndedVoiced ? 0.20 : 0.0,
                            ah: ahLvl,
                            rd: 1.28,
                            bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                            formants: hForm,
                        });
                        pushKnot(tSeg1 - 0.002, {
                            f0: pSegEnd.f0Hz,
                            av: prevEndedVoiced ? 0.34 : 0.16,
                            ah: ahLvl * 0.12,
                            rd: 1.12,
                            bw: [openGlotBw1 * 0.82, openGlotBw2 * 0.84, bwBase[2], bwBase[3]],
                            formants: hForm,
                        });
                        consonants.push({
                            start: tSeg0,
                            end: tSeg1,
                            kind: 'fricative',
                            bpLow: clamp(hForm[1] * 0.52, 520 * consFreqScale, 1550 * consFreqScale),
                            bpHigh: clamp(hForm[3] * 1.22, 3600 * consFreqScale, 6000 * consFreqScale),
                            peak1: clamp(hForm[1], 750, 3300),
                            peak2: clamp(hForm[2], 1650, 4200),
                            bw1: 580 * consFreqScale,
                            bw2: 920 * consFreqScale,
                            hpStages: 1,
                            softLpHz: 5600 * consFreqScale,
                            ampRel: (sp.fricAmp ?? 0.046) * 0.85,
                            attackMs: 14,
                            releaseMs: 14,
                        });
                        landmarks.push(tSeg0, tSeg1);
                        addPhone(tSeg0, tSeg1, 'h', 'fricative');
                        prevFormants = hForm;
                        prevEndedVoiced = false;
                        breathyOnsetFromH = isLastInCluster;
                        onsetAhCarry = ahLvl * 0.10;
                    }
                    else if (sp.kind === 'tap') {
                        // American alveolar flap [ɾ] (e.g. second syllable of "little")
                        const tMid = 0.5 * (tSeg0 + tSeg1);
                        stopClosures.push({ start: tMid - 0.004, end: tMid + 0.003 });
                        pushKnot(tSeg0 + 0.002, {
                            f0: pSegMid.f0Hz,
                            av: 0.30,
                            rd: baseRd + 0.06,
                            voicedStop: 0.42,
                            bw: computeSingingBandwidths(bwBase, pSegMid.f0Hz, false),
                            formants: blendFormants(prevFormants, closedLoc, 0.78),
                        });
                        pushKnot(tMid, {
                            f0: pSegEnd.f0Hz,
                            av: 0.10,
                            rd: baseRd + 0.10,
                            voicedStop: 0.85,
                            bw: [bwBase[0] + 36, bwBase[1] + 44, bwBase[2], bwBase[3]],
                            formants: closedLoc,
                        });
                        pushKnot(tSeg1 - 0.0015, {
                            f0: pSegEnd.f0Hz,
                            av: 0.52,
                            rd: baseRd + 0.02,
                            voicedStop: 0.0,
                            bw: computeSingingBandwidths(bwBase, pSegEnd.f0Hz, false),
                            formants: closedLoc,
                        });
                        const bp = sp.bp ?? [1850, 5600];
                        const peaks = sp.peaks ?? [2750, 4200];
                        const bw = sp.bw ?? [460, 760];
                        consonants.push({
                            start: tMid + 0.002,
                            end: tMid + 0.008,
                            kind: 'burst',
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            peak1: peaks[0] * consFreqScale,
                            peak2: peaks[1] * consFreqScale,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            hpStages: 1,
                            softLpHz: (sp.softLpHz ?? 5800) * consFreqScale,
                            stepMix: 0.18,
                            burstPeakMul: 1.35,
                            ampRel: 0.16,
                            attackMs: 0.6,
                        });
                        landmarks.push(tSeg0, tMid, tSeg1);
                        addPhone(tSeg0, tSeg1, 'ɾ', 'tap');
                        prevFormants = closedLoc;
                        prevEndedVoiced = true;
                        prevEndAv = 0.56;
                        if (isLastInCluster) {
                            onsetLocusForm = closedLoc;
                            onsetLocusWeight = 0.45;
                            onsetTransSec = Math.min(rimeDur * 0.25, 0.024);
                        }
                    }
                    else {
                        // Voiced sonorants: M, N, NG, L_CLEAR, L_DARK, R, W, Y
                        // Strictly maintain low anatomical F1 (`closedLoc`) before `tBeat`!
                        const gState = computeSingingGlottalParams(pSegMid.f0Hz, f0Ref, it.dynamics * 0.86, gender, baseRd, style, 0.0);
                        const isNas = sp.kind === 'nasal';
                        const isLat = sp.kind === 'lateral_clear' || sp.kind === 'lateral_dark';
                        const isGlide = sp.kind === 'glide';
                        if (isNas && isLastInCluster)
                            isNasalOnset = true;
                        const wNas = isNas ? (sp.wNas ?? 0.90) : 0.0;
                        const wLat = isLat ? (sp.wLat ?? 0.84) : 0.0;
                        const nz = cItem.sym === 'M'
                            ? nasZeroM
                            : cItem.sym === 'NG'
                                ? nasZeroNg
                                : nasZeroN;
                        if (isNas)
                            iniNasZero = nz;
                        const sonAv = isGlide
                            ? clamp(gState.av * 0.74, 0.46, 0.70)
                            : isLat
                                ? clamp(gState.av * 0.52, 0.34, 0.50)
                                : clamp(gState.av * 0.60, 0.38, 0.56);
                        pushKnot(tSeg0 + 0.003, {
                            f0: pitchContour.sampleAt(tSeg0 + 0.003).f0Hz,
                            av: prevEndedVoiced ? clamp(0.42 * prevEndAv + 0.58 * sonAv, 0.40, 0.72) : sonAv * 0.62,
                            rd: gState.rd + 0.06,
                            wNas,
                            nasZeroHz: nz,
                            wLat,
                            voicedStop: sp.kind === 'approximant_r' ? 0.14 : 0.0,
                            bw: computeSingingBandwidths(bwBase, pSegMid.f0Hz, false),
                            formants: prevEndedVoiced
                                ? blendFormants(prevFormants, closedLoc, 0.48)
                                : closedLoc,
                        });
                        pushKnot(tSeg0 + segDur * 0.54, {
                            f0: pSegMid.f0Hz,
                            av: sonAv,
                            rd: gState.rd + 0.04,
                            wNas,
                            nasZeroHz: nz,
                            wLat,
                            voicedStop: sp.kind === 'approximant_r' ? 0.10 : 0.0,
                            bw: computeSingingBandwidths(bwBase, pSegMid.f0Hz, false),
                            formants: closedLoc,
                        });
                        pushKnot(tSeg1 - 0.0025, {
                            f0: pSegEnd.f0Hz,
                            av: sonAv * 1.05,
                            rd: gState.rd + 0.02,
                            wNas: wNas * 0.80,
                            nasZeroHz: nz,
                            wLat: wLat * 0.85,
                            bw: computeSingingBandwidths(bwBase, pSegEnd.f0Hz, false),
                            formants: closedLoc,
                        });
                        if (isLat)
                            landmarks.push(tSeg1);
                        addPhone(tSeg0, tSeg1, cItem.ipa, 'sonorant_initial');
                        prevFormants = closedLoc;
                        prevEndedVoiced = true;
                        prevEndAv = sonAv * 1.05;
                        if (isLastInCluster) {
                            onsetLocusForm = closedLoc;
                            onsetLocusWeight = clamp((sp.locusWeight ?? 0.62) * 0.72, 0.20, 0.58);
                            onsetTransSec = Math.min(rimeDur * 0.30, sp.transSec ?? 0.040);
                        }
                    }
                }
            }
            else if (!prevEndedVoiced) {
                pushKnot(Math.max(0.002, tBeat - 0.005), {
                    f0: pBeat.f0Hz,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.14,
                    bw: [openGlotBw1 * 0.9, openGlotBw2 * 0.9, bwBase[2], bwBase[3]],
                    formants: tunedOnsetVowel,
                });
                landmarks.push(tBeat);
            }
            eventsGT.push({
                t: tBeat,
                kind: isMelisma ? '连音拍点' : '元音拍点',
                label: `${it.spec.displayText} 拍点 (${it.f0TargetHz.toFixed(1)} Hz)`,
            });
            // 2. Partition English Rime into Primary Vowel + 86/14 Offglide + Deferred Coda
            const effectiveCodas = it.defersTailToMelisma
                ? []
                : enSyl.coda;
            const sonorantCodas = [];
            const obstruentCodas = [];
            for (const cItem of effectiveCodas) {
                const cSpec = EN_CONSONANTS[cItem.specKey] ?? EN_CONSONANTS.T_UNASP;
                if (cSpec.sonorant && obstruentCodas.length === 0) {
                    sonorantCodas.push(cItem);
                }
                else {
                    obstruentCodas.push(cItem);
                }
            }
            const nextHasConsonantOnset = Boolean(nextIt &&
                nextIt.spec.kind === 'lyric' &&
                nextIt.spec.lang === 'en' &&
                (nextIt.spec.enSyl?.onset.length ?? 0) > 0);
            const isPhraseEndOrRest = !nextIt || nextIt.spec.kind === 'rest';
            let sonCodaDur = 0.0;
            let obsCodaDur = 0.0;
            if (sonorantCodas.length > 0 && obstruentCodas.length === 0) {
                const firstSon = sonorantCodas[0];
                if (firstSon.sym === 'R') {
                    // AA + R ("star", "are"): 80–86%+ open AA, final 65–110 ms R_CODA
                    const maxR = Math.min(0.110, rimeDur * 0.20);
                    const minR = Math.min(0.065, maxR);
                    sonCodaDur = clamp(rimeDur * 0.16, minR, maxR);
                }
                else {
                    const maxS = Math.min(0.105, rimeDur * 0.25);
                    const minS = Math.min(0.055, maxS);
                    sonCodaDur = clamp(rimeDur * 0.16, minS, maxS);
                }
            }
            else if (sonorantCodas.length === 0 && obstruentCodas.length > 0) {
                const firstObsSpec = EN_CONSONANTS[obstruentCodas[0].specKey] ?? EN_CONSONANTS.T_UNASP;
                const isPreConsStop = nextHasConsonantOnset &&
                    (firstObsSpec.kind === 'stop_unasp' || firstObsSpec.kind === 'stop_voiced');
                if (isPreConsStop) {
                    obsCodaDur = clamp(rimeDur * 0.06, Math.min(0.022, rimeDur * 0.14), Math.min(0.028, rimeDur * 0.16));
                }
                else {
                    const maxO = Math.min(0.058, rimeDur * 0.24);
                    const minO = Math.min(0.038, maxO);
                    obsCodaDur = clamp(rimeDur * 0.11, minO, maxO);
                }
            }
            else if (sonorantCodas.length > 0 && obstruentCodas.length > 0) {
                sonCodaDur = clamp(rimeDur * 0.13, Math.min(0.052, rimeDur * 0.20), Math.min(0.078, rimeDur * 0.22));
                obsCodaDur = clamp(rimeDur * 0.08, Math.min(0.030, rimeDur * 0.14), Math.min(0.048, rimeDur * 0.16));
            }
            const tVowelEnd = Math.max(tBeat + 0.026, tRimeEnd - sonCodaDur - obsCodaDur);
            const vowelDur = tVowelEnd - tBeat;
            // 86/14 Steady-Nucleus Diphthong & Sustained Syllabic Rhotic Law
            const hasDiphthongOffglide = !it.defersTailToMelisma && Boolean(enSyl.isDiphthong && enSyl.offglideVowelKey);
            const hasRhoticTail = !it.defersTailToMelisma && Boolean(enSyl.isSyllabicRhotic && enSyl.offglideVowelKey);
            let offglideDur = 0.0;
            if (hasDiphthongOffglide) {
                const maxOff = Math.min(0.105, vowelDur * 0.165);
                const minOff = Math.min(0.050, maxOff);
                offglideDur = clamp(vowelDur * 0.14, minOff, maxOff);
            }
            else if (hasRhoticTail) {
                if (vowelDur >= 0.30) {
                    const maxRh = Math.min(0.105, vowelDur * 0.19);
                    const minRh = Math.min(0.065, maxRh);
                    offglideDur = clamp(vowelDur * 0.16, minRh, maxRh);
                }
                else {
                    offglideDur = vowelDur * 0.36;
                }
            }
            const tOffglideStart = tVowelEnd - offglideDur;
            const nucFormBase = getRawSpeechFormants(enSyl.primaryVowelKey);
            const offFormBase = (hasDiphthongOffglide || hasRhoticTail) && enSyl.offglideVowelKey
                ? getRawSpeechFormants(enSyl.offglideVowelKey)
                : null;
            const tenseOnglideBase = !isMelisma && (enSyl.nucleus === 'IY' || enSyl.nucleus === 'UW')
                ? getRawSpeechFormants(`${enSyl.nucleus}_on`)
                : null;
            // Subtle place-identifying coda anticipation over final <= 26 ms of vowel
            let anticCodaForm = null;
            let anticCodaWeight = 0.0;
            if (effectiveCodas.length > 0) {
                const firstCoda = effectiveCodas[0];
                const firstCodaSpec = EN_CONSONANTS[firstCoda.specKey] ?? EN_CONSONANTS.T_UNASP;
                const endRefVowel = offFormBase ?? nucFormBase;
                if (firstCoda.sym === 'R') {
                    anticCodaForm = getRawSpeechFormants('R_CODA');
                    anticCodaWeight = 0.28;
                }
                else {
                    anticCodaForm = getEnglishConsonantLocus(firstCodaSpec, endRefVowel, gender, invVt, profile.formantScale);
                    anticCodaWeight = firstCodaSpec.kind === 'stop_unasp' && nextHasConsonantOnset ? 0.62 : 0.28;
                }
            }
            const anticSpan = anticCodaForm
                ? Math.min(effectiveCodas[0] && !enSyl.isDiphthong && nextHasConsonantOnset ? 0.038 : 0.026, vowelDur * 0.16)
                : 0.0;
            const sampleUntunedEnglishVowelAt = (t) => {
                let f = [
                    nucFormBase[0],
                    nucFormBase[1],
                    nucFormBase[2],
                    nucFormBase[3],
                ];
                if (tenseOnglideBase && t - tBeat < 0.032) {
                    const uOn = clamp((t - tBeat) / 0.032, 0.0, 1.0);
                    f = blendFormants(tenseOnglideBase, nucFormBase, cosSmooth(uOn));
                }
                else if (offFormBase && offglideDur > 0.004 && t > tOffglideStart) {
                    const rawU = clamp((t - tOffglideStart) / Math.max(1e-4, offglideDur), 0.0, 1.0);
                    const uOff = activeSub.zhIsErhua ? Math.min(1.0, rawU * 1.32) : rawU;
                    f = blendFormants(nucFormBase, offFormBase, cosSmooth(uOff));
                }
                if (anticCodaForm && anticSpan > 0.003 && t > tVowelEnd - anticSpan) {
                    const uAnt = clamp((t - (tVowelEnd - anticSpan)) / anticSpan, 0.0, 1.0);
                    f = blendFormants(f, anticCodaForm, anticCodaWeight * cosSmooth(uAnt));
                }
                return f;
            };
            const hasVoicelessFirstCoda = effectiveCodas.length > 0 &&
                !(EN_CONSONANTS[effectiveCodas[0].specKey] ?? EN_CONSONANTS.T_UNASP).voiced;
            const hasAnyCoda = effectiveCodas.length > 0;
            const vowelNeedsTaperEnd = hasVoicelessFirstCoda || (!hasAnyCoda && !nextIsVoicedContinuation);
            const vowelReleaseSpan = vowelNeedsTaperEnd
                ? !hasAnyCoda && isPhraseEndOrRest
                    ? Math.min(0.065, vowelDur * 0.28)
                    : Math.min(0.015, vowelDur * 0.16)
                : 0.0;
            const vSteps = Math.max(4, Math.ceil(vowelDur / 0.010));
            const firstCodaIsNasal = sonorantCodas.length > 0 &&
                (EN_CONSONANTS[sonorantCodas[0].specKey]?.kind === 'nasal');
            const codaNasZ = sonorantCodas[0]?.sym === 'M'
                ? nasZeroM
                : sonorantCodas[0]?.sym === 'NG'
                    ? nasZeroNg
                    : nasZeroN;
            for (let k = 0; k <= vSteps; k++) {
                const u = k / vSteps;
                const tK = tBeat + u * vowelDur;
                const dtFromBeat = tK - tBeat;
                const dtToEnd = tVowelEnd - tK;
                const pAt = pitchContour.sampleAt(tK);
                const dynAt = pAt.dynamics;
                const gAt = computeExpressiveGlottal(pAt.f0Hz, dynAt, pAt.vibSignal, pAt.rdDelta);
                const baseForm = sampleUntunedEnglishVowelAt(tK);
                let tunedForm = tuneSingingFormants({
                    baseFormants: baseForm,
                    f0Hz: pAt.f0Hz,
                    dynamics: dynAt,
                    gender,
                    style,
                    f1Tracking,
                    vibSignal: pAt.vibSignal,
                });
                if (onsetLocusForm && dtFromBeat < onsetTransSec && onsetLocusWeight > 0.01) {
                    const wLoc = onsetLocusWeight * Math.pow(1.0 - dtFromBeat / onsetTransSec, 1.55);
                    tunedForm = blendFormants(tunedForm, onsetLocusForm, wLoc);
                }
                else if (!onsetLocusForm && prevEndedVoiced && dtFromBeat < 0.034) {
                    const wCarry = 0.46 * (1.0 - cosSmooth(dtFromBeat / 0.034));
                    tunedForm = blendFormants(tunedForm, prevFormants, wCarry);
                }
                const swell = isMelisma ? 1.0 : 1.0 - 0.16 * Math.exp(-dtFromBeat / 0.024);
                const gentleArch = 1.0 + 0.045 * Math.sin(Math.PI * Math.min(1.0, u));
                let avK = gAt.av * swell * gentleArch;
                let rdK = gAt.rd;
                let ahK = dtFromBeat < 0.016 ? onsetAhCarry * (1.0 - dtFromBeat / 0.016) : 0.0;
                if (k === 0 && !isMelisma) {
                    if (breathyOnsetFromH) {
                        avK = gAt.av * 0.66;
                        rdK += 0.05;
                    }
                    else if (it.onsetCategory === 'voiceless' || !prevEndedVoiced) {
                        avK = gAt.av * dbToGain(-9.5);
                        rdK = Math.max(rdK, baseRd + 0.10);
                    }
                    else if (prevEndedVoiced) {
                        avK = clamp(0.45 * prevEndAv + 0.55 * gAt.av, 0.45, 0.92);
                    }
                }
                if (vowelReleaseSpan > 0.004 && dtToEnd < vowelReleaseSpan) {
                    const uRel = clamp(dtToEnd / vowelReleaseSpan, 0.0, 1.0);
                    if (k === vSteps) {
                        avK = 0.0;
                        ahK = !hasAnyCoda && !nextIt ? 0.022 : 0.0;
                        rdK += 0.16;
                    }
                    else {
                        const attenDb = -25.0 * Math.pow(1.0 - uRel, 1.6);
                        avK *= dbToGain(attenDb);
                        rdK += 0.12 * (1.0 - uRel);
                    }
                }
                const carryNas = isNasalOnset && dtFromBeat < 0.026
                    ? 0.48 * Math.pow(1.0 - dtFromBeat / 0.026, 1.6)
                    : 0.0;
                const preCodaNas = firstCodaIsNasal && dtToEnd < 0.044
                    ? 0.28 * cosSmooth(1.0 - dtToEnd / 0.044)
                    : 0.0;
                const wNasK = avK > 0.02 ? Math.max(carryNas, preCodaNas) : 0.0;
                const nasZK = carryNas >= preCodaNas ? iniNasZero : codaNasZ;
                pushKnot(tK, {
                    f0: pAt.f0Hz,
                    av: avK,
                    rd: rdK,
                    ah: ahK,
                    wNas: wNasK,
                    nasZeroHz: nasZK,
                    bw: computeSingingBandwidths(bwBase, pAt.f0Hz, f1Tracking),
                    formants: tunedForm,
                });
                if (k === vSteps) {
                    prevFormants = tunedForm;
                    prevEndAv = avK;
                }
            }
            const vDefIpa = EN_VOWEL_DEFS[enSyl.nucleus]?.ipa ?? 'ɑː';
            addPhone(tBeat, tVowelEnd, isMelisma ? `${vDefIpa}_melisma` : vDefIpa, 'vowel');
            // 3. Deferred English Sonorant Codas (`M, N, NG, L_DARK, R` — strictly `f1Tracking = false`!)
            let codaCursor = tVowelEnd;
            if (sonorantCodas.length > 0 && sonCodaDur > 0.005) {
                const eachSonDur = sonCodaDur / sonorantCodas.length;
                for (let sIdx = 0; sIdx < sonorantCodas.length; sIdx++) {
                    const sItem = sonorantCodas[sIdx];
                    const sSpec = EN_CONSONANTS[sItem.specKey] ?? EN_CONSONANTS.N;
                    const isLastCodaOverall = sIdx === sonorantCodas.length - 1 && obstruentCodas.length === 0;
                    const nextCodaIsVoiceless = sIdx === sonorantCodas.length - 1 &&
                        obstruentCodas.length > 0 &&
                        !(EN_CONSONANTS[obstruentCodas[0].specKey] ?? EN_CONSONANTS.T_UNASP).voiced;
                    const needsMuteTail = isLastCodaOverall ? !nextIsVoicedContinuation : nextCodaIsVoiceless;
                    const tS0 = codaCursor;
                    const tS1 = isLastCodaOverall ? tRimeEnd : codaCursor + eachSonDur;
                    codaCursor = tS1;
                    const sDur = Math.max(0.005, tS1 - tS0);
                    const sSteps = Math.max(3, Math.ceil(sDur / 0.012));
                    const rawSonForm = sItem.sym === 'R'
                        ? getRawSpeechFormants('R_CODA')
                        : sItem.sym === 'L_DARK'
                            ? getRawSpeechFormants('L_DARK')
                            : sItem.sym === 'M'
                                ? getRawSpeechFormants('M_CODA')
                                : sItem.sym === 'N'
                                    ? getRawSpeechFormants('N_CODA')
                                    : getEnglishConsonantLocus(sSpec, prevFormants, gender, invVt, profile.formantScale);
                    const isNas = sSpec.kind === 'nasal';
                    const isLat = sSpec.kind === 'lateral_dark' || sSpec.kind === 'lateral_clear';
                    const nz = sItem.sym === 'M' ? nasZeroM : sItem.sym === 'NG' ? nasZeroNg : nasZeroN;
                    for (let c = 1; c <= sSteps; c++) {
                        const uC = c / sSteps;
                        const tC = tS0 + uC * sDur;
                        const pAt = pitchContour.sampleAt(tC);
                        const gAt = computeExpressiveGlottal(pAt.f0Hz, it.dynamics * 0.85, pAt.vibSignal, pAt.rdDelta);
                        // Closed sonorant coda (`M, N, NG, L_DARK`) keeps low F1 (`f1Tracking = false`)!
                        const targetCodaForm = sItem.sym === 'R'
                            ? tuneSingingFormants({
                                baseFormants: rawSonForm,
                                f0Hz: pAt.f0Hz,
                                dynamics: Math.min(it.dynamics, 0.66),
                                gender,
                                style,
                                f1Tracking: false,
                                vibSignal: pAt.vibSignal,
                            })
                            : tuneClosedEnglishFormants(rawSonForm, pAt.f0Hz, it.dynamics, pAt.vibSignal);
                        const blended = blendFormants(prevFormants, targetCodaForm, cosSmooth(Math.min(1.0, uC * 1.25)));
                        let avC = gAt.av * (sItem.sym === 'R' ? 0.80 : 0.72);
                        let wNasC = isNas ? (sSpec.wNas ?? 0.84) : 0.0;
                        let wLatC = isLat ? (sSpec.wLat ?? 0.76) : 0.0;
                        if (needsMuteTail) {
                            if (c === sSteps) {
                                avC = 0.0;
                                wNasC = 0.0;
                                wLatC = 0.0;
                            }
                            else if (uC > 0.56) {
                                const uFade = (uC - 0.56) / 0.44;
                                avC *= dbToGain(-22.0 * Math.pow(uFade, 1.5));
                            }
                        }
                        pushKnot(tC, {
                            f0: pAt.f0Hz,
                            av: avC,
                            rd: gAt.rd + 0.05,
                            wNas: wNasC,
                            nasZeroHz: nz,
                            wLat: wLatC,
                            bw: computeSingingBandwidths(bwBase, pAt.f0Hz, false),
                            formants: blended,
                        });
                        if (c === sSteps) {
                            prevFormants = blended;
                            prevEndAv = avC;
                        }
                    }
                    const sonRole = isNas
                        ? 'coda_nasal'
                        : isLat
                            ? 'coda_lateral'
                            : 'coda_approximant';
                    addPhone(tS0, tS1, sItem.ipa, sonRole);
                }
            }
            // 4. Deferred English Obstruent Codas (`-p, -t, -k, -b, -d, -g, -f, -v, -s, -z, ...`)
            let endedOnVoicelessObstruent = false;
            if (obstruentCodas.length > 0 && obsCodaDur > 0.005) {
                const eachObsDur = obsCodaDur / obstruentCodas.length;
                for (let oIdx = 0; oIdx < obstruentCodas.length; oIdx++) {
                    const oItem = obstruentCodas[oIdx];
                    const oSpec = EN_CONSONANTS[oItem.specKey] ?? EN_CONSONANTS.T_UNASP;
                    const isLastObs = oIdx === obstruentCodas.length - 1;
                    const tO0 = codaCursor;
                    const tO1 = isLastObs ? tRimeEnd : codaCursor + eachObsDur;
                    codaCursor = tO1;
                    const oDur = Math.max(0.006, tO1 - tO0);
                    const pMid = pitchContour.sampleAt(0.5 * (tO0 + tO1));
                    const rawObsLoc = getEnglishConsonantLocus(oSpec, prevFormants, gender, invVt, profile.formantScale);
                    const obsLoc = oSpec.voiced
                        ? tuneClosedEnglishFormants(rawObsLoc, pMid.f0Hz, it.dynamics, 0.0)
                        : rawObsLoc;
                    const isStop = oSpec.kind === 'stop_unasp' || oSpec.kind === 'stop_voiced';
                    const isPreConsonantal = !isLastObs || nextHasConsonantOnset;
                    if (isStop && isPreConsonantal) {
                        // Unreleased closure (`what you`, `world so`) — smooth formant transition, zero double plosion!
                        stopClosures.push({ start: tO0, end: tO1 });
                        if (oSpec.voiced) {
                            const keepVoiced = isLastObs && nextIsVoicedContinuation;
                            pushKnot(tO0 + 0.003, {
                                f0: pMid.f0Hz,
                                av: 0.30,
                                rd: baseRd + 0.10,
                                voicedStop: 0.85,
                                bw: computeSingingBandwidths(bwBase, pMid.f0Hz, false),
                                formants: blendFormants(prevFormants, obsLoc, 0.65),
                            });
                            pushKnot(tO1 - 0.002, {
                                f0: pMid.f0Hz,
                                av: keepVoiced ? 0.24 : 0.0,
                                rd: baseRd + 0.14,
                                voicedStop: keepVoiced ? 0.65 : 0.0,
                                bw: computeSingingBandwidths(bwBase, pMid.f0Hz, false),
                                formants: obsLoc,
                            });
                            prevEndAv = keepVoiced ? 0.24 : 0.0;
                            endedOnVoicelessObstruent = !keepVoiced;
                        }
                        else {
                            pushKnot(tO0 + 0.002, {
                                f0: pMid.f0Hz,
                                av: 0.0,
                                ah: 0.0,
                                rd: 1.30,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: blendFormants(prevFormants, obsLoc, 0.55),
                            });
                            pushKnot(tO1 - 0.002, {
                                f0: pMid.f0Hz,
                                av: 0.0,
                                ah: 0.0,
                                rd: 1.30,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: obsLoc,
                            });
                            prevEndAv = 0.0;
                            endedOnVoicelessObstruent = true;
                        }
                        landmarks.push(tO0, tO1);
                        addPhone(tO0, tO1, `${oItem.ipa}̚`, 'coda_stop_unreleased');
                        prevFormants = obsLoc;
                    }
                    else if (isStop) {
                        // Phrase-final / pre-rest gentle micro-release (`night`, `diamond`) — never pop the mic!
                        const clDur = clamp(oDur * 0.58, 0.018, 0.034);
                        const tRel = tO0 + clDur;
                        const burstDur = Math.min(0.0075, Math.max(0.004, (tO1 - tRel) * 0.55));
                        stopClosures.push({ start: tO0, end: tRel });
                        if (oSpec.voiced) {
                            pushKnot(tO0 + 0.003, {
                                f0: pMid.f0Hz,
                                av: 0.34,
                                rd: baseRd + 0.10,
                                voicedStop: 0.86,
                                bw: computeSingingBandwidths(bwBase, pMid.f0Hz, false),
                                formants: obsLoc,
                            });
                            pushKnot(tRel - 0.002, {
                                f0: pMid.f0Hz,
                                av: 0.24,
                                rd: baseRd + 0.14,
                                voicedStop: 0.80,
                                bw: computeSingingBandwidths(bwBase, pMid.f0Hz, false),
                                formants: obsLoc,
                            });
                            pushKnot(tO1, {
                                f0: pMid.f0Hz,
                                av: 0.0,
                                ah: 0.0,
                                rd: 1.36,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: obsLoc,
                            });
                        }
                        else {
                            pushKnot(tO0 + 0.002, {
                                f0: pMid.f0Hz,
                                av: 0.0,
                                ah: 0.0,
                                rd: 1.30,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: obsLoc,
                            });
                            pushKnot(tRel + (tO1 - tRel) * 0.35, {
                                f0: pMid.f0Hz,
                                av: 0.0,
                                ah: 0.14,
                                rd: 1.38,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: obsLoc,
                            });
                            pushKnot(tO1, {
                                f0: pMid.f0Hz,
                                av: 0.0,
                                ah: 0.0,
                                rd: 1.38,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: obsLoc,
                            });
                        }
                        const bp = oSpec.bp ?? [1050, 4800];
                        const peaks = oSpec.peaks ?? [1760, 3080];
                        const bw = oSpec.bw ?? [320, 540];
                        const bPeak1 = oSpec.velar
                            ? clamp(obsLoc[1] * 1.04, 1050 * consFreqScale, 2400 * consFreqScale)
                            : peaks[0] * consFreqScale;
                        consonants.push({
                            start: tRel,
                            end: tRel + burstDur,
                            kind: 'burst',
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            peak1: bPeak1,
                            peak2: peaks[1] * consFreqScale,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            hpStages: oSpec.hpStages ?? 1,
                            softLpHz: (oSpec.softLpHz ?? 4800) * consFreqScale,
                            stepMix: (oSpec.stepMix ?? 0.30) * 0.85,
                            ampRel: (oSpec.burstAmp ?? 0.28) * 0.38,
                            attackMs: 0.9,
                        });
                        if (!oSpec.voiced && tO1 - tRel > 0.010) {
                            consonants.push({
                                start: tRel + burstDur * 0.45,
                                end: tO1,
                                kind: 'affricate',
                                useJetModel: true,
                                manner: 'affricate_unasp',
                                bpLow: bp[0] * consFreqScale,
                                bpHigh: bp[1] * consFreqScale,
                                peak1: bPeak1,
                                peak2: peaks[1] * consFreqScale,
                                bw1: bw[0] * 1.2 * consFreqScale,
                                bw2: bw[1] * 1.2 * consFreqScale,
                                hpStages: oSpec.hpStages ?? 1,
                                lpStages: 2,
                                softLpHz: (oSpec.softLpHz ?? 5000) * consFreqScale,
                                ampRel: 0.042,
                                attackMs: 1.5,
                                endFloor: 0.08,
                            });
                        }
                        landmarks.push(tO0, tRel);
                        addPhone(oSpec.voiced ? tO0 : tRel, tO1, oItem.ipa, 'coda_stop_release');
                        prevFormants = obsLoc;
                        prevEndAv = 0.0;
                        endedOnVoicelessObstruent = true;
                    }
                    else {
                        // Fricative / Affricate Coda (`above` -v, `love` -v, `stars` -z, `kiss` -s)
                        const isAff = oSpec.kind === 'affricate_voiceless' || oSpec.kind === 'affricate_voiced';
                        const tFric0 = isAff ? tO0 + oDur * 0.38 : tO0;
                        if (isAff)
                            stopClosures.push({ start: tO0, end: tFric0 });
                        const keepVoiced = oSpec.voiced && isLastObs && nextIsVoicedContinuation;
                        if (oSpec.voiced) {
                            pushKnot(tO0 + 0.003, {
                                f0: pMid.f0Hz,
                                av: 0.36,
                                ah: 0.015,
                                rd: baseRd + 0.08,
                                voicedStop: 0.32,
                                bw: [bwBase[0] + 44, bwBase[1] + 54, bwBase[2], bwBase[3]],
                                formants: obsLoc,
                            });
                            pushKnot(tO1 - 0.002, {
                                f0: pMid.f0Hz,
                                av: keepVoiced ? 0.28 : 0.0,
                                ah: 0.0,
                                rd: baseRd + 0.16,
                                voicedStop: 0.0,
                                bw: computeSingingBandwidths(bwBase, pMid.f0Hz, false),
                                formants: obsLoc,
                            });
                            prevEndAv = keepVoiced ? 0.28 : 0.0;
                            endedOnVoicelessObstruent = !keepVoiced;
                        }
                        else {
                            pushKnot(tO0 + 0.003, {
                                f0: pMid.f0Hz,
                                av: 0.0,
                                ah: 0.06,
                                rd: 1.28,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: obsLoc,
                            });
                            pushKnot(tO1, {
                                f0: pMid.f0Hz,
                                av: 0.0,
                                ah: 0.0,
                                rd: 1.34,
                                bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                                formants: obsLoc,
                            });
                            prevEndAv = 0.0;
                            endedOnVoicelessObstruent = true;
                        }
                        const bp = oSpec.bp ?? [1200, 7200];
                        const peaks = oSpec.peaks ?? [2600, 5200];
                        const bw = oSpec.bw ?? [1050, 1550];
                        consonants.push({
                            start: tFric0,
                            end: tO1,
                            kind: isAff ? 'affricate' : 'fricative',
                            useJetModel: Boolean(oSpec.sibilant),
                            manner: oSpec.sibilant ? 'fricative_sib' : undefined,
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            zeroHz: oSpec.zeroHz ? oSpec.zeroHz * consFreqScale : undefined,
                            peak1: peaks[0] * consFreqScale,
                            peak2: peaks[1] * consFreqScale,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            w1: oSpec.w1,
                            w2: oSpec.w2,
                            jetMix: oSpec.jetMix,
                            jetLow: (oSpec.jetLow ?? 2200) * consFreqScale,
                            jetShelfDb: oSpec.jetShelfDb,
                            earDipDb: oSpec.earDipDb,
                            hpStages: oSpec.hpStages ?? 1,
                            lpStages: oSpec.lpStages ?? 2,
                            softLpHz: (oSpec.softLpHz ?? 8000) * consFreqScale,
                            voiceMod: oSpec.voiced ? (oSpec.voiceMod ?? 0.84) : 0.0,
                            ampRel: (oSpec.fricAmp ?? 0.08) * 0.68,
                            attackMs: 12,
                            releaseMs: 20,
                        });
                        addPhone(tO0, tO1, oItem.ipa, isAff ? 'coda_affricate' : 'coda_fricative');
                        prevFormants = obsLoc;
                    }
                }
            }
            prevEndedVoiced = !endedOnVoicelessObstruent && nextIsVoicedContinuation;
            notesGT.push({
                index: i,
                xmin: tConsStart,
                beatTime: tBeat,
                xmax: tRimeEnd,
                text: it.spec.displayText,
                phonetic: activeSub.phoneticText,
                midi: it.midi,
                f0Hz: Number(it.f0TargetHz.toFixed(2)),
                preUtteranceSec: Number(it.preUtteranceSec.toFixed(4)),
                isMelisma,
                isRest: false,
            });
            continue;
        }
        // =======================================================================
        // Branch C-ZH / C-JA: Mandarin & Japanese Singing Synthesis
        // =======================================================================
        let onsetLocusForm = null;
        let onsetLocusWeight = 0.0;
        let onsetTransSec = 0.0;
        let onsetAhCarry = 0.0;
        let isNasalOnset = false;
        let iniNasZero = nasZeroN;
        // 1. Pre-Utterance Consonant Synthesis in [tConsStart, tBeat]
        if (!isMelisma && it.preUtteranceSec > 0.003) {
            const preDur = it.preUtteranceSec;
            const pCons = pitchContour.sampleAt(tConsStart + preDur * 0.5);
            if (activeSub.lang === 'zh') {
                const ini = activeSub.zhInitial ?? '';
                const fin = activeSub.zhFinal ?? 'a';
                const code = selectInitialCode(ini, fin);
                const sp = ZH_CONSONANTS[code] ?? ZH_CONSONANTS.glottal;
                const phoneLbl = sp.phoneLabel || sp.label;
                const rawLoc = sp.locus ? scaleLocus(sp.locus) : tunedOnsetVowel;
                const isVelar = code === 'g' || code === 'k';
                const loc = isVelar
                    ? [
                        rawLoc[0],
                        0.58 * rawLoc[1] + 0.42 * tunedOnsetVowel[1],
                        0.82 * rawLoc[2] + 0.18 * tunedOnsetVowel[2],
                        rawLoc[3],
                    ]
                    : rawLoc;
                onsetLocusForm = loc;
                onsetLocusWeight = clamp((sp.locusWeight ?? 0.5) * 0.75, 0.12, 0.58);
                onsetTransSec = Math.min(rimeDur * 0.34, sp.transSec ?? 0.038);
                const specBp = sp.bp ?? [360, 2900];
                const specPeaks = sp.peaks ?? [850, 1820];
                if (sp.type === 'stop_unasp' ||
                    sp.type === 'stop_asp' ||
                    sp.type === 'affricate_unasp' ||
                    sp.type === 'affricate_asp') {
                    const isAsp = sp.type === 'stop_asp' || sp.type === 'affricate_asp';
                    const isAff = sp.type === 'affricate_unasp' || sp.type === 'affricate_asp';
                    const clFrac = isAsp ? 0.46 : 0.66;
                    const clDur = Math.max(0.016, preDur * clFrac);
                    const tRel = tConsStart + clDur;
                    const burstDur = clamp(sp.burstSec ?? 0.007, 0.005, Math.max(0.005, (tBeat - tRel) * 0.4));
                    stopClosures.push({ start: tConsStart, end: tRel });
                    pushKnot(tConsStart + 0.002, {
                        f0: pCons.f0Hz,
                        av: 0.0,
                        ah: 0.0,
                        rd: sp.onsetRd,
                        bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                        formants: blendFormants(prevFormants, loc, 0.28),
                    });
                    pushKnot(tRel - 0.002, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: 0.0,
                        rd: sp.onsetRd,
                        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.16),
                    });
                    const ahPeak = isAsp ? (sp.ahLevel ?? 0.64) * 0.85 : 0.14;
                    pushKnot(tRel + (tBeat - tRel) * 0.45, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: ahPeak,
                        rd: isAsp ? 1.38 : sp.onsetRd,
                        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.42),
                    });
                    pushKnot(tBeat - 0.002, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: ahPeak * 0.36,
                        rd: 1.18,
                        bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.65),
                    });
                    onsetAhCarry = isAsp ? ahPeak * 0.16 : 0.02;
                    consonants.push({
                        start: tRel,
                        end: tRel + burstDur,
                        kind: 'burst',
                        bpLow: specBp[0] * consFreqScale,
                        bpHigh: specBp[1] * consFreqScale,
                        peak1: specPeaks[0] * consFreqScale,
                        peak2: specPeaks[1] * consFreqScale,
                        bw1: (sp.bw ? sp.bw[0] : 340) * consFreqScale,
                        bw2: (sp.bw ? sp.bw[1] : 560) * consFreqScale,
                        hpStages: isAff ? 2 : (sp.hpStages ?? 1),
                        softLpHz: sp.softLpHz ? sp.softLpHz * consFreqScale : undefined,
                        stepMix: sp.stepMix ?? 0.36,
                        ampRel: (sp.burstAmp ?? 0.42) * 0.88,
                        attackMs: 0.8,
                    });
                    if (isAff) {
                        const tFricEnd = isAsp ? tRel + (tBeat - tRel) * 0.52 : tBeat;
                        consonants.push({
                            start: tRel + burstDur * 0.35,
                            end: tFricEnd + 0.003,
                            kind: 'affricate',
                            useJetModel: true,
                            manner: 'affricate_unasp',
                            bpLow: specBp[0] * consFreqScale,
                            bpHigh: specBp[1] * consFreqScale,
                            zeroHz: sp.zeroHz ? sp.zeroHz * consFreqScale : undefined,
                            peak1: specPeaks[0] * consFreqScale,
                            peak2: specPeaks[1] * consFreqScale,
                            bw1: (sp.bw ? sp.bw[0] : 640) * consFreqScale,
                            bw2: (sp.bw ? sp.bw[1] : 1020) * consFreqScale,
                            w1: sp.w1 ?? 0.46,
                            w2: sp.w2 ?? 0.30,
                            jetMix: sp.jetMix ?? 0.28,
                            jetLow: sp.jetLow ? sp.jetLow * consFreqScale : undefined,
                            jetShelfDb: sp.jetShelfDb ?? 2.0,
                            earDipDb: sp.earDipDb ?? -2.6,
                            hpStages: sp.hpStages ?? 2,
                            lpStages: sp.lpStages ?? 1,
                            softLpHz: sp.softLpHz ? sp.softLpHz * consFreqScale : undefined,
                            ampRel: (sp.fricAmp ?? 0.15) * 0.86,
                            attackMs: 0.8,
                            crestFrac: 0.22,
                            endFloor: 0.08,
                        });
                    }
                    landmarks.push(tConsStart, tRel, tBeat);
                    addPhone(tRel, tBeat, phoneLbl, isAsp ? 'aspiration' : 'stop_release');
                }
                else if (sp.type === 'fricative' || sp.type === 'glottal_fric') {
                    const isSib = sp.label === 's' || sp.label === 'sh' || sp.label === 'x';
                    const isGlotH = sp.type === 'glottal_fric';
                    const ahLvl = isGlotH ? (sp.ahLevel ?? 0.48) * 0.84 : isSib ? 0.07 : 0.05;
                    pushKnot(tConsStart + 0.004, {
                        f0: pCons.f0Hz,
                        av: isGlotH && prevEndedVoiced ? 0.10 : 0.0,
                        ah: isGlotH ? ahLvl * 0.65 : 0.0,
                        rd: 1.32,
                        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                        formants: blendFormants(prevFormants, loc, 0.35),
                    });
                    pushKnot(tConsStart + preDur * 0.52, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: ahLvl,
                        rd: 1.34,
                        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.38),
                    });
                    pushKnot(tBeat - 0.002, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: ahLvl * 0.45,
                        rd: 1.18,
                        bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.68),
                    });
                    onsetAhCarry = ahLvl * 0.20;
                    consonants.push({
                        start: tConsStart,
                        end: tBeat + 0.005,
                        kind: 'fricative',
                        useJetModel: isSib,
                        manner: isSib ? 'fricative_sib' : undefined,
                        bpLow: specBp[0] * consFreqScale,
                        bpHigh: specBp[1] * consFreqScale,
                        zeroHz: sp.zeroHz ? sp.zeroHz * consFreqScale : undefined,
                        peak1: specPeaks[0] * consFreqScale,
                        peak2: specPeaks[1] * consFreqScale,
                        peak1End: isGlotH ? tunedOnsetVowel[1] : undefined,
                        peak2End: isGlotH ? tunedOnsetVowel[2] : undefined,
                        bw1: (sp.bw ? sp.bw[0] : 420) * consFreqScale,
                        bw2: (sp.bw ? sp.bw[1] : 720) * consFreqScale,
                        w1: sp.w1,
                        w2: sp.w2,
                        jetMix: sp.jetMix,
                        jetLow: sp.jetLow ? sp.jetLow * consFreqScale : undefined,
                        jetShelfDb: sp.jetShelfDb,
                        earDipDb: sp.earDipDb,
                        hpStages: sp.hpStages ?? (isGlotH ? 1 : 2),
                        lpStages: sp.lpStages ?? (isSib ? 1 : 2),
                        softLpHz: sp.softLpHz ? sp.softLpHz * consFreqScale : undefined,
                        ampRel: (sp.fricAmp ?? 0.12) * 0.86,
                        attackMs: isSib ? 30 : 20,
                        releaseMs: 18,
                    });
                    landmarks.push(tConsStart, tBeat);
                    addPhone(tConsStart, tBeat, phoneLbl, 'fricative');
                }
                else {
                    // Voiced sonorants: nasal (m, n), lateral (l), approximant (r), glide (y, w)
                    isNasalOnset = sp.type === 'nasal';
                    const wNas = isNasalOnset ? (sp.wNas ?? 0.84) : 0.0;
                    const wLat = sp.type === 'lateral' ? (sp.wLat ?? 0.86) : 0.0;
                    iniNasZero = (sp.nasZeroHz ?? 1480) * consFreqScale;
                    const gState = computeSingingGlottalParams(pCons.f0Hz, f0Ref, it.dynamics * 0.85, gender, baseRd, style, 0.0);
                    const isGlide = sp.type === 'glide';
                    const sonAv = isGlide
                        ? clamp(gState.av * 0.78, 0.50, 0.76)
                        : sp.type === 'lateral'
                            ? clamp(gState.av * 0.50, 0.34, 0.50)
                            : clamp(gState.av * 0.58, 0.38, 0.58);
                    const tunedLoc = tuneSingingFormants({
                        baseFormants: loc,
                        f0Hz: pCons.f0Hz,
                        dynamics: it.dynamics * 0.85,
                        gender,
                        style,
                        f1Tracking: isGlide ? f1Tracking : false,
                    });
                    pushKnot(tConsStart + 0.003, {
                        f0: pitchContour.sampleAt(tConsStart + 0.003).f0Hz,
                        av: prevEndedVoiced ? clamp(0.45 * prevEndAv + 0.55 * sonAv, 0.48, 0.78) : sonAv * 0.65,
                        rd: gState.rd + 0.06,
                        wNas,
                        nasZeroHz: iniNasZero,
                        wLat,
                        voicedStop: sp.type === 'approximant' ? 0.22 : 0.0,
                        bw: computeSingingBandwidths(bwBase, pCons.f0Hz, f1Tracking),
                        formants: prevEndedVoiced
                            ? blendFormants(prevFormants, tunedLoc, 0.38)
                            : tunedLoc,
                    });
                    pushKnot(tConsStart + preDur * 0.55, {
                        f0: pCons.f0Hz,
                        av: sonAv,
                        rd: gState.rd + 0.04,
                        wNas,
                        nasZeroHz: iniNasZero,
                        wLat,
                        voicedStop: sp.type === 'approximant' ? 0.18 : 0.0,
                        bw: computeSingingBandwidths(bwBase, pCons.f0Hz, f1Tracking),
                        formants: tunedLoc,
                    });
                    pushKnot(tBeat - 0.0025, {
                        f0: pBeat.f0Hz,
                        av: sonAv * 1.02,
                        rd: gState.rd + 0.03,
                        wNas: wNas * 0.82,
                        nasZeroHz: iniNasZero,
                        wLat: wLat * 0.88,
                        bw: computeSingingBandwidths(bwBase, pBeat.f0Hz, false),
                        formants: blendFormants(tunedLoc, tunedOnsetVowel, 0.18),
                    });
                    landmarks.push(tBeat);
                    addPhone(tConsStart, tBeat, phoneLbl, 'sonorant_initial');
                }
            }
            else {
                // Japanese Pre-Utterance Consonants
                const cons = activeSub.jaCons ?? 'zero';
                const vowel = activeSub.jaVowel ?? 'a';
                const specKey = selectJaConsKey(cons, vowel);
                const sp = JA_CONSONANTS[specKey] ?? JA_CONSONANTS.zero;
                const phoneLbl = sp.phoneLabel;
                const loc = sp.locus ? scaleLocus(sp.locus) : tunedOnsetVowel;
                onsetLocusForm = loc;
                onsetLocusWeight = clamp((sp.locusWeight ?? 0.45) * 0.72, 0.10, 0.52);
                onsetTransSec = Math.min(rimeDur * 0.32, sp.transSec ?? 0.034);
                const isGem = Boolean(activeSub.jaGeminate) || prevWasGemBeat;
                if (sp.type === 'stop_voiceless' || sp.type === 'affricate_voiceless') {
                    const isAff = sp.type === 'affricate_voiceless';
                    const vot = isAff
                        ? Math.min(preDur * 0.58, 0.048)
                        : isGem
                            ? Math.min(preDur * 0.45, 0.015)
                            : Math.min(preDur * 0.42, 0.024);
                    const tRel = Math.max(tConsStart + 0.010, tBeat - vot);
                    stopClosures.push({ start: tConsStart, end: tRel });
                    pushKnot(tConsStart + 0.002, {
                        f0: pCons.f0Hz,
                        av: 0.0,
                        ah: 0.0,
                        rd: baseRd + 0.12,
                        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                        formants: blendFormants(prevFormants, loc, 0.25),
                    });
                    pushKnot(tRel - 0.002, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: 0.0,
                        rd: baseRd + 0.13,
                        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.18),
                    });
                    pushKnot(tBeat - 0.002, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: (sp.ahLevel ?? 0.24) * 0.45,
                        rd: baseRd + 0.10,
                        bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.56),
                    });
                    const bp = sp.bp ?? [1000, 4200];
                    const peaks = sp.peaks ?? [1600, 2700];
                    const bw = sp.bw ?? [340, 560];
                    if (!isAff) {
                        consonants.push({
                            start: tRel,
                            end: tRel + (sp.burstSec ?? 0.0065),
                            kind: 'burst',
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            peak1: peaks[0] * consFreqScale,
                            peak2: peaks[1] * consFreqScale,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            hpStages: sp.hpStages ?? 1,
                            softLpHz: sp.softLpHz ? sp.softLpHz * consFreqScale : undefined,
                            stepMix: sp.stepMix ?? 0.22,
                            ampRel: (sp.burstAmp ?? 0.26) * (isGem ? 1.12 : 0.92),
                            attackMs: 0.85,
                        });
                    }
                    else {
                        consonants.push({
                            start: tRel,
                            end: tBeat + 0.003,
                            kind: 'affricate',
                            useJetModel: true,
                            manner: 'affricate_asp',
                            holdFrac: 0.5,
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            zeroHz: sp.zeroHz ? sp.zeroHz * consFreqScale : undefined,
                            peak1: peaks[0] * consFreqScale,
                            peak2: peaks[1] * consFreqScale,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            w1: sp.w1,
                            w2: sp.w2,
                            jetMix: sp.jetMix,
                            jetLow: sp.jetLow ? sp.jetLow * consFreqScale : undefined,
                            jetShelfDb: sp.jetShelfDb,
                            earDipDb: sp.earDipDb,
                            hpStages: sp.hpStages,
                            lpStages: sp.lpStages,
                            softLpHz: sp.softLpHz ? sp.softLpHz * consFreqScale : undefined,
                            ampRel: (sp.fricAmp ?? 0.26) * (isGem ? 1.10 : 0.90),
                            attackMs: 0.9,
                            endFloor: 0.18,
                        });
                    }
                    landmarks.push(tConsStart, tRel, tBeat);
                    addPhone(tRel, tBeat, phoneLbl, isAff ? 'affricate_release' : 'stop_release');
                }
                else if (sp.type === 'fricative_sib' ||
                    sp.type === 'fricative_palatal' ||
                    sp.type === 'fricative_bilabial' ||
                    sp.type === 'fricative_glottal') {
                    const useJet = sp.type === 'fricative_sib' || sp.type === 'fricative_palatal';
                    const bp = sp.bp ?? [900, 4400];
                    const peaks = sp.peaks ?? [1550, 2900];
                    const bw = sp.bw ?? [600, 1000];
                    const ahMid = sp.type === 'fricative_glottal' ? 0.24 : 0.06;
                    pushKnot(tConsStart + 0.005, {
                        f0: pCons.f0Hz,
                        av: 0.0,
                        ah: 0.0,
                        rd: baseRd + 0.12,
                        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                        formants: blendFormants(prevFormants, loc, 0.30),
                    });
                    pushKnot(tConsStart + preDur * 0.50, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: ahMid,
                        rd: baseRd + 0.12,
                        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.42),
                    });
                    pushKnot(tBeat - 0.002, {
                        f0: pBeat.f0Hz,
                        av: 0.0,
                        ah: ahMid * 0.35,
                        rd: baseRd + 0.09,
                        bw: [openGlotBw1 * 0.88, openGlotBw2 * 0.90, bwBase[2], bwBase[3]],
                        formants: blendFormants(loc, tunedOnsetVowel, 0.68),
                    });
                    consonants.push({
                        start: tConsStart,
                        end: tBeat + 0.003,
                        kind: 'fricative',
                        useJetModel: useJet,
                        manner: useJet ? 'fricative_sib' : undefined,
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        zeroHz: sp.zeroHz ? sp.zeroHz * consFreqScale : undefined,
                        peak1: peaks[0] * consFreqScale,
                        peak2: peaks[1] * consFreqScale,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        w1: sp.w1,
                        w2: sp.w2,
                        jetMix: sp.jetMix,
                        jetLow: sp.jetLow ? sp.jetLow * consFreqScale : undefined,
                        jetShelfDb: sp.jetShelfDb,
                        earDipDb: sp.earDipDb,
                        hpStages: sp.hpStages ?? 1,
                        lpStages: sp.lpStages ?? 2,
                        softLpHz: sp.softLpHz ? sp.softLpHz * consFreqScale : undefined,
                        ampRel: (sp.fricAmp ?? 0.14) * 0.90,
                        attackMs: 20,
                        releaseMs: 16,
                    });
                    landmarks.push(tConsStart, tBeat);
                    addPhone(tConsStart, tBeat, phoneLbl, 'fricative');
                }
                else if (sp.type === 'tap') {
                    const tMid = tConsStart + preDur * 0.5;
                    const tunedLoc = tuneSingingFormants({
                        baseFormants: loc,
                        f0Hz: pCons.f0Hz,
                        dynamics: it.dynamics * 0.8,
                        gender,
                        style,
                        f1Tracking: false,
                    });
                    pushKnot(tConsStart + 0.002, {
                        f0: pCons.f0Hz,
                        av: 0.32,
                        rd: baseRd + 0.05,
                        voicedStop: 0.06,
                        wLat: 0.06,
                        bw: computeSingingBandwidths(bwBase, pCons.f0Hz, f1Tracking),
                        formants: blendFormants(prevFormants, tunedLoc, 0.42),
                    });
                    pushKnot(tMid, {
                        f0: pBeat.f0Hz,
                        av: 0.16,
                        rd: baseRd + 0.07,
                        voicedStop: 0.08,
                        wLat: 0.10,
                        bw: [bwBase[0] + 34, bwBase[1] + 42, bwBase[2], bwBase[3]],
                        formants: tunedLoc,
                    });
                    pushKnot(tBeat - 0.001, {
                        f0: pBeat.f0Hz,
                        av: 0.72,
                        rd: baseRd + 0.02,
                        bw: computeSingingBandwidths(bwBase, pBeat.f0Hz, f1Tracking),
                        formants: blendFormants(tunedLoc, tunedOnsetVowel, 0.58),
                    });
                    const bp = sp.bp ?? [2400, 6300];
                    const peaks = sp.peaks ?? [3420, 4920];
                    const bw = sp.bw ?? [560, 900];
                    consonants.push({
                        start: tBeat - 0.002,
                        end: tBeat + 0.004,
                        kind: 'burst',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: peaks[0] * consFreqScale,
                        peak2: peaks[1] * consFreqScale,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: 2,
                        softLpHz: (sp.softLpHz ?? 6650) * consFreqScale,
                        stepMix: 0.02,
                        ampRel: (sp.burstAmp ?? 0.05) * 0.92,
                        attackMs: 0.85,
                    });
                    landmarks.push(tConsStart, tMid, tBeat);
                    addPhone(tConsStart, tBeat, phoneLbl, 'tap');
                }
                else {
                    // Japanese voiced stops, voiced affricates, nasals, glides
                    isNasalOnset = sp.type === 'nasal';
                    const wNas = isNasalOnset ? (sp.wNas ?? 0.88) : 0.0;
                    iniNasZero = (sp.nasZeroHz ?? 1520) * consFreqScale;
                    const isVStop = sp.type === 'stop_voiced' || sp.type === 'affricate_voiced';
                    const isMedialSoftG = Boolean(isVStop && sp.medialLenition && prevEndedVoiced);
                    if (isVStop && !isMedialSoftG) {
                        stopClosures.push({ start: tConsStart, end: tBeat - 0.006 });
                    }
                    const isJaGlide = sp.type === 'glide';
                    const tunedLoc = tuneSingingFormants({
                        baseFormants: loc,
                        f0Hz: pCons.f0Hz,
                        dynamics: it.dynamics * 0.85,
                        gender,
                        style,
                        f1Tracking: isJaGlide ? f1Tracking : false,
                    });
                    const gState = computeSingingGlottalParams(pCons.f0Hz, f0Ref, it.dynamics * 0.85, gender, baseRd, style, 0.0);
                    const holdAv = isMedialSoftG
                        ? 0.36
                        : isVStop
                            ? 0.44
                            : isNasalOnset
                                ? clamp(gState.av * 0.58, 0.38, 0.58)
                                : clamp(gState.av * 0.78, 0.50, 0.74);
                    const effWNas = isMedialSoftG ? 0.42 : wNas;
                    const effNasZ = isMedialSoftG ? 2150 * consFreqScale : iniNasZero;
                    pushKnot(tConsStart + 0.003, {
                        f0: pitchContour.sampleAt(tConsStart + 0.003).f0Hz,
                        av: prevEndedVoiced ? 0.38 * prevEndAv + 0.62 * holdAv : holdAv * 0.75,
                        rd: gState.rd + 0.05,
                        wNas: effWNas,
                        nasZeroHz: effNasZ,
                        voicedStop: isMedialSoftG ? 0.36 : isVStop ? 0.68 : 0.0,
                        bw: computeSingingBandwidths(bwBase, pCons.f0Hz, false),
                        formants: blendFormants(prevFormants, tunedLoc, 0.45),
                    });
                    if (isMedialSoftG) {
                        pushKnot(tConsStart + preDur * 0.52, {
                            f0: pCons.f0Hz,
                            av: holdAv * 0.88,
                            rd: gState.rd + 0.06,
                            wNas: effWNas,
                            nasZeroHz: effNasZ,
                            voicedStop: 0.40,
                            bw: computeSingingBandwidths(bwBase, pCons.f0Hz, false),
                            formants: tunedLoc,
                        });
                    }
                    pushKnot(tBeat - 0.003, {
                        f0: pBeat.f0Hz,
                        av: holdAv * 1.06,
                        rd: gState.rd + 0.02,
                        wNas: wNas * 0.72,
                        nasZeroHz: iniNasZero,
                        voicedStop: 0.0,
                        bw: computeSingingBandwidths(bwBase, pBeat.f0Hz, f1Tracking),
                        formants: blendFormants(tunedLoc, tunedOnsetVowel, 0.38),
                    });
                    landmarks.push(tBeat);
                    addPhone(tConsStart, tBeat, phoneLbl, isNasalOnset ? 'sonorant_initial' : 'voiced_consonant');
                }
            }
        }
        else if (!prevEndedVoiced) {
            pushKnot(Math.max(0.002, tBeat - 0.005), {
                f0: pBeat.f0Hz,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.14,
                bw: [openGlotBw1 * 0.9, openGlotBw2 * 0.9, bwBase[2], bwBase[3]],
                formants: tunedOnsetVowel,
            });
            landmarks.push(tBeat);
        }
        eventsGT.push({
            t: tBeat,
            kind: isMelisma ? '连音拍点' : '元音拍点',
            label: `${it.spec.displayText} 拍点 (${it.f0TargetHz.toFixed(1)} Hz)`,
        });
        // 2. Sustained Vowel / Moraic Nasal Rime Synthesis in [tBeat, tRimeEnd]
        if (activeSub.lang === 'ja' && activeSub.jaUnitType === 'N') {
            const nextJaSyl = nextIt && nextIt.sustainedSpec?.lang === 'ja' ? nextIt.sustainedSpec.jaSylToken : null;
            const nasAllo = resolveMoraicNasalAllophone(nextJaSyl);
            const baseNasForm = getRawSpeechFormants(nasAllo.vowelKey);
            const nasZ = nasAllo.nasZeroFemale * consFreqScale;
            const stepCount = Math.max(4, Math.ceil(rimeDur / 0.012));
            for (let k = 0; k <= stepCount; k++) {
                const u = k / stepCount;
                const tK = tBeat + u * rimeDur;
                const pAt = pitchContour.sampleAt(tK);
                const gAt = computeExpressiveGlottal(pAt.f0Hz, it.dynamics * 0.88, pAt.vibSignal, pAt.rdDelta);
                const tunedForm = tuneSingingFormants({
                    baseFormants: baseNasForm,
                    f0Hz: pAt.f0Hz,
                    dynamics: it.dynamics * 0.88,
                    gender,
                    style,
                    f1Tracking: false,
                    vibSignal: pAt.vibSignal,
                });
                let avK = gAt.av * 0.82;
                if (k === 0 && !prevEndedVoiced)
                    avK *= dbToGain(-9.0);
                if (!nextIsVoicedContinuation && tRimeEnd - tK < 0.032) {
                    const uTail = (tRimeEnd - tK) / 0.032;
                    avK *= Math.pow(clamp(uTail, 0.0, 1.0), 1.6);
                }
                pushKnot(tK, {
                    f0: pAt.f0Hz,
                    av: avK,
                    rd: gAt.rd + 0.04,
                    wNas: avK > 0.03 ? nasAllo.wNas : 0.0,
                    nasZeroHz: nasZ,
                    bw: computeSingingBandwidths(bwBase, pAt.f0Hz, f1Tracking),
                    formants: tunedForm,
                });
                prevFormants = tunedForm;
                prevEndAv = avK;
            }
            addPhone(tBeat, tRimeEnd, nasAllo.phoneLabel, 'moraic_nasal');
            prevEndedVoiced = nextIsVoicedContinuation;
        }
        else {
            const hasMedial = !isMelisma &&
                Boolean((activeSub.lang === 'zh' && activeSub.zhMedialKey) ||
                    (activeSub.lang === 'ja' && activeSub.jaPalatalMedial));
            const medialKey = activeSub.lang === 'zh' ? activeSub.zhMedialKey : activeSub.jaPalatalMedial ? 'i' : null;
            const nucleusKey = activeSub.lang === 'zh' ? (activeSub.zhNucleusKey ?? 'a_mid') : (activeSub.jaVowelKey ?? 'a');
            const hasOffglide = !it.defersTailToMelisma && Boolean(activeSub.zhOffglideKey);
            const hasNasalCoda = !it.defersTailToMelisma && Boolean(activeSub.zhCoda);
            const medialDur = hasMedial ? Math.min(0.052, rimeDur * 0.22) : 0.0;
            const codaDur = hasNasalCoda
                ? clamp(rimeDur * 0.16, 0.052, Math.min(0.105, rimeDur * 0.36))
                : 0.0;
            const offglideDur = hasOffglide && !hasNasalCoda
                ? activeSub.zhIsErhua
                    ? computeErhuaSingingSplit(rimeDur).erhuaOffglideDurSec
                    : clamp(rimeDur * 0.15, 0.048, Math.min(0.105, rimeDur * 0.36))
                : 0.0;
            const tMedialEnd = tBeat + medialDur;
            const tVowelEnd = tRimeEnd - codaDur;
            const tOffglideStart = tVowelEnd - offglideDur;
            const medFormBase = medialKey ? getRawSpeechFormants(medialKey) : null;
            const nucFormBase = getRawSpeechFormants(nucleusKey);
            const offFormBase = hasOffglide && activeSub.zhOffglideKey
                ? getRawSpeechFormants(activeSub.zhOffglideKey)
                : null;
            const codaFormBase = hasNasalCoda
                ? getRawSpeechFormants(activeSub.zhCoda === 'ng' ? 'ng_coda' : 'n_coda')
                : null;
            const sampleUntunedVowelAt = (t) => {
                let f = [
                    nucFormBase[0],
                    nucFormBase[1],
                    nucFormBase[2],
                    nucFormBase[3],
                ];
                if (medFormBase && medialDur > 0.004 && t < tMedialEnd + 0.024) {
                    const uMed = clamp((t - tBeat) / (medialDur + 0.024), 0.0, 1.0);
                    f = blendFormants(medFormBase, nucFormBase, cosSmooth(uMed));
                }
                else if (offFormBase && offglideDur > 0.004 && t > tOffglideStart) {
                    const uOff = clamp((t - tOffglideStart) / Math.max(1e-4, offglideDur), 0.0, 1.0);
                    f = blendFormants(nucFormBase, offFormBase, cosSmooth(uOff));
                }
                else if (codaFormBase && t > tVowelEnd - 0.045) {
                    const uPreCoda = clamp((t - (tVowelEnd - 0.045)) / 0.045, 0.0, 1.0);
                    f = blendFormants(f, codaFormBase, 0.38 * cosSmooth(uPreCoda));
                }
                return f;
            };
            const vowelDur = Math.max(0.028, tVowelEnd - tBeat);
            const vSteps = Math.max(4, Math.ceil(vowelDur / 0.010));
            const isPhraseEnd = !nextIt || nextIt.spec.kind === 'rest';
            const releaseSpan = !nextIsVoicedContinuation && !hasNasalCoda
                ? isPhraseEnd
                    ? activeSub.zhIsErhua
                        ? Math.min(0.036, vowelDur * 0.18)
                        : Math.min(0.068, vowelDur * 0.30)
                    : Math.min(0.016, vowelDur * 0.16)
                : 0.0;
            for (let k = 0; k <= vSteps; k++) {
                const u = k / vSteps;
                const tK = tBeat + u * vowelDur;
                const dtFromBeat = tK - tBeat;
                const dtToEnd = tVowelEnd - tK;
                const pAt = pitchContour.sampleAt(tK);
                const dynAt = pAt.dynamics;
                const gAt = computeExpressiveGlottal(pAt.f0Hz, dynAt, pAt.vibSignal, pAt.rdDelta);
                const baseForm = sampleUntunedVowelAt(tK);
                let tunedForm = tuneSingingFormants({
                    baseFormants: baseForm,
                    f0Hz: pAt.f0Hz,
                    dynamics: dynAt,
                    gender,
                    style,
                    f1Tracking,
                    vibSignal: pAt.vibSignal,
                });
                if (onsetLocusForm && dtFromBeat < onsetTransSec && onsetLocusWeight > 0.01) {
                    const wLoc = onsetLocusWeight * Math.pow(1.0 - dtFromBeat / onsetTransSec, 1.5);
                    tunedForm = blendFormants(tunedForm, onsetLocusForm, wLoc);
                }
                else if (!onsetLocusForm && prevEndedVoiced && dtFromBeat < 0.036) {
                    const wCarry = 0.45 * (1.0 - cosSmooth(dtFromBeat / 0.036));
                    tunedForm = blendFormants(tunedForm, prevFormants, wCarry);
                }
                const swell = isMelisma
                    ? 1.0
                    : 1.0 - 0.16 * Math.exp(-dtFromBeat / 0.024);
                const gentleArch = 1.0 + 0.045 * Math.sin(Math.PI * Math.min(1.0, u));
                let avK = gAt.av * swell * gentleArch;
                let rdK = gAt.rd;
                let ahK = dtFromBeat < 0.018 ? onsetAhCarry * (1.0 - dtFromBeat / 0.018) : 0.0;
                if (k === 0 && !isMelisma) {
                    if (it.onsetCategory === 'voiceless' || !prevEndedVoiced) {
                        avK = gAt.av * dbToGain(-9.5);
                        rdK = Math.max(rdK, baseRd + 0.10);
                    }
                    else if (prevEndedVoiced) {
                        avK = clamp(0.45 * prevEndAv + 0.55 * gAt.av, 0.45, 0.92);
                    }
                }
                if (pAt.rdDelta > 0.06 && tRimeEnd - tK < 0.072) {
                    const sighW = clamp((pAt.rdDelta - 0.05) / 0.09, 0.0, 1.0);
                    avK *= 1.0 - 0.12 * sighW;
                    ahK = Math.max(ahK, 0.018 * sighW);
                }
                if (releaseSpan > 0.005 && dtToEnd < releaseSpan) {
                    const uRel = clamp(dtToEnd / releaseSpan, 0.0, 1.0);
                    if (k === vSteps) {
                        avK = 0.0;
                        ahK = nextIt ? (pAt.rdDelta > 0.08 ? 0.018 : 0.0) : 0.024;
                        rdK += 0.18;
                    }
                    else {
                        const attenDb = -26.0 * Math.pow(1.0 - uRel, 1.65);
                        avK *= dbToGain(attenDb);
                        rdK += 0.14 * (1.0 - uRel);
                    }
                }
                const carryNas = isNasalOnset && dtFromBeat < 0.024
                    ? 0.48 * Math.pow(1.0 - dtFromBeat / 0.024, 1.6)
                    : 0.0;
                const preCodaNas = hasNasalCoda && dtToEnd < 0.048
                    ? 0.24 * cosSmooth(1.0 - dtToEnd / 0.048)
                    : 0.0;
                const wNasK = avK > 0.02 ? Math.max(carryNas, preCodaNas) : 0.0;
                const nasZK = carryNas > preCodaNas
                    ? iniNasZero
                    : activeSub.zhCoda === 'ng'
                        ? nasZeroNg
                        : nasZeroN;
                pushKnot(tK, {
                    f0: pAt.f0Hz,
                    av: avK,
                    rd: rdK,
                    ah: ahK,
                    wNas: wNasK,
                    nasZeroHz: nasZK,
                    bw: computeSingingBandwidths(bwBase, pAt.f0Hz, f1Tracking),
                    formants: tunedForm,
                });
                if (k === vSteps && !hasNasalCoda) {
                    prevFormants = tunedForm;
                    prevEndAv = avK;
                }
            }
            const vowelPhoneLabel = activeSub.lang === 'zh'
                ? getVowelPhoneIpa(activeSub.zhInitial ?? '', activeSub.zhFinal ?? 'a')
                : (activeSub.jaVowel ?? 'a');
            addPhone(tBeat, tVowelEnd, isMelisma ? `${vowelPhoneLabel}_melisma` : vowelPhoneLabel, 'vowel');
            if (hasNasalCoda && codaFormBase && codaDur > 0.005) {
                const codaIpa = activeSub.zhCoda === 'ng' ? 'ŋ' : 'n';
                const nasZ = activeSub.zhCoda === 'ng' ? nasZeroNg : nasZeroN;
                const cSteps = Math.max(3, Math.ceil(codaDur / 0.012));
                for (let c = 1; c <= cSteps; c++) {
                    const uC = c / cSteps;
                    const tC = tVowelEnd + uC * codaDur;
                    const pAt = pitchContour.sampleAt(tC);
                    const gAt = computeExpressiveGlottal(pAt.f0Hz, it.dynamics * 0.84, pAt.vibSignal, pAt.rdDelta);
                    const tunedCoda = tuneSingingFormants({
                        baseFormants: codaFormBase,
                        f0Hz: pAt.f0Hz,
                        dynamics: it.dynamics * 0.84,
                        gender,
                        style,
                        f1Tracking: false,
                        vibSignal: pAt.vibSignal,
                    });
                    const blended = blendFormants(prevFormants, tunedCoda, cosSmooth(Math.min(1.0, uC * 1.25)));
                    let avC = gAt.av * 0.74;
                    let wNasC = activeSub.zhCoda === 'ng' ? 0.72 : 0.68;
                    if (!nextIsVoicedContinuation) {
                        if (c === cSteps) {
                            avC = 0.0;
                            wNasC = 0.0;
                        }
                        else if (uC > 0.55) {
                            const uFade = (uC - 0.55) / 0.45;
                            avC *= dbToGain(-22.0 * Math.pow(uFade, 1.5));
                        }
                    }
                    pushKnot(tC, {
                        f0: pAt.f0Hz,
                        av: avC,
                        rd: gAt.rd + 0.06,
                        wNas: wNasC,
                        nasZeroHz: nasZ,
                        bw: computeSingingBandwidths(bwBase, pAt.f0Hz, f1Tracking),
                        formants: blended,
                    });
                    prevFormants = blended;
                    prevEndAv = avC;
                }
                addPhone(tVowelEnd, tRimeEnd, codaIpa, 'coda_nasal');
            }
            prevEndedVoiced = nextIsVoicedContinuation;
        }
        notesGT.push({
            index: i,
            xmin: tConsStart,
            beatTime: tBeat,
            xmax: tRimeEnd,
            text: it.spec.displayText,
            phonetic: activeSub.phoneticText,
            midi: it.midi,
            f0Hz: Number(it.f0TargetHz.toFixed(2)),
            preUtteranceSec: Number(it.preUtteranceSec.toFixed(4)),
            isMelisma,
            isRest: false,
        });
    }
    // Final silent tail anchor
    const pEnd = pitchContour.sampleAt(totalDuration);
    pushKnot(totalDuration, {
        f0: pEnd.f0Hz,
        av: 0.0,
        ah: 0.0,
        rd: baseRd + 0.20,
        bw: [openGlotBw1, openGlotBw2, bwBase[2], bwBase[3]],
        formants: prevFormants,
    });
    addPhone(beatCursor, totalDuration, '', 'silence');
    const plan = {
        duration: totalDuration,
        voice,
        f0Ref,
        vtScale: planVtScale,
        seed,
        noiseFloorDb,
        knots,
        landmarks: landmarks.sort((a, b) => a - b),
        stopClosures,
        consonants,
        pitchSmoothSec: 0.0032,
        disableLarynxCoupling: true,
    };
    const groundTruth = {
        duration: totalDuration,
        syllables: notesGT,
        phones: phonesGT,
        events: eventsGT.sort((a, b) => a.t - b.t),
    };
    return {
        plan,
        groundTruth,
        score: {
            ...score,
            bpm,
            lang,
            voice,
            style,
            toneMode,
            f1Tracking,
            transposeSemitones: transpose,
        },
        meta: {
            lang,
            voice,
            style,
            bpm,
            f0Ref,
            f1Tracking,
            noteCount: items.length,
            pitchedNoteCount: pitchedMidis.length,
            toneMode,
        },
    };
}
