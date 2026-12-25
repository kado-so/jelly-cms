import type {
  CheckRunRecord,
  EntryRecord,
  EntryVersionRecord,
  MediaAssetRecord,
  RedirectRecord,
  RefRecord,
  ReleaseRecord,
  ReviewNoteRecord,
} from "../core/types.js";
import type { DatabaseAdapter, ListEntriesFilter, ListEntriesResult } from "./adapter.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isLiveEntry(entry: EntryRecord, nowIso: string): boolean {
  if (entry.liveVersion === null || entry.publishedData === null) return false;
  if (entry.status !== "published" && entry.status !== "scheduled") return false;
  if (!entry.publishedAt) return false;
  return entry.publishedAt <= nowIso;
}

/**
 * Full in-memory DatabaseAdapter for tests, prototypes, and ephemeral demos.
 */
export function createMemoryDatabaseAdapter(): DatabaseAdapter {
  const entries = new Map<string, EntryRecord>();
  const versions = new Map<string, EntryVersionRecord[]>();
  const refs = new Map<string, RefRecord[]>();
  const media = new Map<string, MediaAssetRecord>();
  const checkRuns = new Map<string, CheckRunRecord>();
  const reviewNotes = new Map<string, ReviewNoteRecord>();
  const releases = new Map<string, ReleaseRecord>();
  const redirects = new Map<string, RedirectRecord>();

  return {
    async getEntryById(id) {
      const found = entries.get(id);
      return found ? clone(found) : null;
    },

    async getEntryBySlug(collection, slug) {
      for (const entry of entries.values()) {
        if (entry.collection === collection && entry.slug === slug) {
          return clone(entry);
        }
      }
      return null;
    },

    async getEntryByPath(path) {
      for (const entry of entries.values()) {
        if (entry.path === path) return clone(entry);
      }
      return null;
    },

    async listEntries(filter: ListEntriesFilter = {}): Promise<ListEntriesResult> {
      const nowIso = filter.nowIso ?? new Date().toISOString();
      let list = [...entries.values()];

      if (filter.collection) {
        list = list.filter((e) => e.collection === filter.collection);
      }
      if (filter.kind) {
        list = list.filter((e) => e.kind === filter.kind);
      }
      if (filter.publishedOnly) {
        list = list.filter((e) => isLiveEntry(e, nowIso));
      } else if (filter.status) {
        list = list.filter((e) => e.status === filter.status);
      }
      if (filter.query?.trim()) {
        const q = filter.query.trim().toLowerCase();
        list = list.filter((e) => {
          const hay = JSON.stringify({
            slug: e.slug,
            path: e.path,
            data: filter.publishedOnly ? e.publishedData : e.draftData,
          }).toLowerCase();
          return hay.includes(q);
        });
      }

      list.sort((a, b) => {
        const aKey = filter.publishedOnly ? (a.publishedAt ?? a.updatedAt) : a.updatedAt;
        const bKey = filter.publishedOnly ? (b.publishedAt ?? b.updatedAt) : b.updatedAt;
        return bKey.localeCompare(aKey);
      });

      const total = list.length;
      const offset = Math.max(0, filter.offset ?? 0);
      const limit = Math.min(Math.max(1, filter.limit ?? 50), 200);
      return {
        items: list.slice(offset, offset + limit).map(clone),
        total,
      };
    },

    async insertEntry(entry) {
      entries.set(entry.id, clone(entry));
      return clone(entry);
    },

    async updateEntryCas(entry, expectedDraftVersion) {
      const current = entries.get(entry.id);
      if (!current || current.draftVersion !== expectedDraftVersion) {
        return null;
      }
      entries.set(entry.id, clone(entry));
      return clone(entry);
    },

    async deleteEntry(id) {
      const existed = entries.delete(id);
      versions.delete(id);
      refs.delete(`${id}:draft`);
      refs.delete(`${id}:published`);
      for (const [k, v] of checkRuns) {
        if (v.entryId === id) checkRuns.delete(k);
      }
      for (const [k, v] of reviewNotes) {
        if (v.entryId === id) reviewNotes.delete(k);
      }
      return existed;
    },

    async getNextScheduledPublishAt(nowIso) {
      let earliest: string | null = null;
      for (const entry of entries.values()) {
        if (
          entry.liveVersion !== null &&
          entry.publishedData !== null &&
          entry.publishedAt &&
          entry.publishedAt > nowIso &&
          (entry.status === "published" || entry.status === "scheduled")
        ) {
          if (!earliest || entry.publishedAt < earliest) {
            earliest = entry.publishedAt;
          }
        }
      }
      return earliest;
    },

    async insertVersion(version) {
      const arr = versions.get(version.entryId) ?? [];
      arr.push(clone(version));
      versions.set(version.entryId, arr);
      return clone(version);
    },

    async listVersions(entryId, limit = 50) {
      const arr = versions.get(entryId) ?? [];
      return [...arr]
        .sort((a, b) => b.version - a.version)
        .slice(0, limit)
        .map(clone);
    },

    async getVersion(entryId, version) {
      const arr = versions.get(entryId) ?? [];
      const found = arr.find((v) => v.version === version);
      return found ? clone(found) : null;
    },

    async replaceRefs(sourceEntryId, scope, newRefs) {
      refs.set(`${sourceEntryId}:${scope}`, newRefs.map(clone));
    },

    async listRefsFrom(sourceEntryId, scope) {
      if (scope) {
        return (refs.get(`${sourceEntryId}:${scope}`) ?? []).map(clone);
      }
      return [
        ...(refs.get(`${sourceEntryId}:draft`) ?? []),
        ...(refs.get(`${sourceEntryId}:published`) ?? []),
      ].map(clone);
    },

    async listRefsTo(refKind, targetId, scope) {
      const out: RefRecord[] = [];
      for (const list of refs.values()) {
        for (const r of list) {
          if (r.refKind !== refKind || r.targetId !== targetId) continue;
          if (scope && r.scope !== scope) continue;
          out.push(clone(r));
        }
      }
      return out;
    },

    async isMediaPubliclyReferenced(mediaId, nowIso) {
      for (const [key, list] of refs) {
        if (!key.endsWith(":published")) continue;
        const entryId = key.slice(0, -":published".length);
        const entry = entries.get(entryId);
        if (!entry || !isLiveEntry(entry, nowIso)) continue;
        if (list.some((r) => r.refKind === "media" && r.targetId === mediaId)) {
          return true;
        }
      }
      return false;
    },

    async getMediaById(id) {
      const found = media.get(id);
      return found ? clone(found) : null;
    },

    async getMediaBySha256(sha256) {
      for (const asset of media.values()) {
        if (asset.sha256 === sha256) return clone(asset);
      }
      return null;
    },

    async listMedia(options = {}) {
      const list = [...media.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const offset = Math.max(0, options.offset ?? 0);
      const limit = Math.min(Math.max(1, options.limit ?? 50), 200);
      return {
        items: list.slice(offset, offset + limit).map(clone),
        total: list.length,
      };
    },

    async insertMedia(asset) {
      media.set(asset.id, clone(asset));
      return clone(asset);
    },

    async deleteMedia(id) {
      return media.delete(id);
    },

    async upsertCheckRun(run) {
      const key = `${run.entryId}:${run.version}:${run.checkName}`;
      checkRuns.set(key, clone(run));
      return clone(run);
    },

    async listCheckRuns(entryId, version) {
      const out: CheckRunRecord[] = [];
      for (const run of checkRuns.values()) {
        if (run.entryId !== entryId) continue;
        if (version !== undefined && run.version !== version) continue;
        out.push(clone(run));
      }
      return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async insertReviewNote(note) {
      reviewNotes.set(note.id, clone(note));
      return clone(note);
    },

    async listReviewNotes(entryId, options = {}) {
      const out: ReviewNoteRecord[] = [];
      for (const note of reviewNotes.values()) {
        if (note.entryId !== entryId) continue;
        if (options.status && note.status !== options.status) continue;
        out.push(clone(note));
      }
      return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async resolveReviewNote(noteId, resolvedBy, resolvedAt) {
      const existing = reviewNotes.get(noteId);
      if (!existing) return null;
      const updated: ReviewNoteRecord = {
        ...existing,
        status: "resolved",
        resolvedBy,
        resolvedAt,
      };
      reviewNotes.set(noteId, updated);
      return clone(updated);
    },

    async insertRelease(release) {
      releases.set(release.id, clone(release));
      return clone(release);
    },

    async getReleaseById(id) {
      const found = releases.get(id);
      return found ? clone(found) : null;
    },

    async listReleases() {
      return [...releases.values()]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(clone);
    },

    async updateRelease(release) {
      releases.set(release.id, clone(release));
      return clone(release);
    },

    async upsertRedirect(redirect) {
      for (const [k, existing] of redirects) {
        if (existing.fromPath === redirect.fromPath) {
          redirects.delete(k);
        }
      }
      redirects.set(redirect.id, clone(redirect));
      return clone(redirect);
    },

    async getRedirectByFromPath(fromPath) {
      for (const r of redirects.values()) {
        if (r.fromPath === fromPath) return clone(r);
      }
      return null;
    },

    async listRedirects() {
      return [...redirects.values()]
        .sort((a, b) => a.fromPath.localeCompare(b.fromPath))
        .map(clone);
    },

    async deleteRedirect(id) {
      return redirects.delete(id);
    },
  };
}
