import test from 'node:test';
import assert from 'node:assert/strict';
import {
  absorbRightTextAndShift,
  computeSequentialRefill,
  deleteBoundaryAndPushText,
  detectPauseAfterTokenIndices,
  findContiguousNonEmptyRun,
  findIntervalRangeByBounds,
  selectIntervalReviewPeaks,
  shiftTextRightFrom,
  smartJoinText,
  splitIntervalAndPullText,
  syncReviewCutsWithIntervals
} from '../src/utils/textSlip.ts';
import {
  commitToTimeline,
  createHistoryTimeline,
  getCurrentSnapshot,
  produceTgMutation,
  setTimelineCursor
} from '../src/store/historyModel.ts';
import {
  findShortcutConflicts,
  getShortcutEntry
} from '../src/shortcuts/registry.ts';

function makeIntervals(texts, step = 0.3, start = 0) {
  return texts.map((text, idx) => ({
    xmin: Number((start + idx * step).toFixed(6)),
    xmax: Number((start + (idx + 1) * step).toFixed(6)),
    text
  }));
}

function boundsOf(intervals) {
  return intervals.map((iv) => [iv.xmin, iv.xmax]);
}

function textsOf(intervals) {
  return intervals.map((iv) => iv.text);
}

// ============================================================================
// 1. Contiguous non-empty run safety brake
// ============================================================================

test('findContiguousNonEmptyRun locates maximal non-empty run and stops at empty intervals', () => {
  const ivs = makeIntervals(['', '我', '爱', '你', '   ', '他', '好']);
  assert.deepEqual(findContiguousNonEmptyRun(ivs, 1), { start: 1, end: 3 });
  assert.deepEqual(findContiguousNonEmptyRun(ivs, 2), { start: 1, end: 3 });
  assert.deepEqual(findContiguousNonEmptyRun(ivs, 3), { start: 1, end: 3 });
  assert.deepEqual(findContiguousNonEmptyRun(ivs, 5), { start: 5, end: 6 });

  assert.equal(findContiguousNonEmptyRun(ivs, 0), null);
  assert.equal(findContiguousNonEmptyRun(ivs, 4), null);
  assert.equal(findContiguousNonEmptyRun(ivs, -1), null);
  assert.equal(findContiguousNonEmptyRun(ivs, 7), null);
});

// ============================================================================
// 2. Smart CJK / Latin / IPA text joining
// ============================================================================

test('smartJoinText joins CJK seamlessly and inserts a single space between Latin/IPA tokens', () => {
  assert.equal(smartJoinText('我', '爱'), '我爱');
  assert.equal(smartJoinText('春风', '得意'), '春风得意');
  assert.equal(smartJoinText('𠮷', '野'), '𠮷野');
  assert.equal(smartJoinText('t', 'a'), 't a');
  assert.equal(smartJoinText('tʰ', 'aː'), 'tʰ aː');
  assert.equal(smartJoinText('t͡s', 'ə̃'), 't͡s ə̃');
  assert.equal(smartJoinText('hello', 'world'), 'hello world');
  assert.equal(smartJoinText('a ', 'b'), 'a b');
  assert.equal(smartJoinText('a', ' b'), 'a b');
  assert.equal(smartJoinText('', '爱'), '爱');
  assert.equal(smartJoinText('我', '   '), '我');
  assert.equal(smartJoinText('我', '爱', '/'), '我/爱');
});

// ============================================================================
// 3. Operation 1: absorbRightTextAndShift (漏切 1 刀 - 合并文字并前移)
// ============================================================================

test('absorbRightTextAndShift merges right text and shifts phrase left without touching boundaries or next sentence', () => {
  const ivs = makeIntervals(['我', '爱', '你', '们', '', '下', '句']);
  const origBounds = boundsOf(ivs);

  const res = absorbRightTextAndShift(ivs, 0);
  assert.equal(res.changed, true);
  assert.deepEqual(res.affectedRange, { start: 0, end: 3 });
  assert.equal(res.emptiedTailIndex, 3);
  assert.deepEqual(boundsOf(res.intervals), origBounds);
  assert.deepEqual(textsOf(res.intervals), ['我爱', '你', '们', '', '', '下', '句']);

  // Original array must remain unmodified (pure function)
  assert.deepEqual(textsOf(ivs), ['我', '爱', '你', '们', '', '下', '句']);
});

