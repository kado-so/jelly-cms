import { escapeHtml, renderMarkdownToHtml } from "../core/markdown.js";
import type { AnyContentDefinition, SiteConfig } from "../core/schema.js";
import type { BlockInstance, EntryRecord, MediaAssetRecord, SeoMetadata } from "../core/types.js";

export interface PreviewRenderContext {
  readonly entry: EntryRecord;
  readonly data: Record<string, unknown>;
  readonly version: number;
  readonly definition: AnyContentDefinition;
  readonly site: SiteConfig;
  readonly resolveMediaUrl: (mediaId: string, variant?: string) => string;
  readonly mediaMap: ReadonlyMap<string, MediaAssetRecord>;
}

/**
 * Custom HTML renderer registered on the Authoring plane so private previews
 * match the Showing site's exact design system (via shared monorepo UI or synced templates).
 */
export type PreviewRendererFn = (ctx: PreviewRenderContext) => string | Promise<string>;

export interface PreviewRendererConfig {
  /** Per-collection or per-page-template custom HTML renderers. */
  readonly renderers?: Readonly<Record<string, PreviewRendererFn>>;
  /** Optional synced CSS stylesheets (inline CSS strings or URLs) injected into the preview document. */
  readonly stylesheets?: readonly ({ readonly href: string } | { readonly inlineCss: string })[];
}

function renderDefaultBlock(block: BlockInstance, ctx: PreviewRenderContext): string {
  const type = block.type;
  const heading =
    typeof block.heading === "string"
      ? block.heading
      : typeof block.title === "string"
        ? block.title
        : "";
  const subheading =
    typeof block.subheading === "string"
      ? block.subheading
      : typeof block.subtitle === "string"
        ? block.subtitle
        : typeof block.description === "string"
          ? block.description
          : "";

  if (type === "hero") {
    const ctaLabel = typeof block.ctaLabel === "string" ? block.ctaLabel : "";
    const ctaHref = typeof block.ctaHref === "string" ? block.ctaHref : "#";
    const eyebrow = typeof block.eyebrow === "string" ? block.eyebrow : "";
    const imageId = typeof block.image === "string" ? block.image : null;
    return `<section class="g-block g-hero">
      ${eyebrow ? `<div class="g-eyebrow">${escapeHtml(eyebrow)}</div>` : ""}
      <h1>${escapeHtml(heading)}</h1>
      ${subheading ? `<p class="g-lead">${escapeHtml(subheading)}</p>` : ""}
      ${ctaLabel ? `<a class="g-btn" href="${escapeHtml(ctaHref)}">${escapeHtml(ctaLabel)}</a>` : ""}
      ${imageId ? `<figure class="g-hero-img"><img src="${escapeHtml(ctx.resolveMediaUrl(imageId))}" alt="${escapeHtml(ctx.mediaMap.get(imageId)?.alt ?? heading)}" /></figure>` : ""}
    </section>`;
  }

  if (type === "featureGrid" && Array.isArray(block.items)) {
    const cards = block.items
      .map((item) => {
        const it = item as Record<string, unknown>;
        return `<div class="g-card"><h3>${escapeHtml(String(it.title ?? ""))}</h3><p>${escapeHtml(String(it.description ?? ""))}</p></div>`;
      })
      .join("");
    return `<section class="g-block">
      ${heading ? `<h2>${escapeHtml(heading)}</h2>` : ""}
      ${subheading ? `<p class="g-muted">${escapeHtml(subheading)}</p>` : ""}
      <div class="g-grid">${cards}</div>
    </section>`;
  }

  if (type === "faq" && Array.isArray(block.items)) {
    const rows = block.items
      .map((item) => {
        const it = item as Record<string, unknown>;
        return `<details class="g-faq" open><summary>${escapeHtml(String(it.question ?? ""))}</summary><p>${escapeHtml(String(it.answer ?? ""))}</p></details>`;
      })
      .join("");
    return `<section class="g-block">
      ${heading ? `<h2>${escapeHtml(heading)}</h2>` : ""}
      ${rows}
    </section>`;
  }

  if (type === "pricingTable" && Array.isArray(block.tiers)) {
    const tiers = block.tiers
      .map((tier) => {
        const t = tier as Record<string, unknown>;
        const features = Array.isArray(t.features)
          ? `<ul>${t.features.map((f) => `<li>${escapeHtml(String(f))}</li>`).join("")}</ul>`
          : "";
        return `<div class="g-card g-tier"><h3>${escapeHtml(String(t.name ?? ""))}</h3><div class="g-price">${escapeHtml(String(t.price ?? ""))}</div><p>${escapeHtml(String(t.description ?? ""))}</p>${features}</div>`;
      })
      .join("");
    return `<section class="g-block">
      ${heading ? `<h2>${escapeHtml(heading)}</h2>` : ""}
      <div class="g-grid">${tiers}</div>
    </section>`;
  }

  if (type === "cta" || type === "ctaBanner") {
    const ctaLabel = typeof block.ctaLabel === "string" ? block.ctaLabel : "Get started";
    return `<section class="g-block g-cta">
      <h2>${escapeHtml(heading)}</h2>
      ${subheading ? `<p>${escapeHtml(subheading)}</p>` : ""}
      <span class="g-btn">${escapeHtml(ctaLabel)}</span>
    </section>`;
  }

  if ((type === "markdownProse" || type === "prose") && typeof block.body === "string") {
    return `<section class="g-block g-prose">${renderMarkdownToHtml(block.body, { resolveMediaUrl: ctx.resolveMediaUrl })}</section>`;
  }

  // Generic structured block preview
  return `<section class="g-block g-generic">
    <div class="g-eyebrow">Block: ${escapeHtml(type)}</div>
    ${heading ? `<h3>${escapeHtml(heading)}</h3>` : ""}
    ${subheading ? `<p>${escapeHtml(subheading)}</p>` : ""}
    <pre><code>${escapeHtml(JSON.stringify(block, null, 2))}</code></pre>
  </section>`;
}

