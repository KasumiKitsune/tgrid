import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIpaOptionsFromConfig,
  convertMandarinText,
  formatPinyinSyllable,
  getPresetIpaGranular,
  parseCustomDictWithDiagnostics,
  parsePinyinSyllable,
  pinyinSyllableToIpa
} from 'mandarin-ipa';
import {
  DEFAULT_MANDARIN_CONFIG,
  createDefaultMandarinConfig
} from '../src/plugins/builtin/mandarin-pinyin-ipa/types.ts';
import {
  applyMandarinConversionPlan,
  buildMandarinConversionPlan,
  deduplicateTierName,
  mergeSpansIntoExistingTier,
  normalizeContiguousIntervals,
  validateContiguousTiling
} from '../src/plugins/builtin/mandarin-pinyin-ipa/tierBuilder.ts';
import {
  commitToTimeline,
  createHistoryTimeline,
  getCurrentSnapshot,
  produceTgMutation,
  setTimelineCursor
} from '../src/store/historyModel.ts';

// ---------------------------------------------------------------------------
// 1. Polyphone Disambiguation, Custom Dict & Per-Occurrence Overrides
// ---------------------------------------------------------------------------

test('Word-level polyphone disambiguation resolves 银行/行走, 音乐/快乐, 重要/重复', async () => {
  const cfg = createDefaultMandarinConfig();

  const r1 = await convertMandarinText('银行', cfg);
  assert.equal(r1.pinyinText, 'yín háng');
  assert.ok(r1.polyphones.some((p) => p.char === '行' && p.selectedPinyin === 'háng' && p.candidates.includes('xíng')));

  const r2 = await convertMandarinText('行走', cfg);
  assert.equal(r2.pinyinText, 'xíng zǒu');
  assert.ok(r2.polyphones.some((p) => p.char === '行' && p.selectedPinyin === 'xíng'));

  const r3 = await convertMandarinText('音乐', cfg);
  assert.equal(r3.pinyinText, 'yīn yuè');
  assert.ok(r3.polyphones.some((p) => p.char === '乐' && p.selectedPinyin === 'yuè' && p.candidates.includes('lè')));

  const r4 = await convertMandarinText('快乐', cfg);
  assert.equal(r4.pinyinText, 'kuài lè');

  const r5 = await convertMandarinText('重要', cfg);
  assert.equal(r5.pinyinText, 'zhòng yào');
  assert.ok(r5.polyphones.some((p) => p.char === '重' && p.selectedPinyin === 'zhòng' && p.candidates.includes('chóng')));

  const r6 = await convertMandarinText('重复', cfg);
  assert.equal(r6.pinyinText, 'chóng fù');

  // Non-polyphonic characters (like 银) should NOT appear as false-positive polyphones
  assert.equal(r1.polyphones.some((p) => p.char === '银'), false);
});

test('Per-occurrence polyphoneOverrides and customDict take priority cleanly', async () => {
  const cfg = createDefaultMandarinConfig({
    customDict: { 重庆: 'chong2 qing4', 单于: 'chan2 yu2' }
  });

  const customRes = await convertMandarinText('重庆单于', cfg);
  assert.equal(customRes.pinyinText, 'chóng qìng chán yú');

  // Per-occurrence override keyed by intervalIndex:charIndex
  const overrides = new Map([['2:1', 'xíng']]);
  const overridden = await convertMandarinText('银行', cfg, {
    intervalIndex: 2,
    polyphoneOverrides: overrides
  });
  assert.equal(overridden.pinyinText, 'yín xíng');
  const hangPoly = overridden.polyphones.find((p) => p.char === '行');
  assert.ok(hangPoly);
  assert.equal(hangPoly.intervalIndex, 2);
  assert.equal(hangPoly.charIndex, 1);
  assert.equal(hangPoly.selectedPinyin, 'xíng');
});

// ---------------------------------------------------------------------------
// 2. Tone Sandhi (T3, 3+ T3 Grouping, Half-T3, 一, 不, Neutral Particles)
// ---------------------------------------------------------------------------

test('Third-tone sandhi handles 2-char, 3-char (2+1 vs 1+2), and 4-char sequences', async () => {
  const cfg = createDefaultMandarinConfig();

  // T3 + T3 -> T2 + T3
  const nihao = await convertMandarinText('你好', cfg);
  assert.equal(nihao.pinyinText, 'ní hǎo');
  assert.equal(nihao.ipaText, 'ni˧˥ xau˨˩˦');

  // 2+1 grouping: [展览]+馆 -> T2 T2 T3
  const zlg = await convertMandarinText('展览馆', cfg);
  assert.equal(zlg.pinyinText, 'zhán lán guǎn');

  // 1+2 grouping: 纸+[老虎] -> T3 T2 T3
  const zlh = await convertMandarinText('纸老虎', cfg);
  assert.equal(zlh.pinyinText, 'zhǐ láo hǔ');

  // 1+2 grouping: 我+[很好] -> T3 T2 T3
  const whh = await convertMandarinText('我很好', cfg);
  assert.equal(whh.pinyinText, 'wǒ hén hǎo');

  // Disabling thirdTone sandhi keeps citation T3
  const noSandhi = await convertMandarinText(
    '你好',
    createDefaultMandarinConfig({ sandhi: { thirdTone: false, halfThirdTone: false, yiSandhi: true, buSandhi: true } })
  );
  assert.equal(noSandhi.pinyinText, 'nǐ hǎo');
});

test('Half-third tone option outputs ˨˩ before non-T3/non-final syllables', async () => {
  const fullCfg = createDefaultMandarinConfig({
    sandhi: { thirdTone: true, halfThirdTone: false, yiSandhi: true, buSandhi: true }
  });
  const halfCfg = createDefaultMandarinConfig({
    sandhi: { thirdTone: true, halfThirdTone: true, yiSandhi: true, buSandhi: true }
  });

  const fullRes = await convertMandarinText('我说', fullCfg);
  assert.equal(fullRes.ipaText, 'wo˨˩˦ ʂuo˥˥');

  const halfRes = await convertMandarinText('我说', halfCfg);
  assert.equal(halfRes.ipaText, 'wo˨˩ ʂuo˥˥');

  // Utterance-final T3 remains full ˨˩˦ even when halfThirdTone is enabled
  const finalT3 = await convertMandarinText('你好', halfCfg);
  assert.equal(finalT3.ipaText, 'ni˧˥ xau˨˩˦');
});

test('一 and 不 sandhi cover T2, T4, citation ordinal, and V一V / V不V / V不C neutral tone', async () => {
  const cfg = createDefaultMandarinConfig();

  assert.equal((await convertMandarinText('一个', cfg)).pinyinText, 'yí gè');
  assert.equal((await convertMandarinText('一天', cfg)).pinyinText, 'yì tiān');
  assert.equal((await convertMandarinText('一年', cfg)).pinyinText, 'yì nián');
  assert.equal((await convertMandarinText('一起', cfg)).pinyinText, 'yì qǐ');
  assert.equal((await convertMandarinText('第一', cfg)).pinyinText, 'dì yī');
  assert.equal((await convertMandarinText('看一看', cfg)).pinyinText, 'kàn yi kàn');

  assert.equal((await convertMandarinText('不是', cfg)).pinyinText, 'bú shì');
  assert.equal((await convertMandarinText('不好', cfg)).pinyinText, 'bù hǎo');
  assert.equal((await convertMandarinText('好不好', cfg)).pinyinText, 'hǎo bu hǎo');
  assert.equal((await convertMandarinText('看不见', cfg)).pinyinText, 'kàn bu jiàn');

  // Toggling yiSandhi / buSandhi off restores citation tones
  const offCfg = createDefaultMandarinConfig({
    sandhi: { thirdTone: false, halfThirdTone: false, yiSandhi: false, buSandhi: false }
  });
  assert.equal((await convertMandarinText('一个', offCfg)).pinyinText, 'yī gè');
  assert.equal((await convertMandarinText('不是', offCfg)).pinyinText, 'bù shì');
});

test('Particle neutral tone works on 的/了/着/过/吗/们/子/头', async () => {
  const cfg = createDefaultMandarinConfig();
  assert.equal((await convertMandarinText('我的', cfg)).pinyinText, 'wǒ de');
  assert.equal((await convertMandarinText('走了', cfg)).pinyinText, 'zǒu le');
  assert.equal((await convertMandarinText('好吗', cfg)).pinyinText, 'hǎo ma');
  assert.equal((await convertMandarinText('我们', cfg)).pinyinText, 'wǒ men');
  assert.equal((await convertMandarinText('桌子', cfg)).pinyinText, 'zhuō zi');
  assert.equal((await convertMandarinText('石头', cfg)).pinyinText, 'shí tou');
  assert.equal((await convertMandarinText('去过', cfg)).pinyinText, 'qù guo');
});

