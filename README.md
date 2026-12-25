<p align="center">
  <img src="docs/assets/coo.png" width="160" alt="Coo, the GalleyCMS albatross, carrying a rolled galley proof in a messenger satchel">
</p>

<h1 align="center">GalleyCMS</h1>
<p align="center"><strong>An agent-native headless CMS with no editor, separate authoring and showing planes, CI-style content reviews, and built-in image optimization.</strong></p>
<p align="center">
  <a href="#try-it-locally">Quickstart</a> ·
  <a href="#separate-authoring-and-showing-planes">Architecture</a> ·
  <a href="#ci-style-content-reviews-zero-api-key">CI Reviews</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="LICENSE">Apache 2.0</a>
</p>

GalleyCMS is a TypeScript library—not a framework plugin, not a hosted SaaS, and not a WYSIWYG editor. Agents write Markdown articles, structured marketing pages, and site globals over a Streamable HTTP MCP server or REST API. Humans inspect visual previews, diffs, OG/SERP cards, and CI check results in a lightweight read-only Authoring Console before publishing.

## What is GalleyCMS useful for?

- **Replace heavy editor-first CMSs.** Drop a single Web Standard `fetch` handler into Hono, Next.js, Express, Fastify, Astro, TanStack Start, Bun, or Workers. Zero webpack plugins, zero `importMap`, zero Lexical AST roundtrips.
- **Keep authoring and showing hard-separated.** Run authoring, private previews, MCP, and reviews on your internal ops dashboard (`galleycms/authoring`). Run a tiny, read-only, cached delivery layer on your public site (`galleycms/delivery`) with zero draft leakage.
- **Author more than blogs.** Define collections, block-based marketing page templates (`hero`, `featureGrid`, `pricingTable`, `faq`, `cta`, custom blocks), and site globals with Standard Schema (Zod, Valibot, ArkType).
- **Ship with CI-style content gates—no LLM API key needed.** Deterministic checks catch banned phrases, AI tells, heading issues, and SEO/OG gaps automatically. Your existing coding agent (Claude Code, Codex, Cursor, Antigravity) runs custom editorial rubrics over MCP and posts structured Check Runs pinned to the draft version.
- **Bring your own database and migrations.** Spread the fixed 8-table Drizzle schema (`galleyPgSchema` / `galleySqliteSchema`) into your existing `schema.ts`, or emit raw SQL DDL (`getMigrationSql`) for Prisma, Kysely, Goose, Atlas, or Flyway. Adding collections or fields requires zero database migrations.
- **Optimize images and OG cards internally.** Pure-WASM WebP/PNG/JPEG processing (responsive `srcset` widths, EXIF orientation + GPS stripping, SHA-256 deduplication, ThumbHash blur placeholders, SVG sanitization) and programmatic `1200×630` Open Graph PNG cards with zero external services.

## Try it locally

With Node.js 22+ and `pnpm`, run the dual-server demo. It boots a real SQLite-backed **Authoring** server (`:17401`) and an isolated HTTP-cached **Showing** server (`:17400`), exercises MCP drafting, deterministic + BYO-agent CI checks, OG card rendering, private previewing, publishing, signed cache invalidation, and live rollback.

```sh
git clone https://github.com/kado-so/galleycms.git
cd galleycms
pnpm install
pnpm demo
```

Pass `--serve` to keep both servers running and open the zero-editor Authoring Console in your browser:

```sh
pnpm demo -- --serve
# Authoring Console: http://127.0.0.1:17401/galley
# Showing Site:      http://127.0.0.1:17400/blog/why-we-replaced-wysiwyg-cms
```

## Separate Authoring and Showing planes

GalleyCMS splits your deployment cleanly into two entrypoints:

| Plane | Import | Lives on | Owns |
| --- | --- | --- | --- |
| **Authoring** | `galleycms/authoring` | Internal ops/admin app | Drafts, CAS versions, targeted patches, diffs, rollback, atomic releases, CI checks, MCP server, media optimization, OG card rendering, Read-Only Console UI, and **private previews** |
| **Showing** | `galleycms/delivery` | Public website | Published content only (`publishedAt <= now`), public-only media, LRU/Redis caching, ETag/`304`, signed webhook invalidation, redirects, SEO/OG/JSON-LD, `sitemap.xml`, `rss.xml`, and `llms.txt` |

### Two Showing delivery modes (same `DeliveryClient` API)

1. **Direct DB mode (`createDelivery`)** — Reads straight from your database or read replica through a tag-invalidated LRU/Redis cache with schedule-aware TTL clamping. Zero extra HTTP hop; the public site stays up even while the ops dashboard restarts.
2. **HTTP Delivery mode (`createHttpDelivery`)** — Zero database credentials on the public site. Fetches published content and public media from `createDeliveryHandler` over HTTP with ETag caching and signed HMAC revalidation webhooks on publish/rollback.

### Reconciling frontend layouts for Authoring-side previews

Private previews live strictly on the Authoring plane—never on the public site:

- **Monorepo:** Both apps import the same shared UI/template package and pass it to `createAuthoringHandler({ preview: { renderers } })`.
- **Separate repos:** Register synced template renderers and CSS via `preview.stylesheets` and use the bundled `galley://skills/preview-sync` Agent Skill to detect and sync layout drift automatically.
- **Zero-config fallback:** Built-in visual preview for Markdown articles, marketing blocks, Desktop/Mobile viewports, Google SERP snippets, and X/LinkedIn Open Graph cards works out of the box.

## Quick integration (Drizzle + Authoring + Showing)

### 1. Add the fixed 8-table schema to your Drizzle project

