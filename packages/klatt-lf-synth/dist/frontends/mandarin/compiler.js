/**
 * klatt-lf-synth — Mandarin Utterance Acoustic Trajectory & Monotonic Ground-Truth Compiler
 */
import { resolveVoiceProfile, } from '../../dsp.js';
import { blendFormants, clamp, CONSONANT_SPECS_FEMALE, VOWEL_FORMANTS, } from './acousticTables.js';
import { classifyMandarinProsodicSyntax, decomposeFinal, getVowelPhoneIpa, parsePinyinSequence, selectInitialCode, } from './parser.js';
import { applyToneSandhi, evalToneContour } from './toneContour.js';
const cosSmooth = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0.0, 1.0));
const dbToGain = (db) => Math.pow(10.0, db / 20.0);
/**
 * Overflow-safe smooth maximum `~ max(a, b)` with softness `k` (Hz^-1)
 * for C^1 continuous high-F0 (`f0 > 260 Hz`) F1 >= 1.06 * F0 anti-muffle tracking.
 */
const smoothMaxHz = (a, b, k = 0.08) => {
    const m = a > b ? a : b;
    const d = Math.abs(a - b);
    if (k * d > 24.0)
        return m;
    return m + Math.log(1.0 + Math.exp(-k * d)) / k;
};
const hasPackedFlag = (rawDownstep, flag) => {
    if (typeof rawDownstep !== 'number' || !Number.isFinite(rawDownstep) || rawDownstep < 64) {
        return false;
    }
    return Boolean(Math.round(rawDownstep) & flag);
};
const isInterrogativeDownstep = (rawDownstep) => hasPackedFlag(rawDownstep, 512);
const isCommaContDownstep = (rawDownstep) => hasPackedFlag(rawDownstep, 2048);
const isWeakFuncDownstep = (rawDownstep) => hasPackedFlag(rawDownstep, 256);
const isToneDrillDownstep = (rawDownstep) => hasPackedFlag(rawDownstep, 8192);
/**
 * Route 3 Breath-Group Subglottal Pressure Arch P_sub(u_phrase):
 *  - Builds smoothly from 0.95 over the initial ~15%
 *  - Peaks at 1.06 in the early-mid focal zone (~32% of breath group)
 *  - Gently exhales down to 0.84 (declarative) or 0.86 (comma) over the final segment,
 *    while sustaining 0.99 respiratory support on interrogative rises.
 */
