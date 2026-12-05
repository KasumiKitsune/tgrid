/**
 * klatt-lf-synth/singing — Mandarin Lyric Polyphone Disambiguation & Erhua Singing Decomposition
 *
 * Implements:
 *  1. Cross-note whole-phrase Mandarin polyphone disambiguation (`resolveMandarinSingingLyrics`):
 *     Reconstructs contiguous Hanzi clauses across melisma/tie tokens (`-`, `~`, `ー`, `_slur_`)
 *     so split words like `长(G3) - (A3) 亭(C4)` resolve to `chang2 ting2` while `长(G3) 大(A3)`
 *     resolves to `zhang3 da4`, with zero external runtime dependencies.
 *  2. Singing-specific Erhua (`儿化韵`) decomposition (`decomposeMandarinSingingSyllable` &
 *     `computeErhuaSingingSplit`):
 *     Unlike speech where rhotic coloration starts early, singing erhua (`"花儿"`, `"鸟儿"`,
 *     `"一点儿"`, `"hua1r"`) sustains a 100% pure non-retroflex primary vowel nucleus across
 *     the first 82%–88% of the note (and 100% of intermediate melisma notes), gliding smoothly
 *     into `offglideKey = 'er_r'` (low F3 ~1555–1710 Hz `[ɚ]`) only in the final 60–100 ms.
 */
