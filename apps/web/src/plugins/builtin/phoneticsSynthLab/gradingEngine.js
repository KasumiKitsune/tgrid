/**
 * Phonetics Synth Lab — Annotation Grading & Chinese Phonetics Feedback Engine
 *
 * Zero-dependency ES Module providing:
 *  - gradeAnnotation({ studentIntervals, groundTruth, toleranceStrict, tolerancePass })
 *    with 1D monotonic optimal boundary alignment, per-boundary error diagnostics,
 *    acoustic category summaries, and jargon-free Chinese phonetics guidance.
 *  - buildGradingOverlayStyle(prevStyle, studentTierIdx, gtTierIdx, diffTierIdx, gradeResult, options)
 *    generating T·Grid StyleDocument-compatible interval fills and acoustic-extending
 *    warning boundary lines (`extendToAcoustic: true`).
 *  - buildDiffIntervals(gradeResult) helper for populating the comparison tier in T·Grid.
 */

const ENDPOINT_EPS = 0.002;
const DEDUP_EPS = 0.001;

const CATEGORY_META = {
  stop_release: {
    title: '塞音除阻点',
    earlyAdvice: '塞音除阻切分整体偏早，建议放大语谱图，在无声闭塞段之后找到第一条贯穿高频的垂直冲直条（除阻爆破线），将边界紧贴冲直条左侧。',
    lateAdvice: '塞音除阻切分整体偏晚，可能把爆破瞬态并入了闭塞段；建议把边界往左移至高频垂直冲直条刚出现的位置。',
    missAdvice: '存在漏切的塞音除阻点，可结合波形上的微小尖峰与语谱图中的垂直爆破线定位除阻瞬间。',
    goodAdvice: '塞音除阻位置把握准确，能够清晰捕捉闭塞结束后的瞬态爆破。',
  },
  vot_voicing: {
    title: '送气与浊音起振（VOT）',
    earlyAdvice: '浊音起振点偏早，容易把后半段送气气流误切进元音；建议放大波形，寻找规则周期性声带振动与底部浊音杠真正建立的第一处。',
    lateAdvice: '浊音起振点偏晚，切掉了元音开头几个周期；建议沿着规则周期波向左追溯，定在首个稳定共振峰横杠起头处。',
    missAdvice: '存在漏切的送气或浊音起振边界，请注意送气清塞音（pʰ/tʰ/kʰ）与送气塞擦音（tsʰ/tʂʰ/tɕʰ）在除阻后还有一段无周期送气气流再进入元音，日语清塞音则表现为较短送气段。',
    goodAdvice: '送气段与浊音起振（VOT）界定清晰，能够准确区分紊流送气与周期发声。',
  },
  voiced_stop: {
    title: '浊塞音与低频声杠',
    earlyAdvice: '浊塞音起止切分偏早，建议放大语谱图底部，确认低频浊声杠（b/d/ɡ 或 dʒ/dz/dʑ）建立或除阻后转入亮丽元音共振杠的位置。',
    lateAdvice: '浊塞音边界整体偏晚，可能误把浊声杠尾部或元音前几周期划入闭塞段；建议向左对齐声杠起头或除阻释放瞬间。',
    missAdvice: '存在漏切的浊塞音或浊塞擦音（b/d/ɡ/dʒ/dz/dʑ）边界；浊塞音在闭塞期间底部通常保留低频浊声杠，除阻后直接衔接元音。',
    goodAdvice: '浊塞音的低频声杠与除阻位置界定清晰，能够准确区分清浊塞音对立。',
  },
  initial_final: {
    title: '声韵交界',
    earlyAdvice: '声韵交界偏早，略微切进了声母摩擦或鼻边音、近音持阻段；建议观察元音第一、二共振峰清晰亮起并趋于稳定的瞬间。',
    lateAdvice: '声韵交界偏晚，将元音开头的过渡滑音留在了声母内；建议在擦音明显减弱、低频出现明亮共振杠处下刀。',
    missAdvice: '存在漏切的声韵交界，可对照语谱图能量分布：擦音（s/ʃ/ʂ/ɕ/θ/ɸ/ç）高频或宽带气声明显，鼻边音与美式近音（m/n/l/ɹ）共振峰较弱或第三共振峰下陷，而元音低中频能量饱满。',
    goodAdvice: '声母与元音的交界切分干脆利落，过渡特征识别很稳。',
  },
  tap_flap: {
    title: '闪音触拍（ɾ）',
    earlyAdvice: '闪音触拍边界偏早，建议放大波形与语谱图，捕捉 20～28 毫秒极短舌尖轻弹造成的能量下陷槽起止点。',
    lateAdvice: '闪音触拍边界偏晚，略微拖进了元音共振峰恢复段；建议紧贴振幅骤降与瞬间触拍释放处下刀。',
    missAdvice: '存在漏切的舌尖闪音（ɾ）边界；日语 r 行表现为极短促的窄带能量凹槽，前后均直接衔接元音。',
    goodAdvice: '极短促的舌尖闪音触拍（ɾ）定位精准，准确捕捉到了能量下陷与瞬时释放。',
  },
  devoiced_vowel: {
    title: '高元音清化边界（i̥ / ɯ̥）',
    earlyAdvice: '清化元音边界偏早，建议区分前面清擦音的高频窄带噪声与后续清化高元音（i̥ / ɯ̥）带有元音共振峰轮廓的柔和气声段。',
    lateAdvice: '清化元音边界偏晚，清化段没有周期性声带横杠，建议顺着共振峰带亮度突变与气声起止点定位。',
    missAdvice: '存在漏切的高元音清化段（如日语 すき / です 中的 ɯ̥）；清化元音无周期基频横杠，但仍保留清晰的元音共振峰气声轮廓。',
    goodAdvice: '高元音清化边界辨识清晰，能够把清擦音湍流与清化元音气声区分开。',
  },
  nasal_coda: {
    title: '鼻韵尾与拨音过渡',
    earlyAdvice: '鼻韵尾或拨音起始点偏早，提前切入了开口元音尾部；建议观察高次共振峰突然变暗、低频出现稳定鼻共振带的那一瞬间。',
    lateAdvice: '鼻韵尾或拨音起始点偏晚，可重点留意波形振幅由大突然收敛变细、且语谱图第二共振峰明显衰减的位置。',
    missAdvice: '存在漏切的鼻韵尾或拨音边界，鼻音段（n / ŋ / m / ɰ̃）在元音之后均有明显的低频鼻腔共鸣与高频能量台阶。',
    goodAdvice: '鼻韵尾与拨音过渡切分准确，对口腔转鼻腔的声学能量台阶非常敏感。',
  },
  coda_liquid: {
    title: '流音韵尾过渡（ɫ / ɹ）',
    earlyAdvice: '流音韵尾起始切分偏早，提前切入了前面元音稳态；建议顺着第二共振峰（暗边音 ɫ）或第三共振峰（卷舌 ɹ）明显滑落并趋稳的位置下刀。',
    lateAdvice: '流音韵尾起始切分偏晚，把过渡滑音留在了元音中；建议观察共振峰下沉曲线进入平缓窄带的位置。',
    missAdvice: '存在漏切的流音韵尾边界，英语词尾暗边音（ɫ）会导致第二共振峰显著下沉，卷舌尾音（ɹ）则表现为第三共振峰大幅下拉。',
    goodAdvice: '元音向流音韵尾（ɫ / ɹ）的共振峰过渡切分清晰准确。',
  },
  vowel_end: {
    title: '元音收尾与静音交界',
    earlyAdvice: '元音收尾切分偏早，略微截断了尾音自然衰减；可适当放宽到周期波形与第二共振峰完全消退处。',
    lateAdvice: '元音收尾切分偏晚，带入了过多静音或后续塞音/促音闭塞空白；建议紧贴末周期波形消失处收口。',
    missAdvice: '存在漏切的元音结束或闭塞起始边界，建议观察语谱图共振峰横杠中断、促音或塞音前突然截断、以及波形归零的转折点。',
    goodAdvice: '元音收尾与休止边界定位干净准确。',
  },
};

const IPA_ASPIRATED_RE = /(?:pʰ|tʰ|kʰ|tsʰ|tʂʰ|tɕʰ)/;
const IPA_UNASP_STOP_RE = /^(?:p|t|k|pʲ|kʲ)$/;
const IPA_VOICED_STOP_RE = /^(?:b|d|ɡ|g|bʲ|ɡʲ)$/;
const IPA_VOICED_AFFR_RE = /^(?:dz|dʑ|dʒ)$/;
const IPA_AFFR_RE = /^(?:ts|tʂ|tɕ|tʃ|tsː|tɕː)$/;
const IPA_FRICATIVE_RE = /^(?:f|v|θ|ð|s|z|ʃ|ʒ|ʂ|ʐ|ɕ|ç|ɸ|x|h|sː|ɕː)$/;
const IPA_TAP_RE = /^(?:ɾ|ɾʲ|ɾː)$/;
const IPA_NASAL_RE = /^(?:m|n|ɲ|ŋ|ɰ̃|ɴ|mʲ)$/;
const IPA_LIQUID_GLIDE_RE = /^(?:l|ɫ|ɹ|ɻ|j|w|ɥ|ɰ)$/;
const IPA_DEVOICED_VOWEL_RE = /[iɯu]\u0325/;

function extractInternalBoundaries(intervals, duration) {
  if (!Array.isArray(intervals) || intervals.length === 0) return [];
  const raw = [];
  for (const iv of intervals) {
    if (!iv || typeof iv.xmin !== 'number' || typeof iv.xmax !== 'number') continue;
    if (iv.xmin > ENDPOINT_EPS && iv.xmin < duration - ENDPOINT_EPS) raw.push(iv.xmin);
    if (iv.xmax > ENDPOINT_EPS && iv.xmax < duration - ENDPOINT_EPS) raw.push(iv.xmax);
  }
  raw.sort((a, b) => a - b);
  const out = [];
  for (const t of raw) {
    if (out.length === 0 || t - out[out.length - 1] > DEDUP_EPS) {
      out.push(t);
    }
  }
  return out;
}