export async function renderDefaultPreviewBody(ctx: PreviewRenderContext): Promise<string> {
  const { data, definition: def } = ctx;
  const title =
    def.kind !== "single" && typeof data[def.titleField] === "string"
      ? String(data[def.titleField])
      : def.label;
  const summary =
    typeof data.summary === "string"
      ? data.summary
      : typeof data.description === "string"
        ? data.description
        : "";
  const coverId = typeof data.coverImage === "string" ? data.coverImage : null;

  if (def.kind === "page" && def.blocksField && Array.isArray(data[def.blocksField])) {
    const blocks = data[def.blocksField] as BlockInstance[];
    return `<main class="g-page">${blocks.map((b) => renderDefaultBlock(b, ctx)).join("\n")}</main>`;
  }

  const mdSections = (def.markdownFields ?? [])
    .map((field) => {
      const val = data[field];
      if (typeof val !== "string") return "";
      return `<div class="g-prose">${renderMarkdownToHtml(val, { resolveMediaUrl: ctx.resolveMediaUrl })}</div>`;
    })
    .filter(Boolean)
    .join("\n");

  const fallbackJson = !mdSections
    ? `<pre class="g-json"><code>${escapeHtml(JSON.stringify(data, null, 2))}</code></pre>`
    : "";

  return `<article class="g-article">
    <header class="g-header">
      <div class="g-eyebrow">${escapeHtml(def.label)} · v${ctx.version} · ${escapeHtml(ctx.entry.status)}</div>
      <h1>${escapeHtml(title)}</h1>
      ${summary ? `<p class="g-lead">${escapeHtml(summary)}</p>` : ""}
      ${coverId ? `<figure class="g-cover"><img src="${escapeHtml(ctx.resolveMediaUrl(coverId))}" alt="${escapeHtml(ctx.mediaMap.get(coverId)?.alt ?? title)}" /></figure>` : ""}
    </header>
    ${mdSections}
    ${fallbackJson}
  </article>`;
}

