import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const wasmPath = path.resolve(__dirname, '../src/wasm-pkg/tg_wasm_bg.wasm');
const wasmJsPath = path.resolve(__dirname, '../src/wasm-pkg/tg_wasm.js');
const hasBuiltWasm = existsSync(wasmPath) && existsSync(wasmJsPath);
const wasmSkipReason = hasBuiltWasm ? false : 'tg-wasm pkg not built in desktop-only CI';
const wasmDataUrl = hasBuiltWasm
  ? `data:application/wasm;base64,${readFileSync(wasmPath).toString('base64')}`
  : 'data:application/wasm;base64,';

const VIRTUAL_MODULES = {
  'virtual:tg-wasm-url': `export default ${JSON.stringify(wasmDataUrl)};`,
  'virtual:stub-model-store': `export function setModelBridgeHooks() {}`
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('tg_wasm_bg.wasm?url')) {
      return { url: 'virtual:tg-wasm-url', shortCircuit: true };
    }
    if (specifier.endsWith('/plugins/modelStore') || specifier.endsWith('/plugins/modelStore.ts')) {
      return { url: 'virtual:stub-model-store', shortCircuit: true };
    }
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file:')
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      if (!path.extname(base)) {
        for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
          if (existsSync(base + ext)) {
            return { url: pathToFileURL(base + ext).href, shortCircuit: true };
          }
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url in VIRTUAL_MODULES) {
      return {
        format: 'module',
        source: VIRTUAL_MODULES[url],
        shortCircuit: true
      };
    }
    return nextLoad(url, context);
  }
});

const {
  PRAAT_SNIFF_MAX_BYTES,
  analyzeDropIntake,
  sniffPraatTextPrefix,
  sniffUnknownDropEntries
} = await import('../src/utils/dropIntake.ts');

const {
  RECOVERY_RAW_CACHE_MAX_ENTRIES,
  RECOVERY_RAW_CACHE_MAX_TOTAL_BYTES,
  clearRecoveryRawBytes,
  deleteRecoveryRawBytes,
  getRecoveryRawBytes,
  getRecoveryRawCacheStats,
  putRecoveryRawBytes
} = await import('../src/utils/recoveryRawCache.ts');

const webBridgeMod = hasBuiltWasm ? await import('../src/bridge/WebWasmBridge.ts') : null;
const WebWasmBridge = webBridgeMod?.WebWasmBridge ?? null;
const decodePraatBytesForWeb = webBridgeMod?.decodePraatBytesForWeb ?? null;

const textEncoder = new TextEncoder();

function encodeUtf8(str) {
  return textEncoder.encode(str);
}

const VALID_LONG_TEXTGRID = `File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1.0
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "words"
        xmin = 0
        xmax = 1.0
        intervals: size = 2
        intervals [1]:
            xmin = 0
            xmax = 0.5
            text = "hello"
        intervals [2]:
            xmin = 0.5
            xmax = 1.0
            text = "world"
`;

// ============================================================================
// 1. sniffPraatTextPrefix & dropIntake extensionless / unknown-extension intake
// ============================================================================

test('sniffPraatTextPrefix recognizes valid, HTML-escaped, Markdown-fenced, chronological, and binary Praat files', () => {
  assert.equal(sniffPraatTextPrefix(encodeUtf8(VALID_LONG_TEXTGRID)), true);

  const htmlEscaped = VALID_LONG_TEXTGRID.replace('<exists>', '&lt;exists&gt;').replace(
    '"ooTextFile"',
    '&quot;ooTextFile&quot;'
  );
  assert.equal(sniffPraatTextPrefix(encodeUtf8(htmlEscaped)), true);

  const markdownFenced = `Here is the annotation:\n\`\`\`text\n${VALID_LONG_TEXTGRID}\`\`\`\n`;
  assert.equal(sniffPraatTextPrefix(encodeUtf8(markdownFenced)), true);

  const headerlessAnchors = `xmin = 0\nxmax = 2.0\ntiers? <exists>\nitem [1]:\nclass = "IntervalTier"\n`;
  assert.equal(sniffPraatTextPrefix(encodeUtf8(headerlessAnchors)), true);

  const chronological = `"Praat chronological TextGrid text file"\n0 1 ! Time domain.\n1 ! Number of tiers.\n`;
  assert.equal(sniffPraatTextPrefix(encodeUtf8(chronological)), true);

  const binaryPraat = new Uint8Array([
    ...encodeUtf8('ooBinaryFile'),
    0x00,
    0x08,
    ...encodeUtf8('TextGrid')
  ]);
  assert.equal(sniffPraatTextPrefix(binaryPraat), true);
});

