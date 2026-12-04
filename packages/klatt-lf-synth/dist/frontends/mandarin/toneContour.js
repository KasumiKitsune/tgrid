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
    'wo3 men2': true,
    'wo3 men5': true,
    'ni3 men2': true,
    'ni3 men5': true,
    'ta1 men2': true,
    'ta1 men5': true,
    'zan2 men2': true,
    'zan2 men5': true,
    'zhe4 ge4': true,
    'zhe4 ge5': true,
    'na4 ge4': true,
    'na4 ge5': true,
    'zhe4 me5': true,
    'na4 me5': true,
    'jue2 de2': true,
    'jue2 de5': true,
    'gu1 niang2': true,
    'gu1 niang5': true,
    'qun2 zi3': true,
    'qun2 zi5': true,
    'shi4 zi3': true,
    'shi4 zi5': true,
}));
/**
 * Disyllabic function words / pronouns / demonstratives / discourse connectives
 * whose initial syllable carries lighter prosodic prominence in connected phrases.
 */
const WEAK_FUNC_DISYLLABIC_HANZI = new Set([
    '我们', '你们', '他们', '她们', '它们', '咱们',
    '这个', '那个', '什么', '怎么', '这么', '那么',
    '这些', '那些', '这里', '那里', '哪里',
    '其实', '已经', '可以', '因为', '所以', '如果', '虽然', '但是', '觉得',
]);
const WEAK_FUNC_DISYLLABIC_PINYIN = new Set([
    'wo3 men5', 'ni3 men5', 'ta1 men5', 'zan2 men5',
    'zhe4 ge5', 'na4 ge5', 'shen2 me5', 'zen3 me5', 'zhe4 me5', 'na4 me5',
]);
/**
 * Monosyllabic adverbs, prepositions, and light verbs that stand as weak monosyllabic
 * prosodic hosts (`foot_mono`) before disyllabic lexical words in connected speech.
 */
const MONO_FUNC_HANZI = new Set([
    '去', '在', '到', '给', '把', '被', '让', '从', '向', '跟', '和',
    '真', '很', '太', '更', '最', '都', '也', '还', '就', '才', '又', '再',
    '说', '是',
]);
const SINGULAR_PRONOUN_HANZI = new Set(['我', '你', '他', '她', '它']);
/**
 * Unstressed grammatical particles / modal clitics (`吧, 吗, 呢, 了, 的, 着, 得, 过, 啊, 们, 么`).
 */
