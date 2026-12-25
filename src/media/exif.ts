export type DetectedImageMime =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif"
  | "image/svg+xml";

/**
 * Verifies image format strictly from magic bytes (never trusts client-declared MIME).
 */
export function sniffImageMime(bytes: Uint8Array): DetectedImageMime | null {
  if (bytes.byteLength < 8) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  // GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }

  // SVG (UTF-8 XML/svg preamble)
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.byteLength, 512)))
    .trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
    return "image/svg+xml";
  }

  return null;
}

/**
 * Checks whether a WebP buffer contains an ANIM chunk (animated WebP).
 */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 20) return false;
  for (let i = 12; i < Math.min(bytes.byteLength - 4, 256); i++) {
    if (
      bytes[i] === 0x41 && // A
      bytes[i + 1] === 0x4e && // N
      bytes[i + 2] === 0x49 && // I
      bytes[i + 3] === 0x4d // M
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Reads GIF logical screen dimensions from header bytes 6..9 (little-endian).
 */
export function readGifDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 10) return null;
  const width = bytes[6]! | (bytes[7]! << 8);
  const height = bytes[8]! | (bytes[9]! << 8);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * Reads EXIF Orientation tag (0x0112) from a JPEG buffer. Returns 1..8 (default 1).
 */
export function readJpegExifOrientation(bytes: Uint8Array): number {
  if (bytes.byteLength < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;

  while (offset + 4 < bytes.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (offset + 2 > bytes.byteLength) break;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2 || offset + segLen > bytes.byteLength) break;

    if (marker === 0xe1 && segLen >= 16) {
      // Check "Exif\0\0"
      if (
        view.getUint8(offset + 2) === 0x45 &&
        view.getUint8(offset + 3) === 0x78 &&
        view.getUint8(offset + 4) === 0x69 &&
        view.getUint8(offset + 5) === 0x66 &&
        view.getUint8(offset + 6) === 0x00 &&
        view.getUint8(offset + 7) === 0x00
      ) {
        const tiffStart = offset + 8;
        const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
        const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
        const ifdPos = tiffStart + firstIfdOffset;
        if (ifdPos + 2 <= bytes.byteLength) {
          const entries = view.getUint16(ifdPos, littleEndian);
          for (let i = 0; i < entries; i++) {
            const entryPos = ifdPos + 2 + i * 12;
            if (entryPos + 12 > bytes.byteLength) break;
            const tag = view.getUint16(entryPos, littleEndian);
            if (tag === 0x0112) {
              const orientation = view.getUint16(entryPos + 8, littleEndian);
              return orientation >= 1 && orientation <= 8 ? orientation : 1;
            }
          }
        }
      }
    }
    offset += segLen;
  }
  return 1;
}

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/**
 * Applies EXIF orientation 2..8 directly to decoded RGBA pixel data.
 */
export function applyExifOrientation(img: RgbaImage, orientation: number): RgbaImage {
  if (orientation <= 1 || orientation > 8) return img;
  const { width: w, height: h, data: src } = img;
  const swapDims = orientation >= 5;
  const outW = swapDims ? h : w;
  const outH = swapDims ? w : h;
  const dst = new Uint8ClampedArray(outW * outH * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx = x;
      let ny = y;
      switch (orientation) {
        case 2:
          nx = w - 1 - x;
          break;
        case 3:
          nx = w - 1 - x;
          ny = h - 1 - y;
          break;
        case 4:
          ny = h - 1 - y;
          break;
        case 5:
          nx = y;
          ny = x;
          break;
        case 6:
          nx = h - 1 - y;
          ny = x;
          break;
        case 7:
          nx = h - 1 - y;
          ny = w - 1 - x;
          break;
        case 8:
          nx = y;
          ny = w - 1 - x;
          break;
      }
      const sIdx = (y * w + x) * 4;
      const dIdx = (ny * outW + nx) * 4;
      dst[dIdx] = src[sIdx]!;
      dst[dIdx + 1] = src[sIdx + 1]!;
      dst[dIdx + 2] = src[sIdx + 2]!;
      dst[dIdx + 3] = src[sIdx + 3]!;
    }
  }

  return { width: outW, height: outH, data: dst };
}

/**
 * Sanitizes SVG markup by stripping scripts, foreignObject, event handlers, and javascript: URIs.
 */
export function sanitizeSvg(raw: string): {
  readonly svg: string;
  readonly width: number | null;
  readonly height: number | null;
} {
  let clean = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|xlink:href)\s*=\s*["']\s*(?:javascript|data:text\/html)[^"']*["']/gi, "");

  clean = clean.trim();

  let width: number | null = null;
  let height: number | null = null;
  const vbMatch = /viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(
    clean,
  );
  if (vbMatch) {
    width = Math.round(Number(vbMatch[1]));
    height = Math.round(Number(vbMatch[2]));
  } else {
    const wMatch = /\bwidth\s*=\s*["']\s*([\d.]+)/i.exec(clean);
    const hMatch = /\bheight\s*=\s*["']\s*([\d.]+)/i.exec(clean);
    if (wMatch) width = Math.round(Number(wMatch[1]));
    if (hMatch) height = Math.round(Number(hMatch[1]));
  }

  return {
    svg: clean,
    width: width && Number.isFinite(width) && width > 0 ? width : null,
    height: height && Number.isFinite(height) && height > 0 ? height : null,
  };
}
