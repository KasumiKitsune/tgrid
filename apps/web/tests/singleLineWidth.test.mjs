import test from 'node:test';
import assert from 'node:assert/strict';

import { computeLayout } from '../src/layout/computeLayout.ts';
import {
  SINGLE_LINE_SLIDER_STEPS,
  SINGLE_LINE_WIDTH_MAX_PX,
  SINGLE_LINE_WIDTH_MIN_PX,
  clampSingleLineTargetWidth,
  getSingleLineRatioBounds,
  ratioToSliderPos,
  resolveSingleLineWidthState,
  sliderPosToRatio,
  stepSingleLineRatio
} from '../src/utils/singleLineWidth.ts';

function makeIntervalTier(name, intervals, xmin = 0, xmax = 2.0) {
  return {
    name,
    kind: 'intervalTier',
    xmin,
    xmax,
    intervals,
    points: []
  };
}

function makeShortClipTextGrid() {
  return {
    xmin: 0,
    xmax: 0.9,
    tiers: [
      makeIntervalTier(
        'words',
        [
          { xmin: 0.0, xmax: 0.35, text: 'ba' },
          { xmin: 0.35, xmax: 0.9, text: 'pa' }
        ],
        0,
        0.9
      ),
      makeIntervalTier(
        'phones',
        [
          { xmin: 0.0, xmax: 0.06, text: 'p' },
          { xmin: 0.06, xmax: 0.35, text: 'a' },
          { xmin: 0.35, xmax: 0.44, text: 'pʰ' },
          { xmin: 0.44, xmax: 0.9, text: 'a' }
        ],
        0,
        0.9
      )
    ]
  };
}

function makeLongClipTextGrid() {
  const words = [];
  const phones = [];
  for (let i = 0; i < 15; i++) {
    const t0 = i;
    const t1 = i + 1;
    words.push({ xmin: t0, xmax: t1, text: `w${i + 1}` });
    phones.push({ xmin: t0, xmax: t0 + 0.12, text: 'tʰ' });
    phones.push({ xmin: t0 + 0.12, xmax: t0 + 0.55, text: 'aː' });
    phones.push({ xmin: t0 + 0.55, xmax: t1, text: i % 3 === 2 ? '' : 'n' });
  }
  return {
    xmin: 0,
    xmax: 15.0,
    tiers: [
      makeIntervalTier('words', words, 0, 15.0),
      makeIntervalTier('phones', phones, 0, 15.0)
    ]
  };
}

test('clampSingleLineTargetWidth clamps bounds and handles non-finite inputs', () => {
  assert.equal(clampSingleLineTargetWidth(100), SINGLE_LINE_WIDTH_MIN_PX);
  assert.equal(clampSingleLineTargetWidth(25000), SINGLE_LINE_WIDTH_MAX_PX);
  assert.equal(clampSingleLineTargetWidth(1680.6), 1681);
  assert.equal(clampSingleLineTargetWidth(Number.NaN), 1120);
});

test('ratioToSliderPos and sliderPosToRatio map logarithmically with 100% detent', () => {
  const { minRatio, maxRatio } = getSingleLineRatioBounds(1120);
  assert.equal(minRatio, 0.25);
  assert.equal(maxRatio, 16);

  const pos100 = ratioToSliderPos(1, minRatio, maxRatio);
  assert.equal(sliderPosToRatio(pos100, minRatio, maxRatio), 1);
  // Magnetic detent near 100%
  assert.equal(sliderPosToRatio(pos100 + 2, minRatio, maxRatio), 1);
  assert.equal(sliderPosToRatio(pos100 - 2, minRatio, maxRatio), 1);

  const pos400 = ratioToSliderPos(4, minRatio, maxRatio);
  assert.ok(Math.abs(sliderPosToRatio(pos400, minRatio, maxRatio) - 4) <= 0.03);

  assert.equal(sliderPosToRatio(0, minRatio, maxRatio), minRatio);
  assert.equal(sliderPosToRatio(SINGLE_LINE_SLIDER_STEPS, minRatio, maxRatio), maxRatio);
});

test('stepSingleLineRatio steps cleanly through stops and lands on 100%', () => {
  const { minRatio, maxRatio } = getSingleLineRatioBounds(1120);

  assert.equal(stepSingleLineRatio(1, 1, minRatio, maxRatio), 1.25);
  assert.equal(stepSingleLineRatio(1, -1, minRatio, maxRatio), 0.9);
  assert.equal(stepSingleLineRatio(0.9, -1, minRatio, maxRatio), 0.8);
  assert.equal(stepSingleLineRatio(0.9, 1, minRatio, maxRatio), 1);
  assert.equal(stepSingleLineRatio(1.1, -1, minRatio, maxRatio), 1);
  // Arbitrary elastic auto-fit ratio should move noticeably without micro-hops
  assert.equal(stepSingleLineRatio(2.47, 1, minRatio, maxRatio), 3);
  assert.equal(stepSingleLineRatio(2.47, -1, minRatio, maxRatio), 2);
});

