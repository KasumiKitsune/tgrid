#!/usr/bin/env node
/**
 * Deterministic compiler for @tgrid/icons.
 * Compiles packages/tgrid-icons/svg/*.svg into:
 *   - packages/tgrid-icons/src/icons.generated.ts
 *   - packages/tgrid-icons/src/icons.generated.css
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_ROOT = path.resolve(__dirname, '..');
const SVG_DIR = path.join(PKG_ROOT, 'svg');
const SRC_DIR = path.join(PKG_ROOT, 'src');
const OUT_TS = path.join(SRC_DIR, 'icons.generated.ts');
const OUT_CSS = path.join(SRC_DIR, 'icons.generated.css');

const STATIC_BRAND_ICONS = new Set(['brand-logo', 'brand-lockup']);

const KEBAB_CASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const ICON_ALIASES = {
  ChevronIcon: 'chevron',
  CloseIcon: 'close'
};

const ALIASES_BY_CANONICAL = new Map();
for (const [alias, canonical] of Object.entries(ICON_ALIASES)) {
  if (!ALIASES_BY_CANONICAL.has(canonical)) ALIASES_BY_CANONICAL.set(canonical, []);
  ALIASES_BY_CANONICAL.get(canonical).push(alias);
}

const LEGACY_NON_KEBAB_ICONS = new Set([
  'addIntervalTier',
  'addPointTier',
  'autoPlay',
  'autoSplit',
  'codeDiff',
  'convertPraat',
  'convertUnicode',
  'copyTime',
  'corpusExportZip',
  'corpusFilterAll',
  'corpusFolder',
  'corpusNext',
  'corpusPrev',
  'corpusSidebarToggle',
  'createFromRange',
  'delBoundary',
  'delBoundaryAll',
  'derivePointTier',
  'dockBottom',
  'duplicateTier',
  'encodingCharset',
  'exportPdf',
  'exportPng',
  'exportSvg',
  'externalLink',
  'fileCollection',
  'fileRepair',
  'floatWin',
  'followPlayhead',
  'formatBrush',
  'hideTier',
  'ipaMode',
  'ipaToggleLang',
  'locatePlayhead',
  'mergeLeft',
  'mergeRight',
  'navHorizontal',
  'navVertical',
  'nextEmpty',
  'nudgeBoundary',
  'nudgeFine',
  'nudgeShared',
  'playContext',
  'prevEmpty',
  'projectToTier',
  'rateDown',
  'rateUp',
  'readMode',
  'removeAudio',
  'ribbonTab',
  'saveAs',
  'seekBack',
  'seekForward',
  'selectAll',
  'selectLeftEdge',
  'selectRightEdge',
  'shieldBackup',
  'showTier',
  'sidebarToggle',
  'splitAllTiers',
  'splitEqual',
  'statusPending',
  'statusRetake',
  'stylePalette',
  'submenuChevron',
  'toggleScale',
  'vadDetect',
  'wrapToggle',
  'zeroCross',
  'zoomIn',
  'zoomReset'
]);

const STROKE_TOKENS = {
  thin: { varName: '--tgi-stroke-thin', value: '1.2' },
  base: { varName: '--tgi-stroke-base', value: '1.5' },
  bold: { varName: '--tgi-stroke-bold', value: '1.75' }
};

const HEX_COLOR_MAP = {
  '#374151': 'var(--tgi-stroke)',
  '#4b5563': 'var(--tgi-stroke-muted)',
  '#6b7280': 'var(--tgi-stroke-subtle)',
  '#9ca3af': 'var(--tgi-stroke-faint)',
  '#111827': 'var(--tgi-stroke-hover,#111827)',
  '#1f2937': 'var(--tgi-stroke-hover,#1f2937)',
  '#2563eb': 'var(--tgi-accent)',
  '#1d4ed8': 'var(--tgi-accent-strong)',
  '#3b82f6': 'var(--tgi-accent-mid)',
  '#60a5fa': 'var(--tgi-accent-soft)',
  '#dc2626': 'var(--tgi-danger,#dc2626)',
  '#ef4444': 'var(--tgi-danger,#ef4444)',
  '#b91c1c': 'var(--tgi-danger-active,var(--tgi-danger,#b91c1c))',
  '#d97706': 'var(--tgi-warning,#d97706)',
  '#f59e0b': 'var(--tgi-warning,#f59e0b)',
  '#b45309': 'var(--tgi-warning-hover)',
  '#16a34a': 'var(--tgi-success,#16a34a)',
  '#059669': 'var(--tgi-success,#059669)',
  '#15803d': 'var(--tgi-success-hover)'
};

const MASK_LUMINANCE_HEX = new Set(['#000000', '#ffffff', '#000', '#fff']);

function getIconClassSelectors(name) {
  const aliases = ALIASES_BY_CANONICAL.get(name) || [];
  return [`.tgi-${name}`, ...aliases.map((a) => `.tgi-${a}`)];
}

function tokenizeStrokeWidth(cssValue) {
  const trimmed = cssValue.trim();
  const match = trimmed.match(/^([0-9]*\.?[0-9]+)(?:px)?$/i);
  if (!match) return cssValue;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return cssValue;
  if (num <= 1.3) return `var(${STROKE_TOKENS.thin.varName})`;
  if (num <= 1.6) return `var(${STROKE_TOKENS.base.varName})`;
  return `var(${STROKE_TOKENS.bold.varName})`;
}

function validateSvgFile(name, raw, styleChunks) {
  const errors = [];
  const isLegacyName = LEGACY_NON_KEBAB_ICONS.has(name);

  if (!KEBAB_CASE_RE.test(name) && !isLegacyName) {
    errors.push(
      `${name}.svg: filename must use kebab-case (got "${name}")`
    );
  }

  if (STATIC_BRAND_ICONS.has(name)) {
    return errors;
  }

  // Check unmapped hex colors across the entire SVG (ignoring url(#id) / href="#id" references)
  const sanitizedForHex = raw
    .replace(/url\(#[^)]+\)/gi, '')
    .replace(/\b(?:xlink:)?href="#[^"]+"/gi, '');
  const hexMatches =
    sanitizedForHex.match(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![a-zA-Z0-9_-])/g) || [];
  const seenUnmapped = new Set();
  for (const hex of hexMatches) {
    const key = hex.toLowerCase();
    if (MASK_LUMINANCE_HEX.has(key) || HEX_COLOR_MAP[key]) continue;
    if (!seenUnmapped.has(key)) {
      seenUnmapped.add(key);
      errors.push(`${name}.svg: unmapped hex color "${hex}"`);
    }
  }

  // Check stroke-width values in <style> blocks and XML attributes
  const minStroke = 0.6;
  const maxStroke = 2.0;

  const checkStroke = (rawVal, source) => {
    const trimmed = rawVal.trim();
    if (/^var\(--tgi-stroke-(thin|base|bold)\)$/.test(trimmed)) return;
    const match = trimmed.match(/^([0-9]*\.?[0-9]+)(?:px)?$/i);
    if (!match) {
      errors.push(`${name}.svg: invalid ${source} stroke-width "${trimmed}"`);
      return;
    }
    const num = Number.parseFloat(match[1]);
    if (!Number.isFinite(num) || num < minStroke || num > maxStroke) {
      errors.push(
        `${name}.svg: out-of-band ${source} stroke-width "${trimmed}" (expected ${minStroke}..${maxStroke})`
      );
    }
  };

  for (const cssText of styleChunks) {
    for (const m of cssText.matchAll(/\bstroke-width\s*:\s*([^;}\n]+)/gi)) {
      checkStroke(m[1], 'CSS');
    }
  }

  const noStyle = raw.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  for (const m of noStyle.matchAll(/\bstroke-width="([^"]+)"/gi)) {
    checkStroke(m[1], 'XML');
  }

  return errors;
}

const TRIGGER =
  ':where(button,a,[role=button],.tgi-trigger):not(:disabled,[aria-disabled=true])';

const EASE_STD = 'cubic-bezier(0.22,1,0.36,1)';

const DIRECTIONAL_PRESS = {
  up: 'translateY(-0.8px) scale(0.93)',
  down: 'translateY(0.8px) scale(0.93)',
  mergeLeft: 'translateX(-0.8px) scale(0.93)',
  mergeRight: 'translateX(0.8px) scale(0.93)',
  submenuChevron: 'translateX(0.8px) scale(0.93)',
  export: 'translateY(0.7px) scale(0.93)'
};

const ROTATIONAL_PRESS = {
  undo: 'rotate(-12deg) scale(0.91)',
  redo: 'rotate(12deg) scale(0.91)'
};

const FAST_CONTROL_PREFIXES = ['win-', 'transport-'];

function isFastControl(name) {
  return FAST_CONTROL_PREFIXES.some((p) => name.startsWith(p));
}

/**
 * Tokenize themeable literal colors to CSS custom properties with exact original defaults.
 * Preserves mask luminance values (#000000 / #ffffff) verbatim.
 */
