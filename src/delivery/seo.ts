import { escapeHtml } from "../core/markdown.js";
import type { SiteConfig } from "../core/schema.js";
import type { MediaAssetRecord, SeoMetadata } from "../core/types.js";
import { thumbHashToDataUrl } from "../media/thumbhash.js";

export interface PublishedEntry<TData extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly collection: string;
  readonly kind: "collection" | "page" | "single";
  readonly template: string | null;
  readonly slug: string;
  readonly path: string | null;
  readonly version: number;
  readonly data: TData;
  readonly contentHash: string;
  readonly publishedAt: string;
  readonly updatedAt: string;
}

export interface ResolvedSeo {
  readonly title: string;
  readonly description: string;
  readonly canonicalUrl: string;
  readonly robots: string;
  readonly ogTitle: string;
  readonly ogDescription: string;
  readonly ogType: "article" | "website";
  readonly ogImageUrl: string | null;
  readonly ogImageWidth: number;
  readonly ogImageHeight: number;
  readonly twitterCard: "summary" | "summary_large_image";
  readonly twitterHandle?: string;
  readonly siteName: string;
  readonly keywords: readonly string[];
  readonly jsonLd: Record<string, unknown> | null;
}

export interface ResolveSeoOptions {
  readonly resolveMediaUrl?: (mediaId: string, variant?: string) => string;
  readonly titleField?: string;
  readonly seoField?: string;
  readonly authorName?: string;
}

