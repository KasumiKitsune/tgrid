import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const localStorageBacking = new Map();
globalThis.localStorage = {
  get length() {
    return localStorageBacking.size;
  },
  key(index) {
    return Array.from(localStorageBacking.keys())[index] ?? null;
  },
  getItem(key) {
    return localStorageBacking.has(key) ? localStorageBacking.get(key) : null;
  },
  setItem(key, value) {
    localStorageBacking.set(String(key), String(value));
  },
  removeItem(key) {
    localStorageBacking.delete(String(key));
  },
  clear() {
    localStorageBacking.clear();
  }
};

// Minimal DOM shim for testing CSS style injection/cleanup + window event listeners
const headChildren = [];
const windowListeners = new Map();

function makeStyleNode() {
  const attrs = new Map();
  const el = {
    tagName: 'STYLE',
    textContent: '',
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    remove() {
      const idx = headChildren.indexOf(el);
      if (idx >= 0) headChildren.splice(idx, 1);
    }
  };
  return el;
}

globalThis.document = {
  head: {
    appendChild(el) {
      headChildren.push(el);
      return el;
    }
  },
  createElement(tag) {
    if (String(tag).toLowerCase() === 'style') return makeStyleNode();
    return { setAttribute() {}, getAttribute() { return null; }, remove() {} };
  },
  querySelectorAll(sel) {
    const m = sel.match(/^style\[data-tgrid-plugin-id="([^"]+)"\]$/);
    if (!m) return [];
    const targetId = m[1];
    return headChildren.filter((el) => el.getAttribute('data-tgrid-plugin-id') === targetId);
  }
};

globalThis.window = {
  location: { protocol: 'https:' },
  isSecureContext: true,
  addEventListener(type, fn) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type).add(fn);
  },
  removeEventListener(type, fn) {
    windowListeners.get(type)?.delete(fn);
  },
  dispatchEvent(ev) {
    const fns = windowListeners.get(ev.type);
    if (!fns) return true;
    for (const fn of Array.from(fns)) fn(ev);
    return true;
  }
};

const STUB_MODULES = {
  'virtual:psl-stub-platform-bridge': `
    export function isTauriRuntime() { return false; }
    export function getPlatformBridge() {
      return {
        async buildZipStore() { return new Uint8Array(); },
        async openExternalUrl() {},
        async loadPcmSession(samples, sampleRate, offset) {
          return {
            sessionId: 1,
            sampleRate,
            sampleCount: samples.length,
            duration: samples.length / sampleRate,
            offset,
            peakAmplitude: 0.5,
            specMaxDb: -10,
            f0Floor: 75,
            f0Ceil: 360,
            pitchTrack: [],
            formantTrack: []
          };
        },
        async removeAudioSession() {}
      };
    }
  `,
  'virtual:psl-stub-editor-store': `
    let tabSeq = 1;
    let docVersion = 1;
    const listeners = new Set();
    const state = {
      tabs: [],
      activeTabId: 'tab-1',
      tg: { name: 'test.TextGrid', xmin: 0, xmax: 1, tiers: [] },
      filename: 'test.TextGrid',
      currentFilePath: null,
      selection: null,
      multiSelection: [],
      lastActiveTierIndex: 0,
      hiddenTierIndices: [],
      viewDomain: null,
      playRange: null,
      currentTime: 0,
      mode: 'edit',
      docVersion,
      ribbonTab: 'annotate',
      audioName: 'sample.wav',
      audioSampleRate: 44100,
      audioDuration: 1.0,
      audioOffset: 0,
      audioFilePath: null,
      analysis: null,
      f0RangeMode: 'auto',
      f0RangeCustom: [75, 450],
      toasts: [],
      setRibbonTab(t) { state.ribbonTab = t; },
      setSidebarTab() {},
      setSidebarOpen() {},
      showToast(msg, isError = false) { state.toasts.push({ msg, isError }); },
      setPlaybackTime() {},
      setViewDomain() {},
      setSelection(sel) { state.selection = sel; },
      commitTgMutation(mutator, nextSel) {
        const draft = structuredClone(state.tg);
        const changed = mutator(draft, {});
        if (changed === false) return false;
        state.tg = draft;
        if (nextSel !== undefined) state.selection = nextSel;
        docVersion += 1;
        state.docVersion = docVersion;
        for (const fn of Array.from(listeners)) fn(state);
        return true;
      },
      _newTab(name, duration) {
        tabSeq += 1;
        state.activeTabId = 'tab-' + tabSeq;
        state.tg = {
          name: name + '.TextGrid',
          xmin: 0,
          xmax: duration,
          tiers: [{ kind: 'intervalTier', name: 'Tier 1', xmin: 0, xmax: duration, intervals: [{ xmin: 0, xmax: duration, text: '' }], points: [] }]
        };
        docVersion += 1;
        state.docVersion = docVersion;
        for (const fn of Array.from(listeners)) fn(state);
        return state.activeTabId;
      }
    };
    export const useEditorStore = {
      getState: () => state,
      setState(patch) {
        const next = typeof patch === 'function' ? patch(state) : patch;
        Object.assign(state, next);
        for (const fn of Array.from(listeners)) fn(state);
      },
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      }
    };
  `,
  'virtual:psl-stub-tab-audio': `
    export function getTabAudioBuffer() { return null; }
  `,
  'virtual:psl-stub-vad-cache': `
    export function invalidateAllVadCaches() {}
    export function mixAudioBufferToMono() { return new Float32Array(0); }
  `,
  'virtual:psl-stub-acoustic-snap': `
    export function invalidateAcousticSnapCache() {}
  `,
  'virtual:psl-stub-corpus-adapter': `
    export function getCorpusAdapter() { return null; }
  `,
  'virtual:psl-stub-tsx': `
    export const MandarinPinyinIpaPanel = () => null;
    export const MandarinPinyinIpaRibbon = () => null;
    export const DialectFinetunePanel = () => null;
    export const PhoneticsSynthLabPanel = () => null;
    export const PhoneticsSynthLabRibbon = () => null;
    export default () => null;
  `
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('/PlatformBridge') || specifier.endsWith('/PlatformBridge.ts')) {
      return { url: 'virtual:psl-stub-platform-bridge', shortCircuit: true };
    }
    if (specifier.endsWith('/useEditorStore') || specifier.endsWith('/useEditorStore.ts')) {
      return { url: 'virtual:psl-stub-editor-store', shortCircuit: true };
    }
    if (specifier.endsWith('/tabAudioStore')) {
      return { url: 'virtual:psl-stub-tab-audio', shortCircuit: true };
    }
    if (specifier.endsWith('/vadCache')) {
      return { url: 'virtual:psl-stub-vad-cache', shortCircuit: true };
    }
    if (specifier.endsWith('/acousticSnapClient')) {
      return { url: 'virtual:psl-stub-acoustic-snap', shortCircuit: true };
    }
    if (specifier.endsWith('/workspaceAdapter')) {
      return { url: 'virtual:psl-stub-corpus-adapter', shortCircuit: true };
    }
    if (specifier.endsWith('?url')) {
      const bare = specifier.slice(0, -4);
      const resolved = nextResolve(bare, context);
      return { url: `${resolved.url}?url`, shortCircuit: true };
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      if (specifier.endsWith('?raw')) {
        const rawPath = path.resolve(parentDir, specifier.slice(0, -4));
        return { url: `${pathToFileURL(rawPath).href}?raw`, shortCircuit: true };
      }
      const base = path.resolve(parentDir, specifier);
      if (existsSync(base + '.tsx')) {
        return { url: 'virtual:psl-stub-tsx', shortCircuit: true };
      }
      if (!path.extname(base)) {
        for (const ext of ['.ts', '.js', '.mjs']) {
          if (existsSync(base + ext)) {
            return { url: pathToFileURL(base + ext).href, shortCircuit: true };
          }
        }
        if (existsSync(path.join(base, 'index.ts'))) {
          return { url: pathToFileURL(path.join(base, 'index.ts')).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url in STUB_MODULES) {
      return {
        format: 'module',
        source: STUB_MODULES[url],
        shortCircuit: true
      };
    }
    if (url.endsWith('?url')) {
      const assetUrl = url.slice(0, -4);
      return {
        format: 'module',
        source: `export default ${JSON.stringify(assetUrl)};`,
        shortCircuit: true
      };
    }
    if (url.endsWith('?raw') && url.startsWith('file:')) {
      const filePath = fileURLToPath(url.slice(0, -4));
      const text = readFileSync(filePath, 'utf8');
      return {
        format: 'module',
        source: `export default ${JSON.stringify(text)};`,
        shortCircuit: true
      };
    }
    return nextLoad(url, context);
  }
});

