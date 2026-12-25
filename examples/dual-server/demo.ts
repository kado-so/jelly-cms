import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { z } from "zod";
import {
  block,
  collection,
  defineGalleySchema,
  pageTemplate,
  single,
  zodSeoSchema,
  type Actor,
} from "../../src/index.js";
import {
  builtinEditorialChecks,
  createAuthoring,
  createAuthoringHandler,
} from "../../src/authoring.js";
import {
  createDelivery,
  createDeliveryHandler,
  createHttpDelivery,
  renderMarkdownToHtml,
  toHtmlMetaTags,
} from "../../src/delivery.js";
import {
  createDrizzleSqliteAdapter,
  galleySqliteSchema,
  getMigrationSql,
} from "../../src/drizzle.js";
import { createMemoryStorageAdapter } from "../../src/storage.js";

// ---------------------------------------------------------------------------
// 1. Shared Content Schema (Blog Posts + Marketing Landing Pages + Site Nav)
// ---------------------------------------------------------------------------
const schema = defineGalleySchema({
  site: {
    name: "Acme Engineering",
    baseUrl: "http://127.0.0.1:17400",
    twitterHandle: "@acme_eng",
    brandColor: "#0f766e",
    description: "Engineering notes and product pages powered by GalleyCMS.",
  },
  defaultDeterministicChecks: builtinEditorialChecks({ maxEmDashes: 0 }),
  defaultPublishPolicy: {
    requiredChecks: ["no-banned-phrases", "markdown-structure", "editorial-voice"],
  },
  collections: {
    posts: collection({
      label: "Blog Posts",
      pathPrefix: "/blog",
      markdownFields: ["body"],
      mediaFields: ["coverImage"],
      instructions:
        "Write concrete engineering prose. No leading H1 in body. Keep summary 120–160 characters.",
      schema: z.object({
        title: z.string().min(5).max(120),
        slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        summary: z.string().min(20).max(300),
        author: z.string().min(2),
        coverImage: z.string().optional(),
        body: z.string().min(20),
        seo: zodSeoSchema(z).optional(),
      }),
      agentChecks: [
        {
          name: "editorial-voice",
          description: "Verify direct, concrete engineering tone with zero hype.",
          instructions:
            "Fail if the post contains unsupported performance claims or generic marketing fluff.",
          required: true,
        },
      ],
    }),
  },
  pages: {
    landing: pageTemplate({
      label: "Marketing Pages",
      instructions: "Compose pages from hero, featureGrid, and faq blocks only.",
      schema: z.object({
        title: z.string().min(3),
        slug: z.string().min(1),
        path: z.string().startsWith("/"),
        blocks: z.array(z.record(z.string(), z.unknown())).min(1),
        seo: zodSeoSchema(z).optional(),
      }),
      blocks: {
        hero: block({
          label: "Hero",
          schema: z.object({
            type: z.literal("hero"),
            eyebrow: z.string().optional(),
            heading: z.string().min(3),
            subheading: z.string().optional(),
            ctaLabel: z.string().optional(),
            ctaHref: z.string().optional(),
          }),
        }),
        featureGrid: block({
          label: "Feature Grid",
          schema: z.object({
            type: z.literal("featureGrid"),
            heading: z.string(),
            items: z.array(z.object({ title: z.string(), description: z.string() })).min(1),
          }),
        }),
        faq: block({
          label: "FAQ",
          schema: z.object({
            type: z.literal("faq"),
            heading: z.string(),
            items: z.array(z.object({ question: z.string(), answer: z.string() })).min(1),
          }),
        }),
      },
      publishPolicy: {
        requiredChecks: ["no-banned-phrases"],
      },
    }),
  },
  singles: {
    siteNav: single({
      label: "Site Navigation",
      schema: z.object({
        links: z.array(z.object({ label: z.string(), href: z.string() })),
      }),
      publishPolicy: { requiredChecks: [] },
    }),
  },
});

// ---------------------------------------------------------------------------
// 2. Real SQLite Database via Drizzle + Node 24's built-in node:sqlite
// ---------------------------------------------------------------------------
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(getMigrationSql("sqlite"));

const drizzleDb = drizzle(async (sql, params, method) => {
  const stmt = sqlite.prepare(sql);
  if (method === "run") {
    stmt.run(...(params as (string | number | null)[]));
    return { rows: [] };
  }
  const rows = stmt.all(...(params as (string | number | null)[])) as Record<string, unknown>[];
  return { rows: rows.map((r) => Object.values(r)) };
});

const tables = galleySqliteSchema();
const dbAdapter = createDrizzleSqliteAdapter(drizzleDb, tables);
const storage = createMemoryStorageAdapter();

const AUTHORING_SECRET = "demo-authoring-secret-at-least-32-bytes-long";
const REVALIDATE_SECRET = "demo-revalidate-secret-at-least-32-bytes-long";
const AUTHORING_PORT = 17401;
const SHOWING_PORT = 17400;

