/**
 * klatt-lf-synth — English Stress-Timed Prosody & Pierrehumbert Intonation Planner
 *
 * Implements autosegmental-metrical (Pierrehumbert) English intonation:
 *  - Phrase-initial unstressed anacrusis soft low lead-in (-1.05 to -0.30 st)
 *  - Arched pre-nuclear pitch accents (L+H* / H*) with early-mid vowel peak & U-shaped sagging transitions
 *  - Non-final comma/slash continuation tune (H* L-H% gentle dip + audible continuation lift)
 *  - Sentence-final declarative & Wh-question tune (Wh high focus + H* L-L% crisp nuclear fall,
 *    with pre-fortis tonal compression before voiceless obstruent codas)
 *  - Yes/No question tune (L* nuclear low scoop + continuous H-H% rising boundary)
 *  - Stress- & boundary-coupled dynamic Klatt `tiltDb` (bright -1.8..-2.8 dB on primary/focus stress,
 *    warm +2.5..+5.5 dB damping on unstressed schwa & declarative L-L% tails)
 */
const VOICELESS_CODA_SET = new Set([
    'P', 'T', 'K', 'CH', 'F', 'TH', 'S', 'SH',
]);
const INITIAL_AUX_WORDS = new Set([
    'are', 'am', 'is', 'was', 'were', 'do', 'does', 'did', 'can', 'could', 'will', 'would', 'should', 'have', 'has', 'had',
]);
const WEAK_BRIDGE_PREPOSITIONS = new Set([
    'across', 'over', 'under', 'into', 'onto', 'upon', 'around', 'between', 'through', 'without', 'within', 'along', 'among', 'behind', 'beyond',
]);
const WEAK_FUNCTION_WORDS = new Set([
    'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'from', 'with', 'by', 'as', 'and', 'or', 'but', 'that', 'than',
]);
const PROSODY_META = new WeakMap();
function smoothCosineInterp(y0, y1, frac) {
    const t = Math.max(0.0, Math.min(1.0, frac));
    const w = 0.5 - 0.5 * Math.cos(Math.PI * t);
    return y0 + (y1 - y0) * w;
}
function evalSkewedArch(u, startVal, peakVal, endVal, peakU = 0.38) {
    const cu = Math.max(0.0, Math.min(1.0, u));
    if (cu <= peakU) {
        return smoothCosineInterp(startVal, peakVal, cu / Math.max(1e-4, peakU));
    }
    return smoothCosineInterp(peakVal, endVal, (cu - peakU) / Math.max(1e-4, 1.0 - peakU));
}
export function annotateEnglishProsody(tokens) {
    const phrases = [];
    let cur = [];
    for (const tk of tokens) {
        if (tk.kind === 'pause') {
            if (cur.length > 0) {
                phrases.push({ grp: cur, nextPauseSec: tk.durationSec ?? 0.25 });
                cur = [];
            }
        }
        else {
            cur.push(tk);
        }
    }
    if (cur.length > 0) {
        phrases.push({ grp: cur, nextPauseSec: null });
    }
    for (let pIdx = 0; pIdx < phrases.length; pIdx++) {
        const { grp, nextPauseSec } = phrases[pIdx];
        const L = grp.length;
        const isFinalPhrase = pIdx === phrases.length - 1;
        const isMajorBoundary = isFinalPhrase || (nextPauseSec !== null && nextPauseSec >= 0.30);
        const clauseIsYesNo = grp.some((t) => Boolean(t.inQuestionPhrase));
        const clauseIsWh = !clauseIsYesNo && grp.some((t) => Boolean(t.isWhQuestion));
        let phraseWordCount = 0;
        const wordIdxBySyl = new Array(L).fill(0);
        for (let i = 0; i < L; i++) {
            if (i === 0 || grp[i].wordInitial) {
                phraseWordCount++;
            }
            wordIdxBySyl[i] = phraseWordCount - 1;
        }
        let nuclearIdx = -1;
        for (let i = L - 1; i >= 0; i--) {
            if (grp[i].stress === 1) {
                nuclearIdx = i;
                break;
            }
        }
        if (nuclearIdx < 0) {
            for (let i = L - 1; i >= 0; i--) {
                if (grp[i].stress === 2) {
                    nuclearIdx = i;
                    break;
                }
            }
        }
        if (nuclearIdx < 0)
            nuclearIdx = L - 1;
        const accentIndices = [];
        for (let i = 0; i <= nuclearIdx; i++) {
            if (grp[i].stress === 1 || i === nuclearIdx) {
                accentIndices.push(i);
            }
        }
        const firstAccentIdx = accentIndices[0] ?? nuclearIdx;
        const hasPostNuclearTail = nuclearIdx < L - 1;
        const postNuclearCount = Math.max(0, L - 1 - nuclearIdx);
        let accentRank = 0;
        let curAccentCursor = 0;
        for (let i = 0; i < L; i++) {
            const s = grp[i];
            s.isPhraseInitial = i === 0;
            s.isPhraseFinal = i === L - 1;
            s.phraseLen = L;
            s.phrasePos = L > 1 ? i / (L - 1) : 0.0;
            s.isNuclear = i === nuclearIdx;
            s.isPostNuclear = i > nuclearIdx;
            s.isFinalPhrase = isFinalPhrase;
            if ((s.stress === 1 || i === nuclearIdx) && i <= nuclearIdx) {
                s.accentRank = accentRank++;
                curAccentCursor = accentIndices.indexOf(i);
            }
            else {
                s.accentRank = accentRank;
            }
            let valleyCount = 0;
            let valleyIdx = 0;
            if (i > firstAccentIdx && i < nuclearIdx && (s.stress ?? 0) !== 1) {
                const prevAcc = accentIndices[Math.max(0, curAccentCursor)] ?? firstAccentIdx;
                const nextAcc = accentIndices[Math.min(accentIndices.length - 1, curAccentCursor + 1)] ?? nuclearIdx;
                valleyCount = Math.max(1, nextAcc - prevAcc - 1);
                valleyIdx = Math.max(0, i - prevAcc - 1);
            }
            const cleanW = String(s.word || '')
                .toLowerCase()
                .replace(/^[^a-z']+|[^a-z']+$/g, '');
            const wIdx = wordIdxBySyl[i] ?? 0;
            const isMedialWord = phraseWordCount >= 4 && wIdx > 0 && wIdx < phraseWordCount - 1;
            const hasContentStressBefore = isMedialWord && grp.slice(0, i).some((prev) => (prev.stress ?? 0) === 1 && !WEAK_BRIDGE_PREPOSITIONS.has(String(prev.word || '').toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '')));
            const hasContentStressAfter = isMedialWord && i < nuclearIdx;
            const isMedialWeakPrep = isMedialWord &&
                !s.isNuclear &&
                hasContentStressBefore &&
                hasContentStressAfter &&
                WEAK_BRIDGE_PREPOSITIONS.has(cleanW);
            const isMedialFuncWord = phraseWordCount >= 4 &&
                !s.isNuclear &&
                !s.isPhraseFinal &&
                (s.stress ?? 0) === 0 &&
                (WEAK_FUNCTION_WORDS.has(cleanW) || WEAK_BRIDGE_PREPOSITIONS.has(cleanW));
            PROSODY_META.set(s, {
                isMajorBoundary,
                clauseIsYesNo,
                clauseIsWh,
                hasPostNuclearTail,
                postNuclearCount,
                postNuclearIdx: i > nuclearIdx ? i - nuclearIdx - 1 : 0,
                anacrusisCount: firstAccentIdx,
                anacrusisIdx: i < firstAccentIdx ? i : 0,
                valleyCount,
                valleyIdx,
                phraseWordCount,
                sylIdxInPhrase: i,
                phraseSylCount: L,
                isMedialWeakPrep,
                isMedialFuncWord,
            });
        }
    }
}
export function evalEnglishPitchContour(syl, u, prevEndSt) {
    const cu = Math.max(0.0, Math.min(1.0, u));
    const phraseLen = syl.phraseLen ?? 1;
    const phrasePos = syl.phrasePos ?? 0.0;
    const accentRank = syl.accentRank ?? 0;
    const isConnected = phraseLen >= 3;
    const hasVoicelessCoda = Boolean(syl.coda && syl.coda.some((c) => VOICELESS_CODA_SET.has(c)));
    const isReducedVowel = syl.nucleus === 'AX' || syl.nucleus === 'IX' || syl.nucleus === 'AXR';
    const cleanWord = String(syl.word || '')
        .toLowerCase()
        .replace(/^[^a-z']+|[^a-z']+$/g, '');
    const meta = PROSODY_META.get(syl);
    const clauseIsYesNo = meta ? meta.clauseIsYesNo : Boolean(syl.inQuestionPhrase);
    const clauseIsWh = meta ? meta.clauseIsWh : Boolean(syl.isWhQuestion);
    const isMajorBoundary = meta ? meta.isMajorBoundary : Boolean(syl.isFinalPhrase ?? true);
    const hasPostNuclearTail = meta ? meta.hasPostNuclearTail : !syl.isPhraseFinal;
    const decl = clauseIsYesNo
        ? 0.0
        : isMajorBoundary
            ? (isConnected ? -0.36 : -0.18) * phrasePos
            : (isConnected ? -0.16 : -0.08) * phrasePos;
    let st = 0.0;
    let rdMod = 0.0;
    let creak = 0.0;
    let tiltDb = 0.0;
    // -------------------------------------------------------------------------
    // 1. Yes/No Question Intonation: Pierrehumbert L* H-H%
    // -------------------------------------------------------------------------
    if (clauseIsYesNo) {
        if (syl.isNuclear) {
            if (syl.isPhraseFinal || !hasPostNuclearTail) {
                const dipU = hasVoicelessCoda ? 0.14 : 0.18;
                const endSpan = hasVoicelessCoda ? 0.74 : 0.84;
                if (cu <= dipU) {
                    st = smoothCosineInterp(-0.45, -1.05, cu / dipU);
                    tiltDb = smoothCosineInterp(-1.45, -0.85, cu / dipU);
                }
                else {
                    const riseFrac = Math.min(1.0, (cu - dipU) / (endSpan - dipU));
                    st = -1.05 + 5.25 * Math.pow(riseFrac, 0.90);
                    if (cu > endSpan) {
                        st += 0.35 * ((cu - endSpan) / (1.0 - endSpan));
                    }
                    tiltDb = smoothCosineInterp(-0.85, -2.35, riseFrac);
                }
                rdMod = -0.02;
            }
            else {
                if (cu <= 0.42) {
                    st = smoothCosineInterp(-0.35, -1.10, cu / 0.42);
                    tiltDb = smoothCosineInterp(-1.85, -1.20, cu / 0.42);
                }
                else {
                    st = smoothCosineInterp(-1.10, 0.68, (cu - 0.42) / 0.58);
                    tiltDb = smoothCosineInterp(-1.20, -2.15, (cu - 0.42) / 0.58);
                }
                rdMod = 0.0;
            }
        }
        else if (syl.isPostNuclear) {
            const pCount = Math.max(1, meta?.postNuclearCount ?? 1);
            const pIdx = meta?.postNuclearIdx ?? 0;
            const effCu = syl.isPhraseFinal && hasVoicelessCoda ? Math.min(1.0, cu / 0.78) : cu;
            const globalTailU = (pIdx + effCu) / pCount;
            st = 0.58 + 4.10 * Math.pow(globalTailU, 0.90);
            rdMod = -0.02;
            tiltDb = smoothCosineInterp(-0.80, -2.10, globalTailU);
        }
        else if (syl.stress === 1) {
            const headBase = Math.max(0.90, 1.55 - 0.28 * accentRank);
            st = evalSkewedArch(cu, headBase - 0.45, headBase + 0.45, headBase - 0.50, 0.38);
            rdMod = -0.02;
            tiltDb = evalSkewedArch(cu, -1.85, -2.28, -1.75, 0.38);
        }
        else if (accentRank === 0) {
            // Soft natural low-mid lead-in for clause-initial inverted auxiliaries ("Are you ready?", "Are they here?")
            const aCount = Math.max(1, meta?.anacrusisCount ?? 1);
            const aIdx = meta?.anacrusisIdx ?? 0;
            const s0 = 0.32 - (0.62 * aIdx) / aCount;
            const s1 = 0.32 - (0.62 * (aIdx + 1)) / aCount;
            st = smoothCosineInterp(s0, s1, cu);
            rdMod = syl.stress === 2 ? 0.0 : 0.02;
            tiltDb = syl.stress === 2 ? 0.35 : isReducedVowel ? 3.25 : 2.65;
        }
        else {
            st = -0.52 - 0.18 * Math.sin(Math.PI * cu);
            rdMod = 0.02;
            tiltDb = isReducedVowel ? 3.35 : 2.75;
        }
    }
    // -------------------------------------------------------------------------
    // 2. Nuclear Accent & Boundary Tail: Comma Continuation (L-H%) vs Final Fall (L-L%)
    // -------------------------------------------------------------------------
    else if (syl.isNuclear) {
        const nuclearBase = accentRank === 0
            ? clauseIsWh
                ? 2.45
                : 2.10
            : clauseIsWh
                ? 1.52
                : Math.max(1.58, 2.08 - 0.16 * accentRank);
        if (!isMajorBoundary) {
            if (syl.isPhraseFinal || !hasPostNuclearTail) {
                const peakU = hasVoicelessCoda ? 0.18 : 0.24;
                const dipU = hasVoicelessCoda ? 0.48 : 0.56;
                const liftEndU = hasVoicelessCoda ? 0.78 : 0.92;
                if (cu <= peakU) {
                    st = smoothCosineInterp(nuclearBase - 0.42, nuclearBase + 0.38, cu / peakU);
                    tiltDb = smoothCosineInterp(-1.85, -2.35, cu / peakU);
                }
                else if (cu <= dipU) {
                    st = smoothCosineInterp(nuclearBase + 0.38, -0.38, (cu - peakU) / (dipU - peakU));
                    tiltDb = smoothCosineInterp(-2.35, 1.15, (cu - peakU) / (dipU - peakU));
                }
                else {
                    const liftFrac = Math.min(1.0, (cu - dipU) / (liftEndU - dipU));
                    st = smoothCosineInterp(-0.38, 0.98, liftFrac);
                    tiltDb = smoothCosineInterp(1.15, -0.55, liftFrac);
                }
                rdMod = -0.02 + 0.03 * cu;
            }
            else {
                st = evalSkewedArch(cu, nuclearBase - 0.42, nuclearBase + 0.48, 0.20, 0.36);
                rdMod = -0.02 + 0.03 * cu;
                tiltDb = evalSkewedArch(cu, -1.85, -2.45, 0.45, 0.36);
            }
        }
        else {
            if (syl.isPhraseFinal || !hasPostNuclearTail) {
                // Pre-fortis tonal compression ensures crisp L-L% fall even on clipped vowels ("ship.", "right.", "voice.")
                const peakU = hasVoicelessCoda ? 0.17 : 0.24;
                const fallEndU = hasVoicelessCoda ? 0.72 : 0.84;
                if (cu <= peakU) {
                    st = smoothCosineInterp(nuclearBase - 0.45, nuclearBase + 0.45, cu / peakU);
                    tiltDb = smoothCosineInterp(-1.90, -2.50, cu / peakU);
                }
                else if (cu <= fallEndU) {
                    const fFrac = (cu - peakU) / (fallEndU - peakU);
                    st = smoothCosineInterp(nuclearBase + 0.45, -2.65, fFrac);
                    tiltDb = smoothCosineInterp(-2.50, 3.65, fFrac);
                }
                else {
                    const tFrac = (cu - fallEndU) / (1.0 - fallEndU);
                    st = smoothCosineInterp(-2.65, -3.05, tFrac);
                    tiltDb = smoothCosineInterp(3.65, 4.75, tFrac);
                }
                rdMod = -0.02 + 0.05 * cu;
                creak = 0.0;
            }
            else {
                st = evalSkewedArch(cu, nuclearBase - 0.65, nuclearBase + 0.58, -0.35, 0.34);
                rdMod = -0.03 + 0.04 * cu;
                tiltDb = evalSkewedArch(cu, -1.92, -2.62, 0.75, 0.34);
            }
        }
    }
    else if (syl.isPostNuclear) {
        const pCount = Math.max(1, meta?.postNuclearCount ?? 1);
        const pIdx = meta?.postNuclearIdx ?? 0;
        if (!isMajorBoundary) {
            const liftSpan = hasVoicelessCoda ? 0.76 : 0.86;
            if (pCount === 1) {
                st = smoothCosineInterp(-0.35, 0.92, Math.min(1.0, cu / liftSpan));
                tiltDb = smoothCosineInterp(2.55, 0.85, Math.min(1.0, cu / liftSpan));
            }
            else if (!syl.isPhraseFinal) {
                st = smoothCosineInterp(-0.10, -0.58, cu);
                tiltDb = smoothCosineInterp(2.65, 3.25, cu);
            }
            else {
                st = smoothCosineInterp(-0.48, 0.92, Math.min(1.0, cu / liftSpan));
                tiltDb = smoothCosineInterp(3.15, 0.95, Math.min(1.0, cu / liftSpan));
            }
            rdMod = 0.01 + 0.02 * cu;
        }
        else {
            const tailTop = -0.78;
            const tailBottom = -2.65;
            const segStart = tailTop + ((tailBottom - tailTop) * pIdx) / pCount;
            const segEnd = tailTop + ((tailBottom - tailTop) * (pIdx + 1)) / pCount;
            const fallSpan = hasVoicelessCoda ? 0.74 : 0.84;
            const effU = syl.isPhraseFinal ? Math.min(1.0, cu / fallSpan) : cu;
            st = smoothCosineInterp(segStart, segEnd, effU);
            if (syl.isPhraseFinal && cu > fallSpan) {
                st = segEnd - 0.25 * ((cu - fallSpan) / (1.0 - fallSpan));
            }
            const tiltTop = isReducedVowel ? 3.25 : 2.85;
            const tiltBottom = isReducedVowel ? 5.20 : 4.85;
            const tSeg0 = tiltTop + ((tiltBottom - tiltTop) * pIdx) / pCount;
            const tSeg1 = tiltTop + ((tiltBottom - tiltTop) * (pIdx + 1)) / pCount;
            tiltDb = smoothCosineInterp(tSeg0, tSeg1, cu);
            rdMod = 0.02 + 0.03 * cu;
            creak = 0.0;
        }
    }
    // -------------------------------------------------------------------------
    // 3. Pre-Nuclear Accents (L+H* / H* Arched Stepping Head) & Sagging Valleys
    // -------------------------------------------------------------------------
    else if (syl.stress === 1 && !meta?.isMedialWeakPrep) {
        const isInitialWhFocus = clauseIsWh && accentRank === 0;
        const headBase = isInitialWhFocus
            ? 2.72
            : accentRank === 0
                ? 2.06
                : 1.36 + 0.68 * Math.pow(0.74, accentRank);
        st = evalSkewedArch(cu, headBase - 0.58, headBase + 0.60, headBase - 0.48, 0.38);
        rdMod = isInitialWhFocus ? -0.04 : -0.02;
        const peakTilt = isInitialWhFocus ? -2.68 : accentRank === 0 ? -2.38 : -2.08;
        tiltDb = evalSkewedArch(cu, peakTilt + 0.28, peakTilt, peakTilt + 0.34, 0.38);
    }
    else if (meta?.isMedialWeakPrep && (syl.stress ?? 0) >= 1) {
        // Prosodically subordinated medial disyllabic preposition (e.g. "across" in "shines across the clear blue water")
        const bridgeBase = Math.max(-0.18, 0.36 - 0.12 * accentRank);
        st = evalSkewedArch(cu, bridgeBase - 0.16, bridgeBase + 0.14, bridgeBase - 0.22, 0.36);
        rdMod = 0.015;
        tiltDb = smoothCosineInterp(1.55, 2.15, cu);
    }
    else if (syl.stress === 2) {
        if (syl.isPhraseInitial && accentRank === 0 && INITIAL_AUX_WORDS.has(cleanWord)) {
            // Gentle low-mid lead-in when an inverted auxiliary starts an unpunctuated clause ("Are you ready")
            st = evalSkewedArch(cu, -0.28, 0.16, -0.10, 0.40);
            rdMod = 0.0;
            tiltDb = 0.45;
        }
        else if (clauseIsWh && accentRank >= 1 && cleanWord === 'are') {
            // Smooth downward stepping bridge after high Wh-focus ("Where are you going?", "How are you?")
            st = smoothCosineInterp(0.58, 0.02, cu);
            rdMod = 0.0;
            tiltDb = smoothCosineInterp(0.35, 1.15, cu);
        }
        else if (accentRank === 0 && cleanWord === 'are') {
            // Natural mid-low copula step before nuclear predicate ("You are right.")
            st = evalSkewedArch(cu, -0.12, 0.36, 0.08, 0.40);
            rdMod = 0.0;
            tiltDb = 0.35;
        }
        else {
            const secBase = Math.max(0.55, 0.95 - 0.14 * accentRank);
            st = evalSkewedArch(cu, secBase - 0.26, secBase + 0.28, secBase - 0.22, 0.38);
            rdMod = 0.0;
            tiltDb = evalSkewedArch(cu, 0.15, -0.55, 0.30, 0.38);
        }
    }
    else {
        if (accentRank === 0) {
            const aCount = Math.max(1, meta?.anacrusisCount ?? 1);
            const aIdx = meta?.anacrusisIdx ?? 0;
            const startAnac = -1.02 + (0.70 * aIdx) / aCount;
            const endAnac = -1.02 + (0.70 * (aIdx + 1)) / aCount;
            st = smoothCosineInterp(startAnac, endAnac, cu);
            rdMod = 0.02;
            tiltDb = (isReducedVowel ? 3.45 : 2.80) + 0.35 * (1.0 - cu);
        }
        else {
            const vCount = Math.max(1, meta?.valleyCount ?? 1);
            const vIdx = meta?.valleyIdx ?? 0;
            const globalU = (vIdx + cu) / vCount;
            const valleyFloor = clauseIsWh
                ? Math.max(-0.55, -0.18 - 0.10 * accentRank)
                : Math.max(-0.58, -0.12 - 0.08 * accentRank);
            const sagDepth = vCount >= 2 ? 0.44 : 0.36;
            st = valleyFloor - sagDepth * Math.sin(Math.PI * globalU);
            rdMod = 0.02;
            tiltDb = (isReducedVowel ? 3.50 : 2.85) + 0.45 * Math.sin(Math.PI * globalU);
        }
    }
    let outSt = st + decl;
    const carrySpan = isConnected ? 0.20 : 0.16;
    const carryW = isConnected ? 0.22 : 0.18;
    if (prevEndSt !== null && cu < carrySpan) {
        const wCarry = carryW * Math.pow(1.0 - cu / carrySpan, 1.85);
        outSt = outSt * (1.0 - wCarry) + prevEndSt * wCarry;
    }
    const subg = evalEnglishSubglottalArch(syl, cu);
    const outTiltDb = Math.max(-2.8, Math.min(5.5, tiltDb + subg.tiltDeltaDb));
    const outRdMod = Math.max(-0.05, Math.min(0.05, rdMod + subg.rdDelta * 0.35));
    return { st: outSt, rdMod: outRdMod, creak, tiltDb: outTiltDb };
}
/**
 * Breath-Group Subglottal Pressure Arch + Function-Word Prosodic Embedding
 * for connected multi-word English clauses (`phraseWordCount >= 4`).
 */
