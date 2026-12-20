import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const USE_IPA_IME_PATH = path.join(REPO_ROOT, 'apps/web/src/components/useIpaIme.ts');
const INSPECTOR_PANEL_PATH = path.join(
  REPO_ROOT,
  'apps/web/src/components/sidebar/InspectorPanel.tsx'
);

let loadedBundle = null;
let tmpDir = null;
const originalWindow = globalThis.window;

function ensureMockWindow() {
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {}
    };
  }
}

async function loadUseIpaImeHarness() {
  ensureMockWindow();
  if (loadedBundle) return loadedBundle;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tgrid-ipa-ime-test-'));
  const outFile = path.join(tmpDir, 'useIpaIme-bundle.mjs');

  const mockPlugins = {
    name: 'mock-use-ipa-ime-deps',
    setup(build) {
      // Minimal faithful React hooks runtime that tracks Object.is state updates
      // and memoization identity without needing a full DOM renderer.
      build.onResolve({ filter: /^react$/ }, () => ({
        path: 'mock-react',
        namespace: 'mock-react'
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-react' }, () => ({
        contents: `
          let hooks = [];
          let hookIdx = 0;
          let pendingEffects = [];
          let stateUpdateCount = 0;
          let dirty = false;

          function depsEqual(a, b) {
            if (!a || !b || a.length !== b.length) return false;
            for (let i = 0; i < a.length; i++) {
              if (!Object.is(a[i], b[i])) return false;
            }
            return true;
          }

          export function __resetHookRuntime() {
            hooks = [];
            hookIdx = 0;
            pendingEffects = [];
            stateUpdateCount = 0;
            dirty = false;
          }

          export function __getStateUpdateCount() {
            return stateUpdateCount;
          }

          export function __renderHook(fn) {
            hookIdx = 0;
            pendingEffects = [];
            dirty = false;
            const result = fn();
            const effectsToRun = pendingEffects.slice();
            pendingEffects = [];
            for (const eff of effectsToRun) {
              eff();
            }
            return { result, dirty };
          }

          export function useState(initial) {
            const idx = hookIdx++;
            if (!(idx in hooks)) {
              hooks[idx] = typeof initial === 'function' ? initial() : initial;
            }
            const setState = (next) => {
              const prev = hooks[idx];
              const resolved = typeof next === 'function' ? next(prev) : next;
              if (!Object.is(prev, resolved)) {
                hooks[idx] = resolved;
                stateUpdateCount += 1;
                dirty = true;
              }
            };
            return [hooks[idx], setState];
          }

          export function useRef(initial) {
            const idx = hookIdx++;
            if (!(idx in hooks)) {
              hooks[idx] = { current: initial };
            }
            return hooks[idx];
          }

          export function useMemo(factory, deps) {
            const idx = hookIdx++;
            const prev = hooks[idx];
            if (prev && depsEqual(prev.deps, deps)) {
              return prev.value;
            }
            const value = factory();
            hooks[idx] = { value, deps };
            return value;
          }

          export function useCallback(fn, deps) {
            return useMemo(() => fn, deps);
          }

          export function useEffect(effect, deps) {
            const idx = hookIdx++;
            const prev = hooks[idx];
            if (!prev || !depsEqual(prev.deps, deps)) {
              hooks[idx] = { deps, cleanup: prev?.cleanup };
              pendingEffects.push(() => {
                if (typeof hooks[idx].cleanup === 'function') {
                  hooks[idx].cleanup();
                }
                hooks[idx].cleanup = effect();
              });
            }
          }
        `,
        loader: 'js'
      }));

      build.onResolve({ filter: /^\.\.\/bridge\/PlatformBridge$/ }, () => ({
        path: 'mock-platform-bridge',
        namespace: 'mock-bridge'
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-bridge' }, () => ({
        contents: `
          let yunlongCandsImpl = async (buf) => [{ ipa: 'ə', code: buf, name: 'schwa' }];
          let praatMatchesImpl = async (prefix) => [{ ipa: 'ə', code: prefix ?? '', name: 'schwa' }];
          export function __setMockLookups({ yunlong, praat } = {}) {
            if (yunlong) yunlongCandsImpl = yunlong;
            if (praat) praatMatchesImpl = praat;
          }
          export function getPlatformBridge() {
            return {
              stepYunlongChar: async (buf, key) => ({
                action: 'compose',
                buffer: buf + key
              }),
              getYunlongCandidates: (buf) => yunlongCandsImpl(buf),
              getPraatMatches: (prefix) => praatMatchesImpl(prefix)
            };
          }
        `,
        loader: 'js'
      }));

      build.onResolve({ filter: /^\.\.\/store\/useEditorStore$/ }, () => ({
        path: 'mock-editor-store',
        namespace: 'mock-store'
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-store' }, () => ({
        contents: `
          const state = {
            ipaMode: 'yunlong',
            cycleIpaMode() {},
            customShortcuts: {}
          };
          export function useEditorStore(selector) {
            return selector ? selector(state) : state;
          }
          useEditorStore.setState = (patch) => Object.assign(state, patch);
          useEditorStore.getState = () => state;
        `,
        loader: 'js'
      }));
    }
  };

  const entryPath = path.join(tmpDir, 'entry.ts');
  await fs.writeFile(
    entryPath,
    `
      export { useIpaIme } from ${JSON.stringify(USE_IPA_IME_PATH)};
      export {
        __resetHookRuntime,
        __renderHook,
        __getStateUpdateCount,
        useEffect
      } from 'react';
      export { __setMockLookups } from '../bridge/PlatformBridge';
      export { useEditorStore } from '../store/useEditorStore';
    `,
    'utf8'
  );

  await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: outFile,
    plugins: [mockPlugins]
  });

  loadedBundle = await import(pathToFileURL(outFile).href);
  return loadedBundle;
}