test('absorbRightTextAndShift uses space join for IPA/Latin tokens and supports custom joinSep', () => {
  const ivs = makeIntervals(['tʰ', 'aː', 'p', 'i']);
  const res = absorbRightTextAndShift(ivs, 0);
  assert.equal(res.changed, true);
  assert.deepEqual(textsOf(res.intervals), ['tʰ aː', 'p', 'i', '']);

  const custom = absorbRightTextAndShift(ivs, 0, '-');
  assert.deepEqual(textsOf(custom.intervals), ['tʰ-aː', 'p', 'i', '']);
});

test('absorbRightTextAndShift returns changed=false at phrase tail or tier end', () => {
  const ivs = makeIntervals(['我', '爱', '', '他']);
  const atPause = absorbRightTextAndShift(ivs, 1);
  assert.equal(atPause.changed, false);
  assert.equal(atPause.affectedRange, null);
  assert.deepEqual(textsOf(atPause.intervals), ['我', '爱', '', '他']);

  const atEnd = absorbRightTextAndShift(ivs, 3);
  assert.equal(atEnd.changed, false);
  assert.equal(atEnd.affectedRange, null);
});

// ============================================================================
// 4. Operation 2: shiftTextRightFrom (文字整体后移)
// ============================================================================

test('shiftTextRightFrom empties current cell, spills into trailing empty slot, and never affects next sentence', () => {
  const ivs = makeIntervals(['我', '爱', '你', '们', '', '下', '句']);
  const origBounds = boundsOf(ivs);

  const res = shiftTextRightFrom(ivs, 0);
  assert.equal(res.changed, true);
  assert.equal(res.mergedTail, false);
  assert.deepEqual(res.affectedRange, { start: 0, end: 4 });
  assert.deepEqual(boundsOf(res.intervals), origBounds);
  assert.deepEqual(textsOf(res.intervals), ['', '我', '爱', '你', '们', '下', '句']);
});

test('shiftTextRightFrom merges final two texts at tier end so zero text is lost', () => {
  const ivs = makeIntervals(['我', '爱', '你', '们']);
  const origBounds = boundsOf(ivs);

  const res = shiftTextRightFrom(ivs, 0);
  assert.equal(res.changed, true);
  assert.equal(res.mergedTail, true);
  assert.deepEqual(res.affectedRange, { start: 0, end: 3 });
  assert.deepEqual(boundsOf(res.intervals), origBounds);
  assert.deepEqual(textsOf(res.intervals), ['', '我', '爱', '你们']);

  // Starting from the very last interval of the tier refuses to drop text
  const lastOnly = shiftTextRightFrom(ivs, 3);
  assert.equal(lastOnly.changed, false);
  assert.deepEqual(textsOf(lastOnly.intervals), ['我', '爱', '你', '们']);
});

test('shiftTextRightFrom returns changed=false when anchor is empty', () => {
  const ivs = makeIntervals(['', '我', '爱']);
  const res = shiftTextRightFrom(ivs, 0);
  assert.equal(res.changed, false);
  assert.equal(res.affectedRange, null);
});

// ============================================================================
// 5. Operation 3: splitIntervalAndPullText (漏切 1 刀 - 补充切分并前移文字)
// ============================================================================

test('splitIntervalAndPullText splits missed cut in 我爱你们 and pulls right phrase left without crossing pause', () => {
  const ivs = [
    { xmin: 0.0, xmax: 0.6, text: '我' },
    { xmin: 0.6, xmax: 0.9, text: '爱' },
    { xmin: 0.9, xmax: 1.2, text: '你' },
    { xmin: 1.2, xmax: 1.5, text: '们' },
    { xmin: 1.5, xmax: 2.0, text: '' },
    { xmin: 2.0, xmax: 2.4, text: '下句' }
  ];

  const res = splitIntervalAndPullText(ivs, 0, 0.3);
  assert.equal(res.changed, true);
  assert.equal(res.newRightIndex, 1);
  assert.equal(res.pulledCount, 3);
  assert.equal(res.emptiedTailIndex, 4);
  assert.deepEqual(res.intervals, [
    { xmin: 0.0, xmax: 0.3, text: '我' },
    { xmin: 0.3, xmax: 0.6, text: '爱' },
    { xmin: 0.6, xmax: 0.9, text: '你' },
    { xmin: 0.9, xmax: 1.2, text: '们' },
    { xmin: 1.2, xmax: 1.5, text: '' },
    { xmin: 1.5, xmax: 2.0, text: '' },
    { xmin: 2.0, xmax: 2.4, text: '下句' }
  ]);
});