const {
  PHONETICS_SYNTH_LAB_ID,
  IPA_VOWEL_TABLE_FEMALE,
  MAX_SYNTH_DURATION_SEC,
  compileMandarinUtterance,
  compileMultilingualUtterance,
  ensureKlattReady,
  extractPresetDisplaySub,
  extractPresetInput,
  getHanziResolver,
  getLanguageFrontend,
  getLanguagePresets,
  getPhoneticsSynthLabController,
  gradeAnnotation,
  buildGradingOverlayStyle,
  hanziToPinyin,
  installHanziResolver,
  phoneticsSynthLabPlugin,
  registerHanziResolver,
  synthesizeAsync,
  synthesizeFromPlan
} = await import('../src/plugins/builtin/phoneticsSynthLab/index.ts');
await ensureKlattReady();
const { buildPracticeDiagItems, createPluginController } = await import('../src/plugins/builtin/phoneticsSynthLab/uiPanel.js');
const { buildDiffIntervals } = await import('../src/plugins/builtin/phoneticsSynthLab/gradingEngine.js');
const {
  IPA_QUICK_SYMBOLS,
  XSAMPA_QUICK_SYMBOLS,
  getLanguageF0RefBase,
  insertSymbolAtCursor,
  synthesizeUtteranceAsync,
  writeDemoReferenceTiers
} = await import('../src/plugins/builtin/phoneticsSynthLab/labModal.js');
const {
  clearPluginHostBridgeHooks,
  initializePluginHost,
  pluginHost,
  saveLocalPluginRecord,
  setPluginHostBridgeHooks,
  usePluginStore
} = await import('../src/plugins/index.ts');
const { useEditorStore } = await import('../src/store/useEditorStore.ts');

