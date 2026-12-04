import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  convertMandarinText,
  convertPinyinSequence,
  createDefaultMandarinConfig,
  DEFAULT_MANDARIN_CONFIG,
  extractPolyphones,
  formatIpaTone,
  formatPinyinSyllable,
  getPresetIpaGranular,
  isWholeSilenceTag,
  loadPinyinPro,
  mandarinToIpa,
  mandarinToPinyin,
  parseCustomDictWithDiagnostics,
  parsePinyinSyllable,
  pinyinSyllableToIpa,
  pinyinToIpa,
  buildIpaOptionsFromConfig
} from 'mandarin-ipa';

import * as pinyinSubpath from 'mandarin-ipa/pinyin';

// ---------------------------------------------------------------------------
// 1. Polyphone Disambiguation, extractPolyphones, Custom Dict & Overrides
// ---------------------------------------------------------------------------

test('Word-level polyphone disambiguation resolves 银行/行走, 音乐/快乐, 重要/重复', async () => {
  const r1 = await convertMandarinText('银行');
  assert.equal(r1.pinyinText, 'yín háng');
  assert.ok(
    r1.polyphones.some(
      (p) => p.char === '行' && p.selectedPinyin === 'háng' && p.candidates.includes('xíng')
    )
  );

  const r2 = await convertMandarinText('行走');
  assert.equal(r2.pinyinText, 'xíng zǒu');
  assert.ok(r2.polyphones.some((p) => p.char === '行' && p.selectedPinyin === 'xíng'));

  const r3 = await convertMandarinText('音乐');
  assert.equal(r3.pinyinText, 'yīn yuè');
  assert.ok(
    r3.polyphones.some(
      (p) => p.char === '乐' && p.selectedPinyin === 'yuè' && p.candidates.includes('lè')
    )
  );

  const r4 = await convertMandarinText('快乐');
  assert.equal(r4.pinyinText, 'kuài lè');

  const r5 = await convertMandarinText('重要');
  assert.equal(r5.pinyinText, 'zhòng yào');
  assert.ok(
    r5.polyphones.some(
      (p) => p.char === '重' && p.selectedPinyin === 'zhòng' && p.candidates.includes('chóng')
    )
  );

  const r6 = await convertMandarinText('重复');
  assert.equal(r6.pinyinText, 'chóng fù');

  // Non-polyphonic characters (like 银) should NOT appear as false-positive polyphones
  assert.equal(r1.polyphones.some((p) => p.char === '银'), false);

  // extractPolyphones convenience helper matches convertMandarinText polyphones
  const extracted = await extractPolyphones('银行音乐', { pinyinFormat: 'tone-numbers' });
  assert.ok(extracted.some((p) => p.char === '行' && p.selectedPinyin === 'hang2'));
  assert.ok(extracted.some((p) => p.char === '乐' && p.selectedPinyin === 'yue4'));
});

test('Per-occurrence polyphoneOverrides and customDict take priority cleanly', async () => {
  const customRes = await convertMandarinText('重庆单于', {
    customDict: { 重庆: 'chong2 qing4', 单于: 'chan2 yu2' }
  });
  assert.equal(customRes.pinyinText, 'chóng qìng chán yú');

  // Per-occurrence override keyed by intervalIndex:charIndex
  const overrides = new Map([['2:1', 'xíng']]);
  const overridden = await convertMandarinText('银行', undefined, {
    intervalIndex: 2,
    polyphoneOverrides: overrides
  });
  assert.equal(overridden.pinyinText, 'yín xíng');
  const hangPoly = overridden.polyphones.find((p) => p.char === '行');
  assert.ok(hangPoly);
  assert.equal(hangPoly.intervalIndex, 2);
  assert.equal(hangPoly.charIndex, 1);
  assert.equal(hangPoly.selectedPinyin, 'xíng');

  // Standalone plain charIndex override via single options object
  const plainOverridden = await convertMandarinText('银行', {
    polyphoneOverrides: { 1: 'xíng' }
  });
  assert.equal(plainOverridden.pinyinText, 'yín xíng');
});

// ---------------------------------------------------------------------------
// 2. Tone Sandhi (T3, 3+ T3 Grouping, Half-T3, 一, 不, Neutral Particles)
// ---------------------------------------------------------------------------

test('Third-tone sandhi handles 2-char, 3-char (2+1 vs 1+2), and 4-char sequences', async () => {
  const nihao = await convertMandarinText('你好');
  assert.equal(nihao.pinyinText, 'ní hǎo');
  assert.equal(nihao.ipaText, 'ni˧˥ xau˨˩˦');

  // 2+1 grouping: [展览]+馆 -> T2 T2 T3
  const zlg = await convertMandarinText('展览馆');
  assert.equal(zlg.pinyinText, 'zhán lán guǎn');

  // 1+2 grouping: 纸+[老虎] -> T3 T2 T3
  const zlh = await convertMandarinText('纸老虎');
  assert.equal(zlh.pinyinText, 'zhǐ láo hǔ');

  // 1+2 grouping: 我+[很好] -> T3 T2 T3
  const whh = await convertMandarinText('我很好');
  assert.equal(whh.pinyinText, 'wǒ hén hǎo');

  // Disabling thirdTone sandhi via Partial config keeps citation T3
  const noSandhi = await convertMandarinText('你好', {
    sandhi: { thirdTone: false }
  });
  assert.equal(noSandhi.pinyinText, 'nǐ hǎo');
});