function classifyReferenceBoundary(t, leftPhone, rightPhone, events) {
  // Match closest acoustic event within 10 ms (avoids cross-matching 16-22 ms stop VOT edges)
  let nearestEvt = null;
  let bestDist = 0.010;
  if (Array.isArray(events)) {
    for (const ev of events) {
      const d = Math.abs(ev.t - t);
      if (d < bestDist) {
        bestDist = d;
        nearestEvt = ev;
      }
    }
  }

  const lRole = leftPhone?.role || '';
  const rRole = rightPhone?.role || '';
  const lText = String(leftPhone?.text || '').trim();
  const rText = String(rightPhone?.text || '').trim();
  const evtKind = nearestEvt?.kind || '';

  const involvesVoicedStop =
    lRole === 'voiced_stop' ||
    rRole === 'voiced_stop' ||
    lRole === 'voiced_affricate' ||
    rRole === 'voiced_affricate' ||
    lRole === 'coda_voiced_stop' ||
    rRole === 'coda_voiced_stop' ||
    ((!lRole || !rRole) &&
      (IPA_VOICED_STOP_RE.test(lText) ||
        IPA_VOICED_STOP_RE.test(rText) ||
        IPA_VOICED_AFFR_RE.test(lText) ||
        IPA_VOICED_AFFR_RE.test(rText)));

  let category = 'initial_final';
  let kind = evtKind || '声韵交界';

  if (
    (evtKind === '除阻' && !involvesVoicedStop) ||
    lRole === 'stop_closure' ||
    (lRole === 'silence' &&
      (rRole === 'stop_release' ||
        rRole === 'aspiration' ||
        rRole === 'affricate_release' ||
        rRole === 'coda_stop_release')) ||
    ((lRole === 'silence' || lText === '') &&
      !rRole &&
      (IPA_ASPIRATED_RE.test(rText) || IPA_UNASP_STOP_RE.test(rText) || IPA_AFFR_RE.test(rText)))
  ) {
    category = 'stop_release';
    kind = '除阻';
  } else if (
    lRole === 'aspiration' ||
    lRole === 'stop_release' ||
    (evtKind === '浊音起振' &&
      (lRole === 'aspiration' || lRole === 'affricate_release' || lRole === 'stop_release')) ||
    (!lRole && (IPA_ASPIRATED_RE.test(lText) || IPA_UNASP_STOP_RE.test(lText)) && rText !== '')
  ) {
    category = 'vot_voicing';
    kind = '浊音起振';
  } else if (rRole === 'silence' || rRole === 'stop_closure') {
    category = 'vowel_end';
    kind = evtKind || '元音结束';
  } else if (involvesVoicedStop) {
    category = 'voiced_stop';
    kind =
      rRole === 'voiced_stop' || rRole === 'voiced_affricate' || rRole === 'coda_voiced_stop'
        ? evtKind || '浊声杠起'
        : evtKind || '浊音释放';
  } else if (lRole === 'tap' || rRole === 'tap' || IPA_TAP_RE.test(lText) || IPA_TAP_RE.test(rText)) {
    category = 'tap_flap';
    kind = evtKind || '闪音触拍';
  } else if (rRole === 'devoiced_vowel' || IPA_DEVOICED_VOWEL_RE.test(rText)) {
    category = 'devoiced_vowel';
    kind = evtKind || '高元音清化';
  } else if (
    evtKind === '鼻音起' ||
    rRole === 'coda_nasal' ||
    rRole === 'moraic_nasal' ||
    ((lRole === 'vowel' || !rRole) && lText !== '' && !IPA_NASAL_RE.test(lText) && IPA_NASAL_RE.test(rText))
  ) {
    category = 'nasal_coda';
    kind = '鼻音起';
  } else if (
    rRole === 'coda_lateral' ||
    rRole === 'coda_approximant' ||
    rRole === 'coda_liquid' ||
    (lRole === 'vowel' && (rText === 'ɫ' || rText === 'ɹ'))
  ) {
    category = 'coda_liquid';
    kind = evtKind || (rText === 'ɫ' ? '暗边音起' : '卷舌尾起');
  } else if (
    evtKind === '元音结束' ||
    (rText === '' && !rRole) ||
    lRole === 'vowel_boundary' ||
    rRole === 'vowel_boundary' ||
    (lRole === 'vowel' && rRole === 'vowel')
  ) {
    category = 'vowel_end';
    kind = '元音结束';
  } else if (
    evtKind === '摩擦结束' ||
    lRole === 'fricative' ||
    lRole === 'voiced_fricative' ||
    lRole === 'affricate_release' ||
    lRole === 'sonorant_initial' ||
    lRole === 'glide' ||
    IPA_FRICATIVE_RE.test(lText) ||
    IPA_LIQUID_GLIDE_RE.test(lText)
  ) {
    category = 'initial_final';
    kind = evtKind || '声韵交界';
  } else if (
    lRole === 'silence' &&
    (rRole === 'fricative' ||
      rRole === 'voiced_fricative' ||
      rRole === 'sonorant_initial' ||
      rRole === 'glide' ||
      IPA_FRICATIVE_RE.test(rText) ||
      IPA_NASAL_RE.test(rText) ||
      IPA_LIQUID_GLIDE_RE.test(rText))
  ) {
    category = 'initial_final';
    kind = '声母起';
  } else if (lRole === 'silence' && (rRole === 'vowel' || !rRole)) {
    category = 'initial_final';
    kind = '起音';
  }

  const leftText = leftPhone?.text || '静音';
  const rightText = rightPhone?.text || '静音';
  const label = nearestEvt?.label || `${leftText} → ${rightText}`;

  return { category, kind, label, leftPhone: leftText, rightPhone: rightText };
}

function buildReferenceBoundaries(groundTruth) {
  const duration = Number(groundTruth?.duration) || 0;
  const phones = Array.isArray(groundTruth?.phones) ? groundTruth.phones : [];
  const events = Array.isArray(groundTruth?.events) ? groundTruth.events : [];
  const refs = [];

  for (let i = 0; i < phones.length - 1; i++) {
    const left = phones[i];
    const right = phones[i + 1];
    const t = left.xmax;
    if (t <= ENDPOINT_EPS || t >= duration - ENDPOINT_EPS) continue;
    if (refs.length > 0 && t - refs[refs.length - 1].time <= DEDUP_EPS) continue;
    const prev = i > 0 ? phones[i - 1] : null;
    const next = i + 2 < phones.length ? phones[i + 2] : null;
    const info = classifyReferenceBoundary(t, left, right, events);

    const lRole = left?.role || '';
    const rRole = right?.role || '';
    const isRightStopClosure =
      rRole === 'stop_closure' ||
      (rRole === 'silence' &&
        next &&
        ['stop_release', 'aspiration', 'affricate_release', 'coda_stop_release'].includes(
          next.role || ''
        ));
    const isLeftClosure =
      lRole === 'stop_closure' ||
      (lRole === 'silence' && left.xmin > ENDPOINT_EPS && prev && prev.role !== 'silence');
    const isGeminateLeft = isLeftClosure && left.xmax - left.xmin >= 0.085;

    refs.push({
      refIndex: refs.length,
      time: t,
      leftRole: lRole,
      rightRole: rRole,
      ...info,
      _ctx: {
        isRightStopClosure,
        nextAfterSilenceText: next?.text ? String(next.text).trim() : '',
        isLeftClosure,
        isGeminateLeft,
      },
    });
  }
  return refs;
}

/**
 * 1D monotonic optimal boundary alignment (dynamic programming).
 */
function alignBoundariesMonotonic(refs, stuTimes, maxMatchDist) {
  const m = refs.length;
  const k = stuTimes.length;
  const missPenalty = maxMatchDist + 0.005;
  const extraPenalty = maxMatchDist + 0.005;

  const cols = k + 1;
  const dp = new Float64Array((m + 1) * cols);
  // Action codes: 1 = match (i-1, j-1), 2 = miss ref (i-1, j), 3 = extra student (i, j-1)
  const back = new Uint8Array((m + 1) * cols);

  for (let i = 1; i <= m; i++) {
    dp[i * cols] = i * missPenalty;
    back[i * cols] = 2;
  }
  for (let j = 1; j <= k; j++) {
    dp[j] = j * extraPenalty;
    back[j] = 3;
  }

  for (let i = 1; i <= m; i++) {
    const rT = refs[i - 1].time;
    const rowOff = i * cols;
    const prevOff = (i - 1) * cols;
    for (let j = 1; j <= k; j++) {
      const sT = stuTimes[j - 1];
      const dist = Math.abs(sT - rT);

      // Option 2: miss reference boundary
      let best = dp[prevOff + j] + missPenalty;
      let act = 2;

      // Option 3: extra student boundary
      const extraCost = dp[rowOff + j - 1] + extraPenalty;
      if (extraCost < best) {
        best = extraCost;
        act = 3;
      }

      // Option 1: match (allowed within maxMatchDist; short stop bursts <25ms must remain alignable under uniform jitter)
      if (dist <= maxMatchDist) {
        const matchCost = dp[prevOff + j - 1] + dist;
        if (matchCost <= best) {
          best = matchCost;
          act = 1;
        }
      }

      dp[rowOff + j] = best;
      back[rowOff + j] = act;
    }
  }

  // Backtrack
  const refToStudent = new Int32Array(m).fill(-1);
  const stuMatched = new Uint8Array(k);
  let i = m;
  let j = k;
  while (i > 0 || j > 0) {
    const act = back[i * cols + j];
    if (act === 1 && i > 0 && j > 0) {
      refToStudent[i - 1] = j - 1;
      stuMatched[j - 1] = 1;
      i--;
      j--;
    } else if (act === 2 && i > 0) {
      i--;
    } else if (j > 0) {
      j--;
    } else {
      break;
    }
  }

  return { refToStudent, stuMatched };
}

const LEVEL_CALIBRATION = Object.freeze({
  L1: Object.freeze({
    multiplier: 1.0,
    baseMaxMatchSec: 0.055,
    cushionStrictMs: 0,
    cushionPassMs: 0,
    partialWideWeight: 0.35,
    extraPenaltyFactor: 28.0,
    extraPenaltyCap: 30.0,
    errGraceFactor: 0.8,
    errSlope: 0.45,
    errCap: 18.0,
  }),
  L2: Object.freeze({
    multiplier: 1.2,
    baseMaxMatchSec: 0.065,
    cushionStrictMs: 2.0,
    cushionPassMs: 4.0,
    partialWideWeight: 0.45,
    extraPenaltyFactor: 22.0,
    extraPenaltyCap: 26.0,
    errGraceFactor: 0.82,
    errSlope: 0.38,
    errCap: 16.0,
  }),
  L3: Object.freeze({
    multiplier: 1.6,
    baseMaxMatchSec: 0.080,
    cushionStrictMs: 4.0,
    cushionPassMs: 8.0,
    partialWideWeight: 0.55,
    extraPenaltyFactor: 18.0,
    extraPenaltyCap: 22.0,
    errGraceFactor: 0.85,
    errSlope: 0.32,
    errCap: 14.0,
  }),
});

const CRISP_CATEGORIES = new Set(['stop_release', 'vot_voicing', 'tap_flap']);
const COARTICULATORY_CATEGORIES = new Set([
  'nasal_coda',
  'coda_liquid',
  'voiced_stop',
  'devoiced_vowel',
  'vowel_end',
]);
const COARTICULATORY_ROLES = new Set([
  'coda_nasal',
  'moraic_nasal',
  'coda_lateral',
  'coda_approximant',
  'coda_liquid',
  'voiced_stop',
  'voiced_affricate',
  'coda_voiced_stop',
  'devoiced_vowel',
  'vowel_boundary',
  'glide',
]);

function normalizePracticeLevel(level) {
  if (typeof level !== 'string') return null;
  const up = level.trim().toUpperCase();
  return up === 'L1' || up === 'L2' || up === 'L3' ? up : null;
}

function isCoarticulatoryBoundary(ref) {
  if (!ref || CRISP_CATEGORIES.has(ref.category)) return false;
  if (COARTICULATORY_CATEGORIES.has(ref.category)) return true;
  if (COARTICULATORY_ROLES.has(ref.leftRole) || COARTICULATORY_ROLES.has(ref.rightRole)) {
    return true;
  }
  return ref.leftRole === 'vowel' && ref.rightRole === 'vowel';
}

function resolveGradingCalibration({ toleranceStrict, tolerancePass, level, speed }) {
  const baseStrictSec = Math.max(0.001, Number(toleranceStrict) || 0.010);
  const basePassSec = Math.max(baseStrictSec, Number(tolerancePass) || 0.020);
  const baseStrictMs = Number((baseStrictSec * 1000.0).toFixed(1));
  const basePassMs = Number((basePassSec * 1000.0).toFixed(1));

  const normLevel = normalizePracticeLevel(level);
  if (!normLevel) {
    const maxMatchDist = Math.max(basePassSec * 3.0, 0.060);
    return {
      level: null,
      baseStrictMs,
      basePassMs,
      effectiveStrictMs: baseStrictMs,
      effectivePassMs: basePassMs,
      cushionStrictMs: 0,
      cushionPassMs: 0,
      maxMatchDist,
      maxMatchMs: Number((maxMatchDist * 1000.0).toFixed(1)),
      cfg: null,
    };
  }

  const cfg = LEVEL_CALIBRATION[normLevel];
  const speedNum = Number(speed);
  const speedMult =
    Number.isFinite(speedNum) && speedNum > 1.06
      ? Math.min(1.15, 1.0 + (speedNum - 1.06) * 0.75)
      : 1.0;
  const totalMult = cfg.multiplier * speedMult;

  const effectiveStrictMs = Number((baseStrictMs * totalMult).toFixed(1));
  const effectivePassMs = Number((basePassMs * totalMult).toFixed(1));
  const cushionStrictMs = Number((cfg.cushionStrictMs * (baseStrictMs / 10.0) * speedMult).toFixed(1));
  const cushionPassMs = Number((cfg.cushionPassMs * (basePassMs / 20.0) * speedMult).toFixed(1));
  const maxMatchDist = Math.max((effectivePassMs / 1000.0) * 2.5, cfg.baseMaxMatchSec * speedMult);

  return {
    level: normLevel,
    baseStrictMs,
    basePassMs,
    effectiveStrictMs,
    effectivePassMs,
    cushionStrictMs,
    cushionPassMs,
    maxMatchDist,
    maxMatchMs: Number((maxMatchDist * 1000.0).toFixed(1)),
    cfg,
  };
}

