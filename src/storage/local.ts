import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { sha256Hex } from "../core/crypto.js";
import type { StorageAdapter } from "./types.js";

const MIME_BY_EXT: Record<string, string> = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

export interface LocalStorageOptions {
  readonly dir: string;
  readonly publicBaseUrl?: string;
}

export function createLocalStorageAdapter(options: LocalStorageOptions): StorageAdapter {
  const rootDir = resolve(options.dir);

  const safeResolve = (key: string): string => {
    const cleaned = key.replace(/^\/+/, "");
    const target = resolve(rootDir, cleaned);
    if (target !== rootDir && !target.startsWith(rootDir + sep)) {
      throw new Error(`Invalid storage key "${key}": path traversal denied.`);
    }
    return target;
  };

  return {
    async put(key, data, contentType) {
      const target = safeResolve(key);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
      await writeFile(`${target}.meta.json`, JSON.stringify({ contentType }), "utf8");
    },

    async get(key) {
      const target = safeResolve(key);
      try {
        const data = new Uint8Array(await readFile(target));
        let contentType = MIME_BY_EXT[extname(target).toLowerCase()] ?? "application/octet-stream";
        try {
          const meta = JSON.parse(await readFile(`${target}.meta.json`, "utf8")) as {
            contentType?: string;
          };
          if (meta.contentType) contentType = meta.contentType;
        } catch {
          // fallback to extension
        }
        return {
          data,
          contentType,
          etag: `"${sha256Hex(data).slice(0, 16)}"`,
        };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },

    async head(key) {
      const target = safeResolve(key);
      try {
        const s = await stat(target);
        return {
          bytes: s.size,
          contentType: MIME_BY_EXT[extname(target).toLowerCase()] ?? "application/octet-stream",
        };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },

    async delete(key) {
      const target = safeResolve(key);
      await unlink(target).catch(() => {});
      await unlink(`${target}.meta.json`).catch(() => {});
    },

    ...(options.publicBaseUrl
      ? {
          getPublicUrl(key: string) {
            return `${options.publicBaseUrl!.replace(/\/+$/, "")}/${key.replace(/^\/+/, "")}`;
          },
        }
      : {}),
  };
}