function resolveAbsoluteUrl(baseUrl: string, maybeRelative: string): string {
  if (/^https?:\/\//i.test(maybeRelative)) return maybeRelative;
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanPath = maybeRelative.startsWith("/") ? maybeRelative : `/${maybeRelative}`;
  return `${cleanBase}${cleanPath}`;
}

export function resolveEntrySeo(
  entry: PublishedEntry,
  site: SiteConfig,
  options: ResolveSeoOptions = {},
): ResolvedSeo {
  const data = entry.data;
  const seoField = options.seoField ?? "seo";
  const seo = (data[seoField] as SeoMetadata | undefined) ?? {};
  const titleField = options.titleField ?? "title";

  const rawTitle =
    seo.title ?? (typeof data[titleField] === "string" ? String(data[titleField]) : entry.slug);
  const description =
    seo.description ??
    (typeof data.summary === "string"
      ? data.summary
      : typeof data.description === "string"
        ? data.description
        : (site.description ?? ""));

  const canonicalUrl = seo.canonicalUrl
    ? resolveAbsoluteUrl(site.baseUrl, seo.canonicalUrl)
    : resolveAbsoluteUrl(site.baseUrl, entry.path ?? `/${entry.collection}/${entry.slug}`);

  const ogImageId = seo.ogImageId ?? (typeof data.coverImage === "string" ? data.coverImage : null);
  const resolvedMedia =
    ogImageId && options.resolveMediaUrl
      ? resolveAbsoluteUrl(site.baseUrl, options.resolveMediaUrl(ogImageId, "og"))
      : null;
  const ogImageUrl = resolvedMedia ?? site.defaultOgImageUrl ?? null;

  const isArticle =
    seo.jsonLdType === "Article" ||
    seo.jsonLdType === "BlogPosting" ||
    (seo.jsonLdType === undefined && entry.kind === "collection");

  const jsonLd = buildJsonLd(entry, site, {
    title: rawTitle,
    description,
    canonicalUrl,
    ogImageUrl,
    jsonLdType: seo.jsonLdType ?? (isArticle ? "BlogPosting" : "WebPage"),
    authorName: options.authorName,
  });

  return {
    title: rawTitle,
    description,
    canonicalUrl,
    robots: seo.robots ?? "index, follow",
    ogTitle: seo.ogTitle ?? rawTitle,
    ogDescription: seo.ogDescription ?? description,
    ogType: isArticle ? "article" : "website",
    ogImageUrl,
    ogImageWidth: 1200,
    ogImageHeight: 630,
    twitterCard: seo.twitterCard ?? (ogImageUrl ? "summary_large_image" : "summary"),
    twitterHandle: site.twitterHandle,
    siteName: site.name,
    keywords: seo.keywords ?? [],
    jsonLd,
  };
}

function buildJsonLd(
  entry: PublishedEntry,
  site: SiteConfig,
  info: {
    readonly title: string;
    readonly description: string;
    readonly canonicalUrl: string;
    readonly ogImageUrl: string | null;
    readonly jsonLdType: NonNullable<SeoMetadata["jsonLdType"]>;
    readonly authorName?: string;
  },
): Record<string, unknown> | null {
  if (info.jsonLdType === "None") return null;

  if (info.jsonLdType === "FAQPage") {
    const blocks = Array.isArray(entry.data.blocks) ? entry.data.blocks : [];
    const mainEntity: Array<Record<string, unknown>> = [];
    for (const b of blocks) {
      const blockObj = b as Record<string, unknown>;
      if (blockObj.type === "faq" && Array.isArray(blockObj.items)) {
        for (const item of blockObj.items) {
          const it = item as Record<string, unknown>;
          if (typeof it.question === "string" && typeof it.answer === "string") {
            mainEntity.push({
              "@type": "Question",
              name: it.question,
              acceptedAnswer: { "@type": "Answer", text: it.answer },
            });
          }
        }
      }
    }
    return {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      name: info.title,
      url: info.canonicalUrl,
      mainEntity,
    };
  }

  return {
    "@context": "https://schema.org",
    "@type": info.jsonLdType,
    headline: info.title,
    name: info.title,
    description: info.description,
    url: info.canonicalUrl,
    datePublished: entry.publishedAt,
    dateModified: entry.updatedAt,
    ...(info.ogImageUrl ? { image: [info.ogImageUrl] } : {}),
    ...(info.authorName ? { author: { "@type": "Person", name: info.authorName } } : {}),
    publisher: {
      "@type": "Organization",
      name: site.name,
      url: site.baseUrl,
    },
  };
}

/**
 * Generates clean HTML `<title>`, SEO/OG/Twitter `<meta>`, canonical `<link>`, and JSON-LD `<script>` tags.
 */
export function toHtmlMetaTags(seo: ResolvedSeo): string {
  const lines: string[] = [
    `<title>${escapeHtml(seo.title)} | ${escapeHtml(seo.siteName)}</title>`,
    `<meta name="description" content="${escapeHtml(seo.description)}" />`,
    `<meta name="robots" content="${escapeHtml(seo.robots)}" />`,
    `<link rel="canonical" href="${escapeHtml(seo.canonicalUrl)}" />`,
    `<meta property="og:site_name" content="${escapeHtml(seo.siteName)}" />`,
    `<meta property="og:type" content="${escapeHtml(seo.ogType)}" />`,
    `<meta property="og:title" content="${escapeHtml(seo.ogTitle)}" />`,
    `<meta property="og:description" content="${escapeHtml(seo.ogDescription)}" />`,
    `<meta property="og:url" content="${escapeHtml(seo.canonicalUrl)}" />`,
    `<meta name="twitter:card" content="${escapeHtml(seo.twitterCard)}" />`,
    `<meta name="twitter:title" content="${escapeHtml(seo.ogTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(seo.ogDescription)}" />`,
  ];

  if (seo.keywords.length > 0) {
    lines.push(`<meta name="keywords" content="${escapeHtml(seo.keywords.join(", "))}" />`);
  }
  if (seo.twitterHandle) {
    lines.push(`<meta name="twitter:site" content="${escapeHtml(seo.twitterHandle)}" />`);
  }
  if (seo.ogImageUrl) {
    lines.push(`<meta property="og:image" content="${escapeHtml(seo.ogImageUrl)}" />`);
    lines.push(`<meta property="og:image:width" content="${seo.ogImageWidth}" />`);
    lines.push(`<meta property="og:image:height" content="${seo.ogImageHeight}" />`);
    lines.push(`<meta name="twitter:image" content="${escapeHtml(seo.ogImageUrl)}" />`);
  }
  if (seo.jsonLd) {
    // Escape </script> safely inside JSON-LD
    const safeJson = JSON.stringify(seo.jsonLd).replace(/</g, "\\u003c");
    lines.push(`<script type="application/ld+json">${safeJson}</script>`);
  }

  return lines.join("\n");
}

/**
 * Generates a Next.js App Router `Metadata`-compatible object.
 */
export function toNextMetadata(seo: ResolvedSeo): Record<string, unknown> {
  return {
    title: seo.title,
    description: seo.description,
    ...(seo.keywords.length > 0 ? { keywords: [...seo.keywords] } : {}),
    alternates: { canonical: seo.canonicalUrl },
    robots: seo.robots,
    openGraph: {
      title: seo.ogTitle,
      description: seo.ogDescription,
      url: seo.canonicalUrl,
      siteName: seo.siteName,
      type: seo.ogType,
      ...(seo.ogImageUrl
        ? {
            images: [
              {
                url: seo.ogImageUrl,
                width: seo.ogImageWidth,
                height: seo.ogImageHeight,
                alt: seo.ogTitle,
              },
            ],
          }
        : {}),
    },
    twitter: {
      card: seo.twitterCard,
      title: seo.ogTitle,
      description: seo.ogDescription,
      ...(seo.twitterHandle ? { site: seo.twitterHandle } : {}),
      ...(seo.ogImageUrl ? { images: [seo.ogImageUrl] } : {}),
    },
  };
}

/**
 * Builds zero-CLS responsive image props (`src`, `srcSet`, `width`, `height`, `placeholderDataUrl`).
 */
export function buildPictureProps(
  asset: MediaAssetRecord,
  resolveMediaUrl: (mediaId: string, variant?: string) => string,
): {
  readonly src: string;
  readonly srcSet: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly alt: string;
  readonly dominantColor: string | null;
  readonly placeholderDataUrl: string | null;
} {
  const webpVariants = asset.variants
    .filter((v) => v.format === "webp" && v.width > 0)
    .sort((a, b) => a.width - b.width);

  const srcSet = webpVariants
    .map((v) => `${resolveMediaUrl(asset.id, v.name)} ${v.width}w`)
    .join(", ");

  return {
    src: resolveMediaUrl(asset.id),
    srcSet,
    width: asset.width,
    height: asset.height,
    alt: asset.alt,
    dominantColor: asset.dominantColor,
    placeholderDataUrl: asset.thumbHash ? thumbHashToDataUrl(asset.thumbHash) : null,
  };
}

function escapeXml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderSitemapXml(entries: readonly PublishedEntry[], site: SiteConfig): string {
  const urls = entries
    .filter((e) => e.path || e.kind !== "single")
    .map((e) => {
      const loc = resolveAbsoluteUrl(site.baseUrl, e.path ?? `/${e.collection}/${e.slug}`);
      return `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${escapeXml(e.updatedAt)}</lastmod>\n  </url>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export function renderRssXml(
  entries: readonly PublishedEntry[],
  site: SiteConfig,
  options?: { readonly title?: string; readonly description?: string; readonly feedPath?: string },
): string {
  const feedUrl = resolveAbsoluteUrl(site.baseUrl, options?.feedPath ?? "/rss.xml");
  const items = entries
    .map((e) => {
      const title = typeof e.data.title === "string" ? e.data.title : e.slug;
      const summary =
        typeof e.data.summary === "string"
          ? e.data.summary
          : typeof e.data.description === "string"
            ? e.data.description
            : "";
      const link = resolveAbsoluteUrl(site.baseUrl, e.path ?? `/${e.collection}/${e.slug}`);
      const pubDate = new Date(e.publishedAt).toUTCString();
      return `    <item>\n      <title>${escapeXml(title)}</title>\n      <link>${escapeXml(link)}</link>\n      <guid isPermaLink="true">${escapeXml(link)}</guid>\n      <description>${escapeXml(summary)}</description>\n      <pubDate>${escapeXml(pubDate)}</pubDate>\n    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n    <title>${escapeXml(options?.title ?? site.name)}</title>\n    <link>${escapeXml(site.baseUrl)}</link>\n    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />\n    <description>${escapeXml(options?.description ?? site.description ?? site.name)}</description>\n    <language>${escapeXml(site.language ?? "en")}</language>\n${items}\n  </channel>\n</rss>\n`;
}

export function renderLlmsTxt(entries: readonly PublishedEntry[], site: SiteConfig): string {
  const lines: string[] = [
    `# ${site.name}`,
    "",
    site.description ? `> ${site.description}` : `> Published content index for ${site.name}`,
    "",
  ];

  const byCollection = new Map<string, PublishedEntry[]>();
  for (const e of entries) {
    const arr = byCollection.get(e.collection) ?? [];
    arr.push(e);
    byCollection.set(e.collection, arr);
  }

  for (const [col, list] of byCollection) {
    lines.push(`## ${col}`);
    for (const e of list) {
      const title = typeof e.data.title === "string" ? e.data.title : e.slug;
      const summary =
        typeof e.data.summary === "string"
          ? e.data.summary
          : typeof e.data.description === "string"
            ? e.data.description
            : "";
      const url = resolveAbsoluteUrl(site.baseUrl, e.path ?? `/${e.collection}/${e.slug}`);
      lines.push(`- [${title}](${url})${summary ? `: ${summary}` : ""}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
