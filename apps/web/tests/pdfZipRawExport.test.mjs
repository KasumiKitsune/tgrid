import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzlibSync } from 'fflate';

import {
  DEFAULT_EXPORT_PREFS,
  exportPdfFromSvg,
  renderOffscreenExport,
  renderOffscreenPdfBlob,
  rgbaToPngBytesAsync
} from '../src/render/exporter.ts';
import { buildHybridVectorPdfFromSvg } from '../src/utils/pdfWriter.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

class FakeSvgElement {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = tag;
    this.attributes = new Map();
    this.children = [];
    this.textContent = '';
    this.firstChild = null;
    this.dataset = {};
  }

  get childNodes() {
    if (this.children.length > 0) return this.children;
    if (this.textContent) return [{ nodeType: 3, textContent: this.textContent }];
    return [];
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  appendChild(child) {
    this.children.push(child);
    this.firstChild = this.children[0] ?? null;
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    this.firstChild = this.children[0] ?? null;
    return child;
  }

  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => {
      if (selector === '[id]' && node.attributes.has('id')) {
        out.push(node);
      }
      for (const c of node.children) visit(c);
    };
    for (const c of this.children) visit(c);
    return out;
  }

  serialize() {
    const attrs = Array.from(this.attributes.entries())
      .map(([k, v]) => ` ${k}="${String(v).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`)
      .join('');
    if (this.children.length === 0 && !this.textContent) {
      return `<${this.tagName}${attrs}/>`;
    }
    const inner = this.children.map((c) => c.serialize()).join('') + this.textContent;
    return `<${this.tagName}${attrs}>${inner}</${this.tagName}>`;
  }
}

class FakeImageData {
  constructor(data, width, height) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

async function withMockBrowserEnv(
  {
    canvasFactory,
    onSerialize,
    onImageLoad,
    onFileReader,
    onAtob,
    decodedImages
  } = {},
  fn
) {
  const prevDoc = globalThis.document;
  const prevImageData = globalThis.ImageData;
  const prevXMLSerializer = globalThis.XMLSerializer;
  const prevImage = globalThis.Image;
  const prevFileReader = globalThis.FileReader;
  const prevAtob = globalThis.atob;

  globalThis.ImageData = FakeImageData;
  globalThis.XMLSerializer = class {
    serializeToString(node) {
      onSerialize?.(node);
      return node.serialize();
    }
  };
  globalThis.Image = class {
    set src(val) {
      this._src = val;
      onImageLoad?.(val);
      const decoded = decodedImages?.get(val);
      if (decoded) {
        this.naturalWidth = decoded.width;
        this.naturalHeight = decoded.height;
        this.width = decoded.width;
        this.height = decoded.height;
        this._rgba = decoded.rgba;
        queueMicrotask(() => this.onload?.());
      } else {
        queueMicrotask(() => this.onerror?.(new Error(`Unexpected Image load: ${val}`)));
      }
    }
    get src() {
      return this._src;
    }
  };
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      onFileReader?.(blob);
      blob.arrayBuffer().then((ab) => {
        const b64 = Buffer.from(ab).toString('base64');
        this.result = `data:${blob.type || 'image/png'};base64,${b64}`;
        this.onload?.();
      });
    }
  };
  if (onAtob) {
    globalThis.atob = (str) => {
      onAtob(str);
      return prevAtob(str);
    };
  }
  globalThis.document = {
    createElementNS(_ns, tag) {
      return new FakeSvgElement(tag);
    },
    createElement(tag) {
      if (tag === 'canvas') {
        return canvasFactory();
      }
      return new FakeSvgElement(tag);
    }
  };

  try {
    return await fn();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevImageData === undefined) delete globalThis.ImageData;
    else globalThis.ImageData = prevImageData;
    if (prevXMLSerializer === undefined) delete globalThis.XMLSerializer;
    else globalThis.XMLSerializer = prevXMLSerializer;
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
    if (prevAtob === undefined) delete globalThis.atob;
    else globalThis.atob = prevAtob;
  }
}