test('splitIntervalAndPullText behaves like normal split when right neighbor is empty or at tier end', () => {
  const ivs = [
    { xmin: 0.0, xmax: 0.6, text: '我' },
    { xmin: 0.6, xmax: 1.0, text: '' },
    { xmin: 1.0, xmax: 1.6, text: '下句' }
  ];
  const res = splitIntervalAndPullText(ivs, 0, 0.3);
  assert.equal(res.changed, true);
  assert.equal(res.newRightIndex, 1);
  assert.equal(res.pulledCount, 0);
  assert.equal(res.emptiedTailIndex, -1);
  assert.deepEqual(textsOf(res.intervals), ['我', '', '', '下句']);

  // Rejects splitTime too close to boundary (within 1e-4 margin)
  const tooClose = splitIntervalAndPullText(ivs, 0, 0.00005);
  assert.equal(tooClose.changed, false);
  const outOfRange = splitIntervalAndPullText(ivs, 0, 0.7);
  assert.equal(outOfRange.changed, false);
});

// ============================================================================
// 6. Operation 4: deleteBoundaryAndPushText (多切 1 刀 - 删界并后移文字)
// ============================================================================

test('deleteBoundaryAndPushText merges over-segmented 我 and pushes 爱你们 into trailing empty slot', () => {
  const ivs = [
    { xmin: 0.0, xmax: 0.2, text: '我' },
    { xmin: 0.2, xmax: 0.4, text: '爱' },
    { xmin: 0.4, xmax: 0.7, text: '你' },
    { xmin: 0.7, xmax: 1.0, text: '们' },
    { xmin: 1.0, xmax: 1.3, text: '' },
    { xmin: 1.3, xmax: 1.8, text: '下句' }
  ];

  const res = deleteBoundaryAndPushText(ivs, 0.2);
  assert.equal(res.changed, true);
  assert.equal(res.mergedIndex, 0);
  assert.equal(res.pushedCount, 3);
  assert.deepEqual(res.intervals, [
    { xmin: 0.0, xmax: 0.4, text: '我' },
    { xmin: 0.4, xmax: 0.7, text: '爱' },
    { xmin: 0.7, xmax: 1.0, text: '你' },
    { xmin: 1.0, xmax: 1.3, text: '们' },
    { xmin: 1.3, xmax: 1.8, text: '下句' }
  ]);
});

test('deleteBoundaryAndPushText preserves all text by merging last two when run reaches tier end', () => {
  const ivs = [
    { xmin: 0.0, xmax: 0.2, text: '我' },
    { xmin: 0.2, xmax: 0.4, text: '爱' },
    { xmin: 0.4, xmax: 0.7, text: '你' },
    { xmin: 0.7, xmax: 1.0, text: '们' }
  ];

  const res = deleteBoundaryAndPushText(ivs, 0.2);
  assert.equal(res.changed, true);
  assert.equal(res.mergedIndex, 0);
  assert.equal(res.pushedCount, 3);
  assert.deepEqual(res.intervals, [
    { xmin: 0.0, xmax: 0.4, text: '我' },
    { xmin: 0.4, xmax: 0.7, text: '爱' },
    { xmin: 0.7, xmax: 1.0, text: '你们' }
  ]);

  // Only 2 intervals total: deleting the only interior boundary preserves both texts in merged cell
  const twoOnly = [
    { xmin: 0.0, xmax: 0.5, text: '我' },
    { xmin: 0.5, xmax: 1.0, text: '爱' }
  ];
  const mergedTwo = deleteBoundaryAndPushText(twoOnly, 0.5);
  assert.equal(mergedTwo.changed, true);
  assert.equal(mergedTwo.mergedIndex, 0);
  assert.equal(mergedTwo.pushedCount, 0);
  assert.deepEqual(mergedTwo.intervals, [{ xmin: 0.0, xmax: 1.0, text: '我爱' }]);
});

