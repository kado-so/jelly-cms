import { and, asc, desc, eq, gt, inArray, isNotNull, lte, or } from "drizzle-orm";
import type {
  ActorKind,
  CheckAnnotation,
  CheckRunRecord,
  CheckSource,
  CheckStatus,
  EntryRecord,
  EntryStatus,
  EntryVersionRecord,
  MediaAssetRecord,
  MediaVariant,
  RedirectRecord,
  RefRecord,
  ReleaseItem,
  ReleaseRecord,
  ReviewNoteRecord,
  VersionKind,
} from "../core/types.js";
import type { DatabaseAdapter, ListEntriesFilter, ListEntriesResult } from "./adapter.js";
import type { GalleyPgTables } from "./drizzle-schema-pg.js";
import type { GalleySqliteTables } from "./drizzle-schema-sqlite.js";

function parseJson<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === "string") {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

function asIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val ?? "");
}

function asNullableIso(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

// Generic Drizzle query builder shape accepted from node-postgres, postgres.js, neon, pglite, libsql, d1, better-sqlite3, sqlite-proxy, etc.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDrizzleDb = any;

function mapEntryRow(row: Record<string, unknown>, jsonIsText: boolean): EntryRecord {
  return {
    id: String(row.id),
    collection: String(row.collection),
    kind: row.kind as EntryRecord["kind"],
    template: row.template != null ? String(row.template) : null,
    slug: String(row.slug),
    path: row.path != null ? String(row.path) : null,
    status: row.status as EntryStatus,
    draftVersion: Number(row.draftVersion),
    liveVersion: row.liveVersion != null ? Number(row.liveVersion) : null,
    draftData: jsonIsText
      ? parseJson<Record<string, unknown>>(row.draftData, {})
      : ((row.draftData as Record<string, unknown>) ?? {}),
    publishedData:
      row.publishedData != null
        ? jsonIsText
          ? parseJson<Record<string, unknown>>(row.publishedData, {})
          : (row.publishedData as Record<string, unknown>)
        : null,
    draftHash: String(row.draftHash),
    publishedHash: row.publishedHash != null ? String(row.publishedHash) : null,
    publishedAt: asNullableIso(row.publishedAt),
    createdAt: asIso(row.createdAt),
    updatedAt: asIso(row.updatedAt),
    createdBy: String(row.createdBy),
    updatedBy: String(row.updatedBy),
  };
}

function mapVersionRow(row: Record<string, unknown>, jsonIsText: boolean): EntryVersionRecord {
  return {
    id: String(row.id),
    entryId: String(row.entryId),
    version: Number(row.version),
    kind: row.kind as VersionKind,
    data: jsonIsText
      ? parseJson<Record<string, unknown>>(row.data, {})
      : ((row.data as Record<string, unknown>) ?? {}),
    contentHash: String(row.contentHash),
    message: row.message != null ? String(row.message) : null,
    actorId: String(row.actorId),
    actorName: String(row.actorName),
    actorKind: row.actorKind as ActorKind,
    createdAt: asIso(row.createdAt),
  };
}

function mapMediaRow(row: Record<string, unknown>, jsonIsText: boolean): MediaAssetRecord {
  return {
    id: String(row.id),
    sha256: String(row.sha256),
    filename: String(row.filename),
    alt: String(row.alt),
    mimeType: String(row.mimeType),
    bytes: Number(row.bytes),
    width: row.width != null ? Number(row.width) : null,
    height: row.height != null ? Number(row.height) : null,
    aspectRatio: row.aspectRatio != null ? Number(row.aspectRatio) : null,
    thumbHash: row.thumbHash != null ? String(row.thumbHash) : null,
    dominantColor: row.dominantColor != null ? String(row.dominantColor) : null,
    storageKey: String(row.storageKey),
    variants: jsonIsText
      ? parseJson<readonly MediaVariant[]>(row.variants, [])
      : ((row.variants as readonly MediaVariant[]) ?? []),
    savingsBytes: Number(row.savingsBytes ?? 0),
    isGeneratedOg: Boolean(row.isGeneratedOg),
    metadata: jsonIsText
      ? parseJson<Record<string, unknown>>(row.metadata, {})
      : ((row.metadata as Record<string, unknown>) ?? {}),
    createdAt: asIso(row.createdAt),
    createdBy: String(row.createdBy),
  };
}

function mapCheckRunRow(row: Record<string, unknown>, jsonIsText: boolean): CheckRunRecord {
  return {
    id: String(row.id),
    entryId: String(row.entryId),
    version: Number(row.version),
    contentHash: String(row.contentHash),
    checkName: String(row.checkName),
    source: row.source as CheckSource,
    status: row.status as CheckStatus,
    summary: String(row.summary),
    annotations: jsonIsText
      ? parseJson<readonly CheckAnnotation[]>(row.annotations, [])
      : ((row.annotations as readonly CheckAnnotation[]) ?? []),
    actorId: String(row.actorId),
    actorName: String(row.actorName),
    actorKind: row.actorKind as ActorKind,
    createdAt: asIso(row.createdAt),
    updatedAt: asIso(row.updatedAt),
  };
}

function mapReviewNoteRow(row: Record<string, unknown>): ReviewNoteRecord {
  return {
    id: String(row.id),
    entryId: String(row.entryId),
    version: Number(row.version),
    fieldPath: row.fieldPath != null ? String(row.fieldPath) : null,
    blockId: row.blockId != null ? String(row.blockId) : null,
    body: String(row.body),
    status: row.status as "open" | "resolved",
    authorId: String(row.authorId),
    authorName: String(row.authorName),
    authorKind: row.authorKind as ActorKind,
    resolvedBy: row.resolvedBy != null ? String(row.resolvedBy) : null,
    resolvedAt: asNullableIso(row.resolvedAt),
    createdAt: asIso(row.createdAt),
  };
}

function mapReleaseRow(row: Record<string, unknown>, jsonIsText: boolean): ReleaseRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    description: row.description != null ? String(row.description) : null,
    status: row.status as ReleaseRecord["status"],
    items: jsonIsText
      ? parseJson<readonly ReleaseItem[]>(row.items, [])
      : ((row.items as readonly ReleaseItem[]) ?? []),
    scheduledAt: asNullableIso(row.scheduledAt),
    publishedAt: asNullableIso(row.publishedAt),
    createdAt: asIso(row.createdAt),
    updatedAt: asIso(row.updatedAt),
    createdBy: String(row.createdBy),
  };
}