test('Half-third tone option outputs ˨˩ before non-T3/non-final syllables', async () => {
  const fullRes = await convertMandarinText('我说', {
    sandhi: { halfThirdTone: false }
  });
  assert.equal(fullRes.ipaText, 'wo˨˩˦ ʂuo˥˥');

  const halfRes = await convertMandarinText('我说', {
    sandhi: { halfThirdTone: true }
  });
  assert.equal(halfRes.ipaText, 'wo˨˩ ʂuo˥˥');

  // Utterance-final T3 remains full ˨˩˦ even when halfThirdTone is enabled
  const finalT3 = await convertMandarinText('你好', {
    sandhi: { halfThirdTone: true }
  });
  assert.equal(finalT3.ipaText, 'ni˧˥ xau˨˩˦');
});

test('一 and 不 sandhi cover T2, T4, citation ordinal, and V一V / V不V / V不C neutral tone', async () => {
  assert.equal(await mandarinToPinyin('一个'), 'yí gè');
  assert.equal(await mandarinToPinyin('一天'), 'yì tiān');
  assert.equal(await mandarinToPinyin('一年'), 'yì nián');
  assert.equal(await mandarinToPinyin('一起'), 'yì qǐ');
  assert.equal(await mandarinToPinyin('第一'), 'dì yī');
  assert.equal(await mandarinToPinyin('看一看'), 'kàn yi kàn');

  assert.equal(await mandarinToPinyin('不是'), 'bú shì');
  assert.equal(await mandarinToPinyin('不好'), 'bù hǎo');
  assert.equal(await mandarinToPinyin('好不好'), 'hǎo bu hǎo');
  assert.equal(await mandarinToPinyin('看不见'), 'kàn bu jiàn');

  // Toggling yiSandhi / buSandhi off restores citation tones
  const offOpts = { sandhi: { thirdTone: false, yiSandhi: false, buSandhi: false } };
  assert.equal(await mandarinToPinyin('一个', offOpts), 'yī gè');
  assert.equal(await mandarinToPinyin('不是', offOpts), 'bù shì');
});

test('Particle neutral tone works on 的/了/着/过/吗/们/子/头', async () => {
  assert.equal(await mandarinToPinyin('我的'), 'wǒ de');
  assert.equal(await mandarinToPinyin('走了'), 'zǒu le');
  assert.equal(await mandarinToPinyin('好吗'), 'hǎo ma');
  assert.equal(await mandarinToPinyin('我们'), 'wǒ men');
  assert.equal(await mandarinToPinyin('桌子'), 'zhuō zi');
  assert.equal(await mandarinToPinyin('石头'), 'shí tou');
  assert.equal(await mandarinToPinyin('去过'), 'qù guo');
});

// ---------------------------------------------------------------------------
// 3. Erhuayin (Word-Aware Auto vs Off & Beijing Rhotacization Phonology)
// ---------------------------------------------------------------------------

test('Erhuayin merges 花儿/玩儿/字儿/一点儿 while preserving 儿童/儿子/而且/女儿/婴儿', async () => {
  const huaer = await convertMandarinText('花儿', { erhua: 'auto' });
  assert.equal(huaer.pinyinText, 'huār');
  assert.equal(huaer.ipaText, 'xua˞˥˥');
  assert.equal(huaer.syllables.length, 1);

  const waner = await convertMandarinText('玩儿', { erhua: 'auto' });
  assert.equal(waner.pinyinText, 'wánr');
  assert.equal(waner.ipaText, 'wa˞˧˥');

  const zier = await convertMandarinText('字儿', { erhua: 'auto' });
  assert.equal(zier.pinyinText, 'zìr');
  assert.equal(zier.ipaText, 'tsə˞˥˩');

  const yidianr = await convertMandarinText('一点儿', { erhua: 'auto' });
  assert.equal(yidianr.pinyinText, 'yì diǎnr');
  assert.equal(yidianr.ipaText, 'i˥˩ tia˞˨˩˦');

  // Nasalized rhotic (-ŋ + r) and high front vowel (i/y + r)
  const sinOpts = buildIpaOptionsFromConfig({ erhua: 'auto' });
  assert.equal(pinyinSyllableToIpa('fang2r', sinOpts), 'fa\u0303˞˧˥');
  assert.equal(pinyinSyllableToIpa('ji1r', sinOpts), 'tɕiə˞˥˥');
  assert.equal(pinyinSyllableToIpa('yu2r', sinOpts), 'yə˞˧˥');

  // Non-erhua words MUST keep 儿 as independent syllable
  const ertong = await convertMandarinText('儿童');
  assert.equal(ertong.pinyinText, 'ér tóng');
  assert.equal(ertong.syllables.length, 2);

  const erzi = await convertMandarinText('儿子');
  assert.equal(erzi.pinyinText, 'ér zi');
  assert.equal(erzi.syllables.length, 2);

  assert.equal(await mandarinToPinyin('而且'), 'ér qiě');

  const nver = await convertMandarinText('女儿');
  assert.equal(nver.pinyinText, 'nǚ ér');
  assert.equal(nver.syllables.length, 2);

  const yinger = await convertMandarinText('婴儿');
  assert.equal(yinger.pinyinText, 'yīng ér');
  assert.equal(yinger.syllables.length, 2);

  // erhua: 'off' keeps 花儿 as two syllables
  const huaerOff = await convertMandarinText('花儿', { erhua: 'off' });
  assert.equal(huaerOff.pinyinText, 'huā ér');
  assert.equal(huaerOff.ipaText, 'xua˥˥ ɚ˧˥');
});