function makeFakeCanvas({
  useToBlob = true,
  toBlobReturnsNull = false,
  toBlobThrows = false,
  onEncode,
  onPutImageData
} = {}) {
  let lastImgData = null;
  let drawnRgba = null;
  const canvas = {
    width: 0,
    height: 0,
    getContext(kind) {
      if (kind !== '2d') return null;
      return {
        putImageData(imgData) {
          lastImgData = imgData;
          onPutImageData?.(imgData);
        },
        drawImage(img) {
          drawnRgba = img._rgba ?? null;
        },
        getImageData(_x, _y, w, h) {
          return {
            width: w,
            height: h,
            data: drawnRgba ?? new Uint8ClampedArray(w * h * 4)
          };
        },
        measureText(str) {
          return { width: String(str).length * 7 };
        },
        scale() {},
        clearRect() {},
        fillText() {},
        strokeText() {},
        save() {},
        restore() {}
      };
    },
    toDataURL(mime = 'image/png') {
      const marker = lastImgData ? `${lastImgData.data[0]}` : '0';
      onEncode?.('toDataURL', marker);
      const bytes = Buffer.from(`SYNC_PNG_${marker}`);
      return `data:${mime};base64,${bytes.toString('base64')}`;
    }
  };
  if (useToBlob) {
    canvas.toBlob = (cb, mime = 'image/png') => {
      if (toBlobThrows) {
        throw new Error('toBlob failure');
      }
      const marker = lastImgData ? `${lastImgData.data[0]}` : '0';
      onEncode?.('toBlob', marker);
      setTimeout(() => {
        if (toBlobReturnsNull) {
          cb(null);
          return;
        }
        const bytes = Buffer.from(`ASYNC_PNG_${marker}`);
        cb(new Blob([bytes], { type: mime }));
      }, 1);
    };
  }
  return canvas;
}

function makeMultiBandTextGrid(durationSec = 24) {
  const intervals = [];
  const count = Math.round(durationSec * 2);
  const step = durationSec / count;
  for (let i = 0; i < count; i++) {
    intervals.push({
      xmin: Number((i * step).toFixed(4)),
      xmax: Number(((i + 1) * step).toFixed(4)),
      text: `w${i}`
    });
  }
  return {
    xmin: 0,
    xmax: durationSec,
    tiers: [
      {
        name: 'words',
        kind: 'intervalTier',
        xmin: 0,
        xmax: durationSec,
        intervals,
        points: []
      }
    ]
  };
}

function makeFakeAnalysis(durationSec = 24) {
  return {
    sessionId: 42,
    sampleRate: 16000,
    sampleCount: Math.round(durationSec * 16000),
    duration: durationSec,
    offset: 0,
    peakAmplitude: 0.8,
    specMaxDb: -10,
    f0Floor: 75,
    f0Ceil: 500,
    pitchTrack: [],
    formantTrack: [],
    intensityTrack: []
  };
}

/**
 * Extract all PDF `/Subtype /Image` XObject dictionaries and their raw compressed stream bytes.
 */
function extractPdfImageStreams(pdfBytes) {
  const latin1 = Buffer.from(pdfBytes).toString('latin1');
  const results = [];
  const objRegex = /(\d+)\s+0\s+obj\n(<<[\s\S]*?>>)\nstream\n/g;
  let match;
  while ((match = objRegex.exec(latin1)) !== null) {
    const dict = match[2];
    if (!dict.includes('/Subtype /Image')) continue;
    const lenMatch = /\/Length\s+(\d+)/.exec(dict);
    assert.ok(lenMatch, 'Image XObject must have /Length');
    const length = Number(lenMatch[1]);
    const streamStart = match.index + match[0].length;
    const compressed = pdfBytes.slice(streamStart, streamStart + length);
    const width = Number(/\/Width\s+(\d+)/.exec(dict)?.[1] ?? 0);
    const height = Number(/\/Height\s+(\d+)/.exec(dict)?.[1] ?? 0);
    const colorSpace = /\/ColorSpace\s+(\/\w+)/.exec(dict)?.[1] ?? '';
    const hasSMask = dict.includes('/SMask');
    results.push({ objNum: Number(match[1]), dict, width, height, colorSpace, hasSMask, compressed });
  }
  return results;
}