const AFFRICATE_TEXT_RE = /^(?:tsʰ?|tʂʰ?|tɕʰ?|tʃ|dz|dʑ|dʒ|tsː|tɕː)$/;
const SIBILANT_FRIC_RE = /^(?:s|ʂ|ɕ|ʃ|z|ʒ|sː|ɕː)$/;
const SOFT_FRIC_RE = /^(?:f|v|θ|ð|ɸ)$/;
const NASAL_TEXT_RE = /^(?:m|n|ɲ|ŋ|ɰ̃|ɴ|mʲ)$/;
const LATERAL_TEXT_RE = /^(?:l|ɫ|lʲ)$/;
const FRICATIVE_ROLE_SET = new Set([
  'fricative',
  'voiced_fricative',
  'coda_fricative',
  'coda_voiced_fricative',
]);
const STOP_OR_AFFR_ROLE_SET = new Set([
  'stop_release',
  'aspiration',
  'affricate_release',
  'coda_stop_release',
  'voiced_stop',
  'voiced_affricate',
  'coda_voiced_stop',
]);
const SONORANT_OR_GLIDE_ROLE_SET = new Set(['sonorant_initial', 'glide']);
const CODA_ROLE_LABELS = {
  coda_nasal: '鼻韵尾',
  moraic_nasal: '拨音',
  coda_lateral: '暗边音韵尾',
  coda_approximant: '卷舌韵尾',
  coda_fricative: '词尾清擦音',
  coda_voiced_fricative: '词尾浊擦音',
  coda_stop_release: '词尾清塞音',
  coda_voiced_stop: '词尾浊塞音',
  devoiced_vowel: '清化元音',
};

function resolveGradingLang(lang, phones) {
  if (typeof lang === 'string') {
    const low = lang.trim().toLowerCase();
    if (low === 'ja' || low.startsWith('ja-')) return 'ja';
    if (low === 'en' || low.startsWith('en-')) return 'en';
    if (low === 'zh' || low.startsWith('zh-')) return 'zh';
  }
  if (Array.isArray(phones)) {
    for (const p of phones) {
      const text = String(p?.text || '');
      const role = p?.role || '';
      if (role === 'moraic_nasal' || role === 'devoiced_vowel' || role === 'tap') return 'ja';
      if (/[ɾɯɴɸç]|(?:i\u0325|ɯ\u0325)/.test(text)) return 'ja';
      if (
        role === 'coda_lateral' ||
        role === 'coda_approximant' ||
        role === 'coda_voiced_stop' ||
        role === 'coda_stop_release'
      ) {
        return 'en';
      }
      if (/[θðɫɹæɪʊʌɜɚɝʃʒ]/.test(text)) return 'en';
    }
  }
  return 'zh';
}

function formatMsVal(ms) {
  const v = Number(Math.abs(ms).toFixed(1));
  return Number.isInteger(v) ? String(v) : String(v);
}

function formatSignedMsVal(ms) {
  const v = Number(Number(ms).toFixed(1));
  const abs = formatMsVal(v);
  return v > 0 ? `+${abs}` : v < 0 ? `-${abs}` : '0';
}

function selectByStatus(direction, status, templates) {
  if (status === 'missed') return templates.missed;
  if (status === 'strict') return templates.strict;
  return direction === 'early' ? templates.early : templates.late;
}

/**
 * Generate boundary-specific directional diagnosis, visual cue, and fix action
 * tailored to the exact phone transition `(leftPhone -> rightPhone)` and language.
 */
