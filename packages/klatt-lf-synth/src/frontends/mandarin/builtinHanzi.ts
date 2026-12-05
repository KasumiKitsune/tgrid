/**
 * klatt-lf-synth — Unified Zero-Dependency Mandarin Hanzi & Polyphone Lexicon
 *
 * Shared across `mandarin/parser.ts` (speech) and `singing/mandarinSinging.ts` (singing):
 *  - 3,793 Hanzi characters (exact GB2312 Level-1 3,755 standard characters + classical poetic vocabulary)
 *    packed by tone-numbered Pinyin and lazily unpacked on first access into frozen null-prototype maps.
 *  - Unified context-sensitive polyphone phrases strictly distinguishing `lexicalNeutralTone: true`,
 *    `lexicalNeutralTone: false` (citation tones), and singing lyric polyphones.
 */

function frozenNullProto<T>(entries: Record<string, T>): Readonly<Record<string, T>> {
  return Object.freeze(Object.assign(Object.create(null) as Record<string, T>, entries));
}

export const MANDARIN_NEUTRAL_TONE_WORDS: Readonly<
  Record<string, readonly [string, string]>
> = frozenNullProto<readonly [string, string]>({
  东西: ['dong1', 'xi5'],
  知道: ['zhi1', 'dao5'],
  先生: ['xian1', 'sheng5'],
  朋友: ['peng2', 'you5'],
  地方: ['di4', 'fang5'],
  玻璃: ['bo1', 'li5'],
  葡萄: ['pu2', 'tao5'],
  时候: ['shi2', 'hou5'],
  什么: ['shen2', 'me5'],
  怎么: ['zen3', 'me5'],
  喜欢: ['xi3', 'huan5'],
  明白: ['ming2', 'bai5'],
  我们: ['wo3', 'men5'],
  你们: ['ni3', 'men5'],
  他们: ['ta1', 'men5'],
  她们: ['ta1', 'men5'],
  它们: ['ta1', 'men5'],
  咱们: ['zan2', 'men5'],
  这个: ['zhe4', 'ge5'],
  那个: ['na4', 'ge5'],
  这么: ['zhe4', 'me5'],
  那么: ['na4', 'me5'],
  觉得: ['jue2', 'de5'],
  姑娘: ['gu1', 'niang5'],
  裙子: ['qun2', 'zi5'],
  柿子: ['shi4', 'zi5'],
  孩子: ['hai2', 'zi5'],
  桌子: ['zhuo1', 'zi5'],
  椅子: ['yi3', 'zi5'],
  名字: ['ming2', 'zi5'],
  日子: ['ri4', 'zi5'],
});

