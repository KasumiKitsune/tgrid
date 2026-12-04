/**
 * klatt-lf-synth — Click-Free Physical Front-Cavity Consonant Synthesizer
 */
import { generateGaussianNoise } from './glottalLf.js';
import { biquadCoeffsHighShelf, biquadCoeffsLPF, biquadCoeffsPeakEQ, clamp, runBandpass, runBiquad, runNormalFormResonator, runPoleZeroBranch, } from './resonators.js';
export function rmsNormalizeSlice(buf, offset, len) {
    let sq = 0.0;
    for (let k = 0; k < len; k++) {
        const v = buf[offset + k];
        sq += v * v;
    }
    const rms = Math.sqrt(sq / Math.max(1, len));
    return rms > 1e-12 ? 1.0 / rms : 0.0;
}
export function synthesizeConsonantTrack(consonants, n, sr, refRms, eddyFlutter, seed, openEnv = null) {
    const out = new Float64Array(n);
    if (!consonants || consonants.length === 0 || refRms <= 1e-8)
        return out;
    let flutter = null;
    if (eddyFlutter) {
        const rawF = generateGaussianNoise(n, seed ^ 0x3c6ef372);
        flutter = runBandpass(rawF, 12.0, 32.0, sr, rawF);
        let sq = 0.0;
        for (let i = 0; i < n; i++)
            sq += flutter[i] * flutter[i];
        const scale = sq > 1e-12 ? 0.046 / Math.sqrt(sq / n) : 0.0;
        for (let i = 0; i < n; i++) {
            flutter[i] = clamp(1.0 + flutter[i] * scale, 0.82, 1.18);
        }
    }
    for (let cIdx = 0; cIdx < consonants.length; cIdx++) {
        const c = consonants[cIdx];
        const kind = c.kind || 'fricative';
        const iStart = Math.max(0, Math.floor(c.start * sr));
        const ringExtra = kind === 'burst' ? Math.round(0.005 * sr) : 0;
        const iEnd = Math.min(n, Math.ceil(c.end * sr) + ringExtra);
        const len = iEnd - iStart;
        if (len < 6)
            continue;
        const pad = kind === 'burst' ? 0 : Math.min(128, Math.round(0.0035 * sr));
        const workLen = len + pad;
        const raw = generateGaussianNoise(workLen, (seed + cIdx * 7919) ^ 0x243f6a88);
        if (kind === 'burst') {
            const coreLen = Math.max(4, len - ringExtra);
            const atkN = Math.max(3, Math.round((c.attackMs ?? 1.1) * 0.001 * sr));
            const tau = Math.max(2.0, coreLen * (c.decayFrac ?? 0.42));
            for (let k = 0; k < workLen; k++) {
                let env;
                if (k < atkN) {
                    env = 0.5 - 0.5 * Math.cos((Math.PI * k) / atkN);
                }
                else {
                    env = Math.exp(-(k - atkN) / tau);
                }
                raw[k] *= env;
            }
            const stepScale = c.stepMix ?? 0.35;
            const stepAtk = Math.max(3, Math.round(0.0009 * sr));
            const stepTau = Math.max(3.0, Math.round(0.0018 * sr));
            for (let k = 0; k < Math.min(workLen, stepAtk + stepTau * 4); k++) {
                const pEnv = k < stepAtk
                    ? 0.5 - 0.5 * Math.cos((Math.PI * k) / stepAtk)
                    : Math.exp(-(k - stepAtk) / stepTau);
                raw[k] += stepScale * pEnv;
            }
        }
        if (c.useJetModel) {
            // Physical Dipole Oral-Jet + Multi-Mode Cavity Radiation Model (zero double-pole whistle!)
            const bpLow = clamp(c.bpLow ?? 1800, 180, 0.41 * sr);
            const bpHigh = clamp(c.bpHigh ?? 8600, bpLow + 280, 0.455 * sr);
            const hpStages = c.hpStages ?? 2;
            const lpStages = c.lpStages ?? 1;
            const bp = runBandpass(raw, bpLow, bpHigh, sr, new Float64Array(workLen), hpStages, lpStages);
            // Sub-cavity / sublingual antiresonance notch without adding a resonant spike on peak1
            if (c.zeroHz && c.zeroHz > 180 && c.zeroHz < 0.43 * sr) {
                runBiquad(bp, biquadCoeffsPeakEQ(c.zeroHz, sr, c.zeroDepthDb ?? -13.5, c.zeroQ ?? 1.3), bp);
            }
            const p1Start = clamp(c.peak1 ?? 3200, 320, 0.445 * sr);
            const p2Start = clamp(c.peak2 ?? 5400, 420, 0.452 * sr);
            const p1End = clamp(c.peak1End ?? p1Start, 320, 0.445 * sr);
            const p2End = clamp(c.peak2End ?? p2Start, 420, 0.452 * sr);
            // Enforce physiological oral-radiation minimum damping so poles never ring like metallic whistles
            const bw1 = Math.max(p1Start * 0.17, c.bw1 ?? p1Start * 0.2);
            const bw2 = Math.max(p2Start * 0.18, c.bw2 ?? p2Start * 0.21);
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
            // Broadband obstacle-jet dipole continuum (gives silky natural air texture instead of hollow tubes)
            const jetLo = clamp(c.jetLow ?? p1Start * 0.88, 400, 0.42 * sr);
            const jetHi = clamp(c.jetHigh ?? bpHigh, jetLo + 300, 0.455 * sr);
            const jetBuf = runBandpass(bp, jetLo, jetHi, sr, new Float64Array(workLen), 1, 1);
            if (c.tiltDbPerOct !== 0) {
                const shelfHz = clamp(Math.sqrt(jetLo * jetHi), 1200, 0.4 * sr);
                runBiquad(jetBuf, biquadCoeffsHighShelf(shelfHz, sr, c.jetShelfDb ?? 2.5, 0.65), jetBuf);
            }
            const g1 = rmsNormalizeSlice(r1, pad, len);
            const g2 = rmsNormalizeSlice(r2, pad, len);
            const gJ = rmsNormalizeSlice(jetBuf, pad, len);
            const w1 = c.w1 ?? 0.48;
            const w2 = c.w2 ?? 0.3;
            const wJ = c.jetMix ?? 0.28;
            const shaped = new Float64Array(len);
            for (let k = 0; k < len; k++) {
                shaped[k] =
                    w1 * r1[k + pad] * g1 + w2 * r2[k + pad] * g2 + wJ * jetBuf[k + pad] * gJ;
            }
            // Ear-canal resonance comfort dip (3.5-4.1 kHz) to eliminate sibilant harshness
            const earDipDb = Math.min(-3.4, (c.earDipDb ?? -3.4) - 0.8);
            if (earDipDb < -0.1 && 3700 < 0.43 * sr) {
                runBiquad(shaped, biquadCoeffsPeakEQ(c.earDipHz ?? 3680, sr, earDipDb, 1.1), shaped);
            }
            if (c.softLpHz && c.softLpHz < 0.45 * sr) {
                runBiquad(shaped, biquadCoeffsLPF(c.softLpHz, sr, 0.62), shaped);
            }
            // For aspirated affricates, gently warm the upper edge in final 35% without losing place identity
            if (c.manner === 'affricate_asp') {
                const softCut = clamp(p2Start * 1.05, 2800, 0.43 * sr);
                const softBuf = runBiquad(shaped, biquadCoeffsLPF(softCut, sr, 0.65));
                const holdF = clamp(c.holdFrac ?? 0.58, 0.3, 0.82);
                for (let k = 0; k < len; k++) {
                    const u = k / Math.max(1, len - 1);
                    if (u > holdF) {
                        const m = 0.5 - 0.5 * Math.cos(Math.PI * ((u - holdF) / (1.0 - holdF)));
                        shaped[k] = shaped[k] * (1.0 - 0.45 * m) + softBuf[k] * (0.45 * m);
                    }
                }
            }
            const env = new Float64Array(len);
            const manner = c.manner || (kind === 'affricate' ? 'affricate_unasp' : 'fricative_sib');
            if (manner === 'affricate_unasp') {
                // Crisp plosive-affricate release edge + initial oral-pressure release crest + brisk decay
                const atkN = Math.max(3, Math.min(Math.floor(len * 0.14), Math.round((c.attackMs ?? 1.3) * 0.001 * sr)));
                const burstEnd = Math.max(atkN + 2, Math.min(Math.floor(len * 0.32), atkN + Math.round(0.007 * sr)));
                const endFloor = clamp(c.endFloor ?? 0.14, 0.0, 0.45);
                const tailN = Math.max(4, Math.round(0.0055 * sr));
                for (let k = 0; k < len; k++) {
                    let e;
                    if (k < atkN) {
                        e = (0.5 - 0.5 * Math.cos((Math.PI * k) / atkN)) * 1.36;
                    }
                    else if (k <= burstEnd) {
                        const ub = (k - atkN) / Math.max(1, burstEnd - atkN);
                        e = 1.36 - 0.36 * (0.5 - 0.5 * Math.cos(Math.PI * ub));
                    }
                    else {
                        const u = (k - burstEnd) / Math.max(1, len - 1 - burstEnd);
                        e = endFloor + (1.0 - endFloor) * Math.pow(1.0 - u, 1.48);
                    }
                    if (len - 1 - k < tailN) {
                        e *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
                    }
                    env[k] = e;
                }
            }
            else if (manner === 'affricate_asp') {
                // Crisp release transient -> sustained homorganic sibilance -> continuous seamless taper right into tVoi
                const atkN = Math.max(3, Math.min(Math.floor(len * 0.1), Math.round((c.attackMs ?? 1.4) * 0.001 * sr)));
                const burstEnd = Math.max(atkN + 2, atkN + Math.round(0.006 * sr));
                const holdIdx = Math.max(burstEnd + 2, Math.floor(len * clamp(c.holdFrac ?? 0.58, 0.32, 0.82)));
                const tailFloor = clamp(c.endFloor ?? 0.22, 0.0, 0.45);
                const tailN = Math.max(4, Math.round(0.007 * sr));
                for (let k = 0; k < len; k++) {
                    let e;
                    if (k < atkN) {
                        e = (0.5 - 0.5 * Math.cos((Math.PI * k) / atkN)) * 1.24;
                    }
                    else if (k <= burstEnd) {
                        const ub = (k - atkN) / Math.max(1, burstEnd - atkN);
                        e = 1.24 - 0.22 * (0.5 - 0.5 * Math.cos(Math.PI * ub));
                    }
                    else if (k <= holdIdx) {
                        const uh = (k - burstEnd) / Math.max(1, holdIdx - burstEnd);
                        e = 1.02 - 0.07 * uh;
                    }
                    else {
                        const u = (k - holdIdx) / Math.max(1, len - 1 - holdIdx);
                        const cosFade = 0.5 + 0.5 * Math.cos(Math.PI * Math.pow(u, 0.82));
                        e = tailFloor + (0.95 - tailFloor) * cosFade;
                    }
                    if (len - 1 - k < tailN) {
                        e *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
                    }
                    env[k] = e;
                }
            }
            else {
                // Silky aerodynamic bell-arch envelope for voiceless fricatives (sh/x/s) & voiced approximant (r)
                const atkN = Math.max(6, Math.min(Math.floor(len * 0.44), Math.round((c.attackMs ?? 26) * 0.001 * sr)));
                const relN = Math.max(6, Math.min(Math.floor(len * 0.44), Math.round((c.releaseMs ?? 22) * 0.001 * sr)));
                for (let k = 0; k < len; k++) {
                    let e = 1.0;
                    if (k < atkN) {
                        const ua = k / atkN;
                        e = Math.pow(0.5 - 0.5 * Math.cos(Math.PI * ua), 1.15);
                    }
                    else if (k >= len - relN) {
                        const ur = (len - 1 - k) / relN;
                        e = 0.5 - 0.5 * Math.cos(Math.PI * ur);
                    }
                    const uMid = k / Math.max(1, len - 1);
                    e *= 0.88 + 0.16 * Math.sin(Math.PI * Math.pow(uMid, 0.88));
                    env[k] = e;
                }
            }
            // Exact post-envelope RMS calibration so ampRel reflects true acoustic consonant-to-vowel ratio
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
            const gain = (ampRel * 0.74 * refRms) / envRms;
            for (let k = 0; k < len; k++) {
                const fl = flutter ? flutter[iStart + k] : 1.0;
                const oe = openEnv ? openEnv[iStart + k] : 0.0;
                const vm = voiceMod > 0.0 && openEnv ? 1.0 - voiceMod + voiceMod * 1.42 * Math.pow(oe, 0.85) : 1.0;
                out[iStart + k] += shaped[k] * env[k] * gain * fl * vm;
            }
            continue;
        }
        const bpLow = clamp(c.bpLow ?? 1200, 160, 0.4 * sr);
        const bpHigh = clamp(c.bpHigh ?? 7200, bpLow + 200, 0.45 * sr);
        const hpStages = c.hpStages ?? (bpLow >= 1700 ? 2 : 1);
        const lpStages = c.lpStages ?? 2;
        let bp = runBandpass(raw, bpLow, bpHigh, sr, raw, hpStages, lpStages);
        if (c.zeroHz && c.zeroHz > 150 && c.zeroHz < 0.44 * sr) {
            const zOut = new Float64Array(workLen);
            const zScratch = new Float64Array(workLen);
            const pRef = clamp(c.peak1 ?? 3200, 300, 0.45 * sr);
            runPoleZeroBranch(bp, pRef, Math.max(260, pRef * 0.22), c.zeroHz, c.zeroBw ?? 320, sr, zScratch, zOut);
            bp = zOut;
        }
        const p1Start = clamp(c.peak1 ?? 3200, 300, 0.45 * sr);
        const p2Start = clamp(c.peak2 ?? 5200, 400, 0.45 * sr);
        const p1End = clamp(c.peak1End ?? p1Start, 300, 0.45 * sr);
        const p2End = clamp(c.peak2End ?? p2Start, 400, 0.45 * sr);
        const bw1 = c.bw1 ?? Math.max(160, p1Start * 0.14);
        const bw2 = c.bw2 ?? Math.max(240, p2Start * 0.17);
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
        const mix2 = c.peak2Mix ?? 0.36;
        const mix1 = 1.0 - 0.35 * mix2;
        const shaped = new Float64Array(len);
        for (let k = 0; k < len; k++) {
            shaped[k] = mix1 * r1[k + pad] + mix2 * r2[k + pad];
        }
        if (c.softLpHz && c.softLpHz < 0.45 * sr) {
            runBiquad(shaped, biquadCoeffsLPF(c.softLpHz, sr, 0.65), shaped);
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
            const burstGain = (ampRel * refRms * 0.85) / peakAbs;
            const tailFade = Math.max(4, Math.round(0.0025 * sr));
            for (let k = 0; k < len; k++) {
                let w = 1.0;
                if (len - 1 - k < tailFade) {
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
        const targetScale = (ampRel * 0.78 * refRms) / rms;
        if (kind === 'affricate') {
            const atkN = Math.max(4, Math.min(Math.floor(len * 0.28), Math.round((c.attackMs ?? 4.5) * 0.001 * sr)));
            const crestIdx = Math.max(atkN, Math.floor(len * (c.crestFrac ?? 0.28)));
            const endFloor = clamp(c.endFloor ?? 0.14, 0.0, 0.5);
            const tailN = Math.max(4, Math.round(0.004 * sr));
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
                    const smoothDecay = Math.pow(1.0 - u, 0.9);
                    env = endFloor * (1.0 - u) + (1.0 - endFloor) * smoothDecay;
                }
                if (len - 1 - k < tailN) {
                    env *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
                }
                const fl = flutter ? flutter[iStart + k] : 1.0;
                const vm = voiceMod > 0.0 && openEnv ? 1.0 - voiceMod + voiceMod * 1.35 * openEnv[iStart + k] : 1.0;
                out[iStart + k] += shaped[k] * targetScale * env * fl * vm;
            }
        }
        else {
            const atkN = Math.max(4, Math.min(Math.floor(len * 0.42), Math.round((c.attackMs ?? 18) * 0.001 * sr)));
            const relN = Math.max(4, Math.min(Math.floor(len * 0.42), Math.round((c.releaseMs ?? 16) * 0.001 * sr)));
            for (let k = 0; k < len; k++) {
                let env = 1.0;
                if (k < atkN) {
                    env = 0.5 - 0.5 * Math.cos((Math.PI * k) / atkN);
                }
                else if (k >= len - relN) {
                    env = 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / relN);
                }
                const uMid = k / Math.max(1, len - 1);
                env *= 0.93 + 0.11 * Math.sin(Math.PI * uMid);
                const fl = flutter ? flutter[iStart + k] : 1.0;
                const vm = voiceMod > 0.0 && openEnv ? 1.0 - voiceMod + voiceMod * 1.35 * openEnv[iStart + k] : 1.0;
                out[iStart + k] += shaped[k] * targetScale * env * fl * vm;
            }
        }
    }
    return out;
}