function buildBoundaryPedagogy(ref, matchInfo, lang) {
  const { status, deltaMs } = matchInfo;
  const direction =
    status === 'missed'
      ? 'missed'
      : deltaMs < 0
        ? 'early'
        : deltaMs > 0
          ? 'late'
          : 'exact';

  const l = ref.leftPhone;
  const r = ref.rightPhone;
  const lRole = ref.leftRole || '';
  const rRole = ref.rightRole || '';
  const ctx = ref._ctx || {};
  const tStr = `${ref.time.toFixed(3)}s`;
  const absStr = deltaMs !== null ? formatMsVal(deltaMs) : '0';
  const signedStr = deltaMs !== null ? formatSignedMsVal(deltaMs) : '0';

  let fixAction = '精准到位';
  if (status === 'missed') {
    fixAction = `在 ${tStr} 处补插 1 条边界`;
  } else if (status !== 'strict' && deltaMs !== 0) {
    fixAction = deltaMs < 0 ? `向右微调约 ${absStr} ms` : `向左微调约 ${absStr} ms`;
  }

  let visualCue = '对照波形振幅台阶与语谱图共振峰横杠突变处';
  let templates = null;

  if (ref.category === 'stop_release') {
    const isAff = rRole === 'affricate_release' || AFFRICATE_TEXT_RE.test(r);
    const clsName = isAff ? '清塞擦音' : '清塞音';
    const preCue =
      ctx.isGeminateLeft && lang === 'ja' ? `促音「${r}」前的长闭塞段` : `塞音「${r}」前的无声闭塞段`;
    visualCue = isAff
      ? '看无声闭塞空白右端，找垂直除阻冲直条紧接高频湍流摩擦的起点'
      : '看语谱图无声闭塞空白右端，找贯穿纵轴的细垂直爆破冲直条左侧';
    templates = {
      early: `切早了 ${absStr} ms，落进了${isAff ? `塞擦音「${r}」前的无声闭塞段` : preCue}内部；应向右移到${isAff ? '爆破冲直条与摩擦起头' : '爆破冲直条出现'}的那一瞬间。`,
      late: `切晚了 ${absStr} ms，越过了${clsName}「${r}」的除阻爆破瞬间，把${isAff ? '冲直条和前段摩擦' : '爆破冲直条'}漏在了前面；应向左回退到${isAff ? '除阻竖条与噪声起头' : '细竖条起点'}。`,
      missed: `漏掉了「${r}」除阻点（${tStr}）：在空白闭塞段右端寻找一条细长垂直爆破竖条，从那里切下。`,
      strict: `切分精准（误差 ${signedStr} ms），稳稳卡在「${r}」闭塞结束后的除阻瞬间。`,
    };
  } else if (ref.category === 'vot_voicing') {
    const isAsp = lRole === 'aspiration' || IPA_ASPIRATED_RE.test(l);
    const isAff = lRole === 'affricate_release' || AFFRICATE_TEXT_RE.test(l);
    if (isAsp) {
      visualCue = '找语谱图底部首条周期竖纹 + 清晰共振峰横杠亮起处（避开前方送气散点）';
      templates = {
        early: `切早了 ${absStr} ms，把「${l}」送气气流的尾部误划进了元音「${r}」；应向右移到低频周期竖纹与清晰共振峰横杠出现处。`,
        late: `切晚了 ${absStr} ms，切到了元音「${r}」内部稳定处，漏掉了元音最开始的 2–3 个声带振动周期；应向左移到首条周期竖纹。`,
        missed: `漏掉了「${l}」送气结束/元音「${r}」起振点（${tStr}）：在宽带送气气流右端，寻找规则周期竖纹与清晰共振峰横杠亮起处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确在「${l}」送气气流结束、元音「${r}」首条周期竖纹出现处下刀。`,
      };
    } else if (isAff) {
      visualCue = '找塞擦音高频摩擦噪声收敛、底部首条周期竖纹与第一、二共振峰横杠亮起处';
      templates = {
        early: `切早了 ${absStr} ms，把塞擦音「${l}」的高频摩擦尾部误划进了元音「${r}」；应向右移到摩擦噪声消退、首条周期竖纹亮起处。`,
        late: `切晚了 ${absStr} ms，切到了元音「${r}」内部稳定处，漏掉了元音最初的 2–3 个声带振动周期；应向左移到首条周期竖纹。`,
        missed: `漏掉了「${l} → ${r}」浊音起振点（${tStr}）：在高频摩擦突然收敛、低频周期竖纹与第一、二共振峰横杠亮起处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确卡在「${l}」摩擦收敛与元音「${r}」浊音起振交界。`,
      };
    } else {
      visualCue = '紧跟除阻细竖条右侧，找规则周期波形与元音第一、二共振峰横杠亮起的第一帧';
      templates = {
        early: `切早了 ${absStr} ms，落进了不送气塞音「${l}」的短促除阻脉冲内；应向右移到元音「${r}」首条规则周期竖纹出现处。`,
        late: `切晚了 ${absStr} ms，切到了元音「${r}」内部稳定处，漏掉了元音最开始的 2–3 个声带振动周期；应向左移到首条周期竖纹。`,
        missed: `漏掉了「${l}」短除阻后元音「${r}」起振点（${tStr}）：紧贴细爆破竖条右侧，在规则周期竖纹与共振峰亮起处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确把握了不送气塞音「${l}」短 VOT 后的元音起振瞬间。`,
      };
    }
  } else if (ref.category === 'voiced_stop') {
    const isEntry =
      rRole === 'voiced_stop' ||
      rRole === 'voiced_affricate' ||
      rRole === 'coda_voiced_stop' ||
      IPA_VOICED_STOP_RE.test(r) ||
      IPA_VOICED_AFFR_RE.test(r);
    if (isEntry) {
      const leftIsSil = lRole === 'silence' || l === '静音';
      visualCue = '看语谱图最底端（300 Hz 以下），找低频浊声杠（Voice Bar）与小振幅周期波起点';
      templates = {
        early: leftIsSil
          ? `切早了 ${absStr} ms，落进了浊音「${r}」前的静音段；应向右移到语谱图最底端出现低频浊声杠（Voice Bar）的位置。`
          : `切早了 ${absStr} ms，提前切进了前面的「${l}」稳态；应向右移到高次共振峰突然变暗、仅剩底部低频浊声杠的起点。`,
        late: `切晚了 ${absStr} ms，切进了「${r}」的低频浊声杠内部，漏掉了前段闭塞发声；应向左回退到语谱图底部浊声杠刚亮起处。`,
        missed: `漏掉了浊塞音「${r}」低频声杠起点（${tStr}）：在语谱图最底端寻找低频浊声杠（低频细横带）亮起处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确抓住了「${r}」底部低频浊声杠的起始瞬间。`,
      };
    } else {
      visualCue = '找底部低频浊声杠后的轻除阻脉冲，以及元音第一、二共振峰骤然变亮处';
      templates = {
        early: `切早了 ${absStr} ms，落进了浊塞音「${l}」的闭塞低频声杠内部；应向右移到轻除阻后元音「${r}」共振峰骤然亮起处。`,
        late: `切晚了 ${absStr} ms，切进了元音「${r}」内部，把元音开头几周期的过渡留给了「${l}」；应向左回退到除阻释放骤亮那一帧。`,
        missed: `漏掉了浊音「${l} → ${r}」除阻释放点（${tStr}）：在低频浊声杠右端，寻找轻除阻脉冲后元音第一、二共振峰骤然亮起处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），稳稳落在「${l}」低频声杠除阻转入「${r}」的释放点。`,
      };
    }
  } else if (ref.category === 'tap_flap') {
    const isEntry = rRole === 'tap' || IPA_TAP_RE.test(r);
    if (isEntry) {
      visualCue = '找约 20–30 ms 极短波形振幅骤降凹槽 + 共振峰瞬间收窄夹断的左缘';
      templates = {
        early: `切早了 ${absStr} ms，提前切进了前面的${l === '静音' ? '静音段' : `元音「${l}」`}；应向右移到波形振幅与共振峰突然下陷收窄的极短触拍槽起点。`,
        late: `切晚了 ${absStr} ms，切进了闪音「${r}」约 20–30 ms 的极短触拍凹槽内部；应向左回退到振幅骤降的第一帧。`,
        missed: `漏掉了闪音「${r}」起始点（${tStr}）：在波形和语谱图上寻找约 20–30 ms 极短舌尖触拍凹槽（振幅下陷与共振峰收窄）的左缘。`,
        strict: `切分精准（误差 ${signedStr} ms），准确捕捉到极短闪音「${r}」振幅下陷凹槽的起点。`,
      };
    } else {
      visualCue = '找约 20–30 ms 闪音凹槽右端微弱弹舌脉冲后，元音振幅与共振峰迅速恢复处';
      templates = {
        early: `切早了 ${absStr} ms，落进了闪音「${l}」约 20–30 ms 的极短触拍凹槽内部；应向右移到弹舌释放后元音「${r}」共振峰迅速恢复处。`,
        late: `切晚了 ${absStr} ms，拖进了后续元音「${r}」稳态；应向左回退到闪音「${l}」触拍释放、波形振幅重新放大的瞬间。`,
        missed: `漏掉了闪音「${l}」触拍释放点（${tStr}）：在约 20–30 ms 极短能量凹槽右端、微小弹舌脉冲后共振峰恢复处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），精准捕捉到闪音「${l}」瞬时触拍释放后的元音恢复点。`,
      };
    }
  } else if (ref.category === 'devoiced_vowel') {
    visualCue = '找清辅音强噪声退去后，语谱图上无基频竖纹但保留第一、二共振峰轮廓的淡气声段起点';
    templates = {
      early: `切早了 ${absStr} ms，落进了前面清辅音「${l}」的噪声段内；应向右移到辅音强湍流减弱、转入清化元音「${r}」柔和气声共振轮廓处。`,
      late: `切晚了 ${absStr} ms，切进了清化元音「${r}」内部；清化元音缺少周期性声带竖纹，呈现为淡气声共振带，应向左回退到气声共振峰轮廓起点。`,
      missed: `漏掉了高元音清化段「${r}」起点（${tStr}）：清化元音没有周期基频横杠，在语谱图上表现为清辅音后方一段较淡的元音共振峰气声轮廓。`,
      strict: `切分精准（误差 ${signedStr} ms），清晰分开了「${l}」的湍流噪声与无周期气声状清化元音「${r}」。`,
    };
  } else if (ref.category === 'nasal_coda') {
    const codaName = lang === 'ja' || rRole === 'moraic_nasal' ? '拨音' : '鼻韵尾';
    visualCue = '找波形振幅骤降收窄 + 语谱图中高频共振峰突然变暗断崖（仅留低频稳定鼻音带）处';
    templates = {
      early: `切早了 ${absStr} ms，把鼻音化提前切进了开口元音「${l}」内部；应向右移到高次共振峰突然变暗断崖、低频只留稳定鼻共振带的那一瞬间。`,
      late: `切晚了 ${absStr} ms，切进了${codaName}「${r}」稳态内部，把前半段鼻音漏在了元音「${l}」里；应向左回退到波形振幅骤降且第二、三共振峰明显衰减的台阶处。`,
      missed: `漏掉了「${l} → ${r}」${codaName}过渡点（${tStr}）：在元音后寻找波形振幅突然收敛变细、且中高频共振峰陡然变暗的声学台阶切下。`,
      strict: `切分精准（误差 ${signedStr} ms），敏锐捕捉到了从开口元音「${l}」进入${codaName}「${r}」的抗共振能量台阶。`,
    };
  } else if (ref.category === 'coda_liquid') {
    const isDarkL = r === 'ɫ' || rRole === 'coda_lateral';
    if (isDarkL) {
      visualCue = '看语谱图第二共振峰明显向下滑落至低位并趋于平缓的拐点';
      templates = {
        early: `切早了 ${absStr} ms，提前切进了元音「${l}」稳态内部；应向右移到第二共振峰明显下滑至低位并趋平的位置。`,
        late: `切晚了 ${absStr} ms，把暗边音「ɫ」前段的共振峰滑落留在了元音「${l}」里；应向左移到第二共振峰下沉进入窄带平缓段的拐点。`,
        missed: `漏掉了元音「${l}」转暗边音「ɫ」边界（${tStr}）：顺着语谱图第二共振峰明显向下滑落并变弱趋稳的拐点切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确切在元音「${l}」第二共振峰下滑进入暗边音「ɫ」的拐点处。`,
      };
    } else {
      visualCue = '看语谱图第三共振峰大幅下拉靠近第二共振峰的卷舌下探拐点';
      templates = {
        early: `切早了 ${absStr} ms，落进了元音「${l}」稳态内部；应向右移到第三共振峰大幅下拉靠近第二共振峰的卷舌拐点。`,
        late: `切晚了 ${absStr} ms，切进了卷舌尾音「${r}」稳态中段；应向左回退到第三共振峰深度下探刚趋稳的起点。`,
        missed: `漏掉了元音「${l}」转卷舌尾音「${r}」边界（${tStr}）：寻找语谱图第三共振峰大幅向下俯冲靠近第二共振峰的位置切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确切在元音「${l}」第三共振峰下探进入卷舌音「${r}」的拐点处。`,
      };
    }
  } else if (ref.category === 'vowel_end') {
    if (lRole === 'vowel' && rRole === 'vowel') {
      visualCue = '找语谱图第一、二共振峰轨迹明显拐弯转向下一元音目标的位置';
      templates = {
        early: `切早了 ${absStr} ms，落进了前一元音「${l}」稳态；应向右移到第一、二共振峰轨迹转向元音「${r}」的拐点。`,
        late: `切晚了 ${absStr} ms，切进了后一元音「${r}」内部；应向左回退到前一元音「${l}」刚转向新共振峰轨迹处。`,
        missed: `漏掉了元音连缀「${l} → ${r}」分界（${tStr}）：在共振峰横杠明显拐弯或音强/基频微弱谷底处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确把握了连续元音「${l} → ${r}」的共振峰转向拐点。`,
      };
    } else if (lRole === 'vowel' && ctx.isRightStopClosure) {
      const stopHint = ctx.nextAfterSilenceText ? `塞音「${ctx.nextAfterSilenceText}」前的` : '后续';
      visualCue = '找元音末条周期竖纹消失、共振峰横杠中断进入无声空白闭塞段的边缘';
      templates = {
        early: `切早了 ${absStr} ms，提前截断了元音「${l}」尾部的周期振动；应向右移到声带振动消失、进入${stopHint}无声闭塞空白处。`,
        late: `切晚了 ${absStr} ms，切进了${stopHint}无声闭塞空白内部；应向左回退到元音「${l}」末条周期竖纹与共振峰突然中断处。`,
        missed: `漏掉了元音「${l}」结束与闭塞起点（${tStr}）：在元音共振峰横杠突然截断、波形归零进入空白闭塞段的边缘切下。`,
        strict: `切分精准（误差 ${signedStr} ms），干净利落地切断在元音「${l}」转入无声闭塞的瞬间。`,
      };
    } else if (lRole === 'vowel' && CODA_ROLE_LABELS[rRole]) {
      const rDesc = CODA_ROLE_LABELS[rRole];
      visualCue = '找元音周期共振峰横杠结束并转入后续辅音噪声或闭塞的转折点';
      templates = {
        early: `切早了 ${absStr} ms，提前截断了元音「${l}」尾部共振峰；应向右移到转入${rDesc}「${r}」能量特征的转折点。`,
        late: `切晚了 ${absStr} ms，切进了${rDesc}「${r}」内部；应向左回退到元音「${l}」规则周期共振峰结束处。`,
        missed: `漏掉了元音「${l}」转入${rDesc}「${r}」边界（${tStr}）：在元音共振峰消失、辅音噪声或闭塞特征起头处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确切在元音「${l}」结束并转入「${r}」的声学拐点。`,
      };
    } else if (CODA_ROLE_LABELS[lRole]) {
      const segName = `${CODA_ROLE_LABELS[lRole]}「${l}」`;
      visualCue =
        lRole === 'devoiced_vowel'
          ? '看清化元音柔和气声轮廓消散、波形归零的位置'
          : '看尾部共振带或摩擦噪声完全消退、波形振幅归零的收口位置';
      templates = {
        early: `切早了 ${absStr} ms，提前截断了${segName}的尾部能量；应向右移到尾部共鸣或气声完全消退归零处。`,
        late: `切晚了 ${absStr} ms，把后方${ctx.isRightStopClosure ? '无声闭塞空白' : '静音空白'}带进了${segName}；应向左回退到末尾能量归零收口处。`,
        missed: `漏掉了${segName}收尾边界（${tStr}）：在尾部波形衰减归零、语谱图横杠或噪声完全消失处收口。`,
        strict: `切分精准（误差 ${signedStr} ms），干净收束在${segName}尾音完全消退处。`,
      };
    } else {
      visualCue = '看元音末尾周期竖纹与第二共振峰横杠完全消退归零的位置';
      templates = {
        early: `切早了 ${absStr} ms，提前截断了元音「${l}」的自然尾音衰减；应向右移到末条周期竖纹与第二共振峰完全消退处。`,
        late: `切晚了 ${absStr} ms，把后方静音空白带进了元音「${l}」；应向左回退到波形振幅归零、共振峰横杠消退的收口瞬间。`,
        missed: `漏掉了元音「${l}」收尾边界（${tStr}）：观察语谱图共振峰横杠消散与波形振幅归零的收口位置。`,
        strict: `切分精准（误差 ${signedStr} ms），准确收束在元音「${l}」尾音自然消退归零处。`,
      };
    }
  } else {
    // initial_final and connected onset transitions
    const leftIsSil = lRole === 'silence' || l === '静音';
    const leftIsFric = FRICATIVE_ROLE_SET.has(lRole) || IPA_FRICATIVE_RE.test(l);
    const leftIsAffr = lRole === 'affricate_release' || AFFRICATE_TEXT_RE.test(l);
    const leftIsSonorant = SONORANT_OR_GLIDE_ROLE_SET.has(lRole) || NASAL_TEXT_RE.test(l) || LATERAL_TEXT_RE.test(l) || IPA_LIQUID_GLIDE_RE.test(l);
    const leftIsVowelOrCoda = lRole === 'vowel' || lRole === 'devoiced_vowel' || Boolean(CODA_ROLE_LABELS[lRole]);
    const rightIsFric = FRICATIVE_ROLE_SET.has(rRole) || IPA_FRICATIVE_RE.test(r);
    const rightIsSonorant = SONORANT_OR_GLIDE_ROLE_SET.has(rRole) || IPA_NASAL_RE.test(r) || IPA_LIQUID_GLIDE_RE.test(r);

    if (leftIsSil) {
      if (rightIsFric) {
        visualCue = SIBILANT_FRIC_RE.test(r)
          ? '看静音空白右端，找语谱图高频区强咝音噪声纹理出现的第一帧'
          : '看静音空白右端，找语谱图宽带/高频柔和摩擦噪声出现的第一帧';
        templates = {
          early: `切早了 ${absStr} ms，落进了擦音「${r}」前的无声静音段；应向右移到湍流摩擦噪声刚出现的第一帧。`,
          late: `切晚了 ${absStr} ms，切进了擦音「${r}」噪声段内部，把擦音起头漏在了静音里；应向左退回噪声能量升起的起点。`,
          missed: `漏掉了擦音「${r}」起始边界（${tStr}）：在静音空白右端寻找摩擦噪声纹理突然出现的起点切下。`,
          strict: `切分精准（误差 ${signedStr} ms），稳稳落在擦音「${r}」湍流噪声起头的第一帧。`,
        };
      } else if (rightIsSonorant) {
        visualCue = '看静音空白右端，找波形出现小振幅规则周期波与低频弱共振杠的起点';
        templates = {
          early: `切早了 ${absStr} ms，落进了声母「${r}」前的静音段；应向右移到低频周期竖纹与弱共振带出现的位置。`,
          late: `切晚了 ${absStr} ms，切进了声母「${r}」持阻段内部；应向左回退到首条声带周期振动出现处。`,
          missed: `漏掉了声母「${r}」起始边界（${tStr}）：在静音右端寻找低频周期竖纹与共振峰横杠出现的起点。`,
          strict: `切分精准（误差 ${signedStr} ms），准确对齐在声母「${r}」周期振动起音处。`,
        };
      } else {
        visualCue = '找静音结束处波形起振第一周期与元音第一、二共振峰同时亮起的位置';
        templates = {
          early: `切早了 ${absStr} ms，落进了元音「${r}」前的静音空白；应向右移到首条周期竖纹与共振峰横杠亮起处。`,
          late: `切晚了 ${absStr} ms，切进了元音「${r}」内部，吞掉了开头数个振动周期；应向左回退到波形起振与第一、二共振峰出现的第一帧。`,
          missed: `漏掉了零声母元音「${r}」起音点（${tStr}）：在静音右端寻找波形开始周期起伏与清晰共振峰亮起处。`,
          strict: `切分精准（误差 ${signedStr} ms），稳稳抓住了零声母元音「${r}」起振的第一帧。`,
        };
      }
    } else if (leftIsFric) {
      const noiseDesc = SIBILANT_FRIC_RE.test(l)
        ? '高频强咝音摩擦噪声'
        : SOFT_FRIC_RE.test(l)
          ? '轻柔高频擦音噪声'
          : '宽带气流摩擦噪声';
      const rightIsCons = STOP_OR_AFFR_ROLE_SET.has(rRole) || rightIsFric || rightIsSonorant;
      if (rightIsCons) {
        visualCue = '找前方擦音湍流噪声突然消退、转入下一个辅音特征的瞬间';
        templates = {
          early: `切早了 ${absStr} ms，提前截断了擦音「${l}」的尾部摩擦噪声；应向右移到摩擦噪声结束转向「${r}」处。`,
          late: `切晚了 ${absStr} ms，切进了后续辅音「${r}」内部；应向左回退到擦音「${l}」噪声消退瞬间。`,
          missed: `漏掉了「${l} → ${r}」擦音结束点（${tStr}）：在擦音噪声云雾停止、转入下一音段特征处切下。`,
          strict: `切分精准（误差 ${signedStr} ms），干净切在擦音「${l}」结束转向「${r}」的分界上。`,
        };
      } else {
        visualCue = '找上方擦音散点噪声消退、下方规则周期竖纹与元音第一、二共振峰横杠亮起的交界';
        templates = {
          early: `切早了 ${absStr} ms，把擦音「${l}」的${noiseDesc}尾部误划进了元音「${r}」；应向右移到摩擦散点退去、元音第一、二共振峰清晰亮起且出现周期竖纹处。`,
          late: `切晚了 ${absStr} ms，切进了元音「${r}」内部，把元音开头的第一、二共振峰起振段漏给了擦音「${l}」；应向左回退到强周期竖纹建立、擦音高频噪声骤减的瞬间。`,
          missed: `漏掉了「${l} → ${r}」擦音结束/元音起振点（${tStr}）：寻找上方摩擦云雾消退、下方出现规则周期竖纹和明亮第一、二共振杠的交界。`,
          strict: `切分精准（误差 ${signedStr} ms），准确分开了擦音「${l}」湍流噪声与元音「${r}」第一、二共振峰起振瞬间。`,
        };
      }
    } else if (leftIsAffr) {
      visualCue = '找塞擦音高频摩擦突然收束、下方规则周期竖纹与元音共振峰亮起处';
      templates = {
        early: `切早了 ${absStr} ms，把塞擦音「${l}」的高频摩擦尾部误划进了元音「${r}」；应向右移到摩擦噪声消退、周期竖纹亮起处。`,
        late: `切晚了 ${absStr} ms，切进了元音「${r}」内部，截去了元音起头数个振动周期；应向左移到元音第一、二共振峰刚亮起的第一周期。`,
        missed: `漏掉了塞擦音「${l}」转元音「${r}」的起振点（${tStr}）：在高频摩擦突然收敛、低中频出现规则周期竖纹处切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确卡在塞擦音「${l}」摩擦收敛转入元音「${r}」的交界。`,
      };
    } else if (leftIsSonorant) {
      if (NASAL_TEXT_RE.test(l)) {
        visualCue = '找波形振幅骤增台阶 + 语谱图中高频共振峰（第一、二共振峰）突然变亮处';
        templates = {
          early: `切早了 ${absStr} ms，落进了鼻声母「${l}」的低频持阻段内；应向右移到口腔突然打开、振幅骤增且中高频共振峰亮起进入「${r}」处。`,
          late: `切晚了 ${absStr} ms，切进了元音「${r}」内部稳态，把开头过渡留给了鼻音「${l}」；应向左回退到波形振幅骤增、中高频突然变亮那一帧。`,
          missed: `漏掉了鼻声母「${l}」转元音「${r}」分界（${tStr}）：寻找波形振幅突然放大台阶且语谱图中高频共振杠骤亮的位置。`,
          strict: `切分精准（误差 ${signedStr} ms），准确捕捉到鼻声母「${l}」口腔打开转入「${r}」的能量台阶。`,
        };
      } else if (LATERAL_TEXT_RE.test(l)) {
        visualCue = '找舌尖弹开瞬间波形振幅突然跃升 + 语谱图高次共振峰骤亮处';
        templates = {
          early: `切早了 ${absStr} ms，落进了边音「${l}」的舌侧持阻段内；应向右移到舌尖弹开、波形振幅与元音共振峰突然跃升处。`,
          late: `切晚了 ${absStr} ms，切进了元音「${r}」内部稳态；应向左回退到边音「${l}」舌尖释放、共振峰突然变亮那一帧。`,
          missed: `漏掉了边音「${l}」转元音「${r}」分界（${tStr}）：寻找舌尖弹开释放导致波形振幅与共振峰亮度突然跃升的位置。`,
          strict: `切分精准（误差 ${signedStr} ms），准确抓住了边音「${l}」舌尖释放进入「${r}」的瞬间。`,
        };
      } else {
        const isR = l === 'ɹ' || l === 'ɻ';
        visualCue = isR
          ? '看第三共振峰从极低谷底明显回升并进入稳定元音共振峰的拐点'
          : '看第一、二共振峰滑音轨迹离开起点拐弯趋稳进入核心元音处';
        templates = {
          early: `切早了 ${absStr} ms，提前切进了声母「${l}」的滑音过渡段内；应向右移到${isR ? '第三共振峰谷底回升进入' : '共振峰拐点趋稳进入'}元音「${r}」稳态处。`,
          late: `切晚了 ${absStr} ms，切进了元音「${r}」稳态内部；应向左回退到「${l}」滑音拐弯进入稳定共振峰横杠的起点。`,
          missed: `漏掉了滑音/近音「${l} → ${r}」交界（${tStr}）：沿${isR ? '第三共振峰回升' : '共振峰滑移'}轨迹拐弯趋稳的位置切下。`,
          strict: `切分精准（误差 ${signedStr} ms），准确捕捉到「${l}」平滑过渡到元音「${r}」的拐点。`,
        };
      }
    } else if (leftIsVowelOrCoda && (rightIsFric || rightIsSonorant)) {
      const rCue = rightIsFric
        ? `擦音「${r}」的摩擦噪声起头`
        : `声母「${r}」振幅骤降或共振峰减弱的持阻起点`;
      visualCue = rightIsFric
        ? '找前方音段周期横杠消退、上方出现擦音湍流散点噪声的交界'
        : '找前方音段能量饱满区突然下台阶、转入下一声母持阻弱共振带的起点';
      templates = {
        early: `切早了 ${absStr} ms，落进了前一音段「${l}」的尾部；应向右移到${rCue}出现处。`,
        late: `切晚了 ${absStr} ms，切进了下一个音段「${r}」内部；应向左回退到「${l}」结束、${rCue}刚出现的交界。`,
        missed: `漏掉了「${l} → ${r}」音段交界（${tStr}）：寻找「${l}」尾部减弱并出现${rCue}的转折点切下。`,
        strict: `切分精准（误差 ${signedStr} ms），清晰切在了「${l}」转入「${r}」的声学交界处。`,
      };
    } else {
      visualCue = '对比上下游音段的波形振幅包络与语谱图共振峰亮度突变处';
      templates = {
        early: `切早了 ${absStr} ms，落进了前一音段「${l}」尾部；应向右移到「${r}」声学特征起头处。`,
        late: `切晚了 ${absStr} ms，切进了后续音段「${r}」内部；应向左回退到「${l} → ${r}」特征切换点。`,
        missed: `漏掉了「${l} → ${r}」边界（${tStr}）：在波形振幅或语谱图共振峰发生明显切换的转折点切下。`,
        strict: `切分精准（误差 ${signedStr} ms），准确切在「${l} → ${r}」的声学分界处。`,
      };
    }
  }

  return {
    direction,
    diagnosis: selectByStatus(direction, status, templates),
    visualCue,
    fixAction,
  };
}

