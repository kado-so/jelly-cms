import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Actor } from "../src/index.js";
import {
  optimizeAndStoreImage,
  renderOgCardPng,
  sanitizeSvg,
  sniffImageMime,
  thumbHashToDataUrl,
} from "../src/authoring.js";
import {
  createAzureBlobStorageAdapter,
  createLocalStorageAdapter,
  createMemoryStorageAdapter,
  createS3StorageAdapter,
} from "../src/storage.js";

const actor: Actor = {
  id: "agent-media",
  name: "Media Agent",
  kind: "agent",
  scopes: ["admin"],
};

describe("Internal WASM Image Optimization, OG Card Generator & Storage Adapters", () => {
  it("renders a real 1200x630 Open Graph PNG internally via resvg-wasm", async () => {
    const png = await renderOgCardPng({
      title: "Separating Authoring from Delivery in Modern Headless CMSs",
      subtitle: "Zero WYSIWYG, CI content checks, and sub-millisecond cached reads.",
      eyebrow: "Engineering",
      siteName: "JellyCMS",
      author: "Vaishnav",
      date: "2026-12-25",
      template: "editorial",
      accentColor: "#0f766e",
    });

    expect(sniffImageMime(png)).toBe("image/png");
    expect(png.byteLength).toBeGreaterThan(2_000);
    // PNG IHDR width (bytes 16..19) = 1200, height (bytes 20..23) = 630
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect(view.getUint32(16, false)).toBe(1200);
    expect(view.getUint32(20, false)).toBe(630);
  });

  it("optimizes raster images to WebP responsive widths + 1200x630 OG variant + ThumbHash", async () => {
    const storage = createMemoryStorageAdapter();
    // Use a real 1200x630 PNG from our OG renderer as input photo
    const sourcePng = await renderOgCardPng({
      title: "Sample Cover Photo",
      siteName: "JellyCMS",
      template: "dark",
    });

    const asset = await optimizeAndStoreImage(storage, actor, {
      filename: "cover-photo.png",
      alt: "Cover diagram showing JellyCMS architecture",
      bytes: sourcePng,
      generateOgVariant: true,
    });

    expect(asset.width).toBe(1200);
    expect(asset.height).toBe(630);
    expect(asset.mimeType).toBe("image/webp");
    expect(asset.thumbHash).toBeTruthy();
    expect(thumbHashToDataUrl(asset.thumbHash!)).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(asset.dominantColor).toMatch(/^#[0-9a-f]{6}$/);

    const variantNames = asset.variants.map((v) => v.name);
    expect(variantNames).toContain("full");
    expect(variantNames).toContain("480w");
    expect(variantNames).toContain("960w");
    expect(variantNames).toContain("og");
    // Must not upscale 1200w image to 1600w
    expect(variantNames).not.toContain("1600w");

    // Verify stored WebP bytes are valid WebP
    const stored480 = await storage.get(asset.variants.find((v) => v.name === "480w")!.storageKey);
    expect(stored480).not.toBeNull();
    expect(sniffImageMime(stored480!.data)).toBe("image/webp");
  });

  it("sanitizes malicious SVG uploads by stripping scripts and event handlers", async () => {
    const dirty = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)"><script>evil()</script><a href="javascript:alert(2)"><rect width="100" height="100" onclick="steal()"/></a></svg>`;
    const { svg, width, height } = sanitizeSvg(dirty);
    expect(width).toBe(100);
    expect(height).toBe(100);
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("onload");
    expect(svg).not.toContain("onclick");
    expect(svg).not.toContain("javascript:");
  });

  it("reads/writes safely with localStorageAdapter and blocks path traversal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jelly-storage-"));
    try {
      const local = createLocalStorageAdapter({ dir });
      const payload = new Uint8Array([1, 2, 3, 4]);
      await local.put("media/ab/test.bin", payload, "application/octet-stream");
      const got = await local.get("media/ab/test.bin");
      expect(got?.data).toEqual(payload);
      expect((await local.head("media/ab/test.bin"))?.bytes).toBe(4);
      await local.delete("media/ab/test.bin");
      expect(await local.get("media/ab/test.bin")).toBeNull();

      await expect(local.put("../../escape.txt", payload, "text/plain")).rejects.toThrow(
        /path traversal/i,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("signs S3 (AWS SigV4) and Azure Blob (SharedKey) requests cleanly without external SDKs", async () => {
    const capturedS3: Array<{ url: string; auth: string | null; method: string }> = [];
    const s3 = createS3StorageAdapter({
      endpoint: "https://r2.example.com",
      bucket: "cms-media",
      region: "auto",
      accessKeyId: "AKIA_TEST",
      secretAccessKey: "SECRET_TEST",
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        capturedS3.push({
          url: String(input),
          auth: headers.get("authorization"),
          method: init?.method ?? "GET",
        });
        return new Response(new Uint8Array([9, 8, 7]), {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      },
    });
    await s3.put("media/aa/pic.webp", new Uint8Array([9, 8, 7]), "image/webp");
    expect(capturedS3[0]?.auth).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIA_TEST\/.*\/auto\/s3\/aws4_request/,
    );

    const capturedAz: Array<{ url: string; auth: string | null; blobType: string | null }> = [];
    const azure = createAzureBlobStorageAdapter({
      connectionString: "UseDevelopmentStorage=true",
      containerName: "blog-media",
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        capturedAz.push({
          url: String(input),
          auth: headers.get("authorization"),
          blobType: headers.get("x-ms-blob-type"),
        });
        return new Response(null, { status: 201 });
      },
    });
    await azure.put("media/bb/pic.webp", new Uint8Array([1, 2, 3]), "image/webp");
    expect(capturedAz[0]?.auth).toMatch(/^SharedKey devstoreaccount1:/);
    expect(capturedAz[0]?.blobType).toBe("BlockBlob");

    const capturedSas: Array<{ url: string; auth: string | null; blobType: string | null }> = [];
    const azureSas = createAzureBlobStorageAdapter({
      connectionString:
        "BlobEndpoint=https://acct.blob.core.windows.net;SharedAccessSignature=sv=2023-11-03&sig=abc",
      containerName: "blog-media",
      keyPrefix: "jelly",
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        capturedSas.push({
          url: String(input),
          auth: headers.get("authorization"),
          blobType: headers.get("x-ms-blob-type"),
        });
        return new Response(null, { status: 201 });
      },
    });
    await azureSas.put("media/cc/pic.webp", new Uint8Array([4, 5, 6]), "image/webp");
    expect(capturedSas[0]?.url).toBe(
      "https://acct.blob.core.windows.net/blog-media/jelly/media/cc/pic.webp?sv=2023-11-03&sig=abc",
    );
    expect(capturedSas[0]?.auth).toBeNull();
    expect(capturedSas[0]?.blobType).toBe("BlockBlob");
  });
});
