// ---------------------------------------------------------------------------
// Linguistic Lexicons for Sandhi, Neutral Tone & Reduplication
// ---------------------------------------------------------------------------
// Hanzi digits used in years (一九九八年), decimals (三点一四), and multiplication (二二得四)
const HANZI_DIGITS = new Set(['零', '〇', '一', '二', '三', '四', '五', '六', '七', '八', '九']);
const HANZI_DECIMAL_PREFIX_DIGITS = new Set([
    '零', '〇', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '百', '千', '万', '亿', '两'
]);
const HANZI_MULT_DIGITS = new Set(['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']);
// Digit/ordinal prefixes before 一
const YI_STRICT_NUMBER_PREV = new Set(['十', '零', '〇']);
const YI_SMALL_DIGIT_PREV = new Set(['二', '三', '四', '五', '六', '七', '八', '九']);
const YI_PLACE_VALUE_PREV = new Set(['百', '千', '万', '亿']);
const YI_LEXICAL_PREFIX_PREV = new Set([
    '唯', '统', '单', '之', '专', '均', '划', '归', '合',
    '初', '期', '拜', '周', '卷', '册', '章', '节', '篇', '步', '级', '楼', '号'
]);
const YI_ALL_LEXICAL_PREV = new Set([
    '第', '初', '十', '百', '千', '万', '亿', '零', '〇',
    '二', '三', '四', '五', '六', '七', '八', '九',
    '唯', '统', '单', '之', '专', '均', '划', '归', '合',
    '期', '拜', '周', '卷', '册', '章', '节', '篇', '步', '级', '楼', '号'
]);
// High-frequency adverbials, quantifiers, classifiers, and place values that form a sandhi-bearing 一X phrase
const YI_SANDHI_ADVERB_NEXT = new Set([
    '下', '点', '直', '定', '起', '样', '般', '些', '边', '面', '会'
]);
const YI_SANDHI_NEXT = new Set([
    // Adverbials / fixed expressions
    '下', '点', '直', '定', '起', '样', '般', '些', '边', '面', '会',
    '切', '律', '概', '致', '同', '齐', '并', '味', '再', '举', '度', '向', '贯', '连', '路',
    '半', '共', '旁',
    // Verbs in 一V constructions (上楼一看, 听, 想, 笑...)
    '看', '听', '想', '笑', '愣', '惊', '急', '忙', '跳',
    // Place values
    '百', '千', '万',
    // Classifiers & time/measure nouns
    '次', '个', '位', '名', '条', '件', '本', '张', '把', '只', '台', '辆', '块', '片',
    '杯', '碗', '句', '声', '步', '眼', '口', '手', '身', '头', '阵', '番', '趟', '遍',
    '回', '顿', '场', '批', '群', '排', '行', '列', '层', '级', '轮', '套', '双', '对',
    '副', '种', '类', '份', '组', '段', '节', '篇', '首', '封', '座', '栋', '间', '家',
    '所', '棵', '朵', '颗', '粒', '滴', '股', '道', '缕', '丝', '毫', '分', '秒', '天',
    '日', '年', '周', '晚', '夜', '早', '生', '世', '刻', '岁', '代', '辈', '宿', '宵',
    '支', '根', '杆', '管', '盒', '箱', '瓶', '罐', '袋', '包', '盘', '碟', '锅', '壶',
    '勺', '盆', '桶', '架', '艘', '门', '项', '款', '笔', '宗', '桩', '页', '册', '卷',
    '部', '集', '幕', '曲', '幅', '帧', '尊', '具', '匹', '尾', '羽', '堵', '扇', '盏',
    '床', '顶', '袭', '方', '亩', '寸', '尺', '丈', '里', '米', '克', '斤', '两', '吨',
    '升', '元', '角', '毛', '钱', '团', '堆', '串', '束'
]);
const YI_SANDHI_NEXT_2 = new Set([
    '会儿', '小时', '分钟', '辈子', '大片', '大堆', '大把', '大群', '大早', '连串'
]);
// Verbs starting with 下 after lexical 万一 (万一下雨/下雪/下来/下去...) where 万一 is "just in case", not 一下
const WAN_YI_XIA_VERBS = new Set([
    '下雨', '下雪', '下冰', '下来', '下去', '下台', '下课', '下班', '下跌', '下降', '下沉', '下岗', '下线', '下水'
]);
// 2-char non-YI words starting with 天/早/晚/年/日/周/夜 after 初一/周一 (初一天气, 周一早上 -> retain yī)
const ORDINAL_YI_FOLLOWING_COMPOUNDS = new Set([
    '天气', '天亮', '天黑', '早上', '早晨', '早起', '晚上', '晚饭', '夜晚', '夜间', '白天', '日程', '日期'
]);
// Characters whose underlying tone is T4 even if neutralized in casual speech (一个 -> yí ge)
// Note: '直' (zhí) is T2, NOT T4, and must never appear here.
const UNDERLYING_T4_AFTER_YI = new Set([
    '个', '下', '定', '样', '共', '半', '向', '切', '律', '会', '次', '岁', '件',
    '份', '遍', '趟', '顿', '阵', '段', '句', '步', '面', '套', '副', '对', '块',
    '片', '座', '栋', '架', '辆', '页', '册', '部', '幕', '度', '致', '概', '味',
    '再', '贯', '路', '辈', '世', '夜', '刻'
]);
// Resultative / directional complements after 不 in potential V-不-C (看不见, 听不懂, 对不起)
const BU_POTENTIAL_COMPLEMENTS = new Set([
    '见', '懂', '到', '清', '完', '了', '起', '下', '上', '出', '进',
    '开', '住', '动', '着', '过', '得', '错', '掉', '够', '透', '及',
    '多', '来', '去', '回', '成', '好', '坏', '稳', '紧', '牢', '光',
    '通', '平', '净', '惯', '准', '消'
]);
// Two-character directional/resultative complements allowed in V-不-CC (看不清楚, 拿不出来, 过不去)
const BU_TWO_CHAR_COMPLEMENTS = new Set([
    '出来', '出去', '进来', '进去', '上来', '上去', '下来', '下去',
    '回来', '回去', '过来', '过去', '起来', '清楚', '明白', '干净'
]);
// Known V-不-C potential complement idioms/trigrams
const BU_POTENTIAL_TRIGRAMS = new Set([
    '看不见', '听不懂', '来不及', '受不了', '说不清', '做不到', '对不起', '差不多',
    '了不起', '了不得', '怪不得', '免不了', '少不了', '巴不得', '恨不得', '顾不上',
    '顾不得', '说不定', '对不住', '靠不住', '吃不消', '划不来', '由不得', '禁不住',
    '忍不住', '舍不得', '哭不得', '笑不得', '拿不准', '保不住', '保不齐', '管不了',
    '等不及', '忍不了', '用不着', '用不了', '算不上', '谈不上', '称不上', '比不上',
    '赶不上', '追不上', '配不上', '合不来', '处不来', '过不去', '下不来', '上不去',
    '起不来', '想不通', '摆不平', '洗不净', '看不惯', '容不得', '说不得', '免不得',
    '少不得', '走不开', '离不开', '放不下', '坐不住', '站不住', '留不住', '挡不住',
    '拦不住', '打不开', '解不开', '逃不掉', '忘不掉', '看不出', '听不出', '说不出',
    '想不出', '走不动', '搬不动', '咬不动'
]);
// Action/stative verbs that legitimately form V-不-C potential complements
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
    '沾', '粘', '惹', '招', '吞', '摆', '分', '弄', '搞', '撑', '顶', '熬'
]);
// Adverbial / function words before 不 that indicate negation (也不见 -> bú jiàn), NOT V-不-C
const BU_NON_POTENTIAL_PREV = new Set([
    '也', '都', '还', '并', '绝', '决', '可', '真', '太', '很', '更',
    '最', '就', '才', '再', '又', '却', '仍', '从', '永', '毫',
    '概', '丝', '全', '无', '莫', '若', '如', '要', '怎', '岂', '何',
    '为', '因', '既', '虽', '但', '而', '只', '刚', '已', '正', '将'
]);
// 2-char non-verb nouns/adverbs whose final char overlaps BU_POTENTIAL_VERBS (fallback when wordId is absent)
const BU_NON_POTENTIAL_PREV_2 = new Set([
    '晚上', '早上', '楼上', '楼下', '台上', '台下', '线上', '线下', '网上', '车上', '路上', '手上', '身上',
    '本来', '从来', '原来', '后来', '未来', '向来', '历来', '近来', '起来', '下来', '出来', '进来', '回来',
    '同学', '科学', '大学', '中学', '小学', '文学', '数学', '化学', '哲学', '医学', '法学',
    '小说', '传说', '解说', '学说', '生活', '干活', '快活', '活动', '运动', '行动', '激动', '感动', '生动',
    '主动', '被动', '自动', '银行', '流行', '同行', '外行', '内行', '演出', '播出', '突出', '杰出',
    '绝对', '反对', '相对', '派对', '一起', '至少', '意见', '偏见', '主见', '远见', '常见', '罕见',
    '内容', '笑容', '阵容', '从容', '宽容', '方面', '上面', '下面', '前面', '后面', '东西', '开关',
    '买卖', '来去', '进出', '上下', '生死', '成败', '得失', '问答', '听说', '工作', '学习', '天气',
    '朋友', '老师', '学生', '孩子', '事情', '情况', '条件', '结果', '原因', '方法', '问题', '机会'
]);
// Multi-syllable lexical X得 words where 得 retains full T2 (dé), not neutral particle de
const DE_FULL_TONE_WORDS = new Set([
    '获得', '取得', '难得', '心得', '赢得', '博得', '夺得', '求得', '觅得',
    '拾得', '购得', '制得', '测得', '算得', '习得', '所得', '自得', '必得',
    '势得', '多得', '值得', '只得', '录得', '摘得', '斩得', '采得', '捕得',
    '分得', '赚得', '挣得'
]);
// Lexical 得X compounds where 得 retains full tone (dé / děi), not neutral structural particle de
const DE_PREFIX_WORDS = new Set([
    '得到', '得分', '得意', '得罪', '得奖', '得出', '得体', '得力', '得当',
    '得手', '得空', '得闲', '得便', '得知', '得悉', '得救', '得胜', '得逞',
    '得以', '得失', '得益', '得道', '得名', '得势', '得志', '得宠', '得法',
    '得令', '得算', '得主', '得数', '得色', '得瑟', '得劲', '得亏', '得济'
]);
// 4-char idioms starting with 得 where 得 retains full T2 (dé)
const DE_IDIOM_4_WORDS = new Set([
    '得寸进尺', '得心应手', '得不偿失', '得过且过', '得天独厚',
    '得鱼忘筌', '得陇望蜀', '得来不易', '得道多助'
]);
// Preceding pronouns/adverbs indicating modal 得 (děi/dé + verb) rather than structural particle V+得
const DE_MODAL_PREV_SINGLE = new Set([
    '只', '总', '还', '就', '也', '都', '我', '你', '他', '她', '它', '您', '们', '须', '非'
]);
const DE_MODAL_PREV_2 = new Set([
    '必须', '一定', '肯定', '只好', '还是', '就是', '可是', '但是', '不过',
    '应该', '应当', '咱们', '我们', '你们', '他们', '她们', '它们'
]);
// Noun compounds where 吧 takes full T1 (bā), not neutral modal particle ba
const BAR_NOUN_WORDS = new Set([
    '酒吧', '网吧', '贴吧', '水吧', '清吧', '书吧', '茶吧', '氧吧', '唱吧', '餐吧', '影吧', '球吧', '陶吧'
]);
const BAR_NOUN_3_WORDS = new Set([
    '咖啡吧', '音乐吧', '雪茄吧', '沙拉吧', '果汁吧', '甜品吧', '主题吧', '慢摇吧', '红酒吧', '啤酒吧', '精酿吧'
]);
// Onomatopoeic compounds where 啦 / 哇 / 吧 are NOT modal particles
const ONOMATOPOEIA_WORDS = new Set([
    '呼啦', '哗啦', '稀啦', '噼啦', '啪啦', '滴啦', '嘀啦', '咕啦', '叽啦',
    '哇啦', '吧啦', '巴啦', '刷啦', '唰啦', '呱啦', '嘎啦', '咔啦', '哧啦', '刺啦', '滋啦',
    '吧嗒'
]);
// Genuine disyllabic T3+T3 words to resolve 2+1 vs 1+2 prosodic grouping in T3 sequences
const TWO_CHAR_T3_WORDS = new Set([
    // 2+1 head compounds (e.g. 展览+馆, 选举+法, 管理+处, 总统+府, 洗澡+水)
    '展览', '选举', '管理', '总统', '洗澡', '手写', '蒙古', '水彩', '演讲',
    '水果', '老虎', '保险', '雨伞', '理想', '领导', '友好', '勇敢', '语法',
    '表演', '采访', '体检', '美好', '了解', '彼此', '也许', '所以',
    '可以', '哪里', '古老', '冷水', '暖水', '打扫', '整理',
    '处理', '起草', '稿纸', '手指', '脚趾', '蚂蚁', '海岛', '草稿',
    '党委', '省委', '厂长', '组长', '所长', '馆长',
    '旅长', '首长', '讲演', '辅导', '引导', '指导', '主导', '减产', '早点',
    '午点', '晚点', '起点', '考点', '景点',
    '小姐', '小伙', '老板', '老总', '老马', '老李', '小马', '小李', '母马', '野马', '纸马',
    '好比', '好转', '好使', '好感', '手感', '美感', '语感', '反感',
    '产品', '展品', '礼品', '补品', '饮品',
    '水产', '土产', '减免', '以免', '岂止',
    '只有', '早晚', '永远', '浅显',
    '水表', '手表', '粉笔', '米酒', '五百', '九百', '两百', '广场', '本领'
]);
// Monosyllabic T3 head-noun suffixes forming 2+1 compounds after TWO_CHAR_T3_WORDS (展览+馆, 总统+府)
const COMPOUND_T3_SUFFIXES = new Set([
    '馆', '府', '法', '处', '水', '纸', '长', '所', '品', '厂', '委', '岛', '酒', '表', '笔', '场', '组', '旅', '稿'
]);
// Unambiguous monosyllabic prefixes that strongly prefer 1+2 grouping (我很好, 很友好, 买水果, 纸老虎, 老总统)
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
// Common verbs taking neutral aspectual 过 (去过, 看过, 吃过, 听过, 说过, 走过...)
// Excludes directional/resultative verbs like 放/跳/穿/飞/跑 (放过, 跳过, 穿过, 飞过, 跑过 keep guò).
const ASPECT_GUO_VERBS = new Set([
    '去', '来', '走', '看', '听', '说', '吃', '喝', '做', '写', '读', '学', '用',
    '见', '买', '卖', '玩', '住', '试', '问', '想', '爱', '哭', '笑', '唱',
    '游', '打', '找', '借', '送', '带', '拿', '开',
    '关', '洗', '戴', '坐', '站', '躺', '睡', '醒', '活', '死', '生'
]);
// 2-char non-verb nouns/adverbs ending in chars from ASPECT_GUO_VERBS (guard when wordId is absent)
const NON_ASPECT_GUO_PREV_2 = new Set([
    '学生', '男生', '女生', '先生', '医生', '天生', '今生', '一生', '半生', '终生', '余生', '来生', '陌生', '卫生',
    '本来', '后来', '原来', '从来', '未来', '向来', '历来', '素来', '近来', '以来',
    '过去', '回去', '下去', '出去', '进去', '上来', '下来', '出来', '进来', '回来', '起来',
    '生活', '快活', '干活', '农活'
]);
// Following 1-char / 2-char objects indicating main verb 过 (guò), NOT aspectual 过 (guo)
const GUO_VO_NEXT_1 = new Set([
    '年', '节', '桥', '关', '河', '夜', '冬', '夏', '秋', '春', '门', '境', '秤', '招', '目', '户', '堂', '瘾',
    '得', '去', '来'
]);
const GUO_VO_NEXT_2 = new Set([
    '马路', '生日', '日子', '两天', '三天', '几天', '几年', '一会', '一阵', '半天',
    '周末', '暑假', '寒假', '中秋', '春节', '国庆', '新年', '圣诞', '海关', '安检', '天桥', '街道', '路口'
]);
// ---------------------------------------------------------------------------
// Reduplication Lexicons
// ---------------------------------------------------------------------------
// Curated high-frequency monosyllabic verbs whose AA reduplication neutralizes the 2nd syllable
// (and raises the 1st syllable to T2 if underlying T3: 想想 -> xiáng xiang, 走走 -> zóu zou).
const AA_REDUPLICATION_VERBS = new Set([
    '看', '听', '说', '想', '试', '走', '洗', '写', '读', '问', '找', '等', '歇', '坐', '站',
    '聊', '玩', '尝', '闻', '摸', '拍', '擦', '扫', '画', '唱', '跳', '笑', '哭', '吃', '喝',
    '睡', '买', '卖', '借', '还', '帮', '教', '学', '练', '查', '算', '数', '量', '称', '比',
    '选', '挑', '换', '改', '修', '补', '收', '放', '拿', '搬', '推', '拉', '提', '抱', '背',
    '扛', '举', '扔', '打', '敲', '按', '点', '划', '涂', '剪', '贴', '折', '叠', '转', '摇',
    '晃', '抖', '摆', '动', '停', '留', '住', '逛', '跑', '游', '飞', '爬', '钻', '躲', '藏',
    '追', '赶', '送', '接', '迎', '陪', '管', '理', '劝', '哄', '夸', '骂', '怪', '怨', '求',
    '拜', '谢', '敬', '祝', '贺', '商', '谈', '议', '辩', '猜', '估', '盼', '望', '念', '记',
    '忘', '懂', '醒', '醉', '乐', '急', '慌', '忙', '累'
]);
// Literary AAXY idioms whose AA overlaps AA_REDUPLICATION_VERBS and must NOT neutralize
const AA_IDIOM_4_EXCLUSIONS = new Set([
    '念念不忘', '念念有词', '摇摇欲坠', '比比皆是'
]);
// Adverbial AA prefixes that precede a separate AA verb (好好想想, 慢慢走走) rather than forming AABB
const AA_ADVERB_PREFIXES = new Set(['好', '慢', '轻', '悄', '多', '早', '细']);
// Distributive / literary AABB noun pairs where B normally retains full tone
const AABB_NON_NEUTRAL = new Set([
    '家家户户', '年年岁岁', '日日夜夜', '朝朝暮暮', '世世代代', '子子孙孙',
    '千千万万', '生生世世', '时时刻刻', '分分秒秒', '字字句句', '岁岁年年'
]);
// Common ABB adjectives whose BB takes high level T1 in Beijing/Putonghua colloquial reading
const ABB_ADJECTIVES = new Set([
    '沉甸甸', '圆滚滚', '亮晶晶', '绿油油', '红彤彤', '白茫茫', '黑漆漆', '金灿灿',
    '笑眯眯', '气呼呼', '慢吞吞', '静悄悄', '冷冰冰', '热腾腾', '湿漉漉', '干巴巴',
    '胖乎乎', '瘦巴巴', '软绵绵', '硬邦邦', '轻飘飘', '重甸甸', '香喷喷', '臭烘烘',
    '甜丝丝', '酸溜溜', '苦涩涩', '辣乎乎', '咸津津', '水灵灵', '毛茸茸', '光秃秃',
    '乱糟糟', '闹哄哄', '孤零零', '兴冲冲', '喜洋洋', '乐呵呵', '傻乎乎', '急匆匆',
    '灰蒙蒙', '雾蒙蒙', '明晃晃', '颤巍巍', '懒洋洋', '娇滴滴', '阴森森', '惨兮兮',
    '羞答答', '黑洞洞', '黑压压', '黑黢黢', '黑黝黝', '白花花', '白皑皑', '白晃晃',
    '红艳艳', '红扑扑', '红通通', '红润润', '黄澄澄', '蓝湛湛', '绿莹莹', '灰溜溜',
    '光溜溜', '滑溜溜', '黏糊糊', '粘糊糊', '脏兮兮', '热乎乎', '暖融融', '暖洋洋',
    '暖乎乎', '凉丝丝', '凉飕飕', '冷清清', '冷飕飕', '空荡荡', '空落落', '满当当',
    '紧绷绷', '松垮垮', '软乎乎', '软塌塌', '硬生生', '慢悠悠', '火辣辣', '气冲冲',
    '怒冲冲', '乐滋滋', '美滋滋', '喜滋滋', '笑盈盈', '笑嘻嘻', '笑哈哈', '泪汪汪',
    '眼巴巴', '直勾勾', '呆愣愣', '傻愣愣', '怯生生', '水汪汪', '嫩生生', '胖嘟嘟',
    '圆溜溜', '圆鼓鼓', '鼓囊囊', '干瘪瘪', '亮闪闪', '亮堂堂', '昏沉沉', '阴沉沉',
    '闹嚷嚷', '乱哄哄', '甜津津', '甜滋滋', '苦哈哈', '血淋淋', '汗津津', '油腻腻',
    '油亮亮', '病恹恹', '醉醺醺', '晕乎乎', '顶呱呱', '响当当', '活生生', '赤裸裸',
    '赤条条', '密匝匝', '齐刷刷', '直挺挺', '脆生生', '粉嘟嘟', '蔫巴巴', '紧巴巴',
    '皱巴巴'
]);
// Curated disyllabic verbs/adjectives taking ABAB reduplication (C and D neutralize: 研究研究 -> yán jiū yan jiu)
const ABAB_VERBS = new Set([
    '研究', '讨论', '休息', '商量', '考虑', '收拾', '活动', '锻炼', '打扫', '整理',
    '准备', '练习', '复习', '预习', '检查', '了解', '介绍', '解释', '分析', '比较',
    '体会', '感受', '欣赏', '参观', '访问', '调查', '询问', '打听', '照顾', '关心',
    '帮助', '支持', '鼓励', '表扬', '批评', '教育', '提醒', '安慰', '放松', '开心',
    '热闹', '暖和', '凉快', '干净', '清醒', '明白', '糊涂', '客气', '溜达', '逛荡',
    '交流', '沟通', '配合', '联系', '学习', '工作', '观察', '思考', '琢磨', '计划',
    '安排', '调整', '修改', '完善', '补充', '核对', '确认', '测试', '体验', '尝试',
    '享受', '庆祝', '回顾', '总结', '反思', '回忆', '打量', '照看', '陪伴', '开导',
    '劝说', '夸奖', '感谢', '祝贺', '招呼', '招待', '拜访', '探望', '问候', '寒暄',
    '议论', '争论', '辩论', '商议', '商讨', '协商', '协调', '策划', '筹备', '修理',
    '维修', '维护', '保养', '保护', '清理', '清洗', '品尝', '浏览', '查阅', '核实',
    '核查', '处理', '解决', '改善', '改进', '散步', '转悠', '晃悠', '舒展', '打扮',
    '洗漱', '温习', '观摩', '考察', '查看', '照料', '体谅', '原谅', '理解', '熟悉',
    '对照', '参考', '借鉴', '模仿', '请教', '咨询', '探听', '盘问', '启发', '引导',
    '劝告', '劝慰', '安抚', '鼓舞', '激励', '督促', '提示', '证明', '说明', '解答',
    '舒坦', '舒服', '痛快', '轻松', '体面', '快活', '愉快', '凑合', '将就', '对付',
    '应付', '折腾', '摆弄', '鼓捣', '唠叨', '念叨', '数落', '道歉', '反省', '检讨',
    '改正', '纠正', '交换', '调换'
]);
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function isProsodicSyllable(item) {
    return !item.isDomainBreak && item.bare.length > 0;
}
function isSameWord(a, b) {
    return a.wordId !== undefined && b.wordId !== undefined && a.wordId === b.wordId;
}
function getAdjacentHanzi(items, idx) {
    if (idx < 0 || idx >= items.length)
        return null;
    const it = items[idx];
    return it.isHanzi && it.char && !it.isDomainBreak ? it : null;
}
function setTone(out, idx, tone, reason) {
    out[idx].tone = tone;
    out[idx].isHalfThird = false;
    if (reason !== undefined) {
        out[idx].sandhiApplied = reason;
    }
}
function setT3ToT2(items, out, idx) {
    if (!items[idx].lockedTone && out[idx].tone === 3) {
        out[idx].tone = 2;
        out[idx].isHalfThird = false;
        out[idx].sandhiApplied = 'third-tone';
    }
}
function startsYiSandhiPhrase(next, next2) {
    if (!next || !next.char)
        return false;
    const nc = next.char;
    if (YI_SANDHI_NEXT.has(nc))
        return true;
    if (nc === '会' && next.isErhua)
        return true;
    if (next2 && next2.char && YI_SANDHI_NEXT_2.has(nc + next2.char))
        return true;
    return false;
}
function isInsideHanziYear(items, idx) {
    let left = idx;
    while (left > 0) {
        const p = getAdjacentHanzi(items, left - 1);
        if (p && p.char && HANZI_DIGITS.has(p.char)) {
            left--;
        }
        else {
            break;
        }
    }
    let right = idx;
    while (right + 1 < items.length) {
        const nx = getAdjacentHanzi(items, right + 1);
        if (nx && nx.char && HANZI_DIGITS.has(nx.char)) {
            right++;
        }
        else {
            break;
        }
    }
    const runLen = right - left + 1;
    if (runLen < 2 || runLen > 4)
        return false;
    const after = getAdjacentHanzi(items, right + 1);
    if (after?.char === '年')
        return true;
    // 4-digit Hanzi years like 一九九八 / 二零二六 even without trailing 年
    if (runLen === 4) {
        const firstTwo = (items[left].char ?? '') + (items[left + 1].char ?? '');
        if (firstTwo === '一九' || firstTwo === '二零' || firstTwo === '二〇') {
            return true;
        }
    }
    return false;
}
function isInsideHanziDecimal(items, idx) {
    // Scan back across Hanzi digits to find a preceding 点 preceded by a digit (三点一四, 零点零一五)
    let p = idx - 1;
    while (p >= 0) {
        const it = getAdjacentHanzi(items, p);
        if (it && it.char && HANZI_DIGITS.has(it.char)) {
            p--;
        }
        else {
            break;
        }
    }
    const dot = getAdjacentHanzi(items, p);
    if (!dot || dot.char !== '点' || dot.isErhua)
        return false;
    const beforeDot = getAdjacentHanzi(items, p - 1);
    if (!beforeDot || !beforeDot.char || !HANZI_DECIMAL_PREFIX_DIGITS.has(beforeDot.char)) {
        return false;
    }
    // Guard against 一点一点 / 三点一刻 / 两点一下:
    // If followed by a Hanzi digit (三点一四, 零点一五) -> definitely decimal.
    const next = getAdjacentHanzi(items, idx + 1);
    if (next && next.char && HANZI_DIGITS.has(next.char)) {
        return true;
    }
    // If directly after 点 (e.g. 零点一倍) and beforeDot is a non-一 digit, allow only when next is not a time/quantifier word
    if (p === idx - 1 && beforeDot.char !== '一') {
        if (!next || !next.char)
            return true;
        const nc = next.char;
        if (nc === '点' ||
            nc === '刻' ||
            nc === '半' ||
            nc === '分' ||
            nc === '钟' ||
            nc === '多' ||
            YI_SANDHI_ADVERB_NEXT.has(nc)) {
            return false;
        }
        return true;
    }
    return false;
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
    const enableNeutralParticles = sandhiConfig.neutralParticles !== false;
    const enableReduplication = sandhiConfig.reduplication !== false;
    // Step 1: Particle & aspectual neutral tone recognition (Hanzi lexical rule)
    if (enableNeutralParticles) {
        for (let i = 0; i < n; i++) {
            const cur = items[i];
            const curChar = cur.char ?? '';
            if (!cur.isHanzi || !curChar || cur.isDomainBreak || cur.lockedTone)
                continue;
            const prev = getAdjacentHanzi(items, i - 1);
            const prev2 = prev ? getAdjacentHanzi(items, i - 2) : null;
            const next = getAdjacentHanzi(items, i + 1);
            const next2 = next ? getAdjacentHanzi(items, i + 2) : null;
            const next3 = next2 ? getAdjacentHanzi(items, i + 3) : null;
            const prevChar = prev?.char ?? '';
            const prev2Char = prev2?.char ?? '';
            const nextChar = next?.char ?? '';
            const next2Char = next2?.char ?? '';
            const next3Char = next3?.char ?? '';
            const hasPrevHanzi = prev !== null;
            // Protect noun-suffix 吧 (酒吧, 网吧, 咖啡吧, 吧台...) as full T1 bā even if dictionary returned neutral tone
            if (curChar === '吧' && cur.bare === 'ba') {
                const isBarNoun2 = hasPrevHanzi && BAR_NOUN_WORDS.has(prevChar + '吧');
                const isBarNoun3 = prev2 !== null && BAR_NOUN_3_WORDS.has(prev2Char + prevChar + '吧');
                const isBarCounter = nextChar === '台';
                if (isBarNoun2 || isBarNoun3 || isBarCounter) {
                    setTone(out, i, 1);
                    continue;
                }
                if ((hasPrevHanzi && prev && cur.tone !== 0 && isSameWord(prev, cur)) ||
                    (next && isSameWord(cur, next)) ||
                    prevChar === '吧' ||
                    nextChar === '吧' ||
                    nextChar === '嗒') {
                    continue;
                }
            }
            if (out[i].tone === 0)
                continue;
            // Never neutralize a word-initial particle (吧台, 吗啡, 啦啦队, 哇哇, 得到, 得意...)
            if (next && isSameWord(cur, next)) {
                continue;
            }
            // Protect lexical 吗 (吗啡) and onomatopoeia 啦/哇 (啦啦, 哇哇, 呼啦, 哗啦...)
            if (curChar === '吗' && nextChar === '啡') {
                continue;
            }
            if (curChar === '啦' || curChar === '哇') {
                if (prevChar === curChar ||
                    nextChar === curChar ||
                    (hasPrevHanzi && ONOMATOPOEIA_WORDS.has(prevChar + curChar))) {
                    continue;
                }
            }
            // Protect lexical, modal, 不得, and multiplication 得 (dé / děi)
            if (curChar === '得' && cur.bare === 'de' && hasPrevHanzi && prev) {
                const isLexicalXDe = isSameWord(prev, cur) || DE_FULL_TONE_WORDS.has(prevChar + '得');
                const isLexicalDeX = (nextChar !== '' && DE_PREFIX_WORDS.has('得' + nextChar)) ||
                    (nextChar !== '' &&
                        next2Char !== '' &&
                        next3Char !== '' &&
                        DE_IDIOM_4_WORDS.has('得' + nextChar + next2Char + next3Char));
                const isModalDe = DE_MODAL_PREV_SINGLE.has(prevChar) ||
                    (prev2Char !== '' && DE_MODAL_PREV_2.has(prev2Char + prevChar));
                // After 不 (不得不, 迫不得已, 舍不得, 恨不得, 巴不得, 怪不得, 了不得, 顾不得, 容不得, 由不得, 说不得, 免不得, 少不得),
                // 得 is never structural particle de.
                const isAfterBu = prevChar === '不';
                // Multiplication table (一得, 二二得四, 三三得九...)
                const isMultiplicationDe = HANZI_MULT_DIGITS.has(prevChar) && HANZI_MULT_DIGITS.has(nextChar);
                // Clause-final full-tone 得
                const isClauseFinal = !next;
                if (isLexicalXDe ||
                    isLexicalDeX ||
                    isModalDe ||
                    isAfterBu ||
                    isMultiplicationDe ||
                    isClauseFinal) {
                    continue;
                }
            }
            const expectedBare = PARTICLE_NEUTRAL_MAP[curChar];
            if (expectedBare && cur.bare === expectedBare && hasPrevHanzi) {
                setTone(out, i, 0, 'neutral-particle');
                continue;
            }
            // Aspectual 过 after standalone verb (去过, 看过, 走过...)
            // Excludes:
            // - 过 inside a word (过去, 过程)
            // - prev being the tail of a 2+ char non-verb word (学生过马路, 男生过生日, 本来过两天, 后来过得很好)
            // - VO main-verb 过 (过马路, 过生日, 过节, 过年, 过桥, 过两天, 过一会儿, 过得...)
            if (curChar === '过' &&
                cur.bare === 'guo' &&
                hasPrevHanzi &&
                prev &&
                ASPECT_GUO_VERBS.has(prevChar) &&
                !(prev2 && isSameWord(prev2, prev)) &&
                !(prev2Char !== '' && NON_ASPECT_GUO_PREV_2.has(prev2Char + prevChar)) &&
                !(nextChar !== '' && GUO_VO_NEXT_1.has(nextChar)) &&
                !(nextChar !== '' && next2Char !== '' && GUO_VO_NEXT_2.has(nextChar + next2Char))) {
                setTone(out, i, 0, 'neutral-particle');
            }
        }
    }
    // Step 2: Unified right-to-left pass for 不 (bu) and 一 (yi) sandhi
    // Running right-to-left handles both 不+一 (不一般 -> bú yì bān, 不一起 -> bú yì qǐ, 不一直 -> bú yì zhí)
    // and 一+不 (一不对 -> yì bú duì, 一不去 -> yì bú qù, 一不做二不休 -> yì bú zuò èr bù xiū) in a single pass.
    if (sandhiConfig.buSandhi || sandhiConfig.yiSandhi) {
        for (let i = n - 1; i >= 0; i--) {
            const cur = items[i];
            if (!cur.isHanzi || cur.isDomainBreak || cur.lockedTone || !cur.char)
                continue;
            const curChar = cur.char;
            // --- 不 (bu) sandhi ---
            if (sandhiConfig.buSandhi && curChar === '不' && cur.bare === 'bu' && out[i].tone === 4) {
                const prev = getAdjacentHanzi(items, i - 1);
                const prev2 = prev ? getAdjacentHanzi(items, i - 2) : null;
                const next = getAdjacentHanzi(items, i + 1);
                const next2 = next ? getAdjacentHanzi(items, i + 2) : null;
                const prevChar = prev?.char ?? '';
                const prev2Char = prev2?.char ?? '';
                const nextChar = next?.char ?? '';
                const next2Char = next2?.char ?? '';
                // A不A / V不V (好不好, 是不是, 行不行) -> neutral tone
                // Exclude 一X不X (一动不动) and 不不不
                if (prev && next && prevChar === nextChar && prevChar !== '不' && prev2Char !== '一') {
                    setTone(out, i, 0, 'bu');
                    continue;
                }
                // Potential V-不-C (看不见, 听不懂, 想不通, 摆不平, 洗不净, 看不惯) -> neutral tone
                if (prev && next && prevChar !== '不' && prev2Char !== '不' && prev2Char !== '一') {
                    const prevIsTailOfCompound = Boolean(prev2 && isSameWord(prev2, prev)) ||
                        (prev2Char !== '' && BU_NON_POTENTIAL_PREV_2.has(prev2Char + prevChar));
                    const nextStartsNonComplementWord = Boolean(next2 && isSameWord(next, next2)) &&
                        !BU_TWO_CHAR_COMPLEMENTS.has(nextChar + next2Char);
                    const isKnownTrigram = !prevIsTailOfCompound && BU_POTENTIAL_TRIGRAMS.has(`${prevChar}不${nextChar}`);
                    const isVerbPlusComplement = !prevIsTailOfCompound &&
                        !nextStartsNonComplementWord &&
                        !BU_NON_POTENTIAL_PREV.has(prevChar) &&
                        BU_POTENTIAL_VERBS.has(prevChar) &&
                        BU_POTENTIAL_COMPLEMENTS.has(nextChar);
                    if (isKnownTrigram || isVerbPlusComplement) {
                        setTone(out, i, 0, 'bu');
                        continue;
                    }
                }
                // Before T4 -> T2 (不是 -> bú shì, 不一般 -> bú yì bān, 不不不 -> bù bú bù)
                if (next && out[i + 1].tone === 4) {
                    setTone(out, i, 2, 'bu');
                }
                continue;
            }
            // --- 一 (yi) sandhi ---
            if (sandhiConfig.yiSandhi && curChar === '一' && cur.bare === 'yi' && out[i].tone === 1) {
                const prev = getAdjacentHanzi(items, i - 1);
                const prev2 = prev ? getAdjacentHanzi(items, i - 2) : null;
                const next = getAdjacentHanzi(items, i + 1);
                const next2 = next ? getAdjacentHanzi(items, i + 2) : null;
                const prevChar = prev?.char ?? '';
                const prev2Char = prev2?.char ?? '';
                const nextChar = next?.char ?? '';
                const next2Char = next2?.char ?? '';
                // Protect lexical 一一 (一一对应, 一一列举, 一一得一, 一一一) while allowing [X一]+[一Y] (唯一一个, 周一一起)
                if (nextChar === '一') {
                    continue;
                }
                if (prevChar === '一') {
                    const isAfterLexicalXyi = prev2Char !== '' &&
                        YI_ALL_LEXICAL_PREV.has(prev2Char) &&
                        startsYiSandhiPhrase(next, next2);
                    if (!isAfterLexicalXyi) {
                        continue;
                    }
                }
                // V一V reduplication (看一看, 试一试, 想一想) -> neutral tone
                // Exclude 一X一X (一天一天, 一个一个, 一点儿一点儿, 一次一次) and 一一一
                if (prev && next && prevChar === nextChar && prev2Char !== '一' && prevChar !== '一') {
                    setTone(out, i, 0, 'yi');
                    continue;
                }
                // Clause-final 一 retains T1
                if (!next)
                    continue;
                // Hanzi years (一九九八年, 二零二六年) and decimals (三点一四, 零点一五) retain T1
                if (isInsideHanziYear(items, i) || isInsideHanziDecimal(items, i)) {
                    continue;
                }
                // Counting sequences (一二三, 数一二三, 喊一二三, 一三五) retain T1
                if (nextChar === '二') {
                    continue;
                }
                if (nextChar === '三' &&
                    (!prev ||
                        next2Char === '五' ||
                        YI_STRICT_NUMBER_PREV.has(prevChar) ||
                        YI_SMALL_DIGIT_PREV.has(prevChar) ||
                        prevChar === '一')) {
                    continue;
                }
                // Lexical 不一 (不一而足, 意见不一的...) retains T1, whereas 不+一X (不一般, 不一起, 不一样...) sandhis
                if (prevChar === '不' && !startsYiSandhiPhrase(next, next2)) {
                    if (isSameWord(prev, cur) ||
                        nextChar === '而' ||
                        Boolean(PARTICLE_NEUTRAL_MAP[nextChar])) {
                        continue;
                    }
                }
                // Preceding ordinal / digit / lexical X一 checks
                if (prev) {
                    if (prevChar === '第') {
                        // 第一百名 -> dì yì bǎi, 第一千 -> dì yì qiān, 第一万 -> dì yí wàn; true ordinals 第一名/第一天 -> dì yī
                        if (nextChar !== '百' && nextChar !== '千' && nextChar !== '万') {
                            continue;
                        }
                    }
                    else if (YI_STRICT_NUMBER_PREV.has(prevChar)) {
                        // 二十一岁, 五十一岁, 一百零一个 -> retain T1 unless prev is tail of a non-number word before a 一X phrase
                        const prevIsNonNumberTail = Boolean(prev2 && isSameWord(prev2, prev)) &&
                            !HANZI_DECIMAL_PREFIX_DIGITS.has(prev2Char) &&
                            startsYiSandhiPhrase(next, next2);
                        if (!prevIsNonNumberTail) {
                            continue;
                        }
                    }
                    else if (YI_SMALL_DIGIT_PREV.has(prevChar)) {
                        // 二一/三一/九一八 -> retain T1 unless followed by adverbial 一X (星期二一起, 初二一样)
                        if (!YI_SANDHI_ADVERB_NEXT.has(nextChar)) {
                            continue;
                        }
                    }
                    else if (YI_PLACE_VALUE_PREV.has(prevChar)) {
                        // 三千一百, 两万一千, 千万一定要 -> sandhi; 万一, 万一下雨, 三百一十 -> retain T1
                        const isLexicalWanYi = prevChar === '万' &&
                            !HANZI_DECIMAL_PREFIX_DIGITS.has(prev2Char) &&
                            nextChar !== '千' &&
                            nextChar !== '百' &&
                            (nextChar === '下' && next2Char !== '' && WAN_YI_XIA_VERBS.has('下' + next2Char));
                        if (isLexicalWanYi || !startsYiSandhiPhrase(next, next2)) {
                            continue;
                        }
                    }
                    else if (YI_LEXICAL_PREFIX_PREV.has(prevChar)) {
                        // 星期一 / 礼拜一 / 统一 / 单一 / 唯一 / 初一 / 周一 retain T1 when not starting a 一X phrase,
                        // while 配合一下, 简单一点, 系统一直, 每周一次, 升级一下, 上楼一看, 散步一小时, 型号一样,
                        // 当初一起, 春节一起过, 文章一样 sandhi even if pinyin-pro greedily merged 合一/单一/统一/周一/初一!
                        const isWeekdayYi = (prevChar === '期' && prev2Char === '星') ||
                            (prevChar === '拜' && prev2Char === '礼');
                        const isOrdinalWithFollowingCompound = (prevChar === '初' || prevChar === '周') &&
                            nextChar !== '' &&
                            next2Char !== '' &&
                            ORDINAL_YI_FOLLOWING_COMPOUNDS.has(nextChar + next2Char);
                        if (isWeekdayYi ||
                            isOrdinalWithFollowingCompound ||
                            !startsYiSandhiPhrase(next, next2)) {
                            continue;
                        }
                    }
                }
                // Check following tone (treat 个/下/会 etc. as underlying T4 even if neutralized)
                const nextTone = out[i + 1].tone;
                if (nextTone === 4 || (nextTone === 0 && UNDERLYING_T4_AFTER_YI.has(nextChar))) {
                    setTone(out, i, 2, 'yi');
                }
                else if (nextTone === 1 || nextTone === 2 || nextTone === 3) {
                    setTone(out, i, 4, 'yi');
                }
                else if (nextTone === 0 && !PARTICLE_NEUTRAL_MAP[nextChar]) {
                    // Non-T4 neutral syllable after 一 (e.g. 一些 with t0) sandhis to T4 (yì),
                    // while clause-final 一 + modal particle (加一吧, 选一吗) retains T1.
                    setTone(out, i, 4, 'yi');
                }
            }
        }
    }
    // Step 3: Reduplication sandhi (AABB, ABAB, ABB, AA+儿, AA verbs)
    // Runs before Step 4 (T3 sandhi) so AA+儿 (早早儿 -> zǎo[21] zāor), ABB (圆滚滚 -> yuán gūn gūn),
    // AABB (清清楚楚 -> qīng qing chú chǔ), and AA verbs (想想 -> xiáng xiang) interact accurately with T3 rules.
    if (enableReduplication) {
        let i = 0;
        while (i < n) {
            const a = getAdjacentHanzi(items, i);
            if (!a || !a.char) {
                i++;
                continue;
            }
            const aChar = a.char;
            const b = getAdjacentHanzi(items, i + 1);
            const c = b ? getAdjacentHanzi(items, i + 2) : null;
            const d = c ? getAdjacentHanzi(items, i + 3) : null;
            const bChar = b?.char ?? '';
            const cChar = c?.char ?? '';
            const dChar = d?.char ?? '';
            // 3.1 AABB (高高兴兴 -> gāo gao xìng xìng, 清清楚楚 -> qīng qing chú chǔ, 老老实实 -> lǎo lao shí shí)
            if (b &&
                c &&
                d &&
                aChar === bChar &&
                cChar === dChar &&
                aChar !== cChar &&
                a.bare === b.bare &&
                c.bare === d.bare &&
                aChar !== '一' &&
                aChar !== '不' &&
                cChar !== '一' &&
                cChar !== '不' &&
                !a.isErhua &&
                !b.isErhua &&
                !AABB_NON_NEUTRAL.has(aChar + bChar + cChar + dChar) &&
                !(AA_ADVERB_PREFIXES.has(aChar) &&
                    AA_REDUPLICATION_VERBS.has(cChar) &&
                    !isSameWord(a, c))) {
                if (!b.lockedTone && out[i + 1].tone !== 0) {
                    setTone(out, i + 1, 0, 'reduplication');
                }
                i += 4;
                continue;
            }
            // 3.2 ABAB disyllabic verb reduplication (研究研究 -> yán jiū yan jiu, 打扫打扫 -> dá sǎo da sao)
            if (b &&
                c &&
                d &&
                a.char === c.char &&
                b.char === d.char &&
                a.char !== b.char &&
                a.bare === c.bare &&
                b.bare === d.bare &&
                a.char !== '一' &&
                a.char !== '不' &&
                b.char !== '一' &&
                b.char !== '不' &&
                ABAB_VERBS.has(a.char + b.char)) {
                if (!c.lockedTone && out[i + 2].tone !== 0) {
                    setTone(out, i + 2, 0, 'reduplication');
                }
                if (!d.lockedTone && out[i + 3].tone !== 0) {
                    setTone(out, i + 3, 0, 'reduplication');
                }
                i += 4;
                continue;
            }
            // 3.3 ABB adjectives (沉甸甸 -> chén diān diān, 圆滚滚 -> yuán gūn gūn)
            if (b &&
                c &&
                b.char === c.char &&
                a.char !== b.char &&
                b.bare === c.bare &&
                ABB_ADJECTIVES.has(a.char + b.char + c.char)) {
                if (!b.lockedTone && out[i + 1].tone !== 1) {
                    setTone(out, i + 1, 1, 'reduplication');
                }
                if (!c.lockedTone && out[i + 2].tone !== 1) {
                    setTone(out, i + 2, 1, 'reduplication');
                }
                i += 3;
                continue;
            }
            // 3.4 AA + 儿 (慢慢儿 -> màn mānr, 早早儿 -> zǎo[21] zāor, 远远儿 -> yuǎn[21] yuānr, 好好儿 -> hǎo[21] hāor)
            if (b &&
                a.char === b.char &&
                a.bare === b.bare &&
                a.tone === b.tone &&
                !a.isErhua &&
                b.isErhua &&
                a.char !== '一' &&
                a.char !== '不') {
                if (!b.lockedTone && out[i + 1].tone !== 1) {
                    setTone(out, i + 1, 1, 'reduplication');
                }
                i += 2;
                continue;
            }
            // 3.5 AA monosyllabic verb reduplication (看看 -> kàn kan, 想想 -> xiáng xiang, 走走 -> zóu zou)
            if (b &&
                a.char === b.char &&
                a.bare === b.bare &&
                !a.isErhua &&
                !b.isErhua &&
                a.char !== '一' &&
                a.char !== '不' &&
                (a.tone === b.tone || b.tone === 0) &&
                AA_REDUPLICATION_VERBS.has(a.char)) {
                const prevChar = getAdjacentHanzi(items, i - 1)?.char ?? '';
                const nextChar = c?.char ?? '';
                const next2Char = d?.char ?? '';
                const isTripleSame = prevChar === a.char || nextChar === a.char;
                const isAdverbialDe = nextChar === '地';
                const isLiteraryIdiom = nextChar !== '' &&
                    next2Char !== '' &&
                    AA_IDIOM_4_EXCLUSIONS.has(a.char + b.char + nextChar + next2Char);
                if (!isTripleSame && !isAdverbialDe && !isLiteraryIdiom) {
                    if (out[i].tone === 3 && !a.lockedTone && sandhiConfig.thirdTone) {
                        setTone(out, i, 2, 'third-tone');
                    }
                    if (!b.lockedTone && out[i + 1].tone !== 0) {
                        setTone(out, i + 1, 0, 'reduplication');
                    }
                    i += 2;
                    continue;
                }
            }
            i++;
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
    // Step 5: Half-Third Tone (˨˩ / 21 before non-T3, locked T3, or non-final syllable when thirdTone is off)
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
            if (out[i + 1].tone !== 3 || !sandhiConfig.thirdTone || Boolean(next.lockedTone)) {
                out[i].isHalfThird = true;
                if (!out[i].sandhiApplied) {
                    out[i].sandhiApplied = 'half-third';
                }
            }
        }
    }
    return out;
}
// ---------------------------------------------------------------------------
// Multi-Syllable Third-Tone Prosodic Foot Grouping
// ---------------------------------------------------------------------------
function isExactWordOfLen(items, start, end, p, spanLen) {
    if (p + spanLen > end)
        return false;
    const baseId = items[p].wordId;
    if (baseId === undefined)
        return false;
    for (let k = 1; k < spanLen; k++) {
        if (items[p + k].wordId !== baseId)
            return false;
    }
    if (p > start && items[p - 1].wordId === baseId)
        return false;
    if (p + spanLen < end && items[p + spanLen].wordId === baseId)
        return false;
    if (items[p].wordLength !== undefined && items[p].posInWord === 0 && items[p].wordLength !== spanLen) {
        // Only reject if the full word is actually longer within this run (already caught above);
        // partial overlap at run edges still forms a spanLen unit inside this T3 run.
        return false;
    }
    return true;
}
function isTwoCharProsodicUnit(items, start, end, p) {
    if (p + 1 >= end)
        return false;
    if (isExactWordOfLen(items, start, end, p, 2))
        return true;
    const c0 = items[p].char ?? '';
    const c1 = items[p + 1].char ?? '';
    if (!c0 || !c1 || !TWO_CHAR_T3_WORDS.has(c0 + c1))
        return false;
    if (p > start && isSameWord(items[p - 1], items[p]))
        return false;
    if (p + 2 < end && isSameWord(items[p + 1], items[p + 2]))
        return false;
    return true;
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
        const aIsPrefix = Boolean(aChar && ONE_PLUS_TWO_PREFIXES.has(aChar));
        const isDegreeAdvMid = Boolean(bChar && DEGREE_ADVERBS.has(bChar) && !abWord && !abLex);
        // 1. Explicit word boundaries take top priority
        if (abWord) {
            // [[AB] C] -> T2 T2 T3 (e.g. 展览+馆 -> zhán lán guǎn)
            setT3ToT2(items, out, start);
            setT3ToT2(items, out, start + 1);
            return;
        }
        if (bcWord) {
            // [A [BC]] -> T3(half) T2 T3 (e.g. 纸+老虎 -> zhǐ láo hǔ, 老+总统 -> lǎo zóng tǒng)
            setT3ToT2(items, out, start + 1);
            return;
        }
        // 2. Lexical tie-breaking when wordId does not distinguish 2+1 vs 1+2
        if (abLex && bcLex) {
            if (aIsPrefix) {
                // e.g. 老总统 (老总 vs 总统, 老 in ONE_PLUS_TWO_PREFIXES -> 1+2: lǎo zóng tǒng)
                setT3ToT2(items, out, start + 1);
                return;
            }
            setT3ToT2(items, out, start);
            setT3ToT2(items, out, start + 1);
            return;
        }
        if (abLex) {
            setT3ToT2(items, out, start);
            setT3ToT2(items, out, start + 1);
            return;
        }
        if (bcLex || isDegreeAdvMid || aIsPrefix) {
            setT3ToT2(items, out, start + 1);
            return;
        }
        // 3. Default for compound 3-T3 sequences: 2+1 -> T2 T2 T3
        setT3ToT2(items, out, start);
        setT3ToT2(items, out, start + 1);
        return;
    }
    // Length >= 4: group into prosodic feet respecting 3-char & 2-char lexical boundaries
    const feet = [];
    let p = start;
    while (p < end) {
        const rem = end - p;
        if (rem <= 3) {
            feet.push([p, end]);
            break;
        }
        if (isExactWordOfLen(items, start, end, p, 3)) {
            // Exact 3-char word foot (never fires for a 4-char single word like qǐyǒucǐlǐ)
            feet.push([p, p + 3]);
            p += 3;
        }
        else if (isTwoCharProsodicUnit(items, start, end, p)) {
            // 2-char lexical unit (e.g. 老李..., 展览+馆+演讲)
            const thirdChar = items[p + 2].char ?? '';
            const thirdIsCompoundSuffix = !isSameWord(items[p + 2], items[p + 3]) &&
                thirdChar !== '' &&
                COMPOUND_T3_SUFFIXES.has(thirdChar);
            if (thirdIsCompoundSuffix) {
                feet.push([p, p + 3]);
                p += 3;
            }
            else {
                feet.push([p, p + 2]);
                p += 2;
            }
        }
        else if (!isSameWord(items[p], items[p + 1])) {
            // Standalone 1-char syllable at p (e.g. 请/有/小/给/买)
            if (isExactWordOfLen(items, start, end, p + 1, 3)) {
                // 1 + [3-char word] (请+总统府+演讲, 有+展览馆+好, 小+展览馆)
                feet.push([p, p + 1]);
                feet.push([p + 1, p + 4]);
                p += 4;
            }
            else if (isTwoCharProsodicUnit(items, start, end, p + 1)) {
                // Followed by a 2-char unit (e.g. 小+展览+馆, 有+展览+馆+好, 请+老虎+跑+好, 给+老马+买+水果)
                const suffixChar = p + 3 < end ? items[p + 3].char ?? '' : '';
                const forms1Plus3 = rem === 4 ||
                    (suffixChar !== '' &&
                        COMPOUND_T3_SUFFIXES.has(suffixChar) &&
                        (p + 4 >= end || !isSameWord(items[p + 3], items[p + 4])));
                if (forms1Plus3) {
                    feet.push([p, p + 1]);
                    feet.push([p + 1, p + 4]);
                    p += 4;
                }
                else {
                    // 1+2 foot (请老虎 + 跑好, 给老马 + 买水果)
                    feet.push([p, p + 3]);
                    p += 3;
                }
            }
            else {
                feet.push([p, p + 2]);
                p += 2;
            }
        }
        else {
            // 4+ char single word (e.g. qǐyǒucǐlǐ / zhǐzhǐdiǎndiǎn) -> split 2 + 2
            feet.push([p, p + 2]);
            p += 2;
        }
    }
    for (const [fStart, fEnd] of feet) {
        if (fEnd - fStart >= 2) {
            applyThirdToneRunSandhi(items, out, fStart, fEnd);
        }
    }
    // Final pass: if any adjacent pair across a foot boundary is still T3+T3, resolve left to T2
    for (let k = start; k < end - 1; k++) {
        if (out[k].tone === 3 && out[k + 1].tone === 3) {
            setT3ToT2(items, out, k);
        }
    }
}
