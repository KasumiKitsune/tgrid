import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatchDeleteTierToTemplate,
  applyBatchDeleteTierToTg,
  applyBatchInsertTierToTemplate,
  applyBatchInsertTierToTg,
  buildDeleteMap,
  buildInsertMap,
  findMatchingTierIndexForDelete,
  formatBatchDeleteTierToast,
  formatBatchInsertTierToast,
  resolveDefaultBatchTierName
} from '../src/corpus/batchTierOps.ts';
import { CorpusDraftManager, getCorpusUnsavedSummary } from '../src/corpus/draftManager.ts';

function makeTg(name, xmin, xmax, tiers) {
  return {
    name,
    xmin,
    xmax,
    tiers: tiers.map((t) =>
      t.kind === 'intervalTier'
        ? {
            kind: 'intervalTier',
            name: t.name,
            xmin,
            xmax,
            intervals: t.intervals ?? [{ xmin, xmax, text: t.text ?? '' }],
            points: []
          }
        : {
            kind: 'textTier',
            name: t.name,
            xmin,
            xmax,
            intervals: [],
            points: t.points ?? []
          }
    )
  };
}

test('batchDeleteTier: matches by name+kind across reordered items and preserves immutability', () => {
  const tgA = makeTg('01_haiyang.TextGrid', 0, 1.2, [
    { kind: 'intervalTier', name: '字词', text: '海洋' },
    { kind: 'intervalTier', name: '音标', text: 'xai jaŋ' },
    { kind: 'textTier', name: '备注' }
  ]);
  // In word B, 音标 is at index 0 instead of 1
  const tgB = makeTg('02_shuiguo.TextGrid', 0, 0.85, [
    { kind: 'intervalTier', name: '音标', text: 'ʂuei kuo' },
    { kind: 'intervalTier', name: '字词', text: '水果' }
  ]);

  const spec = { tierName: '音标', tierKind: 'intervalTier', tierIndex: 1 };

  const resA = applyBatchDeleteTierToTg(tgA, spec);
  assert.equal(resA.status, 'deleted');
  assert.equal(resA.deletedIndex, 1);
  assert.deepEqual(
    resA.tg.tiers.map((t) => t.name),
    ['字词', '备注']
  );
  // Original untouched
  assert.equal(tgA.tiers.length, 3);

  const resB = applyBatchDeleteTierToTg(tgB, spec);
  assert.equal(resB.status, 'deleted');
  assert.equal(resB.deletedIndex, 0);
  assert.deepEqual(
    resB.tg.tiers.map((t) => t.name),
    ['字词']
  );
});

test('batchDeleteTier: picks closest index on duplicate names, normalizes NFC tier names, and guards against deleting wrong named tier', () => {
  const tgDup = makeTg('dup.TextGrid', 0, 1.0, [
    { kind: 'intervalTier', name: '注释' },
    { kind: 'intervalTier', name: '字词' },
    { kind: 'intervalTier', name: '注释' }
  ]);
  const idx = findMatchingTierIndexForDelete(tgDup, {
    tierName: '注释',
    tierKind: 'intervalTier',
    tierIndex: 2
  });
  assert.equal(idx, 2);

  // NFC vs NFD decomposed tier names match cleanly across platforms
  const tgNfd = makeTg('nfd.TextGrid', 0, 1.0, [
    { kind: 'intervalTier', name: '字词' },
    { kind: 'intervalTier', name: 'cafe\u0301' }
  ]);
  const resNfd = applyBatchDeleteTierToTg(tgNfd, {
    tierName: 'caf\u00e9',
    tierKind: 'intervalTier',
    tierIndex: 1
  });
  assert.equal(resNfd.status, 'deleted');
  assert.equal(resNfd.deletedIndex, 1);

  // Word C does NOT have 临时层; its tier at index 1 is named 音标 -> must NOT delete 音标
  const tgDifferent = makeTg('diff.TextGrid', 0, 1.0, [
    { kind: 'intervalTier', name: '字词' },
    { kind: 'intervalTier', name: '音标' }
  ]);
  const resMissing = applyBatchDeleteTierToTg(tgDifferent, {
    tierName: '临时层',
    tierKind: 'intervalTier',
    tierIndex: 1
  });
  assert.equal(resMissing.status, 'skipped-not-found');

  // Unnamed tier falls back to same index + same kind
  const tgUnnamed = makeTg('unnamed.TextGrid', 0, 1.0, [
    { kind: 'intervalTier', name: '字词' },
    { kind: 'textTier', name: '' }
  ]);
  const resUnnamed = applyBatchDeleteTierToTg(tgUnnamed, {
    tierName: '',
    tierKind: 'textTier',
    tierIndex: 1
  });
  assert.equal(resUnnamed.status, 'deleted');
  assert.equal(resUnnamed.deletedIndex, 1);
});