test('built-in phonetics.synth-lab registers, activates, injects scoped CSS, exposes Ribbon groups, and cleans up on disable', async () => {
  localStorage.clear();
  headChildren.length = 0;

  await initializePluginHost();

  const storeState = usePluginStore.getState();
  const entry = storeState.plugins[PHONETICS_SYNTH_LAB_ID];
  assert.ok(entry, 'phonetics.synth-lab must be registered');
  assert.equal(entry.id, 'phonetics.synth-lab');
  assert.equal(entry.source, 'builtin');
  assert.equal(entry.enabled, true);
  assert.equal(entry.pinned, true);
  assert.equal(entry.activated, true);
  assert.equal(entry.hasRibbonTab, true);
  assert.equal(entry.ribbonVisible, false);

  // Manifest metadata & schema
  assert.equal(entry.manifest.name, '声学发音与标注室');
  assert.equal(entry.manifest.shortTitle, '发音室');
  assert.ok(entry.manifest.iconSvg?.includes('<svg'));
  assert.ok(entry.manifest.iconSvg?.includes('viewBox="0 0 32 32"'));
  assert.deepEqual(entry.manifest.contributes?.ribbonTab, {
    id: 'phonetics-synth-lab',
    label: '发音室',
    defaultVisible: false,
    order: 70
  });
  assert.deepEqual(
    entry.manifest.settingsSchema?.map((s) => s.key),
    ['defaultVoice', 'exactToleranceMs', 'passToleranceMs', 'autoToneSandhi']
  );

  // PanelComponent & RibbonComponent registered
  assert.ok(pluginHost.getPanelComponent(PHONETICS_SYNTH_LAB_ID));
  assert.ok(pluginHost.getRibbonComponent(PHONETICS_SYNTH_LAB_ID));

  // Scoped CSS injected into document.head
  const styleNodes = document.querySelectorAll(`style[data-tgrid-plugin-id="${PHONETICS_SYNTH_LAB_ID}"]`);
  assert.equal(styleNodes.length, 1);
  assert.ok(styleNodes[0].textContent.includes('.psl-root'));
  assert.ok(styleNodes[0].textContent.includes('.psl-lab-shell'));

  // Declarative Ribbon groups render cleanly with <style>-free icons
  const ctx = pluginHost.getPluginContext(PHONETICS_SYNTH_LAB_ID);
  assert.ok(ctx);
  const groups = phoneticsSynthLabPlugin.getRibbonGroups?.(ctx) ?? [];
  assert.equal(groups.length, 2);
  assert.equal(groups[0].label, '发音示范');
  assert.equal(groups[1].label, '标注练习');
  for (const grp of groups) {
    assert.ok(grp.controls.length >= 2);
    for (const ctrl of grp.controls) {
      assert.ok(ctrl.iconSvg && ctrl.iconSvg.includes('<svg'));
      assert.ok(!/<style\b/i.test(ctrl.iconSvg));
    }
  }

  // Toggling Ribbon tab visibility works cleanly
  usePluginStore.getState().setPluginRibbonTabVisible(PHONETICS_SYNTH_LAB_ID, true);
  assert.equal(usePluginStore.getState().plugins[PHONETICS_SYNTH_LAB_ID].ribbonVisible, true);

  // Disable removes scoped CSS and deactivates cleanly, re-enable restores CSS
  await usePluginStore.getState().disablePlugin(PHONETICS_SYNTH_LAB_ID);
  assert.equal(
    document.querySelectorAll(`style[data-tgrid-plugin-id="${PHONETICS_SYNTH_LAB_ID}"]`).length,
    0
  );
  assert.equal(usePluginStore.getState().plugins[PHONETICS_SYNTH_LAB_ID].activated, false);

  const reEnableRes = await usePluginStore.getState().enablePlugin(PHONETICS_SYNTH_LAB_ID);
  assert.equal(reEnableRes.ok, true);
  assert.equal(
    document.querySelectorAll(`style[data-tgrid-plugin-id="${PHONETICS_SYNTH_LAB_ID}"]`).length,
    1
  );
});

test('deduplicates legacy local plugin record with same ID and blocks local override', async () => {
  // Seed a colliding local plugin record with the same ID and user settings
  await saveLocalPluginRecord({
    id: PHONETICS_SYNTH_LAB_ID,
    manifest: {
      id: PHONETICS_SYNTH_LAB_ID,
      version: '0.9.0',
      name: 'Legacy Local PSL',
      shortTitle: 'Legacy',
      description: 'Old local bundle',
      platforms: ['web', 'singlefile', 'desktop'],
      permissions: ['document:read'],
      source: 'local'
    },
    sourceCode: 'export default {};',
    trustState: 'trusted',
    trustedPermissions: ['document:read'],
    installedAt: 1700000000000
  });
  localStorage.setItem(`tg_plugin:${PHONETICS_SYNTH_LAB_ID}:defaultVoice`, JSON.stringify('male'));

  await usePluginStore.getState().rehydrateLocalPluginsFromStorage();

  const entry = usePluginStore.getState().plugins[PHONETICS_SYNTH_LAB_ID];
  assert.ok(entry);
  assert.equal(entry.source, 'builtin');
  assert.equal(pluginHost.getLocalPluginRecord(PHONETICS_SYNTH_LAB_ID), null);

  // Saved user setting survived migration to built-in
  const ctx = pluginHost.getPluginContext(PHONETICS_SYNTH_LAB_ID);
  assert.equal(ctx?.storage.getSetting('defaultVoice', 'female'), 'male');

  // Attempting to install a local JS bundle with the colliding built-in ID is cleanly rejected
  const conflictRes = await usePluginStore.getState().importLocalPluginFromFiles([
    new File(
      ['export const manifest = { id: "phonetics.synth-lab", version: "1.0.0", name: "Dup" }; export default {};'],
      'dup.js',
      { type: 'text/javascript' }
    )
  ]);
  assert.equal(conflictRes.ok, false);
  assert.match(conflictRes.error ?? '', /冲突/);
});