import { decomposeFinal, formatMarkedPinyin, getHanziResolver, getVowelPhoneIpa, parsePinyinSequence, } from '../frontends/mandarin/parser.js';
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
function frozenDict(entries) {
    return Object.freeze(Object.assign(Object.create(null), entries));
}
const HANZI_CHAR_RE = /\p{Script=Han}/u;
const MELISMA_TOKENS = new Set(['-', '~', 'ー', '_slur_']);
const REST_TOKENS = new Set([
    '',
    'r',
    'rest',
    'sil',
    '_',
    '0',
    'breath',
    'br',
    'inhale',
    '换气',
    '吸气',
    '^',
]);
// Multi-character context-sensitive polyphone phrases for Chinese art, folk, classical & pop songs
export const SINGING_POLYPHONE_PHRASES = frozenDict({
    // 4-char idioms & poetic compounds
    沧海一声: ['cang1', 'hai3', 'yi1', 'sheng1'],
    只记今朝: ['zhi3', 'ji4', 'jin1', 'zhao1'],
    行云流水: ['xing2', 'yun2', 'liu2', 'shui3'],
    千行热泪: ['qian1', 'hang2', 're4', 'lei4'],
    山重水复: ['shan1', 'chong2', 'shui3', 'fu4'],
    天长地久: ['tian1', 'chang2', 'di4', 'jiu3'],
    山高水长: ['shan1', 'gao1', 'shui3', 'chang2'],
    来日方长: ['lai2', 'ri4', 'fang1', 'chang2'],
    情深义重: ['qing2', 'shen1', 'yi4', 'zhong4'],
    不知不觉: ['bu4', 'zhi1', 'bu4', 'jue2'],
    春眠不觉: ['chun1', 'mian2', 'bu4', 'jue2'],
    曲终人散: ['qu3', 'zhong1', 'ren2', 'san4'],
    风调雨顺: ['feng1', 'tiao2', 'yu3', 'shun4'],
    意气风发: ['yi4', 'qi4', 'feng1', 'fa1'],
    朝思暮想: ['zhao1', 'si1', 'mu4', 'xiang3'],
    朝朝暮暮: ['zhao1', 'zhao1', 'mu4', 'mu4'],
    有朝一日: ['you3', 'zhao1', 'yi1', 'ri4'],
    四海为家: ['si4', 'hai3', 'wei2', 'jia1'],
    相依为命: ['xiang1', 'yi1', 'wei2', 'ming4'],
    银行行长: ['yin2', 'hang2', 'hang2', 'zhang3'],
    男女老少: ['nan2', 'nv3', 'lao3', 'shao4'],
    多多少少: ['duo1', 'duo1', 'shao3', 'shao3'],
    层层重重: ['ceng2', 'ceng2', 'chong2', 'chong2'],
    // 3-char compounds
    数星星: ['shu3', 'xing1', 'xing1'],
    数不清: ['shu3', 'bu4', 'qing1'],
    数不尽: ['shu3', 'bu4', 'jin4'],
    数一数: ['shu3', 'yi1', 'shu3'],
    数花朵: ['shu3', 'hua1', 'duo3'],
    长相思: ['chang2', 'xiang1', 'si1'],
    长相守: ['chang2', 'xiang1', 'shou3'],
    长相依: ['chang2', 'xiang1', 'yi1'],
    万重山: ['wan4', 'chong2', 'shan1'],
    千重浪: ['qian1', 'chong2', 'lang4'],
    九重天: ['jiu3', 'chong2', 'tian1'],
    一日还: ['yi1', 'ri4', 'huan2'],
    照我还: ['zhao4', 'wo3', 'huan2'],
    终不还: ['zhong1', 'bu4', 'huan2'],
    将进酒: ['qiang1', 'jin4', 'jiu3'],
    白月光: ['bai2', 'yue4', 'guang1'],
    不了情: ['bu4', 'liao3', 'qing2'],
    情未了: ['qing2', 'wei4', 'liao3'],
    忘不了: ['wang4', 'bu4', 'liao3'],
    了不起: ['liao3', 'bu5', 'qi3'],
    舍不得: ['she3', 'bu5', 'de5'],
    为什么: ['wei4', 'shen2', 'me5'],
    一行行: ['yi1', 'hang2', 'hang2'],
    两行泪: ['liang3', 'hang2', 'lei4'],
    一行泪: ['yi1', 'hang2', 'lei4'],
    少年行: ['shao4', 'nian2', 'xing2'],
    琵琶行: ['pi2', 'pa2', 'xing2'],
    歌行体: ['ge1', 'xing2', 'ti3'],
    交响乐: ['jiao1', 'xiang3', 'yue4'],
    管弦乐: ['guan3', 'xian2', 'yue4'],
    轻轻地: ['qing1', 'qing1', 'de5'],
    悄悄地: ['qiao1', 'qiao1', 'de5'],
    静静地: ['jing4', 'jing4', 'de5'],
    慢慢地: ['man4', 'man4', 'de5'],
    渐渐地: ['jian4', 'jian4', 'de5'],
    // 2-char polyphone disambiguations:
    // 1) 长: chang2 vs zhang3
    长亭: ['chang2', 'ting2'],
    长江: ['chang2', 'jiang1'],
    长城: ['chang2', 'cheng2'],
    长安: ['chang2', 'an1'],
    长空: ['chang2', 'kong1'],
    长夜: ['chang2', 'ye4'],
    长风: ['chang2', 'feng1'],
    长歌: ['chang2', 'ge1'],
    长街: ['chang2', 'jie1'],
    长路: ['chang2', 'lu4'],
    长叹: ['chang2', 'tan4'],
    长恨: ['chang2', 'hen4'],
    长久: ['chang2', 'jiu3'],
    长远: ['chang2', 'yuan3'],
    长短: ['chang2', 'duan3'],
    长发: ['chang2', 'fa4'],
    长袖: ['chang2', 'xiu4'],
    长笛: ['chang2', 'di2'],
    长剑: ['chang2', 'jian4'],
    漫长: ['man4', 'chang2'],
    悠长: ['you1', 'chang2'],
    绵长: ['mian2', 'chang2'],
    情长: ['qing2', 'chang2'],
    水长: ['shui3', 'chang2'],
    长大: ['zhang3', 'da4'],
    成长: ['cheng2', 'zhang3'],
    生长: ['sheng1', 'zhang3'],
    船长: ['chuan2', 'zhang3'],
    行长: ['hang2', 'zhang3'],
    家长: ['jia1', 'zhang3'],
    年长: ['nian2', 'zhang3'],
    师长: ['shi1', 'zhang3'],
    兄长: ['xiong1', 'zhang3'],
    村长: ['cun1', 'zhang3'],
    校长: ['xiao4', 'zhang3'],
    院长: ['yuan4', 'zhang3'],
    长辈: ['zhang3', 'bei4'],
    长子: ['zhang3', 'zi3'],
    长女: ['zhang3', 'nv3'],
    长幼: ['zhang3', 'you4'],
    // 2) 乐: yue4 vs le4
    音乐: ['yin1', 'yue4'],
    乐曲: ['yue4', 'qu3'],
    乐章: ['yue4', 'zhang1'],
    乐器: ['yue4', 'qi4'],
    乐队: ['yue4', 'dui4'],
    乐声: ['yue4', 'sheng1'],
    乐音: ['yue4', 'yin1'],
    乐坛: ['yue4', 'tan2'],
    民乐: ['min2', 'yue4'],
    古乐: ['gu3', 'yue4'],
    仙乐: ['xian1', 'yue4'],
    奏乐: ['zou4', 'yue4'],
    配乐: ['pei4', 'yue4'],
    声乐: ['sheng1', 'yue4'],
    弦乐: ['xian2', 'yue4'],
    国乐: ['guo2', 'yue4'],
    礼乐: ['li3', 'yue4'],
    快乐: ['kuai4', 'le4'],
    欢乐: ['huan1', 'le4'],
    喜乐: ['xi3', 'le4'],
    安乐: ['an1', 'le4'],
    极乐: ['ji2', 'le4'],
    乐园: ['le4', 'yuan2'],
    乐趣: ['le4', 'qu4'],
    乐观: ['le4', 'guan1'],
    娱乐: ['yu2', 'le4'],
    可乐: ['ke3', 'le4'],
    享乐: ['xiang3', 'le4'],
    乐意: ['le4', 'yi4'],
    乐呵: ['le4', 'he1'],
    // 3) 朝: zhao1 vs chao2
    今朝: ['jin1', 'zhao1'],
    朝霞: ['zhao1', 'xia2'],
    朝阳: ['zhao1', 'yang2'],
    朝露: ['zhao1', 'lu4'],
    朝气: ['zhao1', 'qi4'],
    朝夕: ['zhao1', 'xi1'],
    朝暮: ['zhao1', 'mu4'],
    朝晖: ['zhao1', 'hui1'],
    朝日: ['zhao1', 'ri4'],
    朝云: ['zhao1', 'yun2'],
    一朝: ['yi1', 'zhao1'],
    明朝: ['ming2', 'zhao1'],
    花朝: ['hua1', 'zhao1'],
    朝着: ['chao2', 'zhe5'],
    朝向: ['chao2', 'xiang4'],
    朝拜: ['chao2', 'bai4'],
    朝圣: ['chao2', 'sheng4'],
    朝廷: ['chao2', 'ting2'],
    朝代: ['chao2', 'dai4'],
    王朝: ['wang2', 'chao2'],
    唐朝: ['tang2', 'chao2'],
    汉朝: ['han4', 'chao2'],
    宋朝: ['song4', 'chao2'],
    皇朝: ['huang2', 'chao2'],
    面朝: ['mian4', 'chao2'],
    // 4) 少: shao4 vs shao3
    少年: ['shao4', 'nian2'],
    少女: ['shao4', 'nv3'],
    少壮: ['shao4', 'zhuang4'],
    年少: ['nian2', 'shao4'],
    少侠: ['shao4', 'xia2'],
    少爷: ['shao4', 'ye5'],
    少儿: ['shao4', 'er2'],
    少林: ['shao4', 'lin2'],
    老少: ['lao3', 'shao4'],
    多少: ['duo1', 'shao3'],
    不少: ['bu4', 'shao3'],
    减少: ['jian3', 'shao3'],
    缺少: ['que1', 'shao3'],
    稀少: ['xi1', 'shao3'],
    少数: ['shao3', 'shu4'],
    少许: ['shao3', 'xu3'],
    少见: ['shao3', 'jian4'],
    // 5) 行: xing2 vs hang2
    行云: ['xing2', 'yun2'],
    行人: ['xing2', 'ren2'],
    行走: ['xing2', 'zou3'],
    远行: ['yuan3', 'xing2'],
    前行: ['qian2', 'xing2'],
    旅行: ['lv3', 'xing2'],
    飞行: ['fei1', 'xing2'],
    流行: ['liu2', 'xing2'],
    送行: ['song4', 'xing2'],
    独行: ['du2', 'xing2'],
    修行: ['xiu1', 'xing2'],
    歌行: ['ge1', 'xing2'],
    不行: ['bu4', 'xing2'],
    银行: ['yin2', 'hang2'],
    同行: ['tong2', 'hang2'],
    行业: ['hang2', 'ye4'],
    行列: ['hang2', 'lie4'],
    排行: ['pai2', 'hang2'],
    内行: ['nei4', 'hang2'],
    外行: ['wai4', 'hang2'],
    一行: ['yi1', 'hang2'],
    两行: ['liang3', 'hang2'],
    千行: ['qian1', 'hang2'],
    // 6) 重: chong2 vs zhong4
    重逢: ['chong2', 'feng2'],
    重来: ['chong2', 'lai2'],
    重温: ['chong2', 'wen1'],
    重现: ['chong2', 'xian4'],
    重启: ['chong2', 'qi3'],
    重演: ['chong2', 'yan3'],
    重唱: ['chong2', 'chang4'],
    重奏: ['chong2', 'zou4'],
    重阳: ['chong2', 'yang2'],
    重霄: ['chong2', 'xiao1'],
    重回: ['chong2', 'hui2'],
    重返: ['chong2', 'fan3'],
    重聚: ['chong2', 'ju4'],
    重生: ['chong2', 'sheng1'],
    重新: ['chong2', 'xin1'],
    重复: ['chong2', 'fu4'],
    重重: ['chong2', 'chong2'],
    万重: ['wan4', 'chong2'],
    千重: ['qian1', 'chong2'],
    九重: ['jiu3', 'chong2'],
    几重: ['ji3', 'chong2'],
    一重: ['yi1', 'chong2'],
    重要: ['zhong4', 'yao4'],
    珍重: ['zhen1', 'zhong4'],
    保重: ['bao3', 'zhong4'],
    沉重: ['chen2', 'zhong4'],
    厚重: ['hou4', 'zhong4'],
    深重: ['shen1', 'zhong4'],
    凝重: ['ning2', 'zhong4'],
    庄重: ['zhuang1', 'zhong4'],
    隆重: ['long2', 'zhong4'],
    尊重: ['zun1', 'zhong4'],
    敬重: ['jing4', 'zhong4'],
    重点: ['zhong4', 'dian3'],
    重量: ['zhong4', 'liang4'],
    轻重: ['qing1', 'zhong4'],
    // 7) 数: shu3 vs shu4
    数着: ['shu3', 'zhe5'],
    细数: ['xi4', 'shu3'],
    历数: ['li4', 'shu3'],
    数落: ['shu3', 'luo4'],
    数九: ['shu3', 'jiu3'],
    无数: ['wu2', 'shu4'],
    数字: ['shu4', 'zi4'],
    数学: ['shu4', 'xue2'],
    数量: ['shu4', 'liang4'],
    次数: ['ci4', 'shu4'],
    定数: ['ding4', 'shu4'],
    命数: ['ming4', 'shu4'],
    劫数: ['jie2', 'shu4'],
    // 8) 白: bai2 (prevent archaic bo2 misreadings)
    白云: ['bai2', 'yun2'],
    白雪: ['bai2', 'xue3'],
    白发: ['bai2', 'fa4'],
    白衣: ['bai2', 'yi1'],
    白首: ['bai2', 'shou3'],
    白头: ['bai2', 'tou2'],
    白天: ['bai2', 'tian1'],
    白昼: ['bai2', 'zhou4'],
    白露: ['bai2', 'lu4'],
    白鹭: ['bai2', 'lu4'],
    苍白: ['cang1', 'bai2'],
    洁白: ['jie2', 'bai2'],
    月白: ['yue4', 'bai2'],
    明白: ['ming2', 'bai2'],
    表白: ['biao3', 'bai2'],
    独白: ['du2', 'bai2'],
    对白: ['dui4', 'bai2'],
    李白: ['li3', 'bai2'],
    // 9) 还: huan2 vs hai2
    还乡: ['huan2', 'xiang1'],
    还家: ['huan2', 'jia1'],
    归还: ['gui1', 'huan2'],
    生还: ['sheng1', 'huan2'],
    奉还: ['feng4', 'huan2'],
    偿还: ['chang2', 'huan2'],
    退还: ['tui4', 'huan2'],
    返还: ['fan3', 'huan2'],
    还俗: ['huan2', 'su2'],
    还魂: ['huan2', 'hun2'],
    还愿: ['huan2', 'yuan4'],
    还是: ['hai2', 'shi5'],
    还有: ['hai2', 'you3'],
    还在: ['hai2', 'zai4'],
    还会: ['hai2', 'hui4'],
    还能: ['hai2', 'neng2'],
    还要: ['hai2', 'yao4'],
    还好: ['hai2', 'hao3'],
    还剩: ['hai2', 'sheng4'],
    还记: ['hai2', 'ji4'],
    // 10) Additional frequent song polyphones (只, 发, 曲, 调, 弹, 觉, 为, 着, 了, 似, 塞, 难, 更, 燕, 相)
    只记: ['zhi3', 'ji4'],
    只是: ['zhi3', 'shi4'],
    只有: ['zhi3', 'you3'],
    只要: ['zhi3', 'yao4'],
    只好: ['zhi3', 'hao3'],
    只愿: ['zhi3', 'yuan4'],
    只怕: ['zhi3', 'pa4'],
    只因: ['zhi3', 'yin1'],
    只身: ['zhi1', 'shen1'],
    一只: ['yi1', 'zhi1'],
    两只: ['liang3', 'zhi1'],
    船只: ['chuan2', 'zhi1'],
    黑发: ['hei1', 'fa4'],
    青发: ['qing1', 'fa4'],
    鹤发: ['he4', 'fa4'],
    散发: ['san4', 'fa4'],
    头发: ['tou2', 'fa5'],
    出发: ['chu1', 'fa1'],
    发现: ['fa1', 'xian4'],
    歌曲: ['ge1', 'qu3'],
    戏曲: ['xi4', 'qu3'],
    词曲: ['ci2', 'qu3'],
    一曲: ['yi1', 'qu3'],
    小曲: ['xiao3', 'qu3'],
    弯曲: ['wan1', 'qu1'],
    曲折: ['qu1', 'zhe2'],
    曲径: ['qu1', 'jing4'],
    曲调: ['qu3', 'diao4'],
    声调: ['sheng1', 'diao4'],
    音调: ['yin1', 'diao4'],
    小调: ['xiao3', 'diao4'],
    蓝调: ['lan2', 'diao4'],
    调和: ['tiao2', 'he2'],
    弹琴: ['tan2', 'qin2'],
    弹奏: ['tan2', 'zou4'],
    弹唱: ['tan2', 'chang4'],
    轻弹: ['qing1', 'tan2'],
    子弹: ['zi3', 'dan4'],
    觉得: ['jue2', 'de5'],
    知觉: ['zhi1', 'jue2'],
    发觉: ['fa1', 'jue2'],
    睡觉: ['shui4', 'jiao4'],
    午觉: ['wu3', 'jiao4'],
    为了: ['wei4', 'le5'],
    因为: ['yin1', 'wei4'],
    为你: ['wei4', 'ni3'],
    为我: ['wei4', 'wo3'],
    为谁: ['wei4', 'shei2'],
    成为: ['cheng2', 'wei2'],
    化为: ['hua4', 'wei2'],
    以为: ['yi3', 'wei2'],
    看着: ['kan4', 'zhe5'],
    听着: ['ting1', 'zhe5'],
    走着: ['zou3', 'zhe5'],
    笑着: ['xiao4', 'zhe5'],
    哭着: ['ku1', 'zhe5'],
    等着: ['deng3', 'zhe5'],
    伴着: ['ban4', 'zhe5'],
    随着: ['sui2', 'zhe5'],
    着急: ['zhao2', 'ji2'],
    睡着: ['shui4', 'zhao2'],
    着迷: ['zhao2', 'mi2'],
    执着: ['zhi2', 'zhuo2'],
    沉着: ['chen2', 'zhuo2'],
    了解: ['liao3', 'jie3'],
    未了: ['wei4', 'liao3'],
    知了: ['zhi1', 'liao3'],
    好似: ['hao3', 'si4'],
    恰似: ['qia4', 'si4'],
    似水: ['si4', 'shui3'],
    似的: ['shi4', 'de5'],
    边塞: ['bian1', 'sai4'],
    塞外: ['sai4', 'wai4'],
    塞北: ['sai4', 'bei3'],
    出塞: ['chu1', 'sai4'],
    难忘: ['nan2', 'wang4'],
    难过: ['nan2', 'guo4'],
    难舍: ['nan2', 'she3'],
    苦难: ['ku3', 'nan4'],
    磨难: ['mo2', 'nan4'],
    患难: ['huan4', 'nan4'],
    三更: ['san1', 'geng1'],
    五更: ['wu3', 'geng1'],
    更深: ['geng1', 'shen1'],
    更加: ['geng4', 'jia1'],
    更好: ['geng4', 'hao3'],
    更远: ['geng4', 'yuan3'],
    燕山: ['yan1', 'shan1'],
    燕京: ['yan1', 'jing1'],
    燕子: ['yan4', 'zi5'],
    春燕: ['chun1', 'yan4'],
    飞燕: ['fei1', 'yan4'],
    相思: ['xiang1', 'si1'],
    相逢: ['xiang1', 'feng2'],
    相遇: ['xiang1', 'yu4'],
    相见: ['xiang1', 'jian4'],
    相伴: ['xiang1', 'ban4'],
    相守: ['xiang1', 'shou3'],
    相信: ['xiang1', 'xin4'],
    宰相: ['zai3', 'xiang4'],
    真相: ['zhen1', 'xiang4'],
    琵琶: ['pi2', 'pa2'],
    潇湘: ['xiao1', 'xiang1'],
    阑珊: ['lan2', 'shan1'],
    婵娟: ['chan2', 'juan1'],
    惆怅: ['chou2', 'chang4'],
    徘徊: ['pai2', 'huai2'],
    沧茫: ['cang1', 'mang2'],
    苍茫: ['cang1', 'mang2'],
    浩渺: ['hao4', 'miao3'],
    缥缈: ['piao1', 'miao3'],
    蒹葭: ['jian1', 'jia1'],
    女儿: ['nv3', 'er2'],
    男儿: ['nan2', 'er2'],
    孩儿: ['hai2', 'er2'],
    婴儿: ['ying1', 'er2'],
    健儿: ['jian4', 'er2'],
});
const PHRASE_KEYS_BY_LEN = Object.freeze([
    Object.keys(SINGING_POLYPHONE_PHRASES).filter((k) => Array.from(k).length === 4),
    Object.keys(SINGING_POLYPHONE_PHRASES).filter((k) => Array.from(k).length === 3),
    Object.keys(SINGING_POLYPHONE_PHRASES).filter((k) => Array.from(k).length === 2),
]);
// Zero-dependency single-Hanzi fallback dictionary covering modern, folk & classical Chinese lyrics
export const SINGING_HANZI_PINYIN = frozenDict({
    // Classical & poetic essentials explicitly required + high-frequency 古风/民歌 vocabulary
    沧: 'cang1', 茫: 'mang2', 渺: 'miao3', 潇: 'xiao1', 湘: 'xiang1',
    琵: 'pi2', 琶: 'pa2', 阑: 'lan2', 珊: 'shan1', 婵: 'chan2',
    娟: 'juan1', 惆: 'chou2', 怅: 'chang4', 徘: 'pai2', 徊: 'huai2',
    蒹: 'jian1', 葭: 'jia1', 缥: 'piao1', 缈: 'miao3', 浩: 'hao4',
    瀚: 'han4', 玲: 'ling2', 珑: 'long2', 琥: 'hu3', 珀: 'po4',
    琉: 'liu2', 璃: 'li2', 翡: 'fei3', 翠: 'cui4', 霓: 'ni2',
    裳: 'shang2', 锦: 'jin3', 瑟: 'se4', 筝: 'zheng1', 箫: 'xiao1',
    笙: 'sheng1', 笛: 'di2', 琴: 'qin2', 弦: 'xian2', 韵: 'yun4',
    墨: 'mo4', 砚: 'yan4', 笔: 'bi3', 纸: 'zhi3', 宣: 'xuan1',
    瓷: 'ci2', 釉: 'you4', 檀: 'tan2', 岚: 'lan2', 壑: 'he4',
    涧: 'jian4', 溪: 'xi1', 泉: 'quan2', 潭: 'tan2', 汀: 'ting1',
    渚: 'zhu3', 洲: 'zhou1', 渡: 'du4', 舟: 'zhou1', 帆: 'fan1',
    桨: 'jiang3', 楫: 'ji2', 橹: 'lu3', 亭: 'ting2', 轩: 'xuan1',
    榭: 'xie4', 廊: 'lang2', 檐: 'yan2', 帘: 'lian2', 烛: 'zhu2',
    // 《送别》 & 《沧海一声笑》 & 《茉莉花》 & classic repertoire characters
    长: 'chang2', 外: 'wai4', 古: 'gu3', 道: 'dao4', 边: 'bian1',
    芳: 'fang1', 草: 'cao3', 碧: 'bi4', 连: 'lian2', 天: 'tian1',
    晚: 'wan3', 风: 'feng1', 拂: 'fu2', 柳: 'liu3', 声: 'sheng1',
    残: 'can2', 夕: 'xi1', 阳: 'yang2', 山: 'shan1', 之: 'zhi1',
    涯: 'ya2', 地: 'di4', 角: 'jiao3', 知: 'zhi1', 交: 'jiao1',
    半: 'ban4', 零: 'ling2', 落: 'luo4', 一: 'yi1', 瓢: 'piao2',
    浊: 'zhuo2', 酒: 'jiu3', 尽: 'jin4', 余: 'yu2', 欢: 'huan1',
    今: 'jin1', 宵: 'xiao1', 别: 'bie2', 梦: 'meng4', 寒: 'han2',
    海: 'hai3', 笑: 'xiao4', 滔: 'tao1', 两: 'liang3', 岸: 'an4',
    潮: 'chao2', 浮: 'fu2', 沉: 'chen2', 随: 'sui2', 浪: 'lang4',
    只: 'zhi3', 记: 'ji4', 朝: 'zhao1', 苍: 'cang1', 纷: 'fen1',
    世: 'shi4', 上: 'shang4', 谁: 'shei2', 负: 'fu4', 胜: 'sheng4',
    出: 'chu1', 晓: 'xiao3', 江: 'jiang1', 烟: 'yan1', 雨: 'yu3',
    遥: 'yao2', 涛: 'tao1', 淘: 'tao2', 红: 'hong2', 尘: 'chen2',
    俗: 'su2', 几: 'ji3', 多: 'duo1', 娇: 'jiao1', 清: 'qing1',
    竟: 'jing4', 惹: 're3', 寂: 'ji4', 寥: 'liao2', 豪: 'hao2',
    情: 'qing2', 还: 'hai2', 剩: 'sheng4', 了: 'le5', 襟: 'jin1',
    照: 'zhao4', 生: 'sheng1', 不: 'bu4', 再: 'zai4', 仍: 'reng2',
    在: 'zai4', 痴: 'chi1', 好: 'hao3', 朵: 'duo3', 美: 'mei3',
    丽: 'li4', 的: 'de5', 茉: 'mo4', 莉: 'li4', 花: 'hua1',
    芬: 'fen1', 满: 'man3', 枝: 'zhi1', 丫: 'ya1', 芽: 'ya2',
    又: 'you4', 香: 'xiang1', 白: 'bai2', 人: 'ren2', 夸: 'kua1',
    让: 'rang4', 我: 'wo3', 来: 'lai2', 将: 'jiang1', 你: 'ni3',
    摘: 'zhai1', 下: 'xia4', 送: 'song4', 给: 'gei3', 家: 'jia1',
    // Core lyric vocabulary across nature, emotions, time & motion
    春: 'chun1', 夏: 'xia4', 秋: 'qiu1', 冬: 'dong1', 年: 'nian2',
    月: 'yue4', 日: 'ri4', 时: 'shi2', 辰: 'chen2', 岁: 'sui4',
    昼: 'zhou4', 夜: 'ye4', 晨: 'chen2', 昏: 'hun1', 暮: 'mu4',
    星: 'xing1', 空: 'kong1', 云: 'yun2', 霞: 'xia2', 雾: 'wu4',
    霜: 'shuang1', 露: 'lu4', 雪: 'xue3', 冰: 'bing1', 雷: 'lei2',
    电: 'dian4', 晴: 'qing2', 阴: 'yin1', 暖: 'nuan3', 凉: 'liang2',
    冷: 'leng3', 热: 're4', 温: 'wen1', 柔: 'rou2', 光: 'guang1',
    明: 'ming2', 亮: 'liang4', 暗: 'an4', 影: 'ying3', 辉: 'hui1',
    灿: 'can4', 烂: 'lan4', 闪: 'shan3', 烁: 'shuo4', 晶: 'jing1',
    莹: 'ying2', 澈: 'che4', 水: 'shui3', 河: 'he2', 湖: 'hu2',
    川: 'chuan1', 流: 'liu2', 波: 'bo1', 澜: 'lan2', 涟: 'lian2',
    漪: 'yi1', 淼: 'miao3', 峰: 'feng1', 岭: 'ling3', 崖: 'ya2',
    石: 'shi2', 岩: 'yan2', 沙: 'sha1', 漠: 'mo4', 原: 'yuan2',
    野: 'ye3', 田: 'tian2', 园: 'yuan2', 林: 'lin2', 木: 'mu4',
    树: 'shu4', 森: 'sen1', 叶: 'ye4', 根: 'gen1', 蕊: 'rui3',
    瓣: 'ban4', 梅: 'mei2', 兰: 'lan2', 竹: 'zhu2', 菊: 'ju2',
    莲: 'lian2', 荷: 'he2', 桃: 'tao2', 李: 'li3', 杏: 'xing4',
    梨: 'li2', 桂: 'gui4', 枫: 'feng1', 桐: 'tong2', 松: 'song1',
    柏: 'bai3', 樱: 'ying1', 薇: 'wei1', 萍: 'ping2', 苇: 'wei3',
    鸟: 'niao3', 雁: 'yan4', 燕: 'yan4', 鸥: 'ou1', 鹭: 'lu4',
    鹤: 'he4', 莺: 'ying1', 鹃: 'juan1', 鹊: 'que4', 凤: 'feng4',
    凰: 'huang2', 蝶: 'die2', 蜂: 'feng1', 蝉: 'chan2', 萤: 'ying2',
    鱼: 'yu2', 龙: 'long2', 马: 'ma3', 骑: 'qi2', 鹿: 'lu4',
    羊: 'yang2', 牛: 'niu2', 虎: 'hu3', 兔: 'tu4', 歌: 'ge1',
    唱: 'chang4', 曲: 'qu3', 调: 'diao4', 音: 'yin1', 乐: 'le4',
    词: 'ci2', 诗: 'shi1', 书: 'shu1', 画: 'hua4', 舞: 'wu3',
    弹: 'tan2', 奏: 'zou4', 吹: 'chui1', 吟: 'yin2', 咏: 'yong3',
    心: 'xin1', 爱: 'ai4', 恋: 'lian4', 思: 'si1', 念: 'nian4',
    想: 'xiang3', 忆: 'yi4', 忘: 'wang4', 怀: 'huai2', 眷: 'juan4',
    慕: 'mu4', 怜: 'lian2', 惜: 'xi1', 愁: 'chou2', 怨: 'yuan4',
    恨: 'hen4', 悲: 'bei1', 伤: 'shang1', 痛: 'tong4', 苦: 'ku3',
    泪: 'lei4', 哭: 'ku1', 泣: 'qi4', 啼: 'ti2', 叹: 'tan4',
    喜: 'xi3', 悦: 'yue4', 快: 'kuai4', 幸: 'xing4', 福: 'fu2',
    甜: 'tian2', 蜜: 'mi4', 醉: 'zui4', 醒: 'xing3', 眠: 'mian2',
    睡: 'shui4', 觉: 'jue2', 魂: 'hun2', 魄: 'po4', 灵: 'ling2',
    少: 'shao3', 老: 'lao3', 幼: 'you4', 儿: 'er2', 女: 'nv3',
    男: 'nan2', 子: 'zi3', 姑: 'gu1', 娘: 'niang2', 朋: 'peng2',
    友: 'you3', 客: 'ke4', 君: 'jun1', 卿: 'qing1', 伊: 'yi1',
    他: 'ta1', 她: 'ta1', 它: 'ta1', 咱: 'zan2', 们: 'men5',
    手: 'shou3', 眼: 'yan3', 眸: 'mou2', 眉: 'mei2', 唇: 'chun2',
    颜: 'yan2', 容: 'rong2', 姿: 'zi1', 身: 'shen1',
    发: 'fa1', 头: 'tou2', 面: 'mian4', 肩: 'jian1',
    指: 'zhi3', 步: 'bu4', 行: 'xing2', 走: 'zou3', 跑: 'pao3',
    奔: 'ben1', 飞: 'fei1', 翔: 'xiang2', 飘: 'piao1', 荡: 'dang4',
    摇: 'yao2', 曳: 'ye4', 跃: 'yue4', 归: 'gui1',
    去: 'qu4', 回: 'hui2', 返: 'fan3', 留: 'liu2', 停: 'ting2',
    驻: 'zhu4', 寻: 'xun2', 觅: 'mi4', 遇: 'yu4', 逢: 'feng2',
    聚: 'ju4', 散: 'san4', 离: 'li2', 分: 'fen1', 合: 'he2',
    伴: 'ban4', 守: 'shou3', 望: 'wang4', 看: 'kan4', 见: 'jian4',
    听: 'ting1', 闻: 'wen2', 问: 'wen4', 说: 'shuo1', 语: 'yu3',
    言: 'yan2', 诉: 'su4', 讲: 'jiang3', 读: 'du2', 写: 'xie3',
    数: 'shu4', 算: 'suan4', 点: 'dian3', 块: 'kuai4', 会: 'hui4',
    事: 'shi4', 味: 'wei4', 劲: 'jin4', 弯: 'wan1', 圈: 'quan1',
    门: 'men2', 窗: 'chuang1', 楼: 'lou2', 台: 'tai2', 阁: 'ge2',
    城: 'cheng2', 乡: 'xiang1', 村: 'cun1', 街: 'jie1', 巷: 'xiang4',
    路: 'lu4', 桥: 'qiao2', 船: 'chuan2', 车: 'che1', 灯: 'deng1',
    火: 'huo3', 钟: 'zhong1', 鼓: 'gu3', 剑: 'jian4', 刀: 'dao1',
    旗: 'qi2', 塞: 'sai4', 关: 'guan1', 国: 'guo2', 邦: 'bang1',
    东: 'dong1', 西: 'xi1', 南: 'nan2', 北: 'bei3', 中: 'zhong1',
    前: 'qian2', 后: 'hou4', 左: 'zuo3', 右: 'you4', 里: 'li3',
    内: 'nei4', 间: 'jian1', 旁: 'pang2', 远: 'yuan3', 近: 'jin4',
    高: 'gao1', 低: 'di1', 深: 'shen1', 浅: 'qian3', 大: 'da4',
    小: 'xiao3', 短: 'duan3', 宽: 'kuan1', 广: 'guang3', 阔: 'kuo4',
    轻: 'qing1', 重: 'zhong4', 缓: 'huan3', 急: 'ji2', 慢: 'man4',
    真: 'zhen1', 假: 'jia3', 虚: 'xu1', 实: 'shi2', 新: 'xin1',
    旧: 'jiu4', 故: 'gu4', 永: 'yong3', 恒: 'heng2', 久: 'jiu3',
    瞬: 'shun4', 刹: 'cha4', 那: 'na4', 这: 'zhe4', 何: 'he2',
    安: 'an1', 宁: 'ning2', 静: 'jing4', 幽: 'you1', 孤: 'gu1',
    独: 'du2', 单: 'dan1', 双: 'shuang1', 众: 'zhong4', 群: 'qun2',
    万: 'wan4', 千: 'qian1', 百: 'bai3', 十: 'shi2', 九: 'jiu3',
    八: 'ba1', 七: 'qi1', 六: 'liu4', 五: 'wu3', 四: 'si4',
    三: 'san1', 二: 'er4', 银: 'yin2', 金: 'jin1', 玉: 'yu4',
    珠: 'zhu1', 宝: 'bao3', 青: 'qing1', 绿: 'lv4', 蓝: 'lan2',
    紫: 'zi3', 黄: 'huang2', 黑: 'hei1', 灰: 'hui1',
    丹: 'dan1', 朱: 'zhu1', 黛: 'dai4', 素: 'su4',
    衣: 'yi1', 裙: 'qun2', 袖: 'xiu4', 衫: 'shan1', 穿: 'chuan1',
    披: 'pi1', 戴: 'dai4', 挂: 'gua4', 折: 'zhe2',
    捧: 'peng3', 握: 'wo4', 牵: 'qian1', 拉: 'la1', 抱: 'bao4',
    拥: 'yong1', 吻: 'wen3', 抚: 'fu3', 依: 'yi1', 靠: 'kao4',
    向: 'xiang4', 往: 'wang3', 从: 'cong2', 到: 'dao4', 过: 'guo4',
    着: 'zhe5', 得: 'de5', 也: 'ye3', 都: 'dou1', 就: 'jiu4',
    才: 'cai2', 却: 'que4', 偏: 'pian1', 终: 'zhong1',
    始: 'shi3', 初: 'chu1', 未: 'wei4', 已: 'yi3', 曾: 'ceng2',
    经: 'jing1', 正: 'zheng4', 当: 'dang1', 应: 'ying1', 该: 'gai1',
    能: 'neng2', 可: 'ke3', 以: 'yi3', 要: 'yao4', 愿: 'yuan4',
    肯: 'ken3', 敢: 'gan3', 怕: 'pa4', 恐: 'kong3', 莫: 'mo4',
    勿: 'wu4', 休: 'xiu1', 无: 'wu2', 有: 'you3', 是: 'shi4',
    非: 'fei1', 如: 'ru2', 若: 'ruo4', 似: 'si4', 像: 'xiang4',
    同: 'tong2', 共: 'gong4', 相: 'xiang1', 互: 'hu4', 自: 'zi4',
    己: 'ji3', 彼: 'bi3', 此: 'ci3', 尔: 'er3', 吾: 'wu2',
    予: 'yu3', 为: 'wei4', 因: 'yin1', 所: 'suo3',
    但: 'dan4', 而: 'er2', 且: 'qie3', 或: 'huo4', 与: 'yu3',
    和: 'he2', 跟: 'gen1', 把: 'ba3', 被: 'bei4', 对: 'dui4',
    比: 'bi3', 最: 'zui4', 更: 'geng4', 很: 'hen3', 太: 'tai4',
    极: 'ji2', 甚: 'shen4', 越: 'yue4', 愈: 'yu4', 渐: 'jian4',
    啊: 'a1', 呀: 'ya1', 啦: 'la1', 呢: 'ne5', 吧: 'ba5',
    吗: 'ma5', 喔: 'o1', 哦: 'o2', 唉: 'ai1', 兮: 'xi1',
    哉: 'zai1', 焉: 'yan1', 乎: 'hu1', 矣: 'yi3',
    // Extended Tier-1 everyday & song lyric characters
    开: 'kai1', 起: 'qi3', 放: 'fang4', 迎: 'ying2', 接: 'jie1',
    追: 'zhui1', 绽: 'zhan4', 谢: 'xie4', 盛: 'sheng4', 败: 'bai4',
    枯: 'ku1', 荣: 'rong2', 茂: 'mao4', 繁: 'fan2', 华: 'hua2',
    神: 'shen2', 州: 'zhou1', 霄: 'xiao1', 汉: 'han4', 唐: 'tang2',
    宋: 'song4', 秦: 'qin2', 楚: 'chu3', 唯: 'wei2', 惟: 'wei2',
    立: 'li4', 坐: 'zuo4', 卧: 'wo4', 倚: 'yi3', 凭: 'ping2',
    栏: 'lan2', 凝: 'ning2', 首: 'shou3', 顾: 'gu4', 盼: 'pan4',
    期: 'qi1', 待: 'dai4', 等: 'deng3', 候: 'hou4', 诺: 'nuo4',
    誓: 'shi4', 盟: 'meng2', 约: 'yue1', 缘: 'yuan2', 份: 'fen4',
    命: 'ming4', 运: 'yun4', 劫: 'jie2', 凡: 'fan2', 仙: 'xian1',
    佛: 'fo2', 魔: 'mo2', 侠: 'xia2', 义: 'yi4', 勇: 'yong3',
    傲: 'ao4', 骨: 'gu3', 血: 'xue4', 汗: 'han4', 肉: 'rou4',
    皮: 'pi2', 毛: 'mao2', 羽: 'yu3', 翼: 'yi4', 翅: 'chi4',
    膀: 'bang3', 鸣: 'ming2', 叫: 'jiao4', 吼: 'hou3', 啸: 'xiao4',
    诵: 'song4', 谣: 'yao2', 赋: 'fu4', 篇: 'pian1', 章: 'zhang1',
    节: 'jie2', 拍: 'pai1', 律: 'lv4', 吕: 'lv3', 宫: 'gong1',
    商: 'shang1', 徵: 'zhi3', 扬: 'yang2', 抑: 'yi4', 顿: 'dun4',
    挫: 'cuo4', 婉: 'wan3', 转: 'zhuan3', 悠: 'you1', 嘹: 'liao2',
    哑: 'ya3', 嘶: 'si1', 吃: 'chi1', 喝: 'he1', 饮: 'yin3',
    酌: 'zhuo2', 杯: 'bei1', 盏: 'zhan3', 壶: 'hu2', 茶: 'cha2',
    茗: 'ming2', 酸: 'suan1', 辣: 'la4', 咸: 'xian2', 淡: 'dan4',
    浓: 'nong2', 烈: 'lie4', 醇: 'chun2', 买: 'mai3', 卖: 'mai4',
    借: 'jie4', 换: 'huan4', 赠: 'zeng4', 懂: 'dong3', 识: 'shi2',
    认: 'ren4', 学: 'xue2', 习: 'xi2', 练: 'lian4', 修: 'xiu1',
    悟: 'wu4', 破: 'po4', 碎: 'sui4', 裂: 'lie4', 断: 'duan4',
    绝: 'jue2', 续: 'xu4', 结: 'jie2', 解: 'jie3', 绑: 'bang3',
    缚: 'fu4', 纵: 'zong4', 收: 'shou1', 藏: 'cang2', 躲: 'duo3',
    避: 'bi4', 逃: 'tao2', 赶: 'gan3', 跨: 'kua4', 透: 'tou4',
    映: 'ying4', 射: 'she4', 洒: 'sa3', 泼: 'po1', 滴: 'di1',
    淌: 'tang3', 涌: 'yong3', 滚: 'gun3', 翻: 'fan1', 腾: 'teng2',
    升: 'sheng1', 降: 'jiang4', 漂: 'piao1', 泊: 'bo2', 游: 'you2',
    逛: 'guang4', 闯: 'chuang3', 创: 'chuang4', 造: 'zao4', 建: 'jian4',
    筑: 'zhu4', 毁: 'hui3', 灭: 'mie4', 亡: 'wang2', 存: 'cun2',
    活: 'huo2', 死: 'si3', 病: 'bing4', 痒: 'yang3', 麻: 'ma2',
    狂: 'kuang2', 疯: 'feng1', 傻: 'sha3', 呆: 'dai1', 笨: 'ben4',
    巧: 'qiao3', 妙: 'miao4', 奇: 'qi2', 怪: 'guai4', 异: 'yi4',
    常: 'chang2', 平: 'ping2', 庸: 'yong1', 雅: 'ya3', 致: 'zhi4',
    精: 'jing1', 细: 'xi4', 粗: 'cu1', 糙: 'cao1', 软: 'ruan3',
    硬: 'ying4', 坚: 'jian1', 强: 'qiang2', 弱: 'ruo4', 赢: 'ying2',
    输: 'shu1', 成: 'cheng2', 功: 'gong1', 名: 'ming2', 利: 'li4',
    禄: 'lu4', 富: 'fu4', 贵: 'gui4', 贫: 'pin2', 穷: 'qiong2',
    贱: 'jian4', 尊: 'zun1', 卑: 'bei1', 宠: 'chong3', 辱: 'ru3',
    惊: 'jing1', 怒: 'nu4', 哀: 'ai1', 惧: 'ju4', 恶: 'e4',
    欲: 'yu4', 孩: 'hai2', 童: 'tong2', 娃: 'wa2', 爹: 'die1',
    妈: 'ma1', 爸: 'ba4', 哥: 'ge1', 兄: 'xiong1', 弟: 'di4',
    姐: 'jie3', 妹: 'mei4', 妻: 'qi1', 夫: 'fu1', 郎: 'lang2',
});
const NUMERAL_CHARS = new Set([
    '一', '二', '两', '三', '四', '五', '六', '七', '八', '九', '十', '百', '千', '万', '几', '多', '数',
]);
function applyContextualPolyphoneRules(chars, pinyins, locked) {
    const n = chars.length;
    for (let i = 0; i < n; i++) {
        if (locked[i])
            continue;
        const ch = chars[i];
        const prev = i > 0 ? chars[i - 1] : '';
        const next = i + 1 < n ? chars[i + 1] : '';
        if (ch === '数') {
            if (next &&
                '星花月羊人鸟船帆雁云山树叶滴声步点钱着一清尽'.includes(next)) {
                pinyins[i] = 'shu3';
            }
            else if (prev && '无多少定命劫次礼'.includes(prev)) {
                pinyins[i] = 'shu4';
            }
        }
        else if (ch === '长') {
            if ((next && '大辈子女幼官老'.includes(next)) ||
                (prev && '成生年船行家校村院师兄首消助'.includes(prev))) {
                pinyins[i] = 'zhang3';
            }
            else {
                pinyins[i] = 'chang2';
            }
        }
        else if (ch === '朝') {
            if ((next && '着向拜圣廷代野'.includes(next)) ||
                (prev && '唐汉宋元清皇王面北南东'.includes(prev))) {
                pinyins[i] = 'chao2';
            }
            else if ((next && '霞阳露气夕暮晖日云雪辞'.includes(next)) ||
                (prev && '今明一花历连'.includes(prev))) {
                pinyins[i] = 'zhao1';
            }
        }
        else if (ch === '重') {
            if ((prev && NUMERAL_CHARS.has(prev)) ||
                (next && '逢来温现启演唱奏阳霄回返聚生新复山浪云叠'.includes(next))) {
                pinyins[i] = 'chong2';
            }
            else {
                pinyins[i] = 'zhong4';
            }
        }
        else if (ch === '行') {
            if ((prev && NUMERAL_CHARS.has(prev) && (!next || '泪雁鹭树字诗柳'.includes(next))) ||
                (prev && '银同内外排各'.includes(prev)) ||
                (next && '业列家'.includes(next))) {
                pinyins[i] = 'hang2';
            }
            else {
                pinyins[i] = 'xing2';
            }
        }
        else if (ch === '还') {
            if ((next && '乡家俗魂愿债原'.includes(next)) ||
                (!next && prev && '日我不未归生奉退返'.includes(prev))) {
                pinyins[i] = 'huan2';
            }
            else {
                pinyins[i] = 'hai2';
            }
        }
        else if (ch === '少') {
            if ((next && '年女壮侠爷妇林儿'.includes(next)) ||
                (prev && '年老'.includes(prev))) {
                pinyins[i] = 'shao4';
            }
            else {
                pinyins[i] = 'shao3';
            }
        }
        else if (ch === '乐') {
            if ((prev && '音民古仙奏配声弦国礼器'.includes(prev)) ||
                (next && '曲章器队声坛音'.includes(next))) {
                pinyins[i] = 'yue4';
            }
            else {
                pinyins[i] = 'le4';
            }
        }
        else if (ch === '白') {
            pinyins[i] = 'bai2';
        }
    }
}
/**
 * Compute the singing duration split for an erhua (`儿化韵`) note so that:
 *  - The first 82%–88%+ of the note sustains a pure non-retroflex main vowel nucleus.
 *  - Only the final 60–100 ms (on standard notes >= 360 ms) glides smoothly into `er_r` `[ɚ]`.
 */
