// Module-level store for decoded WebAudio AudioBuffer instances keyed by tabId.
// Kept outside Zustand state so large Float32 PCM arrays are never cloned or proxied.

const tabAudioBuffers = new Map<string, AudioBuffer>();

export function getTabAudioBuffer(tabId: string): AudioBuffer | null {
  if (!tabId) return null;
  return tabAudioBuffers.get(tabId) ?? null;
}

export function setTabAudioBuffer(tabId: string, buffer: AudioBuffer | null): void {
  if (!tabId) return;
  if (buffer && buffer.length > 0 && buffer.duration > 0) {
    tabAudioBuffers.set(tabId, buffer);
  } else {
    tabAudioBuffers.delete(tabId);
  }
}

export function deleteTabAudioBuffer(tabId: string): void {
  if (!tabId) return;
  tabAudioBuffers.delete(tabId);
}

export function clearAllTabAudioBuffers(): void {
  tabAudioBuffers.clear();
}
