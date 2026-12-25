import { existsSync } from "node:fs";
import { escapeHtml } from "../core/markdown.js";
import { getResvg } from "./wasm-codecs.js";

export interface OgCardRenderInput {
  readonly title: string;
  readonly subtitle?: string;
  readonly eyebrow?: string;
  readonly siteName: string;
  readonly author?: string;
  readonly date?: string;
  readonly accentColor?: string;
  readonly template?: "editorial" | "dark" | "minimal" | string;
}

export interface OgCardTemplateFn {
  (input: OgCardRenderInput): string;
}

export interface OgCardRenderOptions {
  /** Optional custom TTF/OTF font buffers for crisp brand typography. */
  readonly fontBuffers?: readonly Uint8Array[];
  /** Optional custom SVG templates keyed by name. */
  readonly templates?: Readonly<Record<string, OgCardTemplateFn>>;
}

// Lightweight built-in 5x7 geometric stroke glyph table (fallback when no system or custom TTF is loaded).
const STROKE_FONT: Record<string, readonly string[]> = {
  A: ["M0 7 L2.5 0 L5 7", "M1 4.5 L4 4.5"],
  B: ["M0 0 L0 7 L3.5 7 C5 7 5 3.6 3.5 3.5 L0 3.5", "M0 0 L3 0 C4.5 0 4.5 3.5 3 3.5"],
  C: ["M5 1.2 C4.2 0 1 0 0.2 1.8 L0.2 5.2 C1 7 4.2 7 5 5.8"],
  D: ["M0 0 L0 7 L2.8 7 C5 7 5 0 2.8 0 Z"],
  E: ["M5 0 L0 0 L0 7 L5 7", "M0 3.5 L4 3.5"],
  F: ["M5 0 L0 0 L0 7", "M0 3.5 L4 3.5"],
  G: ["M5 1.2 C4.2 0 1 0 0.2 1.8 L0.2 5.2 C1 7 4.2 7 5 5.6 L5 3.8 L2.8 3.8"],
  H: ["M0 0 L0 7", "M5 0 L5 7", "M0 3.5 L5 3.5"],
  I: ["M1 0 L4 0", "M2.5 0 L2.5 7", "M1 7 L4 7"],
  J: ["M4.5 0 L4.5 5.2 C4.5 7 0.5 7 0.5 5"],
  K: ["M0 0 L0 7", "M5 0 L0.5 3.8 L5 7"],
  L: ["M0 0 L0 7 L5 7"],
  M: ["M0 7 L0 0 L2.5 4 L5 0 L5 7"],
  N: ["M0 7 L0 0 L5 7 L5 0"],
  O: ["M2.5 0 C5.2 0 5.2 7 2.5 7 C-0.2 7 -0.2 0 2.5 0"],
  P: ["M0 7 L0 0 L3.2 0 C5.2 0 5.2 3.8 3.2 3.8 L0 3.8"],
  Q: ["M2.5 0 C5.2 0 5.2 7 2.5 7 C-0.2 7 -0.2 0 2.5 0", "M3.2 5.2 L5.2 7.2"],
  R: ["M0 7 L0 0 L3.2 0 C5.2 0 5.2 3.6 3.2 3.6 L0 3.6", "M2.8 3.6 L5 7"],
  S: ["M4.8 1.2 C4 0 0.5 0 0.5 1.8 C0.5 3.5 4.8 3.2 4.8 5.2 C4.8 7 1 7 0.2 5.8"],
  T: ["M0 0 L5 0", "M2.5 0 L2.5 7"],
  U: ["M0.2 0 L0.2 5 C0.2 7 4.8 7 4.8 5 L4.8 0"],
  V: ["M0 0 L2.5 7 L5 0"],
  W: ["M0 0 L1.2 7 L2.5 3 L3.8 7 L5 0"],
  X: ["M0 0 L5 7", "M5 0 L0 7"],
  Y: ["M0 0 L2.5 3.5 L5 0", "M2.5 3.5 L2.5 7"],
  Z: ["M0 0 L5 0 L0 7 L5 7"],
  "0": ["M2.5 0 C5 0 5 7 2.5 7 C0 7 0 0 2.5 0", "M1 5.5 L4 1.5"],
  "1": ["M1 1.5 L2.5 0 L2.5 7", "M1 7 L4 7"],
  "2": ["M0.4 1.5 C1 0 4.6 0 4.6 1.8 C4.6 3.5 0.2 5.2 0.2 7 L5 7"],
  "3": [
    "M0.4 1.2 C1.4 0 4.6 0 4.6 1.8 C4.6 3.2 2.8 3.5 2 3.5 C3.4 3.5 4.8 4 4.8 5.4 C4.8 7 1.2 7 0.4 5.8",
  ],
  "4": ["M3.8 7 L3.8 0 L0.2 4.8 L5 4.8"],
  "5": ["M4.8 0 L0.4 0 L0.4 3.2 C1.8 2.4 4.8 3 4.8 5 C4.8 7 1.4 7 0.2 5.8"],
  "6": ["M4.5 1 C3.5 0 0.4 0.5 0.4 3.8 C0.4 7 4.8 7 4.8 4.8 C4.8 3 1.4 3 0.4 4.2"],
  "7": ["M0.2 0 L5 0 L1.8 7"],
  "8": [
    "M2.5 3.4 C0.4 3.4 0.4 0 2.5 0 C4.6 0 4.6 3.4 2.5 3.4 C0.2 3.4 0.2 7 2.5 7 C4.8 7 4.8 3.4 2.5 3.4",
  ],
  "9": ["M0.5 6 C1.5 7 4.6 6.5 4.6 3.2 C4.6 0 0.2 0 0.2 2.2 C0.2 4 3.6 4 4.6 2.8"],
  "-": ["M0.8 3.5 L4.2 3.5"],
  ".": ["M2.2 6.4 L2.8 6.4"],
  ",": ["M2.5 6 L1.8 7.5"],
  ":": ["M2.2 2 L2.8 2", "M2.2 5.6 L2.8 5.6"],
  "/": ["M0.5 7 L4.5 0"],
  "!": ["M2.5 0 L2.5 4.8", "M2.5 6.4 L2.5 7"],
  "?": ["M0.5 1.4 C1 0 4.6 0 4.6 1.8 C4.6 3.2 2.5 3.4 2.5 4.8", "M2.5 6.4 L2.5 7"],
  "+": ["M2.5 1.5 L2.5 5.5", "M0.5 3.5 L4.5 3.5"],
  "&": [
    "M4.8 7 L1 2.4 C0.4 1.5 1 0 2.4 0 C3.6 0 4 1.4 3 2.4 L0.8 4.6 C0 5.5 0.8 7 2.4 7 C3.6 7 4.5 6 5 4.8",
  ],
  "(": ["M3.5 0 C1.5 1.5 1.5 5.5 3.5 7"],
  ")": ["M1.5 0 C3.5 1.5 3.5 5.5 1.5 7"],
  "'": ["M2.5 0 L2.5 2"],
  '"': ["M1.5 0 L1.5 2", "M3.5 0 L3.5 2"],
  "|": ["M2.5 0 L2.5 7"],
  _: ["M0 7 L5 7"],
};

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word.slice(0, maxCharsPerLine);
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);

  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    const last = lines[maxLines - 1]!;
    lines[maxLines - 1] = last.length > 3 ? `${last.slice(0, last.length - 3)}...` : last;
  }
  return lines;
}