// ---------------------------------------------------------------------------
// 3. Erhuayin (Word-Aware Auto vs Off & Beijing Rhotacization Phonology)
// ---------------------------------------------------------------------------

test('Erhuayin merges 花儿/玩儿/字儿/一点儿 while preserving 儿童/儿子/而且/女儿/婴儿', async () => {
  const autoCfg = createDefaultMandarinConfig({ erhua: 'auto' });

  const huaer = await convertMandarinText('花儿', autoCfg);
  assert.equal(huaer.pinyinText, 'huār');
  assert.equal(huaer.ipaText, 'xua˞˥˥');
  assert.equal(huaer.syllables.length, 1);

  const waner = await convertMandarinText('玩儿', autoCfg);
  assert.equal(waner.pinyinText, 'wánr');
  assert.equal(waner.ipaText, 'wa˞˧˥');

  const zier = await convertMandarinText('字儿', autoCfg);
  assert.equal(zier.pinyinText, 'zìr');
  assert.equal(zier.ipaText, 'tsə˞˥˩');

  const yidianr = await convertMandarinText('一点儿', autoCfg);
  assert.equal(yidianr.pinyinText, 'yì diǎnr');
  assert.equal(yidianr.ipaText, 'i˥˩ tia˞˨˩˦');

  // Nasalized rhotic (-ŋ + r) and high front vowel (i/y + r)
  const sinOpts = buildIpaOptionsFromConfig(autoCfg);
  assert.equal(pinyinSyllableToIpa('fang2r', sinOpts), 'fa\u0303˞˧˥');
  assert.equal(pinyinSyllableToIpa('ji1r', sinOpts), 'tɕiə˞˥˥');
  assert.equal(pinyinSyllableToIpa('yu2r', sinOpts), 'yə˞˧˥');

  // Non-erhua words MUST keep 儿 as independent syllable
  const ertong = await convertMandarinText('儿童', autoCfg);
  assert.equal(ertong.pinyinText, 'ér tóng');
  assert.equal(ertong.syllables.length, 2);

  const erzi = await convertMandarinText('儿子', autoCfg);
  assert.equal(erzi.pinyinText, 'ér zi');
  assert.equal(erzi.syllables.length, 2);

  const erqie = await convertMandarinText('而且', autoCfg);
  assert.equal(erqie.pinyinText, 'ér qiě');

  const nver = await convertMandarinText('女儿', autoCfg);
  assert.equal(nver.pinyinText, 'nǚ ér');
  assert.equal(nver.syllables.length, 2);

  const yinger = await convertMandarinText('婴儿', autoCfg);
  assert.equal(yinger.pinyinText, 'yīng ér');
  assert.equal(yinger.syllables.length, 2);

  // erhua: 'off' keeps 花儿 as two syllables
  const offCfg = createDefaultMandarinConfig({ erhua: 'off' });
  const huaerOff = await convertMandarinText('花儿', offCfg);
  assert.equal(huaerOff.pinyinText, 'huā ér');
  assert.equal(huaerOff.ipaText, 'xua˥˥ ɚ˧˥');
});

// ---------------------------------------------------------------------------
// 4. All 3 IPA Presets, Granular Overrides, Tone Notations & Pinyin Formats
// ---------------------------------------------------------------------------

test('Sinological preset matches TGrid 04_fieldwork_carrier_ipa.TextGrid ground truth', async () => {
  const cfg = createDefaultMandarinConfig({ ipaPreset: 'sinological' });
  const res = await convertMandarinText('我说妈这个词。', cfg);

  assert.equal(res.pinyinText, 'wǒ shuō mā zhè ge cí');
  assert.equal(res.ipaText, 'wo˨˩˦ ʂuo˥˥ ma˥˥ ʈʂɤ˥˩ kə tsʰɿ˧˥');

  // Individual carrier words from 04_fieldwork_carrier_ipa.TextGrid
  const opts = buildIpaOptionsFromConfig(cfg);
  assert.equal(pinyinSyllableToIpa('ci2', opts), 'tsʰɿ˧˥');
  assert.equal(pinyinSyllableToIpa('zhe4', opts), 'ʈʂɤ˥˩');
  assert.equal(pinyinSyllableToIpa('shuo1', opts), 'ʂuo˥˥');
  assert.equal(pinyinSyllableToIpa('ge0', opts), 'kə');
  assert.equal(pinyinSyllableToIpa('pa4', opts), 'pʰa˥˩');
  assert.equal(pinyinSyllableToIpa('ca1', opts), 'tsʰa˥˥');
});

test('Broad and Strict IPA presets + granular overrides + zero-initial + tone notations', () => {
  // Broad preset
  const broadCfg = createDefaultMandarinConfig({ ipaPreset: 'broad' });
  const broadOpts = buildIpaOptionsFromConfig(broadCfg);
  assert.equal(pinyinSyllableToIpa('ci2', broadOpts), 'tsʰɹ\u0329˧˥');
  assert.equal(pinyinSyllableToIpa('zhi1', broadOpts), 'tʂɻ\u0329˥˥');
  assert.equal(pinyinSyllableToIpa('ri4', broadOpts), 'ɻ\u0329˥˩');
  assert.equal(pinyinSyllableToIpa('bo1', broadOpts), 'po˥˥');
  assert.equal(pinyinSyllableToIpa('tian1', broadOpts), 'tʰian˥˥');

  // Strict preset (tie-bars, strict fricative apical, narrow vowels, tone-conditioned -iu/-ui/-un)
  const strictCfg = createDefaultMandarinConfig({ ipaPreset: 'strict' });
  const strictOpts = buildIpaOptionsFromConfig(strictCfg);
  assert.equal(pinyinSyllableToIpa('ci2', strictOpts), 't\u0361sʰz\u0329˧˥');
  assert.equal(pinyinSyllableToIpa('zhi1', strictOpts), 'ʈ\u0361ʂʐ\u0329˥˥');
  assert.equal(pinyinSyllableToIpa('tang2', strictOpts), 'tʰɑŋ˧˥');
  assert.equal(pinyinSyllableToIpa('dong1', strictOpts), 'tʊŋ˥˥');
  assert.equal(pinyinSyllableToIpa('bo1', strictOpts), 'puɔ˥˥');
  // Tone-conditioned reduction in strict narrow vowels: T1/T2 vs T3/T4
  assert.equal(pinyinSyllableToIpa('jiu1', strictOpts), 't\u0361ɕiu˥˥');
  assert.equal(pinyinSyllableToIpa('jiu3', strictOpts), 't\u0361ɕioʊ˨˩˦');
  assert.equal(pinyinSyllableToIpa('shui2', strictOpts), 'ʂui˧˥');
  assert.equal(pinyinSyllableToIpa('shui3', strictOpts), 'ʂueɪ˨˩˦');
  assert.equal(pinyinSyllableToIpa('chun1', strictOpts), 'ʈ\u0361ʂʰun˥˥');
  assert.equal(pinyinSyllableToIpa('chun3', strictOpts), 'ʈ\u0361ʂʰuən˨˩˦');

  // Tone notations: chao-single, superscript, digits, none
  const baseSin = getPresetIpaGranular('sinological');
  assert.equal(
    pinyinSyllableToIpa('ma1', {
      preset: 'sinological',
      toneStyle: 'chao-single',
      neutralTone: { mark: 'none', reduceVowel: true },
      zeroInitial: 'bare',
      granular: baseSin
    }),
    'ma˥'
  );
  assert.equal(
    pinyinSyllableToIpa('ma3', {
      preset: 'sinological',
      toneStyle: 'superscript',
      neutralTone: { mark: 'none', reduceVowel: true },
      zeroInitial: 'bare',
      granular: baseSin
    }),
    'ma²¹⁴'
  );
  assert.equal(
    pinyinSyllableToIpa('ma4', {
      preset: 'sinological',
      toneStyle: 'digits',
      neutralTone: { mark: 'none', reduceVowel: true },
      zeroInitial: 'bare',
      granular: baseSin
    }),
    'ma51'
  );
  assert.equal(
    pinyinSyllableToIpa('ma1', {
      preset: 'sinological',
      toneStyle: 'none',
      neutralTone: { mark: 'none', reduceVowel: true },
      zeroInitial: 'bare',
      granular: baseSin
    }),
    'ma'
  );

  // Neutral tone dot & vowel reduction off
  assert.equal(
    pinyinSyllableToIpa('ge0', {
      preset: 'sinological',
      toneStyle: 'chao-contour',
      neutralTone: { mark: 'dot', reduceVowel: true },
      zeroInitial: 'bare',
      granular: baseSin,
      prevTone: 4
    }),
    'kə꜌'
  );
  assert.equal(
    pinyinSyllableToIpa('ge0', {
      preset: 'sinological',
      toneStyle: 'chao-contour',
      neutralTone: { mark: 'zero', reduceVowel: false },
      zeroInitial: 'bare',
      granular: baseSin
    }),
    'kɤ0'
  );

  // Zero-initial glottal stop before a/o/e
  assert.equal(
    pinyinSyllableToIpa('an1', {
      preset: 'sinological',
      toneStyle: 'chao-contour',
      neutralTone: { mark: 'none', reduceVowel: true },
      zeroInitial: 'glottal',
      granular: baseSin
    }),
    'ʔan˥˥'
  );

  // Pinyin formats (ü vs v for MFA, tone-marks, toneless)
  const lv = parsePinyinSyllable('lü4');
  assert.equal(formatPinyinSyllable(lv, 'tone-marks'), 'lǜ');
  assert.equal(formatPinyinSyllable(lv, 'tone-numbers'), 'lü4');
  assert.equal(formatPinyinSyllable(lv, 'tone-numbers-v'), 'lv4');
  assert.equal(formatPinyinSyllable(lv, 'toneless'), 'lü');
});