function evalMandarinSubglottalArch(uPhrase, inQuestion, isCommaCont) {
    const u = clamp(uPhrase, 0.0, 1.0);
    const peakU = 0.30;
    const startVal = 0.94;
    const peakVal = 1.07;
    const endVal = inQuestion ? 0.99 : isCommaCont ? 0.84 : 0.82;
    if (u <= peakU) {
        return startVal + (peakVal - startVal) * cosSmooth(u / peakU);
    }
    return peakVal + (endVal - peakVal) * cosSmooth((u - peakU) / (1.0 - peakU));
}
function evalMandarinSyllableBaseAv(tok, synInfo) {
    const surfTone = tok.surfaceTone ?? tok.tone ?? 5;
    const effTone = surfTone === 40 ? 4 : surfTone;
    const phraseLen = tok.phraseLen ?? 1;
    const inQuestion = isInterrogativeDownstep(tok.downstepLevel);
    const isConn = phraseLen >= 3 && !isToneDrillDownstep(tok.downstepLevel);
    if (effTone === 5) {
        if (synInfo?.isFinalModalParticle && phraseLen <= 5) {
            return 0.64;
        }
        return tok.isPhraseFinal ? 0.66 : 0.70;
    }
    if (!isConn) {
        return tok.isPhraseFinal
            ? 0.90
            : tok.footRole === 'foot_ini'
                ? 0.95
                : tok.footRole === 'foot_fin'
                    ? 0.91
                    : 0.88;
    }
    if (synInfo?.isLightBridgeFunc) {
        return 0.53; // ~ -4.4 dB inward tuck on non-initial/non-final function bridges
    }
    if (tok.footRole === 'weak_ini' || isWeakFuncDownstep(tok.downstepLevel)) {
        return 0.77;
    }
    if (tok.footRole === 'foot_mono') {
        return 0.81;
    }
    if (synInfo?.isVerbBridgeBeforeBoundary && effTone !== 1) {
        return 0.79; // Agile lightened verb bridge (`拂` in `春风拂过`, `来` in `欢迎来到`)
    }
    if ((synInfo?.senseBoundaryStrength ?? 0) >= 1) {
        return 0.84;
    }
    if (tok.isPhraseFinal) {
        return inQuestion ? 0.94 : phraseLen >= 4 ? 0.77 : 0.85;
    }
    const isPenultimateWeak = phraseLen >= 6 &&
        (synInfo?.sylIdxInPhrase ?? 0) === phraseLen - 2 &&
        effTone !== 1 &&
        effTone !== 4;
    if (isPenultimateWeak) {
        return 0.74;
    }
    if (tok.footRole === 'foot_ini') {
        if (tok.isPhraseInitial && phraseLen >= 6) {
            return effTone === 1 || effTone === 4 ? 0.92 : 0.84;
        }
        return effTone === 1 || effTone === 4 ? 1.02 : 0.84;
    }
    if (tok.footRole === 'foot_fin') {
        return effTone === 1 || effTone === 4 ? 0.97 : 0.85;
    }
    return 0.85;
}
function computeMandarinVowelTiltDb(surfaceTone, uRhyme, st, footRole, isConnectedPhrase, hasNextInPhrase, inQuestion, effortTiltOffsetDb = 0.0) {
    const effTone = surfaceTone === 40 ? 4 : surfaceTone;
    const isProminent = footRole === 'foot_ini' ||
        footRole === 'mono' ||
        (!isConnectedPhrase && effTone !== 5);
    if (effTone === 5) {
        if (inQuestion && st > 1.0) {
            return clamp(1.8 - 0.5 * clamp((st - 1.0) / 2.0, 0.0, 1.0), 0.8, 2.2);
        }
        const baseSoft = 3.25 +
            1.35 * uRhyme +
            (!hasNextInPhrase ? 0.65 * uRhyme : 0.0) +
            Math.max(0.0, effortTiltOffsetDb * 0.35);
        return clamp(baseSoft, 3.0, 5.8);
    }
    let tiltDb = 0.0;
    if (effTone === 1) {
        // High-level Tone 1 (55): crisp, bright harmonic projection across the plateau
        tiltDb = -1.70 - 0.55 * Math.sin(Math.PI * uRhyme) - (isProminent ? 0.35 : 0.0);
    }
    else if (effTone === 4) {
        // Falling Tone 4 (51 / 53): bright focal crest at peak, relaxing smoothly along the fall
        const peakBell = Math.exp(-Math.pow((uRhyme - 0.14) / 0.28, 2.0));
        const peakBright = -(1.95 + (isProminent ? 0.65 : 0.25)) * peakBell;
        const fallWarmth = 1.25 * Math.pow(clamp((uRhyme - 0.32) / 0.68, 0.0, 1.0), 1.25);
        tiltDb = peakBright + fallWarmth;
    }
    else if (effTone === 2) {
        // Rising Tone 2 (35): warm mid onset brightening smoothly into high crest
        const riseProgress = Math.pow(uRhyme, 1.2);
        tiltDb = 0.55 - (2.15 + (isProminent ? 0.30 : 0.0)) * riseProgress;
    }
    else {
        // Low dipping Tone 3 / Half-T3 (213 / 21): warm relaxed chest resonance
        tiltDb = 0.85 + 0.65 * Math.sin(Math.PI * Math.min(1.0, uRhyme / 0.80));
    }
    // High interrogative focus boost
    if (inQuestion && st > 2.2) {
        tiltDb -= 0.45 * clamp((st - 2.2) / 2.2, 0.0, 1.0);
    }
    // Real-time inverse effort <-> spectral tilt coupling:
    // Brighter (-0.8 dB) on high-effort focal peaks, warmer (+1.2..+1.8 dB) on weak bridges & phrase exhalation
    tiltDb += effortTiltOffsetDb;
    // Phrase-final declarative sighing damping over final 26%
    if (!hasNextInPhrase && !inQuestion && uRhyme > 0.74) {
        const uTail = (uRhyme - 0.74) / 0.26;
        const targetSigh = 3.9 + 1.4 * uTail;
        const wSigh = cosSmooth(uTail);
        tiltDb = tiltDb * (1.0 - wSigh) + targetSigh * wSigh;
    }
    return clamp(tiltDb, -2.8, 6.0);
}
export function compileMandarinUtterance(input, overrides = {}) {
    const profile = resolveVoiceProfile(overrides.voice);
    const voice = profile.id;
    const gender = profile.gender;
    const userF0Scale = clamp(overrides.f0Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f0Scale = userF0Scale * profile.f0Scale;
    const f0Span = clamp(overrides.f0Span ?? 1.0, 0.5, 1.6, 1.0) * profile.f0SpanMul;
    const rdBias = clamp(overrides.rdBias ?? 0.0, -0.5, 0.7, 0.0);
    const vtScale = clamp(overrides.vtScale ?? 1.0, 0.82, 1.18, 1.0);
    const speed = clamp(overrides.speed ?? 1.0, 0.5, 2.5, 1.0);
    const votBiasSec = clamp(overrides.votBiasMs ?? 0.0, -30, 40, 0.0) * 0.001;
    const nasalBias = clamp(overrides.nasalBias ?? 0.0, -0.4, 0.4, 0.0);
    const toneSandhi = overrides.toneSandhi !== false;
    const lexicalNeutralTone = overrides.lexicalNeutralTone !== false;
    const noiseFloorDb = typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
        ? overrides.noiseFloorDb
        : null;
    // High-speed voiceless obstruent HF clarity compensation (+0.5 ~ +1.8 dB for speed > 1.3)
    const fastVoicelessClarityDb = speed > 1.3 ? 0.50 + 1.25 * clamp((speed - 1.3) / 1.2, 0.0, 1.0) : 0.0;
    const fastVoicelessClarityGain = fastVoicelessClarityDb > 0.0 ? dbToGain(fastVoicelessClarityDb) : 1.0;
    const vShift = overrides.vowelFormantShift || {};
    const f1Mul = clamp(vShift.f1Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f2Mul = clamp(vShift.f2Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f3Mul = clamp(vShift.f3Scale ?? 1.0, 0.75, 1.3, 1.0);
    const [pF1, pF2, pF3, pF4] = profile.formantScale;
    const [pBw1, pBw2, pBw3, pBw4] = profile.bwScale;
    const invVt = 1.0 / vtScale;
    const locusBaseScale = (gender === 'male' ? 0.85 : 1.0) * invVt;
    const consFreqScale = (gender === 'male' ? 0.91 : 1.0) * invVt * profile.highFormantScale;
    const f0RefBase = gender === 'male' ? 136.0 : 232.0;
    const f0Ref = f0RefBase * f0Scale;
    const baseRd = gender === 'male' ? 0.90 : 0.96;
    const bwBase = gender === 'male'
        ? [66 * pBw1, 90 * pBw2, 132 * pBw3, 195 * pBw4]
        : [72 * pBw1, 100 * pBw2, 148 * pBw3, 220 * pBw4];
    const vowelTable = VOWEL_FORMANTS[gender];
    const nasZeroN = (gender === 'male' ? 1320.0 : 1540.0) * invVt * pF2;
    const nasZeroNg = (gender === 'male' ? 620.0 : 720.0) * invVt * pF1;
    // Align upper vocal-tract F5/F6/piriform scaling in synthesizeFromPlan for voice profiles
    // while keeping default 'female' and 'male' plan.vtScale 100% identical to vtScale.
    const planVtScale = voice === 'female' || voice === 'male'
        ? vtScale
        : clamp(vtScale / profile.highFormantScale, 0.76, 1.28);
    const scaleLocusTuple = (loc) => [
        loc[0] * locusBaseScale * pF1,
        loc[1] * locusBaseScale * pF2,
        loc[2] * locusBaseScale * pF3,
        loc[3] * locusBaseScale * pF4,
    ];
    const tokens = parsePinyinSequence(input, { lexicalNeutralTone });
    const firstSyl = tokens.find((tk) => tk.kind === 'syllable');
    if (tokens.length === 0 || !firstSyl) {
        throw new Error('无法解析普通话输入：未找到有效汉字或带调拼音，请检查输入（如“你好世界”或“ni3 hao3”）。');
    }
    applyToneSandhi(tokens, toneSandhi, lexicalNeutralTone);
    const syntaxProsodyMap = classifyMandarinProsodicSyntax(tokens);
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
            raw[0] * invVt * pF1 * (applyVowelShift ? f1Mul : 1.0),
            raw[1] * invVt * pF2 * (applyVowelShift ? f2Mul : 1.0),
            raw[2] * invVt * pF3 * (applyVowelShift ? f3Mul : 1.0),
            raw[3] * invVt * pF4,
        ];
    };
    const applyHighPitchVowelF1Floor = (formants, f0Hz, avVal) => {
        if (f0Hz > 260.0 && avVal > 0.04) {
            const f1Floor = 1.065 * f0Hz;
            const f1Tracked = Math.min(formants[1] - 180.0, smoothMaxHz(formants[0], f1Floor, 0.08));
            return [f1Tracked, formants[1], formants[2], formants[3]];
        }
        return [formants[0], formants[1], formants[2], formants[3]];
    };
    const f0FromSt = (st) => clamp(f0Ref * Math.pow(2.0, (st * f0Span) / 12.0), 54.0, 580.0);
    const pushKnot = (rawT, props) => {
        const f = props.formants;
        const minT = knots.length > 0 ? knots[knots.length - 1].t + 1e-4 : 0.0;
        const t = knots.length > 0 && rawT < minT ? minT : rawT;
        knots.push({
            t: Math.max(knots.length > 0 ? knots[knots.length - 1].t + 1e-4 : 0.0, t),
            f0: props.f0 ?? f0Ref,
            av: clamp(props.av ?? 0.0, 0.0, 1.15),
            rd: clamp((props.rd ?? baseRd) + profile.rdOffset + rdBias, 0.55, 2.45),
            ah: clamp(props.ah ?? 0.0, 0.0, 1.1),
            tiltDb: clamp(props.tiltDb ?? 0.0, -4.0, 10.0),
            wNas: clamp((props.wNas ?? 0.0) + (props.allowNasalBias ? nasalBias : 0.0), 0.0, 1.0),
            nasZeroHz: props.nasZeroHz ?? nasZeroN,
            wLat: clamp(props.wLat ?? 0.0, 0.0, 1.0),
            voicedStop: clamp(props.voicedStop ?? 0.0, 0.0, 1.0),
            creak: clamp(props.creak ?? 0.0, 0.0, 1.0),
            f1: f[0],
            f2: f[1],
            f3: f[2],
            f4: f[3],
            bw1: props.bw1 !== undefined ? props.bw1 * pBw1 : bwBase[0],
            bw2: props.bw2 !== undefined ? props.bw2 * pBw2 : bwBase[1],
            bw3: props.bw3 !== undefined ? props.bw3 * pBw3 : bwBase[2],
            bw4: props.bw4 !== undefined ? props.bw4 * pBw4 : bwBase[3],
        });
    };
    const leadSil = speed === 1.0 ? 0.080 : 0.080 / Math.pow(speed, 0.70);
    const tailSil = speed === 1.0 ? 0.110 : 0.110 / Math.pow(speed, 0.70);
    let cursor = leadSil;
    let prevTone = 1;
    let prevEndSt = null;
    let prevEndedVoiced = false;
    let prevHadNasalCoda = false;
    let prevEndAv = 0.0;
    let prevFormants = getVowelFormants('eng_e', false);
    const resolveSyllableSilentPrep = (sylTok, refPrevTone) => {
        const sIni = sylTok.initial ?? '';
        const sFin = sylTok.final ?? 'a';
        const sSurfTone = sylTok.surfaceTone ?? sylTok.tone ?? 5;
        const sTc = evalToneContour(sSurfTone, 0.0, refPrevTone, sylTok.phrasePos ?? 0.0, sylTok.downstepLevel ?? 0, Boolean(sylTok.isPhraseFinal), null, sylTok.phraseLen ?? 1);
        const sF0 = f0FromSt(sTc.st);
        const sIniCode = selectInitialCode(sIni, sFin);
        const sSpec = CONSONANT_SPECS_FEMALE[sIniCode] ?? CONSONANT_SPECS_FEMALE.glottal;
        const sDecomp = decomposeFinal(sIni, sFin, sSurfTone);
        const sFirstVForm = getVowelFormants(sDecomp.segments[0].v);
        const sRawLocus = sSpec.locus
            ? scaleLocusTuple(sSpec.locus)
            : sFirstVForm;
        const sIsVelar = sIniCode === 'g' || sIniCode === 'k';
        const sFormants = sIsVelar
            ? [
                sRawLocus[0],
                0.58 * sRawLocus[1] + 0.42 * sFirstVForm[1],
                0.82 * sRawLocus[2] + 0.18 * sFirstVForm[2],
                sRawLocus[3],
            ]
            : sRawLocus;
        const sSynInfo = syntaxProsodyMap.get(sylTok);
        const sPhrLen = sylTok.phraseLen ?? 1;
        const sIsConn = sPhrLen >= 3 && !isToneDrillDownstep(sylTok.downstepLevel);
        const sInQ = isInterrogativeDownstep(sylTok.downstepLevel);
        const sIsComma = isCommaContDownstep(sylTok.downstepLevel);
        let sEffortTilt = 0.0;
        if (sIsConn && sSurfTone !== 5) {
            const sU0 = sPhrLen > 1 ? (sSynInfo?.sylIdxInPhrase ?? 0) / sPhrLen : 0.0;
            const sArch0 = evalMandarinSubglottalArch(sU0, sInQ, sIsComma);
            const sAv0 = clamp(evalMandarinSyllableBaseAv(sylTok, sSynInfo) * sArch0, 0.68, 1.04);
            const sEffortDb = 20.0 * Math.log10(Math.max(0.55, sAv0 / 0.90));
            sEffortTilt = clamp(-0.68 * sEffortDb, -0.85, 1.45);
        }
        const sTilt = computeMandarinVowelTiltDb(sSurfTone, 0.0, sTc.st, sylTok.footRole, sIsConn, (sSynInfo ? sSynInfo.sylIdxInPhrase < sSynInfo.phraseSylCount - 1 : !sylTok.isPhraseFinal), sInQ, sEffortTilt);
        return {
            f0: sF0,
            rd: sSpec.onsetRd,
            tiltDb: sTilt,
            formants: sFormants,
        };
    };
    const firstPrep = resolveSyllableSilentPrep(firstSyl, 1);
    pushKnot(0.0, {
        f0: firstPrep.f0,
        av: 0.0,
        rd: 1.32,
        tiltDb: firstPrep.tiltDb,
        formants: firstPrep.formants,
    });
    if (leadSil >= 0.032) {
        pushKnot(leadSil * 0.45, {
            f0: firstPrep.f0,
            av: 0.0,
            rd: firstPrep.rd,
            tiltDb: firstPrep.tiltDb,
            formants: firstPrep.formants,
        });
    }
    prevFormants = [...firstPrep.formants];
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
            const prevSylBeforePause = tokIdx > 0 && tokens[tokIdx - 1]?.kind === 'syllable' ? tokens[tokIdx - 1] : null;
            const prevClauseLen = prevSylBeforePause?.phraseLen ?? 0;
            const basePauseSec = tok.durationSec ?? 0.13;
            const longClauseBreathMul = prevClauseLen >= 8 && basePauseSec <= 0.29 ? 1.46 : 1.0;
            const pauseDur = (basePauseSec * longClauseBreathMul) / speed;
            const tPauseStart = cursor;
            const tPauseEnd = cursor + pauseDur;
            let nextAfterPause = null;
            for (let look = tokIdx + 1; look < tokens.length; look++) {
                if (tokens[look]?.kind === 'syllable') {
                    nextAfterPause = tokens[look];
                    break;
                }
            }
            const pauseExitF0 = prevEndSt !== null ? f0FromSt(prevEndSt) * 0.96 : f0Ref * 0.92;
            const nextPrep = nextAfterPause ? resolveSyllableSilentPrep(nextAfterPause, prevTone) : null;
            const targetPauseF0 = nextPrep ? nextPrep.f0 : f0Ref * 0.94;
            const targetPauseRd = nextPrep ? nextPrep.rd : 1.38;
            const targetPauseTilt = nextPrep ? nextPrep.tiltDb : 4.8;
            const targetPauseFormants = nextPrep
                ? nextPrep.formants
                : prevFormants;
            const tEarly = tPauseStart + Math.min(0.012, pauseDur * 0.20);
            const minAdvanceSec = Math.min(pauseDur * 0.55, Math.max(0.028, pauseDur * 0.55));
            const tPreAnchor = Math.max(tEarly + 0.006, Math.min(tPauseStart + pauseDur * 0.45, tPauseEnd - minAdvanceSec));
            const tPreEnd = Math.max(tPreAnchor + 0.004, tPauseEnd - 0.006);
            pushKnot(tEarly, {
                f0: pauseExitF0,
                av: 0.0,
                ah: 0.0,
                rd: 1.38,
                tiltDb: 5.2,
                formants: prevFormants,
            });
            pushKnot(tPreAnchor, {
                f0: targetPauseF0,
                av: 0.0,
                ah: 0.0,
                rd: 0.5 * (1.38 + targetPauseRd),
                tiltDb: 0.5 * (4.2 + targetPauseTilt),
                formants: blendFormants(prevFormants, targetPauseFormants, 0.55),
            });
            pushKnot(tPreEnd, {
                f0: targetPauseF0,
                av: 0.0,
                ah: 0.0,
                rd: targetPauseRd,
                tiltDb: targetPauseTilt,
                formants: targetPauseFormants,
            });
            addPhone(tPauseStart, tPauseEnd, '', 'silence');
            cursor = tPauseEnd;
            prevEndedVoiced = false;
            prevHadNasalCoda = false;
            prevEndAv = 0.0;
            prevEndSt = null;
            prevFormants = [...targetPauseFormants];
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
        const tokInQuestion = isInterrogativeDownstep(tokDownstep);
        const iniCode = selectInitialCode(tokInitial, tokFinal);
        const spec = CONSONANT_SPECS_FEMALE[iniCode] ?? CONSONANT_SPECS_FEMALE.glottal;
        const phoneLabel = spec.phoneLabel || spec.label;
        const decomp = decomposeFinal(tokInitial, tokFinal, tokSurfaceTone);
        const segs = decomp.segments;
        const coda = decomp.coda;
        const isHighZeroFinal = !tokInitial && /^[iuv]/.test(tokFinal);
        const nextTok = tokens[tokIdx + 1];
        const hasNextInPhrase = Boolean(nextTok && nextTok.kind === 'syllable');
        const nextInitial = hasNextInPhrase && nextTok ? (nextTok.initial ?? '') : '';
        const nextFinal = hasNextInPhrase && nextTok ? (nextTok.final ?? 'a') : 'a';
        const nextSpec = hasNextInPhrase && nextTok
            ? CONSONANT_SPECS_FEMALE[selectInitialCode(nextInitial, nextFinal)] ?? null
            : null;
        const nextStartsVoiceless = Boolean(nextSpec && isVoicelessOnsetType(nextSpec.type));
        const nextIsGlideOrHighZero = Boolean(hasNextInPhrase &&
            nextTok &&
            (nextSpec?.type === 'glide' || (!nextInitial && /^[iuv]/.test(nextFinal))));
        const nextFirstVowelForm = hasNextInPhrase && nextTok
            ? getVowelFormants(decomposeFinal(nextInitial, nextFinal, nextTok.surfaceTone ?? 1).segments[0].v)
            : null;
        const nextLocusForm = nextSpec && nextSpec.locus
            ? scaleLocusTuple(nextSpec.locus)
            : nextFirstVowelForm;
        const synInfo = syntaxProsodyMap.get(tok);
        const sylIdxInPhrase = synInfo?.sylIdxInPhrase ?? 0;
        const isToneDrill = isToneDrillDownstep(tokDownstep);
        const tokIsCommaCont = isCommaContDownstep(tokDownstep);
        const isConnectedPhrase = tokPhraseLen >= 3;
        const isNeutral = tokSurfaceTone === 5;
        const nextIsClitic = Boolean(hasNextInPhrase && nextTok && nextTok.surfaceTone === 5);
        const nonFinalCitCore = tokSurfaceTone === 3 ? 0.194 : tokSurfaceTone === 4 ? 0.164 : 0.180;
        const nonFinalCitCoda = coda ? 0.030 : 0.0;
        const nonFinalCitTri = segs.length >= 3 ? 0.018 : 0.0;
        const nonFinalCitTotal = nonFinalCitCore + nonFinalCitCoda + nonFinalCitTri;
        const isErhua = tokFinal.length >= 2 && tokFinal.endsWith('r') && tokFinal !== 'er';
        const isOpenCompoundNeutral = isNeutral &&
            (tokFinal === 'iang' ||
                tokFinal === 'uang' ||
                tokFinal === 'ian' ||
                tokFinal === 'uan' ||
                tokFinal === 'ia' ||
                tokFinal === 'ua' ||
                tokFinal === 'iao' ||
                tokFinal === 'uai' ||
                tokFinal === 'ang' ||
                tokFinal === 'an');
        let rhymeBase;
        if (isNeutral) {
            if (isOpenCompoundNeutral) {
                rhymeBase = tokIsPhraseFinal ? 0.162 : 0.152;
            }
            else if (coda) {
                rhymeBase = tokIsPhraseFinal ? 0.138 : 0.128;
            }
            else {
                rhymeBase = tokIsPhraseFinal
                    ? synInfo?.isFinalModalParticle && tokPhraseLen <= 5
                        ? 0.114
                        : 0.120
                    : 0.104;
            }
        }
        else if (!isConnectedPhrase) {
            if (tokIsPhraseFinal) {
                if (tokSurfaceTone === 3)
                    rhymeBase = 0.264;
                else if (tokSurfaceTone === 4)
                    rhymeBase = 0.216;
                else
                    rhymeBase = 0.242;
                if (coda)
                    rhymeBase += 0.052;
                if (segs.length >= 3)
                    rhymeBase += 0.026;
            }
            else {
                rhymeBase = nonFinalCitTotal;
            }
        }
        else if (isToneDrill) {
            rhymeBase = nonFinalCitTotal * (tokIsPhraseFinal ? 1.12 : 0.80);
        }
        else {
            let prosodicMul;
            const sb = synInfo?.senseBoundaryStrength ?? 0;
            const nextSyn = nextTok && nextTok.kind === 'syllable' ? syntaxProsodyMap.get(nextTok) : undefined;
            const nextSb = nextSyn?.senseBoundaryStrength ?? 0;
            const isPenultimateFootIni = tokPhraseLen >= 6 && sylIdxInPhrase === tokPhraseLen - 2 && tok.footRole === 'foot_ini';
            if (tokIsPhraseFinal) {
                prosodicMul =
                    tokPhraseLen >= 8
                        ? tokSurfaceTone === 3
                            ? 1.29
                            : 1.26
                        : tokPhraseLen >= 6
                            ? tokSurfaceTone === 3
                                ? 1.20
                                : 1.17
                            : tokSurfaceTone === 3
                                ? 1.14
                                : 1.11;
            }
            else if (sb === 2) {
                // 4-char sense-group (Prosodic Phrase PP) pre-boundary lengthening (~1.02-1.12x)
                prosodicMul = tokSurfaceTone === 4 ? 1.11 : 1.02;
            }
            else if (sb === 1) {
                prosodicMul = tokPhraseLen >= 8 ? 0.96 : 0.85;
            }
            else if (synInfo?.isLightBridgeFunc) {
                // Non-initial/non-final grammatical function bridge (`在/和/与/把/被/给/向/往/于/过`)
                prosodicMul = 0.55;
            }
            else if (tok.footRole === 'foot_fin') {
                prosodicMul = tokPhraseLen >= 8 ? 0.88 : tokPhraseLen >= 7 ? 0.83 : 0.82;
            }
            else if (nextIsClitic) {
                prosodicMul = tokPhraseLen >= 7 ? 0.74 : 0.78;
            }
            else if (tok.footRole === 'foot_ini') {
                if (tokIsPhraseInitial) {
                    prosodicMul = tokPhraseLen >= 8 ? 0.68 : tokPhraseLen >= 7 ? 0.72 : 0.76;
                }
                else if (synInfo?.isVerbBridgeBeforeBoundary) {
                    // 3rd-char verb bridge / pre-PP-boundary weak onset (`拂` in `春风拂过`, `天`2 in `今天天气`, `来` in `欢迎来到`)
                    prosodicMul = nextSb === 2 ? 0.59 : tokSurfaceTone === 1 ? 0.705 : 0.65;
                }
                else if (isPenultimateFootIni) {
                    prosodicMul = tokPhraseLen >= 8 ? 0.58 : 0.63;
                }
                else if (tokPhraseLen >= 6) {
                    prosodicMul = tokSurfaceTone === 1 || tokSurfaceTone === 4 ? 0.67 : 0.63;
                }
                else {
                    prosodicMul = 0.75;
                }
            }
            else {
                // `weak_ini` / `foot_mono` / `medial` weak prosodic slots
                prosodicMul = tokPhraseLen >= 6 ? 0.62 : 0.72;
            }
            rhymeBase = nonFinalCitTotal * prosodicMul;
        }
        if (isErhua)
            rhymeBase += 0.044;
        const nominalRhymeDur = rhymeBase / speed;
        const rhymeDur = speed <= 1.0
            ? nominalRhymeDur
            : Math.max(isNeutral ? 0.044 : 0.062, rhymeBase / Math.pow(speed, 0.94));
        const prevTokInPhrase = tokIdx > 0 && tokens[tokIdx - 1]?.kind === 'syllable' ? tokens[tokIdx - 1] : null;
        const prevWasMajorSenseBoundary = prevTokInPhrase !== null &&
            (syntaxProsodyMap.get(prevTokInPhrase)?.senseBoundaryStrength ?? 0) === 2;
        const nextSynForCons = nextTok && nextTok.kind === 'syllable' ? syntaxProsodyMap.get(nextTok) : undefined;
        const nextIsMajorSenseBoundary = (nextSynForCons?.senseBoundaryStrength ?? 0) === 2;
        // Singing-grade power-law consonant agility compression + domain-initial PP strengthening
        const consDurMul = isNeutral
            ? 0.58
            : isConnectedPhrase
                ? tokIsPhraseInitial
                    ? 0.84
                    : prevWasMajorSenseBoundary
                        ? 1.12
                        : tokIsPhraseFinal
                            ? 0.84
                            : synInfo?.isLightBridgeFunc
                                ? 0.60
                                : (synInfo?.senseBoundaryStrength ?? 0) === 2
                                    ? 0.78
                                    : tok.footRole === 'foot_ini'
                                        ? nextIsMajorSenseBoundary
                                            ? 0.58
                                            : tokPhraseLen >= 6 && sylIdxInPhrase === tokPhraseLen - 2
                                                ? 0.58
                                                : tokPhraseLen >= 6 && tokSurfaceTone !== 1 && tokSurfaceTone !== 4
                                                    ? 0.62
                                                    : 0.77
                                        : 0.66
                : 1.0;
        let consSpeedScale = 1.0;
        if (speed > 1.0) {
            const shortRhymeAgility = nominalRhymeDur >= 0.160
                ? 1.0
                : nominalRhymeDur <= 0.070
                    ? 0.84
                    : 1.0 - 0.16 * cosSmooth((0.160 - nominalRhymeDur) / 0.090);
            consSpeedScale = Math.max(0.35, Math.pow(speed, -0.92) * shortRhymeAgility);
        }
        else if (speed < 1.0) {
            consSpeedScale = Math.pow(speed, -0.72);
        }
        const consAmpMul = isNeutral
            ? tokIsPhraseFinal
                ? 0.88
                : 0.78
            : isConnectedPhrase && !tokIsPhraseInitial
                ? 0.92
                : 1.0;
        const voicelessConsAmpMul = consAmpMul * fastVoicelessClarityGain;
        const scaleDur = (sec) => speed === 1.0 ? Math.max(0.003, sec) : Math.max(0.0025, sec * consSpeedScale);
        const scaleConsDur = (sec) => speed === 1.0
            ? Math.max(0.003, sec * consDurMul)
            : Math.max(0.0025, sec * consDurMul * consSpeedScale);
        const firstVForm = getVowelFormants(segs[0].v);
        // Dynamic context-aware locus: blend static consonant locus slightly toward upcoming vowel F2/F3
        const rawLocus = spec.locus
            ? scaleLocusTuple(spec.locus)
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
        const prevEndF0 = prevEndSt !== null ? f0FromSt(prevEndSt) : f0Start;
        const baseRoleAv = evalMandarinSyllableBaseAv(tok, synInfo);
        const evalSylSubglottalAt = (uRh) => {
            if (!isConnectedPhrase || isToneDrill) {
                return { avPeak: baseRoleAv, effortTiltDb: 0.0, breathTailU: 0.0 };
            }
            const uPhr = tokPhraseLen > 1 ? clamp((sylIdxInPhrase + uRh) / tokPhraseLen, 0.0, 1.0) : 0.5;
            const arch = evalMandarinSubglottalArch(uPhr, tokInQuestion, tokIsCommaCont);
            if (isNeutral) {
                const neuAv = clamp(baseRoleAv * (0.94 + 0.08 * arch), 0.64, 0.73);
                const tailU = !tokInQuestion && uPhr > 0.70 ? cosSmooth((uPhr - 0.70) / 0.30) : 0.0;
                return { avPeak: neuAv, effortTiltDb: 0.85 * tailU, breathTailU: tailU };
            }
            const effT = tokSurfaceTone === 40 ? 4 : tokSurfaceTone;
            const t4Crest = effT === 4 ? 1.0 + 0.06 * Math.exp(-Math.pow((uRh - 0.14) / 0.22, 2.0)) : 1.0;
            const instAv = clamp(baseRoleAv * arch * t4Crest, 0.48, 1.06);
            const effortDb = 20.0 * Math.log10(Math.max(0.55, instAv / 0.90));
            const rawTailU = !tokInQuestion && uPhr > 0.70 ? cosSmooth((uPhr - 0.70) / 0.30) : 0.0;
            const highCrestGate = effT === 4 ? clamp((uRh - 0.26) / 0.54, 0.0, 1.0) : 1.0;
            const tailU = rawTailU * highCrestGate;
            const rawEffortTilt = -0.72 * effortDb + 0.85 * tailU;
            const effortTilt = rawEffortTilt > 0.0
                ? clamp(rawEffortTilt * highCrestGate, -0.90, 1.95)
                : clamp(rawEffortTilt, -0.90, 1.95);
            return { avPeak: instAv, effortTiltDb: effortTilt, breathTailU: tailU };
        };
        const onsetSubglottal = evalSylSubglottalAt(0.0);
        const onsetTiltTarget = computeMandarinVowelTiltDb(tokSurfaceTone, 0.0, toneStart.st, tok.footRole, isConnectedPhrase && !isToneDrill, hasNextInPhrase, tokInQuestion, onsetSubglottal.effortTiltDb);
        let tSylAudibleStart = cursor;
        let tVoicingOnset = cursor;
        let onsetF0Boost = 1.0;
        const openGlotBw1 = (gender === 'male' ? 198.0 : 218.0) * profile.bwScale[0];
        const openGlotBw2 = (gender === 'male' ? 148.0 : 165.0) * profile.bwScale[1];
        let handoffVowelFrac = 0.0;
        let onsetAhCarry = 0.0;
        const hasPrevSylInPhrase = tokIdx > 0 && tokens[tokIdx - 1]?.kind === 'syllable';
        const anchorSilenceBefore = (tOnset, formants) => {
            if (!prevEndedVoiced) {
                pushKnot(Math.max(0.002, tOnset - 0.004), {
                    f0: f0Start,
                    av: 0.0,
                    ah: 0.0,
                    rd: spec.onsetRd,
                    tiltDb: onsetTiltTarget,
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
            const clDur = scaleConsDur((spec.closureSec ?? 0.046) * (isConnectedPhrase && !tokIsPhraseInitial ? 0.88 : 1.0));
            const burstDur = scaleDur(spec.burstSec ?? 0.008);
            const votBase1x = clamp((spec.votSec ?? 0.018) * consDurMul, 0.014, 0.026);
            const votDur = speed === 1.0 ? votBase1x : Math.max(0.005, votBase1x * consSpeedScale);
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + votDur;
            handoffVowelFrac = 0.28;
            onsetAhCarry = 0.025 * consAmpMul;
            stopClosures.push({ start: tClStart, end: tRel });
            pushKnot(tClStart + 0.002, {
                f0: hasPrevSylInPhrase ? 0.55 * prevEndF0 + 0.45 * f0Start : f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.85,
                bw2: openGlotBw2 * 0.88,
                formants: hasPrevSylInPhrase
                    ? blendFormants(prevFormants, locusForm, 0.14)
                    : blendFormants(locusForm, firstVForm, 0.04),
            });
            pushKnot(tClStart + clDur * 0.52, {
                f0: f0Start * 1.01,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.88,
                bw2: openGlotBw2 * 0.90,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.12),
            });
            pushKnot(tRel + burstDur * 0.75, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: 0.20 * consAmpMul,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.18),
            });
            pushKnot(tVoi - 0.002, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: 0.07 * consAmpMul,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.84,
                bw2: openGlotBw2 * 0.86,
                formants: blendFormants(locusForm, firstVForm, 0.28),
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
                ampRel: (spec.burstAmp ?? 0.45) * voicelessConsAmpMul,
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
            const fricDur = fricSecRaw > 0 ? scaleConsDur(fricSecRaw) : 0;
            const aspBase1x = Math.max(isConnectedPhrase ? 0.022 : 0.015, Math.max(0.003, (spec.aspSec ?? 0.048) * consDurMul) + votBiasSec);
            const aspDur = speed === 1.0 ? aspBase1x : Math.max(0.008, aspBase1x * consSpeedScale);
            const ahLevel = (spec.ahLevel ?? 0.72) * consAmpMul;
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + burstDur + fricDur + aspDur;
            stopClosures.push({ start: tClStart, end: tRel });
            pushKnot(tClStart + 0.002, {
                f0: hasPrevSylInPhrase ? 0.55 * prevEndF0 + 0.45 * f0Start : f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.86,
                bw2: openGlotBw2 * 0.88,
                formants: hasPrevSylInPhrase
                    ? blendFormants(prevFormants, locusForm, 0.14)
                    : blendFormants(locusForm, firstVForm, 0.04),
            });
            pushKnot(tClStart + clDur * 0.52, {
                f0: f0Start * 1.012,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.92,
                bw2: openGlotBw2 * 0.92,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Start * 1.025,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.14),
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
                ampRel: (spec.burstAmp ?? 0.48) * voicelessConsAmpMul,
                attackMs: 0.85,
            });
            if (fricDur > 0.002 && (spec.fricAmp ?? 0) > 0) {
                consonants.push({
                    start: tRel + burstDur * 0.45,
                    end: tRel + burstDur + fricDur + 0.008 * Math.min(1.0, consSpeedScale),
                    kind: 'affricate',
                    bpLow: specBp[0] * consFreqScale,
                    bpHigh: specBp[1] * consFreqScale,
                    peak1: burstPeak1,
                    peak2: burstPeak2,
                    bw1: (spec.bw ? spec.bw[0] : 320) * consFreqScale,
                    bw2: (spec.bw ? spec.bw[1] : 540) * consFreqScale,
                    hpStages: spec.hpStages ?? 1,
                    softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                    ampRel: (spec.fricAmp ?? 0) * voicelessConsAmpMul,
                    attackMs: 2.2,
                    crestFrac: 0.22,
                    endFloor: 0.10,
                });
            }
            const isPalatalizedLabial = iniCode === 'p_i';
            handoffVowelFrac = isPalatalizedLabial ? 0.48 : 0.62;
            onsetAhCarry = ahLevel * 0.24;
            const tAspMid = tRel + (tVoi - tRel) * 0.48;
            pushKnot(tRel + burstDur * 0.65, {
                f0: f0Start * 1.025,
                av: 0.0,
                ah: ahLevel,
                rd: 1.44,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.20),
            });
            pushKnot(tAspMid, {
                f0: f0Start * 1.022,
                av: 0.0,
                ah: ahLevel * 0.90,
                rd: 1.38,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, isPalatalizedLabial ? 0.34 : 0.44),
            });
            pushKnot(tVoi - 0.0025, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: ahLevel * 0.46,
                rd: 1.24,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.88,
                bw2: openGlotBw2 * 0.90,
                formants: blendFormants(locusForm, firstVForm, handoffVowelFrac),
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
            const clBase1x = Math.max(isConnectedPhrase && !tokIsPhraseInitial ? 0.041 : 0.046, Math.max(0.003, (spec.closureSec ?? 0.047) * (isConnectedPhrase && !tokIsPhraseInitial ? 0.90 : 1.0)));
            const burstBase1x = clamp(Math.max(0.003, spec.burstSec ?? 0.006), 0.0048, 0.0072);
            const fricBase1x = clamp(Math.max(0.003, (spec.fricSec ?? 0.029) * (isConnectedPhrase && !tokIsPhraseInitial ? 0.92 : 1.0)) +
                votBiasSec * 0.30, 0.023, 0.035);
            const clDur = speed === 1.0 ? clBase1x : Math.max(0.012, clBase1x * consSpeedScale);
            const burstDur = speed === 1.0 ? burstBase1x : Math.max(0.0025, burstBase1x * consSpeedScale);
            const fricDur = speed === 1.0 ? fricBase1x : Math.max(0.009, fricBase1x * consSpeedScale);
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + burstDur + fricDur;
            const isRetroAff = spec.label === 'zh';
            const isPalAff = spec.label === 'j';
            const bLo = (isRetroAff ? 2350 : isPalAff ? 3100 : 3900) * consFreqScale;
            const bHi = (isRetroAff ? 6900 : isPalAff ? 8500 : 9900) * consFreqScale;
            const bP1 = (isRetroAff ? 3580 : isPalAff ? 4550 : 5350) * consFreqScale;
            const bP2 = (isRetroAff ? 5400 : isPalAff ? 6650 : 7950) * consFreqScale;
            handoffVowelFrac = 0.36;
            onsetAhCarry = 0.025 * consAmpMul;
            stopClosures.push({ start: tClStart, end: tRel });
            pushKnot(tClStart + 0.002, {
                f0: hasPrevSylInPhrase ? 0.55 * prevEndF0 + 0.45 * f0Start : f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.88,
                bw2: openGlotBw2 * 0.90,
                formants: hasPrevSylInPhrase
                    ? blendFormants(prevFormants, locusForm, 0.14)
                    : blendFormants(locusForm, firstVForm, 0.04),
            });
            pushKnot(tClStart + clDur * 0.52, {
                f0: f0Start * 1.01,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.12),
            });
            pushKnot(Math.min(tVoi - 0.004, Math.max(tRel + 0.003 * Math.min(1.0, consSpeedScale), tVoi - 0.010 * Math.min(1.0, consSpeedScale))), {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: 0.12 * consAmpMul,
                rd: 1.12,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.24),
            });
            pushKnot(tVoi - 0.002, {
                f0: f0Start * 1.02,
                av: 0.0,
                ah: 0.08 * consAmpMul,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.86,
                bw2: openGlotBw2 * 0.88,
                formants: blendFormants(locusForm, firstVForm, handoffVowelFrac),
            });
            consonants.push({
                start: tRel,
                end: tRel + burstDur,
                kind: 'burst',
                bpLow: bLo,
                bpHigh: bHi,
                peak1: bP1,
                peak2: bP2,
                bw1: 420 * consFreqScale,
                bw2: 680 * consFreqScale,
                hpStages: 2,
                softLpHz: (isRetroAff ? 7200 : isPalAff ? 8900 : 10500) * consFreqScale,
                stepMix: 0.44,
                burstPeakMul: 2.05,
                ampRel: (spec.burstAmp ?? 0.54) * voicelessConsAmpMul,
                attackMs: 0.45,
            });
            consonants.push({
                start: tRel + burstDur * 0.35,
                end: tVoi + 0.003 * Math.min(1.0, consSpeedScale),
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
                glideStart: 0.30,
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
                ampRel: (spec.fricAmp ?? 0.15) * voicelessConsAmpMul,
                attackMs: 0.65,
                crestFrac: 0.20,
                endFloor: 0.06,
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
            const clBase1x = Math.max(isConnectedPhrase && !tokIsPhraseInitial ? 0.042 : 0.048, Math.max(0.003, (spec.closureSec ?? 0.048) * (isConnectedPhrase && !tokIsPhraseInitial ? 0.90 : 1.0)));
            const burstBase1x = clamp(Math.max(0.003, spec.burstSec ?? 0.0068), 0.0055, 0.0080);
            const fricBase1x = clamp(Math.max(0.003, (spec.fricSec ?? 0.032) * (isConnectedPhrase && !tokIsPhraseInitial ? 0.92 : 1.0)), 0.025, 0.048);
            const aspBase1x = clamp(Math.max(0.003, (spec.aspSec ?? 0.048) * (isConnectedPhrase && !tokIsPhraseInitial ? 0.92 : 1.0)) +
                votBiasSec, 0.032, 0.060);
            const clDur = speed === 1.0 ? clBase1x : Math.max(0.012, clBase1x * consSpeedScale);
            const burstDur = speed === 1.0 ? burstBase1x : Math.max(0.0025, burstBase1x * consSpeedScale);
            const fricDur = speed === 1.0 ? fricBase1x : Math.max(0.010, fricBase1x * consSpeedScale);
            const aspDur = speed === 1.0 ? aspBase1x : Math.max(0.011, aspBase1x * consSpeedScale);
            const ahLevel = spec.ahLevel ?? 0.74;
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tFricEnd = tRel + burstDur + fricDur;
            const tVoi = tFricEnd + aspDur;
            const isRetroAff = spec.label === 'ch';
            const isPalAff = spec.label === 'q';
            const bLo = (isRetroAff ? 2350 : isPalAff ? 3100 : 3900) * consFreqScale;
            const bHi = (isRetroAff ? 6900 : isPalAff ? 8500 : 9900) * consFreqScale;
            const bP1 = (isRetroAff ? 3580 : isPalAff ? 4550 : 5350) * consFreqScale;
            const bP2 = (isRetroAff ? 5400 : isPalAff ? 6650 : 7950) * consFreqScale;
            handoffVowelFrac = 0.84;
            onsetAhCarry = ahLevel * 0.20 * consAmpMul;
            stopClosures.push({ start: tClStart, end: tRel });
            pushKnot(tClStart + 0.002, {
                f0: hasPrevSylInPhrase ? 0.55 * prevEndF0 + 0.45 * f0Start : f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.88,
                bw2: openGlotBw2 * 0.90,
                formants: hasPrevSylInPhrase
                    ? blendFormants(prevFormants, locusForm, 0.14)
                    : blendFormants(locusForm, firstVForm, 0.04),
            });
            pushKnot(tClStart + clDur * 0.52, {
                f0: f0Start * 1.012,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Start * 1.026,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.12),
            });
            pushKnot(tRel + (burstDur + fricDur) * 0.55, {
                f0: f0Start * 1.024,
                av: 0.0,
                ah: ahLevel * 0.24 * consAmpMul,
                rd: 1.38,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.30),
            });
            pushKnot(tFricEnd, {
                f0: f0Start * 1.022,
                av: 0.0,
                ah: ahLevel * consAmpMul,
                rd: 1.46,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.56),
            });
            pushKnot(tFricEnd + aspDur * 0.55, {
                f0: f0Start * 1.020,
                av: 0.0,
                ah: ahLevel * 0.88 * consAmpMul,
                rd: 1.42,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.74),
            });
            pushKnot(tVoi - 0.0025, {
                f0: f0Start * 1.018,
                av: 0.0,
                ah: ahLevel * 0.44 * consAmpMul,
                rd: 1.24,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.88,
                bw2: openGlotBw2 * 0.90,
                formants: blendFormants(locusForm, firstVForm, handoffVowelFrac),
            });
            consonants.push({
                start: tRel,
                end: tRel + burstDur,
                kind: 'burst',
                bpLow: bLo,
                bpHigh: bHi,
                peak1: bP1,
                peak2: bP2,
                bw1: 420 * consFreqScale,
                bw2: 680 * consFreqScale,
                hpStages: 2,
                softLpHz: (isRetroAff ? 7300 : isPalAff ? 9000 : 10600) * consFreqScale,
                stepMix: 0.46,
                burstPeakMul: 2.15,
                ampRel: (spec.burstAmp ?? 0.58) * voicelessConsAmpMul,
                attackMs: 0.45,
            });
            consonants.push({
                start: tRel + burstDur * 0.35,
                end: tFricEnd + 0.005 * Math.min(1.0, consSpeedScale),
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
                glideStart: 0.25,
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
                ampRel: (spec.fricAmp ?? 0.18) * voicelessConsAmpMul,
                attackMs: 0.65,
                crestFrac: 0.20,
                endFloor: 0.08,
            });
            const isDentalAff = spec.label === 'c';
            const aspF2 = isDentalAff
                ? clamp(Math.max(firstVForm[1], 1880 * consFreqScale), 1650 * consFreqScale, 3100 * consFreqScale)
                : clamp(firstVForm[1], 720 * consFreqScale, 2950 * consFreqScale);
            const aspF3 = isDentalAff
                ? clamp(Math.max(firstVForm[2], 3200 * consFreqScale), 2800 * consFreqScale, 4400 * consFreqScale)
                : clamp(firstVForm[2], 1850 * consFreqScale, 3950 * consFreqScale);
            consonants.push({
                start: tFricEnd - 0.004 * Math.min(1.0, consSpeedScale),
                end: tVoi + 0.004 * Math.min(1.0, consSpeedScale),
                kind: 'fricative',
                useJetModel: false,
                bpLow: clamp(aspF2 * (isDentalAff ? 0.85 : 0.62), (isDentalAff ? 1550 : 500) * consFreqScale, 2400 * consFreqScale),
                bpHigh: clamp(aspF3 * 1.28, (isDentalAff ? 4200 : 2550) * consFreqScale, 6800 * consFreqScale),
                peak1: aspF2,
                peak2: aspF3,
                bw1: 430 * consFreqScale,
                bw2: 710 * consFreqScale,
                hpStages: isDentalAff ? 2 : 1,
                lpStages: 2,
                softLpHz: (isDentalAff ? 7200 : isPalAff ? 5800 : 4900) * consFreqScale,
                ampRel: (isDentalAff ? 0.105 : 0.165) * voicelessConsAmpMul,
                attackMs: 5.5 * Math.min(1.0, consSpeedScale),
                releaseMs: 15 * Math.min(1.0, consSpeedScale),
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
            const fricBase1x = isSibFric
                ? Math.max(isNeutral ? 0.062 : 0.088, (spec.fricSec ?? 0.108) * consDurMul)
                : Math.max(0.003, (spec.fricSec ?? 0.088) * consDurMul);
            const fricDur = speed === 1.0 ? fricBase1x : Math.max(0.016, fricBase1x * consSpeedScale);
            const tStart = cursor;
            const tEnd = tStart + fricDur;
            const ahRel = spec.ahRelease ?? 0.10;
            handoffVowelFrac = isSibFric ? 0.42 : 0.36;
            onsetAhCarry = (isSibFric ? 0.035 : ahRel * 0.36) * consAmpMul;
            anchorSilenceBefore(tStart, locusForm);
            pushKnot(tStart + 0.003 * Math.min(1.0, consSpeedScale), {
                f0: hasPrevSylInPhrase ? 0.58 * prevEndF0 + 0.42 * f0Start : f0Start,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.90,
                bw2: openGlotBw2 * 0.90,
                formants: hasPrevSylInPhrase
                    ? blendFormants(prevFormants, locusForm, 0.16)
                    : blendFormants(locusForm, firstVForm, 0.06),
            });
            pushKnot(tStart + fricDur * 0.44, {
                f0: f0Start * 1.008,
                av: 0.0,
                ah: (isSibFric ? 0.06 : 0.0) * consAmpMul,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1,
                bw2: openGlotBw2,
                formants: blendFormants(locusForm, firstVForm, 0.18),
            });
            if (isSibFric) {
                pushKnot(Math.min(tEnd - 0.004, Math.max(tStart + fricDur * 0.68, tEnd - 0.016 * Math.min(1.0, consSpeedScale))), {
                    f0: f0Start * 1.012,
                    av: 0.0,
                    ah: 0.10 * consAmpMul,
                    rd: 1.16,
                    tiltDb: onsetTiltTarget,
                    bw1: openGlotBw1,
                    bw2: openGlotBw2,
                    formants: blendFormants(locusForm, firstVForm, 0.30),
                });
            }
            else {
                pushKnot(Math.min(tEnd - 0.004, Math.max(tStart + fricDur * 0.68, tEnd - 0.014 * Math.min(1.0, consSpeedScale))), {
                    f0: f0Start * 1.01,
                    av: 0.0,
                    ah: 0.0,
                    rd: spec.onsetRd,
                    tiltDb: onsetTiltTarget,
                    bw1: openGlotBw1,
                    bw2: openGlotBw2,
                    formants: blendFormants(locusForm, firstVForm, 0.26),
                });
            }
            pushKnot(tEnd - 0.0025, {
                f0: f0Start * 1.018,
                av: 0.0,
                ah: isSibFric ? 0.08 * consAmpMul : ahRel * consAmpMul,
                rd: spec.onsetRd,
                tiltDb: onsetTiltTarget,
                bw1: openGlotBw1 * 0.88,
                bw2: openGlotBw2 * 0.90,
                formants: blendFormants(locusForm, firstVForm, handoffVowelFrac),
            });
            const preOverlap = isSibFric && prevEndedVoiced ? 0.010 * Math.min(1.0, consSpeedScale) : 0.0;
            const envScale = Math.min(1.0, consSpeedScale);
            consonants.push({
                start: Math.max(0.0, tStart - preOverlap),
                end: tEnd + (isSibFric ? 0.008 : 0.007) * envScale,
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
                glideStart: 0.48,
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
                ampRel: (spec.fricAmp ?? 0.12) * voicelessConsAmpMul,
                attackMs: (isSibFric ? (prevEndedVoiced ? 34 : 45) : isLabiodental ? 22 : 18) * envScale,
                releaseMs: (isSibFric ? 18 : isLabiodental ? 18 : 15) * envScale,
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
            const fricDur = scaleConsDur(spec.fricSec ?? 0.070);
            const ahLevel = (spec.ahLevel ?? 0.56) * consAmpMul;
            const tStart = cursor;
            const tEnd = tStart + fricDur;
            const intervocalic = prevEndedVoiced;
            const envScale = Math.min(1.0, consSpeedScale);
            anchorSilenceBefore(tStart, locusForm);
            if (intervocalic) {
                landmarks.push(tStart);
                pushKnot(tStart + 0.005 * envScale, {
                    f0: 0.65 * prevEndF0 + 0.35 * f0Start,
                    av: 0.12,
                    ah: ahLevel * 0.70,
                    rd: 1.38,
                    tiltDb: onsetTiltTarget + 1.5,
                    formants: blendFormants(prevFormants, locusForm, 0.72),
                });
                pushKnot(tStart + fricDur * 0.52, {
                    f0: f0Start,
                    av: 0.05,
                    ah: ahLevel * 0.85,
                    rd: 1.44,
                    tiltDb: onsetTiltTarget + 1.2,
                    formants: blendFormants(locusForm, firstVForm, 0.40),
                });
                pushKnot(tEnd - 0.004 * envScale, {
                    f0: f0Start * 1.006,
                    av: 0.16,
                    ah: ahLevel * 0.52,
                    rd: 1.24,
                    tiltDb: onsetTiltTarget,
                    formants: blendFormants(locusForm, firstVForm, 0.68),
                });
            }
            else {
                pushKnot(tStart + 0.007 * envScale, {
                    f0: f0Start,
                    av: 0.0,
                    ah: ahLevel * 0.80,
                    rd: 1.40,
                    tiltDb: onsetTiltTarget,
                    formants: locusForm,
                });
                pushKnot(tStart + fricDur * 0.52, {
                    f0: f0Start,
                    av: 0.0,
                    ah: ahLevel * 0.94,
                    rd: 1.36,
                    tiltDb: onsetTiltTarget,
                    formants: blendFormants(locusForm, firstVForm, 0.34),
                });
                pushKnot(tEnd - 0.004 * envScale, {
                    f0: f0Start * 1.008,
                    av: 0.0,
                    ah: ahLevel * 0.58,
                    rd: 1.22,
                    tiltDb: onsetTiltTarget,
                    formants: blendFormants(locusForm, firstVForm, 0.62),
                });
                landmarks.push(tStart);
            }
            consonants.push({
                start: tStart,
                end: tEnd + 0.005 * envScale,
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
                ampRel: (spec.fricAmp ?? 0.14) * voicelessConsAmpMul * (intervocalic ? 0.84 : 1.0),
                attackMs: 22 * envScale,
                releaseMs: 20 * envScale,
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
            handoffVowelFrac = intervocalic ? 0.68 : 0.62;
            onsetAhCarry = ahLevel * 0.18;
            tSylAudibleStart = tStart;
            tVoicingOnset = tEnd;
            onsetF0Boost = 1.008;
        }
        else if (spec.type === 'nasal') {
            const nasalHoldMul = isNeutral
                ? (tokInitial === 'n' ? 0.78 : 0.56)
                : isConnectedPhrase
                    ? tokIsPhraseInitial
                        ? 0.88
                        : 0.76
                    : tokIsPhraseInitial
                        ? 1.04
                        : 0.94;
            const holdDur = scaleDur((spec.holdSec ?? 0.074) * nasalHoldMul);
            const holdAv = spec.holdAv ?? 0.70;
            const wNas = spec.wNas ?? 0.84;
            const tStart = cursor;
            const tRel = tStart + holdDur;
            const nz = (spec.nasZeroHz ?? 1480) * consFreqScale;
            const sonScale = isNeutral ? 0.85 : 1.0;
            const sonTilt = isNeutral ? 3.5 : Math.max(0.8, onsetTiltTarget + 1.8);
            anchorSilenceBefore(tStart, locusForm);
            const startNasAv = prevEndedVoiced && prevEndAv > 0.2
                ? clamp(0.45 * prevEndAv + 0.55 * holdAv * sonScale, 0.58, 0.76)
                : holdAv * sonScale * 0.84;
            pushKnot(tStart + 0.004 * Math.min(1.0, consSpeedScale), {
                f0: prevEndedVoiced ? 0.55 * prevEndF0 + 0.45 * f0Start : f0Start * 0.992,
                av: startNasAv,
                rd: baseRd + 0.08,
                tiltDb: sonTilt,
                wNas,
                nasZeroHz: nz,
                formants: hasPrevSylInPhrase ? blendFormants(prevFormants, locusForm, 0.24) : locusForm,
            });
            pushKnot(tStart + holdDur * 0.52, {
                f0: f0Start * 0.996,
                av: holdAv * sonScale * 1.02,
                rd: baseRd + 0.05,
                tiltDb: sonTilt,
                wNas,
                nasZeroHz: nz,
                formants: locusForm,
            });
            pushKnot(tRel - 0.004 * Math.min(1.0, consSpeedScale), {
                f0: f0Start * 0.999,
                av: holdAv * sonScale,
                rd: baseRd + 0.03,
                tiltDb: 0.5 * (sonTilt + onsetTiltTarget),
                wNas: wNas * 0.76,
                nasZeroHz: nz,
                formants: blendFormants(locusForm, firstVForm, 0.28),
            });
            if (!prevEndedVoiced)
                landmarks.push(tStart);
            landmarks.push(tRel);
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
            const holdDur = scaleConsDur(spec.holdSec ?? 0.064);
            const holdAv = spec.holdAv ?? 0.56;
            const wLat = spec.wLat ?? 0.88;
            const tStart = cursor;
            const tRel = tStart + holdDur;
            const sonScale = isNeutral ? 0.84 : 1.0;
            const latTilt = isNeutral ? 3.4 : Math.max(0.5, onsetTiltTarget + 1.2);
            anchorSilenceBefore(tStart, locusForm);
            pushKnot(tStart + 0.005 * Math.min(1.0, consSpeedScale), {
                f0: prevEndedVoiced ? 0.55 * prevEndF0 + 0.45 * f0Start : f0Start * 0.994,
                av: prevEndedVoiced && prevEndAv > 0.2
                    ? clamp(0.40 * prevEndAv + 0.60 * holdAv * sonScale, 0.48, 0.68)
                    : holdAv * sonScale,
                rd: baseRd + 0.06,
                tiltDb: latTilt,
                wLat,
                formants: hasPrevSylInPhrase ? blendFormants(prevFormants, locusForm, 0.24) : locusForm,
            });
            pushKnot(tRel - 0.004 * Math.min(1.0, consSpeedScale), {
                f0: f0Start,
                av: holdAv * sonScale * 1.05,
                rd: baseRd + 0.03,
                tiltDb: 0.5 * (latTilt + onsetTiltTarget),
                wLat: wLat * 0.88,
                formants: blendFormants(locusForm, firstVForm, 0.22),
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
            const holdDur = scaleConsDur(spec.holdSec ?? 0.062);
            const holdAv = spec.holdAv ?? 0.74;
            const tStart = cursor;
            const tRel = tStart + holdDur;
            const sonScale = isNeutral ? 0.84 : 1.0;
            const envScale = Math.min(1.0, consSpeedScale);
            const rTilt = isNeutral ? 3.4 : Math.max(0.4, onsetTiltTarget + 1.0);
            const rLocus = [
                locusForm[0],
                0.88 * locusForm[1] + 0.12 * Math.max(locusForm[1], firstVForm[1]),
                locusForm[2],
                locusForm[3],
            ];
            anchorSilenceBefore(tStart, rLocus);
            pushKnot(tStart + 0.005 * envScale, {
                f0: prevEndedVoiced ? 0.55 * prevEndF0 + 0.45 * f0Start : f0Start * 0.994,
                av: holdAv * sonScale,
                ah: spec.ahLevel ?? 0.04,
                rd: baseRd + 0.06,
                tiltDb: rTilt,
                wNas: 0.0,
                voicedStop: 0.28,
                formants: hasPrevSylInPhrase ? blendFormants(prevFormants, rLocus, 0.24) : rLocus,
            });
            pushKnot(tStart + holdDur * 0.55, {
                f0: f0Start * 0.996,
                av: holdAv * sonScale * 0.96,
                ah: spec.ahLevel ?? 0.04,
                rd: baseRd + 0.05,
                tiltDb: rTilt,
                wNas: 0.0,
                voicedStop: 0.24,
                formants: rLocus,
            });
            pushKnot(tRel - 0.003 * envScale, {
                f0: f0Start,
                av: holdAv * sonScale * 1.18,
                ah: (spec.ahLevel ?? 0.04) * 0.45,
                rd: baseRd + 0.02,
                tiltDb: onsetTiltTarget,
                wNas: 0.0,
                voicedStop: 0.0,
                formants: blendFormants(rLocus, firstVForm, 0.28),
            });
            const rTailOverlap = (tokFinal === 'i' ? 0.020 : 0.015) * envScale;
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
                attackMs: 20 * envScale,
                releaseMs: 26 * envScale,
            });
            if (!prevEndedVoiced)
                landmarks.push(tStart);
            landmarks.push(tRel);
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
            const baseHoldSec = spec.holdSec ?? 0.042;
            const rawGlideSec = prevEndedVoiced
                ? isHomorganic
                    ? 0.034
                    : 0.026
                : isHomorganic
                    ? baseHoldSec * 0.88
                    : 0.034;
            const holdDur = prevEndedVoiced ? scaleConsDur(rawGlideSec) : scaleDur(rawGlideSec);
            const tStart = cursor;
            const tRel = tStart + holdDur;
            const targetGlideAv = isNeutral ? 0.66 : spec.holdAv ?? 0.76;
            const glideTilt = isNeutral ? 3.3 : onsetTiltTarget + 0.4;
            if (prevEndedVoiced) {
                const entryAv = clamp(prevEndAv > 0.2 ? prevEndAv : 0.72, 0.68, 0.80);
                const midAv = clamp(0.45 * entryAv + 0.55 * targetGlideAv, 0.71, 0.81);
                const exitAv = clamp(isNeutral ? 0.66 : 0.79, 0.66, 0.82);
                pushKnot(tStart + holdDur * 0.24, {
                    f0: 0.70 * prevEndF0 + 0.30 * f0Start,
                    av: entryAv,
                    rd: baseRd + 0.03,
                    tiltDb: glideTilt,
                    wNas: prevHadNasalCoda ? 0.08 : 0.0,
                    formants: blendFormants(prevFormants, locusForm, cosSmooth(0.52)),
                });
                pushKnot(tStart + holdDur * 0.60, {
                    f0: 0.34 * prevEndF0 + 0.66 * f0Start,
                    av: midAv,
                    rd: baseRd + 0.02,
                    tiltDb: glideTilt,
                    wNas: 0.0,
                    formants: blendFormants(prevFormants, locusForm, cosSmooth(0.90)),
                });
                pushKnot(tRel - 0.002 * Math.min(1.0, consSpeedScale), {
                    f0: f0Start,
                    av: exitAv,
                    rd: baseRd + 0.02,
                    tiltDb: onsetTiltTarget,
                    wNas: 0.0,
                    formants: blendFormants(locusForm, firstVForm, 0.44),
                });
            }
            else {
                anchorSilenceBefore(tStart, locusForm);
                pushKnot(tStart + 0.004 * Math.min(1.0, consSpeedScale), {
                    f0: f0Start * 0.996,
                    av: isNeutral ? 0.45 : 0.55,
                    rd: baseRd + 0.08,
                    tiltDb: glideTilt,
                    wNas: 0.0,
                    formants: locusForm,
                });
                pushKnot(tStart + holdDur * 0.50, {
                    f0: f0Start * 0.998,
                    av: targetGlideAv * 0.95,
                    rd: baseRd + 0.04,
                    tiltDb: glideTilt,
                    wNas: 0.0,
                    formants: blendFormants(locusForm, firstVForm, 0.18),
                });
                pushKnot(tRel - 0.003 * Math.min(1.0, consSpeedScale), {
                    f0: f0Start,
                    av: isNeutral ? 0.65 : 0.78,
                    rd: baseRd + 0.02,
                    tiltDb: onsetTiltTarget,
                    wNas: 0.0,
                    formants: blendFormants(locusForm, firstVForm, 0.42),
                });
                landmarks.push(tStart);
            }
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
            if (prevEndedVoiced) {
                tSylAudibleStart = cursor;
                tVoicingOnset = cursor;
            }
            else {
                const tVoi = cursor + (speed === 1.0 ? 0.008 : 0.008 * Math.min(1.0, consSpeedScale));
                anchorSilenceBefore(tVoi, firstVForm);
                landmarks.push(tVoi);
                tSylAudibleStart = tVoi;
                tVoicingOnset = tVoi;
            }
        }
        // ---------------------------------------------------------------------
        // B. Vowel Nucleus / Continuous Diphthong Trajectory + Locus Transitions
        // ---------------------------------------------------------------------
        const tRhymeEnd = tVoicingOnset + rhymeDur;
        let codaDur = 0.0;
        if (coda) {
            if (isNeutral) {
                codaDur = clamp(rhymeDur * 0.22, 0.026 / speed, 0.034 / speed);
            }
            else if (isConnectedPhrase && !tokIsPhraseFinal) {
                const codaFrac = coda === 'ng' ? 0.34 : 0.30;
                const codaMin = coda === 'ng' ? 0.050 : 0.044;
                codaDur = Math.max(codaMin / speed, rhymeDur * codaFrac);
            }
            else {
                const codaFrac = coda === 'ng' ? 0.36 : 0.32;
                const codaMin = coda === 'ng' ? 0.072 : 0.062;
                codaDur = Math.max(codaMin / speed, rhymeDur * codaFrac);
            }
            codaDur = Math.min(codaDur, rhymeDur - Math.max(0.032, 0.055 / speed));
        }
        const tVowelEnd = tRhymeEnd - codaDur;
        const vowelDur = Math.max(0.032, tVowelEnd - tVoicingOnset);
        let fixedTotal = 0.0;
        let flexWeight = 0.0;
        for (const sg of segs) {
            if (sg.fixedSec)
                fixedTotal += Math.min(sg.fixedSec / speed, vowelDur * (isOpenCompoundNeutral ? 0.20 : 0.32));
            else
                flexWeight += sg.w;
        }
        const remDur = Math.max(0.02, vowelDur - fixedTotal);
        const segIntervals = [];
        let vCursor = tVoicingOnset;
        for (let sIdx = 0; sIdx < segs.length; sIdx++) {
            const sg = segs[sIdx];
            const dur = sg.fixedSec
                ? Math.min(sg.fixedSec / speed, vowelDur * (isOpenCompoundNeutral ? 0.20 : 0.32))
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
        const locusWeight = handoffVowelFrac > 0.01 ? clamp(1.0 - handoffVowelFrac, 0.08, 0.72) : (spec.locusWeight ?? 0.55);
        const transDur = Math.min(vowelDur * (isOpenCompoundNeutral ? 0.28 : 0.44), scaleDur((spec.transSec ?? 0.036) * (isOpenCompoundNeutral ? 0.62 : 1.0)));
        const zeroCarryDur = !tokInitial && prevEndedVoiced ? Math.min(vowelDur * 0.46, 0.038 / speed) : 0.0;
        const anticDur = !coda && nextLocusForm
            ? Math.min(vowelDur * (nextIsGlideOrHighZero ? 0.38 : 0.28), (nextIsGlideOrHighZero ? 0.044 : 0.034) / speed)
            : 0.0;
        const codaTargetForm = coda
            ? getVowelFormants(coda === 'ng' ? 'ng_coda' : 'n_coda', false)
            : null;
        const isHighFrontN = coda === 'n' && (tokFinal === 'in' || tokFinal === 'vn');
        const schwaLiftF1 = isHighFrontN ? (gender === 'male' ? 48.0 : 56.0) * invVt * pF1 : 0.0;
        // Lindblom conversational hypo-articulation on fast non-focal weak/bridge syllables in connected clauses
        const isFastConversationalBridge = tokPhraseLen >= 5 &&
            !isToneDrill &&
            !tokIsPhraseInitial &&
            !tokIsPhraseFinal &&
            (synInfo?.senseBoundaryStrength ?? 0) === 0;
        const hypoFormantPull = isFastConversationalBridge
            ? synInfo?.isLightBridgeFunc || isNeutral
                ? 0.16
                : synInfo?.isVerbBridgeBeforeBoundary
                    ? 0.12
                    : rhymeBase < 0.130
                        ? 0.09
                        : 0.0
            : 0.0;
        const hypoPitchPull = isFastConversationalBridge
            ? synInfo?.isLightBridgeFunc
                ? 0.22
                : synInfo?.isVerbBridgeBeforeBoundary
                    ? 0.14
                    : 0.0
            : 0.0;
        const neutralSchwaForm = [
            510.0 * locusBaseScale * pF1,
            1480.0 * locusBaseScale * pF2,
            2580.0 * locusBaseScale * pF3,
            3680.0 * locusBaseScale * pF4,
        ];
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
                    return blendFormants(getVowelFormants(segIntervals[i].v), getVowelFormants(segIntervals[i + 1].v), cosSmooth(u));
                }
            }
            return firstVForm;
        };
        const sampleVowelFormantsAt = (t) => {
            let f = sampleBaseVowelAt(t);
            const dtOn = t - tVoicingOnset;
            if (dtOn < transDur && locusWeight > 0.01 && spec.locus) {
                const u = clamp(dtOn / Math.max(1e-4, transDur), 0.0, 1.0);
                const wLocusF1 = locusWeight * Math.pow(1.0 - u, 1.75);
                const wLocusF23 = locusWeight * Math.pow(1.0 - u, 1.35);
                f = [
                    f[0] * (1.0 - wLocusF1) + locusForm[0] * wLocusF1,
                    f[1] * (1.0 - wLocusF23) + locusForm[1] * wLocusF23,
                    f[2] * (1.0 - wLocusF23) + locusForm[2] * wLocusF23,
                    f[3] * (1.0 - wLocusF23) + locusForm[3] * wLocusF23,
                ];
            }
            else if (zeroCarryDur > 0.004 && dtOn < zeroCarryDur) {
                const u = clamp(dtOn / zeroCarryDur, 0.0, 1.0);
                f = blendFormants(prevFormants, f, cosSmooth(u));
            }
            const dtEnd = tVowelEnd - t;
            if (codaTargetForm) {
                const codaTransDur = tokFinal === 'ing'
                    ? Math.min(vowelDur * 0.20, 0.020 / speed)
                    : tokFinal === 'ian' || tokFinal === 'van' || isOpenCompoundNeutral
                        ? Math.min(vowelDur * 0.22, 0.024 / speed)
                        : Math.min(vowelDur * 0.36, 0.045 / speed);
                if (dtEnd < codaTransDur) {
                    const u = 1.0 - clamp(dtEnd / codaTransDur, 0.0, 1.0);
                    const s = cosSmooth(u);
                    const wCoda = 0.38 * s;
                    f = blendFormants(f, codaTargetForm, wCoda);
                    if (schwaLiftF1 > 0.0) {
                        f[0] += schwaLiftF1 * Math.sin(Math.PI * Math.min(1.0, u * 0.85));
                    }
                }
            }
            else if (anticDur > 0.005 && dtEnd < anticDur && nextLocusForm) {
                const u = 1.0 - clamp(dtEnd / anticDur, 0.0, 1.0);
                const wAntic = (nextIsGlideOrHighZero ? 0.38 : 0.28) * cosSmooth(u);
                f = blendFormants(f, nextLocusForm, wAntic);
            }
            if (hypoFormantPull > 0.0) {
                f = [
                    f[0] * (1.0 - hypoFormantPull) + neutralSchwaForm[0] * hypoFormantPull,
                    f[1] * (1.0 - hypoFormantPull) + neutralSchwaForm[1] * hypoFormantPull,
                    f[2] * (1.0 - hypoFormantPull) + neutralSchwaForm[2] * hypoFormantPull,
                    f[3],
                ];
            }
            return f;
        };
        const avPeak = evalSylSubglottalAt(0.45).avPeak;
        const isNasalInitial = spec.type === 'nasal';
        const iniNasZero = isNasalInitial ? (spec.nasZeroHz ?? 1480) * consFreqScale : nasZeroN;
        const hasSenseGroupCaesura = hasNextInPhrase &&
            (synInfo?.senseBoundaryStrength ?? 0) === 2 &&
            nextStartsVoiceless;
        const needsCleanEnd = !hasNextInPhrase || nextStartsVoiceless || hasSenseGroupCaesura;
        const vowelEndRhymeFrac = vowelDur / Math.max(1e-4, rhymeDur);
        const numVKnots = 8;
        for (let k = 0; k <= numVKnots; k++) {
            const frac = k / numVKnots;
            const tK = tVoicingOnset + frac * vowelDur;
            const uRhyme = clamp((tK - tVoicingOnset) / Math.max(1e-4, rhymeDur), 0, 1);
            const subK = evalSylSubglottalAt(uRhyme);
            const avPeakK = subK.avPeak;
            const tc = evalToneContour(tokSurfaceTone, uRhyme, prevTone, tokPhrasePos, tokDownstep, tokIsPhraseFinal, prevEndSt, tokPhraseLen);
            const effRdMod = isNeutral ? 0.06 : clamp(tc.rdMod * 0.62, -0.06, 0.20);
            const dtOnset = tK - tVoicingOnset;
            const microBoost = dtOnset < 0.022 ? 1.0 + (onsetF0Boost - 1.0) * (1.0 - dtOnset / 0.022) : 1.0;
            const anchorSt = prevEndSt !== null ? 0.65 * prevEndSt : 0.0;
            const effSt = hypoPitchPull > 0.0 ? tc.st * (1.0 - hypoPitchPull) + anchorSt * hypoPitchPull : tc.st;
            const f0K = f0FromSt(effSt) * microBoost;
            const carryNasSpan = coda ? 0.015 : isNeutral ? 0.020 : 0.028;
            const carryNas = isNasalInitial && dtOnset < carryNasSpan
                ? (coda ? 0.075 : 0.56) * Math.pow(1.0 - dtOnset / carryNasSpan, 1.8)
                : !tokInitial && prevHadNasalCoda && dtOnset < 0.014
                    ? 0.075 * (1.0 - dtOnset / 0.014)
                    : 0.0;
            const preNasStartRhyme = 0.60;
            const preNas = coda && uRhyme > preNasStartRhyme && vowelEndRhymeFrac > preNasStartRhyme + 0.01
                ? 0.20 * cosSmooth((uRhyme - preNasStartRhyme) / (vowelEndRhymeFrac - preNasStartRhyme))
                : 0.0;
            const wNasK = Math.max(carryNas, preNas);
            const nasZ = carryNas > preNas ? iniNasZero : coda === 'ng' ? nasZeroNg : nasZeroN;
            const isSeamlessVoicedStart = spec.type === 'glide' ||
                spec.type === 'approximant' ||
                spec.type === 'lateral' ||
                (prevEndedVoiced && isHighZeroFinal);
            const rise = 1.0 -
                (isSeamlessVoicedStart ? 0.14 : isNasalInitial ? 0.22 : 0.34) *
                    Math.exp(-frac / (isSeamlessVoicedStart ? 0.16 : 0.14));
            const senseBoundaryRelax = (synInfo?.senseBoundaryStrength ?? 0) >= 2 && frac > 0.55
                ? 1.0 - 0.08 * cosSmooth((frac - 0.55) / 0.45)
                : 1.0;
            const relax = frac > 0.36
                ? 1.0 - (coda ? 0.10 : 0.22) * Math.pow((frac - 0.36) / 0.64, 1.35)
                : 1.0;
            const toneTailDrop = tokSurfaceTone === 4 ? 1.0 - 0.15 * Math.pow(frac, 1.55) : 1.0;
            let avK = avPeakK * rise * relax * toneTailDrop * senseBoundaryRelax;
            let ahK = 0.0;
            let tiltK = computeMandarinVowelTiltDb(tokSurfaceTone, uRhyme, tc.st, tok.footRole, isConnectedPhrase && !isToneDrill, hasNextInPhrase, tokInQuestion, subK.effortTiltDb);
            if (k === 0) {
                if (spec.type === 'glide') {
                    avK = clamp(avPeak * 0.86, 0.66, 0.82);
                }
                else if (isHighZeroFinal && prevEndedVoiced) {
                    avK = clamp(prevEndAv > 0.2 ? prevEndAv : 0.72, 0.68, 0.80);
                }
                else if (!tokInitial && prevEndedVoiced) {
                    avK = clamp(avPeak * 0.56, 0.44, 0.60);
                }
                else if (isNasalInitial) {
                    avK = Math.min(avPeak * 0.86, (spec.holdAv ?? 0.70) * 1.04);
                }
                else if (spec.type === 'approximant' || spec.type === 'lateral') {
                    avK = clamp(avPeak * 0.82, 0.58, 0.80);
                }
                else {
                    const softStart = spec.type === 'glottal_stop' ||
                        spec.type === 'stop_asp' ||
                        spec.type === 'affricate_asp' ||
                        spec.type === 'fricative' ||
                        spec.type === 'glottal_fric';
                    avK = avPeak * (softStart ? dbToGain(-10.5) : dbToGain(-8.0));
                    ahK =
                        onsetAhCarry > 0.0
                            ? onsetAhCarry
                            : spec.type === 'glottal_stop' && !prevEndedVoiced
                                ? 0.015
                                : 0.0;
                }
            }
            else if (k === numVKnots && !coda) {
                if (needsCleanEnd) {
                    const stepSpan = vowelDur / numVKnots;
                    const offSpan = Math.min(hasNextInPhrase ? 0.015 : 0.022, stepSpan * 0.82);
                    const avOff1 = avPeak * dbToGain(-3.5);
                    const avOff2 = avPeak * dbToGain(-11.5);
                    const avOff3 = avPeak * dbToGain(-23.0);
                    pushKnot(tK - offSpan, {
                        f0: f0K,
                        av: avOff1,
                        rd: baseRd + effRdMod + (hasNextInPhrase ? 0.06 : 0.12),
                        ah: 0.0,
                        tiltDb: hasNextInPhrase ? tiltK + 0.8 : Math.max(tiltK, 3.6),
                        wNas: 0.0,
                        nasZeroHz: nasZ,
                        allowNasalBias: true,
                        wLat: 0.0,
                        creak: 0.0,
                        formants: applyHighPitchVowelF1Floor(sampleVowelFormantsAt(tK - offSpan), f0K, avOff1),
                    });
                    pushKnot(tK - offSpan * 0.48, {
                        f0: f0K,
                        av: avOff2,
                        rd: baseRd + effRdMod + (hasNextInPhrase ? 0.09 : 0.16),
                        ah: hasNextInPhrase ? 0.0 : 0.02,
                        tiltDb: hasNextInPhrase ? tiltK + 1.4 : Math.max(tiltK, 4.6),
                        wNas: 0.0,
                        nasZeroHz: nasZ,
                        allowNasalBias: true,
                        wLat: 0.0,
                        creak: 0.0,
                        formants: applyHighPitchVowelF1Floor(sampleVowelFormantsAt(tK - offSpan * 0.48), f0K, avOff2),
                    });
                    pushKnot(tK - offSpan * 0.18, {
                        f0: f0K,
                        av: avOff3,
                        rd: baseRd + effRdMod + (hasNextInPhrase ? 0.12 : 0.19),
                        ah: hasNextInPhrase ? 0.0 : 0.03,
                        tiltDb: hasNextInPhrase ? tiltK + 2.0 : Math.max(tiltK, 5.4),
                        wNas: 0.0,
                        nasZeroHz: nasZ,
                        wLat: 0.0,
                        creak: 0.0,
                        formants: applyHighPitchVowelF1Floor(sampleVowelFormantsAt(tK - offSpan * 0.18), f0K, avOff3),
                    });
                    avK = 0.0;
                    ahK = hasNextInPhrase ? 0.0 : 0.03;
                    tiltK = hasNextInPhrase ? tiltK + 2.2 : Math.max(tiltK, 5.8);
                }
                else if (nextIsGlideOrHighZero) {
                    avK = clamp(avPeak * 0.84, 0.68, 0.80);
                }
                else {
                    avK = clamp(avPeak * 0.72, 0.58, 0.76);
                }
            }
            const f0EffortRd = -0.05 * ((tc.st || 0.0) / 3.0);
            const protectGlideBoundaryRd = (k === 0 && (spec.type === 'glide' || (prevEndedVoiced && isHighZeroFinal))) ||
                (k === numVKnots && !coda && nextIsGlideOrHighZero);
            const subglottalRelaxRd = protectGlideBoundaryRd
                ? 0.0
                : 0.055 * subK.breathTailU +
                    ((synInfo?.senseBoundaryStrength ?? 0) >= 2 && frac > 0.55
                        ? 0.025 * cosSmooth((frac - 0.55) / 0.45)
                        : 0.0);
            const rdK = k === 0 && isVoicelessOnsetType(spec.type)
                ? Math.max(spec.onsetRd, baseRd + 0.11)
                : baseRd +
                    effRdMod +
                    f0EffortRd +
                    subglottalRelaxRd +
                    (needsCleanEnd && frac > 0.75 ? 0.06 * ((frac - 0.75) / 0.25) : 0.0) +
                    (k === numVKnots && !hasNextInPhrase ? 0.18 : 0.0);
            const formK = wNasK < 0.45
                ? applyHighPitchVowelF1Floor(sampleVowelFormantsAt(tK), f0K, avK)
                : sampleVowelFormantsAt(tK);
            pushKnot(tK, {
                f0: f0K,
                av: avK,
                rd: rdK,
                ah: ahK,
                tiltDb: tiltK,
                wNas: wNasK,
                nasZeroHz: nasZ,
                allowNasalBias: (!needsCleanEnd || k < numVKnots) && (!coda || uRhyme > preNasStartRhyme),
                wLat: 0.0,
                creak: isNeutral ? 0.0 : tc.creak,
                formants: formK,
            });
            if (k === 0 && isVoicelessOnsetType(spec.type)) {
                const stepSpan = vowelDur / numVKnots;
                const dt1 = Math.min(0.0055, stepSpan * 0.34);
                const dt2 = Math.min(0.0135, stepSpan * 0.72);
                const avOn1 = avPeak * dbToGain(-3.2);
                const avOn2 = avPeak * dbToGain(-0.6);
                pushKnot(tVoicingOnset + dt1, {
                    f0: f0K * 0.997,
                    av: avOn1,
                    rd: baseRd + effRdMod + 0.055,
                    ah: onsetAhCarry * 0.32,
                    tiltDb: tiltK,
                    wNas: wNasK,
                    nasZeroHz: nasZ,
                    allowNasalBias: !coda,
                    wLat: 0.0,
                    creak: 0.0,
                    formants: applyHighPitchVowelF1Floor(sampleVowelFormantsAt(tVoicingOnset + dt1), f0K * 0.997, avOn1),
                });
                if (dt2 > dt1 + 0.002) {
                    pushKnot(tVoicingOnset + dt2, {
                        f0: f0K * 0.994,
                        av: avOn2,
                        rd: baseRd + effRdMod + 0.018,
                        ah: 0.0,
                        tiltDb: tiltK,
                        wNas: wNasK,
                        nasZeroHz: nasZ,
                        allowNasalBias: !coda,
                        wLat: 0.0,
                        creak: 0.0,
                        formants: applyHighPitchVowelF1Floor(sampleVowelFormantsAt(tVoicingOnset + dt2), f0K * 0.994, avOn2),
                    });
                }
            }
            if (k === numVKnots && !coda) {
                prevEndAv = avK;
            }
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
        // Nasal Coda (n / ŋ): warm, resonant nasal coupling without congested nose-block!
        if (coda) {
            const codaIpa = coda === 'ng' ? 'ŋ' : 'n';
            const codaKey = coda === 'ng' ? 'ng_coda' : 'n_coda';
            const codaForm = getVowelFormants(codaKey, false);
            const nasZ = coda === 'ng' ? nasZeroNg : nasZeroN;
            addEvent(tVowelEnd, '鼻音起', `${codaIpa} 鼻韵尾起`);
            const tcMid = evalToneContour(tokSurfaceTone, 0.80, prevTone, tokPhrasePos, tokDownstep, tokIsPhraseFinal, prevEndSt, tokPhraseLen);
            const tcEnd = evalToneContour(tokSurfaceTone, 0.98, prevTone, tokPhrasePos, tokDownstep, tokIsPhraseFinal, prevEndSt, tokPhraseLen);
            const midRdMod = isNeutral ? 0.06 : clamp(tcMid.rdMod * 0.58, -0.05, 0.18);
            const endRdMod = isNeutral ? 0.08 : clamp(tcEnd.rdMod * 0.58, -0.05, 0.18);
            const codaMidWNas = coda === 'ng' ? 0.66 : 0.62;
            const codaEndWNas = coda === 'ng' ? 0.74 : 0.70;
            const tCodaMid = tVowelEnd + codaDur * 0.36;
            const tCodaLate = tRhymeEnd - Math.min(0.011, codaDur * 0.28);
            const codaSubMid = evalSylSubglottalAt(0.82);
            const codaSubEnd = evalSylSubglottalAt(0.98);
            const avPeakCodaMid = codaSubMid.avPeak;
            const avPeakCodaEnd = codaSubEnd.avPeak;
            const codaMidTilt = isNeutral
                ? 3.8
                : clamp(1.4 + codaSubMid.effortTiltDb * 0.85, 0.5, 4.2);
            pushKnot(tCodaMid, {
                f0: f0FromSt(tcMid.st),
                av: nextIsGlideOrHighZero
                    ? clamp(avPeakCodaMid * 0.80, 0.68, 0.80)
                    : avPeakCodaMid * 0.72,
                rd: baseRd + midRdMod + 0.05 + (nextIsGlideOrHighZero ? 0.0 : 0.045 * codaSubMid.breathTailU),
                tiltDb: codaMidTilt,
                wNas: codaMidWNas,
                nasZeroHz: nasZ,
                allowNasalBias: true,
                creak: 0.0,
                formants: blendFormants(sampleVowelFormantsAt(tVowelEnd), codaForm, 0.68),
            });
            if (needsCleanEnd) {
                const codaExitLate = hasNextInPhrase && nextLocusForm
                    ? blendFormants(codaForm, nextLocusForm, 0.18)
                    : codaForm;
                const codaExitEnd = hasNextInPhrase && nextLocusForm
                    ? blendFormants(codaForm, nextLocusForm, 0.34)
                    : codaForm;
                pushKnot(tCodaLate, {
                    f0: f0FromSt(tcEnd.st),
                    av: avPeakCodaEnd * (hasNextInPhrase ? 0.42 : 0.34),
                    rd: baseRd + endRdMod + 0.14 + 0.04 * codaSubEnd.breathTailU,
                    tiltDb: hasNextInPhrase ? clamp(2.4 + codaSubEnd.effortTiltDb * 0.7, 1.8, 4.0) : 4.5,
                    wNas: codaEndWNas,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    creak: 0.0,
                    formants: codaExitLate,
                });
                pushKnot(tRhymeEnd, {
                    f0: f0FromSt(tcEnd.st),
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + endRdMod + 0.18,
                    tiltDb: hasNextInPhrase ? 2.8 : 5.6,
                    wNas: 0.0,
                    nasZeroHz: nasZ,
                    formants: codaExitEnd,
                });
                prevEndAv = 0.0;
                prevFormants = codaExitEnd;
            }
            else {
                const liaisonAv = nextIsGlideOrHighZero
                    ? clamp(avPeak * 0.80, 0.68, 0.78)
                    : clamp(avPeak * 0.70, 0.58, 0.74);
                const liaisonWNas = nextSpec?.type === 'nasal' ? codaEndWNas : nextIsGlideOrHighZero ? 0.18 : 0.32;
                const lateForm = nextIsGlideOrHighZero && nextLocusForm
                    ? blendFormants(codaForm, nextLocusForm, 0.18)
                    : codaForm;
                const liaisonForm = nextLocusForm
                    ? blendFormants(codaForm, nextLocusForm, nextIsGlideOrHighZero ? 0.48 : 0.26)
                    : codaForm;
                pushKnot(tCodaLate, {
                    f0: f0FromSt(tcEnd.st),
                    av: clamp(0.5 * (avPeak * 0.72 + liaisonAv), 0.66, 0.79),
                    rd: baseRd + endRdMod + 0.04,
                    tiltDb: isNeutral ? 4.2 : 1.8,
                    wNas: nextIsGlideOrHighZero ? codaMidWNas * 0.68 : codaEndWNas * 0.86,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    creak: 0.0,
                    formants: lateForm,
                });
                pushKnot(tRhymeEnd - 0.002 * Math.min(1.0, consSpeedScale), {
                    f0: f0FromSt(tcEnd.st),
                    av: liaisonAv,
                    rd: baseRd + endRdMod + 0.03,
                    tiltDb: isNeutral ? 4.2 : 1.6,
                    wNas: liaisonWNas,
                    nasZeroHz: nasZ,
                    creak: 0.0,
                    formants: liaisonForm,
                });
                prevEndAv = liaisonAv;
                prevFormants = liaisonForm;
            }
            addPhone(tVowelEnd, tRhymeEnd, codaIpa, 'coda_nasal');
            targetGuideSegments.push({
                label: codaIpa,
                pinyinPart: coda,
                role: 'coda_nasal',
                hint: '高频能量跌落 → 鼻韵尾收束',
            });
            addEvent(tRhymeEnd, '元音结束', `${tokMarked} 音节结束`);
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
            const exitF0 = prevEndSt !== null ? f0FromSt(prevEndSt) * 0.97 : f0Ref * 0.88;
            pushKnot(tRhymeEnd + 0.006 * Math.min(1.0, consSpeedScale), {
                f0: exitF0,
                av: 0.0,
                ah: 0.0,
                rd: 1.38,
                tiltDb: 5.6,
                wNas: 0.0,
                formants: prevFormants,
            });
        }
        if (hasSenseGroupCaesura && nextTok && nextTok.kind === 'syllable') {
            const caesuraDur = 0.056 / speed;
            const tCaesuraEnd = tRhymeEnd + caesuraDur;
            const nextPrep = resolveSyllableSilentPrep(nextTok, tokSurfaceTone);
            pushKnot(tRhymeEnd + Math.min(0.008, caesuraDur * 0.22), {
                f0: prevEndSt !== null ? f0FromSt(prevEndSt) * 0.98 : f0Ref * 0.92,
                av: 0.0,
                ah: 0.0,
                rd: 1.34,
                tiltDb: 4.6,
                wNas: 0.0,
                formants: prevFormants,
            });
            pushKnot(Math.max(tRhymeEnd + 0.012, tCaesuraEnd - 0.004), {
                f0: nextPrep.f0,
                av: 0.0,
                ah: 0.0,
                rd: nextPrep.rd,
                tiltDb: nextPrep.tiltDb,
                wNas: 0.0,
                formants: nextPrep.formants,
            });
            addPhone(tRhymeEnd, tCaesuraEnd, '', 'silence');
            cursor = tCaesuraEnd;
            prevTone = tokSurfaceTone;
            prevEndedVoiced = false;
            prevHadNasalCoda = false;
            prevEndAv = 0.0;
            prevFormants = [...nextPrep.formants];
        }
        else {
            cursor = tRhymeEnd;
            prevTone = tokSurfaceTone;
            prevEndedVoiced = true;
            prevHadNasalCoda = Boolean(coda);
        }
    }
    const totalDuration = cursor + tailSil;
    pushKnot(totalDuration, {
        f0: prevEndSt !== null ? f0FromSt(prevEndSt) * 0.94 : f0Ref * 0.88,
        av: 0.0,
        ah: 0.0,
        rd: 1.38,
        tiltDb: 5.8,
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
        vtScale: planVtScale,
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