test('built-in phonetics.synth-lab synthesis, quiz creation, grading & style overlay smoke check', async () => {
  // Pure synthesis + grading smoke check
  const compiled = compileMandarinUtterance('ba1 pa1', { voice: 'female' });
  const synth = synthesizeFromPlan(compiled.plan, { sampleRate: 24000 });
  assert.ok(synth.pcm instanceof Float32Array && synth.pcm.length > 2000);
  assert.ok(Number.isFinite(synth.duration) && synth.duration > 0.2);

  const refBounds = [];
  for (let i = 0; i < compiled.groundTruth.phones.length - 1; i++) {
    const t = compiled.groundTruth.phones[i].xmax;
    if (t > 0.002 && t < compiled.groundTruth.duration - 0.002) refBounds.push(t);
  }
  const pts = [0, ...refBounds, compiled.groundTruth.duration];
  const studentIntervals = [];
  for (let i = 0; i < pts.length - 1; i++) {
    studentIntervals.push({ xmin: pts[i], xmax: pts[i + 1], text: '' });
  }
  const grade = gradeAnnotation({ studentIntervals, groundTruth: compiled.groundTruth });
  assert.equal(grade.stars, 5);
  assert.equal(grade.strictRate, 1);

  const overlayStyle = buildGradingOverlayStyle(null, 0, 1, 2, grade);
  assert.equal(overlayStyle.schemaVersion, 1);
  assert.ok(overlayStyle.intervalOverrides.length > 0);

  // End-to-end Ribbon quiz -> grade smoke check through pluginHost context
  const ctx = pluginHost.getPluginContext(PHONETICS_SYNTH_LAB_ID);
  assert.ok(ctx);
  setPluginHostBridgeHooks({
    async importAudio(params) {
      const dur = compiled.groundTruth.duration;
      const tabId = useEditorStore.getState()._newTab(params.name, dur);
      return { ok: true, tabId, name: params.name, duration: dur, sampleRate: 44100 };
    }
  });
  try {
    const groupsBefore = phoneticsSynthLabPlugin.getRibbonGroups?.(ctx) ?? [];
    const newQuizBtn = groupsBefore[1].controls.find((c) => c.id === 'psl-ribbon-new-quiz');
    assert.ok(newQuizBtn);
    await newQuizBtn.onClick();

    const tgAfterQuiz = useEditorStore.getState().tg;
    assert.deepEqual(
      tgAfterQuiz.tiers.map((t) => t.name),
      ['题干提示', '我的切分']
    );

    const groupsAfter = phoneticsSynthLabPlugin.getRibbonGroups?.(ctx) ?? [];
    const gradeBtn = groupsAfter[1].controls.find((c) => c.id === 'psl-ribbon-grade');
    assert.ok(gradeBtn && !gradeBtn.disabled);
    await gradeBtn.onClick();

    const tgAfterGrade = useEditorStore.getState().tg;
    assert.deepEqual(
      tgAfterGrade.tiers.map((t) => t.name),
      ['题干提示', '我的切分', '参考答案', '误差提示']
    );

    // Verify controller forwards session level/speed into L3 grading calibration
    const ctrl = getPhoneticsSynthLabController();
    assert.ok(ctrl);
    const l1TabId = useEditorStore.getState().activeTabId;
    const l1Grade = ctrl.state.gradeResultsByTab.get(l1TabId)?.gradeResult;
    assert.equal(l1Grade?.level, 'L1');
    assert.equal(l1Grade?.effectiveStrictMs, 10);
    assert.equal(l1Grade?.effectivePassMs, 20);

    ctrl.state.level = 'L3';
    await newQuizBtn.onClick();
    await gradeBtn.onClick();
    const l3TabId = useEditorStore.getState().activeTabId;
    const l3Grade = ctrl.state.gradeResultsByTab.get(l3TabId)?.gradeResult;
    assert.equal(l3Grade?.level, 'L3');
    assert.ok((l3Grade?.effectiveStrictMs ?? 0) >= 16);
    assert.ok((l3Grade?.effectivePassMs ?? 0) >= 32);

    // Verify pedagogical Tier 4 diff label, cached quiz PCM, issues filter & auto-expanded first mistake
    const l3DiffTier = useEditorStore.getState().tg.tiers.find((t) => t.name === '误差提示');
    assert.ok(l3DiffTier && l3DiffTier.intervals.some((iv) => /漏切/.test(iv.text)));
    assert.ok(ctrl.state.quizAudioCacheByTab.get(l3TabId)?.pcm instanceof Float32Array);
    assert.equal(ctrl.state.diagFilterByTab.get(l3TabId), 'issues');
    assert.ok(ctrl.state.activeDiagKeyByTab.get(l3TabId));

    const diagItems = buildPracticeDiagItems(l3Grade, 1);
    assert.ok(diagItems.length > 5);
    assert.equal(ctrl.state.activeDiagKeyByTab.get(l3TabId), diagItems[0].diagKey);
    assert.ok(diagItems.every((d) => d.diagnosis && d.visualCue && d.fixAction));
    for (let i = 1; i < diagItems.length; i++) {
      assert.ok(diagItems[i].jumpTime >= diagItems[i - 1].jumpTime, 'diagItems must stay chronological');
    }
  } finally {
    clearPluginHostBridgeHooks();
  }
});