// ============================================================================
// 1. rgbaToPngBytesAsync unit tests (zero-copy + direct binary PNG bytes)
// ============================================================================

test('rgbaToPngBytesAsync reads raw PNG bytes from toBlob without FileReader/atob, avoids copy on exact ArrayBuffer, and falls back cleanly', async () => {
  const rgba = new Uint8ClampedArray([
    88, 12, 34, 255,
    88, 12, 34, 255,
    88, 12, 34, 255,
    88, 12, 34, 255
  ]);

  // 1) Direct toBlob path with exact-length ArrayBuffer (zero-copy)
  let fileReaderCalls = 0;
  let atobCalls = 0;
  const encodeCalls = [];
  let seenImgData = null;
  let canvas1 = null;

  const bytes1 = await withMockBrowserEnv(
    {
      canvasFactory: () => {
        canvas1 = makeFakeCanvas({
          useToBlob: true,
          onEncode: (kind) => encodeCalls.push(kind),
          onPutImageData: (imgData) => {
            seenImgData = imgData;
          }
        });
        return canvas1;
      },
      onFileReader: () => fileReaderCalls++,
      onAtob: () => atobCalls++
    },
    () => rgbaToPngBytesAsync(2, 2, rgba)
  );

  assert.deepEqual(encodeCalls, ['toBlob']);
  assert.equal(fileReaderCalls, 0, 'rgbaToPngBytesAsync must not call FileReader');
  assert.equal(atobCalls, 0, 'rgbaToPngBytesAsync must not call atob on toBlob path');
  assert.equal(Buffer.from(bytes1).toString('utf8'), 'ASYNC_PNG_88');
  assert.equal(seenImgData.data, rgba, 'exact-length ArrayBuffer must not be copied');
  assert.equal(canvas1.width, 0, 'canvas backing store width must be cleared');
  assert.equal(canvas1.height, 0, 'canvas backing store height must be cleared');

  // 2) Subarray view into a larger ArrayBuffer must copy safely
  const bigBuf = new ArrayBuffer(32);
  const subView = new Uint8ClampedArray(bigBuf, 4, 16);
  subView.set(rgba);
  let seenSubImgData = null;
  const bytesSub = await withMockBrowserEnv(
    {
      canvasFactory: () =>
        makeFakeCanvas({
          useToBlob: true,
          onPutImageData: (imgData) => {
            seenSubImgData = imgData;
          }
        })
    },
    () => rgbaToPngBytesAsync(2, 2, subView)
  );
  assert.notEqual(seenSubImgData.data, subView, 'subarray view must be copied into exact-length buffer');
  assert.equal(seenSubImgData.data.byteLength, 16);
  assert.equal(Buffer.from(bytesSub).toString('utf8'), 'ASYNC_PNG_88');

  // 3) Fallback when toBlob returns null
  const fallbackCalls = [];
  const bytes2 = await withMockBrowserEnv(
    {
      canvasFactory: () =>
        makeFakeCanvas({
          useToBlob: true,
          toBlobReturnsNull: true,
          onEncode: (kind) => fallbackCalls.push(kind)
        })
    },
    () => rgbaToPngBytesAsync(2, 2, rgba)
  );
  assert.deepEqual(fallbackCalls, ['toBlob', 'toDataURL']);
  assert.equal(Buffer.from(bytes2).toString('utf8'), 'SYNC_PNG_88');

  // 4) Fallback when toBlob is absent
  const absentCalls = [];
  const bytes3 = await withMockBrowserEnv(
    {
      canvasFactory: () =>
        makeFakeCanvas({
          useToBlob: false,
          onEncode: (kind) => absentCalls.push(kind)
        })
    },
    () => rgbaToPngBytesAsync(2, 2, rgba)
  );
  assert.deepEqual(absentCalls, ['toDataURL']);
  assert.equal(Buffer.from(bytes3).toString('utf8'), 'SYNC_PNG_88');
});

