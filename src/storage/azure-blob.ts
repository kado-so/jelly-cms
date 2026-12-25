import { createHmac } from "node:crypto";
import type { StorageAdapter } from "./types.js";

export interface AzureBlobStorageOptions {
  /** Standard Azure Storage connection string (supports Azurite `UseDevelopmentStorage=true` too). */
  readonly connectionString?: string;
  readonly accountName?: string;
  readonly accountKey?: string;
  /** Optional custom blob endpoint (e.g. Azurite http://127.0.0.1:10000/devstoreaccount1). */
  readonly endpoint?: string;
  readonly containerName: string;
  readonly keyPrefix?: string;
  readonly publicBaseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
}

const AZURITE_ACCOUNT = "devstoreaccount1";
const AZURITE_KEY =
  "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

function parseConnectionString(conn: string): {
  accountName: string;
  accountKey: string;
  endpoint: string;
} {
  if (conn.trim() === "UseDevelopmentStorage=true") {
    return {
      accountName: AZURITE_ACCOUNT,
      accountKey: AZURITE_KEY,
      endpoint: `http://127.0.0.1:10000/${AZURITE_ACCOUNT}`,
    };
  }
  const map = new Map<string, string>();
  for (const part of conn.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
  }
  const accountName = map.get("AccountName") ?? "";
  const accountKey = map.get("AccountKey") ?? "";
  const blobEndpoint = map.get("BlobEndpoint");
  const protocol = map.get("DefaultEndpointsProtocol") ?? "https";
  const suffix = map.get("EndpointSuffix") ?? "core.windows.net";
  if (!accountName || !accountKey) {
    throw new Error("Azure Blob connectionString must contain AccountName and AccountKey.");
  }
  return {
    accountName,
    accountKey,
    endpoint: blobEndpoint
      ? blobEndpoint.replace(/\/+$/, "")
      : `${protocol}://${accountName}.blob.${suffix}`,
  };
}

/**
 * Zero-dependency Azure Blob StorageAdapter using SharedKey REST signing over fetch.
 */
export function createAzureBlobStorageAdapter(options: AzureBlobStorageOptions): StorageAdapter {
  const parsed = options.connectionString
    ? parseConnectionString(options.connectionString)
    : {
        accountName: options.accountName ?? "",
        accountKey: options.accountKey ?? "",
        endpoint:
          options.endpoint?.replace(/\/+$/, "") ??
          `https://${options.accountName}.blob.core.windows.net`,
      };

  if (!parsed.accountName || !parsed.accountKey) {
    throw new Error(
      "Azure Blob StorageAdapter requires either connectionString or accountName + accountKey.",
    );
  }

  const endpoint = options.endpoint?.replace(/\/+$/, "") ?? parsed.endpoint;
  const keyBytes = Buffer.from(parsed.accountKey, "base64");
  const prefix = options.keyPrefix ? `${options.keyPrefix.replace(/^\/+|\/+$/g, "")}/` : "";
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiVersion = "2023-11-03";

  const fullKey = (key: string) => `${prefix}${key.replace(/^\/+/, "")}`;

  const request = async (
    method: "GET" | "PUT" | "HEAD" | "DELETE",
    key: string,
    body?: Uint8Array,
    contentType?: string,
  ): Promise<Response> => {
    const blobPath = fullKey(key);
    const url = new URL(`${endpoint}/${encodeURIComponent(options.containerName)}/${blobPath}`);
    const xMsDate = new Date().toUTCString();
    const contentLength = body && body.byteLength > 0 ? String(body.byteLength) : "";

    const msHeaders: Record<string, string> = {
      "x-ms-date": xMsDate,
      "x-ms-version": apiVersion,
    };
    if (method === "PUT") {
      msHeaders["x-ms-blob-type"] = "BlockBlob";
    }

    const canonicalizedHeaders = Object.keys(msHeaders)
      .sort()
      .map((k) => `${k}:${msHeaders[k]}\n`)
      .join("");

    // CanonicalizedResource must include /<accountName>/<path>
    const canonicalizedResource = url.pathname.startsWith(`/${parsed.accountName}/`)
      ? url.pathname
      : `/${parsed.accountName}${url.pathname}`;

    const stringToSign = [
      method,
      "", // Content-Encoding
      "", // Content-Language
      contentLength, // Content-Length
      "", // Content-MD5
      contentType ?? "", // Content-Type
      "", // Date
      "", // If-Modified-Since
      "", // If-Match
      "", // If-None-Match
      "", // If-Unmodified-Since
      "", // Range
      canonicalizedHeaders + canonicalizedResource,
    ].join("\n");

    const sig = createHmac("sha256", keyBytes).update(stringToSign, "utf8").digest("base64");

    const headers = new Headers(msHeaders);
    headers.set("authorization", `SharedKey ${parsed.accountName}:${sig}`);
    if (contentType) headers.set("content-type", contentType);
    if (contentLength) headers.set("content-length", contentLength);

    return fetchFn(url.toString(), {
      method,
      headers,
      body: body ? Buffer.from(body) : undefined,
    });
  };

  return {
    async put(key, data, contentType) {
      const res = await request("PUT", key, data, contentType);
      if (!res.ok) {
        throw new Error(`Azure Blob PUT failed (${res.status}): ${await res.text()}`);
      }
    },

    async get(key) {
      const res = await request("GET", key);
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`Azure Blob GET failed (${res.status}): ${await res.text()}`);
      }
      const data = new Uint8Array(await res.arrayBuffer());
      return {
        data,
        contentType: res.headers.get("content-type") ?? "application/octet-stream",
        etag: res.headers.get("etag") ?? undefined,
      };
    },

    async head(key) {
      const res = await request("HEAD", key);
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`Azure Blob HEAD failed (${res.status})`);
      }
      return {
        bytes: Number(res.headers.get("content-length") ?? 0),
        contentType: res.headers.get("content-type") ?? undefined,
      };
    },

    async delete(key) {
      const res = await request("DELETE", key);
      if (!res.ok && res.status !== 404) {
        throw new Error(`Azure Blob DELETE failed (${res.status}): ${await res.text()}`);
      }
    },

    ...(options.publicBaseUrl
      ? {
          getPublicUrl(key: string) {
            return `${options.publicBaseUrl!.replace(/\/+$/, "")}/${fullKey(key)}`;
          },
        }
      : {}),
  };
}