test('deleteBoundaryAndPushText keeps right text directly when left is empty (no extra blank)', () => {
  const ivs = [
    { xmin: 0.0, xmax: 0.2, text: '' },
    { xmin: 0.2, xmax: 0.5, text: '我' },
    { xmin: 0.5, xmax: 0.8, text: '爱' }
  ];

  const res = deleteBoundaryAndPushText(ivs, 0.2);
  assert.equal(res.changed, true);
  assert.equal(res.mergedIndex, 0);
  assert.equal(res.pushedCount, 0);
  assert.deepEqual(res.intervals, [
    { xmin: 0.0, xmax: 0.5, text: '我' },
    { xmin: 0.5, xmax: 0.8, text: '爱' }
  ]);

  // Non-matching boundary time is a safe no-op
  const miss = deleteBoundaryAndPushText(ivs, 0.99);
  assert.equal(miss.changed, false);
});

// ============================================================================
// 7. Pause token index detection
// ============================================================================

test('detectPauseAfterTokenIndices detects Chinese punctuation, English punctuation, and multi-space pauses', () => {
  assert.deepEqual(
    detectPauseAfterTokenIndices('春风，安静，听得清', ['春', '风', '安', '静', '听', '得', '清']),
    [1, 3]
  );

  assert.deepEqual(
    detectPauseAfterTokenIndices('风！雨？停了。走吧；慢点：好、行——嗯…完', [
      '风',
      '雨',
      '停',
      '了',
      '走',
      '吧',
      '慢',
      '点',
      '好',
      '行',
      '嗯',
      '完'
    ]),
    [0, 1, 3, 5, 7, 8, 9, 10]
  );

  assert.deepEqual(
    detectPauseAfterTokenIndices('Hello, world; how  are you?', [
      'Hello',
      'world',
      'how',
      'are',
      'you'
    ]),
    [0, 1, 2]
  );

  // Attached punctuation mode (e.g. whitespace split without stripping edge punctuation)
  assert.deepEqual(
    detectPauseAfterTokenIndices('Hello, world. Go', ['Hello,', 'world.', 'Go']),
    [0, 1]
  );

  // Multi-space pause vs single-space non-pause
  assert.deepEqual(detectPauseAfterTokenIndices('我爱  你们', ['我', '爱', '你', '们']), [1]);
  assert.deepEqual(detectPauseAfterTokenIndices('我 爱 你 们', ['我', '爱', '你', '们']), []);

  // Line break pause
  assert.deepEqual(detectPauseAfterTokenIndices('春风\n安静', ['春', '风', '安', '静']), [1]);

  // IPA length mark U+02D0 must NOT be confused with colon ':'
  assert.deepEqual(detectPauseAfterTokenIndices('tʰ aː p i', ['tʰ', 'aː', 'p', 'i']), []);
});

// ============================================================================
// 8. Shortcut registry registration & zero conflict guarantee
// ============================================================================

test('text-slip shortcuts are registered without conflicts in shortcut registry', () => {
  const absorb = getShortcutEntry('edit.absorbRightTextAndShift');
  const shiftRight = getShortcutEntry('edit.shiftTextRightFrom');

  assert.ok(absorb, 'edit.absorbRightTextAndShift should be registered');
  assert.ok(shiftRight, 'edit.shiftTextRightFrom should be registered');
  assert.equal(absorb.label, '合并文字并前移');
  assert.equal(shiftRight.label, '文字整体后移');
  assert.equal(absorb.scope, 'edit');
  assert.equal(shiftRight.scope, 'edit');

  for (const key of absorb.keys) {
    assert.deepEqual(findShortcutConflicts(absorb.id, key), []);
  }
  for (const key of shiftRight.keys) {
    assert.deepEqual(findShortcutConflicts(shiftRight.id, key), []);
  }
});

// ============================================================================
// 9. Single-step atomic undo via historyModel
// ============================================================================

