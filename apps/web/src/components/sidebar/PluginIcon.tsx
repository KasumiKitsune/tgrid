import React, { useId, useMemo } from 'react';
import { UiIcon } from '../Icons';
import type { PluginManifest } from '../../plugins/types';

const INTERACTIVE_PARENT =
  ':where(button, a, [role="button"], .hub-row-main):not(:disabled):not([aria-disabled="true"])';

function splitCssSelectors(selectorList: string): string[] {
  const out: string[] = [];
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

function scopePluginSvgCss(
  rawCss: string,
  scopeClass: string,
  rootClasses: readonly string[]
): string {
  const stripped = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  let i = 0;
  const n = stripped.length;

  const rewriteRootSelector = (clean: string): string[] | null => {
    const roots = ['svg', ...rootClasses.map((c) => `.${c}`)];
    for (const root of roots) {
      if (clean === root) {
        return [`.${scopeClass} > svg`];
      }
      if (clean.startsWith(`${root}:hover`) && /^($|[\s.#:>~+[])/.test(clean.slice(root.length + 6))) {
        const rest = clean.slice(root.length + 6);
        return [
          `.${scopeClass}:hover > svg${rest}`,
          `${INTERACTIVE_PARENT}:hover .${scopeClass} > svg${rest}`
        ];
      }
      if (clean.startsWith(`${root}:active`) && /^($|[\s.#:>~+[])/.test(clean.slice(root.length + 7))) {
        const rest = clean.slice(root.length + 7);
        return [
          `.${scopeClass}:active > svg${rest}`,
          `${INTERACTIVE_PARENT}:active .${scopeClass} > svg${rest}`
        ];
      }
      if (clean.startsWith(root) && /^[\s.#:>~+[]/.test(clean.slice(root.length))) {
        const rest = clean.slice(root.length);
        return [`.${scopeClass} > svg${rest}`];
      }
    }
    return null;
  };

  while (i < n) {
    while (i < n && /\s/.test(stripped[i])) i++;
    if (i >= n) break;

    const headerStart = i;
    while (i < n && stripped[i] !== '{') i++;
    if (i >= n) break;
    const header = stripped.slice(headerStart, i).trim();

    let depth = 0;
    const bodyStart = i + 1;
    while (i < n) {
      if (stripped[i] === '{') depth++;
      else if (stripped[i] === '}') {
        depth--;
        if (depth === 0) break;
      }
      i++;
    }
    const body = stripped.slice(bodyStart, i).trim();
    i++;

    if (!header || !body) continue;
    if (header.startsWith('@keyframes')) {
      out.push(`${header} { ${body} }`);
      continue;
    }

    const scopedSelectors: string[] = [];
    for (const sel of splitCssSelectors(header)) {
      const clean = sel.replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      const rewritten = rewriteRootSelector(clean);
      if (rewritten) {
        scopedSelectors.push(...rewritten);
      } else {
        scopedSelectors.push(`.${scopeClass} ${clean}`);
      }
    }

    if (scopedSelectors.length > 0) {
      const safeBody = body.replace(/\bcursor\s*:\s*[^;]+;?/gi, '').trim();
      if (safeBody) {
        out.push(`${scopedSelectors.join(', ')} { ${safeBody} }`);
      }
    }
  }

  return out.join('\n');
}

function extractSvgAttr(attrs: string, name: string): string | null {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = attrs.match(re);
  if (!m) return null;
  const raw = (m[1] ?? m[2] ?? '').trim();
  if (!raw) return null;
  const safe = raw.replace(/["'<>]/g, '').trim();
  return safe || null;
}

export function sanitizeAndScopePluginSvg(
  rawSvg: string,
  scopeClass: string,
  idPrefix: string,
  options?: { stripStyle?: boolean }
): string | null {
  const trimmed = rawSvg.trim();
  const openMatch = trimmed.match(/<svg\b([^>]*)>/i);
  const closeIdx = trimmed.lastIndexOf('</svg>');
  if (!openMatch || closeIdx === -1) return null;

  const openAttrs = openMatch[1];
  const viewBox = extractSvgAttr(openAttrs, 'viewBox') ?? '0 0 16 16';
  const fillVal = extractSvgAttr(openAttrs, 'fill');
  const strokeVal = extractSvgAttr(openAttrs, 'stroke');
  const strokeWidthVal = extractSvgAttr(openAttrs, 'stroke-width');
  const strokeLinecapVal = extractSvgAttr(openAttrs, 'stroke-linecap');
  const strokeLinejoinVal = extractSvgAttr(openAttrs, 'stroke-linejoin');
  const classVal = extractSvgAttr(openAttrs, 'class');

  const fillAttr = fillVal ? ` fill="${fillVal}"` : '';
  const strokeAttr = strokeVal ? ` stroke="${strokeVal}"` : '';
  const strokeWidthAttr = strokeWidthVal ? ` stroke-width="${strokeWidthVal}"` : '';
  const strokeLinecapAttr = strokeLinecapVal ? ` stroke-linecap="${strokeLinecapVal}"` : '';
  const strokeLinejoinAttr = strokeLinejoinVal ? ` stroke-linejoin="${strokeLinejoinVal}"` : '';

  const rootClasses = classVal
    ? classVal
        .split(/\s+/)
        .map((c) => c.trim())
        .filter((c) => /^[a-zA-Z0-9_-]+$/.test(c))
    : [];
  const classAttr = rootClasses.length > 0 ? ` class="${rootClasses.join(' ')}"` : '';

  let inner = trimmed.slice(openMatch.index! + openMatch[0].length, closeIdx);

  // Strip scripts, foreignObject, and inline JS event handlers/URLs
  inner = inner
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*["']\s*javascript:[^"']*["']/gi, '');

  // Strip or scope inline <style> rules so they cannot leak globally
  const styleChunks: string[] = [];
  inner = inner.replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, (_m, cssText: string) => {
    if (!options?.stripStyle && scopeClass) {
      const scoped = scopePluginSvgCss(cssText, scopeClass, rootClasses);
      if (scoped) styleChunks.push(scoped);
    }
    return '';
  });

  // Namespace internal IDs (both single- and double-quoted) to prevent collisions
  inner = inner
    .replace(/\bid\s*=\s*"([^"]+)"/g, `id="${idPrefix}$1"`)
    .replace(/\bid\s*=\s*'([^']+)'/g, `id="${idPrefix}$1"`)
    .replace(/url\(\s*['"]?#([^)'"]+)['"]?\s*\)/g, `url(#${idPrefix}$1)`)
    .replace(/\b((?:xlink:)?href)\s*=\s*"#([^"]+)"/g, `$1="#${idPrefix}$2"`)
    .replace(/\b((?:xlink:)?href)\s*=\s*'#([^']+)'/g, `$1="#${idPrefix}$2"`);

  const styleBlock = styleChunks.length > 0 ? `<style>${styleChunks.join('\n')}</style>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg"${classAttr} viewBox="${viewBox}"${fillAttr}${strokeAttr}${strokeWidthAttr}${strokeLinecapAttr}${strokeLinejoinAttr} aria-hidden="true">${styleBlock}${inner}</svg>`;
}

export function getPluginBadgeChar(manifest: PluginManifest): string {
  const raw = (manifest.badgeChar || manifest.shortTitle || manifest.name || '?').trim();
  return Array.from(raw)[0] || '?';
}

export interface PluginIconProps {
  manifest: PluginManifest;
  size?: number;
  customSize?: number;
  className?: string;
  fallbackClassName?: string;
}

export const PluginIcon: React.FC<PluginIconProps> = ({
  manifest,
  size = 16,
  customSize,
  className,
  fallbackClassName
}) => {
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const scopeClass = `plg-svg-${safeId}`;
  const idPrefix = `plg_${safeId}_`;

  const scopedSvg = useMemo(() => {
    if (!manifest.iconSvg) return null;
    return sanitizeAndScopePluginSvg(manifest.iconSvg, scopeClass, idPrefix);
  }, [manifest.iconSvg, scopeClass, idPrefix]);

  if (scopedSvg) {
    const px = customSize ?? size;
    return (
      <span
        className={`plg-custom-svg ${scopeClass}${className ? ` ${className}` : ''}`}
        style={{ width: px, height: px }}
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: scopedSvg }}
      />
    );
  }

  if (manifest.icon) {
    return <UiIcon name={manifest.icon} size={size} className={className} />;
  }

  return (
    <span className={fallbackClassName ?? 'sidebar-rail-pin-char'} aria-hidden="true">
      {getPluginBadgeChar(manifest)}
    </span>
  );
};