// ---------------------------------------------------------------------------
// 4. All 3 IPA Presets, Granular Overrides, Tone Notations & Pinyin Formats
// ---------------------------------------------------------------------------

test('Sinological preset matches TGrid 04_fieldwork_carrier_ipa.TextGrid ground truth', async () => {
  const res = await convertMandarinText('我说妈这个词。', { ipaPreset: 'sinological' });
  assert.equal(res.pinyinText, 'wǒ shuō mā zhè ge cí');
  assert.equal(res.ipaText, 'wo˨˩˦ ʂuo˥˥ ma˥˥ ʈʂɤ˥˩ kə tsʰɿ˧˥');

  const opts = buildIpaOptionsFromConfig({ ipaPreset: 'sinological' });
  assert.equal(pinyinSyllableToIpa('ci2', opts), 'tsʰɿ˧˥');
  assert.equal(pinyinSyllableToIpa('zhe4', opts), 'ʈʂɤ˥˩');
  assert.equal(pinyinSyllableToIpa('shuo1', opts), 'ʂuo˥˥');
  assert.equal(pinyinSyllableToIpa('ge0', opts), 'kə');
  assert.equal(pinyinSyllableToIpa('pa4', opts), 'pʰa˥˩');
  assert.equal(pinyinSyllableToIpa('ca1', opts), 'tsʰa˥˥');
});