test('sniffPraatTextPrefix rejects non-Praat binary files, JSON payloads, and plain prose', () => {
  // PNG header
  assert.equal(
    sniffPraatTextPrefix(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])),
    false
  );
  // PDF header
  assert.equal(sniffPraatTextPrefix(encodeUtf8('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>')), false);
  // ZIP header
  assert.equal(
    sniffPraatTextPrefix(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00])),
    false
  );
  // Arbitrary NUL-heavy binary blob
  const randomBin = new Uint8Array(64);
  randomBin[0] = 0xde;
  randomBin[1] = 0xad;
  assert.equal(sniffPraatTextPrefix(randomBin), false);

  // JSON mentioning Praat terms
  const jsonWithKeywords = JSON.stringify({
    type: 'ooTextFile',
    objectClass: 'TextGrid',
    tiers: [{ class: 'IntervalTier', xmin: 0, xmax: 1 }]
  });
  assert.equal(sniffPraatTextPrefix(encodeUtf8(jsonWithKeywords)), false);

  // Short or unrelated plain prose
  assert.equal(sniffPraatTextPrefix(encodeUtf8('short')), false);
  assert.equal(
    sniffPraatTextPrefix(encodeUtf8('Hello world, this is just an ordinary readme note.')),
    false
  );
});

test('dropIntake sniffs extensionless / .tg / .bak Praat files (<= 20 MB) while rejecting oversized or non-Praat files', async () => {
  const tgBytes = encodeUtf8(VALID_LONG_TEXTGRID);
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

  const makeMockFile = (name, bytes) => ({
    name,
    size: bytes.byteLength,
    lastModified: 1000,
    slice(start = 0, end = bytes.byteLength) {
      const sub = bytes.subarray(start, end);
      return {
        async arrayBuffer() {
          return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength);
        }
      };
    }
  });

  const rawEntries = [
    {
      id: 'extless',
      name: 'utterance_01',
      isDir: false,
      size: tgBytes.byteLength,
      path: null,
      parentDir: null,
      file: makeMockFile('utterance_01', tgBytes)
    },
    {
      id: 'custom_tg',
      name: 'sample.tg',
      isDir: false,
      size: tgBytes.byteLength,
      path: null,
      parentDir: null,
      file: makeMockFile('sample.tg', tgBytes)
    },
    {
      id: 'bak_praat',
      name: 'backup.bak',
      isDir: false,
      size: tgBytes.byteLength,
      path: null,
      parentDir: null,
      prefixBytes: tgBytes
    },
    {
      id: 'oversized_bak',
      name: 'huge.bak',
      isDir: false,
      size: PRAAT_SNIFF_MAX_BYTES + 1,
      path: null,
      parentDir: null,
      prefixBytes: tgBytes
    },
    {
      id: 'fake_png',
      name: 'photo.bak',
      isDir: false,
      size: pngBytes.byteLength,
      path: null,
      parentDir: null,
      file: makeMockFile('photo.bak', pngBytes)
    }
  ];

  const sniffed = await sniffUnknownDropEntries(rawEntries);
  const plan = analyzeDropIntake(sniffed);

  assert.equal(plan.standaloneDocCount, 3);
  assert.equal(plan.openUnits.length, 3);
  assert.deepEqual(
    plan.openUnits.map((u) => u.label).sort(),
    ['backup.bak', 'sample.tg', 'utterance_01']
  );
  assert.equal(plan.unsupported.length, 2);
  assert.deepEqual(
    plan.unsupported.map((u) => u.name).sort(),
    ['huge.bak', 'photo.bak']
  );
});

// ============================================================================
// 2. WebWasmBridge.parsePraatFileWithRecovery (end-to-end against real WASM)
// ============================================================================

const bridge = WebWasmBridge ? new WebWasmBridge() : null;

