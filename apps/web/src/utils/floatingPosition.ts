import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  platform,
  shift,
  size,
  type Middleware,
  type Placement,
  type Platform,
  type ReferenceElement,
  type VirtualElement
} from '@floating-ui/dom';
import { getLogicalViewportSize, getViewportZoom } from './uiScale';

export type { Placement, ReferenceElement, VirtualElement };

export interface FloatingOverlayOptions {
  placement?: Placement;
  offsetPx?: number;
  crossAxisOffsetPx?: number;
  padding?: number;
  matchReferenceWidth?: boolean;
  minWidthFloor?: number;
  maxWidthCap?: number;
  maxHeightCap?: number;
  minHeightFloor?: number;
  shiftCrossAxis?: boolean;
  flipAlignment?: boolean;
}

export interface FloatingOverlayPosition {
  x: number;
  y: number;
  placement: Placement;
  maxHeight?: number;
  minWidth?: number;
  maxWidth?: number;
}

function safeViewportZoom(): number {
  const z = getViewportZoom();
  return Number.isFinite(z) && z > 0 ? z : 1;
}

function getOffsetParentOriginLogical(
  offsetParent: Element,
  z: number
): { x: number; y: number } {
  const raw = offsetParent.getBoundingClientRect();
  return {
    x: raw.left / z + (offsetParent instanceof HTMLElement ? offsetParent.clientLeft : 0),
    y: raw.top / z + (offsetParent instanceof HTMLElement ? offsetParent.clientTop : 0)
  };
}

/**
 * Custom `@floating-ui/dom` platform adapter that normalizes all rects into
 * TGrid's zoomed logical CSS pixel coordinate space (`rawViewportPx / getViewportZoom()`).
 *
 * Because TGrid applies `document.documentElement.style.zoom` (80%–150%),
 * `getBoundingClientRect()` and pointer `clientX`/`clientY` are in unzoomed
 * viewport pixels while `position: fixed` `left`/`top` and `offsetWidth`/`offsetHeight`
 * are in zoomed logical pixels. Dividing reference/offsetParent rects by `z` once
 * here keeps `offset`, `flip`, `shift`, and `size` pixel-accurate at every zoom level.
 */
export const scaledPlatform: Platform = {
  ...platform,
  async getElementRects({ reference, floating, strategy }) {
    const z = safeViewportZoom();
    const [floatingDims, offsetParent] = await Promise.all([
      platform.getDimensions(floating),
      platform.getOffsetParent(floating)
    ]);

    const rawRef = reference.getBoundingClientRect();
    let refX = rawRef.left / z;
    let refY = rawRef.top / z;
    const refWidth = rawRef.width / z;
    const refHeight = rawRef.height / z;

    if (offsetParent instanceof HTMLElement) {
      const origin = getOffsetParentOriginLogical(offsetParent, z);
      refX -= origin.x;
      refY -= origin.y;
      if (strategy !== 'fixed') {
        refX += offsetParent.scrollLeft;
        refY += offsetParent.scrollTop;
      }
    }

    return {
      reference: {
        x: refX,
        y: refY,
        width: refWidth,
        height: refHeight
      },
      floating: {
        x: 0,
        y: 0,
        width: floatingDims.width,
        height: floatingDims.height
      }
    };
  },
  async getClippingRect({ boundary }) {
    const { width, height } = getLogicalViewportSize();
    const viewportRect = { x: 0, y: 0, width, height };
    if (
      typeof boundary === 'object' &&
      boundary !== null &&
      !Array.isArray(boundary) &&
      !(boundary instanceof Element)
    ) {
      const left = Math.max(viewportRect.x, boundary.x);
      const top = Math.max(viewportRect.y, boundary.y);
      const right = Math.min(viewportRect.x + viewportRect.width, boundary.x + boundary.width);
      const bottom = Math.min(viewportRect.y + viewportRect.height, boundary.y + boundary.height);
      return {
        x: left,
        y: top,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top)
      };
    }
    return viewportRect;
  },
  async convertOffsetParentRelativeRectToViewportRelativeRect({ rect, offsetParent, strategy }) {
    if (offsetParent instanceof HTMLElement) {
      const z = safeViewportZoom();
      const origin = getOffsetParentOriginLogical(offsetParent, z);
      const scrollX = strategy !== 'fixed' ? offsetParent.scrollLeft : 0;
      const scrollY = strategy !== 'fixed' ? offsetParent.scrollTop : 0;
      return {
        x: rect.x - scrollX + origin.x,
        y: rect.y - scrollY + origin.y,
        width: rect.width,
        height: rect.height
      };
    }
    return rect;
  },
  getScale() {
    return { x: 1, y: 1 };
  }
};

/**
 * Returns the nearest enclosing Top-Layer modal `<dialog>` (`:modal`) so popovers
 * inside true Top-Layer dialogs are not obscured; otherwise returns `document.body`
 * so popovers participate in the root z-index hierarchy (above non-modal dialogs and floating docks).
 */
export function getOverlayPortalContainer(anchorEl?: Element | null): HTMLElement {
  const dialog = anchorEl?.closest?.('dialog');
  if (dialog instanceof HTMLElement) {
    try {
      if (typeof dialog.matches === 'function' && dialog.matches(':modal')) {
        return dialog;
      }
    } catch {
      // ignore unsupported :modal selector
    }
  }
  return document.body;
}