// ============================================================================
// 2. renderOffscreenPdfBlob bypasses PNG encode, SVG serialization, and Image decode
// ============================================================================

test('renderOffscreenPdfBlob skips PNG encoding, XMLSerializer, and decodeImageUrlToCanvas for multi-band raster spectrograms', async () => {
  const tg = makeMultiBandTextGrid(24);
  const analysis = makeFakeAnalysis(24);

  let serializeCalls = 0;
  let imageLoadCalls = 0;
  let fileReaderCalls = 0;
  const encodeCalls = [];
  const bandRgbaMap = new Map();

  const bridge = {
    async sliceTextGrid(inputTg) {
      return inputTg;
    },
    async renderSpectrogramRgba(_sessionId, segs) {
      const t0 = segs[0]?.t0 ?? 0;
      const marker = (Math.round(t0 * 10) + 17) % 250;
      // 2x2 RGB pixels (non-gray so /DeviceRGB is used)
      const rgba = new Uint8ClampedArray([
        marker, 40, 200, 255,
        marker + 1, 50, 190, 255,
        marker + 2, 60, 180, 255,
        marker + 3, 70, 170, 255
      ]);
      bandRgbaMap.set(marker, rgba);
      return { width: 2, height: 2, rgba };
    },
    async computeBandContours() {
      throw new Error('unexpected computeBandContours call in PDF raster mode');
    }
  };

  const result = await withMockBrowserEnv(
    {
      canvasFactory: () =>
        makeFakeCanvas({
          useToBlob: true,
          onEncode: (kind) => encodeCalls.push(kind)
        }),
      onSerialize: () => serializeCalls++,
      onImageLoad: () => imageLoadCalls++,
      onFileReader: () => fileReaderCalls++
    },
    () =>
      renderOffscreenPdfBlob({
        bridge,
        tg,
        filename: 'manuscript_fig.TextGrid',
        hasAudio: true,
        audioBuffer: null,
        audioOffset: 0,
        analysis,
        maxFreq: 5000,
        tierOrder: [0],
        tierIndices: [0],
        selection: null,
        playRange: null,
        viewDomain: null,
        uiScaleMode: 'linear',
        uiWrapMode: 'auto',
        uiWidthAutoFit: false,
        uiTargetWidth: 460,
        stageWidth: 460,
        bwPrintMode: false,
        prefs: {
          ...DEFAULT_EXPORT_PREFS,
          format: 'pdf',
          specMode: 'embed-defs',
          widthPreset: 'single-col',
          dpi: 600,
          showWaveform: false,
          showSpectrogram: true,
          showPitch: false,
          showFormants: false,
          legendMode: 'off'
        },
        previewMode: false
      })
  );

  assert.equal(encodeCalls.length, 0, 'PDF export must not invoke canvas.toBlob or canvas.toDataURL for spectrograms');
  assert.equal(serializeCalls, 0, 'PDF export must skip XMLSerializer.serializeToString');
  assert.equal(imageLoadCalls, 0, 'PDF export must skip decodeImageUrlToCanvas (new Image)');
  assert.equal(fileReaderCalls, 0, 'PDF export must not invoke FileReader');

  // Verify valid PDF output with /FlateDecode Image XObjects for every band
  assert.equal(Buffer.from(result.bytes.slice(0, 8)).toString('ascii'), '%PDF-1.4');
  const imageStreams = extractPdfImageStreams(result.bytes);
  assert.ok(imageStreams.length >= 6, `expected >= 6 band Image XObjects, got ${imageStreams.length}`);
  for (const img of imageStreams) {
    assert.equal(img.width, 2);
    assert.equal(img.height, 2);
    assert.equal(img.colorSpace, '/DeviceRGB');
    const rawRgb = unzlibSync(img.compressed);
    assert.equal(rawRgb.length, 2 * 2 * 3);
    assert.equal(rawRgb[1], 40);
    assert.equal(rawRgb[2], 200);
  }
});

