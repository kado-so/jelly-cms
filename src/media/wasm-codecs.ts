import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { RgbaImage } from "./exif.js";

const require = createRequire(import.meta.url);

function readWasmBytes(specifier: string): Buffer {
  return readFileSync(require.resolve(specifier));
}

async function compileWasm(specifier: string): Promise<WebAssembly.Module> {
  return WebAssembly.compile(toArrayBuffer(readWasmBytes(specifier)));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

interface ImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

function makeImageData(img: RgbaImage): ImageData {
  // Node 22+ may not define global ImageData; plain object matches @jsquash's ImageData interface.
  if (typeof globalThis.ImageData === "function") {
    return new globalThis.ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  }
  return {
    width: img.width,
    height: img.height,
    data: img.data,
    colorSpace: "srgb",
  } as ImageData;
}

let pngReady: Promise<{
  decode: (buf: ArrayBuffer) => Promise<ImageDataLike>;
  encode: (img: ImageData) => Promise<ArrayBuffer>;
}> | null = null;

let jpegReady: Promise<{
  decode: (buf: ArrayBuffer) => Promise<ImageDataLike>;
  encode: (img: ImageData, opts?: { quality?: number }) => Promise<ArrayBuffer>;
}> | null = null;

let webpReady: Promise<{
  decode: (buf: ArrayBuffer) => Promise<ImageDataLike>;
  encode: (img: ImageData, opts?: { quality?: number }) => Promise<ArrayBuffer>;
}> | null = null;

let resvgReady: Promise<{
  Resvg: typeof import("@resvg/resvg-wasm").Resvg;
}> | null = null;

async function getPngCodec() {
  if (!pngReady) {
    pngReady = (async () => {
      const mod = await compileWasm("@jsquash/png/codec/pkg/squoosh_png_bg.wasm");
      const dec = await import("@jsquash/png/decode.js");
      const enc = await import("@jsquash/png/encode.js");
      await dec.init(mod);
      await enc.init(mod);
      return { decode: dec.default, encode: enc.default };
    })();
  }
  return pngReady;
}

async function getJpegCodec() {
  if (!jpegReady) {
    jpegReady = (async () => {
      const decMod = await compileWasm("@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm");
      const encMod = await compileWasm("@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm");
      const dec = await import("@jsquash/jpeg/decode.js");
      const enc = await import("@jsquash/jpeg/encode.js");
      await dec.init(decMod);
      await enc.init(encMod);
      return { decode: dec.default, encode: enc.default };
    })();
  }
  return jpegReady;
}

async function getWebpCodec() {
  if (!webpReady) {
    webpReady = (async () => {
      const decMod = await compileWasm("@jsquash/webp/codec/dec/webp_dec.wasm");
      const encMod = await compileWasm("@jsquash/webp/codec/enc/webp_enc_simd.wasm");
      const dec = await import("@jsquash/webp/decode.js");
      const enc = await import("@jsquash/webp/encode.js");
      await dec.init(decMod);
      await enc.init(encMod);
      return { decode: dec.default, encode: enc.default };
    })();
  }
  return webpReady;
}

export async function getResvg() {
  if (!resvgReady) {
    resvgReady = (async () => {
      const mod = await import("@resvg/resvg-wasm");
      await mod.initWasm(readWasmBytes("@resvg/resvg-wasm/index_bg.wasm"));
      return { Resvg: mod.Resvg };
    })();
  }
  return resvgReady;
}

export async function decodeRasterImage(
  bytes: Uint8Array,
  mimeType: "image/png" | "image/jpeg" | "image/webp",
): Promise<RgbaImage> {
  const buf = toArrayBuffer(bytes);
  let decoded: ImageDataLike;
  if (mimeType === "image/png") {
    decoded = await (await getPngCodec()).decode(buf);
  } else if (mimeType === "image/jpeg") {
    decoded = await (await getJpegCodec()).decode(buf);
  } else {
    decoded = await (await getWebpCodec()).decode(buf);
  }
  return {
    width: decoded.width,
    height: decoded.height,
    data: new Uint8ClampedArray(decoded.data),
  };
}

export async function encodeWebp(img: RgbaImage, quality = 82): Promise<Uint8Array> {
  const { encode } = await getWebpCodec();
  const ab = await encode(makeImageData(img), { quality });
  return new Uint8Array(ab);
}

export async function encodePng(img: RgbaImage): Promise<Uint8Array> {
  const { encode } = await getPngCodec();
  const ab = await encode(makeImageData(img));
  return new Uint8Array(ab);
}

export async function encodeJpeg(img: RgbaImage, quality = 84): Promise<Uint8Array> {
  const { encode } = await getJpegCodec();
  const ab = await encode(makeImageData(img), { quality });
  return new Uint8Array(ab);
}

/**
 * Pure-TS high-quality box/bilinear RGBA resizer (zero native deps, deterministic across runtimes).
 * Supports both proportional resize and center-crop cover resize (e.g. for 1200x630 OG variants).
 */
export function resizeRgba(
  src: RgbaImage,
  targetWidth: number,
  targetHeight: number,
  fit: "contain" | "cover" = "contain",
): RgbaImage {
  const dstW = Math.max(1, Math.round(targetWidth));
  const dstH = Math.max(1, Math.round(targetHeight));

  let cropX = 0;
  let cropY = 0;
  let cropW = src.width;
  let cropH = src.height;

  if (fit === "cover") {
    const srcAspect = src.width / src.height;
    const dstAspect = dstW / dstH;
    if (srcAspect > dstAspect) {
      cropW = src.height * dstAspect;
      cropX = (src.width - cropW) / 2;
    } else {
      cropH = src.width / dstAspect;
      cropY = (src.height - cropH) / 2;
    }
  }

  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = cropW / dstW;
  const scaleY = cropH / dstH;
  const useBoxFilter = scaleX > 1.5 || scaleY > 1.5;

  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const dIdx = (y * dstW + x) * 4;
      if (useBoxFilter) {
        const sx0 = Math.max(0, Math.floor(cropX + x * scaleX));
        const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.ceil(cropX + (x + 1) * scaleX)));
        const sy0 = Math.max(0, Math.floor(cropY + y * scaleY));
        const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.ceil(cropY + (y + 1) * scaleY)));
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let count = 0;
        for (let sy = sy0; sy < sy1; sy++) {
          for (let sx = sx0; sx < sx1; sx++) {
            const sIdx = (sy * src.width + sx) * 4;
            r += src.data[sIdx]!;
            g += src.data[sIdx + 1]!;
            b += src.data[sIdx + 2]!;
            a += src.data[sIdx + 3]!;
            count++;
          }
        }
        out[dIdx] = Math.round(r / count);
        out[dIdx + 1] = Math.round(g / count);
        out[dIdx + 2] = Math.round(b / count);
        out[dIdx + 3] = Math.round(a / count);
      } else {
        const gx = cropX + (x + 0.5) * scaleX - 0.5;
        const gy = cropY + (y + 0.5) * scaleY - 0.5;
        const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(gx)));
        const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(gy)));
        const x1 = Math.min(src.width - 1, x0 + 1);
        const y1 = Math.min(src.height - 1, y0 + 1);
        const fx = Math.max(0, Math.min(1, gx - x0));
        const fy = Math.max(0, Math.min(1, gy - y0));

        const i00 = (y0 * src.width + x0) * 4;
        const i10 = (y0 * src.width + x1) * 4;
        const i01 = (y1 * src.width + x0) * 4;
        const i11 = (y1 * src.width + x1) * 4;

        for (let c = 0; c < 4; c++) {
          const top = src.data[i00 + c]! * (1 - fx) + src.data[i10 + c]! * fx;
          const bot = src.data[i01 + c]! * (1 - fx) + src.data[i11 + c]! * fx;
          out[dIdx + c] = Math.round(top * (1 - fy) + bot * fy);
        }
      }
    }
  }

  return { width: dstW, height: dstH, data: out };
}
