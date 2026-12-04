/**
 * klatt-lf-synth — PCHIP Monotonic Interpolation & Multi-Scale Biomechanical Trajectory Smoother
 */
export function boxBlurPass(src, dst, radius) {
    const n = src.length;
    if (n === 0 || radius <= 0) {
        dst.set(src);
        return;
    }
    const r = Math.min(radius, n - 1);
    const invW = 1.0 / (2 * r + 1);
    let sum = src[0] * (r + 1);
    for (let k = 1; k <= r; k++) {
        sum += src[k];
    }
    dst[0] = sum * invW;
    for (let i = 1; i < n; i++) {
        const outIdx = i - r - 1;
        const inIdx = i + r;
        sum -= src[outIdx < 0 ? 0 : outIdx];
        sum += src[inIdx >= n ? n - 1 : inIdx];
        dst[i] = sum * invW;
    }
}
export function gaussianSmooth3Pass(src, sigmaSamples, scratchA, scratchB) {
    const n = src.length;
    if (n <= 2 || sigmaSamples < 0.5) {
        const out = new Float64Array(n);
        out.set(src);
        return out;
    }
    const r = Math.max(1, Math.round((Math.sqrt(4.0 * sigmaSamples * sigmaSamples + 1.0) - 1.0) * 0.5));
    boxBlurPass(src, scratchA, r);
    boxBlurPass(scratchA, scratchB, r);
    const out = new Float64Array(n);
    boxBlurPass(scratchB, out, r);
    return out;
}
export function pchipEval(ts, ys, numSamples, sr) {
    const m = ts.length;
    const out = new Float64Array(numSamples);
    if (m === 0)
        return out;
    if (m === 1) {
        out.fill(ys[0]);
        return out;
    }
    const h = new Float64Array(m - 1);
    const delta = new Float64Array(m - 1);
    for (let i = 0; i < m - 1; i++) {
        const dt = Math.max(1e-7, ts[i + 1] - ts[i]);
        h[i] = dt;
        delta[i] = (ys[i + 1] - ys[i]) / dt;
    }
    const d = new Float64Array(m);
    if (m === 2) {
        d[0] = delta[0];
        d[1] = delta[0];
    }
    else {
        for (let i = 1; i < m - 1; i++) {
            if (delta[i - 1] * delta[i] <= 0.0) {
                d[i] = 0.0;
            }
            else {
                const w1 = 2.0 * h[i] + h[i - 1];
                const w2 = h[i] + 2.0 * h[i - 1];
                d[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
            }
        }
        let d0 = ((2.0 * h[0] + h[1]) * delta[0] - h[0] * delta[1]) / (h[0] + h[1]);
        if (d0 * delta[0] <= 0.0) {
            d0 = 0.0;
        }
        else if (delta[0] * delta[1] < 0.0 && Math.abs(d0) > Math.abs(3.0 * delta[0])) {
            d0 = 3.0 * delta[0];
        }
        d[0] = d0;
        let dn = ((2.0 * h[m - 2] + h[m - 3]) * delta[m - 2] - h[m - 2] * delta[m - 3]) /
            (h[m - 2] + h[m - 3]);
        if (dn * delta[m - 2] <= 0.0) {
            dn = 0.0;
        }
        else if (delta[m - 2] * delta[m - 3] < 0.0 && Math.abs(dn) > Math.abs(3.0 * delta[m - 2])) {
            dn = 3.0 * delta[m - 2];
        }
        d[m - 1] = dn;
    }
    const invSr = 1.0 / sr;
    let seg = 0;
    const tFirst = ts[0];
    const tLast = ts[m - 1];
    for (let i = 0; i < numSamples; i++) {
        const t = i * invSr;
        if (t <= tFirst) {
            out[i] = ys[0];
            continue;
        }
        if (t >= tLast) {
            out[i] = ys[m - 1];
            continue;
        }
        while (seg < m - 2 && t >= ts[seg + 1]) {
            seg++;
        }
        const hi = h[seg];
        const s = (t - ts[seg]) / hi;
        const s2 = s * s;
        const s3 = s2 * s;
        const h00 = 2.0 * s3 - 3.0 * s2 + 1.0;
        const h10 = s3 - 2.0 * s2 + s;
        const h01 = -2.0 * s3 + 3.0 * s2;
        const h11 = s3 - s2;
        out[i] = h00 * ys[seg] + h10 * hi * d[seg] + h01 * ys[seg + 1] + h11 * hi * d[seg + 1];
    }
    return out;
}
export function buildLandmarkMask(landmarks, numSamples, sr, sigma = 0.015) {
    const mask = new Float64Array(numSamples);
    if (!landmarks || landmarks.length === 0)
        return mask;
    const inv2Sig2 = 0.5 / (sigma * sigma);
    const halfWin = Math.ceil(sigma * 3.6 * sr);
    const invSr = 1.0 / sr;
    for (let k = 0; k < landmarks.length; k++) {
        const tLm = landmarks[k];
        const center = Math.round(tLm * sr);
        const i0 = Math.max(0, center - halfWin);
        const i1 = Math.min(numSamples - 1, center + halfWin);
        for (let i = i0; i <= i1; i++) {
            const dt = i * invSr - tLm;
            const g = Math.exp(-dt * dt * inv2Sig2);
            if (g > mask[i])
                mask[i] = g;
        }
    }
    return mask;
}
export function makeDualScaleTrack(ts, ys, numSamples, sr, lmMask, fastLandmarks, scratchA, scratchB, mode = 'source') {
    const raw = pchipEval(ts, ys, numSamples, sr);
    if (mode === 'fast') {
        return gaussianSmooth3Pass(raw, 0.0018 * sr, scratchA, scratchB);
    }
    if (mode === 'pitch') {
        return gaussianSmooth3Pass(raw, 0.0215 * sr, scratchA, scratchB);
    }
    if (mode === 'formant') {
        // Crisp tongue/lips biomechanical responsiveness at consonant-vowel loci & Japanese [ɾ] taps
        // while keeping steady vowel interiors silky smooth
        const slow = gaussianSmooth3Pass(raw, 0.0094 * sr, scratchA, scratchB);
        if (!fastLandmarks || !lmMask) {
            return slow;
        }
        const mediumFast = gaussianSmooth3Pass(raw, 0.0038 * sr, scratchA, scratchB);
        for (let i = 0; i < numSamples; i++) {
            const w = 0.66 * lmMask[i];
            slow[i] = slow[i] * (1.0 - w) + mediumFast[i] * w;
        }
        return slow;
    }
    const fastSigma = 0.002 * sr;
    const slowSigma = 0.0108 * sr;
    const slow = gaussianSmooth3Pass(raw, slowSigma, scratchA, scratchB);
    if (!fastLandmarks || !lmMask) {
        return slow;
    }
    const fast = gaussianSmooth3Pass(raw, fastSigma, scratchA, scratchB);
    for (let i = 0; i < numSamples; i++) {
        const w = lmMask[i];
        slow[i] = slow[i] * (1.0 - w) + fast[i] * w;
    }
    return slow;
}