test('dspKernel safety: bounded high-SR pole-zero synthesis, voiceless breath gate, duration cap, NaN/f0Ref guard, and -33 dB ambient noise', () => {
  // High-SR nasal + lateral pole-zero branch stability via Rust WASM synthesizeFromPlan (no Nyquist blow-up)
  for (const sr of [44100, 96000]) {
    const pzOut = synthesizeFromPlan(
      {
        duration: 0.12,
        voice: 'female',
        f0Ref: 220,
        vtScale: 1.0,
        seed: 7,
        noiseFloorDb: null,
        knots: [
          {
            t: 0,
            f0: 220,
            av: 0.85,
            ah: 0.04,
            rd: 1.0,
            f1: 350,
            f2: 1800,
            f3: 2600,
            f4: 3800,
            wNas: 1.0,
            nasPoleHz: 2500,
            nasZeroHz: 110,
            nasZeroBw: 35,
            wLat: 0.8,
            latPoleHz: 2500,
            latZeroHz: 110
          },
          {
            t: 0.12,
            f0: 220,
            av: 0.85,
            ah: 0.04,
            rd: 1.0,
            f1: 350,
            f2: 1800,
            f3: 2600,
            f4: 3800,
            wNas: 1.0,
            nasPoleHz: 2500,
            nasZeroHz: 110,
            nasZeroBw: 35,
            wLat: 0.8,
            latPoleHz: 2500,
            latZeroHz: 110
          }
        ],
        landmarks: [],
        stopClosures: [],
        consonants: []
      },
      { sampleRate: sr }
    );
    assert.ok(pzOut.pcm instanceof Float32Array && pzOut.pcm.length >= Math.round(sr * 0.1));
    let maxAbs = 0;
    for (let i = 0; i < pzOut.pcm.length; i++) {
      assert.ok(Number.isFinite(pzOut.pcm[i]), `Non-finite PCM sample at sr=${sr}, i=${i}`);
      maxAbs = Math.max(maxAbs, Math.abs(pzOut.pcm[i]));
    }
    assert.ok(
      maxAbs > 0.05 && maxAbs <= 1.0,
      `Pole-zero synthesis at sr=${sr} must stay audible and bounded, got peak=${maxAbs.toFixed(4)}`
    );
  }

  // Pure voiceless breath must not be boosted 40x
  const breathSynth = synthesizeFromPlan(
    {
      duration: 0.3,
      voice: 'female',
      f0Ref: 220,
      vtScale: 1.0,
      seed: 7,
      noiseFloorDb: null,
      knots: [
        { t: 0, f0: 220, av: 0, ah: 0.06, rd: 1.3, f1: 500, f2: 1500, f3: 2600, f4: 3800 },
        { t: 0.3, f0: 220, av: 0, ah: 0.06, rd: 1.3, f1: 500, f2: 1500, f3: 2600, f4: 3800 }
      ],
      landmarks: [],
      stopClosures: [],
      consonants: []
    },
    { sampleRate: 24000 }
  );
  let sq = 0;
  for (let i = 0; i < breathSynth.pcm.length; i++) sq += breathSynth.pcm[i] * breathSynth.pcm[i];
  const rms = Math.sqrt(sq / breathSynth.pcm.length);
  assert.ok(rms < 0.05, `Pure voiceless breath RMS too loud: ${rms}`);

  // Duration cap + NaN/f0Ref<=0 guard
  const guarded = synthesizeFromPlan(
    {
      duration: 999,
      voice: 'male',
      f0Ref: -10,
      vtScale: NaN,
      seed: 1,
      noiseFloorDb: NaN,
      knots: [{ t: 0, f0: NaN, av: 0.8, rd: NaN, f1: NaN, f2: 1500, f3: 2600, f4: 3800 }],
      landmarks: [],
      stopClosures: [],
      consonants: []
    },
    { sampleRate: 16000 }
  );
  assert.equal(guarded.duration, MAX_SYNTH_DURATION_SEC);
  assert.ok(guarded.pcm.every((v) => Number.isFinite(v)));

  // Ambient noise floor -33 dB must be genuinely louder than -48 dB
  const compiled = compileMandarinUtterance('ba1', { voice: 'female' });
  const sQuiet = synthesizeFromPlan({ ...compiled.plan, noiseFloorDb: -48 }, { sampleRate: 24000 });
  const sAmb = synthesizeFromPlan({ ...compiled.plan, noiseFloorDb: -33 }, { sampleRate: 24000 });
  const silN = Math.round(0.03 * 24000);
  const rmsHead = (arr) => {
    let s = 0;
    for (let i = 0; i < silN; i++) s += arr[i] * arr[i];
    return Math.sqrt(s / silN);
  };
  const diffDb = 20 * Math.log10(rmsHead(sAmb.pcm) / Math.max(1e-12, rmsHead(sQuiet.pcm)));
  assert.ok(diffDb > 10.0, `Expected -33 dB ambient to exceed -48 dB by >10 dB, got ${diffDb.toFixed(1)} dB`);
});

