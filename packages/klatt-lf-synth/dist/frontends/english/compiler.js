const dbToGain = (db) => Math.pow(10.0, db / 20.0);
/**
 * klatt-lf-synth — English Utterance Acoustic Trajectory & Ground-Truth Compiler
 *
 * Compiles parsed English syllables & pauses into physical Klatt + Fant LF
 * vocal-tract synthesis plans and strictly monotonic, gapless millisecond-level
 * ground-truth annotations.
 */
import { resolveVoiceProfile } from '../../dsp.js';
import { CONSONANT_SPECS, ENGLISH_VOWEL_FORMANTS, VOWEL_DEFS, clamp, } from './acousticTables.js';
import { isAspiratedOnsetStop, parseEnglishSequence } from './parser.js';
import { annotateEnglishProsody, evalEnglishPitchContour } from './prosody.js';
const LABIAL_CONSONANT_IPA = new Set(['pʰ', 'p', 'b', 'm', 'f', 'v']);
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
    if (sym === 'L')
        return 'L_CLEAR';
    if (sym === 'L_DARK')
        return 'L_DARK';
    return Object.hasOwn(CONSONANT_SPECS, sym) ? sym : 'T_UNASP';
}
function resolveCodaSpecKey(sym) {
    if (sym === 'P')
        return 'P_UNASP';
    if (sym === 'T')
        return 'T_UNASP';
    if (sym === 'K')
        return 'K_UNASP';
    if (sym === 'L' || sym === 'L_DARK')
        return 'L_DARK';
    return Object.hasOwn(CONSONANT_SPECS, sym) ? sym : 'T_UNASP';
}
export function compileEnglishUtterance(input, overrides = {}) {
    const profile = resolveVoiceProfile(overrides.voice);
    const voice = profile.id;
    const isMale = profile.gender === 'male';
    const f0Scale = clamp(overrides.f0Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f0Span = clamp(overrides.f0Span ?? 1.0, 0.5, 1.6, 1.0);
    const f0SpanEff = f0Span * profile.f0SpanMul;
    const rdBias = clamp(overrides.rdBias ?? 0.0, -0.5, 0.7, 0.0);
    const vtScale = clamp(overrides.vtScale ?? 1.0, 0.82, 1.18, 1.0);
    const speed = clamp(overrides.speed ?? 1.0, 0.6, 1.4, 1.0);
    const votBiasSec = clamp(overrides.votBiasMs ?? 0.0, -30, 40, 0.0) * 0.001;
    const nasalBias = clamp(overrides.nasalBias ?? 0.0, -0.4, 0.4, 0.0);
    const noiseFloorDb = typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
        ? Math.min(-48.0, overrides.noiseFloorDb)
        : null;
    const vShift = overrides.vowelFormantShift || {};
    const f1Mul = clamp(vShift.f1Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f2Mul = clamp(vShift.f2Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f3Mul = clamp(vShift.f3Scale ?? 1.0, 0.75, 1.3, 1.0);
    const invVt = 1.0 / vtScale;
    const profileConsMul = (profile.formantScale[1] + profile.formantScale[2]) * 0.5;
    const consFreqScale = (isMale ? 0.89 : 1.0) * invVt * profileConsMul;
    const f0RefBase = isMale ? 122.0 : 212.0;
    const f0Ref = f0RefBase * profile.f0Scale * f0Scale;
    const baseRd = (isMale ? 0.88 : 0.95) + profile.rdOffset;
    const bwRaw = isMale ? [66, 92, 134, 198] : [72, 100, 148, 220];
    const bwBase = [
        bwRaw[0] * profile.bwScale[0],
        bwRaw[1] * profile.bwScale[1],
        bwRaw[2] * profile.bwScale[2],
        bwRaw[3] * profile.bwScale[3],
    ];
    const vowelTable = ENGLISH_VOWEL_FORMANTS[profile.gender];
    const defaultNasZero = (isMale ? 1310.0 : 1520.0) * invVt * profileConsMul;
    const tokens = parseEnglishSequence(input);
    const firstSyl = tokens.find((tk) => tk.kind === 'syllable');
    if (tokens.length === 0 || !firstSyl) {
        throw new Error('无法解析英语输入：未找到有效英文单词、数字、IPA 或 ARPAbet 音标，请检查输入（如“Hello world”或“/ˈʃiːp/”）。');
    }
    annotateEnglishProsody(tokens);
    let seed;
    if (overrides.seed === undefined) {
        const sigStr = tokens.map((t) => (t.kind === 'syllable' ? t.arpabet ?? '' : '|')).join(' ');
        let h = 2166136261;
        for (let i = 0; i < sigStr.length; i++) {
            h ^= sigStr.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        seed = h >>> 0;
    }
    else {
        seed = overrides.seed | 0;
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
        const raw = Object.hasOwn(vowelTable, key) ? vowelTable[key] : vowelTable.AX;
        return [
            raw[0] * invVt * profile.formantScale[0] * (applyShift ? f1Mul : 1.0),
            raw[1] * invVt * profile.formantScale[1] * (applyShift ? f2Mul : 1.0),
            raw[2] * invVt * profile.formantScale[2] * (applyShift ? f3Mul : 1.0),
            raw[3] * invVt * profile.formantScale[3],
        ];
    };
    const f2FrontPivot = (isMale ? 1420.0 : 1680.0) * invVt * profile.formantScale[1];
    const palatalLocusForm = isMale
        ? [
            262 * invVt * profile.formantScale[0],
            1980 * invVt * profile.formantScale[1],
            2500 * invVt * profile.formantScale[2],
            3490 * invVt * profile.formantScale[3],
        ]
        : [
            305 * invVt * profile.formantScale[0],
            2340 * invVt * profile.formantScale[1],
            2880 * invVt * profile.formantScale[2],
            3990 * invVt * profile.formantScale[3],
        ];
    const getSpecLocus = (spec, refVowelForm) => {
        if (spec.kind === 'glottal_fric') {
            return refVowelForm;
        }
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
        const raw = isMale ? spec.locusM : spec.locusF;
        if (!raw)
            return refVowelForm;
        const scaled = [
            raw[0] * invVt * profile.formantScale[0],
            raw[1] * invVt * profile.formantScale[1],
            raw[2] * invVt * profile.formantScale[2],
            raw[3] * invVt * profile.formantScale[3],
        ];
        if (spec.velar) {
            return [
                scaled[0],
                0.44 * scaled[1] + 0.56 * refVowelForm[1],
                0.70 * scaled[2] + 0.30 * refVowelForm[2],
                scaled[3],
            ];
        }
        if (LABIAL_CONSONANT_IPA.has(spec.ipa)) {
            // Klatt / Kewley-Port labial locus equation: tongue anticipates upcoming vowel during lip closure
            return [
                scaled[0],
                0.40 * scaled[1] + 0.60 * refVowelForm[1],
                0.52 * scaled[2] + 0.48 * refVowelForm[2],
                scaled[3],
            ];
        }
        if (spec.kind === 'approximant_r') {
            return [
                scaled[0],
                0.72 * scaled[1] + 0.28 * refVowelForm[1],
                scaled[2],
                scaled[3],
            ];
        }
        return scaled;
    };
    const f0FromSt = (st) => clamp(f0Ref * Math.pow(2.0, (st * f0SpanEff) / 12.0), 58.0, 560.0);
    const pushKnot = (t, props) => {
        const f = props.formants;
        knots.push({
            t: Math.max(knots.length > 0 ? knots[knots.length - 1].t + 1e-4 : 0.0, t),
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
            if (role === 'silence' && text === '' && last && last.role === 'silence' && last.text === '') {
                last.xmax = xmax;
            }
            else {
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
    const tailSil = 0.125;
    let cursor = leadSil;
    let prevEndSt = null;
    let prevEndedVoiced = false;
    let prevEndedWithCodaLink = false;
    let prevEndedPalatalized = false;
    const schwaNeutralForm = getVowelFormants('AX', false);
    let prevFormants = schwaNeutralForm;
    const firstNucleus = firstSyl.nucleus ?? 'AX';
    const firstVDef = Object.hasOwn(VOWEL_DEFS, firstNucleus) ? VOWEL_DEFS[firstNucleus] : VOWEL_DEFS.AX;
    const firstSylInitForm = (firstSyl.stress ?? 0) === 0 && !firstVDef.reduced && firstNucleus !== 'AA'
        ? blendFormants(getVowelFormants(firstVDef.segs[0].k), schwaNeutralForm, 0.18)
        : getVowelFormants(firstVDef.segs[0].k);
    pushKnot(0.0, {
        f0: f0Ref,
        av: 0.0,
        rd: 1.18,
        formants: firstSylInitForm,
    });
    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
        const tok = tokens[tIdx];
        if (tok.kind === 'pause') {
            const rawPause = tok.durationSec ?? 0.150;
            const naturalPause = Math.abs(rawPause - 0.170) < 0.003
                ? 0.290 // Major sentence boundary (period / ? / !)
                : Math.abs(rawPause - 0.135) < 0.003
                    ? 0.190 // Clause comma boundary
                    : Math.abs(rawPause - 0.175) < 0.003
                        ? 0.225 // Slash minimal-pair boundary
                        : rawPause;
            const pauseDur = scaleDur(naturalPause);
            const tP0 = cursor;
            const tP1 = cursor + pauseDur;
            let nextPauseTargetForm = prevFormants;
            const afterPauseSyl = tokens.slice(tIdx + 1).find((tk) => tk.kind === 'syllable');
            if (afterPauseSyl) {
                const apNuc = afterPauseSyl.nucleus ?? 'AX';
                const apVDef = Object.hasOwn(VOWEL_DEFS, apNuc) ? VOWEL_DEFS[apNuc] : VOWEL_DEFS.AX;
                const apRawForm = getVowelFormants(apVDef.segs[0].k);
                const apInitVForm = (afterPauseSyl.stress ?? 0) === 0 && !apVDef.reduced && apNuc !== 'AA'
                    ? blendFormants(apRawForm, schwaNeutralForm, 0.18)
                    : apRawForm;
                const apOnset = afterPauseSyl.onset ?? [];
                if (apOnset.length > 0) {
                    const apSpecKey = resolveOnsetSpecKey(apOnset[0], 0, apOnset, afterPauseSyl.stress ?? 0, Boolean(afterPauseSyl.onsetForceAsp?.[0]), Boolean(afterPauseSyl.wordInitial));
                    nextPauseTargetForm = getSpecLocus(CONSONANT_SPECS[apSpecKey], apInitVForm);
                }
                else {
                    nextPauseTargetForm = apInitVForm;
                }
            }
            pushKnot(tP0 + 0.008, { f0: f0Ref * 0.90, av: 0.0, ah: 0.0, rd: 1.28, formants: prevFormants });
            if (pauseDur > 0.055) {
                pushKnot(tP0 + pauseDur * 0.45, {
                    f0: f0Ref * 0.93,
                    av: 0.0,
                    ah: 0.0,
                    rd: 1.20,
                    formants: nextPauseTargetForm,
                });
            }
            pushKnot(tP1 - 0.006, { f0: f0Ref * 0.96, av: 0.0, ah: 0.0, rd: 1.15, formants: nextPauseTargetForm });
            addPhone(tP0, tP1, '', 'silence');
            cursor = tP1;
            prevFormants = nextPauseTargetForm;
            prevEndSt = null;
            prevEndedVoiced = false;
            prevEndedWithCodaLink = false;
            prevEndedPalatalized = false;
            continue;
        }
        const syl = tok;
        const sylOnset = syl.onset ?? [];
        const sylOnsetForceAsp = syl.onsetForceAsp ?? [];
        const sylCoda = syl.coda ?? [];
        const sylStress = syl.stress ?? 0;
        const sylNucleus = syl.nucleus ?? 'AX';
        const sylIpa = syl.ipa ?? '';
        const sylWordInitial = Boolean(syl.wordInitial);
        const phraseLen = syl.phraseLen ?? 1;
        const prevTok = tIdx > 0 ? tokens[tIdx - 1] : null;
        const nextTok = tokens[tIdx + 1];
        const hasNextInPhrase = Boolean(nextTok && nextTok.kind === 'syllable');
        const nextOnset = nextTok && nextTok.kind === 'syllable' ? nextTok.onset ?? [] : [];
        const nextStress = nextTok && nextTok.kind === 'syllable' ? nextTok.stress ?? 0 : 0;
        const nextWordInitial = Boolean(nextTok && nextTok.kind === 'syllable' && nextTok.wordInitial);
        const isConnected = phraseLen >= 3;
        const isUnstressed = sylStress === 0;
        const isPrimary = sylStress === 1;
        const cleanSylWord = String(syl.word || '')
            .toLowerCase()
            .replace(/^[^a-z']+|[^a-z']+$/g, '');
        const isWordAre = cleanSylWord === 'are' &&
            sylNucleus === 'AA' &&
            sylCoda.length === 1 &&
            sylCoda[0] === 'R';
        const isAuxAre = isWordAre && !isPrimary;
        const isNonFinalStressedAre = isWordAre && isPrimary && hasNextInPhrase;
        const vDef = Object.hasOwn(VOWEL_DEFS, sylNucleus) ? VOWEL_DEFS[sylNucleus] : VOWEL_DEFS.AX;
        const codaSpecs = sylCoda.map((cSym) => CONSONANT_SPECS[resolveCodaSpecKey(cSym)]);
        const hasVoicelessCodaObstruent = codaSpecs.some((sp) => Boolean(sp.obstruent) && !sp.voiced);
        const hasVoicedCodaObstruent = !hasVoicelessCodaObstruent && codaSpecs.some((sp) => Boolean(sp.obstruent) && sp.voiced);
        const hasAnyCoda = sylCoda.length > 0;
        // American English pre-voiceless raising (/aɪ/ -> [ɐɪ] in nice, light, right; /aʊ/ -> [æʊ] in about, house)
        const seg0Key = sylNucleus === 'AY' && hasVoicelessCodaObstruent
            ? 'AY_raise'
            : sylNucleus === 'AW' && hasVoicelessCodaObstruent
                ? 'AW_raise'
                : vDef.segs[0].k;
        const segLastKey = vDef.segs[vDef.segs.length - 1].k;
        const isHighFrontNucleus = sylNucleus === 'IY' || sylNucleus === 'IH' || sylNucleus === 'EY' || sylNucleus === 'EH';
        const hasBackGlideOrLiquidOnset = sylOnset.length > 0 && ['W', 'R', 'L', 'L_DARK'].includes(sylOnset[sylOnset.length - 1]);
        const hasBackGlideOrLiquidFollow = (sylCoda.length > 0 && ['W', 'R', 'L', 'L_DARK'].includes(sylCoda[0])) ||
            (sylCoda.length === 0 &&
                hasNextInPhrase &&
                nextOnset.length > 0 &&
                ['W', 'R', 'L', 'L_DARK'].includes(nextOnset[0]));
        const protectFrontBetweenGlides = isHighFrontNucleus && (hasBackGlideOrLiquidOnset || hasBackGlideOrLiquidFollow);
        const isLiquidSandwich = (sylOnset.includes('R') || sylOnset.includes('L')) &&
            (sylCoda.includes('L') ||
                sylCoda.includes('L_DARK') ||
                sylCoda.includes('R') ||
                (sylCoda.length === 0 &&
                    hasNextInPhrase &&
                    nextOnset.length > 0 &&
                    (nextOnset[0] === 'R' || nextOnset[0] === 'L')));
        const isRhoticToLateralSyllable = sylOnset.includes('R') &&
            (sylCoda.includes('L') ||
                sylCoda.includes('L_DARK') ||
                (sylCoda.length === 0 && hasNextInPhrase && nextOnset[0] === 'L'));
        const centralizeW = isUnstressed
            ? vDef.reduced || (protectFrontBetweenGlides && sylNucleus === 'IY')
                ? 0.0
                : sylNucleus === 'AA'
                    ? 0.06
                    : sylNucleus === 'IY' || sylNucleus === 'UW' || sylNucleus === 'EY' || sylNucleus === 'OW'
                        ? syl.isPhraseFinal
                            ? 0.06
                            : 0.12
                        : syl.isPhraseFinal
                            ? 0.16
                            : 0.26
            : 0.0;
        const baseFirstVForm = getVowelFormants(seg0Key);
        const baseLastVForm = getVowelFormants(segLastKey);
        // Lift schwa F3/F1 out of retroflex trough in R + V + L sequences ("rural" -ral [ɹəɫ])
        const rawFirstVForm = isRhoticToLateralSyllable && vDef.reduced
            ? [
                baseFirstVForm[0] + 34 * invVt,
                baseFirstVForm[1] * 0.96,
                Math.max(baseFirstVForm[2], (isMale ? 2280 : 2640) * invVt),
                baseFirstVForm[3],
            ]
            : baseFirstVForm;
        const rawLastVForm = isRhoticToLateralSyllable && vDef.reduced ? rawFirstVForm : baseLastVForm;
        const firstVForm = centralizeW > 0.01 ? blendFormants(rawFirstVForm, schwaNeutralForm, centralizeW) : rawFirstVForm;
        const lastVForm = centralizeW > 0.01 ? blendFormants(rawLastVForm, schwaNeutralForm, centralizeW) : rawLastVForm;
        const pitchOnset = evalEnglishPitchContour(syl, 0.0, prevEndSt);
        const f0SylStart = f0FromSt(pitchOnset.st);
        // Stress-timed vowel duration model + multiplicative pre-boundary lengthening
        let vowelSec = vDef.baseSec;
        if (isAuxAre) {
            vowelSec = sylStress === 2 ? (syl.isPhraseInitial ? 0.060 : 0.055) : 0.052;
        }
        else if (isNonFinalStressedAre) {
            vowelSec = 0.092;
        }
        else {
            if (isPrimary) {
                vowelSec *= syl.isNuclear ? 1.15 : 1.10;
            }
            else if (sylStress === 2) {
                vowelSec *= 0.90;
            }
            else {
                vowelSec = vDef.reduced ? vDef.baseSec : Math.min(0.070, vDef.baseSec * 0.45);
            }
            // 1. Coda voicing adjustment (Pre-fortis clipping vs Pre-lenis lengthening)
            if (hasVoicelessCodaObstruent) {
                vowelSec *= 0.77;
            }
            else if (hasVoicedCodaObstruent) {
                vowelSec *= 1.14;
            }
            // 2. Prosodic phrase-final pre-boundary lengthening vs connected-speech non-final compression
            if (syl.isPhraseFinal) {
                if (isUnstressed) {
                    vowelSec *= hasAnyCoda ? 1.14 : 1.24;
                }
                else {
                    vowelSec *= syl.isFinalPhrase ? 1.22 : 1.16;
                }
            }
            else if (isConnected) {
                vowelSec *= isUnstressed ? 0.84 : 0.90;
            }
        }
        if (isLiquidSandwich) {
            vowelSec *= 1.32;
        }
        else if (protectFrontBetweenGlides && isUnstressed) {
            vowelSec = Math.max(vowelSec, 0.072);
        }
        const minVowelSec = isAuxAre
            ? 0.054
            : isLiquidSandwich
                ? 0.074
                : protectFrontBetweenGlides
                    ? 0.068
                    : isUnstressed
                        ? 0.048
                        : 0.060;
        const vowelDur = scaleDur(Math.max(minVowelSec, vowelSec));
        const onsetLen = sylOnset.length;
        const onsetClusterMul = onsetLen >= 3 ? 0.68 : onsetLen === 2 ? 0.78 : 1.0;
        const onsetStressMul = isUnstressed
            ? isConnected && !syl.isPhraseInitial
                ? 0.66
                : 0.74
            : isConnected && !syl.isPhraseInitial
                ? 0.88
                : 1.0;
        const consAmpMul = isUnstressed ? 0.78 : 1.0;
        let tSylStart = null;
        let onsetF0Boost = 1.0;
        let handoffVowelFrac = 0.0;
        let onsetAhCarry = 0.0;
        const openGlotBw1 = (isMale ? 200.0 : 220.0) * profile.bwScale[0];
        const openGlotBw2 = (isMale ? 152.0 : 168.0) * profile.bwScale[1];
        const hasPrevSylInPhrase = Boolean(prevTok && prevTok.kind === 'syllable');
        let lastOnsetSpec = null;
        let lastOnsetLocus = firstVForm;
        let breathyVowelOnsetFromH = false;
        let linkedFromVoiced = false;
        let hiatusVowelLink = false;
        const anchorSilenceIfNeeded = (tAnchor, form) => {
            const lastT = knots.length > 0 ? knots[knots.length - 1].t : -1.0;
            const tPre = Math.max(0.002, tAnchor - 0.004);
            if (!prevEndedVoiced && !hasPrevSylInPhrase && tPre > lastT + 0.002) {
                pushKnot(tPre, {
                    f0: f0SylStart,
                    av: 0.0,
                    ah: 0.0,
                    rd: 1.16,
                    formants: form,
                });
            }
        };
        // -----------------------------------------------------------------------
        // A. Syllable Onset Consonants
        // -----------------------------------------------------------------------
        if (onsetLen === 0) {
            if (prevEndedWithCodaLink) {
                // Seamless English C+V resyllabification: keep continuous voicing after sonorant codas ("Where_are")
                if (prevEndedVoiced) {
                    linkedFromVoiced = true;
                }
                else {
                    landmarks.push(cursor);
                }
            }
            else if (prevEndedVoiced) {
                // Smooth V+V liaison ("You_are", "How_are", "Who_are") without breathy hiatus choke or silent gap
                linkedFromVoiced = true;
                hiatusVowelLink = true;
            }
            else {
                anchorSilenceIfNeeded(cursor, firstVForm);
            }
            tSylStart = cursor;
            prevEndedWithCodaLink = false;
            prevEndedPalatalized = false;
        }
        else {
            prevEndedWithCodaLink = false;
            for (let cIdx = 0; cIdx < onsetLen; cIdx++) {
                const cSym = sylOnset[cIdx];
                const forceAsp = Boolean(sylOnsetForceAsp[cIdx]);
                const isWordIniC = sylWordInitial && cIdx === 0;
                const specKey = resolveOnsetSpecKey(cSym, cIdx, sylOnset, sylStress, forceAsp, isWordIniC);
                const spec = CONSONANT_SPECS[specKey];
                let nextTargetForm = firstVForm;
                if (cIdx + 1 < onsetLen) {
                    const nextSpecKey = resolveOnsetSpecKey(sylOnset[cIdx + 1], cIdx + 1, sylOnset, sylStress, false, false);
                    nextTargetForm = getSpecLocus(CONSONANT_SPECS[nextSpecKey], firstVForm);
                }
                const locusForm = getSpecLocus(spec, nextTargetForm);
                const durMul = onsetClusterMul * onsetStressMul;
                if (spec.kind === 'stop_asp') {
                    const clDur = scaleDur((spec.closureSec ?? 0.050) * durMul);
                    const burstDur = scaleDur(spec.burstSec ?? 0.008);
                    const fricDur = scaleDur((spec.fricSec ?? 0.019) * (isUnstressed ? 0.62 : 1.0));
                    // Keep unstressed function-word VOT ("to" in "nice to meet you") ~22 ms asp (total VOT ~38 ms)
                    // so it stays a crisp voiceless [tʰə] without sounding voiced like [də]!
                    const aspBase = (spec.aspSec ?? 0.045) * (isUnstressed ? 0.44 : 1.0) * (onsetLen > 1 ? 0.76 : 1.0);
                    const aspDur = Math.max(isUnstressed ? 0.016 : 0.016, scaleDur(aspBase) + (isUnstressed ? votBiasSec * 0.40 : votBiasSec));
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tVoi = tRel + burstDur + fricDur + aspDur;
                    const bp = spec.bp ?? [1000, 4000];
                    const peaks = spec.peaks ?? [1800, 3000];
                    const bw = spec.bw ?? [350, 600];
                    const ahLevel = spec.ahLevel ?? 0.58;
                    stopClosures.push({ start: tCl0, end: tRel });
                    pushKnot(tCl0 + 0.002, {
                        f0: f0SylStart,
                        av: 0.0,
                        ah: 0.0,
                        rd: spec.onsetRd,
                        bw1: openGlotBw1 * 0.88,
                        bw2: openGlotBw2 * 0.90,
                        formants: hasPrevSylInPhrase ? blendFormants(prevFormants, locusForm, 0.24) : blendFormants(locusForm, nextTargetForm, 0.05),
                    });
                    pushKnot(tCl0 + clDur * 0.52, {
                        f0: f0SylStart * 1.016,
                        av: 0.0,
                        ah: 0.0,
                        rd: spec.onsetRd,
                        bw1: openGlotBw1 * 0.92,
                        bw2: openGlotBw2 * 0.92,
                        formants: locusForm,
                    });
                    pushKnot(tRel - 0.002, {
                        f0: f0SylStart * 1.032,
                        av: 0.0,
                        ah: 0.0,
                        rd: spec.onsetRd,
                        bw1: openGlotBw1,
                        bw2: openGlotBw2,
                        formants: blendFormants(locusForm, nextTargetForm, 0.16),
                    });
                    const bPeak1 = spec.velar
                        ? clamp(locusForm[1] * 1.06, 1100 * consFreqScale, 2450 * consFreqScale)
                        : peaks[0] * consFreqScale;
                    const bPeak2 = peaks[1] * consFreqScale;
                    consonants.push({
                        start: tRel,
                        end: tRel + burstDur,
                        kind: 'burst',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: bPeak1,
                        peak2: bPeak2,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: spec.hpStages,
                        softLpHz: (spec.softLpHz ?? 4800) * consFreqScale,
                        stepMix: spec.stepMix,
                        ampRel: (spec.burstAmp ?? 0.35) * (isUnstressed ? 0.76 : 1.0),
                        attackMs: 0.85,
                    });
                    if (fricDur > 0.003) {
                        consonants.push({
                            start: tRel + burstDur * 0.45,
                            end: tRel + burstDur + fricDur + 0.006,
                            kind: 'affricate',
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            peak1: bPeak1,
                            peak2: bPeak2,
                            bw1: bw[0] * consFreqScale,
                            bw2: bw[1] * consFreqScale,
                            hpStages: spec.hpStages,
                            softLpHz: (spec.softLpHz ?? 4800) * consFreqScale,
                            ampRel: (spec.fricAmp ?? 0.09) * consAmpMul,
                            attackMs: 1.8,
                            crestFrac: 0.24,
                            endFloor: 0.14,
                        });
                    }
                    handoffVowelFrac = 0.78;
                    onsetAhCarry = ahLevel * 0.20 * consAmpMul;
                    pushKnot(tRel + burstDur * 0.7, {
                        f0: f0SylStart * 1.032,
                        av: 0.0,
                        ah: ahLevel * consAmpMul,
                        rd: 1.48,
                        bw1: openGlotBw1,
                        bw2: openGlotBw2,
                        formants: blendFormants(locusForm, nextTargetForm, 0.28),
                    });
                    pushKnot(tRel + (tVoi - tRel) * 0.50, {
                        f0: f0SylStart * 1.026,
                        av: 0.0,
                        ah: ahLevel * 0.88 * consAmpMul,
                        rd: 1.42,
                        bw1: openGlotBw1,
                        bw2: openGlotBw2,
                        formants: blendFormants(locusForm, nextTargetForm, 0.56),
                    });
                    pushKnot(tVoi - 0.0025, {
                        f0: f0SylStart * 1.020,
                        av: 0.0,
                        ah: ahLevel * 0.44 * consAmpMul,
                        rd: 1.28,
                        bw1: openGlotBw1 * 0.88,
                        bw2: openGlotBw2 * 0.90,
                        formants: blendFormants(locusForm, nextTargetForm, handoffVowelFrac),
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
                    if (tSylStart === null)
                        tSylStart = tRel;
                    cursor = tVoi;
                    prevEndedVoiced = false;
                    prevEndedPalatalized = false;
                    onsetF0Boost = 1.032;
                }
                else if (spec.kind === 'stop_unasp') {
                    const prevCodaLen = prevTok && prevTok.kind === 'syllable' ? (prevTok.coda ?? []).length : 1;
                    const isIntervocalicTap = cSym === 'T' &&
                        isUnstressed &&
                        !sylWordInitial &&
                        onsetLen === 1 &&
                        prevEndedVoiced &&
                        Boolean(prevTok && prevTok.kind === 'syllable' && prevCodaLen === 0);
                    const votSpec = spec.votSec ?? 0.018;
                    const clDur = isIntervocalicTap
                        ? scaleDur(0.024)
                        : scaleDur((spec.closureSec ?? 0.044) * durMul);
                    const burstDur = scaleDur((spec.burstSec ?? 0.008) * (isIntervocalicTap ? 0.8 : 1.0));
                    const rawVot = scaleDur(votSpec * (isIntervocalicTap ? 0.72 : 1.0)) + votBiasSec * 0.25;
                    const votDur = isIntervocalicTap
                        ? clamp(scaleDur(0.012), 0.010, 0.016)
                        : votBiasSec === 0
                            ? clamp(scaleDur(votSpec), 0.014, 0.022)
                            : clamp(rawVot, 0.010, 0.036);
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tVoi = tRel + votDur;
                    const bp = spec.bp ?? [1000, 4400];
                    const peaks = spec.peaks ?? [1720, 2980];
                    const bw = spec.bw ?? [300, 520];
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
                        ah: isIntervocalicTap ? 0.04 : 0.16,
                        rd: spec.onsetRd,
                        voicedStop: 0.0,
                        formants: locusForm,
                    });
                    handoffVowelFrac = 0.30;
                    onsetAhCarry = isIntervocalicTap ? 0.0 : 0.025;
                    pushKnot(tVoi - 0.002, {
                        f0: f0SylStart * 1.015,
                        av: isIntervocalicTap ? 0.50 : 0.0,
                        ah: isIntervocalicTap ? 0.02 : 0.06,
                        rd: spec.onsetRd,
                        voicedStop: 0.0,
                        formants: blendFormants(locusForm, nextTargetForm, handoffVowelFrac),
                    });
                    const bPeak1 = spec.velar
                        ? clamp(locusForm[1] * 1.06, 1100 * consFreqScale, 2450 * consFreqScale)
                        : peaks[0] * consFreqScale;
                    const bPeak2 = peaks[1] * consFreqScale;
                    consonants.push({
                        start: tRel,
                        end: tRel + burstDur,
                        kind: 'burst',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: bPeak1,
                        peak2: bPeak2,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: spec.hpStages,
                        softLpHz: (spec.softLpHz ?? 4600) * consFreqScale,
                        stepMix: spec.stepMix,
                        ampRel: (spec.burstAmp ?? 0.33) * consAmpMul * (isIntervocalicTap ? 0.55 : 1.0),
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
                    if (tSylStart === null)
                        tSylStart = phStart;
                    cursor = tVoi;
                    prevEndedVoiced = isIntervocalicTap;
                    prevEndedPalatalized = false;
                    onsetF0Boost = isIntervocalicTap ? 1.0 : 1.020;
                }
                else if (spec.kind === 'tap') {
                    const tapDur = clamp(scaleDur(spec.tapSec ?? 0.024), 0.018, 0.032);
                    const t0 = cursor;
                    const tMid = t0 + tapDur * 0.50;
                    const t1 = t0 + tapDur;
                    const bp = spec.bp ?? [1450, 4700];
                    const peaks = spec.peaks ?? [2280, 3680];
                    const bw = spec.bw ?? [540, 880];
                    pushKnot(t0 + 0.002, {
                        f0: f0SylStart * 0.99,
                        av: 0.36,
                        rd: spec.onsetRd,
                        voicedStop: 0.28,
                        formants: blendFormants(prevFormants, locusForm, 0.76),
                    });
                    pushKnot(tMid, {
                        f0: f0SylStart * 0.982,
                        av: 0.18,
                        rd: spec.onsetRd + 0.08,
                        voicedStop: 0.72,
                        formants: locusForm,
                    });
                    pushKnot(t1 - 0.002, {
                        f0: f0SylStart,
                        av: 0.56,
                        rd: spec.onsetRd,
                        voicedStop: 0.0,
                        formants: blendFormants(locusForm, nextTargetForm, 0.46),
                    });
                    consonants.push({
                        start: tMid,
                        end: tMid + scaleDur(0.006),
                        kind: 'burst',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: peaks[0] * consFreqScale,
                        peak2: peaks[1] * consFreqScale,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: 1,
                        softLpHz: (spec.softLpHz ?? 5000) * consFreqScale,
                        stepMix: 0.18,
                        ampRel: (spec.burstAmp ?? 0.088) * consAmpMul,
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
                    if (tSylStart === null)
                        tSylStart = t0;
                    cursor = t1;
                    prevEndedVoiced = true;
                    prevEndedPalatalized = false;
                    onsetF0Boost = 1.0;
                }
                else if (spec.kind === 'stop_voiced') {
                    const clDur = scaleDur((spec.closureSec ?? 0.048) * (syl.isPhraseInitial ? 1.06 : durMul));
                    const burstDur = scaleDur(spec.burstSec ?? 0.007);
                    const votDur = clamp(scaleDur(spec.votSec ?? 0.011), 0.009, 0.015);
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tVoi = tRel + votDur;
                    const vBarAv = prevEndedVoiced ? 0.48 : 0.40;
                    const bp = spec.bp ?? [900, 3950];
                    const peaks = spec.peaks ?? [1620, 2820];
                    const bw = spec.bw ?? [300, 520];
                    anchorSilenceIfNeeded(tCl0, locusForm);
                    stopClosures.push({ start: tCl0, end: tRel });
                    pushKnot(tCl0 + 0.005, {
                        f0: f0SylStart * 0.955,
                        av: vBarAv * (isUnstressed ? 0.78 : 1.0),
                        ah: 0.0,
                        rd: baseRd + 0.06,
                        voicedStop: 0.94,
                        formants: locusForm,
                    });
                    pushKnot(tRel - 0.003, {
                        f0: f0SylStart * 0.962,
                        av: vBarAv * 0.95 * (isUnstressed ? 0.78 : 1.0),
                        ah: 0.0,
                        rd: baseRd + 0.05,
                        voicedStop: 0.92,
                        formants: locusForm,
                    });
                    pushKnot(tRel + 0.002, {
                        f0: f0SylStart * 0.970,
                        av: isUnstressed ? 0.36 : 0.48,
                        ah: 0.02,
                        rd: spec.onsetRd,
                        voicedStop: 0.0,
                        formants: locusForm,
                    });
                    pushKnot(tVoi - 0.002, {
                        f0: f0SylStart * 0.980,
                        av: isUnstressed ? 0.46 : 0.68,
                        ah: 0.0,
                        rd: spec.onsetRd,
                        voicedStop: 0.0,
                        formants: blendFormants(locusForm, nextTargetForm, 0.22),
                    });
                    const bPeak1 = spec.velar
                        ? clamp(locusForm[1] * 1.04, 1000 * consFreqScale, 2350 * consFreqScale)
                        : peaks[0] * consFreqScale;
                    const bPeak2 = peaks[1] * consFreqScale;
                    consonants.push({
                        start: tRel,
                        end: tRel + burstDur,
                        kind: 'burst',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: bPeak1,
                        peak2: bPeak2,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: spec.hpStages,
                        softLpHz: (spec.softLpHz ?? 4200) * consFreqScale,
                        stepMix: spec.stepMix,
                        ampRel: (spec.burstAmp ?? 0.21) * consAmpMul,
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
                    if (tSylStart === null)
                        tSylStart = tCl0;
                    cursor = tVoi;
                    prevEndedVoiced = true;
                    prevEndedPalatalized = false;
                    onsetF0Boost = 0.972;
                }
                else if (spec.kind === 'affricate_voiceless' || spec.kind === 'affricate_voiced') {
                    const isVoiced = spec.voiced;
                    const clDur = scaleDur((spec.closureSec ?? 0.046) * durMul);
                    const fricDur = scaleDur((spec.fricSec ?? 0.058) * durMul);
                    const aspDur = isVoiced
                        ? 0.0
                        : Math.max(0.010, scaleDur((spec.aspSec ?? 0.024) * durMul) + votBiasSec * 0.6);
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tEnd = tRel + fricDur + aspDur;
                    const bp = spec.bp ?? [2050, 7000];
                    const peaks = spec.peaks ?? [2880, 4580];
                    const bw = spec.bw ?? [700, 1080];
                    const ahLevel = spec.ahLevel ?? 0.38;
                    if (isVoiced)
                        anchorSilenceIfNeeded(tCl0, locusForm);
                    stopClosures.push({ start: tCl0, end: tRel });
                    if (isVoiced) {
                        pushKnot(tCl0 + 0.004, {
                            f0: f0SylStart * 0.96,
                            av: prevEndedVoiced ? 0.46 : 0.36,
                            rd: baseRd + 0.08,
                            voicedStop: 0.90,
                            formants: locusForm,
                        });
                        pushKnot(tRel - 0.003, {
                            f0: f0SylStart * 0.965,
                            av: 0.36,
                            rd: baseRd + 0.08,
                            voicedStop: 0.86,
                            formants: locusForm,
                        });
                        pushKnot(tRel + fricDur * 0.5, {
                            f0: f0SylStart * 0.975,
                            av: 0.44,
                            rd: baseRd + 0.10,
                            voicedStop: 0.38,
                            formants: blendFormants(locusForm, nextTargetForm, 0.22),
                        });
                        pushKnot(tEnd - 0.003, {
                            f0: f0SylStart * 0.985,
                            av: isUnstressed ? 0.34 : 0.58,
                            rd: spec.onsetRd,
                            voicedStop: 0.0,
                            formants: blendFormants(locusForm, nextTargetForm, 0.42),
                        });
                    }
                    else {
                        handoffVowelFrac = 0.54;
                        onsetAhCarry = ahLevel * 0.18 * consAmpMul;
                        pushKnot(tCl0 + 0.002, {
                            f0: f0SylStart,
                            av: 0.0,
                            ah: 0.0,
                            rd: spec.onsetRd,
                            bw1: openGlotBw1 * 0.88,
                            bw2: openGlotBw2 * 0.90,
                            formants: hasPrevSylInPhrase ? blendFormants(prevFormants, locusForm, 0.24) : locusForm,
                        });
                        pushKnot(tCl0 + clDur * 0.52, {
                            f0: f0SylStart * 1.012,
                            av: 0.0,
                            ah: 0.0,
                            rd: spec.onsetRd,
                            formants: locusForm,
                        });
                        pushKnot(tRel - 0.002, {
                            f0: f0SylStart * 1.025,
                            av: 0.0,
                            ah: 0.0,
                            rd: spec.onsetRd,
                            bw1: openGlotBw1,
                            bw2: openGlotBw2,
                            formants: blendFormants(locusForm, nextTargetForm, 0.14),
                        });
                        pushKnot(tRel + fricDur * 0.65, {
                            f0: f0SylStart * 1.02,
                            av: 0.0,
                            ah: ahLevel * 0.55 * consAmpMul,
                            rd: 1.44,
                            bw1: openGlotBw1,
                            bw2: openGlotBw2,
                            formants: blendFormants(locusForm, nextTargetForm, 0.34),
                        });
                        pushKnot(tEnd - 0.0025, {
                            f0: f0SylStart * 1.02,
                            av: 0.0,
                            ah: ahLevel * 0.48 * consAmpMul,
                            rd: 1.30,
                            bw1: openGlotBw1 * 0.88,
                            bw2: openGlotBw2 * 0.90,
                            formants: blendFormants(locusForm, nextTargetForm, handoffVowelFrac),
                        });
                    }
                    consonants.push({
                        start: tRel,
                        end: tRel + scaleDur(isVoiced ? 0.005 : 0.0065),
                        kind: 'burst',
                        bpLow: 2350 * consFreqScale,
                        bpHigh: 7200 * consFreqScale,
                        peak1: 3650 * consFreqScale,
                        peak2: 5450 * consFreqScale,
                        bw1: 450 * consFreqScale,
                        bw2: 720 * consFreqScale,
                        hpStages: 2,
                        softLpHz: 7600 * consFreqScale,
                        stepMix: 0.42,
                        burstPeakMul: isVoiced ? 1.55 : 2.05,
                        ampRel: (isVoiced ? 0.28 : 0.52) * (isUnstressed ? 0.82 : 1.0),
                        attackMs: 0.45,
                    });
                    consonants.push({
                        start: tRel + scaleDur(0.002),
                        end: (isVoiced ? tEnd : tRel + fricDur * 0.68) + 0.005,
                        kind: 'affricate',
                        useJetModel: true,
                        manner: 'affricate_unasp',
                        holdFrac: 0.62,
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        zeroHz: (spec.zeroHz ?? 1560) * consFreqScale,
                        peak1: peaks[0] * consFreqScale,
                        peak2: peaks[1] * consFreqScale,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        w1: spec.w1,
                        w2: spec.w2,
                        jetMix: spec.jetMix,
                        jetLow: (spec.jetLow ?? 2400) * consFreqScale,
                        jetShelfDb: spec.jetShelfDb,
                        earDipDb: spec.earDipDb,
                        hpStages: spec.hpStages,
                        lpStages: spec.lpStages,
                        softLpHz: (spec.softLpHz ?? 7400) * consFreqScale,
                        voiceMod: isVoiced ? spec.voiceMod ?? 0.84 : 0.0,
                        ampRel: (spec.fricAmp ?? 0.25) * (isUnstressed ? 0.80 : 1.0),
                        attackMs: 1.5,
                        endFloor: 0.18,
                    });
                    landmarks.push(tCl0, tRel, tEnd);
                    addEvent(tRel, '除阻', `${spec.ipa} 破擦除阻`);
                    addEvent(tEnd, '摩擦结束', `${spec.ipa} 摩擦结束`);
                    if (!isVoiced)
                        addEvent(tEnd, '浊音起振', `${spec.ipa} 浊音起振`);
                    const phStart = isVoiced ? tCl0 : tRel;
                    addPhone(phStart, tEnd, spec.ipa, isVoiced ? 'voiced_affricate' : 'affricate_release', {
                        label: spec.ipa,
                        pinyinPart: spec.ipa,
                        role: 'onset',
                        hint: isVoiced ? '浊闭塞声杠 → 龈后浊擦释放' : '闭塞除阻 → 龈后强咝摩擦结束',
                    });
                    if (tSylStart === null)
                        tSylStart = phStart;
                    cursor = tEnd;
                    prevEndedVoiced = isVoiced;
                    prevEndedPalatalized = false;
                    onsetF0Boost = isVoiced ? 0.985 : 1.024;
                }
                else if (spec.kind === 'fricative') {
                    const isVoiced = spec.voiced;
                    const prevCoda = prevTok && prevTok.kind === 'syllable' ? prevTok.coda ?? [] : [];
                    const prevSameFric = cIdx === 0 && prevCoda.length > 0 && prevCoda[prevCoda.length - 1] === cSym;
                    // Preserve medial sibilant clarity ("vision, measure, music") even in unstressed syllables
                    const fricDurMul = (spec.sibilant || (spec.ipa === 'ð' && isWordIniC)) && isUnstressed
                        ? Math.max(0.82, durMul)
                        : durMul;
                    const fricAmpScale = spec.sibilant && isUnstressed ? Math.max(0.82, consAmpMul) : consAmpMul;
                    const fricDur = scaleDur((spec.fricSec ?? 0.088) * fricDurMul * (prevSameFric ? 0.68 : 1.0));
                    const t0 = cursor;
                    const t1 = t0 + fricDur;
                    const bp = spec.bp ?? [1500, 8000];
                    const peaks = spec.peaks ?? [3000, 6000];
                    const bw = spec.bw ?? [1100, 1600];
                    anchorSilenceIfNeeded(t0, locusForm);
                    if (isVoiced) {
                        const vAv = isUnstressed ? 0.38 : spec.ipa === 'ð' ? 0.42 : 0.46;
                        const vStopAmt = spec.ipa === 'ð' ? 0.26 : 0.36;
                        pushKnot(t0 + 0.005, {
                            f0: f0SylStart * 0.965,
                            av: vAv,
                            ah: 0.018,
                            rd: baseRd + 0.06,
                            voicedStop: vStopAmt,
                            bw1: bwBase[0] + 50,
                            bw2: bwBase[1] + 60,
                            formants: locusForm,
                        });
                        pushKnot(t0 + fricDur * 0.58, {
                            f0: f0SylStart * 0.974,
                            av: vAv * 1.08,
                            ah: 0.018,
                            rd: baseRd + 0.05,
                            voicedStop: vStopAmt * 0.82,
                            bw1: bwBase[0] + 45,
                            bw2: bwBase[1] + 55,
                            formants: blendFormants(locusForm, nextTargetForm, 0.22),
                        });
                        pushKnot(t1 - 0.003, {
                            f0: f0SylStart * 0.986,
                            av: isUnstressed ? vAv * 1.18 : vAv * 1.28,
                            ah: 0.010,
                            rd: spec.onsetRd,
                            voicedStop: 0.0,
                            formants: blendFormants(locusForm, nextTargetForm, 0.38),
                        });
                    }
                    else {
                        handoffVowelFrac = 0.40;
                        onsetAhCarry = (spec.ahRelease ?? 0.08) * 0.42 * fricAmpScale;
                        pushKnot(t0 + 0.004, {
                            f0: f0SylStart,
                            av: 0.0,
                            ah: 0.0,
                            rd: spec.onsetRd,
                            bw1: openGlotBw1 * 0.88,
                            bw2: openGlotBw2 * 0.90,
                            formants: hasPrevSylInPhrase ? blendFormants(prevFormants, locusForm, 0.24) : blendFormants(locusForm, nextTargetForm, 0.06),
                        });
                        pushKnot(t0 + fricDur * 0.44, {
                            f0: f0SylStart * 1.008,
                            av: 0.0,
                            ah: (spec.ahRelease ?? 0.08) * 0.35 * fricAmpScale,
                            rd: 1.22,
                            bw1: openGlotBw1,
                            bw2: openGlotBw2,
                            formants: blendFormants(locusForm, nextTargetForm, 0.18),
                        });
                        pushKnot(Math.max(t0 + fricDur * 0.68, t1 - 0.016), {
                            f0: f0SylStart * 1.015,
                            av: 0.0,
                            ah: (spec.ahRelease ?? 0.08) * 0.72 * fricAmpScale,
                            rd: 1.24,
                            bw1: openGlotBw1,
                            bw2: openGlotBw2,
                            formants: blendFormants(locusForm, nextTargetForm, 0.28),
                        });
                        pushKnot(t1 - 0.0025, {
                            f0: f0SylStart * 1.02,
                            av: 0.0,
                            ah: (spec.ahRelease ?? 0.08) * fricAmpScale,
                            rd: spec.onsetRd,
                            bw1: openGlotBw1 * 0.88,
                            bw2: openGlotBw2 * 0.90,
                            formants: blendFormants(locusForm, nextTargetForm, handoffVowelFrac),
                        });
                    }
                    const nextIsStop = cIdx + 1 < onsetLen && ['P', 'T', 'K'].includes(sylOnset[cIdx + 1]);
                    const tailOverlap = nextIsStop ? 0.002 : 0.008;
                    consonants.push({
                        start: t0,
                        end: t1 + tailOverlap,
                        kind: 'fricative',
                        useJetModel: Boolean(spec.sibilant),
                        manner: spec.sibilant ? 'fricative_sib' : undefined,
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
                        peak1: peaks[0] * consFreqScale,
                        peak2: peaks[1] * consFreqScale,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        w1: spec.w1,
                        w2: spec.w2,
                        jetMix: spec.jetMix,
                        jetLow: (spec.jetLow ?? 2200) * consFreqScale,
                        jetShelfDb: spec.jetShelfDb,
                        earDipDb: spec.earDipDb,
                        hpStages: spec.hpStages,
                        lpStages: spec.lpStages,
                        softLpHz: (spec.softLpHz ?? 9000) * consFreqScale,
                        voiceMod: isVoiced ? spec.voiceMod ?? 0.84 : 0.0,
                        ampRel: (spec.fricAmp ?? 0.08) * fricAmpScale,
                        attackMs: spec.ipa === 'ð' ? 12 : prevEndedVoiced || prevSameFric ? 15 : 22,
                        releaseMs: nextIsStop ? 10 : spec.ipa === 'ð' ? 14 : 20,
                    });
                    landmarks.push(t0, t1);
                    addEvent(t1, '摩擦结束', `${spec.ipa} 摩擦结束`);
                    if (!isVoiced && !nextIsStop)
                        addEvent(t1, '浊音起振', `${spec.ipa} 浊音起振`);
                    addPhone(t0, t1, spec.ipa, isVoiced ? 'voiced_fricative' : 'fricative', {
                        label: spec.ipa,
                        pinyinPart: spec.ipa,
                        role: 'onset',
                        hint: isVoiced ? '声带振动叠加调制擦音 → 进入元音' : '湍流擦音起 → 擦音结束',
                    });
                    if (tSylStart === null)
                        tSylStart = t0;
                    cursor = t1;
                    prevEndedVoiced = isVoiced;
                    prevEndedPalatalized = false;
                    onsetF0Boost = isVoiced ? 0.985 : 1.020;
                }
                else if (spec.kind === 'glottal_fric') {
                    // True coarticulated voiceless breathy vowel onset (/h/ directly adopts upcoming vowel F1–F4)
                    // with clean crossfade into modal voicing so breathy tail never pollutes the vowel.
                    const hDurMul = isUnstressed ? 0.80 : syl.isPhraseInitial || isWordIniC ? 1.0 : durMul;
                    const fricDur = scaleDur((spec.fricSec ?? 0.064) * hDurMul);
                    const t0 = cursor;
                    const t1 = t0 + fricDur;
                    const ahLevel = (spec.ahLevel ?? 0.46) * (isUnstressed ? 0.82 : 1.0);
                    const intervocalic = prevEndedVoiced;
                    const hStartForm = intervocalic
                        ? blendFormants(prevFormants, nextTargetForm, 0.78)
                        : nextTargetForm;
                    anchorSilenceIfNeeded(t0, hStartForm);
                    pushKnot(t0 + 0.005, {
                        f0: f0SylStart * 0.99,
                        av: intervocalic ? 0.18 : 0.0,
                        ah: ahLevel * 0.72,
                        rd: intervocalic ? 1.36 : 1.28,
                        bw1: openGlotBw1,
                        bw2: openGlotBw2,
                        formants: hStartForm,
                    });
                    pushKnot(t0 + fricDur * 0.45, {
                        f0: f0SylStart,
                        av: intervocalic ? 0.20 : 0.0,
                        ah: ahLevel,
                        rd: intervocalic ? 1.32 : 1.24,
                        bw1: openGlotBw1,
                        bw2: openGlotBw2,
                        formants: blendFormants(hStartForm, nextTargetForm, 0.65),
                    });
                    pushKnot(t1 - 0.010, {
                        f0: f0SylStart * 1.004,
                        av: intervocalic ? 0.28 : 0.04,
                        ah: ahLevel * 0.36,
                        rd: 1.18,
                        bw1: openGlotBw1 * 0.90,
                        bw2: openGlotBw2 * 0.92,
                        formants: nextTargetForm,
                    });
                    pushKnot(t1 - 0.002, {
                        f0: f0SylStart * 1.006,
                        av: intervocalic ? 0.38 : 0.18,
                        ah: ahLevel * 0.08,
                        rd: 1.10,
                        bw1: openGlotBw1 * 0.78,
                        bw2: openGlotBw2 * 0.80,
                        formants: nextTargetForm,
                    });
                    // Coarticulated cavity-shaped glottal aspiration tracking exact F2 & F3 of the upcoming vowel
                    const hBpLo = clamp(nextTargetForm[1] * 0.52, 520 * consFreqScale, 1550 * consFreqScale);
                    const hBpHi = clamp(nextTargetForm[3] * 1.25, 3600 * consFreqScale, 6200 * consFreqScale);
                    consonants.push({
                        start: t0,
                        end: t1,
                        kind: 'fricative',
                        bpLow: hBpLo,
                        bpHigh: hBpHi,
                        peak1: clamp(nextTargetForm[1], 750, 3300),
                        peak2: clamp(nextTargetForm[2], 1650, 4200),
                        bw1: 580 * consFreqScale,
                        bw2: 920 * consFreqScale,
                        hpStages: 1,
                        softLpHz: 5800 * consFreqScale,
                        ampRel: (spec.fricAmp ?? 0.046) * (isUnstressed ? 0.80 : 1.0),
                        attackMs: 14,
                        releaseMs: 14,
                    });
                    landmarks.push(t0, t1);
                    addEvent(t1, '摩擦结束', 'h 气息擦音结束');
                    addEvent(t1, '浊音起振', 'h 转入元音起振');
                    addPhone(t0, t1, 'h', 'fricative', {
                        label: 'h',
                        pinyinPart: 'h',
                        role: 'onset',
                        hint: '声道预置后续元音 F1–F4 气声过渡 → 平滑起振',
                    });
                    if (tSylStart === null)
                        tSylStart = t0;
                    cursor = t1;
                    prevEndedVoiced = false;
                    prevEndedPalatalized = false;
                    breathyVowelOnsetFromH = true;
                    onsetF0Boost = 1.008;
                }
                else if (spec.kind === 'nasal') {
                    const holdDur = scaleDur((spec.holdSec ?? 0.074) * durMul);
                    const t0 = cursor;
                    const t1 = t0 + holdDur;
                    const nz = ((isMale ? spec.nasZeroM : spec.nasZeroF) ?? 1310) * invVt * profileConsMul;
                    const avScale = isUnstressed ? 0.74 : 1.0;
                    const holdAv = spec.holdAv ?? 0.72;
                    const wNas = spec.wNas ?? 0.90;
                    const softAttack = !prevEndedVoiced;
                    anchorSilenceIfNeeded(t0, locusForm);
                    pushKnot(t0 + (softAttack ? 0.006 : 0.005), {
                        f0: f0SylStart * 0.975,
                        av: holdAv * avScale * (softAttack ? 0.42 : 0.90),
                        rd: baseRd + (softAttack ? 0.20 : 0.12),
                        wNas,
                        nasZeroHz: nz,
                        formants: hasPrevSylInPhrase ? blendFormants(prevFormants, locusForm, 0.32) : locusForm,
                    });
                    pushKnot(t0 + holdDur * 0.50, {
                        f0: f0SylStart * 0.985,
                        av: holdAv * avScale,
                        rd: baseRd + 0.10,
                        wNas,
                        nasZeroHz: nz,
                        formants: locusForm,
                    });
                    pushKnot(t1 - 0.004, {
                        f0: f0SylStart * 0.995,
                        av: holdAv * avScale * 0.96,
                        rd: baseRd + 0.08,
                        wNas: wNas * 0.80,
                        nasZeroHz: nz,
                        formants: blendFormants(locusForm, nextTargetForm, 0.24),
                    });
                    landmarks.push(t1);
                    addEvent(t1, '浊音起振', `${spec.ipa} 鼻音释放进入元音`);
                    addPhone(t0, t1, spec.ipa, 'sonorant_initial', {
                        label: spec.ipa,
                        pinyinPart: spec.ipa,
                        role: 'onset',
                        hint: '鼻腔低频共振杠 → 口腔打开进入元音',
                    });
                    if (tSylStart === null)
                        tSylStart = t0;
                    cursor = t1;
                    prevEndedVoiced = true;
                    prevEndedPalatalized = false;
                }
                else if (spec.kind === 'lateral_clear' || spec.kind === 'lateral_dark') {
                    const holdDur = scaleDur((spec.holdSec ?? 0.068) * durMul);
                    const t0 = cursor;
                    const t1 = t0 + holdDur;
                    const avScale = isUnstressed ? 0.75 : 1.0;
                    const holdAv = spec.holdAv ?? 0.62;
                    const wLat = spec.wLat ?? 0.84;
                    const softAttack = !prevEndedVoiced;
                    anchorSilenceIfNeeded(t0, locusForm);
                    pushKnot(t0 + 0.006, {
                        f0: f0SylStart * 0.98,
                        av: holdAv * avScale * (softAttack ? 0.44 : 0.92),
                        rd: spec.onsetRd + (softAttack ? 0.10 : 0.0),
                        wLat,
                        formants: locusForm,
                    });
                    pushKnot(t0 + holdDur * 0.52, {
                        f0: f0SylStart * 0.99,
                        av: holdAv * avScale,
                        rd: spec.onsetRd,
                        wLat,
                        formants: locusForm,
                    });
                    pushKnot(t1 - 0.004, {
                        f0: f0SylStart * 0.996,
                        av: holdAv * avScale * 1.04,
                        rd: spec.onsetRd - 0.03,
                        wLat,
                        formants: blendFormants(locusForm, nextTargetForm, 0.16),
                    });
                    // Fast landmark ONLY at t1 (tongue-tip lateral release), NOT t0 (avoids phrase-initial thump)
                    landmarks.push(t1);
                    addEvent(t1, '浊音起振', `${spec.ipa} 边音释放`);
                    addPhone(t0, t1, spec.ipa, 'sonorant_initial', {
                        label: spec.ipa,
                        pinyinPart: spec.ipa,
                        role: 'onset',
                        hint: '舌侧边音共振杠 → 舌尖利落释放',
                    });
                    if (tSylStart === null)
                        tSylStart = t0;
                    cursor = t1;
                    prevEndedVoiced = true;
                    prevEndedPalatalized = false;
                }
                else if (spec.kind === 'approximant_r' || spec.kind === 'glide') {
                    const fromPalatalRelease = cSym === 'Y' && cIdx === 0 && prevEndedPalatalized;
                    const prevCodaSyms = prevTok && prevTok.kind === 'syllable' ? prevTok.coda ?? [] : [];
                    const prevEndedWithR = cSym === 'R' &&
                        cIdx === 0 &&
                        prevEndedVoiced &&
                        prevCodaSyms.length > 0 &&
                        prevCodaSyms[prevCodaSyms.length - 1] === 'R';
                    const holdDur = scaleDur((spec.holdSec ?? 0.062) *
                        durMul *
                        (fromPalatalRelease ? 0.72 : prevEndedWithR ? 0.76 : 1.0));
                    const t0 = cursor;
                    const t1 = t0 + holdDur;
                    const avScale = isUnstressed ? 0.76 : 1.0;
                    const holdAv = spec.holdAv ?? 0.68;
                    const softAttack = !prevEndedVoiced && !fromPalatalRelease;
                    if (!fromPalatalRelease)
                        anchorSilenceIfNeeded(t0, locusForm);
                    pushKnot(t0 + 0.006, {
                        f0: f0SylStart * 0.98,
                        av: holdAv * avScale * (softAttack ? 0.38 : fromPalatalRelease ? 0.68 : 0.86),
                        ah: fromPalatalRelease ? 0.04 : spec.kind === 'approximant_r' ? 0.012 : 0.0,
                        rd: spec.onsetRd + (softAttack ? 0.12 : 0.0),
                        formants: fromPalatalRelease
                            ? blendFormants(palatalLocusForm, locusForm, 0.72)
                            : (hasPrevSylInPhrase || cIdx > 0)
                                ? blendFormants(prevFormants, locusForm, 0.30)
                                : locusForm,
                    });
                    pushKnot(t0 + holdDur * 0.52, {
                        f0: f0SylStart * 0.99,
                        av: holdAv * avScale,
                        ah: spec.kind === 'approximant_r' ? 0.010 : 0.0,
                        rd: spec.onsetRd - 0.02,
                        formants: locusForm,
                    });
                    pushKnot(t1 - 0.004, {
                        f0: f0SylStart,
                        av: holdAv * avScale * 1.06,
                        rd: baseRd + 0.02,
                        formants: blendFormants(locusForm, nextTargetForm, 0.32),
                    });
                    addEvent(t1, '浊音起振', `${spec.ipa} 滑音过渡`);
                    addPhone(t0, t1, spec.ipa, 'sonorant_initial', {
                        label: spec.ipa,
                        pinyinPart: spec.ipa,
                        role: 'onset',
                        hint: spec.kind === 'approximant_r'
                            ? 'F3 深度下探近音 → 平滑上滑进入元音'
                            : '半元音滑音起 → 平滑进入元音核',
                    });
                    if (tSylStart === null)
                        tSylStart = t0;
                    cursor = t1;
                    prevEndedVoiced = true;
                    prevEndedPalatalized = false;
                }
                prevFormants = knots.length > 0 ? [knots[knots.length - 1].f1, knots[knots.length - 1].f2, knots[knots.length - 1].f3, knots[knots.length - 1].f4] : locusForm;
                lastOnsetSpec = spec;
                lastOnsetLocus = locusForm;
            }
        }
        // -----------------------------------------------------------------------
        // B. Vowel Nucleus / Diphthong / Schwa Reduction Trajectory
        // -----------------------------------------------------------------------
        const tVowelStart = cursor;
        const tVowelEnd = tVowelStart + vowelDur;
        // Diphthongs hold a clear steady onset target (~20%) then sweep briskly into their offglide
        // (~70% before voiceless obstruents, ~76% in open/voiced syllables)
        const diphC0 = vDef.diphthong
            ? hasVoicelessCodaObstruent
                ? 0.20
                : 0.22
            : 0.24;
        const diphC1 = vDef.diphthong
            ? hasVoicelessCodaObstruent
                ? 0.70
                : 0.76
            : 0.78;
        const sampleCoreVowelFormants = (uFrac) => {
            let baseF;
            if (vDef.segs.length === 1) {
                baseF = rawFirstVForm;
            }
            else {
                if (uFrac <= diphC0) {
                    baseF = rawFirstVForm;
                }
                else if (uFrac >= diphC1) {
                    baseF = rawLastVForm;
                }
                else {
                    const gu = (uFrac - diphC0) / (diphC1 - diphC0);
                    const w = 0.5 - 0.5 * Math.cos(Math.PI * gu);
                    baseF = blendFormants(rawFirstVForm, rawLastVForm, w);
                }
            }
            if (centralizeW > 0.01) {
                baseF = blendFormants(baseF, schwaNeutralForm, centralizeW);
            }
            return baseF;
        };
        const firstCodaWillBeUnreleasedStop = sylCoda.length > 0 &&
            codaSpecs[0].kind === 'stop_unasp' &&
            (sylCoda.length > 1 ||
                (hasNextInPhrase &&
                    nextOnset.length > 0 &&
                    !(sylCoda[0] === 'T' && nextOnset[0] === 'Y') &&
                    nextOnset[0] !== 'HH'));
        let anticForm = null;
        let anticWeight = 0.26;
        let anticSpan = Math.min(vowelDur * 0.30, scaleDur(0.038));
        if (sylCoda.length > 0) {
            const firstCodaSpec = codaSpecs[0];
            if (firstCodaSpec.kind === 'approximant_r') {
                const rCodaBase = getVowelFormants('R_CODA', false);
                anticForm = [
                    rCodaBase[0],
                    0.76 * rCodaBase[1] + 0.24 * lastVForm[1],
                    rCodaBase[2],
                    rCodaBase[3],
                ];
            }
            else {
                anticForm = getSpecLocus(firstCodaSpec, lastVForm);
            }
            if (firstCodaSpec.kind === 'lateral_dark') {
                anticWeight = isRhoticToLateralSyllable ? 0.48 : 0.66;
                anticSpan = isRhoticToLateralSyllable
                    ? Math.min(vowelDur * 0.26, scaleDur(0.036))
                    : Math.min(vowelDur * 0.40, scaleDur(0.062));
            }
            else if (firstCodaSpec.kind === 'approximant_r') {
                anticWeight = isAuxAre ? 0.48 : 0.56;
                anticSpan = isAuxAre
                    ? Math.min(vowelDur * 0.34, scaleDur(0.022))
                    : Math.min(vowelDur * 0.38, scaleDur(0.052));
            }
            else if (firstCodaSpec.velarNasal) {
                anticWeight = 0.54;
                anticSpan = Math.min(vowelDur * 0.40, scaleDur(0.050));
            }
            else if (firstCodaSpec.kind === 'nasal') {
                anticWeight = vDef.diphthong ? 0.28 : 0.40;
                anticSpan = Math.min(vowelDur * 0.34, scaleDur(0.044));
            }
            else if (firstCodaWillBeUnreleasedStop) {
                // Strong place-identifying closing transition into unreleased [p̚, t̚, k̚] ("apt, act, kept, football")
                anticWeight = vDef.diphthong ? 0.34 : 0.56;
                anticSpan = Math.min(vowelDur * 0.36, scaleDur(0.046));
            }
            else {
                anticWeight = vDef.diphthong ? 0.16 : 0.32;
                anticSpan = vDef.diphthong
                    ? Math.min(vowelDur * 0.20, scaleDur(0.024))
                    : Math.min(vowelDur * 0.30, scaleDur(0.036));
            }
        }
        else if (hasNextInPhrase && nextOnset.length > 0) {
            const nextC0Key = resolveOnsetSpecKey(nextOnset[0], 0, nextOnset, nextStress, false, nextWordInitial);
            anticForm = getSpecLocus(CONSONANT_SPECS[nextC0Key], lastVForm);
            anticWeight = protectFrontBetweenGlides ? 0.10 : vDef.diphthong ? 0.16 : 0.22;
            anticSpan = protectFrontBetweenGlides
                ? Math.min(vowelDur * 0.16, scaleDur(0.016))
                : Math.min(vowelDur * 0.24, scaleDur(0.030));
        }
        const fastPlateauProtect = protectFrontBetweenGlides || isRhoticToLateralSyllable;
        const onsetTransDur = lastOnsetSpec
            ? Math.min(vowelDur * (fastPlateauProtect ? 0.24 : vDef.diphthong ? 0.32 : 0.42), scaleDur((lastOnsetSpec.transSec ?? 0.038) * (fastPlateauProtect ? 0.62 : 1.0)))
            : 0.0;
        const onsetLocusW = handoffVowelFrac > 0.01 ? clamp(1.0 - handoffVowelFrac, 0.10, 0.74) : lastOnsetSpec ? lastOnsetSpec.locusWeight ?? 0.60 : 0.0;
        const linkTransDur = linkedFromVoiced
            ? Math.min(vowelDur * 0.34, scaleDur(0.022))
            : 0.0;
        const sampleFullVowelFormantsAt = (t) => {
            const uFrac = clamp((t - tVowelStart) / Math.max(1e-4, vowelDur), 0.0, 1.0);
            let f = sampleCoreVowelFormants(uFrac);
            const dtOn = t - tVowelStart;
            if (onsetTransDur > 0.004 && dtOn < onsetTransDur && onsetLocusW > 0.01) {
                const u = clamp(dtOn / onsetTransDur, 0.0, 1.0);
                const wF1 = onsetLocusW * Math.pow(1.0 - u, 1.75);
                const wF23 = onsetLocusW * Math.pow(1.0 - u, 1.35);
                f = [
                    f[0] * (1.0 - wF1) + lastOnsetLocus[0] * wF1,
                    f[1] * (1.0 - wF23) + lastOnsetLocus[1] * wF23,
                    f[2] * (1.0 - wF23) + lastOnsetLocus[2] * wF23,
                    f[3] * (1.0 - wF23) + lastOnsetLocus[3] * wF23,
                ];
            }
            else if (linkTransDur > 0.004 && dtOn < linkTransDur) {
                const u = clamp(dtOn / linkTransDur, 0.0, 1.0);
                const wLink = 0.62 * (0.5 + 0.5 * Math.cos(Math.PI * u));
                f = blendFormants(f, prevFormants, wLink);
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
                estSonorantCodaDur += scaleDur((csp.holdSec ?? 0.075) * (hasVoicelessCodaObstruent ? 0.78 : 0.98));
            }
            else {
                break;
            }
        }
        const totalVoicedRhyme = vowelDur + estSonorantCodaDur;
        // Stress-timed glottal excitation dynamic contrast (clean & intelligible unstressed syllables)
        const avPeak = isPrimary
            ? isNonFinalStressedAre
                ? 0.86
                : syl.isNuclear
                    ? 1.02
                    : 0.98
            : sylStress === 2
                ? isAuxAre
                    ? (syl.isPhraseInitial ? 0.78 : 0.74)
                    : 0.79
                : isAuxAre
                    ? 0.66
                    : vDef.reduced
                        ? (syl.isPhraseFinal ? 0.56 : 0.52)
                        : (syl.isPhraseFinal ? 0.61 : 0.57);
        const onsetWasNasal = Boolean(lastOnsetSpec && lastOnsetSpec.kind === 'nasal');
        const firstCodaIsNasal = Boolean(codaSpecs[0] && codaSpecs[0].kind === 'nasal');
        const firstCodaIsVoicelessStop = Boolean(codaSpecs[0] &&
            (codaSpecs[0].kind === 'stop_unasp' || codaSpecs[0].kind === 'affricate_voiceless'));
        let nextOnsetIsVoiceless = false;
        if (hasNextInPhrase && nextOnset.length > 0) {
            const nKey = resolveOnsetSpecKey(nextOnset[0], 0, nextOnset, nextStress, false, nextWordInitial);
            nextOnsetIsVoiceless = !CONSONANT_SPECS[nKey].voiced;
        }
        const vowelNeedsCleanMuteEnd = (!hasAnyCoda && (!hasNextInPhrase || nextOnsetIsVoiceless)) ||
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
            const carryNas = onsetWasNasal && dtOn < 0.048 ? 0.64 * Math.pow(1.0 - dtOn / 0.048, 1.6) : 0.0;
            const preNas = firstCodaIsNasal && frac > 0.58 ? 0.46 * Math.pow((frac - 0.58) / 0.42, 1.2) : 0.0;
            const wNasK = Math.max(carryNas, preNas);
            const nasZ = firstCodaIsNasal && preNas >= carryNas
                ? (((isMale ? codaSpecs[0].nasZeroM : codaSpecs[0].nasZeroF) ?? 1310) * invVt * profileConsMul)
                : lastOnsetSpec && onsetWasNasal
                    ? (((isMale ? lastOnsetSpec.nasZeroM : lastOnsetSpec.nasZeroF) ?? 1310) *
                        invVt *
                        profileConsMul)
                    : defaultNasZero;
            const rise = onsetLen === 0 && !prevEndedVoiced
                ? 1.0 - 0.28 * Math.exp(-frac / 0.11)
                : hiatusVowelLink
                    ? 1.0 - 0.22 * Math.exp(-frac / 0.12)
                    : 1.0 - (prevEndedVoiced ? 0.14 : 0.22) * Math.exp(-frac / 0.12);
            const relax = frac > 0.42
                ? 1.0 - (hasAnyCoda ? 0.08 : 0.18) * Math.pow((frac - 0.42) / 0.58, 1.35)
                : 1.0;
            let avK = avPeak * rise * relax;
            let ahK = breathyVowelOnsetFromH && dtOn < 0.009
                ? 0.06 * Math.pow(1.0 - dtOn / 0.009, 1.5)
                : k === 0 && onsetAhCarry > 0.0
                    ? onsetAhCarry
                    : 0.0;
            if (k === 0) {
                avK = breathyVowelOnsetFromH
                    ? avPeak * 0.68
                    : hiatusVowelLink
                        ? avPeak * 0.70
                        : prevEndedVoiced
                            ? avPeak * 0.80
                            : onsetLen === 0
                                ? avPeak * 0.38
                                : avPeak * dbToGain(-10.5);
            }
            else if (k === numVKnots && vowelNeedsCleanMuteEnd) {
                const taperDt = Math.min(firstCodaIsVoicelessStop ? 0.013 : 0.020, vowelDur * 0.18);
                const tTaper = tK - taperDt;
                pushKnot(tTaper, {
                    f0: f0K,
                    av: avPeak * (firstCodaIsVoicelessStop ? 0.54 : 0.46),
                    rd: baseRd + pc.rdMod + (firstCodaIsVoicelessStop ? 0.03 : 0.07),
                    ah: 0.0,
                    wNas: wNasK,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    creak: 0.0,
                    formants: sampleFullVowelFormantsAt(tTaper),
                });
                avK = 0.0;
                ahK = 0.0;
            }
            const f0EffortRd = -0.05 * (pc.st / 3.0);
            const hBreathRd = breathyVowelOnsetFromH && dtOn < 0.010
                ? 0.06 * (1.0 - dtOn / 0.010)
                : k === 0 && !prevEndedVoiced && onsetLen > 0
                    ? 0.11
                    : 0.0;
            const rdK = baseRd + pc.rdMod + f0EffortRd + hBreathRd + (isUnstressed ? 0.03 : 0.0);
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
                bw1: isAuxAre ? bwBase[0] + 14 : bwBase[0],
                formants: sampleFullVowelFormantsAt(tK),
            });
            if (k === 0 && !prevEndedVoiced && onsetLen > 0 && !breathyVowelOnsetFromH) {
                const stepSpan = vowelDur / numVKnots;
                const dt1 = Math.min(0.0055, stepSpan * 0.36);
                const dt2 = Math.min(0.0135, stepSpan * 0.72);
                pushKnot(tVowelStart + dt1, {
                    f0: f0K * 0.996,
                    av: avPeak * dbToGain(-3.0),
                    rd: baseRd + pc.rdMod + f0EffortRd + 0.05,
                    ah: onsetAhCarry * 0.30,
                    wNas: wNasK,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    wLat: 0.0,
                    creak: pc.creak,
                    bw1: isAuxAre ? bwBase[0] + 14 : bwBase[0],
                    formants: sampleFullVowelFormantsAt(tVowelStart + dt1),
                });
                if (dt2 > dt1 + 0.002) {
                    pushKnot(tVowelStart + dt2, {
                        f0: f0K * 0.993,
                        av: avPeak * dbToGain(-0.5),
                        rd: baseRd + pc.rdMod + f0EffortRd + 0.015,
                        ah: 0.0,
                        wNas: wNasK,
                        nasZeroHz: nasZ,
                        allowNasalBias: true,
                        wLat: 0.0,
                        creak: pc.creak,
                        bw1: isAuxAre ? bwBase[0] + 14 : bwBase[0],
                        formants: sampleFullVowelFormantsAt(tVowelStart + dt2),
                    });
                }
            }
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
        prevEndedPalatalized = false;
        if (!hasAnyCoda) {
            addEvent(tVowelEnd, '元音结束', `${sylIpa} 元音结束`);
            const pcEnd = evalEnglishPitchContour(syl, 1.0, prevEndSt);
            prevEndSt = pcEnd.st;
            if (vowelNeedsCleanMuteEnd)
                landmarks.push(tVowelEnd);
        }
        // -----------------------------------------------------------------------
        // C. Syllable Coda Consonants
        // -----------------------------------------------------------------------
        const codaLen = sylCoda.length;
        const codaClusterMul = codaLen >= 3 ? 0.68 : codaLen === 2 ? 0.84 : 1.0;
        for (let cIdx = 0; cIdx < codaLen; cIdx++) {
            const cSymRaw = sylCoda[cIdx];
            const spec = codaSpecs[cIdx];
            const isLastCoda = cIdx === codaLen - 1;
            const nextCodaSpec = !isLastCoda ? codaSpecs[cIdx + 1] : null;
            const nextCodaVoiceless = Boolean(nextCodaSpec && !nextCodaSpec.voiced);
            let nextSylStartsVoicelessOrPause = !hasNextInPhrase;
            let nextSylStartsConsonant = false;
            const nextSylStartsVowel = Boolean(hasNextInPhrase && nextOnset.length === 0);
            const nextOnsetFirstSym = hasNextInPhrase && nextOnset.length > 0 ? nextOnset[0] : '';
            if (hasNextInPhrase && nextOnset.length > 0) {
                nextSylStartsConsonant = true;
                const nSpec = CONSONANT_SPECS[resolveOnsetSpecKey(nextOnset[0], 0, nextOnset, nextStress, false, nextWordInitial)];
                nextSylStartsVoicelessOrPause = !nSpec.voiced;
            }
            const needsCleanEnd = isLastCoda ? nextSylStartsVoicelessOrPause : nextCodaVoiceless;
            const codaForm = getSpecLocus(spec, prevFormants);
            const uPitch = clamp(0.75 + 0.25 * ((cIdx + 1) / codaLen), 0.0, 1.0);
            const pcCoda = evalEnglishPitchContour(syl, uPitch, prevEndSt);
            const f0Coda = f0FromSt(pcCoda.st);
            if (spec.kind === 'nasal') {
                const clipMul = hasVoicelessCodaObstruent
                    ? 0.78
                    : syl.isPhraseFinal && isLastCoda
                        ? 1.18
                        : 0.96;
                const holdDur = scaleDur((spec.holdSec ?? 0.076) * codaClusterMul * clipMul);
                const t0 = cursor;
                const t1 = t0 + holdDur;
                const nz = ((isMale ? spec.nasZeroM : spec.nasZeroF) ?? 1310) * invVt * profileConsMul;
                const wNas = spec.wNas ?? 0.90;
                addEvent(t0, '鼻音起', `${spec.ipa} 鼻韵尾起`);
                pushKnot(t0 + 0.010, {
                    f0: f0Coda,
                    av: avPeak * 0.68,
                    rd: baseRd + pcCoda.rdMod + 0.05,
                    wNas,
                    nasZeroHz: nz,
                    allowNasalBias: true,
                    creak: pcCoda.creak,
                    formants: blendFormants(prevFormants, codaForm, 0.76),
                });
                pushKnot(t1 - 0.010, {
                    f0: f0Coda * 0.985,
                    av: needsCleanEnd ? avPeak * 0.42 : avPeak * 0.56,
                    rd: baseRd + pcCoda.rdMod + 0.09,
                    wNas,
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
                if (isLastCoda)
                    addEvent(t1, '元音结束', `${sylIpa} 音节结束`);
                cursor = t1;
                prevFormants = codaForm;
                prevEndedVoiced = !needsCleanEnd;
                if (isLastCoda && nextSylStartsVowel)
                    prevEndedWithCodaLink = true;
            }
            else if (spec.kind === 'lateral_dark') {
                const clipMul = hasVoicelessCodaObstruent
                    ? 0.80
                    : syl.isPhraseFinal && isLastCoda
                        ? 1.22
                        : 1.02;
                const holdDur = scaleDur((spec.holdSec ?? 0.088) * codaClusterMul * clipMul);
                const t0 = cursor;
                const t1 = t0 + holdDur;
                const wLat = spec.wLat ?? 0.74;
                pushKnot(t0 + 0.012, {
                    f0: f0Coda,
                    av: avPeak * 0.74,
                    rd: baseRd + pcCoda.rdMod + 0.04,
                    wLat,
                    creak: pcCoda.creak,
                    formants: blendFormants(prevFormants, codaForm, 0.74),
                });
                pushKnot(t1 - 0.012, {
                    f0: f0Coda * 0.985,
                    av: needsCleanEnd ? avPeak * 0.44 : avPeak * 0.60,
                    rd: baseRd + pcCoda.rdMod + 0.08,
                    wLat,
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
                if (isLastCoda)
                    addEvent(t1, '元音结束', `${sylIpa} 暗边音结束`);
                cursor = t1;
                prevFormants = codaForm;
                prevEndedVoiced = !needsCleanEnd;
                if (isLastCoda && nextSylStartsVowel)
                    prevEndedWithCodaLink = true;
            }
            else if (spec.kind === 'approximant_r') {
                const nextStartsWithR = isLastCoda && hasNextInPhrase && nextOnsetFirstSym === 'R';
                const clipMul = hasVoicelessCodaObstruent
                    ? 0.78
                    : nextStartsWithR || (isLastCoda && nextSylStartsVowel)
                        ? 0.72
                        : syl.isPhraseFinal && isLastCoda
                            ? 1.18
                            : 0.96;
                const holdDur = isAuxAre
                    ? scaleDur(nextStartsWithR ? 0.038 : sylStress === 2 ? 0.048 : 0.042)
                    : isNonFinalStressedAre
                        ? scaleDur(0.052)
                        : scaleDur((spec.holdSec ?? 0.070) * codaClusterMul * clipMul);
                const t0 = cursor;
                const t1 = t0 + holdDur;
                const rCodaBase = getVowelFormants('R_CODA', false);
                const rCodaForm = [
                    rCodaBase[0],
                    0.80 * rCodaBase[1] + 0.20 * prevFormants[1],
                    rCodaBase[2],
                    rCodaBase[3],
                ];
                pushKnot(t0 + Math.min(0.006, holdDur * 0.15), {
                    f0: f0Coda,
                    av: avPeak * 0.82,
                    rd: baseRd + pcCoda.rdMod + 0.03,
                    creak: pcCoda.creak,
                    formants: blendFormants(prevFormants, rCodaForm, 0.72),
                });
                pushKnot(t0 + holdDur * 0.44, {
                    f0: f0Coda * 0.994,
                    av: avPeak * 0.78,
                    rd: baseRd + pcCoda.rdMod + 0.04,
                    creak: pcCoda.creak,
                    formants: rCodaForm,
                });
                pushKnot(t1 - Math.min(0.004, holdDur * 0.12), {
                    f0: f0Coda * 0.988,
                    av: needsCleanEnd ? avPeak * 0.46 : avPeak * 0.70,
                    rd: baseRd + pcCoda.rdMod + 0.06,
                    creak: pcCoda.creak,
                    formants: rCodaForm,
                });
                if (needsCleanEnd) {
                    pushKnot(t1, {
                        f0: f0Coda * 0.98,
                        av: 0.0,
                        rd: baseRd + 0.14,
                        formants: rCodaForm,
                    });
                    landmarks.push(t1);
                }
                addPhone(t0, t1, 'ɹ', 'coda_approximant', {
                    label: 'ɹ',
                    pinyinPart: 'ɹ',
                    role: 'coda',
                    hint: 'F3 深度下探 → 美式儿化韵尾收束',
                });
                if (isLastCoda)
                    addEvent(t1, '元音结束', `${sylIpa} 卷舌尾结束`);
                cursor = t1;
                prevFormants = rCodaForm;
                prevEndedVoiced = !needsCleanEnd;
                if (isLastCoda && nextSylStartsVowel)
                    prevEndedWithCodaLink = true;
            }
            else if (spec.kind === 'stop_unasp') {
                if (cIdx === 0)
                    addEvent(cursor, '元音结束', `${vowelIpa} 闭塞截断`);
                // Cross-word /t/ + /j/ ("meet you", "got you") undergoes gentle palatalized release
                const isPalatalizedBeforeY = isLastCoda && cSymRaw === 'T' && nextSylStartsConsonant && nextOnsetFirstSym === 'Y';
                const isReleasedBeforeH = isLastCoda && nextSylStartsConsonant && nextOnsetFirstSym === 'HH';
                const isPreConsonantal = !isLastCoda ||
                    (hasNextInPhrase &&
                        nextSylStartsConsonant &&
                        !isPalatalizedBeforeY &&
                        !isReleasedBeforeH);
                const isCodaLinkToVowel = isLastCoda && nextSylStartsVowel;
                const isPhraseFinalStop = isLastCoda && !hasNextInPhrase;
                if (isPreConsonantal) {
                    // True phonetic unreleased stop (失爆, e.g. apt, act, kept, football, about this):
                    // hold silent closure without burst before following consonant
                    const clDur = scaleDur(0.042 * codaClusterMul);
                    const tCl0 = cursor;
                    const tEnd = tCl0 + clDur;
                    stopClosures.push({ start: tCl0, end: tEnd });
                    pushKnot(tCl0 + 0.002, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.32,
                        formants: blendFormants(prevFormants, codaForm, 0.38),
                    });
                    pushKnot(tCl0 + clDur * 0.55, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.32,
                        formants: codaForm,
                    });
                    pushKnot(tEnd - 0.002, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.32,
                        formants: codaForm,
                    });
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
                }
                else if (isPalatalizedBeforeY) {
                    // Silky conversational cross-word /t/ + /j/ palatalized release ("meet you" -> [miːtʲju])
                    const clDur = scaleDur(0.030 * codaClusterMul);
                    const relDur = scaleDur(0.028);
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tEnd = tRel + relDur;
                    stopClosures.push({ start: tCl0, end: tRel });
                    pushKnot(tCl0 + 0.002, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.28,
                        formants: blendFormants(codaForm, palatalLocusForm, 0.58),
                    });
                    pushKnot(tRel - 0.002, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.28,
                        formants: palatalLocusForm,
                    });
                    pushKnot(tRel + relDur * 0.50, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: 0.18,
                        rd: 1.34,
                        formants: palatalLocusForm,
                    });
                    pushKnot(tEnd - 0.002, {
                        f0: f0Coda,
                        av: 0.16,
                        ah: 0.08,
                        rd: 1.24,
                        formants: palatalLocusForm,
                    });
                    consonants.push({
                        start: tRel,
                        end: tEnd + 0.005,
                        kind: 'affricate',
                        useJetModel: true,
                        manner: 'affricate_unasp',
                        bpLow: 2300 * consFreqScale,
                        bpHigh: 7200 * consFreqScale,
                        zeroHz: 1680 * consFreqScale,
                        peak1: 3220 * consFreqScale,
                        peak2: 4920 * consFreqScale,
                        bw1: 760 * consFreqScale,
                        bw2: 1150 * consFreqScale,
                        w1: 0.46,
                        w2: 0.32,
                        jetMix: 0.28,
                        jetLow: 2700 * consFreqScale,
                        jetShelfDb: 0.2,
                        earDipDb: -3.2,
                        hpStages: 2,
                        lpStages: 2,
                        softLpHz: 7500 * consFreqScale,
                        ampRel: 0.115,
                        attackMs: 1.2,
                        endFloor: 0.14,
                    });
                    landmarks.push(tCl0, tRel, tEnd);
                    addEvent(tRel, '除阻', 't 腭化连读除阻');
                    addPhone(tRel, tEnd, spec.ipa, 'coda_stop_release', {
                        label: spec.ipa,
                        pinyinPart: spec.ipa,
                        role: 'coda',
                        hint: '跨词 /t/ + /j/ 齿龈硬腭化柔和擦音除阻',
                    });
                    cursor = tEnd;
                    prevFormants = palatalLocusForm;
                    prevEndedVoiced = true;
                    prevEndedPalatalized = true;
                }
                else {
                    // Crisp audible phrase-final or vowel-linking coda stop release
                    // (/p, t, k/ in sheep, ship, light, right, pat, bat, milk, apt, act, kept, Think_about)
                    const isAlveolarFlapLink = isCodaLinkToVowel && cSymRaw === 'T' && codaLen === 1;
                    const clDur = scaleDur((isAlveolarFlapLink ? 0.020 : isCodaLinkToVowel ? 0.034 : 0.056) *
                        (isPhraseFinalStop ? Math.max(0.90, codaClusterMul) : codaClusterMul));
                    const relDur = scaleDur(isAlveolarFlapLink
                        ? 0.014
                        : isCodaLinkToVowel
                            ? 0.022
                            : cSymRaw === 'P'
                                ? 0.050
                                : 0.056);
                    const burstDur = scaleDur(spec.burstSec ?? 0.0085);
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tEnd = tRel + relDur;
                    const bp = spec.bp ?? [1050, 4800];
                    const peaks = spec.peaks ?? [1760, 3080];
                    const bw = spec.bw ?? [320, 540];
                    if (!isAlveolarFlapLink) {
                        stopClosures.push({ start: tCl0, end: tRel });
                    }
                    pushKnot(tCl0 + 0.002, {
                        f0: f0Coda,
                        av: isAlveolarFlapLink ? 0.30 : 0.0,
                        ah: 0.0,
                        rd: isAlveolarFlapLink ? baseRd + 0.06 : 1.32,
                        voicedStop: isAlveolarFlapLink ? 0.62 : 0.0,
                        formants: blendFormants(prevFormants, codaForm, 0.34),
                    });
                    pushKnot(tCl0 + clDur * 0.55, {
                        f0: f0Coda,
                        av: isAlveolarFlapLink ? 0.28 : 0.0,
                        ah: 0.0,
                        rd: isAlveolarFlapLink ? baseRd + 0.06 : 1.32,
                        voicedStop: isAlveolarFlapLink ? 0.60 : 0.0,
                        formants: codaForm,
                    });
                    pushKnot(tRel - 0.002, {
                        f0: f0Coda,
                        av: isAlveolarFlapLink ? 0.26 : 0.0,
                        ah: 0.0,
                        rd: isAlveolarFlapLink ? baseRd + 0.06 : 1.32,
                        voicedStop: isAlveolarFlapLink ? 0.58 : 0.0,
                        formants: codaForm,
                    });
                    pushKnot(tRel + relDur * 0.28, {
                        f0: f0Coda,
                        av: isAlveolarFlapLink ? 0.38 : 0.0,
                        ah: isAlveolarFlapLink ? 0.03 : isCodaLinkToVowel ? 0.20 : 0.36,
                        rd: isAlveolarFlapLink ? baseRd + 0.04 : 1.42,
                        voicedStop: 0.0,
                        formants: codaForm,
                    });
                    pushKnot(tRel + relDur * 0.68, {
                        f0: f0Coda,
                        av: isAlveolarFlapLink ? 0.48 : 0.0,
                        ah: isAlveolarFlapLink ? 0.01 : isCodaLinkToVowel ? 0.10 : 0.18,
                        rd: isAlveolarFlapLink ? baseRd + 0.03 : 1.44,
                        voicedStop: 0.0,
                        formants: codaForm,
                    });
                    pushKnot(tEnd, {
                        f0: f0Coda,
                        av: isAlveolarFlapLink ? 0.54 : 0.0,
                        ah: 0.0,
                        rd: isAlveolarFlapLink ? baseRd + 0.02 : 1.44,
                        voicedStop: 0.0,
                        formants: codaForm,
                    });
                    const bPeak1 = spec.velar
                        ? clamp(codaForm[1] * 1.05, 1050 * consFreqScale, 2400 * consFreqScale)
                        : peaks[0] * consFreqScale;
                    const bPeak2 = peaks[1] * consFreqScale;
                    const burstRelMul = isPhraseFinalStop
                        ? 1.06
                        : isAlveolarFlapLink
                            ? 0.34
                            : isCodaLinkToVowel
                                ? 0.76
                                : 0.72;
                    consonants.push({
                        start: tRel,
                        end: tRel + burstDur,
                        kind: 'burst',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: bPeak1,
                        peak2: bPeak2,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: spec.hpStages,
                        softLpHz: (spec.softLpHz ?? 5000) * consFreqScale,
                        stepMix: (spec.stepMix ?? 0.32) * 0.95,
                        ampRel: (spec.burstAmp ?? 0.34) * burstRelMul,
                        attackMs: 0.80,
                    });
                    // Dipole oral-pressure release puff calibrated to match neural TTS -17 to -20 dB rel to vowel
                    const puffAmp = isPhraseFinalStop
                        ? cSymRaw === 'T'
                            ? 0.145
                            : cSymRaw === 'K'
                                ? 0.135
                                : 0.118
                        : isAlveolarFlapLink
                            ? 0.024
                            : 0.070;
                    consonants.push({
                        start: tRel + burstDur * 0.40,
                        end: tEnd,
                        kind: 'affricate',
                        useJetModel: true,
                        manner: 'affricate_unasp',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: bPeak1,
                        peak2: bPeak2,
                        bw1: bw[0] * 1.20 * consFreqScale,
                        bw2: bw[1] * 1.20 * consFreqScale,
                        w1: 0.46,
                        w2: 0.30,
                        jetMix: 0.32,
                        jetLow: Math.max(600, bp[0] * 1.15) * consFreqScale,
                        jetShelfDb: cSymRaw === 'T' ? 1.0 : -0.8,
                        earDipDb: -2.8,
                        hpStages: spec.hpStages,
                        lpStages: 2,
                        softLpHz: (spec.softLpHz ?? 5200) * consFreqScale,
                        ampRel: puffAmp,
                        attackMs: 1.4,
                        endFloor: 0.10,
                    });
                    landmarks.push(tCl0, tRel);
                    addEvent(tRel, '除阻', `${spec.ipa} 词尾轻除阻`);
                    addPhone(tRel, tEnd, spec.ipa, 'coda_stop_release', {
                        label: spec.ipa,
                        pinyinPart: spec.ipa,
                        role: 'coda',
                        hint: '词尾无声闭塞后清晰微除阻冲直条与短促气流释放',
                    });
                    cursor = tEnd;
                    prevFormants = codaForm;
                    prevEndedVoiced = isAlveolarFlapLink;
                    if (isCodaLinkToVowel)
                        prevEndedWithCodaLink = true;
                }
            }
            else if (spec.kind === 'stop_voiced') {
                if (cIdx === 0)
                    addEvent(cursor, '元音结束', `${vowelIpa} 转入浊闭塞`);
                const isPalatalizedBeforeY = isLastCoda && cSymRaw === 'D' && nextSylStartsConsonant && nextOnsetFirstSym === 'Y';
                const isPreConsonantal = !isLastCoda || (hasNextInPhrase && nextSylStartsConsonant && !isPalatalizedBeforeY);
                const isCodaLinkToVowel = isLastCoda && nextSylStartsVowel;
                const isPhraseFinalStop = isLastCoda && !hasNextInPhrase;
                const clDur = scaleDur((isCodaLinkToVowel ? 0.028 : isPreConsonantal ? 0.032 : 0.048) * codaClusterMul);
                const relDur = scaleDur(isPalatalizedBeforeY ? 0.030 : isPreConsonantal ? 0.012 : isPhraseFinalStop ? 0.036 : 0.020);
                const burstDur = scaleDur(spec.burstSec ?? 0.0075);
                const tCl0 = cursor;
                const tRel = tCl0 + clDur;
                const tEnd = tRel + relDur;
                const bp = spec.bp ?? [920, 4250];
                const peaks = spec.peaks ?? [1680, 2920];
                const bw = spec.bw ?? [300, 520];
                const relTargetForm = isPalatalizedBeforeY ? palatalLocusForm : codaForm;
                stopClosures.push({ start: tCl0, end: tRel });
                pushKnot(tCl0 + 0.004, {
                    f0: f0Coda * 0.97,
                    av: 0.48,
                    rd: baseRd + 0.12,
                    voicedStop: 0.92,
                    formants: codaForm,
                });
                pushKnot(tRel - 0.003, {
                    f0: f0Coda * 0.95,
                    av: 0.38,
                    rd: baseRd + 0.16,
                    voicedStop: 0.88,
                    formants: relTargetForm,
                });
                pushKnot(tRel + 0.003, {
                    f0: f0Coda * 0.94,
                    av: needsCleanEnd ? 0.26 : 0.40,
                    ah: isPhraseFinalStop ? 0.15 : 0.04,
                    rd: baseRd + 0.22,
                    voicedStop: 0.0,
                    formants: relTargetForm,
                });
                if (needsCleanEnd) {
                    pushKnot(tEnd, {
                        f0: f0Coda * 0.93,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.42,
                        voicedStop: 0.0,
                        formants: relTargetForm,
                    });
                }
                const bPeak1 = spec.velar
                    ? clamp(codaForm[1] * 1.04, 1000 * consFreqScale, 2350 * consFreqScale)
                    : peaks[0] * consFreqScale;
                const bPeak2 = peaks[1] * consFreqScale;
                if (isPalatalizedBeforeY) {
                    consonants.push({
                        start: tRel,
                        end: tEnd + 0.005,
                        kind: 'affricate',
                        useJetModel: true,
                        manner: 'affricate_unasp',
                        bpLow: 2050 * consFreqScale,
                        bpHigh: 6600 * consFreqScale,
                        zeroHz: 1540 * consFreqScale,
                        peak1: 2920 * consFreqScale,
                        peak2: 4520 * consFreqScale,
                        bw1: 740 * consFreqScale,
                        bw2: 1120 * consFreqScale,
                        w1: 0.46,
                        w2: 0.32,
                        jetMix: 0.28,
                        jetLow: 2400 * consFreqScale,
                        jetShelfDb: -0.2,
                        earDipDb: -3.2,
                        hpStages: 2,
                        lpStages: 2,
                        softLpHz: 7000 * consFreqScale,
                        voiceMod: 0.84,
                        ampRel: 0.105,
                        attackMs: 1.4,
                        endFloor: 0.16,
                    });
                    prevEndedPalatalized = true;
                }
                else {
                    consonants.push({
                        start: tRel,
                        end: tRel + burstDur,
                        kind: 'burst',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: bPeak1,
                        peak2: bPeak2,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: spec.hpStages,
                        softLpHz: (spec.softLpHz ?? 4500) * consFreqScale,
                        stepMix: (spec.stepMix ?? 0.28) * 0.90,
                        ampRel: (spec.burstAmp ?? 0.22) * (isPreConsonantal ? 0.36 : isPhraseFinalStop ? 1.02 : 0.72),
                        attackMs: 0.90,
                    });
                    if (isPhraseFinalStop) {
                        consonants.push({
                            start: tRel + burstDur * 0.45,
                            end: tEnd,
                            kind: 'affricate',
                            useJetModel: true,
                            manner: 'affricate_unasp',
                            bpLow: bp[0] * consFreqScale,
                            bpHigh: bp[1] * consFreqScale,
                            peak1: bPeak1,
                            peak2: bPeak2,
                            bw1: bw[0] * 1.25 * consFreqScale,
                            bw2: bw[1] * 1.25 * consFreqScale,
                            w1: 0.46,
                            w2: 0.30,
                            jetMix: 0.32,
                            jetLow: Math.max(550, bp[0] * 1.15) * consFreqScale,
                            jetShelfDb: -1.0,
                            earDipDb: -2.8,
                            hpStages: spec.hpStages,
                            lpStages: 2,
                            softLpHz: (spec.softLpHz ?? 4500) * consFreqScale,
                            ampRel: 0.068,
                            attackMs: 1.6,
                            endFloor: 0.10,
                        });
                    }
                }
                landmarks.push(tCl0, tRel, tEnd);
                addEvent(tRel, '除阻', `${spec.ipa} 词尾浊除阻`);
                addPhone(tCl0, tEnd, spec.ipa, 'coda_voiced_stop', {
                    label: spec.ipa,
                    pinyinPart: spec.ipa,
                    role: 'coda',
                    hint: '词尾浊塞音低频声杠 → 柔和释放',
                });
                cursor = tEnd;
                prevFormants = relTargetForm;
                prevEndedVoiced = !needsCleanEnd;
                if (isCodaLinkToVowel)
                    prevEndedWithCodaLink = true;
            }
            else if (spec.kind === 'fricative' ||
                spec.kind === 'affricate_voiceless' ||
                spec.kind === 'affricate_voiced') {
                if (cIdx === 0)
                    addEvent(cursor, '元音结束', `${vowelIpa} 进入韵尾擦音`);
                const isAff = spec.kind.startsWith('affricate');
                const isVoiced = spec.voiced;
                const isPhraseFinalObstr = isLastCoda && !hasNextInPhrase;
                const nextSameSibilant = isLastCoda &&
                    hasNextInPhrase &&
                    nextOnset.length > 0 &&
                    nextOnset[0] === cSymRaw;
                const clDur = isAff ? scaleDur((isPhraseFinalObstr ? 0.048 : 0.040) * codaClusterMul) : 0.0;
                const fricSpec = spec.fricSec ?? 0.080;
                // Phrase-final affricates ("church, judge, choice") need full sustained sibilant release (~85–105 ms)!
                const fricBase = isAff
                    ? fricSpec * (isPhraseFinalObstr ? 1.52 : 1.15)
                    : fricSpec *
                        (nextSameSibilant ? 0.58 : isVoiced ? 0.94 : hasNextInPhrase ? 0.84 : 1.14);
                const fricDur = scaleDur(fricBase * codaClusterMul);
                const t0 = cursor;
                const tRel = t0 + clDur;
                const t1 = tRel + fricDur;
                const bp = spec.bp ?? [2000, 7000];
                const peaks = spec.peaks ?? [2900, 4500];
                const bw = spec.bw ?? [900, 1400];
                if (isAff) {
                    stopClosures.push({ start: t0, end: tRel });
                    pushKnot(t0 + 0.003, {
                        f0: f0Coda * 0.97,
                        av: isVoiced ? 0.42 : 0.0,
                        rd: baseRd + 0.12,
                        voicedStop: isVoiced ? 0.90 : 0.0,
                        formants: codaForm,
                    });
                    pushKnot(tRel - 0.002, {
                        f0: f0Coda * 0.96,
                        av: isVoiced ? 0.36 : 0.0,
                        rd: baseRd + 0.14,
                        voicedStop: isVoiced ? 0.86 : 0.0,
                        formants: codaForm,
                    });
                    addEvent(tRel, '除阻', `${spec.ipa} 词尾破擦除阻`);
                }
                if (isVoiced) {
                    pushKnot(tRel + 0.004, {
                        f0: f0Coda * 0.96,
                        av: 0.42,
                        rd: baseRd + 0.14,
                        voicedStop: 0.38,
                        bw1: bwBase[0] + 60,
                        bw2: bwBase[1] + 70,
                        formants: codaForm,
                    });
                    pushKnot(t1 - 0.008, {
                        f0: f0Coda * 0.94,
                        av: needsCleanEnd ? 0.20 : 0.36,
                        rd: baseRd + 0.22,
                        voicedStop: 0.30,
                        formants: codaForm,
                    });
                    if (needsCleanEnd) {
                        pushKnot(t1, {
                            f0: f0Coda * 0.93,
                            av: 0.0,
                            rd: 1.42,
                            voicedStop: 0.0,
                            formants: codaForm,
                        });
                    }
                }
                else {
                    pushKnot(tRel + 0.003, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: isAff ? 0.16 : 0.0,
                        rd: 1.34,
                        formants: codaForm,
                    });
                    pushKnot(t1, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.38, formants: codaForm });
                }
                consonants.push({
                    start: tRel,
                    end: t1,
                    kind: isAff ? 'affricate' : 'fricative',
                    useJetModel: isAff || Boolean(spec.sibilant),
                    manner: isAff
                        ? isVoiced
                            ? 'affricate_unasp'
                            : 'affricate_asp'
                        : spec.sibilant
                            ? 'fricative_sib'
                            : undefined,
                    holdFrac: isAff ? 0.56 : undefined,
                    bpLow: bp[0] * consFreqScale,
                    bpHigh: bp[1] * consFreqScale,
                    zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
                    peak1: peaks[0] * consFreqScale,
                    peak2: peaks[1] * consFreqScale,
                    bw1: bw[0] * consFreqScale,
                    bw2: bw[1] * consFreqScale,
                    w1: spec.w1,
                    w2: spec.w2,
                    jetMix: spec.jetMix,
                    jetLow: (spec.jetLow ?? 2400) * consFreqScale,
                    jetShelfDb: spec.jetShelfDb,
                    earDipDb: spec.earDipDb,
                    hpStages: spec.hpStages,
                    lpStages: spec.lpStages,
                    softLpHz: (spec.softLpHz ?? 7200) * consFreqScale,
                    voiceMod: isVoiced ? (isPhraseFinalObstr ? 0.62 : spec.voiceMod ?? 0.84) : 0.0,
                    ampRel: (spec.fricAmp ?? 0.10) * (isAff ? 0.94 : 0.88),
                    attackMs: isAff ? 1.4 : 16,
                    releaseMs: nextSameSibilant ? 12 : 24,
                    endFloor: isAff ? 0.16 : undefined,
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
                if (isLastCoda && nextSylStartsVowel)
                    prevEndedWithCodaLink = true;
            }
            prevEndSt = pcCoda.st;
        }
        const sylToneNum = sylStress === 1 ? 1 : sylStress === 2 ? 2 : 5;
        syllablesGT.push({
            xmin: tSylStart ?? tVowelStart,
            xmax: cursor,
            text: syl.syllableText || sylIpa,
            pinyin: sylIpa,
            phonetic: sylIpa,
            arpabet: syl.arpabet,
            stress: sylStress,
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
    if (phonesGT.length > 0)
        phonesGT[phonesGT.length - 1].xmax = totalDuration;
    if (fullSyllables.length > 0)
        fullSyllables[fullSyllables.length - 1].xmax = totalDuration;
    eventsGT.sort((a, b) => a.t - b.t);
    let boundaryCount = 0;
    let lastBnd = -1;
    for (let i = 0; i < phonesGT.length - 1; i++) {
        const t = phonesGT[i].xmax;
        if (t <= 0.002 || t >= totalDuration - 0.002)
            continue;
        if (lastBnd >= 0 && t - lastBnd <= 0.001)
            continue;
        boundaryCount++;
        lastBnd = t;
    }
    const targetGuide = {
        segments: targetGuideSegments,
        segmentCount: targetGuideSegments.length,
        boundaryCount,
        summary: `本题目标：切出 ${targetGuideSegments.length} 个音段（共 ${boundaryCount} 条边界），静音与闭塞留空`,
        ruleSummary: '静音与清塞音闭塞留空，按音段顺序切出辅音释放/摩擦、元音核及韵尾边界（注意 /s/ 后清塞音去送气短 VOT 与词尾清浊前元音时长差异）',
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
