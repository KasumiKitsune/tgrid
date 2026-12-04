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

const STATIC_BRAND_ICONS = new Set(['brand-logo']);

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
  out = out.replace(/rgba\(\s*37\s*,\s*99\s*,\s*235\s*,\s*0(?:\.0+)?\s*\)/gi, (m) => {
    return `var(--tgi-accent-bg-0, ${m})`;
  });
  out = out.replace(/rgba\(\s*37\s*,\s*99\s*,\s*235\s*,\s*(?!0(?:\.0+)?\s*\))([0-9.]+)\s*\)/gi, (m) => {
    return `var(--tgi-accent-bg, ${m})`;
  });
  out = out.replace(/rgba\(\s*55\s*,\s*65\s*,\s*81\s*,\s*[0-9.]+\s*\)/gi, (m) => {
    return `var(--tgi-neutral-bg, ${m})`;
  });
  out = out.replace(/rgba\(\s*245\s*,\s*158\s*,\s*11\s*,\s*0?\.08\s*\)/gi, (m) => {
    return `var(--tgi-warning-bg, ${m})`;
  });
  out = out.replace(/rgba\(\s*245\s*,\s*158\s*,\s*11\s*,\s*0?\.16\s*\)/gi, (m) => {
    return `var(--tgi-warning-bg-hover, ${m})`;
  });
  out = out.replace(/rgba\(\s*22\s*,\s*163\s*,\s*74\s*,\s*0?\.08\s*\)/gi, (m) => {
    return `var(--tgi-success-bg, ${m})`;
  });
  out = out.replace(/rgba\(\s*22\s*,\s*163\s*,\s*74\s*,\s*0?\.16\s*\)/gi, (m) => {
    return `var(--tgi-success-bg-hover, ${m})`;
  });

  // Hex color mapping (case-insensitive, word boundary)
  const hexMap = {
    '#374151': 'var(--tgi-stroke, #374151)',
    '#4b5563': 'var(--tgi-stroke-muted, #4b5563)',
    '#6b7280': 'var(--tgi-stroke-subtle, #6b7280)',
    '#9ca3af': 'var(--tgi-stroke-faint, #9ca3af)',
    '#111827': 'var(--tgi-stroke-hover, #111827)',
    '#1f2937': 'var(--tgi-stroke-hover, #1f2937)',
    '#2563eb': 'var(--tgi-accent, #2563eb)',
    '#1d4ed8': 'var(--tgi-accent-strong, #1d4ed8)',
    '#3b82f6': 'var(--tgi-accent-mid, #3b82f6)',
    '#60a5fa': 'var(--tgi-accent-soft, #60a5fa)',
    '#dc2626': 'var(--tgi-danger, #dc2626)',
    '#ef4444': 'var(--tgi-danger, #ef4444)',
    '#b91c1c': 'var(--tgi-danger-active, var(--tgi-danger, #b91c1c))',
    '#d97706': 'var(--tgi-warning, #d97706)',
    '#f59e0b': 'var(--tgi-warning, #f59e0b)',
    '#b45309': 'var(--tgi-warning-hover, #b45309)',
    '#16a34a': 'var(--tgi-success, #16a34a)',
    '#059669': 'var(--tgi-success, #059669)',
    '#15803d': 'var(--tgi-success-hover, #15803d)'
  };

  out = out.replace(/#[0-9a-fA-F]{6}\b/g, (hex) => {
    const key = hex.toLowerCase();
    return hexMap[key] ?? hex;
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
  let out = val.replace(/\s+/g, ' ').replace(/,\s+/g, ',').trim();
  if (useEaseVar) {
    out = out.replace(/cubic-bezier\(0\.22,1,0\.36,1\)/g, 'var(--tgi-ease)');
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
        return { prop, val: compactDeclValue(withColors, true) };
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
          rest: s,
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
 * Format a merged rule group into minimal, specificity-preserving CSS.
 */
function formatMergedGroup(group) {
  if (group.kind === 'base') {
    const byDesc = new Map();
    for (const it of group.items) {
      const d = it.rest === null ? 'svg' : it.rest;
      if (!byDesc.has(d)) byDesc.set(d, []);
      byDesc.get(d).push(it);
    }
    const parts = [];
    for (const [d, list] of byDesc.entries()) {
      if (d === 'svg') {
        for (const it of list) parts.push(`.tgi.tgi-${it.icon}`);
      } else {
        const iconClasses = [...new Set(list.map((it) => `.tgi-${it.icon}`))].sort();
        if (iconClasses.length >= 2) {
          parts.push(`.tgi:is(${iconClasses.join(',')}) ${d}`);
        } else {
          parts.push(`.tgi${iconClasses[0]} ${d}`);
        }
      }
    }
    return `${[...new Set(parts)].join(',')}{${group.body}}`;
  }

  const pseudo = group.kind === 'hover' ? ':hover' : group.kind === 'open' ? '.is-open' : ':active';
  // Keep hover/open trigger specificity at (0,4,0) via :where() so active (0,5,0) and external overrides win deterministically
  const trigPrefix =
    group.phase === 1
      ? `:is(.tgi${pseudo},:where(${TRIGGER}${pseudo} .tgi))`
      : `:is(.tgi${pseudo},${TRIGGER}${pseudo} .tgi)`;

  const byRest = new Map();
  for (const it of group.items) {
    if (!byRest.has(it.rest)) byRest.set(it.rest, []);
    byRest.get(it.rest).push(it);
  }

  const parts = [];
  const leftovers = [];
  for (const [rest, list] of byRest.entries()) {
    const iconClasses = [...new Set(list.map((it) => `.tgi-${it.icon}`))].sort();
    const factorLen = trigPrefix.length + 5 + iconClasses.join(',').length + rest.length;
    const inLeftoversLen = iconClasses.reduce((sum, ic) => sum + 2 * (4 + ic.length + rest.length + 1), 0);
    if (rest.startsWith(' ') && iconClasses.length >= 2 && factorLen < inLeftoversLen) {
      parts.push(`${trigPrefix}:is(${iconClasses.join(',')})${rest}`);
    } else {
      leftovers.push(...list);
    }
  }

  if (leftovers.length === 1 && parts.length === 0) {
    const it = leftovers[0];
    parts.push(`${trigPrefix}.tgi-${it.icon}${it.rest}`);
  } else if (leftovers.length > 0) {
    const selfSels = [...new Set(leftovers.map((it) => `.tgi.tgi-${it.icon}${pseudo}${it.rest}`))];
    const descItems = leftovers.filter((it) => it.rest.startsWith(' '));
    const nonDescItems = leftovers.filter((it) => !it.rest.startsWith(' '));

    if (selfSels.length === 1) parts.push(selfSels[0]);
    else parts.push(`:is(${selfSels.join(',')})`);

    if (descItems.length === 1) {
      parts.push(`${TRIGGER}${pseudo} .tgi.tgi-${descItems[0].icon}${descItems[0].rest}`);
    } else if (descItems.length > 1) {
      const inner = [...new Set(descItems.map((it) => `.tgi.tgi-${it.icon}${it.rest}`))].join(',');
      parts.push(`${TRIGGER}${pseudo} :is(${inner})`);
    }
    for (const it of nonDescItems) {
      parts.push(`${TRIGGER}${pseudo} .tgi.tgi-${it.icon}${it.rest}`);
    }
  }

  return `${parts.join(',')}{${group.body}}`;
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
  if (!fs.existsSync(SVG_DIR)) {
    throw new Error(`SVG source directory not found: ${SVG_DIR}`);
  }
  fs.mkdirSync(SRC_DIR, { recursive: true });

  const svgFiles = fs
    .readdirSync(SVG_DIR)
    .filter((f) => f.endsWith('.svg'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const registry = [];
  const allKeyframes = [];
  const allRules = [];
  const fastControlNames = [];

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
    `.tgi{display:inline-block;flex-shrink:0;vertical-align:middle;overflow:visible;--tgi-ease:${EASE_STD}}`,
    ':where(button,input,select,textarea,fieldset):disabled .tgi,[aria-disabled=true] .tgi{pointer-events:none}',
    '.tgi .tgi-press{transform-origin:8px 8px;transition:transform 100ms var(--tgi-ease)}',
    `.tgi:active .tgi-press,${TRIGGER}:active .tgi .tgi-press{transform:var(--tgi-press-tx,scale(0.91))}`
  ];

  for (const kf of allKeyframes) {
    cssLines.push(kf);
  }

  for (const g of orderedGroups) {
    cssLines.push(formatMergedGroup(g));
  }

  // Emit refined semantic press overrides via --tgi-press-tx AFTER base .tgi-press rules
  if (fastControlNames.length > 0) {
    const fastClasses = fastControlNames.map((n) => `.tgi-${n}`).join(',');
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
    pressByTransform.get(compactTx).push(`.tgi-${name}`);
  }

  for (const [tx, classes] of pressByTransform.entries()) {
    if (classes.length === 1) {
      cssLines.push(`.tgi${classes[0]}{--tgi-press-tx:${tx}}`);
    } else {
      cssLines.push(`.tgi:is(${classes.join(',')}){--tgi-press-tx:${tx}}`);
    }
  }

  // Write icons.generated.css
  fs.writeFileSync(OUT_CSS, cssLines.join('\n') + '\n', 'utf8');

  // Write icons.generated.ts
  const iconNamesList = registry.map((r) => r.name);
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
    'export type IconName = (typeof ICON_NAMES)[number];',
    '',
    'export const ICON_REGISTRY: Record<IconName, CompiledIconEntry> = {'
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

  fs.writeFileSync(OUT_TS, tsLines.join('\n'), 'utf8');

  console.log(
    `[@tgrid/icons] Compiled ${registry.length} icons -> src/icons.generated.ts & src/icons.generated.css`
  );
}

main();