function findContainingPhoneEntry(phones, t) {
  if (!Array.isArray(phones) || phones.length === 0) return null;
  for (let i = 0; i < phones.length; i++) {
    const p = phones[i];
    if (t > p.xmin + 1e-6 && t < p.xmax - 1e-6) {
      return { phone: p, index: i };
    }
  }
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < phones.length; i++) {
    const p = phones[i];
    if (t >= p.xmin - 1e-4 && t <= p.xmax + 1e-4) {
      const dist = Math.abs(t - (p.xmin + p.xmax) * 0.5);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
  }
  return bestIdx >= 0 ? { phone: phones[bestIdx], index: bestIdx } : null;
}

function classifyInsidePhoneKind(phone, index, phones) {
  const role = phone?.role || '';
  const text = String(phone?.text || '').trim();
  const next = index + 1 < phones.length ? phones[index + 1] : null;
  if (role === 'stop_closure') return 'closure';
  if (role === 'silence' || text === '') {
    const isClosure =
      index > 0 &&
      next &&
      STOP_OR_AFFR_ROLE_SET.has(next.role || '') &&
      phone.xmax - phone.xmin <= 0.18;
    return isClosure ? 'closure' : 'silence';
  }
  if (role === 'devoiced_vowel' || IPA_DEVOICED_VOWEL_RE.test(text)) return 'devoiced_vowel';
  if (role === 'vowel' || role === 'nucleus') return 'vowel';
  if (role === 'aspiration' || IPA_ASPIRATED_RE.test(text)) return 'aspiration';
  if (role === 'stop_release' || role === 'coda_stop_release') return 'stop_release';
  if (role === 'voiced_stop' || role === 'coda_voiced_stop' || IPA_VOICED_STOP_RE.test(text)) {
    return 'voiced_stop';
  }
  if (role === 'affricate_release' || role === 'voiced_affricate' || AFFRICATE_TEXT_RE.test(text)) {
    return 'affricate';
  }
  if (FRICATIVE_ROLE_SET.has(role) || IPA_FRICATIVE_RE.test(text)) return 'fricative';
  if (role === 'coda_nasal' || role === 'moraic_nasal') return 'nasal_coda';
  if (role === 'coda_lateral' || role === 'coda_approximant') return 'coda_liquid';
  if (role === 'tap' || IPA_TAP_RE.test(text)) return 'tap';
  if (SONORANT_OR_GLIDE_ROLE_SET.has(role)) return 'sonorant';
  return 'other';
}

/**
 * Diagnose an extra boundary by locating the exact groundTruth phone interval containing it.
 */
