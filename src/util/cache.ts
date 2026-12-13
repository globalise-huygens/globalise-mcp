// A small LRU cache with a time-to-live and, when sizes are given, a budget for all it holds.
// Promises are cached as well, so concurrent requests for the same resource share one upstream call.

export class LruCache<V> {
  private readonly entries = new Map<string, { value: V; expires: number; size: number }>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly maxSize: number;
  private size = 0;

  /** `maxSize`: the most that the sizes of the entries add up to; a larger entry is not kept at all. */
  constructor(maxEntries: number, ttlMs: number, maxSize = Number.POSITIVE_INFINITY) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.maxSize = maxSize;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires < Date.now()) {
      this.delete(key);
      return undefined;
    }
    // Re-insert to mark as most recently used.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, size = 0): void {
    this.delete(key);
    if (size > this.maxSize) return;
    this.entries.set(key, { value, expires: Date.now() + this.ttlMs, size });
    this.size += size;
    while (this.entries.size > this.maxEntries || this.size > this.maxSize) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.size -= entry.size;
    this.entries.delete(key);
  }

  /**
   * Returns the cached value, or computes, caches and returns it. Failed computations are not
   * cached. `sizeOf` gives the size of a value, for a cache with a budget.
   */
  async getOrCompute(key: string, compute: () => Promise<V>, sizeOf?: (value: V) => number): Promise<V> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const promise = compute();
    this.set(key, promise as V);
    try {
      const value = await promise;
      this.set(key, value, sizeOf?.(value) ?? 0);
      return value;
    } catch (error) {
      this.delete(key);
      throw error;
    }
  }
}
