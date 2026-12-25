import { newId, sha256Hex } from "../core/crypto.js";
import { ValidationError } from "../core/errors.js";
import type { Actor, MediaAssetRecord, MediaVariant } from "../core/types.js";
import type { StorageAdapter } from "../storage/types.js";
import {
  applyExifOrientation,
  isAnimatedWebp,
  readGifDimensions,
  readJpegExifOrientation,
  sanitizeSvg,
  sniffImageMime,
} from "./exif.js";
import { computeThumbHash, extractDominantColor } from "./thumbhash.js";
import { decodeRasterImage, encodePng, encodeWebp, resizeRgba } from "./wasm-codecs.js";

export interface ImageOptimizationOptions {
  /** Max upload size in bytes (default: 10 MiB). */
  readonly maxUploadBytes?: number;
  /** Responsive WebP widths to generate (never upscaled). Default: [480, 960, 1600]. */
  readonly widths?: readonly number[];
  /** WebP quality 1..100 (default: 82). */
  readonly webpQuality?: number;
  /** Allow sanitized SVG uploads (default: true). */
  readonly allowSvg?: boolean;
}

export interface IngestImageInput {
  readonly filename: string;
  readonly alt: string;
  readonly bytes: Uint8Array;
  readonly generateOgVariant?: boolean;
  readonly isGeneratedOg?: boolean;
  readonly metadata?: Record<string, unknown>;
}

const DEFAULT_WIDTHS = [480, 960, 1600] as const;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

function sanitizeFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "image";
}

function extForMime(mime: string): string {
  switch (mime) {
    case "image/webp":
      return "webp";
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/svg+xml":
      return "svg";
    default:
      return "bin";
  }
}

/**
 * Internal zero-external-service image optimization pipeline:
 * - Verifies format strictly from magic bytes
 * - Deduplicates by SHA-256
 * - Applies EXIF orientation and strips EXIF/GPS metadata
 * - Encodes responsive WebP variants + optional 1200x630 OG PNG/WebP variant
 * - Computes compact ThumbHash blur placeholder & dominant color
 * - Sanitizes SVGs and preserves animated GIF/WebP
 */