export function renderSeoPreviewHtml(ctx: PreviewRenderContext): string {
  const { data, definition: def, site, entry } = ctx;
  const seoField = def.kind !== "single" ? (def.seoField ?? "seo") : "seo";
  const seo = (data[seoField] as SeoMetadata | undefined) ?? {};
  const title =
    seo.title ??
    (def.kind !== "single" && typeof data[def.titleField] === "string"
      ? String(data[def.titleField])
      : def.label);
  const desc =
    seo.description ??
    (typeof data.summary === "string"
      ? data.summary
      : typeof data.description === "string"
        ? data.description
        : "");
  const ogTitle = seo.ogTitle ?? title;
  const ogDesc = seo.ogDescription ?? desc;
  const canonical =
    seo.canonicalUrl ?? `${site.baseUrl}${entry.path ?? `/${entry.collection}/${entry.slug}`}`;
  const ogImageId = seo.ogImageId ?? (typeof data.coverImage === "string" ? data.coverImage : null);
  const ogImageUrl = ogImageId
    ? ctx.resolveMediaUrl(ogImageId, "og")
    : (site.defaultOgImageUrl ?? "");
  const host = (() => {
    try {
      return new URL(canonical).host;
    } catch {
      return site.baseUrl;
    }
  })();

  const titleWarn =
    title.length > 60 ? ` (${title.length} chars — may truncate)` : ` (${title.length} chars)`;
  const descWarn =
    desc.length < 110 || desc.length > 160
      ? ` (${desc.length} chars — aim for 120–160)`
      : ` (${desc.length} chars — optimal)`;

  return `<div class="g-seo-grid">
    <section class="g-seo-card">
      <div class="g-eyebrow">Google SERP Preview · Desktop</div>
      <div class="g-serp">
        <div class="g-serp-url">${escapeHtml(site.name)} <span>› ${escapeHtml(canonical)}</span></div>
        <div class="g-serp-title">${escapeHtml(title.slice(0, 65))}${title.length > 65 ? "..." : ""}</div>
        <div class="g-serp-desc">${escapeHtml(desc.slice(0, 160))}${desc.length > 160 ? "..." : ""}</div>
      </div>
      <div class="g-seo-meta">
        <span>Title${escapeHtml(titleWarn)}</span>
        <span>Description${escapeHtml(descWarn)}</span>
        <span>Robots: ${escapeHtml(seo.robots ?? "index, follow")}</span>
      </div>
    </section>

    <section class="g-seo-card">
      <div class="g-eyebrow">Social Open Graph Card (X / LinkedIn / Slack · 1200×630)</div>
      <div class="g-og-card">
        ${
          ogImageUrl
            ? `<div class="g-og-img"><img src="${escapeHtml(ogImageUrl)}" alt="${escapeHtml(ogTitle)}" /></div>`
            : `<div class="g-og-img g-og-missing">No OG image set — click "Generate OG Card" in console</div>`
        }
        <div class="g-og-body">
          <div class="g-og-host">${escapeHtml(host)}</div>
          <div class="g-og-title">${escapeHtml(ogTitle)}</div>
          <div class="g-og-desc">${escapeHtml(ogDesc)}</div>
        </div>
      </div>
    </section>
  </div>`;
}

