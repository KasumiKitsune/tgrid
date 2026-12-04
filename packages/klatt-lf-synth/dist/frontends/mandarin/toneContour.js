/**
 * klatt-lf-synth — Mandarin Tone Sandhi & PENTA Target-Approximation Prosody
 */
import { MANDARIN_NEUTRAL_TONE_WORDS } from './parser.js';
const FOOT_1_PLUS_2_LEAD_HANZI = new Set([
    '我', '你', '他', '她', '它', '很', '也', '只', '纸', '买', '打', '小', '老', '好',
    '有', '给', '想', '请', '找', '写', '讲', '洗', '养', '选', '管', '满', '总', '挺',
]);
const FOOT_1_PLUS_2_LEAD_PINYIN = new Set([
    'wo3', 'ni3', 'hen3', 'ye3', 'zhi3', 'mai3', 'da3', 'xiao3', 'lao3', 'hao3',
    'you3', 'gei3', 'xiang3', 'qing3', 'zhao3', 'xie3', 'jiang3', 'xi3', 'yang3',
]);
const FOOT_2_PLUS_1_COMPOUNDS_HANZI = new Set([
    '展览馆', '演讲稿', '选举法', '管理法', '手写体', '水果摊', '五百五', '总统府',
    '总理府', '辅导员', '保管员', '表演者', '洗脸水',
]);
const FOOT_2_PLUS_1_COMPOUNDS_PINYIN = new Set([
    'zhan3 lan3 guan3', 'yan3 jiang3 gao3', 'xuan3 ju3 fa3', 'guan3 li3 fa3',
    'shou3 xie3 ti3', 'shui3 guo3 tan1', 'wu3 bai3 wu3', 'zong3 tong3 fu3',
    'zong3 li3 fu3', 'xi3 lian3 shui3',
]);
const BU_NEUTRAL_COMPLEMENTS_PINYIN = new Set([
    'kan4 bu4 jian4', 'kan4 bu5 jian4',
    'ting1 bu4 jian4', 'ting1 bu5 jian4',
    'dui4 bu4 qi3', 'dui4 bu5 qi3',
    'lai2 bu4 ji2', 'lai2 bu5 ji2',
    'cha4 bu4 duo1', 'cha4 bu5 duo1',
    'liao3 bu4 qi3', 'liao3 bu5 qi3',
    'shuo1 bu4 ding4', 'shuo1 bu5 ding4',
    'mai3 bu4 qi3', 'mai3 bu5 qi3',
    'ji4 bu4 de2', 'ji4 bu5 de2',
    'she3 bu4 de2', 'she3 bu5 de2',
    'chi1 bu4 xia4', 'chi1 bu5 xia4',
    'shou4 bu4 liao3', 'shou4 bu5 liao3',
]);
const NEUTRAL_TONE_PINYIN_PAIRS = Object.freeze(Object.assign(Object.create(null), {
    'dong1 xi1': true,
    'zhi1 dao4': true,
    'xian1 sheng1': true,
    'peng2 you3': true,
    'di4 fang1': true,
    'bo1 li2': true,
    'pu2 tao2': true,
    'shi2 hou4': true,
    'shen2 me5': true,
    'zen3 me5': true,
    'xi3 huan1': true,
    'ming2 bai2': true,
}));
function isThreeSylOnePlusTwo(grp) {
    const hzStr = grp.map((t) => t.hanzi || '').join('');
    const pyStr = grp.map((t) => t.pinyin || '').join(' ');
    const leadHz = grp[0]?.hanzi ?? '';
    const leadPy = grp[0]?.pinyin ?? '';
    if (hzStr.length === 3) {
        if (FOOT_2_PLUS_1_COMPOUNDS_HANZI.has(hzStr))
            return false;
        if (leadHz && FOOT_1_PLUS_2_LEAD_HANZI.has(leadHz))
            return true;
    }
    if (FOOT_2_PLUS_1_COMPOUNDS_PINYIN.has(pyStr))
        return false;
    if (leadPy && FOOT_1_PLUS_2_LEAD_PINYIN.has(leadPy))
        return true;
    return false;
}
export function applyToneSandhi(tokens, enabled, lexicalNeutralTone = true) {
    const groups = [];
    let cur = [];
    for (const tok of tokens) {
        if (tok.kind === 'pause') {
            if (cur.length > 0)
                groups.push(cur);
            cur = [];
        }
        else {
            cur.push(tok);
        }
    }
    if (cur.length > 0)
        groups.push(cur);
    for (const grp of groups) {
        const L = grp.length;
        for (let i = 0; i < L; i++) {
            grp[i].surfaceTone = grp[i].tone ?? 5;
            grp[i].isPhraseInitial = i === 0;
            grp[i].isPhraseFinal = i === L - 1;
            grp[i].phraseLen = L;
            grp[i].phrasePos = L > 1 ? i / (L - 1) : 0.0;
            grp[i].downstepLevel = 0;
            grp[i].footRole = 'medial';
        }
        // Assign prosodic foot boundaries (1+2 vs 2+1 for 3-syl, 2+2 for 4-syl, clitic-aware for 5+)
        if (L === 1) {
            grp[0].footRole = 'mono';
        }
        else if (L === 2) {
            grp[0].footRole = 'foot_ini';
            grp[1].footRole = grp[1].tone === 5 ? 'clitic' : 'foot_fin';
        }
        else if (L === 3) {
            if (isThreeSylOnePlusTwo(grp)) {
                grp[0].footRole = 'foot_mono';
                grp[1].footRole = grp[1].tone === 5 ? 'clitic' : 'foot_ini';
                grp[2].footRole = grp[2].tone === 5 ? 'clitic' : 'foot_fin';
            }
            else {
                grp[0].footRole = 'foot_ini';
                grp[1].footRole = grp[1].tone === 5 ? 'clitic' : 'foot_fin';
                grp[2].footRole = grp[2].tone === 5 ? 'clitic' : 'foot_mono';
            }
        }
        else if (L === 4) {
            grp[0].footRole = 'foot_ini';
            grp[1].footRole = grp[1].tone === 5 ? 'clitic' : 'foot_fin';
            grp[2].footRole = 'foot_ini';
            grp[3].footRole = grp[3].tone === 5 ? 'clitic' : 'foot_fin';
        }
        else {
            let k = 0;
            while (k < L) {
                if (grp[k].tone === 5) {
                    grp[k].footRole = 'clitic';
                    k++;
                }
                else if (k + 1 < L && grp[k + 1].tone === 5) {
                    grp[k].footRole = 'foot_ini';
                    grp[k + 1].footRole = 'clitic';
                    k += 2;
                }
                else if (L - k === 3) {
                    if (isThreeSylOnePlusTwo([grp[k], grp[k + 1], grp[k + 2]])) {
                        grp[k].footRole = 'foot_mono';
                        grp[k + 1].footRole = 'foot_ini';
                        grp[k + 2].footRole = 'foot_fin';
                    }
                    else {
                        grp[k].footRole = 'foot_ini';
                        grp[k + 1].footRole = 'foot_fin';
                        grp[k + 2].footRole = 'foot_mono';
                    }
                    k += 3;
                }
                else if (k + 1 < L) {
                    grp[k].footRole = 'foot_ini';
                    grp[k + 1].footRole = 'foot_fin';
                    k += 2;
                }
                else {
                    grp[k].footRole = 'foot_fin';
                    k++;
                }
            }
        }
        if (enabled) {
            // 1) High-frequency lexical neutral-tone words (轻声词), controlled by lexicalNeutralTone
            if (lexicalNeutralTone) {
                for (let i = 0; i < L - 1; i++) {
                    const pairHz = (grp[i].hanzi || '') + (grp[i + 1].hanzi || '');
                    const pairPy = `${grp[i].pinyin ?? ''} ${grp[i + 1].pinyin ?? ''}`;
                    if ((pairHz.length === 2 && Object.hasOwn(MANDARIN_NEUTRAL_TONE_WORDS, pairHz)) ||
                        (!grp[i].hanzi && !grp[i + 1].hanzi && Object.hasOwn(NEUTRAL_TONE_PINYIN_PAIRS, pairPy))) {
                        grp[i + 1].surfaceTone = 5;
                        grp[i + 1].footRole = 'clitic';
                    }
                }
            }
            // 2) "不" (bu4) sandhi: A-不-A / V-不-C neutral tone, and bu4 + T4 -> bu2
            for (let i = 0; i < L; i++) {
                const isBu = (grp[i].pinyin === 'bu4' || grp[i].pinyin === 'bu5') &&
                    (!grp[i].hanzi || grp[i].hanzi === '不');
                if (!isBu)
                    continue;
                if (lexicalNeutralTone && i > 0 && i < L - 1) {
                    const triPy = `${grp[i - 1].pinyin ?? ''} ${grp[i].pinyin ?? ''} ${grp[i + 1].pinyin ?? ''}`;
                    if (grp[i - 1].pinyin === grp[i + 1].pinyin ||
                        BU_NEUTRAL_COMPLEMENTS_PINYIN.has(triPy)) {
                        grp[i].surfaceTone = 5;
                        grp[i].footRole = 'clitic';
                        continue;
                    }
                }
                if (grp[i].tone === 4 && i + 1 < L && grp[i + 1].surfaceTone === 4) {
                    grp[i].surfaceTone = 2;
                }
            }
            // 3) "一" (yi1) sandhi: V-一-V -> neutral, yi1 + T4 -> yi2, yi1 + T1/2/3 -> yi4
            for (let i = 0; i < L - 1; i++) {
                const isYi = grp[i].pinyin === 'yi1' &&
                    grp[i].tone === 1 &&
                    (!grp[i].hanzi || grp[i].hanzi === '一');
                if (!isYi)
                    continue;
                const prev = i > 0 ? grp[i - 1] : null;
                const next = grp[i + 1];
                // Ordinal (第一) or counting (一二三) keeps citation Tone 1
                if (prev && (prev.hanzi === '第' || prev.pinyin === 'di4'))
                    continue;
                if (next &&
                    (next.hanzi === '二' || next.pinyin === 'er4') &&
                    (i === 0 || prev?.hanzi === '零')) {
                    continue;
                }
                if (lexicalNeutralTone && prev && next && prev.pinyin === next.pinyin) {
                    grp[i].surfaceTone = 5;
                    grp[i].footRole = 'clitic';
                }
                else if (next.surfaceTone === 4 ||
                    (next.surfaceTone === 5 && (next.hanzi === '个' || next.pinyin === 'ge5'))) {
                    grp[i].surfaceTone = 2;
                }
                else if (next.surfaceTone === 1 ||
                    next.surfaceTone === 2 ||
                    next.surfaceTone === 3) {
                    grp[i].surfaceTone = 4;
                }
            }
            // 4) Cyclic foot-domain T3 sandhi genuinely driven by footRole:
            //    Pass A (intra-foot): T3 + T3 within the same prosodic foot -> T2 + T3
            for (let i = 0; i < L - 1; i++) {
                const sameFoot = grp[i].footRole !== 'foot_fin' &&
                    grp[i].footRole !== 'foot_mono' &&
                    grp[i + 1].footRole !== 'foot_ini';
                if (sameFoot && grp[i].surfaceTone === 3 && grp[i + 1].surfaceTone === 3) {
                    grp[i].surfaceTone = 2;
                }
            }
            //    Pass B (cross-foot): remaining adjacent T3 + T3 across foot boundary -> T2 + T3
            //    (In [1+2] like 纸老虎/我很好/买水果, Pass A already made syl[1]=2, so syl[0]=3 stays Half-T3!)
            for (let i = 0; i < L - 1; i++) {
                if (grp[i].surfaceTone === 3 && grp[i + 1].surfaceTone === 3) {
                    grp[i].surfaceTone = 2;
                }
            }
            //    Pass C (Half-T3): any non-phrase-final T3 becomes Half-T3 (30 = 21 low dipping)
            for (let i = 0; i < L - 1; i++) {
                if (grp[i].surfaceTone === 3) {
                    grp[i].surfaceTone = 30;
                }
            }
            // 5) Prosodic-foot-aware T4 downstep
            let t4Run = 0;
            for (let i = 0; i < L; i++) {
                if ((grp[i].footRole === 'foot_ini' || grp[i].footRole === 'foot_mono') && t4Run > 0) {
                    t4Run = 0.35;
                }
                if (grp[i].surfaceTone === 4) {
                    grp[i].downstepLevel = t4Run;
                    t4Run += 1.0;
                }
                else {
                    t4Run = 0;
                }
            }
        }
    }
}
/**
 * Evaluate canonical Mandarin tone target + PENTA laryngeal carryover inertia.
 * Specifically guards low Half-T3/T3 from high carryover contamination so "ni3 hao3"
 * hits an authentic low [21] valley rather than sounding like falling Tone 4 ("ni3 hao4").
 */
