/**
 * klatt-lf-synth — English Stress-Timed Prosody & Pierrehumbert Intonation Planner
 *
 * Annotates prosodic phrases (stepping-head accents, nuclear H* accent, post-nuclear
 * L-L% tail) and evaluates smooth pitch/voice-quality contours across declarative
 * and yes/no question phrases.
 */
export function annotateEnglishProsody(tokens) {
    const phrases = [];
    let cur = [];
    for (const tk of tokens) {
        if (tk.kind === 'pause') {
            if (cur.length > 0)
                phrases.push(cur);
            cur = [];
        }
        else {
            cur.push(tk);
        }
    }
    if (cur.length > 0)
        phrases.push(cur);
    for (let pIdx = 0; pIdx < phrases.length; pIdx++) {
        const grp = phrases[pIdx];
        const L = grp.length;
        const isFinalPhrase = pIdx === phrases.length - 1;
        let nuclearIdx = -1;
        for (let i = L - 1; i >= 0; i--) {
            if (grp[i].stress === 1) {
                nuclearIdx = i;
                break;
            }
        }
        if (nuclearIdx < 0)
            nuclearIdx = L - 1;
        let accentRank = 0;
        for (let i = 0; i < L; i++) {
            const s = grp[i];
            s.isPhraseInitial = i === 0;
            s.isPhraseFinal = i === L - 1;
            s.phraseLen = L;
            s.phrasePos = L > 1 ? i / (L - 1) : 0.0;
            s.isNuclear = i === nuclearIdx;
            s.isPostNuclear = i > nuclearIdx;
            s.isFinalPhrase = isFinalPhrase;
            if (s.stress === 1 && i <= nuclearIdx) {
                s.accentRank = accentRank++;
            }
            else {
                s.accentRank = accentRank;
            }
        }
    }
}
export function evalEnglishPitchContour(syl, u, prevEndSt) {
    const phraseLen = syl.phraseLen ?? 1;
    const phrasePos = syl.phrasePos ?? 0.0;
    const accentRank = syl.accentRank ?? 0;
    const isConnected = phraseLen >= 3;
    const decl = (isConnected ? -0.95 : -0.65) * phrasePos;
    let st = 0.0;
    let rdMod = 0.0;
    let creak = 0.0;
    // Natural Stepping-Head + Smooth Bridge + Single Nuclear Fall
    if (syl.inQuestionPhrase && syl.isPhraseFinal) {
        st = -0.8 + 3.6 * Math.pow(u, 1.35);
        rdMod = 0.02;
    }
    else if (syl.isNuclear) {
        const headLevel = accentRank === 0 ? 1.95 : Math.max(0.85, 1.80 - 0.38 * accentRank);
        if (syl.isPhraseFinal) {
            const crest = 0.35 * Math.sin(Math.PI * Math.min(1.0, u / 0.45));
            // Comma continuation falls gently (-2.1 st); final period falls cleanly (-3.6 st)
            const fallDepth = syl.isFinalPhrase ? 3.65 : 2.15;
            const fall = fallDepth * Math.pow(Math.max(0.0, u - 0.20) / 0.80, 1.25);
            st = headLevel + crest - fall;
            rdMod = -0.03 + 0.14 * u;
            if (syl.isFinalPhrase && u > 0.78) {
                creak = 0.05 * ((u - 0.78) / 0.22);
            }
        }
        else {
            // Nuclear stress followed by unstressed tail (e.g., BA-na-na, PHO-to-graph, MEET you)
            const crest = 0.42 * Math.sin(Math.PI * Math.min(1.0, u / 0.55));
            const glideDown = (syl.isFinalPhrase ? 1.85 : 1.15) * Math.pow(Math.max(0.0, u - 0.30) / 0.70, 1.25);
            st = headLevel + crest - glideDown;
            rdMod = -0.03 + 0.05 * u;
        }
    }
    else if (syl.isPostNuclear) {
        const tailStart = syl.isFinalPhrase ? -1.15 : -0.45;
        const tailEnd = syl.isPhraseFinal
            ? syl.isFinalPhrase
                ? -2.35
                : -0.85
            : syl.isFinalPhrase
                ? -1.75
                : -0.65;
        st = tailStart + (tailEnd - tailStart) * Math.pow(u, 0.90);
        rdMod = 0.09 + 0.08 * u;
        if (syl.isPhraseFinal && syl.isFinalPhrase && u > 0.74) {
            creak = 0.05 * ((u - 0.74) / 0.26);
        }
    }
    else if (syl.stress === 1) {
        // Stepping Head: smooth sustained plateau with gentle micro-arch
        const headBase = Math.max(0.95, 1.85 - 0.36 * accentRank);
        st = headBase + 0.32 * Math.sin(Math.PI * Math.pow(u, 0.85)) - 0.18 * u;
        rdMod = -0.03;
    }
    else if (syl.stress === 2) {
        const secBase = Math.max(0.55, 1.25 - 0.30 * accentRank);
        st = secBase + 0.22 * Math.sin(Math.PI * u) - 0.12 * u;
        rdMod = 0.01;
    }
    else {
        // Unstressed syllable: anacrusis lead-in before first accent, smooth bridge between accents
        if (accentRank === 0) {
            st = -0.55 + 0.85 * Math.pow(u, 0.85);
        }
        else {
            const bridgeLevel = Math.max(0.65, 1.45 - 0.36 * accentRank);
            st = bridgeLevel - 0.18 * Math.sin(Math.PI * u);
        }
        rdMod = 0.08;
    }
    let outSt = st + decl;
    const carrySpan = isConnected ? 0.45 : 0.28;
    const carryW = isConnected ? 0.56 : 0.34;
    if (prevEndSt !== null && u < carrySpan) {
        const wCarry = carryW * Math.pow(1.0 - u / carrySpan, 1.85);
        outSt = outSt * (1.0 - wCarry) + prevEndSt * wCarry;
    }
    return { st: outSt, rdMod, creak };
}
