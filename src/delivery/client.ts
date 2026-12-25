import { sha256Hex } from "../core/crypto.js";
import type { SiteConfig } from "../core/schema.js";
import type {
  EntryRecord,
  InvalidationEvent,
  MediaAssetRecord,
  RedirectRecord,
} from "../core/types.js";
import type { DatabaseAdapter } from "../db/adapter.js";
import type { StorageAdapter } from "../storage/types.js";
import {
  clampTtlForSchedule,
  MemoryLruCache,
  processSignedRevalidationRequest,
  type CacheAdapter,
} from "./cache.js";
import {
  renderLlmsTxt,
  renderRssXml,
  renderSitemapXml,
  resolveEntrySeo,
  type PublishedEntry,
  type ResolvedSeo,
  type ResolveSeoOptions,
} from "./seo.js";

export interface DeliveryListOptions {
  readonly collection?: string;
  readonly kind?: "collection" | "page" | "single";
  readonly limit?: number;
  readonly offset?: number;
}

export interface DeliveryListResult<
  TData extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly items: readonly PublishedEntry<TData>[];
  readonly total: number;
}

export type PageResolutionResult<TData extends Record<string, unknown> = Record<string, unknown>> =
  | { readonly kind: "entry"; readonly entry: PublishedEntry<TData> }
  | { readonly kind: "redirect"; readonly redirect: RedirectRecord }
  | { readonly kind: "not_found" };

export interface PublicMediaObject {
  readonly asset: MediaAssetRecord;
  readonly data: Uint8Array;
  readonly contentType: string;
  readonly etag: string;
}

/**
 * Unified Showing/Delivery client interface shared identically by:
 * 1. Direct DB Mode (`createDelivery`) — reads directly from a DB/read-replica + cache
 * 2. HTTP Delivery Mode (`createHttpDelivery`) — fetches over HTTP with ETag/304 + cache + signed revalidation
 */
export interface DeliveryClient {
  readonly site: SiteConfig;
  readonly cache: CacheAdapter;

  listEntries<TData extends Record<string, unknown> = Record<string, unknown>>(
    options?: DeliveryListOptions,
  ): Promise<DeliveryListResult<TData>>;

  getEntry<TData extends Record<string, unknown> = Record<string, unknown>>(
    collection: string,
    slug: string,
  ): Promise<PublishedEntry<TData> | null>;

  getSingle<TData extends Record<string, unknown> = Record<string, unknown>>(
    name: string,
  ): Promise<PublishedEntry<TData> | null>;

  resolvePath<TData extends Record<string, unknown> = Record<string, unknown>>(
    path: string,
  ): Promise<PageResolutionResult<TData>>;

  listRedirects(): Promise<readonly RedirectRecord[]>;

  getPublicMedia(mediaId: string, variant?: string): Promise<PublicMediaObject | null>;

  resolveSeo(entry: PublishedEntry, options?: ResolveSeoOptions): ResolvedSeo;

  getSitemapXml(): Promise<string>;
  getRssXml(options?: {
    readonly collection?: string;
    readonly title?: string;
    readonly description?: string;
    readonly feedPath?: string;
  }): Promise<string>;
  getLlmsTxt(): Promise<string>;

  invalidate(event: InvalidationEvent): Promise<void>;
  handleRevalidateWebhook(
    request: Request,
    secret: string,
    onTagsInvalidated?: (tags: readonly string[], event: InvalidationEvent) => void | Promise<void>,
  ): Promise<Response>;
}

function toPublishedEntry<TData extends Record<string, unknown>>(
  record: EntryRecord,
  nowIso: string,
): PublishedEntry<TData> | null {
  if (record.liveVersion === null || record.publishedData === null) return null;
  if (record.status !== "published" && record.status !== "scheduled") return null;
  if (!record.publishedAt || record.publishedAt > nowIso) return null;

  return {
    id: record.id,
    collection: record.collection,
    kind: record.kind,
    template: record.template ?? null,
    slug: record.slug,
    path: record.path ?? null,
    version: record.liveVersion,
    data: record.publishedData as TData,
    contentHash: record.publishedHash ?? record.draftHash,
    publishedAt: record.publishedAt,
    updatedAt: record.updatedAt,
  };
}

function normalizePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return `/${trimmed}`;
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : "/";
}

export interface DirectDeliveryOptions {
  readonly site: SiteConfig;
  readonly db: DatabaseAdapter;
  readonly storage: StorageAdapter;
  readonly cache?: CacheAdapter;
  /** Default cache TTL in seconds (clamped automatically if a scheduled post goes live sooner). Default: 60s. */
  readonly defaultTtlSeconds?: number;
  /** Base path for public media URLs in SEO helpers (default: "/api/galley/media"). */
  readonly mediaBasePath?: string;
}