test('WebWasmBridge.parsePraatFileWithRecovery: strict valid TextGrid returns mode=strict with 0 issues', { skip: wasmSkipReason }, async () => {
  const bytes = encodeUtf8(VALID_LONG_TEXTGRID);
  const outcome = await bridge.parsePraatFileWithRecovery(bytes, 'valid.TextGrid');

  assert.equal(outcome.mode, 'strict');
  assert.equal(outcome.issues.length, 0);
  assert.equal(outcome.detectedEncoding, 'utf-8');
  assert.equal(outcome.hadEncodingReplacements, false);
  assert.equal(outcome.originalBytesHash.length, 24);
  assert.equal(outcome.document.items.length, 1);
  assert.equal(outcome.document.items[0].type, 'TextGrid');
  assert.equal(outcome.document.items[0].tiers[0].intervals.length, 2);
  assert.equal(outcome.document.items[0].tiers[0].intervals[0].text, 'hello');
  assert.equal(outcome.document.items[0].tiers[0].intervals[1].text, 'world');
});

test('WebWasmBridge.parsePraatFileWithRecovery: repairs HTML-escaped tiers? &lt;exists&gt; with L1_HTML_ENTITY', { skip: wasmSkipReason }, async () => {
  const htmlEscaped = VALID_LONG_TEXTGRID.replace('<exists>', '&lt;exists&gt;');
  const outcome = await bridge.parsePraatFileWithRecovery(encodeUtf8(htmlEscaped), 'web_copy.TextGrid');

  assert.ok(outcome.mode === 'compatible' || outcome.mode === 'repaired');
  const htmlIssue = outcome.issues.find((i) => i.code === 'L1_HTML_ENTITY');
  assert.ok(htmlIssue, 'expected L1_HTML_ENTITY issue');
  assert.equal(htmlIssue.applied, true);
  assert.equal(outcome.document.items[0].type, 'TextGrid');
  assert.equal(outcome.document.items[0].tiers[0].intervals.length, 2);
});

test('WebWasmBridge.parsePraatFileWithRecovery: rescues trailing intervals when declared size < actual', { skip: wasmSkipReason }, async () => {
  const sizeMismatch = `File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1.5
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "words"
        xmin = 0
        xmax = 1.5
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 0.5
            text = "first"
        intervals [2]:
            xmin = 0.5
            xmax = 1.0
            text = "second"
        intervals [3]:
            xmin = 1.0
            xmax = 1.5
            text = "third"
`;
  const outcome = await bridge.parsePraatFileWithRecovery(encodeUtf8(sizeMismatch), 'mismatch.TextGrid');

  assert.equal(outcome.mode, 'repaired');
  const tg = outcome.document.items[0];
  assert.equal(tg.type, 'TextGrid');
  assert.equal(tg.tiers[0].intervals.length, 3, 'trailing intervals beyond declared size must be rescued');
  assert.deepEqual(
    tg.tiers[0].intervals.map((iv) => iv.text),
    ['first', 'second', 'third']
  );
});

test('WebWasmBridge.parsePraatFileWithRecovery: flags unescaped inner double quotes as L2_UNESCAPED_QUOTE (heuristicLossy)', { skip: wasmSkipReason }, async () => {
  const unescapedQuote = `File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1.0
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "speech"
        xmin = 0
        xmax = 1.0
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 1.0
            text = "he said "hi" loud"
`;
  const outcome = await bridge.parsePraatFileWithRecovery(
    encodeUtf8(unescapedQuote),
    'quotes.TextGrid'
  );

  assert.equal(outcome.mode, 'repaired');
  const quoteIssue = outcome.issues.find((i) => i.code === 'L2_UNESCAPED_QUOTE');
  assert.ok(quoteIssue, 'expected L2_UNESCAPED_QUOTE issue');
  assert.equal(quoteIssue.severity, 'heuristicLossy');
  const tg = outcome.document.items[0];
  assert.equal(tg.type, 'TextGrid');
  assert.equal(tg.tiers[0].intervals[0].text, 'he said "hi" loud');
});