function tokenizeColors(cssValue) {
  let out = cssValue;

  // rgba(...) patterns first so rgb channels aren't partially touched
  out = out.replace(/rgba\(\s*37\s*,\s*99\s*,\s*235\s*,\s*0(?:\.0+)?\s*\)/gi, 'var(--tgi-accent-bg-0)');
  out = out.replace(/rgba\(\s*37\s*,\s*99\s*,\s*235\s*,\s*(?!0(?:\.0+)?\s*\))([0-9.]+)\s*\)/gi, (m) => {
    return `var(--tgi-accent-bg,${m})`;
  });
  out = out.replace(/rgba\(\s*55\s*,\s*65\s*,\s*81\s*,\s*[0-9.]+\s*\)/gi, (m) => {
    return `var(--tgi-neutral-bg,${m})`;
  });
  out = out.replace(/rgba\(\s*245\s*,\s*158\s*,\s*11\s*,\s*0?\.08\s*\)/gi, 'var(--tgi-warning-bg)');
  out = out.replace(/rgba\(\s*245\s*,\s*158\s*,\s*11\s*,\s*0?\.16\s*\)/gi, 'var(--tgi-warning-bg-hover)');
  out = out.replace(/rgba\(\s*22\s*,\s*163\s*,\s*74\s*,\s*0?\.08\s*\)/gi, 'var(--tgi-success-bg)');
  out = out.replace(/rgba\(\s*22\s*,\s*163\s*,\s*74\s*,\s*0?\.16\s*\)/gi, 'var(--tgi-success-bg-hover)');

  // Hex color mapping (case-insensitive, word boundary)
  // Exact 1-to-1 tokens omit inline fallbacks (hoisted once onto :where(:root))
  out = out.replace(/#[0-9a-fA-F]{6}\b/g, (hex) => {
    const key = hex.toLowerCase();
    return HEX_COLOR_MAP[key] ?? hex;
  });

  return out;
}