export function evalEnglishSubglottalArch(syl, u) {
    const meta = PROSODY_META.get(syl);
    if (!meta || meta.phraseWordCount < 4) {
        return { gainMul: 1.0, durMul: 1.0, tiltDeltaDb: 0.0, rdDelta: 0.0 };
    }
    const cu = Math.max(0.0, Math.min(1.0, u));
    const uPhr = Math.max(0.0, Math.min(1.0, (meta.sylIdxInPhrase + cu) / Math.max(1, meta.phraseSylCount)));
    const endTarget = meta.clauseIsYesNo
        ? 0.99
        : meta.isMajorBoundary
            ? 0.84
            : 0.90;
    const breathArch = evalSkewedArch(uPhr, 0.95, 1.06, endTarget, 0.34);
    let roleGain = 1.0;
    let durMul = 1.0;
    let roleTiltBias = 0.0;
    if (meta.isMedialWeakPrep) {
        // Silky embedding of medial multi-syllable prepositions ("across", "into", "around")
        roleGain = (syl.stress ?? 0) >= 1 ? 0.79 : 0.90;
        durMul = (syl.stress ?? 0) >= 1 ? 0.76 : 0.88;
        roleTiltBias = (syl.stress ?? 0) >= 1 ? 0.95 : 0.45;
    }
    else if (meta.isMedialFuncWord) {
        // Unstressed medial articles/prepositions ("the", "to", "of", "in", "for")
        // Keep subtle amplitude tuck so every unstressed vowel remains > -28 dBFS and crisp
        roleGain = 0.955;
        durMul = 0.91;
        roleTiltBias = 0.38;
    }
    else if ((syl.stress ?? 0) === 1 || syl.isNuclear) {
        // Pitch-accented content words receive rich subglottal support & harmonic brightness
        const focalBoost = syl.isNuclear && uPhr < 0.72 ? 1.045 : 1.032;
        roleGain = focalBoost;
        durMul = syl.isNuclear ? 1.03 : 1.02;
        roleTiltBias = -0.32;
    }
    const gainMul = Math.max(0.74, Math.min(1.10, breathArch * roleGain));
    const effortDb = 20.0 * Math.log10(Math.max(0.65, gainMul));
    const tailExhale = !meta.clauseIsYesNo && meta.isMajorBoundary && uPhr > 0.70
        ? smoothCosineInterp(0.0, 1.0, (uPhr - 0.70) / 0.30)
        : 0.0;
    const tiltDeltaDb = Math.max(-0.65, Math.min(1.75, -0.48 * effortDb + 0.92 * tailExhale + roleTiltBias));
    const rdDelta = Math.max(-0.03, Math.min(0.06, -0.016 * effortDb + 0.045 * tailExhale + (meta.isMedialWeakPrep ? 0.02 : 0.0)));
    return { gainMul, durMul, tiltDeltaDb, rdDelta };
}