test('WebWasmBridge.parsePraatFileWithRecovery: truncated tail honors fillToTierMax vs dropTruncated strategy override', { skip: wasmSkipReason }, async () => {
  const truncatedTail = `File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1.0
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "words"
        xmin = 0
        xmax = 1.0
        intervals: size = 2
        intervals [1]:
            xmin = 0
            xmax = 0.4
            text = "complete"
        intervals [2]:
            xmin = 0.4
`;
  const bytes = encodeUtf8(truncatedTail);

  const initial = await bridge.parsePraatFileWithRecovery(bytes, 'truncated.TextGrid');
  assert.equal(initial.mode, 'repaired');
  const truncIssue = initial.issues.find((i) => i.code === 'L2_TRUNCATED_RECORD');
  assert.ok(truncIssue, 'expected L2_TRUNCATED_RECORD issue');
  assert.ok(truncIssue.configurableStrategies.includes('fillToTierMax'));
  assert.ok(truncIssue.configurableStrategies.includes('dropTruncated'));

  const filled = await bridge.parsePraatFileWithRecovery(bytes, 'truncated.TextGrid', {
    allowRecovery: true,
    strategyOverrides: { [truncIssue.id]: 'fillToTierMax' }
  });
  const filledIntervals = filled.document.items[0].tiers[0].intervals;
  assert.equal(filledIntervals.length, 2);
  assert.equal(filledIntervals[1].xmin, 0.4);
  assert.equal(filledIntervals[1].xmax, 1.0);
  const filledIssue = filled.issues.find((i) => i.id === truncIssue.id);
  assert.equal(filledIssue?.selectedStrategy, 'fillToTierMax');

  const dropped = await bridge.parsePraatFileWithRecovery(bytes, 'truncated.TextGrid', {
    allowRecovery: true,
    strategyOverrides: { [truncIssue.id]: 'dropTruncated' }
  });
  const droppedIntervals = dropped.document.items[0].tiers[0].intervals;
  assert.equal(droppedIntervals.length, 1);
  assert.equal(droppedIntervals[0].text, 'complete');
  const droppedIssue = dropped.issues.find((i) => i.id === truncIssue.id);
  assert.equal(droppedIssue?.selectedStrategy, 'dropTruncated');
});

test('WebWasmBridge.parsePraatFileWithRecovery: auto-detects GB18030 Chinese TextGrid and supports forcedEncoding re-decode', { skip: wasmSkipReason }, async () => {
  // GB18030 bytes for:
  // "你好" = C4 E3 BA C3
  // "北京话" = B1 B1 BE A9 BB B0
  // "声调" = C9 F9 B5 F7
  const prefix = encodeUtf8(`File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1.0
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "`);
  const mid1 = encodeUtf8(`"
        xmin = 0
        xmax = 1.0
        intervals: size = 2
        intervals [1]:
            xmin = 0
            xmax = 0.5
            text = "`);
  const mid2 = encodeUtf8(`"
        intervals [2]:
            xmin = 0.5
            xmax = 1.0
            text = "`);
  const suffix = encodeUtf8(`"
`);

  const tierNameGb = new Uint8Array([0xc9, 0xf9, 0xb5, 0xf7]); // 声调
  const text1Gb = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]); // 你好
  const text2Gb = new Uint8Array([0xb1, 0xb1, 0xbe, 0xa9, 0xbb, 0xb0]); // 北京话

  const totalLen =
    prefix.length +
    tierNameGb.length +
    mid1.length +
    text1Gb.length +
    mid2.length +
    text2Gb.length +
    suffix.length;
  const gbBytes = new Uint8Array(totalLen);
  let off = 0;
  for (const part of [prefix, tierNameGb, mid1, text1Gb, mid2, text2Gb, suffix]) {
    gbBytes.set(part, off);
    off += part.length;
  }

  // 1. Auto-detect GB18030
  const autoOutcome = await bridge.parsePraatFileWithRecovery(gbBytes, 'legacy_cn.TextGrid');
  assert.equal(autoOutcome.detectedEncoding, 'gb18030');
  assert.ok(autoOutcome.encodingConfidence >= 0.85);
  assert.equal(autoOutcome.hadEncodingReplacements, false);
  assert.equal(autoOutcome.mode, 'compatible');
  const encIssue = autoOutcome.issues.find((i) => i.code === 'L1_LEGACY_ENCODING');
  assert.ok(encIssue, 'expected L1_LEGACY_ENCODING issue');
  assert.equal(encIssue.severity, 'safeAuto');
  const autoTg = autoOutcome.document.items[0];
  assert.equal(autoTg.tiers[0].name, '声调');
  assert.equal(autoTg.tiers[0].intervals[0].text, '你好');
  assert.equal(autoTg.tiers[0].intervals[1].text, '北京话');

  // 2. Forced re-decode with windows-1252 vs forced gb18030 preserves exact originalBytesHash!
  const forcedGb = await bridge.parsePraatFileWithRecovery(gbBytes, 'legacy_cn.TextGrid', {
    allowRecovery: true,
    forcedEncoding: 'gb18030'
  });
  assert.equal(forcedGb.detectedEncoding, 'gb18030');
  assert.equal(forcedGb.encodingConfidence, 1.0);
  assert.equal(forcedGb.originalBytesHash, autoOutcome.originalBytesHash);
  assert.equal(forcedGb.document.items[0].tiers[0].intervals[0].text, '你好');

  const forcedWin1252 = await bridge.parsePraatFileWithRecovery(gbBytes, 'legacy_cn.TextGrid', {
    allowRecovery: true,
    forcedEncoding: 'windows-1252'
  });
  assert.equal(forcedWin1252.detectedEncoding, 'windows-1252');
  assert.equal(forcedWin1252.originalBytesHash, autoOutcome.originalBytesHash);
  assert.notEqual(forcedWin1252.document.items[0].tiers[0].intervals[0].text, '你好');

  // 3. Verify decodePraatBytesForWeb distinguishes Western Windows-1252 ("café über") from CJK
  const win1252Prefix = encodeUtf8(`File type = "ooTextFile"\nObject class = "TextGrid"\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = "IntervalTier"\n        name = "fr"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = "caf`);
  const win1252Bytes = new Uint8Array([
    ...win1252Prefix,
    0xe9, // é
    0x20,
    0xfc, // ü
    ...encodeUtf8('ber"\n')
  ]);
  const decodedWin = decodePraatBytesForWeb(win1252Bytes);
  assert.equal(decodedWin.transcoded, true);
  assert.equal(decodedWin.detectedEncoding, 'windows-1252');
  assert.equal(decodedWin.hadEncodingReplacements, false);
});

