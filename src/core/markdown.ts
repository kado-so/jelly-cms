export interface MarkdownHeading {
  readonly level: number;
  readonly text: string;
  readonly id: string;
  readonly line: number;
}

export interface MarkdownImageRef {
  readonly alt: string;
  readonly src: string;
  readonly mediaId: string | null;
  readonly line: number;
}

export interface MarkdownLinkRef {
  readonly text: string;
  readonly href: string;
  readonly isInternal: boolean;
  readonly line: number;
}

export interface MarkdownAnalysis {
  readonly headings: readonly MarkdownHeading[];
  readonly images: readonly MarkdownImageRef[];
  readonly links: readonly MarkdownLinkRef[];
  readonly mediaIds: readonly string[];
  readonly wordCount: number;
  readonly readingTimeMinutes: number;
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function isSafeHref(href: string | null | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

export function extractMediaIdFromSrc(src: string): string | null {
  const trimmed = src.trim();
  if (trimmed.startsWith("media://")) {
    const rest = trimmed.slice("media://".length).split(/[/?#]/)[0]?.trim();
    return rest || null;
  }
  const match = /^\/(?:api\/)?(?:galley\/)?media\/([a-zA-Z0-9_-]+)/.exec(trimmed);
  return match?.[1] ?? null;
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80);
}

export function analyzeMarkdown(markdown: string): MarkdownAnalysis {
  const lines = markdown.split(/\r?\n/);
  const headings: MarkdownHeading[] = [];
  const images: MarkdownImageRef[] = [];
  const links: MarkdownLinkRef[] = [];
  const mediaIdSet = new Set<string>();
  let inFence = false;
  let plainWords = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const lineNum = i + 1;

    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!.trim();
      headings.push({ level, text, id: slugifyHeading(text), line: lineNum });
    }

    // Images: ![alt](src)
    const imgRe = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let imgMatch: RegExpExecArray | null;
    while ((imgMatch = imgRe.exec(line)) !== null) {
      const alt = imgMatch[1] ?? "";
      const src = imgMatch[2] ?? "";
      const mediaId = extractMediaIdFromSrc(src);
      if (mediaId) mediaIdSet.add(mediaId);
      images.push({ alt, src, mediaId, line: lineNum });
    }

    // Links (non-image): [text](href)
    const linkRe = /(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = linkRe.exec(line)) !== null) {
      const text = linkMatch[1] ?? "";
      const href = linkMatch[2] ?? "";
      links.push({
        text,
        href,
        isInternal: href.startsWith("/") && !href.startsWith("//"),
        line: lineNum,
      });
    }

    const stripped = line
      .replace(/`[^`]+`/g, " word ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[#>*_~|]/g, " ")
      .trim();
    if (stripped) {
      plainWords += stripped.split(/\s+/).filter(Boolean).length;
    }
  }

  return {
    headings,
    images,
    links,
    mediaIds: [...mediaIdSet],
    wordCount: plainWords,
    readingTimeMinutes: Math.max(1, Math.ceil(plainWords / 220)),
  };
}

export interface RenderMarkdownOptions {
  readonly resolveMediaUrl?: (mediaId: string) => string;
}

function renderInline(text: string, options?: RenderMarkdownOptions): string {
  // Tokenize inline code first so formatting inside code spans is preserved verbatim.
  const codeSpans: string[] = [];
  let working = text.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codeSpans.push(`<code>${escapeHtml(code)}</code>`) - 1;
    return `@@GALLEYCODE${idx}@@`;
  });

  working = escapeHtml(working);

  // Images
  working = working.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g,
    (_m, alt: string, rawSrc: string, title?: string) => {
      const mediaId = extractMediaIdFromSrc(rawSrc);
      const resolved =
        mediaId && options?.resolveMediaUrl ? options.resolveMediaUrl(mediaId) : rawSrc;
      const safeSrc = isSafeHref(resolved) || resolved.startsWith("data:image/") ? resolved : "";
      if (!safeSrc) return "";
      const titleAttr = title ? ` title="${title}"` : "";
      return `<img src="${escapeHtml(safeSrc)}" alt="${alt}"${titleAttr} loading="lazy" />`;
    },
  );

  // Links
  working = working.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g,
    (_m, label: string, rawHref: string, title?: string) => {
      if (!isSafeHref(rawHref)) return label;
      const external = rawHref.startsWith("http://") || rawHref.startsWith("https://");
      const rel = external ? ' target="_blank" rel="noopener noreferrer"' : "";
      const titleAttr = title ? ` title="${title}"` : "";
      return `<a href="${escapeHtml(rawHref)}"${titleAttr}${rel}>${label}</a>`;
    },
  );

  // Bold, italic, strikethrough
  working = working.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  working = working.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
  working = working.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  return working.replace(/@@GALLEYCODE(\d+)@@/g, (_m, idx: string) => codeSpans[Number(idx)] ?? "");
}

/**
 * Clean, XSS-safe Markdown to HTML renderer with zero external dependencies.
 */
export function renderMarkdownToHtml(markdown: string, options?: RenderMarkdownOptions): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^```([a-zA-Z0-9_-]*)\s*$/.exec(line.trim());
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      i++; // consume closing fence
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      out.push(`<pre><code${cls}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const content = headingMatch[2]!.trim();
      const id = slugifyHeading(content);
      out.push(`<h${level} id="${escapeHtml(id)}">${renderInline(content, options)}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      out.push("<hr />");
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? "")) {
        quoteLines.push((lines[i] ?? "").replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${renderMarkdownToHtml(quoteLines.join("\n"), options)}</blockquote>`);
      continue;
    }

    // Table (GFM pipe table)
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? "")
    ) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => cell.trim());
      const headers = parseRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim()) {
        rows.push(parseRow(lines[i] ?? ""));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h, options)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c, options)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      out.push(
        `<ul>${items.map((item) => `<li>${renderInline(item, options)}</li>`).join("")}</ul>`,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      out.push(
        `<ol>${items.map((item) => `<li>${renderInline(item, options)}</li>`).join("")}</ol>`,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() &&
      !/^(#{1,6}\s|```|\s*>\s?|\s*[-*+]\s+|\s*\d+\.\s+|\s*(?:---|\*\*\*|___)\s*$)/.test(
        lines[i] ?? "",
      )
    ) {
      paraLines.push((lines[i] ?? "").trim());
      i++;
    }
    out.push(`<p>${renderInline(paraLines.join(" "), options)}</p>`);
  }

  return out.join("\n");
}