```ts
// db/schema.ts
import { galleyPgSchema } from "galleycms/drizzle";

export const galley = galleyPgSchema("galley");
// Run your normal `drizzle-kit generate && drizzle-kit migrate` once.
// Non-Drizzle users: import { getMigrationSql } from "galleycms/drizzle".
```

### 2. Define your content model once

```ts
// cms/schema.ts
import { defineGalleySchema, collection, pageTemplate, block, zodSeoSchema } from "galleycms";
import { builtinEditorialChecks } from "galleycms/authoring";
import { z } from "zod";

export const cmsSchema = defineGalleySchema({
  site: { name: "Acme", baseUrl: "https://acme.dev", brandColor: "#0f766e" },
  defaultDeterministicChecks: builtinEditorialChecks({ maxEmDashes: 0 }),
  collections: {
    posts: collection({
      label: "Blog Posts",
      pathPrefix: "/blog",
      markdownFields: ["body"],
      mediaFields: ["coverImage"],
      schema: z.object({
        title: z.string().max(120),
        slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        summary: z.string().max(300),
        coverImage: z.string().optional(),
        body: z.string(),
        seo: zodSeoSchema(z).optional(),
      }),
      agentChecks: [
        {
          name: "editorial-voice",
          description: "Direct technical voice with no filler or unsupported claims.",
          instructions: "Inspect draft for hype, vague claims, or AI clichés.",
          required: true,
        },
      ],
      publishPolicy: {
        requiredChecks: ["no-banned-phrases", "markdown-structure", "editorial-voice"],
      },
    }),
  },
  pages: {
    landing: pageTemplate({
      label: "Marketing Pages",
      schema: z.object({
        title: z.string(),
        slug: z.string(),
        path: z.string().startsWith("/"),
        blocks: z.array(z.record(z.string(), z.unknown())).min(1),
        seo: zodSeoSchema(z).optional(),
      }),
      blocks: {
        hero: block({
          label: "Hero",
          schema: z.object({
            type: z.literal("hero"),
            heading: z.string(),
            subheading: z.string().optional(),
          }),
        }),
      },
    }),
  },
});
```

### 3. Mount Authoring on your ops app

```ts
import { createAuthoring, createAuthoringHandler } from "galleycms/authoring";
import { createDrizzlePgAdapter } from "galleycms/drizzle";
import { createS3StorageAdapter } from "galleycms/storage";

const engine = createAuthoring({
  schema: cmsSchema,
  db: createDrizzlePgAdapter(db, galley),
  storage: createS3StorageAdapter({ endpoint, bucket, accessKeyId, secretAccessKey }),
  secret: process.env.GALLEY_SECRET!,
  authoringBaseUrl: "https://ops.acme.dev",
});

export const galleyHandler = createAuthoringHandler({
  engine,
  authenticate: async (req) => verifyStaffOrMcpToken(req),
});
// Serves /galley (Console), /galley/preview/:id, /galley/mcp (MCP), /galley/api/*
```

### 4. Read cached content on your public Showing app

```ts
import { createDelivery, toHtmlMetaTags } from "galleycms/delivery";
// Or use createHttpDelivery({ site, baseUrl }) for zero DB credentials on the public site.

const delivery = createDelivery({
  site: cmsSchema.site,
  db: createDrizzlePgAdapter(readReplicaDb, galley),
  storage,
});

const post = await delivery.getEntry("posts", "launch-post");
const seo = post ? delivery.resolveSeo(post) : null;
const headTags = seo ? toHtmlMetaTags(seo) : "";
```

## CI-style content reviews (zero API key)

Every check run is pinned to `(entryId, version, contentHash)`. Editing a draft automatically marks prior check runs stale.

1. **Deterministic rules** run in milliseconds on every save (`no-banned-phrases`, `em-dash-limit`, `markdown-structure`, `seo-and-og`, `internal-links`, plus custom TS rules).
2. **BYO Agent reviews** require no LLM API key inside GalleyCMS: your coding agent calls `galley_get_check_rubrics`, evaluates the draft against each rubric (and any open human review notes), and submits `pass | warn | fail` + line/field annotations via `galley_submit_check`.
3. **External CI / webhooks** receive signed `draft.saved` webhooks and can POST check runs to `/galley/api/entries/:id/checks`.

## Subpath exports

| Import | Purpose |
| --- | --- |
| `galleycms` | Schema builders (`collection`, `pageTemplate`, `block`, `single`, `seoSchema`), diff/markdown helpers, shared types |
| `galleycms/authoring` | Authoring engine, CI check rules, WASM image optimizer, `1200×630` OG card renderer, Streamable HTTP MCP server, HTTP router, and zero-editor Review Console UI |
| `galleycms/delivery` | Direct DB & HTTP Delivery clients, LRU/Redis caching, signed webhook revalidation, public Delivery HTTP handler, SEO/OG/JSON-LD/Next Metadata/sitemap/RSS/`llms.txt` helpers |
| `galleycms/drizzle` | Fixed 8-table Drizzle Postgres & SQLite schemas, Drizzle adapters, memory adapter, and raw SQL DDL (`getMigrationSql`) |
| `galleycms/storage` | `local`, `memory`, zero-SDK `s3` (AWS S3 / R2 / MinIO), and zero-SDK `azure-blob` adapters |
| `galleycms/skills` | Bundled `SKILL.md` guides (`galley-authoring`, `galley-ci-review`, `galley-preview-sync`) also served as MCP Resources |

## Get involved

Found a rough edge? [Open an issue](https://github.com/kado-so/galleycms/issues/new/choose) or [send a patch](CONTRIBUTING.md).

Licensed under the [Apache License, Version 2.0](LICENSE).