const PACKED_BUILTIN_HANZI = "a1:阿|a5:啊|ai1:哀哎唉埃挨|ai2:癌皑|ai3:矮蔼|ai4:爱碍艾隘|an1:安氨鞍|an3:俺|an4:岸按暗案胺|ang1:肮|ang2:昂|ang4:盎|ao1:凹|ao2:嚣敖熬翱|ao3:袄|ao4:傲奥懊澳|ba1:八叭巴扒捌疤笆芭|ba2:拔跋|ba3:把靶|ba4:坝爸罢霸|ba5:吧|bai2:白|bai3:佰摆柏百|bai4:拜稗败|ban1:扳搬斑班般颁|ban3:板版|ban4:伴办半扮拌瓣绊|bang1:帮梆邦|bang3:榜绑膀|bang4:傍棒磅蚌谤镑|bao1:剥包胞苞褒|bao2:薄雹|bao3:保堡宝饱|bao4:报抱暴爆豹鲍|bei1:卑悲杯碑|bei3:北|bei4:倍备惫焙狈背被贝辈钡|ben1:奔|ben3:本苯|ben4:笨|beng1:崩绷|beng2:甭|beng4:泵蹦迸|bi1:逼|bi2:鼻|bi3:彼比笔鄙|bi4:壁币庇弊必敝毕毖毙痹碧臂蓖蔽避闭陛|bian1:编边鞭|bian3:扁贬|bian4:便卞变辨辩辫遍|biao1:彪标膘|biao3:表|bie1:憋鳖|bie2:别|bie3:瘪|bin1:宾彬斌滨濒|bin4:摈|bing1:兵冰|bing3:丙柄炳秉饼|bing4:并病|bo1:拨播波玻菠钵|bo2:伯勃博帛搏泊渤箔簿脖膊舶铂驳|bu3:卜哺捕补|bu4:不埠布怖步部|ca1:擦|cai1:猜|cai2:才材裁财|cai3:彩睬踩采|cai4:菜蔡|can1:参餐|can2:惭残蚕|can3:惨|can4:灿|cang1:仓沧舱苍|cang2:藏|cao1:操糙|cao2:曹槽|cao3:草|ce4:侧册厕测策|ceng2:层曾|ceng4:蹭|cha1:叉插|cha2:察搽查碴茬茶|cha4:刹岔差诧|chai1:拆|chai2:柴豺|chan1:掺搀|chan2:婵缠蝉谗馋|chan3:产铲阐|chan4:颤|chang1:昌猖|chang2:偿尝常肠长|chang3:厂场敞|chang4:倡唱怅畅|chao1:抄超钞|chao2:嘲巢朝潮|chao3:吵炒|che1:车|che3:扯|che4:彻掣撤澈|chen1:郴|chen2:尘忱晨沉臣辰陈|chen4:衬趁|cheng1:撑称|cheng2:乘呈城惩成承橙澄程诚|cheng3:逞骋|cheng4:秤|chi1:吃痴|chi2:匙弛持池迟驰|chi3:侈尺耻齿|chi4:斥炽翅赤|chong1:充冲|chong2:崇虫|chong3:宠|chou1:抽|chou2:仇惆愁畴稠筹绸踌酬|chou3:丑瞅|chou4:臭|chu1:出初|chu2:厨橱滁躇锄除雏|chu3:储楚础|chu4:处搐畜矗触|chuai1:揣|chuan1:川穿|chuan2:传椽船|chuan3:喘|chuan4:串|chuang1:疮窗|chuang2:床|chuang3:闯|chuang4:创|chui1:吹炊|chui2:垂捶锤|chun1:春椿|chun2:唇淳纯醇|chun3:蠢|chuo1:戳|chuo4:绰|ci1:疵|ci2:慈瓷磁茨词辞雌|ci3:此|ci4:刺次赐|cong1:匆囱聪葱|cong2:丛从|cou4:凑|cu1:粗|cu4:促簇醋|cuan1:蹿|cuan4:窜篡|cui1:催崔摧|cui4:淬瘁粹翠脆|cun1:村|cun2:存|cun4:寸|cuo1:搓撮磋|cuo4:挫措错|da1:搭|da2:答达|da3:打|da4:大|da5:瘩|dai1:呆|dai3:傣歹逮|dai4:代带待怠戴殆袋贷黛|dan1:丹单担耽郸|dan3:掸胆|dan4:但惮旦氮淡蛋诞|dang1:当|dang3:党挡|dang4:档荡|dao1:刀|dao3:倒导岛捣祷蹈|dao4:到悼盗稻道|de2:德|de5:得的|deng1:灯登蹬|deng3:等|deng4:凳瞪邓|di1:低堤滴|di2:嫡敌涤狄笛迪|di3:底抵|di4:地帝弟第缔蒂递|dian1:掂滇颠|dian3:典点碘|dian4:佃垫奠店惦殿淀电甸靛|diao1:凋刁叼碉雕|diao4:吊掉调钓|die1:爹跌|die2:叠碟蝶谍迭|ding1:丁叮盯钉|ding3:顶鼎|ding4:定订锭|diu1:丢|dong1:东冬|dong3:懂董|dong4:侗冻动恫栋洞|dou1:兜都|dou3:抖陡|dou4:斗痘豆逗|du1:督|du2:毒犊独读|du3:堵睹赌|du4:妒度杜渡肚镀|duan1:端|duan3:短|duan4:断段缎锻|dui1:堆|dui4:兑对队|dun1:吨墩敦蹲|dun4:盾遁钝顿|duo1:哆多掇|duo2:夺|duo3:朵躲|duo4:剁垛堕惰舵跺|e2:俄娥峨蛾讹额鹅|e4:厄恶扼遏鄂饿|en1:恩|er2:儿而|er3:尔洱耳饵|er4:二贰|fa1:发|fa2:乏伐筏罚阀|fa3:法|fa4:珐|fan1:帆番翻藩|fan2:凡樊烦矾繁钒|fan3:反返|fan4:泛犯范贩饭|fang1:坊方芳|fang2:妨房肪防|fang3:仿纺访|fang4:放|fei1:啡菲非飞|fei2:肥|fei3:匪翡诽|fei4:吠废沸肺费|fen1:分吩氛纷芬酚|fen2:坟汾焚|fen3:粉|fen4:份奋忿愤粪|feng1:丰封峰枫烽疯蜂锋风|feng2:冯逢|feng3:讽|feng4:凤奉缝|fo2:佛|fou3:否|fu1:夫孵敷肤|fu2:伏俘幅弗扶拂服氟浮涪福符袱辐|fu3:俯府抚斧甫腐腑辅釜|fu4:付傅副咐复妇富父缚腹覆讣负赋赴阜附|ga2:噶|ga3:嘎|gai1:该|gai3:改|gai4:概溉盖钙|gan1:干杆柑甘竿肝|gan3:感敢秆赶|gan4:赣|gang1:冈刚纲缸肛钢|gang3:岗港|gang4:杠|gao1:皋篙糕羔膏高|gao3:搞稿|gao4:告|ge1:割咯哥戈搁歌疙胳鸽|ge2:格阁隔革|ge3:葛|ge4:个各铬|gei3:给|gen1:根跟|geng1:庚羹耕|geng3:埂梗耿|geng4:更|gong1:公功宫工弓恭攻躬龚|gong3:巩拱汞|gong4:供共贡|gou1:勾沟钩|gou3:狗苟|gou4:垢够构购|gu1:估咕姑孤沽箍菇辜|gu3:古股蛊谷骨鼓|gu4:固故雇顾|gua1:刮瓜|gua3:剐寡|gua4:挂褂|guai1:乖|guai3:拐|guai4:怪|guan1:关冠官棺观|guan3:管馆|guan4:惯灌罐贯|guang1:光|guang3:广|guang4:逛|gui1:圭归瑰硅规闺龟|gui3:癸诡轨鬼|gui4:刽柜桂贵跪|gun3:滚辊|gun4:棍|guo1:郭锅|guo2:国|guo3:果裹|guo5:过|ha1:哈|ha2:蛤|hai1:咳|hai2:孩还骸|hai3:海|hai4:亥害氦骇|han1:憨酣|han2:函含寒涵邯韩|han3:喊罕|han4:悍憾捍撼旱汉汗瀚焊翰|hang1:夯|hang2:杭航|hao2:嚎壕毫豪|hao3:好郝|hao4:号浩耗镐|he1:呵喝|he2:何合和核河涸盒禾荷菏阂|he4:壑褐贺赫鹤|hei1:嘿黑|hen2:痕|hen3:很狠|hen4:恨|heng1:亨哼|heng2:恒横衡|hong1:烘轰|hong2:宏弘洪红虹鸿|hong3:哄|hou2:侯喉猴|hou3:吼|hou4:候厚后|hu1:乎呼忽|hu2:壶弧湖狐瑚糊胡葫蝴|hu3:唬琥虎|hu4:互户护沪|hua1:花|hua2:华哗滑猾|hua4:划化画话|huai2:徊怀槐淮|huai4:坏|huan1:欢|huan2:桓环|huan3:缓|huan4:唤宦幻患换涣焕痪豢|huang1:慌荒|huang2:凰惶煌皇磺簧蝗黄|huang3:幌恍谎|huang4:晃|hui1:徽恢挥晖灰辉|hui2:回蛔|hui3:悔毁|hui4:会卉惠慧晦汇烩秽绘讳诲贿|hun1:婚昏荤|hun2:浑魂|hun4:混|huo1:豁|huo2:活|huo3:伙火|huo4:惑或祸获货霍|ji1:击圾基姬机激畸积稽箕缉肌讥饥鸡|ji2:即及吉嫉急极棘楫汲疾籍级辑集|ji3:几己挤脊|ji4:伎冀剂妓季寂寄忌悸技既济祭纪继绩蓟计记迹际|jia1:佳加嘉家枷葭|jia2:夹荚颊|jia3:假甲贾钾|jia4:价嫁架稼驾|jian1:兼坚奸尖歼煎监笺缄肩艰蒹间|jian3:俭减剪拣捡柬检硷碱简茧|jian4:件健剑建涧渐溅箭舰荐见贱践鉴键饯|jiang1:僵姜将江浆疆|jiang3:奖桨蒋讲|jiang4:匠酱降|jiao1:交娇椒浇焦礁胶蕉郊骄|jiao2:嚼|jiao3:侥剿搅狡矫绞缴脚角铰饺|jiao4:叫教窖轿较酵|jie1:接揭皆秸街阶|jie2:劫截捷杰洁睫竭结节|jie3:姐解|jie4:介借届戒界疥芥藉诫|jin1:今巾斤津筋襟金|jin3:仅紧谨锦|jin4:劲尽晋浸烬禁近进靳|jing1:京兢惊晶睛粳精经茎荆鲸|jing3:井景警颈|jing4:净境径敬痉竞竟镜靖静|jiong3:炯窘|jiu1:揪究纠|jiu3:久九灸玖酒韭|jiu4:厩咎就救旧疚臼舅|ju1:居拘狙疽鞠驹|ju2:局桔橘菊|ju3:举沮矩|ju4:俱具剧句巨惧拒据炬聚距踞锯|juan1:娟捐鹃|juan4:倦卷眷绢|jue1:撅|jue2:决抉掘攫爵绝觉诀|jue4:倔|jun1:军君均菌钧|jun4:俊峻浚竣郡骏|ka1:咖喀|ka3:卡|kai1:开揩|kai3:凯慨楷|kan1:刊勘堪|kan3:坎槛砍|kan4:看|kang1:康慷糠|kang2:扛|kang4:亢抗炕|kao3:拷烤考|kao4:靠|ke1:坷柯棵磕科苛颗|ke2:壳|ke3:可渴|ke4:克刻客课|ken3:啃垦恳肯|keng1:吭坑|kong1:空|kong3:孔恐|kong4:控|kou1:抠|kou3:口|kou4:寇扣|ku1:哭枯窟|ku3:苦|ku4:库裤酷|kua1:夸|kua3:垮|kua4:挎胯跨|kuai4:侩块快筷|kuan1:宽|kuan3:款|kuang1:匡筐|kuang2:狂|kuang4:况旷框眶矿|kui1:亏岿盔窥|kui2:奎葵魁|kui3:傀|kui4:愧溃馈|kun1:坤昆|kun3:捆|kun4:困|kuo4:廓扩括阔|la1:啦喇垃拉|la4:腊蜡辣|lai2:来莱|lai4:赖|lan2:兰婪岚拦栏澜篮蓝谰阑|lan3:懒揽缆览|lan4:滥烂|lang2:廊榔狼琅郎|lang3:朗|lang4:浪|lao1:捞|lao2:劳牢|lao3:佬姥老|lao4:涝烙酪|le4:乐勒|le5:了|lei2:镭雷|lei3:儡垒磊蕾|lei4:擂泪类累肋|leng2:棱楞|leng3:冷|li1:哩|li2:厘梨漓犁狸璃离篱黎|li3:李理礼里鲤|li4:丽例俐傈利力励历厉吏栗沥痢砾立粒荔莉隶|lia3:俩|lian2:帘廉怜涟联莲连镰|lian3:敛脸|lian4:恋炼练链|liang2:凉梁粮粱良|liang3:两|liang4:亮晾谅辆量|liao2:僚嘹寥撩潦燎疗聊辽|liao4:廖撂料镣|lie4:列劣烈猎裂|lin1:拎|lin2:临林淋琳磷邻霖鳞|lin3:凛|lin4:吝赁|ling2:伶凌灵玲羚菱铃陵零龄|ling3:岭领|ling4:令另|liu1:溜|liu2:刘榴流琉留瘤硫馏|liu3:柳|liu4:六|long2:咙珑窿笼聋隆龙|long3:垄拢陇|lou2:娄楼|lou3:搂篓|lou4:漏陋|lu2:卢庐炉芦颅|lu3:卤掳橹虏鲁|lu4:录戮潞碌禄赂路陆露鹭鹿麓|luan2:孪峦挛滦|luan3:卵|luan4:乱|lun1:抡|lun2:仑伦沦纶轮|lun4:论|luo2:箩罗萝螺逻锣骡|luo3:裸|luo4:洛络落骆|lv2:驴|lv3:侣吕屡履旅缕铝|lv4:律氯滤率绿虑|lve4:掠略|ma1:妈|ma2:麻|ma3:玛码蚂马|ma4:骂|ma5:吗嘛|mai2:埋|mai3:买|mai4:卖脉迈麦|man2:瞒蛮馒|man3:满|man4:慢曼漫蔓谩|mang2:忙氓盲芒茫|mang3:莽|mao1:猫|mao2:毛矛茅锚|mao3:卯铆|mao4:冒帽茂貌贸|me5:么|mei2:媒枚梅没煤玫眉酶霉|mei3:每美镁|mei4:妹媚寐昧|men1:闷|men2:门|men5:们|meng2:檬盟萌蒙|meng3:猛锰|meng4:孟梦|mi1:眯|mi2:弥糜谜迷醚靡|mi3:米|mi4:密幂泌秘蜜觅|mian2:棉眠绵|mian3:免冕勉娩缅|mian4:面|miao2:描瞄苗|miao3:淼渺秒缈藐|miao4:妙庙|mie4:灭蔑|min2:民|min3:悯抿敏皿闽|ming2:名明茗螟铭鸣|ming4:命|miu4:谬|mo1:摸|mo2:摩摹模磨膜蘑魔|mo3:抹|mo4:墨寞末沫漠茉莫貉陌默|mou2:眸谋|mou3:某|mu3:亩姆拇母牡|mu4:募墓幕慕暮木牟牧目睦穆|na2:拿|na3:哪|na4:呐娜纳那钠|nai3:乃奶氖|nai4:奈耐|nan2:南男难|nang2:囊|nao2:挠|nao3:恼脑|nao4:淖闹|ne5:呢|nei3:馁|nei4:内|nen4:嫩|neng2:能|ni1:妮|ni2:倪尼泥霓|ni3:你拟|ni4:匿溺腻逆|nian1:拈蔫|nian2:年粘|nian3:捻撵碾辗|nian4:念|niang2:娘|niang4:酿|niao3:鸟|niao4:尿|nie1:捏|nie4:啮孽涅聂镊镍|nin2:您|ning2:凝宁柠狞|ning3:拧|ning4:泞|niu2:牛|niu3:扭纽钮|nong2:农浓脓|nong4:弄|nu2:奴|nu3:努|nu4:怒|nuan3:暖|nuo2:挪|nuo4:懦糯诺|nv3:女|nve4:疟虐|o1:喔|o2:哦|ou1:欧殴沤鸥|ou3:偶呕藕|pa1:啪趴|pa2:爬琶耙|pa4:帕怕|pai1:拍|pai2:徘排牌|pai4:派湃|pan1:攀潘|pan2:盘磐|pan4:判叛畔盼|pang1:乓|pang2:庞旁|pang3:耪|pang4:胖|pao1:抛|pao2:刨咆袍|pao3:跑|pao4:泡炮|pei1:呸胚|pei2:培裴赔陪|pei4:佩沛配|pen1:喷|pen2:盆|peng1:抨烹砰|peng2:彭朋棚澎硼篷膨蓬鹏|peng3:捧|peng4:碰|pi1:劈坯批披砒霹|pi2:啤毗琵疲皮脾|pi3:匹痞|pi4:僻屁譬辟|pian1:偏篇|pian4:片骗|piao1:漂缥飘|piao2:瓢|piao4:票|pie1:瞥|pie3:撇|pin1:拼|pin2:贫频|pin3:品|pin4:聘|ping1:乒|ping2:凭坪屏平瓶苹萍评|po1:坡泼颇|po2:婆|po4:珀破粕迫魄|pou1:剖|pu1:扑|pu2:仆脯莆菩葡蒲|pu3:圃埔普朴浦谱|pu4:曝瀑铺|qi1:七凄妻戚期柒栖欺沏漆|qi2:其奇崎旗棋歧畦祁祈脐骑齐|qi3:乞企启岂起|qi4:器契弃气汽泣砌讫迄|qia1:掐|qia4:恰洽|qian1:仟千扦牵签谦迁钎铅|qian2:乾前潜钱钳黔|qian3:浅谴遣|qian4:堑嵌欠歉|qiang1:枪羌腔|qiang2:墙强蔷|qiang3:抢|qiang4:呛|qiao1:悄敲橇锹|qiao2:乔侨桥瞧|qiao3:巧|qiao4:俏峭撬窍翘鞘|qie2:茄|qie3:且|qie4:切怯窃|qin1:亲侵钦|qin2:勤擒琴禽秦芹|qin3:寝|qin4:沁|qing1:倾卿氢清轻青|qing2:情擎晴氰|qing3:请顷|qing4:庆|qiong2:琼穷|qiu1:丘秋邱|qiu2:囚求泅球酋|qu1:区屈蛆趋躯驱|qu2:渠|qu3:取娶曲龋|qu4:去趣|quan1:圈|quan2:全拳权泉痊醛颧|quan3:犬|quan4:券劝|que1:炔缺|que2:瘸|que4:却榷确雀鹊|qun2:群裙|ran2:然燃|ran3:冉染|rang2:瓤|rang3:嚷壤攘|rang4:让|rao2:饶|rao3:扰|rao4:绕|re3:惹|re4:热|ren2:人仁壬|ren3:忍|ren4:任刃妊纫认韧|reng1:扔|reng2:仍|ri4:日|rong2:容戎溶熔绒茸荣蓉融|rong3:冗|rou2:揉柔|rou4:肉|ru2:儒如孺茹蠕|ru3:乳汝辱|ru4:入褥|ruan3:软阮|rui3:蕊|rui4:瑞锐|run4:润闰|ruo4:弱若|sa1:撒|sa3:洒|sa4:萨|sai1:塞腮鳃|sai4:赛|san1:三叁|san3:伞|san4:散|sang1:桑|sang3:嗓|sang4:丧|sao1:搔骚|sao3:嫂扫|se4:涩瑟色|sen1:森|seng1:僧|sha1:杀沙砂纱莎|sha2:啥|sha3:傻|sha4:厦煞|shai1:筛|shai4:晒|shan1:删山杉栅煽珊苫衫|shan3:闪陕|shan4:善扇擅汕缮膳赡|shang1:伤商墒|shang2:裳|shang3:晌赏|shang4:上尚|shao1:捎梢烧稍|shao2:勺芍韶|shao3:少|shao4:哨绍邵|she1:奢赊|she2:舌蛇|she4:射慑摄涉社舍设赦|shei2:谁|shen1:伸呻娠深申砷绅身|shen2:什神|shen3:婶审沈|shen4:慎渗甚肾|sheng1:升声牲生甥笙|sheng2:绳|sheng3:省|sheng4:剩圣盛胜|shi1:失尸师施湿狮虱诗|shi2:十实拾时石蚀识食|shi3:使史始屎矢驶|shi4:世事仕侍势嗜噬士室市式恃拭是柿氏示视誓试适逝释饰|shou1:收|shou3:守手首|shou4:兽受售寿授瘦|shu1:书叔抒枢梳殊淑疏舒蔬输|shu2:孰熟赎|shu3:属暑曙署薯蜀黍鼠|shu4:墅庶恕戍数术束树漱竖述|shua1:刷|shua3:耍|shuai1:摔衰|shuai3:甩|shuai4:帅|shuan1:拴栓|shuang1:双霜|shuang3:爽|shui3:水|shui4:睡税|shun3:吮|shun4:瞬舜顺|shuo1:说|shuo4:朔烁硕|si1:丝司嘶思撕斯私|si3:死|si4:伺似嗣四寺巳肆饲|song1:松|song3:怂耸|song4:宋讼诵送颂|sou1:搜艘|sou3:擞|sou4:嗽|su1:苏酥|su2:俗|su4:僳塑宿溯粟素肃诉速|suan1:酸|suan4:算蒜|sui1:虽|sui2:绥隋随|sui3:髓|sui4:岁碎祟穗遂隧|sun1:孙|sun3:损笋|suo1:唆梭缩蓑|suo3:所琐索锁|ta1:他塌她它|ta3:塔獭|ta4:挞踏蹋|tai1:胎|tai2:台抬苔|tai4:太态汰泰酞|tan1:坍摊滩瘫贪|tan2:坛弹檀潭痰谈谭|tan3:坦毯袒|tan4:叹探炭碳|tang1:汤|tang2:唐堂塘搪棠糖膛|tang3:倘淌躺|tang4:烫趟|tao1:掏涛滔绦|tao2:桃淘萄逃陶|tao3:讨|tao4:套|te4:特|teng2:疼腾藤誊|ti1:剔梯踢锑|ti2:啼提蹄题|ti3:体|ti4:剃嚏屉惕替涕|tian1:天添|tian2:填恬甜田|tian3:腆舔|tiao1:挑|tiao2:条迢|tiao4:眺跳|tie1:帖贴|tie3:铁|ting1:厅听汀烃|ting2:亭停庭廷|ting3:挺艇|tong1:通|tong2:同彤桐瞳童酮铜|tong3:捅桶筒统|tong4:痛|tou1:偷|tou2:头投|tou4:透|tu1:凸秃突|tu2:图屠徒涂途|tu3:吐土|tu4:兔|tuan1:湍|tuan2:团|tui1:推|tui2:颓|tui3:腿|tui4:蜕褪退|tun1:吞|tun2:囤屯臀|tuo1:托拖脱|tuo2:陀驮驼鸵|tuo3:妥椭|tuo4:唾拓|wa1:哇挖洼蛙|wa2:娃|wa3:瓦|wa4:袜|wai1:歪|wai4:外|wan1:弯湾豌|wan2:丸完烷玩顽|wan3:婉宛惋挽晚皖碗|wan4:万腕|wang1:汪|wang2:亡王|wang3:往枉网|wang4:妄忘旺望|wei1:危威巍微薇|wei2:唯围惟桅潍维违韦|wei3:伟伪委尾纬苇萎|wei4:为位卫味喂尉慰未渭畏胃蔚谓魏|wen1:温瘟|wen2:文纹蚊闻|wen3:吻稳紊|wen4:问|weng1:嗡翁|weng4:瓮|wo1:挝涡窝蜗|wo3:我|wo4:卧握斡沃|wu1:乌呜屋巫污诬钨|wu2:吴吾无梧毋芜|wu3:五伍侮午捂武舞|wu4:务勿坞悟戊晤物误雾|xi1:兮吸嘻夕希息悉惜昔晰析汐溪烯熄熙牺犀矽硒稀膝西锡|xi2:习媳席檄袭|xi3:喜洗|xi4:戏系细隙|xia1:瞎虾|xia2:侠匣峡暇狭辖霞|xia4:下吓夏|xian1:仙先掀纤锨鲜|xian2:咸嫌弦涎舷衔贤闲|xian3:显铣险|xian4:县宪献现线羡腺限陷馅|xiang1:乡厢湘相箱襄镶香|xiang2:祥翔详|xiang3:享响想|xiang4:像向巷橡象项|xiao1:削宵消潇硝箫萧销霄|xiao2:淆|xiao3:小晓|xiao4:哮啸孝效校笑肖|xie1:些楔歇蝎|xie2:协挟携斜胁谐邪鞋|xie3:写|xie4:卸屑懈械榭泄泻蟹谢|xin1:心忻新欣芯薪辛锌|xin4:信衅|xing1:兴惺星猩腥|xing2:刑型形行邢|xing3:醒|xing4:姓幸性杏|xiong1:兄凶匈汹胸|xiong2:熊雄|xiu1:休修羞|xiu3:朽|xiu4:嗅秀绣袖锈|xu1:吁嘘墟戌虚需须|xu2:徐|xu3:许|xu4:叙婿序恤旭絮绪续蓄酗|xuan1:喧宣轩|xuan2:悬旋玄|xuan3:癣选|xuan4:眩绚|xue1:薛靴|xue2:学穴|xue3:雪|xue4:血|xun1:勋熏|xun2:寻巡循旬询|xun4:殉汛训讯迅逊驯|ya1:丫压押鸦鸭|ya2:崖涯牙芽蚜衙|ya3:哑雅|ya4:亚讶轧|ya5:呀|yan1:淹烟焉阉|yan2:严岩延檐沿炎盐研蜒言阎颜|yan3:奄掩演眼衍|yan4:厌咽唁堰宴彦焰燕砚艳谚雁验|yang1:央殃秧鸯|yang2:佯扬杨洋疡羊阳|yang3:仰养氧痒|yang4:样漾|yao1:妖腰邀|yao2:姚尧摇瑶窑谣遥|yao3:咬舀|yao4:耀药要钥|ye1:噎椰耶|ye2:爷|ye3:也冶野|ye4:业叶夜掖曳液腋页|yi1:一伊依医壹揖漪衣铱|yi2:仪夷姨宜彝沂疑移胰遗颐|yi3:乙以倚已椅矣蚁|yi4:义亦亿屹异役忆意抑易毅溢疫益绎翌翼肄臆艺裔议译诣谊逸邑|yin1:因姻殷茵阴音|yin2:吟寅淫银|yin3:尹引隐饮|yin4:印荫|ying1:婴应樱缨英莺鹰|ying2:盈荧莹萤营蝇赢迎|ying3:影颖|ying4:映硬|yo1:哟|yong1:佣庸拥痈臃雍|yong3:勇咏恿永泳涌蛹踊|yong4:用|you1:优幽忧悠|you2:尤油游犹由邮铀|you3:友有酉|you4:佑又右幼诱釉|yu1:淤迂|yu2:于余俞娱愉愚榆渔渝盂舆虞逾隅鱼|yu3:与予宇屿禹羽语雨|yu4:喻域寓峪御愈欲浴狱玉育芋裕誉豫遇郁预驭|yuan1:冤渊鸳|yuan2:元原员园圆垣援源猿缘袁辕|yuan3:远|yuan4:怨愿苑院|yue1:曰约|yue4:岳悦月粤越跃阅|yun1:晕|yun2:云匀耘郧|yun3:允陨|yun4:孕蕴运酝韵|za1:匝|za2:杂砸|za3:咋|zai1:哉栽灾|zai3:仔宰载|zai4:再在|zan2:咱|zan3:攒|zan4:暂赞|zang1:脏赃|zang4:葬|zao1:糟遭|zao2:凿|zao3:早枣澡藻蚤|zao4:噪灶燥皂躁造|ze2:则择泽责|zei2:贼|zen3:怎|zeng1:增憎|zeng4:赠|zha1:喳扎渣|zha2:札铡闸|zha3:眨|zha4:乍柞榨炸诈|zhai1:摘斋|zhai2:宅翟|zhai3:窄|zhai4:债寨|zhan1:毡沾瞻詹|zhan3:展崭斩盏|zhan4:占战栈湛站绽蘸|zhang1:张彰樟漳章|zhang3:掌涨|zhang4:丈仗帐杖瘴胀账障|zhao1:招昭|zhao3:找沼|zhao4:兆召照罩肇赵|zhe1:遮|zhe2:哲折蛰辙|zhe3:者锗|zhe4:浙蔗这|zhe5:着|zhen1:侦帧斟珍甄真砧臻贞针|zhen3:枕疹诊|zhen4:振镇阵震|zheng1:争征怔狰睁筝蒸|zheng3:拯整|zheng4:挣政正症证郑|zhi1:之只吱支枝汁知织肢脂芝蜘|zhi2:侄值执植殖直职|zhi3:址徵指旨止纸趾|zhi4:制峙帜志挚掷智治滞炙痔秩稚窒置至致质|zhong1:中忠盅终衷钟|zhong3:种肿|zhong4:仲众重|zhou1:周州洲粥舟诌|zhou2:轴|zhou3:帚肘|zhou4:咒宙昼皱骤|zhu1:朱株猪珠蛛诛诸|zhu2:烛竹逐|zhu3:主嘱拄渚煮瞩|zhu4:住助柱注祝筑著蛀贮铸驻|zhua1:抓|zhua3:爪|zhuai4:拽|zhuan1:专砖|zhuan3:转|zhuan4:撰篆赚|zhuang1:妆庄桩装|zhuang4:壮幢撞状|zhui1:椎追锥|zhui4:坠缀赘|zhun1:谆|zhun3:准|zhuo1:拙捉桌|zhuo2:卓啄浊灼琢茁酌|zi1:兹咨姿孜淄滋资|zi3:子滓籽紫|zi4:字渍自|zong1:宗棕综踪鬃|zong3:总|zong4:纵|zou1:邹|zou3:走|zou4:奏揍|zu1:租|zu2:卒族足|zu3:祖组诅阻|zuan3:纂|zuan4:钻|zui3:咀嘴|zui4:最罪醉|zun1:尊遵|zuo2:昨|zuo3:佐左|zuo4:作做坐座";

