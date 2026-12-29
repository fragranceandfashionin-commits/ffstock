/**
 * Lightweight, zero-dependency in-memory cache and request deduplication manager.
 * - Deduplicates concurrent in-flight promises (prevents 20+ simultaneous requests hitting Supabase).
 * - Provides short-lived stale-while-revalidate caching for rarely-changing datasets (stages, suppliers, items).
 * - Allows explicit invalidation when records are created, updated, or deleted.
 */

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number;
}

const cacheStore = new Map<string, CacheEntry<unknown>>();
const inFlightPromises = new Map<string, Promise<unknown>>();
const DEFAULT_MAX_CACHE_ENTRIES = 100;

function writeCacheEntry<T>(
  key: string,
  data: T,
  ttlMs: number,
  maxEntries: number = DEFAULT_MAX_CACHE_ENTRIES
): void {
  // Delete first so updating an existing key refreshes recency without evicting another entry
  if (cacheStore.has(key)) {
    cacheStore.delete(key);
  }
  while (cacheStore.size >= maxEntries) {
    const oldestKey = cacheStore.keys().next().value;
    if (oldestKey === undefined) break;
    cacheStore.delete(oldestKey);
  }
  cacheStore.set(key, {
    data,
    timestamp: Date.now(),
    ttl: ttlMs,
  });
}

/**
 * Compact collision-resistant key suffix for sorted ID lists (preserves prefix matching).
 */
export function buildCompactIdListKey(prefix: string, ids: string[]): string {
  const uniqueIds = Array.from(new Set(ids)).sort();
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < uniqueIds.length; i += 1) {
    const id = uniqueIds[i];
    for (let j = 0; j < id.length; j += 1) {
      const ch = id.charCodeAt(j);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ (ch + j), 0x85ebca6b);
    }
    h1 = Math.imul(h1 ^ 0x7c, 0x01000193);
    h2 = Math.imul(h2 ^ i, 0xc2b2ae35);
  }
  return `${prefix}${uniqueIds.length}_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

// Default TTLs in milliseconds
export const CACHE_TTL = {
  STAGES: 10 * 60 * 1000,    // 10 minutes (stages almost never change)
  SUPPLIERS: 2 * 60 * 1000,  // 2 minutes
  ITEMS: 2 * 60 * 1000,      // 2 minutes
  SHORT: 30 * 1000,          // 30 seconds
} as const;

/**
 * Executes `fetcher` with in-flight deduplication and optional TTL caching.
 * If a request with `key` is already in flight, all callers await the same single promise.
 */
export async function fetchWithCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  ttlMs: number = 0
): Promise<T> {
  // 1. Check TTL cache if enabled (touch-on-get for true LRU order; drop expired entries)
  if (ttlMs > 0) {
    const entry = cacheStore.get(key) as CacheEntry<T> | undefined;
    if (entry) {
      if (Date.now() - entry.timestamp < entry.ttl) {
        cacheStore.delete(key);
        cacheStore.set(key, entry);
        return entry.data;
      }
      cacheStore.delete(key);
    }
  }

  // 2. Check if identical request is currently in-flight
  const existingPromise = inFlightPromises.get(key) as Promise<T> | undefined;
  if (existingPromise) {
    return existingPromise;
  }

  // 3. Initiate request and register promise for deduplication
  const promise = fetcher()
    .then((data) => {
      if (ttlMs > 0) {
        writeCacheEntry(key, data, ttlMs);
      }
      return data;
    })
    .finally(() => {
      inFlightPromises.delete(key);
    });

  inFlightPromises.set(key, promise);
  return promise;
}

/**
 * Invalidate a specific cache key or all keys matching a prefix.
 */
export function invalidateCache(prefix?: string): void {
  if (!prefix) {
    cacheStore.clear();
    return;
  }
  for (const key of cacheStore.keys()) {
    if (key.startsWith(prefix)) {
      cacheStore.delete(key);
    }
  }
}

/**
 * Manually update the cache entry for a given key.
 */
export function setCacheData<T>(key: string, data: T, ttlMs: number): void {
  writeCacheEntry(key, data, ttlMs);
}
