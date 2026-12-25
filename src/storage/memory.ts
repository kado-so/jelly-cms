import { sha256Hex } from "../core/crypto.js";
import type { StorageAdapter, StoredObject } from "./types.js";

export function createMemoryStorageAdapter(): StorageAdapter {
  const store = new Map<string, StoredObject>();

  return {
    async put(key, data, contentType) {
      const copy = new Uint8Array(data);
      store.set(key, {
        data: copy,
        contentType,
        etag: `"${sha256Hex(copy).slice(0, 16)}"`,
      });
    },
    async get(key) {
      const found = store.get(key);
      if (!found) return null;
      return {
        data: new Uint8Array(found.data),
        contentType: found.contentType,
        etag: found.etag,
      };
    },
    async head(key) {
      const found = store.get(key);
      if (!found) return null;
      return { bytes: found.data.byteLength, contentType: found.contentType };
    },
    async delete(key) {
      store.delete(key);
    },
  };
}