test('Complete ~415 standard Mandarin Pinyin syllable inventory parses and converts cleanly', () => {
  const fullInventory = [
    'a', 'o', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'er',
    'yi', 'ya', 'ye', 'yao', 'you', 'yan', 'yin', 'yang', 'ying', 'yong',
    'wu', 'wa', 'wo', 'wai', 'wei', 'wan', 'wen', 'wang', 'weng',
    'yu', 'yue', 'yuan', 'yun', 'yo', 'lo', 'hm', 'hng', 'ng', 'm', 'n', 'ê',
    'ba', 'bo', 'bai', 'bei', 'bao', 'ban', 'ben', 'bang', 'beng', 'bi', 'bie', 'biao', 'bian', 'bin', 'bing', 'bu',
    'pa', 'po', 'pai', 'pei', 'pao', 'pou', 'pan', 'pen', 'pang', 'peng', 'pi', 'pie', 'piao', 'pian', 'pin', 'ping', 'pu',
    'ma', 'mo', 'me', 'mai', 'mei', 'mao', 'mou', 'man', 'men', 'mang', 'meng', 'mi', 'mie', 'miao', 'miu', 'mian', 'min', 'ming', 'mu',
    'fa', 'fo', 'fei', 'fou', 'fan', 'fen', 'fang', 'feng', 'fu', 'fiao',
    'da', 'de', 'dai', 'dei', 'dao', 'dou', 'dan', 'den', 'dang', 'deng', 'dong', 'di', 'dia', 'die', 'diao', 'diu', 'dian', 'ding', 'du', 'duo', 'dui', 'duan', 'dun',
    'ta', 'te', 'tai', 'tei', 'tao', 'tou', 'tan', 'tang', 'teng', 'tong', 'ti', 'tie', 'tiao', 'tian', 'ting', 'tu', 'tuo', 'tui', 'tuan', 'tun',
    'na', 'ne', 'nai', 'nei', 'nao', 'nou', 'nan', 'nen', 'nang', 'neng', 'nong', 'ni', 'nie', 'niao', 'niu', 'nian', 'nin', 'niang', 'ning', 'nu', 'nuo', 'nuan', 'nun', 'nv', 'nve',
    'la', 'le', 'lai', 'lei', 'lao', 'lou', 'lan', 'lang', 'leng', 'long', 'li', 'lia', 'lie', 'liao', 'liu', 'lian', 'lin', 'liang', 'ling', 'lu', 'luo', 'luan', 'lun', 'lv', 'lve',
    'ga', 'ge', 'gai', 'gei', 'gao', 'gou', 'gan', 'gen', 'gang', 'geng', 'gong', 'gu', 'gua', 'guo', 'guai', 'gui', 'guan', 'gun', 'guang',
    'ka', 'ke', 'kai', 'kei', 'kao', 'kou', 'kan', 'ken', 'kang', 'keng', 'kong', 'ku', 'kua', 'kuo', 'kuai', 'kui', 'kuan', 'kun', 'kuang',
    'ha', 'he', 'hai', 'hei', 'hao', 'hou', 'han', 'hen', 'hang', 'heng', 'hong', 'hu', 'hua', 'huo', 'huai', 'hui', 'huan', 'hun', 'huang',
    'ji', 'jia', 'jie', 'jiao', 'jiu', 'jian', 'jin', 'jiang', 'jing', 'jiong', 'ju', 'jue', 'juan', 'jun',
    'qi', 'qia', 'qie', 'qiao', 'qiu', 'qian', 'qin', 'qiang', 'qing', 'qiong', 'qu', 'que', 'quan', 'qun',
    'xi', 'xia', 'xie', 'xiao', 'xiu', 'xian', 'xin', 'xiang', 'xing', 'xiong', 'xu', 'xue', 'xuan', 'xun',
    'zha', 'zhe', 'zhi', 'zhai', 'zhei', 'zhao', 'zhou', 'zhan', 'zhen', 'zhang', 'zheng', 'zhong', 'zhu', 'zhua', 'zhuo', 'zhuai', 'zhui', 'zhuan', 'zhun', 'zhuang',
    'cha', 'che', 'chi', 'chai', 'chao', 'chou', 'chan', 'chen', 'chang', 'cheng', 'chong', 'chu', 'chua', 'chuo', 'chuai', 'chui', 'chuan', 'chun', 'chuang',
    'sha', 'she', 'shi', 'shai', 'shei', 'shao', 'shou', 'shan', 'shen', 'shang', 'sheng', 'shu', 'shua', 'shuo', 'shuai', 'shui', 'shuan', 'shun', 'shuang',
    're', 'ri', 'rao', 'rou', 'ran', 'ren', 'rang', 'reng', 'rong', 'ru', 'rua', 'ruo', 'rui', 'ruan', 'run',
    'za', 'ze', 'zi', 'zai', 'zei', 'zao', 'zou', 'zan', 'zen', 'zang', 'zeng', 'zong', 'zu', 'zuo', 'zui', 'zuan', 'zun',
    'ca', 'ce', 'ci', 'cai', 'cao', 'cou', 'can', 'cen', 'cang', 'ceng', 'cong', 'cu', 'cuo', 'cui', 'cuan', 'cun',
    'sa', 'se', 'si', 'sai', 'sei', 'sao', 'sou', 'san', 'sen', 'sang', 'seng', 'song', 'su', 'suo', 'sui', 'suan', 'sun'
  ];
  assert.ok(fullInventory.length >= 410);
  const presets = ['sinological', 'broad', 'strict'];
  for (const preset of presets) {
    const opts = buildIpaOptionsFromConfig(createDefaultMandarinConfig({ ipaPreset: preset }));
    for (const syl of fullInventory) {
      const parsed = parsePinyinSyllable(`${syl}1`);
      assert.equal(parsed.isValid, true, `Expected valid Mandarin syllable: ${syl}`);
      const ipa = pinyinSyllableToIpa(parsed, opts);
      assert.ok(ipa.length > 0, `Expected non-empty IPA for ${syl} (${preset})`);
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Non-Hanzi Handling (Silence Tags, Digits, Latin, Explicit Tones, Punctuation)
// ---------------------------------------------------------------------------

test('Handles silence tags, digits, explicit tone overrides, Latin, and punctuation modes', async () => {
  const cfg = createDefaultMandarinConfig();

  // Silence tags preserved verbatim
  for (const tag of ['sil', 'sp', '<pau>', '[sigh]']) {
    const res = await convertMandarinText(tag, cfg);
    assert.equal(res.pinyinText, tag);
    assert.equal(res.ipaText, tag);
  }
  const emptyRes = await convertMandarinText('   ', cfg);
  assert.equal(emptyRes.pinyinText, '');
  assert.equal(emptyRes.ipaText, '');

  // Digits verbalized vs kept
  const ordRes = await convertMandarinText('第1声', cfg);
  assert.equal(ordRes.pinyinText, 'dì yī shēng');

  const yearRes = await convertMandarinText('2026年', cfg);
  assert.equal(yearRes.pinyinText, 'èr líng èr liù nián');

  const keepDigitRes = await convertMandarinText(
    '第1声 2026年',
    createDefaultMandarinConfig({ digitMode: 'keep' })
  );
  assert.equal(keepDigitRes.pinyinText, 'dì 1 shēng 2026 nián');

  // Explicit inline tone overrides: Chao tone letters on Hanzi (妈˥˥) & numeric tone on Latin Pinyin (ma35, lv4, ni214)
  const toneOvRes = await convertMandarinText('ma35 妈˥˥ lv4 ni214', cfg);
  assert.equal(toneOvRes.pinyinText, 'má mā lǜ nǐ');
  assert.equal(toneOvRes.ipaText, 'ma˧˥ ma˥˥ ly˥˩ ni˨˩˦');

  // Latin passthrough vs skip in IPA
  const latinKeep = await convertMandarinText('测F0和VOT', cfg);
  assert.equal(latinKeep.pinyinText, 'cè F0 hé VOT');
  assert.equal(latinKeep.ipaText, 'tsʰɤ˥˩ F0 xɤ˧˥ VOT');

  const latinSkip = await convertMandarinText(
    '测F0和VOT',
    createDefaultMandarinConfig({ latinInIpa: 'skip' })
  );
  assert.equal(latinSkip.pinyinText, 'cè F0 hé VOT');
  assert.equal(latinSkip.ipaText, 'tsʰɤ˥˩ xɤ˧˥');

  // Punctuation modes: ignore / attach-prev / keep
  const pIgnore = await convertMandarinText('你好，世界。', createDefaultMandarinConfig({ punctuationMode: 'ignore' }));
  assert.equal(pIgnore.pinyinText, 'ní hǎo shì jiè');

  const pAttach = await convertMandarinText('你好，世界。', createDefaultMandarinConfig({ punctuationMode: 'attach-prev' }));
  assert.equal(pAttach.pinyinText, 'ní hǎo， shì jiè。');

  const pKeep = await convertMandarinText('你好，世界。', createDefaultMandarinConfig({ punctuationMode: 'keep' }));
  assert.equal(pKeep.pinyinText, 'ní hǎo ， shì jiè 。');
});

// ---------------------------------------------------------------------------
// 6. tierBuilder (1:1 Mirror, 1:N Split, Acoustic Cuts, Manual, Write Modes, Undo)
// ---------------------------------------------------------------------------

function makeSampleTg() {
  return {
    name: 'fieldwork.TextGrid',
    xmin: 0,
    xmax: 4.0,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'utterance',
        xmin: 0,
        xmax: 4.0,
        intervals: [
          { xmin: 0, xmax: 0.5, text: '' },
          { xmin: 0.5, xmax: 2.0, text: '我说妈这个词。' },
          { xmin: 2.0, xmax: 2.5, text: 'sil' },
          { xmin: 2.5, xmax: 3.5, text: '你好' },
          { xmin: 3.5, xmax: 4.0, text: '' }
        ],
        points: []
      }
    ]
  };
}

test('tierBuilder 1:1 mirror creates deduplicated Pinyin & IPA tiers without mutating source TG', async () => {
  const tg = makeSampleTg();
  const snapshotBefore = JSON.stringify(tg);
  const cfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    alignMode: 'mirror-1to1',
    writeMode: 'create-new'
  });

  const plan = await buildMandarinConversionPlan(tg, cfg);
  // Pure plan builder MUST NOT mutate tg
  assert.equal(JSON.stringify(tg), snapshotBefore);
  assert.equal(plan.tierActions.length, 2);
  assert.deepEqual(plan.summary.createdTierNames, ['pinyin', 'ipa']);

  const produced = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, plan)
  );
  assert.equal(produced.changed, true);
  assert.equal(produced.nextTg.tiers.length, 3);
  assert.equal(produced.nextTg.tiers[1].name, 'pinyin');
  assert.equal(produced.nextTg.tiers[2].name, 'ipa');

  for (const tier of produced.nextTg.tiers) {
    const v = validateContiguousTiling(tier);
    assert.equal(v.ok, true, v.errors.join('; '));
  }

  assert.deepEqual(
    produced.nextTg.tiers[1].intervals.map((iv) => iv.text),
    ['', 'wǒ shuō mā zhè ge cí', 'sil', 'ní hǎo', '']
  );
  assert.deepEqual(
    produced.nextTg.tiers[2].intervals.map((iv) => iv.text),
    ['', 'wo˨˩˦ ʂuo˥˥ ma˥˥ ʈʂɤ˥˩ kə tsʰɿ˧˥', 'sil', 'ni˧˥ xau˨˩˦', '']
  );

  // Second create-new auto-deduplicates tier names (pinyin_2, ipa_2)
  assert.equal(deduplicateTierName('pinyin', new Set(['utterance', 'pinyin', 'ipa'])), 'pinyin_2');
  const plan2 = await buildMandarinConversionPlan(produced.nextTg, cfg);
  assert.deepEqual(plan2.summary.createdTierNames, ['pinyin_2', 'ipa_2']);
});

