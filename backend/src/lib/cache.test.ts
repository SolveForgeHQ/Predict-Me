import { describe, it, expect } from 'vitest';
import { BoundedTtlCache, SlidingWindowRateLimiter } from './cache';

describe('BoundedTtlCache', () => {
  it('expires entries past their TTL', () => {
    const cache = new BoundedTtlCache<string>(10, 1000);
    cache.set('k1', 'v1', 1000, 100);
    expect(cache.get('k1', 500)).toBe('v1');
    expect(cache.get('k1', 1100)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('evicts expired entries before evicting active ones when full', () => {
    const cache = new BoundedTtlCache<string>(2, 1000);
    cache.set('expired', 'old', 500, 0);
    cache.set('fresh', 'live', 5000, 100);
    // At t=600, 'expired' is expired while 'fresh' is still valid
    cache.set('new', 'v3', 5000, 600);
    expect(cache.size).toBe(2);
    expect(cache.get('expired', 600)).toBeUndefined();
    expect(cache.get('fresh', 600)).toBe('live');
    expect(cache.get('new', 600)).toBe('v3');
  });

  it('evicts least-recently-used entry when all entries are active', () => {
    const cache = new BoundedTtlCache<string>(2, 5000);
    cache.set('a', '1', 5000, 0);
    cache.set('b', '2', 5000, 1);
    // Access 'a' so 'b' becomes least-recently-used
    expect(cache.get('a', 2)).toBe('1');
    cache.set('c', '3', 5000, 3);
    expect(cache.size).toBe(2);
    expect(cache.get('a', 4)).toBe('1');
    expect(cache.get('b', 4)).toBeUndefined();
    expect(cache.get('c', 4)).toBe('3');
  });
});

describe('SlidingWindowRateLimiter', () => {
  it('enforces per-key limit and resets after window', () => {
    const rl = new SlidingWindowRateLimiter(3, 60_000, 100);
    expect(rl.check('1.1.1.1', 1000).allowed).toBe(true);
    expect(rl.check('1.1.1.1', 2000).allowed).toBe(true);
    expect(rl.check('1.1.1.1', 3000).allowed).toBe(true);

    const blocked = rl.check('1.1.1.1', 4000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBe(57);

    // Other IP is unaffected
    expect(rl.check('2.2.2.2', 4000).allowed).toBe(true);

    // After window elapses, allowed again
    expect(rl.check('1.1.1.1', 61_000).allowed).toBe(true);
  });

  it('bounds map size by evicting expired then oldest entries', () => {
    const rl = new SlidingWindowRateLimiter(5, 1000, 2);
    rl.check('ip1', 0);
    rl.check('ip2', 500);
    // At t=1200, ip1 is expired while ip2 is still within window
    rl.check('ip3', 1200);
    expect(rl.size).toBe(2);

    // Adding ip4 while ip2 & ip3 are active evicts oldest (ip2)
    rl.check('ip4', 1300);
    expect(rl.size).toBe(2);
  });
});
