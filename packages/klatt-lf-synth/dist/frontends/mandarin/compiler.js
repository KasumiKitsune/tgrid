/**
 * klatt-lf-synth — Mandarin Utterance Acoustic Trajectory & Monotonic Ground-Truth Compiler
 */
import { blendFormants, clamp, CONSONANT_SPECS_FEMALE, VOWEL_FORMANTS, } from './acousticTables.js';
import { decomposeFinal, getVowelPhoneIpa, parsePinyinSequence, selectInitialCode, } from './parser.js';
import { applyToneSandhi, evalToneContour } from './toneContour.js';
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
    const lexicalNeutralTone = overrides.lexicalNeutralTone !== false;
    const noiseFloorDb = typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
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
    const tokens = parsePinyinSequence(input, { lexicalNeutralTone });
    const firstSyl = tokens.find((tk) => tk.kind === 'syllable');
    if (tokens.length === 0 || !firstSyl) {
        throw new Error('无法解析普通话输入：未找到有效汉字或带调拼音，请检查输入（如“你好世界”或“ni3 hao3”）。');
    }
    applyToneSandhi(tokens, toneSandhi, lexicalNeutralTone);
    let seed = overrides.seed ?? 20260417;
    if (overrides.seed === undefined) {
        const sigStr = tokens.map((t) => (t.kind === 'syllable' ? (t.pinyin ?? '') : '|')).join(' ');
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
        const raw = (Object.hasOwn(vowelTable, key) ? vowelTable[key] : null) ?? vowelTable.a_back;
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
    const firstDecomp = decomposeFinal(firstSyl.initial ?? '', firstSyl.final ?? 'a', firstSyl.surfaceTone ?? 1);
    const firstVFormants = getVowelFormants(firstDecomp.segments[0].v);
    pushKnot(0.0, { f0: f0Ref, av: 0.0, rd: 1.40, formants: firstVFormants });
    const targetGuideSegments = [];
    const addPhone = (xmin, xmax, text, role) => {
        if (xmax - xmin < 1e-4)
            return;
        if (phonesGT.length > 0 && xmin > phonesGT[phonesGT.length - 1].xmax + 1e-4) {
            const last = phonesGT[phonesGT.length - 1];
            if (last.role === 'silence' && last.text === '') {
                last.xmax = xmin;
            }
            else {
                phonesGT.push({
                    xmin: last.xmax,
                    xmax: xmin,
                    text: '',
                    role: 'silence',
                });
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
            }
        }
    };
    const addEvent = (t, kind, label) => {
        eventsGT.push({ t, kind, label });
    };
    const isVoicelessOnsetType = (type) => type === 'stop_unasp' ||
        type === 'stop_asp' ||
        type === 'affricate_unasp' ||
        type === 'affricate_asp' ||
        type === 'fricative' ||
        type === 'glottal_fric';
    for (let tokIdx = 0; tokIdx < tokens.length; tokIdx++) {
        const tok = tokens[tokIdx];
        if (tok.kind === 'pause') {
            const pauseDur = (tok.durationSec ?? 0.13) / speed;
            const tPauseStart = cursor;
            const tPauseEnd = cursor + pauseDur;
            pushKnot(tPauseStart + 0.006, {
                f0: f0Ref * 0.92,
                av: 0.0,
                ah: 0.0,
                rd: 1.45,
                formants: prevFormants,
            });
            pushKnot(tPauseEnd - 0.006, {
                f0: f0Ref * 0.94,
                av: 0.0,
                ah: 0.0,
                rd: 1.45,
                formants: prevFormants,
            });
            addPhone(tPauseStart, tPauseEnd, '', 'silence');
            cursor = tPauseEnd;
            prevEndedVoiced = false;
            prevHadNasalCoda = false;
            prevEndSt = null;
            continue;
        }
        const tokInitial = tok.initial ?? '';
        const tokFinal = tok.final ?? 'a';
        const tokMarked = tok.marked ?? tok.pinyin ?? '';
        const tokTone = tok.tone ?? 5;
        const tokSurfaceTone = tok.surfaceTone ?? tokTone;
        const tokPhrasePos = tok.phrasePos ?? 0.0;
        const tokDownstep = tok.downstepLevel ?? 0;
        const tokIsPhraseInitial = Boolean(tok.isPhraseInitial);
        const tokIsPhraseFinal = Boolean(tok.isPhraseFinal);
        const tokPhraseLen = tok.phraseLen ?? 1;
        const iniCode = selectInitialCode(tokInitial, tokFinal);
        const spec = CONSONANT_SPECS_FEMALE[iniCode] ?? CONSONANT_SPECS_FEMALE.glottal;
        const phoneLabel = spec.phoneLabel || spec.label;
        const decomp = decomposeFinal(tokInitial, tokFinal, tokSurfaceTone);
        const segs = decomp.segments;
        const coda = decomp.coda;
        const nextTok = tokens[tokIdx + 1];
        const hasNextInPhrase = Boolean(nextTok && nextTok.kind === 'syllable');
        const nextIsZeroInitial = Boolean(hasNextInPhrase && nextTok && !nextTok.initial);
        const nextSpec = hasNextInPhrase && nextTok
            ? CONSONANT_SPECS_FEMALE[selectInitialCode(nextTok.initial ?? '', nextTok.final ?? 'a')] ?? null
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
        const isConnectedPhrase = tokPhraseLen >= 3;
        const isNeutral = tokSurfaceTone === 5;
        const nextIsClitic = Boolean(hasNextInPhrase && nextTok && nextTok.surfaceTone === 5);
        let rhymeBase = 0.206;
        if (isNeutral) {
            rhymeBase = tokIsPhraseFinal ? 0.115 : 0.098;
        }
        else if (tokSurfaceTone === 3) {
            rhymeBase = tokIsPhraseFinal ? 0.268 : 0.208;
        }
        else if (tokSurfaceTone === 4) {
            rhymeBase = tokIsPhraseFinal ? 0.218 : 0.182;
        }
        else if (tokIsPhraseFinal) {
            rhymeBase = 0.244;
        }
        else if (isConnectedPhrase) {
            if (nextIsClitic)
                rhymeBase = 0.180;
            else if (tok.footRole === 'foot_fin')
                rhymeBase = 0.206;
            else if (tok.footRole === 'foot_ini')
                rhymeBase = 0.184;
            else
                rhymeBase = 0.178;
        }
        if (coda)
            rhymeBase += isNeutral ? 0.028 : tokIsPhraseFinal ? 0.054 : 0.044;
        if (segs.length >= 3)
            rhymeBase += 0.028;
        const rhymeDur = rhymeBase / speed;
        // Phrase-medial consonant fluidity & neutral-tone lenition (preserves exact VOT on 2-syl stop drills!)
        const consDurMul = isNeutral
            ? 0.68
            : isConnectedPhrase && !tokIsPhraseInitial
                ? tok.footRole === 'foot_ini'
                    ? 0.86
                    : 0.78
                : 1.0;
        const consAmpMul = isNeutral ? 0.50 : isConnectedPhrase && !tokIsPhraseInitial ? 0.92 : 1.0;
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
        const toneStart = evalToneContour(tokSurfaceTone, 0.0, prevTone, tokPhrasePos, tokDownstep, tokIsPhraseFinal, prevEndSt, tokPhraseLen);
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
            ? 0.90 * (spec.peaks[0] * consFreqScale) +
                0.10 * Math.max(spec.peaks[0] * 0.78 * consFreqScale, firstVForm[2])
            : undefined;
        const coartPeak2End = spec.peaks
            ? 0.92 * (spec.peaks[1] * consFreqScale) +
                0.08 * Math.max(spec.peaks[1] * 0.82 * consFreqScale, firstVForm[3])
            : undefined;
        const specBp = spec.bp ?? [360, 2900];
        const specPeaks = spec.peaks ?? [850, 1820];
        // ---------------------------------------------------------------------
        // A. Initial Consonant Phase
        // ---------------------------------------------------------------------
        if (spec.type === 'stop_unasp') {
            const clDur = scaleConsDur((spec.closureSec ?? 0.046) * (isConnectedPhrase && !tokIsPhraseInitial ? 0.92 : 1.0));
            const burstDur = scaleDur(spec.burstSec ?? 0.008);
            const votDur = clamp(scaleDur(spec.votSec ?? 0.018), 0.016, 0.026);
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + votDur;
            stopClosures.push({ start: tClStart, end: tRel });
            pushKnot(tClStart + 0.002, {
                f0: f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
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
            const burstPeak1 = isVelar
                ? Math.max(950 * consFreqScale, locusForm[1] * 1.02)
                : specPeaks[0] * consFreqScale;
            const burstPeak2 = isVelar ? locusForm[2] * 1.04 : specPeaks[1] * consFreqScale;
            consonants.push({
                start: tRel,
                end: tRel + burstDur,
                kind: 'burst',
                bpLow: specBp[0] * consFreqScale,
                bpHigh: specBp[1] * consFreqScale,
                peak1: burstPeak1,
                peak2: burstPeak2,
                bw1: (spec.bw ? spec.bw[0] : 300) * consFreqScale,
                bw2: (spec.bw ? spec.bw[1] : 520) * consFreqScale,
                hpStages: spec.hpStages ?? 1,
                softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                stepMix: spec.stepMix ?? 0.35,
                ampRel: (spec.burstAmp ?? 0.45) * consAmpMul,
                attackMs: 0.85,
            });
            landmarks.push(tClStart, tRel, tVoi);
            addEvent(tRel, '除阻', `${phoneLabel} 除阻`);
            addEvent(tVoi, '浊音起振', `${tokMarked} 浊音起振`);
            addPhone(tRel, tVoi, phoneLabel, 'stop_release');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tokInitial,
                role: 'stop_release',
                hint: '除阻冲直条 → 元音起振',
            });
            tSylAudibleStart = tRel;
            tVoicingOnset = tVoi;
            onsetF0Boost = 1.020;
        }
        else if (spec.type === 'stop_asp') {
            const clDur = scaleConsDur(spec.closureSec ?? 0.046);
            const burstDur = scaleDur(spec.burstSec ?? 0.008);
            const fricSecRaw = spec.fricSec ?? 0;
            const fricDur = fricSecRaw > 0 ? scaleDur(fricSecRaw) : 0;
            const aspDur = Math.max(0.015, scaleDur(spec.aspSec ?? 0.048) + votBiasSec);
            const ahLevel = spec.ahLevel ?? 0.72;
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + burstDur + fricDur + aspDur;
            stopClosures.push({ start: tClStart, end: tRel });
            pushKnot(tClStart + 0.002, {
                f0: f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Start * 1.025,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            const burstPeak1 = isVelar
                ? Math.max(950 * consFreqScale, locusForm[1] * 1.02)
                : specPeaks[0] * consFreqScale;
            const burstPeak2 = isVelar ? locusForm[2] * 1.04 : specPeaks[1] * consFreqScale;
            consonants.push({
                start: tRel,
                end: tRel + burstDur,
                kind: 'burst',
                bpLow: specBp[0] * consFreqScale,
                bpHigh: specBp[1] * consFreqScale,
                peak1: burstPeak1,
                peak2: burstPeak2,
                bw1: (spec.bw ? spec.bw[0] : 300) * consFreqScale,
                bw2: (spec.bw ? spec.bw[1] : 520) * consFreqScale,
                hpStages: spec.hpStages ?? 1,
                softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                stepMix: spec.stepMix ?? 0.32,
                ampRel: (spec.burstAmp ?? 0.48) * consAmpMul,
                attackMs: 0.85,
            });
            if (fricDur > 0.002 && (spec.fricAmp ?? 0) > 0) {
                consonants.push({
                    start: tRel + burstDur * 0.45,
                    end: tRel + burstDur + fricDur + 0.008,
                    kind: 'affricate',
                    bpLow: specBp[0] * consFreqScale,
                    bpHigh: specBp[1] * consFreqScale,
                    peak1: burstPeak1,
                    peak2: burstPeak2,
                    bw1: (spec.bw ? spec.bw[0] : 320) * consFreqScale,
                    bw2: (spec.bw ? spec.bw[1] : 540) * consFreqScale,
                    hpStages: spec.hpStages ?? 1,
                    softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                    ampRel: (spec.fricAmp ?? 0) * consAmpMul,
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
                ah: ahLevel,
                rd: 1.52,
                formants: locusForm,
            });
            pushKnot(tAspMid, {
                f0: f0Start * 1.022,
                av: 0.0,
                ah: ahLevel * 0.92,
                rd: 1.46,
                formants: blendFormants(locusForm, firstVForm, isPalatalizedLabial ? 0.22 : 0.34),
            });
            pushKnot(tVoi - 0.003, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: ahLevel * 0.58,
                rd: 1.34,
                formants: blendFormants(locusForm, firstVForm, isPalatalizedLabial ? 0.42 : 0.56),
            });
            landmarks.push(tClStart, tRel, tVoi);
            addEvent(tRel, '除阻', `${phoneLabel} 除阻`);
            addEvent(tVoi, '浊音起振', `${phoneLabel} 送气结束 / 浊音起振`);
            addPhone(tRel, tVoi, phoneLabel, 'aspiration');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tokInitial,
                role: 'aspiration',
                hint: '除阻冲直条 → 送气结束 / 元音起振',
            });
            tSylAudibleStart = tRel;
            tVoicingOnset = tVoi;
            onsetF0Boost = 1.026;
        }
        else if (spec.type === 'affricate_unasp') {
            const clDur = scaleConsDur((spec.closureSec ?? 0.044) * (isConnectedPhrase && !tokIsPhraseInitial ? 0.90 : 1.0));
            const burstDur = scaleConsDur(spec.burstSec ?? 0.003);
            const fricDur = Math.max(0.018, scaleConsDur(spec.fricSec ?? 0.032) + votBiasSec * 0.35);
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + burstDur + fricDur;
            stopClosures.push({ start: tClStart, end: tRel });
            pushKnot(tClStart + 0.002, {
                f0: f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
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
                bpLow: specBp[0] * consFreqScale,
                bpHigh: specBp[1] * consFreqScale,
                zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
                peak1: specPeaks[0] * consFreqScale,
                peak2: specPeaks[1] * consFreqScale,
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
                ampRel: (spec.fricAmp ?? 0.15) * consAmpMul,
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
                pinyinPart: tokInitial,
                role: 'affricate_release',
                hint: '除阻冲直条 → 摩擦结束 / 元音起振',
            });
            tSylAudibleStart = tRel;
            tVoicingOnset = tVoi;
            onsetF0Boost = 1.020;
        }
        else if (spec.type === 'affricate_asp') {
            const clDur = scaleConsDur(spec.closureSec ?? 0.044);
            const burstDur = scaleConsDur(spec.burstSec ?? 0.003);
            const fricDur = scaleConsDur(spec.fricSec ?? 0.048);
            const aspDur = Math.max(0.016, scaleConsDur(spec.aspSec ?? 0.034) + votBiasSec);
            const ahLevel = spec.ahLevel ?? 0.46;
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tFricEnd = tRel + burstDur + fricDur;
            const tVoi = tFricEnd + aspDur;
            stopClosures.push({ start: tClStart, end: tRel });
            pushKnot(tClStart + 0.002, {
                f0: f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Start * 1.025,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tRel + (burstDur + fricDur) * 0.55, {
                f0: f0Start * 1.022,
                av: 0.0,
                ah: ahLevel * 0.28 * consAmpMul,
                rd: 1.44,
                formants: locusForm,
            });
            pushKnot(tFricEnd, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: ahLevel * consAmpMul,
                rd: 1.50,
                formants: blendFormants(locusForm, firstVForm, 0.26),
            });
            pushKnot(tVoi - 0.003, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: ahLevel * 0.46 * consAmpMul,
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
                bpLow: specBp[0] * consFreqScale,
                bpHigh: specBp[1] * consFreqScale,
                zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
                peak1: specPeaks[0] * consFreqScale,
                peak2: specPeaks[1] * consFreqScale,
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
                ampRel: (spec.fricAmp ?? 0.16) * consAmpMul,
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
                pinyinPart: tokInitial,
                role: 'aspiration',
                hint: '除阻冲直条 → 摩擦送气结束 / 元音起振',
            });
            tSylAudibleStart = tRel;
            tVoicingOnset = tVoi;
            onsetF0Boost = 1.024;
        }
        else if (spec.type === 'fricative') {
            const isSibFric = spec.label === 's' || spec.label === 'sh' || spec.label === 'x';
            const isLabiodental = tokInitial === 'f';
            const fricDur = scaleConsDur(spec.fricSec ?? 0.090);
            const tStart = cursor;
            const tEnd = tStart + fricDur;
            const ahRel = spec.ahRelease ?? 0.10;
            anchorSilenceBefore(tStart, locusForm);
            pushKnot(tStart + 0.003, {
                f0: f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            if (isSibFric) {
                pushKnot(Math.max(tStart + 0.010, tEnd - 0.022), {
                    f0: f0Start * 1.012,
                    av: 0.0,
                    ah: 0.16 * consAmpMul,
                    rd: 1.24,
                    formants: blendFormants(locusForm, firstVForm, 0.15),
                });
            }
            else {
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
                bpLow: specBp[0] * consFreqScale,
                bpHigh: specBp[1] * consFreqScale,
                zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
                peak1: specPeaks[0] * consFreqScale,
                peak2: specPeaks[1] * consFreqScale,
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
                ampRel: (spec.fricAmp ?? 0.12) * consAmpMul,
                attackMs: isSibFric ? (prevEndedVoiced ? 20 : 28) : isLabiodental ? 22 : 18,
                releaseMs: isSibFric ? 23 : isLabiodental ? 20 : 16,
            });
            landmarks.push(tStart, tEnd);
            addEvent(tEnd, '摩擦结束', `${phoneLabel} 摩擦结束 / 浊音起振`);
            addPhone(tStart, tEnd, phoneLabel, 'fricative');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tokInitial,
                role: 'fricative',
                hint: '高频擦音起 → 擦音结束 / 元音起振',
            });
            tSylAudibleStart = tStart;
            tVoicingOnset = tEnd;
            onsetF0Boost = 1.018;
        }
        else if (spec.type === 'glottal_fric') {
            const fricDur = scaleConsDur(spec.fricSec ?? 0.076);
            const ahLevel = spec.ahLevel ?? 0.62;
            const tStart = cursor;
            const tEnd = tStart + fricDur;
            const intervocalic = prevEndedVoiced;
            anchorSilenceBefore(tStart, locusForm);
            if (intervocalic) {
                landmarks.push(tStart);
                pushKnot(tStart + 0.005, {
                    f0: f0Start * 0.99,
                    av: 0.0,
                    ah: ahLevel * 0.85,
                    rd: 1.75,
                    formants: locusForm,
                });
                pushKnot(tStart + fricDur * 0.52, {
                    f0: f0Start,
                    av: 0.0,
                    ah: ahLevel * 1.08,
                    rd: 1.80,
                    formants: blendFormants(locusForm, firstVForm, 0.35),
                });
                pushKnot(tEnd - 0.004, {
                    f0: f0Start * 1.008,
                    av: 0.05,
                    ah: ahLevel * 0.68,
                    rd: 1.52,
                    formants: blendFormants(locusForm, firstVForm, 0.62),
                });
            }
            else {
                pushKnot(tStart + 0.008, {
                    f0: f0Start,
                    av: 0.0,
                    ah: ahLevel * 0.85,
                    rd: 1.52,
                    formants: locusForm,
                });
                pushKnot(tStart + fricDur * 0.52, {
                    f0: f0Start,
                    av: 0.0,
                    ah: ahLevel,
                    rd: 1.48,
                    formants: blendFormants(locusForm, firstVForm, 0.32),
                });
                pushKnot(tEnd - 0.005, {
                    f0: f0Start * 1.01,
                    av: 0.0,
                    ah: ahLevel * 0.68,
                    rd: 1.36,
                    formants: blendFormants(locusForm, firstVForm, 0.58),
                });
                landmarks.push(tStart);
            }
            consonants.push({
                start: tStart,
                end: tEnd + 0.006,
                kind: 'fricative',
                bpLow: specBp[0] * consFreqScale,
                bpHigh: specBp[1] * consFreqScale,
                peak1: specPeaks[0] * consFreqScale,
                peak2: specPeaks[1] * consFreqScale,
                peak1End: firstVForm[1],
                peak2End: firstVForm[2],
                glideStart: 0.28,
                bw1: (spec.bw ? spec.bw[0] : 420) * consFreqScale,
                bw2: (spec.bw ? spec.bw[1] : 740) * consFreqScale,
                hpStages: 1,
                softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                voiceMod: 0.0,
                ampRel: (spec.fricAmp ?? 0.14) * consAmpMul * (intervocalic ? 0.92 : 1.0),
                attackMs: 24,
                releaseMs: 22,
            });
            landmarks.push(tEnd);
            addEvent(tEnd, '摩擦结束', `${phoneLabel} 擦音结束`);
            addPhone(tStart, tEnd, phoneLabel, 'fricative');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tokInitial,
                role: 'fricative',
                hint: '舌根气流擦音起 → 元音共振峰亮起',
            });
            tSylAudibleStart = tStart;
            tVoicingOnset = tEnd;
            onsetF0Boost = 1.010;
        }
        else if (spec.type === 'nasal') {
            const nasalHoldMul = isNeutral ? 0.74 : tokIsPhraseInitial ? 1.06 : 0.94;
            const holdDur = scaleDur((spec.holdSec ?? 0.076) * nasalHoldMul);
            const holdAv = spec.holdAv ?? 0.68;
            const wNas = spec.wNas ?? 0.90;
            const tStart = cursor;
            const tRel = tStart + holdDur;
            const nz = (spec.nasZeroHz ?? 1480) * consFreqScale;
            const sonScale = isNeutral ? 0.65 : 1.0;
            anchorSilenceBefore(tStart, locusForm);
            pushKnot(tStart + 0.006, {
                f0: f0Start * (prevEndedVoiced ? 0.985 : 0.965),
                av: holdAv * sonScale * (prevEndedVoiced ? 0.80 : 0.86),
                rd: baseRd + 0.16,
                wNas,
                nasZeroHz: nz,
                formants: locusForm,
            });
            pushKnot(tStart + holdDur * 0.52, {
                f0: f0Start * 0.988,
                av: holdAv * sonScale * 1.02,
                rd: baseRd + 0.10,
                wNas,
                nasZeroHz: nz,
                formants: locusForm,
            });
            pushKnot(tRel - 0.005, {
                f0: f0Start * 0.995,
                av: holdAv * sonScale * 0.98,
                rd: baseRd + 0.08,
                wNas: wNas * 0.84,
                nasZeroHz: nz,
                formants: blendFormants(locusForm, firstVForm, 0.22),
            });
            if (!prevEndedVoiced)
                landmarks.push(tStart);
            addEvent(tRel, '浊音起振', `${phoneLabel} 声韵交界`);
            addPhone(tStart, tRel, phoneLabel, 'sonorant_initial');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tokInitial,
                role: 'sonorant_initial',
                hint: '低频鼻音杠起 → 元音能量骤增',
            });
            tSylAudibleStart = tStart;
            tVoicingOnset = tRel;
        }
        else if (spec.type === 'lateral') {
            const holdDur = scaleConsDur(spec.holdSec ?? 0.068);
            const holdAv = spec.holdAv ?? 0.44;
            const wLat = spec.wLat ?? 0.92;
            const tStart = cursor;
            const tRel = tStart + holdDur;
            const sonScale = isNeutral ? 0.66 : 1.0;
            anchorSilenceBefore(tStart, locusForm);
            pushKnot(tStart + 0.006, {
                f0: f0Start * (prevEndedVoiced ? 0.99 : 0.97),
                av: holdAv * sonScale,
                rd: spec.onsetRd,
                wLat,
                formants: locusForm,
            });
            pushKnot(tRel - 0.004, {
                f0: f0Start,
                av: holdAv * sonScale * 1.02,
                rd: spec.onsetRd - 0.04,
                wLat,
                formants: locusForm,
            });
            if (!prevEndedVoiced)
                landmarks.push(tStart);
            landmarks.push(tRel);
            addEvent(tRel, '浊音起振', `${phoneLabel} 舌尖释放`);
            addPhone(tStart, tRel, phoneLabel, 'sonorant_initial');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tokInitial,
                role: 'sonorant_initial',
                hint: '边音共振杠起 → 舌尖释放进入元音',
            });
            tSylAudibleStart = tStart;
            tVoicingOnset = tRel;
        }
        else if (spec.type === 'approximant') {
            const holdDur = scaleConsDur(spec.holdSec ?? 0.068);
            const holdAv = spec.holdAv ?? 0.72;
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
                av: holdAv * sonScale * 0.88,
                ah: spec.ahLevel ?? 0.05,
                rd: baseRd + 0.08,
                formants: rLocus,
            });
            pushKnot(tRel - 0.004, {
                f0: f0Start,
                av: holdAv * sonScale * 1.06,
                ah: (spec.ahLevel ?? 0.05) * 0.6,
                rd: baseRd + 0.02,
                formants: blendFormants(rLocus, firstVForm, 0.28),
            });
            const rTailOverlap = tokFinal === 'i' ? 0.022 : 0.016;
            consonants.push({
                start: tStart,
                end: tRel + rTailOverlap,
                kind: 'fricative',
                useJetModel: true,
                manner: 'approximant_r',
                bpLow: specBp[0] * consFreqScale,
                bpHigh: specBp[1] * consFreqScale,
                zeroHz: spec.zeroHz ? spec.zeroHz * consFreqScale : undefined,
                peak1: specPeaks[0] * consFreqScale,
                peak2: specPeaks[1] * consFreqScale,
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
                ampRel: (spec.fricAmp ?? 0.04) * consAmpMul,
                attackMs: 22,
                releaseMs: 28,
            });
            if (!prevEndedVoiced)
                landmarks.push(tStart);
            addEvent(tRel, '浊音起振', `${phoneLabel} 声韵交界`);
            addPhone(tStart, tRel, phoneLabel, 'sonorant_initial');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tokInitial,
                role: 'sonorant_initial',
                hint: '卷舌浊擦/通音起 → 稳定元音共振峰',
            });
            tSylAudibleStart = tStart;
            tVoicingOnset = tRel;
        }
        else if (spec.type === 'glide') {
            const isHomorganic = (tokInitial === 'y' &&
                (tokFinal === 'i' ||
                    tokFinal === 'in' ||
                    tokFinal === 'ing' ||
                    tokFinal === 'v' ||
                    tokFinal === 'vn')) ||
                (tokInitial === 'w' && tokFinal === 'u');
            const baseHoldSec = spec.holdSec ?? 0.050;
            const baseHoldAv = spec.holdAv ?? 0.65;
            const holdDur = scaleDur(isHomorganic ? baseHoldSec * 0.82 : baseHoldSec);
            const tStart = cursor;
            const tRel = tStart + holdDur;
            const sonScale = isNeutral ? 0.66 : 1.0;
            anchorSilenceBefore(tStart, locusForm);
            const onsetDipAv = prevEndedVoiced ? 0.34 : isHomorganic ? 0.56 : baseHoldAv * 0.85;
            pushKnot(tStart + 0.006, {
                f0: f0Start * 0.985,
                av: onsetDipAv * sonScale,
                rd: baseRd + (prevEndedVoiced ? 0.22 : 0.10),
                wNas: 0.0,
                formants: locusForm,
            });
            pushKnot(tRel - 0.006, {
                f0: f0Start,
                av: (isHomorganic ? 0.80 : baseHoldAv * 1.15) * sonScale,
                rd: baseRd + 0.04,
                wNas: 0.0,
                formants: blendFormants(locusForm, firstVForm, 0.35),
            });
            if (!prevEndedVoiced)
                landmarks.push(tStart);
            addPhone(tStart, tRel, phoneLabel, 'sonorant_initial');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tokInitial,
                role: 'sonorant_initial',
                hint: '声母半元音滑音起 → 稳定元音共振峰',
            });
            tSylAudibleStart = tStart;
            tVoicingOnset = tRel;
        }
        else {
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
            }
            else {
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
            if (sg.fixedSec)
                fixedTotal += Math.min(sg.fixedSec / speed, vowelDur * 0.34);
            else
                flexWeight += sg.w;
        }
        const remDur = Math.max(0.02, vowelDur - fixedTotal);
        const segIntervals = [];
        let vCursor = tVoicingOnset;
        for (let sIdx = 0; sIdx < segs.length; sIdx++) {
            const sg = segs[sIdx];
            const dur = sg.fixedSec
                ? Math.min(sg.fixedSec / speed, vowelDur * 0.34)
                : (remDur * sg.w) / Math.max(1e-6, flexWeight);
            const cFrac = sIdx === 0 && segs.length > 1 && !tokInitial ? 0.56 : 0.45;
            segIntervals.push({
                v: sg.v,
                start: vCursor,
                end: vCursor + dur,
                center: vCursor + cFrac * dur,
            });
            vCursor += dur;
        }
        // Smooth continuous cosine interpolation across diphthong/triphthong targets
        // PLUS audible consonant-to-vowel onset locus transition & vowel-to-consonant anticipation!
        const locusWeight = spec.locusWeight ?? 0.55;
        const transDur = Math.min(vowelDur * 0.46, scaleDur(spec.transSec ?? 0.040));
        const anticDur = !coda && nextLocusForm ? Math.min(vowelDur * 0.28, 0.034 / speed) : 0.0;
        const codaTargetForm = coda
            ? getVowelFormants(coda === 'ng' ? 'ng_coda' : 'n_coda', false)
            : null;
        const sampleBaseVowelAt = (t) => {
            if (segIntervals.length === 1)
                return getVowelFormants(segIntervals[0].v);
            if (t <= segIntervals[0].center)
                return getVowelFormants(segIntervals[0].v);
            const lastIdx = segIntervals.length - 1;
            if (t >= segIntervals[lastIdx].center)
                return getVowelFormants(segIntervals[lastIdx].v);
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
            }
            else if (anticDur > 0.005 && dtEnd < anticDur && nextLocusForm) {
                const u = 1.0 - clamp(dtEnd / anticDur, 0.0, 1.0);
                const wAntic = 0.28 * (0.5 - 0.5 * Math.cos(Math.PI * u));
                f = blendFormants(f, nextLocusForm, wAntic);
            }
            return f;
        };
        // Expressive prosodic syllable amplitude contour (foot stress/unstress + soft neutral tone)
        const footStress = tokSurfaceTone === 5
            ? 0.35
            : tokIsPhraseFinal
                ? 0.90
                : tok.footRole === 'foot_ini'
                    ? 0.96
                    : tok.footRole === 'foot_fin'
                        ? 0.91
                        : 0.88;
        const avPeak = footStress;
        const isNasalInitial = spec.type === 'nasal';
        const iniNasZero = isNasalInitial ? (spec.nasZeroHz ?? 1480) * consFreqScale : nasZeroN;
        const needsCleanEnd = !hasNextInPhrase || nextStartsVoiceless;
        const numVKnots = 8;
        for (let k = 0; k <= numVKnots; k++) {
            const frac = k / numVKnots;
            const tK = tVoicingOnset + frac * vowelDur;
            const uRhyme = clamp((tK - tVoicingOnset) / Math.max(1e-4, rhymeDur), 0, 1);
            const tc = evalToneContour(tokSurfaceTone, uRhyme, prevTone, tokPhrasePos, tokDownstep, tokIsPhraseFinal, prevEndSt, tokPhraseLen);
            const dtOnset = tK - tVoicingOnset;
            const microBoost = dtOnset < 0.024 ? 1.0 + (onsetF0Boost - 1.0) * (1.0 - dtOnset / 0.024) : 1.0;
            const f0K = f0FromSt(tc.st) * microBoost;
            // Continuous Kurowski-Blumstein velopharyngeal carryover across labial/alveolar release (eliminates [b] percept!)
            const carryNas = isNasalInitial && dtOnset < 0.062
                ? 0.78 * Math.pow(1.0 - dtOnset / 0.062, 1.65)
                : 0.0;
            const preNas = coda && frac > 0.62 ? Math.pow((frac - 0.62) / 0.38, 1.25) * 0.42 : 0.0;
            const wNasK = Math.max(carryNas, preNas);
            const nasZ = carryNas > preNas ? iniNasZero : coda === 'ng' ? nasZeroNg : nasZeroN;
            // Natural human teardrop/bell vocal envelope (blooms around u=0.30, gently relaxes toward offset)
            const rise = 1.0 - (isNasalInitial ? 0.26 : 0.36) * Math.exp(-frac / (isNasalInitial ? 0.18 : 0.14));
            const relax = frac > 0.34
                ? 1.0 - (coda ? 0.14 : 0.28) * Math.pow((frac - 0.34) / 0.66, 1.35)
                : 1.0;
            const toneTailDrop = tokSurfaceTone === 4 ? 1.0 - 0.18 * Math.pow(frac, 1.5) : 1.0;
            let avK = avPeak * rise * relax * toneTailDrop;
            let ahK = 0.0;
            if (k === 0) {
                const softStart = spec.type === 'glottal_stop' ||
                    spec.type === 'stop_asp' ||
                    spec.type === 'affricate_asp' ||
                    spec.type === 'fricative' ||
                    spec.type === 'glottal_fric';
                avK = isNasalInitial
                    ? Math.min(avPeak * 0.84, (spec.holdAv ?? 0.68) * 1.04)
                    : avPeak * (softStart ? 0.52 : 0.66);
            }
            else if (k === numVKnots && !coda) {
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
                }
                else {
                    avK = avPeak * 0.48;
                }
            }
            const f0EffortRd = -0.05 * ((tc.st || 0.0) / 3.0);
            const rdK = k === 0 && (spec.type.startsWith('stop') || spec.type.startsWith('affricate'))
                ? Math.max(spec.onsetRd, baseRd - 0.18)
                : baseRd +
                    tc.rdMod +
                    f0EffortRd +
                    (frac > 0.72 ? 0.08 * ((frac - 0.72) / 0.28) : 0.0) +
                    (k === numVKnots && !hasNextInPhrase ? 0.24 : 0.0);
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
        const vowelIpa = getVowelPhoneIpa(tokInitial, tokFinal);
        const rawVowelPinyin = (coda ? tokFinal.slice(0, tokFinal.length - coda.length) || segs[0].v : tokFinal).replace(/v/g, 'ü');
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
            const tcMid = evalToneContour(tokSurfaceTone, 0.78, prevTone, tokPhrasePos, tokDownstep, tokIsPhraseFinal, prevEndSt, tokPhraseLen);
            const tcEnd = evalToneContour(tokSurfaceTone, 0.98, prevTone, tokPhrasePos, tokDownstep, tokIsPhraseFinal, prevEndSt, tokPhraseLen);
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
            }
            else if (nextIsZeroInitial) {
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
            addEvent(tRhymeEnd, '元音结束', `${tokMarked} 音节结束`);
            prevFormants = codaForm;
            prevEndSt = tcEnd.st;
        }
        else {
            const tcFinal = evalToneContour(tokSurfaceTone, 1.0, prevTone, tokPhrasePos, tokDownstep, tokIsPhraseFinal, prevEndSt, tokPhraseLen);
            addEvent(tRhymeEnd, '元音结束', `${tokMarked} 元音结束`);
            prevFormants = sampleVowelFormantsAt(tRhymeEnd);
            prevEndSt = tcFinal.st;
        }
        if (needsCleanEnd) {
            landmarks.push(tRhymeEnd);
        }
        syllablesGT.push({
            xmin: tSylAudibleStart,
            xmax: tRhymeEnd,
            text: tok.hanzi || tokMarked,
            pinyin: tokMarked,
            rawPinyin: tok.pinyin,
            tone: tokTone,
            surfaceTone: tokSurfaceTone === 30 ? 3 : tokSurfaceTone,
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
        prevTone = tokSurfaceTone;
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
            lexicalNeutralTone,
            syllableCount: syllablesGT.length,
        },
    };
}
export const compileUtterance = compileMandarinUtterance;