test('tierBuilder 1:N split-equal and split-acoustic maintain strict Praat contiguous tiling', async () => {
  const tg = makeSampleTg();

  // split-equal
  const splitCfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    alignMode: 'split-equal',
    writeMode: 'create-new'
  });
  const planEqual = await buildMandarinConversionPlan(tg, splitCfg);
  const resEqual = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, planEqual)
  );
  assert.equal(resEqual.changed, true);

  const pinyinTier = resEqual.nextTg.tiers[1];
  const ipaTier = resEqual.nextTg.tiers[2];
  assert.equal(validateContiguousTiling(pinyinTier).ok, true);
  assert.equal(validateContiguousTiling(ipaTier).ok, true);

  // 1 empty + 6 syllables (我说妈这个词) + 1 sil + 2 syllables (你好) + 1 empty = 11 intervals
  assert.equal(pinyinTier.intervals.length, 11);
  assert.deepEqual(
    pinyinTier.intervals.map((iv) => iv.text),
    ['', 'wǒ', 'shuō', 'mā', 'zhè', 'ge', 'cí', 'sil', 'ní', 'hǎo', '']
  );
  assert.deepEqual(
    ipaTier.intervals.map((iv) => iv.text),
    ['', 'wo˨˩˦', 'ʂuo˥˥', 'ma˥˥', 'ʈʂɤ˥˩', 'kə', 'tsʰɿ˧˥', 'sil', 'ni˧˥', 'xau˨˩˦', '']
  );

  // split-acoustic with custom interior cut for interval 3 ('你好' in [2.5, 3.5])
  const acousticCfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    alignMode: 'split-acoustic',
    tierScope: 'selected',
    writeMode: 'create-new'
  });
  const acousticCuts = new Map([[3, [2.92]]]);
  const planAc = await buildMandarinConversionPlan(tg, acousticCfg, {
    selectedIntervalIndices: [3],
    acousticCutsByInterval: acousticCuts
  });
  const resAc = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, planAc)
  );
  const acTier = resAc.nextTg.tiers[1];
  assert.equal(validateContiguousTiling(acTier).ok, true);
  const niIv = acTier.intervals.find((iv) => iv.text === 'ní');
  const haoIv = acTier.intervals.find((iv) => iv.text === 'hǎo');
  assert.ok(niIv && haoIv);
  assert.equal(niIv.xmin, 2.5);
  assert.equal(niIv.xmax, 2.92);
  assert.equal(haoIv.xmin, 2.92);
  assert.equal(haoIv.xmax, 3.5);

  // playRange scope only converts intervals overlapping [2.4, 3.6]
  const rangeCfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    tierScope: 'playRange',
    alignMode: 'mirror-1to1',
    generateIpa: false
  });
  const rangePlan = await buildMandarinConversionPlan(tg, rangeCfg, {
    playRange: { start: 2.4, end: 3.6 }
  });
  const rangeProd = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, rangePlan)
  );
  assert.equal(validateContiguousTiling(rangeProd.nextTg.tiers[1]).ok, true);
  assert.deepEqual(
    rangeProd.nextTg.tiers[1].intervals.map((iv) => iv.text),
    ['', '', 'sil', 'ní hǎo', '']
  );
});

