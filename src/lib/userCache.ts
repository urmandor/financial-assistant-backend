/**
 * In-memory TTL cache for user metadata (categories, rules, accounts, people, buckets, assumptions).
 * Cloudflare Workers retains isolate memory across requests within the same region.
 */

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<any>>();

const DEFAULT_TTL_MS = 3 * 60 * 1000; // 3 minutes

export function getCachedUserMetadata<T>(userId: string): T | null {
  if (!userId) return null;
  const entry = cache.get(`user_meta:${userId}`);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(`user_meta:${userId}`);
    return null;
  }
  return entry.data as T;
}

export function setCachedUserMetadata<T>(userId: string, data: T, ttlMs: number = DEFAULT_TTL_MS): void {
  if (!userId) return;
  cache.set(`user_meta:${userId}`, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

export function invalidateUserCache(userId: string): void {
  if (!userId) return;
  cache.delete(`user_meta:${userId}`);
}