/**
 * Direct DB Mode DeliveryClient:
 * Reads published content straight from Postgres/SQLite (or a read replica) through a tag-invalidated cache.
 * Zero extra HTTP hop; public site keeps serving even while the authoring dashboard restarts.
 */
export function createDelivery(options: DirectDeliveryOptions): DeliveryClient {
  const cache = options.cache ?? new MemoryLruCache();
  const defaultTtl = options.defaultTtlSeconds ?? 60;
  const mediaBasePath = (options.mediaBasePath ?? "/api/galley/media").replace(/\/+$/, "");

  const computeTtl = async (): Promise<number> => {
    const nowMs = Date.now();
    const nextSched = await options.db.getNextScheduledPublishAt(new Date(nowMs).toISOString());
    return clampTtlForSchedule(defaultTtl, nextSched, nowMs);
  };

  const client: DeliveryClient = {
    site: options.site,
    cache,

    async listEntries<TData extends Record<string, unknown> = Record<string, unknown>>(
      opts: DeliveryListOptions = {},
    ) {
      const key = `list:${opts.collection ?? "*"}:${opts.kind ?? "*"}:${opts.limit ?? 50}:${opts.offset ?? 0}`;
      const cached = await cache.get<DeliveryListResult<TData>>(key);
      if (cached) return cached.value;

      const nowIso = new Date().toISOString();
      const res = await options.db.listEntries({
        collection: opts.collection,
        kind: opts.kind,
        publishedOnly: true,
        nowIso,
        limit: opts.limit,
        offset: opts.offset,
      });

      const items = res.items
        .map((r) => toPublishedEntry<TData>(r, nowIso))
        .filter((e): e is PublishedEntry<TData> => e !== null);

      const value: DeliveryListResult<TData> = { items, total: res.total };
      const tags = opts.collection ? [`collection:${opts.collection}`, "sitemap"] : ["sitemap"];
      await cache.set(
        key,
        { value, etag: `"${sha256Hex(JSON.stringify(value)).slice(0, 16)}"`, cachedAt: Date.now() },
        { ttlSeconds: await computeTtl(), tags },
      );
      return value;
    },

    async getEntry<TData extends Record<string, unknown> = Record<string, unknown>>(
      collection: string,
      slug: string,
    ) {
      const key = `entry:${collection}:${slug}`;
      const cached = await cache.get<PublishedEntry<TData> | null>(key);
      if (cached) return cached.value;

      const nowIso = new Date().toISOString();
      const raw = await options.db.getEntryBySlug(collection, slug);
      const entry = raw ? toPublishedEntry<TData>(raw, nowIso) : null;

      await cache.set(
        key,
        { value: entry, cachedAt: Date.now() },
        {
          ttlSeconds: await computeTtl(),
          tags: [`entry:${collection}:${slug}`, `collection:${collection}`],
        },
      );
      return entry;
    },

    async getSingle<TData extends Record<string, unknown> = Record<string, unknown>>(name: string) {
      return client.getEntry<TData>(name, name);
    },

    async resolvePath<TData extends Record<string, unknown> = Record<string, unknown>>(
      rawPath: string,
    ): Promise<PageResolutionResult<TData>> {
      const path = normalizePath(rawPath);
      const key = `path:${path}`;
      const cached = await cache.get<PageResolutionResult<TData>>(key);
      if (cached) return cached.value;

      const nowIso = new Date().toISOString();
      const rawEntry = await options.db.getEntryByPath(path);
      const published = rawEntry ? toPublishedEntry<TData>(rawEntry, nowIso) : null;

      let result: PageResolutionResult<TData>;
      if (published) {
        result = { kind: "entry", entry: published };
      } else {
        const redirect = await options.db.getRedirectByFromPath(path);
        result = redirect ? { kind: "redirect", redirect } : { kind: "not_found" };
      }

      await cache.set(
        key,
        { value: result, cachedAt: Date.now() },
        { ttlSeconds: await computeTtl(), tags: [`path:${path}`, "redirects"] },
      );
      return result;
    },

    async listRedirects() {
      const key = "redirects:all";
      const cached = await cache.get<readonly RedirectRecord[]>(key);
      if (cached) return cached.value;
      const redirects = await options.db.listRedirects();
      await cache.set(
        key,
        { value: redirects, cachedAt: Date.now() },
        { ttlSeconds: defaultTtl, tags: ["redirects"] },
      );
      return redirects;
    },

    async getPublicMedia(mediaId: string, variantName?: string): Promise<PublicMediaObject | null> {
      const nowIso = new Date().toISOString();
      const isPublic = await options.db.isMediaPubliclyReferenced(mediaId, nowIso);
      if (!isPublic) return null;

      const asset = await options.db.getMediaById(mediaId);
      if (!asset) return null;
      const variant = variantName ? asset.variants.find((v) => v.name === variantName) : undefined;
      const key = variant?.storageKey ?? asset.storageKey;
      const obj = await options.storage.get(key);
      if (!obj) return null;

      return {
        asset,
        data: obj.data,
        contentType: variant?.mimeType ?? obj.contentType,
        etag: obj.etag ?? `"${asset.sha256.slice(0, 16)}"`,
      };
    },

    resolveSeo(entry, seoOpts) {
      return resolveEntrySeo(entry, options.site, {
        resolveMediaUrl: (mediaId, variant) =>
          `${mediaBasePath}/${encodeURIComponent(mediaId)}${variant ? `?variant=${encodeURIComponent(variant)}` : ""}`,
        ...seoOpts,
      });
    },

    async getSitemapXml() {
      const key = "feed:sitemap";
      const cached = await cache.get<string>(key);
      if (cached) return cached.value;
      const { items } = await client.listEntries({ limit: 200 });
      const xml = renderSitemapXml(items, options.site);
      await cache.set(
        key,
        { value: xml, cachedAt: Date.now() },
        { ttlSeconds: await computeTtl(), tags: ["sitemap"] },
      );
      return xml;
    },

    async getRssXml(rssOpts = {}) {
      const key = `feed:rss:${rssOpts.collection ?? "*"}`;
      const cached = await cache.get<string>(key);
      if (cached) return cached.value;
      const { items } = await client.listEntries({ collection: rssOpts.collection, limit: 100 });
      const xml = renderRssXml(items, options.site, rssOpts);
      await cache.set(
        key,
        { value: xml, cachedAt: Date.now() },
        {
          ttlSeconds: await computeTtl(),
          tags: ["rss", ...(rssOpts.collection ? [`collection:${rssOpts.collection}`] : [])],
        },
      );
      return xml;
    },

    async getLlmsTxt() {
      const key = "feed:llms";
      const cached = await cache.get<string>(key);
      if (cached) return cached.value;
      const { items } = await client.listEntries({ limit: 200 });
      const txt = renderLlmsTxt(items, options.site);
      await cache.set(
        key,
        { value: txt, cachedAt: Date.now() },
        { ttlSeconds: await computeTtl(), tags: ["llms"] },
      );
      return txt;
    },

    async invalidate(event) {
      await cache.invalidateTags(event.tags);
    },

    async handleRevalidateWebhook(request, secret, onTagsInvalidated) {
      return processSignedRevalidationRequest(request, secret, cache, onTagsInvalidated);
    },
  };

  return client;
}

