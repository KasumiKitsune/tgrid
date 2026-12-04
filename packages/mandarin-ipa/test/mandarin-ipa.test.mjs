import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  applyMandarinSandhi,
  convertMandarinText,
  convertPinyinSequence,
  countPinyinToneDiacritics,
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

test('er+erhua maps to single-rhotic ɚ/ɑɻ and neutral ya/wa reduce to jɐ/wɐ', async () => {
  const opts = buildIpaOptionsFromConfig();
  assert.equal(pinyinSyllableToIpa('er2r', opts), 'ɚ˧˥');
  assert.equal(pinyinSyllableToIpa('er2r', buildIpaOptionsFromConfig({ ipaPreset: 'strict' })), 'ɑɻ˧˥');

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

// ---------------------------------------------------------------------------
// 8. Audit Regression Suite (Phonotactics, Mixed Pinyin, Sandhi, Reduplication, IPA, Robustness)
// ---------------------------------------------------------------------------

test('Strict phonotactics fix connected -n/-ng + y/w Pinyin, reject English/illegal syllables, and emit exact offsets', () => {
  const connectedCases = [
    ['hànyǔ', 'hàn yǔ', 'xan˥˩ y˨˩˦'],
    ['pīnyīn', 'pīn yīn', 'pʰin˥˥ in˥˥'],
    ['hànyǔpīnyīn', 'hàn yǔ pīn yīn', 'xan˥˩ y˨˩˦ pʰin˥˥ in˥˥'],
    ['yīngyǔ', 'yīng yǔ', 'iŋ˥˥ y˨˩˦'],
    ['shēngyīn', 'shēng yīn', 'ʂəŋ˥˥ in˥˥'],
    ['péngyou', 'péng you', 'pʰəŋ˧˥ jou'],
    ['diànyǐng', 'diàn yǐng', 'tiɛn˥˩ iŋ˨˩˦'],
    ['xīnwén', 'xīn wén', 'ɕin˥˥ wən˧˥'],
    ['yīnwèi', 'yīn wèi', 'in˥˥ wei˥˩'],
    ['shàngwǔ', 'shàng wǔ', 'ʂaŋ˥˩ u˨˩˦'],
    ['fānyì', 'fān yì', 'fan˥˥ i˥˩'],
    ['guānyú', 'guān yú', 'kuan˥˥ y˧˥'],
    ['chángyòng', 'cháng yòng', 'ʈʂʰaŋ˧˥ ɥuŋ˥˩'],
    ['nánwàng', 'nán wàng', 'nan˧˥ waŋ˥˩'],
    ["fēié'r", "fēi é'r", 'fei˥˥ ɤ˞˧˥'],
    ['báié', 'bái é', 'pai˧˥ ɤ˧˥'],
    ['hǎiōu', 'hǎi ōu', 'xai˨˩˦ ou˥˥'],
    ['kǒuàn', 'kǒu àn', 'kʰou˨˩˦ an˥˩']
  ];
  for (const [input, expPy, expIpa] of connectedCases) {
    const res = convertPinyinSequence(input);
    assert.equal(res.pinyinText, expPy, `pinyinText for ${input}`);
    assert.equal(res.ipaText, expIpa, `ipaText for ${input}`);
  }

  // Illegal initial+final combinations and stray quotes/erhua interjections are rejected
  for (const bogus of [
    'nyin', 'nyu', 'nwei', 'gwu', 'kyin', 'two', 'swan', 'ryan', 'fyi', 'bya',
    'fi', 'gi', 'ki', 'hi', 'tia', 'ber1r', 'i1', 'u1', 'v1', 'in1', 'ing1',
    'ong1', 'ie1', 'iou1', 'ian1', 'uan1', "'''a'''", 'mr', 'nr', 'hmr', 'ngr', 'êr'
  ]) {
    assert.equal(parsePinyinSyllable(bogus).isValid, false, `Expected invalid syllable: ${bogus}`);
  }

  // Common English words pass through as kind: 'latin'
  for (const word of [
    'Mr', 'hi', 'no', 'go', 'do', 'to', 'so', 'be', 'two', 'swan', 'bye',
    'in', 'am', 'him', 'ham', 'king', 'ring', 'sing', 'going', 'doing', 'being'
  ]) {
    const res = convertPinyinSequence(word);
    assert.equal(res.syllables.length, 1, `Expected single token for ${word}`);
    assert.equal(res.syllables[0].kind, 'latin', `Expected latin passthrough for ${word}`);
  }

  // Exact per-syllable offsets on split connected & apostrophe words
  const xian = convertPinyinSequence("xī'ān");
  assert.deepEqual(
    xian.syllables.map((s) => [s.sourceCharStart, s.sourceCharEnd]),
    [[0, 2], [3, 5]]
  );
  const zhongguo = convertPinyinSequence('zhōngguó');
  assert.deepEqual(
    zhongguo.syllables.map((s) => [s.sourceCharStart, s.sourceCharEnd]),
    [[0, 5], [5, 8]]
  );
});

test('Uppercase diacritic, NFD, typographic, colon-umlaut, erhua-apostrophe, interjection & conflicting-tone Pinyin', () => {
  const seqCases = [
    ['Ānhuī', 'ān huī'],
    ['Ài qíng', 'ài qíng'],
    ['Èr shí', 'èr shí'],
    ['Ér tóng', 'ér tóng'],
    ['NǏ HǍO', 'ní hǎo'],
    ['BĚIJĪNG', 'běi jīng'],
    ["XĪ'ĀN", 'xī ān'],
    ['LǙ', 'lǚ'],
    ['Ê', 'ê'],
    ['Ế', 'ế'],
    ['mā má mǎ mà'.normalize('NFD'), 'mā má mǎ mà'],
    ['lǜ nǚ'.normalize('NFD'), 'lǜ nǚ'],
    ['ế'.normalize('NFD'), 'ế'],
    ['lu\u0304\u0308', 'lǖ'],
    ['nĭ hăo', 'ní hǎo'],
    ['ｎｉ３　ｈａｏ３', 'ní hǎo'],
    ['nu:', 'nü'],
    ['lu:', 'lü'],
    ['nu:, lu:.', 'nü lü'],
    ['shuō:nǐ hǎo', 'shuō ní hǎo'],
    ['shu:yì', 'shu yì'],
    ["é'r-men", "é'r men"],
    ["yi1dian3'rde", 'yī diǎnr de'],
    ['é\u2019r', "é'r"],
    ["zhuang'r214ma1", 'zhuǎngr mā'],
    ['hua˥˥r', 'huār'],
    ['hua214r', 'huǎr']
  ];
  for (const [input, expected] of seqCases) {
    assert.equal(convertPinyinSequence(input).pinyinText, expected, `convertPinyinSequence(${JSON.stringify(input)})`);
  }

  // Interjection combining diacritics & tone-marks roundtrips
  assert.equal(parsePinyinSyllable('m\u0300').tone, 4);
  assert.equal(parsePinyinSyllable('m\u0304').tone, 1);
  assert.equal(parsePinyinSyllable('m\u030c').tone, 3);
  assert.equal(parsePinyinSyllable('n\u0304').tone, 1);
  assert.equal(parsePinyinSyllable('hm\u0300').tone, 4);
  assert.equal(countPinyinToneDiacritics('m\u0300'), 1);
  for (const syl of ['m1', 'm3', 'm4', 'n1', 'ng1', 'hm4', 'hng1']) {
    const parsed = parsePinyinSyllable(syl);
    const formatted = formatPinyinSyllable(parsed, 'tone-marks');
    const reparsed = parsePinyinSyllable(formatted);
    assert.equal(reparsed.isValid, true, `Roundtrip valid for ${syl}`);
    assert.equal(reparsed.tone, parsed.tone, `Roundtrip tone preserved for ${syl}`);
  }

  // Conflicting/duplicate tones rejected & formatPinyinSyllable normalizes ü in bare
  for (const bad of ['bāò', 'xīān', 'mā2', 'mā0', 'mā5', 'ê\u03042']) {
    assert.equal(parsePinyinSyllable(bad).isValid, false, `Expected conflicting tone rejected: ${bad}`);
  }
  assert.equal(convertPinyinSequence('mà˥˥').syllables[0].kind, 'latin');
  assert.equal(convertPinyinSequence('mà55').syllables[0].kind, 'latin');
  assert.equal(formatPinyinSyllable({ bare: 'lü', tone: 4, isErhua: false }, 'tone-marks'), 'lǜ');
  assert.equal(formatPinyinSyllable({ bare: 'lü', tone: 4, isErhua: false }, 'tone-numbers-v'), 'lv4');
});

test('convertMandarinText handles inline diacritic/NFD/numeric Pinyin, accented Latin, and customDict trailingErhuaMerged', async () => {
  assert.equal(await mandarinToIpa('nǐ hǎo'), 'ni˧˥ xau˨˩˦');
  assert.equal(await mandarinToPinyin('nǐ hǎo'.normalize('NFD')), 'ní hǎo');
  assert.equal(await mandarinToPinyin("xī'ān"), 'xī ān');
  assert.equal(await mandarinToPinyin("xi1'an1"), 'xī ān');
  assert.equal(await mandarinToIpa('花儿 huār'), 'xua˞˥˥ xua˞˥˥');
  assert.equal(await mandarinToPinyin('lu:4'), 'lǜ');
  assert.equal(await mandarinToPinyin('nu:3'), 'nǚ');
  assert.equal(await mandarinToPinyin('lu:e4'), 'lüè');
  assert.equal(await mandarinToPinyin('NI3 HAO3'), 'ní hǎo');
  assert.equal(await mandarinToPinyin('ni3hao3'), 'ní hǎo');
  assert.equal(await mandarinToPinyin('hua1r'), 'huār');
  assert.equal(await mandarinToPinyin("e2'r"), "é'r");
  assert.equal(await mandarinToPinyin('ma˥˥'), 'mā');
  assert.equal(await mandarinToPinyin('hua˥˥r'), 'huār');
  assert.equal(await mandarinToPinyin('测 ma3 和 nǐ hǎo'), 'cè mǎ hé ní hǎo');
  assert.equal(await mandarinToPinyin('测试 lǜ'), 'cè shì lǜ');

  // Accented non-Pinyin Latin and alphanumeric codes stay intact
  assert.equal(await mandarinToIpa('café'), 'café');
  assert.equal(await mandarinToIpa('Über'), 'Über');
  assert.equal(await mandarinToPinyin('测A1和O2'), 'cè A1 hé O2');

  // customDict trailingErhuaMerged must not misalign subsequent 儿 tokens
  const dictCfg = { customDict: { 花儿: 'huār' } };
  assert.equal(await mandarinToPinyin('花儿儿童', dictCfg), 'huār ér tóng');
  assert.equal(await mandarinToPinyin('花儿玩儿', dictCfg), 'huār wánr');
  assert.equal(await mandarinToPinyin('花儿儿女', dictCfg), 'huār ér nǚ');
  assert.equal(await mandarinToPinyin('花儿这儿那儿', dictCfg), 'huār zhèr nàr');
});

test('Sandhi fixes: 一 lookbehind/reduplication/RTL, V-不-C false positives, Step 1 lexical protection, and T3 grouping', async () => {
  // P0-6: YI_CITATION_PREV no longer blocks quantifiers/adverbials/place-values
  const yiLookbehindCases = [
    ['配合一下', 'pèi hé yí xià'],
    ['简单一点', 'jiǎn dān yì diǎn'],
    ['系统一直', 'xì tǒng yì zhí'],
    ['千万一定要', 'qiān wàn yí dìng yào'],
    ['每周一次', 'měi zhōu yí cì'],
    ['升级一下', 'shēng jí yí xià'],
    ['上楼一看', 'shàng lóu yí kàn'],
    ['散步一小时', 'sàn bù yì xiǎo shí'],
    ['型号一样', 'xíng hào yí yàng'],
    ['当初一起', 'dāng chū yì qǐ'],
    ['三千一百', 'sān qiān yì bǎi'],
    ['3100', 'sān qiān yì bǎi'],
    ['两万一千', 'liǎng wàn yì qiān'],
    ['第一百名', 'dì yì bǎi míng'],
    ['第一千', 'dì yì qiān'],
    ['第一万', 'dì yí wàn'],
    ['第一名', 'dì yī míng'],
    ['初一', 'chū yī'],
    ['星期一', 'xīng qī yī'],
    ['统一', 'tǒng yī']
  ];
  for (const [inp, exp] of yiLookbehindCases) {
    assert.equal(await mandarinToPinyin(inp), exp, `一 sandhi for ${inp}`);
  }

  // P0-7: 一X一X and 一一一
  assert.equal(await mandarinToPinyin('一天一天'), 'yì tiān yì tiān');
  assert.equal(await mandarinToPinyin('一个一个'), 'yí gè yí gè');
  assert.equal(await mandarinToPinyin('一点儿一点儿'), 'yì diǎnr yì diǎnr');
  assert.equal(await mandarinToPinyin('一一一'), 'yī yī yī');

  // P0-8 & P1-9: Overbroad V-不-C fixed, 一动不动 fixed, missing complements added
  const buCases = [
    ['晚上不去', 'wǎn shàng bú qù'],
    ['本来不好', 'běn lái bù hǎo'],
    ['从来不去', 'cóng lái bú qù'],
    ['同学不去', 'tóng xué bú qù'],
    ['绝对不错', 'jué duì bú cuò'],
    ['银行不开门', 'yín háng bù kāi mén'],
    ['不上不下', 'bú shàng bú xià'],
    ['供不应求', 'gōng bú yìng qiú'],
    ['锲而不舍', 'qiè ér bù shě'],
    ['屡教不改', 'lǚ jiào bù gǎi'],
    ['一不做二不休', 'yì bú zuò èr bù xiū'],
    ['一动不动', 'yí dòng bú dòng'],
    ['想不通', 'xiǎng bu tōng'],
    ['摆不平', 'bǎi bu píng'],
    ['洗不净', 'xǐ bu jìng'],
    ['看不惯', 'kàn bu guàn']
  ];
  for (const [inp, exp] of buCases) {
    assert.equal(await mandarinToPinyin(inp), exp, `不 sandhi for ${inp}`);
  }

  // P1-7 & P1-8: RTL 不+一, counting/years/decimals, 不一, UNDERLYING_T4_AFTER_YI
  assert.equal(await mandarinToPinyin('不一般'), 'bú yì bān');
  assert.equal(await mandarinToPinyin('不一起'), 'bú yì qǐ');
  assert.equal(await mandarinToPinyin('不一直'), 'bú yì zhí');
  assert.equal(await mandarinToPinyin('不不不'), 'bù bú bù');
  assert.equal(await mandarinToPinyin('一一对应'), 'yī yī duì yìng');
  assert.equal(await mandarinToPinyin('数一二三'), 'shù yī èr sān');
  assert.equal(await mandarinToPinyin('三点一四'), 'sān diǎn yī sì');
  assert.equal(await mandarinToPinyin('零点一五'), 'líng diǎn yī wǔ');
  assert.equal(await mandarinToPinyin('不一而足'), 'bù yī ér zú');
  assert.equal(
    applyMandarinSandhi(
      [{ char: '一', bare: 'yi', tone: 1, isHanzi: true }, { char: '直', bare: 'zhi', tone: 0, isHanzi: true }],
      DEFAULT_MANDARIN_CONFIG.sandhi
    )[0].tone,
    4
  );
  assert.equal(
    applyMandarinSandhi(
      [{ char: '一', bare: 'yi', tone: 1, isHanzi: true }, { char: '些', bare: 'xie', tone: 0, isHanzi: true }],
      DEFAULT_MANDARIN_CONFIG.sandhi
    )[0].tone,
    4
  );

  // P0-9: Step 1 lexical protection
  const lexicalCases = [
    ['他得到了', 'tā dé dào le'],
    ['我得分了', 'wǒ dé fēn le'],
    ['很得意', 'hěn dé yì'],
    ['他得罪了我', 'tā dé zuì le wǒ'],
    ['只得离开', 'zhī dé lí kāi'],
    ['不得不去', 'bù dé bú qù'],
    ['值得', 'zhí dé'],
    ['值得买', 'zhí dé mǎi'],
    ['一一得一', 'yī yī dé yī'],
    ['在吧台', 'zài bā tái'],
    ['注射吗啡', 'zhù shè mǎ fēi'],
    ['啦啦队', 'lā lā duì'],
    ['哇哇大哭', 'wā wā dà kū'],
    ['咖啡吧', 'kā fēi bā'],
    ['学生过马路', 'xué shēng guò mǎ lù'],
    ['男生过生日', 'nán shēng guò shēng rì'],
    ['放过我', 'fàng guò wǒ'],
    ['跳过这一步', 'tiào guò zhè yí bù'],
    ['走过', 'zǒu guo']
  ];
  for (const [inp, exp] of lexicalCases) {
    assert.equal(await mandarinToPinyin(inp), exp, `Step 1 lexical check for ${inp}`);
  }

  // P1-10 & P2-6: Multi-syllable T3 grouping & sandhi invariants
  assert.equal(await mandarinToPinyin('老总统'), 'lǎo zóng tǒng');
  assert.equal(await mandarinToPinyin('请总统府演讲'), 'qǐng zóng tóng fǔ yán jiǎng');
  assert.equal(await mandarinToPinyin('有展览馆好'), 'yǒu zhán lán guán hǎo');
  assert.equal(await mandarinToPinyin('请老虎跑好'), 'qǐng láo hǔ páo hǎo');
  assert.equal(convertPinyinSequence('qǐyǒucǐlǐ').pinyinText, 'qí yǒu cí lǐ');
  assert.equal(convertPinyinSequence('zhǐzhǐdiǎndiǎn').pinyinText, 'zhí zhǐ dián diǎn');

  const clearedHalf = applyMandarinSandhi(
    [{ bare: 'ni', tone: 3, explicitHalfThird: true, lockedTone: false }, { bare: 'hao', tone: 3 }],
    DEFAULT_MANDARIN_CONFIG.sandhi
  );
  assert.equal(clearedHalf[0].tone, 2);
  assert.equal(clearedHalf[0].isHalfThird, false);

  const breakParticle = applyMandarinSandhi(
    [{ char: '我', bare: 'wo', tone: 3, isHanzi: true }, { char: '的', bare: 'de', tone: 4, isHanzi: true, isDomainBreak: true }],
    DEFAULT_MANDARIN_CONFIG.sandhi
  );
  assert.equal(breakParticle[1].tone, 4);
});

test('Reduplication sandhi (AA, AA+儿, ABB, AABB, ABAB) and neutralParticles / reduplication toggles', async () => {
  const redupCases = [
    ['看看', 'kàn kan'],
    ['想想', 'xiáng xiang'],
    ['走走', 'zóu zou'],
    ['慢慢儿', 'màn mānr'],
    ['早早儿', 'zǎo zāor'],
    ['远远儿', 'yuǎn yuānr'],
    ['好好儿', 'hǎo hāor'],
    ['高高兴兴', 'gāo gao xìng xìng'],
    ['清清楚楚', 'qīng qing chú chǔ'],
    ['老老实实', 'lǎo lao shí shí'],
    ['沉甸甸', 'chén diān diān'],
    ['圆滚滚', 'yuán gūn gūn'],
    ['研究研究', 'yán jiū yan jiu'],
    ['打扫打扫', 'dá sǎo da sao']
  ];
  for (const [inp, exp] of redupCases) {
    assert.equal(await mandarinToPinyin(inp), exp, `Reduplication for ${inp}`);
  }

  // Disabling reduplication / neutralParticles cleanly restores underlying tones
  assert.equal(await mandarinToPinyin('看看', { sandhi: { reduplication: false } }), 'kàn kàn');
  assert.equal(await mandarinToPinyin('慢慢儿', { sandhi: { reduplication: false } }), 'màn mànr');
  assert.equal(await mandarinToPinyin('高高兴兴', { sandhi: { reduplication: false } }), 'gāo gāo xìng xìng');
  assert.equal(await mandarinToPinyin('去过', { sandhi: { neutralParticles: false } }), 'qù guò');
  assert.equal(await mandarinToPinyin('走得快', { sandhi: { neutralParticles: false } }), 'zǒu dé kuài');
});

test('IPA accuracy fixes: strict zero-initial you/wei/wen, yong/iong, yo/yo1r, ia/ua neutral, hm/hng, er glottal & proto safety', () => {
  const sin = buildIpaOptionsFromConfig({ ipaPreset: 'sinological' });
  const brd = buildIpaOptionsFromConfig({ ipaPreset: 'broad' });
  const str = buildIpaOptionsFromConfig({ ipaPreset: 'strict' });
  const glotSin = buildIpaOptionsFromConfig({ ipaPreset: 'sinological', zeroInitial: 'glottal' });
  const glotStr = buildIpaOptionsFromConfig({ ipaPreset: 'strict', zeroInitial: 'glottal' });

  // Strict zero-initial you/wei/wen retain full vowel under T1/T2
  assert.equal(pinyinSyllableToIpa('you1', str), 'joʊ˥˥');
  assert.equal(pinyinSyllableToIpa('wei2', str), 'weɪ˧˥');
  assert.equal(pinyinSyllableToIpa('wen2', str), 'wən˧˥');

  // Consistent rounded palatal medial for yong & -iong across presets & erhua
  assert.equal(pinyinSyllableToIpa('yong1', sin), 'ɥuŋ˥˥');
  assert.equal(pinyinSyllableToIpa('yong1', brd), 'ɥuŋ˥˥');
  assert.equal(pinyinSyllableToIpa('yong1', str), 'ɥʊŋ˥˥');
  assert.equal(pinyinSyllableToIpa('jiong1', sin), 'tɕyuŋ˥˥');
  assert.equal(pinyinSyllableToIpa('jiong1', brd), 'tɕyuŋ˥˥');
  assert.equal(pinyinSyllableToIpa('jiong1', str), 't\u0361ɕyʊŋ˥˥');
  assert.equal(pinyinSyllableToIpa('jiong1r', str), 't\u0361ɕyʊ\u0303˞˥˥');

  // yo strict & erhua
  assert.equal(pinyinSyllableToIpa('yo1', str), 'jɔ˥˥');
  assert.equal(pinyinSyllableToIpa('yo1r', sin), 'jo˞˥˥');
  assert.equal(pinyinSyllableToIpa('yo1r', str), 'jɔ˞˥˥');

  // Post-consonantal ia/ua neutral vowel reduction
  assert.equal(pinyinSyllableToIpa('jia0', sin), 'tɕiɐ');
  assert.equal(pinyinSyllableToIpa('xia0', sin), 'ɕiɐ');
  assert.equal(pinyinSyllableToIpa('hua0', sin), 'xuɐ');

  // Interjection glottal [h], zero-initial er glottal stop, yü normalization, prototype lookup safety
  assert.equal(pinyinSyllableToIpa('hm2', sin), 'hm̩˧˥');
  assert.equal(pinyinSyllableToIpa('hng4', sin), 'hŋ̍˥˩');
  assert.equal(pinyinSyllableToIpa('er2', glotSin), 'ʔɚ˧˥');
  assert.equal(pinyinSyllableToIpa('er2', glotStr), 'ʔɑɻ˧˥');
  assert.equal(parsePinyinSyllable('yü4').isValid, true);

  const protoIpa = pinyinSyllableToIpa(
    { raw: 'toString1', initial: '', final: 'toString', bare: 'toString', tone: 1, isErhua: false, isValid: true },
    sin
  );
  assert.equal(protoIpa.includes('undefined'), false);
});

test('Numeric verbalization, erhua disambiguation, phantom-free & toneless polyphones, attach-prev & CJK Ext-B', async () => {
  // Multi-dot, negative, percent, thousands comma, 亿, and decimal T3 sandhi
  assert.equal(await mandarinToPinyin('1.2.3'), 'yī diǎn èr diǎn sān');
  assert.equal(await mandarinToPinyin('2026.12.04'), 'èr líng èr liù diǎn yī èr diǎn líng sì');
  assert.equal(await mandarinToPinyin('192.168.1.1'), 'yī jiǔ èr diǎn yī liù bā diǎn yī diǎn yī');
  assert.equal(await mandarinToPinyin('3.5'), 'sān dián wǔ');
  assert.equal(await mandarinToPinyin('-5度'), 'fù wǔ dù');
  assert.equal(await mandarinToPinyin('50%'), 'bǎi fēn zhī wǔ shí');
  assert.equal(await mandarinToPinyin('1,000'), 'yì qiān');
  assert.equal(await mandarinToPinyin('100000000'), 'yí yì');
  assert.equal(await mandarinToPinyin('2儿'), 'èr ér');

  // Erhua disambiguation (non-erhua compounds, colloquial erhua, double-rhotic block, Traditional 兒)
  assert.equal(await mandarinToPinyin('做儿皇帝'), 'zuò ér huáng dì');
  assert.equal(await mandarinToPinyin('妻儿'), 'qī ér');
  assert.equal(await mandarinToPinyin('流浪儿'), 'liú làng ér');
  assert.equal(await mandarinToPinyin('生儿育女'), 'shēng ér yù nǚ');
  assert.equal(await mandarinToPinyin('耳儿'), 'ěr ér');
  assert.equal(await mandarinToPinyin('二儿'), 'èr ér');
  assert.equal(await mandarinToPinyin('小孩儿'), 'xiǎo háir');
  assert.equal(await mandarinToPinyin('小女孩儿'), 'xiáo nǚ háir');
  assert.equal(await mandarinToPinyin('男孩儿'), 'nán háir');
  assert.equal(await mandarinToPinyin('酒托儿'), 'jiǔ tuōr');
  assert.equal(await mandarinToPinyin('花兒'), 'huār');

  // No phantom 儿 polyphone on absorbed erhua
  for (const w of ['一会儿', '带头儿', '鱼儿']) {
    const res = await convertMandarinText(w);
    assert.equal(res.polyphones.some((p) => p.char === '儿'), false, `Unexpected phantom 儿 polyphone on ${w}`);
  }

  // Toneless format keeps deduplicated tone-bearing polyphone candidates; invalid overrides/customDict rejected
  const tonelessPolys = await extractPolyphones('你好', { pinyinFormat: 'toneless' });
  const haoPoly = tonelessPolys.find((p) => p.char === '好');
  assert.deepEqual(haoPoly?.candidates, ['hǎo', 'hào']);
  assert.equal(await mandarinToPinyin('银行', { customDict: { 银行: 'foo1 bar2' } }), 'yín háng');
  assert.equal(await mandarinToPinyin('银行', { polyphoneOverrides: { 1: 'xyz3' } }), 'yín háng');

  // attach-prev: pure punct preserved, latinInIpa: 'skip' keeps IPA punct, opening brackets attach right
  assert.equal((await convertMandarinText('！？', { punctuationMode: 'attach-prev' })).pinyinText, '！？');
  assert.equal(convertPinyinSequence('！？', { punctuationMode: 'attach-prev' }).pinyinText, '！？');
  assert.equal(
    (await convertMandarinText('测F0，好', { punctuationMode: 'attach-prev', latinInIpa: 'skip' })).ipaText,
    'tsʰɤ˥˩， xau˨˩˦'
  );
  assert.equal(
    convertPinyinSequence('nǐ hǎo VOT!', { punctuationMode: 'attach-prev', latinInIpa: 'skip' }).ipaText,
    'ni˧˥ xau˨˩˦!'
  );
  assert.equal((await convertMandarinText('他说：“你好”', { punctuationMode: 'attach-prev' })).pinyinText, 'tā shuō： “ní hǎo”');
  assert.equal((await convertMandarinText('你（好）', { punctuationMode: 'attach-prev' })).pinyinText, 'nǐ （hǎo）');

  // Unknown CJK Ext-B Hanzi acts as a domain break for half-third tone
  assert.equal(await mandarinToIpa('你𠀀', { sandhi: { halfThirdTone: true } }), 'ni˨˩˦ 𠀀');
});

test('Runtime defensive guards, frozen defaults, linear ReDoS scaling, and legacy pinyin-pro (<3.24) fallback', async () => {
  // Deeply frozen DEFAULT_MANDARIN_CONFIG
  assert.equal(Object.isFrozen(DEFAULT_MANDARIN_CONFIG), true);
  assert.equal(Object.isFrozen(DEFAULT_MANDARIN_CONFIG.sandhi), true);
  assert.equal(Object.isFrozen(DEFAULT_MANDARIN_CONFIG.neutralTone), true);
  assert.equal(Object.isFrozen(DEFAULT_MANDARIN_CONFIG.ipaGranular), true);

  // Invalid runtime options / null inputs fall back cleanly without crashing
  const fallbackCfg = createDefaultMandarinConfig({ ipaPreset: /** @type {any} */ ('invalid') });
  assert.equal(fallbackCfg.ipaPreset, 'sinological');
  assert.equal(pinyinToIpa('ni3', { ipaPreset: /** @type {any} */ ('narrow') }), 'ni˨˩˦');
  assert.equal(
    (await convertMandarinText('你好', { ipaToneStyle: /** @type {any} */ ('bad') })).ipaText,
    'ni˧˥ xau˨˩˦'
  );
  assert.equal(
    (await convertMandarinText('你好', { customDict: /** @type {any} */ ({ 你好: 123 }) })).pinyinText,
    'ní hǎo'
  );
  assert.equal((await convertMandarinText(/** @type {any} */ (null))).pinyinText, '');
  assert.equal(convertPinyinSequence(/** @type {any} */ (null)).pinyinText, '');

  // Linear-time guard against former O(N^2)/ReDoS patterns
  for (const input of ['a' + '˥'.repeat(20000) + 'x', '['.repeat(20000), 'ma'.repeat(3000)]) {
    const t0 = performance.now();
    convertPinyinSequence(input);
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 500, `Expected linear-time handling (<500ms), got ${elapsedMs.toFixed(1)}ms`);
  }

  // Legacy pinyin-pro (<3.24) without segment() or OutputFormat falls back to pinyin()
  const isoDir = mkdtempSync(join(tmpdir(), 'mandarin-ipa-legacy-pp-'));
  try {
    cpSync(fileURLToPath(new URL('../dist', import.meta.url)), join(isoDir, 'dist'), { recursive: true });
    cpSync(fileURLToPath(new URL('../package.json', import.meta.url)), join(isoDir, 'package.json'));
    const mockDir = join(isoDir, 'node_modules', 'pinyin-pro');
    mkdirSync(mockDir, { recursive: true });
    writeFileSync(
      join(mockDir, 'package.json'),
      JSON.stringify({ name: 'pinyin-pro', version: '3.20.0', type: 'module', main: './index.js' })
    );
    writeFileSync(
      join(mockDir, 'index.js'),
      `export function pinyin(text) {
        const map = { '你': { origin: '你', pinyin: 'ni3', polyphonic: ['ni3'], result: 'ni3' }, '好': { origin: '好', pinyin: 'hao3', polyphonic: ['hao3', 'hao4'], result: 'hao3' } };
        return [...text].map((ch) => map[ch] ?? { origin: ch, pinyin: '', polyphonic: [], result: ch });
      }\n`
    );
    const script = `
      import { mandarinToPinyin, mandarinToIpa } from './dist/index.js';
      const py = await mandarinToPinyin('你好');
      const ipa = await mandarinToIpa('你好');
      if (py !== 'ní hǎo' || ipa !== 'ni˧˥ xau˨˩˦') {
        throw new Error('Legacy fallback mismatch: ' + py + ' | ' + ipa);
      }
      console.log('LEGACY_FALLBACK_OK');
    `;
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: isoDir,
      encoding: 'utf8'
    });
    assert.match(stdout, /LEGACY_FALLBACK_OK/);
  } finally {
    rmSync(isoDir, { recursive: true, force: true });
  }
});
