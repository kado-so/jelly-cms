import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export function newId(): string {
  return randomUUID();
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const val = record[key];
    if (val === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJson(val)}`);
  }
  return `{${pairs.join(",")}}`;
}

export function contentHash(data: unknown): string {
  return sha256Hex(canonicalJson(data));
}

export function hmacSign(namespace: string, payload: string, secret: string): string {
  return createHmac("sha256", secret).update(`${namespace}:${payload}`).digest("base64url");
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export interface PreviewTokenPayload {
  readonly entryId: string;
  readonly version?: number;
  readonly expires: number;
}

export const DEFAULT_PREVIEW_TTL_SECONDS = 15 * 60;

export function createPreviewToken(
  entryId: string,
  secret: string,
  options?: { readonly version?: number; readonly ttlSeconds?: number; readonly nowMs?: number },
): string {
  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const ttl = options?.ttlSeconds ?? DEFAULT_PREVIEW_TTL_SECONDS;
  const payload: PreviewTokenPayload = {
    entryId,
    ...(options?.version !== undefined ? { version: options.version } : {}),
    expires: nowSec + ttl,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacSign("galley-preview", encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifyPreviewToken(
  token: string | null | undefined,
  secret: string,
  nowMs: number = Date.now(),
): PreviewTokenPayload | null {
  if (!token || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expected = hmacSign("galley-preview", encoded, secret);
  if (!timingSafeStringEqual(sig, expected)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    if (typeof parsed.entryId !== "string" || !parsed.entryId) return null;
    if (typeof parsed.expires !== "number" || !Number.isFinite(parsed.expires)) return null;
    if (parsed.version !== undefined && typeof parsed.version !== "number") return null;
    const nowSec = nowMs / 1000;
    if (parsed.expires <= nowSec) return null;
    return {
      entryId: parsed.entryId,
      ...(typeof parsed.version === "number" ? { version: parsed.version } : {}),
      expires: parsed.expires,
    };
  } catch {
    return null;
  }
}

export function signWebhookPayload(body: string, timestamp: string, secret: string): string {
  return hmacSign("galley-webhook", `${timestamp}.${body}`, secret);
}

export function verifyWebhookSignature(
  body: string,
  timestamp: string | null,
  signature: string | null,
  secret: string,
  maxSkewSeconds = 300,
  nowMs: number = Date.now(),
): boolean {
  if (!timestamp || !signature) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  if (Math.abs(nowMs / 1000 - tsNum) > maxSkewSeconds) return false;
  const expected = signWebhookPayload(body, timestamp, secret);
  return timingSafeStringEqual(signature, expected);
}
