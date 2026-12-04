/**
 * klatt-lf-synth — Japanese Utterance Trajectory & Millisecond Ground-Truth Compiler
 *
 * Implements Tokyo pitch accent (頭高/中高/尾高/平板 + 初頭低下 + Fujisaki downstep),
 * 4-way homorganic moraic nasal allophony, high-vowel devoicing, medial velar lenition,
 * and gap-free monotonic ground-truth alignment tiers.
 */
import { CONSONANT_SPECS_FEMALE, JAPANESE_VOWEL_FORMANTS, selectConsonantSpecKey, selectVowelKey, } from './acousticTables.js';
import { VOICELESS_OBSTRUENTS, annotatePhraseProsodyAndDevoicing, isJapanesePauseToken, isJapaneseSyllableToken, parseJapaneseSequence, resolveMoraicNasalAllophone, } from './parser.js';
const clamp = (v, lo, hi, fallback = lo) => {
    const n = Number(v);
    if (!Number.isFinite(n))
        return fallback;
    return n < lo ? lo : n > hi ? hi : n;
};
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
    const phraseMoras = sy.phraseMoras ?? 2;
    const phrasePos = sy.phrasePos ?? 0.0;
    const isSentence = phraseMoras >= 4;
    // Fujisaki catathesis: in connected sentences, post-focus APs compress strongly instead of jumping back up!
    const dsLevel = sy.downstepLevel ?? 0;
    const accentComp = isSentence ? Math.pow(0.46, dsLevel) : 1.0;
    const decl = (isSentence ? -1.35 : -0.75) * phrasePos -
        Math.min(2.1, dsLevel * (isSentence ? 0.95 : 1.05));
    const vowelPitches = sy.geminate ? sy.moraPitches.slice(1) : sy.moraPitches;
    const mapPitchBaseSt = (p) => {
        if (isSentence) {
            if (p === 'H*')
                return 0.35 + 1.65 * accentComp;
            if (p === 'H')
                return 0.20 + 1.15 * accentComp;
            if (sy.isApInitial && dsLevel === 0)
                return -0.70;
            if (sy.isApInitial && dsLevel > 0)
                return -0.35;
            return -1.55;
        }
        // Crisp pedagogical contrast on isolated 1-3 mora minimal-pair drills (は'し / はし' / はし=)
        if (p === 'H*')
            return 3.35;
        if (p === 'H')
            return 2.05;
        if (sy.isApInitial && sy.wordAccent === 0)
            return -1.05;
        if (sy.isApInitial && sy.wordAccent > 1)
            return -1.75;
        return -3.15;
    };
    let st = 0.0;
    let rdMod = 0.0;
    let creak = 0.0;
    if (vowelPitches.length === 1) {
        const p0 = vowelPitches[0] ?? 'H';
        const base = mapPitchBaseSt(p0);
        if (p0 === 'H*') {
            if (sy.wordAccent === 1 && sy.isApInitial) {
                const arch = (isSentence ? 0.28 : 0.48) * accentComp * Math.sin(Math.PI * Math.min(1.0, u / 0.65));
                const earlyFall = (isSentence ? 0.85 : 1.45) *
                    accentComp *
                    Math.pow(Math.max(0.0, u - 0.36) / 0.64, 1.30);
                st = base + (isSentence ? 0.18 : 0.42) * accentComp + arch - earlyFall;
                rdMod = -0.04;
            }
            else if (sy.isPhraseFinal && sy.wordAccent === sy.wordMoras && sy.wordMoras >= 2) {
                const peakArch = (isSentence ? 0.35 : 0.65) * Math.sin(Math.PI * Math.min(1.0, u / 0.52));
                const odakaTail = (isSentence ? 1.35 : 2.25) * Math.pow(Math.max(0.0, u - 0.38) / 0.62, 1.30);
                st = base + peakArch - odakaTail;
                rdMod = -0.03 + 0.08 * u;
            }
            else {
                st =
                    base +
                        (isSentence ? 0.20 : 0.34) * accentComp * Math.sin(Math.PI * u) -
                        (isSentence ? 0.38 : 0.55) * Math.pow(u, 1.5);
                rdMod = -0.03;
            }
        }
        else if (p0 === 'H') {
            const gentleFinalSettle = sy.isPhraseFinal && isSentence
                ? -0.55 * Math.pow(u, 1.3)
                : sy.isPhraseFinal
                    ? 0.18 * u
                    : 0.0;
            st = base + 0.12 * Math.sin(Math.PI * u) + gentleFinalSettle;
            rdMod = -0.02;
        }
        else {
            const postAccentDrop = !sy.isApInitial
                ? (isSentence ? -0.32 : -0.55) * Math.pow(u, 0.85)
                : 0.25 * u;
            st = base + postAccentDrop;
            rdMod = 0.07 + (sy.isPhraseFinal ? 0.10 * u : 0.03 * u);
            if (sy.isPhraseFinal && u > 0.68) {
                creak = 0.06 * ((u - 0.68) / 0.32);
            }
        }
    }
    else {
        const p1 = vowelPitches[0] ?? 'L';
        const p2 = vowelPitches[1] ?? 'H';
        const s1 = mapPitchBaseSt(p1) + (p1 === 'H*' ? 0.28 * accentComp : 0.0);
        const s2 = mapPitchBaseSt(p2) + (p2 === 'L' && p1 === 'H*' ? -0.28 * accentComp : 0.0);
        const w2 = 0.5 - 0.5 * Math.cos(Math.PI * clamp((u - 0.18) / 0.62, 0.0, 1.0));
        st = s1 * (1.0 - w2) + s2 * w2 + 0.14 * Math.sin(Math.PI * Math.min(1.0, u * 1.4));
        rdMod = p2 === 'L' ? 0.08 * w2 : -0.02;
    }
    if (sy.isQuestionFinal) {
        st += (isSentence ? 3.2 : 4.0) * Math.pow(Math.max(0.0, u - 0.32) / 0.68, 1.35);
        rdMod -= 0.04 * u;
    }
    else if (sy.isPhraseFinal && sy.kana === 'ね' && phraseMoras >= 4) {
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
    const noiseFloorDb = typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
        ? clamp(overrides.noiseFloorDb, -66.0, -48.0, -56.0)
        : null;
    const vShift = overrides.vowelFormantShift ?? {};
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
    let seed;
    if (overrides.seed === undefined || overrides.seed === null) {
        const sigStr = tokens
            .map((t) => isJapaneseSyllableToken(t) ? `${t.romaji}:${t.moraPitches.join('')}` : '|')
            .join(' ');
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
    const getVowelFormants = (key, applyVowelShift = true) => {
        const raw = vowelTable[key] ?? vowelTable['a'];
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
    const firstSyl = tokens.find(isJapaneseSyllableToken);
    const firstFormants = firstSyl && firstSyl.unitType === 'cv'
        ? getVowelFormants(selectVowelKey(firstSyl.cons, firstSyl.vowel))
        : getVowelFormants('a');
    let prevFormants = firstFormants;
    pushKnot(0.0, { f0: f0Ref, av: 0.0, rd: 1.38, formants: firstFormants });
    let totalMoraCount = 0;
    for (let tokIdx = 0; tokIdx < tokens.length; tokIdx++) {
        const tok = tokens[tokIdx];
        if (isJapanesePauseToken(tok)) {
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
        if (!isJapaneseSyllableToken(tok))
            continue;
        totalMoraCount += tok.moraCount;
        const rawNextTok = tokens[tokIdx + 1];
        const nextTok = rawNextTok && isJapaneseSyllableToken(rawNextTok) ? rawNextTok : null;
        const hasNextInPhrase = nextTok !== null;
        const nextHasGeminate = Boolean(nextTok && nextTok.geminate);
        const nextStartsVoiceless = Boolean(nextTok &&
            nextTok.unitType === 'cv' &&
            (VOICELESS_OBSTRUENTS.has(nextTok.cons) || nextTok.geminate));
        const phraseMoras = tok.phraseMoras ?? 2;
        const baseMoraRaw = phraseMoras >= 6 ? 0.136 : phraseMoras >= 4 ? 0.145 : 0.155;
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
            const nasInfo = resolveMoraicNasalAllophone(nextTok);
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
        const spec = CONSONANT_SPECS_FEMALE[specKey] ?? CONSONANT_SPECS_FEMALE['zero'];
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
        const nextSpec = nextTok && nextTok.unitType === 'cv'
            ? CONSONANT_SPECS_FEMALE[selectConsonantSpecKey(nextTok.cons, nextTok.vowel)]
            : null;
        const nextLocusForm = nextSpec && nextSpec.locus
            ? [
                nextSpec.locus[0] * locusFreqScale,
                nextSpec.locus[1] * locusFreqScale,
                nextSpec.locus[2] * locusFreqScale,
                nextSpec.locus[3] * locusFreqScale,
            ]
            : nextTok && nextTok.unitType === 'N'
                ? getVowelFormants(resolveMoraicNasalAllophone(tokens[tokIdx + 2]).vowelKey, false)
                : null;
        const tcOnset = evalJapanesePitchSt(tok, 0.0, prevEndSt);
        const f0Onset = f0FromSt(tcOnset.st);
        const medialConsScale = !tok.isPhraseInitial && phraseMoras >= 5 && !tok.geminate ? 0.88 : 1.0;
        let tSylStart = cursor;
        let tVoicingOnset = cursor;
        let consConsumedInMora = 0.0;
        let onsetF0Micro = 1.0;
        // ----- A. Consonant Phase -----
        if (spec.type === 'stop_voiceless') {
            const closureSec = spec.closureSec ?? 0.054;
            const burstSec = spec.burstSec ?? 0.007;
            const votSec = spec.votSec ?? 0.030;
            const ahLevel = spec.ahLevel ?? 0.38;
            const bp = spec.bp ?? [1000, 4000];
            const peaks = spec.peaks ?? [1600, 2600];
            const bw = spec.bw ?? [300, 500];
            const burstAmp = spec.burstAmp ?? 0.26;
            const singleCl = scaleDur(closureSec * medialConsScale);
            const clDur = tok.geminate ? baseMora * 0.90 + singleCl * 0.85 : singleCl;
            const burstDur = scaleDur(burstSec);
            const votBase = votSec * (tok.isPhraseInitial ? 1.0 : 0.86);
            const votTotal = clamp(scaleDur(votBase) + votBiasSec, 0.010, 0.082);
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + votTotal;
            stopClosures.push({ start: tClStart, end: tRel });
            if (tok.geminate || prevEndedVoiced) {
                addEvent(tClStart, '闭塞起', tok.geminate ? `っ${phoneLabel} 促音闭塞起` : `${phoneLabel} 闭塞起`);
            }
            pushKnot(tClStart + 0.002, {
                f0: f0Onset,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Onset * 1.03,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tRel + burstDur * 0.7, {
                f0: f0Onset * 1.03,
                av: 0.0,
                ah: ahLevel * (tok.devoiced ? 1.12 : 1.0),
                rd: 1.30,
                formants: locusForm,
            });
            pushKnot(tVoi - 0.002, {
                f0: f0Onset * 1.025,
                av: 0.0,
                ah: tok.devoiced ? 0.38 : ahLevel * 0.45,
                rd: spec.onsetRd,
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.34),
            });
            consonants.push({
                start: tRel,
                end: tRel + burstDur,
                kind: 'burst',
                bpLow: bp[0] * consFreqScale,
                bpHigh: bp[1] * consFreqScale,
                peak1: peaks[0] * consFreqScale,
                peak2: peaks[1] * consFreqScale,
                bw1: bw[0] * consFreqScale,
                bw2: bw[1] * consFreqScale,
                hpStages: spec.hpStages ?? 1,
                softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                stepMix: spec.stepMix ?? 0.22,
                ampRel: burstAmp * (tok.geminate ? 1.10 : 1.0),
                attackMs: 0.85,
            });
            if (spec.fricTailAmp && votTotal > 0.018) {
                consonants.push({
                    start: tRel + burstDur * 0.5,
                    end: Math.min(tVoi + 0.003, tRel + burstDur + 0.020),
                    kind: 'affricate',
                    useJetModel: specKey === 'k_i' || specKey === 'kj' || specKey === 'k_e',
                    manner: 'affricate_unasp',
                    bpLow: bp[0] * consFreqScale,
                    bpHigh: bp[1] * consFreqScale,
                    peak1: peaks[0] * consFreqScale,
                    peak2: peaks[1] * consFreqScale,
                    bw1: bw[0] * 1.25 * consFreqScale,
                    bw2: bw[1] * 1.25 * consFreqScale,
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
        }
        else if (spec.type === 'stop_voiced') {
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
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.32),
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
            }
            else {
                const closureSec = spec.closureSec ?? 0.046;
                const burstSec = spec.burstSec ?? 0.006;
                const votSec = spec.votSec ?? 0.008;
                const voiceBarAv = spec.voiceBarAv ?? 0.62;
                const voicedStopVal = spec.voicedStop ?? 0.85;
                const bp = spec.bp ?? [1000, 4000];
                const peaks = spec.peaks ?? [1600, 2500];
                const bw = spec.bw ?? [300, 500];
                const burstAmp = spec.burstAmp ?? 0.135;
                const clBase = closureSec * medialConsScale;
                const clDur = tok.geminate ? baseMora * 0.88 + scaleDur(clBase) : scaleDur(clBase);
                const burstDur = scaleDur(burstSec);
                const votDur = scaleDur(votSec);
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
                    av: voiceBarAv,
                    rd: baseRd + 0.06,
                    voicedStop: voicedStopVal,
                    formants: locusForm,
                });
                pushKnot(tRel - 0.003, {
                    f0: f0Onset * 0.95,
                    av: voiceBarAv * 0.96,
                    rd: baseRd + 0.04,
                    voicedStop: voicedStopVal,
                    formants: locusForm,
                });
                pushKnot(tVoi, {
                    f0: f0Onset * 0.968,
                    av: 0.74,
                    rd: spec.onsetRd,
                    voicedStop: 0.0,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.24),
                });
                consonants.push({
                    start: tRel,
                    end: tRel + burstDur,
                    kind: 'burst',
                    bpLow: bp[0] * consFreqScale,
                    bpHigh: bp[1] * consFreqScale,
                    peak1: peaks[0] * consFreqScale,
                    peak2: peaks[1] * consFreqScale,
                    bw1: bw[0] * consFreqScale,
                    bw2: bw[1] * consFreqScale,
                    hpStages: spec.hpStages ?? 1,
                    softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                    stepMix: spec.stepMix ?? 0.20,
                    ampRel: burstAmp,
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
        }
        else if (spec.type === 'affricate_voiceless') {
            const closureSec = spec.closureSec ?? 0.050;
            const fricSec = spec.fricSec ?? 0.036;
            const aspSec = spec.aspSec ?? 0.007;
            const ahLevel = spec.ahLevel ?? 0.20;
            const popBp = spec.popBp ?? [2000, 5500];
            const popAmp = spec.popAmp ?? 0.20;
            const bp = spec.bp ?? [3500, 9000];
            const zeroHz = spec.zeroHz ?? 2500;
            const peaks = spec.peaks ?? [5000, 7000];
            const bw = spec.bw ?? [900, 1200];
            const jetLow = spec.jetLow ?? 4000;
            const softLpHz = spec.softLpHz ?? 9500;
            const fricAmp = spec.fricAmp ?? 0.09;
            const singleCl = scaleDur(closureSec * medialConsScale);
            const clDur = tok.geminate ? baseMora * 0.88 + singleCl * 0.85 : singleCl;
            const fricDur = Math.max(0.026, scaleDur(fricSec * medialConsScale) + votBiasSec * 0.5);
            const aspDur = Math.max(0.005, scaleDur(aspSec) + votBiasSec * 0.5);
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tFricEnd = tRel + fricDur;
            const tVoi = tFricEnd + aspDur;
            stopClosures.push({ start: tClStart, end: tRel });
            if (tok.geminate || prevEndedVoiced) {
                addEvent(tClStart, '闭塞起', tok.geminate ? `っ${phoneLabel} 促音闭塞起` : `${phoneLabel} 闭塞起`);
            }
            pushKnot(tClStart + 0.002, {
                f0: f0Onset,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Onset * 1.025,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            pushKnot(tFricEnd, {
                f0: f0Onset * 1.025,
                av: 0.0,
                ah: ahLevel,
                rd: 1.28,
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.25),
            });
            pushKnot(tVoi - 0.002, {
                f0: f0Onset * 1.02,
                av: 0.0,
                ah: tok.devoiced ? 0.38 : ahLevel * 0.45,
                rd: spec.onsetRd,
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.45),
            });
            // Warm mid-band oral pressure step pop (distinguishes ちゃ/つ cleanly from しゃ/す without HF click!)
            consonants.push({
                start: tRel,
                end: tRel + 0.0045,
                kind: 'burst',
                bpLow: popBp[0] * consFreqScale,
                bpHigh: popBp[1] * consFreqScale,
                peak1: popBp[0] * 1.35 * consFreqScale,
                peak2: popBp[1] * 0.85 * consFreqScale,
                bw1: 420 * consFreqScale,
                bw2: 720 * consFreqScale,
                hpStages: 1,
                softLpHz: popBp[1] * 1.05 * consFreqScale,
                stepMix: 0.30,
                ampRel: popAmp * (tok.geminate ? 1.12 : 1.0),
                attackMs: 0.8,
            });
            consonants.push({
                start: tRel,
                end: tVoi + 0.004,
                kind: 'affricate',
                useJetModel: true,
                manner: 'affricate_unasp',
                bpLow: bp[0] * consFreqScale,
                bpHigh: bp[1] * consFreqScale,
                zeroHz: zeroHz * consFreqScale,
                peak1: peaks[0] * consFreqScale,
                peak2: peaks[1] * consFreqScale,
                bw1: bw[0] * consFreqScale,
                bw2: bw[1] * consFreqScale,
                w1: spec.w1,
                w2: spec.w2,
                jetMix: spec.jetMix,
                jetLow: jetLow * consFreqScale,
                jetShelfDb: spec.jetShelfDb,
                earDipDb: spec.earDipDb,
                hpStages: spec.hpStages,
                lpStages: spec.lpStages,
                softLpHz: softLpHz * consFreqScale,
                ampRel: fricAmp * (tok.geminate ? 1.08 : 1.0),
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
        }
        else if (spec.type === 'affricate_voiced') {
            const closureSec = spec.closureSec ?? 0.028;
            const fricSec = spec.fricSec ?? 0.055;
            const voiceBarAv = spec.voiceBarAv ?? 0.50;
            const voicedStopVal = spec.voicedStop ?? 0.80;
            const bp = spec.bp ?? [3500, 9000];
            const zeroHz = spec.zeroHz ?? 2500;
            const peaks = spec.peaks ?? [5000, 7000];
            const bw = spec.bw ?? [900, 1200];
            const jetLow = spec.jetLow ?? 4000;
            const softLpHz = spec.softLpHz ?? 9500;
            const fricAmp = spec.fricAmp ?? 0.10;
            const isLenitedMedial = prevEndedVoiced && !tok.geminate;
            const clDur = isLenitedMedial
                ? scaleDur(0.012)
                : tok.geminate
                    ? baseMora * 0.85 + scaleDur(closureSec)
                    : scaleDur(closureSec);
            const fricDur = scaleDur(fricSec * (isLenitedMedial ? 0.96 : 1.0));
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
                av: isLenitedMedial ? 0.40 : voiceBarAv,
                rd: baseRd + 0.08,
                voicedStop: isLenitedMedial ? 0.25 : voicedStopVal,
                formants: locusForm,
            });
            pushKnot(tRel + fricDur * 0.5, {
                f0: f0Onset * 0.97,
                av: 0.38,
                rd: baseRd + 0.10,
                voicedStop: 0.0,
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.32),
            });
            consonants.push({
                start: tRel,
                end: tVoi + 0.008,
                kind: isLenitedMedial ? 'fricative' : 'affricate',
                useJetModel: true,
                manner: isLenitedMedial ? 'fricative_sib' : 'affricate_unasp',
                bpLow: bp[0] * consFreqScale,
                bpHigh: bp[1] * consFreqScale,
                zeroHz: zeroHz * consFreqScale,
                peak1: peaks[0] * consFreqScale,
                peak2: peaks[1] * consFreqScale,
                bw1: bw[0] * consFreqScale,
                bw2: bw[1] * consFreqScale,
                w1: spec.w1,
                w2: spec.w2,
                jetMix: spec.jetMix,
                jetLow: jetLow * consFreqScale,
                jetShelfDb: spec.jetShelfDb,
                earDipDb: spec.earDipDb,
                hpStages: spec.hpStages,
                lpStages: spec.lpStages,
                softLpHz: softLpHz * consFreqScale,
                voiceMod: spec.voiceMod,
                ampRel: fricAmp,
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
        }
        else if (spec.type === 'fricative_sib' ||
            spec.type === 'fricative_palatal' ||
            spec.type === 'fricative_bilabial' ||
            spec.type === 'fricative_glottal') {
            const fricSec = spec.fricSec ?? 0.082;
            const bp = spec.bp ?? [800, 4000];
            const peaks = spec.peaks ?? [1400, 2600];
            const bw = spec.bw ?? [600, 1000];
            const softLpHz = spec.softLpHz ?? 4100;
            const fricAmp = spec.fricAmp ?? 0.05;
            const singleFric = scaleDur(fricSec * medialConsScale);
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
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.28),
            });
            pushKnot(tEnd - 0.003, {
                f0: f0Onset * 1.02,
                av: 0.0,
                ah: tok.devoiced ? 0.38 : ahMid * 0.55,
                rd: spec.onsetRd,
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.48),
            });
            const useJet = spec.type === 'fricative_sib' || spec.type === 'fricative_palatal';
            const suShift = tok.cons === 's' && tok.vowel === 'u' ? 0.89 : 1.0;
            consonants.push({
                start: tStart,
                end: tEnd + 0.008,
                kind: 'fricative',
                useJetModel: useJet,
                manner: useJet ? 'fricative_sib' : undefined,
                bpLow: bp[0] * suShift * consFreqScale,
                bpHigh: bp[1] * suShift * consFreqScale,
                zeroHz: spec.zeroHz ? spec.zeroHz * suShift * consFreqScale : undefined,
                peak1: peaks[0] * suShift * consFreqScale,
                peak2: peaks[1] * suShift * consFreqScale,
                peak1End: spec.type === 'fricative_glottal' ? mainVForm[1] : undefined,
                peak2End: spec.type === 'fricative_glottal' ? mainVForm[2] : undefined,
                bw1: bw[0] * consFreqScale,
                bw2: bw[1] * consFreqScale,
                w1: spec.w1,
                w2: spec.w2,
                jetMix: spec.jetMix,
                jetLow: spec.jetLow ? spec.jetLow * suShift * consFreqScale : undefined,
                jetShelfDb: spec.jetShelfDb,
                earDipDb: spec.earDipDb,
                hpStages: spec.hpStages ?? 1,
                lpStages: spec.lpStages ?? 2,
                softLpHz: softLpHz * suShift * consFreqScale,
                ampRel: fricAmp * (tok.geminate ? 1.06 : 1.0),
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
                hint: spec.type === 'fricative_bilabial'
                    ? '柔和宽带双唇气流 [ɸ] → 元音起振'
                    : spec.type === 'fricative_palatal'
                        ? '硬腭清擦音 [ç] → 元音起振'
                        : '清擦音湍流结束 → 元音周期起振',
            });
            tSylStart = tStart;
            tVoicingOnset = tEnd;
            consConsumedInMora = singleFric * 0.42;
            onsetF0Micro = 1.020;
        }
        else if (spec.type === 'nasal') {
            const holdSec = spec.holdSec ?? 0.064;
            const holdAv = spec.holdAv ?? 0.70;
            const wNas = spec.wNas ?? 0.90;
            const nasZeroHz = spec.nasZeroHz ?? 1520;
            const holdDur = scaleDur(holdSec * medialConsScale);
            const tStart = cursor;
            const tEnd = tStart + holdDur;
            const nz = nasZeroHz * consFreqScale;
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
                av: holdAv * 0.88,
                rd: baseRd + 0.12,
                wNas,
                nasZeroHz: nz,
                formants: locusForm,
            });
            pushKnot(tEnd - 0.004, {
                f0: f0Onset * 0.995,
                av: holdAv,
                rd: baseRd + 0.08,
                wNas: wNas * 0.85,
                nasZeroHz: nz,
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.24),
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
        }
        else if (spec.type === 'tap') {
            const tapSec = spec.tapSec ?? 0.024;
            const bp = spec.bp ?? [1500, 4800];
            const peaks = spec.peaks ?? [2300, 3700];
            const bw = spec.bw ?? [540, 880];
            const softLpHz = spec.softLpHz ?? 5000;
            const burstAmp = spec.burstAmp ?? 0.07;
            const tapDur = clamp(scaleDur(tapSec), 0.021, 0.028);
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
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.34),
            });
            consonants.push({
                start: tEnd - 0.003,
                end: tEnd + 0.004,
                kind: 'burst',
                bpLow: bp[0] * consFreqScale,
                bpHigh: bp[1] * consFreqScale,
                peak1: peaks[0] * consFreqScale,
                peak2: peaks[1] * consFreqScale,
                bw1: bw[0] * consFreqScale,
                bw2: bw[1] * consFreqScale,
                softLpHz: softLpHz * consFreqScale,
                stepMix: 0.16,
                ampRel: burstAmp,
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
        }
        else if (spec.type === 'glide') {
            const holdSec = spec.holdSec ?? 0.045;
            const holdAv = spec.holdAv ?? 0.68;
            const holdDur = scaleDur(holdSec * medialConsScale);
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
                av: prevEndedVoiced ? 0.44 : holdAv * 0.86,
                rd: baseRd + 0.10,
                formants: locusForm,
            });
            pushKnot(tEnd - 0.005, {
                f0: f0Onset,
                av: holdAv * 1.08,
                rd: baseRd + 0.03,
                formants: blendFormants(locusForm, mainVForm, 0.38),
            });
            addEvent(tEnd, '浊音起振', `${phoneLabel} 半元音过渡`);
            addPhone(tStart, tEnd, phoneLabel, 'glide');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tok.romaji[0] ?? 'y',
                role: 'initial',
                hint: '半元音共振峰平滑滑入核心元音',
            });
            tSylStart = tStart;
            tVoicingOnset = tEnd;
            consConsumedInMora = holdDur * 0.48;
        }
        else {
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
        }
        else if (tok.long) {
            const singleVDur = Math.max(0.088 / speed, baseMora - consConsumedInMora);
            vowelDur = singleVDur + baseMora * (tok.isPhraseFinal ? 1.12 : 1.04);
        }
        else {
            const preSokuonClip = nextHasGeminate ? 0.85 : 1.0;
            const phraseFinalStretch = tok.isPhraseFinal && phraseMoras >= 3 ? 1.14 : 1.0;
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
        }
        else {
            const isSeamlessHiatus = spec.type === 'zero' && prevEndedVoiced;
            const locusWeight = isSeamlessHiatus ? 0.62 : (spec.locusWeight ?? 0.55);
            const transDur = Math.min(vowelDur * 0.44, scaleDur(isSeamlessHiatus ? 0.048 : (spec.transSec ?? 0.038)));
            const effectiveStartForm = isSeamlessHiatus ? prevFormants : locusForm;
            const glideDur = palatalStartForm ? Math.min(vowelDur * 0.36, scaleDur(0.052)) : 0.0;
            const anticDur = nextLocusForm
                ? Math.min(vowelDur * 0.26, scaleDur(nextHasGeminate ? 0.040 : 0.030))
                : 0.0;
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
            const iniNasZero = isNasalOnset
                ? (spec.nasZeroHz ?? 1520) * consFreqScale
                : defaultNasZero;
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
                const preNas = nextTok && nextTok.unitType === 'N' && frac > 0.68
                    ? 0.34 * Math.pow((frac - 0.68) / 0.32, 1.25)
                    : 0.0;
                const wNasK = Math.max(carryNas, preNas);
                const rise = isSeamlessHiatus
                    ? 0.88 + 0.12 * Math.sin(Math.PI * Math.min(1.0, frac * 1.5))
                    : 1.0 - (isNasalOnset ? 0.22 : 0.32) * Math.exp(-frac / 0.14);
                const relax = nextHasGeminate || tok.glottalCut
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
                    }
                    else {
                        avK = isNasalOnset ? avPeak * 0.84 : avPeak * 0.64;
                    }
                }
                else if (k === numKnots && needsCleanEnd) {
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
                    }
                    else {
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
                }
                else if (k === numKnots) {
                    const nextIsZeroSameAp = Boolean(nextTok && nextTok.unitType === 'cv' && nextTok.cons === 'zero' && !nextTok.isApInitial);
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
            devoiced: Boolean(tok.devoiced),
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
        }
        else {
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