test('tierBuilder manual input supports selected-interval, non-empty-intervals, and full-span', async () => {
  const tg = makeSampleTg();

  // 1. selected-interval + split-equal on interval 1 ([0.5, 2.0])
  const selCfg = createDefaultMandarinConfig({
    inputMode: 'manual',
    manualText: '北京欢迎',
    manualTargetMode: 'selected-interval',
    alignMode: 'split-equal',
    generateIpa: false
  });
  const selPlan = await buildMandarinConversionPlan(tg, selCfg, {
    selectedIntervalIndices: [1]
  });
  const selProd = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, selPlan)
  );
  const selTier = selProd.nextTg.tiers[1];
  assert.equal(validateContiguousTiling(selTier).ok, true);
  assert.deepEqual(
    selTier.intervals.filter((iv) => iv.text).map((iv) => iv.text),
    ['běi', 'jīng', 'huān', 'yíng']
  );

  // 2. non-empty-intervals (maps lines onto non-empty intervals of utterance tier)
  const neCfg = createDefaultMandarinConfig({
    inputMode: 'manual',
    manualText: '第一句\n静音\n第二句',
    manualTargetMode: 'non-empty-intervals',
    alignMode: 'mirror-1to1',
    generateIpa: false
  });
  const nePlan = await buildMandarinConversionPlan(tg, neCfg);
  const neProd = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, nePlan)
  );
  const neTier = neProd.nextTg.tiers[1];
  assert.equal(validateContiguousTiling(neTier).ok, true);
  assert.deepEqual(
    neTier.intervals.filter((iv) => iv.text).map((iv) => iv.text),
    ['dì yī jù', 'jìng yīn', 'dì èr jù']
  );

  // 3. full-span
  const fullCfg = createDefaultMandarinConfig({
    inputMode: 'manual',
    manualText: '春夏\n秋冬',
    manualTargetMode: 'full-span',
    alignMode: 'mirror-1to1',
    generateIpa: false
  });
  const fullPlan = await buildMandarinConversionPlan(tg, fullCfg);
  const fullProd = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, fullPlan)
  );
  const fullTier = fullProd.nextTg.tiers[1];
  assert.equal(validateContiguousTiling(fullTier).ok, true);
  assert.deepEqual(fullTier.intervals, [
    { xmin: 0, xmax: 2, text: 'chūn xià' },
    { xmin: 2, xmax: 4, text: 'qiū dōng' }
  ]);
});

test('tierBuilder overwrite-existing and fill-empty-only preserve invariants & integrate with HistoryTimeline undo', async () => {
  const tg = {
    name: 'edit.TextGrid',
    xmin: 0,
    xmax: 3.0,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'hanzi',
        xmin: 0,
        xmax: 3.0,
        intervals: [
          { xmin: 0, xmax: 1.0, text: '你好' },
          { xmin: 1.0, xmax: 2.0, text: '银行' },
          { xmin: 2.0, xmax: 3.0, text: '花儿' }
        ],
        points: []
      },
      {
        kind: 'intervalTier',
        name: 'pinyin',
        xmin: 0,
        xmax: 3.0,
        intervals: [
          { xmin: 0, xmax: 1.0, text: 'MANUAL_KEEP' },
          { xmin: 1.0, xmax: 2.0, text: '' },
          { xmin: 2.0, xmax: 3.0, text: '' }
        ],
        points: []
      }
    ]
  };

  // fill-empty-only MUST keep 'MANUAL_KEEP' and fill only empty intervals
  const fillCfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    writeMode: 'fill-empty-only',
    generatePinyin: true,
    generateIpa: false,
    pinyinTierName: 'pinyin'
  });
  const fillPlan = await buildMandarinConversionPlan(tg, fillCfg);
  const fillProd = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, fillPlan)
  );
  assert.equal(fillProd.changed, true);
  assert.equal(validateContiguousTiling(fillProd.nextTg.tiers[1]).ok, true);
  assert.deepEqual(
    fillProd.nextTg.tiers[1].intervals.map((iv) => iv.text),
    ['MANUAL_KEEP', 'yín háng', 'huār']
  );

  // Re-running fill-empty-only when all intervals are non-empty is a clean no-op
  const fillPlan2 = await buildMandarinConversionPlan(fillProd.nextTg, fillCfg);
  const fillProd2 = produceTgMutation(fillProd.nextTg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, fillPlan2)
  );
  assert.equal(fillProd2.changed, false);

  // overwrite-existing replaces all intervals in scope and undoes atomically in 1 step
  let timeline = createHistoryTimeline('open', 'edit.TextGrid', {
    tg: fillProd.nextTg,
    selection: null,
    hiddenTierIndices: [],
    playRange: null
  });

  const owCfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    writeMode: 'overwrite-existing',
    generatePinyin: true,
    generateIpa: false,
    pinyinTierName: 'pinyin'
  });
  const owPlan = await buildMandarinConversionPlan(fillProd.nextTg, owCfg);
  const owProd = produceTgMutation(fillProd.nextTg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, owPlan)
  );
  assert.equal(owProd.changed, true);
  assert.deepEqual(
    owProd.nextTg.tiers[1].intervals.map((iv) => iv.text),
    ['ní hǎo', 'yín háng', 'huār']
  );

  timeline = commitToTimeline(
    timeline,
    {
      type: 'convert-ipa',
      title: '生成拼音层',
      detail: 'pinyin · 覆盖 3 段',
      icon: 'ipa'
    },
    {
      tg: owProd.nextTg,
      selection: null,
      hiddenTierIndices: [],
      playRange: null
    }
  );
  assert.equal(timeline.entries.length, 1);

  timeline = setTimelineCursor(timeline, -1);
  assert.deepEqual(
    getCurrentSnapshot(timeline).tg.tiers[1].intervals.map((iv) => iv.text),
    ['MANUAL_KEEP', 'yín háng', 'huār']
  );
});

// ---------------------------------------------------------------------------
// 7. Linguistic Regression Tests (Sandhi, IPA Reductions, CustomDict)
// ---------------------------------------------------------------------------

test('Subject+不+Verb stays full/T2 while genuine V-不-C potential complements neutralize', async () => {
  const cfg = createDefaultMandarinConfig();

  // Subject + 不 + Verb must NOT neutralize 不
  assert.equal((await convertMandarinText('他不来', cfg)).pinyinText, 'tā bù lái');
  assert.equal((await convertMandarinText('我不去', cfg)).pinyinText, 'wǒ bú qù');
  assert.equal((await convertMandarinText('天不好', cfg)).pinyinText, 'tiān bù hǎo');
  assert.equal((await convertMandarinText('门不开', cfg)).pinyinText, 'mén bù kāi');
  assert.equal((await convertMandarinText('话不多', cfg)).pinyinText, 'huà bù duō');

  // Genuine potential complements neutralize 不
  assert.equal((await convertMandarinText('看不见', cfg)).pinyinText, 'kàn bu jiàn');
  assert.equal((await convertMandarinText('听不懂', cfg)).pinyinText, 'tīng bu dǒng');
  assert.equal((await convertMandarinText('来不及', cfg)).pinyinText, 'lái bu jí');
  assert.equal((await convertMandarinText('受不了', cfg)).pinyinText, 'shòu bu liǎo');
  assert.equal((await convertMandarinText('说不清', cfg)).pinyinText, 'shuō bu qīng');
  assert.equal((await convertMandarinText('做不到', cfg)).pinyinText, 'zuò bu dào');
});

test('Lexical 得/吧 retain full tones and 一两个/一两天 apply 一 sandhi', async () => {
  const cfg = createDefaultMandarinConfig();

  // Lexical 得 -> dé, 吧 -> bā
  assert.equal((await convertMandarinText('获得', cfg)).pinyinText, 'huò dé');
  assert.equal((await convertMandarinText('取得', cfg)).pinyinText, 'qǔ dé');
  assert.equal((await convertMandarinText('难得', cfg)).pinyinText, 'nán dé');
  assert.equal((await convertMandarinText('心得', cfg)).pinyinText, 'xīn dé');
  assert.equal((await convertMandarinText('酒吧', cfg)).pinyinText, 'jiǔ bā');
  assert.equal((await convertMandarinText('网吧', cfg)).pinyinText, 'wǎng bā');

  // Genuine particles remain neutral
  assert.equal((await convertMandarinText('好吧', cfg)).pinyinText, 'hǎo ba');
  assert.equal((await convertMandarinText('走得快', cfg)).pinyinText, 'zǒu de kuài');
  assert.equal((await convertMandarinText('觉得', cfg)).pinyinText, 'jué de');

  // 一两个 / 一两天 apply 一 sandhi (yì), while 一二三 keeps counting T1 (yī)
  assert.equal((await convertMandarinText('一两个', cfg)).pinyinText, 'yì liǎng gè');
  assert.equal((await convertMandarinText('一两天', cfg)).pinyinText, 'yì liǎng tiān');
  assert.equal((await convertMandarinText('一二三', cfg)).pinyinText, 'yī èr sān');
});

test('er+erhua maps to single-rhotic ɚ and neutral ya/wa reduce to jɐ/wɐ', async () => {
  const cfg = createDefaultMandarinConfig();
  const opts = buildIpaOptionsFromConfig(cfg);

  assert.equal(pinyinSyllableToIpa('er2r', opts), 'ɚ˧˥');

  const haoya = await convertMandarinText('好呀', cfg);
  assert.equal(haoya.pinyinText, 'hǎo ya');
  assert.equal(haoya.ipaText, 'xau˨˩˦ jɐ');

  const haowa = await convertMandarinText('好哇', cfg);
  assert.equal(haowa.pinyinText, 'hǎo wa');
  assert.equal(haowa.ipaText, 'xau˨˩˦ wɐ');
});