// ============================================================================
// 3. external-zip export avoids Base64 round-trips (no FileReader, no atob)
// ============================================================================

test('renderOffscreenExport external-zip (non-preview) avoids FileReader and atob while preserving band order', async () => {
  const tg = makeMultiBandTextGrid(24);
  const analysis = makeFakeAnalysis(24);

  let fileReaderCalls = 0;
  let atobCalls = 0;
  const encodeCalls = [];

  const bridge = {
    async sliceTextGrid(inputTg) {
      return inputTg;
    },
    async renderSpectrogramRgba(_sessionId, segs) {
      const t0 = segs[0]?.t0 ?? 0;
      const marker = Math.round(t0 * 10) % 255;
      const rgba = new Uint8ClampedArray([
        marker, 0, 0, 255,
        marker, 0, 0, 255,
        marker, 0, 0, 255,
        marker, 0, 0, 255
      ]);
      return { width: 2, height: 2, rgba };
    },
    async computeBandContours() {
      throw new Error('unexpected computeBandContours');
    }
  };

  const result = await withMockBrowserEnv(
    {
      canvasFactory: () =>
        makeFakeCanvas({
          useToBlob: true,
          onEncode: (kind) => encodeCalls.push(kind)
        }),
      onFileReader: () => fileReaderCalls++,
      onAtob: () => atobCalls++
    },
    () =>
      renderOffscreenExport({
        bridge,
        tg,
        filename: 'zip_fig.TextGrid',
        hasAudio: true,
        audioBuffer: null,
        audioOffset: 0,
        analysis,
        maxFreq: 5000,
        tierOrder: [0],
        tierIndices: [0],
        selection: null,
        playRange: null,
        viewDomain: null,
        uiScaleMode: 'linear',
        uiWrapMode: 'auto',
        uiWidthAutoFit: false,
        uiTargetWidth: 460,
        stageWidth: 460,
        bwPrintMode: false,
        prefs: {
          ...DEFAULT_EXPORT_PREFS,
          format: 'svg',
          specMode: 'external-zip',
          widthPreset: 'single-col',
          showWaveform: false,
          showSpectrogram: true,
          showPitch: false,
          showFormants: false,
          svgFontMode: 'compat',
          legendMode: 'off'
        },
        previewMode: false
      })
  );

  const specBands = result.layout.bands.filter((b) => b.specH > 0);
  assert.ok(specBands.length >= 6);
  assert.equal(fileReaderCalls, 0, 'external-zip must not call FileReader (blobToDataUrl)');
  assert.equal(atobCalls, 0, 'external-zip must not call atob (dataUrlToUint8Array)');
  assert.ok(encodeCalls.every((k) => k === 'toBlob'));
  assert.equal(result.externalAssets.length, specBands.length);

  for (let i = 0; i < specBands.length; i++) {
    const band = specBands[i];
    const asset = result.externalAssets[i];
    assert.equal(asset.name, `zip_fig_spec_band${band.bandIndex + 1}.png`);
    const expectedMarker = Math.round((band.linearSegs[0]?.t0 ?? 0) * 10) % 255;
    assert.equal(Buffer.from(asset.data).toString('utf8'), `ASYNC_PNG_${expectedMarker}`);
  }
});

// ============================================================================
// 4. Backward compatibility: previewMode and embed-defs still emit data URLs
// ============================================================================