test('batchDeleteTier: skips entry with only 1 remaining tier', () => {
  const tgSingle = makeTg('single.TextGrid', 0, 0.5, [{ kind: 'intervalTier', name: '音标' }]);
  const res = applyBatchDeleteTierToTg(tgSingle, {
    tierName: '音标',
    tierKind: 'intervalTier',
    tierIndex: 0
  });
  assert.equal(res.status, 'skipped-last-tier');

  const tplSingle = [{ name: '音标', kind: 'intervalTier' }];
  const tplRes = applyBatchDeleteTierToTemplate(tplSingle, {
    tierName: '音标',
    tierKind: 'intervalTier',
    tierIndex: 0
  });
  assert.equal(tplRes.changed, false);
  assert.equal(tplRes.template.length, 1);
});

test('batchInsertTier: respects each entry xmin/xmax and supports above/below/end for interval & text tiers', () => {
  const tgShort = makeTg('short.TextGrid', 0.1, 0.75, [
    { kind: 'intervalTier', name: '字词' },
    { kind: 'intervalTier', name: '音标' }
  ]);
  const tgLong = makeTg('long.TextGrid', 0, 2.45, [
    { kind: 'intervalTier', name: '音标' },
    { kind: 'intervalTier', name: '字词' },
    { kind: 'textTier', name: '备注' }
  ]);

  const specBelow = {
    kind: 'intervalTier',
    name: '声调',
    position: 'below',
    anchorTierName: '音标',
    anchorTierKind: 'intervalTier',
    anchorTierIndex: 1
  };

  const rShort = applyBatchInsertTierToTg(tgShort, specBelow);
  assert.equal(rShort.insertedIndex, 2);
  const newShort = rShort.tg.tiers[2];
  assert.equal(newShort.kind, 'intervalTier');
  assert.equal(newShort.name, '声调');
  assert.equal(newShort.xmin, 0.1);
  assert.equal(newShort.xmax, 0.75);
  assert.deepEqual(newShort.intervals, [{ xmin: 0.1, xmax: 0.75, text: '' }]);
  assert.deepEqual(newShort.points, []);

  // In tgLong, 音标 is at index 0 -> inserted below at index 1, with [0, 2.45]
  const rLong = applyBatchInsertTierToTg(tgLong, specBelow);
  assert.equal(rLong.insertedIndex, 1);
  const newLong = rLong.tg.tiers[1];
  assert.equal(newLong.xmin, 0);
  assert.equal(newLong.xmax, 2.45);
  assert.deepEqual(newLong.intervals, [{ xmin: 0, xmax: 2.45, text: '' }]);

  // Insert textTier at end
  const specEndPoint = {
    kind: 'textTier',
    name: resolveDefaultBatchTierName('textTier', 2),
    position: 'end'
  };
  const rPoint = applyBatchInsertTierToTg(tgShort, specEndPoint);
  assert.equal(rPoint.insertedIndex, 2);
  const ptTier = rPoint.tg.tiers[2];
  assert.equal(ptTier.kind, 'textTier');
  assert.equal(ptTier.name, '点层 3');
  assert.equal(ptTier.xmin, 0.1);
  assert.equal(ptTier.xmax, 0.75);
  assert.deepEqual(ptTier.intervals, []);
  assert.deepEqual(ptTier.points, []);

  // Template sync
  const nextTpl = applyBatchInsertTierToTemplate(
    [
      { name: '字词', kind: 'intervalTier' },
      { name: '音标', kind: 'intervalTier' }
    ],
    {
      kind: 'intervalTier',
      position: 'above',
      anchorTierName: '音标',
      anchorTierKind: 'intervalTier',
      anchorTierIndex: 1
    },
    '声调'
  );
  assert.deepEqual(
    nextTpl.map((t) => t.name),
    ['字词', '声调', '音标']
  );
});