function renderVectorText(
  text: string,
  x: number,
  y: number,
  fontSize: number,
  color: string,
  strokeWidth = 1.6,
): string {
  const scale = fontSize / 7;
  const advance = 6.6 * scale;
  const upper = text.toUpperCase();
  const paths: string[] = [];
  let cx = x;

  for (const ch of upper) {
    const strokes = STROKE_FONT[ch];
    if (strokes) {
      for (const d of strokes) {
        paths.push(
          `<path d="${d}" transform="translate(${cx.toFixed(1)},${y.toFixed(1)}) scale(${scale.toFixed(3)})"/>`,
        );
      }
    }
    cx += ch === " " ? advance * 0.65 : advance;
  }

  return `<g fill="none" stroke="${escapeHtml(color)}" stroke-width="${(strokeWidth / Math.max(1, scale * 0.45)).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round">${paths.join("")}</g>`;
}

const COMMON_SYSTEM_FONTS = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
];

function detectSystemFonts(): string[] {
  return COMMON_SYSTEM_FONTS.filter((p) => existsSync(p));
}

function buildTextSvg(
  lines: readonly string[],
  x: number,
  y: number,
  fontSize: number,
  lineHeight: number,
  color: string,
  weight: "700" | "500" | "400",
  hasRealFont: boolean,
): string {
  if (!hasRealFont) {
    return lines
      .map((line, i) =>
        renderVectorText(
          line,
          x,
          y + i * lineHeight - fontSize * 0.75,
          fontSize * 0.72,
          color,
          weight === "700" ? 2.6 : 1.7,
        ),
      )
      .join("\n");
  }
  return lines
    .map(
      (line, i) =>
        `<text x="${x}" y="${y + i * lineHeight}" font-family="DejaVu Sans, Liberation Sans, Helvetica, sans-serif" font-size="${fontSize}" font-weight="${weight}" fill="${escapeHtml(color)}">${escapeHtml(line)}</text>`,
    )
    .join("\n");
}