export async function optimizeAndStoreImage(
  storage: StorageAdapter,
  actor: Actor,
  input: IngestImageInput,
  options: ImageOptimizationOptions = {},
): Promise<MediaAssetRecord> {
  const maxBytes = options.maxUploadBytes ?? DEFAULT_MAX_BYTES;
  if (input.bytes.byteLength === 0) {
    throw new ValidationError("Image payload is empty.");
  }
  if (input.bytes.byteLength > maxBytes) {
    throw new ValidationError(
      `Image exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MiB).`,
    );
  }
  const alt = input.alt.trim();
  if (!alt) {
    throw new ValidationError("Image alt text is required for accessibility and SEO.");
  }

  const detectedMime = sniffImageMime(input.bytes);
  if (!detectedMime) {
    throw new ValidationError(
      "Unsupported or unrecognized image format. Supported formats: PNG, JPEG, WebP, GIF, SVG.",
    );
  }
  if (detectedMime === "image/svg+xml" && options.allowSvg === false) {
    throw new ValidationError("SVG uploads are disabled in this GalleyCMS instance.");
  }

  const id = newId();
  const safeFilename = sanitizeFilename(input.filename);
  const nowIso = new Date().toISOString();

  // SVG path: sanitize and store directly
  if (detectedMime === "image/svg+xml") {
    const rawSvg = new TextDecoder("utf-8").decode(input.bytes);
    const { svg, width, height } = sanitizeSvg(rawSvg);
    const cleanBytes = new TextEncoder().encode(svg);
    const hash = sha256Hex(cleanBytes);
    const storageKey = `media/${hash.slice(0, 2)}/${hash}.svg`;
    await storage.put(storageKey, cleanBytes, "image/svg+xml");

    return {
      id,
      sha256: hash,
      filename: safeFilename,
      alt,
      mimeType: "image/svg+xml",
      bytes: cleanBytes.byteLength,
      width,
      height,
      aspectRatio: width && height ? Number((width / height).toFixed(4)) : null,
      thumbHash: null,
      dominantColor: null,
      storageKey,
      variants: [
        {
          name: "original",
          format: "svg",
          storageKey,
          width: width ?? 0,
          height: height ?? 0,
          bytes: cleanBytes.byteLength,
          mimeType: "image/svg+xml",
        },
      ],
      savingsBytes: Math.max(0, input.bytes.byteLength - cleanBytes.byteLength),
      isGeneratedOg: Boolean(input.isGeneratedOg),
      metadata: input.metadata ?? {},
      createdAt: nowIso,
      createdBy: actor.id,
    };
  }

  // Animated GIF or animated WebP: preserve animation intact
  if (
    detectedMime === "image/gif" ||
    (detectedMime === "image/webp" && isAnimatedWebp(input.bytes))
  ) {
    const hash = sha256Hex(input.bytes);
    const ext = extForMime(detectedMime);
    const storageKey = `media/${hash.slice(0, 2)}/${hash}.${ext}`;
    await storage.put(storageKey, input.bytes, detectedMime);
    const dims = detectedMime === "image/gif" ? readGifDimensions(input.bytes) : null;

    return {
      id,
      sha256: hash,
      filename: safeFilename,
      alt,
      mimeType: detectedMime,
      bytes: input.bytes.byteLength,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      aspectRatio: dims ? Number((dims.width / dims.height).toFixed(4)) : null,
      thumbHash: null,
      dominantColor: null,
      storageKey,
      variants: [
        {
          name: "original",
          format: detectedMime === "image/gif" ? "gif" : "webp",
          storageKey,
          width: dims?.width ?? 0,
          height: dims?.height ?? 0,
          bytes: input.bytes.byteLength,
          mimeType: detectedMime,
        },
      ],
      savingsBytes: 0,
      isGeneratedOg: Boolean(input.isGeneratedOg),
      metadata: { ...input.metadata, animated: true },
      createdAt: nowIso,
      createdBy: actor.id,
    };
  }

  // Static raster image (PNG, JPEG, WebP): decode -> EXIF orient -> strip metadata -> optimize
  const hash = sha256Hex(input.bytes);
  let decoded = await decodeRasterImage(input.bytes, detectedMime);
  if (detectedMime === "image/jpeg") {
    const orientation = readJpegExifOrientation(input.bytes);
    decoded = applyExifOrientation(decoded, orientation);
  }

  const quality = options.webpQuality ?? 82;
  const fullWebp = await encodeWebp(decoded, quality);
  const thumbHash = computeThumbHash(decoded);
  const dominantColor = extractDominantColor(decoded);

  // Store clean primary asset: prefer WebP if smaller (or always serve WebP as primary variant)
  const primaryIsWebp = !input.isGeneratedOg && fullWebp.byteLength <= input.bytes.byteLength;
  const primaryBytes = primaryIsWebp
    ? fullWebp
    : detectedMime === "image/png"
      ? await encodePng(decoded) // re-encoded PNG strips ancillary EXIF/metadata chunks
      : fullWebp;
  const primaryMime = primaryIsWebp || detectedMime !== "image/png" ? "image/webp" : "image/png";
  const primaryFormat: MediaVariant["format"] = primaryMime === "image/png" ? "png" : "webp";
  const primaryKey = `media/${hash.slice(0, 2)}/${hash}.${primaryFormat}`;
  await storage.put(primaryKey, primaryBytes, primaryMime);

  const variants: MediaVariant[] = [
    {
      name: "full",
      format: primaryFormat,
      storageKey: primaryKey,
      width: decoded.width,
      height: decoded.height,
      bytes: primaryBytes.byteLength,
      mimeType: primaryMime,
    },
  ];

  // If primary was PNG (e.g. OG card), also store a full WebP variant for web pages
  if (primaryFormat === "png") {
    const webpKey = `media/${hash.slice(0, 2)}/${hash}-full.webp`;
    await storage.put(webpKey, fullWebp, "image/webp");
    variants.push({
      name: "full-webp",
      format: "webp",
      storageKey: webpKey,
      width: decoded.width,
      height: decoded.height,
      bytes: fullWebp.byteLength,
      mimeType: "image/webp",
    });
  }

  // Responsive WebP widths (strictly smaller than original width)
  const widths = options.widths ?? DEFAULT_WIDTHS;
  for (const w of widths) {
    if (w >= decoded.width) continue;
    const h = Math.max(1, Math.round((decoded.height * w) / decoded.width));
    const resized = resizeRgba(decoded, w, h, "contain");
    const webpBytes = await encodeWebp(resized, quality);
    const key = `media/${hash.slice(0, 2)}/${hash}-${w}w.webp`;
    await storage.put(key, webpBytes, "image/webp");
    variants.push({
      name: `${w}w`,
      format: "webp",
      storageKey: key,
      width: resized.width,
      height: resized.height,
      bytes: webpBytes.byteLength,
      mimeType: "image/webp",
    });
  }

  // Optional 1200x630 Open Graph PNG variant (social crawlers require PNG/JPEG)
  if (input.generateOgVariant) {
    const ogRgba = resizeRgba(decoded, 1200, 630, "cover");
    const ogPng = await encodePng(ogRgba);
    const ogKey = `media/${hash.slice(0, 2)}/${hash}-og.png`;
    await storage.put(ogKey, ogPng, "image/png");
    variants.push({
      name: "og",
      format: "png",
      storageKey: ogKey,
      width: 1200,
      height: 630,
      bytes: ogPng.byteLength,
      mimeType: "image/png",
    });
  }

  const savingsBytes = Math.max(0, input.bytes.byteLength - primaryBytes.byteLength);

  return {
    id,
    sha256: hash,
    filename: safeFilename,
    alt,
    mimeType: primaryMime,
    bytes: primaryBytes.byteLength,
    width: decoded.width,
    height: decoded.height,
    aspectRatio: Number((decoded.width / Math.max(1, decoded.height)).toFixed(4)),
    thumbHash,
    dominantColor,
    storageKey: primaryKey,
    variants,
    savingsBytes,
    isGeneratedOg: Boolean(input.isGeneratedOg),
    metadata: {
      ...input.metadata,
      originalBytes: input.bytes.byteLength,
      originalMimeType: detectedMime,
    },
    createdAt: nowIso,
    createdBy: actor.id,
  };
}