test('customDict suppresses polyphone warnings, supports 2-char erhua, and reports syntax errors', async () => {
  const cfg = createDefaultMandarinConfig({
    erhua: 'off',
    customDict: {
      银行: 'yín háng',
      花儿: 'huār'
    }
  });

  const bankRes = await convertMandarinText('银行', cfg);
  assert.equal(bankRes.pinyinText, 'yín háng');
  assert.equal(bankRes.polyphones.length, 0);

  const huaerRes = await convertMandarinText('花儿', cfg);
  assert.equal(huaerRes.pinyinText, 'huār');
  assert.equal(huaerRes.ipaText, 'xua˞˥˥');
  assert.equal(huaerRes.syllables.length, 1);
  assert.equal(huaerRes.polyphones.length, 0);

  const diag = parseCustomDictWithDiagnostics('银行=yínháng\n好=hǎo\n花儿=huār\n坏行');
  assert.deepEqual(diag.dict, { 好: 'hǎo', 花儿: 'huār' });
  assert.equal(diag.errors.length, 2);
});

// ---------------------------------------------------------------------------
// 8. Block-6 Bugfix Regression Tests
// ---------------------------------------------------------------------------

test('Digits following ordinary Hanzi are NEVER swallowed as tone overrides', async () => {
  const verbalCfg = createDefaultMandarinConfig({ digitMode: 'verbalize' });
  const keepCfg = createDefaultMandarinConfig({ digitMode: 'keep' });

  // Verbalize mode
  assert.equal((await convertMandarinText('买了3本书', verbalCfg)).pinyinText, 'mǎi le sān běn shū');
  assert.equal((await convertMandarinText('今年21岁', verbalCfg)).pinyinText, 'jīn nián èr shí yī suì');
  assert.equal((await convertMandarinText('老张51岁', verbalCfg)).pinyinText, 'lǎo zhāng wǔ shí yī suì');
  assert.equal((await convertMandarinText('北京35度', verbalCfg)).pinyinText, 'běi jīng sān shí wǔ dù');
  assert.equal((await convertMandarinText('图3', verbalCfg)).pinyinText, 'tú sān');
  assert.equal((await convertMandarinText('通道1', verbalCfg)).pinyinText, 'tōng dào yī');

  // Keep mode preserves raw digits intact without altering preceding Hanzi tone
  assert.equal((await convertMandarinText('买了3本书', keepCfg)).pinyinText, 'mǎi le 3 běn shū');
  assert.equal((await convertMandarinText('今年21岁', keepCfg)).pinyinText, 'jīn nián 21 suì');
  assert.equal((await convertMandarinText('老张51岁', keepCfg)).pinyinText, 'lǎo zhāng 51 suì');
  assert.equal((await convertMandarinText('北京35度', keepCfg)).pinyinText, 'běi jīng 35 dù');
  assert.equal((await convertMandarinText('图3', keepCfg)).pinyinText, 'tú 3');
  assert.equal((await convertMandarinText('通道1', keepCfg)).pinyinText, 'tōng dào 1');

  // Pure Latin Pinyin numeric tone suffixes still parse cleanly
  const latPinyin = await convertMandarinText('ma3 lv4 ni214', keepCfg);
  assert.equal(latPinyin.pinyinText, 'mǎ lǜ nǐ');
  assert.equal(latPinyin.ipaText, 'ma˨˩˦ ly˥˩ ni˨˩˦');
});

test('Zero-initial e+erhua (鹅儿/飞蛾儿) outputs ɤ˞˧˥ and ri avoids double consonant in strict modes', async () => {
  const strictCfg = createDefaultMandarinConfig({ ipaPreset: 'strict', erhua: 'auto' });

  const eer = await convertMandarinText('鹅儿', strictCfg);
  assert.equal(eer.pinyinText, "é'r");
  assert.equal(eer.ipaText, 'ɤ˞˧˥');

  const feieer = await convertMandarinText('飞蛾儿', strictCfg);
  assert.equal(feieer.pinyinText, "fēi é'r");
  assert.equal(feieer.ipaText, 'feɪ˥˥ ɤ˞˧˥');

  // ri in strict-fricative & strict-approximant avoids ʐʐ̩ / ɻɻ̩ / ɻʐ̩
  const strictOpts = buildIpaOptionsFromConfig(strictCfg);
  assert.equal(pinyinSyllableToIpa('ri4', strictOpts), 'ʐ\u0329˥˩');

  const broadOpts = buildIpaOptionsFromConfig(createDefaultMandarinConfig({ ipaPreset: 'broad' }));
  assert.equal(pinyinSyllableToIpa('ri4', broadOpts), 'ɻ\u0329˥˩');

  // Even mixed granular (rInitial: ɻ + apicalVowel: strict-fricative) stays coordinated without ɻʐ̩
  const mixedOpts = buildIpaOptionsFromConfig(
    createDefaultMandarinConfig({
      ipaPreset: 'strict',
      ipaGranular: { ...getPresetIpaGranular('strict'), rInitial: 'ɻ', apicalVowel: 'strict-fricative' }
    })
  );
  assert.equal(pinyinSyllableToIpa('ri4', mixedOpts), 'ʐ\u0329˥˩');
});

test('Single-character interval TextGrid preserves cross-interval polyphone, neutral tone & sandhi context', async () => {
  const tg = {
    name: 'single_char.TextGrid',
    xmin: 0,
    xmax: 5.0,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'char',
        xmin: 0,
        xmax: 5.0,
        intervals: [
          { xmin: 0.0, xmax: 0.3, text: '银' },
          { xmin: 0.3, xmax: 0.6, text: '行' },
          { xmin: 0.6, xmax: 0.9, text: 'sil' },
          { xmin: 0.9, xmax: 1.2, text: '你' },
          { xmin: 1.2, xmax: 1.5, text: '好' },
          { xmin: 1.5, xmax: 1.8, text: '' },
          { xmin: 1.8, xmax: 2.1, text: '走' },
          { xmin: 2.1, xmax: 2.4, text: '了' },
          { xmin: 2.4, xmax: 2.7, text: 'sil' },
          { xmin: 2.7, xmax: 3.0, text: '一' },
          { xmin: 3.0, xmax: 3.3, text: '个' },
          { xmin: 3.3, xmax: 3.6, text: 'sil' },
          { xmin: 3.6, xmax: 3.9, text: '不' },
          { xmin: 3.9, xmax: 4.2, text: '是' },
          // Gap > 0.15s between 4.2 and 4.4 -> must NOT sandhi across gap!
          { xmin: 4.2, xmax: 4.4, text: '' },
          { xmin: 4.4, xmax: 4.7, text: '你' },
          { xmin: 4.7, xmax: 5.0, text: '' }
        ],
        points: []
      }
    ]
  };

  const cfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    alignMode: 'mirror-1to1',
    writeMode: 'create-new',
    generateIpa: false
  });
  const plan = await buildMandarinConversionPlan(tg, cfg);
  const res = produceTgMutation(tg, (draft, ctx) => applyMandarinConversionPlan(draft, ctx, plan));
  const pinyinTexts = res.nextTg.tiers[1].intervals.map((iv) => iv.text);

  assert.deepEqual(pinyinTexts, [
    'yín', 'háng', 'sil',
    'ní', 'hǎo', '',
    'zǒu', 'le', 'sil',
    'yí', 'gè', 'sil',
    'bú', 'shì', '',
    'nǐ', ''
  ]);

  // Direct gap > 0.15s in selected intervals also breaks phrase sandhi
  const gapTg = {
    name: 'gap.TextGrid',
    xmin: 0,
    xmax: 2.0,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'char',
        xmin: 0,
        xmax: 2.0,
        intervals: [
          { xmin: 0.0, xmax: 0.5, text: '你' },
          { xmin: 0.5, xmax: 0.8, text: '' },
          { xmin: 0.8, xmax: 1.3, text: '好' },
          { xmin: 1.3, xmax: 2.0, text: '' }
        ],
        points: []
      }
    ]
  };
  const gapPlan = await buildMandarinConversionPlan(gapTg, cfg);
  const gapRes = produceTgMutation(gapTg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, gapPlan)
  );
  assert.deepEqual(
    gapRes.nextTg.tiers[1].intervals.map((iv) => iv.text),
    ['nǐ', '', 'hǎo', '']
  );
});

