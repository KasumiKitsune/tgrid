/**
 * Lightweight in-memory LRU cache for original raw bytes of recovered Praat files.
 *
 * Allows re-decoding with a different encoding or re-running recovery with different
 * issue toggles / strategies without re-reading from disk or losing Web File bytes.
 */

export const RECOVERY_RAW_CACHE_MAX_ENTRIES = 24;
export const RECOVERY_RAW_CACHE_MAX_TOTAL_BYTES = 32 * 1024 * 1024;

const cache = new Map<string, Uint8Array>();
let totalBytes = 0;
let nextSeq = 1;

function makeCacheKey(): string {
  const seq = nextSeq++;
  return `raw_${seq}_${Date.now().toString(36)}`;
}

function evictOldestIfNeeded(incomingByteLength: number): void {
  while (
    cache.size > 0 &&
    (cache.size >= RECOVERY_RAW_CACHE_MAX_ENTRIES ||
      totalBytes + incomingByteLength > RECOVERY_RAW_CACHE_MAX_TOTAL_BYTES)
  ) {
    const oldest = cache.entries().next().value as [string, Uint8Array] | undefined;
    if (!oldest) break;
    const [oldestKey, oldestBytes] = oldest;
    cache.delete(oldestKey);
    totalBytes = Math.max(0, totalBytes - oldestBytes.byteLength);
  }
}

/**
 * Stores a defensive copy of raw file bytes and returns its cache key.
 * If the payload exceeds `RECOVERY_RAW_CACHE_MAX_TOTAL_BYTES`, it is not cached
 * and an empty string is returned.
 */
export function putRecoveryRawBytes(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) {
    return '';
  }
  if (bytes.byteLength > RECOVERY_RAW_CACHE_MAX_TOTAL_BYTES) {
    return '';
  }
  const copy = bytes.slice();
  evictOldestIfNeeded(copy.byteLength);
  const key = makeCacheKey();
  cache.set(key, copy);
  totalBytes += copy.byteLength;
  return key;
}

/**
 * Retrieves cached raw bytes by key and refreshes LRU recency.
 */
export function getRecoveryRawBytes(key?: string): Uint8Array | null {
  if (!key) return null;
  const entry = cache.get(key);
  if (!entry) return null;
  // Refresh LRU order
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

/**
 * Deletes a single cached raw-bytes entry if present.
 */
export function deleteRecoveryRawBytes(key?: string): void {
  if (!key) return;
  const entry = cache.get(key);
  if (!entry) return;
  cache.delete(key);
  totalBytes = Math.max(0, totalBytes - entry.byteLength);
}

/**
 * Clears all entries from the raw-bytes LRU cache.
 */
export function clearRecoveryRawBytes(): void {
  cache.clear();
  totalBytes = 0;
}

/**
 * Returns current cache occupancy statistics (useful for diagnostics and tests).
 */
export function getRecoveryRawCacheStats(): { entries: number; totalBytes: number } {
  return { entries: cache.size, totalBytes };
}