test('gradingEngine blocks 250-cut spam exploit, resolves 1.5ms adjacent boundaries without ✓/red contradiction, and handles totalRef=0', () => {
  const compiled = compileMandarinUtterance('ba1 pa1 ma1', { voice: 'female' });
  const dur = compiled.groundTruth.duration;

  const spamIntervals = [];
  for (let i = 0; i < 251; i++) {
    spamIntervals.push({ xmin: (dur * i) / 251, xmax: (dur * (i + 1)) / 251, text: '' });
  }
  for (const level of ['L1', 'L2', 'L3']) {
    const g = gradeAnnotation({ studentIntervals: spamIntervals, groundTruth: compiled.groundTruth, level });
    assert.ok(g.score < 15, `250-cut spam must score < 15 on ${level}, got ${g.score}`);
    assert.equal(g.stars, 1);
    assert.match(g.summary, /多切严重/);
    assert.equal(g.evaluationMode, '声学边界切分精测（时间轴对齐）');
  }

  const refBounds = [];
  for (let i = 0; i < compiled.groundTruth.phones.length - 1; i++) {
    const t = compiled.groundTruth.phones[i].xmax;
    if (t > 0.002 && t < dur - 0.002) refBounds.push(t);
  }
  const pts = [0, refBounds[0], refBounds[0] + 0.0015, ...refBounds.slice(1), dur].sort((a, b) => a - b);
  const adjIntervals = [];
  for (let i = 0; i < pts.length - 1; i++) {
    adjIntervals.push({ xmin: pts[i], xmax: pts[i + 1], text: '' });
  }
  const adjGrade = gradeAnnotation({ studentIntervals: adjIntervals, groundTruth: compiled.groundTruth, level: 'L1' });
  const diffs = buildDiffIntervals(adjGrade);
  const style = buildGradingOverlayStyle(null, 0, 1, 2, adjGrade);
  for (let idx = 0; idx < diffs.length; idx++) {
    const ov = style.intervalOverrides.find((o) => o.tierIndex === 0 && o.itemIndex === idx);
    assert.ok(!(diffs[idx].text === '✓' && ov?.style?.fillColor === '#FEE2E2'), 'Never emit ✓ on red interval');
  }

  const emptyGrade = gradeAnnotation({
    studentIntervals: [{ xmin: 0, xmax: 0.5, text: '' }],
    groundTruth: { duration: 0.5, phones: [{ label: '', role: 'sil', xmin: 0, xmax: 0.5 }], syllables: [], events: [] }
  });
  assert.equal(emptyGrade.score, 0);
  assert.equal(emptyGrade.stars, 1);
});

test('cross-tab write guard, tier domain preservation, language f0RefBase, permissions, and disposeAll cleanup', async () => {
  assert.ok(!phoneticsSynthLabPlugin.manifest.permissions.includes('job:background'));
  assert.equal(getLanguageF0RefBase('zh', 'female'), 232);
  assert.equal(getLanguageF0RefBase('ja', 'male'), 132);
  assert.equal(getLanguageF0RefBase('en', 'female'), 212);

  const compiled = compileMandarinUtterance('ba1', { voice: 'female' });
  let activeTab = 'research-tab';
  const draftDoc = {
    xmin: 0,
    xmax: 5.0,
    tiers: [{ kind: 'intervalTier', name: 'Research', xmin: 0, xmax: 5.0, intervals: [{ xmin: 0, xmax: 5.0, text: 'keep' }], points: [] }]
  };
  const mockCtx = {
    document: {
      getSnapshot: () => ({ tabId: activeTab, tg: draftDoc, mode: 'edit' }),
      async commitMutation(mutator) {
        return { ok: mutator(draftDoc) !== false };
      }
    }
  };

  const blocked = await writeDemoReferenceTiers(mockCtx, compiled.groundTruth, compiled.groundTruth.duration, 'demo-tab');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'tab-mismatch');
  assert.equal(draftDoc.tiers.length, 1);

  activeTab = 'demo-tab';
  const written = await writeDemoReferenceTiers(mockCtx, compiled.groundTruth, compiled.groundTruth.duration, 'demo-tab');
  assert.equal(written.ok, true);
  assert.equal(draftDoc.xmax, 5.0);
  for (const t of draftDoc.tiers) {
    assert.equal(t.xmin, draftDoc.xmin);
    assert.equal(t.xmax, draftDoc.xmax);
  }

  const ctrl = createPluginController();
  ctrl.state.gradeResultsByTab.set('t1', { gradeResult: /** @type {any} */ ({}), studentTierIdx: 0, gtTierIdx: 1, readOnlyNotice: false });
  ctrl.state.pendingDemoWrite = { tabId: 't1', groundTruth: compiled.groundTruth, duration: 0.5, label: 'x' };
  ctrl.state.pendingQuizInit = { tabId: 't1', promptText: 'x', duration: 0.5 };
  ctrl.disposeAll();
  assert.equal(ctrl.state.gradeResultsByTab.size, 0);
  assert.equal(ctrl.state.pendingDemoWrite, null);
  assert.equal(ctrl.state.pendingQuizInit, null);
});