const GRAMMATICAL_PARTICLE_HANZI = new Set([
    '吧', '吗', '呢', '了', '的', '着', '啊', '呀', '哇', '啦', '们', '么',
]);
// ---------------------------------------------------------------------------
// Packed Prosody Descriptor Encoding (via `downstepLevel` numeric channel)
// ---------------------------------------------------------------------------
// Values < 64 represent plain numeric downstep levels (0..4) for direct unit calls.
// Values >= 64 pack quantized T4 downstep (bits 0..5, 0.05 increments) + prosodic flags:
const PROSODY_PACK_MAGIC = 64;
const FLAG_HALF_T4 = 128; // T4 + T4 -> 53 + 51 pre-T4 half-fall
const FLAG_WEAK_FUNC = 256; // Reduced function-word / pronoun / adverb span
const FLAG_IN_QUESTION = 512; // Interrogative phrase (吗 / 呢？ / ? / ？)
const FLAG_QUESTION_TAIL = 1024; // Phrase-final particle / syllable carrying question lift
const FLAG_COMMA_CONT = 2048; // Non-terminal clause continuation (、 / ， / / / ；)
const FLAG_PRE_CLITIC = 4096; // Full-toned syllable immediately preceding neutral clitic
const FLAG_TONE_DRILL = 8192; // Minimal-pair 4-tone paradigm drill (e.g. ma1 ma2 ma3 ma4)
const FLAG_NUCLEAR_FINAL_HEAD = 16384; // Last full-toned syllable before phrase-final clitic(s)
function encodeProsodyState(state) {
    const quantStep = Math.max(0, Math.min(63, Math.round(state.step / 0.05)));
    let bits = PROSODY_PACK_MAGIC | quantStep;
    if (state.isHalfT4)
        bits |= FLAG_HALF_T4;
    if (state.isWeakFunc)
        bits |= FLAG_WEAK_FUNC;
    if (state.inQuestion)
        bits |= FLAG_IN_QUESTION;
    if (state.isQuestionTail)
        bits |= FLAG_QUESTION_TAIL;
    if (state.isCommaCont)
        bits |= FLAG_COMMA_CONT;
    if (state.isPreClitic)
        bits |= FLAG_PRE_CLITIC;
    if (state.isToneDrill)
        bits |= FLAG_TONE_DRILL;
    if (state.isNuclearFinalHead)
        bits |= FLAG_NUCLEAR_FINAL_HEAD;
    return bits;
}
function decodeProsodyState(rawDownstep, surfaceTone) {
    if (Number.isFinite(rawDownstep) &&
        rawDownstep >= PROSODY_PACK_MAGIC &&
        Math.abs(rawDownstep - Math.round(rawDownstep)) < 1e-6) {
        const bits = Math.round(rawDownstep);
        return {
            step: (bits & 63) * 0.05,
            isHalfT4: Boolean(bits & FLAG_HALF_T4) || surfaceTone === 40,
            isWeakFunc: Boolean(bits & FLAG_WEAK_FUNC),
            inQuestion: Boolean(bits & FLAG_IN_QUESTION),
            isQuestionTail: Boolean(bits & FLAG_QUESTION_TAIL),
            isCommaCont: Boolean(bits & FLAG_COMMA_CONT),
            isPreClitic: Boolean(bits & FLAG_PRE_CLITIC),
            isToneDrill: Boolean(bits & FLAG_TONE_DRILL),
            isNuclearFinalHead: Boolean(bits & FLAG_NUCLEAR_FINAL_HEAD),
        };
    }
    return {
        step: Number.isFinite(rawDownstep) ? Math.max(0, rawDownstep) : 0,
        isHalfT4: surfaceTone === 40,
        isWeakFunc: false,
        inQuestion: false,
        isQuestionTail: false,
        isCommaCont: false,
        isPreClitic: false,
        isToneDrill: false,
        isNuclearFinalHead: false,
    };
}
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
function isPedagogicalToneDrill(grp) {
    if (grp.length < 3 || grp.length > 4)
        return false;
    const base0 = `${grp[0].initial ?? ''}_${grp[0].final ?? ''}`;
    for (let i = 1; i < grp.length; i++) {
        if (`${grp[i].initial ?? ''}_${grp[i].final ?? ''}` !== base0)
            return false;
    }
    const tones = new Set(grp.map((t) => t.tone ?? 5));
    return tones.size >= 3;
}
function countContiguousFullToned(grp, startIdx) {
    let n = 0;
    for (let j = startIdx; j < grp.length; j++) {
        if (grp[j].surfaceTone === 5 || grp[j].tone === 5)
            break;
        n++;
    }
    return n;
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
        const isToneDrill = isPedagogicalToneDrill(grp);
        // Pre-apply lexical neutral-tone words before foot grouping when enabled so
        // disyllabic words (`我们`, `这个`, `东西`, `知道`, `觉得`, etc.) align feet cleanly!
        if (enabled && lexicalNeutralTone) {
            for (let i = 0; i < L - 1; i++) {
                const pairHz = (grp[i].hanzi || '') + (grp[i + 1].hanzi || '');
                const pairPy = `${grp[i].pinyin ?? ''} ${grp[i + 1].pinyin ?? ''}`;
                if ((pairHz.length === 2 && Object.hasOwn(MANDARIN_NEUTRAL_TONE_WORDS, pairHz)) ||
                    (!grp[i].hanzi && !grp[i + 1].hanzi && Object.hasOwn(NEUTRAL_TONE_PINYIN_PAIRS, pairPy))) {
                    grp[i + 1].surfaceTone = 5;
                }
            }
            for (let i = 0; i < L; i++) {
                if (grp[i].tone === 5 && grp[i].hanzi && GRAMMATICAL_PARTICLE_HANZI.has(grp[i].hanzi)) {
                    grp[i].surfaceTone = 5;
                }
            }
        }
        // Assign prosodic foot boundaries (1+2 vs 2+1 for 3-syl, clitic- & function-word-aware for 4+)
        const isCliticAt = (idx) => grp[idx].surfaceTone === 5 || grp[idx].tone === 5;
        if (L === 1) {
            grp[0].footRole = isCliticAt(0) ? 'clitic' : 'mono';
        }
        else if (L === 2) {
            grp[0].footRole = isCliticAt(0) ? 'clitic' : 'foot_ini';
            grp[1].footRole = isCliticAt(1) ? 'clitic' : 'foot_fin';
        }
        else if (L === 3) {
            if (isThreeSylOnePlusTwo(grp)) {
                grp[0].footRole = 'foot_mono';
                grp[1].footRole = isCliticAt(1) ? 'clitic' : 'foot_ini';
                grp[2].footRole = isCliticAt(2) ? 'clitic' : 'foot_fin';
            }
            else {
                grp[0].footRole = 'foot_ini';
                grp[1].footRole = isCliticAt(1) ? 'clitic' : 'foot_fin';
                grp[2].footRole = isCliticAt(2) ? 'clitic' : 'foot_mono';
            }
        }
        else {
            let k = 0;
            while (k < L) {
                if (isCliticAt(k)) {
                    grp[k].footRole = 'clitic';
                    k++;
                    continue;
                }
                if (k + 1 < L && isCliticAt(k + 1)) {
                    grp[k].footRole = 'foot_ini';
                    grp[k + 1].footRole = 'clitic';
                    k += 2;
                    while (k < L && isCliticAt(k)) {
                        grp[k].footRole = 'clitic';
                        k++;
                    }
                    continue;
                }
                const runLen = countContiguousFullToned(grp, k);
                const hz = grp[k].hanzi ?? '';
                // Align monosyllabic function words (`真`, `去`, `很`) as `foot_mono` when followed
                // by an even number of content syllables (e.g. `真+不错`, `去+公园散步`, `很+容易解决`)
                const alignsOddRun = runLen >= 3 && runLen % 2 === 1 && hz.length > 0 && MONO_FUNC_HANZI.has(hz);
                // Align leading singular pronoun before 2-syl verb + resultative + clitic (e.g. `你+准备+好了吗`)
                const alignsLeadPronounBeforeClitic = k === 0 &&
                    runLen === 4 &&
                    k + 4 < L &&
                    isCliticAt(k + 4) &&
                    hz.length > 0 &&
                    SINGULAR_PRONOUN_HANZI.has(hz);
                if (alignsOddRun || alignsLeadPronounBeforeClitic) {
                    grp[k].footRole = 'foot_mono';
                    k += 1;
                }
                else if (runLen === 3) {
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
                else if (k + 1 < L && !isCliticAt(k + 1)) {
                    grp[k].footRole = 'foot_ini';
                    grp[k + 1].footRole = 'foot_fin';
                    k += 2;
                }
                else {
                    grp[k].footRole = 'foot_mono';
                    k += 1;
                }
            }
        }
        if (enabled) {
            // 1) Ensure lexical neutral-tone clitic roles are marked cleanly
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
                    (next.surfaceTone === 5 &&
                        (next.tone === 4 ||
                            (next.hanzi && '个下样块次会面半步件句岁阵辈串片'.includes(next.hanzi)) ||
                            next.pinyin === 'ge5' ||
                            next.pinyin === 'xia5' ||
                            next.pinyin === 'yang5' ||
                            next.pinyin === 'kuai5' ||
                            next.pinyin === 'kuair5' ||
                            next.pinyin === 'huir5'))) {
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
            // Identify the last full-toned syllable before any phrase-final clitic tail (`散步吧` -> `步`)
            let lastFullTonedIdx = -1;
            for (let i = L - 1; i >= 0; i--) {
                if (grp[i].surfaceTone !== 5) {
                    lastFullTonedIdx = i;
                    break;
                }
            }
            // 5) Connected-speech weak function-word rhythm & prominence softening (L >= 3)
            const weakFlags = new Array(L).fill(false);
            if (L >= 3 && !isToneDrill) {
                for (let i = 0; i < L - 1; i++) {
                    const pairHz = (grp[i].hanzi || '') + (grp[i + 1].hanzi || '');
                    const pairPy = `${grp[i].pinyin ?? ''} ${grp[i + 1].pinyin ?? ''}`;
                    if ((pairHz.length === 2 && WEAK_FUNC_DISYLLABIC_HANZI.has(pairHz)) ||
                        WEAK_FUNC_DISYLLABIC_PINYIN.has(pairPy)) {
                        // Keep full prominence if this head is the nuclear phrase-final anchor (`你觉得呢？` -> `觉`)
                        if (i !== lastFullTonedIdx) {
                            weakFlags[i] = true;
                            if (grp[i].footRole === 'foot_ini') {
                                grp[i].footRole = 'weak_ini';
                            }
                        }
                    }
                }
                for (let i = 0; i < L - 1; i++) {
                    const hz = grp[i].hanzi ?? '';
                    if (i !== lastFullTonedIdx &&
                        hz &&
                        (MONO_FUNC_HANZI.has(hz) ||
                            (SINGULAR_PRONOUN_HANZI.has(hz) && grp[i].footRole === 'foot_mono'))) {
                        weakFlags[i] = true;
                    }
                }
            }
            // 6) Phrase-level Interrogative Lift (`吗 / 呢？` / `? / ？`) & Comma Continuation
            const lastTok = grp[L - 1];
            const endPunct = lastTok.text ?? '';
            const hasQuestionMark = endPunct.includes('?') || endPunct.includes('？');
            const endsWithMaParticle = lastTok.hanzi === '吗' && lastTok.surfaceTone === 5;
            const endsWithNeParticle = lastTok.hanzi === '呢' &&
                lastTok.surfaceTone === 5 &&
                (hasQuestionMark || endPunct.length === 0);
            const inQuestion = hasQuestionMark || endsWithMaParticle || endsWithNeParticle;
            const isCommaCont = !inQuestion && /[,，、\/;；:：]/.test(endPunct);
            const questionTailFlags = new Array(L).fill(false);
            if (inQuestion) {
                questionTailFlags[L - 1] = true;
                if (lastTok.surfaceTone === 5 && L >= 2 && grp[L - 2].surfaceTone === 5) {
                    questionTailFlags[L - 2] = true;
                }
            }
            // 7) Double-T4 Half-Fall Sandhi (T4 + T4 -> 53 + 51) & Prosodic-Foot T4 Catathesis
            let t4Run = 0.0;
            let prevWasHalfT4 = false;
            for (let i = 0; i < L; i++) {
                const fr = grp[i].footRole;
                if (!prevWasHalfT4 &&
                    (fr === 'foot_ini' || fr === 'weak_ini' || fr === 'foot_mono') &&
                    t4Run > 0) {
                    t4Run *= 0.45;
                }
                const isHalfT4 = !isToneDrill &&
                    i + 1 < L &&
                    grp[i].surfaceTone === 4 &&
                    grp[i + 1].surfaceTone === 4;
                const isPreClitic = i + 1 < L && grp[i].surfaceTone !== 5 && grp[i + 1].surfaceTone === 5;
                const isNuclearFinalHead = i === lastFullTonedIdx && i < L - 1;
                let stepForSyl = 0.0;
                if (grp[i].surfaceTone === 4) {
                    stepForSyl = t4Run;
                    // After a 53 half-fall, the culminating 51 T4 keeps an authoritative high onset
                    t4Run = Math.min(1.45, t4Run + (isHalfT4 ? 0.25 : 0.65));
                    prevWasHalfT4 = isHalfT4;
                }
                else if (grp[i].surfaceTone === 5) {
                    t4Run *= 0.5;
                    prevWasHalfT4 = false;
                }
                else {
                    t4Run = 0.0;
                    prevWasHalfT4 = false;
                }
                grp[i].downstepLevel = encodeProsodyState({
                    step: stepForSyl,
                    isHalfT4,
                    isWeakFunc: weakFlags[i],
                    inQuestion,
                    isQuestionTail: questionTailFlags[i],
                    isCommaCont,
                    isPreClitic,
                    isToneDrill,
                    isNuclearFinalHead,
                });
            }
        }
    }
}
/**
 * Evaluate canonical Mandarin tone target + Xu Yi PENTA asymptotic target approximation.
 *
 * Key prosodic properties:
 * 1. Double-T4 half-fall sandhi (`T4 + T4 -> 53 + 51`): pre-T4 falls only halfway to mid
 *    register (~42%-45% narrower drop), while the culminating T4 completes the full `51` fall.
 * 2. PENTA cross-syllable laryngeal inertia: the first ~30%-38% of each syllable smoothly
 *    carries over `prevEndSt` via a C1 Hermite curve before asymptotically converging onto
 *    the underlying tone target (`T4+T2` "问题" & `T2+T4` "不错/容易" form seamless arcs,
 *    while high-onset T1/T4 after low Half-T3 or neutral clitics reset cleanly).
 * 3. Phrase-medial tonal span compression (~24%-28% on content words, deeper on function words)
 *    while preserving 100% vivid teaching range on 1-2 syllable minimal pairs & 4-tone drills.
 * 4. Pure modal phonation: `creak = 0` across all connected phrases and phrase endings
 *    (only isolated 1-char citation T3 valley retains subtle `< 0.02` physiological cue);
 *    `rdMod` strictly bounded within `[-0.04, +0.04]`.
 */