export function buildOgCardSvg(
  input: OgCardRenderInput,
  options?: {
    readonly hasRealFont?: boolean;
    readonly templates?: Readonly<Record<string, OgCardTemplateFn>>;
  },
): string {
  const custom = input.template ? options?.templates?.[input.template] : undefined;
  if (custom) return custom(input);

  const hasFont = options?.hasRealFont ?? true;
  const accent = input.accentColor ?? "#0f766e";
  const template = input.template ?? "editorial";
  const isDark = template === "dark";
  const bg = isDark ? "#0b1120" : template === "minimal" ? "#ffffff" : "#fbfaf7";
  const fg = isDark ? "#f8fafc" : "#0f172a";
  const muted = isDark ? "#94a3b8" : "#475569";
  const border = isDark ? "#1e293b" : "#e2e8f0";

  const titleLines = wrapLines(input.title, 28, 3);
  const subtitleLines = input.subtitle ? wrapLines(input.subtitle, 58, 2) : [];
  const eyebrow = (input.eyebrow ?? input.siteName).slice(0, 40);
  const footerParts = [input.siteName, input.author, input.date].filter(Boolean).join("  ·  ");

  const titleY = 230;
  const subtitleY = titleY + titleLines.length * 72 + 24;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${bg}"/>
  <rect x="0" y="0" width="1200" height="10" fill="${escapeHtml(accent)}"/>
  <rect x="44" y="44" width="1112" height="542" rx="20" fill="none" stroke="${border}" stroke-width="2"/>
  <circle cx="1080" cy="128" r="36" fill="${escapeHtml(accent)}" opacity="0.16"/>
  <circle cx="1080" cy="128" r="14" fill="${escapeHtml(accent)}"/>
  <rect x="88" y="96" width="${Math.min(460, Math.max(140, eyebrow.length * 14 + 40))}" height="40" rx="20" fill="${escapeHtml(accent)}" opacity="0.14"/>
  ${buildTextSvg([eyebrow], 108, 123, 22, 28, accent, "700", hasFont)}
  ${buildTextSvg(titleLines, 88, titleY, 58, 72, fg, "700", hasFont)}
  ${subtitleLines.length > 0 ? buildTextSvg(subtitleLines, 88, subtitleY, 28, 38, muted, "400", hasFont) : ""}
  <line x1="88" y1="510" x2="1112" y2="510" stroke="${border}" stroke-width="2"/>
  ${buildTextSvg([footerParts.slice(0, 72)], 88, 552, 22, 28, muted, "500", hasFont)}
</svg>`;
}

/**
 * Renders a crisp 1200x630 Open Graph PNG card completely internally via @resvg/resvg-wasm.
 * Zero headless browser, zero external APIs.
 */
export async function renderOgCardPng(
  input: OgCardRenderInput,
  options?: OgCardRenderOptions,
): Promise<Uint8Array> {
  const { Resvg } = await getResvg();
  const fontFiles = detectSystemFonts();
  const hasRealFont =
    (options?.fontBuffers && options.fontBuffers.length > 0) || fontFiles.length > 0;

  const svg = buildOgCardSvg(input, {
    hasRealFont,
    templates: options?.templates,
  });

  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: 1200 },
    font: {
      fontBuffers: options?.fontBuffers ? [...options.fontBuffers] : undefined,
      fontFiles: options?.fontBuffers?.length ? undefined : fontFiles,
      loadSystemFonts: false,
      defaultFontFamily: "DejaVu Sans",
    },
  });

  return new Uint8Array(resvg.render().asPng());
}
