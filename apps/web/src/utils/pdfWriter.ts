/**
 * Zero-dependency, spec-compliant single-page PDF 1.4 writer supporting:
 * 1. `buildSinglePageJpegPdf` — synchronous JPEG-wrapped PDF (backwards-compatible for Poster Studio).
 * 2. `buildPdfFromCanvas` — lossless `/FlateDecode` RGB/Grayscale canvas PDF (zero JPEG mosquito noise).
 * 3. `buildHybridVectorPdfFromSvg` — true publication-grade hybrid vector PDF:
 *    - Genuine PDF vector paths (`re`, `m`, `l`, `c`, `S`, `f`, `W n`, `w`, `d`, `RG`/`rg`, `q`/`Q`, `cm`)
 *      for `<rect>`, `<line>`, `<polyline>`, `<polygon>`, `<path>`, `<circle>`, `<ellipse>`, `<g>`, `<clipPath>`.
 *    - Native PDF Type 1 colored tiling patterns (`/PatternType 1`) for `<pattern>` fills (B&W hatches/dots/gaps).
 *    - Lossless `/FlateDecode` RGB/Grayscale (+ `/SMask`) Image XObjects for embedded `<image>` / `<use>` spectrograms.
 *    - Selectable PDF Type 1 Standard-14 vector text (`BT ... Tj ET`) for pure ASCII labels/ticks,
 *      paired with high-DPI (600 DPI default) lossless `/FlateDecode` + `/SMask` browser-shaped glyphs
 *      for CJK, SIL OFL IPA, diacritics, and OpenType Chao 5-level tone contours (zero mojibake).
 */

export interface SinglePagePdfInput {
  /** Raw JPEG bytes (baseline RGB, SOI 0xFF 0xD8 .. EOI 0xFF 0xD9). */
  jpegBytes: Uint8Array;
  /** Pixel width of the JPEG image. */
  pixelWidth: number;
  /** Pixel height of the JPEG image. */
  pixelHeight: number;
  /** Physical PDF page width in PostScript points (1 pt = 1/72 inch). */
  pageWidthPt: number;
  /** Physical PDF page height in PostScript points (1 pt = 1/72 inch). */
  pageHeightPt: number;
  /** Optional PDF document title (supports full Unicode via UTF-16BE BOM). */
  title?: string;
}

export interface PdfCanvasOptions {
  /** Optional PDF document title. */
  title?: string;
  /** Optional PDF document subject. */
  subject?: string;
  /** Background color used to composite semi-transparent canvas pixels (default '#FFFFFF'). */
  backgroundColor?: string;
  /** Force grayscale output when true; otherwise auto-detects pure grayscale canvases. */
  grayscale?: boolean;
}

export interface HybridPdfOptions {
  /** Optional PDF document title. */
  title?: string;
  /** Optional PDF document subject. */
  subject?: string;
  /** Target DPI for non-ASCII (IPA/CJK) glyph rendering (default 600). */
  dpi?: number;
  /** Optional creator metadata string. */
  creator?: string;
}

const ASCII_ENC = new TextEncoder();

function encodeAscii(str: string): Uint8Array {
  return ASCII_ENC.encode(str);
}

/** Encode arbitrary Unicode string as a PDF UTF-16BE hex string (<FEFF...>). */
function encodePdfUnicodeHex(str: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < str.length; i++) {
    hex += str.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  }
  return `<${hex}>`;
}

function formatPdfDate(d: Date): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const tzOffsetMin = -d.getTimezoneOffset();
  const sign = tzOffsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(tzOffsetMin);
  const tzH = pad2(Math.floor(absMin / 60));
  const tzM = pad2(absMin % 60);
  return (
    `D:${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` +
    `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}${sign}${tzH}'${tzM}'`
  );
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-6) return '0';
  const s = n.toFixed(4).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  return s === '-0' ? '0' : s;
}

// ---------------------------------------------------------------------------
// RFC 1950 Zlib Compression (CompressionStream('deflate') + stored fallback)
// ---------------------------------------------------------------------------

function adler32(data: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  const MOD = 65521;
  const len = data.length;
  let i = 0;
  while (i < len) {
    const end = Math.min(len, i + 5552);
    for (; i < end; i++) {
      s1 += data[i];
      s2 += s1;
    }
    s1 %= MOD;
    s2 %= MOD;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function zlibStoreFallback(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(data.length / maxBlock));
  const out = new Uint8Array(2 + data.length + blockCount * 5 + 4);
  // RFC 1950 header: CMF=0x78 (deflate, 32K window), FLG=0x01 (check bits)
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let srcPos = 0;
  for (let b = 0; b < blockCount; b++) {
    const isFinal = b === blockCount - 1 ? 1 : 0;
    const len = Math.min(maxBlock, data.length - srcPos);
    const nlen = (~len) & 0xffff;
    out[pos++] = isFinal;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(data.subarray(srcPos, srcPos + len), pos);
      pos += len;
      srcPos += len;
    }
  }
  const sum = adler32(data);
  out[pos++] = (sum >>> 24) & 0xff;
  out[pos++] = (sum >>> 16) & 0xff;
  out[pos++] = (sum >>> 8) & 0xff;
  out[pos++] = sum & 0xff;
  return out;
}

async function deflateZlib(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate');
      const writer = cs.writable.getWriter();
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      const writePromise = writer.write(copy).then(() => writer.close());
      const reader = cs.readable.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      await writePromise;
      if (total >= 6) {
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        // Validate RFC 1950 zlib header
        if ((merged[0] & 0x0f) === 8 && (merged[0] * 256 + merged[1]) % 31 === 0) {
          return merged;
        }
      }
    } catch {
      // Fall back to pure-TS stored-block zlib
    }
  }
  return zlibStoreFallback(data);
}

// ---------------------------------------------------------------------------
// 1. Synchronous JPEG Single-Page PDF Writer (Backwards-Compatible)
// ---------------------------------------------------------------------------

/**
 * Build a valid single-page PDF 1.4 binary buffer from a JPEG image and exact page pt dimensions.
 */
