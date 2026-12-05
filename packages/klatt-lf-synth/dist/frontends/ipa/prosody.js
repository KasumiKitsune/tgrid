const SAMPLE_STEP_SEC = 0.005; // 5 ms dense prosody grid
const SLOPE_ANTICIPATION_ETA = 0.14; // η = 0.14 anticipatory lag compensation
const CONCAVE_PIVOT_RATIO = 0.54; // 0.54 * D_i split for 3-point contour tones
const LAMBDA_LEVEL = 34.0;
const LAMBDA_CONTOUR = 38.0;
const LAMBDA_CONCAVE_FALL = 45.0;
const LAMBDA_CONCAVE_RISE = 46.0;
const LAMBDA_CHECKED = 60.0;
const LAMBDA_NEUTRAL = 22.0;
const LAMBDA_ACCENT = 30.0;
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
    const flush = (endsWithQuestion) => {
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
            endsWithQuestion,
        });
        buf = [];
    };
    for (const item of schedule) {
        if (item.token.kind === 'pause') {
            flush(item.token.boundary === 'question');
        }
        else {
            buf.push({ item, syl: item.token });
        }
    }
    flush(false);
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
function computeCovariationSample(t, semitones, f0Ref, isNeutral, phraseTailFactor) {
    const f0Hz = f0Ref * Math.pow(2.0, semitones / 12.0);
    // Fant LF Rd covariation: tenser/lower Rd on high tones, laxer/higher Rd on low/neutral/final
    const rdFromPitch = semitones >= 0.0 ? -0.048 * semitones : -0.055 * semitones;
    const rdDelta = clamp(rdFromPitch + (isNeutral ? 0.18 : 0.0) + phraseTailFactor * 0.12, -0.35, 0.55);
    // Dynamic Klatt spectral tilt bias: brightens up to -2.4 dB on high tones, softens up to +5.2 dB on low/neutral/final
    const tiltFromPitch = semitones > 0.0
        ? -2.4 * clamp(semitones / 4.8, 0.0, 1.0)
        : 3.6 * clamp(-semitones / 6.0, 0.0, 1.0);
    const tiltDb = clamp(tiltFromPitch + (isNeutral ? 1.4 : 0.0) + phraseTailFactor * 1.6, -2.4, 5.2);
    // Physiological deep-bottom vocal fry / subharmonic creak when s(t) < -4.2 st -> 0.12..0.26
    let creak = 0.0;
    if (semitones < -4.2) {
        const x = clamp((-4.2 - semitones) / 2.4, 0.0, 1.0);
        creak = 0.26 * x * x * (3.0 - 2.0 * x);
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
    for (const phrase of phrases) {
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
            else {
                // Non-tonal pitch-accent (Japanese `ꜜ`) or stress-timed (English `ˈ` / `ˌ`) phrase
                let basePitchSt = 0.0;
                if (anyDownstepInPhrase) {
                    // Pitch-accent phrase: initial unaccented mora starts slightly lower, plateau rises to H before `ꜜ`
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
                }
                else if (anyStressInPhrase) {
                    if (syl.stress === 1) {
                        basePitchSt = 3.0;
                        passedNuclearStress = true;
                    }
                    else if (syl.stress === 2) {
                        basePitchSt = 1.5;
                    }
                    else {
                        basePitchSt = passedNuclearStress ? -1.4 : -0.3;
                    }
                }
                amplitudeMul = syl.stress === 1 ? 1.1 : syl.stress === 2 ? 1.04 : anyStressInPhrase ? 0.96 : 1.0;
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
                const phraseTailFactor = isPhraseFinal && !phrase.endsWithQuestion ? clamp((uSyl - 0.35) / 0.65, 0.0, 1.0) : 0.0;
                const samp = computeCovariationSample(t, stState.y, f0Ref, isNeutral, phraseTailFactor);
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
