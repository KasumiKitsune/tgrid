import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFloatingDockPosition,
  computeResizedWidth,
  formatInlineEditorLabel,
  formatPlayRangeAnnouncement,
  formatSelectionAnnouncement
} from '../src/utils/a11yAnnouncements.ts';

const sampleTg = {
  xmin: 0,
  xmax: 2.5,
  tiers: [
    {
      kind: 'intervalTier',
      name: '汉字',
      xmin: 0,
      xmax: 2.5,
      intervals: [
        { xmin: 0, xmax: 1.0, text: '你好' },
        { xmin: 1.0, xmax: 2.5, text: '' }
      ],
      points: []
    },
    {
      kind: 'textTier',
      name: '声调标点',
      xmin: 0,
      xmax: 2.5,
      intervals: [],
      points: [{ number: 0.75, mark: 'H*' }]
    }
  ]
};

test('formatSelectionAnnouncement formats interval, point, boundary, spine, tier, and null selections', () => {
  const ivMsg = formatSelectionAnnouncement(sampleTg, {
    kind: 'interval',
    tierIndex: 0,
    itemIndex: 0,
    bandIndex: 0
  });
  assert.match(ivMsg, /汉字/);
  assert.match(ivMsg, /第 1 个区间/);
  assert.match(ivMsg, /0\.000 至 1\.000 秒/);
  assert.match(ivMsg, /你好/);

  const emptyIvMsg = formatSelectionAnnouncement(sampleTg, {
    kind: 'interval',
    tierIndex: 0,
    itemIndex: 1,
    bandIndex: 0
  });
  assert.match(emptyIvMsg, /内容为空/);

  const ptMsg = formatSelectionAnnouncement(sampleTg, {
    kind: 'point',
    tierIndex: 1,
    itemIndex: 0,
    bandIndex: 0
  });
  assert.match(ptMsg, /声调标点/);
  assert.match(ptMsg, /0\.750 秒/);
  assert.match(ptMsg, /H\*/);

  const bndMsg = formatSelectionAnnouncement(sampleTg, {
    kind: 'boundary',
    tierIndex: 0,
    time: 1.0,
    bandIndex: 0
  });
  assert.match(bndMsg, /边界 1\.000 秒/);

  const spineMsg = formatSelectionAnnouncement(sampleTg, {
    kind: 'spine',
    time: 1.0,
    bandIndex: 0
  });
  assert.match(spineMsg, /跨层对齐边界/);

  const tierMsg = formatSelectionAnnouncement(sampleTg, {
    kind: 'tier',
    tierIndex: 1,
    bandIndex: 0
  });
  assert.match(tierMsg, /标点层/);

  assert.equal(formatSelectionAnnouncement(sampleTg, null), '已取消选中');
});

test('formatPlayRangeAnnouncement formats active and cleared playback ranges', () => {
  const active = formatPlayRangeAnnouncement({ start: 0.25, end: 1.5 });
  assert.match(active, /0\.250 至 1\.500 秒/);
  assert.match(active, /1\.250 秒/);

  assert.equal(formatPlayRangeAnnouncement(null), '已清除播放区间');
  assert.equal(formatPlayRangeAnnouncement({ start: 1, end: 1 }), '已清除播放区间');
});

test('formatInlineEditorLabel names the tier and item for interval, point, and tier-name targets', () => {
  const ivLabel = formatInlineEditorLabel(sampleTg, {
    kind: 'interval',
    tierIndex: 0,
    itemIndex: 0
  });
  assert.match(ivLabel, /汉字/);
  assert.match(ivLabel, /第 1 个区间文本/);

  const ptLabel = formatInlineEditorLabel(sampleTg, {
    kind: 'point',
    tierIndex: 1,
    itemIndex: 0
  });
  assert.match(ptLabel, /声调标点/);
  assert.match(ptLabel, /标点文本/);

  const tierLabel = formatInlineEditorLabel(sampleTg, {
    kind: 'tier-name',
    tierIndex: 0
  });
  assert.match(tierLabel, /汉字/);
  assert.match(tierLabel, /名称/);
});

test('computeResizedWidth clamps stepped widths to [minWidth, maxWidth]', () => {
  assert.equal(
    computeResizedWidth({ currentWidth: 300, delta: 16, minWidth: 220, maxWidth: 460 }),
    316
  );
  assert.equal(
    computeResizedWidth({ currentWidth: 225, delta: -32, minWidth: 220, maxWidth: 460 }),
    220
  );
  assert.equal(
    computeResizedWidth({ currentWidth: 455, delta: 32, minWidth: 220, maxWidth: 460 }),
    460
  );
});

test('computeFloatingDockPosition computes centered top and bottom dock positions within stage bounds', () => {
  const topPos = computeFloatingDockPosition({
    target: 'top',
    stageLeft: 10,
    stageTop: 20,
    stageWidth: 800,
    stageHeight: 600,
    barWidth: 400,
    barHeight: 50,
    edgePad: 8
  });
  assert.deepEqual(topPos, { left: 210, top: 28 });

  const bottomPos = computeFloatingDockPosition({
    target: 'bottom',
    stageLeft: 10,
    stageTop: 20,
    stageWidth: 800,
    stageHeight: 600,
    barWidth: 400,
    barHeight: 50,
    edgePad: 8
  });
  assert.deepEqual(bottomPos, { left: 210, top: 562 });
});