test('text-slip mutations commit as a single atomic history step and revert cleanly on one undo', () => {
  const initialTg = {
    name: 'slip.TextGrid',
    xmin: 0,
    xmax: 1.5,
    tiers: [
      {
        kind: 'intervalTier',
        name: '汉字',
        xmin: 0,
        xmax: 1.5,
        intervals: [
          { xmin: 0.0, xmax: 0.6, text: '我' },
          { xmin: 0.6, xmax: 0.9, text: '爱' },
          { xmin: 0.9, xmax: 1.2, text: '你' },
          { xmin: 1.2, xmax: 1.5, text: '们' }
        ],
        points: []
      }
    ]
  };

  let timeline = createHistoryTimeline('open', 'slip.TextGrid', {
    tg: initialTg,
    selection: { kind: 'interval', tierIndex: 0, itemIndex: 0 },
    hiddenTierIndices: [],
    playRange: null
  });

  const produced = produceTgMutation(initialTg, (_draft, ctx) => {
    const dTier = ctx.editTier(0);
    if (!dTier || dTier.kind !== 'intervalTier') return false;
    const res = splitIntervalAndPullText(dTier.intervals, 0, 0.3);
    if (!res.changed) return false;
    dTier.intervals = res.intervals;
  });
  assert.equal(produced.changed, true);

  timeline = commitToTimeline(
    timeline,
    {
      type: 'split-interval',
      title: '补充切分并前移文字',
      detail: '汉字 · 0.300s（前移 3 格文字）',
      icon: 'split',
      tierName: '汉字',
      focusTime: 0.3
    },
    {
      tg: produced.nextTg,
      selection: { kind: 'interval', tierIndex: 0, itemIndex: 1 },
      hiddenTierIndices: [],
      playRange: null
    }
  );

  assert.equal(timeline.entries.length, 1);
  assert.deepEqual(
    textsOf(getCurrentSnapshot(timeline).tg.tiers[0].intervals),
    ['我', '爱', '你', '们', '']
  );

  // Single undo restores exact original intervals
  timeline = setTimelineCursor(timeline, -1);
  assert.deepEqual(getCurrentSnapshot(timeline).tg.tiers[0].intervals, initialTg.tiers[0].intervals);
});

// ============================================================================
// 10. Post-split review helpers (range sync, on-demand peaks, sequential refill)
// ============================================================================

test('findIntervalRangeByBounds locates exact subrange even after earlier splits shift indices', () => {
  const ivs = [
    { xmin: 0.0, xmax: 0.5, text: '前1' },
    { xmin: 0.5, xmax: 1.0, text: '前2' },
    { xmin: 1.0, xmax: 1.4, text: '我' },
    { xmin: 1.4, xmax: 1.8, text: '爱' },
    { xmin: 1.8, xmax: 2.2, text: '你' },
    { xmin: 2.2, xmax: 3.0, text: '' }
  ];

  assert.deepEqual(findIntervalRangeByBounds(ivs, 1.0, 2.2), {
    startIndex: 2,
    endIndex: 4,
    count: 3
  });
  assert.equal(findIntervalRangeByBounds(ivs, 1.0, 2.5), null);
  assert.equal(findIntervalRangeByBounds(ivs, 2.2, 1.0), null);
});

test('syncReviewCutsWithIntervals keeps review alive across in-range edits, preserves pins/active span, and drops on range break', () => {
  const ivs = [
    { xmin: 0.0, xmax: 1.0, text: '前' },
    { xmin: 1.0, xmax: 1.2, text: '' }, // leading non-speech blank
    { xmin: 1.2, xmax: 1.5, text: '我' },
    { xmin: 1.5, xmax: 1.7, text: '爱' }, // manually inserted cut at 1.7
    { xmin: 1.7, xmax: 1.9, text: '' },
    { xmin: 1.9, xmax: 2.2, text: '你' },
    { xmin: 2.2, xmax: 3.0, text: '' }
  ];

  const synced = syncReviewCutsWithIntervals(ivs, {
    originalXmin: 1.0,
    originalXmax: 2.2,
    activeXmin: 1.2,
    activeXmax: 2.2,
    prevCuts: [1.2, 1.5, 1.9],
    prevConfidences: [1, 0.3, 0.9],
    prevPinnedCutTimes: new Map([[2, 1.9]])
  });

  assert.ok(synced);
  assert.equal(synced.startItemIndex, 1);
  assert.equal(synced.currentCount, 5);
  assert.deepEqual(synced.cuts, [1.2, 1.5, 1.7, 1.9]);
  // Preserved old confidences for 1.2 (1), 1.5 (0.3), 1.9 (0.9); new cut 1.7 -> 1
  assert.deepEqual(synced.cutConfidences, [1, 0.3, 1, 0.9]);
  // Pin on 1.9 shifted from index 2 -> index 3 cleanly
  assert.equal(synced.pinnedCutTimes.get(3), 1.9);
  assert.equal(synced.pinnedCutTimes.size, 1);
  assert.equal(synced.activeXmin, 1.2);
  assert.equal(synced.activeXmax, 2.2);

  // Collapsing range down to 1 interval returns null
  const collapsed = syncReviewCutsWithIntervals(
    [
      { xmin: 0.0, xmax: 1.0, text: '前' },
      { xmin: 1.0, xmax: 2.2, text: '我爱你' },
      { xmin: 2.2, xmax: 3.0, text: '' }
    ],
    {
      originalXmin: 1.0,
      originalXmax: 2.2,
      activeXmin: 1.0,
      activeXmax: 2.2,
      prevCuts: [1.5],
      prevConfidences: [0.5],
      prevPinnedCutTimes: new Map()
    }
  );
  assert.equal(collapsed, null);
});

