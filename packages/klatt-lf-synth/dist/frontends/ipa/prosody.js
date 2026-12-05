const SAMPLE_STEP_SEC = 0.005; // 5 ms dense prosody grid
const SLOPE_ANTICIPATION_ETA = 0.14; // η = 0.14 anticipatory lag compensation
const CONCAVE_PIVOT_RATIO = 0.54; // 0.54 * D_i split for 3-point contour tones
const OXYTONIC_ARCH_PIVOT_RATIO = 0.44; // 0.44 * D_i peak for utterance-final oxytonic arch
const LAMBDA_LEVEL = 34.0;
const LAMBDA_CONTOUR = 38.0;
const LAMBDA_CONCAVE_FALL = 45.0;
const LAMBDA_CONCAVE_RISE = 46.0;
const LAMBDA_CHECKED = 60.0;
const LAMBDA_NEUTRAL = 22.0;
const LAMBDA_ACCENT = 32.0;
const LAMBDA_STRESS_PEAK = 38.0;
const LAMBDA_STRESS_FALL = 40.0;
const LAMBDA_OXYTONIC_ARCH = 42.0;
function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}
/**
 * Asymmetric Chao 5-level pitch-scale mapping to semitones relative to `f0Ref`.
 * Default `toneRangeSt = 11.0 st`:
 *   5 -> +5.00 st
 *   4 -> +2.33 st (+2.325)
 *   3 -> -0.35 st
 *   2 -> -3.18 st (-3.175)
 *   1 -> -6.00 st
 */
export function chaoLevelToSemitones(level, toneRangeSt = 11.0) {
    const scale = toneRangeSt / 11.0;
    const clamped = clamp(level, 1.0, 5.0);
    if (clamped >= 3.0) {
        return scale * (-0.35 + ((clamped - 3.0) / 2.0) * 5.35);
    }
    return scale * (-0.35 + ((clamped - 3.0) / 2.0) * 5.65);
}
/**
 * Closed-form analytical step of the causal 2nd-order critically damped qTA filter:
 *   y(τ) = m_i τ + b_i + (c_1 + c_2 τ) exp(-λ_i τ)
 *   v(τ) = m_i + (c_2 - λ_i (c_1 + c_2 τ)) exp(-λ_i τ)
 * preserving exact C¹ continuity across segment and syllable boundaries via (y_0, v_0).
 */
function evaluateQtaStage(stage, init, tau) {
    const D = Math.max(1e-5, stage.dur);
    const delta = stage.t1Target - stage.t0Target;
    const eta = Math.abs(delta) > 1e-6 ? stage.eta : 0.0;
    const b = stage.t0Target + eta * delta;
    const m = (stage.t1Target - b) / D;
    const lam = stage.lambda;
    const c1 = init.y - b;
    const c2 = init.v - m + lam * c1;
    const expTerm = Math.exp(-lam * tau);
    const lin = c1 + c2 * tau;
    const y = m * tau + b + lin * expTerm;
    const v = m + (c2 - lam * lin) * expTerm;
    return { y, v };
}
function groupIntoPhrases(schedule) {
    const phrases = [];
    let buf = [];
    const flush = (trailingBoundary) => {
        if (buf.length === 0)
            return;
        const tStart = buf[0].item.tStart;
        const tEnd = buf[buf.length - 1].item.tEnd;
        const hasLexicalTone = buf.some((e) => (e.syl.tone.sandhiTargets ?? e.syl.tone.targets).length > 0);
        phrases.push({
            entries: buf,
            tStart,
            tEnd,
            hasLexicalTone,
            endsWithQuestion: trailingBoundary === 'question',
            trailingBoundary,
        });
        buf = [];
    };
    for (const item of schedule) {
        if (item.token.kind === 'pause') {
            flush(item.token.boundary);
        }
        else {
            buf.push({ item, syl: item.token });
        }
    }
    flush('eof');
    return phrases;
}
function isConcaveDipping(pts) {
    return pts.length === 3 && pts[0] <= 2.5 && pts[1] <= 1.5 && pts[2] >= 3.5;
}
function resolvePhraseSurfaceTargets(entries, sandhiMode) {
    const baseList = entries.map((e) => e.syl.tone.sandhiTargets ?? e.syl.tone.targets);
    if (sandhiMode !== 'auto')
        return baseList;
    const out = baseList.map((t) => [...t]);
    for (let i = 0; i < entries.length - 1; i++) {
        const cur = entries[i].syl;
        if (cur.tone.sandhiTargets)
            continue;
        const curPts = out[i];
        const nxtPts = out[i + 1];
        if (isConcaveDipping(curPts)) {
            if (isConcaveDipping(nxtPts)) {
                // 3rd-tone sandhi: 214 + 214 -> 35 + 214
                out[i] = [3, 5];
            }
            else if (nxtPts.length > 0) {
                // Half-3rd sandhi before non-neutral full tone: 214 + T -> 21 + T
                out[i] = [2, 1];
            }
        }
    }
    return out;
}
/**
 * Logarithmic phrase-adaptive declination in semitones.
 */
