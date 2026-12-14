/**
 * Bounded in-memory TTL cache and sliding-window rate limiter.
 *
 * JavaScript Map preserves insertion order, so deleting and re-inserting on hit
 * gives O(1) LRU ordering. On capacity overflow, expired entries are evicted
 * first; if still full, the least-recently-used entries are evicted.
 */

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

export class BoundedTtlCache<V> {
  private readonly store = new Map<string, CacheEntry<V>>();

  constructor(
    private readonly maxSize: number,
    private readonly defaultTtlMs: number,
  ) {
    if (maxSize < 1) throw new Error('BoundedTtlCache maxSize must be >= 1');
  }

  get(key: string, now: number = Date.now()): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (now >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency for LRU eviction
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, ttlMs: number = this.defaultTtlMs, now: number = Date.now()): void {
    this.store.delete(key);

    if (this.store.size >= this.maxSize) {
      this.evictExpired(now);
    }
    while (this.store.size >= this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }

    this.store.set(key, { value, expiresAt: now + ttlMs });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }

  private evictExpired(now: number): void {
    for (const [k, entry] of this.store.entries()) {
      if (now >= entry.expiresAt) {
        this.store.delete(k);
      }
    }
  }
}

interface RateLimitEntry {
  count: number;
  windowStart: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSec: number;
}

export class SlidingWindowRateLimiter {
  private readonly store = new Map<string, RateLimitEntry>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxEntries: number = 2000,
  ) {
    if (maxEntries < 1) throw new Error('SlidingWindowRateLimiter maxEntries must be >= 1');
  }

  check(key: string, now: number = Date.now()): RateLimitDecision {
    const existing = this.store.get(key);
    if (existing && now - existing.windowStart < this.windowMs) {
      // Refresh recency
      this.store.delete(key);
      this.store.set(key, existing);
      if (existing.count >= this.limit) {
        const remainingMs = this.windowMs - (now - existing.windowStart);
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)),
        };
      }
      existing.count += 1;
      return { allowed: true, retryAfterSec: 0 };
    }

    if (existing) {
      this.store.delete(key);
    }

    if (this.store.size >= this.maxEntries) {
      this.evictExpired(now);
    }
    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }

    this.store.set(key, { count: 1, windowStart: now });
    return { allowed: true, retryAfterSec: 0 };
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }

  private evictExpired(now: number): void {
    for (const [k, entry] of this.store.entries()) {
      if (now - entry.windowStart >= this.windowMs) {
        this.store.delete(k);
      }
    }
  }
}