const PACKED_SINGING_POLYPHONE_PHRASES = "一只|一日还:. . huan2|一曲|一朝:. zhao1|一行:. hang2|一行泪:. hang2 .|一行行:. hang2 hang2|一重:. chong2|七只|万重:. chong2|万重山:. chong2 .|三只|三更:. geng1|下降|不了情:. liao3 .|不少|不知不觉|不行|两只|两行:. hang2|两行泪:. hang2 .|为了|为什么|为你|为我|为谁|乐呵|乐器:yue4 .|乐园|乐坛:yue4 .|乐声:yue4 .|乐意|乐曲:yue4 .|乐观|乐趣|乐队:yue4 .|乐音:yue4 .|乐章:yue4 .|九重:. chong2|九重天:. chong2 .|了不起:liao3 bu5 .|了解:liao3 .|五更:. geng1|交响乐:. . yue4|享乐|今朝:. zhao1|仙乐:. yue4|以为:. wei2|传统|传记:zhuan4 .|伴着|似水|似的:shi4 .|便宜:pian2 yi5|保重|修行|假如|假期:jia4 .|健儿|偿还:. huan2|兄长:. zhang3|兴奋|兴趣:xing4 .|内行:. hang2|减少|凝重|几只|几重:. chong2|出发|出塞:. sai4|前行|力量|劫数|化为:. wei2|千行:. hang2|千行热泪:. hang2 . .|千重:. chong2|千重浪:. chong2 .|午觉:. jiao4|历数:. shu3|厚重|反应:. ying4|反省:. xing3|发现|发觉|古乐:. yue4|古都:. du1|只因:zhi3 .|只好:zhi3 .|只怕:zhi3 .|只愿:zhi3 .|只是:zhi3 .|只有:zhi3 .|只要:zhi3 .|只记:zhi3 .|只记今朝:zhi3 . . zhao1|只身|可乐|同行:. hang2|听着|命数|哭着|唐朝|商量:. liang5|喜乐|四海为家:. . wei2 .|回应:. ying4|因为|国乐:. yue4|塞北:sai4 .|塞外:sai4 .|声乐:. yue4|声调|外行:. hang2|多多少少|多少|天长地久|头发:. fa5|奉还:. huan2|奏乐:. yue4|女儿|好似|娱乐|婴儿|婵娟|子弹:. dan4|孩儿|安乐|宋朝|定数|宝藏:. zang4|宰相:. xiang4|家长:. zhang3|寒假:. jia4|对白|导弹:. dan4|将进酒:qiang1 . .|尊重|小曲|小调|少侠:shao4 .|少儿:shao4 .|少壮:shao4 .|少女:shao4 .|少年:shao4 .|少年行:shao4 . .|少数|少林:shao4 .|少爷:shao4 ye5|少见|少许|层层重重:. . chong2 chong2|山重水复:. chong2 . .|山高水长|师长:. zhang3|干净|干活:gan4 .|年少:. shao4|年长:. zhang3|庄重|应用:ying4 .|应该|弦乐:. yue4|弯曲:. qu1|弹唱|弹奏|弹琴|归还:. huan2|徘徊|忘不了:. . liao3|快乐|恰似|悄悄地:. . de5|悠长|患难:. nan4|情未了:. . liao3|情深义重|情长|惆怅|意气风发|慢慢地:. . de5|戏曲|成为:. wei2|成都:. du1|成长:. zhang3|执着:. zhuo2|投降:. xiang2|排行:. hang2|收藏|放假:. jia4|效率|教书:jiao1 .|教育|散发:. fa4|敬重|数一数:shu3 . shu3|数不尽:shu3 . .|数不清:shu3 . .|数九:shu3 .|数字|数学|数星星:shu3 . .|数着:shu3 .|数花朵:shu3 . .|数落:shu3 .|数量|方便|旅行|无数|明朝:. zhao1|明白|春燕|春眠不觉|暑假:. jia4|曲径:qu1 .|曲折:qu1 .|曲终人散|曲调|更加|更好|更深:geng1 .|更远|月白|有朝一日:. zhao1 . .|朝云:zhao1 .|朝代|朝向|朝圣|朝夕:zhao1 .|朝廷|朝思暮想:zhao1 . . .|朝拜|朝日:zhao1 .|朝晖:zhao1 .|朝暮:zhao1 .|朝朝暮暮:zhao1 zhao1 . .|朝气:zhao1 .|朝着|朝阳:zhao1 .|朝霞:zhao1 .|朝露:zhao1 .|未了:. liao3|李白|村长:. zhang3|来日方长|极乐|校长:. zhang3|次数|欢乐|歌曲|歌行|歌行体|民乐:. yue4|水长|汉朝|沉没:. mo4|沉着:. zhuo2|沉重|没有|沧海一声|沧茫|洁白|流行|测量:. liang2|浩渺|深重|淹没:. mo4|渐渐地:. . de5|漫长|潇湘|炸弹:. dan4|照我还:. . huan2|燕京:yan1 .|燕子:. zi5|燕山:yan1 .|独白|独行|率领:shuai4 .|王朝|珍重|琵琶|琵琶行|生还:. huan2|生长:. zhang3|男儿|男女老少:. . . shao4|白云|白发:. fa4|白天|白头|白昼|白月光|白衣|白雪|白露|白首|白鹭|皇朝|相伴|相依为命:. . wei2 .|相信|相守|相思|相见|相逢|相遇|看着|真相:. xiang4|着急:zhao2 .|着迷:zhao2 .|睡着:. zhao2|睡觉:. jiao4|知了:. liao3|知觉|磨难:. nan4|礼乐:. yue4|稀少|空调:. tiao2|笑着|等着|管弦乐:. . yue4|细数:. shu3|终不还:. . huan2|经过:. guo4|结束|结果:jie1 .|绵长|缥缈|缺少|老少:. shao4|自传:. zhuan4|舍不得:she3 bu5 .|船只|船长:. zhang3|花朝:. zhao1|苍白|苍茫|苦难:. nan4|蒹葭|蓝调|行业:hang2 .|行云|行云流水|行人|行列:hang2 .|行走|行长:hang2 zhang3|表白|西藏:. zang4|觉得|词曲|请假:. jia4|调和:tiao2 .|调整:tiao2 .|调查|调皮:tiao2 .|调节:tiao2 .|质量|走着|超过:. guo4|轻弹|轻轻地:. . de5|轻重|边塞:. sai4|过去:guo4 .|过程:guo4 .|返还:. huan2|还会|还俗:huan2 .|还剩|还在|还好|还家:huan2 .|还乡:huan2 .|还愿:huan2 .|还是:. shi5|还有|还能|还要|还记|还魂:huan2 .|远行|退还:. huan2|送行|适应:. ying4|通过:. guo4|都市:du1 .|配乐:. yue4|采样率|重启:chong2 .|重唱:chong2 .|重回:chong2 .|重复:chong2 .|重奏:chong2 .|重新:chong2 .|重来:chong2 .|重温:chong2 .|重演:chong2 .|重点|重现:chong2 .|重生:chong2 .|重聚:chong2 .|重要|重要重来:. . chong2 .|重返:chong2 .|重逢:chong2 .|重重:chong2 chong2|重量|重阳:chong2 .|重霄:chong2 .|银行:. hang2|银行行长:. hang2 hang2 zhang3|长久|长亭|长剑|长发:. fa4|长句|长句子:. . zi5|长叹|长城|长夜|长大:zhang3 .|长大长短:zhang3 . . .|长女:zhang3 .|长子:zhang3 .|长安|长幼:zhang3 .|长恨|长文|长文本|长文章|长歌|长江|长相依|长相守|长相思|长短|长空|长笛|长篇|长街|长袖|长路|长辈:zhang3 .|长远|长风|阑珊|院长:. zhang3|隆重|随着|难忘|难舍:. she3|难过:. guo4|青发:. fa4|静静地:. . de5|面朝|音乐:. yue4|音乐快乐:. yue4 . .|音调|频率|风调雨顺:. tiao2 . .|飞燕|飞行|首都:. du1|高兴:. xing4|鹤发:. fa4|黑发:. fa4";