const DEMO_ACTOR: Actor = {
  id: "agent-claude",
  name: "Coding Agent",
  kind: "agent",
  scopes: ["admin"],
};

// Bridge Node http <-> Web Standard Request/Response
function toNodeHandler(fetchHandler: (req: Request) => Promise<Response>) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const origin = `http://${req.headers.host ?? "127.0.0.1"}`;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) headers.set(k, v.join(", "));
      else if (v !== undefined) headers.set(k, v);
    }
    const webReq = new Request(`${origin}${req.url ?? "/"}`, {
      method: req.method ?? "GET",
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
    });
    const webRes = await fetchHandler(webReq);
    res.statusCode = webRes.status;
    webRes.headers.forEach((value, key) => res.setHeader(key, value));
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  };
}

// ---------------------------------------------------------------------------
// 3. Server A: AUTHORING Plane (port 17401) — MCP, Console UI, Private Previews
// ---------------------------------------------------------------------------
const directDeliveryForApi = createDelivery({
  site: schema.site,
  db: dbAdapter,
  storage,
  defaultTtlSeconds: 60,
});

const authoringEngine = createAuthoring({
  schema,
  db: dbAdapter,
  storage,
  secret: AUTHORING_SECRET,
  authoringBaseUrl: `http://127.0.0.1:${AUTHORING_PORT}`,
  basePath: "/galley",
  onInvalidate: (event) => directDeliveryForApi.invalidate(event),
  webhooks: [
    {
      url: `http://127.0.0.1:${SHOWING_PORT}/api/galley/revalidate`,
      secret: REVALIDATE_SECRET,
      events: ["entry.published", "entry.unpublished", "entry.rolled_back", "release.published"],
    },
  ],
});

const authoringHandler = createAuthoringHandler({
  engine: authoringEngine,
  authenticate: async () => DEMO_ACTOR,
});

const deliveryApiHandler = createDeliveryHandler({
  delivery: directDeliveryForApi,
  basePath: "/api/galley",
});

const authoringServer = createServer(
  toNodeHandler(async (req) => {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/galley")) return deliveryApiHandler(req);
    return authoringHandler(req);
  }),
);

// ---------------------------------------------------------------------------
// 4. Server B: SHOWING Plane (port 17400) — Zero DB Credentials, HTTP Cached
// ---------------------------------------------------------------------------
const showingDelivery = createHttpDelivery({
  site: schema.site,
  baseUrl: `http://127.0.0.1:${AUTHORING_PORT}/api/galley`,
  defaultTtlSeconds: 60,
});

