import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { collection, defineGalleySchema, zodSeoSchema, type Actor } from "../src/index.js";
import { createAuthoring, renderOgCardPng } from "../src/authoring.js";
import {
  buildPictureProps,
  clampTtlForSchedule,
  createDelivery,
  createDeliveryHandler,
  createHttpDelivery,
  createRedisCache,
  toHtmlMetaTags,
  toNextMetadata,
} from "../src/delivery.js";
import {
  createDrizzleSqliteAdapter,
  galleyPgSchema,
  galleySqliteSchema,
  getMigrationSql,
} from "../src/drizzle.js";
import { createMemoryStorageAdapter } from "../src/storage.js";

const actor: Actor = {
  id: "admin-1",
  name: "Admin",
  kind: "human",
  scopes: ["admin"],
};

function setupRealDrizzleSqlite() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(getMigrationSql("sqlite"));

  const db = drizzle(async (sql, params, method) => {
    const stmt = sqlite.prepare(sql);
    if (method === "run") {
      stmt.run(...(params as (string | number | null)[]));
      return { rows: [] };
    }
    const rows = stmt.all(...(params as (string | number | null)[])) as Record<string, unknown>[];
    return { rows: rows.map((r) => Object.values(r)) };
  });

  const tables = galleySqliteSchema();
  const adapter = createDrizzleSqliteAdapter(db, tables);
  return { sqlite, adapter };
}

