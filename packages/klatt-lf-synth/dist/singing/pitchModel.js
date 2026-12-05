/**
 * klatt-lf-synth/singing — Saitou 2nd-Order Singing F0, Smooth Dynamics & AM-FM Vibrato Engine
 *
 * Implements:
 *  1. Unified 2nd-order spring-damper pitch trajectory in log-F0 (cents) combining
 *     Fujisaki S-curve legato transitions with Saitou, Unoki & Akagi (2005)
 *     Preparation (reverse pre-jump dip, gated by both preceding and target note durations)
 *     and Overshoot (adaptive damping ratio on sustained notes + inverse-duration stiffness
 *     and near-critical damping protection across `< 260 ms` eighth/sixteenth subdivisions).
 *  2. Post-rest / post-breath pre-utterance F0 anchoring: shifts silent pitch-state reset
 *     into the preceding rest/breath gap (`<= 160 ms` before `beatTime`, or `t = 0` for the
 *     initial note) so voiced pre-utterance consonants never slide from stale pre-rest F0.
 *  3. Same-pitch re-articulation micro-contours (Houde & Hillenbrand soft glottal dip
 *     on repeated vowels, physiological high-register / upward-leap ceiling on voiceless onset
 *     perturbation, -14 cent voiced sonorant scoop) eliminating "stuck single note" artifacts
 *     and high-soprano (`D5–E5`) systematic sharp bias.
 *  4. Classical/Folk Mandarin `toneMode: 'ornamental'` ("依字行腔" & "倒字" compensation):
 *     - Melisma-span total duration awareness (`syllableSpanDur >= 0.20s`, head `noteDur >= 0.14s`,
 *       never re-triggered on tied `-` melisma notes).
 *     - Melody-tone mismatch ("倒字") adaptive grace contours across T1..T5 coupled with
 *       glottal open-quotient `rdDelta` and phrase-final breathy sigh release ("句尾叹息落尾"),
 *       while locking the `[35%..78%]` vowel core pillar strictly within `±8 cents` of target MIDI.
 *  5. Continuous subglottal dynamics & breath-expression envelope (`dynamicsArr`) +
 *     delayed progressive AM-FM vibrato (`vibArr`).
 */
