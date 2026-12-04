// ---------------------------------------------------------------------------
// Linguistic Lexicons for Sandhi & Neutral Tone
// ---------------------------------------------------------------------------
// Preceding characters where 一 retains citation T1 (ordinals, counting, fixed terms)
const YI_CITATION_PREV = new Set([
    '第', '初', '十', '百', '千', '万', '亿', '零', '〇',
    '二', '三', '四', '五', '六', '七', '八', '九',
    '唯', '统', '单', '之', '专', '均', '划', '归', '合',
    '期', '拜', '周', '卷', '册', '章', '节', '篇', '步', '级', '楼', '号'
]);
// Following characters indicating counting sequence (一二三) where 一 keeps T1
const YI_COUNTING_NEXT = new Set(['二', '三']);
// Characters whose underlying tone is T4 even if neutralized in casual speech (一个 -> yí ge)
const UNDERLYING_T4_AFTER_YI = new Set(['个', '下', '定', '样', '直', '共', '半', '向', '切', '律']);
// Resultative / directional complements after 不 in potential V-不-C (看不见, 听不懂, 对不起)
const BU_POTENTIAL_COMPLEMENTS = new Set([
    '见', '懂', '到', '清', '完', '了', '起', '下', '上', '出', '进',
    '开', '住', '动', '着', '过', '得', '错', '掉', '够', '透', '及',
    '多', '来', '去', '回', '成', '好', '坏', '稳', '紧', '牢', '光'
]);
// Known V-不-C potential complement idioms/trigrams
const BU_POTENTIAL_TRIGRAMS = new Set([
    '看不见', '听不懂', '来不及', '受不了', '说不清', '做不到', '对不起', '差不多',
    '了不起', '了不得', '怪不得', '免不了', '少不了', '巴不得', '恨不得', '顾不上',
    '顾不得', '说不定', '对不住', '靠不住', '吃不消', '划不来', '由不得', '禁不住',
    '忍不住', '舍不得', '哭不得', '笑不得', '拿不准', '保不住', '保不齐', '管不了',
    '等不及', '忍不了', '用不着', '用不了', '算不上', '谈不上', '称不上', '比不上',
    '赶不上', '追不上', '配不上', '合不来', '处不来', '过不去', '下不来', '上不去',
    '起不来'
]);
// Action/stative verbs that legitimately form V-不-C potential complements (excludes pronouns/nouns like 他/我/天/门/话)
const BU_POTENTIAL_VERBS = new Set([
    '看', '听', '来', '受', '说', '做', '对', '差', '写', '读', '吃', '喝',
    '拿', '放', '打', '开', '关', '走', '跑', '回', '出', '进', '上', '下',
    '起', '坐', '站', '住', '睡', '穿', '买', '卖', '学', '懂', '想', '记',
    '忘', '找', '认', '猜', '算', '数', '改', '换', '修', '装', '抓', '拉',
    '推', '抬', '扛', '抱', '背', '举', '接', '送', '带', '留', '等', '忍',
    '管', '顾', '够', '比', '胜', '赢', '输', '逃', '躲', '藏', '追', '赶',
    '救', '帮', '治', '防', '挡', '拦', '禁', '止', '停', '断', '离', '舍',
    '用', '干', '办', '成', '行', '活', '飞', '动', '变', '盛', '容', '载',
    '承', '担', '抗', '经', '耐', '去', '见', '少', '免', '赔', '付', '还',
    '借', '给', '收', '交', '寄', '搬', '移', '挪', '提', '拎', '握', '捏',
    '切', '割', '剪', '撕', '折', '叠', '洗', '擦', '扫', '刷', '吹', '吸',
    '咬', '嚼', '咽', '吐', '哭', '笑', '喊', '叫', '唱', '跳', '爬', '游',
    '落', '掉', '倒', '破', '死', '伤', '醒', '躺', '蹲', '跪', '跨', '迈',
    '踩', '踏', '踢', '摸', '碰', '敲', '砸', '击', '刺', '射', '投', '扔',
    '丢', '捡', '拾', '捞', '掏', '挖', '埋', '种', '栽', '浇', '喂', '养',
    '煮', '炒', '煎', '炸', '蒸', '烤', '炖', '烧', '烫', '冻', '化', '融',
    '沾', '粘', '惹', '招', '吞'
]);
// Multi-syllable lexical words where 得 takes full T2 (dé), not neutral particle de
const DE_FULL_TONE_WORDS = new Set([
    '获得', '取得', '难得', '心得', '赢得', '博得', '夺得', '求得', '觅得',
    '拾得', '购得', '制得', '测得', '算得', '习得', '所得', '自得', '必得',
    '势得', '多得'
]);
// Noun compounds where 吧 takes full T1 (bā), not neutral modal particle ba
const BAR_NOUN_WORDS = new Set([
    '酒吧', '网吧', '贴吧', '水吧', '清吧', '书吧', '茶吧', '氧吧', '唱吧'
]);
// Adverbial / function words before 不 that indicate negation (也不见 -> bú jiàn), NOT V-不-C
const BU_NON_POTENTIAL_PREV = new Set([
    '也', '都', '还', '并', '绝', '决', '可', '真', '太', '很', '更',
    '最', '就', '才', '再', '又', '却', '仍', '从', '永', '毫',
    '概', '丝', '全', '无', '莫', '若', '如', '要', '怎', '岂', '何',
    '为', '因', '既', '虽', '但', '而', '只', '刚', '已', '正', '将'
]);
// Common disyllabic T3+T3 words to resolve 2+1 vs 1+2 prosodic grouping in 3-T3 sequences
const TWO_CHAR_T3_WORDS = new Set([
    // 2+1 head compounds (e.g. 展览+馆, 选举+法, 管理+处, 总统+府, 洗澡+水)
    '展览', '选举', '管理', '总统', '洗澡', '手写', '蒙古', '水彩', '演讲',
    '水果', '老虎', '保险', '雨伞', '理想', '领导', '友好', '勇敢', '语法',
    '表演', '采访', '体检', '美好', '了解', '彼此', '也许', '并且', '所以',
    '可以', '自己', '哪里', '怎么', '古老', '冷水', '暖水', '打扫', '整理',
    '处理', '起草', '稿纸', '手指', '脚趾', '耳朵', '蚂蚁', '海岛', '草稿',
    '党委', '省委', '市委', '县委', '厂长', '校长', '组长', '所长', '馆长',
    '旅长', '首长', '讲演', '辅导', '引导', '指导', '主导', '减产', '早点',
    '午点', '晚点', '终点', '起点', '重点', '观点', '考点', '景点',
    '小说', '小姐', '小伙', '老板', '老总', '老马', '母马', '野马', '纸马',
    '好比', '好转', '好使', '好感', '手感', '美感', '语感', '灵感', '反感',
    '感冒', '果断', '产品', '样品', '展品', '礼品', '补品', '饮品',
    '水产', '土产', '特产', '矿产', '减免', '难免', '避免', '以免', '岂止',
    '不止', '只有', '早晚', '左右', '永远', '短暂', '浅显', '明显'
]);
// Unambiguous monosyllabic prefixes that strongly prefer 1+2 grouping (我很好, 很友好, 买水果, 纸老虎)
const ONE_PLUS_TWO_PREFIXES = new Set([
    '我', '你', '很', '也', '只', '挺', '每', '某', '岂', '纸', '买', '找', '有', '好', '老', '小', '给', '请', '想'
]);
// Degree adverbs in middle position of 3-T3 sequences (水很冷, 酒很美, 雨很小 -> [A [很 C]] 1+2)
const DEGREE_ADVERBS = new Set(['很', '更', '最', '太', '挺', '真', '好']);
// Always-neutral modal/structural particle readings when preceded by a Hanzi
const PARTICLE_NEUTRAL_MAP = {
    的: 'de',
    地: 'de',
    得: 'de',
    了: 'le',
    着: 'zhe',
    吗: 'ma',
    呢: 'ne',
    吧: 'ba',
    啊: 'a',
    呀: 'ya',
    哇: 'wa',
    啦: 'la',
    嘛: 'ma',
    呗: 'bei',
    们: 'men'
};
// Common verbs taking neutral aspectual 过 (去过, 看过, 吃过, 听过, 说过...)
const ASPECT_GUO_VERBS = new Set([
    '去', '来', '看', '听', '说', '吃', '喝', '做', '写', '读', '学', '用',
    '见', '买', '卖', '玩', '住', '试', '问', '想', '爱', '哭', '笑', '唱',
    '跳', '跑', '飞', '游', '打', '找', '借', '送', '带', '拿', '放', '开',
    '关', '洗', '穿', '戴', '坐', '站', '躺', '睡', '醒', '活', '死', '生'
]);
function isProsodicSyllable(item) {
    return !item.isDomainBreak && item.bare.length > 0;
}
// ---------------------------------------------------------------------------
// Main Sandhi Pipeline
// ---------------------------------------------------------------------------
export function applyMandarinSandhi(items, sandhiConfig) {
    const n = items.length;
    const out = items.map((it) => ({
        tone: it.tone,
        isHalfThird: Boolean(it.explicitHalfThird),
        sandhiApplied: undefined
    }));
    if (n === 0)
        return out;
    // Step 1: Particle neutral tone recognition (Hanzi lexical rule)
    for (let i = 0; i < n; i++) {
        const cur = items[i];
        const curChar = cur.char ?? '';
        if (!cur.isHanzi || !curChar || cur.lockedTone)
            continue;
        const prev = i > 0 ? items[i - 1] : null;
        const next = i + 1 < n ? items[i + 1] : null;
        const prevChar = prev?.char ?? '';
        const hasPrevHanzi = Boolean(prev && prev.isHanzi && prevChar && !prev.isDomainBreak);
        // Protect noun-suffix 吧 (酒吧, 网吧, 贴吧...) as full T1 bā even if dictionary returned neutral tone
        if (curChar === '吧' && cur.bare === 'ba' && hasPrevHanzi && prev) {
            if (BAR_NOUN_WORDS.has(prevChar + '吧')) {
                out[i].tone = 1;
                continue;
            }
            if (cur.tone !== 0 && isSameWord(prev, cur)) {
                continue;
            }
        }
        if (out[i].tone === 0)
            continue;
        // Protect lexical full-tone 得 (获得, 取得, 难得, 心得...) when pinyin-pro gave a full tone
        if (curChar === '得' && cur.bare === 'de' && hasPrevHanzi && prev) {
            const nextHanzi = next && next.isHanzi && next.char && !next.isDomainBreak ? next : null;
            if (isSameWord(prev, cur) ||
                DE_FULL_TONE_WORDS.has(prevChar + '得') ||
                (!nextHanzi && prevChar !== '不')) {
                continue;
            }
        }
        const expectedBare = PARTICLE_NEUTRAL_MAP[curChar];
        if (expectedBare && cur.bare === expectedBare && hasPrevHanzi) {
            out[i].tone = 0;
            out[i].sandhiApplied = 'neutral-particle';
            continue;
        }
        // Aspectual 过 after common verb (not followed by another char in same word like 过去/过程)
        if (curChar === '过' &&
            cur.bare === 'guo' &&
            hasPrevHanzi &&
            prev &&
            ASPECT_GUO_VERBS.has(prevChar) &&
            !(next && next.isHanzi && cur.wordId !== undefined && next.wordId === cur.wordId)) {
            out[i].tone = 0;
            out[i].sandhiApplied = 'neutral-particle';
        }
    }
    // Step 2: 不 (bu) sandhi (runs before 一 sandhi so 一不对 / 一不去 -> yì bú duì / yì bú qù)
    if (sandhiConfig.buSandhi) {
        for (let i = 0; i < n; i++) {
            const cur = items[i];
            if (!cur.isHanzi || cur.lockedTone || cur.char !== '不' || cur.bare !== 'bu')
                continue;
            if (out[i].tone !== 4)
                continue;
            const prev = i > 0 && items[i - 1].isHanzi && items[i - 1].char && !items[i - 1].isDomainBreak
                ? items[i - 1]
                : null;
            const next = i + 1 < n && items[i + 1].isHanzi && items[i + 1].char && !items[i + 1].isDomainBreak
                ? items[i + 1]
                : null;
            const prevChar = prev?.char ?? '';
            const nextChar = next?.char ?? '';
            // A不A / V不V (好不好, 是不是, 行不行) -> neutral tone
            if (prev && next && prevChar === nextChar) {
                out[i].tone = 0;
                out[i].sandhiApplied = 'bu';
                continue;
            }
            // Potential V-不-C (看不见, 听不懂, 来不及, 受不了, 说不清, 做不到) -> neutral tone
            if (prev && next && prevChar !== '不') {
                const isSameThreeCharWord = isSameWord(prev, cur) && isSameWord(cur, next);
                const isKnownTrigram = BU_POTENTIAL_TRIGRAMS.has(`${prevChar}不${nextChar}`);
                const isVerbPlusComplement = !BU_NON_POTENTIAL_PREV.has(prevChar) &&
                    BU_POTENTIAL_VERBS.has(prevChar) &&
                    BU_POTENTIAL_COMPLEMENTS.has(nextChar);
                if (isSameThreeCharWord || isKnownTrigram || isVerbPlusComplement) {
                    out[i].tone = 0;
                    out[i].sandhiApplied = 'bu';
                    continue;
                }
            }
            // Before T4 -> T2 (不是 -> bú shì)
            if (next && out[i + 1].tone === 4) {
                out[i].tone = 2;
                out[i].sandhiApplied = 'bu';
            }
        }
    }
    // Step 3: 一 (yi) sandhi
    if (sandhiConfig.yiSandhi) {
        for (let i = 0; i < n; i++) {
            const cur = items[i];
            if (!cur.isHanzi || cur.lockedTone || cur.char !== '一' || cur.bare !== 'yi')
                continue;
            if (out[i].tone !== 1)
                continue;
            const prev = i > 0 && items[i - 1].isHanzi && items[i - 1].char && !items[i - 1].isDomainBreak
                ? items[i - 1]
                : null;
            const next = i + 1 < n && items[i + 1].isHanzi && items[i + 1].char && !items[i + 1].isDomainBreak
                ? items[i + 1]
                : null;
            const prevChar = prev?.char ?? '';
            const nextChar = next?.char ?? '';
            // V一V reduplication (看一看, 试一试, 想一想) -> neutral tone
            if (prev && next && prevChar === nextChar) {
                out[i].tone = 0;
                out[i].sandhiApplied = 'yi';
                continue;
            }
            // Clause-final, ordinal (第一, 初一), or counting (一二三) -> retain T1
            if (!next)
                continue;
            if (prev && YI_CITATION_PREV.has(prevChar))
                continue;
            if (YI_COUNTING_NEXT.has(nextChar) && (!prev || YI_CITATION_PREV.has(prevChar) || prevChar === '一')) {
                continue;
            }
            // Check following tone (treat 个/下 etc. as underlying T4 even if neutralized)
            const nextTone = out[i + 1].tone;
            const isFollowingT4 = nextTone === 4 || (nextTone === 0 && UNDERLYING_T4_AFTER_YI.has(nextChar));
            if (isFollowingT4) {
                out[i].tone = 2;
                out[i].sandhiApplied = 'yi';
            }
            else if (nextTone === 1 || nextTone === 2 || nextTone === 3) {
                out[i].tone = 4;
                out[i].sandhiApplied = 'yi';
            }
        }
    }
    // Step 4: Third Tone Sandhi (T3 + T3 -> T2 + T3) across prosodic syllables (both Hanzi & pure Pinyin)
    if (sandhiConfig.thirdTone) {
        let i = 0;
        while (i < n) {
            if (!isProsodicSyllable(items[i]) || out[i].tone !== 3) {
                i++;
                continue;
            }
            // Collect maximal contiguous run of T3 syllables within the same prosodic domain
            let j = i;
            while (j < n && isProsodicSyllable(items[j]) && out[j].tone === 3) {
                j++;
            }
            const runLen = j - i;
            if (runLen >= 2) {
                applyThirdToneRunSandhi(items, out, i, j);
            }
            i = j;
        }
    }
    // Step 5: Half-Third Tone (˨˩ / 21 before non-T3 or non-final syllable in same domain)
    if (sandhiConfig.halfThirdTone) {
        for (let i = 0; i < n - 1; i++) {
            const cur = items[i];
            const next = items[i + 1];
            if (!isProsodicSyllable(cur) || cur.lockedTone)
                continue;
            if (out[i].tone !== 3)
                continue;
            if (!isProsodicSyllable(next))
                continue;
            if (out[i + 1].tone !== 3 || !sandhiConfig.thirdTone) {
                out[i].isHalfThird = true;
                if (!out[i].sandhiApplied) {
                    out[i].sandhiApplied = 'half-third';
                }
            }
        }
    }
    return out;
}
function setT3ToT2(items, out, idx) {
    if (!items[idx].lockedTone && out[idx].tone === 3) {
        out[idx].tone = 2;
        out[idx].sandhiApplied = 'third-tone';
    }
}
function isSameWord(a, b) {
    return a.wordId !== undefined && b.wordId !== undefined && a.wordId === b.wordId;
}
function applyThirdToneRunSandhi(items, out, start, end) {
    const len = end - start;
    if (len === 2) {
        setT3ToT2(items, out, start);
        return;
    }
    if (len === 3) {
        const a = items[start];
        const b = items[start + 1];
        const c = items[start + 2];
        const aChar = a.char ?? '';
        const bChar = b.char ?? '';
        const cChar = c.char ?? '';
        const abWord = isSameWord(a, b) && !isSameWord(b, c);
        const bcWord = isSameWord(b, c) && !isSameWord(a, b);
        const abLex = Boolean(aChar && bChar && TWO_CHAR_T3_WORDS.has(aChar + bChar));
        const bcLex = Boolean(bChar && cChar && TWO_CHAR_T3_WORDS.has(bChar + cChar));
        // 2+1 grouping: [[AB] C] -> T2 T2 T3 (e.g. 展览馆 / zhǎnlǎn guǎn -> zhán lán guǎn)
        if (abWord || (abLex && !bcWord)) {
            setT3ToT2(items, out, start);
            setT3ToT2(items, out, start + 1);
            return;
        }
        // 1+2 grouping: [A [BC]] -> T3(half) T2 T3 (e.g. 纸老虎 / zhǐ lǎohǔ -> zhǐ láo hǔ)
        const isDegreeAdvMid = Boolean(bChar && DEGREE_ADVERBS.has(bChar) && !abWord && !abLex);
        if (bcWord || bcLex || isDegreeAdvMid || (aChar && ONE_PLUS_TWO_PREFIXES.has(aChar))) {
            setT3ToT2(items, out, start + 1);
            return;
        }
        // Default for compound 3-T3 sequences: 2+1 -> T2 T2 T3
        setT3ToT2(items, out, start);
        setT3ToT2(items, out, start + 1);
        return;
    }
    // Length >= 4: group into prosodic feet respecting word boundaries, falling back to left-to-right 2-char feet
    const feet = [];
    let p = start;
    while (p < end) {
        const rem = end - p;
        if (rem <= 3) {
            feet.push([p, end]);
            break;
        }
        if (p + 2 < end && isSameWord(items[p], items[p + 1]) && isSameWord(items[p + 1], items[p + 2])) {
            feet.push([p, p + 3]);
            p += 3;
        }
        else if (rem === 4) {
            const firstIsStandalone = !isSameWord(items[p], items[p + 1]);
            const midChars = (items[p + 1].char ?? '') + (items[p + 2].char ?? '');
            const midIsWord = isSameWord(items[p + 1], items[p + 2]) ||
                (!isSameWord(items[p + 2], items[p + 3]) &&
                    Boolean(items[p + 1].char && items[p + 2].char && TWO_CHAR_T3_WORDS.has(midChars)));
            if (firstIsStandalone && midIsWord) {
                feet.push([p, p + 1]);
                feet.push([p + 1, p + 4]);
            }
            else {
                feet.push([p, p + 2]);
                feet.push([p + 2, p + 4]);
            }
            break;
        }
        else {
            feet.push([p, p + 2]);
            p += 2;
        }
    }
    for (const [fStart, fEnd] of feet) {
        if (fEnd - fStart >= 2) {
            applyThirdToneRunSandhi(items, out, fStart, fEnd);
        }
    }
    // Final pass: if any adjacent pair across foot boundary is still T3+T3, resolve
    for (let k = start; k < end - 1; k++) {
        if (out[k].tone === 3 && out[k + 1].tone === 3) {
            const isHeadOf1Plus2 = k + 2 < end && out[k + 1].tone === 2;
            if (!isHeadOf1Plus2) {
                setT3ToT2(items, out, k);
            }
        }
    }
}