function mapRedirectRow(row: Record<string, unknown>): RedirectRecord {
  return {
    id: String(row.id),
    fromPath: String(row.fromPath),
    toPath: String(row.toPath),
    statusCode: Number(row.statusCode) as RedirectRecord["statusCode"],
    entryId: row.entryId != null ? String(row.entryId) : null,
    createdAt: asIso(row.createdAt),
    createdBy: String(row.createdBy),
  };
}

function buildDrizzleAdapter(
  db: AnyDrizzleDb,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tables: any,
  jsonIsText: boolean,
): DatabaseAdapter {
  const serialize = (v: unknown) => (jsonIsText ? JSON.stringify(v) : v);

  return {
    async getEntryById(id) {
      const rows = await db.select().from(tables.entries).where(eq(tables.entries.id, id)).limit(1);
      return rows[0] ? mapEntryRow(rows[0], jsonIsText) : null;
    },

    async getEntryBySlug(collection, slug) {
      const rows = await db
        .select()
        .from(tables.entries)
        .where(and(eq(tables.entries.collection, collection), eq(tables.entries.slug, slug)))
        .limit(1);
      return rows[0] ? mapEntryRow(rows[0], jsonIsText) : null;
    },

    async getEntryByPath(path) {
      const rows = await db
        .select()
        .from(tables.entries)
        .where(eq(tables.entries.path, path))
        .limit(1);
      return rows[0] ? mapEntryRow(rows[0], jsonIsText) : null;
    },

    async listEntries(filter: ListEntriesFilter = {}): Promise<ListEntriesResult> {
      const nowIso = filter.nowIso ?? new Date().toISOString();
      const conditions = [];

      if (filter.collection) {
        conditions.push(eq(tables.entries.collection, filter.collection));
      }
      if (filter.kind) {
        conditions.push(eq(tables.entries.kind, filter.kind));
      }
      if (filter.publishedOnly) {
        conditions.push(isNotNull(tables.entries.liveVersion));
        conditions.push(isNotNull(tables.entries.publishedData));
        conditions.push(isNotNull(tables.entries.publishedAt));
        conditions.push(
          or(eq(tables.entries.status, "published"), eq(tables.entries.status, "scheduled")),
        );
        conditions.push(lte(tables.entries.publishedAt, nowIso));
      } else if (filter.status) {
        conditions.push(eq(tables.entries.status, filter.status));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const rows = await db
        .select()
        .from(tables.entries)
        .where(whereClause)
        .orderBy(
          filter.publishedOnly ? desc(tables.entries.publishedAt) : desc(tables.entries.updatedAt),
        );

      let mapped = rows.map((r: Record<string, unknown>) => mapEntryRow(r, jsonIsText));
      if (filter.query?.trim()) {
        const q = filter.query.trim().toLowerCase();
        mapped = mapped.filter((e: EntryRecord) => {
          const hay = JSON.stringify({
            slug: e.slug,
            path: e.path,
            data: filter.publishedOnly ? e.publishedData : e.draftData,
          }).toLowerCase();
          return hay.includes(q);
        });
      }

      const total = mapped.length;
      const offset = Math.max(0, filter.offset ?? 0);
      const limit = Math.min(Math.max(1, filter.limit ?? 50), 200);
      return {
        items: mapped.slice(offset, offset + limit),
        total,
      };
    },

    async insertEntry(entry) {
      await db.insert(tables.entries).values({
        id: entry.id,
        collection: entry.collection,
        kind: entry.kind,
        template: entry.template ?? null,
        slug: entry.slug,
        path: entry.path ?? null,
        status: entry.status,
        draftVersion: entry.draftVersion,
        liveVersion: entry.liveVersion,
        draftData: serialize(entry.draftData),
        publishedData: entry.publishedData !== null ? serialize(entry.publishedData) : null,
        draftHash: entry.draftHash,
        publishedHash: entry.publishedHash,
        publishedAt: entry.publishedAt,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        createdBy: entry.createdBy,
        updatedBy: entry.updatedBy,
      });
      return entry;
    },

    async updateEntryCas(entry, expectedDraftVersion) {
      const updated = await db
        .update(tables.entries)
        .set({
          slug: entry.slug,
          path: entry.path ?? null,
          template: entry.template ?? null,
          status: entry.status,
          draftVersion: entry.draftVersion,
          liveVersion: entry.liveVersion,
          draftData: serialize(entry.draftData),
          publishedData: entry.publishedData !== null ? serialize(entry.publishedData) : null,
          draftHash: entry.draftHash,
          publishedHash: entry.publishedHash,
          publishedAt: entry.publishedAt,
          updatedAt: entry.updatedAt,
          updatedBy: entry.updatedBy,
        })
        .where(
          and(
            eq(tables.entries.id, entry.id),
            eq(tables.entries.draftVersion, expectedDraftVersion),
          ),
        )
        .returning({ id: tables.entries.id });

      return updated.length > 0 ? entry : null;
    },

    async deleteEntry(id) {
      const deleted = await db
        .delete(tables.entries)
        .where(eq(tables.entries.id, id))
        .returning({ id: tables.entries.id });
      return deleted.length > 0;
    },

    async getNextScheduledPublishAt(nowIso) {
      const rows = await db
        .select({ publishedAt: tables.entries.publishedAt })
        .from(tables.entries)
        .where(
          and(
            isNotNull(tables.entries.liveVersion),
            isNotNull(tables.entries.publishedAt),
            gt(tables.entries.publishedAt, nowIso),
            or(eq(tables.entries.status, "published"), eq(tables.entries.status, "scheduled")),
          ),
        )
        .orderBy(asc(tables.entries.publishedAt))
        .limit(1);
      return rows[0]?.publishedAt ? asIso(rows[0].publishedAt) : null;
    },

    async insertVersion(version) {
      await db.insert(tables.versions).values({
        id: version.id,
        entryId: version.entryId,
        version: version.version,
        kind: version.kind,
        data: serialize(version.data),
        contentHash: version.contentHash,
        message: version.message,
        actorId: version.actorId,
        actorName: version.actorName,
        actorKind: version.actorKind,
        createdAt: version.createdAt,
      });
      return version;
    },

    async listVersions(entryId, limit = 50) {
      const rows = await db
        .select()
        .from(tables.versions)
        .where(eq(tables.versions.entryId, entryId))
        .orderBy(desc(tables.versions.version))
        .limit(limit);
      return rows.map((r: Record<string, unknown>) => mapVersionRow(r, jsonIsText));
    },

    async getVersion(entryId, version) {
      const rows = await db
        .select()
        .from(tables.versions)
        .where(and(eq(tables.versions.entryId, entryId), eq(tables.versions.version, version)))
        .limit(1);
      return rows[0] ? mapVersionRow(rows[0], jsonIsText) : null;
    },

    async replaceRefs(sourceEntryId, scope, newRefs) {
      await db
        .delete(tables.refs)
        .where(and(eq(tables.refs.sourceEntryId, sourceEntryId), eq(tables.refs.scope, scope)));
      if (newRefs.length > 0) {
        await db.insert(tables.refs).values(
          newRefs.map((r) => ({
            id: r.id,
            sourceEntryId: r.sourceEntryId,
            fieldPath: r.fieldPath,
            refKind: r.refKind,
            targetCollection: r.targetCollection,
            targetId: r.targetId,
            scope: r.scope,
          })),
        );
      }
    },

    async listRefsFrom(sourceEntryId, scope) {
      const conds = [eq(tables.refs.sourceEntryId, sourceEntryId)];
      if (scope) conds.push(eq(tables.refs.scope, scope));
      const rows = await db
        .select()
        .from(tables.refs)
        .where(and(...conds));
      return rows as RefRecord[];
    },

    async listRefsTo(refKind, targetId, scope) {
      const conds = [eq(tables.refs.refKind, refKind), eq(tables.refs.targetId, targetId)];
      if (scope) conds.push(eq(tables.refs.scope, scope));
      const rows = await db
        .select()
        .from(tables.refs)
        .where(and(...conds));
      return rows as RefRecord[];
    },

    async isMediaPubliclyReferenced(mediaId, nowIso) {
      const refRows = await db
        .select({ sourceEntryId: tables.refs.sourceEntryId })
        .from(tables.refs)
        .where(
          and(
            eq(tables.refs.refKind, "media"),
            eq(tables.refs.targetId, mediaId),
            eq(tables.refs.scope, "published"),
          ),
        );
      if (refRows.length === 0) return false;
      const entryIds = [...new Set(refRows.map((r: { sourceEntryId: string }) => r.sourceEntryId))];
      const liveRows = await db
        .select({ id: tables.entries.id })
        .from(tables.entries)
        .where(
          and(
            inArray(tables.entries.id, entryIds),
            isNotNull(tables.entries.liveVersion),
            isNotNull(tables.entries.publishedAt),
            or(eq(tables.entries.status, "published"), eq(tables.entries.status, "scheduled")),
            lte(tables.entries.publishedAt, nowIso),
          ),
        )
        .limit(1);
      return liveRows.length > 0;
    },

    async getMediaById(id) {
      const rows = await db.select().from(tables.media).where(eq(tables.media.id, id)).limit(1);
      return rows[0] ? mapMediaRow(rows[0], jsonIsText) : null;
    },

    async getMediaBySha256(sha256) {
      const rows = await db
        .select()
        .from(tables.media)
        .where(eq(tables.media.sha256, sha256))
        .limit(1);
      return rows[0] ? mapMediaRow(rows[0], jsonIsText) : null;
    },

    async listMedia(options = {}) {
      const rows = await db.select().from(tables.media).orderBy(desc(tables.media.createdAt));
      const offset = Math.max(0, options.offset ?? 0);
      const limit = Math.min(Math.max(1, options.limit ?? 50), 200);
      return {
        items: rows
          .slice(offset, offset + limit)
          .map((r: Record<string, unknown>) => mapMediaRow(r, jsonIsText)),
        total: rows.length,
      };
    },

    async insertMedia(asset) {
      await db.insert(tables.media).values({
        id: asset.id,
        sha256: asset.sha256,
        filename: asset.filename,
        alt: asset.alt,
        mimeType: asset.mimeType,
        bytes: asset.bytes,
        width: asset.width,
        height: asset.height,
        aspectRatio: asset.aspectRatio,
        thumbHash: asset.thumbHash,
        dominantColor: asset.dominantColor,
        storageKey: asset.storageKey,
        variants: serialize(asset.variants),
        savingsBytes: asset.savingsBytes,
        isGeneratedOg: asset.isGeneratedOg,
        metadata: serialize(asset.metadata),
        createdAt: asset.createdAt,
        createdBy: asset.createdBy,
      });
      return asset;
    },

    async deleteMedia(id) {
      const deleted = await db
        .delete(tables.media)
        .where(eq(tables.media.id, id))
        .returning({ id: tables.media.id });
      return deleted.length > 0;
    },

    async upsertCheckRun(run) {
      await db
        .delete(tables.checkRuns)
        .where(
          and(
            eq(tables.checkRuns.entryId, run.entryId),
            eq(tables.checkRuns.version, run.version),
            eq(tables.checkRuns.checkName, run.checkName),
          ),
        );
      await db.insert(tables.checkRuns).values({
        id: run.id,
        entryId: run.entryId,
        version: run.version,
        contentHash: run.contentHash,
        checkName: run.checkName,
        source: run.source,
        status: run.status,
        summary: run.summary,
        annotations: serialize(run.annotations),
        actorId: run.actorId,
        actorName: run.actorName,
        actorKind: run.actorKind,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
      });
      return run;
    },

    async listCheckRuns(entryId, version) {
      const conds = [eq(tables.checkRuns.entryId, entryId)];
      if (version !== undefined) conds.push(eq(tables.checkRuns.version, version));
      const rows = await db
        .select()
        .from(tables.checkRuns)
        .where(and(...conds))
        .orderBy(desc(tables.checkRuns.updatedAt));
      return rows.map((r: Record<string, unknown>) => mapCheckRunRow(r, jsonIsText));
    },

    async insertReviewNote(note) {
      await db.insert(tables.reviewNotes).values({
        id: note.id,
        entryId: note.entryId,
        version: note.version,
        fieldPath: note.fieldPath,
        blockId: note.blockId,
        body: note.body,
        status: note.status,
        authorId: note.authorId,
        authorName: note.authorName,
        authorKind: note.authorKind,
        resolvedBy: note.resolvedBy,
        resolvedAt: note.resolvedAt,
        createdAt: note.createdAt,
      });
      return note;
    },

    async listReviewNotes(entryId, options = {}) {
      const conds = [eq(tables.reviewNotes.entryId, entryId)];
      if (options.status) conds.push(eq(tables.reviewNotes.status, options.status));
      const rows = await db
        .select()
        .from(tables.reviewNotes)
        .where(and(...conds))
        .orderBy(desc(tables.reviewNotes.createdAt));
      return rows.map((r: Record<string, unknown>) => mapReviewNoteRow(r));
    },

    async resolveReviewNote(noteId, resolvedBy, resolvedAt) {
      const rows = await db
        .update(tables.reviewNotes)
        .set({ status: "resolved", resolvedBy, resolvedAt })
        .where(eq(tables.reviewNotes.id, noteId))
        .returning();
      return rows[0] ? mapReviewNoteRow(rows[0]) : null;
    },

    async insertRelease(release) {
      await db.insert(tables.releases).values({
        id: release.id,
        name: release.name,
        description: release.description,
        status: release.status,
        items: serialize(release.items),
        scheduledAt: release.scheduledAt,
        publishedAt: release.publishedAt,
        createdAt: release.createdAt,
        updatedAt: release.updatedAt,
        createdBy: release.createdBy,
      });
      return release;
    },

    async getReleaseById(id) {
      const rows = await db
        .select()
        .from(tables.releases)
        .where(eq(tables.releases.id, id))
        .limit(1);
      return rows[0] ? mapReleaseRow(rows[0], jsonIsText) : null;
    },

    async listReleases() {
      const rows = await db.select().from(tables.releases).orderBy(desc(tables.releases.createdAt));
      return rows.map((r: Record<string, unknown>) => mapReleaseRow(r, jsonIsText));
    },

    async updateRelease(release) {
      await db
        .update(tables.releases)
        .set({
          name: release.name,
          description: release.description,
          status: release.status,
          items: serialize(release.items),
          scheduledAt: release.scheduledAt,
          publishedAt: release.publishedAt,
          updatedAt: release.updatedAt,
        })
        .where(eq(tables.releases.id, release.id));
      return release;
    },

    async upsertRedirect(redirect) {
      await db.delete(tables.redirects).where(eq(tables.redirects.fromPath, redirect.fromPath));
      await db.insert(tables.redirects).values({
        id: redirect.id,
        fromPath: redirect.fromPath,
        toPath: redirect.toPath,
        statusCode: redirect.statusCode,
        entryId: redirect.entryId,
        createdAt: redirect.createdAt,
        createdBy: redirect.createdBy,
      });
      return redirect;
    },

    async getRedirectByFromPath(fromPath) {
      const rows = await db
        .select()
        .from(tables.redirects)
        .where(eq(tables.redirects.fromPath, fromPath))
        .limit(1);
      return rows[0] ? mapRedirectRow(rows[0]) : null;
    },

    async listRedirects() {
      const rows = await db.select().from(tables.redirects).orderBy(asc(tables.redirects.fromPath));
      return rows.map((r: Record<string, unknown>) => mapRedirectRow(r));
    },

    async deleteRedirect(id) {
      const deleted = await db
        .delete(tables.redirects)
        .where(eq(tables.redirects.id, id))
        .returning({ id: tables.redirects.id });
      return deleted.length > 0;
    },
  };
}

export function createDrizzlePgAdapter(db: AnyDrizzleDb, tables: GalleyPgTables): DatabaseAdapter {
  return buildDrizzleAdapter(db, tables, false);
}

export function createDrizzleSqliteAdapter(
  db: AnyDrizzleDb,
  tables: GalleySqliteTables,
): DatabaseAdapter {
  return buildDrizzleAdapter(db, tables, true);
}