test('renderOffscreenExport preserves data URLs for external-zip previewMode and embed-defs', async () => {
  const tg = makeMultiBandTextGrid(6);
  const analysis = makeFakeAnalysis(6);

  const bridge = {
    async sliceTextGrid(inputTg) {
      return inputTg;
    },
    async renderSpectrogramRgba() {
      return {
        width: 2,
        height: 2,
        rgba: new Uint8ClampedArray([55, 10, 20, 255, 55, 10, 20, 255, 55, 10, 20, 255, 55, 10, 20, 255])
      };
    }
  };

  const baseInput = {
    bridge,
    tg,
    filename: 'preview_test.TextGrid',
    hasAudio: true,
    audioBuffer: null,
    audioOffset: 0,
    analysis,
    maxFreq: 5000,
    tierOrder: [0],
    tierIndices: [0],
    selection: null,
    playRange: null,
    viewDomain: null,
    uiScaleMode: 'linear',
    uiWrapMode: 'auto',
    uiWidthAutoFit: false,
    uiTargetWidth: 460,
    stageWidth: 460,
    bwPrintMode: false
  };

  const previewZip = await withMockBrowserEnv(
    { canvasFactory: () => makeFakeCanvas({ useToBlob: true }) },
    () =>
      renderOffscreenExport({
        ...baseInput,
        prefs: {
          ...DEFAULT_EXPORT_PREFS,
          format: 'svg',
          specMode: 'external-zip',
          widthPreset: 'single-col',
          showWaveform: false,
          showSpectrogram: true,
          showPitch: false,
          showFormants: false,
          svgFontMode: 'compat',
          legendMode: 'off'
        },
        previewMode: true
      })
  );
  assert.ok(previewZip.svgMarkup.includes('data:image/png;base64,'), 'external-zip preview must embed PNG data URLs');
  assert.ok(!previewZip.svgMarkup.includes('tgrid-rgba://'), 'preview must never leak synthetic raw tokens');

  const embedDefs = await withMockBrowserEnv(
    { canvasFactory: () => makeFakeCanvas({ useToBlob: true }) },
    () =>
      renderOffscreenExport({
        ...baseInput,
        prefs: {
          ...DEFAULT_EXPORT_PREFS,
          format: 'svg',
          specMode: 'embed-defs',
          widthPreset: 'single-col',
          showWaveform: false,
          showSpectrogram: true,
          showPitch: false,
          showFormants: false,
          svgFontMode: 'compat',
          legendMode: 'off'
        },
        previewMode: false
      })
  );
  assert.ok(embedDefs.svgMarkup.includes('data:image/png;base64,'), 'embed-defs must embed PNG data URLs');
});

// ============================================================================
// 5. Pixel & /FlateDecode stream parity: rawImages vs data-URL fallback
// ============================================================================