test('tree-shaking guard: v0.7.1 built-in Rust Hanzi/polyphone lexicon works zero-dep and installHanziResolver() restores external pinyin-pro resolver', async () => {
  // Simulate clearing the external pinyin-pro resolver: Rust klatt-mandarin's built-in 8,500-Hanzi / 3,060-polyphone lexicon handles phrases zero-dep
  registerHanziResolver(null);
  assert.equal(getHanziResolver(), null);

  const builtinChongqing = compileMandarinUtterance('重庆长寿', { voice: 'female' });
  assert.deepEqual(
    builtinChongqing.tokens.filter((t) => t.kind === 'syllable').map((t) => t.pinyin),
    ['chong2', 'qing4', 'chang2', 'shou4']
  );
  const builtinBank = compileMandarinUtterance('银行行长', { voice: 'female' });
  assert.deepEqual(
    builtinBank.tokens.filter((t) => t.kind === 'syllable').map((t) => t.pinyin),
    ['yin2', 'hang2', 'hang2', 'zhang3']
  );
  assert.equal(hanziToPinyin('音乐快乐'), 'yin1 yue4 kuai4 le4');

  // Rare character outside the built-in lexicon degrades gracefully without crashing
  const rareFallback = compileMandarinUtterance('中龘文', { voice: 'female' });
  assert.deepEqual(
    rareFallback.tokens.filter((t) => t.kind === 'syllable').map((t) => t.pinyin),
    ['zhong1', 'wen2']
  );

  // Re-initializing controller explicitly calls installHanziResolver()
  createPluginController();
  assert.equal(typeof getHanziResolver(), 'function');
  const compiled = compileMandarinUtterance('重庆长寿', { voice: 'female' });
  assert.deepEqual(
    compiled.tokens.filter((t) => t.kind === 'syllable').map((t) => t.pinyin),
    ['chong2', 'qing4', 'chang2', 'shou4']
  );

  // Plugin activate path also explicitly installs external Hanzi resolver
  registerHanziResolver(null);
  assert.equal(getHanziResolver(), null);
  await usePluginStore.getState().disablePlugin(PHONETICS_SYNTH_LAB_ID);
  await usePluginStore.getState().enablePlugin(PHONETICS_SYNTH_LAB_ID);
  assert.equal(typeof getHanziResolver(), 'function');
  const synthRes = await synthesizeAsync('重庆长寿', { voice: 'female' }, { sampleRate: 24000, oversample: 2 });
  assert.equal(synthRes.meta.syllableCount, 4);
  assert.ok(synthRes.pcm.length > 2000 && synthRes.pcm.every((v) => Number.isFinite(v)));

  installHanziResolver();
});

