import type { RgbaImage } from "./exif.js";

/**
 * Pure-TypeScript ThumbHash-compatible compact placeholder + dominant color extractor.
 * Generates a compact base64 placeholder + tiny SVG data URI for zero-CLS blur-up previews.
 */
export function extractDominantColor(img: RgbaImage): string {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  const step = Math.max(1, Math.floor((img.width * img.height) / 1024));

  for (let i = 0; i < img.data.length; i += 4 * step) {
    const a = img.data[i + 3]! / 255;
    if (a < 0.1) continue;
    rSum += img.data[i]! * a;
    gSum += img.data[i + 1]! * a;
    bSum += img.data[i + 2]! * a;
    count += a;
  }

  if (count === 0) return "#0f172a";
  const r = Math.min(255, Math.round(rSum / count));
  const g = Math.min(255, Math.round(gSum / count));
  const b = Math.min(255, Math.round(bSum / count));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

/**
 * Computes a compact 4x4 low-frequency color hash (base64, ~34 bytes) for blur placeholders.
 */
export function computeThumbHash(img: RgbaImage): string {
  const gw = 4;
  const gh = 4;
  const out = new Uint8Array(2 + gw * gh * 3);
  out[0] = Math.min(255, Math.max(1, Math.round((img.width / Math.max(1, img.height)) * 32)));
  out[1] = (gw << 4) | gh;

  let offset = 2;
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor((gy / gh) * img.height);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) / gh) * img.height));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor((gx / gw) * img.width);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) / gw) * img.width));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * img.width + x) * 4;
          r += img.data[idx]!;
          g += img.data[idx + 1]!;
          b += img.data[idx + 2]!;
          n++;
        }
      }
      out[offset++] = n > 0 ? Math.round(r / n) : 0;
      out[offset++] = n > 0 ? Math.round(g / n) : 0;
      out[offset++] = n > 0 ? Math.round(b / n) : 0;
    }
  }

  return Buffer.from(out).toString("base64");
}

/**
 * Decodes a Galley ThumbHash into an inline blurred SVG data URI for instant `<img style="background-image: ...">` placeholders.
 */
export function thumbHashToDataUrl(hash: string): string {
  const bytes = Buffer.from(hash, "base64");
  if (bytes.length < 2) return "";
  const aspect = Math.max(0.25, Math.min(4, bytes[0]! / 32));
  const gw = (bytes[1]! >> 4) & 0x0f;
  const gh = bytes[1]! & 0x0f;
  if (gw === 0 || gh === 0 || bytes.length < 2 + gw * gh * 3) return "";

  const vw = Math.round(aspect * 40);
  const vh = 40;
  const cw = vw / gw;
  const ch = vh / gh;
  const rects: string[] = [];
  let offset = 2;
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const r = bytes[offset++]!;
      const g = bytes[offset++]!;
      const b = bytes[offset++]!;
      rects.push(
        `<rect x="${(gx * cw).toFixed(1)}" y="${(gy * ch).toFixed(1)}" width="${(cw + 0.5).toFixed(1)}" height="${(ch + 0.5).toFixed(1)}" fill="rgb(${r},${g},${b})"/>`,
      );
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vw} ${vh}" preserveAspectRatio="none"><filter id="b"><feGaussianBlur stdDeviation="4"/></filter><g filter="url(#b)">${rects.join("")}</g></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