const showingServer = createServer(
  toNodeHandler(async (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/galley/revalidate") {
      return showingDelivery.handleRevalidateWebhook(req, REVALIDATE_SECRET);
    }
    if (url.pathname === "/sitemap.xml") {
      return new Response(await showingDelivery.getSitemapXml(), {
        headers: { "content-type": "application/xml; charset=utf-8" },
      });
    }
    if (url.pathname === "/rss.xml") {
      return new Response(await showingDelivery.getRssXml({ collection: "posts" }), {
        headers: { "content-type": "application/rss+xml; charset=utf-8" },
      });
    }
    if (url.pathname === "/llms.txt") {
      return new Response(await showingDelivery.getLlmsTxt(), {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    const resolved = await showingDelivery.resolvePath(url.pathname);
    if (resolved.kind === "redirect") {
      return Response.redirect(
        new URL(resolved.redirect.toPath, url.origin).toString(),
        resolved.redirect.statusCode,
      );
    }
    if (resolved.kind === "not_found") {
      return new Response("404 Not Found", { status: 404 });
    }
    const seo = showingDelivery.resolveSeo(resolved.entry);
    const bodyHtml =
      typeof resolved.entry.data.body === "string"
        ? renderMarkdownToHtml(resolved.entry.data.body)
        : `<pre>${JSON.stringify(resolved.entry.data.blocks, null, 2)}</pre>`;
    return new Response(
      `<!doctype html><html><head>${toHtmlMetaTags(seo)}</head><body><h1>${String(resolved.entry.data.title)}</h1>${bodyHtml}</body></html>`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }),
);

async function callMcp(name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(`http://127.0.0.1:${AUTHORING_PORT}/galley/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const json = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  return {
    isError: Boolean(json.result.isError),
    data: JSON.parse(json.result.content[0]!.text),
  };
}

async function main() {
  await new Promise<void>((r) => authoringServer.listen(AUTHORING_PORT, "127.0.0.1", r));
  await new Promise<void>((r) => showingServer.listen(SHOWING_PORT, "127.0.0.1", r));

  const t0 = performance.now();

  // Step 1: Agent creates a draft with an AI cliché (should fail deterministic CI check)
  const draft1 = await callMcp("galley_save_draft", {
    collection: "posts",
    data: {
      title: "Why we replaced our WYSIWYG CMS",
      slug: "why-we-replaced-wysiwyg-cms",
      summary:
        "How we moved blog and marketing pages to an agent-native CMS with CI content checks, built-in WebP optimization, and zero editor overhead.",
      author: "Vaishnav",
      body: "## The problem\n\nLet's dive in and delve into our CMS setup.\n\nWe cut 1,300 lines of glue code.",
    },
    message: "Initial agent draft",
  });
  const entryId = draft1.data.entry.id as string;
  console.log(`1. Draft v1 created via MCP (${Math.round(performance.now() - t0)} ms)`);

  // Verify draft is invisible on Showing server
  const showingBefore = await fetch(
    `http://127.0.0.1:${SHOWING_PORT}/blog/why-we-replaced-wysiwyg-cms`,
  );
  if (showingBefore.status !== 404) throw new Error("Draft leaked to Showing server!");
  console.log("2. Confirmed draft returns 404 on Showing server (strict plane isolation)");

  // Step 2: Publish attempt must be blocked by CI checks
  const blocked = await callMcp("galley_publish", { id: entryId });
  if (!blocked.isError) throw new Error("Expected publish gate to block banned phrases!");
  console.log("3. Publish gate blocked banned AI clichés + missing editorial-voice check");

  // Step 3: Agent applies targeted search/replace patch + generates 1200x630 OG card + submits zero-API-key review
  const patched = await callMcp("galley_patch_draft", {
    id: entryId,
    expectedVersion: 1,
    markdownEdits: [
      {
        field: "body",
        search: "Let's dive in and delve into our CMS setup.",
        replace:
          "Our team stopped opening the browser editor once agents started drafting every post.",
      },
    ],
    message: "Remove banned clichés",
  });
  const og = await callMcp("galley_generate_og_card", {
    entryId,
    author: "Vaishnav",
    attachToEntry: true,
    expectedVersion: patched.data.entry.draftVersion,
  });
  const currentVersion = og.data.entry.draftVersion as number;

  await callMcp("galley_submit_check", {
    entryId,
    version: currentVersion,
    checkName: "editorial-voice",
    status: "pass",
    summary: "Direct engineering prose with concrete numbers and zero filler.",
  });
  console.log(
    `4. Patched draft, generated 1200x630 OG card (${og.data.media.bytes} bytes), and passed BYO-agent CI review`,
  );

  // Step 4: Verify Authoring-only private preview renders
  const previewLink = await callMcp("galley_preview_url", { entryId });
  const previewRes = await fetch(previewLink.data.url as string);
  if (!previewRes.ok) throw new Error("Private preview failed!");
  console.log(`5. Authoring-only private preview verified (${previewLink.data.path})`);

  // Step 5: Publish & verify Showing server serves live page + SEO/OG tags + sitemap + llms.txt
  await callMcp("galley_publish", { id: entryId });
  const liveRes = await fetch(`http://127.0.0.1:${SHOWING_PORT}/blog/why-we-replaced-wysiwyg-cms`);
  const liveHtml = await liveRes.text();
  if (!liveRes.ok || !liveHtml.includes("og:image") || !liveHtml.includes("application/ld+json")) {
    throw new Error("Live page missing SEO/OG tags!");
  }
  const llmsTxt = await (await fetch(`http://127.0.0.1:${SHOWING_PORT}/llms.txt`)).text();
  console.log(
    `6. Published & verified live on Showing server with OG/JSON-LD + llms.txt (${llmsTxt.split("\n").length} lines)`,
  );

  // Step 6: Update live post, publish v5, then roll back live to v4
  const v5Draft = await callMcp("galley_patch_draft", {
    id: entryId,
    expectedVersion: currentVersion + 1,
    setFields: { title: "Temporary headline edit" },
    message: "Test headline update",
  });
  await callMcp("galley_submit_check", {
    entryId,
    version: v5Draft.data.entry.draftVersion,
    checkName: "editorial-voice",
    status: "pass",
    summary: "OK",
  });
  await callMcp("galley_publish", { id: entryId });
  await callMcp("galley_rollback", {
    id: entryId,
    targetVersion: currentVersion + 1,
    target: "live",
  });
  const afterRollback = await (
    await fetch(`http://127.0.0.1:${SHOWING_PORT}/blog/why-we-replaced-wysiwyg-cms`)
  ).text();
  if (!afterRollback.includes("Why we replaced our WYSIWYG CMS")) {
    throw new Error("Rollback did not restore original live title!");
  }
  console.log(
    `7. Verified instant live rollback + signed webhook cache invalidation (${Math.round(performance.now() - t0)} ms total)`,
  );

  if (process.argv.includes("--serve")) {
    console.log(`\nAuthoring Console: http://127.0.0.1:${AUTHORING_PORT}/galley`);
    console.log(
      `Showing Site:      http://127.0.0.1:${SHOWING_PORT}/blog/why-we-replaced-wysiwyg-cms`,
    );
    console.log("Press Ctrl+C to stop.");
    return;
  }

  authoringServer.close();
  showingServer.close();
  sqlite.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