/**
 * Parse top-level CSS blocks (supporting nested @keyframes blocks).
 */
function parseCssBlocks(rawCss) {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = [];
  let i = 0;
  const n = css.length;

  while (i < n) {
    while (i < n && /\s/.test(css[i])) i++;
    if (i >= n) break;

    const headerStart = i;
    while (i < n && css[i] !== '{') i++;
    if (i >= n) break;
    const header = css.slice(headerStart, i).trim();

    let depth = 0;
    const bodyStart = i + 1;
    while (i < n) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') {
        depth--;
        if (depth === 0) break;
      }
      i++;
    }
    const body = css.slice(bodyStart, i).trim();
    i++;
    blocks.push({ header, body });
  }
  return blocks;
}

/**
 * Split a CSS declaration block into [{ prop, val }].
 */
function parseDeclarations(declBlock) {
  const decls = [];
  let cur = '';
  let parenDepth = 0;
  for (let i = 0; i < declBlock.length; i++) {
    const ch = declBlock[i];
    if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    if (ch === ';' && parenDepth === 0) {
      if (cur.trim()) decls.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) decls.push(cur.trim());

  const out = [];
  for (const item of decls) {
    const colon = item.indexOf(':');
    if (colon === -1) continue;
    const prop = item.slice(0, colon).trim().toLowerCase();
    const val = item.slice(colon + 1).trim();
    if (prop && val) out.push({ prop, val });
  }
  return out;
}

/**
 * Split selector list by commas outside parentheses/brackets.
 */
function splitSelectors(selectorList) {
  const out = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i];
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Rewrite @keyframes references in animation / animation-name declarations.
 */
function rewriteAnimationNames(prop, val, keyframeMap) {
  if (keyframeMap.size === 0) return val;
  if (prop !== 'animation' && prop !== 'animation-name') return val;
  let next = val;
  for (const [orig, scoped] of keyframeMap.entries()) {
    const re = new RegExp(`(?<![a-zA-Z0-9_-])${orig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-zA-Z0-9_-])`, 'g');
    next = next.replace(re, scoped);
  }
  return next;
}

function compactDeclValue(val, useEaseVar = true) {
  let out = val
    .replace(/\s+/g, ' ')
    .replace(/,\s+/g, ',')
    .replace(/\b0\.(\d)/g, '.$1')
    .trim();
  if (useEaseVar) {
    out = out.replace(/cubic-bezier\(\.22,1,\.36,1\)|cubic-bezier\(0\.22,1,0\.36,1\)/g, 'var(--tgi-ease)');
  }
  return out;
}

function selectorSpecificityKey(sel) {
  const s = sel.replace(/:where\([^)]*\)/g, '');
  const a = (s.match(/#[a-zA-Z0-9_-]+/g) || []).length;
  let b = 0;
  b += (s.match(/\.[a-zA-Z0-9_-]+/g) || []).length;
  b += (s.match(/\[[^\]]+\]/g) || []).length;
  b += (s.match(/(?<!:):[a-zA-Z-]+/g) || []).length;
  const stripped = s
    .replace(/#[a-zA-Z0-9_-]+/g, '')
    .replace(/\.[a-zA-Z0-9_-]+/g, '')
    .replace(/\[[^\]]+\]/g, '')
    .replace(/::?[a-zA-Z-]+(\([^)]*\))?/g, '')
    .replace(/[>+~*]/g, ' ');
  const c = stripped.trim().split(/\s+/).filter(Boolean).length;
  return `${a},${b},${c}`;
}