export function buildSinglePageJpegPdf(input: SinglePagePdfInput): Uint8Array<ArrayBuffer> {
  const { jpegBytes, pixelWidth, pixelHeight } = input;
  if (!jpegBytes || jpegBytes.length < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    throw new Error('无效的 JPEG 图像数据，无法封装为 PDF');
  }
  const wPt = Math.max(1, Number.isFinite(input.pageWidthPt) ? input.pageWidthPt : 595.28);
  const hPt = Math.max(1, Number.isFinite(input.pageHeightPt) ? input.pageHeightPt : 841.89);
  const pxW = Math.max(1, Math.round(pixelWidth));
  const pxH = Math.max(1, Math.round(pixelHeight));

  const wStr = wPt.toFixed(2);
  const hStr = hPt.toFixed(2);

  const chunks: Uint8Array[] = [];
  let offset = 0;

  const push = (buf: Uint8Array) => {
    chunks.push(buf);
    offset += buf.length;
  };
  const pushStr = (s: string) => push(encodeAscii(s));

  pushStr('%PDF-1.4\n%');
  push(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const objOffsets: number[] = [0];

  // 1: Catalog
  objOffsets.push(offset);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2: Pages
  objOffsets.push(offset);
  pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  // 3: Page
  objOffsets.push(offset);
  pushStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wStr} ${hStr}] /CropBox [0 0 ${wStr} ${hStr}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> /ProcSet [/PDF /ImageC] >> /Contents 5 0 R >>\nendobj\n`
  );

  // 4: Image XObject (/DCTDecode raw JPEG bytes)
  objOffsets.push(offset);
  pushStr(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  push(jpegBytes);
  pushStr('\nendstream\nendobj\n');

  // 5: Page Content Stream
  const contentStream = `q\n${wStr} 0 0 ${hStr} 0 0 cm\n/Im0 Do\nQ\n`;
  const contentBytes = encodeAscii(contentStream);
  objOffsets.push(offset);
  pushStr(`5 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
  push(contentBytes);
  pushStr('endstream\nendobj\n');

  // 6: Document Info Dictionary
  const titleHex = encodePdfUnicodeHex(input.title || 'T·Grid Poster');
  const creatorHex = encodePdfUnicodeHex('T·Grid - TextGrid Editor');
  const dateStr = formatPdfDate(new Date());
  objOffsets.push(offset);
  pushStr(
    `6 0 obj\n<< /Title ${titleHex} /Creator ${creatorHex} /Producer (T-Grid Direct PDF Writer) /CreationDate (${dateStr}) >>\nendobj\n`
  );

  const xrefOffset = offset;
  const objCount = objOffsets.length;
  pushStr(`xref\n0 ${objCount}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < objCount; i++) {
    pushStr(`${String(objOffsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  pushStr(
    `trailer\n<< /Size ${objCount} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. Lossless /FlateDecode Canvas PDF Writer
// ---------------------------------------------------------------------------

/**
 * Build a lossless single-page PDF 1.4 buffer from an HTMLCanvasElement using `/FlateDecode`
 * RGB or Grayscale Image XObject (eliminating JPEG mosquito artifacts on thin lines & text).
 */
export async function buildPdfFromCanvas(
  canvas: HTMLCanvasElement,
  pageWidthPt: number,
  pageHeightPt: number,
  options?: PdfCanvasOptions
): Promise<Uint8Array<ArrayBuffer>> {
  const pxW = Math.max(1, Math.round(canvas.width));
  const pxH = Math.max(1, Math.round(canvas.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法读取画布像素上下文以生成 PDF');
  }

  const rgba = ctx.getImageData(0, 0, pxW, pxH).data;
  const bg = parseCssColor(options?.backgroundColor || '#FFFFFF') ?? { r: 1, g: 1, b: 1, a: 1 };
  const bgR = Math.round(bg.r * 255);
  const bgG = Math.round(bg.g * 255);
  const bgB = Math.round(bg.b * 255);

  const pixelCount = pxW * pxH;
  let isGray = Boolean(options?.grayscale);
  if (!isGray) {
    isGray = true;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) {
        isGray = false;
        break;
      }
    }
  }

  let rawBytes: Uint8Array;
  if (isGray) {
    rawBytes = new Uint8Array(pixelCount);
    for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
      const a = rgba[i + 3];
      const r = a === 255 ? rgba[i] : Math.round((rgba[i] * a + bgR * (255 - a)) / 255);
      const g = a === 255 ? rgba[i + 1] : Math.round((rgba[i + 1] * a + bgG * (255 - a)) / 255);
      const b = a === 255 ? rgba[i + 2] : Math.round((rgba[i + 2] * a + bgB * (255 - a)) / 255);
      rawBytes[p] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    }
  } else {
    rawBytes = new Uint8Array(pixelCount * 3);
    for (let p = 0, i = 0, o = 0; p < pixelCount; p++, i += 4, o += 3) {
      const a = rgba[i + 3];
      if (a === 255) {
        rawBytes[o] = rgba[i];
        rawBytes[o + 1] = rgba[i + 1];
        rawBytes[o + 2] = rgba[i + 2];
      } else {
        rawBytes[o] = Math.round((rgba[i] * a + bgR * (255 - a)) / 255);
        rawBytes[o + 1] = Math.round((rgba[i + 1] * a + bgG * (255 - a)) / 255);
        rawBytes[o + 2] = Math.round((rgba[i + 2] * a + bgB * (255 - a)) / 255);
      }
    }
  }

  const compressed = await deflateZlib(rawBytes);
  const wPt = Math.max(1, Number.isFinite(pageWidthPt) ? pageWidthPt : 595.28);
  const hPt = Math.max(1, Number.isFinite(pageHeightPt) ? pageHeightPt : 841.89);
  const wStr = wPt.toFixed(2);
  const hStr = hPt.toFixed(2);

  const chunks: Uint8Array[] = [];
  let offset = 0;
  const push = (buf: Uint8Array) => {
    chunks.push(buf);
    offset += buf.length;
  };
  const pushStr = (s: string) => push(encodeAscii(s));

  pushStr('%PDF-1.4\n%');
  push(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const objOffsets: number[] = [0];

  // 1: Catalog
  objOffsets.push(offset);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2: Pages
  objOffsets.push(offset);
  pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  // 3: Page
  objOffsets.push(offset);
  pushStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wStr} ${hStr}] /CropBox [0 0 ${wStr} ${hStr}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> /ProcSet [/PDF ${isGray ? '/ImageB' : '/ImageC'}] >> /Contents 5 0 R >>\nendobj\n`
  );

  // 4: Lossless /FlateDecode Image XObject
  objOffsets.push(offset);
  pushStr(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} ` +
      `/ColorSpace ${isGray ? '/DeviceGray' : '/DeviceRGB'} /BitsPerComponent 8 ` +
      `/Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`
  );
  push(compressed);
  pushStr('\nendstream\nendobj\n');

  // 5: Page Content Stream
  const contentBytes = encodeAscii(`q\n${wStr} 0 0 ${hStr} 0 0 cm\n/Im0 Do\nQ\n`);
  objOffsets.push(offset);
  pushStr(`5 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
  push(contentBytes);
  pushStr('endstream\nendobj\n');

  // 6: Info Dictionary
  const titleHex = encodePdfUnicodeHex(options?.title || 'T·Grid Acoustic Figure');
  const subjectPart = options?.subject ? ` /Subject ${encodePdfUnicodeHex(options.subject)}` : '';
  const creatorHex = encodePdfUnicodeHex('T·Grid - TextGrid Editor');
  const dateStr = formatPdfDate(new Date());
  objOffsets.push(offset);
  pushStr(
    `6 0 obj\n<< /Title ${titleHex}${subjectPart} /Creator ${creatorHex} /Producer (T-Grid Lossless PDF Writer) /CreationDate (${dateStr}) >>\nendobj\n`
  );

  const xrefOffset = offset;
  const objCount = objOffsets.length;
  pushStr(`xref\n0 ${objCount}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < objCount; i++) {
    pushStr(`${String(objOffsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${objCount} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Hybrid Vector PDF Writer from SVGSVGElement
// ---------------------------------------------------------------------------

interface RgbaColor {
  r: number; // 0..1
  g: number; // 0..1
  b: number; // 0..1
  a: number; // 0..1
}

type Mat6 = [number, number, number, number, number, number];

const NAMED_COLORS: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  navy: [0, 0, 128],
  yellow: [255, 255, 0],
  orange: [255, 165, 0],
  purple: [128, 0, 128],
  teal: [0, 128, 128],
  maroon: [128, 0, 0],
  cyan: [0, 255, 255],
  magenta: [255, 0, 255]
};

function parseCssColor(raw: string | null | undefined): RgbaColor | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s || s === 'none' || s === 'transparent') return null;
  const lower = s.toLowerCase();
  if (lower in NAMED_COLORS) {
    const [r, g, b] = NAMED_COLORS[lower];
    return { r: r / 255, g: g / 255, b: b / 255, a: 1 };
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (hex3) {
    const h = hex3[1];
    return {
      r: parseInt(h[0] + h[0], 16) / 255,
      g: parseInt(h[1] + h[1], 16) / 255,
      b: parseInt(h[2] + h[2], 16) / 255,
      a: 1
    };
  }
  const hex6 = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
  if (hex6) {
    const h = hex6[1];
    const aHex = hex6[2];
    return {
      r: parseInt(h.slice(0, 2), 16) / 255,
      g: parseInt(h.slice(2, 4), 16) / 255,
      b: parseInt(h.slice(4, 6), 16) / 255,
      a: aHex ? parseInt(aHex, 16) / 255 : 1
    };
  }
  const rgb = /^rgba?\(\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
  if (rgb) {
    const ch = (tok: string) =>
      tok.endsWith('%') ? Math.max(0, Math.min(1, parseFloat(tok) / 100)) : Math.max(0, Math.min(1, parseFloat(tok) / 255));
    const aTok = rgb[4];
    const a = aTok
      ? aTok.endsWith('%')
        ? Math.max(0, Math.min(1, parseFloat(aTok) / 100))
        : Math.max(0, Math.min(1, parseFloat(aTok)))
      : 1;
    return { r: ch(rgb[1]), g: ch(rgb[2]), b: ch(rgb[3]), a };
  }
  return null;
}

function extractUrlId(val: string | null | undefined): string | null {
  if (!val) return null;
  const m = /url\(\s*['"]?#([^)'"]+)['"]?\s*\)/.exec(val.trim());
  return m ? m[1] : null;
}

function matMul(m2: Mat6, m1: Mat6): Mat6 {
  return [
    m2[0] * m1[0] + m2[2] * m1[1],
    m2[1] * m1[0] + m2[3] * m1[1],
    m2[0] * m1[2] + m2[2] * m1[3],
    m2[1] * m1[2] + m2[3] * m1[3],
    m2[0] * m1[4] + m2[2] * m1[5] + m2[4],
    m2[1] * m1[4] + m2[3] * m1[5] + m2[5]
  ];
}

function parseSvgTransform(raw: string | null | undefined): Mat6 | null {
  if (!raw || !raw.trim()) return null;
  let m: Mat6 = [1, 0, 0, 1, 0, 0];
  let matched = false;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const fn = match[1].toLowerCase();
    const nums = (match[2].match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number);
    let step: Mat6 | null = null;
    if (fn === 'translate' && nums.length >= 1) {
      step = [1, 0, 0, 1, nums[0], nums[1] ?? 0];
    } else if (fn === 'scale' && nums.length >= 1) {
      step = [nums[0], 0, 0, nums[1] ?? nums[0], 0, 0];
    } else if (fn === 'rotate' && nums.length >= 1) {
      const rad = (nums[0] * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot: Mat6 = [cos, sin, -sin, cos, 0, 0];
      if (nums.length >= 3) {
        const cx = nums[1];
        const cy = nums[2];
        step = matMul([1, 0, 0, 1, cx, cy], matMul(rot, [1, 0, 0, 1, -cx, -cy]));
      } else {
        step = rot;
      }
    } else if (fn === 'skewx' && nums.length >= 1) {
      step = [1, 0, Math.tan((nums[0] * Math.PI) / 180), 1, 0, 0];
    } else if (fn === 'skewy' && nums.length >= 1) {
      step = [1, Math.tan((nums[0] * Math.PI) / 180), 0, 1, 0, 0];
    } else if (fn === 'matrix' && nums.length >= 6) {
      step = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    }
    if (step) {
      m = matMul(m, step);
      matched = true;
    }
  }
  return matched ? m : null;
}

function parseInlineStyle(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  const styleAttr = el.getAttribute('style');
  if (!styleAttr) return out;
  for (const part of styleAttr.split(';')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim().toLowerCase();
    const v = part.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function getSvgProp(el: Element, styleMap: Record<string, string>, name: string): string | null {
  if (name in styleMap) return styleMap[name];
  const attr = el.getAttribute(name);
  return attr !== null ? attr : null;
}

function numAttr(el: Element, name: string, fallback = 0): number {
  const raw = el.getAttribute(name);
  if (raw === null || raw === '') return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

function parseSvgFontSize(raw: string | null | undefined, parentFontSize: number): number {
  if (!raw) return parentFontSize;
  const s = raw.trim().toLowerCase();
  const val = parseFloat(s);
  if (!Number.isFinite(val) || val <= 0) return parentFontSize;
  if (s.endsWith('em')) return Math.max(1, val * parentFontSize);
  if (s.endsWith('%')) return Math.max(1, (val / 100) * parentFontSize);
  if (s.endsWith('pt')) return Math.max(1, val * (4 / 3));
  return Math.max(1, val);
}

function parseSvgDy(raw: string | null | undefined, fontSize: number): number {
  if (!raw) return 0;
  const firstToken = raw.trim().split(/[\s,]+/)[0];
  if (!firstToken) return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(em|ex|px|pt|%)?$/i.exec(firstToken);
  if (!match) return 0;
  const val = parseFloat(match[1]);
  if (!Number.isFinite(val)) return 0;
  const unit = (match[2] || '').toLowerCase();
  if (unit === 'em') return val * fontSize;
  if (unit === 'ex') return val * fontSize * 0.5;
  if (unit === 'pt') return val * (4 / 3);
  if (unit === '%') return (val / 100) * fontSize;
  return val;
}

interface InheritedSvgStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeLinecap: string;
  strokeLinejoin: string;
  strokeDasharray: string;
  fillRule: string;
  opacity: number;
  fillOpacity: number;
  strokeOpacity: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  textAnchor: string;
  dominantBaseline: string;
}

const DEFAULT_SVG_STYLE: InheritedSvgStyle = {
  fill: '#000000',
  stroke: 'none',
  strokeWidth: 1,
  strokeLinecap: 'butt',
  strokeLinejoin: 'miter',
  strokeDasharray: 'none',
  fillRule: 'nonzero',
  opacity: 1,
  fillOpacity: 1,
  strokeOpacity: 1,
  fontFamily: 'Helvetica, Arial, sans-serif',
  fontSize: 12,
  fontWeight: 'normal',
  fontStyle: 'normal',
  textAnchor: 'start',
  dominantBaseline: 'alphabetic'
};

function resolveInheritedStyle(el: Element, parent: InheritedSvgStyle): InheritedSvgStyle {
  const st = parseInlineStyle(el);
  const fill = getSvgProp(el, st, 'fill') ?? parent.fill;
  const stroke = getSvgProp(el, st, 'stroke') ?? parent.stroke;
  const swRaw = getSvgProp(el, st, 'stroke-width');
  const strokeWidth = swRaw !== null ? Math.max(0, parseFloat(swRaw) || 0) : parent.strokeWidth;
  const strokeLinecap = getSvgProp(el, st, 'stroke-linecap') ?? parent.strokeLinecap;
  const strokeLinejoin = getSvgProp(el, st, 'stroke-linejoin') ?? parent.strokeLinejoin;
  const strokeDasharray = getSvgProp(el, st, 'stroke-dasharray') ?? parent.strokeDasharray;
  const fillRule = getSvgProp(el, st, 'fill-rule') ?? parent.fillRule;
  const opRaw = getSvgProp(el, st, 'opacity');
  const ownOp = opRaw !== null ? Math.max(0, Math.min(1, parseFloat(opRaw))) : 1;
  const opacity = Number.isFinite(ownOp) ? parent.opacity * ownOp : parent.opacity;
  const foRaw = getSvgProp(el, st, 'fill-opacity');
  const fillOpacity =
    foRaw !== null && Number.isFinite(parseFloat(foRaw))
      ? Math.max(0, Math.min(1, parseFloat(foRaw)))
      : parent.fillOpacity;
  const soRaw = getSvgProp(el, st, 'stroke-opacity');
  const strokeOpacity =
    soRaw !== null && Number.isFinite(parseFloat(soRaw))
      ? Math.max(0, Math.min(1, parseFloat(soRaw)))
      : parent.strokeOpacity;
  const fontFamily = getSvgProp(el, st, 'font-family') ?? parent.fontFamily;
  const fsRaw = getSvgProp(el, st, 'font-size');
  const fontSize = parseSvgFontSize(fsRaw, parent.fontSize);
  const fontWeight = getSvgProp(el, st, 'font-weight') ?? parent.fontWeight;
  const fontStyle = getSvgProp(el, st, 'font-style') ?? parent.fontStyle;
  const textAnchor = getSvgProp(el, st, 'text-anchor') ?? parent.textAnchor;
  const dominantBaseline = getSvgProp(el, st, 'dominant-baseline') ?? parent.dominantBaseline;

  return {
    fill,
    stroke,
    strokeWidth,
    strokeLinecap,
    strokeLinejoin,
    strokeDasharray,
    fillRule,
    opacity,
    fillOpacity,
    strokeOpacity,
    fontFamily,
    fontSize,
    fontWeight,
    fontStyle,
    textAnchor,
    dominantBaseline
  };
}

// ---------------------------------------------------------------------------
// SVG Path `d` -> PDF Operators (M/L/H/V/C/S/Q/T/A/Z)
// ---------------------------------------------------------------------------

interface PathResult {
  ops: string;
  hasPath: boolean;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

function arcToCubicSegments(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phiDeg: number,
  largeArc: number,
  sweep: number,
  x2: number,
  y2: number
): Array<[number, number, number, number, number, number]> {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-6 || ry < 1e-6 || (Math.abs(x1 - x2) < 1e-6 && Math.abs(y1 - y2) < 1e-6)) {
    return [[x1, y1, x2, y2, x2, y2]];
  }
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  const lambda = x1p2 / rx2 + y1p2 / ry2;
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const rxSq = rx * rx;
  const rySq = ry * ry;
  const num = Math.max(0, rxSq * rySq - rxSq * y1p2 - rySq * x1p2);
  const den = rxSq * y1p2 + rySq * x1p2;
  const sign = largeArc === sweep ? -1 : 1;
  const coef = den > 1e-12 ? sign * Math.sqrt(num / den) : 0;
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const mag = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const cosA = Math.max(-1, Math.min(1, mag > 1e-12 ? dot / mag : 1));
    const ang = Math.acos(cosA);
    return ux * vy - uy * vx < 0 ? -ang : ang;
  };

  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta1 = vecAngle(1, 0, ux, uy);
  let dTheta = vecAngle(ux, uy, vx, vy);
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  else if (sweep && dTheta < 0) dTheta += Math.PI * 2;

  const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2)));
  const delta = dTheta / segs;
  const t = (4 / 3) * Math.tan(delta / 4);
  const out: Array<[number, number, number, number, number, number]> = [];

  for (let i = 0; i < segs; i++) {
    const a1 = theta1 + i * delta;
    const a2 = a1 + delta;
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);

    const p1x = cos1 - t * sin1;
    const p1y = sin1 + t * cos1;
    const p2x = cos2 + t * sin2;
    const p2y = sin2 - t * cos2;

    const mapPt = (px: number, py: number): [number, number] => [
      cosPhi * rx * px - sinPhi * ry * py + cx,
      sinPhi * rx * px + cosPhi * ry * py + cy
    ];
    const [c1x, c1y] = mapPt(p1x, p1y);
    const [c2x, c2y] = mapPt(p2x, p2y);
    const [ex, ey] = i === segs - 1 ? [x2, y2] : mapPt(cos2, sin2);
    out.push([c1x, c1y, c2x, c2y, ex, ey]);
  }
  return out;
}

function svgPathToPdfOps(d: string): PathResult {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const track = (x: number, y: number) => {
    if (x < bbox.minX) bbox.minX = x;
    if (y < bbox.minY) bbox.minY = y;
    if (x > bbox.maxX) bbox.maxX = x;
    if (y > bbox.maxY) bbox.maxY = y;
  };
  if (!tokens || tokens.length === 0) {
    return { ops: '', hasPath: false, bbox };
  }

  const parts: string[] = [];
  let idx = 0;
  let cmd = '';
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let lastCmd = '';

  const isCmd = (t: string) => /^[A-Za-z]$/.test(t);
  const nextNum = () => (idx < tokens.length && !isCmd(tokens[idx]) ? parseFloat(tokens[idx++]) : NaN);

  while (idx < tokens.length) {
    if (isCmd(tokens[idx])) {
      cmd = tokens[idx++];
    } else if (!cmd) {
      break;
    }

    if (cmd === 'Z' || cmd === 'z') {
      parts.push('h');
      curX = startX;
      curY = startY;
      lastCmd = cmd;
      cmd = '';
      continue;
    }

    if (cmd === 'M' || cmd === 'm') {
      const x = nextNum();
      const y = nextNum();
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      curX = cmd === 'm' ? curX + x : x;
      curY = cmd === 'm' ? curY + y : y;
      startX = curX;
      startY = curY;
      track(curX, curY);
      parts.push(`${fmtNum(curX)} ${fmtNum(curY)} m`);
      lastCmd = cmd;
      // Subsequent coordinate pairs are implicit lineto
      cmd = cmd === 'm' ? 'l' : 'L';
    } else if (cmd === 'L' || cmd === 'l') {
      const x = nextNum();
      const y = nextNum();
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      curX = cmd === 'l' ? curX + x : x;
      curY = cmd === 'l' ? curY + y : y;
      track(curX, curY);
      parts.push(`${fmtNum(curX)} ${fmtNum(curY)} l`);
      lastCmd = cmd;
    } else if (cmd === 'H' || cmd === 'h') {
      const x = nextNum();
      if (!Number.isFinite(x)) break;
      curX = cmd === 'h' ? curX + x : x;
      track(curX, curY);
      parts.push(`${fmtNum(curX)} ${fmtNum(curY)} l`);
      lastCmd = cmd;
    } else if (cmd === 'V' || cmd === 'v') {
      const y = nextNum();
      if (!Number.isFinite(y)) break;
      curY = cmd === 'v' ? curY + y : y;
      track(curX, curY);
      parts.push(`${fmtNum(curX)} ${fmtNum(curY)} l`);
      lastCmd = cmd;
    } else if (cmd === 'C' || cmd === 'c') {
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (!Number.isFinite(y)) break;
      const ax1 = cmd === 'c' ? curX + x1 : x1;
      const ay1 = cmd === 'c' ? curY + y1 : y1;
      const ax2 = cmd === 'c' ? curX + x2 : x2;
      const ay2 = cmd === 'c' ? curY + y2 : y2;
      const ax = cmd === 'c' ? curX + x : x;
      const ay = cmd === 'c' ? curY + y : y;
      track(ax1, ay1);
      track(ax2, ay2);
      track(ax, ay);
      parts.push(`${fmtNum(ax1)} ${fmtNum(ay1)} ${fmtNum(ax2)} ${fmtNum(ay2)} ${fmtNum(ax)} ${fmtNum(ay)} c`);
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      curX = ax;
      curY = ay;
      lastCmd = cmd;
    } else if (cmd === 'S' || cmd === 's') {
      const x2 = nextNum();
      const y2 = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (!Number.isFinite(y)) break;
      const hasPrev = lastCmd === 'C' || lastCmd === 'c' || lastCmd === 'S' || lastCmd === 's';
      const ax1 = hasPrev ? 2 * curX - lastCtrlX : curX;
      const ay1 = hasPrev ? 2 * curY - lastCtrlY : curY;
      const ax2 = cmd === 's' ? curX + x2 : x2;
      const ay2 = cmd === 's' ? curY + y2 : y2;
      const ax = cmd === 's' ? curX + x : x;
      const ay = cmd === 's' ? curY + y : y;
      track(ax1, ay1);
      track(ax2, ay2);
      track(ax, ay);
      parts.push(`${fmtNum(ax1)} ${fmtNum(ay1)} ${fmtNum(ax2)} ${fmtNum(ay2)} ${fmtNum(ax)} ${fmtNum(ay)} c`);
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      curX = ax;
      curY = ay;
      lastCmd = cmd;
    } else if (cmd === 'Q' || cmd === 'q') {
      const qx = nextNum();
      const qy = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (!Number.isFinite(y)) break;
      const aqx = cmd === 'q' ? curX + qx : qx;
      const aqy = cmd === 'q' ? curY + qy : qy;
      const ax = cmd === 'q' ? curX + x : x;
      const ay = cmd === 'q' ? curY + y : y;
      const c1x = curX + (2 / 3) * (aqx - curX);
      const c1y = curY + (2 / 3) * (aqy - curY);
      const c2x = ax + (2 / 3) * (aqx - ax);
      const c2y = ay + (2 / 3) * (aqy - ay);
      track(aqx, aqy);
      track(ax, ay);
      parts.push(`${fmtNum(c1x)} ${fmtNum(c1y)} ${fmtNum(c2x)} ${fmtNum(c2y)} ${fmtNum(ax)} ${fmtNum(ay)} c`);
      lastCtrlX = aqx;
      lastCtrlY = aqy;
      curX = ax;
      curY = ay;
      lastCmd = cmd;
    } else if (cmd === 'T' || cmd === 't') {
      const x = nextNum();
      const y = nextNum();
      if (!Number.isFinite(y)) break;
      const hasPrev = lastCmd === 'Q' || lastCmd === 'q' || lastCmd === 'T' || lastCmd === 't';
      const aqx = hasPrev ? 2 * curX - lastCtrlX : curX;
      const aqy = hasPrev ? 2 * curY - lastCtrlY : curY;
      const ax = cmd === 't' ? curX + x : x;
      const ay = cmd === 't' ? curY + y : y;
      const c1x = curX + (2 / 3) * (aqx - curX);
      const c1y = curY + (2 / 3) * (aqy - curY);
      const c2x = ax + (2 / 3) * (aqx - ax);
      const c2y = ay + (2 / 3) * (aqy - ay);
      track(aqx, aqy);
      track(ax, ay);
      parts.push(`${fmtNum(c1x)} ${fmtNum(c1y)} ${fmtNum(c2x)} ${fmtNum(c2y)} ${fmtNum(ax)} ${fmtNum(ay)} c`);
      lastCtrlX = aqx;
      lastCtrlY = aqy;
      curX = ax;
      curY = ay;
      lastCmd = cmd;
    } else if (cmd === 'A' || cmd === 'a') {
      const rx = nextNum();
      const ry = nextNum();
      const rot = nextNum();
      const largeArc = nextNum();
      const sweep = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (!Number.isFinite(y)) break;
      const ax = cmd === 'a' ? curX + x : x;
      const ay = cmd === 'a' ? curY + y : y;
      const segs = arcToCubicSegments(curX, curY, rx, ry, rot, largeArc ? 1 : 0, sweep ? 1 : 0, ax, ay);
      for (const [c1x, c1y, c2x, c2y, ex, ey] of segs) {
        track(c1x, c1y);
        track(c2x, c2y);
        track(ex, ey);
        parts.push(`${fmtNum(c1x)} ${fmtNum(c1y)} ${fmtNum(c2x)} ${fmtNum(c2y)} ${fmtNum(ex)} ${fmtNum(ey)} c`);
      }
      curX = ax;
      curY = ay;
      lastCmd = cmd;
    } else {
      break;
    }
  }

  return { ops: parts.join('\n'), hasPath: parts.length > 0, bbox };
}

const KAPPA = 0.5522847498307936;

function roundedRectPdfOps(x: number, y: number, w: number, h: number, rxIn: number, ryIn: number): string {
  const rx = Math.min(w / 2, Math.max(0, rxIn));
  const ry = Math.min(h / 2, Math.max(0, ryIn));
  if (rx <= 1e-4 && ry <= 1e-4) {
    return `${fmtNum(x)} ${fmtNum(y)} ${fmtNum(w)} ${fmtNum(h)} re`;
  }
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  const x1 = x + w;
  const y1 = y + h;
  return [
    `${fmtNum(x + rx)} ${fmtNum(y)} m`,
    `${fmtNum(x1 - rx)} ${fmtNum(y)} l`,
    `${fmtNum(x1 - rx + kx)} ${fmtNum(y)} ${fmtNum(x1)} ${fmtNum(y + ry - ky)} ${fmtNum(x1)} ${fmtNum(y + ry)} c`,
    `${fmtNum(x1)} ${fmtNum(y1 - ry)} l`,
    `${fmtNum(x1)} ${fmtNum(y1 - ry + ky)} ${fmtNum(x1 - rx + kx)} ${fmtNum(y1)} ${fmtNum(x1 - rx)} ${fmtNum(y1)} c`,
    `${fmtNum(x + rx)} ${fmtNum(y1)} l`,
    `${fmtNum(x + rx - kx)} ${fmtNum(y1)} ${fmtNum(x)} ${fmtNum(y1 - ry + ky)} ${fmtNum(x)} ${fmtNum(y1 - ry)} c`,
    `${fmtNum(x)} ${fmtNum(y + ry)} l`,
    `${fmtNum(x)} ${fmtNum(y + ry - ky)} ${fmtNum(x + rx - kx)} ${fmtNum(y)} ${fmtNum(x + rx)} ${fmtNum(y)} c`,
    'h'
  ].join('\n');
}

function ellipsePdfOps(cx: number, cy: number, rx: number, ry: number): string {
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    `${fmtNum(cx + rx)} ${fmtNum(cy)} m`,
    `${fmtNum(cx + rx)} ${fmtNum(cy + ky)} ${fmtNum(cx + kx)} ${fmtNum(cy + ry)} ${fmtNum(cx)} ${fmtNum(cy + ry)} c`,
    `${fmtNum(cx - kx)} ${fmtNum(cy + ry)} ${fmtNum(cx - rx)} ${fmtNum(cy + ky)} ${fmtNum(cx - rx)} ${fmtNum(cy)} c`,
    `${fmtNum(cx - rx)} ${fmtNum(cy - ky)} ${fmtNum(cx - kx)} ${fmtNum(cy - ry)} ${fmtNum(cx)} ${fmtNum(cy - ry)} c`,
    `${fmtNum(cx + kx)} ${fmtNum(cy - ry)} ${fmtNum(cx + rx)} ${fmtNum(cy - ky)} ${fmtNum(cx + rx)} ${fmtNum(cy)} c`,
    'h'
  ].join('\n');
}

function polyPdfOps(pointsAttr: string, close: boolean): PathResult {
  const nums = (pointsAttr.match(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || []).map(Number);
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  if (nums.length < 4) return { ops: '', hasPath: false, bbox };
  const parts: string[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = nums[i];
    const y = nums[i + 1];
    if (x < bbox.minX) bbox.minX = x;
    if (y < bbox.minY) bbox.minY = y;
    if (x > bbox.maxX) bbox.maxX = x;
    if (y > bbox.maxY) bbox.maxY = y;
    parts.push(`${fmtNum(x)} ${fmtNum(y)} ${i === 0 ? 'm' : 'l'}`);
  }
  if (close) parts.push('h');
  return { ops: parts.join('\n'), hasPath: true, bbox };
}

// ---------------------------------------------------------------------------
// Standard 14 Type 1 Font ASCII Widths (1/1000 em, ASCII 0x20..0x7E)
// ---------------------------------------------------------------------------

const HELV_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
];

const TIMES_WIDTHS = [
  250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278,
  500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564, 444,
  921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722,
  556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500,
  333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500,
  500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541
];

type PdfFontKey = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6' | 'F7' | 'F8';

const PDF_STANDARD_FONTS: Record<PdfFontKey, string> = {
  F1: 'Helvetica',
  F2: 'Helvetica-Bold',
  F3: 'Times-Roman',
  F4: 'Times-Bold',
  F5: 'Courier',
  F6: 'Courier-Bold',
  F7: 'Helvetica-Oblique',
  F8: 'Times-Italic'
};

function selectPdfStandardFont(fontFamily: string, fontWeight: string, fontStyle: string): PdfFontKey {
  const families = fontFamily
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
    .filter(Boolean);
  const primary = families[0] || '';
  const genericFallback = families[families.length - 1] || '';

  const isBold = fontWeight === 'bold' || Number(fontWeight) >= 600;
  const isItalic = fontStyle === 'italic' || fontStyle === 'oblique';

  const isPrimaryMono =
    primary.includes('mono') ||
    primary.includes('courier') ||
    primary.includes('consolas') ||
    primary.includes('menlo') ||
    primary.includes('jetbrains');

  const isPrimarySerif =
    (primary.includes('serif') && !primary.includes('sans-serif') && !primary.includes('sans')) ||
    primary.includes('charis') ||
    primary.includes('doulos') ||
    primary.includes('times') ||
    primary.includes('georgia') ||
    primary.includes('song') ||
    primary.includes('simsun');

  const isPrimarySans =
    primary.includes('sans') ||
    primary.includes('inter') ||
    primary.includes('helvetica') ||
    primary.includes('arial') ||
    primary.includes('segoe') ||
    primary.includes('roboto') ||
    primary.includes('system-ui') ||
    primary.includes('apple-system');

  if (isPrimaryMono || (genericFallback === 'monospace' && !isPrimarySans && !isPrimarySerif)) {
    return isBold ? 'F6' : 'F5';
  }
  if (isPrimarySerif) {
    if (isBold) return 'F4';
    if (isItalic) return 'F8';
    return 'F3';
  }
  if (isBold) return 'F2';
  if (isItalic) return 'F7';
  return 'F1';
}

function measurePdfAsciiWidth(text: string, fontKey: PdfFontKey, fontSize: number): number {
  if (fontKey === 'F5' || fontKey === 'F6') {
    return text.length * 0.6 * fontSize;
  }
  const table = fontKey === 'F3' || fontKey === 'F4' || fontKey === 'F8' ? TIMES_WIDTHS : HELV_WIDTHS;
  const boldBoost = fontKey === 'F2' || fontKey === 'F4' ? 1.04 : 1;
  let sum = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const w = code >= 32 && code <= 126 ? table[code - 32] : 556;
    sum += w;
  }
  return (sum / 1000) * fontSize * boldBoost;
}

function escapePdfLiteralString(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function isPurePrintableAscii(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return str.length > 0;
}

// ---------------------------------------------------------------------------
// Image Decoding & Lossless XObject Packing Helpers
// ---------------------------------------------------------------------------

interface PdfImageResource {
  name: string; // e.g. 'Im0'
  width: number;
  height: number;
  isGray: boolean;
  compressedData: Uint8Array;
  compressedAlpha?: Uint8Array;
}

interface PdfPatternResource {
  name: string; // e.g. 'Pat0'
  width: number;
  height: number;
  matrix: Mat6;
  streamOps: string;
}

async function decodeImageUrlToCanvas(href: string): Promise<HTMLCanvasElement | null> {
  if (!href || typeof document === 'undefined') return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = Math.max(1, img.naturalWidth || img.width);
        const h = Math.max(1, img.naturalHeight || img.height);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = href;
  });
}

