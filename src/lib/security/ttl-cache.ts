type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

export type TtlCache<T> = {
  getOrLoad(key: string, loader: () => Promise<T>): Promise<T>;
  clear(): void;
};

/**
 * In-memory TTL cache with in-flight promise deduplication.
 * Prevents N+1 / thundering-herd RPC fan-outs (e.g. 5x concurrent KaminoMarket.load
 * calls during /api/solana/positions/all) while bounding staleness to ttlMs.
 */
export function createTtlCache<T>(ttlMs: number, maxEntries = 200): TtlCache<T> {
  const entries = new Map<string, CacheEntry<T>>();
  const inflight = new Map<string, Promise<T>>();

  return {
    async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
      const now = Date.now();
      const cached = entries.get(key);
      if (cached && cached.expiresAt > now) {
        return cached.value;
      }

      const existing = inflight.get(key);
      if (existing) {
        return existing;
      }

      const promise = loader()
        .then((value) => {
          if (entries.size >= maxEntries) {
            const firstKey = entries.keys().next().value;
            if (firstKey !== undefined) entries.delete(firstKey);
          }
          entries.set(key, { value, expiresAt: Date.now() + ttlMs });
          return value;
        })
        .finally(() => {
          inflight.delete(key);
        });

      inflight.set(key, promise);
      return promise;
    },

    clear(): void {
      entries.clear();
      inflight.clear();
    },
  };
}
