import React, { useId, useMemo } from 'react';
import { UiIcon } from '../Icons';
import type { PluginManifest } from '../../plugins/types';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Strict whitelist of safe geometric/structural SVG elements (exact canonical SVG names). */
const ALLOWED_SVG_TAGS = new Set<string>([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'defs',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
  'use'
]);

/** Strict whitelist of safe SVG attributes (excluding all on* handlers and style). */
const ALLOWED_COMMON_ATTRS = new Set<string>([
  'id',
  'class',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'transform',
  'clip-path',
  'clip-rule',
  'mask',
  'vector-effect',
  'color',
  'display',
  'visibility',
  'paint-order',
  'shape-rendering'
]);

const ALLOWED_TAG_ATTRS: Record<string, ReadonlySet<string>> = {
  svg: new Set(['viewBox', 'preserveAspectRatio']),
  path: new Set(['d', 'pathLength']),
  rect: new Set(['x', 'y', 'width', 'height', 'rx', 'ry', 'pathLength']),
  circle: new Set(['cx', 'cy', 'r', 'pathLength']),
  ellipse: new Set(['cx', 'cy', 'rx', 'ry', 'pathLength']),
  line: new Set(['x1', 'y1', 'x2', 'y2', 'pathLength']),
  polyline: new Set(['points', 'pathLength']),
  polygon: new Set(['points', 'pathLength']),
  linearGradient: new Set(['x1', 'y1', 'x2', 'y2', 'gradientUnits', 'gradientTransform', 'spreadMethod']),
  radialGradient: new Set(['cx', 'cy', 'r', 'fx', 'fy', 'fr', 'gradientUnits', 'gradientTransform', 'spreadMethod']),
  stop: new Set(['offset', 'stop-color', 'stop-opacity']),
  clipPath: new Set(['clipPathUnits']),
  mask: new Set(['x', 'y', 'width', 'height', 'maskUnits', 'maskContentUnits']),
  use: new Set(['x', 'y', 'width', 'height', 'href', 'xlink:href'])
};