test('Broad and Strict IPA presets + granular overrides + zero-initial + tone notations', async () => {
  // Broad preset
  const broadOpts = buildIpaOptionsFromConfig({ ipaPreset: 'broad' });
  assert.equal(pinyinSyllableToIpa('ci2', broadOpts), 'tsʰɹ\u0329˧˥');
  assert.equal(pinyinSyllableToIpa('zhi1', broadOpts), 'tʂɻ\u0329˥˥');
  assert.equal(pinyinSyllableToIpa('ri4', broadOpts), 'ɻ\u0329˥˩');
  assert.equal(pinyinSyllableToIpa('bo1', broadOpts), 'po˥˥');
  assert.equal(pinyinSyllableToIpa('tian1', broadOpts), 'tʰian˥˥');

  // Strict preset (tie-bars, strict fricative apical, narrow vowels, tone-conditioned -iu/-ui/-un)
  const strictOpts = buildIpaOptionsFromConfig({ ipaPreset: 'strict' });
  assert.equal(pinyinSyllableToIpa('ci2', strictOpts), 't\u0361sʰz\u0329˧˥');
  assert.equal(pinyinSyllableToIpa('zhi1', strictOpts), 'ʈ\u0361ʂʐ\u0329˥˥');
  assert.equal(pinyinSyllableToIpa('tang2', strictOpts), 'tʰɑŋ˧˥');
  assert.equal(pinyinSyllableToIpa('dong1', strictOpts), 'tʊŋ˥˥');
  assert.equal(pinyinSyllableToIpa('bo1', strictOpts), 'puɔ˥˥');
  assert.equal(pinyinSyllableToIpa('jiu1', strictOpts), 't\u0361ɕiu˥˥');
  assert.equal(pinyinSyllableToIpa('jiu3', strictOpts), 't\u0361ɕioʊ˨˩˦');
  assert.equal(pinyinSyllableToIpa('shui2', strictOpts), 'ʂui˧˥');
  assert.equal(pinyinSyllableToIpa('shui3', strictOpts), 'ʂueɪ˨˩˦');
  assert.equal(pinyinSyllableToIpa('chun1', strictOpts), 'ʈ\u0361ʂʰun˥˥');
  assert.equal(pinyinSyllableToIpa('chun3', strictOpts), 'ʈ\u0361ʂʰuən˨˩˦');

  // Sentence-level switching across all 3 presets via mandarinToIpa
  assert.equal(await mandarinToIpa('支持', { ipaPreset: 'sinological' }), 'ʈʂʅ˥˥ ʈʂʰʅ˧˥');
  assert.equal(await mandarinToIpa('支持', { ipaPreset: 'broad' }), 'tʂɻ\u0329˥˥ tʂʰɻ\u0329˧˥');
  assert.equal(await mandarinToIpa('支持', { ipaPreset: 'strict' }), 'ʈ\u0361ʂʐ\u0329˥˥ ʈ\u0361ʂʰʐ\u0329˧˥');
  assert.equal(await mandarinToIpa('知识', { ipaPreset: 'sinological' }), 'ʈʂʅ˥˥ ʂʅ');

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
  assert.equal(formatIpaTone(3, 'superscript', 'none', true), '²¹');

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
    const opts = buildIpaOptionsFromConfig({ ipaPreset: preset });
    for (const syl of fullInventory) {
      const parsed = parsePinyinSyllable(`${syl}1`);
      assert.equal(parsed.isValid, true, `Expected valid Mandarin syllable: ${syl}`);
      const ipa = pinyinSyllableToIpa(parsed, opts);
      assert.ok(ipa.length > 0, `Expected non-empty IPA for ${syl} (${preset})`);
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Neutral-Tone Unaspirated Obstruent Voicing (voicingInNeutral)
// ---------------------------------------------------------------------------

test('voicingInNeutral defaults to false and voices only unaspirated b/d/g/j/z/zh in neutral tone across tieBar/retroflex/scriptG combinations', async () => {
  assert.equal(DEFAULT_MANDARIN_CONFIG.neutralTone.voicingInNeutral, false);
  assert.equal(createDefaultMandarinConfig().neutralTone.voicingInNeutral, false);

  // 1. Default (voicingInNeutral: false) keeps voiceless unaspirated initials even on tone 0
  const defaultOpts = buildIpaOptionsFromConfig();
  assert.equal(pinyinSyllableToIpa('ba0', defaultOpts), 'pɐ');
  assert.equal(pinyinSyllableToIpa('de0', defaultOpts), 'tə');
  assert.equal(pinyinSyllableToIpa('ge0', defaultOpts), 'kə');
  assert.equal(pinyinSyllableToIpa('ji0', defaultOpts), 'tɕi');
  assert.equal(pinyinSyllableToIpa('zi0', defaultOpts), 'tsɿ');
  assert.equal(pinyinSyllableToIpa('zhe0', defaultOpts), 'ʈʂə');

  // 2. Sinological + voicingInNeutral: true (retroflex: ʈʂ, tieBar: false, scriptG: true)
  const sinVoiced = buildIpaOptionsFromConfig({
    ipaPreset: 'sinological',
    neutralTone: { voicingInNeutral: true }
  });
  assert.equal(pinyinSyllableToIpa('ba0', sinVoiced), 'bɐ');
  assert.equal(pinyinSyllableToIpa('de0', sinVoiced), 'də');
  assert.equal(pinyinSyllableToIpa('ge0', sinVoiced), 'ɡə'); // U+0261 script ɡ
  assert.equal(pinyinSyllableToIpa('ji0', sinVoiced), 'dʑi');
  assert.equal(pinyinSyllableToIpa('zi0', sinVoiced), 'dzɿ');
  assert.equal(pinyinSyllableToIpa('zhe0', sinVoiced), 'ɖʐə');
  assert.equal(pinyinSyllableToIpa('zhi0', sinVoiced), 'ɖʐʅ');

  // 3. Broad + voicingInNeutral: true (retroflex: tʂ -> dʐ, tieBar: false, scriptG: false -> ASCII g)
  const broadVoiced = buildIpaOptionsFromConfig({
    ipaPreset: 'broad',
    neutralTone: { voicingInNeutral: true }
  });
  assert.equal(pinyinSyllableToIpa('ba0', broadVoiced), 'bɐ');
  assert.equal(pinyinSyllableToIpa('de0', broadVoiced), 'də');
  assert.equal(pinyinSyllableToIpa('ge0', broadVoiced), 'gə'); // U+0067 ASCII g
  assert.equal(pinyinSyllableToIpa('ji0', broadVoiced), 'dʑi');
  assert.equal(pinyinSyllableToIpa('zi0', broadVoiced), 'dzɹ\u0329');
  assert.equal(pinyinSyllableToIpa('zhe0', broadVoiced), 'dʐə');
  assert.equal(pinyinSyllableToIpa('zhi0', broadVoiced), 'dʐɻ\u0329');

  // 4. Strict + voicingInNeutral: true (retroflex: ʈʂ -> ɖ͡ʐ, tieBar: true, scriptG: true)
  const strictVoiced = buildIpaOptionsFromConfig({
    ipaPreset: 'strict',
    neutralTone: { voicingInNeutral: true }
  });
  assert.equal(pinyinSyllableToIpa('ba0', strictVoiced), 'bɐ');
  assert.equal(pinyinSyllableToIpa('de0', strictVoiced), 'də');
  assert.equal(pinyinSyllableToIpa('ge0', strictVoiced), 'ɡə');
  assert.equal(pinyinSyllableToIpa('ji0', strictVoiced), 'd\u0361ʑi');
  assert.equal(pinyinSyllableToIpa('zi0', strictVoiced), 'd\u0361zz\u0329');
  assert.equal(pinyinSyllableToIpa('zhe0', strictVoiced), 'ɖ\u0361ʐə');
  assert.equal(pinyinSyllableToIpa('zhi0', strictVoiced), 'ɖ\u0361ʐʐ\u0329');

  // 5. Fourth combination: retroflex: 'tʂ' + tieBar: true + scriptG: false -> d͡ʐ & ASCII g
  const alveolarTieVoiced = buildIpaOptionsFromConfig({
    ipaPreset: 'broad',
    neutralTone: { voicingInNeutral: true },
    ipaGranular: { retroflex: 'tʂ', tieBar: true, scriptG: false }
  });
  assert.equal(pinyinSyllableToIpa('ge0', alveolarTieVoiced), 'gə');
  assert.equal(pinyinSyllableToIpa('ji0', alveolarTieVoiced), 'd\u0361ʑi');
  assert.equal(pinyinSyllableToIpa('za0', alveolarTieVoiced), 'd\u0361zɐ');
  assert.equal(pinyinSyllableToIpa('zhe0', alveolarTieVoiced), 'd\u0361ʐə');

  // 6. Aspirated voiceless p/t/k/q/c/ch MUST remain voiceless aspirated even in tone 0
  assert.equal(pinyinSyllableToIpa('pa0', sinVoiced), 'pʰɐ');
  assert.equal(pinyinSyllableToIpa('ta0', sinVoiced), 'tʰɐ');
  assert.equal(pinyinSyllableToIpa('ka0', sinVoiced), 'kʰɐ');
  assert.equal(pinyinSyllableToIpa('qi0', sinVoiced), 'tɕʰi');
  assert.equal(pinyinSyllableToIpa('ci0', sinVoiced), 'tsʰɿ');
  assert.equal(pinyinSyllableToIpa('chi0', sinVoiced), 'ʈʂʰʅ');

  assert.equal(pinyinSyllableToIpa('qi0', strictVoiced), 't\u0361ɕʰi');
  assert.equal(pinyinSyllableToIpa('ci0', strictVoiced), 't\u0361sʰz\u0329');
  assert.equal(pinyinSyllableToIpa('chi0', strictVoiced), 'ʈ\u0361ʂʰʐ\u0329');

  // 7. Full tones (T1-T4) on b/d/g/j/z/zh MUST remain voiceless unaspirated
  assert.equal(pinyinSyllableToIpa('ba1', sinVoiced), 'pa˥˥');
  assert.equal(pinyinSyllableToIpa('da2', sinVoiced), 'ta˧˥');
  assert.equal(pinyinSyllableToIpa('ge4', sinVoiced), 'kɤ˥˩');
  assert.equal(pinyinSyllableToIpa('ji3', sinVoiced), 'tɕi˨˩˦');
  assert.equal(pinyinSyllableToIpa('zi4', sinVoiced), 'tsɿ˥˩');
  assert.equal(pinyinSyllableToIpa('zhe4', sinVoiced), 'ʈʂɤ˥˩');

  // 8. End-to-end Hanzi phrases with neutral-tone lenition
  assert.equal(
    await mandarinToIpa('爸爸看着我的桌子，这个姐姐好吧。', {
      ipaPreset: 'sinological',
      neutralTone: { voicingInNeutral: true }
    }),
    'pa˥˩ bɐ kʰan˥˩ ɖʐə wo˨˩˦ də ʈʂuo˥˥ dzɿ ʈʂɤ˥˩ ɡə tɕiɛ˨˩˦ dʑiɛ xau˨˩˦ bɐ'
  );
});

// ---------------------------------------------------------------------------
// 6. Zero-Dependency ./pinyin Subpath & convertPinyinSequence
// ---------------------------------------------------------------------------

test('./pinyin subpath has zero pinyin-pro dependency and handles multi-syllable sandhi, apostrophes, erhua & presets', () => {
  // Verify dist/pinyin.js and its entire local import graph never touch pinyin-pro
  for (const rel of ['types.js', 'ipaRules.js', 'sandhi.js', 'pinyin.js']) {
    const code = readFileSync(new URL(`../dist/${rel}`, import.meta.url), 'utf8');
    assert.equal(/import\s*\(\s*['"]pinyin-pro['"]\s*\)/.test(code), false, `${rel} must not import pinyin-pro`);
    assert.equal(/from\s+['"]pinyin-pro['"]/.test(code), false, `${rel} must not statically import pinyin-pro`);
  }

  // Basic 2-syllable T3 sandhi (tone marks & tone digits)
  const nh1 = pinyinSubpath.convertPinyinSequence('nǐ hǎo');
  assert.equal(nh1.pinyinText, 'ní hǎo');
  assert.equal(nh1.ipaText, 'ni˧˥ xau˨˩˦');

  const nh2 = pinyinSubpath.convertPinyinSequence('ni3 hao3');
  assert.equal(nh2.pinyinText, 'ní hǎo');
  assert.equal(nh2.ipaText, 'ni˧˥ xau˨˩˦');

  // 3-syllable T3 prosodic word grouping via Pinyin orthography spacing: 2+1 vs 1+2
  assert.equal(
    pinyinSubpath.convertPinyinSequence('zhǎnlǎn guǎn').pinyinText,
    'zhán lán guǎn'
  );
  assert.equal(
    pinyinSubpath.convertPinyinSequence('zhǐ lǎohǔ').pinyinText,
    'zhǐ láo hǔ'
  );
  assert.equal(
    pinyinSubpath.convertPinyinSequence('xiǎo zhǎnlǎn guǎn').pinyinText,
    'xiǎo zhán lán guǎn'
  );

  // Half-third tone in pure Pinyin mode
  assert.equal(
    pinyinSubpath.pinyinToIpa('wǒ shuō', { sandhi: { halfThirdTone: true } }),
    'wo˨˩ ʂuo˥˥'
  );

  // Apostrophe-separated syllables vs erhua "'r"
  const xian = pinyinSubpath.convertPinyinSequence("xī'ān");
  assert.equal(xian.pinyinText, 'xī ān');
  assert.equal(xian.ipaText, 'ɕi˥˥ an˥˥');

  const piao = pinyinSubpath.convertPinyinSequence("pí'ǎo");
  assert.equal(piao.pinyinText, 'pí ǎo');
  assert.equal(piao.syllables.length, 2);

  const eer = pinyinSubpath.convertPinyinSequence("fēi é'r", { ipaPreset: 'strict' });
  assert.equal(eer.pinyinText, "fēi é'r");
  assert.equal(eer.ipaText, 'feɪ˥˥ ɤ˞˧˥');

  const dianr = pinyinSubpath.convertPinyinSequence('yì diǎnr');
  assert.equal(dianr.pinyinText, 'yì diǎnr');
  assert.equal(dianr.ipaText, 'i˥˩ tia˞˨˩˦');

  // Connected multi-syllable Pinyin words + voicingInNeutral + 3 presets
  assert.equal(
    pinyinToIpa('zhuōzi', { ipaPreset: 'sinological', neutralTone: { voicingInNeutral: true } }),
    'ʈʂuo˥˥ dzɿ'
  );
  assert.equal(
    pinyinToIpa('zhuōzi', { ipaPreset: 'broad', neutralTone: { voicingInNeutral: true } }),
    'tʂuo˥˥ dzɹ\u0329'
  );
  assert.equal(
    pinyinToIpa('zhuōzi', { ipaPreset: 'strict', neutralTone: { voicingInNeutral: true } }),
    'ʈ\u0361ʂuɔ˥˥ d\u0361zz\u0329'
  );

  // Domain break on newline / double space prevents cross-clause T3 sandhi
  assert.equal(pinyinSubpath.convertPinyinSequence('nǐ\nhǎo').pinyinText, 'nǐ hǎo');
  assert.equal(pinyinSubpath.convertPinyinSequence('mǎi  mǎ').pinyinText, 'mǎi mǎ');

  // Homophone safety without Hanzi: yi1 / bu4 in words like 医生 (yī shēng), 部队 (bù duì), 第一 (dì yī) are not falsely mutated
  assert.equal(pinyinSubpath.convertPinyinSequence('yī shēng').pinyinText, 'yī shēng');
  assert.equal(pinyinSubpath.convertPinyinSequence('bù duì').pinyinText, 'bù duì');
  assert.equal(pinyinSubpath.convertPinyinSequence('dì yī míng').pinyinText, 'dì yī míng');
});

// ---------------------------------------------------------------------------
// 7. Non-Hanzi Handling, Mixed Text & Linguistic Regression Tests
// ---------------------------------------------------------------------------

test('Handles silence tags, digits, explicit tone overrides, Latin, erhua & mixed text', async () => {
  assert.equal(isWholeSilenceTag('sil'), true);
  assert.equal(isWholeSilenceTag('<pau>'), true);
  assert.equal(isWholeSilenceTag('你好'), false);

  for (const tag of ['sil', 'sp', '<pau>', '[sigh]']) {
    const res = await convertMandarinText(tag);
    assert.equal(res.pinyinText, tag);
    assert.equal(res.ipaText, tag);
  }
  const emptyRes = await convertMandarinText('   ');
  assert.equal(emptyRes.pinyinText, '');
  assert.equal(emptyRes.ipaText, '');

  // Digits verbalized vs kept
  assert.equal(await mandarinToPinyin('第1声'), 'dì yī shēng');
  assert.equal(await mandarinToPinyin('2026年'), 'èr líng èr liù nián');
  assert.equal(await mandarinToPinyin('3.14'), 'sān diǎn yī sì');
  assert.equal(await mandarinToPinyin('007'), 'líng líng qī');
  assert.equal(
    await mandarinToPinyin('第1声 2026年', { digitMode: 'keep' }),
    'dì 1 shēng 2026 nián'
  );

  // Explicit inline tone overrides: Chao tone letters on Hanzi (妈˥˥) & numeric tone on Latin Pinyin (ma35, lv4, ni214)
  const toneOvRes = await convertMandarinText('ma35 妈˥˥ lv4 ni214');
  assert.equal(toneOvRes.pinyinText, 'má mā lǜ nǐ');
  assert.equal(toneOvRes.ipaText, 'ma˧˥ ma˥˥ ly˥˩ ni˨˩˦');

  // Mixed Hanzi + erhua + inline silence + Latin + Pinyin + Punctuation
  const mixed = await convertMandarinText('我去北门儿 <pau> 测F0和ma3！', {
    punctuationMode: 'attach-prev'
  });
  assert.equal(mixed.pinyinText, 'wǒ qù běi ménr <pau> cè F0 hé mǎ！');
  assert.equal(mixed.ipaText, 'wo˨˩˦ tɕʰy˥˩ pei˨˩˦ mə˞˧˥ <pau> tsʰɤ˥˩ F0 xɤ˧˥ ma˨˩˦！');

  // Latin passthrough vs skip in IPA
  const latinKeep = await convertMandarinText('测F0和VOT');
  assert.equal(latinKeep.pinyinText, 'cè F0 hé VOT');
  assert.equal(latinKeep.ipaText, 'tsʰɤ˥˩ F0 xɤ˧˥ VOT');

  const latinSkip = await convertMandarinText('测F0和VOT', { latinInIpa: 'skip' });
  assert.equal(latinSkip.pinyinText, 'cè F0 hé VOT');
  assert.equal(latinSkip.ipaText, 'tsʰɤ˥˩ xɤ˧˥');

  // Punctuation modes: ignore / attach-prev / keep
  assert.equal(await mandarinToPinyin('你好，世界。', { punctuationMode: 'ignore' }), 'ní hǎo shì jiè');
  assert.equal(await mandarinToPinyin('你好，世界。', { punctuationMode: 'attach-prev' }), 'ní hǎo， shì jiè。');
  assert.equal(await mandarinToPinyin('你好，世界。', { punctuationMode: 'keep' }), 'ní hǎo ， shì jiè 。');
});

test('Subject+不+Verb stays full/T2 while genuine V-不-C potential complements neutralize', async () => {
  assert.equal(await mandarinToPinyin('他不来'), 'tā bù lái');
  assert.equal(await mandarinToPinyin('我不去'), 'wǒ bú qù');
  assert.equal(await mandarinToPinyin('天不好'), 'tiān bù hǎo');
  assert.equal(await mandarinToPinyin('门不开'), 'mén bù kāi');
  assert.equal(await mandarinToPinyin('话不多'), 'huà bù duō');

  assert.equal(await mandarinToPinyin('看不见'), 'kàn bu jiàn');
  assert.equal(await mandarinToPinyin('听不懂'), 'tīng bu dǒng');
  assert.equal(await mandarinToPinyin('来不及'), 'lái bu jí');
  assert.equal(await mandarinToPinyin('受不了'), 'shòu bu liǎo');
  assert.equal(await mandarinToPinyin('说不清'), 'shuō bu qīng');
  assert.equal(await mandarinToPinyin('做不到'), 'zuò bu dào');
});

test('Lexical 得/吧 retain full tones and 一两个/一两天 apply 一 sandhi', async () => {
  assert.equal(await mandarinToPinyin('获得'), 'huò dé');
  assert.equal(await mandarinToPinyin('取得'), 'qǔ dé');
  assert.equal(await mandarinToPinyin('难得'), 'nán dé');
  assert.equal(await mandarinToPinyin('心得'), 'xīn dé');
  assert.equal(await mandarinToPinyin('酒吧'), 'jiǔ bā');
  assert.equal(await mandarinToPinyin('网吧'), 'wǎng bā');

  assert.equal(await mandarinToPinyin('好吧'), 'hǎo ba');
  assert.equal(await mandarinToPinyin('走得快'), 'zǒu de kuài');
  assert.equal(await mandarinToPinyin('觉得'), 'jué de');

  assert.equal(await mandarinToPinyin('一两个'), 'yì liǎng gè');
  assert.equal(await mandarinToPinyin('一两天'), 'yì liǎng tiān');
  assert.equal(await mandarinToPinyin('一二三'), 'yī èr sān');
});

test('er+erhua maps to ɚ˞ and neutral ya/wa reduce to jɐ/wɐ', async () => {
  const opts = buildIpaOptionsFromConfig();
  assert.equal(pinyinSyllableToIpa('er2r', opts), 'ɚ˞˧˥');

  const haoya = await convertMandarinText('好呀');
  assert.equal(haoya.pinyinText, 'hǎo ya');
  assert.equal(haoya.ipaText, 'xau˨˩˦ jɐ');

  const haowa = await convertMandarinText('好哇');
  assert.equal(haowa.pinyinText, 'hǎo wa');
  assert.equal(haowa.ipaText, 'xau˨˩˦ wɐ');
});

test('customDict suppresses polyphone warnings, supports 2-char erhua, and reports syntax errors', async () => {
  const cfg = {
    erhua: 'off',
    customDict: {
      银行: 'yín háng',
      花儿: 'huār'
    }
  };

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

test('Digits following ordinary Hanzi are NEVER swallowed as tone overrides', async () => {
  assert.equal(await mandarinToPinyin('买了3本书', { digitMode: 'verbalize' }), 'mǎi le sān běn shū');
  assert.equal(await mandarinToPinyin('今年21岁', { digitMode: 'verbalize' }), 'jīn nián èr shí yī suì');
  assert.equal(await mandarinToPinyin('老张51岁', { digitMode: 'verbalize' }), 'lǎo zhāng wǔ shí yī suì');
  assert.equal(await mandarinToPinyin('北京35度', { digitMode: 'verbalize' }), 'běi jīng sān shí wǔ dù');
  assert.equal(await mandarinToPinyin('图3', { digitMode: 'verbalize' }), 'tú sān');
  assert.equal(await mandarinToPinyin('通道1', { digitMode: 'verbalize' }), 'tōng dào yī');

  assert.equal(await mandarinToPinyin('买了3本书', { digitMode: 'keep' }), 'mǎi le 3 běn shū');
  assert.equal(await mandarinToPinyin('今年21岁', { digitMode: 'keep' }), 'jīn nián 21 suì');
  assert.equal(await mandarinToPinyin('老张51岁', { digitMode: 'keep' }), 'lǎo zhāng 51 suì');
  assert.equal(await mandarinToPinyin('北京35度', { digitMode: 'keep' }), 'běi jīng 35 dù');
  assert.equal(await mandarinToPinyin('图3', { digitMode: 'keep' }), 'tú 3');
  assert.equal(await mandarinToPinyin('通道1', { digitMode: 'keep' }), 'tōng dào 1');

  const latPinyin = await convertMandarinText('ma3 lv4 ni214', { digitMode: 'keep' });
  assert.equal(latPinyin.pinyinText, 'mǎ lǜ nǐ');
  assert.equal(latPinyin.ipaText, 'ma˨˩˦ ly˥˩ ni˨˩˦');
});

test('Zero-initial e+erhua (鹅儿/飞蛾儿) outputs ɤ˞˧˥ and ri avoids double consonant in strict modes', async () => {
  const eer = await convertMandarinText('鹅儿', { ipaPreset: 'strict', erhua: 'auto' });
  assert.equal(eer.pinyinText, "é'r");
  assert.equal(eer.ipaText, 'ɤ˞˧˥');

  const feieer = await convertMandarinText('飞蛾儿', { ipaPreset: 'strict', erhua: 'auto' });
  assert.equal(feieer.pinyinText, "fēi é'r");
  assert.equal(feieer.ipaText, 'feɪ˥˥ ɤ˞˧˥');

  const strictOpts = buildIpaOptionsFromConfig({ ipaPreset: 'strict' });
  assert.equal(pinyinSyllableToIpa('ri4', strictOpts), 'ʐ\u0329˥˩');

  const broadOpts = buildIpaOptionsFromConfig({ ipaPreset: 'broad' });
  assert.equal(pinyinSyllableToIpa('ri4', broadOpts), 'ɻ\u0329˥˩');

  const mixedOpts = buildIpaOptionsFromConfig({
    ipaPreset: 'strict',
    ipaGranular: { rInitial: 'ɻ', apicalVowel: 'strict-fricative' }
  });
  assert.equal(pinyinSyllableToIpa('ri4', mixedOpts), 'ʐ\u0329˥˩');
});

test('Advanced sandhi: 小展览馆 (1+[2]+1), 水很冷 (degree adv 1+2), 一不对 (bu before yi), and newline domain break', async () => {
  assert.equal(await mandarinToPinyin('小展览馆'), 'xiǎo zhán lán guǎn');

  const shl = await convertMandarinText('水很冷', { sandhi: { halfThirdTone: true } });
  assert.equal(shl.pinyinText, 'shuǐ hén lěng');
  assert.equal(shl.ipaText, 'ʂuei˨˩ xən˧˥ ləŋ˨˩˦');

  assert.equal(await mandarinToPinyin('酒很美'), 'jiǔ hén měi');
  assert.equal(await mandarinToPinyin('雨很小'), 'yǔ hén xiǎo');

  assert.equal(await mandarinToPinyin('一不对'), 'yì bú duì');
  assert.equal(await mandarinToPinyin('一不去'), 'yì bú qù');

  assert.equal(await mandarinToPinyin('你\n好'), 'nǐ hǎo');
  assert.equal(await mandarinToPinyin('买\n马'), 'mǎi mǎ');
  assert.equal(await mandarinToPinyin('买  马'), 'mǎi mǎ');
});

test('loadPinyinPro resolves when installed and throws clear actionable message when pinyin-pro is absent', async () => {
  const mod = await loadPinyinPro();
  assert.equal(typeof mod.pinyin, 'function');
  assert.equal(typeof mod.segment, 'function');

  // Copy dist/ into an isolated temp directory outside packages/node_modules so pinyin-pro cannot resolve
  const isoDir = mkdtempSync(join(tmpdir(), 'mandarin-ipa-no-peer-'));
  try {
    cpSync(fileURLToPath(new URL('../dist', import.meta.url)), join(isoDir, 'dist'), { recursive: true });
    cpSync(fileURLToPath(new URL('../package.json', import.meta.url)), join(isoDir, 'package.json'));
    const script = `
      import { pinyinToIpa } from './dist/pinyin.js';
      import { mandarinToIpa } from './dist/index.js';
      if (pinyinToIpa('nǐ hǎo') !== 'ni˧˥ xau˨˩˦') {
        throw new Error('Zero-dep ./pinyin failed without pinyin-pro');
      }
      let caught = null;
      try {
        await mandarinToIpa('你好');
      } catch (err) {
        caught = err;
      }
      if (!caught || !String(caught.message).includes('pinyin-pro')) {
        throw new Error('Expected clear missing pinyin-pro error, got: ' + caught);
      }
      console.log('ISOLATION_OK');
    `;
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: isoDir,
      encoding: 'utf8'
    });
    assert.match(stdout, /ISOLATION_OK/);
  } finally {
    rmSync(isoDir, { recursive: true, force: true });
  }
});