export interface HttpDeliveryOptions {
  readonly site: SiteConfig;
  /** Base URL of the GalleyCMS Delivery HTTP endpoint (e.g. https://ops-internal.example.com/api/galley). */
  readonly baseUrl: string;
  readonly cache?: CacheAdapter;
  readonly defaultTtlSeconds?: number;
  readonly timeoutMs?: number;
  readonly headers?: Record<string, string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly mediaBasePath?: string;
}

/**
 * HTTP Delivery Mode DeliveryClient:
 * Showing site requires ZERO database credentials. Fetches published content & public media
 * from a Delivery HTTP endpoint with ETag/304 conditional requests, local LRU/Redis caching,
 * and signed webhook invalidation.
 */
export function createHttpDelivery(options: HttpDeliveryOptions): DeliveryClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const cache = options.cache ?? new MemoryLruCache();
  const defaultTtl = options.defaultTtlSeconds ?? 60;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const mediaBasePath = (options.mediaBasePath ?? `${baseUrl}/media`).replace(/\/+$/, "");

  async function fetchCachedJson<T>(
    cacheKey: string,
    path: string,
    tags: readonly string[],
    allow404 = false,
  ): Promise<T | null> {
    const cached = await cache.get<T | null>(cacheKey);
    if (cached) return cached.value;

    const reqHeaders = new Headers({ accept: "application/json", ...options.headers });
    const res = await fetchFn(`${baseUrl}${path}`, {
      method: "GET",
      headers: reqHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 404 && allow404) {
      await cache.set(cacheKey, { value: null, cachedAt: Date.now() }, { ttlSeconds: 15, tags });
      return null;
    }
    if (!res.ok) {
      throw new Error(`GalleyCMS HTTP Delivery failed (${res.status}) for ${path}`);
    }

    const etag = res.headers.get("etag") ?? undefined;
    const data = (await res.json()) as T;
    await cache.set(
      cacheKey,
      { value: data, etag, cachedAt: Date.now() },
      { ttlSeconds: defaultTtl, tags },
    );
    return data;
  }

  const client: DeliveryClient = {
    site: options.site,
    cache,

    async listEntries<TData extends Record<string, unknown> = Record<string, unknown>>(
      opts: DeliveryListOptions = {},
    ) {
      const qs = new URLSearchParams();
      if (opts.collection) qs.set("collection", opts.collection);
      if (opts.kind) qs.set("kind", opts.kind);
      if (opts.limit) qs.set("limit", String(opts.limit));
      if (opts.offset) qs.set("offset", String(opts.offset));
      const query = qs.toString();
      const key = `http:list:${query}`;
      const tags = opts.collection ? [`collection:${opts.collection}`, "sitemap"] : ["sitemap"];
      return (
        (await fetchCachedJson<DeliveryListResult<TData>>(
          key,
          `/entries${query ? `?${query}` : ""}`,
          tags,
        )) ?? { items: [], total: 0 }
      );
    },

    async getEntry<TData extends Record<string, unknown> = Record<string, unknown>>(
      collection: string,
      slug: string,
    ) {
      return fetchCachedJson<PublishedEntry<TData>>(
        `http:entry:${collection}:${slug}`,
        `/entries/${encodeURIComponent(collection)}/${encodeURIComponent(slug)}`,
        [`entry:${collection}:${slug}`, `collection:${collection}`],
        true,
      );
    },

    async getSingle<TData extends Record<string, unknown> = Record<string, unknown>>(name: string) {
      return fetchCachedJson<PublishedEntry<TData>>(
        `http:single:${name}`,
        `/singles/${encodeURIComponent(name)}`,
        [`single:${name}`, `collection:${name}`],
        true,
      );
    },

    async resolvePath<TData extends Record<string, unknown> = Record<string, unknown>>(
      rawPath: string,
    ): Promise<PageResolutionResult<TData>> {
      const path = normalizePath(rawPath);
      const res = await fetchCachedJson<PageResolutionResult<TData>>(
        `http:path:${path}`,
        `/pages?path=${encodeURIComponent(path)}`,
        [`path:${path}`, "redirects"],
      );
      return res ?? { kind: "not_found" };
    },

    async listRedirects() {
      return (
        (await fetchCachedJson<readonly RedirectRecord[]>("http:redirects", "/redirects", [
          "redirects",
        ])) ?? []
      );
    },

    async getPublicMedia(mediaId: string, variant?: string): Promise<PublicMediaObject | null> {
      const qs = variant ? `?variant=${encodeURIComponent(variant)}` : "";
      const res = await fetchFn(`${baseUrl}/media/${encodeURIComponent(mediaId)}${qs}`, {
        method: "GET",
        headers: options.headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Failed to fetch public media (${res.status})`);
      const data = new Uint8Array(await res.arrayBuffer());
      const contentType = res.headers.get("content-type") ?? "application/octet-stream";
      const etag = res.headers.get("etag") ?? `"${sha256Hex(data).slice(0, 16)}"`;
      const asset: MediaAssetRecord = {
        id: mediaId,
        sha256: "",
        filename: mediaId,
        alt: "",
        mimeType: contentType,
        bytes: data.byteLength,
        width: null,
        height: null,
        aspectRatio: null,
        thumbHash: null,
        dominantColor: null,
        storageKey: "",
        variants: [],
        savingsBytes: 0,
        isGeneratedOg: false,
        metadata: {},
        createdAt: "",
        createdBy: "",
      };
      return { asset, data, contentType, etag };
    },

    resolveSeo(entry, seoOpts) {
      return resolveEntrySeo(entry, options.site, {
        resolveMediaUrl: (mediaId, variant) =>
          `${mediaBasePath}/${encodeURIComponent(mediaId)}${variant ? `?variant=${encodeURIComponent(variant)}` : ""}`,
        ...seoOpts,
      });
    },

    async getSitemapXml() {
      const { items } = await client.listEntries({ limit: 200 });
      return renderSitemapXml(items, options.site);
    },

    async getRssXml(rssOpts = {}) {
      const { items } = await client.listEntries({ collection: rssOpts.collection, limit: 100 });
      return renderRssXml(items, options.site, rssOpts);
    },

    async getLlmsTxt() {
      const { items } = await client.listEntries({ limit: 200 });
      return renderLlmsTxt(items, options.site);
    },

    async invalidate(event) {
      await cache.invalidateTags(event.tags);
    },

    async handleRevalidateWebhook(request, secret, onTagsInvalidated) {
      return processSignedRevalidationRequest(request, secret, cache, onTagsInvalidated);
    },
  };

  return client;
}