const PACKED_CITATION_PHRASE_OVERRIDES = "一个:. .|一天:. .|一起:. .|上海:. .|不去:. .|不对:. .|不是:. .|不要:. .|不错:. .|世界:. .|东西:. .|中国:. .|买水果:. . .|了不起:liao3 . .|今天:. .|他们:. men2|你们:. men2|你好:. .|便宜:pian2 .|先生:. .|公园:. .|其实:. .|准备:. .|北京:. .|厉害:. .|名字:. .|咱们:. men2|商量:. liang2|喜欢:. .|地方:. .|天气:. .|头发:. fa4|她们:. men2|妈妈:. .|姑娘:. .|孩子:. .|它们:. men2|容易:. .|少爷:shao4 .|展览馆:. . .|我们:. men2|我很好:. . .|散步:. .|日子:. .|时候:. .|普通话:. . .|朋友:. .|柿子:. .|桌子:. .|椅子:. .|燕子:. .|爸爸:. .|现在:. .|玻璃:. .|知道:. .|纸老虎:. . .|舍不得:she3 . de2|葡萄:. .|裙子:. .|觉得:. de2|解决:. .|还是:. .|这个:. .|那个:. .|长句子:. . .|问题:. .";

const PACKED_SPEECH_NEUTRAL_PHRASE_OVERRIDES = "一个:. .|一天:. .|一起:. .|上海:. .|不去:. .|不对:. .|不是:. .|不要:. .|不错:. .|世界:. .|东西:. xi5|中国:. .|买水果:. . .|什么:. .|今天:. .|他们:. .|你们:. .|你好:. .|先生:. sheng5|公园:. .|其实:. .|准备:. .|北京:. .|厉害:. .|名字:. zi5|听不见:. bu5 .|咱们:. .|喜欢:. huan5|地方:. fang5|天气:. .|她们:. .|妈妈:. ma5|姑娘:. niang5|孩子:. zi5|它们:. .|容易:. .|对不起:. bu5 .|展览馆:. . .|差不多:. bu5 .|怎么:. .|我们:. .|我很好:. . .|散步:. .|日子:. zi5|时候:. hou5|明白:. bai5|普通话:. . .|朋友:. you5|来不及:. bu5 .|柿子:. zi5|桌子:. zi5|椅子:. zi5|爸爸:. ba5|现在:. .|玻璃:. li5|看不见:. bu5 .|知道:. dao5|纸老虎:. . .|葡萄:. tao5|裙子:. zi5|解决:. .|还是:. .|这个:. ge5|这么:. .|那个:. ge5|那么:. .|问题:. .";