async function packRgbaToPdfImage(
  name: string,
  width: number,
  height: number,
  rgba: Uint8ClampedArray
): Promise<PdfImageResource> {
  const pixelCount = width * height;
  let isGray = true;
  let hasAlpha = false;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a < 255) hasAlpha = true;
    if (a > 0 && (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2])) {
      isGray = false;
    }
  }

  let colorRaw: Uint8Array;
  if (isGray) {
    colorRaw = new Uint8Array(pixelCount);
    for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
      colorRaw[p] = rgba[i];
    }
  } else {
    colorRaw = new Uint8Array(pixelCount * 3);
    for (let p = 0, i = 0, o = 0; p < pixelCount; p++, i += 4, o += 3) {
      colorRaw[o] = rgba[i];
      colorRaw[o + 1] = rgba[i + 1];
      colorRaw[o + 2] = rgba[i + 2];
    }
  }

  const compressedData = await deflateZlib(colorRaw);
  let compressedAlpha: Uint8Array | undefined;
  if (hasAlpha) {
    const alphaRaw = new Uint8Array(pixelCount);
    for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
      alphaRaw[p] = rgba[i + 3];
    }
    compressedAlpha = await deflateZlib(alphaRaw);
  }

  return { name, width, height, isGray, compressedData, compressedAlpha };
}

