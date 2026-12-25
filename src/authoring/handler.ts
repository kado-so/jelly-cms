import { GalleyError, UnauthorizedError } from "../core/errors.js";
import type { Actor, MediaAssetRecord } from "../core/types.js";
import { renderAuthoringConsoleHtml } from "./console-ui.js";
import type { AuthoringEngine } from "./engine.js";
import { handleMcpHttpRequest } from "./mcp.js";
import { renderAuthoringPreviewDocument, type PreviewRendererConfig } from "./preview.js";

export type AuthenticateFn = (request: Request) => Actor | null | Promise<Actor | null>;

export interface AuthoringHandlerOptions {
  readonly engine: AuthoringEngine;
  /**
   * Required fail-closed authentication callback.
   * Return an Actor with scopes for valid requests, or null to deny (401).
   */
  readonly authenticate: AuthenticateFn;
  /** Custom preview renderers & synced stylesheets (Authoring plane ONLY). */
  readonly preview?: PreviewRendererConfig;
  /** Whether signed HMAC preview tokens can view `/preview/:id` without a staff session (default: true). */
  readonly allowTokenOnlyPreview?: boolean;
  /** Optional CORS headers for MCP / API routes. */
  readonly corsOrigin?: string;
}

function withCors(response: Response, origin?: string): Response {
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  headers.set("access-control-allow-headers", "authorization, content-type, mcp-session-id");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function errorToResponse(err: unknown): Response {
  if (err instanceof GalleyError) {
    return Response.json(err.toJSON(), { status: err.status });
  }
  const message = err instanceof Error ? err.message : "Internal server error.";
  return Response.json({ error: { code: "INTERNAL_ERROR", message } }, { status: 500 });
}

async function readJsonBody<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new GalleyError("VALIDATION_ERROR", "Invalid JSON request body.", 400);
  }
}

/**
 * Web Standard `fetch(Request) => Response` handler for the GalleyCMS Authoring Plane.
 * Mount on Hono, Next.js App Router, Express, Fastify, Astro, TanStack Start, Bun, or Workers.
 *
 * Routes under `engine.basePath` (default `/galley`):
 * - `GET  /`                           — Zero-editor Review & Preview Console UI
 * - `GET  /preview/:id`                — Private Authoring-only visual preview (token or auth)
 * - `GET  /media/:id`                  — Authoring-side media serving (auth or valid preview token)
 * - `POST /mcp`                        — Streamable HTTP MCP server for AI agents
 * - `GET  /api/schema`                 — Full content schema & check rubric introspection
 * - `GET  /api/entries`                — List entries
 * - `POST /api/entries`                — Create/update draft (CAS)
 * - `GET  /api/entries/:id`            — Read entry + refs + checks + publish gate
 * - `PATCH /api/entries/:id`           — Targeted draft patch (fields, markdown edits, block ops)
 * - `GET  /api/entries/:id/diff`       — Draft-vs-live or version-to-version diff
 * - `GET  /api/entries/:id/versions`   — Version history
 * - `POST /api/entries/:id/rollback`   — Roll back draft or live pointer
 * - `POST /api/entries/:id/publish`    — Publish or schedule entry
 * - `POST /api/entries/:id/unpublish`  — Unpublish entry
 * - `POST /api/entries/:id/checks/run` — Run deterministic CI checks
 * - `GET  /api/entries/:id/rubrics`    — Get BYO-agent CI review rubrics
 * - `POST /api/entries/:id/checks`     — Submit a CI check run (agent/webhook/human)
 * - `GET|POST /api/entries/:id/reviews`— List or add human review notes
 * - `POST /api/reviews/:noteId/resolve`— Resolve a review note
 * - `POST /api/entries/:id/preview-link`— Mint signed private preview link
 * - `GET|POST /api/media`              — List or upload & optimize images
 * - `DELETE /api/media/:id`            — Delete unreferenced media
 * - `POST /api/og-card`                — Render programmatic 1200x630 OG card PNG
 * - `GET|POST /api/releases`           — Manage atomic multi-entry releases
 * - `POST /api/releases/:id/publish|rollback`
 * - `GET|POST /api/redirects`          — Manage URL redirects
 * - `DELETE /api/redirects/:id`
 */