const SINGING_SINGLE_CHAR_OVERRIDES: Readonly<Record<string, string>> = frozenNullProto<string>({
  只: 'zhi3',
  朝: 'zhao1',
  塞: 'sai4',
  过: 'guo4',
  啊: 'a1',
  呀: 'ya1',
});

const CITATION_SINGLE_CHAR_OVERRIDES: Readonly<Record<string, string>> = frozenNullProto<string>({
  过: 'guo4',
  啊: 'a1',
});

let cachedSpeechCharMap: Readonly<Record<string, string>> | null = null;
let cachedCitationCharMap: Readonly<Record<string, string>> | null = null;
let cachedSingingCharMap: Readonly<Record<string, string>> | null = null;
let cachedSingingPhrases: Readonly<Record<string, readonly string[]>> | null = null;
let cachedSingingBuckets: ReadonlyArray<readonly string[]> | null = null;
let cachedCitationPhrases: Readonly<Record<string, readonly string[]>> | null = null;
let cachedCitationPhraseKeys: readonly string[] | null = null;
let cachedSpeechNeutralPhrases: Readonly<Record<string, readonly string[]>> | null = null;
let cachedSpeechNeutralPhraseKeys: readonly string[] | null = null;

export function getBuiltinHanziMap(lexicalNeutralTone = true): Readonly<Record<string, string>> {
  if (!cachedSpeechCharMap) {
    const map = Object.create(null) as Record<string, string>;
    const groups = PACKED_BUILTIN_HANZI.split('|');
    for (let i = 0; i < groups.length; i++) {
      const grp = groups[i]!;
      const colonIdx = grp.indexOf(':');
      if (colonIdx <= 0) continue;
      const py = grp.slice(0, colonIdx);
      const chars = grp.slice(colonIdx + 1);
      for (const ch of chars) {
        map[ch] = py;
      }
    }
    cachedSpeechCharMap = Object.freeze(map);
  }
  if (lexicalNeutralTone) {
    return cachedSpeechCharMap;
  }
  if (!cachedCitationCharMap) {
    cachedCitationCharMap = Object.freeze(
      Object.assign(
        Object.create(null) as Record<string, string>,
        cachedSpeechCharMap,
        CITATION_SINGLE_CHAR_OVERRIDES
      )
    );
  }
  return cachedCitationCharMap;
}

