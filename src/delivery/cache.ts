import { verifyWebhookSignature } from "../core/crypto.js";
import type { InvalidationEvent } from "../core/types.js";

export interface CacheEntry<T = unknown> {
  readonly value: T;
  readonly etag?: string;
  readonly cachedAt: number;
}

export interface CacheAdapter {
  get<T>(key: string): Promise<CacheEntry<T> | null>;
  set<T>(
    key: string,
    entry: CacheEntry<T>,
    options: { readonly ttlSeconds: number; readonly tags?: readonly string[] },
  ): Promise<void>;
  invalidateTags(tags: readonly string[]): Promise<void>;
  clear(): Promise<void>;
}

interface StoredMemoryItem {
  readonly entry: CacheEntry<unknown>;
  readonly expiresAt: number;
  readonly tags: readonly string[];
}

/**
 * Bounded in-memory LRU cache with TTL expiration and tag-based invalidation.
 * Default zero-dependency cache for both Direct DB and HTTP Delivery modes.
 */
export class MemoryLruCache implements CacheAdapter {
  private readonly maxEntries: number;
  private readonly store = new Map<string, StoredMemoryItem>();
  private readonly tagIndex = new Map<string, Set<string>>();

  constructor(options?: { readonly maxEntries?: number }) {
    this.maxEntries = Math.max(16, options?.maxEntries ?? 1000);
  }

  private removeKey(key: string): void {
    const existing = this.store.get(key);
    if (!existing) return;
    this.store.delete(key);
    for (const tag of existing.tags) {
      const set = this.tagIndex.get(tag);
      if (set) {
        set.delete(key);
        if (set.size === 0) this.tagIndex.delete(tag);
      }
    }
  }

  async get<T>(key: string): Promise<CacheEntry<T> | null> {
    const item = this.store.get(key);
    if (!item) return null;
    if (Date.now() >= item.expiresAt) {
      this.removeKey(key);
      return null;
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, item);
    return item.entry as CacheEntry<T>;
  }

  async set<T>(
    key: string,
    entry: CacheEntry<T>,
    options: { readonly ttlSeconds: number; readonly tags?: readonly string[] },
  ): Promise<void> {
    if (options.ttlSeconds <= 0) return;
    this.removeKey(key);

    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.removeKey(oldestKey);
    }

    const tags = options.tags ?? [];
    this.store.set(key, {
      entry,
      expiresAt: Date.now() + options.ttlSeconds * 1000,
      tags,
    });
    for (const tag of tags) {
      let set = this.tagIndex.get(tag);
      if (!set) {
        set = new Set();
        this.tagIndex.set(tag, set);
      }
      set.add(key);
    }
  }

  async invalidateTags(tags: readonly string[]): Promise<void> {
    for (const tag of tags) {
      const keys = this.tagIndex.get(tag);
      if (!keys) continue;
      for (const key of Array.from(keys)) {
        this.removeKey(key);
      }
    }
  }

  async clear(): Promise<void> {
    this.store.clear();
    this.tagIndex.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

/**
 * Minimal Redis client shape compatible with ioredis, node-redis, and Upstash Redis.
 */
export interface RedisLikeClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  sadd?(key: string, ...members: string[]): Promise<unknown>;
  sAdd?(key: string, members: string | string[]): Promise<unknown>;
  smembers?(key: string): Promise<string[]>;
  sMembers?(key: string): Promise<string[]>;
}

/**
 * Pluggable Redis CacheAdapter with tag-set invalidation.
 */
export function createRedisCache(
  client: RedisLikeClient,
  options?: { readonly keyPrefix?: string },
): CacheAdapter {
  const prefix = options?.keyPrefix ?? "galley:cache:";
  const k = (key: string) => `${prefix}k:${key}`;
  const t = (tag: string) => `${prefix}t:${tag}`;

  const addToSet = async (setKey: string, member: string) => {
    if (typeof client.sadd === "function") {
      await client.sadd(setKey, member);
    } else if (typeof client.sAdd === "function") {
      await client.sAdd(setKey, member);
    }
  };

  const getMembers = async (setKey: string): Promise<string[]> => {
    if (typeof client.smembers === "function") {
      return client.smembers(setKey);
    }
    if (typeof client.sMembers === "function") {
      return client.sMembers(setKey);
    }
    return [];
  };

  return {
    async get<T>(key: string): Promise<CacheEntry<T> | null> {
      const raw = await client.get(k(key));
      if (!raw) return null;
      try {
        return JSON.parse(raw) as CacheEntry<T>;
      } catch {
        return null;
      }
    },

    async set<T>(
      key: string,
      entry: CacheEntry<T>,
      opts: { readonly ttlSeconds: number; readonly tags?: readonly string[] },
    ): Promise<void> {
      if (opts.ttlSeconds <= 0) return;
      const fullKey = k(key);
      await client.set(fullKey, JSON.stringify(entry), "EX", Math.ceil(opts.ttlSeconds));
      for (const tag of opts.tags ?? []) {
        await addToSet(t(tag), fullKey);
      }
    },

    async invalidateTags(tags: readonly string[]): Promise<void> {
      const keysToDelete = new Set<string>();
      for (const tag of tags) {
        const tagKey = t(tag);
        const members = await getMembers(tagKey);
        for (const m of members) keysToDelete.add(m);
        keysToDelete.add(tagKey);
      }
      if (keysToDelete.size > 0) {
        await client.del(...keysToDelete);
      }
    },

    async clear(): Promise<void> {
      // Tag-based invalidation is preferred over FLUSHDB on shared Redis clusters.
    },
  };
}

/**
 * Clamps cache TTL so scheduled entries become visible on time without stale caches hiding them.
 */
export function clampTtlForSchedule(
  defaultTtlSeconds: number,
  nextScheduledPublishAt: string | null,
  nowMs: number = Date.now(),
): number {
  if (!nextScheduledPublishAt) return defaultTtlSeconds;
  const scheduledMs = new Date(nextScheduledPublishAt).getTime();
  if (Number.isNaN(scheduledMs)) return defaultTtlSeconds;
  const deltaSeconds = Math.floor((scheduledMs - nowMs) / 1000);
  if (deltaSeconds <= 0) return 1;
  return Math.max(1, Math.min(defaultTtlSeconds, deltaSeconds));
}

/**
 * Verifies a signed GalleyCMS revalidation webhook and invalidates the cache tags.
 */
export async function processSignedRevalidationRequest(
  request: Request,
  secret: string,
  cache: CacheAdapter,
  onTagsInvalidated?: (tags: readonly string[], event: InvalidationEvent) => void | Promise<void>,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }
  const rawBody = await request.text();
  const timestamp = request.headers.get("x-galley-timestamp");
  const signature = request.headers.get("x-galley-signature");

  if (!verifyWebhookSignature(rawBody, timestamp, signature, secret)) {
    return Response.json(
      { error: { code: "UNAUTHORIZED", message: "Invalid revalidation webhook signature." } },
      { status: 401 },
    );
  }

  let parsed: { event?: string; payload?: InvalidationEvent };
  try {
    parsed = JSON.parse(rawBody) as { event?: string; payload?: InvalidationEvent };
  } catch {
    return Response.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid webhook JSON." } },
      { status: 400 },
    );
  }

  const tags = parsed.payload?.tags ?? [];
  if (tags.length > 0) {
    await cache.invalidateTags(tags);
    if (onTagsInvalidated && parsed.payload) {
      await onTagsInvalidated(tags, parsed.payload);
    }
  }

  return Response.json({ revalidated: true, tags });
}