test('selectIntervalReviewPeaks returns at most 2 strongest peaks >= 35ms apart strictly inside hovered interval', () => {
  const peaks = [
    { timeSec: 0.5, strength: 0.99 }, // outside interval
    { timeSec: 1.01, strength: 0.95 }, // within 15ms of xmin=1.0
    { timeSec: 1.15, strength: 0.7 },
    { timeSec: 1.17, strength: 0.92 }, // strongest, suppresses 1.15 (20ms < 35ms)
    { timeSec: 1.28, strength: 0.85 }, // second strongest (110ms >= 35ms from 1.17)
    { timeSec: 1.42, strength: 0.6 }, // third, exceeds maxCount=2
    { timeSec: 1.49, strength: 0.99 } // within 15ms of xmax=1.5
  ];

  const picked = selectIntervalReviewPeaks(
    peaks,
    { xmin: 1.0, xmax: 1.5 },
    [1.0, 1.5],
    { edgeMarginSec: 0.015, minPeakSpacingSec: 0.035, maxCount: 2 }
  );

  assert.deepEqual(
    picked.map((p) => p.timeSec),
    [1.17, 1.28]
  );
});

test('computeSequentialRefill maps exact, excess, and shortage cleanly without mutating originalTokens', () => {
  const tokens = ['我', '刚', '点', '了', '一', '杯', '冰', '美', '式'];

  const exact = computeSequentialRefill(tokens, 9);
  assert.deepEqual(exact, {
    texts: ['我', '刚', '点', '了', '一', '杯', '冰', '美', '式'],
    relation: 'exact',
    diffCount: 0
  });

  const excess = computeSequentialRefill(tokens, 11);
  assert.deepEqual(excess, {
    texts: ['我', '刚', '点', '了', '一', '杯', '冰', '美', '式', '', ''],
    relation: 'excess',
    diffCount: 2
  });

  const shortage = computeSequentialRefill(tokens, 7);
  assert.deepEqual(shortage, {
    texts: ['我', '刚', '点', '了', '一', '杯', '冰美式'],
    relation: 'shortage',
    diffCount: 2
  });

  // Latin/IPA shortage uses smart space joining
  const ipaShort = computeSequentialRefill(['tʰ', 'aː', 'p', 'i'], 2);
  assert.deepEqual(ipaShort, {
    texts: ['tʰ', 'aː p i'],
    relation: 'shortage',
    diffCount: 2
  });

  // Immutable originalTokens still recovers 1-to-1 after user adds cuts back
  const recovered = computeSequentialRefill(tokens, 9);
  assert.deepEqual(recovered?.texts, tokens);
});

// ============================================================================
// 11. Silence Firewall Markers (sil / sp / pau / <sil> / [sp] / # / _) & Time Holes
// ============================================================================

