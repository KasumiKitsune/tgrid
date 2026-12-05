/**
 * klatt-lf-synth/frontends/ipa — Universal Tonal IPA Trajectory & Ground-Truth Compiler (v0.5.0)
 *
 * Implements a two-stage acoustic synthesis architecture:
 *  1. Segmental Duration & Sub-Syllabic Landmark Scheduler (`IpaScheduledItem[]`):
 *     Computes physiologically grounded durations across multi-consonant onset clusters,
 *     prenasalized stops, trills, taps, medials, nuclei (checked 52%, neutral 58%, primary
 *     stress 1.20x, phrase-final 1.18x, length diacritics, and non-linear [0.5x..2.5x] agile
 *     consonant scaling with 0.35x floor), relaxed offglides, and codas.
 *  2. Continuous Klatt-LF Trajectory & Monotonic Ground-Truth Synthesizer:
 *     Integrates `buildIpaProsodyPlan` (5–10 ms dense qTA pitch, Rd, spectral tilt, and creak
 *     sampling with `pitchSmoothSec = 0.0045`), pre-phonatory >= 25 ms silent F0/formant
 *     presetting across lead/pause spans, high-pitch vowel F1 >= 1.065 F0 anti-muffle tracking,
 *     4-way VOT release aerodynamics, ~26 Hz periodic trill tap envelopes, unreleased checked
 *     stop place convergence (`[-p̚, -t̚, -k̚]`), and pressed glottal coda cutoff (`[-ʔ]`).
 */
import { resolveVoiceProfile, } from '../../dsp.js';
import { IPA_VOWEL_TABLE_FEMALE, blendIpaFormants, resolveIpaConsonantSpec, resolveIpaVowelTarget, resolveSyllabicSonorantTarget, } from './acousticMap.js';
import { buildIpaProsodyPlan, chaoLevelToSemitones } from './prosody.js';
import { parseIpaSequence } from './tokenizer.js';
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const cosSmooth = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0.0, 1.0));
/**
 * Overflow-safe C^1 smooth maximum `~ max(a, b)` for high-F0 (`f0 > 260 Hz`)
 * `F1 >= 1.065 * F0` vowel anti-muffle tracking.
 */