export function evalToneContour(surfaceTone, u, prevTone, phrasePos, downstepLevel, isPhraseFinal, prevEndSt = null, phraseLen = 1) {
    let st = 0.0;
    let rdMod = 0.0;
    let creak = 0.0;
    const isConn = phraseLen >= 3;
    const spanScale = isConn ? (isPhraseFinal ? 0.80 : 0.70) : 1.0;
    const decl = (isConn ? -1.25 : -0.72) * phrasePos;
    switch (surfaceTone) {
        case 1: // 55 high level (warm human micro-arch, gentle settle)
            st = 3.20 + 0.22 * Math.sin(Math.PI * u) - 0.18 * u;
            rdMod = -0.04;
            break;
        case 2: // 35 mid-rising (natural scoop at u=0.18, decisive convex climb right to u=1.0)
            st = -1.05 - 0.42 * Math.sin(Math.PI * Math.min(1.0, u * 1.65)) + 4.55 * Math.pow(u, 1.28);
            rdMod = 0.04 - 0.08 * u;
            break;
        case 30: // Half-T3 (21 low dipping: enters low register rapidly, smooth low valley)
            st = -2.05 - 2.35 * Math.sin(0.5 * Math.PI * Math.pow(u, 0.78));
            rdMod = 0.18 + 0.14 * u;
            creak = u > 0.42 ? 0.14 * Math.sin(Math.PI * ((u - 0.42) / 0.58)) : 0.0;
            break;
        case 3: // Full T3 (213/214: deep low valley at u=0.56, graceful non-theatrical phrase-final rebound)
            if (u < 0.56) {
                const p = u / 0.56;
                st = -1.45 - 2.95 * Math.sin(0.5 * Math.PI * p);
                rdMod = 0.16 + 0.22 * p;
                creak = p > 0.48 ? 0.18 * ((p - 0.48) / 0.52) : 0.0;
            }
            else {
                const p = (u - 0.56) / 0.44;
                const rebound = isPhraseFinal ? 2.15 : 1.75;
                st = -4.40 + rebound * Math.pow(p, 1.30);
                rdMod = 0.38 - 0.16 * p;
                creak = Math.max(0.0, 0.18 * (1.0 - p * 1.8));
            }
            break;
        case 4: { // 51 high-falling (natural convex peak around u=0.14 then crisp authoritative fall)
            const stepDrop = Math.min(2.25, downstepLevel * 1.35);
            const convexRise = 0.52 * Math.sin(Math.PI * Math.min(1.0, u / 0.26));
            const fall = 6.65 * Math.pow(Math.max(0.0, u - 0.05) / 0.95, 1.15);
            st = 3.90 - stepDrop + convexRise - fall;
            rdMod = -0.06 + 0.24 * u;
            break;
        }
        case 5:
        default: {
            // Mandarin neutral-tone targets conditioned on preceding tone
            if (prevTone === 3 || prevTone === 30) {
                st = 0.4 + 1.1 * Math.sin(0.5 * Math.PI * u);
            }
            else if (prevTone === 1) {
                st = 0.2 - 2.1 * u;
            }
            else if (prevTone === 2) {
                st = 0.6 - 2.2 * u;
            }
            else {
                st = -2.1 - 1.5 * u;
            }
            rdMod = 0.28;
            break;
        }
    }
    let outSt = st * spanScale + decl;
    // PENTA laryngeal carryover: smooth physiological glide in connected phrases while keeping T3 valley clear!
    if (prevEndSt !== null) {
        const isLowTarget = surfaceTone === 3 || surfaceTone === 30;
        const carrySpan = isLowTarget ? (isConn ? 0.24 : 0.18) : (isConn ? 0.44 : 0.30);
        const carryMaxW = isLowTarget ? (isConn ? 0.30 : 0.20) : (isConn ? 0.54 : 0.38);
        if (u < carrySpan) {
            const wCarry = carryMaxW * Math.pow(1.0 - u / carrySpan, 1.85);
            outSt = outSt * (1.0 - wCarry) + prevEndSt * wCarry;
        }
    }
    return { st: outSt, rdMod, creak };
}