test('resolveSingleLineWidthState handles auto-wrap preview, auto-fit elastic, and floor clamp', () => {
  const autoState = resolveSingleLineWidthState({
    wrapMode: 'auto',
    targetWidth: 1120,
    widthAutoFit: true,
    stageAvailableWidth: 1120,
    layoutWidth: 1120
  });
  assert.equal(autoState.isSingleMode, false);
  assert.equal(autoState.pct, 100);
  assert.equal(autoState.minusDisabled, false);
  assert.equal(autoState.plusDisabled, false);

  const elasticAutoFit = resolveSingleLineWidthState({
    wrapMode: 'single',
    targetWidth: 1120,
    widthAutoFit: true,
    stageAvailableWidth: 1120,
    layoutWidth: 2800
  });
  assert.equal(elasticAutoFit.isSingleMode, true);
  assert.equal(elasticAutoFit.isCustom, false);
  assert.equal(elasticAutoFit.pct, 250);
  assert.equal(elasticAutoFit.effectiveW, 2800);

  const floorState = resolveSingleLineWidthState({
    wrapMode: 'single',
    targetWidth: 900,
    widthAutoFit: false,
    stageAvailableWidth: 1120,
    layoutWidth: 1450
  });
  assert.equal(floorState.hitElasticFloor, true);
  assert.equal(floorState.effectiveW, 1450);
  assert.equal(floorState.minusDisabled, true);
  assert.equal(floorState.plusDisabled, false);
});

test('computeLayout single-line width stretches and compresses in linear, mixed, and elastic modes', () => {
  const shortTg = makeShortClipTextGrid();
  const longTg = makeLongClipTextGrid();

  // Short 0.9s clip in linear mode: compresses to 560px and stretches cleanly to 4480px
  const shortLinNarrow = computeLayout(shortTg, {
    wrapMode: 'single',
    scaleMode: 'linear',
    targetWidth: 560,
    hasAudio: false,
    isInteractive: true,
    allowSingleCompress: true
  });
  const shortLinBase = computeLayout(shortTg, {
    wrapMode: 'single',
    scaleMode: 'linear',
    targetWidth: 1120,
    hasAudio: false,
    isInteractive: true,
    allowSingleCompress: false
  });
  const shortLinWide = computeLayout(shortTg, {
    wrapMode: 'single',
    scaleMode: 'linear',
    targetWidth: 4480,
    hasAudio: false,
    isInteractive: true,
    allowSingleCompress: true
  });
  assert.equal(Math.round(shortLinNarrow.width), 560);
  assert.equal(Math.round(shortLinBase.width), 1120);
  assert.equal(Math.round(shortLinWide.width), 4480);
  assert.ok(shortLinWide.bands[0].bandContentW > shortLinBase.bands[0].bandContentW * 3.5);

  // Long 15s clip across linear, mixed, and elastic modes
  for (const modeSpec of [
    { scaleMode: 'linear', tierScaleOverrides: null },
    { scaleMode: 'mixed', tierScaleOverrides: { words: 'linear', phones: 'elastic' } },
    { scaleMode: 'elastic', tierScaleOverrides: null }
  ]) {
    const autoFit = computeLayout(longTg, {
      wrapMode: 'single',
      scaleMode: modeSpec.scaleMode,
      tierScaleOverrides: modeSpec.tierScaleOverrides,
      targetWidth: 1120,
      hasAudio: false,
      isInteractive: true,
      allowSingleCompress: false
    });
    const wide = computeLayout(longTg, {
      wrapMode: 'single',
      scaleMode: modeSpec.scaleMode,
      tierScaleOverrides: modeSpec.tierScaleOverrides,
      targetWidth: 8960,
      hasAudio: false,
      isInteractive: true,
      allowSingleCompress: true
    });
    const compressed = computeLayout(longTg, {
      wrapMode: 'single',
      scaleMode: modeSpec.scaleMode,
      tierScaleOverrides: modeSpec.tierScaleOverrides,
      targetWidth: 560,
      hasAudio: false,
      isInteractive: true,
      allowSingleCompress: true
    });

    assert.ok(
      Math.abs(wide.width - 8960) <= 2,
      `${modeSpec.scaleMode} wide single-line layout (${wide.width}) should expand to ~8960px`
    );
    assert.ok(
      wide.bands[0].bandContentW > autoFit.bands[0].bandContentW,
      `${modeSpec.scaleMode} wide bandContentW should exceed auto-fit`
    );
    if (modeSpec.scaleMode === 'linear') {
      assert.ok(
        Math.abs(compressed.width - 560) <= 2,
        `linear compressed width (${compressed.width}) should be ~560px`
      );
    } else {
      assert.ok(
        compressed.width <= autoFit.width,
        `${modeSpec.scaleMode} compressed width (${compressed.width}) should not exceed auto-fit (${autoFit.width})`
      );
    }
  }
});