const smoothMaxHz = (a, b, k = 0.08) => {
    const m = a > b ? a : b;
    const d = Math.abs(a - b);
    if (k * d > 24.0)
        return m;
    return m + Math.log(1.0 + Math.exp(-k * d)) / k;
};
const LAX_SHORT_VOWELS = new Set(['ə', 'ɚ', 'ɪ', 'ʏ', 'ʊ', 'ɐ']);
const TENSE_CLOSE_OFFGLIDES = new Set(['i', 'y', 'u', 'ɯ', 'ɯᵝ', 'ɨ', 'ʉ', 'j', 'ɥ', 'w']);
const SIBILANT_BASES = new Set(['s', 'z', 'ʃ', 'ʒ', 'ʂ', 'ʐ', 'ɕ', 'ʑ']);
const PRENASAL_BASES = new Set(['ᵐb', 'ⁿd', 'ᵑɡ', 'ᵑg', 'mb', 'nd', 'ŋɡ']);
function glideSegToVowelTarget(seg, voice, vtScale, followingFormants) {
    if (seg.category === 'vowel' || Object.hasOwn(IPA_VOWEL_TABLE_FEMALE, seg.base)) {
        return { target: resolveIpaVowelTarget(seg, voice, vtScale), wLat: 0.0 };
    }
    if (seg.base === 'j') {
        return {
            target: resolveIpaVowelTarget({ ...seg, base: 'i', category: 'vowel' }, voice, vtScale),
            wLat: 0.0,
        };
    }
    if (seg.base === 'ɥ') {
        const yBase = resolveIpaVowelTarget({ ...seg, base: 'y', category: 'vowel' }, voice, vtScale);
        const yuSpec = resolveIpaConsonantSpec(seg, voice, vtScale);
        return {
            target: {
                ...yBase,
                formants: yuSpec.locus,
            },
            wLat: 0.0,
        };
    }
    if (seg.base === 'w') {
        return {
            target: resolveIpaVowelTarget({ ...seg, base: 'u', category: 'vowel' }, voice, vtScale),
            wLat: 0.0,
        };
    }
    const cSpec = resolveIpaConsonantSpec(seg, voice, vtScale, followingFormants);
    const profile = resolveVoiceProfile(voice);
    const bwG = profile.gender === 'male' ? 0.91 : 1.0;
    return {
        target: {
            formants: cSpec.locus,
            bandwidths: [
                74 * bwG * profile.bwScale[0],
                102 * bwG * profile.bwScale[1],
                148 * bwG * profile.bwScale[2],
                218 * bwG * profile.bwScale[3],
            ],
            wNas: cSpec.wNas,
            nasZeroHz: cSpec.nasZeroHz,
            rdDelta: cSpec.onsetRdDelta,
            ahMin: seg.modifiers.voiceless ? 0.58 : 0.0,
            creakMin: seg.modifiers.creaky ? 0.55 : 0.0,
            durationMul: seg.modifiers.lengthMul,
        },
        wLat: cSpec.wLat,
    };
}
function mapToneToSummaryInt(tok) {
    if (tok.tone.kind === 'neutral')
        return 5;
    const t = tok.tone.sandhiTargets ?? tok.tone.targets;
    if (t.length === 0)
        return 0;
    if (tok.tone.isChecked)
        return 4;
    const first = t[0];
    const last = t[t.length - 1];
    if (t.length >= 3 && t[1] < Math.min(first, last) - 0.3)
        return 3;
    if (Math.abs(last - first) <= 0.45) {
        return first >= 4.0 ? 1 : first <= 2.2 ? 3 : 1;
    }
    return last > first ? 2 : 4;
}
function computeDeterministicSeed(tokens) {
    let h = 2166136261;
    for (const tok of tokens) {
        const s = tok.kind === 'syllable' ? tok.ipa || tok.raw : tok.raw;
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        h ^= 0x20;
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}
function interpolateProsodySamples(samples, t) {
    const n = samples.length;
    const first = samples[0];
    if (n === 1 || t <= first.t)
        return first;
    const last = samples[n - 1];
    if (t >= last.t)
        return last;
    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].t <= t)
            lo = mid;
        else
            hi = mid;
    }
    const s0 = samples[lo];
    const s1 = samples[hi];
    const dt = Math.max(1e-6, s1.t - s0.t);
    const u = clamp((t - s0.t) / dt, 0.0, 1.0);
    return {
        t,
        f0Hz: s0.f0Hz + (s1.f0Hz - s0.f0Hz) * u,
        semitones: s0.semitones + (s1.semitones - s0.semitones) * u,
        rdDelta: s0.rdDelta + (s1.rdDelta - s0.rdDelta) * u,
        tiltDb: s0.tiltDb + (s1.tiltDb - s0.tiltDb) * u,
        creak: s0.creak + (s1.creak - s0.creak) * u,
    };
}
export function compileIpaFromTokens(tokens, overrides = {}) {
    const activeSylTokens = tokens.filter((t) => t.kind === 'syllable');
    if (tokens.length === 0 || activeSylTokens.length === 0) {
        throw new Error('Cannot compile IPA utterance: no valid syllable tokens provided.');
    }
    const profile = resolveVoiceProfile(overrides.voice);
    const voice = profile.id;
    const baseF0 = typeof overrides.f0 === 'number' && Number.isFinite(overrides.f0) && overrides.f0 > 0
        ? clamp(overrides.f0, 48.0, 960.0)
        : (profile.gender === 'male' ? 132.0 : 225.0) * profile.f0Scale;
    const vtScale = clamp(typeof overrides.vtScale === 'number' && Number.isFinite(overrides.vtScale)
        ? overrides.vtScale
        : 1.0, 0.72, 1.35);
    const planVtScale = voice === 'female' || voice === 'male'
        ? vtScale
        : clamp(vtScale / profile.highFormantScale, 0.75, 1.30);
    const speed = clamp(typeof overrides.speed === 'number' && Number.isFinite(overrides.speed)
        ? overrides.speed
        : 1.0, 0.5, 2.5);
    const rdBias = clamp(typeof overrides.rdBias === 'number' && Number.isFinite(overrides.rdBias)
        ? overrides.rdBias
        : 0.0, -0.45, 0.75);
    const toneRangeSt = typeof overrides.toneRangeSt === 'number' && Number.isFinite(overrides.toneRangeSt)
        ? clamp(overrides.toneRangeSt, 3.0, 20.0)
        : 11.0;
    const useDeclination = overrides.declination !== false;
    const baseRd = profile.gender === 'male' ? 0.90 : 0.96;
    const defaultBw = profile.gender === 'male'
        ? [
            68 * profile.bwScale[0],
            92 * profile.bwScale[1],
            136 * profile.bwScale[2],
            200 * profile.bwScale[3],
        ]
        : [
            74 * profile.bwScale[0],
            102 * profile.bwScale[1],
            148 * profile.bwScale[2],
            220 * profile.bwScale[3],
        ];
    // Non-linear agile consonant timing with strict 0.35x floor across [0.5x..2.5x]
    const consSpeedMul = speed >= 1.0
        ? Math.max(0.35, Math.pow(speed, -0.68))
        : Math.min(1.65, Math.pow(speed, -0.58));
    const votSpeedMul = speed >= 1.0
        ? Math.max(0.42, Math.pow(speed, -0.50))
        : Math.min(1.45, Math.pow(speed, -0.45));
    const vowelSpeedMul = 1.0 / speed;
    const seed = overrides.seed !== undefined
        ? overrides.seed | 0
        : computeDeterministicSeed(tokens);
    // =========================================================================
    // STAGE 1: Segmental Duration Calculation & Schedule Construction
    // =========================================================================
    const leadSil = clamp(0.065 / Math.pow(speed, 0.55), 0.038, 0.095);
    const tailSil = clamp(0.075 / Math.pow(speed, 0.55), 0.042, 0.110);
    let cursor = leadSil;
    const planned = [];
    const schedule = [];
    // Pre-compute phrase syllable counts & positions for multi-syllable (phraseSylCount >= 3) rhythm elasticity
    const phrasePosByTokenIdx = new Map();
    {
        let runIndices = [];
        const flushRun = (endsWithQuestion) => {
            const cnt = runIndices.length;
            for (let k = 0; k < cnt; k++) {
                phrasePosByTokenIdx.set(runIndices[k], {
                    phraseSylCount: cnt,
                    sylIdxInPhrase: k,
                    endsWithQuestion,
                });
            }
            runIndices = [];
        };
        for (let i = 0; i < tokens.length; i++) {
            const tk = tokens[i];
            if (tk.kind === 'pause') {
                flushRun(tk.boundary === 'question');
            }
            else {
                runIndices.push(i);
            }
        }
        flushRun(false);
    }
    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
        const tok = tokens[tIdx];
        if (tok.kind === 'pause') {
            const rawPause = Number.isFinite(tok.durationSec) && tok.durationSec > 0
                ? tok.durationSec
                : tok.boundary === 'minor'
                    ? 0.095
                    : 0.22;
            const pauseDur = Math.max(0.046, rawPause / Math.pow(speed, 0.72));
            const pItem = {
                kind: 'pause',
                tokenIndex: tIdx,
                token: tok,
                tStart: cursor,
                tEnd: cursor + pauseDur,
            };
            planned.push(pItem);
            schedule.push({
                tokenIndex: tIdx,
                token: tok,
                tStart: pItem.tStart,
                tEnd: pItem.tEnd,
            });
            cursor += pauseDur;
            continue;
        }
        const nextTok = tokens[tIdx + 1];
        const isPhraseFinal = !nextTok || nextTok.kind === 'pause';
        const lastCoda = tok.coda.length > 0 ? tok.coda[tok.coda.length - 1] : null;
        const isGlottalCoda = Boolean(lastCoda && lastCoda.base === 'ʔ');
        const isUnreleasedStopCoda = Boolean(lastCoda &&
            lastCoda.category === 'stop' &&
            lastCoda.base !== 'ʔ' &&
            (lastCoda.modifiers.unreleased || tok.tone.isChecked));
        const isChecked = Boolean(tok.tone.isChecked || isGlottalCoda || isUnreleasedStopCoda);
        const isNeutral = tok.tone.kind === 'neutral';
        // 1a. Resolve nucleus & medial/offglide targets
        const isSyllabicCons = tok.nucleus.category !== 'vowel' &&
            !Object.hasOwn(IPA_VOWEL_TABLE_FEMALE, tok.nucleus.base);
        const nucResolved = isSyllabicCons
            ? resolveSyllabicSonorantTarget(tok.nucleus, voice, vtScale)
            : { ...resolveIpaVowelTarget(tok.nucleus, voice, vtScale), wLat: 0.0 };
        const medialResolved = tok.medial.map((mSeg) => glideSegToVowelTarget(mSeg, voice, vtScale, nucResolved.formants));
        const offglideResolved = [];
        let prevVocForm = nucResolved.formants;
        for (const oSeg of tok.offglide) {
            const rawOff = glideSegToVowelTarget(oSeg, voice, vtScale, prevVocForm);
            // Automatic 30% laxing interpolation on tense close offglide targets [i, u, y]
            const relaxedForm = TENSE_CLOSE_OFFGLIDES.has(oSeg.base)
                ? blendIpaFormants(rawOff.target.formants, prevVocForm, 0.30)
                : rawOff.target.formants;
            const adjTarget = {
                ...rawOff.target,
                formants: relaxedForm,
            };
            offglideResolved.push({ target: adjTarget, wLat: rawOff.wLat });
            prevVocForm = relaxedForm;
        }
        const firstVocalicFormants = medialResolved.length > 0
            ? medialResolved[0].target.formants
            : nucResolved.formants;
        const lastVocalicFormants = offglideResolved.length > 0
            ? offglideResolved[offglideResolved.length - 1].target.formants
            : nucResolved.formants;
        // 1b. Plan onset consonant cluster
        const clusterScale = tok.onset.length >= 3 ? 0.68 : tok.onset.length === 2 ? 0.78 : 1.0;
        const effConsScale = Math.max(0.35, consSpeedMul * clusterScale);
        const onsetSpecs = new Array(tok.onset.length);
        let lookaheadForm = firstVocalicFormants;
        for (let k = tok.onset.length - 1; k >= 0; k--) {
            const sp = resolveIpaConsonantSpec(tok.onset[k], voice, vtScale, lookaheadForm);
            onsetSpecs[k] = sp;
            if (sp.locusWeight > 0.05) {
                lookaheadForm = sp.locus;
            }
        }
        const onsetItems = [];
        let onsetTotalDur = 0.0;
        for (let k = 0; k < tok.onset.length; k++) {
            const cSeg = tok.onset[k];
            const sp = onsetSpecs[k];
            const prevSeg = k > 0 ? tok.onset[k - 1] : null;
            const postSibilantUnasp = Boolean(prevSeg && SIBILANT_BASES.has(prevSeg.base)) &&
                !cSeg.modifiers.aspirated &&
                !sp.voiced;
            let closureDur = 0.0;
            let prenasalDur = 0.0;
            let burstDur = 0.0;
            let fricDur = 0.0;
            let votDur = 0.0;
            let durSec = 0.0;
            if (sp.category === 'stop') {
                if (sp.base === 'ʔ') {
                    closureDur = Math.max(0.018, sp.closureSec * effConsScale * 0.78);
                    durSec = closureDur;
                }
                else {
                    const totalClos = Math.max(0.35 * sp.closureSec, sp.closureSec * effConsScale);
                    const isPrenasal = PRENASAL_BASES.has(cSeg.base) || (sp.voiced && sp.wNas >= 0.55);
                    if (isPrenasal) {
                        prenasalDur = totalClos * 0.56;
                        closureDur = totalClos * 0.44;
                    }
                    else {
                        closureDur = totalClos;
                    }
                    burstDur = sp.burstSec;
                    const rawVot = postSibilantUnasp ? Math.min(sp.votSec, 0.012) : sp.votSec;
                    votDur =
                        rawVot > 0.0
                            ? Math.max(0.35 * rawVot, rawVot * votSpeedMul * (tok.onset.length > 1 ? 0.88 : 1.0))
                            : 0.0;
                    durSec = prenasalDur + closureDur + burstDur + votDur;
                }
            }
            else if (sp.category === 'affricate') {
                closureDur = Math.max(0.35 * sp.closureSec, sp.closureSec * effConsScale);
                burstDur = sp.burstSec;
                fricDur = Math.max(0.35 * sp.fricSec, sp.fricSec * effConsScale);
                votDur =
                    sp.votSec > 0.0
                        ? Math.max(0.35 * sp.votSec, sp.votSec * votSpeedMul)
                        : 0.0;
                durSec = closureDur + fricDur + votDur;
            }
            else if (sp.category === 'fricative') {
                fricDur =
                    sp.base === 'ɦ'
                        ? clamp(sp.fricSec * effConsScale, 0.036, 0.055)
                        : Math.max(0.35 * sp.fricSec, sp.fricSec * effConsScale);
                durSec = fricDur;
            }
            else if (sp.category === 'trill') {
                // Guarantee 3 crisp alveolar taps (~96-112 ms at normal speed)
                const minTrill = speed <= 1.15
                    ? 0.098
                    : Math.max(0.35 * sp.holdSec, 2.0 / Math.max(22.0, sp.trillRateHz || 28.0));
                durSec = Math.max(minTrill, sp.holdSec * Math.max(0.55, effConsScale));
            }
            else if (sp.category === 'tap') {
                durSec = clamp(sp.holdSec * clamp(consSpeedMul, 0.72, 1.15), 0.020, 0.032);
            }
            else {
                const rawHold = Math.max(0.35 * sp.holdSec, sp.holdSec * effConsScale);
                durSec = sp.base === 'ɥ' && speed <= 1.05 ? Math.max(0.058, rawHold) : rawHold;
            }
            onsetItems.push({
                seg: cSeg,
                spec: sp,
                durSec,
                closureDur,
                prenasalDur,
                burstDur,
                fricDur,
                votDur,
            });
            onsetTotalDur += durSec;
        }
        // 1c. Plan vocalic rhyme (medial + nucleus + offglide)
        const baseNucSec = isSyllabicCons
            ? 0.162
            : LAX_SHORT_VOWELS.has(tok.nucleus.base)
                ? 0.148
                : 0.176;
        const hasLabiopalatalMedial = tok.medial.some((m) => m.base === 'ɥ');
        const medialBaseAdd = hasLabiopalatalMedial ? 0.048 : 0.0;
        const offglideBaseAdd = tok.offglide.length === 0
            ? 0.0
            : tok.offglide.length === 1
                ? 0.044
                : 0.068;
        let rawVocalicSec = (baseNucSec + medialBaseAdd + offglideBaseAdd) * nucResolved.durationMul;
        if (isChecked) {
            rawVocalicSec *= 0.52; // Checked rhyme shortened to 52% (within 48%–56%)
        }
        else if (isNeutral) {
            rawVocalicSec *= 0.58; // Neutral tone shortened to 58%
        }
        if (tok.stress === 1) {
            rawVocalicSec *= 1.20; // Primary stress 1.20x
        }
        else if (tok.stress === 2) {
            rawVocalicSec *= 1.06;
        }
        if (isPhraseFinal) {
            rawVocalicSec *= isChecked ? 1.06 : isNeutral ? 1.05 : 1.18; // Phrase-final 1.18x
        }
        else {
            const pMeta = phrasePosByTokenIdx.get(tIdx);
            if (pMeta &&
                pMeta.phraseSylCount >= 3 &&
                tok.stress === 0 &&
                !isChecked &&
                !isNeutral) {
                // Disyllabic foot micro-elasticity (±8%) on unstressed non-final syllables in 3+ syllable phrases
                const idxInPhr = pMeta.sylIdxInPhrase;
                const nPhr = pMeta.phraseSylCount;
                const isPenultimateWeak = idxInPhr === nPhr - 2 && nPhr >= 4;
                const footElasticMul = isPenultimateWeak
                    ? 0.92
                    : idxInPhr === 0
                        ? 1.05
                        : idxInPhr % 2 === 1
                            ? 1.07
                            : 0.93;
                rawVocalicSec *= footElasticMul;
            }
        }
        const minVocalicSec = isChecked ? 0.036 : isNeutral ? 0.040 : 0.046;
        const totalVocalicDur = Math.max(minVocalicSec, rawVocalicSec * vowelSpeedMul);
        const vocalicNodes = [];
        let remVocDur = totalVocalicDur;
        if (medialResolved.length > 0) {
            const medShare = clamp((hasLabiopalatalMedial ? 0.30 : 0.22) * medialResolved.length, 0.18, 0.42);
            const minMedTotal = hasLabiopalatalMedial && !isChecked
                ? Math.min(totalVocalicDur * 0.45, Math.max(0.059 * vowelSpeedMul, 0.059))
                : 0.0;
            const medTotal = Math.max(minMedTotal, totalVocalicDur * medShare);
            const perMed = medTotal / medialResolved.length;
            for (let m = 0; m < medialResolved.length; m++) {
                vocalicNodes.push({
                    seg: tok.medial[m],
                    target: medialResolved[m].target,
                    wLat: medialResolved[m].wLat,
                    isSyllabicConsonant: false,
                    role: 'medial',
                    durSec: perMed,
                });
            }
            remVocDur -= medTotal;
        }
        if (offglideResolved.length > 0) {
            const nucDur = remVocDur * 0.54;
            const offTotal = remVocDur - nucDur;
            vocalicNodes.push({
                seg: tok.nucleus,
                target: nucResolved,
                wLat: nucResolved.wLat,
                isSyllabicConsonant: isSyllabicCons,
                role: isSyllabicCons ? 'syllabic_consonant' : 'vowel',
                durSec: nucDur,
            });
            const perOff = offTotal / offglideResolved.length;
            for (let o = 0; o < offglideResolved.length; o++) {
                vocalicNodes.push({
                    seg: tok.offglide[o],
                    target: offglideResolved[o].target,
                    wLat: offglideResolved[o].wLat,
                    isSyllabicConsonant: false,
                    role: 'offglide',
                    durSec: perOff,
                });
            }
        }
        else {
            vocalicNodes.push({
                seg: tok.nucleus,
                target: nucResolved,
                wLat: nucResolved.wLat,
                isSyllabicConsonant: isSyllabicCons,
                role: isSyllabicCons ? 'syllabic_consonant' : 'vowel',
                durSec: remVocDur,
            });
        }
        // 1d. Plan coda segments
        const codaClusterScale = tok.coda.length >= 2 ? 0.78 : 1.0;
        const codaItems = [];
        let codaTotalDur = 0.0;
        let voicedCodaExtDur = 0.0;
        let allPrevCodaVoiced = true;
        for (let k = 0; k < tok.coda.length; k++) {
            const cSeg = tok.coda[k];
            const sp = resolveIpaConsonantSpec(cSeg, voice, vtScale, lastVocalicFormants);
            const isLastCoda = k === tok.coda.length - 1;
            const isGlot = sp.base === 'ʔ';
            const isUnrelStop = sp.category === 'stop' &&
                !isGlot &&
                (cSeg.modifiers.unreleased || (isLastCoda && tok.tone.isChecked));
            let durSec = 0.0;
            if (isGlot) {
                durSec = Math.max(0.022, 0.038 * Math.max(0.45, consSpeedMul));
            }
            else if (isUnrelStop) {
                durSec = Math.max(0.024, 0.044 * Math.max(0.45, consSpeedMul));
            }
            else if (sp.category === 'nasal' || sp.category === 'liquid' || sp.category === 'glide') {
                const baseHold = Math.max(0.062, sp.holdSec);
                const prosMul = isChecked ? 0.62 : isNeutral ? 0.68 : isPhraseFinal ? 1.12 : 1.0;
                durSec = Math.max(0.35 * baseHold, baseHold * prosMul * consSpeedMul * codaClusterScale);
            }
            else if (sp.category === 'trill') {
                const minTrill = speed <= 1.15
                    ? 0.096
                    : Math.max(0.35 * sp.holdSec, 2.0 / Math.max(22.0, sp.trillRateHz || 28.0));
                durSec = Math.max(minTrill, sp.holdSec * Math.max(0.55, consSpeedMul));
            }
            else if (sp.category === 'tap') {
                durSec = clamp(sp.holdSec * clamp(consSpeedMul, 0.72, 1.15), 0.020, 0.032);
            }
            else if (sp.category === 'stop') {
                const clos = Math.max(0.022, sp.closureSec * 0.85 * consSpeedMul * codaClusterScale);
                durSec = clos + sp.burstSec + 0.012;
            }
            else if (sp.category === 'affricate') {
                const clos = Math.max(0.020, sp.closureSec * 0.80 * consSpeedMul * codaClusterScale);
                const fric = Math.max(0.022, sp.fricSec * 0.82 * consSpeedMul * codaClusterScale);
                durSec = clos + fric;
            }
            else {
                durSec = Math.max(0.35 * sp.fricSec, sp.fricSec * 0.82 * consSpeedMul * codaClusterScale);
            }
            if (allPrevCodaVoiced && sp.voiced && !isUnrelStop && !isGlot) {
                voicedCodaExtDur += durSec;
            }
            else {
                allPrevCodaVoiced = false;
            }
            codaItems.push({
                seg: cSeg,
                spec: sp,
                durSec,
                isUnreleasedStop: isUnrelStop,
                isGlottalStop: isGlot,
            });
            codaTotalDur += durSec;
        }
        const tStart = cursor;
        const tNucleusStart = tStart + onsetTotalDur;
        const tVocalicEnd = tNucleusStart + totalVocalicDur;
        const tVoicedEnd = tVocalicEnd + voicedCodaExtDur;
        const tEnd = tVocalicEnd + codaTotalDur;
        const lastOnset = onsetItems.length > 0 ? onsetItems[onsetItems.length - 1] : null;
        const firstOnset = onsetItems.length > 0 ? onsetItems[0] : null;
        const prepFormants = firstOnset && firstOnset.spec.locusWeight > 0.05
            ? blendIpaFormants(firstVocalicFormants, firstOnset.spec.locus, firstOnset.spec.locusWeight)
            : firstVocalicFormants;
        const onsetF0PerturbSt = lastOnset ? lastOnset.spec.f0PerturbSt : 0.0;
        const pSyl = {
            kind: 'syllable',
            tokenIndex: tIdx,
            token: tok,
            tStart,
            tNucleusStart,
            tVocalicEnd,
            tVoicedEnd,
            tEnd,
            isPhraseFinal,
            isChecked,
            isNeutral,
            onsetItems,
            vocalicNodes,
            codaItems,
            prepFormants,
            onsetF0PerturbSt,
        };
        planned.push(pSyl);
        schedule.push({
            tokenIndex: tIdx,
            token: tok,
            tStart,
            tEnd,
            tNucleusStart,
        });
        cursor = tEnd;
    }
    const totalDuration = cursor + tailSil;
    // =========================================================================
    // STAGE 2: Prosody Plan Evaluation & Continuous Klatt-LF Knot Compilation
    // =========================================================================
    const prosody = buildIpaProsodyPlan(schedule, {
        f0Ref: baseF0,
        toneRangeSt: overrides.toneRangeSt,
        declination: overrides.declination,
        sandhiMode: overrides.sandhiMode,
    });
    const spanByTokenIndex = new Map();
    for (const sp of prosody.spans) {
        spanByTokenIndex.set(sp.tokenIndex, sp);
    }
    const totalSylCount = activeSylTokens.length;
    let seenSylCounter = 0;
    const evalProsodyForSyllable = (pSyl, sylSeqIdx, t) => {
        const span = spanByTokenIndex.get(pSyl.tokenIndex);
        const ampMul = span ? clamp(span.amplitudeMul, 0.65, 1.25) : pSyl.token.stress === 1 ? 1.08 : 1.0;
        // When Track 1 provides dense qTA samples (> 2 samples per span), use them directly
        if (span && span.samples.length > 2) {
            const samp = interpolateProsodySamples(span.samples, t);
            return {
                f0Hz: clamp(samp.f0Hz, 45.0, 980.0),
                semitones: samp.semitones,
                rdDelta: samp.rdDelta,
                tiltDb: samp.tiltDb,
                creak: samp.creak,
                ampMul,
            };
        }
        // Fallback smooth contour synthesis when running against the 2-point prosody stub
        const tok = pSyl.token;
        const targets = tok.tone.sandhiTargets ?? tok.tone.targets;
        const vStart = pSyl.tNucleusStart;
        const vSpan = Math.max(0.018, pSyl.tVoicedEnd - vStart);
        const u = clamp((t - vStart) / vSpan, 0.0, 1.0);
        let st = 0.0;
        if (targets.length >= 3) {
            const st0 = chaoLevelToSemitones(targets[0], toneRangeSt);
            const st1 = chaoLevelToSemitones(targets[1], toneRangeSt);
            const st2 = chaoLevelToSemitones(targets[targets.length - 1], toneRangeSt);
            const pivot = 0.46;
            if (u <= pivot) {
                st = st0 + (st1 - st0) * cosSmooth(u / pivot);
            }
            else {
                st = st1 + (st2 - st1) * cosSmooth((u - pivot) / (1.0 - pivot));
            }
        }
        else if (targets.length === 2) {
            const st0 = chaoLevelToSemitones(targets[0], toneRangeSt);
            const st1 = chaoLevelToSemitones(targets[1], toneRangeSt);
            st = st0 + (st1 - st0) * cosSmooth(u);
        }
        else if (targets.length === 1) {
            st = chaoLevelToSemitones(targets[0], toneRangeSt);
        }
        else if (span && span.samples.length >= 1) {
            const s = interpolateProsodySamples(span.samples, t);
            st = s.semitones;
        }
        else {
            st = tok.stress === 1 ? 1.8 - 1.2 * u : -0.4 - 0.8 * u;
        }
        if (useDeclination && totalSylCount > 1) {
            const prog = (sylSeqIdx + u) / totalSylCount;
            st -= 1.35 * prog;
        }
        const f0Hz = clamp(baseF0 * Math.pow(2.0, st / 12.0), 48.0, 960.0);
        // Dynamic spectral tilt & voice-quality covariation
        let tiltDb = 0.0;
        if (pSyl.isNeutral) {
            tiltDb = 2.8 + 1.2 * u;
        }
        else if (tok.stress === 1 || st > 2.2) {
            tiltDb = -1.4 - 0.35 * clamp((st - 1.5) / 3.5, 0.0, 1.0);
        }
        else if (st < -2.2) {
            tiltDb = 1.0 + 0.5 * clamp((-st - 2.2) / 3.0, 0.0, 1.0);
        }
        if (pSyl.isPhraseFinal && u > 0.74 && !pSyl.isChecked) {
            const uTail = (u - 0.74) / 0.26;
            tiltDb = tiltDb * (1.0 - cosSmooth(uTail)) + 3.6 * cosSmooth(uTail);
        }
        const lowCreak = st < -3.6 ? 0.24 * clamp((-st - 3.6) / 2.2, 0.0, 1.0) * Math.sin(Math.PI * u) : 0.0;
        const rdDelta = pSyl.isNeutral
            ? 0.08
            : st > 2.5
                ? -0.04
                : st < -3.0
                    ? 0.05
                    : 0.0;
        return {
            f0Hz,
            semitones: st,
            rdDelta,
            tiltDb,
            creak: lowCreak,
            ampMul,
        };
    };
    const knots = [];
    const landmarks = [];
    const stopClosures = [];
    const consonants = [];
    const rawSyllablesGT = [];
    const phonesGT = [];
    const eventsGT = [];
    const guideSegments = [];
    const pushKnot = (rawT, props) => {
        const minT = knots.length > 0 ? knots[knots.length - 1].t + 1e-4 : 0.0;
        const t = knots.length > 0 && rawT < minT ? minT : Math.max(0.0, rawT);
        const bw = props.bandwidths ?? defaultBw;
        knots.push({
            t,
            f0: clamp(props.f0, 45.0, 980.0),
            av: clamp(props.av ?? 0.0, 0.0, 1.15),
            rd: clamp((props.rd ?? baseRd) + profile.rdOffset + rdBias, 0.52, 2.45),
            ah: clamp(props.ah ?? 0.0, 0.0, 1.15),
            tiltDb: clamp(props.tiltDb ?? 0.0, -5.0, 10.0),
            wNas: clamp(props.wNas ?? 0.0, 0.0, 1.0),
            nasZeroHz: props.nasZeroHz ?? 1480,
            wLat: clamp(props.wLat ?? 0.0, 0.0, 1.0),
            voicedStop: clamp(props.voicedStop ?? 0.0, 0.0, 1.0),
            creak: clamp(props.creak ?? 0.0, 0.0, 1.0),
            f1: props.formants[0],
            f2: props.formants[1],
            f3: props.formants[2],
            f4: props.formants[3],
            bw1: bw[0],
            bw2: bw[1],
            bw3: bw[2],
            bw4: bw[3],
        });
    };
    const addPhone = (xmin, xmax, text, role) => {
        const start = phonesGT.length > 0 ? phonesGT[phonesGT.length - 1].xmax : xmin;
        const end = Math.max(start + 1e-4, xmax);
        phonesGT.push({ xmin: start, xmax: end, text, role });
    };
    const addEvent = (t, kind, label) => {
        eventsGT.push({ t: clamp(t, 0.0, totalDuration), kind, label });
    };
    const applyVowelHighPitchF1Guard = (formants, f0Hz, avVal) => {
        if (f0Hz > 260.0 && avVal > 0.04) {
            const f1Floor = 1.065 * f0Hz;
            const f1Safe = Math.min(formants[1] - 180.0, smoothMaxHz(formants[0], f1Floor, 0.08));
            return [f1Safe, formants[1], formants[2], formants[3]];
        }
        return formants;
    };
    const findNextPlannedSyllable = (fromIdx) => {
        let seq = 0;
        for (let i = 0; i < planned.length; i++) {
            const it = planned[i];
            if (it.kind === 'syllable') {
                if (i >= fromIdx)
                    return { syl: it, seqIdx: seq };
                seq++;
            }
        }
        return null;
    };
    // Pre-position silent F0 & vocal-tract formants >= 25 ms before first syllable onset (zero scoop!)
    const firstSylEntry = findNextPlannedSyllable(0);
    const firstPrepPros = evalProsodyForSyllable(firstSylEntry.syl, 0, firstSylEntry.syl.tNucleusStart);
    const firstOnsetF0 = clamp(firstPrepPros.f0Hz * Math.pow(2.0, firstSylEntry.syl.onsetF0PerturbSt / 12.0), 48.0, 960.0);
    pushKnot(0.0, {
        f0: firstOnsetF0,
        av: 0.0,
        ah: 0.0,
        rd: 1.25,
        tiltDb: firstPrepPros.tiltDb,
        formants: firstSylEntry.syl.prepFormants,
    });
    const tPreLead = Math.max(0.004, leadSil - Math.max(0.028, leadSil * 0.55));
    pushKnot(tPreLead, {
        f0: firstOnsetF0,
        av: 0.0,
        ah: 0.0,
        rd: 1.18,
        tiltDb: firstPrepPros.tiltDb,
        formants: firstSylEntry.syl.prepFormants,
    });
    pushKnot(leadSil - 0.002, {
        f0: firstOnsetF0,
        av: 0.0,
        ah: 0.0,
        rd: 1.12,
        tiltDb: firstPrepPros.tiltDb,
        formants: firstSylEntry.syl.prepFormants,
    });
    addPhone(0.0, leadSil, '', 'silence');
    let prevExitF0 = firstOnsetF0;
    let prevExitFormants = firstSylEntry.syl.prepFormants;
    let prevEndedVoiced = false;
    const pushConsonantTurbulence = (kind, manner, start, end, spec, ampRel, extra = {}) => {
        if (end - start < 0.002 || ampRel <= 1e-4)
            return;
        consonants.push({
            kind,
            manner,
            start,
            end,
            useJetModel: kind === 'burst' ? false : spec.useJetModel,
            bpLow: spec.bpLow,
            bpHigh: spec.bpHigh,
            ...(spec.zeroHz !== undefined ? { zeroHz: spec.zeroHz } : {}),
            peak1: spec.peak1,
            peak2: spec.peak2,
            bw1: spec.bw1,
            bw2: spec.bw2,
            w1: spec.w1,
            w2: spec.w2,
            jetMix: spec.jetMix,
            ...(spec.jetLow !== undefined ? { jetLow: spec.jetLow } : {}),
            ...(spec.jetShelfDb !== undefined ? { jetShelfDb: spec.jetShelfDb } : {}),
            ...(spec.earDipDb !== undefined ? { earDipDb: spec.earDipDb } : {}),
            hpStages: spec.hpStages,
            lpStages: spec.lpStages,
            softLpHz: spec.softLpHz,
            stepMix: spec.stepMix,
            ampRel,
            voiceMod: spec.voiceMod,
            ...extra,
        });
    };
    const emitTrillTrajectory = (t0, t1, spec, nextTargetForm, evalF0At) => {
        const dur = Math.max(0.036, t1 - t0);
        // Fixed 3 crisp tongue-tip contacts (~28 Hz) for alveolar [r] at normal durations; 2-3 for [ʀ, ʙ]
        const nTaps = spec.base === 'r' ? (dur >= 0.076 ? 3 : 2) : dur >= 0.092 ? 3 : 2;
        const closDur = clamp(0.012 * (dur / 0.104), 0.0085, 0.0125);
        const openTotal = Math.max(0.016, dur - nTaps * closDur);
        const leadOpen = nTaps === 3 ? openTotal * 0.16 : openTotal * 0.22;
        const tailOpen = nTaps === 3 ? openTotal * 0.18 : openTotal * 0.26;
        const interOpen = nTaps > 1 ? (openTotal - leadOpen - tailOpen) / (nTaps - 1) : 0.0;
        const openF1 = Math.max(spec.locus[0] + 125.0, 0.35 * spec.locus[0] + 0.65 * nextTargetForm[0]);
        const openForm = [
            openF1,
            0.62 * spec.locus[1] + 0.38 * nextTargetForm[1],
            0.75 * spec.locus[2] + 0.25 * nextTargetForm[2],
            spec.locus[3],
        ];
        const closForm = [
            Math.max(220.0, spec.locus[0] - 45.0),
            spec.locus[1],
            spec.locus[2],
            spec.locus[3],
        ];
        landmarks.push(t0);
        // Initial voiced open phase before Tap 1 so vocal folds sustain full vibration (av ~ 0.78-0.82)
        const tLeadMid = t0 + Math.max(0.002, 0.5 * leadOpen);
        const pLead = evalF0At(tLeadMid);
        pushKnot(tLeadMid, {
            f0: pLead.f0Hz,
            av: 0.79 * pLead.ampMul,
            ah: 0.0,
            rd: baseRd + spec.onsetRdDelta,
            tiltDb: pLead.tiltDb,
            voicedStop: 0.0,
            formants: openForm,
        });
        let cur = t0 + leadOpen;
        // Deep, crisp contact valleys (voicedStop = 0.06, NOT [d]-like heavy voice-bar!) so 3 tongue rolls pop cleanly
        const vStopVal = 0.06;
        for (let k = 0; k < nTaps; k++) {
            const cStart = cur;
            const cEnd = Math.min(t1 - 0.004, cStart + closDur);
            const cMid = 0.5 * (cStart + cEnd);
            stopClosures.push({ start: cStart, end: cEnd });
            landmarks.push(cStart, cMid, cEnd);
            const pClos = evalF0At(cMid);
            pushKnot(cMid, {
                f0: pClos.f0Hz,
                av: 0.76 * pClos.ampMul,
                ah: 0.0,
                rd: baseRd - 0.02,
                tiltDb: pClos.tiltDb + 0.6,
                voicedStop: vStopVal,
                formants: closForm,
            });
            const openSpan = k < nTaps - 1 ? interOpen : tailOpen;
            const tOpenMid = cEnd + Math.max(0.002, 0.52 * openSpan);
            const pOpen = evalF0At(tOpenMid);
            const outForm = k === nTaps - 1
                ? blendIpaFormants(openForm, nextTargetForm, 0.58)
                : blendIpaFormants(openForm, nextTargetForm, 0.35);
            pushKnot(Math.min(t1 - 0.0008, tOpenMid), {
                f0: pOpen.f0Hz,
                av: 0.88 * pOpen.ampMul,
                ah: 0.015,
                rd: baseRd + spec.onsetRdDelta,
                tiltDb: pOpen.tiltDb - 0.4,
                voicedStop: 0.0,
                formants: outForm,
            });
            cur = cEnd + openSpan;
        }
        landmarks.push(t1);
    };
    const emitTapTrajectory = (t0, t1, spec, entryForm, exitForm, f0Hz, ampMul, startVoiced) => {
        const dur = Math.max(0.016, t1 - t0);
        const tMid = 0.5 * (t0 + t1);
        const halfClos = Math.min(0.0052, dur * 0.22);
        const closStart = tMid - halfClos;
        const closEnd = tMid + halfClos;
        stopClosures.push({ start: closStart, end: closEnd });
        landmarks.push(t0, closStart, tMid, closEnd, t1);
        pushKnot(t0 + 0.001, {
            f0: f0Hz,
            av: (startVoiced ? 0.76 : 0.70) * ampMul,
            ah: 0.0,
            rd: baseRd,
            voicedStop: 0.0,
            formants: blendIpaFormants(entryForm, spec.locus, 0.55),
        });
        pushKnot(tMid, {
            f0: f0Hz,
            av: 0.76 * ampMul,
            ah: 0.0,
            rd: baseRd - 0.02,
            // Light alveolar flick (0.14), NEVER 0.82 voiced plosive [d]!
            voicedStop: 0.14,
            formants: spec.locus,
        });
        pushKnot(t1 - 0.001, {
            f0: f0Hz,
            av: 0.78 * ampMul,
            ah: 0.01,
            rd: baseRd,
            voicedStop: 0.0,
            formants: blendIpaFormants(spec.locus, exitForm, 0.55),
        });
    };
    for (let pIdx = 0; pIdx < planned.length; pIdx++) {
        const item = planned[pIdx];
        if (item.kind === 'pause') {
            const tP0 = item.tStart;
            const tP1 = item.tEnd;
            const pauseDur = tP1 - tP0;
            // Hold terminal pitch briefly across silent decay so Gaussian F0 smoothing never pulls back
            const tHold = tP0 + Math.min(0.018, pauseDur * 0.20);
            pushKnot(tHold, {
                f0: prevExitF0,
                av: 0.0,
                ah: 0.0,
                rd: 1.30,
                tiltDb: 4.2,
                formants: prevExitFormants,
            });
            const nextSylInfo = findNextPlannedSyllable(pIdx + 1);
            if (nextSylInfo) {
                const nextPros = evalProsodyForSyllable(nextSylInfo.syl, nextSylInfo.seqIdx, nextSylInfo.syl.tNucleusStart);
                const nextTargetF0 = clamp(nextPros.f0Hz * Math.pow(2.0, nextSylInfo.syl.onsetF0PerturbSt / 12.0), 48.0, 960.0);
                // Pre-position target F0 & vocal tract >= 25 ms before next syllable starts
                const leadWindow = Math.max(0.027, Math.min(0.065, pauseDur * 0.52));
                const tPrep = Math.max(tHold + 0.004, tP1 - leadWindow);
                if (tPrep < tP1 - 0.004) {
                    pushKnot(tPrep, {
                        f0: nextTargetF0,
                        av: 0.0,
                        ah: 0.0,
                        rd: 1.20,
                        tiltDb: nextPros.tiltDb,
                        formants: nextSylInfo.syl.prepFormants,
                    });
                }
                pushKnot(tP1 - 0.002, {
                    f0: nextTargetF0,
                    av: 0.0,
                    ah: 0.0,
                    rd: 1.14,
                    tiltDb: nextPros.tiltDb,
                    formants: nextSylInfo.syl.prepFormants,
                });
                prevExitF0 = nextTargetF0;
                prevExitFormants = nextSylInfo.syl.prepFormants;
            }
            addPhone(tP0, tP1, '', 'silence');
            prevEndedVoiced = false;
            continue;
        }
        const pSyl = item;
        const sylSeqIdx = seenSylCounter++;
        const tok = pSyl.token;
        const firstVocForm = pSyl.vocalicNodes[0].target.formants;
        const nucProsStart = evalProsodyForSyllable(pSyl, sylSeqIdx, pSyl.tNucleusStart);
        // =======================================================================
        // 2A. Synthesize Onset Consonant Cluster
        // =======================================================================
        let cCursor = pSyl.tStart;
        for (let k = 0; k < pSyl.onsetItems.length; k++) {
            const oItem = pSyl.onsetItems[k];
            const sp = oItem.spec;
            const tC0 = cCursor;
            const tC1 = cCursor + oItem.durSec;
            const nextTargetForm = k + 1 < pSyl.onsetItems.length
                ? pSyl.onsetItems[k + 1].spec.locus
                : firstVocForm;
            const coartLocus = sp.locusWeight > 0.05
                ? blendIpaFormants(nextTargetForm, sp.locus, sp.locusWeight)
                : nextTargetForm;
            const cPros0 = evalProsodyForSyllable(pSyl, sylSeqIdx, tC0);
            const f0Onset = clamp(cPros0.f0Hz * Math.pow(2.0, sp.f0PerturbSt / 12.0), 48.0, 960.0);
            if (sp.category === 'stop') {
                if (sp.base === 'ʔ') {
                    landmarks.push(tC0);
                    stopClosures.push({ start: tC0, end: tC1 });
                    pushKnot(tC0 + 0.002, {
                        f0: f0Onset,
                        av: 0.0,
                        ah: 0.0,
                        rd: 0.74,
                        creak: 0.04,
                        formants: nextTargetForm,
                    });
                    pushKnot(tC1 - 0.001, {
                        f0: f0Onset,
                        av: 0.0,
                        ah: 0.0,
                        rd: 0.76,
                        creak: 0.04,
                        formants: nextTargetForm,
                    });
                    landmarks.push(tC1);
                    addEvent(tC1, '喉塞除阻', `${oItem.seg.raw} 声门开启`);
                }
                else {
                    // Optional prenasalized nasal murmur phase ([ᵐb, ⁿd, ᵑɡ])
                    let tOralStart = tC0;
                    if (oItem.prenasalDur > 0.004) {
                        tOralStart = tC0 + oItem.prenasalDur;
                        landmarks.push(tC0);
                        pushKnot(tC0 + 0.002, {
                            f0: f0Onset,
                            av: 0.72 * cPros0.ampMul,
                            ah: 0.0,
                            rd: baseRd + 0.04,
                            wNas: sp.wNas,
                            nasZeroHz: sp.nasZeroHz,
                            formants: coartLocus,
                        });
                        pushKnot(tOralStart - 0.002, {
                            f0: f0Onset,
                            av: 0.68 * cPros0.ampMul,
                            ah: 0.0,
                            rd: baseRd + 0.02,
                            wNas: sp.wNas * 0.85,
                            nasZeroHz: sp.nasZeroHz,
                            formants: coartLocus,
                        });
                        addEvent(tC0, '鼻冠起始', `${oItem.seg.raw} 鼻音段`);
                    }
                    const tRelease = tOralStart + oItem.closureDur;
                    landmarks.push(tOralStart);
                    stopClosures.push({ start: tOralStart, end: tRelease });
                    const rawBarAv = sp.voiced && sp.phonation === 'breathy'
                        ? tok.wordInitial
                            ? 0.0
                            : prevEndedVoiced
                                ? 0.16
                                : sp.voiceBarAv
                        : sp.voiceBarAv;
                    const barAv = sp.voiced ? rawBarAv * cPros0.ampMul : 0.0;
                    pushKnot(tOralStart + 0.002, {
                        f0: f0Onset,
                        av: barAv,
                        ah: 0.0,
                        rd: baseRd + (sp.voiced ? (sp.phonation === 'breathy' ? 0.08 : -0.02) : 0.16),
                        voicedStop: sp.voicedStop,
                        wNas: 0.0,
                        formants: coartLocus,
                    });
                    pushKnot(tRelease - 0.001, {
                        f0: f0Onset,
                        av: barAv,
                        ah: 0.0,
                        rd: baseRd + (sp.voiced ? (sp.phonation === 'breathy' ? 0.12 : -0.02) : 0.18),
                        voicedStop: sp.voicedStop,
                        wNas: 0.0,
                        formants: coartLocus,
                    });
                    landmarks.push(tRelease);
                    if (oItem.burstDur > 0.001 && sp.burstAmp > 0) {
                        pushConsonantTurbulence('burst', 'burst', tRelease, tRelease + oItem.burstDur, sp, sp.burstAmp, {
                            burstPeakMul: sp.phonation === 'aspirated'
                                ? 1.18
                                : sp.phonation === 'breathy'
                                    ? 0.96
                                    : 0.88,
                        });
                        addEvent(tRelease, '塞音除阻', `${oItem.seg.raw} 爆破冲直条`);
                    }
                    if (oItem.votDur > 0.002) {
                        const tBurstEnd = Math.min(tC1 - 0.001, tRelease + oItem.burstDur);
                        if (sp.phonation === 'breathy' && sp.voiced) {
                            // 4th way: Wu slack / murmured [bʱ, dʱ, ɡʱ] — pure LF open-quotient softening (rd = baseRd + 0.38),
                            // ultra-restrained homorganic breath (ah: 0.10 -> 0.04 -> 0.0), tiltDb +2.2, ZERO parallel fricative!
                            const tMidBreathy = 0.5 * (tRelease + tC1);
                            const slackRd = baseRd + sp.onsetRdDelta;
                            pushKnot(tRelease + 0.002, {
                                f0: f0Onset,
                                av: sp.holdAv * cPros0.ampMul,
                                ah: Math.min(0.10, sp.ahLevel),
                                rd: slackRd,
                                tiltDb: nucProsStart.tiltDb + 2.2,
                                voicedStop: 0.0,
                                formants: coartLocus,
                            });
                            pushKnot(tMidBreathy, {
                                f0: clamp(nucProsStart.f0Hz * Math.pow(2.0, (sp.f0PerturbSt * 0.65) / 12.0), 48.0, 960.0),
                                av: 0.64 * cPros0.ampMul,
                                ah: 0.04,
                                rd: slackRd,
                                tiltDb: nucProsStart.tiltDb + 2.2,
                                formants: blendIpaFormants(coartLocus, nextTargetForm, 0.68),
                            });
                            pushKnot(tC1 - 0.001, {
                                f0: clamp(nucProsStart.f0Hz * Math.pow(2.0, (sp.f0PerturbSt * 0.35) / 12.0), 48.0, 960.0),
                                av: 0.74 * cPros0.ampMul,
                                ah: 0.0,
                                rd: baseRd + sp.onsetRdDelta * 0.85,
                                tiltDb: nucProsStart.tiltDb + 1.8,
                                formants: blendIpaFormants(coartLocus, nextTargetForm, 0.88),
                            });
                        }
                        else if (sp.phonation === 'aspirated') {
                            // 2nd way: Voiceless aspirated [pʰ, tʰ, kʰ]
                            const fricEnd = Math.min(tC1, tBurstEnd + Math.min(0.024, oItem.votDur * 0.42));
                            pushConsonantTurbulence('fricative', 'fricative', tBurstEnd, fricEnd, sp, sp.fricAmp, { attackMs: 3.0, releaseMs: 12.0 });
                            pushKnot(tRelease + 0.002, {
                                f0: f0Onset,
                                av: 0.0,
                                ah: sp.ahLevel,
                                rd: baseRd + 0.24,
                                voicedStop: 0.0,
                                formants: coartLocus,
                            });
                            pushKnot(tRelease + oItem.votDur * 0.62, {
                                f0: f0Onset,
                                av: 0.0,
                                ah: sp.ahLevel * 0.86,
                                rd: baseRd + 0.20,
                                formants: blendIpaFormants(coartLocus, nextTargetForm, 0.55),
                            });
                            pushKnot(tC1 - 0.001, {
                                f0: f0Onset,
                                av: 0.0,
                                ah: sp.ahLevel * 0.38,
                                rd: baseRd + sp.onsetRdDelta,
                                formants: blendIpaFormants(coartLocus, nextTargetForm, 0.82),
                            });
                        }
                        else {
                            // 1st / 3rd way: Short-lag tenuis [p, t, k] or voiced [b, d, ɡ]
                            pushKnot(tRelease + 0.0015, {
                                f0: f0Onset,
                                av: sp.voiced ? 0.54 * cPros0.ampMul : 0.0,
                                ah: sp.voiced ? 0.0 : sp.ahLevel,
                                rd: baseRd + sp.onsetRdDelta,
                                voicedStop: 0.0,
                                formants: coartLocus,
                            });
                            pushKnot(tC1 - 0.001, {
                                f0: f0Onset,
                                av: sp.voiced ? 0.72 * cPros0.ampMul : 0.0,
                                ah: sp.voiced ? 0.0 : sp.ahLevel * 0.35,
                                rd: baseRd + sp.onsetRdDelta,
                                voicedStop: 0.0,
                                formants: blendIpaFormants(coartLocus, nextTargetForm, 0.42),
                            });
                        }
                    }
                    landmarks.push(tC1);
                }
            }
            else if (sp.category === 'affricate') {
                const tRelease = tC0 + oItem.closureDur;
                const tFricEnd = tRelease + oItem.fricDur;
                landmarks.push(tC0);
                stopClosures.push({ start: tC0, end: tRelease });
                const rawAffBarAv = sp.voiced && sp.phonation === 'breathy'
                    ? tok.wordInitial
                        ? 0.0
                        : prevEndedVoiced
                            ? 0.16
                            : sp.voiceBarAv
                    : sp.voiceBarAv;
                const barAv = sp.voiced ? rawAffBarAv * cPros0.ampMul : 0.0;
                pushKnot(tC0 + 0.002, {
                    f0: f0Onset,
                    av: barAv,
                    ah: 0.0,
                    rd: baseRd + (sp.voiced ? (sp.phonation === 'breathy' ? 0.08 : -0.02) : 0.16),
                    voicedStop: sp.voicedStop,
                    formants: coartLocus,
                });
                pushKnot(tRelease - 0.001, {
                    f0: f0Onset,
                    av: barAv,
                    ah: 0.0,
                    rd: baseRd + (sp.voiced ? (sp.phonation === 'breathy' ? 0.12 : -0.02) : 0.18),
                    voicedStop: sp.voicedStop,
                    formants: coartLocus,
                });
                landmarks.push(tRelease);
                const isAspAff = sp.phonation === 'aspirated';
                const isBreathyAff = sp.phonation === 'breathy' && sp.voiced;
                const turbEnd = isAspAff
                    ? Math.min(tC1, tFricEnd + oItem.votDur * 0.45)
                    : tFricEnd;
                pushConsonantTurbulence('affricate', isAspAff ? 'affricate_asp' : 'affricate_unasp', tRelease, turbEnd, sp, sp.fricAmp, isBreathyAff ? { endFloor: 0.44 } : {});
                addEvent(tRelease, '塞擦除阻', `${oItem.seg.raw} 塞擦乱流起始`);
                if (isBreathyAff) {
                    // Keep oral constriction narrow & moderate av during sibilant release so [dzʱ, dʑʱ] never blurs into [j]!
                    pushKnot(tRelease + 0.003, {
                        f0: f0Onset,
                        av: 0.30 * cPros0.ampMul,
                        ah: Math.min(0.09, sp.ahLevel),
                        rd: baseRd + sp.onsetRdDelta,
                        tiltDb: nucProsStart.tiltDb + 1.8,
                        voicedStop: 0.0,
                        formants: sp.locus,
                    });
                    pushKnot(tFricEnd, {
                        f0: clamp(nucProsStart.f0Hz * Math.pow(2.0, (sp.f0PerturbSt * 0.6) / 12.0), 48.0, 960.0),
                        av: 0.52 * cPros0.ampMul,
                        ah: 0.05,
                        rd: baseRd + sp.onsetRdDelta,
                        tiltDb: nucProsStart.tiltDb + 2.0,
                        formants: blendIpaFormants(sp.locus, nextTargetForm, 0.45),
                    });
                    pushKnot(tC1 - 0.001, {
                        f0: clamp(nucProsStart.f0Hz * Math.pow(2.0, (sp.f0PerturbSt * 0.35) / 12.0), 48.0, 960.0),
                        av: 0.74 * cPros0.ampMul,
                        ah: 0.0,
                        rd: baseRd + sp.onsetRdDelta * 0.80,
                        tiltDb: nucProsStart.tiltDb + 1.5,
                        formants: blendIpaFormants(coartLocus, nextTargetForm, 0.80),
                    });
                }
                else if (isAspAff) {
                    pushKnot(tRelease + 0.003, {
                        f0: f0Onset,
                        av: 0.0,
                        ah: 0.24,
                        rd: baseRd + 0.22,
                        voicedStop: 0.0,
                        formants: coartLocus,
                    });
                    pushKnot(tFricEnd, {
                        f0: f0Onset,
                        av: 0.0,
                        ah: sp.ahLevel,
                        rd: baseRd + 0.22,
                        formants: blendIpaFormants(coartLocus, nextTargetForm, 0.42),
                    });
                    pushKnot(tC1 - 0.001, {
                        f0: f0Onset,
                        av: 0.0,
                        ah: sp.ahLevel * 0.40,
                        rd: baseRd + sp.onsetRdDelta,
                        formants: blendIpaFormants(coartLocus, nextTargetForm, 0.80),
                    });
                }
                else {
                    pushKnot(tRelease + 0.003, {
                        f0: f0Onset,
                        av: sp.voiced ? 0.52 * cPros0.ampMul : 0.0,
                        ah: sp.voiced ? 0.04 : 0.10,
                        rd: baseRd + sp.onsetRdDelta,
                        voicedStop: 0.0,
                        formants: coartLocus,
                    });
                    pushKnot(tC1 - 0.001, {
                        f0: f0Onset,
                        av: sp.voiced ? 0.68 * cPros0.ampMul : 0.0,
                        ah: sp.voiced ? 0.0 : 0.12,
                        rd: baseRd + sp.onsetRdDelta,
                        formants: blendIpaFormants(coartLocus, nextTargetForm, 0.52),
                    });
                }
                landmarks.push(tC1);
            }
            else if (sp.category === 'fricative') {
                landmarks.push(tC0);
                addEvent(tC0, '擦音起始', `${oItem.seg.raw} 擦音段`);
                const firstVocBw = pSyl.vocalicNodes[0].target.bandwidths;
                if (sp.base === 'ɦ') {
                    // Pure cascade homorganic breathy glottal glide-in (0 parallel consonant noise!)
                    landmarks.push(tC0 + oItem.durSec * 0.32);
                    const nGlotSteps = 5;
                    for (let gs = 0; gs <= nGlotSteps; gs++) {
                        const u = gs / nGlotSteps;
                        const cs = cosSmooth(u);
                        const riseU = u <= 0.32 ? 0.0 : cosSmooth((u - 0.32) / 0.68);
                        const tt = tC0 + 0.0015 + u * Math.max(0.002, oItem.durSec - 0.0025);
                        const pr = evalProsodyForSyllable(pSyl, sylSeqIdx, tt);
                        const f0G = clamp(pr.f0Hz * Math.pow(2.0, (sp.f0PerturbSt * (1.0 - 0.65 * cs)) / 12.0), 48.0, 960.0);
                        const avG = (0.35 + (0.72 - 0.35) * riseU) * pr.ampMul;
                        const rdG = baseRd + 0.34 + (0.12 - 0.34) * cs;
                        const ahG = 0.08 + (0.02 - 0.08) * cs;
                        const guardedNext = applyVowelHighPitchF1Guard(nextTargetForm, f0G, avG);
                        pushKnot(tt, {
                            f0: f0G,
                            av: avG,
                            ah: ahG,
                            rd: rdG,
                            tiltDb: pr.tiltDb + 2.0 * (1.0 - 0.45 * cs),
                            formants: guardedNext,
                            bandwidths: firstVocBw,
                        });
                    }
                }
                else if (sp.base === 'h') {
                    // Pure cascade homorganic voiceless glottal aspiration (ah = 0.24, 0 parallel scraping noise!)
                    const hForm = applyVowelHighPitchF1Guard(nextTargetForm, nucProsStart.f0Hz, 0.5);
                    pushKnot(tC0 + 0.002, {
                        f0: f0Onset,
                        av: prevEndedVoiced ? 0.12 * cPros0.ampMul : 0.0,
                        ah: sp.ahLevel,
                        rd: baseRd + 0.24,
                        tiltDb: nucProsStart.tiltDb + 1.2,
                        formants: hForm,
                        bandwidths: firstVocBw,
                    });
                    pushKnot(tC0 + oItem.durSec * 0.62, {
                        f0: nucProsStart.f0Hz,
                        av: 0.0,
                        ah: sp.ahLevel * 0.90,
                        rd: baseRd + 0.22,
                        tiltDb: nucProsStart.tiltDb + 1.0,
                        formants: hForm,
                        bandwidths: firstVocBw,
                    });
                    pushKnot(tC1 - 0.001, {
                        f0: nucProsStart.f0Hz,
                        av: 0.18 * cPros0.ampMul,
                        ah: sp.ahLevel * 0.35,
                        rd: baseRd + 0.14,
                        tiltDb: nucProsStart.tiltDb + 0.6,
                        formants: hForm,
                        bandwidths: firstVocBw,
                    });
                }
                else {
                    if (sp.fricAmp > 1e-4) {
                        pushConsonantTurbulence('fricative', sp.useJetModel ? 'fricative_sib' : 'fricative', tC0, tC1, sp, sp.fricAmp, { attackMs: 22.0, releaseMs: 20.0 });
                    }
                    const fricAv = sp.voiced ? sp.holdAv * cPros0.ampMul : 0.0;
                    pushKnot(tC0 + 0.003, {
                        f0: f0Onset,
                        av: fricAv,
                        ah: sp.ahLevel,
                        rd: baseRd + sp.onsetRdDelta,
                        wLat: sp.wLat,
                        wNas: sp.wNas,
                        nasZeroHz: sp.nasZeroHz,
                        formants: coartLocus,
                    });
                    pushKnot(tC0 + oItem.durSec * 0.65, {
                        f0: f0Onset,
                        av: fricAv,
                        ah: sp.ahLevel,
                        rd: baseRd + sp.onsetRdDelta,
                        wLat: sp.wLat,
                        wNas: sp.wNas,
                        nasZeroHz: sp.nasZeroHz,
                        formants: blendIpaFormants(coartLocus, nextTargetForm, 0.35),
                    });
                    pushKnot(tC1 - 0.001, {
                        f0: f0Onset,
                        av: fricAv,
                        ah: sp.ahLevel * 0.45,
                        rd: baseRd + sp.onsetRdDelta * 0.7,
                        wLat: sp.wLat * 0.5,
                        wNas: sp.wNas * 0.4,
                        nasZeroHz: sp.nasZeroHz,
                        formants: blendIpaFormants(coartLocus, nextTargetForm, 0.65),
                    });
                }
                landmarks.push(tC1);
            }
            else if (sp.category === 'trill') {
                addEvent(tC0, '颤音起始', `${oItem.seg.raw} 多周期拍击`);
                emitTrillTrajectory(tC0, tC1, sp, nextTargetForm, (tt) => {
                    const pr = evalProsodyForSyllable(pSyl, sylSeqIdx, tt);
                    return {
                        f0Hz: clamp(pr.f0Hz * Math.pow(2.0, (sp.f0PerturbSt * 0.5) / 12.0), 48.0, 960.0),
                        tiltDb: pr.tiltDb,
                        ampMul: pr.ampMul,
                    };
                });
            }
            else if (sp.category === 'tap') {
                const tMid = 0.5 * (tC0 + tC1);
                addEvent(tMid, '闪音轻击', `${oItem.seg.raw} 快速弹击`);
                emitTapTrajectory(tC0, tC1, sp, prevEndedVoiced ? prevExitFormants : coartLocus, nextTargetForm, f0Onset, cPros0.ampMul, prevEndedVoiced);
            }
            else {
                // Sonorants: nasals [m, n, ɲ, ŋ, ɴ], liquids [l, ȴ, ʎ, ɹ, ɻ], glides [j, ɥ, w, ʋ, ɰ]
                landmarks.push(tC0);
                addEvent(tC0, '响音起始', `${oItem.seg.raw} 声母起始`);
                const step = 0.008;
                const nSteps = Math.max(2, Math.ceil(oItem.durSec / step));
                for (let s = 0; s <= nSteps; s++) {
                    const u = s / nSteps;
                    const tt = tC0 + u * (oItem.durSec - 0.001);
                    const pr = evalProsodyForSyllable(pSyl, sylSeqIdx, tt);
                    const blendToNext = u > 0.68 ? cosSmooth((u - 0.68) / 0.32) * 0.42 : 0.0;
                    const form = blendIpaFormants(coartLocus, nextTargetForm, blendToNext);
                    const sonAv = sp.voiced ? sp.holdAv * pr.ampMul : 0.0;
                    pushKnot(tt, {
                        f0: clamp(pr.f0Hz * Math.pow(2.0, (sp.f0PerturbSt * (1.0 - 0.4 * u)) / 12.0), 48.0, 960.0),
                        av: sonAv,
                        ah: sp.voiced ? sp.ahLevel : Math.max(0.45, sp.ahLevel),
                        rd: baseRd + sp.onsetRdDelta + pr.rdDelta,
                        tiltDb: pr.tiltDb + (sp.wNas > 0.4 ? 1.2 : 0.4),
                        wNas: sp.wNas * (u > 0.82 ? 1.0 - 0.45 * ((u - 0.82) / 0.18) : 1.0),
                        nasZeroHz: sp.nasZeroHz,
                        wLat: sp.wLat * (u > 0.80 ? 1.0 - 0.50 * ((u - 0.80) / 0.20) : 1.0),
                        creak: Math.min(0.045, pr.creak * 0.18),
                        formants: form,
                    });
                }
                landmarks.push(tC1);
            }
            addPhone(tC0, tC1, oItem.seg.raw, 'onset');
            guideSegments.push({
                label: oItem.seg.raw,
                pinyinPart: oItem.seg.raw,
                role: 'onset',
                hint: `${sp.category} onset`,
            });
            cCursor = tC1;
        }
        // =======================================================================
        // 2B. Synthesize Vocalic Core (Medial + Nucleus + Offglide at ~7.5 ms knots)
        // =======================================================================
        const vStart = pSyl.tNucleusStart;
        const vEnd = pSyl.tVocalicEnd;
        const vTotal = vEnd - vStart;
        addEvent(vStart, '元音起始', `${tok.ipa} 韵核起振`);
        const vSpans = [];
        let vCur = vStart;
        for (const vn of pSyl.vocalicNodes) {
            const t0 = vCur;
            const t1 = vCur + vn.durSec;
            vSpans.push({ node: vn, t0, t1 });
            addPhone(t0, t1, vn.seg.raw, vn.role);
            guideSegments.push({
                label: vn.seg.raw,
                pinyinPart: vn.seg.raw,
                role: vn.role,
                hint: vn.role === 'vowel' ? '韵腹稳态共振峰' : `${vn.role} 过渡`,
            });
            vCur = t1;
        }
        const lastOnsetItem = pSyl.onsetItems.length > 0
            ? pSyl.onsetItems[pSyl.onsetItems.length - 1]
            : null;
        const lastOnsetSpec = lastOnsetItem ? lastOnsetItem.spec : null;
        // Account for formant transition already completed during post-release VOT / affricate release!
        const postReleaseElapsed = lastOnsetItem
            ? lastOnsetItem.spec.category === 'stop'
                ? lastOnsetItem.votDur
                : lastOnsetItem.spec.category === 'affricate'
                    ? lastOnsetItem.fricDur * 0.55 + lastOnsetItem.votDur
                    : 0.0
            : 0.0;
        const remLocusFrac = lastOnsetSpec
            ? postReleaseElapsed > 0.002
                ? clamp(1.0 - postReleaseElapsed / Math.max(0.024, lastOnsetSpec.transSec * 1.25), 0.16, 1.0)
                : 1.0
            : 0.0;
        const onsetLocusForm = lastOnsetSpec && lastOnsetSpec.locusWeight > 0.05
            ? blendIpaFormants(firstVocForm, lastOnsetSpec.locus, lastOnsetSpec.locusWeight * remLocusFrac)
            : null;
        const firstSpanDur = vSpans[0].t1 - vSpans[0].t0;
        const firstIsMedial = vSpans[0].node.role === 'medial';
        const onsetTransDur = lastOnsetSpec
            ? Math.min(firstIsMedial ? firstSpanDur * 0.36 : vTotal * 0.45, Math.max(0.012, lastOnsetSpec.transSec * remLocusFrac))
            : 0.0;
        const firstCoda = pSyl.codaItems.length > 0 ? pSyl.codaItems[0] : null;
        const hasNasalCoda = Boolean(firstCoda && firstCoda.spec.wNas >= 0.55);
        const hasLateralCoda = Boolean(firstCoda && firstCoda.spec.wLat >= 0.55);
        const hasUnrelStopCoda = Boolean(firstCoda && firstCoda.isUnreleasedStop);
        const hasGlottalCoda = Boolean(firstCoda && firstCoda.isGlottalStop);
        const glotShutWin = hasGlottalCoda ? Math.min(0.018, vTotal * 0.42) : 0.0;
        if (hasGlottalCoda && glotShutWin > 0.004) {
            landmarks.push(vEnd - glotShutWin);
        }
        const nextAdjacentSyl = !pSyl.isPhraseFinal && pIdx + 1 < planned.length && planned[pIdx + 1].kind === 'syllable'
            ? planned[pIdx + 1]
            : null;
        const sampleBaseVocalicAt = (tt) => {
            // Locate current vocalic sub-span and smoothly blend across adjacent nodes
            let idx = 0;
            while (idx < vSpans.length - 1 && tt >= vSpans[idx].t1) {
                idx++;
            }
            const cur = vSpans[idx];
            const localU = clamp((tt - cur.t0) / Math.max(1e-4, cur.t1 - cur.t0), 0.0, 1.0);
            let form = cur.node.target.formants;
            let bw = cur.node.target.bandwidths;
            let wNas = cur.node.target.wNas;
            let nasZ = cur.node.target.nasZeroHz;
            let wLat = cur.node.wLat;
            let rdD = cur.node.target.rdDelta;
            let ahM = cur.node.target.ahMin;
            let crM = cur.node.target.creakMin;
            const fwdSplit = cur.node.role === 'medial' ? 0.58 : 0.45;
            const bwdSplit = idx > 0 && vSpans[idx - 1].node.role === 'medial' ? 0.34 : 0.45;
            if (idx + 1 < vSpans.length && localU > fwdSplit) {
                const nxt = vSpans[idx + 1];
                const w = cosSmooth((localU - fwdSplit) / (1.0 - fwdSplit)) * 0.50;
                form = blendIpaFormants(form, nxt.node.target.formants, w);
                bw = blendIpaFormants(bw, nxt.node.target.bandwidths, w);
                wNas = wNas * (1.0 - w) + nxt.node.target.wNas * w;
                wLat = wLat * (1.0 - w) + nxt.node.wLat * w;
                rdD = rdD * (1.0 - w) + nxt.node.target.rdDelta * w;
                ahM = ahM * (1.0 - w) + nxt.node.target.ahMin * w;
                crM = crM * (1.0 - w) + nxt.node.target.creakMin * w;
            }
            else if (idx > 0 && localU < bwdSplit) {
                const prv = vSpans[idx - 1];
                const w = (1.0 - cosSmooth(localU / bwdSplit)) * 0.50;
                form = blendIpaFormants(form, prv.node.target.formants, w);
                bw = blendIpaFormants(bw, prv.node.target.bandwidths, w);
                wNas = wNas * (1.0 - w) + prv.node.target.wNas * w;
                wLat = wLat * (1.0 - w) + prv.node.wLat * w;
            }
            // Locus transition from preceding onset consonant
            if (onsetLocusForm && onsetTransDur > 0.004 && tt - vStart < onsetTransDur) {
                const wLoc = 1.0 - cosSmooth((tt - vStart) / onsetTransDur);
                form = blendIpaFormants(form, onsetLocusForm, wLoc * 0.85);
            }
            // Anticipatory coarticulation into coda (or across connected syllable boundary)
            if (firstCoda) {
                if (hasUnrelStopCoda) {
                    // Checked unreleased oral stop [-p̚, -t̚, -k̚]: final 24 ms rapid place convergence
                    const pinchWin = Math.min(0.024, vTotal * 0.45);
                    if (vEnd - tt <= pinchWin) {
                        const uPinch = cosSmooth(1.0 - (vEnd - tt) / Math.max(1e-4, pinchWin));
                        form = blendIpaFormants(form, firstCoda.spec.locus, 0.84 * uPinch);
                    }
                }
                else if (hasGlottalCoda) {
                    // Glottal stop coda [-ʔ]: final 18 ms clean pressed-glottis tightening (rd -> 0.76, creak <= 0.04)
                    if (vEnd - tt <= glotShutWin) {
                        const uGlot = cosSmooth(1.0 - (vEnd - tt) / Math.max(1e-4, glotShutWin));
                        const targetPressedDelta = 0.76 - baseRd;
                        rdD = rdD * (1.0 - uGlot) + targetPressedDelta * uGlot;
                        crM = Math.max(crM, 0.04 * uGlot);
                    }
                }
                else {
                    // Anticipatory formant + velic/lateral coarticulation into sonorant/obstruent coda
                    const codaWin = Math.min(0.036, vTotal * 0.36);
                    if (vEnd - tt <= codaWin && firstCoda.spec.locusWeight > 0.05) {
                        const uCoda = cosSmooth(1.0 - (vEnd - tt) / Math.max(1e-4, codaWin));
                        form = blendIpaFormants(form, firstCoda.spec.locus, 0.46 * uCoda);
                        if (hasNasalCoda && wNas < 0.40) {
                            wNas = Math.max(wNas, 0.40 * uCoda);
                            nasZ = firstCoda.spec.nasZeroHz;
                        }
                        if (hasLateralCoda) {
                            wLat = Math.max(wLat, 0.45 * uCoda);
                        }
                    }
                }
            }
            else if (nextAdjacentSyl && nextAdjacentSyl.onsetItems.length > 0) {
                const nextWin = Math.min(0.016, vTotal * 0.20);
                if (vEnd - tt <= nextWin) {
                    const uNext = cosSmooth(1.0 - (vEnd - tt) / Math.max(1e-4, nextWin));
                    form = blendIpaFormants(form, nextAdjacentSyl.prepFormants, 0.26 * uNext);
                }
            }
            return {
                formants: form,
                bandwidths: bw,
                wNas,
                nasZeroHz: nasZ,
                wLat,
                rdDelta: rdD,
                ahMin: ahM,
                creakMin: crM,
                voiceless: cur.node.seg.modifiers.voiceless,
                protectHighF1: !cur.node.isSyllabicConsonant,
            };
        };
        const knotStep = 0.0075; // 7.5 ms dense vocalic sampling (within 5–10 ms spec!)
        const nVocSteps = Math.max(3, Math.ceil(vTotal / knotStep));
        // First 35% of vowel cosine-relaxes slack onset Rd back to modal baseRd
        const breathyCarryDur = lastOnsetSpec && lastOnsetSpec.phonation === 'breathy'
            ? vTotal * 0.35
            : 0.0;
        for (let s = 0; s <= nVocSteps; s++) {
            const u = s / nVocSteps;
            const tt = vStart + u * Math.max(0.001, vTotal - 0.0006);
            const pr = evalProsodyForSyllable(pSyl, sylSeqIdx, tt);
            const dtFromOnset = tt - vStart;
            // Exponential CF0 consonant perturbation decay (tau = 26 ms)
            const cf0St = pSyl.onsetF0PerturbSt * Math.exp(-dtFromOnset / 0.026);
            const f0Inst = clamp(pr.f0Hz * Math.pow(2.0, cf0St / 12.0), 48.0, 960.0);
            const vs = sampleBaseVocalicAt(tt);
            // Smooth amplitude envelope across onset rise, steady body, and coda/phrase exit
            const pMetaVoc = phrasePosByTokenIdx.get(pSyl.tokenIndex);
            const intraExhaleMul = pMetaVoc &&
                pMetaVoc.phraseSylCount >= 3 &&
                pSyl.isPhraseFinal &&
                !pMetaVoc.endsWithQuestion &&
                u > 0.35
                ? 1.0 - 0.10 * cosSmooth((u - 0.35) / 0.65)
                : 1.0;
            let envAv = 0.84 * pr.ampMul * intraExhaleMul;
            if (dtFromOnset < 0.016 && (!lastOnsetSpec || !lastOnsetSpec.voiced)) {
                envAv *= 0.42 + 0.58 * cosSmooth(dtFromOnset / 0.016);
            }
            if (hasUnrelStopCoda && vEnd - tt < 0.014) {
                envAv *= 0.35 + 0.65 * cosSmooth((vEnd - tt) / 0.014);
            }
            else if (hasGlottalCoda && vEnd - tt <= glotShutWin) {
                // Rapid cosine shutoff to zero over final 18 ms for crisp Wu checked [-ʔ]
                const uShut = cosSmooth(1.0 - (vEnd - tt) / Math.max(1e-4, glotShutWin));
                envAv *= 1.0 - uShut;
            }
            else if (pSyl.codaItems.length === 0 && pSyl.isPhraseFinal && u > 0.78) {
                const uFade = (u - 0.78) / 0.22;
                envAv *= 1.0 - 0.62 * cosSmooth(uFade);
            }
            else if (pSyl.codaItems.length === 0 &&
                nextAdjacentSyl &&
                nextAdjacentSyl.onsetItems.length > 0 &&
                (nextAdjacentSyl.onsetItems[0].spec.category === 'stop' ||
                    nextAdjacentSyl.onsetItems[0].spec.category === 'affricate') &&
                vEnd - tt < 0.018) {
                const uSeal = 1.0 - (vEnd - tt) / 0.018;
                envAv *= 1.0 - 0.72 * cosSmooth(uSeal);
            }
            if (vs.voiceless) {
                envAv = 0.0;
            }
            // Smoothly cosine-relax slack/breathy consonant Rd over first 35% of vowel without hiss
            let ahVal = vs.ahMin;
            let rdVal = baseRd + pr.rdDelta + vs.rdDelta;
            let tiltVal = pr.tiltDb;
            if (breathyCarryDur > 0.002 && dtFromOnset < breathyCarryDur && lastOnsetSpec) {
                const wBr = 1.0 - cosSmooth(dtFromOnset / breathyCarryDur);
                if (lastOnsetSpec.base === 'ɦ') {
                    rdVal += 0.12 * wBr;
                    ahVal = Math.max(ahVal, 0.02 * wBr);
                    tiltVal += 1.1 * wBr;
                }
                else {
                    const carryRd = lastOnsetSpec.onsetRdDelta * 0.75 * wBr;
                    // Do not dilute terminal [-ʔ] pressed tightening if vowel is very short
                    if (!(hasGlottalCoda && vEnd - tt <= glotShutWin)) {
                        rdVal += carryRd;
                    }
                    else {
                        rdVal += carryRd * clamp((vEnd - tt) / Math.max(1e-4, glotShutWin), 0.0, 1.0);
                    }
                    tiltVal += 1.5 * wBr;
                }
            }
            // Keep modal & low-register tones free of >0.05 subharmonic period-doubling buzz unless [◌̰] is requested
            const safeCreak = vs.creakMin > 0.05
                ? Math.max(pr.creak, vs.creakMin)
                : Math.max(vs.creakMin, Math.min(0.045, pr.creak * 0.18));
            const guardedForm = vs.protectHighF1
                ? applyVowelHighPitchF1Guard(vs.formants, f0Inst, envAv)
                : vs.formants;
            pushKnot(tt, {
                f0: f0Inst,
                av: envAv,
                ah: ahVal,
                rd: rdVal,
                tiltDb: tiltVal,
                wNas: vs.wNas,
                nasZeroHz: vs.nasZeroHz,
                wLat: vs.wLat,
                creak: safeCreak,
                formants: guardedForm,
                bandwidths: vs.bandwidths,
            });
            prevExitF0 = f0Inst;
            prevExitFormants = guardedForm;
        }
        // =======================================================================
        // 2C. Synthesize Coda Consonants (Checked Unreleased, Glottal, Nasal, Liquid, Obstruent)
        // =======================================================================
        let codaCur = vEnd;
        for (let k = 0; k < pSyl.codaItems.length; k++) {
            const cItem = pSyl.codaItems[k];
            const sp = cItem.spec;
            const tC0 = codaCur;
            const tC1 = codaCur + cItem.durSec;
            if (cItem.isUnreleasedStop) {
                // Checked unreleased stop coda [-p̚, -t̚, -k̚]: silent occlusion, ZERO burst!
                landmarks.push(tC0);
                stopClosures.push({ start: tC0, end: tC1 });
                pushKnot(tC0 + 0.0015, {
                    f0: prevExitF0,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.14,
                    voicedStop: 0.0,
                    wNas: 0.0,
                    formants: sp.locus,
                });
                pushKnot(tC1 - 0.001, {
                    f0: prevExitF0,
                    av: 0.0,
                    ah: 0.0,
                    rd: baseRd + 0.18,
                    voicedStop: 0.0,
                    wNas: 0.0,
                    formants: sp.locus,
                });
                landmarks.push(tC1);
                prevExitFormants = sp.locus;
                prevEndedVoiced = false;
                addPhone(tC0, tC1, cItem.seg.raw, 'coda');
                addEvent(tC0, '唯闭收束', `${cItem.seg.raw} 入声唯闭塞尾`);
                guideSegments.push({
                    label: cItem.seg.raw,
                    pinyinPart: cItem.seg.raw,
                    role: 'coda',
                    hint: '唯闭塞音静默持阻（零爆破）',
                });
            }
            else if (cItem.isGlottalStop) {
                // Glottal stop coda [-ʔ]: clean silent pressed-glottis cutoff (creak <= 0.04, ZERO burst!)
                landmarks.push(tC0);
                stopClosures.push({ start: tC0, end: tC1 });
                pushKnot(tC0 + 0.0015, {
                    f0: prevExitF0 * 0.98,
                    av: 0.0,
                    ah: 0.0,
                    rd: 0.76,
                    creak: 0.04,
                    voicedStop: 0.0,
                    formants: prevExitFormants,
                });
                pushKnot(tC1 - 0.001, {
                    f0: prevExitF0 * 0.97,
                    av: 0.0,
                    ah: 0.0,
                    rd: 0.76,
                    creak: 0.0,
                    voicedStop: 0.0,
                    formants: prevExitFormants,
                });
                landmarks.push(tC1);
                prevEndedVoiced = false;
                addPhone(tC0, tC1, cItem.seg.raw, 'coda');
                addEvent(tC0, '喉塞急收', `${cItem.seg.raw} 紧喉截断`);
                guideSegments.push({
                    label: cItem.seg.raw,
                    pinyinPart: cItem.seg.raw,
                    role: 'coda',
                    hint: '声门紧闭急收',
                });
            }
            else if (sp.category === 'trill') {
                addEvent(tC0, '韵尾颤音', `${cItem.seg.raw} 韵尾颤音`);
                emitTrillTrajectory(tC0, tC1, sp, sp.locus, (tt) => {
                    const pr = evalProsodyForSyllable(pSyl, sylSeqIdx, tt);
                    prevExitF0 = pr.f0Hz;
                    return { f0Hz: pr.f0Hz, tiltDb: pr.tiltDb, ampMul: pr.ampMul };
                });
            }
            else if (sp.category === 'tap') {
                const tMid = 0.5 * (tC0 + tC1);
                const prMid = evalProsodyForSyllable(pSyl, sylSeqIdx, tMid);
                addEvent(tMid, '韵尾闪音', `${cItem.seg.raw} 韵尾轻击`);
                emitTapTrajectory(tC0, tC1, sp, prevExitFormants, sp.locus, prMid.f0Hz, prMid.ampMul, true);
                prevExitF0 = prMid.f0Hz;
                prevExitFormants = sp.locus;
                prevEndedVoiced = true;
                addPhone(tC0, tC1, cItem.seg.raw, 'coda');
                guideSegments.push({
                    label: cItem.seg.raw,
                    pinyinPart: cItem.seg.raw,
                    role: 'coda',
                    hint: '韵尾闪音',
                });
            }
            else if (sp.category === 'nasal' || sp.category === 'liquid' || sp.category === 'glide') {
                landmarks.push(tC0);
                const nCodaSteps = Math.max(3, Math.ceil(cItem.durSec / 0.008));
                for (let s = 0; s <= nCodaSteps; s++) {
                    const u = s / nCodaSteps;
                    const tt = tC0 + u * Math.max(0.001, cItem.durSec - 0.001);
                    const pr = evalProsodyForSyllable(pSyl, sylSeqIdx, tt);
                    const fadeTail = pSyl.isPhraseFinal && k === pSyl.codaItems.length - 1 && u > 0.62
                        ? 1.0 - 0.68 * cosSmooth((u - 0.62) / 0.38)
                        : 1.0 - 0.16 * u;
                    const form = blendIpaFormants(prevExitFormants, sp.locus, 0.55 + 0.45 * cosSmooth(u));
                    pushKnot(tt, {
                        f0: pr.f0Hz,
                        av: (sp.voiced ? sp.holdAv : 0.0) * pr.ampMul * fadeTail,
                        ah: sp.voiced ? sp.ahLevel : 0.45,
                        rd: baseRd + pr.rdDelta + 0.05,
                        tiltDb: pr.tiltDb + (sp.wNas > 0.4 ? 1.6 : 0.8),
                        wNas: sp.wNas,
                        nasZeroHz: sp.nasZeroHz,
                        wLat: sp.wLat,
                        creak: Math.min(0.045, pr.creak * 0.18),
                        formants: form,
                    });
                    prevExitF0 = pr.f0Hz;
                }
                prevExitFormants = sp.locus;
                prevEndedVoiced = sp.voiced;
                landmarks.push(tC1);
                addPhone(tC0, tC1, cItem.seg.raw, 'coda');
                addEvent(tC0, '韵尾起始', `${cItem.seg.raw} 响音韵尾`);
                guideSegments.push({
                    label: cItem.seg.raw,
                    pinyinPart: cItem.seg.raw,
                    role: 'coda',
                    hint: '响音韵尾收束',
                });
            }
            else if (sp.category === 'stop' || sp.category === 'affricate') {
                const closFrac = sp.category === 'stop' ? 0.68 : 0.45;
                const tRel = tC0 + cItem.durSec * closFrac;
                landmarks.push(tC0);
                stopClosures.push({ start: tC0, end: tRel });
                const barAv = sp.voiced ? sp.voiceBarAv * 0.85 : 0.0;
                pushKnot(tC0 + 0.002, {
                    f0: prevExitF0,
                    av: barAv,
                    ah: 0.0,
                    rd: baseRd + 0.12,
                    voicedStop: sp.voicedStop,
                    formants: sp.locus,
                });
                pushKnot(tRel - 0.001, {
                    f0: prevExitF0,
                    av: barAv * 0.7,
                    ah: 0.0,
                    rd: baseRd + 0.14,
                    voicedStop: sp.voicedStop,
                    formants: sp.locus,
                });
                landmarks.push(tRel);
                if (sp.category === 'stop') {
                    pushConsonantTurbulence('burst', 'burst', tRel, Math.min(tC1, tRel + Math.max(0.005, sp.burstSec)), sp, sp.burstAmp * 0.68);
                }
                else {
                    pushConsonantTurbulence('affricate', 'affricate_unasp', tRel, tC1, sp, sp.fricAmp * 0.78);
                }
                pushKnot(tC1 - 0.001, {
                    f0: prevExitF0,
                    av: 0.0,
                    ah: 0.06,
                    rd: baseRd + 0.18,
                    formants: sp.locus,
                });
                prevExitFormants = sp.locus;
                prevEndedVoiced = false;
                addPhone(tC0, tC1, cItem.seg.raw, 'coda');
                addEvent(tRel, '韵尾除阻', `${cItem.seg.raw} 韵尾释放`);
                guideSegments.push({
                    label: cItem.seg.raw,
                    pinyinPart: cItem.seg.raw,
                    role: 'coda',
                    hint: '塞/塞擦韵尾除阻',
                });
            }
            else {
                // Coda fricative / approximant (including French uvular [ʁ] regressive/final devoicing)
                landmarks.push(tC0);
                const followedByVoiceless = Boolean(nextAdjacentSyl &&
                    nextAdjacentSyl.onsetItems.length > 0 &&
                    !nextAdjacentSyl.onsetItems[0].spec.voiced) ||
                    (k + 1 < pSyl.codaItems.length && !pSyl.codaItems[k + 1].spec.voiced);
                const isDevoicedUvular = sp.base === 'ʁ' && (followedByVoiceless || pSyl.isPhraseFinal);
                if (sp.base !== 'ɦ' && sp.base !== 'h' && sp.fricAmp > 1e-4) {
                    const turbEnd = sp.voiced && !isDevoicedUvular
                        ? tC0 + cItem.durSec * 0.82
                        : tC1;
                    pushConsonantTurbulence('fricative', sp.useJetModel ? 'fricative_sib' : 'fricative', tC0, turbEnd, sp, sp.fricAmp * (isDevoicedUvular ? 1.05 : 0.85), { attackMs: 10.0, releaseMs: 16.0 });
                }
                if (sp.voiced) {
                    const nFricCodaSteps = Math.max(3, Math.ceil(cItem.durSec / 0.012));
                    for (let fs = 0; fs <= nFricCodaSteps; fs++) {
                        const u = fs / nFricCodaSteps;
                        const tt = tC0 + 0.0015 + u * Math.max(0.002, cItem.durSec - 0.0025);
                        const pr = evalProsodyForSyllable(pSyl, sylSeqIdx, tt);
                        const isTerminal = pSyl.isPhraseFinal && k === pSyl.codaItems.length - 1;
                        const taper = isDevoicedUvular
                            ? (1.0 - 0.88 * cosSmooth(u)) * 0.65
                            : isTerminal && u > 0.55
                                ? 1.0 - 0.85 * cosSmooth((u - 0.55) / 0.45)
                                : 1.0 - 0.22 * u;
                        const form = blendIpaFormants(prevExitFormants, sp.locus, 0.42 + 0.58 * cosSmooth(Math.min(1.0, u / 0.65)));
                        pushKnot(tt, {
                            f0: pr.f0Hz,
                            av: sp.holdAv * pr.ampMul * taper,
                            ah: sp.ahLevel * (1.0 - 0.5 * u),
                            rd: baseRd + pr.rdDelta + sp.onsetRdDelta + (isTerminal ? 0.14 * u : 0.04),
                            tiltDb: pr.tiltDb + 1.2 + (isTerminal ? 1.8 * u : 0.0),
                            wLat: sp.wLat,
                            creak: Math.min(0.04, pr.creak * 0.15),
                            formants: form,
                        });
                        prevExitF0 = pr.f0Hz;
                    }
                    prevEndedVoiced = !pSyl.isPhraseFinal;
                }
                else {
                    pushKnot(tC0 + 0.002, {
                        f0: prevExitF0,
                        av: 0.0,
                        ah: sp.base === 'h' ? sp.ahLevel * 0.75 : sp.ahLevel,
                        rd: baseRd + 0.16,
                        wLat: sp.wLat,
                        formants: sp.base === 'h' ? prevExitFormants : sp.locus,
                    });
                    pushKnot(tC1 - 0.001, {
                        f0: prevExitF0,
                        av: 0.0,
                        ah: 0.0,
                        rd: baseRd + 0.20,
                        formants: sp.base === 'h' ? prevExitFormants : sp.locus,
                    });
                    prevEndedVoiced = false;
                }
                landmarks.push(tC1);
                prevExitFormants = sp.base === 'h' || sp.base === 'ɦ' ? prevExitFormants : sp.locus;
                addPhone(tC0, tC1, cItem.seg.raw, 'coda');
                addEvent(tC0, '韵尾擦音', `${cItem.seg.raw} 韵尾擦音`);
                guideSegments.push({
                    label: cItem.seg.raw,
                    pinyinPart: cItem.seg.raw,
                    role: 'coda',
                    hint: '擦音韵尾',
                });
            }
            codaCur = tC1;
        }
        if (pSyl.codaItems.length === 0) {
            prevEndedVoiced = !pSyl.vocalicNodes[pSyl.vocalicNodes.length - 1].seg.modifiers.voiceless;
        }
        if (pSyl.isPhraseFinal) {
            landmarks.push(pSyl.tEnd);
            pushKnot(pSyl.tEnd + 0.003, {
                f0: prevExitF0 * 0.98,
                av: 0.0,
                ah: 0.0,
                rd: 1.32,
                tiltDb: 4.8,
                wNas: 0.0,
                wLat: 0.0,
                formants: prevExitFormants,
            });
        }
        addEvent(pSyl.tEnd, '音节结束', `${tok.ipa} 音节结束`);
        rawSyllablesGT.push({
            xmin: pSyl.tStart,
            xmax: pSyl.tEnd,
            text: tok.raw,
            pinyin: tok.ipa,
            phonetic: tok.ipa,
            tone: mapToneToSummaryInt(tok),
        });
    }
    // Final trailing silence & smooth terminal decay
    pushKnot(totalDuration, {
        f0: prevExitF0 * 0.95,
        av: 0.0,
        ah: 0.0,
        rd: 1.35,
        tiltDb: 5.2,
        formants: prevExitFormants,
    });
    addPhone(cursor, totalDuration, '', 'silence');
    // Build gapless monotonic [0, totalDuration] syllable groundTruth
    const syllablesGT = [];
    let sCur = 0.0;
    for (const sy of rawSyllablesGT) {
        if (sy.xmin > sCur + 1e-4) {
            syllablesGT.push({ xmin: sCur, xmax: sy.xmin, text: '', pinyin: '', tone: 0 });
        }
        const xmin = syllablesGT.length > 0 ? syllablesGT[syllablesGT.length - 1].xmax : sy.xmin;
        syllablesGT.push({ ...sy, xmin });
        sCur = sy.xmax;
    }
    if (totalDuration > sCur + 1e-4) {
        syllablesGT.push({ xmin: sCur, xmax: totalDuration, text: '', pinyin: '', tone: 0 });
    }
    if (syllablesGT.length > 0) {
        syllablesGT[syllablesGT.length - 1].xmax = totalDuration;
    }
    if (phonesGT.length > 0) {
        phonesGT[phonesGT.length - 1].xmax = totalDuration;
    }
    eventsGT.sort((a, b) => a.t - b.t);
    landmarks.sort((a, b) => a - b);
    let boundaryCount = 0;
    let lastBnd = -1.0;
    for (let i = 0; i < phonesGT.length - 1; i++) {
        const b = phonesGT[i].xmax;
        if (b <= 0.002 || b >= totalDuration - 0.002)
            continue;
        if (lastBnd >= 0 && b - lastBnd <= 1e-3)
            continue;
        boundaryCount++;
        lastBnd = b;
    }
    const targetGuide = {
        segments: guideSegments,
        segmentCount: guideSegments.length,
        boundaryCount,
        summary: `IPA 音段目标：共 ${guideSegments.length} 个音段（${boundaryCount} 条声学边界）`,
        ruleSummary: '静音留空，按各 IPA 音段声学边界切分起止位置',
    };
    const plan = {
        duration: totalDuration,
        voice,
        f0Ref: baseF0,
        vtScale: planVtScale,
        seed,
        noiseFloorDb: overrides.noiseFloorDb ?? null,
        knots,
        landmarks,
        stopClosures,
        consonants,
        pitchSmoothSec: 0.0045,
    };
    const hasLexicalTone = activeSylTokens.some((s) => s.tone.targets.length > 0 && s.tone.kind !== 'unmarked' && s.tone.kind !== 'accent');
    return {
        plan,
        groundTruth: {
            duration: totalDuration,
            syllables: syllablesGT,
            phones: phonesGT,
            events: eventsGT,
            targetGuide,
        },
        tokens: [...tokens],
        meta: {
            lang: 'ipa',
            voice,
            f0Ref: baseF0,
            vtScale,
            speed,
            syllableCount: activeSylTokens.length,
            hasLexicalTone,
            format: overrides.format ?? 'auto',
        },
    };
}
export function compileIpaUtterance(input, overrides = {}) {
    if (Array.isArray(input)) {
        return compileIpaFromTokens(input, overrides);
    }
    if (input &&
        typeof input === 'object' &&
        Array.isArray(input.tokens)) {
        return compileIpaFromTokens(input.tokens, overrides);
    }
    const tokens = parseIpaSequence(input, overrides);
    return compileIpaFromTokens(tokens, overrides);
}