export function computeErhuaSingingSplit(rimeDurSec) {
    const safeDur = Math.max(0.04, Number(rimeDurSec) || 0.5);
    let erhuaOffglideDurSec;
    if (safeDur >= 0.36) {
        erhuaOffglideDurSec = clamp(safeDur * 0.15, 0.060, Math.min(0.100, safeDur * 0.178));
    }
    else {
        erhuaOffglideDurSec = clamp(safeDur * 0.15, Math.min(0.024, safeDur * 0.18), safeDur * 0.18);
    }
    const mainVowelDurSec = Math.max(0.02, safeDur - erhuaOffglideDurSec);
    const nonRetroflexRatio = mainVowelDurSec / safeDur;
    return {
        mainVowelDurSec,
        erhuaOffglideDurSec,
        nonRetroflexRatio,
    };
}
function resolveStemSingingVowelKeys(initial, stemFinal) {
    const decomp = decomposeFinal(initial, stemFinal, 1);
    const segs = decomp.segments;
    let medialKey = null;
    let nucleusKey = 'a_mid';
    let offglideKey = null;
    if (segs.length === 1) {
        nucleusKey = segs[0].v;
    }
    else if (segs.length === 2) {
        if (segs[0].fixedSec !== undefined) {
            medialKey = segs[0].v;
            nucleusKey = segs[1].v;
        }
        else if (stemFinal === 'e') {
            // Open-syllable 'e' (歌, 河): sustain steady 'e_mid' rather than treating 'e_mid' as a short offglide
            nucleusKey = 'e_mid';
            offglideKey = null;
        }
        else if (stemFinal === 'er') {
            nucleusKey = 'er_r';
            offglideKey = null;
        }
        else {
            nucleusKey = segs[0].v;
            offglideKey = segs[1].v;
        }
    }
    else if (segs.length >= 3) {
        medialKey = segs[0].v;
        nucleusKey = segs[1].v;
        offglideKey = segs[segs.length - 1].v;
    }
    return {
        medialKey,
        nucleusKey,
        offglideKey,
        coda: decomp.coda,
    };
}
function lookupSingleHanziPinyin(ch) {
    if (SINGING_HANZI_PINYIN[ch]) {
        return SINGING_HANZI_PINYIN[ch];
    }
    const ext = getHanziResolver();
    if (ext) {
        const res = ext(ch, { lexicalNeutralTone: false });
        const py = res?.items?.[0]?.pinyinNum;
        if (py)
            return py;
    }
    const parsed = parsePinyinSequence(ch, { lexicalNeutralTone: false });
    const syl = parsed.find((t) => t.kind === 'syllable');
    return syl?.pinyin ?? 'a1';
}
/**
 * Decompose a single Mandarin singing syllable (Pinyin such as `"hua1r"`, `"chang2"`,
 * `"dian3r"` or Hanzi such as `"花儿"`, `"鸟儿"`, `"一点儿"`) into singing sub-syllabic targets.
 *
 * For erhua syllables (`isErhua = true`), `nucleusKey` is strictly the pure non-retroflex
 * stem vowel (e.g. `a_mid` for `花儿`, `a_back` for `鸟儿`, `ian_e` for `一点儿`),
 * and `offglideKey` is `'er_r'` so retroflexion is deferred to the final 60–100 ms.
 */