export async function renderAuthoringPreviewDocument(
  ctx: PreviewRenderContext,
  options?: PreviewRendererConfig & { readonly mode?: "page" | "seo" },
): Promise<string> {
  const customRenderer = options?.renderers?.[ctx.definition.name];
  const bodyHtml =
    options?.mode === "seo"
      ? renderSeoPreviewHtml(ctx)
      : customRenderer
        ? await customRenderer(ctx)
        : await renderDefaultPreviewBody(ctx);

  const stylesheetTags = (options?.stylesheets ?? [])
    .map((s) =>
      "href" in s
        ? `<link rel="stylesheet" href="${escapeHtml(s.href)}" />`
        : `<style>${s.inlineCss}</style>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="${escapeHtml(ctx.site.language ?? "en")}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Preview: ${escapeHtml(ctx.entry.slug)} (v${ctx.version}) · ${escapeHtml(ctx.site.name)}</title>
  <style>
    :root { --accent: ${escapeHtml(ctx.site.brandColor ?? "#0f766e")}; --bg: #fafaf8; --fg: #0f172a; --muted: #475569; --border: #e2e8f0; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: var(--fg); background: var(--bg); line-height: 1.65; }
    .g-banner { position: sticky; top: 0; z-index: 50; background: #0f172a; color: #f8fafc; padding: 8px 16px; font-size: 12px; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .g-banner strong { color: #5eead4; }
    .g-article, .g-page { max-width: 820px; margin: 36px auto; padding: 0 24px 72px; }
    .g-eyebrow { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--accent); margin-bottom: 10px; }
    h1 { font-size: clamp(2rem, 4vw, 2.75rem); line-height: 1.15; margin: 0 0 16px; letter-spacing: -0.02em; }
    h2 { font-size: 1.5rem; margin: 32px 0 12px; }
    h3 { font-size: 1.15rem; margin: 20px 0 8px; }
    .g-lead { font-size: 1.15rem; color: var(--muted); margin: 0 0 24px; }
    .g-cover img, .g-hero-img img, .g-prose img { max-width: 100%; height: auto; border-radius: 12px; border: 1px solid var(--border); display: block; }
    .g-prose pre, .g-json { background: #0f172a; color: #e2e8f0; padding: 16px; border-radius: 10px; overflow-x: auto; font-size: 13px; }
    .g-prose code { background: #e2e8f0; padding: 2px 5px; border-radius: 4px; font-size: 0.9em; }
    .g-prose pre code { background: none; padding: 0; }
    .g-prose blockquote { border-left: 3px solid var(--accent); margin: 20px 0; padding: 4px 16px; color: var(--muted); }
    .g-prose table { width: 100%; border-collapse: collapse; margin: 20px 0; }
    .g-prose th, .g-prose td { border: 1px solid var(--border); padding: 8px 12px; text-align: left; }
    .g-block { margin-bottom: 44px; padding-bottom: 36px; border-bottom: 1px solid var(--border); }
    .g-hero { padding: 32px; background: #ffffff; border: 1px solid var(--border); border-radius: 16px; }
    .g-btn { display: inline-block; background: var(--accent); color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: 600; font-size: 14px; }
    .g-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-top: 16px; }
    .g-card { background: #ffffff; border: 1px solid var(--border); border-radius: 12px; padding: 18px; }
    .g-price { font-size: 1.75rem; font-weight: 700; margin: 6px 0; color: var(--accent); }
    .g-faq { background: #ffffff; border: 1px solid var(--border); border-radius: 10px; padding: 12px 16px; margin-bottom: 10px; }
    .g-faq summary { font-weight: 600; cursor: pointer; }
    .g-cta { text-align: center; background: #0f172a; color: #f8fafc; padding: 36px 24px; border-radius: 16px; border: none; }
    .g-seo-grid { max-width: 820px; margin: 28px auto; padding: 0 24px 48px; display: grid; gap: 24px; }
    .g-seo-card { background: #ffffff; border: 1px solid var(--border); border-radius: 14px; padding: 20px; }
    .g-serp { font-family: Arial, sans-serif; padding: 14px; border: 1px solid #e5e7eb; border-radius: 10px; background: #fff; }
    .g-serp-url { font-size: 13px; color: #202124; margin-bottom: 4px; }
    .g-serp-url span { color: #5f6368; }
    .g-serp-title { font-size: 20px; color: #1a0dab; line-height: 1.3; margin-bottom: 4px; }
    .g-serp-desc { font-size: 14px; color: #4d5156; line-height: 1.5; }
    .g-seo-meta { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12px; color: var(--muted); margin-top: 12px; }
    .g-og-card { border: 1px solid var(--border); border-radius: 12px; overflow: hidden; max-width: 560px; background: #fff; }
    .g-og-img { aspect-ratio: 1200 / 630; background: #0f172a; display: flex; align-items: center; justify-content: center; overflow: hidden; }
    .g-og-img img { width: 100%; height: 100%; object-fit: cover; }
    .g-og-missing { color: #94a3b8; font-size: 13px; padding: 24px; text-align: center; }
    .g-og-body { padding: 14px 16px; border-top: 1px solid var(--border); }
    .g-og-host { font-size: 12px; color: var(--muted); text-transform: uppercase; }
    .g-og-title { font-weight: 700; font-size: 16px; margin: 4px 0; }
    .g-og-desc { font-size: 13px; color: var(--muted); }
  </style>
  ${stylesheetTags}
</head>
<body>
  <div class="g-banner">
    <span><strong>GALLEY AUTHORING PREVIEW</strong> · ${escapeHtml(ctx.entry.collection)}/${escapeHtml(ctx.entry.slug)} · v${ctx.version} (${escapeHtml(ctx.entry.status)})</span>
    <span>Private Authoring Plane Only · Not Indexed</span>
  </div>
  ${bodyHtml}
</body>
</html>`;
}