import { createPrng } from '../dsp/glottalLf.js';
import { centsToHz, midiToCents } from './pitchParser.js';
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const cosWindow = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0.0, 1.0));
function resolveVibratoConfig(style, gender, globalCfg, noteCfg) {
    const isMale = gender === 'male';
    const styleDefaults = style === 'classical'
        ? {
            enabled: true,
            rateHz: isMale ? 5.65 : 5.9,
            depthCents: isMale ? 42.0 : 44.0,
            delaySec: isMale ? 0.21 : 0.19,
            fadeInSec: 0.16,
            fadeOutSec: 0.09,
        }
        : style === 'ballad'
            ? {
                enabled: true,
                rateHz: isMale ? 5.28 : 5.45,
                depthCents: isMale ? 32.0 : 34.0,
                delaySec: isMale ? 0.25 : 0.24,
                fadeInSec: 0.19,
                fadeOutSec: 0.10,
            }
            : {
                enabled: true,
                rateHz: isMale ? 5.42 : 5.6,
                depthCents: isMale ? 28.0 : 30.0,
                delaySec: isMale ? 0.24 : 0.23,
                fadeInSec: 0.17,
                fadeOutSec: 0.09,
            };
    let merged = { ...styleDefaults };
    if (typeof globalCfg === 'boolean') {
        merged.enabled = globalCfg;
    }
    else if (globalCfg && typeof globalCfg === 'object') {
        merged = {
            ...merged,
            ...globalCfg,
            enabled: globalCfg.enabled ?? true,
        };
    }
    if (typeof noteCfg === 'boolean') {
        merged.enabled = noteCfg;
    }
    else if (noteCfg && typeof noteCfg === 'object') {
        merged = {
            ...merged,
            ...noteCfg,
            enabled: noteCfg.enabled ?? true,
        };
    }
    return {
        enabled: Boolean(merged.enabled),
        rateHz: clamp(merged.rateHz, 4.2, 7.4),
        depthCents: clamp(merged.depthCents, 0.0, 85.0),
        delaySec: clamp(merged.delaySec, 0.05, 1.2),
        fadeInSec: clamp(merged.fadeInSec, 0.04, 0.6),
        fadeOutSec: clamp(merged.fadeOutSec, 0.03, 0.4),
    };
}
function buildSyllableSpanMetadata(notes) {
    const out = new Array(notes.length).fill(null);
    let i = 0;
    while (i < notes.length) {
        const nt = notes[i];
        if (nt.midi === null) {
            i++;
            continue;
        }
        let j = i + 1;
        while (j < notes.length && notes[j].midi !== null && notes[j].isMelisma) {
            j++;
        }
        const endIdx = j - 1;
        const spanEnd = notes[endIdx].endTime;
        const spanDur = Math.max(0.04, spanEnd - nt.beatTime);
        const afterNote = j < notes.length ? notes[j] : null;
        const spanEndsAtRest = !afterNote || afterNote.midi === null;
        const nextSyllableMidi = afterNote && afterNote.midi !== null ? afterNote.midi : null;
        for (let m = i; m <= endIdx; m++) {
            out[m] = {
                isHead: m === i && !notes[m].isMelisma,
                isTail: m === endIdx,
                headLexicalTone: nt.isMelisma ? undefined : nt.lexicalTone,
                headOrnament: nt.ornament,
                headSigh: nt.sigh,
                syllableSpanDur: spanDur,
                syllableSpanEnd: spanEnd,
                spanEndsAtRest,
                nextSyllableMidi,
            };
        }
        i = j;
    }
    return out;
}
export function buildSmoothDynamicsContour(notes, totalDuration, dt = 0.002) {
    const n = Math.max(8, Math.ceil(totalDuration / dt) + 2);
    const targetArr = new Float64Array(n);
    const pitchedIndices = [];
    for (let i = 0; i < notes.length; i++) {
        if (notes[i].midi !== null)
            pitchedIndices.push(i);
    }
    const firstDyn = pitchedIndices.length > 0 ? clamp(notes[pitchedIndices[0]].dynamics ?? 0.72, 0.08, 1.0) : 0.72;
    targetArr.fill(firstDyn);
    let heldDyn = firstDyn;
    let noteCursor = 0;
    for (let k = 0; k < n; k++) {
        const t = k * dt;
        while (noteCursor + 1 < notes.length && t >= notes[noteCursor + 1].beatTime) {
            noteCursor++;
        }
        const cur = notes[noteCursor];
        if (cur && cur.midi !== null) {
            heldDyn = clamp(cur.dynamics ?? 0.72, 0.08, 1.0);
        }
        else if (cur && cur.midi === null && noteCursor + 1 < notes.length) {
            const nxt = notes[noteCursor + 1];
            if (nxt.midi !== null && t > 0.5 * (cur.beatTime + cur.endTime)) {
                heldDyn = clamp(nxt.dynamics ?? 0.72, 0.08, 1.0);
            }
        }
        targetArr[k] = heldDyn;
    }
    for (let i = 1; i < notes.length; i++) {
        const prev = notes[i - 1];
        const cur = notes[i];
        if (prev.midi === null || cur.midi === null)
            continue;
        if (!cur.legato && !cur.isMelisma)
            continue;
        const d0 = clamp(prev.dynamics ?? 0.72, 0.08, 1.0);
        const d1 = clamp(cur.dynamics ?? 0.72, 0.08, 1.0);
        if (Math.abs(d1 - d0) < 1e-4)
            continue;
        const prevDur = Math.max(0.04, prev.endTime - prev.beatTime);
        const curDur = Math.max(0.04, cur.endTime - cur.beatTime);
        const preSpan = cur.isMelisma
            ? Math.min(0.32, prevDur * 0.55)
            : Math.min(0.14, prevDur * 0.42);
        const postSpan = cur.isMelisma
            ? Math.min(0.32, curDur * 0.55)
            : Math.min(0.14, curDur * 0.42);
        const t0 = Math.max(0.0, cur.beatTime - preSpan);
        const t1 = Math.min(totalDuration, cur.beatTime + postSpan);
        const k0 = Math.max(0, Math.floor(t0 / dt));
        const k1 = Math.min(n - 1, Math.ceil(t1 / dt));
        const span = Math.max(1e-4, t1 - t0);
        for (let k = k0; k <= k1; k++) {
            const u = clamp((k * dt - t0) / span, 0.0, 1.0);
            targetArr[k] = d0 + (d1 - d0) * cosWindow(u);
        }
    }
    const breathSpans = [];
    for (let i = 0; i < notes.length; i++) {
        const nt = notes[i];
        if (nt.midi === null)
            continue;
        let endBeat = nt.endTime;
        let j = i + 1;
        while (j < notes.length && notes[j].midi !== null && notes[j].isMelisma) {
            endBeat = notes[j].endTime;
            j++;
        }
        const endsAtRest = j >= notes.length || notes[j].midi === null;
        breathSpans.push({
            startTime: nt.beatTime,
            endTime: endBeat,
            endsAtRest,
        });
        i = j - 1;
    }
    for (const sp of breathSpans) {
        const dur = sp.endTime - sp.startTime;
        if (dur < 0.48)
            continue;
        const archAmp = Math.min(0.038, 0.022 * Math.min(2.0, dur));
        const k0 = Math.max(0, Math.floor(sp.startTime / dt));
        const k1 = Math.min(n - 1, Math.ceil(sp.endTime / dt));
        for (let k = k0; k <= k1; k++) {
            const u = clamp((k * dt - sp.startTime) / dur, 0.0, 1.0);
            const arch = archAmp * Math.sin(Math.PI * Math.pow(u, 0.82));
            const phraseTailSoften = sp.endsAtRest && u > 0.72 ? -0.024 * cosWindow((u - 0.72) / 0.28) : 0.0;
            targetArr[k] = clamp(targetArr[k] + arch + phraseTailSoften, 0.08, 1.0);
        }
    }
    const out = new Float64Array(n);
    const alpha = 1.0 - Math.exp(-dt / 0.028);
    let s = targetArr[0];
    for (let k = 0; k < n; k++) {
        s += alpha * (targetArr[k] - s);
        out[k] = s;
    }
    s = out[n - 1];
    for (let k = n - 1; k >= 0; k--) {
        s += alpha * (out[k] - s);
        out[k] = clamp(s, 0.08, 1.0);
    }
    return out;
}
export function buildSingingPitchContour(notes, totalDuration, style, globalVibrato, toneMode, seed = 20261204, gender) {
    const dt = 0.002; // 500 Hz control grid
    const n = Math.max(8, Math.ceil(totalDuration / dt) + 2);
    const f0HzArr = new Float64Array(n);
    const vibArr = new Float64Array(n);
    const rdDeltaArr = new Float64Array(n);
    const dynamicsArr = buildSmoothDynamicsContour(notes, totalDuration, dt);
    const firstPitched = notes.find((nt) => nt.midi !== null);
    const defaultCents = firstPitched && firstPitched.midi !== null ? midiToCents(firstPitched.midi) : 0.0;
    const spanMetaList = buildSyllableSpanMetadata(notes);
    const cmds = [];
    let prevMidi = null;
    let prevPitchedEndTime = null;
    let prevWasRest = true;
    let prevNoteDur = 0.5;
    let prevWasOrnamental = false;
    for (let i = 0; i < notes.length; i++) {
        const nt = notes[i];
        const rawRestSpan = nt.endTime - nt.beatTime;
        const noteDur = Math.max(0.04, rawRestSpan);
        if (nt.midi === null) {
            if (rawRestSpan >= 0.035) {
                prevWasRest = true;
            }
            prevNoteDur = noteDur;
            prevWasOrnamental = false;
            continue;
        }
        const span = spanMetaList[i];
        const targetCents = midiToCents(nt.midi);
        const prevCents = prevMidi !== null && !prevWasRest ? midiToCents(prevMidi) : targetCents;
        const deltaCents = prevWasRest ? 0.0 : targetCents - prevCents;
        const absJump = Math.abs(deltaCents);
        const samePitchRepeat = !prevWasRest && absJump < 8.0 && !nt.isMelisma;
        const wantOrnament = nt.ornament !== undefined
            ? nt.ornament
            : span.headOrnament !== undefined
                ? span.headOrnament
                : toneMode === 'ornamental';
        const explicitSigh = nt.sigh !== undefined ? nt.sigh : span.headSigh;
        const protectCorePillar = toneMode === 'ornamental' || wantOrnament || prevWasOrnamental;
        const rawLead = nt.portamento ? 0.066 : style === 'ballad' ? 0.046 : 0.038;
        const maxPrevRatio = protectCorePillar ? 0.16 : 0.34;
        let shortPrevLeadCap = Infinity;
        if (prevNoteDur < 0.22) {
            const uPrev = prevNoteDur <= 0.12 ? 0.0 : cosWindow((prevNoteDur - 0.12) / 0.10);
            const effMaxPrevRatio = 0.14 + (maxPrevRatio - 0.14) * uPrev;
            const effAbsLeadCap = 0.014 + (rawLead - 0.014) * uPrev;
            shortPrevLeadCap = Math.min(effAbsLeadCap, prevNoteDur * effMaxPrevRatio);
        }
        let leadSec = prevWasRest
            ? 0.0
            : Math.min(rawLead, prevNoteDur * maxPrevRatio, shortPrevLeadCap);
        let omega = nt.portamento
            ? 20.5
            : style === 'ballad'
                ? 27.5
                : 34.5;
        let zeta = nt.portamento || !nt.legato
            ? 0.88
            : style === 'ballad'
                ? 0.78
                : clamp(0.63 + 0.00028 * Math.max(0.0, absJump - 220.0), 0.63, 0.85);
        // High-register cricothyroid tension damping (`midi >= 70 .. 76`) on upward approaches
        const uHighMidi = cosWindow(clamp((nt.midi - 70.0) / 6.0, 0.0, 1.0));
        if (!prevWasRest && !nt.portamento && deltaCents > 0.0 && uHighMidi > 0.0) {
            zeta = clamp(zeta + 0.11 * uHighMidi, 0.63, 0.92);
        }
        let prepAmpCents = 0.0;
        let prepDurAllowed = protectCorePillar
            ? Math.min(0.048, prevNoteDur * 0.05)
            : Math.min(0.095, prevNoteDur * 0.38);
        const minPrevForPrep = protectCorePillar ? 0.36 : 0.24;
        const targetPrepScale = noteDur < 0.16 ? 0.0 : noteDur < 0.24 ? (noteDur - 0.16) / 0.08 : 1.0;
        if (!prevWasRest &&
            !nt.portamento &&
            absJump >= 140.0 &&
            prevNoteDur >= minPrevForPrep &&
            targetPrepScale > 0.0) {
            prepAmpCents =
                -Math.sign(deltaCents) *
                    Math.min(protectCorePillar ? 14.0 : 20.0, 0.075 * absJump) *
                    targetPrepScale;
        }
        else {
            prepDurAllowed = 0.0;
        }
        let ornKind = 'none';
        let ornCents = 0.0;
        let ornDur = 0.0;
        let onsetRdDelta = 0.0;
        let onsetRdDur = 0.0;
        let preAimCents = 0.0;
        let silenceInitOffsetCents = -18.0;
        let onsetMicroScale = 1.0;
        const lexTone = nt.lexicalTone;
        const canOrnamentOnset = wantOrnament &&
            span.isHead &&
            !nt.isMelisma &&
            typeof lexTone === 'number' &&
            span.syllableSpanDur >= 0.20 &&
            noteDur >= 0.14;
        if (canOrnamentOnset) {
            if (lexTone === 1) {
                ornKind = 't1';
                ornCents = 0.0;
                ornDur = Math.min(0.040, noteDur * 0.24);
                zeta = clamp(zeta + 0.06, 0.69, 0.95);
                if (!nt.portamento) {
                    omega = Math.max(omega, 38.0);
                }
                silenceInitOffsetCents = -2.5;
                onsetMicroScale = 0.35;
                onsetRdDelta = -0.02;
                onsetRdDur = ornDur;
            }
            else if (lexTone === 2) {
                ornKind = 't2';
                ornDur = Math.min(0.082, span.syllableSpanDur * 0.24, noteDur * 0.28);
                if (!prevWasRest && deltaCents <= -100.0) {
                    ornCents = -clamp(60.0 + 0.025 * Math.min(320.0, -deltaCents - 100.0), 60.0, 68.0);
                }
                else if (Math.abs(deltaCents) < 50.0) {
                    ornCents = prevWasRest ? -58.0 : -62.0;
                }
                else if (!prevWasRest && deltaCents >= 200.0) {
                    ornCents = -clamp(32.0 - 0.015 * Math.min(400.0, deltaCents - 200.0), 26.0, 32.0);
                }
                else {
                    ornCents = -44.0;
                }
                silenceInitOffsetCents = 0.0;
                onsetMicroScale = 0.15;
                if (!prevWasRest && !nt.portamento && deltaCents < -20.0) {
                    leadSec = Math.min(0.056, prevNoteDur * 0.19);
                    omega = clamp(50.0 + 0.018 * absJump, 50.0, 68.0);
                    zeta = 0.95;
                    prepAmpCents = 0.0;
                    prepDurAllowed = 0.0;
                    preAimCents = 0.45 * ornCents;
                }
                else if (!prevWasRest && !nt.portamento && absJump >= 180.0) {
                    omega = Math.max(omega, 38.0);
                    zeta = Math.max(zeta, 0.84);
                }
            }
            else if (lexTone === 3) {
                ornKind = 't3';
                ornDur = Math.min(0.095, span.syllableSpanDur * 0.28, noteDur * 0.28);
                if (!prevWasRest && deltaCents >= 100.0) {
                    ornCents = -50.0;
                }
                else if (Math.abs(deltaCents) < 100.0) {
                    ornCents = -43.0;
                }
                else {
                    ornCents = -38.0;
                }
                silenceInitOffsetCents = -5.0;
                onsetMicroScale = 0.20;
                onsetRdDelta = 0.06;
                onsetRdDur = ornDur;
                if (!prevWasRest && !nt.portamento && absJump >= 60.0) {
                    leadSec = Math.min(0.055, prevNoteDur * 0.19);
                    omega = clamp(51.0 + 0.018 * absJump, 51.0, 68.0);
                    zeta = 0.95;
                    prepAmpCents = 0.0;
                    prepDurAllowed = 0.0;
                    preAimCents = Math.sign(deltaCents) * Math.min(34.0, 0.085 * absJump);
                }
            }
            else if (lexTone === 4) {
                ornKind = 't4';
                ornDur = Math.min(0.076, span.syllableSpanDur * 0.23, noteDur * 0.28);
                if (!prevWasRest && deltaCents >= 100.0) {
                    ornCents = 72.0;
                }
                else if (Math.abs(deltaCents) < 50.0) {
                    ornCents = 68.0;
                }
                else if (!prevWasRest && deltaCents <= -200.0) {
                    ornCents = 50.0;
                }
                else {
                    ornCents = 58.0;
                }
                silenceInitOffsetCents = 0.0;
                onsetMicroScale = 0.15;
                onsetRdDelta = -0.06;
                onsetRdDur = Math.min(0.045, ornDur);
                if (!prevWasRest && !nt.portamento && deltaCents > 20.0) {
                    leadSec = Math.min(0.056, prevNoteDur * 0.19);
                    omega = clamp(52.0 + 0.018 * absJump, 52.0, 70.0);
                    zeta = 0.95;
                    prepAmpCents = 0.0;
                    prepDurAllowed = 0.0;
                    preAimCents = 0.58 * ornCents;
                }
                else if (!prevWasRest && !nt.portamento && deltaCents < -40.0) {
                    omega = clamp(44.0 + 0.014 * absJump, 44.0, 60.0);
                    zeta = Math.max(zeta, 0.88);
                }
            }
            else if (lexTone === 5 || lexTone === 0) {
                ornKind = 't5';
                ornCents = 0.0;
                ornDur = Math.min(0.045, noteDur * 0.25);
                silenceInitOffsetCents = -6.0;
                onsetMicroScale = 0.45;
                onsetRdDelta = 0.08;
                onsetRdDur = noteDur;
                if (!nt.portamento) {
                    zeta = Math.max(zeta, 0.84);
                }
            }
        }
        else if (wantOrnament && !nt.portamento && absJump >= 180.0) {
            omega = Math.max(omega, 38.0);
            zeta = Math.max(zeta, 0.84);
        }
        if (!prevWasRest && prevNoteDur < 0.22) {
            leadSec = Math.min(leadSec, shortPrevLeadCap);
        }
        const shortCeilingSec = canOrnamentOnset ? 0.22 : 0.26;
        if (!nt.portamento && noteDur < shortCeilingSec) {
            const dClamped = clamp(noteDur, 0.075, shortCeilingSec);
            const uShort = clamp((shortCeilingSec - dClamped) / (shortCeilingSec - 0.075), 0.0, 1.0);
            const invDurDelta16 = Math.max(0.0, 1.0 / dClamped - 1.0 / 0.22);
            const eighthBell = !canOrnamentOnset && dClamped > 0.12 && dClamped < shortCeilingSec
                ? Math.sin(Math.PI * ((shortCeilingSec - dClamped) / (shortCeilingSec - 0.12)))
                : 0.0;
            const leapScale = 0.65 + 0.35 * clamp((absJump - 180.0) / 300.0, 0.0, 1.0);
            const shortBaseOmega = omega + (34.5 - omega) * cosWindow(uShort);
            const shortOmega = shortBaseOmega + 18.0 * invDurDelta16 + 20.0 * eighthBell * leapScale;
            omega = Math.max(omega, shortOmega);
            const uZetaDur = cosWindow(clamp((shortCeilingSec - dClamped) / (shortCeilingSec - 0.145), 0.0, 1.0));
            const uZetaLeap = clamp((absJump - 200.0) / 200.0, 0.0, 1.0) *
                cosWindow(clamp((shortCeilingSec - dClamped) / 0.085, 0.0, 1.0));
            const uZeta = Math.max(uZetaDur, uZetaLeap);
            const targetShortZeta = 0.89 + 0.02 * clamp((0.12 - dClamped) / 0.045, 0.0, 1.0);
            zeta = zeta + Math.max(0.0, targetShortZeta - zeta) * uZeta;
            if (!canOrnamentOnset) {
                const microAtten = 1.0 - 0.45 * uShort;
                silenceInitOffsetCents *= microAtten;
                onsetMicroScale *= microAtten;
            }
        }
        const highVoicelessScale = 1.0 - 0.68 * uHighMidi;
        const upJumpVoicelessScale = !prevWasRest && deltaCents > 40.0
            ? 1.0 - 0.55 * cosWindow(clamp((deltaCents - 40.0) / 320.0, 0.0, 1.0))
            : 1.0;
        const voicelessOnsetCents = 15.0 * highVoicelessScale * upJumpVoicelessScale * onsetMicroScale;
        const voicelessDecayTau = 0.014 - 0.0035 * uHighMidi;
        let tailKind = 'none';
        let tailCents = 0.0;
        let tailDur = 0.0;
        let tailRdDelta = 0.0;
        if (span.isTail) {
            const autoT4PhraseSigh = explicitSigh !== false &&
                wantOrnament &&
                span.headLexicalTone === 4 &&
                span.spanEndsAtRest &&
                span.syllableSpanDur >= 0.42;
            if (noteDur >= 0.16 && (explicitSigh === true || autoT4PhraseSigh)) {
                tailKind = 'sigh';
                tailDur = Math.min(0.065, noteDur * 0.20);
                tailCents = explicitSigh === true ? -34.0 : -32.0;
                tailRdDelta = 0.14;
            }
            else if (wantOrnament &&
                span.headLexicalTone === 2 &&
                span.syllableSpanDur >= 0.50 &&
                noteDur >= 0.28) {
                const nextSylDelta = span.nextSyllableMidi !== null ? midiToCents(span.nextSyllableMidi) - targetCents : 0.0;
                if (span.spanEndsAtRest || nextSylDelta > -150.0) {
                    tailKind = 't2_lift';
                    tailDur = Math.min(0.062, noteDur * 0.19);
                    tailCents = 15.0;
                }
            }
        }
        let switchTime;
        if (prevWasRest) {
            if (prevPitchedEndTime === null) {
                switchTime = 0.0;
                const preLead = nt.beatTime - switchTime;
                if (preLead < 0.14) {
                    silenceInitOffsetCents *= clamp((preLead - 0.09) / 0.05, 0.0, 1.0);
                }
            }
            else {
                const restGap = Math.max(0.0, nt.beatTime - prevPitchedEndTime);
                const preResetLead = Math.min(0.16, Math.max(0.0, restGap - 0.015));
                switchTime = Math.max(prevPitchedEndTime + Math.min(0.015, restGap * 0.25), nt.beatTime - preResetLead);
                silenceInitOffsetCents = 0.0;
            }
        }
        else {
            switchTime = Math.max(0.0, nt.beatTime - leadSec);
        }
        const prepEnd = switchTime;
        const prepStart = prepDurAllowed > 0.0 ? Math.max(0.0, switchTime - prepDurAllowed) : switchTime;
        cmds.push({
            switchTime,
            beatTime: nt.beatTime,
            endTime: nt.endTime,
            noteDur,
            targetCents,
            prevCents,
            omega,
            zeta,
            prepStart,
            prepEnd,
            prepAmpCents,
            preAimCents,
            resetFromSilence: prevWasRest,
            silenceInitOffsetCents,
            onsetCategory: nt.onsetCategory,
            isMelisma: nt.isMelisma,
            samePitchRepeat,
            onsetMicroScale,
            voicelessOnsetCents,
            voicelessDecayTau,
            ornKind,
            ornCents,
            ornDur,
            onsetRdDelta,
            onsetRdDur,
            tailKind,
            tailCents,
            tailDur,
            tailRdDelta,
            tailEndsAtRest: span.spanEndsAtRest,
        });
        prevMidi = nt.midi;
        prevPitchedEndTime = nt.endTime;
        prevWasRest = false;
        prevNoteDur = noteDur;
        prevWasOrnamental = wantOrnament;
    }
    // 2. Coalesce sustained vibrato spans across same-pitch melisma ties
    const vibSpans = [];
    for (let i = 0; i < notes.length; i++) {
        const nt = notes[i];
        if (nt.midi === null)
            continue;
        const cfg = resolveVibratoConfig(style, gender, globalVibrato, nt.vibrato);
        let endBeat = nt.endTime;
        let j = i + 1;
        while (j < notes.length) {
            const nxt = notes[j];
            if (nxt.midi !== null && nxt.isMelisma && Math.abs(nxt.midi - nt.midi) < 0.08) {
                endBeat = nxt.endTime;
                j++;
            }
            else {
                break;
            }
        }
        vibSpans.push({
            startTime: nt.beatTime,
            endTime: endBeat,
            cfg,
        });
        i = j - 1;
    }
    // 3. Deterministic organic drift generators (slow pitch drift <= ±4 cents & vibrato rate walk)
    const rand = createPrng(seed ^ 0x51a70f0);
    let rateWalk = 0.0;
    let fineDrift = 0.0;
    let smoothDriftScale = 1.0;
    // 4. Integrate continuous 2nd-order ODE + ornamental contours + vibrato across [0, totalDuration]
    let p = cmds.length > 0
        ? cmds[0].targetCents + cmds[0].silenceInitOffsetCents
        : defaultCents;
    let v = 0.0;
    let cmdIdx = 0;
    let vibPhase = 0.0;
    let spanIdx = 0;
    const subSteps = 4;
    const subDt = dt / subSteps;
    for (let k = 0; k < n; k++) {
        const t = k * dt;
        const instDyn = dynamicsArr[k];
        while (cmdIdx + 1 < cmds.length && t >= cmds[cmdIdx + 1].switchTime) {
            cmdIdx++;
            const entered = cmds[cmdIdx];
            if (entered.resetFromSilence) {
                p = entered.targetCents + entered.silenceInitOffsetCents;
                v = 0.0;
            }
        }
        const curCmd = cmds[cmdIdx];
        let targetP = curCmd
            ? t >= curCmd.switchTime
                ? curCmd.targetCents
                : curCmd.prevCents
            : defaultCents;
        const omega = curCmd ? curCmd.omega : 32.0;
        const zeta = curCmd ? curCmd.zeta : 0.75;
        if (curCmd &&
            curCmd.preAimCents !== 0.0 &&
            t >= curCmd.switchTime &&
            t < curCmd.beatTime) {
            const leadSpan = Math.max(1e-4, curCmd.beatTime - curCmd.switchTime);
            const uAim = clamp((t - curCmd.switchTime) / leadSpan, 0.0, 1.0);
            targetP += curCmd.preAimCents * Math.sin(Math.PI * uAim);
        }
        const nextCmd = cmdIdx + 1 < cmds.length ? cmds[cmdIdx + 1] : null;
        if (nextCmd &&
            nextCmd.prepAmpCents !== 0.0 &&
            t >= nextCmd.prepStart &&
            t <= nextCmd.prepEnd) {
            const uPrep = (t - nextCmd.prepStart) / Math.max(1e-4, nextCmd.prepEnd - nextCmd.prepStart);
            targetP += nextCmd.prepAmpCents * Math.sin(Math.PI * uPrep);
        }
        for (let s = 0; s < subSteps; s++) {
            const acc = omega * omega * (targetP - p) - 2.0 * zeta * omega * v;
            v += acc * subDt;
            p += v * subDt;
        }
        let microCents = 0.0;
        let rdDelta = 0.0;
        for (let c = Math.max(0, cmdIdx - 1); c <= Math.min(cmds.length - 1, cmdIdx + 1); c++) {
            const cm = cmds[c];
            const dtBeat = t - cm.beatTime;
            const mScale = cm.onsetMicroScale;
            if (cm.samePitchRepeat && cm.onsetCategory === 'zero' && Math.abs(dtBeat) < 0.048) {
                const g = Math.exp(-(dtBeat * dtBeat) / (2.0 * 0.015 * 0.015));
                microCents -= 26.0 * g * mScale;
            }
            else if (!cm.isMelisma && dtBeat >= -0.004 && dtBeat <= 0.036) {
                if (cm.onsetCategory === 'voiceless') {
                    const atk = dtBeat < 0.003 ? cosWindow((dtBeat + 0.004) / 0.007) : 1.0;
                    const decay = Math.exp(-Math.max(0.0, dtBeat - 0.003) / cm.voicelessDecayTau);
                    microCents += cm.voicelessOnsetCents * atk * decay;
                }
                else if (cm.onsetCategory === 'voiced') {
                    const atk = dtBeat < 0.0 ? cosWindow((dtBeat + 0.004) / 0.004) : 1.0;
                    const decay = Math.exp(-Math.max(0.0, dtBeat) / 0.015);
                    microCents -= 14.0 * atk * decay * mScale;
                }
            }
            if (cm.ornKind === 't1') {
                if (dtBeat >= -0.004 && dtBeat <= cm.onsetRdDur) {
                    const uRd = clamp((dtBeat + 0.004) / (cm.onsetRdDur + 0.004), 0.0, 1.0);
                    rdDelta += cm.onsetRdDelta * (1.0 - cosWindow(uRd));
                }
            }
            else if (cm.ornKind === 't2' && cm.ornDur > 0.005) {
                const preLead = 0.008;
                if (dtBeat >= -preLead && dtBeat <= cm.ornDur) {
                    const holdPeak = Math.min(0.014, cm.ornDur * 0.20);
                    const env = dtBeat < holdPeak
                        ? cosWindow((dtBeat + preLead) / (preLead + holdPeak))
                        : 1.0 - cosWindow((dtBeat - holdPeak) / Math.max(0.012, cm.ornDur - holdPeak));
                    microCents += cm.ornCents * env;
                }
            }
            else if (cm.ornKind === 't3' && cm.ornDur > 0.005) {
                if (dtBeat >= 0.0 && dtBeat <= cm.ornDur) {
                    const u3 = clamp(dtBeat / cm.ornDur, 0.0, 1.0);
                    const env3 = Math.sin(Math.PI * Math.pow(u3, 0.82));
                    microCents += cm.ornCents * env3;
                    rdDelta += cm.onsetRdDelta * env3;
                }
            }
            else if (cm.ornKind === 't4' && cm.ornDur > 0.005) {
                const preLead = 0.006;
                if (dtBeat >= -preLead && dtBeat <= cm.ornDur) {
                    const holdCrown = Math.min(0.010, cm.ornDur * 0.16);
                    const env4 = dtBeat < holdCrown
                        ? cosWindow((dtBeat + preLead) / (preLead + holdCrown))
                        : 1.0 - cosWindow((dtBeat - holdCrown) / Math.max(0.012, cm.ornDur - holdCrown));
                    microCents += cm.ornCents * env4;
                }
                if (dtBeat >= -0.004 && dtBeat <= cm.onsetRdDur) {
                    const uRd = clamp((dtBeat + 0.004) / (cm.onsetRdDur + 0.004), 0.0, 1.0);
                    rdDelta += cm.onsetRdDelta * (1.0 - cosWindow(uRd));
                }
            }
            else if (cm.ornKind === 't5') {
                if (t >= cm.beatTime - 0.006 && t <= cm.endTime) {
                    const uIn = cosWindow((t - (cm.beatTime - 0.006)) / 0.014);
                    const uBody = clamp((t - cm.beatTime) / Math.max(0.06, cm.noteDur), 0.0, 1.0);
                    rdDelta += cm.onsetRdDelta * uIn * (1.0 - 0.35 * uBody);
                }
            }
            if (cm.tailKind !== 'none' && cm.tailDur > 0.005) {
                const tTailStart = cm.endTime - cm.tailDur;
                if (t >= tTailStart && t <= cm.endTime + 0.006) {
                    const uTail = clamp((t - tTailStart) / cm.tailDur, 0.0, 1.0);
                    if (cm.tailKind === 'sigh') {
                        const wSigh = cosWindow(uTail);
                        microCents += cm.tailCents * wSigh;
                        rdDelta += cm.tailRdDelta * wSigh;
                    }
                    else if (cm.tailKind === 't2_lift') {
                        const wLift = cm.tailEndsAtRest
                            ? cosWindow(uTail)
                            : Math.sin(Math.PI * Math.pow(uTail, 0.88));
                        microCents += cm.tailCents * wLift;
                    }
                }
            }
        }
        fineDrift = 0.985 * fineDrift + 0.015 * ((rand() + rand() - 1.0) * 18.0);
        let targetDriftScale = 1.0;
        if (curCmd && curCmd.noteDur < 0.25) {
            const uCurShort = clamp((0.25 - curCmd.noteDur) / (0.25 - 0.075), 0.0, 1.0);
            targetDriftScale = Math.min(targetDriftScale, 1.0 - 0.92 * cosWindow(uCurShort));
        }
        if (nextCmd && nextCmd.noteDur < 0.22 && t >= nextCmd.switchTime - 0.26 && t <= nextCmd.switchTime) {
            const uNextShort = clamp((0.22 - nextCmd.noteDur) / (0.22 - 0.075), 0.0, 1.0);
            const wPre = cosWindow((t - (nextCmd.switchTime - 0.26)) / 0.26);
            targetDriftScale = Math.min(targetDriftScale, 1.0 - 0.92 * cosWindow(uNextShort) * wPre);
        }
        smoothDriftScale += (targetDriftScale - smoothDriftScale) * 0.16;
        microCents += clamp(fineDrift, -4.0, 4.0) * smoothDriftScale;
        while (spanIdx + 1 < vibSpans.length && t >= vibSpans[spanIdx].endTime) {
            spanIdx++;
        }
        const sp = vibSpans[spanIdx];
        let vibNorm = 0.0;
        let vibCents = 0.0;
        if (sp && t >= sp.startTime && t <= sp.endTime) {
            const spanDur = sp.endTime - sp.startTime;
            const cfg = sp.cfg;
            if (cfg.enabled && cfg.depthCents > 0.5 && spanDur >= 0.33) {
                const effDelay = Math.min(cfg.delaySec, spanDur * 0.42);
                const tVibStart = sp.startTime + effDelay;
                if (t > tVibStart) {
                    const envIn = cosWindow((t - tVibStart) / Math.max(0.04, cfg.fadeInSec));
                    const envOut = cosWindow((sp.endTime - t) / Math.max(0.03, cfg.fadeOutSec));
                    const effortScale = clamp(0.78 + 0.30 * instDyn, 0.78, 1.10);
                    const env = envIn * envOut * effortScale;
                    rateWalk = 0.97 * rateWalk + 0.03 * (rand() - 0.5) * 0.22;
                    const instRate = cfg.rateHz * (1.0 + clamp(rateWalk, -0.035, 0.035));
                    vibPhase += 2.0 * Math.PI * instRate * dt;
                    if (vibPhase > 2.0 * Math.PI)
                        vibPhase -= 2.0 * Math.PI;
                    vibNorm = env * Math.sin(vibPhase);
                    vibCents = cfg.depthCents * vibNorm;
                }
                else {
                    vibPhase = 0.0;
                }
            }
            else {
                vibPhase = 0.0;
            }
        }
        else {
            vibPhase = 0.0;
        }
        f0HzArr[k] = clamp(centsToHz(p + microCents + vibCents), 52.0, 1150.0);
        vibArr[k] = vibNorm;
        rdDeltaArr[k] = clamp(rdDelta, -0.22, 0.35);
    }
    return {
        dt,
        f0HzArr,
        vibArr,
        dynamicsArr,
        rdDeltaArr,
        sampleAt(t) {
            if (t <= 0.0) {
                return {
                    f0Hz: f0HzArr[0],
                    vibSignal: vibArr[0],
                    dynamics: dynamicsArr[0],
                    rdDelta: rdDeltaArr[0],
                };
            }
            const pos = t / dt;
            const i0 = Math.min(n - 1, Math.floor(pos));
            const i1 = Math.min(n - 1, i0 + 1);
            const frac = pos - i0;
            return {
                f0Hz: f0HzArr[i0] + frac * (f0HzArr[i1] - f0HzArr[i0]),
                vibSignal: vibArr[i0] + frac * (vibArr[i1] - vibArr[i0]),
                dynamics: dynamicsArr[i0] + frac * (dynamicsArr[i1] - dynamicsArr[i0]),
                rdDelta: rdDeltaArr[i0] + frac * (rdDeltaArr[i1] - rdDeltaArr[i0]),
            };
        },
    };
}