test('Advanced sandhi: 小展览馆 (1+[2]+1), 水很冷 (degree adv 1+2), 一不对 (bu before yi), and newline domain break', async () => {
  const cfg = createDefaultMandarinConfig();
  const halfCfg = createDefaultMandarinConfig({
    sandhi: { thirdTone: true, halfThirdTone: true, yiSandhi: true, buSandhi: true }
  });

  // 4-char T3 respecting disyllabic word boundary: [小 [展览] 馆] -> xiǎo zhán lán guǎn
  assert.equal((await convertMandarinText('小展览馆', cfg)).pinyinText, 'xiǎo zhán lán guǎn');

  // 3-char T3 with middle degree adverb -> 1+2 grouping & half-third on first syllable
  const shl = await convertMandarinText('水很冷', halfCfg);
  assert.equal(shl.pinyinText, 'shuǐ hén lěng');
  assert.equal(shl.ipaText, 'ʂuei˨˩ xən˧˥ ləŋ˨˩˦');

  assert.equal((await convertMandarinText('酒很美', cfg)).pinyinText, 'jiǔ hén měi');
  assert.equal((await convertMandarinText('雨很小', cfg)).pinyinText, 'yǔ hén xiǎo');

  // 不 sandhi runs before 一 sandhi -> 一不对 / 一不去 -> yì bú duì / yì bú qù
  assert.equal((await convertMandarinText('一不对', cfg)).pinyinText, 'yì bú duì');
  assert.equal((await convertMandarinText('一不去', cfg)).pinyinText, 'yì bú qù');

  // Newline and multi-space act as prosodic domain breaks (no cross-line sandhi)
  assert.equal((await convertMandarinText('你\n好', cfg)).pinyinText, 'nǐ hǎo');
  assert.equal((await convertMandarinText('买\n马', cfg)).pinyinText, 'mǎi mǎ');
  assert.equal((await convertMandarinText('买  马', cfg)).pinyinText, 'mǎi mǎ');
});

test('neutralTone.voicingInNeutral defaults safely for legacy configs and outputs voiced lenition into TextGrid IPA tier', async () => {
  assert.equal(DEFAULT_MANDARIN_CONFIG.neutralTone.voicingInNeutral, false);
  const legacyMerged = createDefaultMandarinConfig({
    neutralTone: { mark: 'none', reduceVowel: true }
  });
  assert.equal(legacyMerged.neutralTone.voicingInNeutral, false);

  const tg = {
    name: 'neutral_voicing.TextGrid',
    xmin: 0,
    xmax: 3.0,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'hanzi',
        xmin: 0,
        xmax: 3.0,
        intervals: [
          { xmin: 0.0, xmax: 1.0, text: '这个' },
          { xmin: 1.0, xmax: 2.0, text: '桌子' },
          { xmin: 2.0, xmax: 3.0, text: '石头' }
        ],
        points: []
      }
    ]
  };

  // Default (voicingInNeutral: false): unaspirated voiceless initials stay voiceless (kə, tsɿ)
  const defaultPlan = await buildMandarinConversionPlan(tg, legacyMerged);
  const defaultProd = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, defaultPlan)
  );
  assert.deepEqual(
    defaultProd.nextTg.tiers[2].intervals.map((iv) => iv.text),
    ['ʈʂɤ˥˩ kə', 'ʈʂuo˥˥ tsɿ', 'ʂʅ˧˥ tʰou']
  );

  // Enabled (voicingInNeutral: true): neutral-tone unaspirated stops/affricates voice (ɡə, dzɿ), while aspirated tʰou stays voiceless
  const voicedCfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    alignMode: 'split-equal',
    generatePinyin: false,
    generateIpa: true,
    neutralTone: { mark: 'none', reduceVowel: true, voicingInNeutral: true }
  });
  const voicedPlan = await buildMandarinConversionPlan(tg, voicedCfg);
  const voicedProd = produceTgMutation(tg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, voicedPlan)
  );
  const ipaTier = voicedProd.nextTg.tiers[1];
  assert.equal(validateContiguousTiling(ipaTier).ok, true);
  assert.deepEqual(
    ipaTier.intervals.map((iv) => iv.text),
    ['ʈʂɤ˥˩', 'ɡə', 'ʈʂuo˥˥', 'dzɿ', 'ʂʅ˧˥', 'tʰou']
  );
});

test('SandhiConfig neutralParticles & reduplication default to true, P1-21 per-role acoustic cuts align latinInIpa=skip, and P2-9 respects interval-0 plain overrides', async () => {
  assert.equal(DEFAULT_MANDARIN_CONFIG.sandhi.neutralParticles, true);
  assert.equal(DEFAULT_MANDARIN_CONFIG.sandhi.reduplication, true);
  const legacySandhiCfg = createDefaultMandarinConfig({
    sandhi: { thirdTone: false, halfThirdTone: false, yiSandhi: true, buSandhi: true }
  });
  assert.equal(legacySandhiCfg.sandhi.neutralParticles, true);
  assert.equal(legacySandhiCfg.sandhi.reduplication, true);

  // P1-21: acousticCutsByRole prevents silent weighted fallback when Pinyin (3 units) & IPA (2 units) differ
  const mixedTg = {
    name: 'mixed_latin.TextGrid',
    xmin: 0,
    xmax: 1.2,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'hanzi',
        xmin: 0,
        xmax: 1.2,
        intervals: [{ xmin: 0, xmax: 1.2, text: '测F0好' }],
        points: []
      }
    ]
  };
  const acCfg = createDefaultMandarinConfig({
    sourceTierIndex: 0,
    alignMode: 'split-acoustic',
    generatePinyin: true,
    generateIpa: true,
    latinInIpa: 'skip'
  });
  const acPlan = await buildMandarinConversionPlan(mixedTg, acCfg, {
    acousticCutsByRole: {
      pinyin: new Map([[0, [0.35, 0.72]]]),
      ipa: new Map([[0, [0.55]]])
    }
  });
  const acProd = produceTgMutation(mixedTg, (draft, ctx) =>
    applyMandarinConversionPlan(draft, ctx, acPlan)
  );
  const pyTier = acProd.nextTg.tiers[1];
  const ipaTier = acProd.nextTg.tiers[2];
  assert.equal(validateContiguousTiling(pyTier).ok, true);
  assert.equal(validateContiguousTiling(ipaTier).ok, true);
  assert.deepEqual(pyTier.intervals, [
    { xmin: 0, xmax: 0.35, text: 'cè' },
    { xmin: 0.35, xmax: 0.72, text: 'F0' },
    { xmin: 0.72, xmax: 1.2, text: 'hǎo' }
  ]);
  assert.deepEqual(ipaTier.intervals, [
    { xmin: 0, xmax: 0.55, text: 'tsʰɤ˥˩' },
    { xmin: 0.55, xmax: 1.2, text: 'xau˨˩˦' }
  ]);

  // P2-9: Multi-interval phrase grouping respects plain "charIndex" override on intervalIndex === 0
  const phraseTg = {
    name: 'phrase_ov.TextGrid',
    xmin: 0,
    xmax: 1.0,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'hanzi',
        xmin: 0,
        xmax: 1.0,
        intervals: [
          { xmin: 0.0, xmax: 0.5, text: '银行' },
          { xmin: 0.5, xmax: 1.0, text: '门' }
        ],
        points: []
      }
    ]
  };
  const ovPlan = await buildMandarinConversionPlan(
    phraseTg,
    createDefaultMandarinConfig({ sourceTierIndex: 0, generateIpa: false }),
    { polyphoneOverrides: { '1': 'xíng' } }
  );
  assert.equal(ovPlan.rows[0].pinyinText, 'yín xíng');
  assert.equal(ovPlan.rows[1].pinyinText, 'mén');
});

// ---------------------------------------------------------------------------
// 9. Single-Pass Sweep Merge Equivalence, Edge Cases & Scale
// ---------------------------------------------------------------------------