const VALID_ID_RE = /^[a-zA-Z_][a-zA-Z0-9_.:-]*$/;
const SAFE_CLASS_TOKEN_RE = /^[a-zA-Z0-9_-]+$/;
const DANGEROUS_URI_RE = /(?:javascript|vbscript|data)\s*:/i;
const URL_FUNC_RE = /url\s*\(([^)]*)\)/gi;
const LOCAL_HASH_REF_RE = /^\s*['"]?#([a-zA-Z_][a-zA-Z0-9_.:-]*)['"]?\s*$/;

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeSvgAttrValue(
  tagName: string,
  attrName: string,
  rawValue: string,
  idPrefix: string
): { name: string; value: string } | null {
  const lowerName = attrName.toLowerCase();
  // Explicitly reject event handlers and inline style attributes
  if (lowerName.startsWith('on') || lowerName === 'style') {
    return null;
  }

  const tagSpecific = ALLOWED_TAG_ATTRS[tagName];
  if (!ALLOWED_COMMON_ATTRS.has(attrName) && !(tagSpecific && tagSpecific.has(attrName))) {
    return null;
  }

  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  // Reject dangerous URI schemes or CSS expressions anywhere in attribute values
  if (DANGEROUS_URI_RE.test(trimmed) || /expression\s*\(/i.test(trimmed)) {
    return null;
  }

  if (attrName === 'id') {
    if (!VALID_ID_RE.test(trimmed)) return null;
    return { name: 'id', value: `${idPrefix}${trimmed}` };
  }

  if (attrName === 'class') {
    const safeClasses = trimmed
      .split(/\s+/)
      .map((c) => c.trim())
      .filter((c) => SAFE_CLASS_TOKEN_RE.test(c));
    if (safeClasses.length === 0) return null;
    return { name: 'class', value: safeClasses.join(' ') };
  }

  // <use> href / xlink:href may only point to same-document #id references
  if (attrName === 'href' || attrName === 'xlink:href') {
    if (tagName !== 'use') return null;
    if (!trimmed.startsWith('#')) return null;
    const targetId = trimmed.slice(1);
    if (!VALID_ID_RE.test(targetId)) return null;
    return { name: 'href', value: `#${idPrefix}${targetId}` };
  }

  // Any url(...) reference (e.g., fill, stroke, clip-path, mask) must be a same-document #id
  if (/url\s*\(/i.test(trimmed)) {
    let invalidUrl = false;
    const rewritten = trimmed.replace(URL_FUNC_RE, (_match, inner: string) => {
      const refMatch = inner.match(LOCAL_HASH_REF_RE);
      if (!refMatch) {
        invalidUrl = true;
        return '';
      }
      return `url(#${idPrefix}${refMatch[1]})`;
    });
    if (invalidUrl) return null;
    return { name: attrName, value: rewritten };
  }

  return { name: attrName, value: trimmed };
}

function serializeSanitizedSvgElement(
  el: Element,
  idPrefix: string,
  isRoot: boolean
): string {
  const tagName = el.localName;
  if (!ALLOWED_SVG_TAGS.has(tagName)) {
    return '';
  }
  if (!isRoot && tagName === 'svg') {
    // Disallow nested <svg> elements
    return '';
  }

  const attrsMap = new Map<string, string>();
  let hasViewBox = false;

  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    const attrName = attr.name;
    const sanitized = sanitizeSvgAttrValue(tagName, attrName, attr.value, idPrefix);
    if (!sanitized) continue;
    if (sanitized.name === 'viewBox') {
      hasViewBox = true;
    }
    attrsMap.set(sanitized.name, sanitized.value);
  }

  const serializedAttrs: string[] = [];
  if (isRoot) {
    serializedAttrs.push(`xmlns="${SVG_NS}"`);
    if (!hasViewBox) {
      serializedAttrs.push('viewBox="0 0 16 16"');
    }
  }
  for (const [k, v] of attrsMap.entries()) {
    serializedAttrs.push(`${k}="${escapeXmlAttr(v)}"`);
  }
  if (isRoot) {
    serializedAttrs.push('aria-hidden="true"');
  }

  const childrenOut: string[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    // Element nodes only (nodeType === 1); text/comment/CDATA/PI nodes are stripped
    if (child.nodeType === 1) {
      const chunk = serializeSanitizedSvgElement(child as Element, idPrefix, false);
      if (chunk) childrenOut.push(chunk);
    }
  }

  const attrStr = serializedAttrs.length > 0 ? ` ${serializedAttrs.join(' ')}` : '';
  if (childrenOut.length === 0 && !isRoot) {
    return `<${tagName}${attrStr} />`;
  }
  return `<${tagName}${attrStr}>${childrenOut.join('')}</${tagName}>`;
}

/**
 * Strictly sanitizes a plugin-supplied SVG string using DOMParser + recursive element/attribute
 * whitelisting. Strips all scripting, style, foreignObject, animation, external URI, and event
 * handler vectors. Safely returns `null` when DOMParser is unavailable (e.g. Node tests).
 */
export function sanitizeAndScopePluginSvg(
  rawSvg: string,
  _scopeClass: string,
  idPrefix: string,
  _options?: { stripStyle?: boolean }
): string | null {
  if (typeof rawSvg !== 'string') return null;
  const trimmed = rawSvg.trim();
  if (!trimmed) return null;

  // Safe fallback in Node / headless test environments without DOMParser
  if (typeof DOMParser === 'undefined') {
    return null;
  }

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(trimmed, 'image/svg+xml');
  } catch {
    return null;
  }

  if (!doc || !doc.documentElement) return null;
  if (doc.getElementsByTagName('parsererror').length > 0) return null;

  const root = doc.documentElement;
  if (root.localName !== 'svg') return null;
  if (root.namespaceURI && root.namespaceURI !== SVG_NS) return null;

  const safePrefix = idPrefix.replace(/[^a-zA-Z0-9_-]/g, '');
  const sanitized = serializeSanitizedSvgElement(root, safePrefix, true);
  return sanitized || null;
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