export function getBuiltinSingingHanziMap(): Readonly<Record<string, string>> {
  if (!cachedSingingCharMap) {
    cachedSingingCharMap = Object.freeze(
      Object.assign(
        Object.create(null) as Record<string, string>,
        getBuiltinHanziMap(true),
        SINGING_SINGLE_CHAR_OVERRIDES
      )
    );
  }
  return cachedSingingCharMap;
}

function unpackPhraseStringInto(
  packed: string,
  baseCharMap: Readonly<Record<string, string>>,
  target: Record<string, readonly string[]>
): void {
  if (!packed) return;
  const entries = packed.split('|');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const colonIdx = entry.indexOf(':');
    const phrase = colonIdx > 0 ? entry.slice(0, colonIdx) : entry;
    const rawParts = colonIdx > 0 ? entry.slice(colonIdx + 1).split(' ') : [];
    const chars = Array.from(phrase);
    const resolved = new Array<string>(chars.length);
    for (let k = 0; k < chars.length; k++) {
      const tok = rawParts[k] ?? '.';
      resolved[k] = tok === '.' ? (baseCharMap[chars[k]!] ?? 'a1') : tok;
    }
    target[phrase] = Object.freeze(resolved);
  }
}

export function getBuiltinSingingPolyphonePhrases(): Readonly<Record<string, readonly string[]>> {
  if (!cachedSingingPhrases) {
    const baseChars = getBuiltinHanziMap(true);
    const dict = Object.create(null) as Record<string, readonly string[]>;
    unpackPhraseStringInto(PACKED_SINGING_POLYPHONE_PHRASES, baseChars, dict);
    cachedSingingPhrases = Object.freeze(dict);
  }
  return cachedSingingPhrases;
}

