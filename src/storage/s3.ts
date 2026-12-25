import { createHmac } from "node:crypto";
import { sha256Hex } from "../core/crypto.js";
import type { StorageAdapter } from "./types.js";

export interface S3StorageOptions {
  /** S3-compatible endpoint (e.g. https://s3.us-east-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com, http://localhost:9000) */
  readonly endpoint: string;
  readonly bucket: string;
  readonly region?: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly keyPrefix?: string;
  readonly publicBaseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
}

function hmac(key: string | Uint8Array, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function encodePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Zero-dependency S3 / Cloudflare R2 / MinIO / Tigris StorageAdapter using AWS SigV4 over fetch.
 */
export function createS3StorageAdapter(options: S3StorageOptions): StorageAdapter {
  const region = options.region ?? "auto";
  const endpoint = options.endpoint.replace(/\/+$/, "");
  const prefix = options.keyPrefix ? `${options.keyPrefix.replace(/^\/+|\/+$/g, "")}/` : "";
  const fetchFn = options.fetch ?? globalThis.fetch;

  const fullKey = (key: string) => `${prefix}${key.replace(/^\/+/, "")}`;

  const signedRequest = async (
    method: "GET" | "PUT" | "HEAD" | "DELETE",
    key: string,
    body?: Uint8Array,
    contentType?: string,
  ): Promise<Response> => {
    const objectKey = fullKey(key);
    const url = new URL(
      `${endpoint}/${encodeURIComponent(options.bucket)}/${encodePath(objectKey)}`,
    );
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256Hex(body ?? new Uint8Array(0));

    const headers: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    if (contentType) headers["content-type"] = contentType;
    if (options.sessionToken) headers["x-amz-security-token"] = options.sessionToken;

    const sortedKeys = Object.keys(headers).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]!.trim()}\n`).join("");
    const signedHeaders = sortedKeys.join(";");
    const canonicalRequest = [
      method,
      url.pathname,
      url.searchParams.toString(),
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const kDate = hmac(`AWS4${options.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, "s3");
    const kSigning = hmac(kService, "aws4_request");
    const signature = hmac(kSigning, stringToSign).toString("hex");

    const authHeader = `AWS4-HMAC-SHA256 Credential=${options.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const requestHeaders = new Headers();
    for (const [k, v] of Object.entries(headers)) {
      if (k !== "host") requestHeaders.set(k, v);
    }
    requestHeaders.set("authorization", authHeader);

    return fetchFn(url.toString(), {
      method,
      headers: requestHeaders,
      body: body ? Buffer.from(body) : undefined,
    });
  };

  return {
    async put(key, data, contentType) {
      const res = await signedRequest("PUT", key, data, contentType);
      if (!res.ok) {
        throw new Error(`S3 PUT failed (${res.status}): ${await res.text()}`);
      }
    },

    async get(key) {
      const res = await signedRequest("GET", key);
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`S3 GET failed (${res.status}): ${await res.text()}`);
      }
      const data = new Uint8Array(await res.arrayBuffer());
      return {
        data,
        contentType: res.headers.get("content-type") ?? "application/octet-stream",
        etag: res.headers.get("etag") ?? undefined,
      };
    },

    async head(key) {
      const res = await signedRequest("HEAD", key);
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`S3 HEAD failed (${res.status})`);
      }
      return {
        bytes: Number(res.headers.get("content-length") ?? 0),
        contentType: res.headers.get("content-type") ?? undefined,
      };
    },

    async delete(key) {
      const res = await signedRequest("DELETE", key);
      if (!res.ok && res.status !== 404) {
        throw new Error(`S3 DELETE failed (${res.status}): ${await res.text()}`);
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