/**
 * Creates a `@floating-ui/dom` virtual reference at a raw viewport pointer point
 * (`MouseEvent.clientX`, `MouseEvent.clientY`). Do NOT pre-divide by zoom;
 * `scaledPlatform` normalizes by `getViewportZoom()` uniformly.
 */
export function createVirtualPointReference(clientX: number, clientY: number): VirtualElement {
  const x = Number.isFinite(clientX) ? clientX : 0;
  const y = Number.isFinite(clientY) ? clientY : 0;
  return {
    getBoundingClientRect() {
      return {
        x,
        y,
        left: x,
        top: y,
        right: x,
        bottom: y,
        width: 0,
        height: 0
      };
    }
  };
}

/**
 * Creates a `@floating-ui/dom` virtual reference from a raw viewport rect
 * (such as `el.getBoundingClientRect()`). Do NOT pre-divide by zoom.
 */
export function createVirtualRectReference(
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>
): VirtualElement {
  return {
    getBoundingClientRect() {
      return {
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height
      };
    }
  };
}

export async function computeFloatingOverlayPosition(
  reference: ReferenceElement,
  floatingEl: HTMLElement,
  opts: FloatingOverlayOptions = {}
): Promise<FloatingOverlayPosition> {
  const {
    placement = 'bottom-start',
    offsetPx = 4,
    crossAxisOffsetPx = 0,
    padding = 8,
    matchReferenceWidth = false,
    minWidthFloor = 120,
    maxWidthCap = 260,
    maxHeightCap,
    minHeightFloor = 72,
    shiftCrossAxis = true,
    flipAlignment = true
  } = opts;

  const hasMaxHeightCap =
    typeof maxHeightCap === 'number' && !Number.isNaN(maxHeightCap) && maxHeightCap > 0;
  const safeMaxHeightCap = hasMaxHeightCap
    ? Number.isFinite(maxHeightCap)
      ? Math.max(minHeightFloor, maxHeightCap)
      : Number.POSITIVE_INFINITY
    : undefined;

  // Restore uncapped height cap before measuring so `flip()` evaluates natural height
  // instead of a previously shrunk `maxHeight` from an earlier scroll position.
  if (safeMaxHeightCap !== undefined) {
    floatingEl.style.maxHeight = Number.isFinite(safeMaxHeightCap) ? `${safeMaxHeightCap}px` : '';
  }

  let computedMaxHeight: number | undefined =
    safeMaxHeightCap !== undefined && Number.isFinite(safeMaxHeightCap)
      ? safeMaxHeightCap
      : undefined;
  let computedMinWidth: number | undefined;
  let computedMaxWidth: number | undefined;

  const middleware: Array<Middleware | false | null | undefined> = [
    offsetPx !== 0 || crossAxisOffsetPx !== 0
      ? offset({ mainAxis: offsetPx, crossAxis: crossAxisOffsetPx })
      : null,
    flip({
      padding,
      flipAlignment,
      fallbackStrategy: 'bestFit'
    }),
    shift({
      padding,
      crossAxis: shiftCrossAxis
    }),
    matchReferenceWidth || safeMaxHeightCap !== undefined
      ? size({
          padding,
          apply({ rects, availableHeight }) {
            if (matchReferenceWidth) {
              const { width: vw } = getLogicalViewportSize();
              const maxAllowedWidth = Math.max(minWidthFloor, Math.floor(vw - padding * 2));
              const minW = Math.min(
                Math.max(Math.round(rects.reference.width), minWidthFloor),
                maxAllowedWidth
              );
              const maxW = Math.min(Math.max(minW, maxWidthCap), maxAllowedWidth);
              computedMinWidth = minW;
              computedMaxWidth = maxW;
              floatingEl.style.minWidth = `${minW}px`;
              floatingEl.style.maxWidth = `${maxW}px`;
            }
            if (safeMaxHeightCap !== undefined) {
              const nextMaxH = Math.max(
                minHeightFloor,
                Math.min(safeMaxHeightCap, Math.floor(availableHeight))
              );
              computedMaxHeight = nextMaxH;
              floatingEl.style.maxHeight = `${nextMaxH}px`;
            }
          }
        })
      : null
  ];

  const result = await computePosition(reference, floatingEl, {
    placement,
    strategy: 'fixed',
    platform: scaledPlatform,
    middleware
  });

  return {
    x: Math.round(result.x),
    y: Math.round(result.y),
    placement: result.placement,
    maxHeight: computedMaxHeight,
    minWidth: computedMinWidth,
    maxWidth: computedMaxWidth
  };
}

export function bindFloatingOverlay(
  reference: ReferenceElement,
  floatingEl: HTMLElement,
  onUpdate: (pos: FloatingOverlayPosition) => void,
  opts?: FloatingOverlayOptions
): () => void {
  let disposed = false;
  let runSeq = 0;
  let last: FloatingOverlayPosition | null = null;

  const update = () => {
    const seq = ++runSeq;
    void computeFloatingOverlayPosition(reference, floatingEl, opts).then((next) => {
      if (disposed || seq !== runSeq) return;
      if (
        last &&
        last.x === next.x &&
        last.y === next.y &&
        last.placement === next.placement &&
        last.maxHeight === next.maxHeight &&
        last.minWidth === next.minWidth &&
        last.maxWidth === next.maxWidth
      ) {
        return;
      }
      last = next;
      onUpdate(next);
    });
  };

  const cleanup = autoUpdate(reference, floatingEl, update);
  return () => {
    disposed = true;
    cleanup();
  };
}