export function getBuiltinSingingPhraseBuckets(): ReadonlyArray<readonly string[]> {
  if (!cachedSingingBuckets) {
    const keys = Object.keys(getBuiltinSingingPolyphonePhrases());
    cachedSingingBuckets = Object.freeze([
      Object.freeze(keys.filter((k) => Array.from(k).length === 4)),
      Object.freeze(keys.filter((k) => Array.from(k).length === 3)),
      Object.freeze(keys.filter((k) => Array.from(k).length === 2)),
    ]);
  }
  return cachedSingingBuckets;
}

export function getBuiltinSpeechPhrases(
  lexicalNeutralTone = true
): Readonly<Record<string, readonly string[]>> {
  if (lexicalNeutralTone) {
    if (!cachedSpeechNeutralPhrases) {
      const baseChars = getBuiltinHanziMap(true);
      const dict = Object.assign(
        Object.create(null) as Record<string, readonly string[]>,
        getBuiltinSingingPolyphonePhrases()
      );
      unpackPhraseStringInto(PACKED_SPEECH_NEUTRAL_PHRASE_OVERRIDES, baseChars, dict);
      cachedSpeechNeutralPhrases = Object.freeze(dict);
    }
    return cachedSpeechNeutralPhrases;
  }
  if (!cachedCitationPhrases) {
    const baseChars = getBuiltinHanziMap(true);
    const dict = Object.assign(
      Object.create(null) as Record<string, readonly string[]>,
      getBuiltinSingingPolyphonePhrases()
    );
    unpackPhraseStringInto(PACKED_CITATION_PHRASE_OVERRIDES, baseChars, dict);
    cachedCitationPhrases = Object.freeze(dict);
  }
  return cachedCitationPhrases;
}

