export type TabNavKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

export interface TabLike {
  id: string;
}

/**
 * Resolve the target tab index for roving-tabindex keyboard navigation.
 * Supports ArrowLeft, ArrowRight, Home, and End with wraparound.
 * Returns null for unrelated keys or an empty tab list.
 */
export function resolveTabNavIndex(
  currentIndex: number,
  tabCount: number,
  key: string
): number | null {
  if (tabCount <= 0 || currentIndex < 0 || currentIndex >= tabCount) {
    return null;
  }
  switch (key) {
    case 'ArrowLeft':
      return (currentIndex - 1 + tabCount) % tabCount;
    case 'ArrowRight':
      return (currentIndex + 1) % tabCount;
    case 'Home':
      return 0;
    case 'End':
      return tabCount - 1;
    default:
      return null;
  }
}

/**
 * Determine the preferred next tab ID to focus if the tab at `closingIndex` is closed.
 * Prefers the next tab (same index after removal), falling back to the previous tab.
 */
export function getNextFocusCandidateOnClose(
  tabs: ReadonlyArray<TabLike>,
  closingIndex: number
): string | null {
  if (closingIndex < 0 || closingIndex >= tabs.length) {
    return null;
  }
  if (closingIndex + 1 < tabs.length) {
    return tabs[closingIndex + 1].id;
  }
  if (closingIndex - 1 >= 0) {
    return tabs[closingIndex - 1].id;
  }
  return null;
}

/**
 * Resolve which remaining tab should receive DOM focus after a tab close settles.
 */
export function resolvePostCloseFocusTabId(
  remainingTabs: ReadonlyArray<TabLike>,
  preferredNextId: string | null,
  activeTabId: string
): string | null {
  if (remainingTabs.length === 0) {
    return null;
  }
  if (preferredNextId && remainingTabs.some((t) => t.id === preferredNextId)) {
    return preferredNextId;
  }
  if (activeTabId && remainingTabs.some((t) => t.id === activeTabId)) {
    return activeTabId;
  }
  return remainingTabs[0].id;
}