test('buildHybridVectorPdfFromSvg with rawImages produces identical /FlateDecode streams as data-URL fallback for RGB, grayscale, and alpha', async () => {
  const cases = [
    {
      name: 'RGB opaque spectrogram',
      width: 4,
      height: 3,
      expectedColorSpace: '/DeviceRGB',
      expectedSMask: false,
      rgba: new Uint8ClampedArray([
        255, 10, 20, 255, 120, 200, 30, 255, 10, 40, 250, 255, 80, 90, 100, 255,
        240, 20, 30, 255, 110, 190, 40, 255, 20, 50, 240, 255, 70, 80, 110, 255,
        230, 30, 40, 255, 100, 180, 50, 255, 30, 60, 230, 255, 60, 70, 120, 255
      ])
    },
    {
      name: 'Grayscale opaque spectrogram',
      width: 4,
      height: 3,
      expectedColorSpace: '/DeviceGray',
      expectedSMask: false,
      rgba: new Uint8ClampedArray([
        10, 10, 10, 255, 50, 50, 50, 255, 128, 128, 128, 255, 240, 240, 240, 255,
        20, 20, 20, 255, 60, 60, 60, 255, 140, 140, 140, 255, 250, 250, 250, 255,
        30, 30, 30, 255, 70, 70, 70, 255, 150, 150, 150, 255, 255, 255, 255, 255
      ])
    },
    {
      name: 'RGB with alpha (/SMask)',
      width: 2,
      height: 2,
      expectedColorSpace: '/DeviceRGB',
      expectedSMask: true,
      rgba: new Uint8ClampedArray([
        200, 50, 10, 255, 100, 150, 200, 128,
        50, 100, 150, 64, 0, 0, 0, 0
      ])
    }
  ];

  for (const tc of cases) {
    const makeSvg = (href) => {
      const svg = new FakeSvgElement('svg');
      svg.setAttribute('width', '200');
      svg.setAttribute('height', '100');
      svg.setAttribute('viewBox', '0 0 200 100');
      const img = new FakeSvgElement('image');
      img.setAttribute('href', href);
      img.setAttribute('x', '10');
      img.setAttribute('y', '10');
      img.setAttribute('width', '180');
      img.setAttribute('height', '80');
      svg.appendChild(img);
      return svg;
    };

    const rawToken = 'tgrid-rgba://band-0';
    const dataUrl = 'data:image/png;base64,FAKE_PAYLOAD';
    const rawImages = new Map([[rawToken, { width: tc.width, height: tc.height, rgba: tc.rgba }]]);
    const decodedImages = new Map([[dataUrl, { width: tc.width, height: tc.height, rgba: tc.rgba }]]);

    let rawImageLoads = 0;
    const pdfRaw = await withMockBrowserEnv(
      {
        canvasFactory: () => makeFakeCanvas(),
        onImageLoad: () => rawImageLoads++
      },
      () => buildHybridVectorPdfFromSvg(makeSvg(rawToken), 200, 100, { rawImages })
    );
    assert.equal(rawImageLoads, 0, `${tc.name}: rawImages path must not call decodeImageUrlToCanvas`);

    let fallbackImageLoads = 0;
    const pdfFallback = await withMockBrowserEnv(
      {
        canvasFactory: () => makeFakeCanvas(),
        decodedImages,
        onImageLoad: () => fallbackImageLoads++
      },
      () => exportPdfFromSvg(makeSvg(dataUrl), { pageWidthPt: 200, pageHeightPt: 100 })
    );
    assert.equal(fallbackImageLoads, 1, `${tc.name}: fallback path must decode data URL via Image`);

    const rawStreams = extractPdfImageStreams(pdfRaw);
    const fallbackStreams = extractPdfImageStreams(pdfFallback.bytes);
    assert.equal(rawStreams.length, fallbackStreams.length, `${tc.name}: same number of Image XObjects`);
    assert.equal(rawStreams.length, tc.expectedSMask ? 2 : 1);

    for (let i = 0; i < rawStreams.length; i++) {
      assert.equal(rawStreams[i].width, fallbackStreams[i].width);
      assert.equal(rawStreams[i].height, fallbackStreams[i].height);
      assert.equal(rawStreams[i].colorSpace, fallbackStreams[i].colorSpace);
      assert.deepEqual(
        rawStreams[i].compressed,
        fallbackStreams[i].compressed,
        `${tc.name}: /FlateDecode stream #${i} must be byte-identical`
      );
      assert.deepEqual(
        unzlibSync(rawStreams[i].compressed),
        unzlibSync(fallbackStreams[i].compressed),
        `${tc.name}: decompressed pixels #${i} must be identical`
      );
    }

    // Main image XObject is last when SMask is allocated first
    const mainImg = rawStreams[rawStreams.length - 1];
    assert.equal(mainImg.colorSpace, tc.expectedColorSpace);
    assert.equal(mainImg.hasSMask, tc.expectedSMask);
  }
});

// ============================================================================
// 6. Structural regression checks
// ============================================================================

test('pdfWriter.ts uses async fflate zlib with sync fallback and exporter.ts clears rawImages in finally', async () => {
  const pdfWriterSrc = await fs.readFile(path.resolve(__dirname, '../src/utils/pdfWriter.ts'), 'utf8');
  const exporterSrc = await fs.readFile(path.resolve(__dirname, '../src/render/exporter.ts'), 'utf8');

  assert.ok(
    pdfWriterSrc.includes("import { zlib, zlibSync } from 'fflate'"),
    'pdfWriter.ts must import async zlib alongside zlibSync from fflate'
  );
  assert.ok(
    pdfWriterSrc.includes('zlib(data, { level: 6 }'),
    'deflateZlib must invoke asynchronous fflate.zlib'
  );
  assert.ok(
    exporterSrc.includes('rawImages?.clear()'),
    'renderOffscreenPdfBlob must release rawImages references after buildHybridVectorPdfFromSvg completes'
  );
});
