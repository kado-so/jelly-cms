import { sha256Hex } from "../core/crypto.js";
import type { InvalidationEvent } from "../core/types.js";
import type { DeliveryClient } from "./client.js";

export interface DeliveryHandlerOptions {
  readonly delivery: DeliveryClient;
  /** Base path where the read-only delivery API is mounted (default: "/api/galley"). */
  readonly basePath?: string;
  /** Optional webhook secret enabling `POST <basePath>/revalidate`. */
  readonly revalidateSecret?: string;
  /** Optional hook after cache tags are invalidated via webhook (e.g. Next.js `revalidateTag`). */
  readonly onTagsInvalidated?: (
    tags: readonly string[],
    event: InvalidationEvent,
  ) => void | Promise<void>;
  /** Cache-Control header for JSON delivery responses (default: "public, max-age=30, stale-while-revalidate=300"). */
  readonly cacheControl?: string;
  /** Optional CORS origin for public delivery responses. */
  readonly corsOrigin?: string;
}

function respondWithEtag(
  request: Request,
  body: string,
  contentType: string,
  cacheControl: string,
  corsOrigin?: string,
): Response {
  const etag = `"${sha256Hex(body).slice(0, 20)}"`;
  const headers = new Headers({
    "content-type": contentType,
    etag,
    "cache-control": cacheControl,
  });
  if (corsOrigin) headers.set("access-control-allow-origin", corsOrigin);

  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch.trim() === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
}

/**
 * Strictly read-only public Delivery HTTP handler.
 * Serves published entries, singles, redirects, public-only media, sitemap.xml, rss.xml, llms.txt,
 * and optional signed `/revalidate` webhooks. Zero drafts, zero previews, zero write routes.
 */
export function createDeliveryHandler(
  options: DeliveryHandlerOptions,
): (request: Request) => Promise<Response> {
  const { delivery, revalidateSecret, onTagsInvalidated, corsOrigin } = options;
  const basePath = `/${(options.basePath ?? "/api/galley").replace(/^\/+|\/+$/g, "")}`;
  const cacheControl = options.cacheControl ?? "public, max-age=30, stale-while-revalidate=300";

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) {
      return Response.json(
        { error: { code: "NOT_FOUND", message: "Not found." } },
        { status: 404 },
      );
    }
    const subPath = pathname.slice(basePath.length) || "/";

    // Signed revalidation webhook
    if (subPath === "/revalidate") {
      if (!revalidateSecret) {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "Revalidation webhook is not enabled." } },
          { status: 404 },
        );
      }
      return delivery.handleRevalidateWebhook(request, revalidateSecret, onTagsInvalidated);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    if (subPath === "/entries") {
      const res = await delivery.listEntries({
        collection: url.searchParams.get("collection") ?? undefined,
        kind: (url.searchParams.get("kind") as "collection" | "page" | "single") ?? undefined,
        limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : undefined,
        offset: url.searchParams.get("offset") ? Number(url.searchParams.get("offset")) : undefined,
      });
      return respondWithEtag(
        request,
        JSON.stringify(res),
        "application/json; charset=utf-8",
        cacheControl,
        corsOrigin,
      );
    }

    let match: RegExpExecArray | null;
    if ((match = /^\/entries\/([^/]+)\/([^/]+)$/.exec(subPath))) {
      const entry = await delivery.getEntry(
        decodeURIComponent(match[1]!),
        decodeURIComponent(match[2]!),
      );
      if (!entry) {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "Entry not found." } },
          { status: 404 },
        );
      }
      return respondWithEtag(
        request,
        JSON.stringify(entry),
        "application/json; charset=utf-8",
        cacheControl,
        corsOrigin,
      );
    }

    if (subPath === "/pages") {
      const targetPath = url.searchParams.get("path") ?? "/";
      const resolved = await delivery.resolvePath(targetPath);
      return respondWithEtag(
        request,
        JSON.stringify(resolved),
        "application/json; charset=utf-8",
        cacheControl,
        corsOrigin,
      );
    }

    if ((match = /^\/singles\/([^/]+)$/.exec(subPath))) {
      const singleEntry = await delivery.getSingle(decodeURIComponent(match[1]!));
      if (!singleEntry) {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "Single not found." } },
          { status: 404 },
        );
      }
      return respondWithEtag(
        request,
        JSON.stringify(singleEntry),
        "application/json; charset=utf-8",
        cacheControl,
        corsOrigin,
      );
    }

    if (subPath === "/redirects") {
      const redirects = await delivery.listRedirects();
      return respondWithEtag(
        request,
        JSON.stringify(redirects),
        "application/json; charset=utf-8",
        cacheControl,
        corsOrigin,
      );
    }

    if ((match = /^\/media\/([^/]+)$/.exec(subPath))) {
      const mediaId = decodeURIComponent(match[1]!);
      const variant = url.searchParams.get("variant") ?? undefined;
      const obj = await delivery.getPublicMedia(mediaId, variant);
      if (!obj) {
        return new Response("Media not found.", { status: 404 });
      }
      const ifNoneMatch = request.headers.get("if-none-match");
      const headers = new Headers({
        "content-type": obj.contentType,
        etag: obj.etag,
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      });
      if (corsOrigin) headers.set("access-control-allow-origin", corsOrigin);
      if (ifNoneMatch && ifNoneMatch.trim() === obj.etag) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(request.method === "HEAD" ? null : Buffer.from(obj.data), {
        status: 200,
        headers,
      });
    }

    if (subPath === "/sitemap.xml") {
      const xml = await delivery.getSitemapXml();
      return respondWithEtag(
        request,
        xml,
        "application/xml; charset=utf-8",
        cacheControl,
        corsOrigin,
      );
    }

    if (subPath === "/rss.xml") {
      const xml = await delivery.getRssXml({
        collection: url.searchParams.get("collection") ?? undefined,
      });
      return respondWithEtag(
        request,
        xml,
        "application/rss+xml; charset=utf-8",
        cacheControl,
        corsOrigin,
      );
    }

    if (subPath === "/llms.txt") {
      const txt = await delivery.getLlmsTxt();
      return respondWithEtag(request, txt, "text/plain; charset=utf-8", cacheControl, corsOrigin);
    }

    return Response.json(
      { error: { code: "NOT_FOUND", message: "Delivery route not found." } },
      { status: 404 },
    );
  };
}