export function createAuthoringHandler(
  options: AuthoringHandlerOptions,
): (request: Request) => Promise<Response> {
  const { engine, authenticate, preview, corsOrigin } = options;
  const allowTokenOnlyPreview = options.allowTokenOnlyPreview ?? true;
  const basePath = engine.basePath.replace(/\/+$/, "");

  return async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), corsOrigin);
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) {
      return withCors(
        Response.json(
          { error: { code: "NOT_FOUND", message: "Route outside GalleyCMS basePath." } },
          { status: 404 },
        ),
        corsOrigin,
      );
    }

    const subPath = pathname.slice(basePath.length) || "/";

    try {
      // 1. Authoring-only private preview route (accepts authenticated actor OR valid signed preview token)
      const previewMatch = /^\/preview\/([^/]+)$/.exec(subPath);
      if (previewMatch && request.method === "GET") {
        const entryId = decodeURIComponent(previewMatch[1]!);
        const token = url.searchParams.get("token");
        const tokenPayload = token ? engine.verifyPreview(token) : null;
        const actor = await authenticate(request);

        const tokenMatches = tokenPayload && tokenPayload.entryId === entryId;
        if (!actor && !(allowTokenOnlyPreview && tokenMatches)) {
          throw new UnauthorizedError(
            "Valid staff authentication or signed preview token required.",
          );
        }

        const entry = await engine.db.getEntryById(entryId);
        if (!entry) {
          return new Response("Preview entry not found.", { status: 404 });
        }
        const def = engine.getDefinition(entry.collection);
        const requestedVer =
          tokenPayload?.version ??
          (url.searchParams.get("v") ? Number(url.searchParams.get("v")) : entry.draftVersion);
        const versionSnap =
          requestedVer === entry.draftVersion
            ? null
            : await engine.db.getVersion(entry.id, requestedVer);
        const data = versionSnap ? versionSnap.data : entry.draftData;
        const version = versionSnap ? versionSnap.version : entry.draftVersion;

        const refs = await engine.db.listRefsFrom(entry.id);
        const mediaMap = new Map<string, MediaAssetRecord>();
        for (const r of refs) {
          if (r.refKind === "media" && !mediaMap.has(r.targetId)) {
            const asset = await engine.db.getMediaById(r.targetId);
            if (asset) mediaMap.set(asset.id, asset);
          }
        }

        const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : "";
        const mode = url.searchParams.get("mode") === "seo" ? "seo" : "page";
        const html = await renderAuthoringPreviewDocument(
          {
            entry,
            data,
            version,
            definition: def,
            site: engine.schema.site,
            mediaMap,
            resolveMediaUrl: (mediaId, variant) => {
              const params = new URLSearchParams();
              if (variant) params.set("variant", variant);
              if (token) params.set("token", token);
              const qs = params.toString();
              return `${basePath}/media/${encodeURIComponent(mediaId)}${qs ? `?${qs}` : tokenQuery ? "" : ""}`;
            },
          },
          { ...preview, mode },
        );

        return new Response(html, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "private, no-store",
            "x-robots-tag": "noindex, nofollow",
          },
        });
      }

      // 2. Authoring-side media serving (authenticated actor OR valid preview token referencing that media)
      const mediaMatch = /^\/media\/([^/]+)$/.exec(subPath);
      if (mediaMatch && request.method === "GET") {
        const mediaId = decodeURIComponent(mediaMatch[1]!);
        const actor = await authenticate(request);
        const token = url.searchParams.get("token");
        const tokenPayload = token ? engine.verifyPreview(token) : null;

        if (!actor) {
          if (!allowTokenOnlyPreview || !tokenPayload) {
            throw new UnauthorizedError("Authentication or valid preview token required.");
          }
          const refs = await engine.db.listRefsFrom(tokenPayload.entryId);
          const referenced = refs.some((r) => r.refKind === "media" && r.targetId === mediaId);
          if (!referenced) {
            throw new UnauthorizedError("Preview token does not grant access to this media asset.");
          }
        }

        const variant = url.searchParams.get("variant") ?? undefined;
        const obj = await engine.readMediaObject(mediaId, variant);
        if (!obj) {
          return new Response("Media not found.", { status: 404 });
        }
        return new Response(Buffer.from(obj.data), {
          status: 200,
          headers: {
            "content-type": obj.contentType,
            "cache-control": "private, max-age=300",
            ...(obj.etag ? { etag: obj.etag } : {}),
            "x-content-type-options": "nosniff",
          },
        });
      }

      // 3. All remaining routes require an authenticated Actor (fail closed)
      const actor = await authenticate(request);
      if (!actor) {
        throw new UnauthorizedError("Valid authentication required for GalleyCMS Authoring.");
      }

      // Console UI
      if (subPath === "/" && request.method === "GET") {
        const html = renderAuthoringConsoleHtml({
          basePath,
          site: engine.schema.site,
          actorName: actor.name,
        });
        return new Response(html, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "private, no-store",
            "x-robots-tag": "noindex, nofollow",
          },
        });
      }

      // Streamable HTTP MCP server
      if (subPath === "/mcp") {
        return withCors(await handleMcpHttpRequest(engine, actor, request), corsOrigin);
      }

      // REST API under /api/*
      if (!subPath.startsWith("/api")) {
        return withCors(
          Response.json({ error: { code: "NOT_FOUND", message: "Not found." } }, { status: 404 }),
          corsOrigin,
        );
      }

      const apiPath = subPath.slice("/api".length) || "/";
      const method = request.method;

      if (apiPath === "/schema" && method === "GET") {
        return withCors(Response.json(engine.describeSchema()), corsOrigin);
      }

      if (apiPath === "/entries" && method === "GET") {
        const res = await engine.listEntries(actor, {
          collection: url.searchParams.get("collection") ?? undefined,
          kind: (url.searchParams.get("kind") as "collection" | "page" | "single") ?? undefined,
          status:
            (url.searchParams.get("status") as "draft" | "published" | "scheduled" | "archived") ??
            undefined,
          query: url.searchParams.get("query") ?? undefined,
          limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : undefined,
          offset: url.searchParams.get("offset")
            ? Number(url.searchParams.get("offset"))
            : undefined,
        });
        return withCors(Response.json(res), corsOrigin);
      }

      if (apiPath === "/entries" && method === "POST") {
        const body = await readJsonBody<{
          collection: string;
          id?: string;
          expectedVersion?: number;
          data: Record<string, unknown>;
          message?: string;
        }>(request);
        const saved = await engine.saveDraft(actor, body);
        return withCors(Response.json(saved, { status: body.id ? 200 : 201 }), corsOrigin);
      }

      let match: RegExpExecArray | null;

      if ((match = /^\/entries\/([^/]+)$/.exec(apiPath))) {
        const id = decodeURIComponent(match[1]!);
        if (method === "GET") {
          const detail = await engine.getEntry(actor, id, {
            includeRefs: true,
            includeChecks: true,
          });
          return withCors(Response.json(detail), corsOrigin);
        }
        if (method === "PATCH") {
          const body = await readJsonBody<Record<string, unknown>>(request);
          const patched = await engine.patchDraft(actor, {
            id,
            expectedVersion: Number(body.expectedVersion),
            setFields: body.setFields as Record<string, unknown> | undefined,
            markdownEdits: body.markdownEdits as never,
            blockOps: body.blockOps as never,
            message: typeof body.message === "string" ? body.message : undefined,
          });
          return withCors(Response.json(patched), corsOrigin);
        }
      }

      if ((match = /^\/entries\/([^/]+)\/diff$/.exec(apiPath)) && method === "GET") {
        const id = decodeURIComponent(match[1]!);
        const fromV = url.searchParams.get("from");
        const toV = url.searchParams.get("to");
        const diff = await engine.diffEntry(actor, id, {
          fromVersion: fromV ? Number(fromV) : undefined,
          toVersion: toV ? Number(toV) : undefined,
        });
        return withCors(Response.json(diff), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/versions$/.exec(apiPath)) && method === "GET") {
        const id = decodeURIComponent(match[1]!);
        const versions = await engine.listVersions(actor, id);
        return withCors(Response.json(versions), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/rollback$/.exec(apiPath)) && method === "POST") {
        const id = decodeURIComponent(match[1]!);
        const body = await readJsonBody<{
          targetVersion: number;
          target?: "draft" | "live";
          message?: string;
        }>(request);
        const entry = await engine.rollbackEntry(actor, { id, ...body });
        return withCors(Response.json(entry), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/publish$/.exec(apiPath)) && method === "POST") {
        const id = decodeURIComponent(match[1]!);
        const body = await readJsonBody<Record<string, unknown>>(request).catch(
          () => ({}) as Record<string, unknown>,
        );
        const entry = await engine.publishEntry(actor, {
          id,
          expectedVersion:
            typeof body.expectedVersion === "number" ? body.expectedVersion : undefined,
          publishedAt: typeof body.publishedAt === "string" ? body.publishedAt : undefined,
          message: typeof body.message === "string" ? body.message : undefined,
          overrideReason: typeof body.overrideReason === "string" ? body.overrideReason : undefined,
        });
        return withCors(Response.json(entry), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/unpublish$/.exec(apiPath)) && method === "POST") {
        const id = decodeURIComponent(match[1]!);
        const entry = await engine.unpublishEntry(actor, id);
        return withCors(Response.json(entry), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/checks\/run$/.exec(apiPath)) && method === "POST") {
        const id = decodeURIComponent(match[1]!);
        const runs = await engine.runDeterministicChecks(actor, id);
        return withCors(Response.json(runs), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/rubrics$/.exec(apiPath)) && method === "GET") {
        const id = decodeURIComponent(match[1]!);
        const rubrics = await engine.getCheckRubrics(actor, id);
        return withCors(Response.json(rubrics), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/checks$/.exec(apiPath)) && method === "POST") {
        const entryId = decodeURIComponent(match[1]!);
        const body = await readJsonBody<Record<string, unknown>>(request);
        const run = await engine.submitCheckRun(actor, {
          entryId,
          version: typeof body.version === "number" ? body.version : undefined,
          checkName: String(body.checkName ?? ""),
          source: body.source as never,
          status: body.status as never,
          summary: String(body.summary ?? ""),
          annotations: (body.annotations as never) ?? [],
        });
        return withCors(Response.json(run, { status: 201 }), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/reviews$/.exec(apiPath))) {
        const entryId = decodeURIComponent(match[1]!);
        if (method === "GET") {
          const status = url.searchParams.get("status") as "open" | "resolved" | null;
          const notes = await engine.listReviewNotes(actor, entryId, {
            status: status ?? undefined,
          });
          return withCors(Response.json(notes), corsOrigin);
        }
        if (method === "POST") {
          const body = await readJsonBody<{
            body: string;
            fieldPath?: string;
            blockId?: string;
          }>(request);
          const note = await engine.addReviewNote(actor, { entryId, ...body });
          return withCors(Response.json(note, { status: 201 }), corsOrigin);
        }
      }

      if ((match = /^\/reviews\/([^/]+)\/resolve$/.exec(apiPath)) && method === "POST") {
        const note = await engine.resolveReviewNote(actor, decodeURIComponent(match[1]!));
        return withCors(Response.json(note), corsOrigin);
      }

      if ((match = /^\/entries\/([^/]+)\/preview-link$/.exec(apiPath)) && method === "POST") {
        const id = decodeURIComponent(match[1]!);
        const body = await readJsonBody<{ version?: number; ttlSeconds?: number }>(request).catch(
          () => ({}) as { version?: number; ttlSeconds?: number },
        );
        const link = await engine.createPreviewLink(actor, id, body);
        return withCors(Response.json(link), corsOrigin);
      }

      if (apiPath === "/media" && method === "GET") {
        const list = await engine.listMedia(actor, {
          limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : undefined,
          offset: url.searchParams.get("offset")
            ? Number(url.searchParams.get("offset"))
            : undefined,
        });
        return withCors(Response.json(list), corsOrigin);
      }

      if (apiPath === "/media" && method === "POST") {
        const body = await readJsonBody<{
          filename: string;
          alt: string;
          base64: string;
          generateOgVariant?: boolean;
        }>(request);
        const asset = await engine.uploadMedia(actor, {
          filename: body.filename,
          alt: body.alt,
          bytes: new Uint8Array(Buffer.from(body.base64, "base64")),
          generateOgVariant: body.generateOgVariant,
        });
        return withCors(Response.json(asset, { status: 201 }), corsOrigin);
      }

      if ((match = /^\/media\/([^/]+)$/.exec(apiPath)) && method === "DELETE") {
        const force = url.searchParams.get("force") === "true";
        const deleted = await engine.deleteMedia(actor, decodeURIComponent(match[1]!), { force });
        return withCors(Response.json({ deleted }), corsOrigin);
      }

      if (apiPath === "/og-card" && method === "POST") {
        const body = await readJsonBody<Record<string, unknown>>(request);
        const res = await engine.generateOgCard(actor, body as never);
        return withCors(Response.json(res, { status: 201 }), corsOrigin);
      }

      if (apiPath === "/releases" && method === "GET") {
        return withCors(Response.json(await engine.listReleases(actor)), corsOrigin);
      }

      if (apiPath === "/releases" && method === "POST") {
        const body = await readJsonBody<{
          name: string;
          description?: string;
          entryIds?: string[];
          scheduledAt?: string;
        }>(request);
        return withCors(
          Response.json(await engine.createRelease(actor, body), { status: 201 }),
          corsOrigin,
        );
      }

      if ((match = /^\/releases\/([^/]+)\/publish$/.exec(apiPath)) && method === "POST") {
        const id = decodeURIComponent(match[1]!);
        const res = await engine.publishRelease(actor, id);
        return withCors(Response.json(res), corsOrigin);
      }

      if ((match = /^\/releases\/([^/]+)\/rollback$/.exec(apiPath)) && method === "POST") {
        const id = decodeURIComponent(match[1]!);
        const res = await engine.rollbackRelease(actor, id);
        return withCors(Response.json(res), corsOrigin);
      }

      if (apiPath === "/redirects" && method === "GET") {
        return withCors(Response.json(await engine.listRedirects(actor)), corsOrigin);
      }

      if (apiPath === "/redirects" && method === "POST") {
        const body = await readJsonBody<{
          fromPath: string;
          toPath: string;
          statusCode?: 301 | 302 | 307 | 308;
        }>(request);
        return withCors(
          Response.json(await engine.upsertRedirect(actor, body), { status: 201 }),
          corsOrigin,
        );
      }

      if ((match = /^\/redirects\/([^/]+)$/.exec(apiPath)) && method === "DELETE") {
        const deleted = await engine.deleteRedirect(actor, decodeURIComponent(match[1]!));
        return withCors(Response.json({ deleted }), corsOrigin);
      }

      return withCors(
        Response.json(
          { error: { code: "NOT_FOUND", message: "API route not found." } },
          { status: 404 },
        ),
        corsOrigin,
      );
    } catch (err) {
      return withCors(errorToResponse(err), corsOrigin);
    }
  };
}