export function decomposeMandarinSingingSyllable(lyricOrPinyin) {
    const trimmed = String(lyricOrPinyin ?? '').trim();
    let pyInput = trimmed;
    const annotMatch = trimmed.match(/^([^\x00-\x7F]+)[\(\[]([a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5]+)[\)\]]$/);
    if (annotMatch) {
        pyInput = annotMatch[2];
    }
    else if (HANZI_CHAR_RE.test(trimmed)) {
        const hanziOnly = Array.from(trimmed).filter((c) => HANZI_CHAR_RE.test(c));
        if (hanziOnly.length >= 2 && hanziOnly[hanziOnly.length - 1] === '儿') {
            const stemChar = hanziOnly[hanziOnly.length - 2];
            const stemPy = lookupSingleHanziPinyin(stemChar);
            const toneDigit = stemPy.match(/[1-5]$/)?.[0] ?? '1';
            const stemBase = stemPy.replace(/[0-5]$/, '');
            pyInput = `${stemBase}r${toneDigit}`;
        }
        else if (hanziOnly.length > 0) {
            pyInput = lookupSingleHanziPinyin(hanziOnly[0]);
        }
    }
    const parsed = parsePinyinSequence(pyInput, { lexicalNeutralTone: false });
    const syl = parsed.find((t) => t.kind === 'syllable');
    const initial = syl?.initial ?? '';
    const final = syl?.final ?? 'a';
    const lexicalTone = syl?.tone ?? 1;
    const isErhua = final.length >= 2 && final.endsWith('r') && final !== 'er';
    const stemFinal = isErhua ? final.slice(0, -1) : final;
    const stemKeys = resolveStemSingingVowelKeys(initial, stemFinal);
    // Reconstruct canonical orthographic base for tone-number and marked pinyin
    let orthoStem = initial + stemFinal;
    if (initial === 'y') {
        if (stemFinal === 'v')
            orthoStem = 'yu';
        else if (stemFinal.startsWith('v'))
            orthoStem = 'yu' + stemFinal.slice(1);
        else if (stemFinal === 'i' || stemFinal === 'in' || stemFinal === 'ing')
            orthoStem = 'y' + stemFinal;
        else if (stemFinal.startsWith('i'))
            orthoStem = 'y' + stemFinal.slice(1);
        else
            orthoStem = 'y' + stemFinal;
    }
    else if (initial === 'w') {
        if (stemFinal === 'u')
            orthoStem = 'wu';
        else if (stemFinal.startsWith('u'))
            orthoStem = 'w' + stemFinal.slice(1);
        else
            orthoStem = 'w' + stemFinal;
    }
    else if ((initial === 'j' || initial === 'q' || initial === 'x') && stemFinal.startsWith('v')) {
        orthoStem = initial + 'u' + stemFinal.slice(1);
    }
    const markedStem = formatMarkedPinyin(orthoStem, lexicalTone);
    const pinyin = isErhua ? `${orthoStem}${lexicalTone}r` : `${orthoStem}${lexicalTone}`;
    const marked = isErhua ? `${markedStem}r` : markedStem;
    const ipa = getVowelPhoneIpa(initial, final);
    if (isErhua) {
        // Pure non-retroflex stem nucleus + deferred 'er_r' tail offglide
        let erhuaNucleus = stemKeys.nucleusKey;
        if (erhuaNucleus === 'er_a')
            erhuaNucleus = 'a_mid';
        else if (erhuaNucleus === 'er_e' || erhuaNucleus === 'er_onset')
            erhuaNucleus = 'e_mid';
        return {
            initial,
            final,
            stemFinal,
            lexicalTone,
            pinyin,
            marked,
            ipa,
            medialKey: stemKeys.medialKey,
            nucleusKey: erhuaNucleus,
            offglideKey: 'er_r',
            coda: null,
            isErhua: true,
        };
    }
    return {
        initial,
        final,
        stemFinal,
        lexicalTone,
        pinyin,
        marked,
        ipa,
        medialKey: stemKeys.medialKey,
        nucleusKey: stemKeys.nucleusKey,
        offglideKey: stemKeys.offglideKey,
        coda: stemKeys.coda,
        isErhua: false,
    };
}
/**
 * Resolve an entire score's Mandarin note lyrics with cross-melisma phrase polyphone
 * disambiguation and singing erhua decomposition.
 */
