/**
 * klatt-lf-synth — Universal Tonal IPA Acoustic Contrast Examples (`klatt-lf-synth/presets/ipa`)
 *
 * Pure frozen constant metadata with zero runtime imports so consumers of
 * `klatt-lf-synth/frontends/ipa` and `klatt-lf-synth/ipa` stay completely free
 * of pedagogical preset copy unless explicitly importing `/presets/ipa` or `/presets`.
 */
export const IPA_PRESETS = Object.freeze([
    Object.freeze({
        group: '普通话与声调实验',
        description: '基于 Chao 五度标调字母（˥˦˧˨˩）观察普通话自然短句基频轨迹、四声最小对立与舌尖元音共振峰格局',
        items: Object.freeze([
            Object.freeze({
                id: 'ipa-cmn-jintian',
                title: '今天天气（Chao 五度字母自然短句）',
                text: '今天天气',
                ipa: '/tɕin˥ tʰjɛn˥ tʰjɛn˥ tɕʰi˥˩/',
            }),
            Object.freeze({
                id: 'ipa-cmn-ma-4tones',
                title: 'mā / má / mǎ / mà（四声最小对立 55 · 35 · 214 · 51）',
                text: '妈 麻 马 骂',
                ipa: '/ma˥˥ ma˧˥ ma˨˩˦ ma˥˩/',
            }),
            Object.freeze({
                id: 'ipa-cmn-apical-vowels',
                title: '资 / 知 / 鸡（舌尖前 [ɿ] · 舌尖后 [ʅ] · 舌面 [i] 三向对立）',
                text: '资 知 鸡',
                ipa: '/tsɿ˥˥ | ʈʂʅ˥˥ | tɕi˥˥/',
            }),
        ]),
    }),
    Object.freeze({
        group: '粤语九声六调与三入声',
        description: '展示广州粤语六种舒声调值与 [-p̚, -t̚, -k̚] 三套唯闭塞音促声入声调及圆唇软腭声母 [kʷ]',
        items: Object.freeze([
            Object.freeze({
                id: 'ipa-yue-9tones',
                title: '诗史试时市事色锡食（粤语九声六调与三入声全表）',
                text: '诗 史 试 时 市 事 色 锡 食',
                ipa: '/si˥˥ si˧˥ si˧˧ si˨˩ si˩˧ si˨˨ sɪk˥ sɛk˧ sɪk˨/',
            }),
            Object.freeze({
                id: 'ipa-yue-kwongtung',
                title: '广东 · 广州（圆唇软腭声母 [kʷ] 与长短元音对比）',
                text: '广东 广州',
                ipa: '/kʷɔːŋ˧˥ tʊŋ˥˥ | kʷɔːŋ˧˥ t͡sɐu˥˥/',
            }),
            Object.freeze({
                id: 'ipa-yue-checked-codas',
                title: '十 / 八 / 六（粤语 [-p̚, -t̚, -k̚] 三部位唯闭入声韵尾）',
                text: '十 八 六',
                ipa: '/sɐp˨ | paːt˧ | lʊk˨/',
            }),
        ]),
    }),
    Object.freeze({
        group: '上海吴语弛声与喉塞入声',
        description: '对比标准沪语窄式连读变调、标志性清音浊流（弛声 [bʱ, dʑʱ, ɦ] 低频气声调制）与短促喉塞入声韵尾 [-ʔ]',
        items: Object.freeze([
            Object.freeze({
                id: 'ipa-wuu-shanghai',
                title: '上海话 · 侬好（标准沪语窄式连读变调与浊擦弛声 [z, ɦ]）',
                text: '上海话 侬好',
                ipa: '/zɑ̃˨˨ hɛ˥˥ ɦo˨˩ | nʊŋ˨˨ hɔ˧˦/',
            }),
            Object.freeze({
                id: 'ipa-wuu-slack-glottal-paused',
                title: '爸 / 爬 / 七 / 极（清浊弛声与促声喉塞入声分立最小对立）',
                text: '爸 · 爬 · 七 · 极',
                ipa: '/pɑ˥˧ | bʱɑ˩˧ | tɕʰiʔ˥˥ | dʑʱiʔ˩˨/',
            }),
            Object.freeze({
                id: 'ipa-wuu-checked-pair',
                title: '八 白 · 铁 叠（清入高促 [˥˥] vs 浊入低升 [˩˨] 对立）',
                text: '八 白 铁 叠',
                ipa: '/pɐʔ˥˥ bʱɐʔ˩˨ | tʰiʔ˥˥ dʱiʔ˩˨/',
            }),
            Object.freeze({
                id: 'ipa-wuu-slack-glottal',
                title: '爸 爬 七 极（清浊弛声与促声连续读法对照）',
                text: '爸 爬 七 极',
                ipa: '/pɑ˥˧ bʱɑ˩˧ tɕʰiʔ˥˥ dʑʱiʔ˩˨/',
            }),
        ]),
    }),
    Object.freeze({
        group: '东亚与欧洲特征元辅音',
        description: '涵盖日语高低音调核下倾（ꜜ）、法语前圆唇滑音与节奏组词末韵律拱形、西班牙语词重音 H* 峰及闪颤音对立',
        items: Object.freeze([
            Object.freeze({
                id: 'ipa-ja-pitch-accent',
                title: '箸 / 橋 / 桜（日语高低音调核 ꜜ 与不圆唇 [ɯ] · 闪音 [ɾ]）',
                text: '箸 · 橋 · 桜',
                ipa: '/haꜜɕi | haɕiꜜ | sakɯɾa/',
            }),
            Object.freeze({
                id: 'ipa-fr-oxytonic-phrase',
                title: 'lui / bonjour / merci（法语滑音 [ɥ]、鼻化元音 [ɔ̃] 与词末韵律拱形）',
                text: 'lui · bonjour · merci',
                ipa: '/lɥi | bɔ̃.ʒuʁ | mɛʁ.si/',
            }),
            Object.freeze({
                id: 'ipa-es-stressed-tap-trill',
                title: 'pero / perro（西语主重音 H* 峰与单击闪音 [ɾ] vs 多击颤音 [r] 对立）',
                text: 'pero · perro',
                ipa: '/ˈpe.ɾo | ˈpe.ro/',
            }),
            Object.freeze({
                id: 'ipa-fr-rounded-nasal',
                title: 'lui / bonjour（法语无点号自动音节切分与延续升调示范）',
                text: 'lui · bonjour',
                ipa: '/lɥi | bɔ̃ʒuʁ/',
            }),
            Object.freeze({
                id: 'ipa-es-trill-tap',
                title: 'perro / pero（齿龈颤音 [r] vs 单击闪音 [ɾ] 无标重音对照）',
                text: 'perro · pero',
                ipa: '/pero | peɾo/',
            }),
            Object.freeze({
                id: 'ipa-eu-front-rounded',
                title: 'i / y · e / ø · ɛ / œ（前展唇与前圆唇元音F2/F3对立）',
                text: 'i y e ø ɛ œ',
                ipa: '/i y | e ø | ɛ œ/',
            }),
        ]),
    }),
    Object.freeze({
        group: '四路 VOT 语音学教学对立',
        description: '实验语音学经典四向嗓音起始时间（VOT）与发声态对立：不送气清音、送气清音、常态浊音与气声浊音',
        items: Object.freeze([
            Object.freeze({
                id: 'ipa-vot-bilabial-4way',
                title: 'pa / pʰa / ba / bʱa（双唇塞音四路 VOT 与弛声教学对立）',
                text: 'pa · pʰa · ba · bʱa',
                ipa: '/pa˥ pʰa˥ ba˥ bʱa˧˥/',
            }),
            Object.freeze({
                id: 'ipa-vot-coronal-4way',
                title: 'ta / tʰa / da / dʱa（齿龈塞音四路 VOT 对立）',
                text: 'ta · tʰa · da · dʱa',
                ipa: '/ta˥ tʰa˥ da˥ dʱa˧˥/',
            }),
            Object.freeze({
                id: 'ipa-vot-velar-4way',
                title: 'ka / kʰa / ɡa / ɡʱa（软腭塞音四路 VOT 对立）',
                text: 'ka · kʰa · ɡa · ɡʱa',
                ipa: '/ka˥ kʰa˥ ɡa˥ ɡʱa˧˥/',
            }),
        ]),
    }),
]);
export const PRESETS = IPA_PRESETS;