test('v0.5.0 universal IPA & X-SAMPA adaptation: presets, f0Scale, ground truth alignment, vowel table, and controller practice fallback', async () => {
  // 1. Language F0 reference bases include IPA
  assert.equal(getLanguageF0RefBase('ipa', 'female'), 225);
  assert.equal(getLanguageF0RefBase('ipa', 'male'), 132);

  // 2. IPA preset pack (5 groups, 19 presets) and vowel table (.f format)
  const ipaPack = getLanguagePresets('ipa');
  assert.equal(ipaPack.presets.length, 5);
  const totalIpaPresets = ipaPack.presets.reduce((acc, g) => acc + g.items.length, 0);
  assert.equal(totalIpaPresets, 19);
  for (const grp of ipaPack.presets) {
    for (const item of grp.items) {
      assert.ok(extractPresetInput(item, 'ipa').length > 0);
      assert.ok(extractPresetDisplaySub(item, 'ipa').length > 0);
    }
  }
  const ipaFe = getLanguageFrontend('ipa');
  assert.equal(ipaFe.vowelFormants, IPA_VOWEL_TABLE_FEMALE);
  for (const v of ['i', 'e', 'ɛ', 'a', 'ɑ', 'ɔ', 'o', 'u', 'y', 'ɯ', 'ə']) {
    const entry = ipaFe.vowelFormants[v];
    assert.ok(entry && Array.isArray(entry.f) && entry.f.length === 4, `Missing .f quad for IPA vowel ${v}`);
  }

  // 3. Universal IPA synthesis with Chao 5-level tones, Wu slack voice, Cantonese checked codas, and f0Scale scaling
  const lowF0 = await synthesizeUtteranceAsync(
    { ipa: '/ma˥˥ ma˧˥ ma˨˩˦ ma˥˩/', text: '妈 麻 马 骂' },
    { lang: 'ipa', voice: 'female', f0Scale: 0.85, toneRangeSt: 11.0 },
    { sampleRate: 24000, oversample: 2 }
  );
  const highF0 = await synthesizeUtteranceAsync(
    { ipa: '/ma˥˥ ma˧˥ ma˨˩˦ ma˥˩/', text: '妈 麻 马 骂' },
    { lang: 'ipa', voice: 'female', f0Scale: 1.15, toneRangeSt: 11.0 },
    { sampleRate: 24000, oversample: 2 }
  );
  assert.equal(lowF0.meta.lang, 'ipa');
  assert.equal(lowF0.meta.syllableCount, 4);
  assert.deepEqual(lowF0.vowelRenderMeta, {
    f1Scale: 1,
    f2Scale: 1,
    vtScale: 1,
    voiceFormantScale: [1, 1],
    gender: 'female',
  });
  const shiftedIpa = await synthesizeUtteranceAsync(
    { ipa: '/i˥˥ ɛ˥˥/', text: 'i ɛ' },
    { lang: 'ipa', voice: 'female', vtScale: 1.05, vowelFormantShift: { f1Scale: 1.15, f2Scale: 0.9 } },
    { sampleRate: 24000, oversample: 2 }
  );
  assert.equal(shiftedIpa.vowelRenderMeta.f1Scale, 1.15);
  assert.equal(shiftedIpa.vowelRenderMeta.f2Scale, 0.9);
  assert.equal(shiftedIpa.vowelRenderMeta.vtScale, 1.05);
  assert.ok(lowF0.pcm instanceof Float32Array && lowF0.pcm.length > 4000);
  assert.ok(lowF0.pcm.every((v) => Number.isFinite(v)));
  const meanVoicedF0 = (res) => {
    const vals = res.curves.f0.filter((v) => v > 40);
    return vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
  };
  assert.ok(
    meanVoicedF0(highF0) > meanVoicedF0(lowF0) * 1.2,
    `Expected f0Scale=1.15 (${meanVoicedF0(highF0).toFixed(1)} Hz) > 1.2x f0Scale=0.85 (${meanVoicedF0(lowF0).toFixed(1)} Hz)`
  );

  // Verify { pinyin, text } legacy object normalization when lang='ipa' (must NOT parse Chinese display text as IPA)
  const legacyObjIpa = await synthesizeUtteranceAsync(
    { pinyin: '/pɑ˥˧ bʱɑ˩˧ tɕʰiʔ˥˥ dʑʱiʔ˩˨/', text: '爸 爬 七 极' },
    { lang: 'ipa', voice: 'male' },
    { sampleRate: 24000, oversample: 2 }
  );
  assert.equal(legacyObjIpa.meta.syllableCount, 4);
  assert.ok(legacyObjIpa.pcm.every((v) => Number.isFinite(v)));

  // 4. X-SAMPA synthesis and ground truth alignment
  const xsampaRes = await synthesizeUtteranceAsync(
    { xsampa: 'p_ha_T_T || t_ha_M_T', text: 'X-SAMPA' },
    { lang: 'ipa', format: 'xsampa', voice: 'female' },
    { sampleRate: 24000, oversample: 2 }
  );
  assert.equal(xsampaRes.meta.lang, 'ipa');
  assert.equal(xsampaRes.meta.format, 'xsampa');
  assert.equal(xsampaRes.meta.syllableCount, 2);
  assert.ok(xsampaRes.pcm.length > 2000 && xsampaRes.pcm.every((v) => Number.isFinite(v)));

  // Ground truth intervals are monotonic and write cleanly to 3 TextGrid reference tiers
  const phones = xsampaRes.groundTruth.phones;
  assert.ok(phones.length >= 4);
  for (let i = 1; i < phones.length; i++) {
    assert.ok(phones[i].xmin >= phones[i - 1].xmax - 1e-4, 'IPA phones must stay monotonic');
  }
  const ipaDoc = { xmin: 0, xmax: xsampaRes.duration, tiers: [] };
  const mockIpaCtx = {
    document: {
      getSnapshot: () => ({ tabId: 'ipa-tab', tg: ipaDoc, mode: 'edit' }),
      async commitMutation(mutator) {
        return { ok: mutator(ipaDoc) !== false };
      }
    }
  };
  const tierRes = await writeDemoReferenceTiers(mockIpaCtx, xsampaRes.groundTruth, xsampaRes.duration, 'ipa-tab');
  assert.equal(tierRes.ok, true);
  assert.deepEqual(
    ipaDoc.tiers.map((t) => t.name),
    ['音节与声调', '音素', '声学事件']
  );

  // 5. Controller IPA language switching, draft preservation, quick-insert helper, and practice fallback to zh
  const ctrl = createPluginController();
  ctrl.setLanguage('ipa');
  assert.equal(ctrl.state.lang, 'ipa');
  assert.ok(ctrl.state.rawInput.includes('tɕin˥'));
  assert.equal(ctrl.state.ipaFormat, 'auto');
  assert.ok(ctrl.state.levelCursor && typeof ctrl.state.levelCursor.L1 === 'number');
  assert.ok(Array.isArray(ctrl.state.levelDecks.L1));

  // Verify quick-insert symbols & cursor insertion helper
  assert.equal(IPA_QUICK_SYMBOLS.length, 16);
  assert.equal(XSAMPA_QUICK_SYMBOLS.length, 16);
  const mockInput = { value: '/pa/', selectionStart: 2, selectionEnd: 2, focus() {}, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }, dispatchEvent() {} };
  insertSymbolAtCursor(mockInput, 'ʰ');
  assert.equal(mockInput.value, '/pʰa/');
  assert.equal(mockInput.selectionStart, 3);

  // Verify starting a practice quiz while in IPA mode falls back cleanly to zh (never 0 quizzes)
  const ctx = pluginHost.getPluginContext(PHONETICS_SYNTH_LAB_ID);
  assert.ok(ctx);
  setPluginHostBridgeHooks({
    async importAudio(params) {
      const tabId = useEditorStore.getState()._newTab(params.name, 1.0);
      return { ok: true, tabId, name: params.name, duration: 1.0, sampleRate: 44100 };
    }
  });
  try {
    await ctrl.startNewPracticeQuiz(ctx);
    const activeSession = ctrl.getActiveTabSession(ctx);
    assert.ok(activeSession);
    assert.equal(activeSession.lang, 'zh');
    assert.ok((activeSession.quizTotal ?? 0) > 0);
  } finally {
    clearPluginHostBridgeHooks();
  }

  // Verify compileMultilingualUtterance directly supports Cantonese IPA preset
  const yueCompiled = compileMultilingualUtterance('/sɐp˨ | paːt˧ | lʊk˨/', { lang: 'ipa', voice: 'female' });
  assert.equal(yueCompiled.meta.lang, 'ipa');
  assert.equal(yueCompiled.meta.syllableCount, 3);
});
