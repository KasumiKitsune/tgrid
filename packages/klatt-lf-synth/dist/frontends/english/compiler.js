/**
 * klatt-lf-synth — English Utterance Acoustic Trajectory & Ground-Truth Compiler
 *
 * Compiles parsed English syllables & pauses into physical Klatt + Fant LF
 * vocal-tract synthesis plans and strictly monotonic, gapless millisecond-level
 * ground-truth annotations.
 */
import { CONSONANT_SPECS, ENGLISH_VOWEL_FORMANTS, VOWEL_DEFS, clamp, } from './acousticTables.js';
import { isAspiratedOnsetStop, parseEnglishSequence } from './parser.js';
import { annotateEnglishProsody, evalEnglishPitchContour } from './prosody.js';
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
    const voice = overrides.voice === 'male' ? 'male' : 'female';
    const f0Scale = clamp(overrides.f0Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f0Span = clamp(overrides.f0Span ?? 1.0, 0.5, 1.6, 1.0);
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
    const consFreqScale = (voice === 'male' ? 0.90 : 1.0) * invVt;
    const f0RefBase = voice === 'male' ? 122.0 : 212.0;
    const f0Ref = f0RefBase * f0Scale;
    const baseRd = voice === 'male' ? 0.88 : 0.95;
    const bwBase = voice === 'male' ? [66, 92, 134, 198] : [72, 100, 148, 220];
    const vowelTable = ENGLISH_VOWEL_FORMANTS[voice];
    const defaultNasZero = (voice === 'male' ? 1310.0 : 1520.0) * invVt;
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
        if (!raw)
            return refVowelForm;
        const scaled = [
            raw[0] * invVt,
            raw[1] * invVt,
            raw[2] * invVt,
            raw[3] * invVt,
        ];
        if (spec.velar) {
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
                scaled[2],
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
    const tailSil = 0.115;
    let cursor = leadSil;
    let prevEndSt = null;
    let prevEndedVoiced = false;
    let prevEndedWithCodaLink = false;
    const schwaNeutralForm = getVowelFormants('AX', false);
    let prevFormants = schwaNeutralForm;
    const firstNucleus = firstSyl.nucleus ?? 'AX';
    const firstVDef = Object.hasOwn(VOWEL_DEFS, firstNucleus) ? VOWEL_DEFS[firstNucleus] : VOWEL_DEFS.AX;
    pushKnot(0.0, {
        f0: f0Ref,
        av: 0.0,
        rd: 1.40,
        formants: getVowelFormants(firstVDef.segs[0].k),
    });
    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
        const tok = tokens[tIdx];
        if (tok.kind === 'pause') {
            const pauseDur = scaleDur(tok.durationSec ?? 0.150);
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
        const vDef = Object.hasOwn(VOWEL_DEFS, sylNucleus) ? VOWEL_DEFS[sylNucleus] : VOWEL_DEFS.AX;
        const firstVForm = getVowelFormants(vDef.segs[0].k);
        const lastVForm = getVowelFormants(vDef.segs[vDef.segs.length - 1].k);
        const pitchOnset = evalEnglishPitchContour(syl, 0.0, prevEndSt);
        const f0SylStart = f0FromSt(pitchOnset.st);
        const codaSpecs = sylCoda.map((cSym) => CONSONANT_SPECS[resolveCodaSpecKey(cSym)]);
        const hasVoicelessCodaObstruent = codaSpecs.some((sp) => Boolean(sp.obstruent) && !sp.voiced);
        const hasVoicedCodaObstruent = !hasVoicelessCodaObstruent && codaSpecs.some((sp) => Boolean(sp.obstruent) && sp.voiced);
        const hasAnyCoda = sylCoda.length > 0;
        let vowelSec = vDef.baseSec;
        if (isPrimary) {
            vowelSec *= 1.08;
        }
        else if (sylStress === 2) {
            vowelSec *= 0.90;
        }
        else {
            vowelSec = vDef.reduced ? vDef.baseSec : Math.min(0.092, vDef.baseSec * 0.56);
            if (syl.isPhraseFinal && !hasAnyCoda)
                vowelSec *= 1.18;
        }
        if (hasVoicelessCodaObstruent) {
            vowelSec *= 0.78;
        }
        else if (hasVoicedCodaObstruent) {
            vowelSec *= 1.11; // +42.3% pre-voiced lengthening
        }
        else if (!hasAnyCoda && syl.isPhraseFinal && !isUnstressed) {
            vowelSec *= 1.14;
        }
        else if (isConnected && !syl.isPhraseFinal && isPrimary) {
            vowelSec *= 0.91;
        }
        const vowelDur = scaleDur(Math.max(0.050, vowelSec));
        const onsetLen = sylOnset.length;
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
                // Seamless English C+V resyllabification ("Think_about", "light_and"): zero glottal break
                landmarks.push(cursor);
            }
            else if (prevEndedVoiced) {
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
            }
            else {
                anchorSilenceIfNeeded(cursor, firstVForm);
                landmarks.push(cursor);
            }
            tSylStart = cursor;
            prevEndedWithCodaLink = false;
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
                    const fricDur = scaleDur((spec.fricSec ?? 0.019) * (isUnstressed ? 0.65 : 1.0));
                    const aspBase = (spec.aspSec ?? 0.045) * (isUnstressed ? 0.38 : 1.0) * (onsetLen > 1 ? 0.76 : 1.0);
                    const aspDur = Math.max(0.012, scaleDur(aspBase) + (isUnstressed ? votBiasSec * 0.45 : votBiasSec));
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tVoi = tRel + burstDur + fricDur + aspDur;
                    const bp = spec.bp ?? [1000, 4000];
                    const peaks = spec.peaks ?? [1800, 3000];
                    const bw = spec.bw ?? [350, 600];
                    const ahLevel = spec.ahLevel ?? 0.55;
                    stopClosures.push({ start: tCl0, end: tRel });
                    pushKnot(tCl0 + 0.002, {
                        f0: f0SylStart,
                        av: 0.0,
                        ah: 0.0,
                        rd: spec.onsetRd,
                        formants: locusForm,
                    });
                    pushKnot(tRel - 0.002, {
                        f0: f0SylStart * 1.032,
                        av: 0.0,
                        ah: 0.0,
                        rd: spec.onsetRd,
                        formants: locusForm,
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
                        ampRel: (spec.burstAmp ?? 0.32) * consAmpMul,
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
                            ampRel: (spec.fricAmp ?? 0.07) * consAmpMul,
                            attackMs: 1.9,
                            crestFrac: 0.24,
                            endFloor: 0.12,
                        });
                    }
                    // Lips/tongue open rapidly into upcoming vowel posture during [pʰ, tʰ, kʰ] aspiration
                    pushKnot(tRel + burstDur * 0.7, {
                        f0: f0SylStart * 1.032,
                        av: 0.0,
                        ah: ahLevel * consAmpMul,
                        rd: 1.48,
                        formants: blendFormants(locusForm, nextTargetForm, 0.25),
                    });
                    pushKnot(tRel + (tVoi - tRel) * 0.50, {
                        f0: f0SylStart * 1.026,
                        av: 0.0,
                        ah: ahLevel * 0.88 * consAmpMul,
                        rd: 1.42,
                        formants: blendFormants(locusForm, nextTargetForm, 0.55),
                    });
                    pushKnot(tVoi - 0.003, {
                        f0: f0SylStart * 1.022,
                        av: 0.0,
                        ah: ahLevel * 0.48 * consAmpMul,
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
                    if (tSylStart === null)
                        tSylStart = tRel;
                    cursor = tVoi;
                    prevEndedVoiced = false;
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
                        : scaleDur((spec.closureSec ?? 0.042) * durMul);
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
                        ampRel: (spec.burstAmp ?? 0.29) * consAmpMul * (isIntervocalicTap ? 0.55 : 1.0),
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
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: peaks[0] * consFreqScale,
                        peak2: peaks[1] * consFreqScale,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: 1,
                        softLpHz: (spec.softLpHz ?? 5000) * consFreqScale,
                        stepMix: 0.18,
                        ampRel: (spec.burstAmp ?? 0.072) * consAmpMul,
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
                    onsetF0Boost = 1.0;
                }
                else if (spec.kind === 'stop_voiced') {
                    const clDur = scaleDur((spec.closureSec ?? 0.050) * (syl.isPhraseInitial ? 1.08 : durMul));
                    const burstDur = scaleDur(spec.burstSec ?? 0.007);
                    const votDur = clamp(scaleDur(spec.votSec ?? 0.011), 0.009, 0.015);
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tVoi = tRel + votDur;
                    const vBarAv = prevEndedVoiced ? 0.50 : 0.42;
                    const bp = spec.bp ?? [900, 3950];
                    const peaks = spec.peaks ?? [1620, 2820];
                    const bw = spec.bw ?? [300, 520];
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
                        ampRel: (spec.burstAmp ?? 0.18) * consAmpMul,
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
                    onsetF0Boost = 0.972;
                }
                else if (spec.kind === 'affricate_voiceless' || spec.kind === 'affricate_voiced') {
                    const isVoiced = spec.voiced;
                    const clDur = scaleDur((spec.closureSec ?? 0.044) * durMul);
                    const fricDur = scaleDur((spec.fricSec ?? 0.048) * durMul);
                    const aspDur = isVoiced
                        ? 0.0
                        : Math.max(0.010, scaleDur((spec.aspSec ?? 0.024) * durMul) + votBiasSec * 0.6);
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tEnd = tRel + fricDur + aspDur;
                    const bp = spec.bp ?? [2100, 6700];
                    const peaks = spec.peaks ?? [2900, 4500];
                    const bw = spec.bw ?? [720, 1100];
                    const ahLevel = spec.ahLevel ?? 0.40;
                    if (isVoiced)
                        anchorSilenceIfNeeded(tCl0, locusForm);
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
                    }
                    else {
                        pushKnot(tCl0 + 0.002, {
                            f0: f0SylStart,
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
                            formants: locusForm,
                        });
                        pushKnot(tRel + fricDur * 0.65, {
                            f0: f0SylStart * 1.02,
                            av: 0.0,
                            ah: ahLevel * 0.55 * consAmpMul,
                            rd: 1.44,
                            formants: locusForm,
                        });
                        pushKnot(tEnd - 0.003, {
                            f0: f0SylStart * 1.02,
                            av: 0.0,
                            ah: ahLevel * 0.48 * consAmpMul,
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
                        softLpHz: (spec.softLpHz ?? 7000) * consFreqScale,
                        voiceMod: isVoiced ? spec.voiceMod ?? 0.84 : 0.0,
                        ampRel: (spec.fricAmp ?? 0.10) * consAmpMul,
                        attackMs: 1.5,
                        endFloor: 0.16,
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
                    onsetF0Boost = isVoiced ? 0.985 : 1.024;
                }
                else if (spec.kind === 'fricative') {
                    const isVoiced = spec.voiced;
                    const prevCoda = prevTok && prevTok.kind === 'syllable' ? prevTok.coda ?? [] : [];
                    const prevSameFric = cIdx === 0 && prevCoda.length > 0 && prevCoda[prevCoda.length - 1] === cSym;
                    const fricDur = scaleDur((spec.fricSec ?? 0.088) * durMul * (prevSameFric ? 0.68 : 1.0));
                    const t0 = cursor;
                    const t1 = t0 + fricDur;
                    const bp = spec.bp ?? [1500, 8000];
                    const peaks = spec.peaks ?? [3000, 6000];
                    const bw = spec.bw ?? [1100, 1600];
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
                    }
                    else {
                        pushKnot(t0 + 0.004, {
                            f0: f0SylStart,
                            av: 0.0,
                            ah: 0.0,
                            rd: spec.onsetRd,
                            formants: locusForm,
                        });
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
                    const nextIsStop = cIdx + 1 < onsetLen && ['P', 'T', 'K'].includes(sylOnset[cIdx + 1]);
                    const tailOverlap = nextIsStop ? 0.002 : 0.008;
                    consonants.push({
                        start: t0,
                        end: t1 + tailOverlap,
                        kind: 'fricative',
                        useJetModel: true,
                        manner: 'fricative_sib',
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
                        ampRel: (spec.fricAmp ?? 0.08) * consAmpMul,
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
                    onsetF0Boost = isVoiced ? 0.985 : 1.020;
                }
                else if (spec.kind === 'glottal_fric') {
                    const fricDur = scaleDur((spec.fricSec ?? 0.070) * durMul);
                    const t0 = cursor;
                    const t1 = t0 + fricDur;
                    const ahLevel = spec.ahLevel ?? 0.58;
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
                        ah: ahLevel * 0.85 * consAmpMul,
                        rd: intervocalic ? 1.72 : 1.50,
                        formants: hForm,
                    });
                    pushKnot(t0 + fricDur * 0.55, {
                        f0: f0SylStart,
                        av: intervocalic ? 0.16 : 0.0,
                        ah: ahLevel * consAmpMul,
                        rd: intervocalic ? 1.68 : 1.46,
                        formants: hForm,
                    });
                    pushKnot(t1 - 0.004, {
                        f0: f0SylStart * 1.008,
                        av: intervocalic ? 0.28 : 0.04,
                        ah: ahLevel * 0.62 * consAmpMul,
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
                        ampRel: (spec.fricAmp ?? 0.074) * consAmpMul,
                        attackMs: 22,
                        releaseMs: 20,
                    });
                    landmarks.push(t0, t1);
                    addEvent(t1, '摩擦结束', 'h 气息擦音结束');
                    addEvent(t1, '浊音起振', 'h 转入元音起振');
                    addPhone(t0, t1, 'h', 'fricative', {
                        label: 'h',
                        pinyinPart: 'h',
                        role: 'onset',
                        hint: '声门气息共振擦音 → 元音起振',
                    });
                    if (tSylStart === null)
                        tSylStart = t0;
                    cursor = t1;
                    prevEndedVoiced = false;
                    onsetF0Boost = 1.010;
                }
                else if (spec.kind === 'nasal') {
                    const holdDur = scaleDur((spec.holdSec ?? 0.074) * durMul);
                    const t0 = cursor;
                    const t1 = t0 + holdDur;
                    const nz = ((voice === 'male' ? spec.nasZeroM : spec.nasZeroF) ?? 1310) * invVt;
                    const avScale = isUnstressed ? 0.72 : 1.0;
                    const holdAv = spec.holdAv ?? 0.70;
                    const wNas = spec.wNas ?? 0.90;
                    anchorSilenceIfNeeded(t0, locusForm);
                    pushKnot(t0 + 0.005, {
                        f0: f0SylStart * 0.975,
                        av: holdAv * avScale * 0.88,
                        rd: baseRd + 0.14,
                        wNas,
                        nasZeroHz: nz,
                        formants: locusForm,
                    });
                    pushKnot(t0 + holdDur * 0.55, {
                        f0: f0SylStart * 0.985,
                        av: holdAv * avScale,
                        rd: baseRd + 0.10,
                        wNas,
                        nasZeroHz: nz,
                        formants: locusForm,
                    });
                    pushKnot(t1 - 0.004, {
                        f0: f0SylStart * 0.995,
                        av: holdAv * avScale * 0.98,
                        rd: baseRd + 0.08,
                        wNas: wNas * 0.82,
                        nasZeroHz: nz,
                        formants: blendFormants(locusForm, nextTargetForm, 0.22),
                    });
                    if (!prevEndedVoiced)
                        landmarks.push(t0);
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
                }
                else if (spec.kind === 'lateral_clear' || spec.kind === 'lateral_dark') {
                    const holdDur = scaleDur((spec.holdSec ?? 0.068) * durMul);
                    const t0 = cursor;
                    const t1 = t0 + holdDur;
                    const avScale = isUnstressed ? 0.72 : 1.0;
                    const holdAv = spec.holdAv ?? 0.56;
                    const wLat = spec.wLat ?? 0.80;
                    anchorSilenceIfNeeded(t0, locusForm);
                    pushKnot(t0 + 0.005, {
                        f0: f0SylStart * 0.98,
                        av: holdAv * avScale,
                        rd: spec.onsetRd,
                        wLat,
                        formants: locusForm,
                    });
                    pushKnot(t1 - 0.004, {
                        f0: f0SylStart * 0.995,
                        av: holdAv * avScale * 1.04,
                        rd: spec.onsetRd - 0.03,
                        wLat,
                        formants: locusForm,
                    });
                    if (!prevEndedVoiced)
                        landmarks.push(t0);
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
                }
                else if (spec.kind === 'approximant_r' || spec.kind === 'glide') {
                    const holdDur = scaleDur((spec.holdSec ?? 0.060) * durMul);
                    const t0 = cursor;
                    const t1 = t0 + holdDur;
                    const avScale = isUnstressed ? 0.74 : 1.0;
                    const holdAv = spec.holdAv ?? 0.68;
                    anchorSilenceIfNeeded(t0, locusForm);
                    pushKnot(t0 + 0.005, {
                        f0: f0SylStart * 0.98,
                        av: holdAv * avScale * (prevEndedVoiced ? 0.85 : 0.88),
                        ah: spec.kind === 'approximant_r' ? 0.015 : 0.0,
                        rd: spec.onsetRd,
                        formants: locusForm,
                    });
                    pushKnot(t0 + holdDur * 0.55, {
                        f0: f0SylStart * 0.99,
                        av: holdAv * avScale,
                        ah: spec.kind === 'approximant_r' ? 0.012 : 0.0,
                        rd: spec.onsetRd - 0.03,
                        formants: locusForm,
                    });
                    pushKnot(t1 - 0.004, {
                        f0: f0SylStart,
                        av: holdAv * avScale * 1.08,
                        rd: baseRd + 0.02,
                        formants: blendFormants(locusForm, nextTargetForm, 0.28),
                    });
                    if (!prevEndedVoiced)
                        landmarks.push(t0);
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
            }
            else {
                const c0 = 0.24;
                const c1 = 0.80;
                if (uFrac <= c0) {
                    baseF = getVowelFormants(vDef.segs[0].k);
                }
                else if (uFrac >= c1) {
                    baseF = getVowelFormants(vDef.segs[1].k);
                }
                else {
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
        if (sylCoda.length > 0) {
            const firstCodaSpec = codaSpecs[0];
            anticForm = getSpecLocus(firstCodaSpec, lastVForm);
            if (firstCodaSpec.kind === 'lateral_dark') {
                anticWeight = 0.64;
                anticSpan = Math.min(vowelDur * 0.46, scaleDur(0.062));
            }
            else if (firstCodaSpec.kind === 'approximant_r') {
                anticWeight = 0.64;
                anticSpan = Math.min(vowelDur * 0.48, scaleDur(0.060));
            }
            else if (firstCodaSpec.velarNasal) {
                anticWeight = 0.56;
                anticSpan = Math.min(vowelDur * 0.44, scaleDur(0.052));
            }
            else if (firstCodaSpec.kind === 'nasal') {
                anticWeight = 0.42;
                anticSpan = Math.min(vowelDur * 0.38, scaleDur(0.048));
            }
            else {
                anticWeight = 0.36;
                anticSpan = Math.min(vowelDur * 0.34, scaleDur(0.042));
            }
        }
        else if (hasNextInPhrase && nextOnset.length > 0) {
            const nextC0Key = resolveOnsetSpecKey(nextOnset[0], 0, nextOnset, nextStress, false, nextWordInitial);
            anticForm = getSpecLocus(CONSONANT_SPECS[nextC0Key], lastVForm);
            anticWeight = 0.24;
            anticSpan = Math.min(vowelDur * 0.26, scaleDur(0.032));
        }
        const onsetTransDur = lastOnsetSpec
            ? Math.min(vowelDur * 0.46, scaleDur(lastOnsetSpec.transSec ?? 0.042))
            : 0.0;
        const onsetLocusW = lastOnsetSpec ? lastOnsetSpec.locusWeight ?? 0.60 : 0.0;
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
                estSonorantCodaDur += scaleDur((csp.holdSec ?? 0.075) * (hasVoicelessCodaObstruent ? 0.78 : 0.98));
            }
            else {
                break;
            }
        }
        const totalVoicedRhyme = vowelDur + estSonorantCodaDur;
        const avPeak = isPrimary ? (syl.isPhraseFinal ? 0.92 : 0.96) : sylStress === 2 ? 0.80 : 0.46;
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
            const carryNas = onsetWasNasal && dtOn < 0.052 ? 0.68 * Math.pow(1.0 - dtOn / 0.052, 1.6) : 0.0;
            const preNas = firstCodaIsNasal && frac > 0.56 ? 0.48 * Math.pow((frac - 0.56) / 0.44, 1.2) : 0.0;
            const wNasK = Math.max(carryNas, preNas);
            const nasZ = firstCodaIsNasal && preNas >= carryNas
                ? (((voice === 'male' ? codaSpecs[0].nasZeroM : codaSpecs[0].nasZeroF) ?? 1310) * invVt)
                : lastOnsetSpec && onsetWasNasal
                    ? (((voice === 'male' ? lastOnsetSpec.nasZeroM : lastOnsetSpec.nasZeroF) ?? 1310) *
                        invVt)
                    : defaultNasZero;
            const rise = 1.0 - (prevEndedVoiced ? 0.20 : 0.32) * Math.exp(-frac / 0.14);
            const relax = frac > 0.38
                ? 1.0 - (hasAnyCoda ? 0.12 : 0.24) * Math.pow((frac - 0.38) / 0.62, 1.35)
                : 1.0;
            let avK = avPeak * rise * relax;
            let ahK = 0.0;
            if (k === 0) {
                avK = prevEndedVoiced ? Math.max(avPeak * 0.70, 0.40) : avPeak * 0.56;
            }
            else if (k === numVKnots && vowelNeedsCleanMuteEnd) {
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
            const spec = codaSpecs[cIdx];
            const isLastCoda = cIdx === codaLen - 1;
            const nextCodaSpec = !isLastCoda ? codaSpecs[cIdx + 1] : null;
            const nextCodaVoiceless = Boolean(nextCodaSpec && !nextCodaSpec.voiced);
            let nextSylStartsVoicelessOrPause = !hasNextInPhrase;
            let nextSylStartsConsonant = false;
            const nextSylStartsVowel = Boolean(hasNextInPhrase && nextOnset.length === 0);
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
                        ? 1.12
                        : 0.96;
                const holdDur = scaleDur((spec.holdSec ?? 0.076) * codaClusterMul * clipMul);
                const t0 = cursor;
                const t1 = t0 + holdDur;
                const nz = ((voice === 'male' ? spec.nasZeroM : spec.nasZeroF) ?? 1310) * invVt;
                const wNas = spec.wNas ?? 0.90;
                addEvent(t0, '鼻音起', `${spec.ipa} 鼻韵尾起`);
                pushKnot(t0 + 0.010, {
                    f0: f0Coda,
                    av: avPeak * 0.62,
                    rd: baseRd + pcCoda.rdMod + 0.10,
                    wNas,
                    nasZeroHz: nz,
                    allowNasalBias: true,
                    creak: pcCoda.creak,
                    formants: blendFormants(prevFormants, codaForm, 0.76),
                });
                pushKnot(t1 - 0.010, {
                    f0: f0Coda * 0.985,
                    av: needsCleanEnd ? avPeak * 0.34 : avPeak * 0.48,
                    rd: baseRd + pcCoda.rdMod + 0.18,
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
                    ? 0.78
                    : syl.isPhraseFinal && isLastCoda
                        ? 1.16
                        : 1.0;
                const holdDur = scaleDur((spec.holdSec ?? 0.088) * codaClusterMul * clipMul);
                const t0 = cursor;
                const t1 = t0 + holdDur;
                const wLat = spec.wLat ?? 0.75;
                pushKnot(t0 + 0.010, {
                    f0: f0Coda,
                    av: avPeak * 0.68,
                    rd: baseRd + pcCoda.rdMod + 0.06,
                    wLat,
                    creak: pcCoda.creak,
                    formants: blendFormants(prevFormants, codaForm, 0.80),
                });
                pushKnot(t1 - 0.012, {
                    f0: f0Coda * 0.985,
                    av: needsCleanEnd ? avPeak * 0.36 : avPeak * 0.50,
                    rd: baseRd + pcCoda.rdMod + 0.16,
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
                const clipMul = hasVoicelessCodaObstruent
                    ? 0.76
                    : syl.isPhraseFinal && isLastCoda
                        ? 1.12
                        : 0.96;
                const holdDur = scaleDur((spec.holdSec ?? 0.068) * codaClusterMul * clipMul);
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
                if (isLastCoda)
                    addEvent(t1, '元音结束', `${sylIpa} 卷舌尾结束`);
                cursor = t1;
                prevFormants = codaForm;
                prevEndedVoiced = !needsCleanEnd;
                if (isLastCoda && nextSylStartsVowel)
                    prevEndedWithCodaLink = true;
            }
            else if (spec.kind === 'stop_unasp') {
                if (cIdx === 0)
                    addEvent(cursor, '元音结束', `${vowelIpa} 闭塞截断`);
                const isPreConsonantal = !isLastCoda || (hasNextInPhrase && nextSylStartsConsonant);
                const isCodaLinkToVowel = isLastCoda && nextSylStartsVowel;
                const clDur = scaleDur((isCodaLinkToVowel ? 0.028 : isPreConsonantal ? 0.042 : 0.050) * codaClusterMul);
                if (isPreConsonantal) {
                    // True phonetic unreleased stop (失爆): hold closure without burst before following consonant
                    const tCl0 = cursor;
                    const tEnd = tCl0 + clDur;
                    stopClosures.push({ start: tCl0, end: tEnd });
                    pushKnot(tCl0 + 0.002, {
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
                else {
                    const relDur = scaleDur(isCodaLinkToVowel ? 0.015 : 0.028);
                    const tCl0 = cursor;
                    const tRel = tCl0 + clDur;
                    const tEnd = tRel + relDur;
                    const bp = spec.bp ?? [1020, 4400];
                    const peaks = spec.peaks ?? [1720, 2980];
                    const bw = spec.bw ?? [300, 520];
                    stopClosures.push({ start: tCl0, end: tRel });
                    pushKnot(tCl0 + 0.002, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.32,
                        formants: codaForm,
                    });
                    pushKnot(tRel - 0.002, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.32,
                        formants: codaForm,
                    });
                    pushKnot(tRel + relDur * 0.35, {
                        f0: f0Coda,
                        av: 0.0,
                        ah: isCodaLinkToVowel ? 0.10 : 0.14,
                        rd: 1.36,
                        formants: codaForm,
                    });
                    pushKnot(tEnd, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.40, formants: codaForm });
                    const bPeak1 = spec.velar
                        ? clamp(codaForm[1] * 1.05, 1050 * consFreqScale, 2400 * consFreqScale)
                        : peaks[0] * consFreqScale;
                    const bPeak2 = peaks[1] * consFreqScale;
                    const relAmpMul = isCodaLinkToVowel ? 0.42 : 0.64;
                    consonants.push({
                        start: tRel,
                        end: tRel + scaleDur(spec.burstSec ?? 0.008),
                        kind: 'burst',
                        bpLow: bp[0] * consFreqScale,
                        bpHigh: bp[1] * consFreqScale,
                        peak1: bPeak1,
                        peak2: bPeak2,
                        bw1: bw[0] * consFreqScale,
                        bw2: bw[1] * consFreqScale,
                        hpStages: spec.hpStages,
                        softLpHz: (spec.softLpHz ?? 4600) * consFreqScale,
                        stepMix: (spec.stepMix ?? 0.30) * 0.8,
                        ampRel: (spec.burstAmp ?? 0.29) *
                            relAmpMul *
                            (isLastCoda && !hasNextInPhrase ? 0.36 : 0.20),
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
                    if (isCodaLinkToVowel)
                        prevEndedWithCodaLink = true;
                }
            }
            else if (spec.kind === 'stop_voiced') {
                if (cIdx === 0)
                    addEvent(cursor, '元音结束', `${vowelIpa} 转入浊闭塞`);
                const isPreConsonantal = !isLastCoda || (hasNextInPhrase && nextSylStartsConsonant);
                const isCodaLinkToVowel = isLastCoda && nextSylStartsVowel;
                const clDur = scaleDur((isCodaLinkToVowel ? 0.028 : isPreConsonantal ? 0.032 : 0.044) * codaClusterMul);
                const relDur = scaleDur(isPreConsonantal ? 0.012 : 0.018);
                const tCl0 = cursor;
                const tRel = tCl0 + clDur;
                const tEnd = tRel + relDur;
                const bp = spec.bp ?? [900, 3950];
                const peaks = spec.peaks ?? [1620, 2820];
                const bw = spec.bw ?? [300, 520];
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
                    pushKnot(tEnd, {
                        f0: f0Coda * 0.93,
                        av: 0.0,
                        rd: 1.42,
                        voicedStop: 0.0,
                        formants: codaForm,
                    });
                }
                const bPeak1 = spec.velar
                    ? clamp(codaForm[1] * 1.04, 1000 * consFreqScale, 2350 * consFreqScale)
                    : peaks[0] * consFreqScale;
                const bPeak2 = peaks[1] * consFreqScale;
                consonants.push({
                    start: tRel,
                    end: tRel + scaleDur(spec.burstSec ?? 0.007),
                    kind: 'burst',
                    bpLow: bp[0] * consFreqScale,
                    bpHigh: bp[1] * consFreqScale,
                    peak1: bPeak1,
                    peak2: bPeak2,
                    bw1: bw[0] * consFreqScale,
                    bw2: bw[1] * consFreqScale,
                    hpStages: spec.hpStages,
                    softLpHz: (spec.softLpHz ?? 4200) * consFreqScale,
                    stepMix: (spec.stepMix ?? 0.28) * 0.75,
                    ampRel: (spec.burstAmp ?? 0.18) * (isPreConsonantal ? 0.32 : 0.56),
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
                const nextSameSibilant = isLastCoda &&
                    hasNextInPhrase &&
                    nextOnset.length > 0 &&
                    nextOnset[0] === sylCoda[cIdx];
                const clDur = isAff ? scaleDur(0.040 * codaClusterMul) : 0.0;
                const fricSpec = spec.fricSec ?? 0.080;
                const fricBase = isAff
                    ? fricSpec
                    : fricSpec *
                        (nextSameSibilant ? 0.58 : isVoiced ? 0.88 : hasNextInPhrase ? 0.82 : 1.04);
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
                        ah: 0.0,
                        rd: 1.32,
                        formants: codaForm,
                    });
                    pushKnot(t1, { f0: f0Coda, av: 0.0, ah: 0.0, rd: 1.38, formants: codaForm });
                }
                consonants.push({
                    start: tRel,
                    end: t1,
                    kind: isAff ? 'affricate' : 'fricative',
                    useJetModel: true,
                    manner: isAff ? 'affricate_unasp' : 'fricative_sib',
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
                    softLpHz: (spec.softLpHz ?? 7000) * consFreqScale,
                    voiceMod: isVoiced ? spec.voiceMod ?? 0.84 : 0.0,
                    ampRel: (spec.fricAmp ?? 0.08) * 0.88,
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
