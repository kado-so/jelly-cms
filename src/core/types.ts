export type ActorKind = "human" | "agent" | "system";

export type GalleyScope =
  | "read"
  | "draft:write"
  | "media:write"
  | "check:submit"
  | "review:write"
  | "publish"
  | "rollback"
  | "release:manage"
  | "redirect:manage"
  | "admin";

export interface Actor {
  readonly id: string;
  readonly name: string;
  readonly kind: ActorKind;
  readonly scopes: readonly GalleyScope[];
  readonly metadata?: Record<string, unknown>;
}

export function actorHasScope(actor: Actor, required: GalleyScope): boolean {
  if (actor.scopes.includes("admin")) return true;
  return actor.scopes.includes(required);
}

export type EntryStatus = "draft" | "published" | "scheduled" | "archived";

export type VersionKind = "draft_save" | "publish" | "unpublish" | "rollback" | "schedule";

export interface SeoMetadata {
  readonly title?: string;
  readonly description?: string;
  readonly canonicalUrl?: string;
  readonly robots?: string;
  readonly ogTitle?: string;
  readonly ogDescription?: string;
  readonly ogImageId?: string | null;
  readonly ogCardTemplate?: string;
  readonly twitterCard?: "summary" | "summary_large_image";
  readonly jsonLdType?: "Article" | "BlogPosting" | "WebPage" | "FAQPage" | "Product" | "None";
  readonly keywords?: readonly string[];
}

export interface EntryRecord<TData extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly collection: string;
  readonly kind: "collection" | "page" | "single";
  readonly template?: string | null;
  readonly slug: string;
  readonly path?: string | null;
  readonly status: EntryStatus;
  readonly draftVersion: number;
  readonly liveVersion: number | null;
  readonly draftData: TData;
  readonly publishedData: TData | null;
  readonly draftHash: string;
  readonly publishedHash: string | null;
  readonly publishedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: string;
  readonly updatedBy: string;
}

export interface EntryVersionRecord<
  TData extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly id: string;
  readonly entryId: string;
  readonly version: number;
  readonly kind: VersionKind;
  readonly data: TData;
  readonly contentHash: string;
  readonly message: string | null;
  readonly actorId: string;
  readonly actorName: string;
  readonly actorKind: ActorKind;
  readonly createdAt: string;
}

export interface MediaVariant {
  readonly name: string;
  readonly format: "webp" | "png" | "jpeg" | "gif" | "svg";
  readonly storageKey: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly mimeType: string;
}

export interface MediaAssetRecord {
  readonly id: string;
  readonly sha256: string;
  readonly filename: string;
  readonly alt: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly aspectRatio: number | null;
  readonly thumbHash: string | null;
  readonly dominantColor: string | null;
  readonly storageKey: string;
  readonly variants: readonly MediaVariant[];
  readonly savingsBytes: number;
  readonly isGeneratedOg: boolean;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface RefRecord {
  readonly id: string;
  readonly sourceEntryId: string;
  readonly fieldPath: string;
  readonly refKind: "entry" | "media";
  readonly targetCollection: string | null;
  readonly targetId: string;
  readonly scope: "draft" | "published";
}

export type CheckStatus = "pass" | "warn" | "fail" | "pending";
export type CheckSource = "deterministic" | "agent" | "webhook" | "human";

export interface CheckAnnotation {
  readonly fieldPath?: string;
  readonly blockId?: string;
  readonly line?: number;
  readonly severity: "error" | "warning" | "info";
  readonly ruleId: string;
  readonly message: string;
  readonly suggestion?: string;
}

export interface CheckRunRecord {
  readonly id: string;
  readonly entryId: string;
  readonly version: number;
  readonly contentHash: string;
  readonly checkName: string;
  readonly source: CheckSource;
  readonly status: CheckStatus;
  readonly summary: string;
  readonly annotations: readonly CheckAnnotation[];
  readonly actorId: string;
  readonly actorName: string;
  readonly actorKind: ActorKind;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReviewNoteRecord {
  readonly id: string;
  readonly entryId: string;
  readonly version: number;
  readonly fieldPath: string | null;
  readonly blockId: string | null;
  readonly body: string;
  readonly status: "open" | "resolved";
  readonly authorId: string;
  readonly authorName: string;
  readonly authorKind: ActorKind;
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
}

export interface ReleaseItem {
  readonly entryId: string;
  readonly targetVersion: number;
  readonly previousLiveVersion: number | null;
}

export interface ReleaseRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: "open" | "published" | "rolled_back";
  readonly items: readonly ReleaseItem[];
  readonly scheduledAt: string | null;
  readonly publishedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: string;
}

export interface RedirectRecord {
  readonly id: string;
  readonly fromPath: string;
  readonly toPath: string;
  readonly statusCode: 301 | 302 | 307 | 308;
  readonly entryId: string | null;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface BlockInstance {
  readonly id?: string;
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface InvalidationEvent {
  readonly type: "publish" | "unpublish" | "rollback" | "release" | "redirect";
  readonly tags: readonly string[];
  readonly entryIds: readonly string[];
  readonly timestamp: string;
}
