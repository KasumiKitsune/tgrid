/**
 * klatt-lf-synth — Japanese Utterance Trajectory & Millisecond Ground-Truth Compiler
 *
 * Implements continuous 2nd-order critically-damped Fujisaki Tokyo pitch-accent contours
 * (頭高/中高/尾高/平板 + 初頭低下 + catathesis downstep), agile 20–23 ms alveolar tap [ɾ]
 * with landmark-preserved V-dip and zero [d] voice-bar boom, seamless high-vowel devoicing [i̥, ɯ̥],
 * 4-way homorganic moraic nasal allophony, crisp 12–16 ms post-geminate VOT,
 * and gap-free monotonic ground-truth alignment tiers.
 */
import { resolveVoiceProfile } from '../../dsp.js';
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
/**
 * 2nd-order critically damped step response G_a(m) = 1 - (1 + β m) exp(-β m) for m >= 0.
 * Coupled with the DSP kernel's biomechanical pitch smoother (σ = 23.5 ms), β ≈ 3.8 mora^-1
 * reproduces authentic smooth Tokyo pitch-accent S-curves with crisp ~7–9 st nuclear falls.
 */
function fujisakiGa(dm, beta) {
    if (dm <= 0.0)
        return 0.0;
    const x = beta * dm;
    if (x > 18.0)
        return 1.0;
    return 1.0 - (1.0 + x) * Math.exp(-x);
}
/**
 * 2nd-order phrase impulse response G_p(m) = α · m · exp(1 - α · m) normalized so peak = 1.0 at m = 1/α.
 */
