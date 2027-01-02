export interface ReleasableSession {
  release(): Promise<void>;
}

export const DEFAULT_SESSION_CACHE_CAPACITY = 4;
export const DEFAULT_SESSION_CACHE_MAX_BYTES = 256 * 1024 * 1024;

interface SessionCacheEntry<T extends ReleasableSession> {
  session: T;
  sizeBytes: number;
}

export class LruSessionCache<T extends ReleasableSession> {
  readonly maxSize: number;
  readonly maxBytes: number | undefined;
  private readonly entries = new Map<string, SessionCacheEntry<T>>();
  private currentBytes = 0;

  constructor(maxSize: number = DEFAULT_SESSION_CACHE_CAPACITY, maxBytes?: number) {
    if (!Number.isInteger(maxSize) || maxSize < 1) {
      throw new RangeError(`LruSessionCache maxSize must be a positive integer, got ${maxSize}`);
    }
    if (maxBytes !== undefined && (!Number.isFinite(maxBytes) || maxBytes <= 0)) {
      throw new RangeError(`LruSessionCache maxBytes must be a positive finite number, got ${maxBytes}`);
    }
    this.maxSize = maxSize;
    this.maxBytes = maxBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  get totalBytes(): number {
    return this.currentBytes;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  keys(): string[] {
    return Array.from(this.entries.keys());
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    // Refresh recency order (Map preserves insertion order: oldest first, newest last).
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.session;
  }

  async set(key: string, session: T, sizeBytes = 0): Promise<void> {
    const normalizedBytes = Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0;
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.entries.delete(key);
      this.currentBytes = Math.max(0, this.currentBytes - existing.sizeBytes);
      if (existing.session !== session) {
        try {
          await existing.session.release();
        } catch {
          // Ignore release errors so the replacement session can still be cached.
        }
      }
    }

    while (
      this.entries.size > 0 &&
      (this.entries.size >= this.maxSize ||
        (this.maxBytes !== undefined && this.currentBytes + normalizedBytes > this.maxBytes))
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestEntry = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldestEntry) {
        this.currentBytes = Math.max(0, this.currentBytes - oldestEntry.sizeBytes);
        try {
          await oldestEntry.session.release();
        } catch {
          // Ignore release errors during LRU eviction.
        }
      }
    }

    this.entries.set(key, { session, sizeBytes: normalizedBytes });
    this.currentBytes += normalizedBytes;
  }

  async evictOtherEngines(engine: string): Promise<void> {
    const prefix = `${engine}:`;
    const toRelease: T[] = [];
    for (const [key, entry] of this.entries) {
      if (!key.startsWith(prefix)) {
        this.entries.delete(key);
        this.currentBytes = Math.max(0, this.currentBytes - entry.sizeBytes);
        toRelease.push(entry.session);
      }
    }
    for (const session of toRelease) {
      try {
        await session.release();
      } catch {
        // Ignore release errors when switching execution providers.
      }
    }
  }

  async deleteByPredicate(predicate: (key: string) => boolean): Promise<number> {
    const toRelease: T[] = [];
    for (const [key, entry] of this.entries) {
      if (predicate(key)) {
        this.entries.delete(key);
        this.currentBytes = Math.max(0, this.currentBytes - entry.sizeBytes);
        toRelease.push(entry.session);
      }
    }
    for (const session of toRelease) {
      try {
        await session.release();
      } catch {
        // Ignore release errors during targeted eviction.
      }
    }
    return toRelease.length;
  }

  async clear(): Promise<void> {
    const toRelease = Array.from(this.entries.values(), entry => entry.session);
    this.entries.clear();
    this.currentBytes = 0;
    for (const session of toRelease) {
      try {
        await session.release();
      } catch {
        // Ignore release errors so all cached sessions get a chance to release.
      }
    }
  }
}