function extractSvgElements(innerMarkup) {
  const els = [];
  const tagRe = /<([a-zA-Z0-9_-]+)([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(innerMarkup)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const clsMatch = attrs.match(/\bclass="([^"]*)"/);
    const classes = clsMatch ? new Set(clsMatch[1].split(/\s+/).filter(Boolean)) : new Set();
    els.push({ tag, classes });
  }
  return els;
}

function mightOverlap(selA, selB, svgEls) {
  const tailA = selA.split(/\s+/).pop();
  const tailB = selB.split(/\s+/).pop();
  const classesA = (tailA.match(/\.[a-zA-Z0-9_-]+/g) || []).map((c) => c.slice(1));
  const classesB = (tailB.match(/\.[a-zA-Z0-9_-]+/g) || []).map((c) => c.slice(1));
  if (classesA.length === 0 || classesB.length === 0) return true;
  for (const el of svgEls) {
    if (classesA.every((c) => el.classes.has(c)) && classesB.every((c) => el.classes.has(c))) {
      return true;
    }
  }
  return false;
}

function propFamily(prop) {
  if (prop.startsWith('transition')) return 'transition';
  if (prop.startsWith('animation')) return 'animation';
  return prop;
}

function declsConflict(declsA, declsB) {
  const famsA = new Set(declsA.map((d) => propFamily(d.prop)));
  return declsB.some((d) => famsA.has(propFamily(d.prop)));
}

/**
 * Compile one icon's raw <style> text into structured CSS rule entries + scoped @keyframes.
 */