function referenceMergeSpansIntoExistingTier(
  existingIntervals,
  tierXmin,
  tierXmax,
  spans,
  fillEmptyOnly
) {
  const BOUNDARY_EPS = 1e-6;
  const MIN_INTERVAL_DUR = 1e-9;
  let current = normalizeContiguousIntervals(existingIntervals, tierXmin, tierXmax);
  if (spans.length === 0) return current;

  const sortedSpans = [...spans].sort((a, b) => a.xmin - b.xmin);

  for (const span of sortedSpans) {
    if (span.xmax - span.xmin <= MIN_INTERVAL_DUR) continue;
    const next = [];

    if (!fillEmptyOnly) {
      let inserted = false;
      for (const iv of current) {
        if (iv.xmax <= span.xmin + BOUNDARY_EPS) {
          next.push({ ...iv });
          continue;
        }
        if (iv.xmin >= span.xmax - BOUNDARY_EPS) {
          if (!inserted) {
            for (const seg of span.segments) next.push({ ...seg });
            inserted = true;
          }
          next.push({ ...iv });
          continue;
        }
        if (iv.xmin < span.xmin - BOUNDARY_EPS) {
          next.push({ xmin: iv.xmin, xmax: span.xmin, text: iv.text });
        }
        if (!inserted) {
          for (const seg of span.segments) next.push({ ...seg });
          inserted = true;
        }
        if (iv.xmax > span.xmax + BOUNDARY_EPS) {
          next.push({ xmin: span.xmax, xmax: iv.xmax, text: iv.text });
        }
      }
      if (!inserted) {
        for (const seg of span.segments) next.push({ ...seg });
      }
      current = normalizeContiguousIntervals(next, tierXmin, tierXmax);
    } else {
      for (const iv of current) {
        if (iv.xmax <= span.xmin + BOUNDARY_EPS || iv.xmin >= span.xmax - BOUNDARY_EPS) {
          next.push({ ...iv });
          continue;
        }
        if (iv.text.trim().length > 0) {
          next.push({ ...iv });
          continue;
        }
        const overlapStart = Math.max(iv.xmin, span.xmin);
        const overlapEnd = Math.min(iv.xmax, span.xmax);
        if (iv.xmin < overlapStart - BOUNDARY_EPS) {
          next.push({ xmin: iv.xmin, xmax: overlapStart, text: '' });
        }
        const clipped = [];
        for (const seg of span.segments) {
          const s0 = Math.max(overlapStart, seg.xmin);
          const s1 = Math.min(overlapEnd, seg.xmax);
          if (s1 - s0 > MIN_INTERVAL_DUR) {
            clipped.push({ xmin: s0, xmax: s1, text: seg.text });
          }
        }
        if (clipped.length > 0) {
          next.push(...clipped);
        } else {
          next.push({ xmin: overlapStart, xmax: overlapEnd, text: '' });
        }
        if (iv.xmax > overlapEnd + BOUNDARY_EPS) {
          next.push({ xmin: overlapEnd, xmax: iv.xmax, text: '' });
        }
      }
      current = normalizeContiguousIntervals(next, tierXmin, tierXmax);
    }
  }

  return current;
}

test('mergeSpansIntoExistingTier matches reference across overwrite, fill-empty, partial overlaps, multi-span splits, and overlapping spans', () => {
  const cases = [
    {
      name: 'single interval split by multiple unsorted spans',
      xmin: 0,
      xmax: 10,
      existing: [{ xmin: 0, xmax: 10, text: '' }],
      spans: [
        { xmin: 6, xmax: 8, segments: [{ xmin: 6, xmax: 7, text: 'c1' }, { xmin: 7, xmax: 8, text: 'c2' }] },
        { xmin: 1, xmax: 3, segments: [{ xmin: 1, xmax: 3, text: 'a' }] },
        { xmin: 3.5, xmax: 4.5, segments: [{ xmin: 3.5, xmax: 4.5, text: 'b' }] },
        // Degenerate span must be ignored
        { xmin: 5, xmax: 5, segments: [{ xmin: 5, xmax: 5, text: 'ignored' }] }
      ]
    },
    {
      name: 'single span spanning multiple existing intervals with mixed filled/empty',
      xmin: 0,
      xmax: 6,
      existing: [
        { xmin: 0, xmax: 1, text: '' },
        { xmin: 1, xmax: 2.5, text: 'KEEP_A' },
        { xmin: 2.5, xmax: 4, text: '' },
        { xmin: 4, xmax: 5, text: 'KEEP_B' },
        { xmin: 5, xmax: 6, text: '' }
      ],
      spans: [
        {
          xmin: 0.5,
          xmax: 5.5,
          segments: [
            { xmin: 0.5, xmax: 2.0, text: 's1' },
            { xmin: 2.0, xmax: 3.5, text: 's2' },
            { xmin: 3.5, xmax: 5.5, text: 's3' }
          ]
        }
      ]
    },
    {
      name: 'partial overlaps on left and right plus empty clipped segments in fill-empty mode',
      xmin: 0,
      xmax: 5,
      existing: [
        { xmin: 0, xmax: 1.5, text: 'L' },
        { xmin: 1.5, xmax: 3.5, text: '' },
        { xmin: 3.5, xmax: 5, text: 'R' }
      ],
      spans: [
        { xmin: 1.0, xmax: 2.2, segments: [{ xmin: 1.0, xmax: 1.4, text: 'out_of_empty' }] },
        { xmin: 2.5, xmax: 4.0, segments: [{ xmin: 2.5, xmax: 3.0, text: 'mid' }, { xmin: 3.0, xmax: 4.0, text: 'tail' }] }
      ]
    },
    {
      name: 'overlapping planned spans: later overwrites in overwrite mode, earlier filled stays protected in fill-empty mode',
      xmin: 0,
      xmax: 8,
      existing: [
        { xmin: 0, xmax: 4, text: '' },
        { xmin: 4, xmax: 8, text: 'ORIG' }
      ],
      spans: [
        { xmin: 1.0, xmax: 3.5, segments: [{ xmin: 1.0, xmax: 2.0, text: 'A1' }, { xmin: 2.0, xmax: 3.5, text: '' }] },
        { xmin: 1.5, xmax: 3.0, segments: [{ xmin: 1.5, xmax: 3.0, text: 'B_NESTED' }] },
        { xmin: 4.5, xmax: 6.5, segments: [{ xmin: 4.5, xmax: 6.5, text: 'C1' }] },
        { xmin: 5.5, xmax: 7.5, segments: [{ xmin: 5.5, xmax: 7.5, text: 'C2_LATER' }] }
      ]
    },
    {
      name: 'all invalid spans returns normalized current unchanged',
      xmin: 0,
      xmax: 2,
      existing: [
        { xmin: 0, xmax: 1, text: 'X' },
        { xmin: 1, xmax: 2, text: '' }
      ],
      spans: [
        { xmin: 0.5, xmax: 0.5, segments: [{ xmin: 0.5, xmax: 0.5, text: 'nope' }] }
      ]
    }
  ];

  for (const tc of cases) {
    for (const fillEmptyOnly of [false, true]) {
      const actual = mergeSpansIntoExistingTier(tc.existing, tc.xmin, tc.xmax, tc.spans, fillEmptyOnly);
      const expected = referenceMergeSpansIntoExistingTier(
        tc.existing,
        tc.xmin,
        tc.xmax,
        tc.spans,
        fillEmptyOnly
      );

      assert.deepEqual(
        actual,
        expected,
        `Mismatch in "${tc.name}" (fillEmptyOnly=${fillEmptyOnly})`
      );

      const v = validateContiguousTiling({
        kind: 'intervalTier',
        name: tc.name,
        xmin: tc.xmin,
        xmax: tc.xmax,
        intervals: actual,
        points: []
      });
      assert.equal(v.ok, true, `Tiling invalid in "${tc.name}": ${v.errors.join('; ')}`);
    }
  }
});

test('mergeSpansIntoExistingTier handles 2,000 spans in both overwrite and fill-empty-only modes with valid contiguous tiling', () => {
  const N = 2000;
  const step = 0.5;
  const tierXmin = 0;
  const tierXmax = N * step;

  const existingOverwrite = [];
  const existingFillEmpty = [];
  const spans = [];
  for (let i = 0; i < N; i++) {
    const xmin = i * step;
    const xmax = (i + 1) * step;
    const mid = xmin + step / 2;
    existingOverwrite.push({ xmin, xmax, text: '' });
    existingFillEmpty.push({ xmin, xmax, text: i % 2 === 0 ? `KEEP_${i}` : '' });
    spans.push({
      xmin,
      xmax,
      segments: [
        { xmin, xmax: mid, text: `s${i}_a` },
        { xmin: mid, xmax, text: `s${i}_b` }
      ]
    });
  }

  const owResult = mergeSpansIntoExistingTier(existingOverwrite, tierXmin, tierXmax, spans, false);
  assert.equal(owResult.length, N * 2);
  assert.equal(owResult[0].text, 's0_a');
  assert.equal(owResult[owResult.length - 1].text, `s${N - 1}_b`);
  const owValid = validateContiguousTiling({
    kind: 'intervalTier',
    name: 'ow_2000',
    xmin: tierXmin,
    xmax: tierXmax,
    intervals: owResult,
    points: []
  });
  assert.equal(owValid.ok, true, owValid.errors.join('; '));

  const feResult = mergeSpansIntoExistingTier(existingFillEmpty, tierXmin, tierXmax, spans, true);
  // 1,000 preserved even intervals + 1,000 odd intervals split into 2 segments each = 3,000 intervals
  assert.equal(feResult.length, N / 2 + (N / 2) * 2);
  assert.equal(feResult[0].text, 'KEEP_0');
  assert.equal(feResult[1].text, 's1_a');
  assert.equal(feResult[2].text, 's1_b');
  const feValid = validateContiguousTiling({
    kind: 'intervalTier',
    name: 'fe_2000',
    xmin: tierXmin,
    xmax: tierXmax,
    intervals: feResult,
    points: []
  });
  assert.equal(feValid.ok, true, feValid.errors.join('; '));
});