function buildExtraBoundaryPedagogy(exTime, nearestDeltaMs, phones, lang) {
  const hit = findContainingPhoneEntry(phones, exTime);
  const fixAction = '选中并删除此多余边界';

  if (!hit) {
    return {
      insidePhone: null,
      diagnosis: `多余边界位于 ${exTime.toFixed(3)}s，此处没有音段切换，建议选中并删除以合并相邻区间。`,
      visualCue: '检查语谱图对应时间点前后是否处于同一稳定音段内部',
      fixAction,
      shortTag: '多切',
    };
  }

  const { phone, index } = hit;
  const kind = classifyInsidePhoneKind(phone, index, phones);
  const rawLabel = String(phone.text || '').trim();
  const label = rawLabel || (kind === 'closure' ? '闭塞段' : '静音');
  const span = `${phone.xmin.toFixed(3)}–${phone.xmax.toFixed(3)}s`;
  const insidePhone = {
    label,
    role: String(phone.role || ''),
    xmin: phone.xmin,
    xmax: phone.xmax,
    kind,
  };

  const dupHint =
    nearestDeltaMs !== null && Math.abs(nearestDeltaMs) <= 22
      ? `（且紧邻参考边界仅 ${formatMsVal(nearestDeltaMs)} ms，疑似误多切一刀）`
      : '';

  let diagnosis = '';
  let visualCue = '';
  let shortTag = '多切';

  if (kind === 'closure' || kind === 'silence') {
    diagnosis = `多余边界落在无声静音/塞音闭塞段内部（${span}），闭塞期留空即可，无需再切分，建议删除${dupHint}。`;
    visualCue = `看语谱图 ${span} 区间：波形近乎平坦无声、共振峰空白，整段保留为空即可`;
    shortTag = kind === 'closure' ? '多切·闭塞内' : '多切·静音内';
  } else if (kind === 'vowel') {
    diagnosis = `多余边界落在元音「${label}」内部（${span}），这段共振峰横杠是连续的，把同一个元音误切成了两半，建议删去此边界合并${dupHint}。`;
    visualCue = `看语谱图 ${span} 区间：元音第一、二共振峰横杠与周期竖纹连续不断`;
    shortTag = '多切·元音内';
  } else if (kind === 'devoiced_vowel') {
    diagnosis = `多余边界把清化元音「${label}」从中间截断了（${span}），同一清化元音只需切起止两条边界，建议删除合并${dupHint}。`;
    visualCue = `看语谱图 ${span} 区间：柔和气声共振轮廓连续，属同一清化元音`;
    shortTag = '多切·清化元音';
  } else if (kind === 'aspiration' || kind === 'stop_release') {
    const segType = kind === 'aspiration' ? '送气段' : '除阻段';
    diagnosis = `多余边界把「${label}」的${segType}从中间截断了（${span}），同一辅音段只需切起止两条边界，建议删除合并${dupHint}。`;
    visualCue = `看语谱图 ${span} 区间：除阻冲直条至元音起振之间同属「${label}」辅音段`;
    shortTag = kind === 'aspiration' ? '多切·送气段' : '多切·除阻段';
  } else if (kind === 'affricate') {
    diagnosis = `多余边界把塞擦音「${label}」从中间截断了（${span}），除阻冲直条与紧接的摩擦段合为同一塞擦音，建议删除合并${dupHint}。`;
    visualCue = `在切分规范中，塞擦音「${label}」的除阻与摩擦合并为一个音素段`;
    shortTag = '多切·塞擦音内';
  } else if (kind === 'fricative') {
    diagnosis = `多余边界把擦音「${label}」的摩擦段从中间截断了（${span}），同一辅音段只需切起止两条边界，建议删除合并${dupHint}。`;
    visualCue = `看语谱图 ${span} 区间：连续的湍流摩擦噪声同属擦音「${label}」`;
    shortTag = '多切·擦音内';
  } else if (kind === 'voiced_stop') {
    diagnosis = `多余边界把浊塞音「${label}」从中间截断了（${span}），低频浊声杠闭塞与除阻合并为同一浊塞音段，建议删除合并${dupHint}。`;
    visualCue = `浊塞音「${label}」的低频浊声杠与轻除阻合为同一音段，中间无需切分`;
    shortTag = '多切·浊塞音内';
  } else if (kind === 'nasal_coda') {
    const codaWord = lang === 'ja' || phone.role === 'moraic_nasal' ? '拨音' : '鼻韵尾';
    diagnosis = `多余边界把${codaWord}「${label}」从中间截断了（${span}），同一${codaWord}只需切起止两条边界，建议删除合并${dupHint}。`;
    visualCue = `看语谱图 ${span} 区间：低频稳定鼻共振带连续不断，属同一${codaWord}`;
    shortTag = lang === 'ja' || phone.role === 'moraic_nasal' ? '多切·拨音内' : '多切·鼻尾内';
  } else if (kind === 'coda_liquid') {
    diagnosis = `多余边界把流音韵尾「${label}」从中间截断了（${span}），同一韵尾只需切起止两条边界，建议删除合并${dupHint}。`;
    visualCue = `看语谱图 ${span} 区间：共振峰下沉后保持平缓连续，属同一韵尾`;
    shortTag = '多切·流音尾内';
  } else {
    diagnosis = `多余边界把辅音「${label}」从中间截断了（${span}），同一辅音段只需切起止两条边界，建议删除合并${dupHint}。`;
    visualCue = `看语谱图 ${span} 区间：连续声学轨迹同属音素「${label}」`;
    shortTag = '多切·音段内';
  }

  return {
    insidePhone,
    diagnosis,
    visualCue,
    fixAction,
    shortTag,
  };
}

function buildBiasDiagnosis(matches, matchedCount, meanSignedBiasMs) {
  if (matchedCount < 3 || Math.abs(meanSignedBiasMs) < 9.0) return null;
  const dir = meanSignedBiasMs > 0 ? 1 : -1;
  let sameSignCount = 0;
  for (const m of matches) {
    if (m.status === 'missed' || typeof m.deltaMs !== 'number') continue;
    if ((dir > 0 && m.deltaMs > 0) || (dir < 0 && m.deltaMs < 0)) {
      sameSignCount++;
    }
  }
  if (sameSignCount / matchedCount < 0.7) return null;
  const avgStr = formatMsVal(meanSignedBiasMs);
  if (dir > 0) {
    return `你整体习惯偏晚约 ${avgStr} ms（多数边界切进了下一个音段内部），下次请盯紧能量或共振峰横杠突变的第一帧。`;
  }
  return `你整体习惯偏早约 ${avgStr} ms（常提前落点在前一音段尾声），下次可放大语谱图等共振峰或周期竖纹真正亮起再切。`;
}

function buildTopMistakeSummary({
  stuTimes,
  totalRef,
  matches,
  categoryFeedback,
  missedCount,
  extraCount,
  stars,
}) {
  if ((stuTimes.length === 0 && totalRef > 0) || totalRef === 0) return null;
  const imperfect = matches.filter((m) => m.status !== 'strict');
  if (stars === 5 && imperfect.length === 0 && extraCount === 0) return null;
  if (imperfect.length === 0 && extraCount === 0) return null;

  // Rank categories by mistake severity (missed > warn > pass)
  const catScores = new Map();
  for (const m of imperfect) {
    const w = m.status === 'missed' ? 3.0 : m.status === 'warn' ? 2.0 : 0.8;
    catScores.set(m.category, (catScores.get(m.category) || 0) + w);
  }

  let worstCat = null;
  let bestWeight = -1;
  for (const fb of categoryFeedback) {
    const w = catScores.get(fb.category) || 0;
    if (w > bestWeight) {
      bestWeight = w;
      worstCat = fb;
    }
  }

  if (imperfect.length === 0 && extraCount > 0) {
    return `本次参考边界已全部精准命中，主要失分点在 ${extraCount} 处多切（误将同一音段拆开），点击下方条目可跳转核对并删除合并。`;
  }

  const focusParts = [];
  if (worstCat && bestWeight > 0) {
    focusParts.push(`「${worstCat.title}」`);
  }
  if (missedCount > 0) {
    focusParts.push(`「${missedCount} 处漏切」`);
  }
  if (extraCount > 0) {
    focusParts.push(`「${extraCount} 处多切」`);
  }

  const joined =
    focusParts.length <= 1
      ? focusParts[0] || ''
      : focusParts.length === 2
        ? `${focusParts[0]}和${focusParts[1]}`
        : `${focusParts[0]}、${focusParts[1]}与${focusParts[2]}`;

  return `本次最主要失分点在${joined}，点击下方红/黄条目可直接跳到语谱图对应位置边听边看。`;
}

/**
 * Grade a student's TextGrid interval annotation against compiled reference ground truth.
 *
 * @param {object} params
 * @param {Array<{ xmin: number, xmax: number, text?: string }>} params.studentIntervals
 * @param {{ duration: number, phones: Array<object>, events?: Array<object> }} params.groundTruth
 * @param {number} [params.toleranceStrict=0.010] - ±10 ms base strict threshold (seconds)
 * @param {number} [params.tolerancePass=0.020] - ±20 ms base pass threshold (seconds)
 * @param {'L1' | 'L2' | 'L3'} [params.level] - Optional difficulty level for tolerance calibration
 * @param {number} [params.speed] - Optional utterance speaking rate multiplier
 * @param {string} [params.lang] - Optional language code ('zh' | 'ja' | 'en')
 */