function fujisakiGpNorm(dm, alpha) {
    if (dm <= 0.0)
        return 0.0;
    const x = alpha * dm;
    if (x > 20.0)
        return 0.0;
    return x * Math.exp(1.0 - x);
}
function buildFujisakiPhraseModels(tokens) {
    const map = new Map();
    const phrases = [];
    let cur = [];
    for (const t of tokens) {
        if (isJapanesePauseToken(t)) {
            if (cur.length > 0)
                phrases.push(cur);
            cur = [];
        }
        else if (isJapaneseSyllableToken(t)) {
            cur.push(t);
        }
    }
    if (cur.length > 0)
        phrases.push(cur);
    for (const phr of phrases) {
        // Partition phrase into Accentual Phrases (APs)
        const aps = [];
        let curAp = [];
        for (const sy of phr) {
            if (sy.isApInitial && curAp.length > 0) {
                aps.push(curAp);
                curAp = [];
            }
            curAp.push(sy);
        }
        if (curAp.length > 0)
            aps.push(curAp);
        const sylStartMora = new Map();
        let mCursor = 0;
        for (const sy of phr) {
            sylStartMora.set(sy, mCursor);
            mCursor += sy.moraCount;
        }
        const totalMoras = Math.max(1, mCursor);
        const isMultiAp = aps.length >= 2;
        const isSentence = isMultiAp || totalMoras >= 6;
        const betaMora = isSentence ? 3.55 : 4.05;
        const alphaMora = totalMoras >= 8 ? 0.22 : 0.34;
        const baseFloorSt = isSentence ? -3.45 : -3.15;
        const phraseAmpSt = isSentence ? 1.85 : totalMoras >= 4 ? 1.25 : 0.65;
        const commands = [];
        let apMoraStart = 0;
        for (let apIdx = 0; apIdx < aps.length; apIdx++) {
            const ap = aps[apIdx];
            const apMoras = ap.reduce((s, tok) => s + tok.moraCount, 0);
            const firstSy = ap[0];
            const dsLevel = firstSy.downstepLevel ?? 0;
            const catathesis = Math.pow(0.74, dsLevel);
            const flatPitches = [];
            for (const sy of ap) {
                for (const p of sy.moraPitches)
                    flatPitches.push(p);
            }
            const hasStar = flatPitches.includes('H*');
            const starIdx = flatPitches.indexOf('H*');
            const firstHighIdx = flatPitches.findIndex((p) => p === 'H' || p === 'H*');
            if (firstHighIdx >= 0) {
                // Accent command onset:
                // Atamadaka (firstHighIdx === 0) starts early so mora 1 is at full peak;
                // Initial-lowering (firstHighIdx >= 1) turns on near mora 0.80 so mora 1 stays clearly L
                // before gliding smoothly up into mora 2!
                const mOn = firstHighIdx === 0
                    ? apMoraStart - 0.65
                    : apMoraStart + firstHighIdx - 0.20;
                let mOff;
                let ampSt;
                let postDropSt = 0.0;
                if (hasStar) {
                    const isFinalOdaka = apIdx === aps.length - 1 &&
                        starIdx === apMoras - 1 &&
                        apMoras >= 2;
                    mOff = isFinalOdaka
                        ? apMoraStart + starIdx + 0.54
                        : starIdx === 0
                            ? apMoraStart + 0.34
                            : apMoraStart + starIdx + 0.42;
                    ampSt = (isSentence ? 6.15 : 6.95) * catathesis;
                    postDropSt = isFinalOdaka ? 0.0 : (isSentence ? 1.15 : 1.35) * catathesis;
                }
                else {
                    const isLastAp = apIdx === aps.length - 1;
                    mOff = isLastAp
                        ? apMoraStart + apMoras + 0.60
                        : apMoraStart + apMoras - 0.18;
                    ampSt = (isSentence ? 4.25 : 4.95) * catathesis;
                }
                commands.push({ mOn, mOff, ampSt, postDropSt });
            }
            apMoraStart += apMoras;
        }
        const model = {
            totalMoras,
            isSentence,
            baseFloorSt,
            phraseAmpSt,
            alphaMora,
            betaMora,
            commands,
            sylStartMora,
        };
        for (const sy of phr) {
            map.set(sy, model);
        }
    }
    return map;
}
function evalJapanesePitchSt(sy, u, prevEndSt, phraseModel) {
    const vowelMoras = sy.long ? 2 : 1;
    const gemOffset = sy.geminate ? 1.0 : 0.0;
    const localMora = gemOffset + clamp(u, 0.0, 1.0) * vowelMoras;
    if (!phraseModel) {
        return { st: 0.0, rdMod: 0.0, creak: 0.0 };
    }
    const mStart = phraseModel.sylStartMora.get(sy) ?? 0;
    const m = mStart + localMora;
    // 1. Phrase component G_p + continuous global declination
    const gp = phraseModel.phraseAmpSt * fujisakiGpNorm(m + 0.75, phraseModel.alphaMora);
    const globalDecl = phraseModel.totalMoras > 3
        ? -1.65 * clamp(m / phraseModel.totalMoras, 0.0, 1.0)
        : -0.35 * clamp(m / 3.0, 0.0, 1.0);
    // 2. Superposition of 2nd-order critically-damped Accent Commands G_a + post-nuclear relaxation
    let gaSum = 0.0;
    for (const cmd of phraseModel.commands) {
        const onResp = fujisakiGa(m - cmd.mOn, phraseModel.betaMora);
        const offResp = fujisakiGa(m - cmd.mOff, phraseModel.betaMora);
        gaSum += cmd.ampSt * Math.max(0.0, onResp - offResp);
        if (cmd.postDropSt > 0.0 && m > cmd.mOff) {
            gaSum -= cmd.postDropSt * fujisakiGa(m - cmd.mOff, phraseModel.betaMora * 0.65);
        }
    }
    let st = phraseModel.baseFloorSt + gp + globalDecl + gaSum;
    // 3. Phrase-final pure modal relaxation / question rise / sentence-final particle contour
    // Standard Tokyo Japanese maintains clear, warm, pure modal phonation even on low (L) & sentence-final moras:
    // zero laryngeal creak/fry (creak = 0) and tightly bounded glottal Rd modulation within [-0.04, +0.04].
    const vowelPitches = sy.geminate ? sy.moraPitches.slice(1) : sy.moraPitches;
    const lastPitch = vowelPitches[vowelPitches.length - 1] ?? 'L';
    let rdMod = lastPitch === 'H*' ? -0.022 : lastPitch === 'H' ? -0.012 : 0.014;
    const creak = 0.0;
    if (sy.isQuestionFinal) {
        st += (phraseModel.isSentence ? 4.4 : 5.0) * Math.pow(Math.max(0.0, u - 0.28) / 0.72, 1.30);
        rdMod -= 0.012 * u;
    }
    else if (sy.isPhraseFinal && sy.kana === 'ね' && phraseModel.totalMoras >= 4) {
        st += 1.35 * Math.sin(Math.PI * Math.pow(u, 0.80));
    }
    else if (sy.isPhraseFinal && lastPitch === 'L') {
        st -= (phraseModel.isSentence ? 1.15 : 0.65) * Math.pow(u, 1.25);
        rdMod += 0.018 * u;
    }
    else if (sy.isPhraseFinal && lastPitch === 'H' && phraseModel.isSentence) {
        st -= 0.45 * Math.pow(u, 1.35);
        rdMod += 0.012 * u;
    }
    rdMod = clamp(rdMod, -0.04, 0.04);
    if (prevEndSt !== null && u < 0.22) {
        const wCarry = 0.22 * Math.pow(1.0 - u / 0.22, 1.85);
        st = st * (1.0 - wCarry) + prevEndSt * wCarry;
    }
    return { st, rdMod, creak };
}
export function compileJapaneseUtterance(input, overrides = {}) {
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
    const devoicing = overrides.devoicing !== false;
    const noiseFloorDb = typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
        ? clamp(overrides.noiseFloorDb, -66.0, -48.0, -56.0)
        : null;
    const vShift = overrides.vowelFormantShift ?? {};
    const f1Mul = clamp(vShift.f1Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f2Mul = clamp(vShift.f2Scale ?? 1.0, 0.7, 1.4, 1.0);
    const f3Mul = clamp(vShift.f3Scale ?? 1.0, 0.75, 1.3, 1.0);
    const invVt = 1.0 / vtScale;
    const profileConsMul = (profile.formantScale[1] + profile.formantScale[2]) * 0.5;
    const locusFreqScale = (isMale ? 0.85 : 1.0) * invVt * profileConsMul;
    const consFreqScale = (isMale ? 0.90 : 1.0) * invVt * profileConsMul;
    const f0RefBase = isMale ? 128.0 : 220.0;
    const f0Ref = f0RefBase * profile.f0Scale * f0Scale;
    const baseRd = (isMale ? 0.92 : 0.965) + profile.rdOffset;
    const bwRaw = isMale ? [70, 94, 135, 198] : [76, 104, 150, 222];
    const bwBase = [
        bwRaw[0] * profile.bwScale[0],
        bwRaw[1] * profile.bwScale[1],
        bwRaw[2] * profile.bwScale[2],
        bwRaw[3] * profile.bwScale[3],
    ];
    const vowelTable = JAPANESE_VOWEL_FORMANTS[profile.gender];
    const defaultNasZero = (isMale ? 1300.0 : 1520.0) * invVt * profileConsMul;
    const tokens = parseJapaneseSequence(input);
    if (tokens.length === 0) {
        throw new Error('无法解析日语输入：未找到有效平假名、片假名或罗马音，请检查输入（如“こんにちは”或“sakura”）。');
    }
    annotatePhraseProsodyAndDevoicing(tokens, devoicing);
    const fujisakiModels = buildFujisakiPhraseModels(tokens);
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
            raw[0] * invVt * profile.formantScale[0] * (applyVowelShift ? f1Mul : 1.0),
            raw[1] * invVt * profile.formantScale[1] * (applyVowelShift ? f2Mul : 1.0),
            raw[2] * invVt * profile.formantScale[2] * (applyVowelShift ? f3Mul : 1.0),
            raw[3] * invVt * profile.formantScale[3],
        ];
    };
    const f0FromSt = (st) => clamp(f0Ref * Math.pow(2.0, (st * f0SpanEff) / 12.0), 58.0, 560.0);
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
    const leadSil = 0.068;
    const tailSil = 0.095;
    let cursor = leadSil;
    let prevEndedVoiced = false;
    let prevWasDevoiced = false;
    let prevEndSt = null;
    const firstSyl = tokens.find(isJapaneseSyllableToken);
    const firstFormants = firstSyl && firstSyl.unitType === 'cv'
        ? getVowelFormants(selectVowelKey(firstSyl.cons, firstSyl.vowel))
        : getVowelFormants('a');
    let prevFormants = firstFormants;
    pushKnot(0.0, { f0: f0Ref, av: 0.0, ah: 0.0, rd: baseRd + 0.02, formants: firstFormants });
    const anchorSilenceBefore = (tAnchor, f0Val, formants) => {
        const lastT = knots.length > 0 ? knots[knots.length - 1].t : -1.0;
        const tPre = Math.max(0.002, tAnchor - 0.004);
        if (tPre > lastT + 0.0015) {
            pushKnot(tPre, {
                f0: f0Val,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.02,
                wNas: 0.0,
                voicedStop: 0.0,
                formants,
            });
        }
    };
    let totalMoraCount = 0;
    for (let tokIdx = 0; tokIdx < tokens.length; tokIdx++) {
        const tok = tokens[tokIdx];
        if (isJapanesePauseToken(tok)) {
            const pauseDur = tok.durationSec / speed;
            const tP0 = cursor;
            const tP1 = cursor + pauseDur;
            const pauseStartF0 = prevEndSt !== null ? f0FromSt(prevEndSt) : f0Ref * 0.92;
            pushKnot(tP0 + 0.014, { f0: pauseStartF0, av: 0.0, ah: 0.0, rd: baseRd + 0.02, formants: prevFormants });
            pushKnot(tP1 - 0.010, { f0: f0Ref * 0.94, av: 0.0, ah: 0.0, rd: baseRd + 0.02, formants: prevFormants });
            addPhone(tP0, tP1, '', 'silence');
            cursor = tP1;
            prevEndedVoiced = false;
            prevWasDevoiced = false;
            prevEndSt = null;
            continue;
        }
        if (!isJapaneseSyllableToken(tok))
            continue;
        totalMoraCount += tok.moraCount;
        const phrModel = fujisakiModels.get(tok);
        const rawNextTok = tokens[tokIdx + 1];
        const nextTok = rawNextTok && isJapaneseSyllableToken(rawNextTok) ? rawNextTok : null;
        const hasNextInPhrase = nextTok !== null;
        const nextHasGeminate = Boolean(nextTok && nextTok.geminate);
        const nextStartsVoiceless = Boolean(nextTok &&
            nextTok.unitType === 'cv' &&
            (VOICELESS_OBSTRUENTS.has(nextTok.cons) || nextTok.geminate));
        const phraseMoras = tok.phraseMoras ?? 2;
        const baseMoraRaw = phraseMoras >= 7 ? 0.124 : phraseMoras >= 4 ? 0.132 : 0.148;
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
            const nDur = baseMora * (tok.isPhraseFinal ? 1.04 : 0.94);
            const tStart = cursor;
            const tEnd = tStart + nDur;
            const tc0 = evalJapanesePitchSt(tok, 0.10, prevEndSt, phrModel);
            const tcMid = evalJapanesePitchSt(tok, 0.52, prevEndSt, phrModel);
            const tcEnd = evalJapanesePitchSt(tok, 0.94, prevEndSt, phrModel);
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tStart, f0FromSt(tc0.st), nasForm);
                landmarks.push(tStart);
            }
            addEvent(tStart, '鼻音起', `ん [${nasInfo.phoneLabel}] 拨音起`);
            if (tok.moraPitches[0] === 'H*') {
                addEvent(tStart + nDur * 0.55, '音调降阶', `${tok.kana} 音调核降阶`);
            }
            const cleanEnd = !hasNextInPhrase || nextStartsVoiceless;
            pushKnot(tStart + 0.012, {
                f0: f0FromSt(tc0.st),
                av: 0.72,
                rd: baseRd + 0.03 + tc0.rdMod * 0.5,
                ah: 0.0,
                wNas: nasInfo.wNas * 0.88,
                nasZeroHz: nasZ,
                allowNasalBias: true,
                formants: blendFormants(prevFormants, nasForm, 0.68),
            });
            pushKnot(tStart + nDur * 0.52, {
                f0: f0FromSt(tcMid.st),
                av: nasInfo.phoneLabel === 'ɰ̃' ? 0.60 : 0.70,
                rd: baseRd + 0.04 + tcMid.rdMod * 0.5,
                ah: 0.0,
                wNas: nasInfo.wNas,
                nasZeroHz: nasZ,
                allowNasalBias: true,
                formants: nasForm,
            });
            pushKnot(tEnd - 0.013, {
                f0: f0FromSt(tcEnd.st),
                av: cleanEnd ? 0.34 : 0.56,
                rd: baseRd + 0.05 + tcEnd.rdMod * 0.5,
                ah: 0.0,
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
                    rd: baseRd + 0.03,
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
            prevWasDevoiced = false;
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
        const tcOnset = evalJapanesePitchSt(tok, 0.0, prevEndSt, phrModel);
        const f0Onset = f0FromSt(tcOnset.st);
        const medialConsScale = !tok.isPhraseInitial && phraseMoras >= 4 && !tok.geminate ? 0.86 : 1.0;
        const postDevoicedClScale = prevWasDevoiced && !tok.geminate ? 0.66 : 1.0;
        let tSylStart = cursor;
        let tVoicingOnset = cursor;
        let consConsumedInMora = 0.0;
        let onsetF0Micro = 1.0;
        let plannedDevoicedVowelDur = 0.0;
        // ----- A. Consonant Phase -----
        if (spec.type === 'stop_voiceless') {
            const closureSec = spec.closureSec ?? 0.044;
            const burstSec = spec.burstSec ?? 0.0065;
            const votSec = spec.votSec ?? 0.026;
            const ahLevel = spec.ahLevel ?? 0.34;
            const bp = spec.bp ?? [1000, 4000];
            const peaks = spec.peaks ?? [1600, 2600];
            const bw = spec.bw ?? [300, 500];
            const burstAmp = spec.burstAmp ?? 0.27;
            const singleCl = scaleDur(closureSec * medialConsScale * postDevoicedClScale);
            const clDur = tok.geminate ? baseMora * 0.88 + singleCl * 0.72 : singleCl;
            const burstDur = scaleDur(burstSec);
            // Post-geminate Japanese voiceless stops (切手 kitte, 作家 sakka) have crisp unaspirated 12-16 ms VOT!
            const gemVotRaw = tok.vowel === 'i' || tok.vowel === 'u' ? 0.0155 : 0.0135;
            const votBase = tok.geminate
                ? gemVotRaw
                : votSec * (tok.isPhraseInitial ? 1.0 : 0.86);
            const votTotal = tok.geminate
                ? clamp(scaleDur(votBase) + votBiasSec * 0.35, 0.011, 0.022)
                : clamp(scaleDur(votBase) + votBiasSec, 0.010, 0.078);
            const effAh = tok.geminate ? ahLevel * 0.45 : ahLevel;
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + votTotal;
            if (tok.devoiced) {
                plannedDevoicedVowelDur = Math.max(0.036 / speed, scaleDur(0.038));
            }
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
                f0: f0Onset * 1.028,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            const tAspPeak = tRel + Math.min(burstDur * 0.60, votTotal * 0.26);
            pushKnot(tAspPeak, {
                f0: f0Onset * 1.028,
                av: 0.0,
                ah: effAh * (tok.devoiced ? 1.02 : 1.0),
                rd: spec.onsetRd,
                formants: locusForm,
            });
            if (tok.devoiced) {
                pushKnot(tVoi - 0.002, {
                    f0: f0Onset * 1.022,
                    av: 0.0,
                    ah: 0.22,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.38),
                });
            }
            else {
                const tAhZero = Math.max(tRel + votTotal * 0.42, tVoi - 0.0072);
                pushKnot(tAhZero, {
                    f0: f0Onset * 1.024,
                    av: 0.0,
                    ah: 0.0,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.28),
                });
                pushKnot(tVoi - 0.0015, {
                    f0: f0Onset * 1.022,
                    av: 0.0,
                    ah: 0.0,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.40),
                });
            }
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
                ampRel: burstAmp * (tok.geminate ? 1.12 : 1.0),
                attackMs: 0.85,
            });
            if (tok.devoiced) {
                const tDevEnd = tVoi + plannedDevoicedVowelDur;
                const isPalatalStop = specKey === 'k_i' || specKey === 'kj' || specKey === 'p_i';
                consonants.push({
                    start: tRel + burstDur * 0.5,
                    end: Math.max(tVoi + 0.010, tDevEnd - (hasNextInPhrase ? 0.0065 : 0.003)),
                    kind: 'fricative',
                    useJetModel: isPalatalStop,
                    manner: isPalatalStop ? 'fricative_sib' : undefined,
                    bpLow: (isPalatalStop ? 2650 : bp[0]) * consFreqScale,
                    bpHigh: (isPalatalStop ? 7800 : bp[1]) * consFreqScale,
                    peak1: (isPalatalStop ? 3600 : peaks[0]) * consFreqScale,
                    peak2: (isPalatalStop ? 5350 : peaks[1]) * consFreqScale,
                    bw1: bw[0] * 1.35 * consFreqScale,
                    bw2: bw[1] * 1.35 * consFreqScale,
                    hpStages: spec.hpStages ?? 1,
                    softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                    ampRel: spec.fricTailAmp ? spec.fricTailAmp * 1.25 : 0.10,
                    attackMs: 2.5,
                    releaseMs: hasNextInPhrase ? 16 : 36,
                });
            }
            else if (spec.fricTailAmp && votTotal > 0.017 && !tok.geminate) {
                consonants.push({
                    start: tRel + burstDur * 0.5,
                    end: Math.min(tVoi, tRel + burstDur + 0.019),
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
                    endFloor: 0.14,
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
                hint: tok.geminate
                    ? '促音长闭塞后干净不送气除阻（~14 ms VOT）'
                    : '除阻冲直条 → 中短 VOT 起振',
            });
            tSylStart = tok.geminate ? tClStart : tRel;
            tVoicingOnset = tVoi;
            consConsumedInMora = votTotal + (tok.isPhraseInitial ? 0.0 : singleCl * 0.58);
            onsetF0Micro = tok.geminate ? 1.022 : 1.028;
        }
        else if (spec.type === 'stop_voiced') {
            const isSoftMedialG = Boolean(spec.medialLenition && prevEndedVoiced && !tok.geminate);
            if (isSoftMedialG) {
                const lenDur = scaleDur(0.036);
                const tStart = cursor;
                const tMid = tStart + lenDur * 0.52;
                const tVoi = tStart + lenDur;
                const velNasZ = 2150 * consFreqScale;
                pushKnot(tStart + 0.004, {
                    f0: f0Onset * 0.98,
                    av: 0.56,
                    rd: baseRd + 0.04,
                    voicedStop: 0.24,
                    wNas: 0.38,
                    nasZeroHz: velNasZ,
                    formants: blendFormants(prevFormants, locusForm, 0.70),
                });
                pushKnot(tMid, {
                    f0: f0Onset * 0.975,
                    av: 0.48,
                    rd: baseRd + 0.05,
                    voicedStop: 0.30,
                    wNas: 0.44,
                    nasZeroHz: velNasZ,
                    formants: locusForm,
                });
                pushKnot(tVoi - 0.003, {
                    f0: f0Onset * 0.99,
                    av: 0.76,
                    rd: spec.onsetRd,
                    voicedStop: 0.0,
                    wNas: 0.16,
                    nasZeroHz: velNasZ,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.34),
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
                consConsumedInMora = lenDur * 0.65;
                onsetF0Micro = 0.988;
            }
            else {
                const closureSec = spec.closureSec ?? 0.040;
                const burstSec = spec.burstSec ?? 0.0055;
                const votSec = spec.votSec ?? 0.007;
                const voiceBarAv = spec.voiceBarAv ?? 0.62;
                const voicedStopVal = spec.voicedStop ?? 0.84;
                const bp = spec.bp ?? [1000, 4000];
                const peaks = spec.peaks ?? [1600, 2500];
                const bw = spec.bw ?? [300, 500];
                const burstAmp = spec.burstAmp ?? 0.132;
                const clBase = closureSec * medialConsScale;
                const clDur = tok.geminate ? baseMora * 0.86 + scaleDur(clBase) : scaleDur(clBase);
                const burstDur = scaleDur(burstSec);
                const votDur = scaleDur(votSec);
                const tClStart = cursor;
                const tRel = tClStart + clDur;
                const tVoi = tRel + votDur;
                stopClosures.push({ start: tClStart, end: tRel });
                if (!prevEndedVoiced) {
                    anchorSilenceBefore(tClStart, f0Onset * 0.95, locusForm);
                }
                pushKnot(tClStart + 0.005, {
                    f0: f0Onset * 0.95,
                    av: voiceBarAv,
                    rd: baseRd + 0.06,
                    voicedStop: voicedStopVal,
                    formants: locusForm,
                });
                pushKnot(tRel - 0.003, {
                    f0: f0Onset * 0.96,
                    av: voiceBarAv * 0.96,
                    rd: baseRd + 0.04,
                    voicedStop: voicedStopVal,
                    formants: locusForm,
                });
                pushKnot(tVoi - 0.0015, {
                    f0: f0Onset * 0.974,
                    av: 0.76,
                    rd: spec.onsetRd,
                    voicedStop: 0.0,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.28),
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
                    stepMix: spec.stepMix ?? 0.18,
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
                consConsumedInMora = votDur + scaleDur(clBase) * 0.55;
                onsetF0Micro = 0.974;
            }
        }
        else if (spec.type === 'affricate_voiceless') {
            const closureSec = spec.closureSec ?? 0.034;
            const fricSec = spec.fricSec ?? 0.052;
            const aspSec = spec.aspSec ?? 0.006;
            const ahLevel = spec.ahLevel ?? 0.20;
            const popBp = spec.popBp ?? [2900, 7000];
            const popAmp = spec.popAmp ?? 0.11;
            const bp = spec.bp ?? [3450, 9800];
            const zeroHz = spec.zeroHz ?? 2480;
            const peaks = spec.peaks ?? [4980, 7120];
            const bw = spec.bw ?? [880, 1280];
            const jetLow = spec.jetLow ?? 4200;
            const softLpHz = spec.softLpHz ?? 10400;
            const fricAmp = spec.fricAmp ?? 0.30;
            const singleCl = Math.max(0.040 / speed, scaleDur(closureSec * (prevWasDevoiced ? 0.85 : 1.0)));
            const clDur = tok.geminate ? baseMora * 0.85 + singleCl * 0.72 : singleCl;
            const fricDur = Math.max(0.034, scaleDur(fricSec * medialConsScale) + votBiasSec * 0.5);
            const aspDur = Math.max(0.004, scaleDur(tok.geminate ? 0.004 : aspSec) + votBiasSec * 0.4);
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tFricEnd = tRel + fricDur;
            const tVoi = tFricEnd + aspDur;
            if (tok.devoiced) {
                plannedDevoicedVowelDur = Math.max(0.036 / speed, scaleDur(0.038));
            }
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
                f0: f0Onset * 1.022,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            if (tok.devoiced) {
                pushKnot(tFricEnd, {
                    f0: f0Onset * 1.022,
                    av: 0.0,
                    ah: ahLevel,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.30),
                });
                pushKnot(tVoi - 0.002, {
                    f0: f0Onset * 1.018,
                    av: 0.0,
                    ah: 0.20,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.48),
                });
            }
            else {
                pushKnot(tRel + fricDur * 0.42, {
                    f0: f0Onset * 1.022,
                    av: 0.0,
                    ah: ahLevel * 0.50,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.24),
                });
                const tAffAhZero = Math.max(tRel + fricDur * 0.68, tVoi - 0.0075);
                pushKnot(tAffAhZero, {
                    f0: f0Onset * 1.020,
                    av: 0.0,
                    ah: 0.0,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.38),
                });
                pushKnot(tVoi - 0.0015, {
                    f0: f0Onset * 1.018,
                    av: 0.0,
                    ah: 0.0,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.50),
                });
            }
            consonants.push({
                start: tRel,
                end: tRel + 0.004,
                kind: 'burst',
                bpLow: popBp[0] * consFreqScale,
                bpHigh: popBp[1] * consFreqScale,
                peak1: popBp[0] * 1.35 * consFreqScale,
                peak2: popBp[1] * 0.88 * consFreqScale,
                bw1: 480 * consFreqScale,
                bw2: 820 * consFreqScale,
                hpStages: 2,
                softLpHz: popBp[1] * 1.08 * consFreqScale,
                stepMix: 0.30,
                ampRel: popAmp * (tok.geminate ? 1.15 : tok.devoiced ? 1.28 : 1.0),
                attackMs: 0.65,
            });
            const affEnd = tok.devoiced ? tVoi + plannedDevoicedVowelDur - (hasNextInPhrase ? 0.0065 : 0.003) : tVoi;
            consonants.push({
                start: tRel,
                end: affEnd,
                kind: 'affricate',
                useJetModel: true,
                manner: 'affricate_asp',
                holdFrac: tok.devoiced ? 0.56 : 0.50,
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
                ampRel: fricAmp * (tok.geminate ? 1.10 : tok.devoiced ? 1.42 : 1.0),
                attackMs: 0.85,
                endFloor: tok.devoiced ? 0.22 : 0.24,
            });
            landmarks.push(tClStart, tRel, tVoi);
            addEvent(tRel, '除阻', `${phoneLabel} 塞擦除阻`);
            addEvent(tVoi, '摩擦结束', `${phoneLabel} 摩擦结束`);
            addPhone(tRel, tVoi, phoneLabel, 'affricate_release');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: tok.romaji.slice(0, -1),
                role: 'initial',
                hint: '塞擦除阻冲直条 → 清脆龈腭/齿龈咝音摩擦段',
            });
            tSylStart = tok.geminate ? tClStart : tRel;
            tVoicingOnset = tVoi;
            consConsumedInMora = (tVoi - tRel) * 0.78 + (tok.isPhraseInitial ? 0.0 : singleCl * 0.52);
            onsetF0Micro = 1.024;
        }
        else if (spec.type === 'affricate_voiced') {
            const closureSec = spec.closureSec ?? 0.023;
            const fricSec = spec.fricSec ?? 0.050;
            const voiceBarAv = spec.voiceBarAv ?? 0.44;
            const voicedStopVal = spec.voicedStop ?? 0.72;
            const bp = spec.bp ?? [3350, 9550];
            const zeroHz = spec.zeroHz ?? 2420;
            const peaks = spec.peaks ?? [4820, 6920];
            const bw = spec.bw ?? [860, 1260];
            const jetLow = spec.jetLow ?? 4080;
            const softLpHz = spec.softLpHz ?? 10050;
            const fricAmp = spec.fricAmp ?? 0.25;
            const isLenitedMedial = prevEndedVoiced && !tok.geminate;
            const clDur = isLenitedMedial
                ? scaleDur(0.010)
                : tok.geminate
                    ? baseMora * 0.85 + scaleDur(closureSec)
                    : scaleDur(closureSec);
            const fricDur = scaleDur(fricSec * (isLenitedMedial ? 0.92 : 1.0));
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + fricDur;
            if (!isLenitedMedial) {
                stopClosures.push({ start: tClStart, end: tRel });
            }
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tClStart, f0Onset * 0.95, locusForm);
            }
            pushKnot(tClStart + 0.004, {
                f0: f0Onset * 0.96,
                av: isLenitedMedial ? 0.42 : voiceBarAv,
                rd: baseRd + 0.04,
                voicedStop: isLenitedMedial ? 0.20 : voicedStopVal,
                formants: locusForm,
            });
            pushKnot(tRel + fricDur * 0.5, {
                f0: f0Onset * 0.975,
                av: 0.40,
                rd: baseRd + 0.05,
                voicedStop: 0.0,
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.34),
            });
            consonants.push({
                start: tRel,
                end: tVoi + 0.002,
                kind: isLenitedMedial ? 'fricative' : 'affricate',
                useJetModel: true,
                manner: isLenitedMedial ? 'fricative_sib' : 'affricate_asp',
                holdFrac: 0.50,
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
                attackMs: isLenitedMedial ? 12 : 1.5,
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
            consConsumedInMora = (tVoi - tClStart) * 0.65;
            onsetF0Micro = 0.978;
        }
        else if (spec.type === 'fricative_sib' ||
            spec.type === 'fricative_palatal' ||
            spec.type === 'fricative_bilabial' ||
            spec.type === 'fricative_glottal') {
            const fricSec = spec.fricSec ?? 0.076;
            const bp = spec.bp ?? [900, 4400];
            const peaks = spec.peaks ?? [1550, 2900];
            const bw = spec.bw ?? [600, 1000];
            const softLpHz = spec.softLpHz ?? 4600;
            const fricAmp = spec.fricAmp ?? 0.14;
            const isFinalDevoicedSu = Boolean(tok.devoiced && !hasNextInPhrase);
            const isWeakDevoicedFric = Boolean(tok.devoiced && (spec.type === 'fricative_bilabial' || spec.type === 'fricative_palatal'));
            const singleFric = tok.devoiced
                ? scaleDur(isFinalDevoicedSu
                    ? 0.068
                    : isWeakDevoicedFric
                        ? Math.max(0.064, fricSec * 1.02)
                        : fricSec * 0.86)
                : scaleDur(fricSec * medialConsScale);
            const fricDur = tok.geminate ? singleFric * 2.08 : singleFric;
            const tStart = cursor;
            const tEnd = tStart + fricDur;
            const dispLabel = tok.geminate ? `${phoneLabel}ː` : phoneLabel;
            if (tok.devoiced) {
                plannedDevoicedVowelDur = isFinalDevoicedSu
                    ? Math.max(0.068 / speed, scaleDur(0.074))
                    : Math.max(0.036 / speed, scaleDur(0.038));
            }
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tStart, f0Onset, locusForm);
            }
            // Hold ah === 0 for the first 5.8 ms inside the voiceless fricative so Gaussian fast-track
            // smoothing (~5.4 ms support) NEVER bleeds backward into a preceding voiced vowel (e.g. ま in 咲きました, で in です)!
            pushKnot(tStart + 0.0058, {
                f0: f0Onset,
                av: 0.0,
                ah: 0.0,
                rd: spec.onsetRd,
                formants: locusForm,
            });
            const rawAhMid = spec.type === 'fricative_sib'
                ? tok.devoiced
                    ? isFinalDevoicedSu
                        ? 0.16
                        : 0.12
                    : 0.03
                : (spec.ahLevel ?? 0.16) * (!tok.isPhraseInitial && !tok.geminate ? 0.82 : 1.0);
            if (tok.devoiced) {
                pushKnot(tStart + Math.max(0.011, fricDur * 0.26), {
                    f0: f0Onset * 1.008,
                    av: 0.0,
                    ah: rawAhMid * 0.72,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.16),
                });
                pushKnot(tStart + fricDur * 0.58, {
                    f0: f0Onset * 1.015,
                    av: 0.0,
                    ah: rawAhMid,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.34),
                });
                pushKnot(tEnd - 0.0025, {
                    f0: f0Onset * 1.018,
                    av: 0.0,
                    ah: isFinalDevoicedSu ? 0.22 : 0.17,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.52),
                });
            }
            else {
                pushKnot(tStart + Math.max(0.011, fricDur * 0.36), {
                    f0: f0Onset * 1.010,
                    av: 0.0,
                    ah: rawAhMid,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.26),
                });
                pushKnot(Math.max(tStart + fricDur * 0.62, tEnd - 0.013), {
                    f0: f0Onset * 1.015,
                    av: 0.0,
                    ah: rawAhMid * 0.18,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.44),
                });
                pushKnot(Math.max(tStart + fricDur * 0.78, tEnd - 0.0075), {
                    f0: f0Onset * 1.017,
                    av: 0.0,
                    ah: 0.0,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.52),
                });
                pushKnot(tEnd - 0.0015, {
                    f0: f0Onset * 1.018,
                    av: 0.0,
                    ah: 0.0,
                    rd: spec.onsetRd,
                    formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.60),
                });
            }
            const useJet = spec.type === 'fricative_sib' || spec.type === 'fricative_palatal';
            const suShift = tok.cons === 's' && tok.vowel === 'u' ? 0.90 : 1.0;
            const fricSoundEnd = tok.devoiced
                ? tEnd + plannedDevoicedVowelDur - (isFinalDevoicedSu ? 0.002 : hasNextInPhrase ? 0.0065 : 0.003)
                : spec.type === 'fricative_glottal'
                    ? tEnd - 0.003
                    : tEnd;
            const effReleaseMs = isFinalDevoicedSu
                ? 68
                : tok.devoiced
                    ? 24
                    : 15;
            // [JP-04] Boost devoiced [ɸ] (`複雑な` ふ) & [ç] (`ひ`) by +6.5..+7.5 dB so devoiced initial moras are never swallowed
            const devoicedFricBoost = isWeakDevoicedFric
                ? spec.type === 'fricative_bilabial'
                    ? 2.35
                    : 2.05
                : tok.devoiced && tok.isPhraseInitial
                    ? 1.32
                    : 1.0;
            const effAmpRel = isFinalDevoicedSu
                ? fricAmp * 0.92
                : fricAmp * (tok.geminate ? 1.06 : devoicedFricBoost);
            consonants.push({
                start: tStart,
                end: fricSoundEnd,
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
                ampRel: effAmpRel,
                attackMs: isWeakDevoicedFric ? 11 : isFinalDevoicedSu ? 18 : tok.geminate ? 20 : (spec.attackMs ?? 22),
                releaseMs: effReleaseMs,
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
            consConsumedInMora = singleFric * (tok.isPhraseInitial ? 0.45 : 0.68);
            onsetF0Micro = 1.018;
        }
        else if (spec.type === 'nasal') {
            const holdSec = spec.holdSec ?? 0.056;
            const holdAv = spec.holdAv ?? 0.70;
            const wNas = spec.wNas ?? 0.90;
            const nasZeroHz = spec.nasZeroHz ?? 1520;
            const holdDur = scaleDur(holdSec * medialConsScale);
            const tStart = cursor;
            const tEnd = tStart + holdDur;
            const nz = nasZeroHz * consFreqScale;
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tStart, f0Onset * 0.97, locusForm);
                landmarks.push(tStart);
            }
            pushKnot(tStart + 0.006, {
                f0: f0Onset * 0.985,
                av: holdAv * 0.88,
                rd: baseRd + 0.05,
                wNas,
                nasZeroHz: nz,
                formants: locusForm,
            });
            pushKnot(tEnd - 0.004, {
                f0: f0Onset * 0.996,
                av: holdAv,
                rd: baseRd + 0.03,
                wNas: wNas * 0.84,
                nasZeroHz: nz,
                formants: blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.26),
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
            consConsumedInMora = holdDur * 0.62;
        }
        else if (spec.type === 'tap') {
            // Calibrated Japanese Apico-Alveolar Tap / Flap [ɾ] (Iteration 3):
            // True apico-alveolar locus (F2 ~ 1920 Hz, F3 ~ 2890 Hz -> zero velar pinch after /u, o/),
            // fast-landmark 21 ms V-notch (~11 dB tongue-tip graze) with minimal neck-wall murmur
            // (voicedStop = 0.06 intervocalic) and crisp 3.4/4.9 kHz alveolar flick, zero [d] stop boom!
            const tapSec = spec.tapSec ?? 0.021;
            const bp = spec.bp ?? [2400, 6300];
            const peaks = spec.peaks ?? [3420, 4920];
            const bw = spec.bw ?? [560, 900];
            const softLpHz = spec.softLpHz ?? 6650;
            const burstAmp = spec.burstAmp ?? 0.052;
            const isPalatalTap = specKey === 'ɾj';
            const isIntervocalicTap = prevEndedVoiced;
            const rawTap = isPalatalTap ? 0.025 : isIntervocalicTap ? tapSec : tapSec * 1.12;
            const tapDur = isPalatalTap
                ? clamp(scaleDur(rawTap), 0.024, 0.027)
                : isIntervocalicTap
                    ? clamp(scaleDur(rawTap), 0.019, 0.023)
                    : clamp(scaleDur(rawTap), 0.021, 0.026);
            const tStart = cursor;
            const tMid = tStart + tapDur * 0.50;
            const tEnd = tStart + tapDur;
            if (!isIntervocalicTap) {
                anchorSilenceBefore(tStart, f0Onset * 0.98, locusForm);
            }
            pushKnot(tStart + 0.002, {
                f0: f0Onset * 0.99,
                av: isPalatalTap ? 0.20 : isIntervocalicTap ? 0.30 : 0.28,
                rd: baseRd + 0.05,
                voicedStop: isIntervocalicTap ? 0.04 : 0.14,
                wLat: 0.06,
                formants: isIntervocalicTap ? blendFormants(prevFormants, locusForm, 0.88) : locusForm,
            });
            pushKnot(tMid, {
                f0: f0Onset * 0.985,
                av: isPalatalTap ? 0.08 : isIntervocalicTap ? 0.15 : 0.21,
                rd: baseRd + 0.08,
                voicedStop: isIntervocalicTap ? 0.05 : 0.18,
                wLat: 0.10,
                bw1: bwBase[0] + 34,
                bw2: bwBase[1] + 42,
                formants: locusForm,
            });
            pushKnot(tEnd - 0.001, {
                f0: f0Onset * 0.998,
                av: isPalatalTap ? 0.72 : 0.80,
                rd: spec.onsetRd,
                voicedStop: 0.0,
                wLat: 0.0,
                formants: isPalatalTap && palatalStartForm
                    ? blendFormants(locusForm, palatalStartForm, 0.62)
                    : blendFormants(locusForm, palatalStartForm ?? mainVForm, 0.30),
            });
            consonants.push({
                start: tEnd - 0.002,
                end: tEnd + 0.0042,
                kind: 'burst',
                bpLow: bp[0] * consFreqScale,
                bpHigh: bp[1] * consFreqScale,
                peak1: peaks[0] * consFreqScale,
                peak2: peaks[1] * consFreqScale,
                bw1: bw[0] * consFreqScale,
                bw2: bw[1] * consFreqScale,
                hpStages: 2,
                softLpHz: softLpHz * consFreqScale,
                stepMix: isIntervocalicTap ? 0.0 : 0.04,
                ampRel: isIntervocalicTap ? burstAmp * 0.95 : burstAmp * 1.15,
                attackMs: 0.85,
            });
            landmarks.push(tStart, tMid, tEnd);
            addEvent(tEnd, '闪音触拍', `${phoneLabel} 舌尖闪音释放`);
            addPhone(tStart, tEnd, phoneLabel, 'tap');
            targetGuideSegments.push({
                label: phoneLabel,
                pinyinPart: 'r',
                role: 'initial',
                hint: '约 21 ms 轻巧舌尖弹音 [ɾ] 瞬态轻触 → 迅速恢复元音',
            });
            tSylStart = tStart;
            tVoicingOnset = tEnd;
            consConsumedInMora = tapDur * 0.82;
        }
        else if (spec.type === 'glide') {
            const holdSec = spec.holdSec ?? 0.041;
            const holdAv = spec.holdAv ?? 0.70;
            const holdDur = scaleDur(holdSec * medialConsScale);
            const tStart = cursor;
            const tEnd = tStart + holdDur;
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tStart, f0Onset * 0.985, locusForm);
                landmarks.push(tStart);
            }
            pushKnot(tStart + 0.005, {
                f0: f0Onset * 0.992,
                av: prevEndedVoiced ? 0.54 : holdAv * 0.88,
                rd: baseRd + 0.04,
                formants: prevEndedVoiced ? blendFormants(prevFormants, locusForm, 0.76) : locusForm,
            });
            pushKnot(tEnd - 0.004, {
                f0: f0Onset,
                av: holdAv * 1.08,
                rd: baseRd + 0.02,
                formants: blendFormants(locusForm, mainVForm, 0.42),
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
            consConsumedInMora = holdDur * 0.65;
        }
        else {
            // [JP-05] Phrase/clause-initial onsetless short vowel (`雨が`, `明日の`):
            // Do NOT dump full consonant+vowel mora budget onto steady vowel plateau (which stretches `あ` into `アー`).
            const initPrePad = !prevEndedVoiced && !tok.long ? scaleDur(0.022) : 0.0;
            const tVoi = cursor + initPrePad;
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tVoi, f0Onset, mainVForm);
                landmarks.push(tVoi);
            }
            addEvent(tVoi, '浊音起振', `${tok.kana} 元音起振`);
            tSylStart = tVoi;
            tVoicingOnset = tVoi;
            if (!tok.long) {
                consConsumedInMora = !prevEndedVoiced ? scaleDur(0.048) : scaleDur(0.024);
            }
        }
        // ----- B. Vowel Nucleus (1-mora short vs 2-mora long vs Devoiced) -----
        const vowelMoras = tok.long ? 2 : 1;
        let vowelDur;
        if (tok.devoiced) {
            vowelDur =
                plannedDevoicedVowelDur > 0.0
                    ? plannedDevoicedVowelDur
                    : Math.max(0.036 / speed, (baseMora - consConsumedInMora) * 0.52);
        }
        else if (tok.long) {
            const minShortV = (phraseMoras >= 4 ? 0.064 : 0.074) / speed;
            const singleVDur = Math.max(minShortV, baseMora - consConsumedInMora);
            vowelDur = singleVDur + baseMora * (tok.isPhraseFinal ? 1.08 : 1.02);
        }
        else {
            const preSokuonClip = nextHasGeminate ? 0.84 : 1.0;
            const phraseFinalStretch = tok.isPhraseFinal && phraseMoras >= 3 ? 1.12 : 1.0;
            const minShortV = (phraseMoras >= 4 ? 0.062 : 0.070) / speed;
            vowelDur = Math.max(minShortV, (baseMora - consConsumedInMora) * preSokuonClip * phraseFinalStretch);
        }
        const tVowelEnd = tVoicingOnset + vowelDur;
        const baseVDisp = tok.vowel === 'u' ? 'ɯ' : tok.vowel;
        const vowelPhoneText = tok.devoiced
            ? `${baseVDisp}\u0325`
            : tok.long
                ? `${baseVDisp}ː`
                : baseVDisp;
        if (tok.devoiced) {
            const isFinalBreathTail = !hasNextInPhrase;
            addEvent(tVoicingOnset, '元音清化', `${tok.kana} [${vowelPhoneText}] 高元音清化`);
            if (isFinalBreathTail) {
                pushKnot(tVoicingOnset + 0.005, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.24,
                    rd: baseRd + 0.03,
                    formants: blendFormants(locusForm, mainVForm, 0.70),
                });
                pushKnot(tVoicingOnset + vowelDur * 0.48, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.135,
                    rd: baseRd + 0.03,
                    formants: mainVForm,
                });
                pushKnot(tVowelEnd - 0.006, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.02,
                    rd: baseRd + 0.025,
                    formants: mainVForm,
                });
                pushKnot(tVowelEnd, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.02,
                    formants: mainVForm,
                });
            }
            else {
                // Phrase-medial devoiced [i̥, ɯ̥]: strictly contain ah inside the devoiced mora,
                // shutting ah cleanly to 0.0 >= 7.5 ms before tVowelEnd so zero breathiness leaks forward!
                pushKnot(tVoicingOnset + 0.004, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.17,
                    rd: baseRd + 0.025,
                    formants: blendFormants(locusForm, mainVForm, 0.70),
                });
                pushKnot(tVoicingOnset + vowelDur * 0.38, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.105,
                    rd: baseRd + 0.025,
                    formants: mainVForm,
                });
                const tDevAhZero = Math.max(tVoicingOnset + vowelDur * 0.64, tVowelEnd - 0.0075);
                pushKnot(tDevAhZero, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.02,
                    formants: nextLocusForm ? blendFormants(mainVForm, nextLocusForm, 0.24) : mainVForm,
                });
                pushKnot(tVowelEnd - 0.0015, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.02,
                    formants: nextLocusForm ? blendFormants(mainVForm, nextLocusForm, 0.34) : mainVForm,
                });
            }
            landmarks.push(tVowelEnd);
            addEvent(tVowelEnd, '元音结束', `${tok.kana} 清化元音结束`);
            addPhone(tVoicingOnset, tVowelEnd, vowelPhoneText, 'devoiced_vowel');
            targetGuideSegments.push({
                label: vowelPhoneText,
                pinyinPart: tok.vowel,
                role: 'final',
                hint: '高元音清化段（无声带基频横杠，保留清晰元音共振峰气声平滑衔接）',
            });
            prevEndedVoiced = false;
            prevWasDevoiced = true;
            prevEndSt = evalJapanesePitchSt(tok, 1.0, prevEndSt, phrModel).st;
        }
        else {
            const isSeamlessHiatus = spec.type === 'zero' && prevEndedVoiced;
            const locusWeight = isSeamlessHiatus ? 0.60 : (spec.locusWeight ?? 0.52);
            const transDur = Math.min(vowelDur * 0.44, scaleDur(isSeamlessHiatus ? 0.044 : (spec.transSec ?? 0.034)));
            const effectiveStartForm = isSeamlessHiatus ? prevFormants : locusForm;
            const glideDur = palatalStartForm ? Math.min(vowelDur * (specKey === 'ɾj' ? 0.42 : 0.36), scaleDur(specKey === 'ɾj' ? 0.056 : 0.046)) : 0.0;
            const anticDur = nextLocusForm
                ? Math.min(vowelDur * 0.26, scaleDur(nextHasGeminate ? 0.036 : 0.026))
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
                    const wAnt = (nextHasGeminate ? 0.36 : 0.24) * (0.5 - 0.5 * Math.cos(Math.PI * u));
                    f = blendFormants(f, nextLocusForm, wAnt);
                }
                return f;
            };
            const isNasalOnset = spec.type === 'nasal';
            const isTapOnset = spec.type === 'tap';
            const iniNasZero = isNasalOnset
                ? (spec.nasZeroHz ?? 1520) * consFreqScale
                : defaultNasZero;
            const needsCleanEnd = !hasNextInPhrase || nextStartsVoiceless || Boolean(tok.glottalCut);
            const hasAccentStar = tok.moraPitches.includes('H*');
            const avPeak = hasAccentStar ? 0.95 : tok.isPhraseFinal ? 0.88 : 0.91;
            if (hasAccentStar) {
                const starFrac = vowelMoras === 2 && tok.accentedMoraOffset === 0 ? 0.38 : 0.52;
                addEvent(tVoicingOnset + vowelDur * starFrac, '音调降阶', `${tok.kana} 音调核降阶`);
            }
            const isFricOnset = spec.type === 'fricative_sib' ||
                spec.type === 'fricative_palatal' ||
                spec.type === 'fricative_bilabial' ||
                spec.type === 'fricative_glottal';
            const numKnots = tok.long ? 10 : 7;
            const stepDt = vowelDur / numKnots;
            for (let k = 0; k <= numKnots; k++) {
                const frac = k / numKnots;
                const rawTK = tVoicingOnset + frac * vowelDur;
                const tK = k === 0 && knots.length > 0 && rawTK <= knots[knots.length - 1].t + 1e-4
                    ? knots[knots.length - 1].t + 0.001
                    : rawTK;
                const tc = evalJapanesePitchSt(tok, frac, prevEndSt, phrModel);
                const dtOn = tK - tVoicingOnset;
                const microF0 = dtOn < 0.022 ? 1.0 + (onsetF0Micro - 1.0) * (1.0 - dtOn / 0.022) : 1.0;
                const f0K = f0FromSt(tc.st) * microF0;
                const f0EffortRd = clamp(-0.01 * (tc.st / 3.0), -0.015, 0.015);
                const carryNas = isNasalOnset && dtOn < 0.046 ? 0.68 * Math.pow(1.0 - dtOn / 0.046, 1.65) : 0.0;
                const preNas = nextTok && nextTok.unitType === 'N' && frac > 0.68
                    ? 0.34 * Math.pow((frac - 0.68) / 0.32, 1.25)
                    : 0.0;
                const wNasK = Math.max(carryNas, preNas);
                const rise = isSeamlessHiatus
                    ? 0.90 + 0.10 * Math.sin(Math.PI * Math.min(1.0, frac * 1.5))
                    : 1.0 - (isNasalOnset || isTapOnset ? 0.16 : 0.28) * Math.exp(-frac / 0.12);
                const relax = nextHasGeminate || tok.glottalCut
                    ? 1.0
                    : frac > 0.40
                        ? 1.0 -
                            (tok.isPhraseFinal ? 0.32 : needsCleanEnd ? 0.18 : 0.11) *
                                Math.pow((frac - 0.40) / 0.60, 1.38)
                        : 1.0;
                let avK = avPeak * rise * relax;
                let rdExtra = 0.0;
                if (k === 0) {
                    if (isSeamlessHiatus) {
                        avK = tok.isApInitial ? avPeak * 0.74 : avPeak * 0.86;
                        rdExtra = tok.isApInitial ? 0.015 : 0.005;
                    }
                    else {
                        avK = isNasalOnset || isTapOnset ? avPeak * 0.84 : isFricOnset ? avPeak * 0.58 : avPeak * 0.66;
                    }
                }
                else if (k === numKnots && needsCleanEnd) {
                    // Monotonic pre-offset knot strictly after k = numKnots - 1 (eliminates PCHIP double-bounce!)
                    const taperDt = Math.min(0.0065, stepDt * 0.48);
                    const tTaper = tK - taperDt;
                    if (nextHasGeminate || tok.glottalCut) {
                        pushKnot(tTaper, {
                            f0: f0K,
                            av: avPeak * 0.74,
                            rd: baseRd + tc.rdMod + f0EffortRd - 0.02,
                            ah: 0.0,
                            wNas: 0.0,
                            creak: 0.0,
                            formants: sampleFormantsAt(tTaper),
                        });
                        avK = 0.0;
                        rdExtra = -0.01;
                    }
                    else {
                        pushKnot(tTaper, {
                            f0: f0K,
                            av: avPeak * (hasNextInPhrase ? 0.44 : 0.30),
                            rd: baseRd + tc.rdMod + f0EffortRd + (hasNextInPhrase ? 0.02 : 0.03),
                            ah: 0.0,
                            wNas: 0.0,
                            creak: 0.0,
                            formants: sampleFormantsAt(tTaper),
                        });
                        avK = 0.0;
                        rdExtra = hasNextInPhrase ? 0.025 : 0.035;
                    }
                }
                else if (k === numKnots) {
                    const nextIsZeroSameAp = Boolean(nextTok && nextTok.unitType === 'cv' && nextTok.cons === 'zero' && !nextTok.isApInitial);
                    const nextIsTap = Boolean(nextTok && nextTok.unitType === 'cv' && (nextTok.cons === 'ɾ' || nextTok.cons === 'ɾj'));
                    avK = nextIsZeroSameAp ? avPeak * 0.86 : nextIsTap ? avPeak * 0.58 : avPeak * 0.62;
                }
                pushKnot(tK, {
                    f0: f0K,
                    av: avK,
                    rd: baseRd + tc.rdMod + f0EffortRd + rdExtra,
                    ah: 0.0,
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
            prevWasDevoiced = false;
            prevFormants = sampleFormantsAt(tVowelEnd);
            prevEndSt = evalJapanesePitchSt(tok, 1.0, prevEndSt, phrModel).st;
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
            const endPhraseF0 = prevEndSt !== null ? f0FromSt(prevEndSt) : f0Ref * 0.90;
            pushKnot(tVowelEnd + 0.005, {
                f0: endPhraseF0,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.02,
                wNas: 0.0,
                formants: prevFormants,
            });
        }
        cursor = tVowelEnd;
    }
    const totalDuration = cursor + tailSil;
    pushKnot(totalDuration, {
        f0: prevEndSt !== null ? f0FromSt(prevEndSt) : f0Ref * 0.90,
        av: 0.0,
        ah: 0.0,
        rd: baseRd + 0.02,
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
