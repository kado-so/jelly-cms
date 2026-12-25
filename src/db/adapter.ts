import type {
  CheckRunRecord,
  EntryRecord,
  EntryStatus,
  EntryVersionRecord,
  MediaAssetRecord,
  RedirectRecord,
  RefRecord,
  ReleaseRecord,
  ReviewNoteRecord,
} from "../core/types.js";

export interface ListEntriesFilter {
  readonly collection?: string;
  readonly kind?: "collection" | "page" | "single";
  readonly status?: EntryStatus;
  readonly query?: string;
  readonly publishedOnly?: boolean;
  readonly nowIso?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface ListEntriesResult {
  readonly items: readonly EntryRecord[];
  readonly total: number;
}

export interface DatabaseAdapter {
  // Entries
  getEntryById(id: string): Promise<EntryRecord | null>;
  getEntryBySlug(collection: string, slug: string): Promise<EntryRecord | null>;
  getEntryByPath(path: string): Promise<EntryRecord | null>;
  listEntries(filter?: ListEntriesFilter): Promise<ListEntriesResult>;
  insertEntry(entry: EntryRecord): Promise<EntryRecord>;
  /**
   * Optimistic CAS update: updates only if current `draftVersion === expectedDraftVersion`.
   * Returns `null` if a version conflict occurred.
   */
  updateEntryCas(entry: EntryRecord, expectedDraftVersion: number): Promise<EntryRecord | null>;
  deleteEntry(id: string): Promise<boolean>;
  getNextScheduledPublishAt(nowIso: string): Promise<string | null>;

  // Versions
  insertVersion(version: EntryVersionRecord): Promise<EntryVersionRecord>;
  listVersions(entryId: string, limit?: number): Promise<readonly EntryVersionRecord[]>;
  getVersion(entryId: string, version: number): Promise<EntryVersionRecord | null>;

  // References (entries & media)
  replaceRefs(
    sourceEntryId: string,
    scope: "draft" | "published",
    refs: readonly RefRecord[],
  ): Promise<void>;
  listRefsFrom(sourceEntryId: string, scope?: "draft" | "published"): Promise<readonly RefRecord[]>;
  listRefsTo(
    refKind: "entry" | "media",
    targetId: string,
    scope?: "draft" | "published",
  ): Promise<readonly RefRecord[]>;
  isMediaPubliclyReferenced(mediaId: string, nowIso: string): Promise<boolean>;

  // Media
  getMediaById(id: string): Promise<MediaAssetRecord | null>;
  getMediaBySha256(sha256: string): Promise<MediaAssetRecord | null>;
  listMedia(options?: { readonly limit?: number; readonly offset?: number }): Promise<{
    readonly items: readonly MediaAssetRecord[];
    readonly total: number;
  }>;
  insertMedia(asset: MediaAssetRecord): Promise<MediaAssetRecord>;
  deleteMedia(id: string): Promise<boolean>;

  // CI Check Runs
  upsertCheckRun(run: CheckRunRecord): Promise<CheckRunRecord>;
  listCheckRuns(entryId: string, version?: number): Promise<readonly CheckRunRecord[]>;

  // Human Review Notes
  insertReviewNote(note: ReviewNoteRecord): Promise<ReviewNoteRecord>;
  listReviewNotes(
    entryId: string,
    options?: { readonly status?: "open" | "resolved" },
  ): Promise<readonly ReviewNoteRecord[]>;
  resolveReviewNote(
    noteId: string,
    resolvedBy: string,
    resolvedAt: string,
  ): Promise<ReviewNoteRecord | null>;

  // Releases
  insertRelease(release: ReleaseRecord): Promise<ReleaseRecord>;
  getReleaseById(id: string): Promise<ReleaseRecord | null>;
  listReleases(): Promise<readonly ReleaseRecord[]>;
  updateRelease(release: ReleaseRecord): Promise<ReleaseRecord>;

  // Redirects
  upsertRedirect(redirect: RedirectRecord): Promise<RedirectRecord>;
  getRedirectByFromPath(fromPath: string): Promise<RedirectRecord | null>;
  listRedirects(): Promise<readonly RedirectRecord[]>;
  deleteRedirect(id: string): Promise<boolean>;
}
