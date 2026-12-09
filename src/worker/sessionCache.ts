export interface ReleasableSession {
  release(): Promise<void>;
}

export const DEFAULT_SESSION_CACHE_CAPACITY = 2;

export class LruSessionCache<T extends ReleasableSession> {
  readonly maxSize: number;
  private readonly entries = new Map<string, T>();

  constructor(maxSize: number = DEFAULT_SESSION_CACHE_CAPACITY) {
    if (!Number.isInteger(maxSize) || maxSize < 1) {
      throw new RangeError(`LruSessionCache maxSize must be a positive integer, got ${maxSize}`);
    }
    this.maxSize = maxSize;
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  keys(): string[] {
    return Array.from(this.entries.keys());
  }

  get(key: string): T | undefined {
    const session = this.entries.get(key);
    if (session === undefined) return undefined;
    // Refresh recency order (Map preserves insertion order: oldest first, newest last).
    this.entries.delete(key);
    this.entries.set(key, session);
    return session;
  }

  async set(key: string, session: T): Promise<void> {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.entries.delete(key);
      if (existing !== session) {
        try {
          await existing.release();
        } catch {
          // Ignore release errors so the replacement session can still be cached.
        }
      }
    }

    while (this.entries.size >= this.maxSize) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestSession = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldestSession) {
        try {
          await oldestSession.release();
        } catch {
          // Ignore release errors during LRU eviction.
        }
      }
    }

    this.entries.set(key, session);
  }

  async evictOtherEngines(engine: string): Promise<void> {
    const prefix = `${engine}:`;
    const toRelease: T[] = [];
    for (const [key, session] of this.entries) {
      if (!key.startsWith(prefix)) {
        this.entries.delete(key);
        toRelease.push(session);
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

  async clear(): Promise<void> {
    const toRelease = Array.from(this.entries.values());
    this.entries.clear();
    for (const session of toRelease) {
      try {
        await session.release();
      } catch {
        // Ignore release errors so all cached sessions get a chance to release.
      }
    }
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const input: BufferSource =
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.slice().buffer;
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}