// ============================================================================
// 3. recoveryRawCache LRU eviction & cleanup
// ============================================================================

test('recoveryRawCache enforces entry-count LRU eviction, recency refresh, byte budget, and cleanup', () => {
  clearRecoveryRawBytes();
  assert.deepEqual(getRecoveryRawCacheStats(), { entries: 0, totalBytes: 0 });

  // 1. Entry-count LRU eviction (MAX_ENTRIES = 24)
  const keys = [];
  for (let i = 0; i < RECOVERY_RAW_CACHE_MAX_ENTRIES; i++) {
    keys.push(putRecoveryRawBytes(new Uint8Array([i, i + 1, i + 2, i + 3])));
  }
  assert.equal(getRecoveryRawCacheStats().entries, RECOVERY_RAW_CACHE_MAX_ENTRIES);

  // Touch keys[0] so keys[1] becomes the least-recently-used entry
  const touched = getRecoveryRawBytes(keys[0]);
  assert.ok(touched);
  assert.equal(touched[0], 0);

  // Adding one more entry must evict keys[1], keeping keys[0]
  const extraKey = putRecoveryRawBytes(new Uint8Array([99, 100]));
  assert.equal(getRecoveryRawCacheStats().entries, RECOVERY_RAW_CACHE_MAX_ENTRIES);
  assert.equal(getRecoveryRawBytes(keys[1]), null);
  assert.ok(getRecoveryRawBytes(keys[0]));
  assert.ok(getRecoveryRawBytes(extraKey));

  // Delete single entry
  deleteRecoveryRawBytes(extraKey);
  assert.equal(getRecoveryRawBytes(extraKey), null);
  assert.equal(getRecoveryRawCacheStats().entries, RECOVERY_RAW_CACHE_MAX_ENTRIES - 1);

  // 2. Byte-budget eviction (MAX_TOTAL_BYTES = 32 MB)
  clearRecoveryRawBytes();
  const chunk18Mb = new Uint8Array(18 * 1024 * 1024);
  chunk18Mb[0] = 7;
  const kA = putRecoveryRawBytes(chunk18Mb);
  assert.ok(kA);
  assert.equal(getRecoveryRawCacheStats().entries, 1);

  const kB = putRecoveryRawBytes(chunk18Mb);
  assert.ok(kB);
  // 18 MB + 18 MB > 32 MB -> kA must have been evicted
  assert.equal(getRecoveryRawBytes(kA), null);
  assert.ok(getRecoveryRawBytes(kB));
  assert.equal(getRecoveryRawCacheStats().entries, 1);

  // 3. Oversized entry (> 32 MB) is rejected cleanly without corrupting cache
  const huge = new Uint8Array(RECOVERY_RAW_CACHE_MAX_TOTAL_BYTES + 1);
  assert.equal(putRecoveryRawBytes(huge), '');

  clearRecoveryRawBytes();
  assert.deepEqual(getRecoveryRawCacheStats(), { entries: 0, totalBytes: 0 });
});