export function gradeAnnotation({
  studentIntervals,
  groundTruth,
  toleranceStrict = 0.010,
  tolerancePass = 0.020,
  level,
  speed,
  lang,
}) {
  const duration = Number(groundTruth?.duration) || 0;
  const phones = Array.isArray(groundTruth?.phones) ? groundTruth.phones : [];
  const gradingLang = resolveGradingLang(lang, phones);
  const refs = buildReferenceBoundaries(groundTruth);
  const stuTimes = extractInternalBoundaries(studentIntervals, duration);

  const cal = resolveGradingCalibration({ toleranceStrict, tolerancePass, level, speed });
  const strictMs = cal.effectiveStrictMs;
  const passMs = cal.effectivePassMs;
  const maxMatchDist = cal.maxMatchDist;

  const { refToStudent, stuMatched } = alignBoundariesMonotonic(refs, stuTimes, maxMatchDist);

  const matches = [];
  const missedBoundaries = [];
  let matchedCount = 0;
  let strictCount = 0;
  let passCount = 0;
  let sumAbsMs = 0.0;
  let sumSignedMs = 0.0;

  for (let i = 0; i < refs.length; i++) {
    const r = refs[i];
    const applyCushion = cal.level !== null && isCoarticulatoryBoundary(r);
    const bndStrictMs = Number((strictMs + (applyCushion ? cal.cushionStrictMs : 0)).toFixed(1));
    const bndPassMs = Number((passMs + (applyCushion ? cal.cushionPassMs : 0)).toFixed(1));
    const sIdx = refToStudent[i];
    if (sIdx >= 0) {
      const sT = stuTimes[sIdx];
      const deltaSec = sT - r.time;
      const deltaMs = Number((deltaSec * 1000.0).toFixed(1));
      const absMs = Number(Math.abs(deltaMs).toFixed(1));
      let status = 'warn';
      if (absMs <= bndStrictMs + 1e-6) {
        status = 'strict';
        strictCount++;
        passCount++;
      } else if (absMs <= bndPassMs + 1e-6) {
        status = 'pass';
        passCount++;
      }
      matchedCount++;
      sumAbsMs += absMs;
      sumSignedMs += deltaMs;

      const pedagogy = buildBoundaryPedagogy(r, { status, deltaMs, absMs }, gradingLang);
      matches.push({
        refIndex: r.refIndex,
        refTime: r.time,
        studentTime: sT,
        deltaSec,
        deltaMs,
        absMs,
        status,
        direction: pedagogy.direction,
        strictThresholdMs: bndStrictMs,
        passThresholdMs: bndPassMs,
        category: r.category,
        kind: r.kind,
        label: r.label,
        leftPhone: r.leftPhone,
        rightPhone: r.rightPhone,
        diagnosis: pedagogy.diagnosis,
        visualCue: pedagogy.visualCue,
        fixAction: pedagogy.fixAction,
      });
    } else {
      const pedagogy = buildBoundaryPedagogy(
        r,
        { status: 'missed', deltaMs: null, absMs: null },
        gradingLang
      );
      const missItem = {
        refIndex: r.refIndex,
        refTime: r.time,
        studentTime: null,
        deltaSec: null,
        deltaMs: null,
        absMs: null,
        status: 'missed',
        direction: pedagogy.direction,
        strictThresholdMs: bndStrictMs,
        passThresholdMs: bndPassMs,
        category: r.category,
        kind: r.kind,
        label: r.label,
        leftPhone: r.leftPhone,
        rightPhone: r.rightPhone,
        diagnosis: pedagogy.diagnosis,
        visualCue: pedagogy.visualCue,
        fixAction: pedagogy.fixAction,
      };
      matches.push(missItem);
      missedBoundaries.push(missItem);
    }
  }

  const extraBoundaries = [];
  for (let j = 0; j < stuTimes.length; j++) {
    if (!stuMatched[j]) {
      const sT = stuTimes[j];
      let nearestRefTime = null;
      let nearestDeltaMs = null;
      let best = Infinity;
      for (const r of refs) {
        const d = Math.abs(sT - r.time);
        if (d < best) {
          best = d;
          nearestRefTime = r.time;
          nearestDeltaMs = Number(((sT - r.time) * 1000.0).toFixed(1));
        }
      }
      const exPedagogy = buildExtraBoundaryPedagogy(sT, nearestDeltaMs, phones, gradingLang);
      extraBoundaries.push({
        time: sT,
        nearestRefTime,
        nearestDeltaMs,
        ...exPedagogy,
      });
    }
  }

  const totalRef = refs.length;
  const missedCount = missedBoundaries.length;
  const extraCount = extraBoundaries.length;
  const strictRate = totalRef > 0 ? strictCount / totalRef : 0.0;
  const passRate = totalRef > 0 ? passCount / totalRef : 0.0;
  const recall = totalRef > 0 ? matchedCount / totalRef : 0.0;
  const precision = stuTimes.length > 0 ? matchedCount / stuTimes.length : 0.0;
  const f1 = precision + recall > 0 ? (2.0 * precision * recall) / (precision + recall) : 0.0;
  const meanAbsErrorMs = matchedCount > 0 ? Number((sumAbsMs / matchedCount).toFixed(1)) : 0.0;
  const meanSignedBiasMs = matchedCount > 0 ? Number((sumSignedMs / matchedCount).toFixed(1)) : 0.0;
  const evaluationMode = '声学边界切分精测（时间轴对齐）';

  // Composite score (0..100) & 1..5 stars
  // Incorporates Precision/Recall harmonic weighting and uncapped redundancy penalty
  // so spamming dense cuts cannot farm high scores.
  let score = 0;
  if (totalRef === 0) {
    score = 0;
  } else if (cal.level === null) {
    const baseAccuracy = 60.0 * passRate + 25.0 * strictRate + 15.0 * recall;
    const precisionWeight = extraCount > 0 ? (2.0 * precision) / (1.0 + precision) : 1.0;
    const extraPenaltyPts = (extraCount / Math.max(1, totalRef)) * 28.0;
    const errPenaltyPts = matchedCount > 0 ? Math.min(18.0, Math.max(0.0, (meanAbsErrorMs - 8.0) * 0.45)) : 20.0;
    score = Math.round(
      Math.max(0, Math.min(100, baseAccuracy * precisionWeight - extraPenaltyPts - errPenaltyPts))
    );
  } else {
    const cfg = cal.cfg;
    let partialPassCredit = 0.0;
    for (const m of matches) {
      if (m.status === 'strict' || m.status === 'pass') {
        partialPassCredit += 1.0;
      } else if (m.status === 'warn' && m.absMs !== null) {
        const span = Math.max(1.0, cal.maxMatchMs - m.passThresholdMs);
        const wideFraction = Math.max(0.0, Math.min(1.0, 1.0 - (m.absMs - m.passThresholdMs) / span));
        partialPassCredit += cfg.partialWideWeight * wideFraction;
      }
    }
    const effectivePassRate = partialPassCredit / totalRef;
    const baseAccuracy = 60.0 * effectivePassRate + 25.0 * strictRate + 15.0 * recall;
    const precisionWeight = extraCount > 0 ? (2.0 * precision) / (1.0 + precision) : 1.0;
    const extraPenaltyPts = (extraCount / Math.max(1, totalRef)) * cfg.extraPenaltyFactor;
    const errGraceMs = Math.max(6.0, strictMs * cfg.errGraceFactor);
    const errPenaltyPts =
      matchedCount > 0
        ? Math.min(cfg.errCap, Math.max(0.0, (meanAbsErrorMs - errGraceMs) * cfg.errSlope))
        : 20.0;
    score = Math.round(
      Math.max(0, Math.min(100, baseAccuracy * precisionWeight - extraPenaltyPts - errPenaltyPts))
    );
  }

  let stars = 1;
  if (totalRef === 0) stars = 1;
  else if (score >= 90 && missedCount === 0 && extraCount === 0) stars = 5;
  else if (score >= 78 && extraCount <= Math.max(1, Math.floor(totalRef * 0.25))) stars = 4;
  else if (score >= 62) stars = 3;
  else if (score >= 42) stars = 2;
  else stars = 1;

  // Overall warm phonetics summary (zero CS jargon)
  const biasHint =
    matchedCount > 0 && Math.abs(meanSignedBiasMs) >= 6
      ? `整体存在${meanSignedBiasMs > 0 ? '偏晚' : '偏早'}倾向（平均约 ${Math.abs(meanSignedBiasMs)} 毫秒），`
      : '';
  const severeOverSeg = totalRef > 0 && extraCount >= Math.max(3, totalRef);
  let summary = '';
  if (totalRef === 0) {
    summary = '当前题干无有效参考音段边界，无法完成切分评分。';
  } else if (stuTimes.length === 0) {
    summary = `尚未在「我的切分」层插入任何边界（本题共需切出 ${totalRef} 处音段边界）。请在编辑模式下点选语谱图或波形上的声学分界处，按 Enter 键插入边界；静音与塞音闭塞保持留空即可，清塞音从除阻冲直条起切。`;
  } else if (severeOverSeg) {
    summary = `多切严重（共多切 ${extraCount} 处冗余边界，精确率仅 ${Math.round(precision * 100)}%），请删除多余切分，仅在真实声学边界处落点。`;
  } else if (matchedCount === 0) {
    summary = '已检测到切分边界，但与参考位置偏差较大；建议放大语谱图，先从最明显的静音、除阻冲直条与元音起振处开始对齐。';
  } else if (stars === 5) {
    summary = `切分非常精准！平均误差仅 ${meanAbsErrorMs} 毫秒，所有参考边界均稳定落在理想范围内。`;
  } else if (stars === 4) {
    summary = `整体表现良好，${biasHint}个别声学过渡边界微调后会更加理想。`;
  } else if (stars === 3) {
    const parts = [];
    if (missedCount > 0) parts.push(`漏切 ${missedCount} 处`);
    if (extraCount > 0) parts.push(`多切 ${extraCount} 处`);
    const extraStr = parts.length > 0 ? `（${parts.join('、')}）` : '';
    summary = `基本抓住了主要音段轮廓${extraStr}，${biasHint}建议结合语谱图警示线逐一核对偏差较大的边界。`;
  } else {
    summary = `当前边界偏差或漏切较多，${biasHint}不妨先放慢语速听辨，再对照参考答案层的声学事件标记重新尝试。`;
  }

  // Group category-specific phonetic feedback
  const catBuckets = new Map();
  for (const m of matches) {
    if (!catBuckets.has(m.category)) {
      catBuckets.set(m.category, []);
    }
    catBuckets.get(m.category).push(m);
  }

  const categoryFeedback = [];
  for (const [catKey, list] of catBuckets.entries()) {
    const meta = CATEGORY_META[catKey] || CATEGORY_META.initial_final;
    const matched = list.filter((x) => x.status !== 'missed');
    const missed = list.length - matched.length;
    const catMeanAbs =
      matched.length > 0
        ? Number((matched.reduce((a, b) => a + b.absMs, 0) / matched.length).toFixed(1))
        : null;
    const catMeanBias =
      matched.length > 0
        ? Number((matched.reduce((a, b) => a + b.deltaMs, 0) / matched.length).toFixed(1))
        : null;

    const catStrictMs =
      list.length > 0
        ? list.reduce((a, b) => a + (b.strictThresholdMs ?? strictMs), 0) / list.length
        : strictMs;
    const catPassMs =
      list.length > 0
        ? list.reduce((a, b) => a + (b.passThresholdMs ?? passMs), 0) / list.length
        : passMs;

    let status = 'good';
    let advice = meta.goodAdvice;

    if (missed > 0) {
      status = 'miss';
      advice = meta.missAdvice;
    } else if (catMeanAbs !== null && catMeanAbs > catStrictMs + 1e-6) {
      status = catMeanAbs > catPassMs + 1e-6 ? 'warn' : 'ok';
      if (catMeanBias !== null && catMeanBias <= -6.0) {
        advice = meta.earlyAdvice;
      } else if (catMeanBias !== null && catMeanBias >= 6.0) {
        advice = meta.lateAdvice;
      } else {
        advice = `该类边界平均偏差约 ${catMeanAbs} 毫秒，时早时晚不够稳定，建议结合波形周期与语谱图共振峰边缘双重确认。`;
      }
    }

    categoryFeedback.push({
      category: catKey,
      title: meta.title,
      count: list.length,
      matched: matched.length,
      missed,
      meanAbsMs: catMeanAbs,
      meanBiasMs: catMeanBias,
      status,
      advice,
    });
  }

  const biasDiagnosis = buildBiasDiagnosis(matches, matchedCount, meanSignedBiasMs);
  const topMistakeSummary = buildTopMistakeSummary({
    stuTimes,
    totalRef,
    matches,
    categoryFeedback,
    missedCount,
    extraCount,
    stars,
  });

  return {
    duration,
    level: cal.level,
    toleranceStrictMs: strictMs,
    tolerancePassMs: passMs,
    effectiveStrictMs: strictMs,
    effectivePassMs: passMs,
    baseToleranceStrictMs: cal.baseStrictMs,
    baseTolerancePassMs: cal.basePassMs,
    maxMatchWindowMs: cal.maxMatchMs,
    totalRef,
    totalStudent: stuTimes.length,
    matchedCount,
    missedCount,
    extraCount,
    strictCount,
    passCount,
    strictRate: Number(strictRate.toFixed(4)),
    passRate: Number(passRate.toFixed(4)),
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    evaluationMode,
    meanAbsErrorMs,
    meanSignedBiasMs,
    score,
    stars,
    summary,
    biasDiagnosis,
    topMistakeSummary,
    matches,
    missedBoundaries,
    extraBoundaries,
    categoryFeedback,
    studentIntervals: Array.isArray(studentIntervals) ? studentIntervals.map((iv) => ({ ...iv })) : [],
  };
}

function formatMissedCanvasLabel(m) {
  const right = m.rightPhone && m.rightPhone !== '静音' ? m.rightPhone : '';
  const left = m.leftPhone && m.leftPhone !== '静音' ? m.leftPhone : '';
  if (m.category === 'vot_voicing' && left) return `漏切 ${left}起振`;
  if (m.category === 'vowel_end' && left) return `漏切 ${left}尾`;
  if (right) return `漏切 ${right}`;
  if (left) return `漏切 ${left}`;
  return '漏切';
}

/**
 * Helper to generate concise, actionable Chinese diagnostic intervals for Tier 4 (`误差提示`).
 */
/**
 * Shared exact/nearest DP boundary resolver used by both `buildDiffIntervals`
 * and `buildGradingOverlayStyle` so text badges (`✓`) and interval colors
 * can NEVER contradict each other even when adjacent boundaries are < 2 ms apart.
 */
function classifyStudentBoundary(t, matches, extraBoundaries) {
  const MAX_LOOKUP_TOL = 0.002;
  let bestKind = null;
  let bestRecord = null;
  let bestDist = Infinity;

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (m.studentTime === null || m.studentTime === undefined) continue;
    const d = Math.abs(m.studentTime - t);
    if (d <= MAX_LOOKUP_TOL && d < bestDist - 1e-9) {
      bestDist = d;
      bestKind = 'match';
      bestRecord = m;
    }
  }

  for (let i = 0; i < extraBoundaries.length; i++) {
    const ex = extraBoundaries[i];
    const d = Math.abs(ex.time - t);
    // Strict nearest wins; on exact tie (within 1e-9) prefer extra consistently in both views
    if (d <= MAX_LOOKUP_TOL && d <= bestDist + 1e-9) {
      if (d < bestDist - 1e-9 || bestKind === null) {
        bestDist = d;
        bestKind = 'extra';
        bestRecord = ex;
      } else if (Math.abs(d - bestDist) <= 1e-9) {
        bestKind = 'extra';
        bestRecord = ex;
      }
    }
  }

  if (!bestKind || !bestRecord) return null;
  return { kind: bestKind, record: bestRecord };
}