export function resolveMandarinSingingLyrics(rawNoteLyrics) {
    const count = rawNoteLyrics.length;
    const results = new Array(count).fill(null);
    let clauseSlots = [];
    const noteErhuaFlags = new Uint8Array(count);
    const noteDisplayTexts = new Array(count).fill('');
    let seenAnyLyric = false;
    const flushClause = () => {
        if (clauseSlots.length === 0)
            return;
        const chars = clauseSlots.map((s) => s.char);
        const clauseStr = chars.join('');
        const pinyins = new Array(chars.length);
        const locked = new Array(chars.length).fill(false);
        // 1. Optional external resolver baseline on the reconstructed melisma-free clause
        const ext = getHanziResolver();
        const extRes = ext ? ext(clauseStr, { lexicalNeutralTone: false }) : null;
        const extItems = extRes?.items?.filter((it) => it.kind === 'hanzi' || it.kind === 'number') ?? [];
        for (let k = 0; k < chars.length; k++) {
            const slot = clauseSlots[k];
            if (slot.explicitPinyin) {
                pinyins[k] = slot.explicitPinyin;
                locked[k] = true;
            }
            else if (extItems.length === chars.length && extItems[k]?.pinyinNum) {
                pinyins[k] = extItems[k].pinyinNum;
            }
            else {
                pinyins[k] = lookupSingleHanziPinyin(chars[k]);
            }
        }
        // 2. Longest-match singing polyphone phrase scan (4 -> 3 -> 2 chars)
        let pos = 0;
        while (pos < chars.length) {
            if (locked[pos]) {
                pos++;
                continue;
            }
            let matchedLen = 0;
            for (const bucket of PHRASE_KEYS_BY_LEN) {
                if (bucket.length === 0)
                    continue;
                const len = Array.from(bucket[0]).length;
                if (pos + len > chars.length)
                    continue;
                let hasLockedInside = false;
                for (let m = 0; m < len; m++) {
                    if (locked[pos + m]) {
                        hasLockedInside = true;
                        break;
                    }
                }
                if (hasLockedInside)
                    continue;
                const sub = chars.slice(pos, pos + len).join('');
                const pySeq = SINGING_POLYPHONE_PHRASES[sub];
                if (pySeq && pySeq.length === len) {
                    for (let m = 0; m < len; m++) {
                        pinyins[pos + m] = pySeq[m];
                        locked[pos + m] = true;
                    }
                    matchedLen = len;
                    break;
                }
            }
            pos += matchedLen > 0 ? matchedLen : 1;
        }
        // 3. Contextual fallback rules for remaining unlocked polyphones
        applyContextualPolyphoneRules(chars, pinyins, locked);
        // 4. Materialize per-note decompositions
        for (let k = 0; k < clauseSlots.length; k++) {
            const slot = clauseSlots[k];
            if (slot.noteIndex === null)
                continue;
            const ni = slot.noteIndex;
            let py = pinyins[k];
            if (noteErhuaFlags[ni] && !py.endsWith('r')) {
                const m = py.match(/^([a-z]+)([0-5])$/i);
                py = m ? `${m[1]}r${m[2]}` : `${py}r`;
            }
            const decomp = decomposeMandarinSingingSyllable(py);
            results[ni] = {
                index: ni,
                kind: 'lyric',
                rawLyric: String(rawNoteLyrics[ni] ?? ''),
                displayText: noteDisplayTexts[ni] || slot.char,
                phoneticText: decomp.marked,
                pinyin: decomp.pinyin,
                marked: decomp.marked,
                initial: decomp.initial,
                final: decomp.final,
                stemFinal: decomp.stemFinal,
                lexicalTone: decomp.lexicalTone,
                medialKey: decomp.medialKey,
                nucleusKey: decomp.nucleusKey,
                offglideKey: decomp.offglideKey,
                coda: decomp.coda,
                isErhua: decomp.isErhua,
            };
        }
        clauseSlots = [];
    };
    for (let i = 0; i < count; i++) {
        const rawOrig = String(rawNoteLyrics[i] ?? '');
        const raw = rawOrig.trim();
        const lower = raw.toLowerCase();
        if (REST_TOKENS.has(lower)) {
            flushClause();
            const isBreath = lower === '换气' ||
                lower === '吸气' ||
                lower === 'breath' ||
                lower === 'br' ||
                lower === 'inhale' ||
                lower === '^';
            results[i] = {
                index: i,
                kind: 'rest',
                rawLyric: rawOrig,
                displayText: isBreath ? '换气' : '',
                phoneticText: '',
                pinyin: '',
                marked: '',
                initial: '',
                final: '',
                stemFinal: '',
                lexicalTone: 0,
                medialKey: null,
                nucleusKey: 'a_mid',
                offglideKey: null,
                coda: null,
                isErhua: false,
            };
            continue;
        }
        if (MELISMA_TOKENS.has(raw) && seenAnyLyric) {
            // Melisma continuation: preserve active Hanzi clause across '-' / '~' / 'ー'!
            results[i] = {
                index: i,
                kind: 'melisma',
                rawLyric: rawOrig,
                displayText: '-',
                phoneticText: '-',
                pinyin: '',
                marked: '-',
                initial: '',
                final: '',
                stemFinal: '',
                lexicalTone: 0,
                medialKey: null,
                nucleusKey: 'a_mid',
                offglideKey: null,
                coda: null,
                isErhua: false,
            };
            continue;
        }
        seenAnyLyric = true;
        // Check annotated Hanzi like "长(zhang3)" or "花儿(hua1r)"
        const annotMatch = raw.match(/^([^\x00-\x7F]+)[\(\[]([a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5]+)[\)\]]$/);
        if (annotMatch) {
            const hzChars = Array.from(annotMatch[1]).filter((c) => HANZI_CHAR_RE.test(c));
            const expPy = annotMatch[2];
            const isEr = hzChars.length >= 2 && hzChars[hzChars.length - 1] === '儿';
            const mainChar = isEr ? hzChars[hzChars.length - 2] : (hzChars[0] ?? '啊');
            noteDisplayTexts[i] = hzChars.join('') || mainChar;
            noteErhuaFlags[i] = isEr || /r[0-5]?$/i.test(expPy) ? 1 : 0;
            clauseSlots.push({
                char: mainChar,
                noteIndex: i,
                explicitPinyin: expPy,
            });
            continue;
        }
        if (HANZI_CHAR_RE.test(raw)) {
            const hzChars = Array.from(raw).filter((c) => HANZI_CHAR_RE.test(c));
            if (hzChars.length >= 2 && hzChars[hzChars.length - 1] === '儿') {
                // Single-note erhua: "花儿", "鸟儿", or "一点儿"
                for (let p = 0; p < hzChars.length - 2; p++) {
                    clauseSlots.push({
                        char: hzChars[p],
                        noteIndex: null,
                        explicitPinyin: null,
                    });
                }
                const stemChar = hzChars[hzChars.length - 2];
                noteDisplayTexts[i] = hzChars.join('');
                noteErhuaFlags[i] = 1;
                clauseSlots.push({
                    char: stemChar,
                    noteIndex: i,
                    explicitPinyin: null,
                });
            }
            else {
                const ch = hzChars[0] ?? '啊';
                noteDisplayTexts[i] = ch;
                clauseSlots.push({
                    char: ch,
                    noteIndex: i,
                    explicitPinyin: null,
                });
            }
            continue;
        }
        // Pure Pinyin or Latin note token (e.g. "hua1r", "chang2", "a")
        flushClause();
        const decomp = decomposeMandarinSingingSyllable(raw || 'a1');
        results[i] = {
            index: i,
            kind: 'lyric',
            rawLyric: rawOrig,
            displayText: decomp.marked || raw || 'a',
            phoneticText: decomp.marked || decomp.ipa,
            pinyin: decomp.pinyin,
            marked: decomp.marked,
            initial: decomp.initial,
            final: decomp.final,
            stemFinal: decomp.stemFinal,
            lexicalTone: decomp.lexicalTone,
            medialKey: decomp.medialKey,
            nucleusKey: decomp.nucleusKey,
            offglideKey: decomp.offglideKey,
            coda: decomp.coda,
            isErhua: decomp.isErhua,
        };
    }
    flushClause();
    return results.map((r, idx) => {
        if (r)
            return r;
        const fallback = decomposeMandarinSingingSyllable('a1');
        return {
            index: idx,
            kind: 'lyric',
            rawLyric: String(rawNoteLyrics[idx] ?? ''),
            displayText: '啊',
            phoneticText: fallback.marked,
            pinyin: fallback.pinyin,
            marked: fallback.marked,
            initial: fallback.initial,
            final: fallback.final,
            stemFinal: fallback.stemFinal,
            lexicalTone: fallback.lexicalTone,
            medialKey: fallback.medialKey,
            nucleusKey: fallback.nucleusKey,
            offglideKey: fallback.offglideKey,
            coda: fallback.coda,
            isErhua: false,
        };
    });
}