test.after(async () => {
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
  }
  if (tmpDir) {
    await fs.rm(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

test('clearBuffersOnly preserves empty array identity and useIpaIme memoizes its return value', async () => {
  const {
    useIpaIme,
    __resetHookRuntime,
    __renderHook,
    __getStateUpdateCount
  } = await loadUseIpaImeHarness();

  __resetHookRuntime();
  const textareaRef = { current: null };
  const onChangeValue = () => {};

  const render1 = __renderHook(() =>
    useIpaIme({
      textareaRef,
      value: '',
      onChangeValue,
      active: false
    })
  );

  const initialState = render1.result;
  assert.deepEqual(initialState.ylCands, []);
  assert.deepEqual(initialState.prMatches, []);

  // Re-rendering without state changes must return the exact same memoized object.
  const render2 = __renderHook(() =>
    useIpaIme({
      textareaRef,
      value: '',
      onChangeValue,
      active: false
    })
  );
  assert.equal(
    Object.is(initialState, render2.result),
    true,
    'useIpaIme should preserve return object identity when state is unchanged'
  );

  // Calling clearComposing on already-empty buffers must not allocate new empty arrays or trigger state updates.
  const updatesBefore = __getStateUpdateCount();
  render2.result.clearComposing();
  assert.equal(
    __getStateUpdateCount(),
    updatesBefore,
    'clearComposing() on empty buffers must not trigger React state updates'
  );

  const render3 = __renderHook(() =>
    useIpaIme({
      textareaRef,
      value: '',
      onChangeValue,
      active: false
    })
  );
  assert.equal(
    Object.is(initialState.ylCands, render3.result.ylCands),
    true,
    'ylCands empty array reference must be preserved'
  );
  assert.equal(
    Object.is(initialState.prMatches, render3.result.prMatches),
    true,
    'prMatches empty array reference must be preserved'
  );
  assert.equal(
    Object.is(initialState, render3.result),
    true,
    'useIpaIme return object identity must remain stable after idempotent clearComposing()'
  );
});

test('Read-Only effect calling clearComposing converges in a single pass without infinite re-renders', async () => {
  const {
    useIpaIme,
    __resetHookRuntime,
    __renderHook,
    useEffect
  } = await loadUseIpaImeHarness();

  __resetHookRuntime();
  const textareaRef = { current: null };
  const onChangeValue = () => {};
  let effectRuns = 0;

  let renderCount = 0;
  let dirty = true;
  while (dirty && renderCount < 10) {
    renderCount += 1;
    const step = __renderHook(() => {
      const ipaIme = useIpaIme({
        textareaRef,
        value: '',
        onChangeValue,
        active: false
      });
      const { clearComposing } = ipaIme;
      useEffect(() => {
        effectRuns += 1;
        clearComposing();
      }, [clearComposing]);
      return ipaIme;
    });
    dirty = step.dirty;
  }

  assert.equal(renderCount, 1, 'Read-Only effect must converge in 1 render without looping');
  assert.equal(effectRuns, 1, 'Read-Only effect should run once on mount');
});

test('clearComposing still clears non-empty Yunlong candidates and cancels in-flight lookups', async () => {
  const {
    useIpaIme,
    __resetHookRuntime,
    __renderHook,
    __setMockLookups,
    useEditorStore
  } = await loadUseIpaImeHarness();

  __resetHookRuntime();
  useEditorStore.setState({ ipaMode: 'yunlong' });

  let resolveDelayedLookup = null;
  let callIndex = 0;
  __setMockLookups({
    yunlong: async (buf) => {
      callIndex += 1;
      if (callIndex === 1) {
        return [{ ipa: 'ə', code: buf, name: 'schwa' }];
      }
      return new Promise((resolve) => {
        resolveDelayedLookup = () => resolve([{ ipa: 'ŋ', code: buf, name: 'eng' }]);
      });
    }
  });

  const textareaRef = {
    current: {
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      disabled: false,
      readOnly: false,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 })
    }
  };
  const onChangeValue = () => {};

  const render = () =>
    __renderHook(() =>
      useIpaIme({
        textareaRef,
        value: '',
        onChangeValue,
        active: true
      })
    );

  // Type 'a' to populate Yunlong buffer and candidates
  let step = render();
  step.result.onKeyDown({
    key: 'a',
    code: 'KeyA',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    keyCode: 65,
    nativeEvent: { isComposing: false },
    preventDefault() {},
    stopPropagation() {}
  });
  await new Promise((r) => setTimeout(r, 10));
  step = render();
  assert.equal(step.result.ylBuf, 'a');
  assert.equal(step.result.ylCands.length, 1);

  // Clear composing (simulating Edit -> Read-Only transition) must clear non-empty candidates
  step.result.clearComposing();
  step = render();
  assert.equal(step.result.ylBuf, '');
  assert.deepEqual(step.result.ylCands, []);

  // Trigger a second async lookup and immediately clearComposing() before it resolves
  step.result.onKeyDown({
    key: 'n',
    code: 'KeyN',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    keyCode: 78,
    nativeEvent: { isComposing: false },
    preventDefault() {},
    stopPropagation() {}
  });
  await new Promise((r) => setTimeout(r, 5));
  step.result.clearComposing();
  if (resolveDelayedLookup) resolveDelayedLookup();
  await new Promise((r) => setTimeout(r, 10));
  step = render();
  assert.equal(step.result.ylBuf, '', 'canceled async lookup must not repopulate ylBuf');
  assert.deepEqual(step.result.ylCands, [], 'canceled async lookup must not repopulate ylCands');
});

test('InspectorPanel Read-Only and draft-sync effects depend on clearComposing rather than ipaIme', async () => {
  const source = await fs.readFile(INSPECTOR_PANEL_PATH, 'utf8');

  assert.match(
    source,
    /const\s*\{\s*clearComposing\s*\}\s*=\s*ipaIme;/,
    'InspectorPanel should destructure stable clearComposing callback from ipaIme'
  );

  // Read-Only reset effect
  const readOnlyEffectMatch = source.match(
    /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(isReadOnly\)\s*\{[\s\S]*?\}\s*\},\s*\[([^\]]+)\]\);/
  );
  assert.ok(readOnlyEffectMatch, 'Read-Only reset useEffect should exist in InspectorPanel.tsx');
  assert.match(
    readOnlyEffectMatch[0],
    /\bclearComposing\(\);/,
    'Read-Only effect should call clearComposing()'
  );
  const readOnlyDeps = readOnlyEffectMatch[1].split(',').map((s) => s.trim());
  assert.ok(
    readOnlyDeps.includes('clearComposing'),
    'Read-Only effect should depend on clearComposing'
  );
  assert.ok(
    !readOnlyDeps.includes('ipaIme'),
    'Read-Only effect must not depend on the full ipaIme object'
  );

  // Draft-sync effect
  const draftSyncMatch = source.match(
    /\/\/ Sync local drafts when selection or document data changes[\s\S]*?useEffect\(\(\)\s*=>\s*\{[\s\S]*?\},\s*\[([^\]]+)\]\);/
  );
  assert.ok(draftSyncMatch, 'Draft-sync useEffect should exist in InspectorPanel.tsx');
  assert.match(
    draftSyncMatch[0],
    /if\s*\(targetChanged\)\s*\{\s*clearComposing\(\);/,
    'Draft-sync effect should call clearComposing() when target changes'
  );
  const draftSyncDeps = draftSyncMatch[1].split(',').map((s) => s.trim());
  assert.ok(
    draftSyncDeps.includes('clearComposing'),
    'Draft-sync effect should depend on clearComposing'
  );
  assert.ok(
    !draftSyncDeps.includes('ipaIme'),
    'Draft-sync effect must not depend on the full ipaIme object'
  );
});
