// Module-level bounded LRU store for decoded WebAudio AudioBuffer instances keyed by tabId.
// Kept outside Zustand state so large Float32 PCM arrays are never cloned or proxied,
// while bounding multi-tab resident PCM memory.

export const MAX_TAB_AUDIO_BUFFERS = 6;

const tabAudioBuffers = new Map<string, AudioBuffer>();
let protectedTabId: string | null = null;

export function setActiveTabAudioProtection(tabId: string | null): void {
  protectedTabId = tabId || null;
  if (protectedTabId) {
    const hit = tabAudioBuffers.get(protectedTabId);
    if (hit) {
      tabAudioBuffers.delete(protectedTabId);
      tabAudioBuffers.set(protectedTabId, hit);
    }
  }
}

export function getTabAudioBuffer(tabId: string): AudioBuffer | null {
  if (!tabId) return null;
  const hit = tabAudioBuffers.get(tabId);
  if (!hit) return null;
  // Refresh LRU recency
  tabAudioBuffers.delete(tabId);
  tabAudioBuffers.set(tabId, hit);
  return hit;
}

export function setTabAudioBuffer(tabId: string, buffer: AudioBuffer | null): void {
  if (!tabId) return;
  tabAudioBuffers.delete(tabId);
  if (buffer && buffer.length > 0 && buffer.duration > 0) {
    tabAudioBuffers.set(tabId, buffer);
    while (tabAudioBuffers.size > MAX_TAB_AUDIO_BUFFERS) {
      let victimKey: string | undefined;
      for (const k of tabAudioBuffers.keys()) {
        if (k === tabId || (protectedTabId && k === protectedTabId)) continue;
        victimKey = k;
        break;
      }
      if (victimKey === undefined) break;
      tabAudioBuffers.delete(victimKey);
    }
  }
}

export function deleteTabAudioBuffer(tabId: string): void {
  if (!tabId) return;
  tabAudioBuffers.delete(tabId);
}

export function clearAllTabAudioBuffers(): void {
  tabAudioBuffers.clear();
}