test('silence markers act as uncrossable & unmergeable firewalls across all textSlip operations', () => {
  const ivs = makeIntervals(['他', '说', 'sil', '下', '句']);

  // 1. findContiguousNonEmptyRun stops before 'sil' and returns null on 'sil' itself
  assert.deepEqual(findContiguousNonEmptyRun(ivs, 0), { start: 0, end: 1 });
  assert.equal(findContiguousNonEmptyRun(ivs, 2), null);
  assert.deepEqual(findContiguousNonEmptyRun(ivs, 3), { start: 3, end: 4 });

  // 2. absorbRightTextAndShift refuses to fuse '说' + 'sil' into '说sil' or absorb from 'sil'
  const absorbBeforeSil = absorbRightTextAndShift(ivs, 1);
  assert.equal(absorbBeforeSil.changed, false);
  assert.deepEqual(textsOf(absorbBeforeSil.intervals), ['他', '说', 'sil', '下', '句']);

  const absorbOnSil = absorbRightTextAndShift(ivs, 2);
  assert.equal(absorbOnSil.changed, false);

  // Absorbing at index 0 merges '他说', leaves cell 1 '', and NEVER pulls 'sil' or '下句' left!
  const absorbAt0 = absorbRightTextAndShift(ivs, 0);
  assert.equal(absorbAt0.changed, true);
  assert.deepEqual(textsOf(absorbAt0.intervals), ['他说', '', 'sil', '下', '句']);

  // 3. shiftTextRightFrom stops before 'sil'/'sp' without overwriting the silence marker
  const ivsSp = makeIntervals(['我', '爱', '[sp]', '你']);
  const shiftBeforeSp = shiftTextRightFrom(ivsSp, 0);
  assert.equal(shiftBeforeSp.changed, true);
  assert.equal(shiftBeforeSp.mergedTail, true);
  assert.deepEqual(textsOf(shiftBeforeSp.intervals), ['', '我爱', '[sp]', '你']);
  assert.equal(shiftTextRightFrom(ivsSp, 1).changed, false);
  assert.equal(shiftTextRightFrom(ivsSp, 2).changed, false);

  // 4. splitIntervalAndPullText stops pulling before 'sp'/'<sil>'/'#'/'_'
  const splitIvs = [
    { xmin: 0.0, xmax: 0.6, text: '他' },
    { xmin: 0.6, xmax: 0.9, text: '说' },
    { xmin: 0.9, xmax: 1.2, text: 'SP' },
    { xmin: 1.2, xmax: 1.6, text: '好' }
  ];
  const splitRes = splitIntervalAndPullText(splitIvs, 0, 0.3);
  assert.equal(splitRes.changed, true);
  assert.deepEqual(textsOf(splitRes.intervals), ['他', '说', '', 'SP', '好']);

  // 5. deleteBoundaryAndPushText never merges '他' + 'sil' into '他sil' and never overwrites 'sp'
  const delAtSil = deleteBoundaryAndPushText(
    [
      { xmin: 0.0, xmax: 0.4, text: '他' },
      { xmin: 0.4, xmax: 0.8, text: 'sil' },
      { xmin: 0.8, xmax: 1.2, text: '好' }
    ],
    0.4
  );
  assert.equal(delAtSil.changed, false);

  const delPushToPau = deleteBoundaryAndPushText(
    [
      { xmin: 0.0, xmax: 0.2, text: '我' },
      { xmin: 0.2, xmax: 0.5, text: '爱' },
      { xmin: 0.5, xmax: 0.8, text: '你' },
      { xmin: 0.8, xmax: 1.1, text: '<pau>' },
      { xmin: 1.1, xmax: 1.5, text: '他' }
    ],
    0.2
  );
  assert.equal(delPushToPau.changed, true);
  assert.deepEqual(textsOf(delPushToPau.intervals), ['我', '爱你', '<pau>', '他']);
});

test('physical time holes (> 1e-6s gap) block run expansion, text slip, and boundary deletion', () => {
  // Missing [0.6, 0.8] physical gap between '爱' and '你'
  const gapped = [
    { xmin: 0.0, xmax: 0.3, text: '我' },
    { xmin: 0.3, xmax: 0.6, text: '爱' },
    { xmin: 0.8, xmax: 1.1, text: '你' },
    { xmin: 1.1, xmax: 1.4, text: '' }
  ];

  assert.deepEqual(findContiguousNonEmptyRun(gapped, 0), { start: 0, end: 1 });
  assert.deepEqual(findContiguousNonEmptyRun(gapped, 2), { start: 2, end: 2 });

  // absorbRightTextAndShift at index 1 refuses to jump across [0.6, 0.8] gap
  assert.equal(absorbRightTextAndShift(gapped, 1).changed, false);

  // shiftTextRightFrom at index 0 stays within [0..1] and does not spill across [0.6, 0.8]
  const shifted = shiftTextRightFrom(gapped, 0);
  assert.equal(shifted.changed, true);
  assert.deepEqual(textsOf(shifted.intervals), ['', '我爱', '你', '']);

  // deleteBoundaryAndPushText refuses non-contiguous boundary and stops pushing before physical gap
  assert.equal(deleteBoundaryAndPushText(gapped, 0.6).changed, false);
  const pushed = deleteBoundaryAndPushText(gapped, 0.3);
  assert.equal(pushed.changed, true);
  assert.deepEqual(pushed.intervals, [
    { xmin: 0.0, xmax: 0.6, text: '我爱' },
    { xmin: 0.8, xmax: 1.1, text: '你' },
    { xmin: 1.1, xmax: 1.4, text: '' }
  ]);
});