interface TextRunSpec {
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  /** Accumulated baseline vertical offset in SVG user units (positive = downward, e.g. subscript). */
  dy: number;
}

interface RasterizedTextGlyph {
  imName: string;
  /** Offset from SVG anchor (x, y) to top-left of tightly cropped bitmap in SVG user units. */
  offsetX: number;
  offsetY: number;
  widthSvg: number;
  heightSvg: number;
}

/**
 * Build a genuine hybrid vector + lossless raster PDF 1.4 from an SVGSVGElement.
 * Vector paths, lines, borders, waveforms, F0 curves, formant dots, clip paths, and patterns
 * remain 100% infinite-resolution PDF vectors; embedded spectrograms stay lossless `/FlateDecode`
 * at native resolution; ASCII labels are selectable Type 1 text; CJK/IPA/tone glyphs are rendered
 * at high DPI via lossless `/FlateDecode` + `/SMask` with deduplicated XObject caching.
 */
export async function buildHybridVectorPdfFromSvg(
  svgEl: SVGSVGElement,
  pageWidthPt: number,
  pageHeightPt: number,
  options?: HybridPdfOptions
): Promise<Uint8Array<ArrayBuffer>> {
  const wPt = Math.max(1, Number.isFinite(pageWidthPt) ? pageWidthPt : 595.28);
  const hPt = Math.max(1, Number.isFinite(pageHeightPt) ? pageHeightPt : 841.89);

  // Resolve SVG viewBox
  let vbX = 0;
  let vbY = 0;
  let vbW = numAttr(svgEl, 'width', 0);
  let vbH = numAttr(svgEl, 'height', 0);
  const vbAttr = svgEl.getAttribute('viewBox');
  if (vbAttr) {
    const parts = vbAttr.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      [vbX, vbY, vbW, vbH] = parts;
    }
  }
  if (!(vbW > 0)) vbW = wPt;
  if (!(vbH > 0)) vbH = hPt;

  const sx = wPt / vbW;
  const sy = hPt / vbH;
  // Base CTM transforming SVG user space (y-down) to PDF page space (y-up)
  const pageCtm: Mat6 = [sx, 0, 0, -sy, -vbX * sx, hPt + vbY * sy];

  const targetDpi = Math.max(150, Math.min(1200, options?.dpi ?? 600));
  const glyphScale = Math.max(4, Math.min(8, Math.round(targetDpi / 72)));

  // Index all elements with `id` (clipPath, pattern, linearGradient, image, etc.)
  const idMap = new Map<string, Element>();
  const allWithId = svgEl.querySelectorAll('[id]');
  for (const el of Array.from(allWithId)) {
    const id = el.getAttribute('id');
    if (id) idMap.set(id, el);
  }

  // Shared PDF resource registries
  const usedFonts = new Set<PdfFontKey>();
  const extGStates = new Map<string, { name: string; ca: number; CA: number }>();
  const images: PdfImageResource[] = [];
  const imageHrefCache = new Map<string, PdfImageResource | null>();
  const glyphCache = new Map<string, RasterizedTextGlyph | null>();
  const patterns: PdfPatternResource[] = [];
  const patternIdMap = new Map<string, PdfPatternResource>();

  const registerGs = (ca: number, CA: number): string | null => {
    const cFill = Math.max(0, Math.min(1, Number(ca.toFixed(3))));
    const cStroke = Math.max(0, Math.min(1, Number(CA.toFixed(3))));
    if (cFill >= 0.999 && cStroke >= 0.999) return null;
    const key = `${cFill}_${cStroke}`;
    const existing = extGStates.get(key);
    if (existing) return existing.name;
    const name = `GS${extGStates.size}`;
    extGStates.set(key, { name, ca: cFill, CA: cStroke });
    return name;
  };

  const registerImageHref = async (href: string): Promise<PdfImageResource | null> => {
    if (imageHrefCache.has(href)) return imageHrefCache.get(href) ?? null;
    const canvas = await decodeImageUrlToCanvas(href);
    if (!canvas) {
      imageHrefCache.set(href, null);
      return null;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      imageHrefCache.set(href, null);
      return null;
    }
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const res = await packRgbaToPdfImage(`Im${images.length}`, canvas.width, canvas.height, rgba);
    images.push(res);
    imageHrefCache.set(href, res);
    return res;
  };

  // Scratch canvas for measuring & rasterizing non-ASCII/IPA/CJK text runs
  const measureCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  const measureCtx = measureCanvas?.getContext('2d') ?? null;

  const rasterizeTextRuns = async (
    runs: TextRunSpec[],
    textAnchor: string,
    dominantBaseline: string
  ): Promise<RasterizedTextGlyph | null> => {
    if (!measureCtx || typeof document === 'undefined' || runs.length === 0) return null;
    const cacheKey =
      `${textAnchor}|${dominantBaseline}|` +
      runs
        .map(
          (r) =>
            `${r.text}\x1f${r.fontFamily}\x1f${r.fontSize}\x1f${r.fontWeight}\x1f${r.fontStyle}\x1f${r.fill}\x1f${r.stroke}\x1f${r.strokeWidth}\x1f${r.opacity.toFixed(2)}\x1f${r.dy.toFixed(3)}`
        )
        .join('\x1e');
    if (glyphCache.has(cacheKey)) return glyphCache.get(cacheKey) ?? null;

    const buildCssFont = (r: TextRunSpec) => {
      const stylePart = r.fontStyle && r.fontStyle !== 'normal' ? `${r.fontStyle} ` : '';
      const weightPart = r.fontWeight && r.fontWeight !== 'normal' ? `${r.fontWeight} ` : '';
      return `${stylePart}${weightPart}${r.fontSize}px ${r.fontFamily}`;
    };

    let totalW = 0;
    let maxFs = 10;
    let maxSw = 0;
    let minDy = 0;
    let maxDy = 0;
    const runWidths: number[] = [];
    for (const r of runs) {
      measureCtx.font = buildCssFont(r);
      const w = measureCtx.measureText(r.text).width;
      runWidths.push(w);
      totalW += w;
      if (r.fontSize > maxFs) maxFs = r.fontSize;
      if (r.stroke && r.stroke !== 'none' && r.stroke !== 'transparent' && r.strokeWidth > maxSw) {
        maxSw = r.strokeWidth;
      }
      if (r.dy < minDy) minDy = r.dy;
      if (r.dy > maxDy) maxDy = r.dy;
    }
    if (totalW <= 0.1) {
      glyphCache.set(cacheKey, null);
      return null;
    }

    const extraTop = Math.ceil(Math.max(0, -minDy));
    const extraBot = Math.ceil(Math.max(0, maxDy));
    const padX = Math.ceil(maxFs * 0.4 + maxSw + 2);
    const padTop = Math.ceil(maxFs * 1.35 + maxSw + 2) + extraTop;
    const padBot = Math.ceil(maxFs * 0.65 + maxSw + 2) + extraBot;
    const boxW = Math.ceil(totalW + padX * 2);
    const boxH = padTop + padBot;

    const canvasW = Math.max(2, Math.min(4096, Math.ceil(boxW * glyphScale)));
    const canvasH = Math.max(2, Math.min(1024, Math.ceil(boxH * glyphScale)));
    const effScale = Math.min(canvasW / boxW, canvasH / boxH);

    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      glyphCache.set(cacheKey, null);
      return null;
    }

    ctx.scale(effScale, effScale);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    let baselineShift = 0;
    if (dominantBaseline === 'central' || dominantBaseline === 'middle') {
      baselineShift = maxFs * 0.35;
    } else if (dominantBaseline === 'hanging' || dominantBaseline === 'text-before-edge') {
      baselineShift = maxFs * 0.78;
    }

    const baseY = padTop;

    // Pass 1: stroke ALL runs first so halo strokes of subsequent runs never paint over earlier runs' fills
    let curX = padX;
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      if (r.stroke && r.stroke !== 'none' && r.stroke !== 'transparent' && r.strokeWidth > 0) {
        ctx.font = buildCssFont(r);
        ctx.globalAlpha = Math.max(0, Math.min(1, r.opacity));
        ctx.strokeStyle = r.stroke;
        ctx.lineWidth = r.strokeWidth;
        ctx.lineJoin = 'round';
        ctx.strokeText(r.text, curX, baseY + r.dy);
      }
      curX += runWidths[i];
    }

    // Pass 2: fill ALL runs on top
    curX = padX;
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      if (r.fill && r.fill !== 'none' && r.fill !== 'transparent') {
        ctx.font = buildCssFont(r);
        ctx.globalAlpha = Math.max(0, Math.min(1, r.opacity));
        ctx.fillStyle = r.fill;
        ctx.fillText(r.text, curX, baseY + r.dy);
      }
      curX += runWidths[i];
    }

    // Tight-crop non-transparent pixels to keep PDF compact & sub-pixel crisp
    const imgData = ctx.getImageData(0, 0, canvasW, canvasH);
    const d = imgData.data;
    let minPxX = canvasW;
    let minPxY = canvasH;
    let maxPxX = -1;
    let maxPxY = -1;
    for (let py = 0; py < canvasH; py++) {
      const rowOff = py * canvasW * 4;
      for (let px = 0; px < canvasW; px++) {
        if (d[rowOff + px * 4 + 3] > 2) {
          if (px < minPxX) minPxX = px;
          if (px > maxPxX) maxPxX = px;
          if (py < minPxY) minPxY = py;
          if (py > maxPxY) maxPxY = py;
        }
      }
    }
    if (maxPxX < minPxX || maxPxY < minPxY) {
      glyphCache.set(cacheKey, null);
      return null;
    }

    minPxX = Math.max(0, minPxX - 1);
    minPxY = Math.max(0, minPxY - 1);
    maxPxX = Math.min(canvasW - 1, maxPxX + 1);
    maxPxY = Math.min(canvasH - 1, maxPxY + 1);
    const cropW = maxPxX - minPxX + 1;
    const cropH = maxPxY - minPxY + 1;

    const cropped = new Uint8ClampedArray(cropW * cropH * 4);
    for (let py = 0; py < cropH; py++) {
      const srcStart = ((minPxY + py) * canvasW + minPxX) * 4;
      cropped.set(d.subarray(srcStart, srcStart + cropW * 4), py * cropW * 4);
    }

    const imRes = await packRgbaToPdfImage(`Im${images.length}`, cropW, cropH, cropped);
    images.push(imRes);

    let anchorXInBox = padX;
    if (textAnchor === 'middle') anchorXInBox = padX + totalW / 2;
    else if (textAnchor === 'end') anchorXInBox = padX + totalW;

    const glyph: RasterizedTextGlyph = {
      imName: imRes.name,
      offsetX: minPxX / effScale - anchorXInBox,
      offsetY: minPxY / effScale - baseY + baselineShift,
      widthSvg: cropW / effScale,
      heightSvg: cropH / effScale
    };
    glyphCache.set(cacheKey, glyph);
    return glyph;
  };

  // Emit shape path operators for a single SVG geometry element
  const buildGeometryOps = (el: Element): PathResult | null => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'rect') {
      const x = numAttr(el, 'x', 0);
      const y = numAttr(el, 'y', 0);
      const w = numAttr(el, 'width', 0);
      const h = numAttr(el, 'height', 0);
      if (w <= 0 || h <= 0) return null;
      const rxAttr = el.getAttribute('rx');
      const ryAttr = el.getAttribute('ry');
      const rx = rxAttr !== null ? parseFloat(rxAttr) || 0 : ryAttr !== null ? parseFloat(ryAttr) || 0 : 0;
      const ry = ryAttr !== null ? parseFloat(ryAttr) || 0 : rxAttr !== null ? parseFloat(rxAttr) || 0 : 0;
      return {
        ops: roundedRectPdfOps(x, y, w, h, rx, ry),
        hasPath: true,
        bbox: { minX: x, minY: y, maxX: x + w, maxY: y + h }
      };
    }
    if (tag === 'line') {
      const x1 = numAttr(el, 'x1', 0);
      const y1 = numAttr(el, 'y1', 0);
      const x2 = numAttr(el, 'x2', 0);
      const y2 = numAttr(el, 'y2', 0);
      return {
        ops: `${fmtNum(x1)} ${fmtNum(y1)} m\n${fmtNum(x2)} ${fmtNum(y2)} l`,
        hasPath: true,
        bbox: {
          minX: Math.min(x1, x2),
          minY: Math.min(y1, y2),
          maxX: Math.max(x1, x2),
          maxY: Math.max(y1, y2)
        }
      };
    }
    if (tag === 'circle') {
      const cx = numAttr(el, 'cx', 0);
      const cy = numAttr(el, 'cy', 0);
      const r = numAttr(el, 'r', 0);
      if (r <= 0) return null;
      return {
        ops: ellipsePdfOps(cx, cy, r, r),
        hasPath: true,
        bbox: { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r }
      };
    }
    if (tag === 'ellipse') {
      const cx = numAttr(el, 'cx', 0);
      const cy = numAttr(el, 'cy', 0);
      const rx = numAttr(el, 'rx', 0);
      const ry = numAttr(el, 'ry', 0);
      if (rx <= 0 || ry <= 0) return null;
      return {
        ops: ellipsePdfOps(cx, cy, rx, ry),
        hasPath: true,
        bbox: { minX: cx - rx, minY: cy - ry, maxX: cx + rx, maxY: cy + ry }
      };
    }
    if (tag === 'polyline') {
      return polyPdfOps(el.getAttribute('points') || '', false);
    }
    if (tag === 'polygon') {
      return polyPdfOps(el.getAttribute('points') || '', true);
    }
    if (tag === 'path') {
      return svgPathToPdfOps(el.getAttribute('d') || '');
    }
    return null;
  };

  // Register an SVG `<pattern>` definition as a PDF Type 1 colored tiling pattern
  const ensurePatternResource = async (patId: string): Promise<PdfPatternResource | null> => {
    if (patternIdMap.has(patId)) return patternIdMap.get(patId)!;
    const patEl = idMap.get(patId);
    if (!patEl || patEl.tagName.toLowerCase() !== 'pattern') return null;

    const pw = Math.max(1, numAttr(patEl, 'width', 6));
    const ph = Math.max(1, numAttr(patEl, 'height', 6));
    const patXf = parseSvgTransform(patEl.getAttribute('patternTransform'));
    const patMatrix = patXf ? matMul(pageCtm, patXf) : pageCtm;

    const patOps: string[] = [];
    for (const child of Array.from(patEl.children)) {
      await walkElement(child, DEFAULT_SVG_STYLE, patOps, true);
    }

    const res: PdfPatternResource = {
      name: `Pat${patterns.length}`,
      width: pw,
      height: ph,
      matrix: patMatrix,
      streamOps: patOps.join('\n')
    };
    patterns.push(res);
    patternIdMap.set(patId, res);
    return res;
  };

  // Render linearGradient fill as clipped smooth multi-step vector color strips
  const emitLinearGradientFill = (
    gradEl: Element,
    pathRes: PathResult,
    fillRule: string,
    effFillOp: number,
    outOps: string[]
  ): void => {
    const stops: Array<{ offset: number; color: RgbaColor }> = [];
    for (const child of Array.from(gradEl.children)) {
      if (child.tagName.toLowerCase() !== 'stop') continue;
      const offRaw = (child.getAttribute('offset') || '0').trim();
      const offset = offRaw.endsWith('%') ? parseFloat(offRaw) / 100 : parseFloat(offRaw);
      const c = parseCssColor(child.getAttribute('stop-color') || '#000000') ?? { r: 0, g: 0, b: 0, a: 1 };
      const stopOp = parseFloat(child.getAttribute('stop-opacity') || '1');
      stops.push({
        offset: Math.max(0, Math.min(1, Number.isFinite(offset) ? offset : 0)),
        color: { ...c, a: c.a * (Number.isFinite(stopOp) ? stopOp : 1) }
      });
    }
    if (stops.length === 0) return;
    stops.sort((a, b) => a.offset - b.offset);

    const { minX, minY, maxX, maxY } = pathRes.bbox;
    const bw = maxX - minX;
    const bh = maxY - minY;
    if (!(bw > 0) || !(bh > 0)) return;

    const parseGradCoord = (raw: string | null, fallback: number) => {
      if (!raw) return fallback;
      const s = raw.trim();
      return s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s);
    };
    const x1 = parseGradCoord(gradEl.getAttribute('x1'), 0);
    const y1 = parseGradCoord(gradEl.getAttribute('y1'), 0);
    const x2 = parseGradCoord(gradEl.getAttribute('x2'), 1);
    const y2 = parseGradCoord(gradEl.getAttribute('y2'), 0);
    const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);

    const sampleStop = (t: number): RgbaColor => {
      if (t <= stops[0].offset) return stops[0].color;
      if (t >= stops[stops.length - 1].offset) return stops[stops.length - 1].color;
      for (let i = 0; i < stops.length - 1; i++) {
        const a = stops[i];
        const b = stops[i + 1];
        if (t >= a.offset && t <= b.offset) {
          const span = Math.max(1e-6, b.offset - a.offset);
          const f = (t - a.offset) / span;
          return {
            r: a.color.r + (b.color.r - a.color.r) * f,
            g: a.color.g + (b.color.g - a.color.g) * f,
            b: a.color.b + (b.color.b - a.color.b) * f,
            a: a.color.a + (b.color.a - a.color.a) * f
          };
        }
      }
      return stops[stops.length - 1].color;
    };

    outOps.push('q');
    outOps.push(pathRes.ops);
    outOps.push(fillRule === 'evenodd' ? 'W* n' : 'W n');
    const steps = 24;
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.5) / steps;
      const c = sampleStop(t);
      const gs = registerGs(effFillOp * c.a, 1);
      if (gs) outOps.push(`/${gs} gs`);
      outOps.push(`${fmtNum(c.r)} ${fmtNum(c.g)} ${fmtNum(c.b)} rg`);
      if (horizontal) {
        const sx0 = minX + (i / steps) * bw;
        const sw = bw / steps + 0.08;
        outOps.push(`${fmtNum(sx0)} ${fmtNum(minY)} ${fmtNum(sw)} ${fmtNum(bh)} re f`);
      } else {
        const sy0 = minY + (i / steps) * bh;
        const sh = bh / steps + 0.08;
        outOps.push(`${fmtNum(minX)} ${fmtNum(sy0)} ${fmtNum(bw)} ${fmtNum(sh)} re f`);
      }
    }
    outOps.push('Q');
  };

  // Emit stroke graphics state commands
  const emitStrokeState = (style: InheritedSvgStyle, strokeColor: RgbaColor, outOps: string[]) => {
    outOps.push(`${fmtNum(strokeColor.r)} ${fmtNum(strokeColor.g)} ${fmtNum(strokeColor.b)} RG`);
    outOps.push(`${fmtNum(style.strokeWidth)} w`);
    const cap = style.strokeLinecap === 'round' ? 1 : style.strokeLinecap === 'square' ? 2 : 0;
    const join = style.strokeLinejoin === 'round' ? 1 : style.strokeLinejoin === 'bevel' ? 2 : 0;
    if (cap !== 0) outOps.push(`${cap} J`);
    if (join !== 0) outOps.push(`${join} j`);
    if (style.strokeDasharray && style.strokeDasharray !== 'none') {
      const dashes = (style.strokeDasharray.match(/\d+\.?\d*|\.\d+/g) || []).map(Number).filter((n) => n >= 0);
      if (dashes.length > 0) {
        outOps.push(`[${dashes.map(fmtNum).join(' ')}] 0 d`);
      }
    }
  };

  // Recursive SVG DOM walker -> PDF operators
  const walkElement = async (
    el: Element,
    parentStyle: InheritedSvgStyle,
    outOps: string[],
    insidePattern = false
  ): Promise<void> => {
    const tag = el.tagName.toLowerCase();
    if (
      tag === 'defs' ||
      tag === 'title' ||
      tag === 'desc' ||
      tag === 'metadata' ||
      tag === 'style' ||
      tag === 'clippath' ||
      tag === 'pattern' ||
      tag === 'lineargradient' ||
      tag === 'radialgradient' ||
      tag === 'filter'
    ) {
      return;
    }

    const inlineSt = parseInlineStyle(el);
    if (getSvgProp(el, inlineSt, 'display') === 'none' || getSvgProp(el, inlineSt, 'visibility') === 'hidden') {
      return;
    }

    const style = resolveInheritedStyle(el, parentStyle);
    if (style.opacity <= 0.001) return;

    const xf = parseSvgTransform(el.getAttribute('transform'));
    const clipId = extractUrlId(getSvgProp(el, inlineSt, 'clip-path'));
    const clipEl = clipId ? idMap.get(clipId) : null;
    const needsGroupScope = Boolean(xf || clipEl);

    if (needsGroupScope) {
      outOps.push('q');
      if (xf) {
        outOps.push(`${xf.map(fmtNum).join(' ')} cm`);
      }
      if (clipEl && clipEl.tagName.toLowerCase() === 'clippath') {
        const clipPaths: string[] = [];
        for (const cChild of Array.from(clipEl.children)) {
          const g = buildGeometryOps(cChild);
          if (g && g.hasPath) clipPaths.push(g.ops);
        }
        if (clipPaths.length > 0) {
          outOps.push(clipPaths.join('\n'));
          const clipRule = clipEl.getAttribute('clip-rule') === 'evenodd' ? 'W* n' : 'W n';
          outOps.push(clipRule);
        }
      }
    }

    if (tag === 'g' || tag === 'svg' || tag === 'a') {
      for (const child of Array.from(el.children)) {
        await walkElement(child, style, outOps, insidePattern);
      }
    } else if (tag === 'use') {
      const href = el.getAttribute('href') || el.getAttribute('xlink:href') || '';
      const targetId = href.startsWith('#') ? href.slice(1) : '';
      const target = targetId ? idMap.get(targetId) : null;
      if (target) {
        const ux = numAttr(el, 'x', 0);
        const uy = numAttr(el, 'y', 0);
        outOps.push('q');
        if (ux !== 0 || uy !== 0) {
          outOps.push(`1 0 0 1 ${fmtNum(ux)} ${fmtNum(uy)} cm`);
        }
        if (target.tagName.toLowerCase() === 'image') {
          const imgHref = target.getAttribute('href') || target.getAttribute('xlink:href') || '';
          const iw = numAttr(el, 'width', numAttr(target, 'width', 0));
          const ih = numAttr(el, 'height', numAttr(target, 'height', 0));
          const imRes = await registerImageHref(imgHref);
          if (imRes && iw > 0 && ih > 0) {
            const gs = registerGs(style.opacity, style.opacity);
            if (gs) outOps.push(`/${gs} gs`);
            outOps.push(`${fmtNum(iw)} 0 0 ${fmtNum(-ih)} 0 ${fmtNum(ih)} cm`);
            outOps.push(`/${imRes.name} Do`);
          }
        } else {
          await walkElement(target, style, outOps, insidePattern);
        }
        outOps.push('Q');
      }
    } else if (tag === 'image') {
      const href = el.getAttribute('href') || el.getAttribute('xlink:href') || '';
      const ix = numAttr(el, 'x', 0);
      const iy = numAttr(el, 'y', 0);
      const iw = numAttr(el, 'width', 0);
      const ih = numAttr(el, 'height', 0);
      if (href && iw > 0 && ih > 0) {
        const imRes = await registerImageHref(href);
        if (imRes) {
          outOps.push('q');
          const gs = registerGs(style.opacity, style.opacity);
          if (gs) outOps.push(`/${gs} gs`);
          outOps.push(`${fmtNum(iw)} 0 0 ${fmtNum(-ih)} ${fmtNum(ix)} ${fmtNum(iy + ih)} cm`);
          outOps.push(`/${imRes.name} Do`);
          outOps.push('Q');
        }
      }
    } else if (tag === 'text') {
      const tx = numAttr(el, 'x', 0);
      const ty = numAttr(el, 'y', 0);
      const textDy = parseSvgDy(el.getAttribute('dy'), style.fontSize);

      // Collect styled runs from child <tspan>s or direct text
      const runs: TextRunSpec[] = [];
      const childNodes = Array.from(el.childNodes);
      const hasTspan = childNodes.some((n) => n.nodeType === 1 && (n as Element).tagName.toLowerCase() === 'tspan');
      if (hasTspan) {
        let runDy = textDy;
        for (const node of childNodes) {
          if (node.nodeType === 3) {
            const txt = node.textContent || '';
            if (txt.length > 0) {
              runs.push({
                text: txt,
                fontFamily: style.fontFamily,
                fontSize: style.fontSize,
                fontWeight: style.fontWeight,
                fontStyle: style.fontStyle,
                fill: style.fill,
                stroke: style.stroke,
                strokeWidth: style.strokeWidth,
                opacity: style.opacity * style.fillOpacity,
                dy: runDy
              });
            }
          } else if (node.nodeType === 1 && (node as Element).tagName.toLowerCase() === 'tspan') {
            const ts = node as Element;
            const tsStyle = resolveInheritedStyle(ts, style);
            runDy += parseSvgDy(ts.getAttribute('dy'), tsStyle.fontSize);
            const txt = ts.textContent || '';
            if (txt.length > 0) {
              runs.push({
                text: txt,
                fontFamily: tsStyle.fontFamily,
                fontSize: tsStyle.fontSize,
                fontWeight: tsStyle.fontWeight,
                fontStyle: tsStyle.fontStyle,
                fill: tsStyle.fill,
                stroke: tsStyle.stroke,
                strokeWidth: tsStyle.strokeWidth,
                opacity: tsStyle.opacity * tsStyle.fillOpacity,
                dy: runDy
              });
            }
          }
        }
      } else {
        const txt = el.textContent || '';
        if (txt.length > 0) {
          runs.push({
            text: txt,
            fontFamily: style.fontFamily,
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
            fontStyle: style.fontStyle,
            fill: style.fill,
            stroke: style.stroke,
            strokeWidth: style.strokeWidth,
            opacity: style.opacity * style.fillOpacity,
            dy: textDy
          });
        }
      }

      if (runs.length > 0) {
        const singleUniformAscii =
          runs.length === 1 &&
          isPurePrintableAscii(runs[0].text) &&
          (runs[0].stroke === 'none' || runs[0].stroke === 'transparent' || runs[0].strokeWidth <= 0) &&
          parseCssColor(runs[0].fill) !== null;

        if (singleUniformAscii) {
          const r = runs[0];
          const fillCol = parseCssColor(r.fill)!;
          const fontKey = selectPdfStandardFont(r.fontFamily, r.fontWeight, r.fontStyle);
          usedFonts.add(fontKey);
          const textW = measurePdfAsciiWidth(r.text, fontKey, r.fontSize);
          let drawX = tx;
          if (style.textAnchor === 'middle') drawX -= textW / 2;
          else if (style.textAnchor === 'end') drawX -= textW;
          let drawY = ty + r.dy;
          if (style.dominantBaseline === 'central' || style.dominantBaseline === 'middle') {
            drawY += r.fontSize * 0.35;
          } else if (style.dominantBaseline === 'hanging' || style.dominantBaseline === 'text-before-edge') {
            drawY += r.fontSize * 0.78;
          }
          const effOp = r.opacity * fillCol.a;
          outOps.push('q');
          const gs = registerGs(effOp, effOp);
          if (gs) outOps.push(`/${gs} gs`);
          outOps.push(`${fmtNum(fillCol.r)} ${fmtNum(fillCol.g)} ${fmtNum(fillCol.b)} rg`);
          outOps.push(
            `BT /${fontKey} ${fmtNum(r.fontSize)} Tf 1 0 0 -1 ${fmtNum(drawX)} ${fmtNum(drawY)} Tm (${escapePdfLiteralString(r.text)}) Tj ET`
          );
          outOps.push('Q');
        } else {
          // Non-ASCII (IPA / CJK / Chao tones / symbols) or multi-styled tspans -> high-DPI lossless FlateDecode + SMask
          const glyph = await rasterizeTextRuns(runs, style.textAnchor, style.dominantBaseline);
          if (glyph) {
            const gx = tx + glyph.offsetX;
            const gy = ty + glyph.offsetY;
            outOps.push('q');
            outOps.push(
              `${fmtNum(glyph.widthSvg)} 0 0 ${fmtNum(-glyph.heightSvg)} ${fmtNum(gx)} ${fmtNum(gy + glyph.heightSvg)} cm`
            );
            outOps.push(`/${glyph.imName} Do`);
            outOps.push('Q');
          }
        }
      }
    } else {
      // Vector geometry element: rect, line, circle, ellipse, polyline, polygon, path
      const geom = buildGeometryOps(el);
      if (geom && geom.hasPath) {
        const fillUrlId = extractUrlId(style.fill);
        const fillCol = fillUrlId ? null : parseCssColor(style.fill);
        const strokeCol = parseCssColor(style.stroke);
        const hasStroke = Boolean(strokeCol && style.strokeWidth > 0);
        const effFillOp = style.opacity * style.fillOpacity * (fillCol?.a ?? 1);
        const effStrokeOp = style.opacity * style.strokeOpacity * (strokeCol?.a ?? 1);

        // 1. Handle URL fills (pattern or linearGradient)
        if (fillUrlId && !insidePattern) {
          const refEl = idMap.get(fillUrlId);
          if (refEl && refEl.tagName.toLowerCase() === 'pattern') {
            const patRes = await ensurePatternResource(fillUrlId);
            if (patRes) {
              outOps.push('q');
              const gs = registerGs(style.opacity * style.fillOpacity, 1);
              if (gs) outOps.push(`/${gs} gs`);
              outOps.push(`/Pattern cs /${patRes.name} scn`);
              outOps.push(geom.ops);
              outOps.push(style.fillRule === 'evenodd' ? 'f*' : 'f');
              outOps.push('Q');
            }
          } else if (refEl && refEl.tagName.toLowerCase() === 'lineargradient') {
            emitLinearGradientFill(refEl, geom, style.fillRule, style.opacity * style.fillOpacity, outOps);
          }
          // Paint stroke on top if also stroked
          if (hasStroke && strokeCol) {
            outOps.push('q');
            const gs = registerGs(1, effStrokeOp);
            if (gs) outOps.push(`/${gs} gs`);
            emitStrokeState(style, strokeCol, outOps);
            outOps.push(geom.ops);
            outOps.push('S');
            outOps.push('Q');
          }
        } else if (fillCol && hasStroke && strokeCol) {
          outOps.push('q');
          const gs = registerGs(effFillOp, effStrokeOp);
          if (gs) outOps.push(`/${gs} gs`);
          outOps.push(`${fmtNum(fillCol.r)} ${fmtNum(fillCol.g)} ${fmtNum(fillCol.b)} rg`);
          emitStrokeState(style, strokeCol, outOps);
          outOps.push(geom.ops);
          outOps.push(style.fillRule === 'evenodd' ? 'B*' : 'B');
          outOps.push('Q');
        } else if (fillCol) {
          outOps.push('q');
          const gs = registerGs(effFillOp, 1);
          if (gs) outOps.push(`/${gs} gs`);
          outOps.push(`${fmtNum(fillCol.r)} ${fmtNum(fillCol.g)} ${fmtNum(fillCol.b)} rg`);
          outOps.push(geom.ops);
          outOps.push(style.fillRule === 'evenodd' ? 'f*' : 'f');
          outOps.push('Q');
        } else if (hasStroke && strokeCol) {
          outOps.push('q');
          const gs = registerGs(1, effStrokeOp);
          if (gs) outOps.push(`/${gs} gs`);
          emitStrokeState(style, strokeCol, outOps);
          outOps.push(geom.ops);
          outOps.push('S');
          outOps.push('Q');
        }
      }
    }

    if (needsGroupScope) {
      outOps.push('Q');
    }
  };

  // Walk root SVG children
  const pageOps: string[] = [
    'q',
    `${pageCtm.map(fmtNum).join(' ')} cm`
  ];
  for (const child of Array.from(svgEl.children)) {
    await walkElement(child, DEFAULT_SVG_STYLE, pageOps, false);
  }
  pageOps.push('Q');

  const rawContent = encodeAscii(pageOps.join('\n') + '\n');
  const compressedContent = await deflateZlib(rawContent);

  // Assemble PDF 1.4 objects cleanly
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const push = (buf: Uint8Array) => {
    chunks.push(buf);
    offset += buf.length;
  };
  const pushStr = (s: string) => push(encodeAscii(s));

  pushStr('%PDF-1.4\n%');
  push(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Object allocation table (1-indexed)
  const objOffsets: number[] = [0];
  const allocObjNum = (): number => {
    const id = objOffsets.length;
    objOffsets.push(0);
    return id;
  };

  const catalogObj = allocObjNum(); // 1
  const pagesObj = allocObjNum();   // 2
  const pageObj = allocObjNum();    // 3
  const contentObj = allocObjNum(); // 4
  const infoObj = allocObjNum();    // 5

  // Allocate object IDs for Fonts
  const fontObjIds = new Map<PdfFontKey, number>();
  for (const fk of usedFonts) {
    fontObjIds.set(fk, allocObjNum());
  }

  // Allocate object IDs for ExtGState
  const gsObjIds = new Map<string, number>();
  for (const gs of extGStates.values()) {
    gsObjIds.set(gs.name, allocObjNum());
  }

  // Allocate object IDs for Images (+ optional SMasks)
  const imgObjIds: Array<{ img: PdfImageResource; objId: number; smaskId?: number }> = [];
  for (const img of images) {
    const smaskId = img.compressedAlpha ? allocObjNum() : undefined;
    const objId = allocObjNum();
    imgObjIds.push({ img, objId, smaskId });
  }

  // Allocate object IDs for Patterns
  const patObjIds: Array<{ pat: PdfPatternResource; objId: number; compressed: Uint8Array }> = [];
  for (const pat of patterns) {
    const objId = allocObjNum();
    const compressed = await deflateZlib(encodeAscii(pat.streamOps + '\n'));
    patObjIds.push({ pat, objId, compressed });
  }

  const writeObj = (objNum: number, body: string, streamData?: Uint8Array) => {
    objOffsets[objNum] = offset;
    pushStr(`${objNum} 0 obj\n${body}`);
    if (streamData) {
      pushStr('\nstream\n');
      push(streamData);
      pushStr('\nendstream\nendobj\n');
    } else {
      pushStr('\nendobj\n');
    }
  };

  const wStr = wPt.toFixed(2);
  const hStr = hPt.toFixed(2);

  // Build Resources dictionary
  const resParts: string[] = [];
  if (fontObjIds.size > 0) {
    const fEntries = Array.from(fontObjIds.entries())
      .map(([k, id]) => `/${k} ${id} 0 R`)
      .join(' ');
    resParts.push(`/Font << ${fEntries} >>`);
  }
  if (gsObjIds.size > 0) {
    const gEntries = Array.from(gsObjIds.entries())
      .map(([name, id]) => `/${name} ${id} 0 R`)
      .join(' ');
    resParts.push(`/ExtGState << ${gEntries} >>`);
  }
  if (imgObjIds.length > 0) {
    const iEntries = imgObjIds.map(({ img, objId }) => `/${img.name} ${objId} 0 R`).join(' ');
    resParts.push(`/XObject << ${iEntries} >>`);
  }
  if (patObjIds.length > 0) {
    const pEntries = patObjIds.map(({ pat, objId }) => `/${pat.name} ${objId} 0 R`).join(' ');
    resParts.push(`/Pattern << ${pEntries} >>`);
  }
  resParts.push('/ProcSet [/PDF /Text /ImageB /ImageC]');

  // 1: Catalog
  writeObj(catalogObj, `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`);

  // 2: Pages
  writeObj(pagesObj, `<< /Type /Pages /Kids [${pageObj} 0 R] /Count 1 >>`);

  // 3: Page
  writeObj(
    pageObj,
    `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${wStr} ${hStr}] /CropBox [0 0 ${wStr} ${hStr}] ` +
      `/Group << /Type /Group /S /Transparency /CS /DeviceRGB >> ` +
      `/Resources << ${resParts.join(' ')} >> /Contents ${contentObj} 0 R >>`
  );

  // 4: Compressed Page Content Stream
  writeObj(
    contentObj,
    `<< /Filter /FlateDecode /Length ${compressedContent.length} >>`,
    compressedContent
  );

  // 5: Info Dictionary
  const titleHex = encodePdfUnicodeHex(options?.title || 'T·Grid Acoustic Figure');
  const subjectPart = options?.subject ? ` /Subject ${encodePdfUnicodeHex(options.subject)}` : '';
  const creatorHex = encodePdfUnicodeHex(options?.creator || 'T·Grid - TextGrid Editor');
  const dateStr = formatPdfDate(new Date());
  writeObj(
    infoObj,
    `<< /Title ${titleHex}${subjectPart} /Creator ${creatorHex} /Producer (T-Grid Hybrid Vector PDF Engine) /CreationDate (${dateStr}) >>`
  );

  // Write Font objects
  for (const [fk, id] of fontObjIds.entries()) {
    writeObj(
      id,
      `<< /Type /Font /Subtype /Type1 /BaseFont /${PDF_STANDARD_FONTS[fk]} /Encoding /WinAnsiEncoding >>`
    );
  }

  // Write ExtGState objects
  for (const gs of extGStates.values()) {
    const id = gsObjIds.get(gs.name)!;
    writeObj(id, `<< /Type /ExtGState /ca ${fmtNum(gs.ca)} /CA ${fmtNum(gs.CA)} >>`);
  }

  // Write Image & SMask objects
  for (const { img, objId, smaskId } of imgObjIds) {
    if (smaskId && img.compressedAlpha) {
      writeObj(
        smaskId,
        `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
          `/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.compressedAlpha.length} >>`,
        img.compressedAlpha
      );
    }
    const smaskRef = smaskId ? ` /SMask ${smaskId} 0 R` : '';
    writeObj(
      objId,
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
        `/ColorSpace ${img.isGray ? '/DeviceGray' : '/DeviceRGB'} /BitsPerComponent 8${smaskRef} ` +
        `/Filter /FlateDecode /Length ${img.compressedData.length} >>`,
      img.compressedData
    );
  }

  // Write Tiling Pattern objects
  const patExtGsRef =
    gsObjIds.size > 0
      ? ` /ExtGState << ${Array.from(gsObjIds.entries())
          .map(([n, id]) => `/${n} ${id} 0 R`)
          .join(' ')} >>`
      : '';
  for (const { pat, objId, compressed } of patObjIds) {
    writeObj(
      objId,
      `<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 ` +
        `/BBox [0 0 ${fmtNum(pat.width)} ${fmtNum(pat.height)}] ` +
        `/XStep ${fmtNum(pat.width)} /YStep ${fmtNum(pat.height)} ` +
        `/Matrix [${pat.matrix.map(fmtNum).join(' ')}] ` +
        `/Resources << /ProcSet [/PDF]${patExtGsRef} >> ` +
        `/Filter /FlateDecode /Length ${compressed.length} >>`,
      compressed
    );
  }

  // Xref table (exact 20-byte entries)
  const xrefOffset = offset;
  const objCount = objOffsets.length;
  pushStr(`xref\n0 ${objCount}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < objCount; i++) {
    pushStr(`${String(objOffsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${objCount} /Root ${catalogObj} 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}