export function buildDiffIntervals(gradeResult) {
  const duration = Number(gradeResult?.duration) || 0;
  const studentIntervals = gradeResult?.studentIntervals || [];
  if (studentIntervals.length === 0) return [];

  const matches = gradeResult.matches || [];
  const missedBoundaries = gradeResult.missedBoundaries || [];
  const extraBoundaries = gradeResult.extraBoundaries || [];

  const boundaryNote = (t) => {
    const resolved = classifyStudentBoundary(t, matches, extraBoundaries);
    if (!resolved) return null;
    if (resolved.kind === 'extra') {
      return { isStrict: false, text: resolved.record.shortTag || '多切' };
    }
    const m = resolved.record;
    if (m.status === 'strict') return { isStrict: true, text: '' };
    const absStr = formatMsVal(m.absMs ?? m.deltaMs ?? 0);
    if (m.deltaMs > 0) return { isStrict: false, text: `偏晚${absStr}ms←` };
    if (m.deltaMs < 0) return { isStrict: false, text: `偏早${absStr}ms→` };
    return { isStrict: true, text: '' };
  };

  return studentIntervals.map((iv) => {
    const notes = [];
    let hasStrictBoundary = false;

    if (iv.xmin > ENDPOINT_EPS) {
      const nL = boundaryNote(iv.xmin);
      if (nL) {
        if (nL.isStrict) hasStrictBoundary = true;
        else if (nL.text) notes.push(`左:${nL.text}`);
      }
    }

    const missedInside = missedBoundaries.filter(
      (m) => m.refTime > iv.xmin + 0.005 && m.refTime < iv.xmax - 0.005
    );
    if (missedInside.length === 1) {
      notes.push(formatMissedCanvasLabel(missedInside[0]));
    } else if (missedInside.length === 2) {
      notes.push(
        `${formatMissedCanvasLabel(missedInside[0])} · ${formatMissedCanvasLabel(missedInside[1])}`
      );
    } else if (missedInside.length > 2) {
      notes.push(`${formatMissedCanvasLabel(missedInside[0])} 等${missedInside.length}处`);
    }

    if (iv.xmax < duration - ENDPOINT_EPS) {
      const nR = boundaryNote(iv.xmax);
      if (nR) {
        if (nR.isStrict) hasStrictBoundary = true;
        else if (nR.text) notes.push(`右:${nR.text}`);
      }
    }

    if (notes.length === 0 && hasStrictBoundary) {
      notes.push('✓');
    }

    return {
      xmin: iv.xmin,
      xmax: iv.xmax,
      text: notes.join(' | '),
    };
  });
}

// ---------------------------------------------------------------------------
// T·Grid StyleDocument Grading Overlay Builder
// ---------------------------------------------------------------------------

function createBaseStyleDocument(prevStyle) {
  if (prevStyle && typeof prevStyle === 'object') {
    return {
      schemaVersion: 1,
      paletteId: prevStyle.paletteId || 'warm-academic',
      bwPrintMode: Boolean(prevStyle.bwPrintMode),
      showLegendInExport: Boolean(prevStyle.showLegendInExport),
      swatchLabels: { ...(prevStyle.swatchLabels || {}) },
      ...(prevStyle.globalInterval ? { globalInterval: { ...prevStyle.globalInterval } } : {}),
      ...(prevStyle.globalBoundary ? { globalBoundary: { ...prevStyle.globalBoundary } } : {}),
      ...(prevStyle.globalPoint ? { globalPoint: { ...prevStyle.globalPoint } } : {}),
      tierStyles: { ...(prevStyle.tierStyles || {}) },
      rules: Array.isArray(prevStyle.rules) ? prevStyle.rules.map((r) => ({ ...r })) : [],
      intervalOverrides: Array.isArray(prevStyle.intervalOverrides)
        ? prevStyle.intervalOverrides
            .filter((o) => !String(o.id || '').startsWith('psl-grade-'))
            .map((o) => ({ ...o, style: { ...o.style } }))
        : [],
      boundaryOverrides: Array.isArray(prevStyle.boundaryOverrides)
        ? prevStyle.boundaryOverrides
            .filter((o) => !String(o.id || '').startsWith('psl-grade-'))
            .map((o) => ({ ...o, style: { ...o.style } }))
        : [],
      pointOverrides: Array.isArray(prevStyle.pointOverrides)
        ? prevStyle.pointOverrides.map((o) => ({ ...o, style: { ...o.style } }))
        : [],
      ...(prevStyle.orphaned ? { orphaned: { ...prevStyle.orphaned } } : {}),
      ...(prevStyle.layoutPrefs ? { layoutPrefs: { ...prevStyle.layoutPrefs } } : {}),
    };
  }
  return {
    schemaVersion: 1,
    paletteId: 'warm-academic',
    bwPrintMode: false,
    showLegendInExport: false,
    swatchLabels: {},
    tierStyles: {},
    rules: [],
    intervalOverrides: [],
    boundaryOverrides: [],
    pointOverrides: [],
  };
}

/**
 * Build a T·Grid StyleDocument with color-coded practice intervals and
 * acoustic-extending warning boundary lines (`extendToAcoustic: true`).
 *
 * @param {object | null | undefined} prevStyle - Existing T·Grid StyleDocument
 * @param {number} studentTierIdx - Student practice tier index
 * @param {number} gtTierIdx - Reference answer tier index
 * @param {number | null | undefined} diffTierIdx - Diagnostic diff tier index (optional)
 * @param {object} gradeResult - Output of gradeAnnotation()
 * @param {object} [options] - Optional tier names / studentIntervals override
 * @returns {object} Updated StyleDocument compatible with T·Grid
 */
export function buildGradingOverlayStyle(
  prevStyle,
  studentTierIdx,
  gtTierIdx,
  diffTierIdx,
  gradeResult,
  options = {}
) {
  const doc = createBaseStyleDocument(prevStyle);
  const studentTierName = options.studentTierName || `练习层`;
  const gtTierName = options.gtTierName || `参考答案`;
  const diffTierName = options.diffTierName || `批改提示`;

  const duration = Number(gradeResult?.duration) || 0;
  const strictMs = gradeResult?.effectiveStrictMs ?? gradeResult?.toleranceStrictMs ?? 10;
  const passMs = gradeResult?.effectivePassMs ?? gradeResult?.tolerancePassMs ?? 20;
  const warnLineMs = options.warnBoundaryMs ?? Math.max(15, strictMs);
  const studentIntervals = options.studentIntervals || gradeResult?.studentIntervals || [];
  const matches = gradeResult?.matches || [];
  const extraBoundaries = gradeResult?.extraBoundaries || [];
  const missedBoundaries = gradeResult?.missedBoundaries || [];

  // Subtle tier header styling
  if (typeof studentTierIdx === 'number' && studentTierIdx >= 0) {
    doc.tierStyles[`#${studentTierIdx}`] = {
      ...(doc.tierStyles[`#${studentTierIdx}`] || {}),
      labelBg: '#EFF6FF',
      labelColor: '#1E40AF',
    };
  }
  if (typeof gtTierIdx === 'number' && gtTierIdx >= 0) {
    doc.tierStyles[`#${gtTierIdx}`] = {
      ...(doc.tierStyles[`#${gtTierIdx}`] || {}),
      labelBg: '#F0FDF4',
      labelColor: '#166534',
      intervalDefault: {
        fillColor: '#F8FAFC',
        fillOpacity: 0.4,
        borderColor: '#64748B',
        textColor: '#334155',
      },
    };
  }
  if (typeof diffTierIdx === 'number' && diffTierIdx >= 0) {
    doc.tierStyles[`#${diffTierIdx}`] = {
      ...(doc.tierStyles[`#${diffTierIdx}`] || {}),
      labelBg: '#FFFBEB',
      labelColor: '#92400E',
    };
  }

  // Helper: evaluate worst error status for a boundary timestamp using the same DP resolver as buildDiffIntervals
  const evaluateBoundarySeverity = (t) => {
    if (t <= ENDPOINT_EPS || t >= duration - ENDPOINT_EPS) return { level: 0, absMs: 0 };
    const resolved = classifyStudentBoundary(t, matches, extraBoundaries);
    if (!resolved) return { level: 0, absMs: 0 };
    if (resolved.kind === 'extra') return { level: 3, absMs: 999 };
    const m = resolved.record;
    if (m.status === 'strict') return { level: 1, absMs: m.absMs };
    if (m.status === 'pass') return { level: 2, absMs: m.absMs };
    if (m.status === 'warn') return { level: 3, absMs: m.absMs };
    if (m.absMs <= strictMs + 1e-6) return { level: 1, absMs: m.absMs };
    if (m.absMs <= passMs + 1e-6) return { level: 2, absMs: m.absMs };
    return { level: 3, absMs: m.absMs };
  };

  // 1. Color practice tier intervals (and diff tier if present) by accuracy:
  //    soft green (<=10ms), soft amber (10-20ms), soft red (>20ms or extra/missed inside)
  const INTERVAL_PALETTE = {
    1: { fillColor: '#DCFCE7', fillOpacity: 0.48, borderColor: '#16A34A', textColor: '#14532D' }, // 精准淡绿
    2: { fillColor: '#FEF3C7', fillOpacity: 0.50, borderColor: '#D97706', textColor: '#78350F' }, // 合格淡琥珀
    3: { fillColor: '#FEE2E2', fillOpacity: 0.52, borderColor: '#DC2626', textColor: '#7F1D1D' }, // 偏差淡红
  };

  if (typeof studentTierIdx === 'number' && studentTierIdx >= 0) {
    for (let idx = 0; idx < studentIntervals.length; idx++) {
      const iv = studentIntervals[idx];
      const leftSev = evaluateBoundarySeverity(iv.xmin);
      const rightSev = evaluateBoundarySeverity(iv.xmax);
      let worst = Math.max(leftSev.level, rightSev.level);

      // Check if a missed reference boundary falls strictly inside this student interval
      for (const miss of missedBoundaries) {
        if (miss.refTime > iv.xmin + 0.005 && miss.refTime < iv.xmax - 0.005) {
          worst = 3;
          break;
        }
      }

      if (worst > 0) {
        const stylePatch = { ...INTERVAL_PALETTE[worst] };
        doc.intervalOverrides.push({
          id: `psl-grade-iv-stu-${idx}`,
          tierIndex: studentTierIdx,
          tierName: studentTierName,
          itemIndex: idx,
          xmin: iv.xmin,
          xmax: iv.xmax,
          textSnapshot: String(iv.text || ''),
          style: stylePatch,
        });

        if (typeof diffTierIdx === 'number' && diffTierIdx >= 0) {
          doc.intervalOverrides.push({
            id: `psl-grade-iv-diff-${idx}`,
            tierIndex: diffTierIdx,
            tierName: diffTierName,
            itemIndex: idx,
            xmin: iv.xmin,
            xmax: iv.xmax,
            textSnapshot: '',
            style: { ...stylePatch, fillOpacity: 0.35 },
          });
        }
      }
    }
  }

  // 2. Boundary warning lines extending upward across the spectrogram (`extendToAcoustic: true`)
  let bndSeq = 0;

  // 2a. Matched student boundaries exceeding strict tolerance & warn threshold
  if (typeof studentTierIdx === 'number' && studentTierIdx >= 0) {
    for (const m of matches) {
      if (m.studentTime !== null && m.status !== 'strict' && m.absMs > warnLineMs) {
        const severe = m.status === 'warn' || (m.status !== 'pass' && m.absMs > passMs);
        doc.boundaryOverrides.push({
          id: `psl-grade-bnd-err-${bndSeq++}`,
          tierIndex: studentTierIdx,
          tierName: studentTierName,
          time: m.studentTime,
          style: {
            strokeColor: severe ? '#DC2626' : '#D97706',
            strokeWidth: severe ? 2 : 1.5,
            strokeDash: 'dashed',
            extendToAcoustic: true,
          },
        });
      }
    }

    // 2b. Extra student boundaries (多切)
    for (const ex of extraBoundaries) {
      doc.boundaryOverrides.push({
        id: `psl-grade-bnd-extra-${bndSeq++}`,
        tierIndex: studentTierIdx,
        tierName: studentTierName,
        time: ex.time,
        style: {
          strokeColor: '#9333EA',
          strokeWidth: 1.5,
          strokeDash: 'dotted',
          extendToAcoustic: true,
        },
      });
    }
  }

  // 2c. Missed reference boundaries (漏切) — shoot straight up across spectrogram from reference tier
  if (typeof gtTierIdx === 'number' && gtTierIdx >= 0) {
    for (const miss of missedBoundaries) {
      doc.boundaryOverrides.push({
        id: `psl-grade-bnd-miss-${bndSeq++}`,
        tierIndex: gtTierIdx,
        tierName: gtTierName,
        time: miss.refTime,
        style: {
          strokeColor: '#DC2626',
          strokeWidth: 2,
          strokeDash: 'dotted',
          extendToAcoustic: true,
        },
      });
    }
  }

  return doc;
}