export function getBuiltinSpeechPhraseKeys(lexicalNeutralTone = true): readonly string[] {
  if (lexicalNeutralTone) {
    if (!cachedSpeechNeutralPhraseKeys) {
      cachedSpeechNeutralPhraseKeys = Object.freeze(
        Object.keys(getBuiltinSpeechPhrases(true)).sort((a, b) => b.length - a.length)
      );
    }
    return cachedSpeechNeutralPhraseKeys;
  }
  if (!cachedCitationPhraseKeys) {
    cachedCitationPhraseKeys = Object.freeze(
      Object.keys(getBuiltinSpeechPhrases(false)).sort((a, b) => b.length - a.length)
    );
  }
  return cachedCitationPhraseKeys;
}

function createLazyFrozenDictProxy<T>(
  getter: () => Readonly<Record<string, T>>
): Readonly<Record<string, T>> {
  const dummy = Object.create(null) as Record<string, T>;
  return new Proxy(dummy, {
    get(_target, prop) {
      if (typeof prop !== 'string') return undefined;
      const map = getter();
      return Object.hasOwn(map, prop) ? map[prop] : undefined;
    },
    has(_target, prop) {
      if (typeof prop !== 'string') return false;
      return Object.hasOwn(getter(), prop);
    },
    ownKeys() {
      return Reflect.ownKeys(getter());
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop !== 'string') return undefined;
      const map = getter();
      if (!Object.hasOwn(map, prop)) return undefined;
      return {
        value: map[prop],
        writable: false,
        enumerable: true,
        configurable: true,
      };
    },
    getPrototypeOf() {
      return null;
    },
  });
}

export const SINGING_HANZI_PINYIN: Readonly<Record<string, string>> =
  createLazyFrozenDictProxy(getBuiltinSingingHanziMap);

export const SINGING_POLYPHONE_PHRASES: Readonly<Record<string, readonly string[]>> =
  createLazyFrozenDictProxy(getBuiltinSingingPolyphonePhrases);

const NUMERAL_CHARS = new Set([
  '一', '二', '两', '三', '四', '五', '六', '七', '八', '九', '十', '百', '千', '万', '几', '多', '数',
]);

export function applyContextualPolyphoneRules(
  chars: readonly string[],
  pinyins: string[],
  locked: readonly boolean[]
): void {
  const n = chars.length;
  for (let i = 0; i < n; i++) {
    if (locked[i]) continue;
    const ch = chars[i]!;
    const prev = i > 0 ? chars[i - 1]! : '';
    const next = i + 1 < n ? chars[i + 1]! : '';

    if (ch === '数') {
      if (
        next &&
        '星花月羊人鸟船帆雁云山树叶滴声步点钱着一清尽'.includes(next)
      ) {
        pinyins[i] = 'shu3';
      } else if (prev && '无多少定命劫次礼'.includes(prev)) {
        pinyins[i] = 'shu4';
      }
    } else if (ch === '长') {
      if (
        (next && '大辈子女幼官老'.includes(next)) ||
        (prev && '成生年船行家校村院师兄首消助'.includes(prev))
      ) {
        pinyins[i] = 'zhang3';
      } else {
        pinyins[i] = 'chang2';
      }
    } else if (ch === '朝') {
      if (
        (next && '着向拜圣廷代野'.includes(next)) ||
        (prev && '唐汉宋元清皇王面北南东'.includes(prev))
      ) {
        pinyins[i] = 'chao2';
      } else if (
        (next && '霞阳露气夕暮晖日云雪辞'.includes(next)) ||
        (prev && '今明一花历连'.includes(prev))
      ) {
        pinyins[i] = 'zhao1';
      }
    } else if (ch === '重') {
      if (
        (prev && NUMERAL_CHARS.has(prev)) ||
        (next && '逢来温现启演唱奏阳霄回返聚生新复山浪云叠'.includes(next))
      ) {
        pinyins[i] = 'chong2';
      } else {
        pinyins[i] = 'zhong4';
      }
    } else if (ch === '行') {
      if (
        (prev && NUMERAL_CHARS.has(prev) && (!next || '泪雁鹭树字诗柳'.includes(next))) ||
        (prev && '银同内外排各'.includes(prev)) ||
        (next && '业列家'.includes(next))
      ) {
        pinyins[i] = 'hang2';
      } else {
        pinyins[i] = 'xing2';
      }
    } else if (ch === '还') {
      if (
        (next && '乡家俗魂愿债原'.includes(next)) ||
        (!next && prev && '日我不未归生奉退返'.includes(prev))
      ) {
        pinyins[i] = 'huan2';
      } else {
        pinyins[i] = 'hai2';
      }
    } else if (ch === '少') {
      if (
        (next && '年女壮侠爷妇林儿'.includes(next)) ||
        (prev && '年老'.includes(prev))
      ) {
        pinyins[i] = 'shao4';
      } else {
        pinyins[i] = 'shao3';
      }
    } else if (ch === '乐') {
      if (
        (prev && '音民古仙奏配声弦国礼器'.includes(prev)) ||
        (next && '曲章器队声坛音'.includes(next))
      ) {
        pinyins[i] = 'yue4';
      } else {
        pinyins[i] = 'le4';
      }
    } else if (ch === '白') {
      pinyins[i] = 'bai2';
    }
  }
}