describe("Drizzle SQLite/Postgres Schemas, Direct DB Delivery, HTTP Delivery, Caching & SEO", () => {
  it("exports valid Postgres and SQLite Drizzle schemas and SQL DDL", () => {
    const pg = galleyPgSchema("cms");
    expect(pg.entries).toBeDefined();
    expect(pg.checkRuns).toBeDefined();
    expect(pg.releases).toBeDefined();

    const pgSql = getMigrationSql("postgres", { schemaName: "cms" });
    expect(pgSql).toContain('CREATE SCHEMA IF NOT EXISTS "cms"');
    expect(pgSql).toContain("galley_check_runs");
    expect(pgSql).toContain("galley_redirects");

    const sqliteSql = getMigrationSql("sqlite");
    expect(sqliteSql).toContain("CREATE TABLE IF NOT EXISTS galley_entries");
  });

  it("enforces strict draft/media isolation across Direct DB & HTTP Delivery with caching and signed invalidation", async () => {
    const { sqlite, adapter } = setupRealDrizzleSqlite();
    const storage = createMemoryStorageAdapter();
    const revalSecret = "revalidation-webhook-secret-32-bytes";

    const schema = defineGalleySchema({
      site: {
        name: "GalleyDemo",
        baseUrl: "https://demo.galleycms.dev",
        twitterHandle: "@galleycms",
      },
      collections: {
        posts: collection({
          label: "Posts",
          pathPrefix: "/blog",
          markdownFields: ["body"],
          mediaFields: ["coverImage"],
          schema: z.object({
            title: z.string(),
            slug: z.string(),
            summary: z.string(),
            coverImage: z.string().optional(),
            body: z.string(),
            seo: zodSeoSchema(z).optional(),
          }),
        }),
      },
    });

    const directDelivery = createDelivery({
      site: schema.site,
      db: adapter,
      storage,
      defaultTtlSeconds: 120,
    });

    const deliveryHandler = createDeliveryHandler({
      delivery: directDelivery,
      basePath: "/api/galley",
      revalidateSecret: revalSecret,
    });

    // HTTP Delivery client talks strictly to deliveryHandler over fetch (zero DB access!)
    const httpDelivery = createHttpDelivery({
      site: schema.site,
      baseUrl: "https://internal.example/api/galley",
      defaultTtlSeconds: 120,
      fetch: async (input, init) => deliveryHandler(new Request(input, init)),
    });

    const engine = createAuthoring({
      schema,
      db: adapter,
      storage,
      secret: "authoring-secret-at-least-32-bytes",
      onInvalidate: async (ev) => {
        await directDelivery.invalidate(ev);
      },
      webhooks: [
        {
          url: "https://showing.example/api/galley/revalidate",
          secret: revalSecret,
        },
      ],
      fetch: async (input, init) => {
        // Route signed revalidation webhook directly into httpDelivery's handler
        return httpDelivery.handleRevalidateWebhook(new Request(input, init), revalSecret);
      },
    });

    // Upload image & attach to a DRAFT post
    const imgBytes = await renderOgCardPng({ title: "Draft Image", siteName: "GalleyDemo" });
    const media = await engine.uploadMedia(actor, {
      filename: "hero.png",
      alt: "Hero diagram",
      bytes: imgBytes,
      generateOgVariant: true,
    });

    const { entry } = await engine.saveDraft(actor, {
      collection: "posts",
      data: {
        title: "Hello Drizzle",
        slug: "hello-drizzle",
        summary: "Running GalleyCMS end-to-end on real Drizzle SQLite tables with caching.",
        coverImage: media.id,
        body: "## Live\n\nThis article uses an optimized WebP hero.",
        seo: { keywords: ["drizzle", "headless-cms"] },
      },
    });

    // Draft AND draft-only media MUST be invisible on both Direct DB and HTTP Delivery!
    expect(await directDelivery.getEntry("posts", "hello-drizzle")).toBeNull();
    expect(await httpDelivery.getEntry("posts", "hello-drizzle")).toBeNull();
    expect(await directDelivery.getPublicMedia(media.id)).toBeNull();
    expect(await httpDelivery.getPublicMedia(media.id)).toBeNull();

    // Schedule for future -> MUST STILL be invisible until publishedAt <= now!
    const futureIso = new Date(Date.now() + 60_000).toISOString();
    await engine.publishEntry(actor, { id: entry.id, publishedAt: futureIso });
    expect(await directDelivery.getEntry("posts", "hello-drizzle")).toBeNull();
    expect(clampTtlForSchedule(300, futureIso)).toBeLessThanOrEqual(60);

    // Publish immediately -> visible on BOTH Direct DB and HTTP Delivery, media becomes public!
    await engine.publishEntry(actor, { id: entry.id });
    const liveDirect = await directDelivery.getEntry("posts", "hello-drizzle");
    const liveHttp = await httpDelivery.getEntry("posts", "hello-drizzle");
    expect(liveDirect?.data.title).toBe("Hello Drizzle");
    expect(liveHttp?.data.title).toBe("Hello Drizzle");

    const pubMedia = await httpDelivery.getPublicMedia(media.id, "480w");
    expect(pubMedia).not.toBeNull();
    expect(pubMedia?.contentType).toBe("image/webp");

    // ETag 304 check on Delivery HTTP handler
    const r1 = await deliveryHandler(new Request("https://internal.example/api/galley/entries"));
    expect(r1.status).toBe(200);
    const etag = r1.headers.get("etag")!;
    const r2 = await deliveryHandler(
      new Request("https://internal.example/api/galley/entries", {
        headers: { "if-none-match": etag },
      }),
    );
    expect(r2.status).toBe(304);

    // Verify Delivery handler NEVER exposes preview routes
    const noPreview = await deliveryHandler(
      new Request(`https://internal.example/api/galley/preview/${entry.id}`),
    );
    expect(noPreview.status).toBe(404);

    // SEO, OG, Next Metadata, Picture Props, Sitemap, RSS, llms.txt
    const seo = directDelivery.resolveSeo(liveDirect!);
    const metaTags = toHtmlMetaTags(seo);
    expect(metaTags).toContain('property="og:image"');
    expect(metaTags).toContain("application/ld+json");
    const nextMeta = toNextMetadata(seo);
    expect(nextMeta.title).toBe("Hello Drizzle");

    const pic = buildPictureProps(media, (id, v) => `/media/${id}?v=${v ?? "full"}`);
    expect(pic.srcSet).toContain("480w");
    expect(pic.placeholderDataUrl).toMatch(/^data:image\/svg\+xml;base64,/);

    expect(await directDelivery.getSitemapXml()).toContain(
      "https://demo.galleycms.dev/blog/hello-drizzle",
    );
    expect(await directDelivery.getRssXml({ collection: "posts" })).toContain(
      "<title>Hello Drizzle</title>",
    );
    expect(await directDelivery.getLlmsTxt()).toContain("[Hello Drizzle]");

    // Unpublish -> signed webhook invalidates HTTP Delivery cache AND media becomes 404 again!
    await engine.unpublishEntry(actor, entry.id);
    expect(await httpDelivery.getEntry("posts", "hello-drizzle")).toBeNull();
    expect(await directDelivery.getPublicMedia(media.id)).toBeNull();

    sqlite.close();
  });

  it("supports pluggable Redis cache adapter with tag invalidation", async () => {
    const kv = new Map<string, string>();
    const sets = new Map<string, Set<string>>();
    const redis = createRedisCache({
      async get(k) {
        return kv.get(k) ?? null;
      },
      async set(k, v) {
        kv.set(k, v);
      },
      async del(...keys) {
        for (const k of keys) {
          kv.delete(k);
          sets.delete(k);
        }
      },
      async sadd(k, ...members) {
        const s = sets.get(k) ?? new Set<string>();
        for (const m of members) s.add(m);
        sets.set(k, s);
      },
      async smembers(k) {
        return [...(sets.get(k) ?? [])];
      },
    });

    await redis.set(
      "entry:posts:hello",
      { value: { title: "Hi" }, cachedAt: Date.now() },
      { ttlSeconds: 60, tags: ["collection:posts"] },
    );
    expect((await redis.get<{ title: string }>("entry:posts:hello"))?.value.title).toBe("Hi");
    await redis.invalidateTags(["collection:posts"]);
    expect(await redis.get("entry:posts:hello")).toBeNull();
  });
});