function computeDeclinationSt(t, phrase, enableDeclination) {
    if (!enableDeclination || phrase.entries.length <= 1)
        return 0.0;
    const span = Math.max(0.05, phrase.tEnd - phrase.tStart);
    const totalDrop = Math.min(2.2, 0.85 * Math.log(1.0 + span / 0.35)) *
        (phrase.endsWithQuestion ? 0.45 : 1.0);
    const u = clamp((t - phrase.tStart) / span, 0.0, 1.0);
    return -totalDrop * (Math.log(1.0 + 2.2 * u) / Math.log(3.2));
}
function evalIpaBreathGroupArch(uPhr, endsWithQuestion, isContinuationPhrase) {
    const cu = clamp(uPhr, 0.0, 1.0);
    const peakU = 0.36;
    const startVal = 0.96;
    const peakVal = 1.075;
    const endVal = endsWithQuestion ? 1.00 : isContinuationPhrase ? 0.93 : 0.885;
    if (cu <= peakU) {
        const w = 0.5 - 0.5 * Math.cos(Math.PI * (cu / peakU));
        return startVal + (peakVal - startVal) * w;
    }
    const w = 0.5 - 0.5 * Math.cos(Math.PI * ((cu - peakU) / (1.0 - peakU)));
    return peakVal + (endVal - peakVal) * w;
}
function computeCovariationSample(t, semitones, f0Ref, isNeutral, phraseTailFactor, isPrimaryStressAccent = false, effortTiltBiasDb = 0.0, effortRdBias = 0.0) {
    const f0Hz = f0Ref * Math.pow(2.0, semitones / 12.0);
    // Fant LF Rd covariation: tenser/lower Rd on high tones, laxer/higher Rd on low/neutral/final
    const rdFromPitch = semitones >= 0.0 ? -0.048 * semitones : -0.055 * semitones;
    const rdDelta = clamp(rdFromPitch + (isNeutral ? 0.18 : 0.0) + phraseTailFactor * 0.12 + effortRdBias, -0.35, 0.55);
    // Dynamic Klatt spectral tilt bias:
    // - Bright ~ -1.8 dB on Pierrehumbert H* primary stress peaks
    // - Up to -2.4 dB on high lexical tones, softens up to +5.2 dB on low/neutral/final
    const tiltFromPitch = isPrimaryStressAccent
        ? -1.8 - 0.22 * clamp((semitones - 2.6) / 2.0, -1.0, 1.0)
        : semitones > 0.0
            ? -2.4 * clamp(semitones / 4.8, 0.0, 1.0)
            : 3.6 * clamp(-semitones / 6.0, 0.0, 1.0);
    const tiltTailGain = isPrimaryStressAccent ? 0.55 : 1.6;
    const tiltDb = clamp(tiltFromPitch + (isNeutral ? 1.4 : 0.0) + phraseTailFactor * tiltTailGain + effortTiltBiasDb, -2.4, 5.2);
    // Gentle deep-bottom warmth when s(t) < -4.5 st -> [0.02, 0.06] (capped at 0.05 so
    // glottalLf never triggers harsh subharmonic odd-even jitter unless ◌̰ is explicit!)
    let creak = 0.0;
    if (semitones < -4.5) {
        const x = clamp((-4.5 - semitones) / 2.2, 0.0, 1.0);
        creak = 0.05 * x * x * (3.0 - 2.0 * x);
    }
    return {
        t,
        f0Hz,
        semitones,
        rdDelta,
        tiltDb,
        creak,
    };
}
export function buildIpaProsodyPlan(schedule, options) {
    const f0Ref = options.f0Ref;
    const toneRangeSt = options.toneRangeSt ?? 11.0;
    const enableDeclination = options.declination !== false;
    const sandhiMode = options.sandhiMode ?? 'none';
    const phrases = groupIntoPhrases(schedule);
    const spans = [];
    let globalSylIndex = 0;
    for (let phraseIdx = 0; phraseIdx < phrases.length; phraseIdx++) {
        const phrase = phrases[phraseIdx];
        const isContinuationPhrase = phrase.trailingBoundary === 'minor' && phraseIdx < phrases.length - 1;
        const surfaceTargetsList = resolvePhraseSurfaceTargets(phrase.entries, sandhiMode);
        const anyDownstepInPhrase = phrase.entries.some((e) => Boolean(e.syl.tone.downstepAfter));
        const anyStressInPhrase = phrase.entries.some((e) => e.syl.stress > 0);
        // Reset register & articulatory pitch state at every phrase / pause boundary
        let registerOffsetSt = 0.0;
        let qtaState = null;
        let prevLastChaoLevel = 3.0;
        let passedNuclearStress = false;
        for (let idx = 0; idx < phrase.entries.length; idx++) {
            const { item, syl } = phrase.entries[idx];
            const pts = surfaceTargetsList[idx];
            const isPhraseInitial = idx === 0;
            const isPhraseFinal = idx === phrase.entries.length - 1;
            const dur = Math.max(0.01, item.tEnd - item.tStart);
            // Register upstep before syllable (`ꜛ` / `↑`): +2.0 st
            if (syl.tone.upstepBefore) {
                registerOffsetSt += 2.0;
            }
            const declStart = computeDeclinationSt(item.tStart, phrase, enableDeclination);
            const declMid = computeDeclinationSt(0.5 * (item.tStart + item.tEnd), phrase, enableDeclination);
            const declEnd = computeDeclinationSt(item.tEnd, phrase, enableDeclination);
            const questionLiftEnd = phrase.endsWithQuestion && isPhraseFinal ? 3.4 : 0.0;
            const questionLiftMid = phrase.endsWithQuestion && isPhraseFinal ? 1.2 : 0.0;
            let stages = [];
            let amplitudeMul = 1.0;
            let isPrimaryStressAccent = false;
            let isContinuationRise = false;
            if (phrase.hasLexicalTone) {
                // Stress prominence scaling in tonal utterances
                const stressBoost = syl.stress === 1 ? 1.15 : syl.stress === 2 ? 0.55 : 0.0;
                const stressRangeMul = syl.stress === 1 ? 1.1 : 1.0;
                if (syl.tone.kind === 'neutral' || pts.length === 0) {
                    // Neutral tone: weak stiffness λ ≈ 22 s⁻¹ relaxing toward contextual mid-low target
                    amplitudeMul = 0.78;
                    const neutralChao = prevLastChaoLevel <= 2.1 ? 3.35 : 2.15;
                    const baseSt = chaoLevelToSemitones(neutralChao, toneRangeSt) + registerOffsetSt;
                    stages = [
                        {
                            dur,
                            t0Target: baseSt + declStart,
                            t1Target: baseSt + declEnd + questionLiftEnd,
                            lambda: LAMBDA_NEUTRAL,
                            eta: 0.0,
                        },
                    ];
                    prevLastChaoLevel = neutralChao;
                }
                else if (pts.length === 3) {
                    // 3-point contour tone (e.g. [2, 1, 4] or [3, 5, 3]) split smoothly at 0.54 * D_i
                    amplitudeMul = syl.stress === 1 ? 1.1 : syl.stress === 2 ? 1.04 : 1.0;
                    const d1 = CONCAVE_PIVOT_RATIO * dur;
                    const d2 = dur - d1;
                    const st0 = chaoLevelToSemitones(pts[0], toneRangeSt) * stressRangeMul +
                        registerOffsetSt +
                        stressBoost +
                        declStart;
                    const st1 = chaoLevelToSemitones(pts[1], toneRangeSt) +
                        registerOffsetSt +
                        declMid +
                        questionLiftMid * 0.25;
                    const st2 = chaoLevelToSemitones(pts[2], toneRangeSt) * stressRangeMul +
                        registerOffsetSt +
                        stressBoost +
                        declEnd +
                        questionLiftEnd;
                    const lam1 = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_CONCAVE_FALL;
                    const lam2 = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_CONCAVE_RISE;
                    stages = [
                        { dur: d1, t0Target: st0, t1Target: st1, lambda: lam1, eta: SLOPE_ANTICIPATION_ETA },
                        { dur: d2, t0Target: st1, t1Target: st2, lambda: lam2, eta: SLOPE_ANTICIPATION_ETA },
                    ];
                    prevLastChaoLevel = pts[2];
                }
                else {
                    // 1-point checked or 2-point level/contour tone
                    amplitudeMul = syl.stress === 1 ? 1.1 : syl.stress === 2 ? 1.04 : 1.0;
                    const p0 = pts[0];
                    const p1 = pts[pts.length - 1];
                    const st0 = chaoLevelToSemitones(p0, toneRangeSt) * stressRangeMul +
                        registerOffsetSt +
                        stressBoost +
                        declStart;
                    const st1 = chaoLevelToSemitones(p1, toneRangeSt) * stressRangeMul +
                        registerOffsetSt +
                        stressBoost +
                        declEnd +
                        questionLiftEnd;
                    const isSlope = Math.abs(p1 - p0) > 1e-6 || questionLiftEnd > 0.0;
                    const lam = syl.tone.isChecked
                        ? LAMBDA_CHECKED
                        : isSlope
                            ? LAMBDA_CONTOUR
                            : LAMBDA_LEVEL;
                    stages = [
                        {
                            dur,
                            t0Target: st0,
                            t1Target: st1,
                            lambda: lam,
                            eta: isSlope ? SLOPE_ANTICIPATION_ETA : 0.0,
                        },
                    ];
                    prevLastChaoLevel = p1;
                }
            }
            else if (anyDownstepInPhrase) {
                // Non-tonal pitch-accent phrase (Japanese `ꜜ` nuclear drop)
                let basePitchSt = 0.0;
                if (syl.tone.downstepAfter) {
                    basePitchSt = 3.1;
                }
                else if (isPhraseInitial && registerOffsetSt >= -0.1) {
                    basePitchSt = 0.6;
                }
                else if (registerOffsetSt >= -0.1) {
                    basePitchSt = 2.6;
                }
                else {
                    // After `ꜜ` downstep (-5.5 st applied to registerOffsetSt): settles into low L tail (~ -2.4 st)
                    basePitchSt = 3.1;
                }
                amplitudeMul = syl.stress === 1 ? 1.12 : syl.stress === 2 ? 1.04 : 1.0;
                const st0 = basePitchSt + registerOffsetSt + declStart;
                const st1 = basePitchSt + registerOffsetSt + declEnd + questionLiftEnd;
                const lam = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_ACCENT;
                stages = [
                    {
                        dur,
                        t0Target: st0,
                        t1Target: st1,
                        lambda: lam,
                        eta: questionLiftEnd > 0 ? SLOPE_ANTICIPATION_ETA : 0.0,
                    },
                ];
            }
            else if (anyStressInPhrase) {
                // Stress-accented European/Romance phrase (e.g. Spanish /ˈpe.ɾo/, /ˈpe.ro/):
                // Reset word-level nuclear fall if a subsequent word in the same phrase carries primary stress
                if (syl.wordInitial &&
                    idx > 0 &&
                    phrase.entries.slice(idx).some((e) => e.syl.stress === 1)) {
                    passedNuclearStress = false;
                }
                const declScale = 0.25;
                if (syl.stress === 1) {
                    // Pierrehumbert H* focal peak (+2.6 st, amplitudeMul 1.12, bright tiltDb -1.8 dB)
                    isPrimaryStressAccent = true;
                    amplitudeMul = 1.12;
                    passedNuclearStress = true;
                    if (isPhraseFinal && !phrase.endsWithQuestion) {
                        // Oxytone stressed phrase-final syllable (e.g. /ka.ˈfe/): H* peak +2.6 st then gentle cadence
                        const d1 = 0.56 * dur;
                        const d2 = dur - d1;
                        const lam = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_STRESS_PEAK;
                        stages = [
                            {
                                dur: d1,
                                t0Target: (isPhraseInitial ? 2.45 : 2.15) + registerOffsetSt + declStart * declScale,
                                t1Target: 2.72 + registerOffsetSt + declMid * declScale,
                                lambda: lam,
                                eta: SLOPE_ANTICIPATION_ETA,
                            },
                            {
                                dur: d2,
                                t0Target: 2.60 + registerOffsetSt + declMid * declScale,
                                t1Target: 0.15 + registerOffsetSt + declEnd * declScale,
                                lambda: lam,
                                eta: SLOPE_ANTICIPATION_ETA,
                            },
                        ];
                    }
                    else {
                        const st0 = (isPhraseInitial ? 2.52 : 2.25) + registerOffsetSt + declStart * declScale;
                        const st1 = 2.66 + registerOffsetSt + declEnd * declScale + questionLiftEnd;
                        const lam = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_STRESS_PEAK;
                        stages = [
                            {
                                dur,
                                t0Target: st0,
                                t1Target: st1,
                                lambda: lam,
                                eta: SLOPE_ANTICIPATION_ETA,
                            },
                        ];
                    }
                }
                else if (syl.stress === 2) {
                    amplitudeMul = 1.05;
                    const basePitchSt = passedNuclearStress ? 0.65 : 1.35;
                    const st0 = basePitchSt + registerOffsetSt + declStart * declScale;
                    const st1 = basePitchSt + registerOffsetSt + declEnd * declScale + questionLiftEnd;
                    const lam = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_ACCENT;
                    stages = [
                        {
                            dur,
                            t0Target: st0,
                            t1Target: st1,
                            lambda: lam,
                            eta: questionLiftEnd > 0 ? SLOPE_ANTICIPATION_ETA : 0.0,
                        },
                    ];
                }
                else if (passedNuclearStress) {
                    // Post-nuclear unstressed tail (e.g. -ɾo / -ro): crisp L-L% fall to -1.6 st
                    amplitudeMul = 0.90;
                    const st0 = -1.60 + registerOffsetSt + declStart * declScale;
                    const st1 = -1.60 + registerOffsetSt + declEnd * declScale + questionLiftEnd;
                    const lam = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_STRESS_FALL;
                    stages = [
                        {
                            dur,
                            t0Target: st0,
                            t1Target: st1,
                            lambda: lam,
                            eta: SLOPE_ANTICIPATION_ETA,
                        },
                    ];
                }
                else {
                    // Pre-nuclear unstressed anacrusis
                    amplitudeMul = 0.95;
                    const st0 = 0.15 + registerOffsetSt + declStart * declScale;
                    const st1 = 0.25 + registerOffsetSt + declEnd * declScale + questionLiftEnd;
                    const lam = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_ACCENT;
                    stages = [
                        {
                            dur,
                            t0Target: st0,
                            t1Target: st1,
                            lambda: lam,
                            eta: 0.0,
                        },
                    ];
                }
            }
            else {
                // Unmarked non-tonal rhythmic group (French / Romance Oxytonic Accent, e.g. /lɥi | bɔ̃.ʒuʁ | mɛʁ.si/):
                // - Non-final syllables (e.g. bɔ̃-, mɛʁ-) hold steady around +0.3 st
                // - Non-utterance-final phrase-final syllables carry Continuation Rise (+1.8 ~ +2.2 st)
                // - Utterance-final phrase-final syllables arch gently to +1.4 st then settle to -1.2 st
                const declScale = 0.20;
                if (isPhraseFinal) {
                    if (phrase.endsWithQuestion) {
                        isContinuationRise = true;
                        amplitudeMul = 1.08;
                        stages = [
                            {
                                dur,
                                t0Target: 0.40 + registerOffsetSt + declStart * declScale,
                                t1Target: 0.40 + registerOffsetSt + declEnd * declScale + questionLiftEnd,
                                lambda: syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_CONTOUR,
                                eta: SLOPE_ANTICIPATION_ETA,
                            },
                        ];
                    }
                    else if (isContinuationPhrase) {
                        isContinuationRise = true;
                        amplitudeMul = 1.08;
                        stages = [
                            {
                                dur,
                                t0Target: (isPhraseInitial ? 0.45 : 0.55) + registerOffsetSt + declStart * declScale,
                                t1Target: 2.15 + registerOffsetSt + declEnd * declScale,
                                lambda: syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_CONTOUR,
                                eta: SLOPE_ANTICIPATION_ETA,
                            },
                        ];
                    }
                    else {
                        amplitudeMul = 1.06;
                        const d1 = OXYTONIC_ARCH_PIVOT_RATIO * dur;
                        const d2 = dur - d1;
                        const lam = syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_OXYTONIC_ARCH;
                        stages = [
                            {
                                dur: d1,
                                t0Target: (isPhraseInitial ? 0.45 : 0.50) + registerOffsetSt + declStart * declScale,
                                t1Target: 1.56 + registerOffsetSt + declMid * declScale,
                                lambda: lam,
                                eta: 0.16,
                            },
                            {
                                dur: d2,
                                t0Target: 1.42 + registerOffsetSt + declMid * declScale,
                                t1Target: -1.32 + registerOffsetSt + declEnd * declScale,
                                lambda: lam,
                                eta: 0.16,
                            },
                        ];
                    }
                }
                else if (syl.wordFinal) {
                    // Word-final oxytonic prominence on an internal word before space within the same phrase
                    amplitudeMul = 1.05;
                    stages = [
                        {
                            dur,
                            t0Target: 0.35 + registerOffsetSt + declStart * declScale,
                            t1Target: 1.35 + registerOffsetSt + declEnd * declScale,
                            lambda: syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_LEVEL,
                            eta: SLOPE_ANTICIPATION_ETA,
                        },
                    ];
                }
                else {
                    // Pre-tonic initial/medial syllable (e.g. bɔ̃- in bɔ̃.ʒuʁ): steady around +0.3 st
                    amplitudeMul = 0.98;
                    stages = [
                        {
                            dur,
                            t0Target: 0.30 + registerOffsetSt + declStart * declScale,
                            t1Target: 0.34 + registerOffsetSt + declEnd * declScale,
                            lambda: syl.tone.isChecked ? LAMBDA_CHECKED : LAMBDA_ACCENT,
                            eta: 0.0,
                        },
                    ];
                }
            }
            const phraseSylCount = phrase.entries.length;
            if (phraseSylCount >= 3) {
                const uSylCenter = idx / Math.max(1, phraseSylCount - 1);
                const sylArch = evalIpaBreathGroupArch(uSylCenter, phrase.endsWithQuestion, isContinuationPhrase);
                // Post-downstep tail softening in non-tonal pitch-accent runs (e.g. /saꜜkɯɾa/)
                const postAccentDropMul = !phrase.hasLexicalTone && anyDownstepInPhrase && registerOffsetSt < -0.5 ? 0.92 : 1.0;
                // Relax utterance-final unmarked Romance baseline so 3+ syl declarative phrases exhale smoothly into 0.88..0.92
                const finalExhaleUnmarkedMul = !phrase.hasLexicalTone &&
                    !anyDownstepInPhrase &&
                    !anyStressInPhrase &&
                    isPhraseFinal &&
                    !phrase.endsWithQuestion &&
                    !isContinuationPhrase
                    ? 0.945
                    : 1.0;
                amplitudeMul = clamp(amplitudeMul * sylArch * postAccentDropMul * finalExhaleUnmarkedMul, 0.68, 1.22);
            }
            // Initialize phrase-initial qTA state smoothly at initial target with zero velocity
            if (qtaState === null) {
                qtaState = { y: stages[0].t0Target, v: 0.0 };
            }
            // Dense 5 ms sampling across the syllable
            const numSteps = Math.max(2, Math.round(dur / SAMPLE_STEP_SEC));
            const samples = [];
            const isNeutral = syl.tone.kind === 'neutral';
            let f0Sum = 0.0;
            // Pre-evaluate intermediate stage boundary states so multi-stage evaluation is O(1) per sample
            const stageStarts = [0.0];
            const stageInitStates = [{ y: qtaState.y, v: qtaState.v }];
            for (let sIdx = 0; sIdx < stages.length; sIdx++) {
                const endState = evaluateQtaStage(stages[sIdx], stageInitStates[sIdx], stages[sIdx].dur);
                if (sIdx + 1 < stages.length) {
                    stageStarts.push(stageStarts[sIdx] + stages[sIdx].dur);
                    stageInitStates.push(endState);
                }
                else {
                    // Inherit exact final (y, v) into the next syllable in the same phrase -> guaranteed C¹ continuity!
                    qtaState = endState;
                }
            }
            for (let step = 0; step <= numSteps; step++) {
                const uSyl = step / numSteps;
                const tau = uSyl * dur;
                const t = step === numSteps ? item.tEnd : item.tStart + tau;
                let activeIdx = 0;
                while (activeIdx + 1 < stages.length && tau > stageStarts[activeIdx + 1] + 1e-12) {
                    activeIdx += 1;
                }
                const localTau = Math.max(0.0, tau - stageStarts[activeIdx]);
                const stState = evaluateQtaStage(stages[activeIdx], stageInitStates[activeIdx], localTau);
                const phraseTailFactor = isPhraseFinal && !phrase.endsWithQuestion && !isContinuationRise
                    ? clamp((uSyl - 0.35) / 0.65, 0.0, 1.0) * (isContinuationPhrase ? 0.35 : 1.0)
                    : 0.0;
                let effortTiltBiasDb = 0.0;
                let effortRdBias = 0.0;
                if (phraseSylCount >= 3) {
                    const uPhrInst = clamp((idx + uSyl) / phraseSylCount, 0.0, 1.0);
                    const instArch = evalIpaBreathGroupArch(uPhrInst, phrase.endsWithQuestion, isContinuationPhrase);
                    const effortDb = 20.0 * Math.log10(Math.max(0.70, instArch));
                    const exhaleTail = !phrase.endsWithQuestion && !isContinuationPhrase && uPhrInst > 0.70
                        ? 0.5 - 0.5 * Math.cos(Math.PI * ((uPhrInst - 0.70) / 0.30))
                        : 0.0;
                    effortTiltBiasDb = clamp(-0.52 * effortDb + 0.85 * exhaleTail, -0.55, 1.35);
                    effortRdBias = clamp(-0.020 * effortDb + 0.045 * exhaleTail, -0.025, 0.055);
                }
                const samp = computeCovariationSample(t, stState.y, f0Ref, isNeutral, phraseTailFactor, isPrimaryStressAccent, effortTiltBiasDb, effortRdBias);
                samples.push(samp);
                f0Sum += samp.f0Hz;
            }
            spans.push({
                syllableIndex: globalSylIndex++,
                tokenIndex: item.tokenIndex,
                tStart: item.tStart,
                tEnd: item.tEnd,
                onsetF0Hz: samples[0].f0Hz,
                meanF0Hz: f0Sum / samples.length,
                endF0Hz: samples[samples.length - 1].f0Hz,
                amplitudeMul,
                samples,
            });
            // Apply post-syllable downstep (`ꜜ` / `↓`):
            // -2.2 st cumulative register drop in tonal languages; -5.5 st accentual drop in pitch-accent languages
            if (syl.tone.downstepAfter) {
                registerOffsetSt -= phrase.hasLexicalTone ? 2.2 : 5.5;
            }
        }
    }
    // Build flat sorted lookup table for O(log N) binary-search interpolation in sampleAt(t)
    const flatSamples = [];
    for (const sp of spans) {
        for (let k = 0; k < sp.samples.length; k++) {
            const s = sp.samples[k];
            if (flatSamples.length > 0 && s.t - flatSamples[flatSamples.length - 1].t <= 1e-9) {
                // Keep exact continuity point without zero-width duplicate interval
                flatSamples[flatSamples.length - 1] = s;
            }
            else {
                flatSamples.push(s);
            }
        }
    }
    return {
        spans,
        sampleAt(t) {
            if (flatSamples.length === 0) {
                return { t, f0Hz: f0Ref, semitones: 0, rdDelta: 0, tiltDb: 0, creak: 0 };
            }
            const first = flatSamples[0];
            if (t <= first.t) {
                return { ...first, t };
            }
            const last = flatSamples[flatSamples.length - 1];
            if (t >= last.t) {
                return { ...last, t };
            }
            let lo = 0;
            let hi = flatSamples.length - 1;
            while (lo + 1 < hi) {
                const mid = (lo + hi) >>> 1;
                if (flatSamples[mid].t <= t) {
                    lo = mid;
                }
                else {
                    hi = mid;
                }
            }
            const a = flatSamples[lo];
            const b = flatSamples[hi];
            const dt = b.t - a.t;
            if (dt <= 1e-9) {
                return { ...b, t };
            }
            const alpha = clamp((t - a.t) / dt, 0.0, 1.0);
            const semitones = a.semitones + alpha * (b.semitones - a.semitones);
            const f0Hz = f0Ref * Math.pow(2.0, semitones / 12.0);
            const rdDelta = a.rdDelta + alpha * (b.rdDelta - a.rdDelta);
            const tiltDb = a.tiltDb + alpha * (b.tiltDb - a.tiltDb);
            const creak = a.creak + alpha * (b.creak - a.creak);
            return { t, f0Hz, semitones, rdDelta, tiltDb, creak };
        },
    };
}
