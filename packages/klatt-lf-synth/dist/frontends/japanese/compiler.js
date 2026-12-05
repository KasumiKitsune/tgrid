/**
 * klatt-lf-synth — Japanese Utterance Trajectory & Millisecond Ground-Truth Compiler
 *
 * Implements continuous 2nd-order critically-damped Fujisaki Tokyo pitch-accent contours
 * (頭高/中高/尾高/平板 + 初頭低下 + catathesis downstep), silent-pause Fujisaki F0 pre-positioning,
 * 0.5x–2.5x non-linear agile consonant scaling, accent-coupled dynamic Klatt `tiltDb`,
 * labiodental voiced fricative [v], crisp phrase-initial/post-nasal [dz, dʑ] & [kɯ] transients,
 * agile 20–23 ms alveolar tap [ɾ], seamless high-vowel devoicing [i̥, ɯ̥],
 * 4-way homorganic moraic nasal allophony, and gap-free monotonic ground-truth alignment tiers.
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
const dbToGain = (db) => Math.pow(10.0, db / 20.0);
const cosSmooth = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0.0, 1.0));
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
        const apMeta = new Map();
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
            const metaItem = {
                apIdx,
                apCount: aps.length,
                apStartMora: apMoraStart,
                apMoras,
                hasStar,
                starMoraInAp: starIdx,
                firstHighMoraInAp: firstHighIdx,
                dsLevel,
            };
            for (const sy of ap) {
                apMeta.set(sy, metaItem);
            }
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
            apMeta,
        };
        for (const sy of phr) {
            map.set(sy, model);
        }
    }
    return map;
}
function evalJapaneseSubglottalEnvelope(sy, u, phraseModel) {
    if (!phraseModel || phraseModel.totalMoras < 3) {
        return { gainMul: 1.0, tiltAddDb: 0.0, rdAdd: 0.0, isPostNuclearTail: false };
    }
    const cu = clamp(u, 0.0, 1.0);
    const vowelMoras = sy.long ? 2 : 1;
    const gemOffset = sy.geminate ? 1.0 : 0.0;
    const localMora = gemOffset + cu * vowelMoras;
    const mStart = phraseModel.sylStartMora.get(sy) ?? 0;
    const m = mStart + localMora;
    const uPhr = clamp(m / Math.max(1, phraseModel.totalMoras), 0.0, 1.0);
    // Breath-group subglottal pressure arch across multi-mora connected phrase
    let phraseArch = 1.0;
    if (!sy.isQuestionFinal) {
        const peakU = 0.34;
        const startVal = phraseModel.totalMoras >= 5 ? 0.965 : 0.985;
        const peakVal = phraseModel.totalMoras >= 5 ? 1.045 : 1.025;
        const endVal = phraseModel.isSentence ? 0.90 : 0.945;
        if (uPhr <= peakU) {
            phraseArch = startVal + (peakVal - startVal) * cosSmooth(uPhr / peakU);
        }
        else {
            phraseArch = peakVal + (endVal - peakVal) * cosSmooth((uPhr - peakU) / (1.0 - peakU));
        }
    }
    const vowelPitches = sy.geminate ? sy.moraPitches.slice(1) : sy.moraPitches;
    const lastPitch = vowelPitches[vowelPitches.length - 1] ?? 'L';
    const curVowelMoraIdx = vowelPitches.length > 1 && cu >= 0.5 ? 1 : 0;
    const curPitch = vowelPitches[curVowelMoraIdx] ?? lastPitch;
    const meta = phraseModel.apMeta.get(sy);
    let apDb = 0.0;
    let tiltAddDb = 0.0;
    let rdAdd = 0.0;
    let isPostNuclearTail = false;
    if (meta) {
        const mInAp = m - meta.apStartMora;
        if (meta.hasStar && meta.starMoraInAp >= 0) {
            if (curPitch === 'H*' || mInAp <= meta.starMoraInAp + 0.48) {
                // Cohesive bright glottal support along rising/high span up to accent nucleus (`ꜜ`)
                apDb = curPitch === 'H*' ? 0.38 : curPitch === 'H' ? 0.24 : -0.10;
                tiltAddDb = curPitch === 'H*' ? -0.22 : curPitch === 'H' ? -0.14 : 0.0;
                rdAdd = -0.008;
            }
            else if (curPitch === 'L') {
                // Post-nuclear unaccented L tail after `ꜜ`: gentle -1.35 ~ -1.70 dB drop & +1.15 dB warm tilt
                isPostNuclearTail = true;
                const postFrac = clamp((mInAp - meta.starMoraInAp - 0.32) / 1.15, 0.35, 1.0);
                apDb = -(1.25 + 0.38 * postFrac);
                tiltAddDb = 1.15 * (0.65 + 0.35 * postFrac);
                rdAdd = 0.014 * postFrac;
            }
        }
        else {
            // Unaccented Heiban AP: soft initial L rise into cohesive H plateau + subtle catathesis softening
            const dsSoftDb = meta.dsLevel >= 1 ? -0.45 * Math.min(2.0, meta.dsLevel) : 0.0;
            if (curPitch === 'L' && mInAp < 0.95) {
                apDb = -0.22 + dsSoftDb;
                tiltAddDb = 0.20;
            }
            else {
                const plateauRelax = clamp((mInAp - 1.2) / Math.max(1.5, meta.apMoras), 0.0, 1.0);
                apDb = 0.22 - 0.34 * plateauRelax + dsSoftDb;
                tiltAddDb = -0.12 + 0.28 * plateauRelax;
            }
        }
    }
    // Effort-coupled tail warmth on sentence-final exhalation
    if (!sy.isQuestionFinal && phraseModel.isSentence && uPhr > 0.72) {
        const tailU = cosSmooth((uPhr - 0.72) / 0.28);
        tiltAddDb += 0.55 * tailU;
        rdAdd += 0.010 * tailU;
    }
    const gainMul = clamp(phraseArch * dbToGain(apDb), 0.78, 1.07);
    return { gainMul, tiltAddDb, rdAdd, isPostNuclearTail };
}
function evalJapanesePitchSt(sy, u, prevEndSt, phraseModel) {
    const cu = clamp(u, 0.0, 1.0);
    const vowelMoras = sy.long ? 2 : 1;
    const gemOffset = sy.geminate ? 1.0 : 0.0;
    const localMora = gemOffset + cu * vowelMoras;
    if (!phraseModel) {
        return { st: 0.0, rdMod: 0.0, creak: 0.0, tiltDb: 0.0 };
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
    const curVowelMoraIdx = vowelPitches.length > 1 && cu >= 0.5 ? 1 : 0;
    const curPitch = vowelPitches[curVowelMoraIdx] ?? lastPitch;
    let rdMod = lastPitch === 'H*' ? -0.022 : lastPitch === 'H' ? -0.012 : 0.014;
    const creak = 0.0;
    if (sy.isQuestionFinal) {
        st += (phraseModel.isSentence ? 4.4 : 5.0) * Math.pow(Math.max(0.0, cu - 0.28) / 0.72, 1.30);
        rdMod -= 0.012 * cu;
    }
    else if (sy.isPhraseFinal && sy.kana === 'ね' && phraseModel.totalMoras >= 4) {
        st += 1.35 * Math.sin(Math.PI * Math.pow(cu, 0.80));
    }
    else if (sy.isPhraseFinal && lastPitch === 'L') {
        st -= (phraseModel.isSentence ? 1.15 : 0.65) * Math.pow(cu, 1.25);
        rdMod += 0.018 * cu;
    }
    else if (sy.isPhraseFinal && lastPitch === 'H' && phraseModel.isSentence) {
        st -= 0.45 * Math.pow(cu, 1.35);
        rdMod += 0.012 * cu;
    }
    rdMod = clamp(rdMod, -0.04, 0.04);
    if (prevEndSt !== null && cu < 0.22) {
        const wCarry = 0.22 * Math.pow(1.0 - cu / 0.22, 1.85);
        st = st * (1.0 - wCarry) + prevEndSt * wCarry;
    }
    // 4. Accent-coupled dynamic Klatt spectral tilt (`tiltDb`):
    //    - Fujisaki Accent Nucleus (`H*`): crisp harmonic brightening (-1.5 ~ -2.2 dB)
    //    - Catathesis Downstep (`downstepLevel >= 1`) & post-nuclear / phrase-final tail:
    //      warm, gentle positive spectral-tilt damping (+2.5 ~ +5.0 dB)
    const subgEnv = evalJapaneseSubglottalEnvelope(sy, cu, phraseModel);
    rdMod = clamp(rdMod + subgEnv.rdAdd, -0.04, 0.04);
    const ds = sy.downstepLevel ?? 0;
    const isPostNuclearLowInWord = subgEnv.isPostNuclearTail ||
        (sy.wordAccent > 0 &&
            curPitch === 'L' &&
            (!sy.isApInitial || (sy.accentedMoraOffset >= 0 && (sy.geminate ? curVowelMoraIdx + 1 : curVowelMoraIdx) > sy.accentedMoraOffset)));
    let tiltDb;
    if (curPitch === 'H*') {
        const arch = 0.82 + 0.18 * Math.sin(Math.PI * cu);
        const basePeak = ds >= 1.0 ? -1.68 : -2.02;
        tiltDb = basePeak * arch + subgEnv.tiltAddDb;
    }
    else if (curPitch === 'H') {
        if (ds >= 1.0) {
            tiltDb = 2.65 + 0.55 * Math.min(2.0, ds - 1.0) + subgEnv.tiltAddDb * 0.4;
        }
        else {
            tiltDb = -0.68 + subgEnv.tiltAddDb;
        }
    }
    else {
        if (ds >= 1.0 || isPostNuclearLowInWord) {
            tiltDb = 2.15 + 0.60 * Math.min(2.0, ds) + (isPostNuclearLowInWord ? 0.45 : 0.0) + subgEnv.tiltAddDb * 0.65;
        }
        else {
            tiltDb = 0.75 * (1.0 - 0.50 * cu) + subgEnv.tiltAddDb;
        }
    }
    if (sy.isQuestionFinal) {
        tiltDb = tiltDb * (1.0 - 0.65 * cu) - 1.35 * Math.pow(cu, 1.2);
    }
    else if (sy.isPhraseFinal) {
        const endTiltTarget = lastPitch === 'L'
            ? phraseModel.isSentence
                ? 4.65
                : 3.75
            : phraseModel.isSentence
                ? 3.35
                : 2.75;
        const endBlend = Math.pow(cu, 1.15);
        tiltDb = tiltDb + (Math.max(tiltDb, endTiltTarget) - tiltDb) * endBlend;
    }
    tiltDb = clamp(tiltDb, -2.2, 5.0);
    return { st, rdMod, creak, tiltDb };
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
    const speed = clamp(overrides.speed ?? 1.0, 0.5, 2.5, 1.0);
    const votBiasSec = clamp(overrides.votBiasMs ?? 0.0, -30, 40, 0.0) * 0.001;
    const nasalBias = clamp(overrides.nasalBias ?? 0.0, -0.4, 0.4, 0.0);
    const devoicing = overrides.devoicing !== false;
    // Non-linear consonant agile speed scaling (0.35x floor at 2.5x + high-speed obstruent clarity boost)
    const consSpeedMul = speed === 1.0
        ? 1.0
        : speed > 1.0
            ? Math.max(0.35, Math.pow(speed, -1.15))
            : Math.pow(speed, -0.68);
    const fastRatio = speed > 1.0 ? clamp((speed - 1.0) / 1.5, 0.0, 1.0) : 0.0;
    const highSpeedObstrBoost = 1.0 + 0.16 * fastRatio;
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
    // Open-glottis bandwidth widening during voiceless aspiration, /h/, and devoiced vowels [i̥, ɯ̥]
    const openGlotBw1Full = (isMale ? 205.0 : 225.0) * profile.bwScale[0];
    const openGlotBw2Full = (isMale ? 152.0 : 170.0) * profile.bwScale[1];
    const openGlotBw1Mid = (isMale ? 154.0 : 172.0) * profile.bwScale[0];
    const openGlotBw2Mid = (isMale ? 124.0 : 140.0) * profile.bwScale[1];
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
    const getSyllableInitialTargetFormants = (sy) => {
        if (!sy)
            return getVowelFormants('a');
        if (sy.unitType === 'N') {
            return getVowelFormants('N_uvular', false);
        }
        const sk = selectConsonantSpecKey(sy.cons, sy.vowel);
        const sp = CONSONANT_SPECS_FEMALE[sk];
        if (sp && sp.locus) {
            return [
                sp.locus[0] * locusFreqScale,
                sp.locus[1] * locusFreqScale,
                sp.locus[2] * locusFreqScale,
                sp.locus[3] * locusFreqScale,
            ];
        }
        return getVowelFormants(selectVowelKey(sy.cons, sy.vowel));
    };
    const f0FromSt = (st) => clamp(f0Ref * Math.pow(2.0, (st * f0SpanEff) / 12.0), 58.0, 560.0);
    /**
     * Compute the true Fujisaki target F0 & tiltDb at the onset of `sy` after silence/pause,
     * eliminating upward F0 scooping on voiced/Atamadaka phrase-initial syllables (e.g. なみだ, いのち, ざくら).
     */
    const computePostSilenceOnsetTarget = (sy) => {
        if (!sy)
            return { f0: f0Ref * 0.94, tiltDb: 2.5 };
        const model = fujisakiModels.get(sy);
        const p0 = evalJapanesePitchSt(sy, 0.0, null, model);
        return { f0: f0FromSt(p0.st), tiltDb: p0.tiltDb };
    };
    let lastTiltDb = 0.0;
    const pushKnot = (t, props) => {
        const minT = knots.length > 0 ? knots[knots.length - 1].t + 1e-4 : 0.0;
        const safeT = Math.max(minT, t);
        const avVal = clamp(props.av ?? 0.0, 0.0, 1.15);
        const rawRd = props.rd ?? baseRd;
        const boundedRd = avVal > 0.05 ? clamp(rawRd, baseRd - 0.072, baseRd + 0.075) : rawRd;
        const tiltVal = clamp(props.tiltDb ?? lastTiltDb, -2.5, 5.5);
        lastTiltDb = tiltVal;
        const f = props.formants;
        knots.push({
            t: safeT,
            f0: props.f0 ?? f0Ref,
            av: avVal,
            rd: clamp(boundedRd + rdBias, 0.55, 2.45),
            ah: clamp(props.ah ?? 0.0, 0.0, 1.1),
            tiltDb: tiltVal,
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
    let hasPrevInPhrase = false;
    let prevEndedWithMoraicN = false;
    let prevWasMoraicN = false;
    let prevWasDevoiced = false;
    let prevEndSt = null;
    let prevEndF0 = f0Ref;
    let prevEndAv = 0.0;
    const firstSyl = tokens.find(isJapaneseSyllableToken);
    const firstFormants = getSyllableInitialTargetFormants(firstSyl);
    const firstOnsetTarget = computePostSilenceOnsetTarget(firstSyl);
    let prevFormants = firstFormants;
    pushKnot(0.0, {
        f0: firstOnsetTarget.f0,
        av: 0.0,
        ah: 0.0,
        rd: baseRd + 0.04,
        tiltDb: firstOnsetTarget.tiltDb,
        bw1: openGlotBw1Mid,
        bw2: openGlotBw2Mid,
        formants: firstFormants,
    });
    pushKnot(leadSil - 0.030, {
        f0: firstOnsetTarget.f0,
        av: 0.0,
        ah: 0.0,
        rd: baseRd + 0.05,
        tiltDb: firstOnsetTarget.tiltDb,
        bw1: openGlotBw1Mid,
        bw2: openGlotBw2Mid,
        formants: firstFormants,
    });
    const anchorSilenceBefore = (tAnchor, f0Val, formants, tiltVal) => {
        if (hasPrevInPhrase)
            return;
        const lastT = knots.length > 0 ? knots[knots.length - 1].t : -1.0;
        const tPre = Math.max(0.002, tAnchor - 0.0042);
        if (tPre > lastT + 0.0015) {
            pushKnot(tPre, {
                f0: f0Val,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.08,
                tiltDb: tiltVal,
                wNas: 0.0,
                voicedStop: 0.0,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants,
            });
        }
    };
    let totalMoraCount = 0;
    for (let tokIdx = 0; tokIdx < tokens.length; tokIdx++) {
        const tok = tokens[tokIdx];
        if (isJapanesePauseToken(tok)) {
            const pauseDur = Math.max(0.045, tok.durationSec / speed);
            const tP0 = cursor;
            const tP1 = cursor + pauseDur;
            const pauseStartF0 = prevEndSt !== null ? f0FromSt(prevEndSt) : f0Ref * 0.92;
            const pauseStartTilt = lastTiltDb;
            let nextAfterPause;
            for (let j = tokIdx + 1; j < tokens.length; j++) {
                const cand = tokens[j];
                if (cand && isJapaneseSyllableToken(cand)) {
                    nextAfterPause = cand;
                    break;
                }
            }
            const nextPauseForm = nextAfterPause
                ? getSyllableInitialTargetFormants(nextAfterPause)
                : prevFormants;
            const nextTarget = computePostSilenceOnsetTarget(nextAfterPause);
            // Hold preceding phrase's final F0 briefly so pitch smoothing never distorts phrase-final tone
            const tHoldPrev = tP0 + Math.min(0.020, pauseDur * 0.20);
            pushKnot(tHoldPrev, {
                f0: pauseStartF0,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.06,
                tiltDb: pauseStartTilt,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants: prevFormants,
            });
            // Pre-position silent F0 across the second half of the pause (>= 28 ms before tP1)
            const preLeadSec = Math.max(0.028, Math.min(0.065, pauseDur * 0.48));
            const tPreReach = Math.max(tHoldPrev + 0.006, Math.min(tP0 + pauseDur * 0.52, tP1 - preLeadSec));
            if (tPreReach < tP1 - 0.006) {
                pushKnot(tPreReach, {
                    f0: nextTarget.f0,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.06,
                    tiltDb: nextTarget.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: blendFormants(prevFormants, nextPauseForm, 0.68),
                });
            }
            if (tP1 - 0.026 > tPreReach + 0.004) {
                pushKnot(tP1 - 0.026, {
                    f0: nextTarget.f0,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.06,
                    tiltDb: nextTarget.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: nextPauseForm,
                });
            }
            pushKnot(tP1 - 0.004, {
                f0: nextTarget.f0,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.06,
                tiltDb: nextTarget.tiltDb,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants: nextPauseForm,
            });
            addPhone(tP0, tP1, '', 'silence');
            cursor = tP1;
            prevEndedVoiced = false;
            hasPrevInPhrase = false;
            prevEndedWithMoraicN = false;
            prevWasMoraicN = false;
            prevWasDevoiced = false;
            prevEndSt = null;
            prevEndAv = 0.0;
            prevFormants = nextPauseForm;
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
        const scaleConsDur = (sec) => Math.max(0.003, sec * consSpeedMul);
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
            const nDur = Math.max(0.038, baseMora * (tok.isPhraseFinal ? 1.04 : 0.94));
            const tStart = cursor;
            const tEnd = tStart + nDur;
            const tc0 = evalJapanesePitchSt(tok, 0.10, prevEndSt, phrModel);
            const tcMid = evalJapanesePitchSt(tok, 0.52, prevEndSt, phrModel);
            const tcEnd = evalJapanesePitchSt(tok, 0.94, prevEndSt, phrModel);
            const nasTilt0 = clamp(tc0.tiltDb + 0.55, -2.2, 5.0);
            const nasTiltMid = clamp(tcMid.tiltDb + 0.55, -2.2, 5.0);
            const nasTiltEnd = clamp(tcEnd.tiltDb + 0.55, -2.2, 5.0);
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tStart, f0FromSt(tc0.st), nasForm, nasTilt0);
                pushKnot(tStart - 0.002, {
                    f0: f0FromSt(tc0.st),
                    av: 0.72 * dbToGain(-27.0),
                    ah: 0.0,
                    rd: baseRd + 0.11,
                    tiltDb: nasTilt0,
                    wNas: nasInfo.wNas * 0.65,
                    nasZeroHz: nasZ,
                    bw1: openGlotBw1Mid * 0.88,
                    bw2: openGlotBw2Mid * 0.90,
                    formants: hasPrevInPhrase ? blendFormants(prevFormants, nasForm, 0.22) : nasForm,
                });
                landmarks.push(tStart);
            }
            addEvent(tStart, '鼻音起', `ん [${nasInfo.phoneLabel}] 拨音起`);
            if (tok.moraPitches[0] === 'H*') {
                addEvent(tStart + nDur * 0.55, '音调降阶', `${tok.kana} 音调核降阶`);
            }
            const cleanEnd = !hasNextInPhrase || nextStartsVoiceless;
            const nextIsOralVoicedObstr = Boolean(nextTok &&
                nextTok.unitType === 'cv' &&
                (nextTok.cons === 'b' ||
                    nextTok.cons === 'bj' ||
                    nextTok.cons === 'v' ||
                    nextTok.cons === 'd' ||
                    nextTok.cons === 'g' ||
                    nextTok.cons === 'gj' ||
                    nextTok.cons === 'dz' ||
                    nextTok.cons === 'dʑ'));
            const nextAfterNForm = nextTok ? getSyllableInitialTargetFormants(nextTok) : nasForm;
            const nasSubg = evalJapaneseSubglottalEnvelope(tok, 0.5, phrModel);
            const coreNasAv = (nasInfo.phoneLabel === 'ɰ̃' ? 0.60 : 0.70) * nasSubg.gainMul;
            if (prevEndedVoiced) {
                const entryAv = clamp(0.38 * (prevEndAv > 0.2 ? prevEndAv : 0.64) + 0.62 * coreNasAv, 0.52, 0.70);
                pushKnot(tStart + Math.min(0.008, nDur * 0.20), {
                    f0: 0.55 * prevEndF0 + 0.45 * f0FromSt(tc0.st),
                    av: entryAv,
                    rd: baseRd + 0.03 + tc0.rdMod * 0.5,
                    ah: 0.0,
                    tiltDb: nasTilt0,
                    wNas: nasInfo.wNas * 0.82,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    formants: blendFormants(prevFormants, nasForm, 0.62),
                });
            }
            else {
                pushKnot(tStart + Math.min(0.004, nDur * 0.11), {
                    f0: f0FromSt(tc0.st),
                    av: 0.72 * dbToGain(-9.5),
                    rd: baseRd + 0.06,
                    ah: 0.0,
                    tiltDb: nasTilt0,
                    wNas: nasInfo.wNas * 0.84,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    formants: nasForm,
                });
                pushKnot(tStart + Math.min(0.014, nDur * 0.30), {
                    f0: f0FromSt(tc0.st),
                    av: 0.72 * dbToGain(-1.8),
                    rd: baseRd + 0.035 + tc0.rdMod * 0.5,
                    ah: 0.0,
                    tiltDb: nasTilt0,
                    wNas: nasInfo.wNas * 0.92,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    formants: nasForm,
                });
            }
            pushKnot(tStart + nDur * 0.50, {
                f0: f0FromSt(tcMid.st),
                av: coreNasAv,
                rd: baseRd + 0.04 + tcMid.rdMod * 0.5,
                ah: 0.0,
                tiltDb: nasTiltMid,
                wNas: nasInfo.wNas,
                nasZeroHz: nasZ,
                allowNasalBias: true,
                formants: nasForm,
            });
            if (cleanEnd) {
                const offSpan = Math.min(hasNextInPhrase ? 0.015 : 0.022, nDur * 0.28);
                const exitForm = hasNextInPhrase ? blendFormants(nasForm, nextAfterNForm, 0.30) : nasForm;
                pushKnot(tEnd - offSpan, {
                    f0: f0FromSt(tcEnd.st),
                    av: coreNasAv * dbToGain(-3.2),
                    rd: baseRd + 0.045 + tcEnd.rdMod * 0.5,
                    ah: 0.0,
                    tiltDb: nasTiltEnd,
                    wNas: nasInfo.wNas,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    formants: blendFormants(nasForm, exitForm, 0.35),
                });
                pushKnot(tEnd - offSpan * 0.45, {
                    f0: f0FromSt(tcEnd.st),
                    av: coreNasAv * dbToGain(-11.5),
                    rd: baseRd + 0.062,
                    ah: 0.0,
                    tiltDb: nasTiltEnd,
                    wNas: nasInfo.wNas * 0.65,
                    nasZeroHz: nasZ,
                    allowNasalBias: true,
                    formants: blendFormants(nasForm, exitForm, 0.70),
                });
                pushKnot(tEnd - offSpan * 0.16, {
                    f0: f0FromSt(tcEnd.st),
                    av: coreNasAv * dbToGain(-27.5),
                    rd: baseRd + 0.10,
                    ah: 0.0,
                    tiltDb: nasTiltEnd,
                    wNas: 0.0,
                    nasZeroHz: nasZ,
                    bw1: openGlotBw1Mid * 0.86,
                    bw2: openGlotBw2Mid * 0.88,
                    formants: exitForm,
                });
                pushKnot(tEnd, {
                    f0: f0FromSt(tcEnd.st),
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.11,
                    tiltDb: nasTiltEnd,
                    wNas: 0.0,
                    nasZeroHz: nasZ,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: exitForm,
                });
                landmarks.push(tEnd);
                prevEndAv = 0.0;
                prevFormants = exitForm;
            }
            else {
                const liaisonForm = blendFormants(nasForm, nextAfterNForm, 0.34);
                pushKnot(tEnd - Math.min(0.012, nDur * 0.24), {
                    f0: f0FromSt(tcEnd.st),
                    av: coreNasAv * 0.94,
                    rd: baseRd + 0.04 + tcEnd.rdMod * 0.5,
                    ah: 0.0,
                    tiltDb: nasTiltEnd,
                    wNas: nextIsOralVoicedObstr ? nasInfo.wNas * 0.55 : nasInfo.wNas * 0.90,
                    nasZeroHz: nasZ,
                    allowNasalBias: !nextIsOralVoicedObstr,
                    formants: blendFormants(nasForm, liaisonForm, 0.55),
                });
                pushKnot(tEnd - 0.002, {
                    f0: f0FromSt(tcEnd.st),
                    av: nextIsOralVoicedObstr ? 0.52 : coreNasAv * 0.92,
                    rd: baseRd + 0.035 + tcEnd.rdMod * 0.5,
                    ah: 0.0,
                    tiltDb: nasTiltEnd,
                    wNas: nextIsOralVoicedObstr ? 0.0 : nasInfo.wNas * 0.58,
                    nasZeroHz: nasZ,
                    allowNasalBias: !nextIsOralVoicedObstr,
                    formants: liaisonForm,
                });
                prevEndAv = nextIsOralVoicedObstr ? 0.52 : coreNasAv * 0.92;
                prevFormants = liaisonForm;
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
            hasPrevInPhrase = true;
            prevEndedVoiced = !cleanEnd;
            prevEndedWithMoraicN = !cleanEnd && !nextIsOralVoicedObstr;
            prevWasMoraicN = true;
            prevWasDevoiced = false;
            prevEndSt = tcEnd.st;
            prevEndF0 = f0FromSt(tcEnd.st);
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
        const targetVForm = palatalStartForm ?? mainVForm;
        const rawLocusForm = spec.locus
            ? [
                spec.locus[0] * locusFreqScale,
                spec.locus[1] * locusFreqScale,
                spec.locus[2] * locusFreqScale,
                spec.locus[3] * locusFreqScale,
            ]
            : mainVForm;
        // Coarticulated velar locus for k_u (く) backported from singing module for clean unmuffled release
        const locusForm = specKey === 'k_u'
            ? [
                rawLocusForm[0],
                0.68 * rawLocusForm[1] + 0.32 * targetVForm[1],
                0.84 * rawLocusForm[2] + 0.16 * targetVForm[2],
                rawLocusForm[3],
            ]
            : rawLocusForm;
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
                : nextTok && nextTok.unitType === 'cv'
                    ? getVowelFormants(selectVowelKey(nextTok.cons, nextTok.vowel))
                    : null;
        const tcOnset = evalJapanesePitchSt(tok, 0.0, prevEndSt, phrModel);
        const f0Onset = f0FromSt(tcOnset.st);
        const hasAccentStar = tok.moraPitches.includes('H*');
        const sylSubgMid = evalJapaneseSubglottalEnvelope(tok, 0.45, phrModel);
        const rawJaAvPeak = hasAccentStar ? 0.95 : tok.isPhraseFinal ? 0.88 : 0.91;
        const avPeak = clamp(rawJaAvPeak * sylSubgMid.gainMul, 0.70, 1.02);
        const medialConsScale = !tok.isPhraseInitial && phraseMoras >= 4 && !tok.geminate ? 0.86 : 1.0;
        const postDevoicedClScale = prevWasDevoiced && !tok.geminate ? 0.66 : 1.0;
        let tSylStart = cursor;
        let tVoicingOnset = cursor;
        let consConsumedInMora = 0.0;
        let onsetF0Micro = 1.0;
        let plannedDevoicedVowelDur = 0.0;
        let handoffVowelFrac = 0.38;
        let customOnsetStartForm = null;
        // ----- A. Consonant Phase (Continuous Tongue Trajectory + dB Pre-Voicing) -----
        if (spec.type === 'stop_voiceless') {
            const closureSec = spec.closureSec ?? 0.044;
            const burstSec = spec.burstSec ?? 0.0065;
            const votSec = spec.votSec ?? 0.026;
            const ahLevel = spec.ahLevel ?? 0.34;
            const bp = spec.bp ?? [1000, 4000];
            const peaks = spec.peaks ?? [1600, 2600];
            const bw = spec.bw ?? [300, 500];
            const burstAmp = spec.burstAmp ?? 0.27;
            const isKu = specKey === 'k_u';
            const isVelarK = tok.cons === 'k' || tok.cons === 'kj';
            const singleCl = Math.max(0.014, scaleConsDur(closureSec * medialConsScale * postDevoicedClScale));
            const clDur = tok.geminate ? baseMora * 0.88 + singleCl * 0.72 : singleCl;
            const burstDur = scaleConsDur(burstSec);
            // Post-geminate Japanese voiceless stops (切手 kitte, 作家 sakka) have crisp unaspirated 12-16 ms VOT!
            const gemVotRaw = tok.vowel === 'i' || tok.vowel === 'u' ? 0.0155 : 0.0135;
            const votBase = tok.geminate
                ? gemVotRaw
                : votSec * (tok.isPhraseInitial ? 1.0 : 0.86);
            const votTotal = tok.geminate
                ? clamp(scaleConsDur(votBase) + votBiasSec * 0.35, 0.0115, 0.022)
                : clamp(scaleConsDur(votBase) + votBiasSec, 0.012, 0.078);
            const effAh = (tok.geminate ? ahLevel * 0.45 : isKu ? ahLevel * 1.06 : ahLevel) *
                (1.0 + 0.08 * fastRatio);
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
            const clPreCoart = tok.geminate ? 0.20 : 0.16;
            pushKnot(tClStart + 0.002, {
                f0: prevEndedVoiced ? 0.55 * prevEndF0 + 0.45 * f0Onset : f0Onset,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.12,
                tiltDb: tcOnset.tiltDb,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants: hasPrevInPhrase
                    ? blendFormants(prevFormants, locusForm, 0.18)
                    : blendFormants(locusForm, targetVForm, 0.04),
            });
            pushKnot(tClStart + clDur * 0.50, {
                f0: f0Onset * 1.014,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.12,
                tiltDb: tcOnset.tiltDb,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Onset * 1.028,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.13,
                tiltDb: tcOnset.tiltDb,
                bw1: openGlotBw1Full,
                bw2: openGlotBw2Full,
                formants: blendFormants(locusForm, targetVForm, clPreCoart),
            });
            const tAspPeak = tok.devoiced
                ? tRel + Math.min(burstDur * 0.60, votTotal * 0.24)
                : Math.min(tVoi - 0.0074, tRel + Math.min(burstDur * 0.60, votTotal * 0.24));
            const votCoartEnd = clamp(0.36 + votTotal * 4.4, 0.40, 0.56);
            handoffVowelFrac = votCoartEnd;
            pushKnot(tAspPeak, {
                f0: f0Onset * 1.028,
                av: 0.0,
                ah: effAh * (tok.devoiced ? 1.02 : 1.0),
                rd: baseRd + 0.14,
                tiltDb: tcOnset.tiltDb,
                bw1: openGlotBw1Full,
                bw2: openGlotBw2Full,
                formants: blendFormants(locusForm, targetVForm, clPreCoart + 0.08),
            });
            if (tok.devoiced) {
                pushKnot(tVoi - 0.002, {
                    f0: f0Onset * 1.022,
                    av: 0.0,
                    ah: 0.22,
                    rd: baseRd + 0.12,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(locusForm, targetVForm, 0.46),
                });
            }
            else {
                if (votTotal >= 0.020) {
                    pushKnot(Math.min(tVoi - 0.0070, tRel + votTotal * 0.46), {
                        f0: f0Onset * 1.026,
                        av: 0.0,
                        ah: effAh * 0.38,
                        rd: baseRd + 0.13,
                        tiltDb: tcOnset.tiltDb,
                        bw1: openGlotBw1Mid,
                        bw2: openGlotBw2Mid,
                        formants: blendFormants(locusForm, targetVForm, votCoartEnd * 0.68),
                    });
                }
                const tAhZero = Math.min(tVoi - 0.0062, Math.max(tAspPeak + 0.0010, tVoi - 0.0078));
                pushKnot(tAhZero, {
                    f0: f0Onset * 1.024,
                    av: avPeak * dbToGain(-28.0),
                    ah: 0.0,
                    rd: baseRd + 0.11,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: blendFormants(locusForm, targetVForm, votCoartEnd * 0.86),
                });
                pushKnot(tVoi - 0.0018, {
                    f0: f0Onset * 1.022,
                    av: avPeak * dbToGain(-26.5),
                    ah: 0.0,
                    rd: baseRd + 0.095,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Mid * 0.88,
                    bw2: openGlotBw2Mid * 0.90,
                    formants: blendFormants(locusForm, targetVForm, votCoartEnd),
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
                burstPeakMul: spec.burstPeakMul ?? (isVelarK ? 1.54 : undefined),
                ampRel: Math.min(0.45, burstAmp * (tok.geminate ? 1.12 : 1.0) * highSpeedObstrBoost),
                attackMs: isKu ? 0.62 : 0.85,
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
                    ampRel: (spec.fricTailAmp ? spec.fricTailAmp * 1.25 : 0.10) * highSpeedObstrBoost,
                    attackMs: 2.5,
                    releaseMs: hasNextInPhrase ? 16 : 36,
                });
            }
            else if (spec.fricTailAmp && votTotal > (isKu ? 0.012 : 0.017) && !tok.geminate) {
                consonants.push({
                    start: tRel + burstDur * 0.45,
                    end: Math.min(tVoi + 0.003, tRel + burstDur + (isKu ? 0.024 : 0.022)),
                    kind: 'affricate',
                    useJetModel: specKey === 'k_i' || specKey === 'kj' || specKey === 'k_e',
                    manner: 'affricate_unasp',
                    bpLow: bp[0] * consFreqScale,
                    bpHigh: bp[1] * consFreqScale,
                    peak1: peaks[0] * consFreqScale,
                    peak2: peaks[1] * consFreqScale,
                    bw1: bw[0] * (isKu ? 1.18 : 1.25) * consFreqScale,
                    bw2: bw[1] * (isKu ? 1.18 : 1.25) * consFreqScale,
                    hpStages: spec.hpStages ?? 1,
                    softLpHz: spec.softLpHz ? spec.softLpHz * consFreqScale : undefined,
                    ampRel: spec.fricTailAmp * highSpeedObstrBoost,
                    attackMs: isKu ? 1.2 : 1.5,
                    crestFrac: isKu ? 0.24 : undefined,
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
                const lenDur = scaleConsDur(0.036);
                const tStart = cursor;
                const tMid = tStart + lenDur * 0.52;
                const tVoi = tStart + lenDur;
                const velNasZ = 2150 * consFreqScale;
                handoffVowelFrac = 0.36;
                pushKnot(tStart + 0.004, {
                    f0: 0.55 * prevEndF0 + 0.45 * (f0Onset * 0.98),
                    av: 0.56,
                    rd: baseRd + 0.04,
                    tiltDb: tcOnset.tiltDb + 0.8,
                    voicedStop: 0.24,
                    wNas: 0.38,
                    nasZeroHz: velNasZ,
                    formants: blendFormants(prevFormants, locusForm, 0.24),
                });
                pushKnot(tMid, {
                    f0: f0Onset * 0.975,
                    av: 0.48,
                    rd: baseRd + 0.05,
                    tiltDb: tcOnset.tiltDb + 0.8,
                    voicedStop: 0.30,
                    wNas: 0.44,
                    nasZeroHz: velNasZ,
                    formants: locusForm,
                });
                pushKnot(tVoi - 0.003, {
                    f0: f0Onset * 0.99,
                    av: 0.76,
                    rd: spec.onsetRd,
                    tiltDb: tcOnset.tiltDb,
                    voicedStop: 0.0,
                    wNas: 0.16,
                    nasZeroHz: velNasZ,
                    formants: blendFormants(locusForm, targetVForm, 0.36),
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
                const clDur = tok.geminate ? baseMora * 0.86 + scaleConsDur(clBase) : Math.max(0.012, scaleConsDur(clBase));
                const burstDur = scaleConsDur(burstSec);
                const votDur = scaleConsDur(votSec);
                const tClStart = cursor;
                const tRel = tClStart + clDur;
                const tVoi = tRel + votDur;
                handoffVowelFrac = 0.30;
                stopClosures.push({ start: tClStart, end: tRel });
                const postSilenceVoiced = !prevEndedVoiced && !hasPrevInPhrase;
                const startF0Mul = postSilenceVoiced ? 0.982 : 0.95;
                if (!prevEndedVoiced) {
                    anchorSilenceBefore(tClStart, f0Onset * startF0Mul, locusForm, tcOnset.tiltDb + 1.0);
                }
                pushKnot(tClStart + Math.min(0.004, clDur * 0.25), {
                    f0: prevEndedVoiced ? 0.58 * prevEndF0 + 0.42 * (f0Onset * 0.95) : f0Onset * startF0Mul,
                    av: voiceBarAv,
                    rd: baseRd + 0.055,
                    tiltDb: tcOnset.tiltDb + 1.0,
                    wNas: 0.0,
                    voicedStop: voicedStopVal,
                    formants: hasPrevInPhrase ? blendFormants(prevFormants, locusForm, 0.22) : locusForm,
                });
                pushKnot(tClStart + clDur * 0.52, {
                    f0: f0Onset * (postSilenceVoiced ? 0.988 : 0.956),
                    av: voiceBarAv * 0.98,
                    rd: baseRd + 0.048,
                    tiltDb: tcOnset.tiltDb + 0.8,
                    wNas: 0.0,
                    voicedStop: voicedStopVal,
                    formants: locusForm,
                });
                pushKnot(tRel - 0.002, {
                    f0: f0Onset * (postSilenceVoiced ? 0.992 : 0.964),
                    av: voiceBarAv * 0.96,
                    rd: baseRd + 0.04,
                    tiltDb: tcOnset.tiltDb + 0.5,
                    wNas: 0.0,
                    voicedStop: voicedStopVal,
                    formants: blendFormants(locusForm, targetVForm, 0.15),
                });
                pushKnot(tVoi - 0.0012, {
                    f0: f0Onset * (postSilenceVoiced ? 0.996 : 0.974),
                    av: 0.74,
                    rd: spec.onsetRd,
                    tiltDb: tcOnset.tiltDb,
                    wNas: 0.0,
                    voicedStop: 0.0,
                    formants: blendFormants(locusForm, targetVForm, 0.30),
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
                consConsumedInMora = votDur + scaleConsDur(clBase) * 0.55;
                onsetF0Micro = postSilenceVoiced ? 0.996 : 0.974;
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
            const singleCl = Math.max(0.015, scaleConsDur(closureSec * (prevWasDevoiced ? 0.85 : 1.0)));
            const clDur = tok.geminate ? baseMora * 0.85 + singleCl * 0.72 : singleCl;
            const fricDur = Math.max(0.022, scaleConsDur(fricSec * medialConsScale) + votBiasSec * 0.5);
            const aspDur = Math.max(0.004, scaleConsDur(tok.geminate ? 0.004 : aspSec) + votBiasSec * 0.4);
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tFricEnd = tRel + fricDur;
            const tVoi = tFricEnd + aspDur;
            handoffVowelFrac = 0.50;
            if (tok.devoiced) {
                plannedDevoicedVowelDur = Math.max(0.036 / speed, scaleDur(0.038));
            }
            stopClosures.push({ start: tClStart, end: tRel });
            if (tok.geminate || prevEndedVoiced) {
                addEvent(tClStart, '闭塞起', tok.geminate ? `っ${phoneLabel} 促音闭塞起` : `${phoneLabel} 闭塞起`);
            }
            pushKnot(tClStart + 0.002, {
                f0: prevEndedVoiced ? 0.55 * prevEndF0 + 0.45 * f0Onset : f0Onset,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.12,
                tiltDb: tcOnset.tiltDb,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants: hasPrevInPhrase
                    ? blendFormants(prevFormants, locusForm, 0.18)
                    : blendFormants(locusForm, targetVForm, 0.04),
            });
            pushKnot(tClStart + clDur * 0.50, {
                f0: f0Onset * 1.012,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.12,
                tiltDb: tcOnset.tiltDb,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants: locusForm,
            });
            pushKnot(tRel - 0.002, {
                f0: f0Onset * 1.022,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.13,
                tiltDb: tcOnset.tiltDb,
                bw1: openGlotBw1Full,
                bw2: openGlotBw2Full,
                formants: blendFormants(locusForm, targetVForm, 0.14),
            });
            if (tok.devoiced) {
                pushKnot(tRel + fricDur * 0.45, {
                    f0: f0Onset * 1.022,
                    av: 0.0,
                    ah: ahLevel * 0.65,
                    rd: baseRd + 0.13,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(locusForm, targetVForm, 0.28),
                });
                pushKnot(tFricEnd, {
                    f0: f0Onset * 1.022,
                    av: 0.0,
                    ah: ahLevel,
                    rd: baseRd + 0.13,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(locusForm, targetVForm, 0.40),
                });
                pushKnot(tVoi - 0.002, {
                    f0: f0Onset * 1.018,
                    av: 0.0,
                    ah: 0.20,
                    rd: baseRd + 0.12,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(locusForm, targetVForm, 0.50),
                });
            }
            else {
                const tAffMid = Math.min(tVoi - 0.0085, tRel + fricDur * 0.40);
                pushKnot(tAffMid, {
                    f0: f0Onset * 1.022,
                    av: 0.0,
                    ah: ahLevel * 0.50,
                    rd: baseRd + 0.13,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(locusForm, targetVForm, 0.28),
                });
                const tAffAhZero = Math.min(tVoi - 0.0062, Math.max(tAffMid + 0.0015, tVoi - 0.0080));
                pushKnot(tAffAhZero, {
                    f0: f0Onset * 1.020,
                    av: avPeak * dbToGain(-28.0),
                    ah: 0.0,
                    rd: baseRd + 0.11,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: blendFormants(locusForm, targetVForm, 0.42),
                });
                pushKnot(tVoi - 0.0018, {
                    f0: f0Onset * 1.018,
                    av: avPeak * dbToGain(-26.5),
                    ah: 0.0,
                    rd: baseRd + 0.095,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Mid * 0.88,
                    bw2: openGlotBw2Mid * 0.90,
                    formants: blendFormants(locusForm, targetVForm, 0.50),
                });
            }
            consonants.push({
                start: tRel,
                end: tRel + Math.min(0.004, fricDur * 0.35),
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
                ampRel: popAmp * (tok.geminate ? 1.15 : tok.devoiced ? 1.28 : 1.0) * highSpeedObstrBoost,
                attackMs: 0.65,
            });
            const affEnd = tok.devoiced
                ? tVoi + plannedDevoicedVowelDur - (hasNextInPhrase ? 0.0065 : 0.003)
                : tVoi + 0.004;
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
                jetShelfDb: (spec.jetShelfDb ?? 3.0) + 0.7 * fastRatio,
                earDipDb: spec.earDipDb,
                hpStages: spec.hpStages,
                lpStages: spec.lpStages,
                softLpHz: softLpHz * consFreqScale,
                ampRel: Math.min(0.46, fricAmp * (tok.geminate ? 1.10 : tok.devoiced ? 1.42 : 1.0) * highSpeedObstrBoost),
                attackMs: 0.85,
                endFloor: tok.devoiced ? 0.22 : 0.20,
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
            // Backported from singing module: phrase-initial, geminate, AND post-moraic-nasal (ん+ざ/じ/ず/ぜ/ぞ,
            // e.g. 千本桜 せんぼんざくら, 漢字 かんじ) articulate as a crisp oral voiced affricate [dz]/[dʑ]
            // with clean stop closure + transient release burst; only true intervocalic V+z+V lenites!
            const closureSec = spec.closureSec ?? 0.022;
            const fricSec = spec.fricSec ?? 0.050;
            const voiceBarAv = spec.voiceBarAv ?? 0.46;
            const voicedStopVal = spec.voicedStop ?? 0.74;
            const bp = spec.bp ?? [3350, 9450];
            const zeroHz = spec.zeroHz ?? 2420;
            const peaks = spec.peaks ?? [4580, 6620];
            const bw = spec.bw ?? [840, 1220];
            const jetLow = spec.jetLow ?? 3980;
            const softLpHz = spec.softLpHz ?? 9800;
            const fricAmp = spec.fricAmp ?? 0.27;
            const isAlveolarDz = tok.cons === 'dz';
            const isStrongAffricate = !prevEndedVoiced || prevWasMoraicN || tok.geminate;
            const isLenitedMedial = !isStrongAffricate;
            const clDur = isLenitedMedial
                ? scaleConsDur(0.010)
                : tok.geminate
                    ? baseMora * 0.85 + scaleConsDur(closureSec)
                    : Math.max(0.011, scaleConsDur(closureSec));
            const fricDur = Math.max(0.018, scaleConsDur(fricSec * (isLenitedMedial ? 0.92 : 1.0)));
            const tClStart = cursor;
            const tRel = tClStart + clDur;
            const tVoi = tRel + fricDur;
            handoffVowelFrac = 0.42;
            if (isStrongAffricate) {
                stopClosures.push({ start: tClStart, end: tRel });
            }
            const postSilenceAff = !prevEndedVoiced && !hasPrevInPhrase;
            const startAffF0Mul = postSilenceAff ? 0.988 : 0.96;
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tClStart, f0Onset * startAffF0Mul, locusForm, tcOnset.tiltDb + 0.6);
            }
            pushKnot(tClStart + Math.min(0.0035, clDur * 0.30), {
                f0: prevEndedVoiced ? 0.48 * prevEndF0 + 0.52 * (f0Onset * 0.97) : f0Onset * startAffF0Mul,
                av: isLenitedMedial ? 0.44 : voiceBarAv,
                rd: baseRd + 0.04,
                tiltDb: tcOnset.tiltDb + 0.6,
                wNas: 0.0,
                voicedStop: isLenitedMedial ? 0.20 : voicedStopVal,
                formants: hasPrevInPhrase ? blendFormants(prevFormants, locusForm, 0.36) : locusForm,
            });
            if (isStrongAffricate && clDur >= 0.012) {
                pushKnot(tRel - 0.0015, {
                    f0: f0Onset * (postSilenceAff ? 0.992 : 0.972),
                    av: voiceBarAv * 0.96,
                    rd: baseRd + 0.04,
                    tiltDb: tcOnset.tiltDb + 0.5,
                    wNas: 0.0,
                    voicedStop: voicedStopVal * 0.92,
                    formants: locusForm,
                });
            }
            pushKnot(tRel + fricDur * 0.48, {
                f0: f0Onset * (postSilenceAff ? 0.995 : 0.980),
                av: voiceBarAv * 1.06,
                rd: baseRd + 0.048,
                tiltDb: tcOnset.tiltDb + 0.3,
                wNas: 0.0,
                voicedStop: isStrongAffricate ? 0.12 : 0.0,
                bw1: bwBase[0] + 30,
                bw2: bwBase[1] + 40,
                formants: blendFormants(locusForm, targetVForm, 0.24),
            });
            pushKnot(tVoi - 0.002, {
                f0: f0Onset * (postSilenceAff ? 0.998 : 0.988),
                av: 0.68,
                rd: baseRd + 0.032,
                tiltDb: tcOnset.tiltDb,
                wNas: 0.0,
                voicedStop: 0.0,
                formants: blendFormants(locusForm, targetVForm, 0.42),
            });
            if (isStrongAffricate) {
                const popBp = spec.popBp ?? (isAlveolarDz ? [3200, 7600] : [2600, 6800]);
                consonants.push({
                    start: tRel,
                    end: tRel + Math.min(0.004, fricDur * 0.32),
                    kind: 'burst',
                    bpLow: popBp[0] * consFreqScale,
                    bpHigh: popBp[1] * consFreqScale,
                    peak1: peaks[0] * 0.90 * consFreqScale,
                    peak2: peaks[1] * 0.92 * consFreqScale,
                    bw1: 520 * consFreqScale,
                    bw2: 860 * consFreqScale,
                    hpStages: 2,
                    softLpHz: softLpHz * consFreqScale,
                    stepMix: 0.24,
                    burstPeakMul: spec.burstPeakMul ?? 1.22,
                    ampRel: (spec.popAmp ?? 0.14) * (1.0 + 0.10 * fastRatio),
                    attackMs: 0.65,
                });
            }
            const peak1Hz = peaks[0] * consFreqScale;
            const peak2Hz = peaks[1] * consFreqScale;
            consonants.push({
                start: tRel,
                end: tVoi + 0.003,
                kind: isLenitedMedial ? 'fricative' : 'affricate',
                useJetModel: true,
                manner: isLenitedMedial ? 'fricative_sib' : 'affricate_asp',
                holdFrac: isStrongAffricate ? 0.56 : 0.50,
                bpLow: bp[0] * consFreqScale,
                bpHigh: bp[1] * consFreqScale,
                zeroHz: zeroHz * consFreqScale,
                peak1: peak1Hz,
                peak2: peak2Hz,
                peak1End: isStrongAffricate
                    ? isAlveolarDz
                        ? peak1Hz * 0.96
                        : Math.max(2800 * consFreqScale, targetVForm[2])
                    : undefined,
                peak2End: isStrongAffricate ? peak2Hz * 0.95 : undefined,
                glideStart: isStrongAffricate ? 0.52 : undefined,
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
                ampRel: Math.min(0.34, fricAmp * (isStrongAffricate ? 1.04 : 0.90) * (1.0 + 0.10 * fastRatio)),
                attackMs: isLenitedMedial ? 12 : 1.1,
                releaseMs: 16,
                endFloor: isStrongAffricate ? 0.22 : undefined,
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
            onsetF0Micro = postSilenceAff ? 0.996 : 0.982;
        }
        else if (spec.type === 'fricative_voiced') {
            // Physical labiodental voiced fricative [v] (ヴァ/ヴィ/ヴ/ヴェ/ヴォ):
            // continuous voiced airflow without stopClosures occlusion + voiceMod labiodental turbulence
            const fricSec = spec.fricSec ?? 0.062;
            const bp = spec.bp ?? [920, 4950];
            const peaks = spec.peaks ?? [1520, 3320];
            const bw = spec.bw ?? [1020, 1680];
            const softLpHz = spec.softLpHz ?? 5150;
            const fricAmp = spec.fricAmp ?? 0.087;
            const vBarAv = spec.voiceBarAv ?? 0.48;
            const vStopAmt = spec.voicedStop ?? 0.32;
            const singleFric = Math.max(0.020, scaleConsDur(fricSec * medialConsScale));
            const fricDur = tok.geminate ? baseMora * 0.78 + singleFric * 0.85 : singleFric;
            const tStart = cursor;
            const tEnd = tStart + fricDur;
            const dispLabel = tok.geminate ? `${phoneLabel}ː` : phoneLabel;
            handoffVowelFrac = 0.40;
            const postSilenceV = !prevEndedVoiced && !hasPrevInPhrase;
            const vStartF0Mul = postSilenceV ? 0.990 : 0.972;
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tStart, f0Onset * vStartF0Mul, locusForm, tcOnset.tiltDb + 0.8);
            }
            pushKnot(tStart + Math.min(0.004, fricDur * 0.18), {
                f0: prevEndedVoiced ? 0.52 * prevEndF0 + 0.48 * (f0Onset * 0.98) : f0Onset * vStartF0Mul,
                av: prevEndedVoiced ? 0.45 * prevEndAv + 0.55 * vBarAv : vBarAv,
                ah: 0.0,
                rd: baseRd + 0.045,
                tiltDb: tcOnset.tiltDb + 0.8,
                wNas: 0.0,
                voicedStop: vStopAmt,
                bw1: bwBase[0] + 42,
                bw2: bwBase[1] + 52,
                formants: hasPrevInPhrase ? blendFormants(prevFormants, locusForm, 0.30) : locusForm,
            });
            pushKnot(tStart + fricDur * 0.55, {
                f0: f0Onset * (postSilenceV ? 0.995 : 0.984),
                av: vBarAv * 1.10,
                ah: 0.0,
                rd: baseRd + 0.040,
                tiltDb: tcOnset.tiltDb + 0.4,
                wNas: 0.0,
                voicedStop: vStopAmt * 0.72,
                bw1: bwBase[0] + 34,
                bw2: bwBase[1] + 44,
                formants: blendFormants(locusForm, targetVForm, 0.22),
            });
            pushKnot(tEnd - 0.002, {
                f0: f0Onset * (postSilenceV ? 0.998 : 0.992),
                av: 0.68,
                ah: 0.0,
                rd: spec.onsetRd,
                tiltDb: tcOnset.tiltDb,
                wNas: 0.0,
                voicedStop: 0.0,
                formants: blendFormants(locusForm, targetVForm, handoffVowelFrac),
            });
            consonants.push({
                start: tStart,
                end: tEnd + 0.003,
                kind: 'fricative',
                useJetModel: false,
                bpLow: bp[0] * consFreqScale,
                bpHigh: bp[1] * consFreqScale,
                peak1: peaks[0] * consFreqScale,
                peak2: peaks[1] * consFreqScale,
                bw1: bw[0] * consFreqScale,
                bw2: bw[1] * consFreqScale,
                w1: spec.w1,
                w2: spec.w2,
                jetMix: spec.jetMix,
                jetLow: (spec.jetLow ?? 1120) * consFreqScale,
                jetShelfDb: spec.jetShelfDb,
                earDipDb: spec.earDipDb,
                hpStages: spec.hpStages ?? 1,
                lpStages: spec.lpStages ?? 2,
                softLpHz: softLpHz * consFreqScale,
                voiceMod: spec.voiceMod ?? 0.82,
                ampRel: fricAmp * (tok.geminate ? 1.08 : 1.0) * (1.0 + 0.10 * fastRatio),
                attackMs: prevEndedVoiced ? 12 : (spec.attackMs ?? 15),
                releaseMs: 14,
            });
            landmarks.push(tStart, tEnd);
            addEvent(tStart, '浊音起振', `${dispLabel} 唇齿浊擦起振`);
            addEvent(tEnd, '摩擦结束', `${dispLabel} 唇齿浊擦结束`);
            addPhone(tStart, tEnd, dispLabel, 'voiced_fricative');
            targetGuideSegments.push({
                label: dispLabel,
                pinyinPart: 'v',
                role: 'initial',
                hint: '声带周期振动叠加柔和宽带唇齿湍流 [v] → 平滑进入元音',
            });
            tSylStart = tStart;
            tVoicingOnset = tEnd;
            consConsumedInMora = singleFric * (tok.isPhraseInitial ? 0.48 : 0.65);
            onsetF0Micro = postSilenceV ? 0.998 : 0.990;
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
            const singleFric = Math.max(0.022, tok.devoiced
                ? scaleConsDur(isFinalDevoicedSu
                    ? 0.068
                    : isWeakDevoicedFric
                        ? Math.max(0.064, fricSec * 1.02)
                        : fricSec * 0.86)
                : scaleConsDur(fricSec * medialConsScale));
            const fricDur = tok.geminate ? singleFric * 2.08 : singleFric;
            const tStart = cursor;
            const tEnd = tStart + fricDur;
            const dispLabel = tok.geminate ? `${phoneLabel}ː` : phoneLabel;
            if (tok.devoiced) {
                plannedDevoicedVowelDur = isFinalDevoicedSu
                    ? Math.max(0.068 / speed, scaleDur(0.074))
                    : Math.max(0.036 / speed, scaleDur(0.038));
            }
            const fricAnchorForm = spec.type === 'fricative_glottal'
                ? hasPrevInPhrase
                    ? blendFormants(prevFormants, mainVForm, 0.25)
                    : blendFormants(getVowelFormants('a'), mainVForm, 0.72)
                : locusForm;
            customOnsetStartForm = fricAnchorForm;
            const fricHandoffFrac = spec.type === 'fricative_glottal' ? 0.84 : 0.52;
            handoffVowelFrac = fricHandoffFrac;
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tStart, f0Onset, fricAnchorForm, tcOnset.tiltDb);
            }
            // Hold ah === 0 for the first 5.8 ms inside the voiceless fricative so Gaussian fast-track
            // smoothing (~5.4 ms support) NEVER bleeds backward into a preceding voiced vowel (e.g. ま in 咲きました, で in です)!
            pushKnot(tStart + 0.0058, {
                f0: prevEndedVoiced ? 0.60 * prevEndF0 + 0.40 * f0Onset : f0Onset,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.12,
                tiltDb: tcOnset.tiltDb,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants: spec.type === 'fricative_glottal'
                    ? fricAnchorForm
                    : hasPrevInPhrase
                        ? blendFormants(prevFormants, locusForm, 0.26)
                        : blendFormants(locusForm, targetVForm, 0.06),
            });
            const rawAhMid = spec.type === 'fricative_sib'
                ? tok.devoiced
                    ? isFinalDevoicedSu
                        ? 0.16
                        : 0.12
                    : 0.035
                : (spec.ahLevel ?? 0.16) * (!tok.isPhraseInitial && !tok.geminate ? 0.84 : 1.0);
            if (tok.devoiced) {
                pushKnot(tStart + Math.max(0.0085, fricDur * 0.26), {
                    f0: f0Onset * 1.008,
                    av: 0.0,
                    ah: rawAhMid * 0.74,
                    rd: baseRd + 0.13,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(fricAnchorForm, targetVForm, 0.18),
                });
                pushKnot(tStart + Math.max(0.012, fricDur * 0.58), {
                    f0: f0Onset * 1.015,
                    av: 0.0,
                    ah: rawAhMid,
                    rd: baseRd + 0.13,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(fricAnchorForm, targetVForm, 0.36),
                });
                pushKnot(tEnd - 0.0025, {
                    f0: f0Onset * 1.018,
                    av: 0.0,
                    ah: isFinalDevoicedSu ? 0.22 : 0.17,
                    rd: baseRd + 0.12,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(fricAnchorForm, targetVForm, 0.54),
                });
            }
            else {
                const tFricMid1 = Math.min(tEnd - 0.0092, tStart + Math.max(0.0082, fricDur * 0.34));
                pushKnot(tFricMid1, {
                    f0: f0Onset * 1.010,
                    av: 0.0,
                    ah: rawAhMid,
                    rd: baseRd + 0.13,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: blendFormants(fricAnchorForm, targetVForm, fricHandoffFrac * 0.42),
                });
                const tFricMid2 = Math.min(tEnd - 0.0076, Math.max(tStart + fricDur * 0.60, tEnd - 0.014));
                if (tFricMid2 > tFricMid1 + 0.0012) {
                    pushKnot(tFricMid2, {
                        f0: f0Onset * 1.015,
                        av: 0.0,
                        ah: rawAhMid * 0.32,
                        rd: baseRd + 0.12,
                        tiltDb: tcOnset.tiltDb,
                        bw1: openGlotBw1Mid,
                        bw2: openGlotBw2Mid,
                        formants: blendFormants(fricAnchorForm, targetVForm, fricHandoffFrac * 0.72),
                    });
                }
                const tFricAhZero = Math.min(tEnd - 0.0062, Math.max(tFricMid1 + 0.0015, tEnd - 0.0080));
                pushKnot(tFricAhZero, {
                    f0: f0Onset * 1.017,
                    av: avPeak * dbToGain(-28.0),
                    ah: 0.0,
                    rd: baseRd + 0.11,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: blendFormants(fricAnchorForm, targetVForm, fricHandoffFrac * 0.88),
                });
                pushKnot(tEnd - 0.0018, {
                    f0: f0Onset * 1.018,
                    av: avPeak * dbToGain(-26.5),
                    ah: 0.0,
                    rd: baseRd + 0.095,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Mid * 0.88,
                    bw2: openGlotBw2Mid * 0.90,
                    formants: blendFormants(fricAnchorForm, targetVForm, fricHandoffFrac),
                });
            }
            const useJet = spec.type === 'fricative_sib' || spec.type === 'fricative_palatal';
            const suShift = tok.cons === 's' && tok.vowel === 'u' ? 0.90 : 1.0;
            const fricSoundEnd = tok.devoiced
                ? tEnd + plannedDevoicedVowelDur - (isFinalDevoicedSu ? 0.002 : hasNextInPhrase ? 0.0065 : 0.003)
                : spec.type === 'fricative_glottal'
                    ? tEnd - 0.003
                    : spec.type === 'fricative_sib'
                        ? tEnd + 0.0045
                        : tEnd;
            const effReleaseMs = isFinalDevoicedSu
                ? 68
                : tok.devoiced
                    ? 24
                    : 16;
            const devoicedFricBoost = isWeakDevoicedFric
                ? spec.type === 'fricative_bilabial'
                    ? 2.35
                    : 2.05
                : tok.devoiced && tok.isPhraseInitial
                    ? 1.32
                    : 1.0;
            const speedFricClarity = useJet ? highSpeedObstrBoost : 1.0 + 0.08 * fastRatio;
            const effAmpRel = (isFinalDevoicedSu
                ? fricAmp * 0.92
                : fricAmp * (tok.geminate ? 1.06 : devoicedFricBoost)) * speedFricClarity;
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
                jetShelfDb: spec.jetShelfDb !== undefined ? spec.jetShelfDb + (useJet ? 0.7 * fastRatio : 0.0) : undefined,
                earDipDb: spec.earDipDb,
                hpStages: spec.hpStages ?? 1,
                lpStages: spec.lpStages ?? 2,
                softLpHz: softLpHz * suShift * consFreqScale,
                ampRel: effAmpRel,
                attackMs: isWeakDevoicedFric
                    ? 11
                    : isFinalDevoicedSu
                        ? 18
                        : tok.geminate
                            ? 20
                            : Math.max(10, Math.round((spec.attackMs ?? 22) * consSpeedMul)),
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
            const holdAv = Math.min(0.72, spec.holdAv ?? 0.72);
            const wNas = spec.wNas ?? 0.90;
            const nasZeroHz = spec.nasZeroHz ?? 1520;
            const holdDur = Math.max(0.018, scaleConsDur(holdSec * medialConsScale));
            const tStart = cursor;
            const tEnd = tStart + holdDur;
            const nz = nasZeroHz * consFreqScale;
            handoffVowelFrac = 0.34;
            const nasOnsetTilt = clamp(tcOnset.tiltDb + 0.55, -2.2, 5.0);
            if (prevEndedVoiced) {
                const entryAv = clamp(0.48 * (prevEndAv > 0.2 ? prevEndAv : 0.70) + 0.52 * holdAv, 0.62, 0.78);
                pushKnot(tStart + Math.min(0.004, holdDur * 0.20), {
                    f0: 0.66 * prevEndF0 + 0.34 * (f0Onset * 0.985),
                    av: entryAv,
                    rd: baseRd + 0.045,
                    tiltDb: nasOnsetTilt,
                    wNas: prevEndedWithMoraicN ? wNas : wNas * 0.80,
                    nasZeroHz: nz,
                    formants: blendFormants(prevFormants, locusForm, 0.24),
                });
                pushKnot(tStart + holdDur * 0.52, {
                    f0: 0.25 * prevEndF0 + 0.75 * (f0Onset * 0.992),
                    av: holdAv,
                    rd: baseRd + 0.04,
                    tiltDb: nasOnsetTilt,
                    wNas,
                    nasZeroHz: nz,
                    formants: locusForm,
                });
                pushKnot(tEnd - 0.003, {
                    f0: f0Onset * 0.998,
                    av: clamp(0.5 * (holdAv + avPeak * 0.88), 0.66, 0.84),
                    rd: baseRd + 0.028,
                    tiltDb: tcOnset.tiltDb,
                    wNas: wNas * 0.76,
                    nasZeroHz: nz,
                    formants: blendFormants(locusForm, targetVForm, 0.34),
                });
            }
            else {
                // Post-pause / phrase-initial nasal (e.g. なみだ): start smoothly at pre-positioned target F0 without scooping
                const postSilenceNas = !hasPrevInPhrase;
                const nF0Mul0 = postSilenceNas ? 0.994 : 0.975;
                anchorSilenceBefore(tStart, f0Onset * nF0Mul0, locusForm, nasOnsetTilt);
                pushKnot(tStart - 0.002, {
                    f0: f0Onset * nF0Mul0,
                    av: holdAv * dbToGain(-27.0),
                    rd: baseRd + 0.11,
                    tiltDb: nasOnsetTilt,
                    wNas: wNas * 0.65,
                    nasZeroHz: nz,
                    bw1: openGlotBw1Mid * 0.88,
                    bw2: openGlotBw2Mid * 0.90,
                    formants: hasPrevInPhrase ? blendFormants(prevFormants, locusForm, 0.15) : locusForm,
                });
                pushKnot(tStart + Math.min(0.004, holdDur * 0.16), {
                    f0: f0Onset * (postSilenceNas ? 0.996 : 0.982),
                    av: holdAv * dbToGain(-9.5),
                    rd: baseRd + 0.06,
                    tiltDb: nasOnsetTilt,
                    wNas,
                    nasZeroHz: nz,
                    formants: hasPrevInPhrase ? blendFormants(prevFormants, locusForm, 0.36) : locusForm,
                });
                if (holdDur >= 0.026) {
                    pushKnot(tStart + Math.min(0.013, holdDur * 0.32), {
                        f0: f0Onset * (postSilenceNas ? 0.998 : 0.988),
                        av: holdAv * dbToGain(-1.8),
                        rd: baseRd + 0.045,
                        tiltDb: nasOnsetTilt,
                        wNas,
                        nasZeroHz: nz,
                        formants: locusForm,
                    });
                }
                pushKnot(tStart + holdDur * 0.55, {
                    f0: f0Onset * (postSilenceNas ? 0.999 : 0.993),
                    av: holdAv,
                    rd: baseRd + 0.04,
                    tiltDb: nasOnsetTilt,
                    wNas,
                    nasZeroHz: nz,
                    formants: locusForm,
                });
                pushKnot(tEnd - 0.003, {
                    f0: f0Onset,
                    av: holdAv * 1.04,
                    rd: baseRd + 0.028,
                    tiltDb: tcOnset.tiltDb,
                    wNas: wNas * 0.78,
                    nasZeroHz: nz,
                    formants: blendFormants(locusForm, targetVForm, 0.34),
                });
                landmarks.push(tStart);
            }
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
            const tapSec = spec.tapSec ?? 0.021;
            const bp = spec.bp ?? [2400, 6300];
            const peaks = spec.peaks ?? [3420, 4920];
            const bw = spec.bw ?? [560, 900];
            const softLpHz = spec.softLpHz ?? 6650;
            const burstAmp = spec.burstAmp ?? 0.052;
            const isPalatalTap = specKey === 'ɾj';
            const isIntervocalicTap = prevEndedVoiced;
            const rawTap = isPalatalTap ? 0.025 : isIntervocalicTap ? tapSec : tapSec * 1.12;
            const minTap = speed > 1.0 ? Math.max(0.011, 0.019 * consSpeedMul) : isPalatalTap ? 0.024 : isIntervocalicTap ? 0.019 : 0.021;
            const maxTap = speed < 1.0 ? 0.036 : isPalatalTap ? 0.027 : isIntervocalicTap ? 0.023 : 0.026;
            const tapDur = clamp(scaleConsDur(rawTap), minTap, maxTap);
            const tStart = cursor;
            const tMid = tStart + tapDur * 0.50;
            const tEnd = tStart + tapDur;
            handoffVowelFrac = isPalatalTap ? 0.62 : 0.58;
            if (!isIntervocalicTap) {
                anchorSilenceBefore(tStart, f0Onset * 0.994, locusForm, tcOnset.tiltDb);
            }
            pushKnot(tStart + 0.002, {
                f0: isIntervocalicTap ? 0.62 * prevEndF0 + 0.38 * (f0Onset * 0.99) : f0Onset * 0.995,
                av: isPalatalTap ? 0.20 : isIntervocalicTap ? 0.30 : 0.28,
                rd: baseRd + 0.045,
                tiltDb: tcOnset.tiltDb + 0.4,
                wNas: prevEndedWithMoraicN ? 0.14 : 0.0,
                voicedStop: isIntervocalicTap ? 0.04 : 0.14,
                wLat: 0.06,
                formants: hasPrevInPhrase ? blendFormants(prevFormants, locusForm, 0.34) : locusForm,
            });
            pushKnot(tMid, {
                f0: f0Onset * (isIntervocalicTap ? 0.985 : 0.996),
                av: isPalatalTap ? 0.08 : isIntervocalicTap ? 0.15 : 0.21,
                rd: baseRd + 0.068,
                tiltDb: tcOnset.tiltDb + 0.5,
                wNas: 0.0,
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
                tiltDb: tcOnset.tiltDb,
                wNas: 0.0,
                voicedStop: 0.0,
                wLat: 0.0,
                formants: blendFormants(locusForm, targetVForm, handoffVowelFrac),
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
            const holdDur = Math.max(0.015, scaleConsDur(holdSec * medialConsScale));
            const tStart = cursor;
            const tEnd = tStart + holdDur;
            handoffVowelFrac = 0.44;
            if (prevEndedVoiced) {
                const entryAv = clamp(0.52 * (prevEndAv > 0.2 ? prevEndAv : 0.74) + 0.48 * (holdAv * 1.04), 0.68, 0.84);
                pushKnot(tStart + Math.min(0.004, holdDur * 0.22), {
                    f0: 0.68 * prevEndF0 + 0.32 * (f0Onset * 0.992),
                    av: entryAv,
                    rd: baseRd + 0.03,
                    tiltDb: tcOnset.tiltDb + 0.3,
                    wNas: prevEndedWithMoraicN ? 0.18 : 0.0,
                    formants: blendFormants(prevFormants, locusForm, 0.28),
                });
                pushKnot(tStart + holdDur * 0.56, {
                    f0: 0.30 * prevEndF0 + 0.70 * (f0Onset * 0.996),
                    av: clamp(holdAv * 1.06, 0.70, 0.84),
                    rd: baseRd + 0.025,
                    tiltDb: tcOnset.tiltDb + 0.2,
                    wNas: prevEndedWithMoraicN ? 0.05 : 0.0,
                    formants: blendFormants(prevFormants, locusForm, cosSmooth(0.92)),
                });
                pushKnot(tEnd - 0.0025, {
                    f0: f0Onset,
                    av: clamp(holdAv * 1.10, 0.72, 0.86),
                    rd: baseRd + 0.02,
                    tiltDb: tcOnset.tiltDb,
                    wNas: 0.0,
                    formants: blendFormants(locusForm, mainVForm, 0.44),
                });
            }
            else {
                anchorSilenceBefore(tStart, f0Onset * 0.995, locusForm, tcOnset.tiltDb);
                pushKnot(tStart - 0.002, {
                    f0: f0Onset * 0.995,
                    av: holdAv * dbToGain(-27.0),
                    rd: baseRd + 0.11,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Mid * 0.88,
                    bw2: openGlotBw2Mid * 0.90,
                    formants: locusForm,
                });
                pushKnot(tStart + Math.min(0.004, holdDur * 0.20), {
                    f0: f0Onset * 0.997,
                    av: holdAv * dbToGain(-9.5),
                    rd: baseRd + 0.055,
                    tiltDb: tcOnset.tiltDb,
                    formants: locusForm,
                });
                if (holdDur >= 0.024) {
                    pushKnot(tStart + Math.min(0.012, holdDur * 0.42), {
                        f0: f0Onset * 0.999,
                        av: holdAv * dbToGain(-1.8),
                        rd: baseRd + 0.032,
                        tiltDb: tcOnset.tiltDb,
                        formants: blendFormants(locusForm, mainVForm, 0.12),
                    });
                }
                pushKnot(tEnd - 0.0025, {
                    f0: f0Onset,
                    av: holdAv * 1.08,
                    rd: baseRd + 0.02,
                    tiltDb: tcOnset.tiltDb,
                    formants: blendFormants(locusForm, mainVForm, 0.44),
                });
                landmarks.push(tStart);
            }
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
            handoffVowelFrac = 1.0;
            const initPrePad = !prevEndedVoiced && !tok.long ? scaleConsDur(0.022) : 0.0;
            const tVoi = cursor + initPrePad;
            if (!prevEndedVoiced) {
                anchorSilenceBefore(tVoi, f0Onset, mainVForm, tcOnset.tiltDb);
                if (!tok.devoiced) {
                    pushKnot(tVoi - 0.002, {
                        f0: f0Onset,
                        av: avPeak * dbToGain(-27.0),
                        ah: 0.0,
                        rd: baseRd + 0.11,
                        tiltDb: tcOnset.tiltDb,
                        bw1: openGlotBw1Mid * 0.88,
                        bw2: openGlotBw2Mid * 0.90,
                        formants: mainVForm,
                    });
                }
                landmarks.push(tVoi);
            }
            addEvent(tVoi, '浊音起振', `${tok.kana} 元音起振`);
            tSylStart = tVoi;
            tVoicingOnset = tVoi;
            if (!tok.long) {
                consConsumedInMora = !prevEndedVoiced ? scaleConsDur(0.048) : scaleConsDur(0.024);
            }
        }
        if (speed > 1.05) {
            consConsumedInMora = Math.min(consConsumedInMora, baseMora * 0.58);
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
            const minShortV = Math.max(0.028, (phraseMoras >= 4 ? 0.064 : 0.074) / speed);
            const singleVDur = Math.max(minShortV, baseMora - consConsumedInMora);
            vowelDur = singleVDur + baseMora * (tok.isPhraseFinal ? 1.08 : 1.02);
        }
        else {
            const preSokuonClip = nextHasGeminate ? 0.84 : 1.0;
            const phraseFinalStretch = tok.isPhraseFinal && phraseMoras >= 3 ? 1.12 : 1.0;
            const minShortV = Math.max(0.026, (phraseMoras >= 4 ? 0.062 : 0.070) / speed);
            vowelDur = Math.max(minShortV, (baseMora - consConsumedInMora) * preSokuonClip * phraseFinalStretch);
        }
        const tVowelEnd = tVoicingOnset + vowelDur;
        const baseVDisp = tok.vowel === 'u' ? 'ɯ' : tok.vowel;
        const vowelPhoneText = tok.devoiced
            ? `${baseVDisp}̥`
            : tok.long
                ? `${baseVDisp}ː`
                : baseVDisp;
        if (tok.devoiced) {
            const isFinalBreathTail = !hasNextInPhrase;
            const devEntryForm = blendFormants(customOnsetStartForm ?? locusForm, mainVForm, 0.62);
            const tcDevEnd = evalJapanesePitchSt(tok, 1.0, prevEndSt, phrModel);
            addEvent(tVoicingOnset, '元音清化', `${tok.kana} [${vowelPhoneText}] 高元音清化`);
            if (isFinalBreathTail) {
                pushKnot(tVoicingOnset + Math.min(0.005, vowelDur * 0.16), {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.24,
                    rd: baseRd + 0.12,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: devEntryForm,
                });
                pushKnot(tVoicingOnset + vowelDur * 0.48, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.135,
                    rd: baseRd + 0.11,
                    tiltDb: tcDevEnd.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: mainVForm,
                });
                pushKnot(tVowelEnd - Math.min(0.006, vowelDur * 0.20), {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.02,
                    rd: baseRd + 0.10,
                    tiltDb: tcDevEnd.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: mainVForm,
                });
                pushKnot(tVowelEnd, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.09,
                    tiltDb: tcDevEnd.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: mainVForm,
                });
                prevFormants = mainVForm;
            }
            else {
                const endDevForm = nextLocusForm ? blendFormants(mainVForm, nextLocusForm, 0.36) : mainVForm;
                pushKnot(tVoicingOnset + Math.min(0.004, vowelDur * 0.14), {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.17,
                    rd: baseRd + 0.12,
                    tiltDb: tcOnset.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: devEntryForm,
                });
                pushKnot(tVoicingOnset + vowelDur * 0.38, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.105,
                    rd: baseRd + 0.11,
                    tiltDb: tcDevEnd.tiltDb,
                    bw1: openGlotBw1Full,
                    bw2: openGlotBw2Full,
                    formants: mainVForm,
                });
                const tDevAhZero = Math.max(tVoicingOnset + vowelDur * 0.64, tVowelEnd - 0.0075);
                pushKnot(tDevAhZero, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.10,
                    tiltDb: tcDevEnd.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: nextLocusForm ? blendFormants(mainVForm, nextLocusForm, 0.24) : mainVForm,
                });
                pushKnot(tVowelEnd - 0.0015, {
                    f0: f0Onset,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.09,
                    tiltDb: tcDevEnd.tiltDb,
                    bw1: openGlotBw1Mid,
                    bw2: openGlotBw2Mid,
                    formants: endDevForm,
                });
                prevFormants = endDevForm;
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
            prevEndedWithMoraicN = false;
            prevWasMoraicN = false;
            prevWasDevoiced = true;
            prevEndAv = 0.0;
            prevEndSt = tcDevEnd.st;
            prevEndF0 = f0FromSt(prevEndSt);
        }
        else {
            const isSeamlessHiatus = spec.type === 'zero' && prevEndedVoiced;
            const hasLocusOrGlottalCoart = Boolean(spec.locus) || spec.type === 'fricative_glottal';
            const effLocusWeight = isSeamlessHiatus
                ? 0.58
                : hasLocusOrGlottalCoart
                    ? clamp(1.0 - handoffVowelFrac, 0.08, 0.74)
                    : 0.0;
            const transDur = Math.min(vowelDur * (tok.long ? 0.16 : 0.42), scaleConsDur(isSeamlessHiatus ? 0.044 : tok.long && spec.type === 'tap' ? 0.019 : (spec.transSec ?? 0.034)));
            const effectiveStartForm = isSeamlessHiatus
                ? prevFormants
                : (customOnsetStartForm ?? locusForm);
            const glideDur = palatalStartForm
                ? Math.min(vowelDur * (specKey === 'ɾj' ? 0.42 : 0.36), scaleConsDur(specKey === 'ɾj' ? 0.056 : 0.046))
                : 0.0;
            const anticDur = nextLocusForm
                ? Math.min(vowelDur * 0.34, scaleConsDur(nextHasGeminate ? 0.038 : 0.032))
                : 0.0;
            const sampleFormantsAt = (t) => {
                let f = mainVForm;
                const dtOn = t - tVoicingOnset;
                if (palatalStartForm && dtOn < glideDur) {
                    const ug = clamp(dtOn / Math.max(1e-4, glideDur), 0.0, 1.0);
                    f = blendFormants(palatalStartForm, mainVForm, cosSmooth(ug));
                }
                if (dtOn < transDur && effLocusWeight > 0.01 && (hasLocusOrGlottalCoart || isSeamlessHiatus)) {
                    const u = clamp(dtOn / Math.max(1e-4, transDur), 0.0, 1.0);
                    const wF1 = effLocusWeight * Math.pow(1.0 - u, 1.65);
                    const wF23 = effLocusWeight * Math.pow(1.0 - u, 1.35);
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
                    const wAnt = (nextHasGeminate ? 0.40 : 0.34) * cosSmooth(u);
                    f = blendFormants(f, nextLocusForm, wAnt);
                }
                return f;
            };
            const isNasalOnset = spec.type === 'nasal';
            const isTapOnset = spec.type === 'tap';
            const isOralVoicedObstrOnset = spec.type === 'stop_voiced' ||
                spec.type === 'affricate_voiced' ||
                spec.type === 'fricative_voiced';
            const iniNasZero = isNasalOnset
                ? (spec.nasZeroHz ?? 1520) * consFreqScale
                : defaultNasZero;
            const needsCleanEnd = !hasNextInPhrase || nextStartsVoiceless || Boolean(tok.glottalCut);
            if (hasAccentStar) {
                const starFrac = vowelMoras === 2 && tok.accentedMoraOffset === 0 ? 0.38 : 0.52;
                addEvent(tVoicingOnset + vowelDur * starFrac, '音调降阶', `${tok.kana} 音调核降阶`);
            }
            const isVoicelessOnset = spec.type === 'stop_voiceless' ||
                spec.type === 'affricate_voiceless' ||
                spec.type === 'fricative_sib' ||
                spec.type === 'fricative_palatal' ||
                spec.type === 'fricative_bilabial' ||
                spec.type === 'fricative_glottal' ||
                (spec.type === 'zero' && !prevEndedVoiced);
            const preNasSpan = nextTok && nextTok.unitType === 'N'
                ? Math.min(vowelDur * 0.52, scaleConsDur(0.056))
                : 0.0;
            const nextMoraicNasZ = nextTok && nextTok.unitType === 'N'
                ? resolveMoraicNasalAllophone(tokens[tokIdx + 2]).nasZeroFemale * consFreqScale
                : defaultNasZero;
            const emitJaVowelKnot = (tK, avOverride, rdExtra, bwRelaxFrac, isFinalMute = false) => {
                const frac = clamp((tK - tVoicingOnset) / Math.max(1e-4, vowelDur), 0.0, 1.0);
                const tc = evalJapanesePitchSt(tok, frac, prevEndSt, phrModel);
                const dtOn = tK - tVoicingOnset;
                const microF0 = dtOn < 0.022 ? 1.0 + (onsetF0Micro - 1.0) * (1.0 - dtOn / 0.022) : 1.0;
                const f0K = f0FromSt(tc.st) * microF0;
                const f0EffortRd = clamp(-0.01 * (tc.st / 3.0), -0.015, 0.015);
                const carryNas = isNasalOnset && dtOn < 0.036
                    ? 0.66 * Math.pow(1.0 - dtOn / 0.036, 1.65)
                    : !isOralVoicedObstrOnset && spec.type === 'zero' && prevEndedWithMoraicN && dtOn < 0.028
                        ? 0.44 * Math.pow(1.0 - dtOn / 0.028, 1.60)
                        : 0.0;
                const dtEnd = tVowelEnd - tK;
                const preNas = preNasSpan > 0.005 && dtEnd < preNasSpan
                    ? 0.42 * cosSmooth(1.0 - dtEnd / preNasSpan)
                    : 0.0;
                const wNasK = isOralVoicedObstrOnset && preNas === 0.0 ? 0.0 : Math.max(carryNas, preNas);
                const nasZ = carryNas >= preNas ? iniNasZero : nextMoraicNasZ;
                const rise = isSeamlessHiatus
                    ? 0.90 + 0.10 * Math.sin(Math.PI * Math.min(1.0, frac * 1.5))
                    : 1.0 - (!isVoicelessOnset ? 0.15 : 0.25) * Math.exp(-frac / 0.12);
                const relaxStart = tok.long ? 0.74 : 0.42;
                const relax = nextHasGeminate || tok.glottalCut
                    ? 1.0
                    : frac > relaxStart
                        ? 1.0 -
                            (tok.isPhraseFinal ? 0.30 : needsCleanEnd ? 0.17 : 0.08) *
                                Math.pow((frac - relaxStart) / (1.0 - relaxStart), 1.38)
                        : 1.0;
                const subgK = evalJapaneseSubglottalEnvelope(tok, frac, phrModel);
                const instSubgRatio = sylSubgMid.gainMul > 1e-4 ? subgK.gainMul / sylSubgMid.gainMul : 1.0;
                const avK = avOverride !== null
                    ? avOverride > 0.0
                        ? avOverride * clamp(instSubgRatio, 0.88, 1.12)
                        : 0.0
                    : avPeak * instSubgRatio * rise * relax;
                const bw1Hint = bwRelaxFrac > 0.01
                    ? bwBase[0] + bwRelaxFrac * (openGlotBw1Mid * 0.84 - bwBase[0])
                    : undefined;
                const bw2Hint = bwRelaxFrac > 0.01
                    ? bwBase[1] + bwRelaxFrac * (openGlotBw2Mid * 0.86 - bwBase[1])
                    : undefined;
                pushKnot(tK, {
                    f0: f0K,
                    av: avK,
                    rd: baseRd + tc.rdMod + f0EffortRd + rdExtra,
                    ah: 0.0,
                    tiltDb: tc.tiltDb,
                    wNas: isFinalMute ? 0.0 : wNasK,
                    nasZeroHz: nasZ,
                    allowNasalBias: !isFinalMute && (!isOralVoicedObstrOnset || preNas > 0.0),
                    creak: tc.creak,
                    bw1: bw1Hint,
                    bw2: bw2Hint,
                    formants: sampleFormantsAt(tK),
                });
                return avK;
            };
            if (isVoicelessOnset) {
                const dt1 = Math.min(0.0058, vowelDur * 0.12);
                const dt2 = Math.min(0.015, vowelDur * 0.25);
                emitJaVowelKnot(tVoicingOnset, avPeak * dbToGain(-11.0), 0.052, 0.68);
                emitJaVowelKnot(tVoicingOnset + dt1, avPeak * dbToGain(-3.0), 0.026, 0.30);
                if (dt2 > dt1 + 0.002) {
                    emitJaVowelKnot(tVoicingOnset + dt2, avPeak * dbToGain(-0.5), 0.006, 0.0);
                }
            }
            else {
                let startAv;
                if (isSeamlessHiatus) {
                    startAv = tok.isApInitial
                        ? clamp(0.5 * (prevEndAv > 0.2 ? prevEndAv : 0.72) + 0.5 * (avPeak * 0.76), 0.64, 0.82)
                        : clamp(0.5 * (prevEndAv > 0.2 ? prevEndAv : 0.78) + 0.5 * (avPeak * 0.88), 0.72, 0.88);
                }
                else if (spec.type === 'glide') {
                    startAv = clamp(avPeak * 0.88, 0.72, 0.88);
                }
                else if (isNasalOnset || isTapOnset) {
                    startAv = avPeak * 0.84;
                }
                else if (spec.type === 'fricative_voiced') {
                    startAv = avPeak * 0.78;
                }
                else {
                    startAv = avPeak * 0.76;
                }
                emitJaVowelKnot(tVoicingOnset, startAv, isSeamlessHiatus && tok.isApInitial ? 0.015 : 0.006, 0.0);
                emitJaVowelKnot(tVoicingOnset + Math.min(0.012, vowelDur * 0.18), avPeak * 0.94, 0.0, 0.0);
            }
            const lastOnsetKnotT = knots.length > 0 ? knots[knots.length - 1].t : tVoicingOnset;
            const interiorFracs = tok.long
                ? [0.14, 0.26, 0.38, 0.50, 0.62, 0.74, 0.85]
                : [0.22, 0.38, 0.54, 0.70, 0.83];
            for (const frac of interiorFracs) {
                const tK = tVoicingOnset + frac * vowelDur;
                if (tK <= lastOnsetKnotT + 0.004)
                    continue;
                if (needsCleanEnd && tVowelEnd - tK < Math.min(0.019, vowelDur * 0.30))
                    continue;
                emitJaVowelKnot(tK, null, 0.0, 0.0);
            }
            if (needsCleanEnd) {
                if (nextHasGeminate || tok.glottalCut) {
                    const cutSpan = Math.min(0.011, vowelDur * 0.20);
                    emitJaVowelKnot(tVowelEnd - cutSpan, avPeak * 0.80, -0.015, 0.0);
                    emitJaVowelKnot(tVowelEnd - cutSpan * 0.42, avPeak * dbToGain(-10.5), -0.01, 0.0);
                    emitJaVowelKnot(tVowelEnd, 0.0, -0.01, 0.25, true);
                    prevEndAv = 0.0;
                }
                else {
                    const offSpan = Math.min(hasNextInPhrase ? 0.015 : 0.022, vowelDur * 0.25);
                    emitJaVowelKnot(tVowelEnd - offSpan, avPeak * dbToGain(-3.2), hasNextInPhrase ? 0.025 : 0.035, 0.16);
                    emitJaVowelKnot(tVowelEnd - offSpan * 0.46, avPeak * dbToGain(-11.5), hasNextInPhrase ? 0.045 : 0.055, 0.40);
                    emitJaVowelKnot(tVowelEnd - offSpan * 0.16, avPeak * dbToGain(-27.5), 0.10, 0.70, true);
                    emitJaVowelKnot(tVowelEnd, 0.0, 0.11, 0.85, true);
                    prevEndAv = 0.0;
                }
                landmarks.push(tVowelEnd);
            }
            else {
                const nextIsZeroSameAp = Boolean(nextTok && nextTok.unitType === 'cv' && nextTok.cons === 'zero' && !nextTok.isApInitial);
                const nextIsTap = Boolean(nextTok && nextTok.unitType === 'cv' && (nextTok.cons === 'ɾ' || nextTok.cons === 'ɾj'));
                const endVoicedAv = nextIsZeroSameAp
                    ? avPeak * 0.88
                    : nextIsTap
                        ? avPeak * 0.60
                        : avPeak * 0.78;
                prevEndAv = emitJaVowelKnot(tVowelEnd, endVoicedAv, 0.005, 0.0);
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
            prevEndedWithMoraicN = false;
            prevWasMoraicN = false;
            prevWasDevoiced = false;
            prevFormants = sampleFormantsAt(tVowelEnd);
            prevEndSt = evalJapanesePitchSt(tok, 1.0, prevEndSt, phrModel).st;
            prevEndF0 = f0FromSt(prevEndSt);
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
            pushKnot(tVowelEnd + 0.006, {
                f0: endPhraseF0,
                av: 0.0,
                ah: 0.0,
                rd: baseRd + 0.08,
                tiltDb: lastTiltDb,
                wNas: 0.0,
                bw1: openGlotBw1Mid,
                bw2: openGlotBw2Mid,
                formants: prevFormants,
            });
        }
        hasPrevInPhrase = true;
        cursor = tVowelEnd;
    }
    const totalDuration = cursor + tailSil;
    pushKnot(totalDuration, {
        f0: prevEndSt !== null ? f0FromSt(prevEndSt) : f0Ref * 0.90,
        av: 0.0,
        ah: 0.0,
        rd: baseRd + 0.02,
        tiltDb: lastTiltDb,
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