export function evalToneContour(surfaceTone, u, prevTone, phrasePos, downstepLevel, isPhraseFinal, prevEndSt = null, phraseLen = 1) {
    const uClamped = Math.max(0.0, Math.min(1.0, u));
    const prosody = decodeProsodyState(downstepLevel, surfaceTone);
    const effTone = surfaceTone === 40 ? 4 : surfaceTone;
    const isConn = phraseLen >= 3 && !prosody.isToneDrill;
    const actsAsNuclearFinal = isPhraseFinal || prosody.isNuclearFinalHead;
    const spanScale = isConn
        ? actsAsNuclearFinal && !prosody.isHalfT4
            ? effTone === 5
                ? 0.78
                : 0.82
            : prosody.isWeakFunc
                ? 0.60
                : 0.74
        : 1.0;
    // Phrase-level baseline: declarative declination vs comma continuation vs question lift
    let phraseBaseline = 0.0;
    if (prosody.inQuestion) {
        const gentleDecl = -0.18 * phrasePos;
        const globalQuestionLift = 0.95 * Math.pow(Math.max(0.0, (phrasePos - 0.30) / 0.70), 1.28);
        phraseBaseline = gentleDecl + globalQuestionLift;
        if (isPhraseFinal && effTone !== 5) {
            // Tone 4 in final question position (`今天去不去？`) shifts its entire register upward
            // while preserving a decisive downward 51 contour; T1/T2/T3 add an upward tail buoy.
            phraseBaseline +=
                effTone === 4 ? 1.55 : 1.05 + 1.05 * Math.pow(uClamped, 1.10);
        }
    }
    else if (prosody.isCommaCont) {
        phraseBaseline = (isConn ? -0.76 : -0.40) * phrasePos;
        if (isPhraseFinal && effTone !== 5 && effTone !== 3) {
            phraseBaseline += 0.36 * Math.pow(uClamped, 1.35);
        }
    }
    else {
        phraseBaseline = (isConn ? -1.00 : -0.52) * phrasePos;
    }
    let st = 0.0;
    let rdMod = 0.0;
    let creak = 0.0;
    switch (effTone) {
        case 1: // 55 high level (warm human micro-arch, steady poise)
            st = 3.15 + 0.20 * Math.sin(Math.PI * uClamped) - 0.14 * uClamped;
            rdMod = -0.025;
            break;
        case 2: // 35 mid-rising (terrace-smoothed in connected T2+T2 sequences like "银行行")
            if (isConn && prevTone === 2) {
                st =
                    -0.55 -
                        0.16 * Math.sin(Math.PI * Math.min(1.0, uClamped * 1.60)) +
                        3.62 * Math.pow(uClamped, 1.24);
            }
            else {
                st =
                    -1.08 -
                        0.34 * Math.sin(Math.PI * Math.min(1.0, uClamped * 1.55)) +
                        4.32 * Math.pow(uClamped, 1.16);
            }
            rdMod = 0.020 - 0.040 * uClamped;
            break;
        case 30: // Half-T3 (21 low dipping: enters low register smoothly, pure modal voice)
            st = -1.85 - 2.20 * Math.sin(0.5 * Math.PI * Math.pow(uClamped, 0.80));
            rdMod = 0.016 + 0.020 * uClamped;
            creak = 0.0;
            break;
        case 3: // Full T3 (213/214: deep low valley at u=0.54, graceful phrase-final rebound)
            if (uClamped < 0.54) {
                const p = uClamped / 0.54;
                st = -1.40 - 2.85 * Math.sin(0.5 * Math.PI * p);
            }
            else {
                const p = (uClamped - 0.54) / 0.46;
                const rebound = isPhraseFinal ? (prosody.isCommaCont ? 1.45 : 2.05) : 1.65;
                st = -4.25 + rebound * Math.pow(p, 1.28);
            }
            rdMod = 0.018 + 0.020 * Math.sin(Math.PI * Math.min(1.0, uClamped / 0.78));
            // Only isolated single-character citation T3 valley retains tiny (<0.025) physiological cue
            if (phraseLen === 1 && !prosody.inQuestion && uClamped > 0.28 && uClamped < 0.68) {
                creak = 0.018 * Math.sin(Math.PI * ((uClamped - 0.28) / 0.40));
            }
            break;
        case 4: {
            // Tone 4:
            // - Pre-T4 Half-Fall (53): drops ~3.25 st to mid register (~44% narrower than full 6.15 st fall)
            // - Connected phrase-medial T4: moderated slope & excursion (gentle on "这个问题")
            // - Citation / culminating nuclear T4 (51): crisp full fall to low register
            const stepDrop = Math.min(1.50, prosody.step * 0.90);
            if (prosody.isHalfT4) {
                const onsetPeak = 3.55 - stepDrop * 0.50;
                const convexArch = 0.28 * Math.sin(Math.PI * Math.min(1.0, uClamped / 0.28));
                const halfFall = 3.16 * Math.pow(Math.max(0.0, uClamped - 0.06) / 0.94, 1.05);
                st = onsetPeak + convexArch - halfFall;
                rdMod = -0.025 + 0.035 * uClamped;
            }
            else if (isConn && !actsAsNuclearFinal) {
                const onsetPeak = (prosody.isPreClitic ? 3.12 : 3.32) - stepDrop * 0.75;
                const convexArch = 0.26 * Math.sin(Math.PI * Math.min(1.0, uClamped / 0.28));
                const medialFallAmp = prosody.isPreClitic ? 4.35 : 4.75;
                const fall = medialFallAmp * Math.pow(Math.max(0.0, uClamped - 0.06) / 0.94, 1.08);
                st = onsetPeak + convexArch - fall;
                rdMod = -0.025 + 0.045 * uClamped;
            }
            else {
                const onsetPeak = 3.72 - stepDrop;
                // Slightly broader dome peak when following Half-T4 (`53 -> 51`) so peak isn't clipped by carryover
                const peakWidth = prevTone === 4 ? 0.32 : 0.25;
                const fallStart = prevTone === 4 ? 0.08 : 0.05;
                const convexArch = 0.46 * Math.sin(Math.PI * Math.min(1.0, uClamped / peakWidth));
                const questionSoftMul = prosody.inQuestion && isPhraseFinal ? 0.84 : 1.0;
                const fullFall = 6.25 *
                    questionSoftMul *
                    Math.pow(Math.max(0.0, uClamped - fallStart) / (1.0 - fallStart), 1.14);
                st = onsetPeak + convexArch - fullFall;
                rdMod = -0.030 + 0.060 * uClamped;
            }
            break;
        }
        case 5:
        default: {
            // Mandarin neutral-tone targets conditioned on preceding tone & interrogative mood
            if (prosody.inQuestion && prosody.isQuestionTail) {
                if (isPhraseFinal) {
                    st = 1.00 + 2.10 * Math.pow(uClamped, 0.88);
                }
                else if (prevTone === 1 || prevTone === 2) {
                    // Smooth upward bridge after high/rising head (`你觉得呢？` -> `得`)
                    st = 0.65 + 0.90 * uClamped;
                }
                else {
                    // Smooth upward bridge after low/falling head (`你准备好了吗？` -> `了`)
                    st = -0.30 + 1.35 * uClamped;
                }
            }
            else if (prevTone === 3 || prevTone === 30) {
                if (isConn && !isPhraseFinal) {
                    // Light conversational post-T3 clitic in connected speech (`我们一起...` -> `们`)
                    st = -0.65 + 0.55 * Math.sin(0.5 * Math.PI * uClamped);
                }
                else {
                    st = 0.20 + 0.95 * Math.sin(0.5 * Math.PI * uClamped);
                }
            }
            else if (prevTone === 1) {
                st = 0.30 - 1.85 * uClamped;
            }
            else if (prevTone === 2) {
                st = 0.50 - 1.95 * uClamped;
            }
            else {
                st = -1.25 - 1.05 * uClamped;
            }
            rdMod = 0.034;
            break;
        }
    }
    let outSt = st * spanScale + phraseBaseline;
    // Xu Yi PENTA cross-syllable laryngeal inertia & asymptotic target approximation:
    // Smooth C1 Hermite glide over the initial 30%-38% of the rhyme while protecting low T3 valleys
    // and allowing clean cricothyroid reset into high-onset tones (T1/T4) after Half-T3 or neutral clitics.
    if (prevEndSt !== null) {
        const isLowTarget = effTone === 3 || effTone === 30;
        const isHighAfterLowOrClitic = (prevTone === 3 || prevTone === 30 || prevTone === 5) &&
            (effTone === 1 || effTone === 4);
        const isSecondOfDoubleT4 = prevTone === 4 && effTone === 4;
        let carrySpan;
        let carryW0;
        if (prosody.isToneDrill) {
            carrySpan = isLowTarget ? 0.18 : 0.24;
            carryW0 = isLowTarget ? 0.25 : 0.42;
        }
        else if (isLowTarget) {
            carrySpan = isConn ? 0.30 : 0.22;
            carryW0 = isConn ? 0.56 : 0.36;
        }
        else if (isHighAfterLowOrClitic) {
            // Cricothyroid resets cleanly during consonant onset after Half-T3 (`你好世界`) or neutral (`去不去`)
            carrySpan = 0.22;
            carryW0 = 0.24;
        }
        else if (isSecondOfDoubleT4) {
            // Smooth mid-to-high dome transition from 53 half-fall into culminating 51 full-fall
            carrySpan = 0.24;
            carryW0 = 0.44;
        }
        else if (effTone === 5) {
            carrySpan = prosody.inQuestion && prosody.isQuestionTail ? 0.34 : 0.44;
            carryW0 = prosody.inQuestion && prosody.isQuestionTail ? 0.65 : 0.76;
        }
        else {
            carrySpan = isConn ? 0.37 : 0.33;
            const isArcPair = (prevTone === 2 && effTone === 4) || (prevTone === 4 && effTone === 2);
            carryW0 = isArcPair ? (isConn ? 0.86 : 0.80) : isConn ? 0.78 : 0.68;
        }
        if (uClamped < carrySpan) {
            const x = uClamped / carrySpan;
            // Cubic Hermite smoothstep decay: h(0)=1, h'(0)=0, h(1)=0, h'(1)=0
            const hermiteDecay = (1.0 - x) * (1.0 - x) * (1.0 + 2.0 * x);
            const wCarry = carryW0 * hermiteDecay;
            outSt = outSt * (1.0 - wCarry) + prevEndSt * wCarry;
        }
    }
    const clampedRdMod = Math.max(-0.04, Math.min(0.04, rdMod));
    return { st: outSt, rdMod: clampedRdMod, creak };
}
