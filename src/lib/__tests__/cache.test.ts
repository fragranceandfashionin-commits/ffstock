import { describe, it, expect, beforeEach } from 'vitest';
import { buildCompactIdListKey, fetchWithCache, invalidateCache, setCacheData } from '../cache';

describe('cache.ts', () => {
  beforeEach(() => {
    invalidateCache();
  });

  it('deduplicates concurrent in-flight requests', async () => {
    let callCount = 0;
    const fetcher = async () => {
      callCount++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { id: 1, name: 'Stages' };
    };

    const [res1, res2, res3] = await Promise.all([
      fetchWithCache('test-key', fetcher),
      fetchWithCache('test-key', fetcher),
      fetchWithCache('test-key', fetcher),
    ]);

    expect(callCount).toBe(1);
    expect(res1).toEqual({ id: 1, name: 'Stages' });
    expect(res2).toEqual({ id: 1, name: 'Stages' });
    expect(res3).toEqual({ id: 1, name: 'Stages' });
  });

  it('caches data when ttlMs > 0 and returns cached value on subsequent calls', async () => {
    let callCount = 0;
    const fetcher = async () => {
      callCount++;
      return `result-${callCount}`;
    };

    const first = await fetchWithCache('cached-key', fetcher, 5000);
    const second = await fetchWithCache('cached-key', fetcher, 5000);

    expect(first).toBe('result-1');
    expect(second).toBe('result-1');
    expect(callCount).toBe(1);
  });

  it('invalidates cache when invalidateCache is called without arguments', async () => {
    setCacheData('k1', 'val1', 5000);
    setCacheData('k2', 'val2', 5000);

    invalidateCache();

    let called = false;
    await fetchWithCache('k1', async () => {
      called = true;
      return 'new-val';
    });

    expect(called).toBe(true);
  });

  it('invalidates cache by prefix matching', async () => {
    setCacheData('items', 'items-data', 5000);
    setCacheData('items_caps', 'caps-data', 5000);
    setCacheData('stages', 'stages-data', 5000);

    invalidateCache('items');

    let itemsCalled = false;
    await fetchWithCache('items', async () => {
      itemsCalled = true;
      return 'new-items';
    }, 5000);

    let stagesCalled = false;
    const stageResult = await fetchWithCache('stages', async () => {
      stagesCalled = true;
      return 'new-stages';
    }, 5000);

    expect(itemsCalled).toBe(true);
    expect(stagesCalled).toBe(false);
    expect(stageResult).toBe('stages-data');
  });

  it('bounds cache size with LRU eviction and refreshes recency on reads and overwrites', async () => {
    for (let i = 0; i < 100; i += 1) {
      setCacheData(`k-${i}`, i, 60_000);
    }

    // Touch k-0 via read so k-1 becomes least-recently-used
    const k0 = await fetchWithCache('k-0', async () => -1, 60_000);
    expect(k0).toBe(0);

    // Updating an existing key must NOT evict k-1
    setCacheData('k-2', 222, 60_000);
    const k1Before = await fetchWithCache('k-1', async () => -1, 60_000);
    expect(k1Before).toBe(1);

    // Inserting a 101st distinct key evicts the LRU entry (now k-3, since k-0/k-1/k-2 were touched)
    setCacheData('k-100', 100, 60_000);
    let k3Reloaded = false;
    await fetchWithCache('k-3', async () => {
      k3Reloaded = true;
      return 333;
    }, 60_000);
    expect(k3Reloaded).toBe(true);

    let k0Reloaded = false;
    await fetchWithCache('k-0', async () => {
      k0Reloaded = true;
      return -1;
    }, 60_000);
    expect(k0Reloaded).toBe(false);
  });

  it('compacts batch-id keys deterministically while preserving prefix invalidation', async () => {
    const idsA = ['b-2', 'b-1', 'b-1'];
    const idsB = ['b-1', 'b-2'];
    const dKey = buildCompactIdListKey('dispatches_batches_', idsA);
    const mKey = buildCompactIdListKey('movements_batches_', idsA);
    const aKey = buildCompactIdListKey('allocations_batches_', idsA);

    expect(dKey).toBe(buildCompactIdListKey('dispatches_batches_', idsB));
    expect(dKey.startsWith('dispatches_batches_')).toBe(true);
    expect(mKey.startsWith('movements_batches_')).toBe(true);
    expect(aKey.startsWith('allocations_batches_')).toBe(true);

    const largeList = Array.from({ length: 500 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
    const compactLarge = buildCompactIdListKey('dispatches_batches_', largeList);
    expect(compactLarge.length).toBeLessThan(60);

    setCacheData(dKey, 'd', 60_000);
    setCacheData(mKey, 'm', 60_000);
    setCacheData(aKey, 'a', 60_000);

    invalidateCache('dispatches');
    invalidateCache('movements');
    invalidateCache('allocations');

    const reloadedD = await fetchWithCache(dKey, async () => 'd-new', 60_000);
    const reloadedM = await fetchWithCache(mKey, async () => 'm-new', 60_000);
    const reloadedA = await fetchWithCache(aKey, async () => 'a-new', 60_000);
    expect(reloadedD).toBe('d-new');
    expect(reloadedM).toBe('m-new');
    expect(reloadedA).toBe('a-new');
  });
});
