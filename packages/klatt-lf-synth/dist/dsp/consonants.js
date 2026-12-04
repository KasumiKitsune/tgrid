/**
 * klatt-lf-synth — Click-Free Physical Front-Cavity Consonant Synthesizer
 */
import { generateGaussianNoise } from './glottalLf.js';
import { biquadCoeffsHPF, biquadCoeffsHighShelf, biquadCoeffsLPF, biquadCoeffsPeakEQ, clamp, runBandpass, runBiquad, runNormalFormResonator, runPoleZeroBranch, } from './resonators.js';
export function rmsNormalizeSlice(buf, offset, len) {
    let sq = 0.0;
    for (let k = 0; k < len; k++) {
        const v = buf[offset + k];
        sq += v * v;
    }
    const rms = Math.sqrt(sq / Math.max(1, len));
    return rms > 1e-12 ? 1.0 / rms : 0.0;
}
/**
 * Gently shapes raw Gaussian excitation into aerodynamic vortex turbulence (Shadle 1990):
 * removes digital white-noise grain via subtle dipole radiation pre-emphasis + micro-eddy smoothing
 * while preserving full 5-11.6 kHz sibilant brilliance.
 */
function shapeAerodynamicExcitation(raw, sr) {
    const n = raw.length;
    if (n < 4)
        return;
    const lpAlpha = 1.0 - Math.exp((-2.0 * Math.PI * Math.min(11200.0, 0.472 * sr)) / sr);
    let prev = raw[0];
    let smooth = 0.0;
    for (let i = 0; i < n; i++) {
        const x = raw[i];
        const dipole = x - 0.38 * prev;
        prev = x;
        smooth += lpAlpha * (dipole - smooth);
        raw[i] = 0.74 * smooth + 0.26 * x;
    }
}
export function synthesizeConsonantTrack(consonants, n, sr, refRms, eddyFlutter, seed, openEnv = null) {
    const out = new Float64Array(n);
    if (!consonants || consonants.length === 0 || refRms <= 1e-8)
        return out;
    let flutter = null;
    if (eddyFlutter) {
        const rawF = generateGaussianNoise(n, seed ^ 0x3c6ef372);
        flutter = runBandpass(rawF, 14.0, 38.0, sr, rawF);
        let sq = 0.0;
        for (let i = 0; i < n; i++)
            sq += flutter[i] * flutter[i];
        const scale = sq > 1e-12 ? 0.052 / Math.sqrt(sq / n) : 0.0;
        for (let i = 0; i < n; i++) {
            flutter[i] = clamp(1.0 + flutter[i] * scale, 0.82, 1.18);
        }
    }
    for (let cIdx = 0; cIdx < consonants.length; cIdx++) {
        const c = consonants[cIdx];
        const kind = c.kind || 'fricative';
        const iStart = Math.max(0, Math.floor(c.start * sr));
        const ringExtra = kind === 'burst' ? Math.round(0.0055 * sr) : 0;
        const iEnd = Math.min(n, Math.ceil(c.end * sr) + ringExtra);
        const len = iEnd - iStart;
        if (len < 6)
            continue;
        const pad = kind === 'burst'
            ? Math.min(48, Math.round(0.0015 * sr))
            : Math.min(128, Math.round(0.004 * sr));
        const workLen = len + pad;
        const raw = generateGaussianNoise(workLen, (seed + cIdx * 7919) ^ 0x243f6a88);
        shapeAerodynamicExcitation(raw, sr);
        if (kind === 'burst') {
            const coreLen = Math.max(4, len - ringExtra);
            const atkN = Math.max(4, Math.round((c.attackMs ?? 1.2) * 0.001 * sr));
            const tau = Math.max(2.5, coreLen * (c.decayFrac ?? 0.46));
            for (let k = 0; k < workLen; k++) {
                const kk = k - pad;
                let env;
                if (kk < 0) {
                    env = 0.0;
                }
                else if (kk < atkN) {
                    env = 0.5 - 0.5 * Math.cos((Math.PI * kk) / atkN);
                }
                else {
                    env = Math.exp(-(kk - atkN) / tau);
                }
                raw[k] *= env;
            }
            // Zero-DC-offset smooth aerodynamic oral-pressure release wave (click-free bipolar pulse)
            const stepScale = (c.stepMix ?? 0.32) * 0.65;
            const stepAtk = Math.max(4, Math.round(0.0011 * sr));
            const stepSpan = Math.max(stepAtk * 2 + 2, Math.round(0.0042 * sr));
            for (let k = 0; k < stepSpan && pad + k < workLen; k++) {
                const u = k / stepSpan;
                const win = 0.5 - 0.5 * Math.cos(2.0 * Math.PI * u);
                const bipolar = Math.sin(2.0 * Math.PI * u);
                raw[pad + k] += stepScale * win * bipolar;
            }
        }
        if (c.useJetModel) {
            // Physical Dipole Oral-Jet + Multi-Mode Cavity Radiation Model (Shadle 1990)
            const bpLow = clamp(c.bpLow ?? 1800, 180, 0.43 * sr);
            const bpHigh = clamp(c.bpHigh ?? 9000, bpLow + 280, 0.482 * sr);
            const hpStages = c.hpStages ?? 2;
            const lpStages = c.lpStages ?? 1;
            const bp = runBandpass(raw, bpLow, bpHigh, sr, new Float64Array(workLen), hpStages, lpStages);
            // Sub-cavity / sublingual antiresonance notch
            if (c.zeroHz && c.zeroHz > 180 && c.zeroHz < 0.44 * sr) {
                runBiquad(bp, biquadCoeffsPeakEQ(c.zeroHz, sr, c.zeroDepthDb ?? -12.5, c.zeroQ ?? 1.25), bp);
            }
            const p1Start = clamp(c.peak1 ?? 3200, 320, 0.448 * sr);
            const p2Start = clamp(c.peak2 ?? 5400, 420, 0.45 * sr);
            const p1End = clamp(c.peak1End ?? p1Start, 320, 0.448 * sr);
            const p2End = clamp(c.peak2End ?? p2Start, 420, 0.45 * sr);
            const bw1 = Math.max(p1Start * 0.185, c.bw1 ?? p1Start * 0.21);
            const bw2 = Math.max(p2Start * 0.195, c.bw2 ?? p2Start * 0.22);
            let p1Arg = p1Start;
            let p2Arg = p2Start;
            if (Math.abs(p1End - p1Start) > 5 || Math.abs(p2End - p2Start) > 5) {
                p1Arg = new Float64Array(workLen);
                p2Arg = new Float64Array(workLen);
                const glideStartFrac = clamp(c.glideStart ?? 0.38, 0.0, 0.9);
                for (let k = 0; k < workLen; k++) {
                    const u = k <= pad ? 0.0 : clamp((k - pad) / Math.max(1, len - 1), 0.0, 1.0);
                    const g = u <= glideStartFrac
                        ? 0.0
                        : 0.5 - 0.5 * Math.cos(Math.PI * ((u - glideStartFrac) / (1.0 - glideStartFrac)));
                    p1Arg[k] = p1Start + g * (p1End - p1Start);
                    p2Arg[k] = p2Start + g * (p2End - p2Start);
                }
            }
            const r1 = new Float64Array(workLen);
            const r2 = new Float64Array(workLen);
            runNormalFormResonator(bp, p1Arg, bw1, sr, r1);
            runNormalFormResonator(bp, p2Arg, bw2, sr, r2);
            // Broadband obstacle-jet dipole continuum + crisp tooth-edge 7-11.6 kHz sibilant air
            const jetLo = clamp(c.jetLow ?? p1Start * 0.86, 400, 0.435 * sr);
            const jetHi = clamp(c.jetHigh ?? Math.max(bpHigh, p2Start * 1.2), jetLo + 300, 0.482 * sr);
            const jetBuf = runBandpass(raw, jetLo, jetHi, sr, new Float64Array(workLen), 2, 1);
            if (c.tiltDbPerOct !== 0) {
                const shelfHz = clamp(Math.sqrt(jetLo * jetHi), 1400, 0.43 * sr);
                const sibilantAirBoost = p1Start >= 3600.0 ? 3.2 : 1.6;
                runBiquad(jetBuf, biquadCoeffsHighShelf(shelfHz, sr, (c.jetShelfDb ?? 2.5) + sibilantAirBoost, 0.65), jetBuf);
            }
            const g1 = rmsNormalizeSlice(r1, pad, len);
            const g2 = rmsNormalizeSlice(r2, pad, len);
            const gJ = rmsNormalizeSlice(jetBuf, pad, len);
            const w1 = (c.w1 ?? 0.44) * 0.88;
            const w2 = c.w2 ?? 0.32;
            const wJ = (c.jetMix ?? 0.3) + (p1Start >= 3600.0 ? 0.2 : 0.14);
            const shaped = new Float64Array(len);
            for (let k = 0; k < len; k++) {
                shaped[k] =
                    w1 * r1[k + pad] * g1 + w2 * r2[k + pad] * g2 + wJ * jetBuf[k + pad] * gJ;
            }
            const earDipDb = clamp(c.earDipDb ?? -2.5, -3.4, 0.0);
            if (earDipDb < -0.1 && 3700 < 0.44 * sr) {
                runBiquad(shaped, biquadCoeffsPeakEQ(c.earDipHz ?? 3720, sr, earDipDb, 1.28), shaped);
            }
            if (c.softLpHz && c.softLpHz * 1.06 < 0.48 * sr) {
                runBiquad(shaped, biquadCoeffsLPF(Math.min(c.softLpHz * 1.06, 0.482 * sr), sr, 0.64), shaped);
            }
            if (c.manner === 'affricate_asp') {
                const softCut = clamp(p2Start * 1.1, 3100, 0.455 * sr);
                const softBuf = runBiquad(shaped, biquadCoeffsLPF(softCut, sr, 0.65));
                const holdF = clamp(c.holdFrac ?? 0.58, 0.3, 0.82);
                for (let k = 0; k < len; k++) {
                    const u = k / Math.max(1, len - 1);
                    if (u > holdF) {
                        const m = 0.5 - 0.5 * Math.cos(Math.PI * ((u - holdF) / (1.0 - holdF)));
                        shaped[k] = shaped[k] * (1.0 - 0.36 * m) + softBuf[k] * (0.36 * m);
                    }
                }
            }
            const env = new Float64Array(len);
            const manner = c.manner || (kind === 'affricate' ? 'affricate_unasp' : 'fricative_sib');
            if (manner === 'affricate_unasp') {
                // Steep <2 ms step-attack plosive release crest + short high-slope oral frication (prevents fricative perceptual collapse)
                const atkN = Math.max(2, Math.min(Math.floor(len * 0.09), Math.round((c.attackMs ?? 0.85) * 0.001 * sr)));
                const burstEnd = Math.max(atkN + 2, Math.min(Math.floor(len * 0.30), atkN + Math.round(0.0055 * sr)));
                const endFloor = clamp(c.endFloor ?? 0.14, 0.0, 0.45);
                const tailN = Math.max(4, Math.round(0.0045 * sr));
                for (let k = 0; k < len; k++) {
                    let e;
                    if (k < atkN) {
                        e = (0.5 - 0.5 * Math.cos((Math.PI * k) / atkN)) * 1.62;
                    }
                    else if (k <= burstEnd) {
                        const ub = (k - atkN) / Math.max(1, burstEnd - atkN);
                        e = 1.62 - 0.62 * (0.5 - 0.5 * Math.cos(Math.PI * ub));
                    }
                    else {
                        const u = (k - burstEnd) / Math.max(1, len - 1 - burstEnd);
                        e = endFloor + (1.0 - endFloor) * Math.pow(1.0 - u, 1.35);
                    }
                    if (len - 1 - k < tailN) {
                        e *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
                    }
                    env[k] = e;
                }
            }
            else if (manner === 'affricate_asp') {
                // Steep <2 ms step-attack burst crest -> sustained strong oral frication -> aspiration handoff
                const atkN = Math.max(2, Math.min(Math.floor(len * 0.08), Math.round((c.attackMs ?? 0.90) * 0.001 * sr)));
                const burstEnd = Math.max(atkN + 2, atkN + Math.round(0.0055 * sr));
                const holdIdx = Math.max(burstEnd + 2, Math.floor(len * clamp(c.holdFrac ?? 0.60, 0.35, 0.84)));
                const tailFloor = clamp(c.endFloor ?? 0.22, 0.0, 0.45);
                const tailN = Math.max(4, Math.round(0.0065 * sr));
                for (let k = 0; k < len; k++) {
                    let e;
                    if (k < atkN) {
                        e = (0.5 - 0.5 * Math.cos((Math.PI * k) / atkN)) * 1.48;
                    }
                    else if (k <= burstEnd) {
                        const ub = (k - atkN) / Math.max(1, burstEnd - atkN);
                        e = 1.48 - 0.44 * (0.5 - 0.5 * Math.cos(Math.PI * ub));
                    }
                    else if (k <= holdIdx) {
                        const uh = (k - burstEnd) / Math.max(1, holdIdx - burstEnd);
                        e = 1.04 - 0.06 * uh;
                    }
                    else {
                        const u = (k - holdIdx) / Math.max(1, len - 1 - holdIdx);
                        const cosFade = 0.5 + 0.5 * Math.cos(Math.PI * Math.pow(u, 0.84));
                        e = tailFloor + (0.98 - tailFloor) * cosFade;
                    }
                    if (len - 1 - k < tailN) {
                        e *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
                    }
                    env[k] = e;
                }
            }
            else {
                const atkN = Math.max(8, Math.min(Math.floor(len * 0.45), Math.round((c.attackMs ?? 26) * 0.001 * sr)));
                const relN = Math.max(8, Math.min(Math.floor(len * 0.45), Math.round((c.releaseMs ?? 23) * 0.001 * sr)));
                for (let k = 0; k < len; k++) {
                    let e = 1.0;
                    if (k < atkN) {
                        const ua = k / atkN;
                        e = Math.pow(0.5 - 0.5 * Math.cos(Math.PI * ua), 1.12);
                    }
                    else if (k >= len - relN) {
                        const ur = (len - 1 - k) / relN;
                        e = Math.pow(0.5 - 0.5 * Math.cos(Math.PI * ur), 1.08);
                    }
                    const uMid = k / Math.max(1, len - 1);
                    e *= 0.86 + 0.18 * Math.sin(Math.PI * Math.pow(uMid, 0.88));
                    env[k] = e;
                }
            }
            let envSq = 0.0;
            for (let k = 0; k < len; k++) {
                const v = shaped[k] * env[k];
                envSq += v * v;
            }
            const envRms = Math.sqrt(envSq / len);
            if (envRms < 1e-12)
                continue;
            const ampRel = c.ampRel ?? 0.14;
            const voiceMod = clamp(c.voiceMod ?? 0.0, 0.0, 0.95);
            const hfPlaceLift = 1.0 + 0.34 * clamp((p1Start - 3300.0) / 3800.0, 0.0, 1.0);
            const diffuseLift = p1Start < 2200.0 || (c.bw1 ?? 0) >= 1000.0 ? 1.16 : 1.0;
            const gain = (ampRel * 0.96 * hfPlaceLift * diffuseLift * refRms) / envRms;
            for (let k = 0; k < len; k++) {
                const fl = flutter ? flutter[iStart + k] : 1.0;
                const oe = openEnv ? openEnv[iStart + k] : 0.0;
                const vm = voiceMod > 0.0 && openEnv ? 1.0 - voiceMod + voiceMod * 1.45 * Math.pow(oe, 0.82) : 1.0;
                out[iStart + k] += shaped[k] * env[k] * gain * fl * vm;
            }
            continue;
        }
        // Non-jet branch: Plosive release bursts (/p, t, k, b, d, g/), aspiration frication, and [ɸ / f]
        const bpLow = clamp(c.bpLow ?? 1200, 160, 0.42 * sr);
        const bpHigh = clamp(c.bpHigh ?? 7400, bpLow + 240, 0.478 * sr);
        const hpStages = c.hpStages ?? (bpLow >= 1700 ? 2 : 1);
        const lpStages = c.lpStages ?? 1;
        let bp = runBandpass(raw, bpLow, bpHigh, sr, new Float64Array(workLen), hpStages, lpStages);
        if (c.zeroHz && c.zeroHz > 150 && c.zeroHz < 0.44 * sr) {
            const zOut = new Float64Array(workLen);
            const zScratch = new Float64Array(workLen);
            const pRef = clamp(c.peak1 ?? 3200, 300, 0.448 * sr);
            runPoleZeroBranch(bp, pRef, Math.max(280, pRef * 0.24), c.zeroHz, c.zeroBw ?? 340, sr, zScratch, zOut);
            bp = zOut;
        }
        const p1Start = clamp(c.peak1 ?? 3200, 300, 0.448 * sr);
        const p2Start = clamp(c.peak2 ?? 5200, 400, 0.45 * sr);
        const p1End = clamp(c.peak1End ?? p1Start, 300, 0.448 * sr);
        const p2End = clamp(c.peak2End ?? p2Start, 400, 0.45 * sr);
        const bw1 = Math.max(p1Start * 0.2, c.bw1 ?? Math.max(190, p1Start * 0.2));
        const bw2 = Math.max(p2Start * 0.21, c.bw2 ?? Math.max(280, p2Start * 0.22));
        let p1Arg = p1Start;
        let p2Arg = p2Start;
        if (Math.abs(p1End - p1Start) > 5 || Math.abs(p2End - p2Start) > 5) {
            p1Arg = new Float64Array(workLen);
            p2Arg = new Float64Array(workLen);
            const glideStartFrac = clamp(c.glideStart ?? 0.45, 0.0, 0.92);
            for (let k = 0; k < workLen; k++) {
                const u = k <= pad ? 0.0 : clamp((k - pad) / Math.max(1, len - 1), 0.0, 1.0);
                const g = u <= glideStartFrac
                    ? 0.0
                    : 0.5 - 0.5 * Math.cos(Math.PI * ((u - glideStartFrac) / (1.0 - glideStartFrac)));
                p1Arg[k] = p1Start + g * (p1End - p1Start);
                p2Arg[k] = p2Start + g * (p2End - p2Start);
            }
        }
        const r1 = new Float64Array(workLen);
        const r2 = new Float64Array(workLen);
        runNormalFormResonator(bp, p1Arg, bw1, sr, r1);
        runNormalFormResonator(bp, p2Arg, bw2, sr, r2);
        const g1 = rmsNormalizeSlice(r1, pad, len);
        const g2 = rmsNormalizeSlice(r2, pad, len);
        const gAir = rmsNormalizeSlice(bp, pad, len);
        const mix2 = c.peak2Mix ?? 0.34;
        const mixAir = kind === 'burst' ? 0.32 : 0.28;
        const mix1 = Math.max(0.25, 1.0 - 0.55 * mix2 - 0.5 * mixAir);
        const shaped = new Float64Array(len);
        for (let k = 0; k < len; k++) {
            shaped[k] =
                mix1 * r1[k + pad] * g1 + mix2 * r2[k + pad] * g2 + mixAir * bp[k + pad] * gAir;
        }
        if (kind === 'burst') {
            runBiquad(shaped, biquadCoeffsHPF(Math.max(185.0, bpLow * 0.68), sr, 0.7071), shaped);
        }
        if (c.softLpHz && c.softLpHz * 1.06 < 0.478 * sr) {
            runBiquad(shaped, biquadCoeffsLPF(Math.min(c.softLpHz * 1.06, 0.48 * sr), sr, 0.65), shaped);
        }
        const ampRel = c.ampRel ?? 0.16;
        const voiceMod = clamp(c.voiceMod ?? 0.0, 0.0, 0.95);
        if (kind === 'burst') {
            let peakAbs = 1e-9;
            for (let k = 0; k < len; k++) {
                const a = Math.abs(shaped[k]);
                if (a > peakAbs)
                    peakAbs = a;
            }
            const peakMul = clamp(c.burstPeakMul ?? 0.8, 0.25, 2.8);
            const burstGain = (ampRel * refRms * peakMul) / peakAbs;
            const headFade = c.burstPeakMul && c.burstPeakMul > 1.0
                ? Math.max(2, Math.round(0.00045 * sr))
                : Math.max(3, Math.round(0.0008 * sr));
            const tailFade = Math.max(5, Math.round(0.0032 * sr));
            for (let k = 0; k < len; k++) {
                let w = 1.0;
                if (k < headFade) {
                    w = 0.5 - 0.5 * Math.cos((Math.PI * k) / headFade);
                }
                else if (len - 1 - k < tailFade) {
                    w = 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailFade);
                }
                const fl = flutter ? flutter[iStart + k] : 1.0;
                out[iStart + k] += shaped[k] * burstGain * w * fl;
            }
            continue;
        }
        let sumSq = 0.0;
        for (let k = 0; k < len; k++) {
            sumSq += shaped[k] * shaped[k];
        }
        const rms = Math.sqrt(sumSq / len);
        if (rms < 1e-12)
            continue;
        const targetScale = (ampRel * 0.88 * refRms) / rms;
        if (kind === 'affricate') {
            const atkN = Math.max(5, Math.min(Math.floor(len * 0.28), Math.round((c.attackMs ?? 4.5) * 0.001 * sr)));
            const crestIdx = Math.max(atkN, Math.floor(len * (c.crestFrac ?? 0.28)));
            const endFloor = clamp(c.endFloor ?? 0.14, 0.0, 0.5);
            const tailN = Math.max(5, Math.round(0.0045 * sr));
            for (let k = 0; k < len; k++) {
                let env;
                if (k < atkN) {
                    env = 0.5 - 0.5 * Math.cos((Math.PI * k) / atkN);
                }
                else if (k <= crestIdx) {
                    env = 1.0;
                }
                else {
                    const u = (k - crestIdx) / Math.max(1, len - 1 - crestIdx);
                    const smoothDecay = Math.pow(1.0 - u, 0.95);
                    env = endFloor * (1.0 - u) + (1.0 - endFloor) * smoothDecay;
                }
                if (len - 1 - k < tailN) {
                    env *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
                }
                const fl = flutter ? flutter[iStart + k] : 1.0;
                const vm = voiceMod > 0.0 && openEnv ? 1.0 - voiceMod + voiceMod * 1.38 * openEnv[iStart + k] : 1.0;
                out[iStart + k] += shaped[k] * targetScale * env * fl * vm;
            }
        }
        else {
            const atkN = Math.max(6, Math.min(Math.floor(len * 0.44), Math.round((c.attackMs ?? 20) * 0.001 * sr)));
            const relN = Math.max(6, Math.min(Math.floor(len * 0.44), Math.round((c.releaseMs ?? 18) * 0.001 * sr)));
            for (let k = 0; k < len; k++) {
                let env = 1.0;
                if (k < atkN) {
                    env = 0.5 - 0.5 * Math.cos((Math.PI * k) / atkN);
                }
                else if (k >= len - relN) {
                    env = 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / relN);
                }
                const uMid = k / Math.max(1, len - 1);
                env *= 0.9 + 0.14 * Math.sin(Math.PI * uMid);
                const fl = flutter ? flutter[iStart + k] : 1.0;
                const vm = voiceMod > 0.0 && openEnv ? 1.0 - voiceMod + voiceMod * 1.38 * openEnv[iStart + k] : 1.0;
                out[iStart + k] += shaped[k] * targetScale * env * fl * vm;
            }
        }
    }
    return out;
}