test('batchTierOps: toast formatters and CorpusDraftManager unsaved summary integration', () => {
  const delMsg = formatBatchDeleteTierToast({
    tierLabel: '音标',
    deletedCount: 8,
    skippedLastTierCount: 1,
    skippedNotFoundCount: 2,
    skippedErrorCount: 0,
    updatedTemplate: true
  });
  assert.equal(delMsg.isError, false);
  assert.match(delMsg.message, /成功 8 条/);
  assert.match(delMsg.message, /1 条仅剩最后 1 层/);
  assert.match(delMsg.message, /2 条未找到匹配层/);

  const insMsg = formatBatchInsertTierToast({
    tierName: '区间层 4',
    kind: 'intervalTier',
    insertedCount: 10,
    skippedErrorCount: 0,
    updatedTemplate: true
  });
  assert.equal(insMsg.isError, false);
  assert.match(insMsg.message, /全部 10 条词条/);
  assert.match(insMsg.message, /区间层 4/);

  // Draft manager integration: batch modifying 3 entries updates unsaved counts
  const mgr = new CorpusDraftManager();
  const entries = [
    { id: '01_a', tg: makeTg('01_a.TextGrid', 0, 1.0, [{ kind: 'intervalTier', name: '字词' }, { kind: 'intervalTier', name: '音标' }]) },
    { id: '02_b', tg: makeTg('02_b.TextGrid', 0, 1.5, [{ kind: 'intervalTier', name: '字词' }, { kind: 'intervalTier', name: '音标' }]) },
    { id: '03_c', tg: makeTg('03_c.TextGrid', 0, 0.9, [{ kind: 'intervalTier', name: '字词' }]) }
  ];
  for (const e of entries) {
    const res = applyBatchDeleteTierToTg(e.tg, { tierName: '音标', tierKind: 'intervalTier', tierIndex: 1 });
    if (res.status === 'deleted') {
      mgr.setDraft('proj_batch', {
        itemId: e.id,
        tgRelPath: `${e.id}.TextGrid`,
        tg: res.tg,
        format: 'longText',
        baseFingerprint: null,
        hadDiskTextGrid: true,
        ipaPreview: '',
        updatedAt: Date.now()
      });
    }
  }

  const summary = getCorpusUnsavedSummary(
    {
      activeItemId: '01_a',
      writable: true,
      dirtyCount: mgr.getDirtyCount('proj_batch'),
      unsavedItemIds: mgr.getUnsavedItemIds('proj_batch'),
      projectIndexDirty: true
    },
    true
  );
  assert.equal(summary.unsavedCount, 2);
  assert.equal(summary.otherUnsavedCount, 1);
  assert.equal(summary.hasPendingSave, true);
});

test('batchTierOps: buildDeleteMap and buildInsertMap remap tier indices accurately', () => {
  // Delete first, middle, and last tier
  assert.deepEqual(
    Array.from(buildDeleteMap(3, 0).entries()),
    [
      [1, 0],
      [2, 1]
    ]
  );
  assert.deepEqual(
    Array.from(buildDeleteMap(4, 1).entries()),
    [
      [0, 0],
      [2, 1],
      [3, 2]
    ]
  );
  assert.deepEqual(
    Array.from(buildDeleteMap(3, 2).entries()),
    [
      [0, 0],
      [1, 1]
    ]
  );
  assert.deepEqual(Array.from(buildDeleteMap(0, 0).entries()), []);

  // Insert at start, middle, and end
  assert.deepEqual(
    Array.from(buildInsertMap(3, 0).entries()),
    [
      [0, 1],
      [1, 2],
      [2, 3]
    ]
  );
  assert.deepEqual(
    Array.from(buildInsertMap(3, 1).entries()),
    [
      [0, 0],
      [1, 2],
      [2, 3]
    ]
  );
  assert.deepEqual(
    Array.from(buildInsertMap(3, 3).entries()),
    [
      [0, 0],
      [1, 1],
      [2, 2]
    ]
  );
  assert.deepEqual(Array.from(buildInsertMap(0, 0).entries()), []);
});