function compileIconCssRules(name, rawStyle, svgEls) {
  if (!rawStyle.trim()) return { keyframes: [], rules: [] };
  const blocks = parseCssBlocks(rawStyle);
  const keyframeMap = new Map();

  for (const b of blocks) {
    const kfMatch = b.header.match(/^@keyframes\s+([a-zA-Z0-9_-]+)$/);
    if (kfMatch) {
      keyframeMap.set(kfMatch[1], `tgi-${name}-${kfMatch[1]}`);
    }
  }

  const keyframes = [];
  const rules = [];

  for (const b of blocks) {
    const kfMatch = b.header.match(/^@keyframes\s+([a-zA-Z0-9_-]+)$/);
    if (kfMatch) {
      const scopedName = keyframeMap.get(kfMatch[1]);
      const tokenizedInner = tokenizeColors(b.body).replace(/\s+/g, ' ').trim();
      keyframes.push(`@keyframes ${scopedName}{${tokenizedInner}}`);
      continue;
    }

    const selectors = splitSelectors(b.header);
    const rawDecls = parseDeclarations(b.body);
    if (selectors.length === 0 || rawDecls.length === 0) continue;

    const normalSels = [];
    const hoverSels = [];
    const openSels = [];
    const activeSels = [];
    const bareSvgSels = [];

    for (const sel of selectors) {
      const cleanSel = sel.replace(/\s+/g, ' ').trim();
      if (cleanSel === 'svg') {
        bareSvgSels.push(cleanSel);
      } else if (/^svg:hover(?=$|[\s.#:>~+[])/.test(cleanSel)) {
        hoverSels.push(cleanSel);
      } else if (/^svg\.is-open(?=$|[\s.#:>~+[])/.test(cleanSel)) {
        openSels.push(cleanSel);
      } else if (/^svg:active(?=$|[\s.#:>~+[])/.test(cleanSel)) {
        activeSels.push(cleanSel);
      } else {
        normalSels.push(cleanSel);
      }
    }

    const canonicalizeDecls = (decls) => {
      const hasConflict =
        (decls.some((d) => d.prop.startsWith('transition-')) && decls.some((d) => d.prop === 'transition')) ||
        (decls.some((d) => d.prop.startsWith('animation-')) && decls.some((d) => d.prop === 'animation'));
      const seenProps = new Set();
      let hasDup = false;
      const items = decls.map(({ prop, val }) => {
        if (seenProps.has(prop)) hasDup = true;
        seenProps.add(prop);
        const withAnim = rewriteAnimationNames(prop, val, keyframeMap);
        const withColors = tokenizeColors(withAnim);
        const withStroke = prop === 'stroke-width' ? tokenizeStrokeWidth(withColors) : withColors;
        return { prop, val: compactDeclValue(withStroke, true) };
      });
      if (!hasConflict && !hasDup) {
        items.sort((a, b) => (a.prop < b.prop ? -1 : a.prop > b.prop ? 1 : 0));
      }
      return { items, body: items.map((d) => `${d.prop}:${d.val}`).join(';') };
    };

    if (bareSvgSels.length > 0) {
      const kept = rawDecls.filter((d) => d.prop !== 'cursor' && d.prop !== 'overflow');
      if (kept.length > 0) {
        const { items, body } = canonicalizeDecls(kept);
        const sel = `.tgi.tgi-${name}`;
        rules.push({
          icon: name,
          phase: 0,
          kind: 'base',
          rawDesc: 'svg',
          rest: null,
          sel,
          spec: selectorSpecificityKey(sel),
          decls: items,
          body,
          svgEls
        });
      }
    }

    if (normalSels.length > 0) {
      const { items, body } = canonicalizeDecls(rawDecls);
      for (const s of normalSels) {
        const sel = `.tgi.tgi-${name} ${s}`;
        rules.push({
          icon: name,
          phase: 0,
          kind: 'base',
          rawDesc: s,
          rest: ` ${s}`,
          sel,
          spec: selectorSpecificityKey(sel),
          decls: items,
          body,
          svgEls
        });
      }
    }

    if (hoverSels.length > 0) {
      const { items, body } = canonicalizeDecls(rawDecls);
      for (const s of hoverSels) {
        const rest = s.slice('svg:hover'.length);
        rules.push({
          icon: name,
          phase: 1,
          kind: 'hover',
          rawDesc: rest.trim(),
          rest,
          spec: selectorSpecificityKey(`.tgi.tgi-${name}${rest}`),
          decls: items,
          body,
          svgEls
        });
      }
    }

    if (openSels.length > 0) {
      const { items, body } = canonicalizeDecls(rawDecls);
      for (const s of openSels) {
        const rest = s.slice('svg.is-open'.length);
        rules.push({
          icon: name,
          phase: 1,
          kind: 'open',
          rawDesc: rest.trim(),
          rest,
          spec: selectorSpecificityKey(`.tgi.tgi-${name}${rest}`),
          decls: items,
          body,
          svgEls
        });
      }
    }

    if (activeSels.length > 0) {
      const kept = rawDecls.filter((d) => d.prop !== 'transform');
      if (kept.length > 0) {
        const { items, body } = canonicalizeDecls(kept);
        for (const s of activeSels) {
          const rest = s.slice('svg:active'.length);
          rules.push({
            icon: name,
            phase: 2,
            kind: 'active',
            rawDesc: rest.trim(),
            rest,
            spec: selectorSpecificityKey(`.tgi.tgi-${name}${rest}`),
            decls: items,
            body,
            svgEls
          });
        }
      }
    }
  }

  // Assign cascade layers within the same icon & phase so overlapping selectors preserve exact order
  for (let i = 0; i < rules.length; i++) {
    let layer = 0;
    for (let j = 0; j < i; j++) {
      if (
        rules[j].phase === rules[i].phase &&
        mightOverlap(rules[j].rawDesc, rules[i].rawDesc, svgEls) &&
        declsConflict(rules[j].decls, rules[i].decls)
      ) {
        layer = Math.max(layer, rules[j].layer + 1);
      }
    }
    rules[i].layer = layer;
  }

  return { keyframes, rules };
}

/**
 * Format a merged rule group into compact nested CSS relative to its parent context
 * (`.tgi`, hover-trigger, open-trigger, or active-trigger) so the 76-byte TRIGGER
 * selector is emitted once per interaction state instead of repeated 200+ times.
 */
function formatNestedGroup(group) {
  const byRest = new Map();
  for (const it of group.items) {
    const key = it.rest === null ? '' : it.rest;
    if (!byRest.has(key)) byRest.set(key, []);
    byRest.get(key).push(it);
  }

  const parts = [];
  for (const [rest, list] of byRest.entries()) {
    const iconClasses = [
      ...new Set(list.flatMap((it) => getIconClassSelectors(it.icon)))
    ].sort();
    if (iconClasses.length >= 2) {
      parts.push(`&:is(${iconClasses.join(',')})${rest}`);
    } else {
      parts.push(`&${iconClasses[0]}${rest}`);
    }
  }

  return `${[...new Set(parts)].join(',')}{${group.body}}`;
}

/**
 * Tokenize all SVG <defs>/element IDs and references (id="", url(#...), href="#...", xlink:href="#...")
 * with {{ID}} so TGridIcon can substitute React useId() uniquely per instance.
 */
function tokenizeSvgIds(markup) {
  let out = markup;
  out = out.replace(/\bid="([^"]+)"/g, 'id="{{ID}}$1"');
  out = out.replace(/url\(#([^)]+)\)/g, 'url(#{{ID}}$1)');
  out = out.replace(/\b((?:xlink:)?href)="#([^"]+)"/g, '$1="#{{ID}}$2"');
  return out;
}

/**
 * Wrap non-<defs> inner geometry in <g class="tgi-press">...</g> so press micro-interactions
 * compose cleanly with every icon's hover transforms without double-scaling or transform clobbering.
 */
function wrapPressGroup(innerMarkup) {
  const defsBlocks = [];
  const rest = innerMarkup
    .replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, (m) => {
      defsBlocks.push(m.trim());
      return '';
    })
    .trim();
  const defsPart = defsBlocks.join('');
  return `${defsPart}<g class="tgi-press">${rest}</g>`;
}

/**
 * Compact SVG inner markup cleanly (strip XML comments and inter-tag whitespace).
 */
function compactSvgMarkup(markup) {
  return markup
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function main() {
  const args = new Set(process.argv.slice(2));
  const validateOnly = args.has('--validate') || args.has('--check');

  if (!fs.existsSync(SVG_DIR)) {
    throw new Error(`SVG source directory not found: ${SVG_DIR}`);
  }
  if (!validateOnly) {
    fs.mkdirSync(SRC_DIR, { recursive: true });
  }

  const svgFiles = fs
    .readdirSync(SVG_DIR)
    .filter((f) => f.endsWith('.svg'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const registry = [];
  const allKeyframes = [];
  const allRules = [];
  const fastControlNames = [];
  const validationErrors = [];
  const namingErrors = [];

  for (const file of svgFiles) {
    const name = path.basename(file, '.svg');
    const raw = fs.readFileSync(path.join(SVG_DIR, file), 'utf8');

    const openMatch = raw.match(/<svg([^>]*)>/i);
    if (!openMatch) {
      throw new Error(`Invalid SVG (missing <svg> tag): ${file}`);
    }
    const openAttrs = openMatch[1];
    const viewBoxMatch = openAttrs.match(/\bviewBox="([^"]+)"/i);
    const fillMatch = openAttrs.match(/\bfill="([^"]+)"/i);
    const viewBox = viewBoxMatch ? viewBoxMatch[1] : '0 0 16 16';
    const fill = fillMatch ? fillMatch[1] : undefined;

    const closeIdx = raw.lastIndexOf('</svg>');
    if (closeIdx === -1) {
      throw new Error(`Invalid SVG (missing </svg> tag): ${file}`);
    }
    const openEndIdx = openMatch.index + openMatch[0].length;
    let inner = raw.slice(openEndIdx, closeIdx);

    // Extract & remove <style> blocks
    const styleChunks = [];
    inner = inner.replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, (_m, cssText) => {
      styleChunks.push(cssText);
      return '';
    });

    if (!KEBAB_CASE_RE.test(name) && !LEGACY_NON_KEBAB_ICONS.has(name)) {
      namingErrors.push(`${name}.svg: filename must use kebab-case (got "${name}")`);
    }

    if (validateOnly) {
      validationErrors.push(...validateSvgFile(name, raw, styleChunks));
      continue;
    }

    const isStaticBrand = STATIC_BRAND_ICONS.has(name);
    let body = compactSvgMarkup(inner);
    body = tokenizeSvgIds(body);
    if (!isStaticBrand) {
      body = wrapPressGroup(body);
    }

    const hasIds = body.includes('{{ID}}');

    registry.push({
      name,
      viewBox,
      fill,
      hasIds,
      body
    });

    if (!isStaticBrand) {
      if (isFastControl(name)) {
        fastControlNames.push(name);
      }
      const combinedStyle = styleChunks.join('\n');
      const svgEls = extractSvgElements(inner);
      const { keyframes, rules } = compileIconCssRules(name, combinedStyle, svgEls);
      allKeyframes.push(...keyframes);
      allRules.push(...rules);
    }
  }

  if (validateOnly) {
    for (const [alias, canonical] of Object.entries(ICON_ALIASES)) {
      if (!svgFiles.includes(`${canonical}.svg`)) {
        validationErrors.push(
          `Alias "${alias}" targets missing canonical SVG "${canonical}.svg"`
        );
      }
    }
    if (validationErrors.length > 0) {
      console.error(
        `[@tgrid/icons] Validation failed with ${validationErrors.length} error(s):\n` +
          validationErrors.map((e) => `  - ${e}`).join('\n')
      );
      process.exit(1);
    }
    console.log(`[@tgrid/icons] Validated ${svgFiles.length} SVGs with 0 errors.`);
    return;
  }

  if (namingErrors.length > 0) {
    throw new Error(
      `[@tgrid/icons] Non-kebab-case SVG filename(s) detected:\n` +
        namingErrors.map((e) => `  - ${e}`).join('\n')
    );
  }

  // Deduplicate & merge rules sharing identical (phase, layer, kind, specificity, declaration body)
  const mergedGroups = new Map();
  for (const r of allRules) {
    const key = `${r.phase}|${r.layer}|${r.kind}|${r.spec}|${r.body}`;
    if (!mergedGroups.has(key)) {
      mergedGroups.set(key, {
        key,
        phase: r.phase,
        layer: r.layer,
        kind: r.kind,
        spec: r.spec,
        body: r.body,
        items: []
      });
    }
    mergedGroups.get(key).items.push(r);
  }

  const orderedGroups = [...mergedGroups.values()].sort(
    (a, b) => a.phase - b.phase || a.layer - b.layer || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );

  const cssLines = [
    '/* AUTO-GENERATED by packages/tgrid-icons/scripts/build-icons.mjs — DO NOT EDIT BY HAND */',
    '@layer base {',
    `:where(:root){--tgi-stroke:#374151;--tgi-stroke-muted:#4b5563;--tgi-stroke-subtle:#6b7280;--tgi-stroke-faint:#9ca3af;${STROKE_TOKENS.thin.varName}:${STROKE_TOKENS.thin.value};${STROKE_TOKENS.base.varName}:${STROKE_TOKENS.base.value};${STROKE_TOKENS.bold.varName}:${STROKE_TOKENS.bold.value};--tgi-accent:#2563eb;--tgi-accent-strong:#1d4ed8;--tgi-accent-mid:#3b82f6;--tgi-accent-soft:#60a5fa;--tgi-accent-bg-0:rgba(37,99,235,0);--tgi-warning-bg:rgba(245,158,11,.08);--tgi-warning-bg-hover:rgba(245,158,11,.16);--tgi-warning-hover:#b45309;--tgi-success-bg:rgba(22,163,74,.08);--tgi-success-bg-hover:rgba(22,163,74,.16);--tgi-success-hover:#15803d}`,
    `.tgi{display:inline-block;flex-shrink:0;vertical-align:middle;overflow:visible;--tgi-ease:${EASE_STD}}`,
    ':where(button,input,select,textarea,fieldset):disabled .tgi,[aria-disabled=true] .tgi{pointer-events:none}',
    '.tgi .tgi-press{transform-origin:8px 8px;transition:transform 100ms var(--tgi-ease)}',
    `.tgi:active .tgi-press,${TRIGGER}:active .tgi .tgi-press{transform:var(--tgi-press-tx,scale(.91))}`
  ];

  for (const kf of allKeyframes) {
    cssLines.push(kf);
  }

  const baseGroups = orderedGroups.filter((g) => g.kind === 'base');
  const hoverGroups = orderedGroups.filter((g) => g.kind === 'hover');
  const openGroups = orderedGroups.filter((g) => g.kind === 'open');
  const activeGroups = orderedGroups.filter((g) => g.kind === 'active');

  if (baseGroups.length > 0) {
    cssLines.push(`.tgi{${baseGroups.map(formatNestedGroup).join('')}}`);
  }
  if (hoverGroups.length > 0) {
    cssLines.push(
      `:is(.tgi:hover,:where(${TRIGGER}:hover .tgi)){${hoverGroups.map(formatNestedGroup).join('')}}`
    );
  }
  if (openGroups.length > 0) {
    cssLines.push(
      `:is(.tgi.is-open,:where(${TRIGGER}.is-open .tgi)){${openGroups.map(formatNestedGroup).join('')}}`
    );
  }
  if (activeGroups.length > 0) {
    cssLines.push(
      `:is(.tgi:active,${TRIGGER}:active .tgi){${activeGroups.map(formatNestedGroup).join('')}}`
    );
  }

  // Emit refined semantic press overrides via --tgi-press-tx AFTER base .tgi-press rules
  if (fastControlNames.length > 0) {
    const fastClasses = fastControlNames.flatMap((n) => getIconClassSelectors(n)).join(',');
    cssLines.push(`.tgi:is(${fastClasses}) .tgi-press{transition-duration:80ms}`);
    cssLines.push(`.tgi:is(${fastClasses}){--tgi-press-tx:scale(0.92)}`);
  }

  const pressByTransform = new Map();
  for (const [name, transform] of [
    ...Object.entries(DIRECTIONAL_PRESS),
    ...Object.entries(ROTATIONAL_PRESS)
  ]) {
    const compactTx = compactDeclValue(transform, false);
    if (!pressByTransform.has(compactTx)) pressByTransform.set(compactTx, []);
    pressByTransform.get(compactTx).push(...getIconClassSelectors(name));
  }

  for (const [tx, classes] of pressByTransform.entries()) {
    if (classes.length === 1) {
      cssLines.push(`.tgi${classes[0]}{--tgi-press-tx:${tx}}`);
    } else {
      cssLines.push(`.tgi:is(${classes.join(',')}){--tgi-press-tx:${tx}}`);
    }
  }

  cssLines.push('}');

  // Write icons.generated.css
  fs.writeFileSync(OUT_CSS, cssLines.join('\n') + '\n', 'utf8');

  // Write icons.generated.ts
  const iconNamesList = registry.map((r) => r.name);
  const aliasEntries = Object.entries(ICON_ALIASES).sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
  );
  for (const [alias, canonical] of aliasEntries) {
    if (!iconNamesList.includes(canonical)) {
      throw new Error(`[@tgrid/icons] Alias "${alias}" targets missing canonical icon "${canonical}"`);
    }
  }

  const tsLines = [
    '// AUTO-GENERATED by packages/tgrid-icons/scripts/build-icons.mjs — DO NOT EDIT BY HAND',
    '',
    'export interface CompiledIconEntry {',
    '  readonly viewBox: string;',
    '  readonly fill?: string;',
    '  readonly hasIds: boolean;',
    '  readonly body: string;',
    '}',
    '',
    `export const ICON_NAMES = ${JSON.stringify(iconNamesList, null, 2)} as const;`,
    '',
    'export type CanonicalIconName = (typeof ICON_NAMES)[number];',
    '',
    `export const ICON_ALIASES = ${JSON.stringify(Object.fromEntries(aliasEntries), null, 2)} as const satisfies Record<string, CanonicalIconName>;`,
    '',
    'export type IconAliasName = keyof typeof ICON_ALIASES;',
    '',
    'export type IconName = CanonicalIconName | IconAliasName;',
    '',
    'const CANONICAL_ICON_REGISTRY: Record<CanonicalIconName, CompiledIconEntry> = {'
  ];

  for (const item of registry) {
    const entryObj = {
      viewBox: item.viewBox,
      ...(item.fill !== undefined ? { fill: item.fill } : {}),
      hasIds: item.hasIds,
      body: item.body
    };
    tsLines.push(`  ${JSON.stringify(item.name)}: ${JSON.stringify(entryObj)},`);
  }

  tsLines.push('};', '');
  tsLines.push('export const ICON_REGISTRY: Record<IconName, CompiledIconEntry> = {');
  tsLines.push('  ...CANONICAL_ICON_REGISTRY,');
  for (const [alias, canonical] of aliasEntries) {
    tsLines.push(`  ${JSON.stringify(alias)}: CANONICAL_ICON_REGISTRY[${JSON.stringify(canonical)}],`);
  }
  tsLines.push('};', '');

  fs.writeFileSync(OUT_TS, tsLines.join('\n'), 'utf8');

  console.log(
    `[@tgrid/icons] Compiled ${registry.length} icons (${aliasEntries.length} aliases) -> src/icons.generated.ts & src/icons.generated.css`
  );
}

main();
