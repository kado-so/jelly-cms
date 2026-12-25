import {
  contentHash,
  createPreviewToken,
  newId,
  signWebhookPayload,
  verifyPreviewToken,
} from "../core/crypto.js";
import { diffEntryData, type EntryDiff } from "../core/diff.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PublishGateError,
  ValidationError,
} from "../core/errors.js";
import { analyzeMarkdown } from "../core/markdown.js";
import {
  describeSchemaForAgents,
  validateWithSchema,
  type AnyContentDefinition,
  type ResolvedGalleySchema,
} from "../core/schema.js";
import {
  actorHasScope,
  type Actor,
  type BlockInstance,
  type CheckAnnotation,
  type CheckRunRecord,
  type CheckSource,
  type CheckStatus,
  type EntryRecord,
  type EntryVersionRecord,
  type GalleyScope,
  type InvalidationEvent,
  type MediaAssetRecord,
  type RedirectRecord,
  type RefRecord,
  type ReleaseItem,
  type ReleaseRecord,
  type ReviewNoteRecord,
  type SeoMetadata,
} from "../core/types.js";
import type { DatabaseAdapter, ListEntriesFilter } from "../db/adapter.js";
import { renderOgCardPng, type OgCardRenderOptions } from "../media/og-card.js";
import {
  optimizeAndStoreImage,
  type ImageOptimizationOptions,
  type IngestImageInput,
} from "../media/optimizer.js";
import type { StorageAdapter } from "../storage/types.js";
import { evaluatePublishGate, type PublishGateEvaluation } from "./checks.js";

export interface WebhookTarget {
  readonly url: string;
  readonly secret: string;
  readonly events?: readonly (
    | "draft.saved"
    | "review.requested"
    | "entry.published"
    | "entry.unpublished"
    | "entry.rolled_back"
    | "release.published"
    | "redirect.changed"
  )[];
}

export interface AuthoringOptions {
  readonly schema: ResolvedGalleySchema;
  readonly db: DatabaseAdapter;
  readonly storage: StorageAdapter;
  /** Secret key (>= 16 chars) used to sign private preview tokens and revalidation webhooks. */
  readonly secret: string;
  /** Base URL of the Authoring plane (used for generating preview URLs). Default: "". */
  readonly authoringBaseUrl?: string;
  /** Base path where GalleyCMS authoring is mounted (default: "/galley"). */
  readonly basePath?: string;
  /** Image optimization settings (WASM pipeline). */
  readonly imageOptions?: ImageOptimizationOptions;
  /** Programmatic OG card rendering options (custom templates / fonts). */
  readonly ogCardOptions?: OgCardRenderOptions;
  /** Optional in-process callback invoked whenever live published content changes (for Direct DB delivery caching). */
  readonly onInvalidate?: (event: InvalidationEvent) => void | Promise<void>;
  /** Optional signed webhook targets (for HTTP Delivery cache revalidation or external CI check runners). */
  readonly webhooks?: readonly WebhookTarget[];
  /** Optional fetch implementation override (for testing webhooks). */
  readonly fetch?: typeof globalThis.fetch;
}

export interface SaveDraftInput {
  readonly collection: string;
  readonly id?: string;
  readonly expectedVersion?: number;
  readonly data: Record<string, unknown>;
  readonly message?: string;
}

export interface MarkdownSearchReplaceEdit {
  readonly field: string;
  readonly search: string;
  readonly replace: string;
  readonly replaceAll?: boolean;
}

export type BlockPatchOp =
  | { readonly op: "insert"; readonly index?: number; readonly block: BlockInstance }
  | { readonly op: "update"; readonly blockId: string; readonly patch: Record<string, unknown> }
  | { readonly op: "remove"; readonly blockId: string }
  | { readonly op: "move"; readonly blockId: string; readonly toIndex: number };

export interface PatchDraftInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly setFields?: Record<string, unknown>;
  readonly markdownEdits?: readonly MarkdownSearchReplaceEdit[];
  readonly blockOps?: readonly BlockPatchOp[];
  readonly message?: string;
}

export interface PublishInput {
  readonly id: string;
  readonly expectedVersion?: number;
  readonly publishedAt?: string;
  readonly message?: string;
  readonly overrideReason?: string;
  readonly autoRedirect?: boolean;
}

export interface SubmitCheckInput {
  readonly entryId: string;
  readonly version?: number;
  readonly checkName: string;
  readonly source?: CheckSource;
  readonly status: CheckStatus;
  readonly summary: string;
  readonly annotations?: readonly CheckAnnotation[];
}

export interface GenerateOgCardInput {
  readonly entryId?: string;
  readonly title?: string;
  readonly subtitle?: string;
  readonly eyebrow?: string;
  readonly author?: string;
  readonly date?: string;
  readonly template?: string;
  readonly accentColor?: string;
  readonly attachToEntry?: boolean;
  readonly expectedVersion?: number;
}

function assertScope(actor: Actor, scope: GalleyScope): void {
  if (!actorHasScope(actor, scope)) {
    throw new ForbiddenError(`Actor "${actor.id}" lacks required scope "${scope}".`);
  }
}

function normalizePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return `/${trimmed}`;
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : "/";
}

function deriveEntrySlugAndPath(
  def: AnyContentDefinition,
  data: Record<string, unknown>,
): { readonly slug: string; readonly path: string | null } {
  if (def.kind === "single") {
    return { slug: def.name, path: null };
  }
  const rawSlug = data[def.slugField];
  if (typeof rawSlug !== "string" || !rawSlug.trim()) {
    throw new ValidationError(`Field "${def.slugField}" must be a non-empty string.`);
  }
  const slug = rawSlug.trim();

  if (def.kind === "page") {
    const rawPath = data[def.pathField];
    if (typeof rawPath !== "string" || !rawPath.trim()) {
      throw new ValidationError(`Page field "${def.pathField}" must be a non-empty URL path.`);
    }
    return { slug, path: normalizePath(rawPath) };
  }

  const path = def.pathPrefix
    ? normalizePath(`${def.pathPrefix.replace(/\/+$/, "")}/${slug}`)
    : null;
  return { slug, path };
}

function extractRefsFromData(
  entryId: string,
  def: AnyContentDefinition,
  data: Record<string, unknown>,
  scope: "draft" | "published",
): RefRecord[] {
  const out: RefRecord[] = [];
  const seen = new Set<string>();

  const pushRef = (
    fieldPath: string,
    refKind: "entry" | "media",
    targetId: string,
    targetCollection: string | null,
  ) => {
    const idTrim = targetId.trim();
    if (!idTrim) return;
    const dedupKey = `${fieldPath}:${refKind}:${targetCollection ?? ""}:${idTrim}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    out.push({
      id: newId(),
      sourceEntryId: entryId,
      fieldPath,
      refKind,
      targetCollection,
      targetId: idTrim,
      scope,
    });
  };

  const scanRefValue = (
    val: unknown,
    fieldPath: string,
    refKind: "entry" | "media",
    targetCollection: string | null,
  ) => {
    if (typeof val === "string") {
      pushRef(fieldPath, refKind, val, targetCollection);
    } else if (Array.isArray(val)) {
      val.forEach((item, idx) => {
        if (typeof item === "string") {
          pushRef(`${fieldPath}[${idx}]`, refKind, item, targetCollection);
        }
      });
    }
  };

  for (const [field, targetCol] of Object.entries(def.refFields ?? {})) {
    scanRefValue(data[field], field, "entry", targetCol);
  }
  for (const field of def.mediaFields ?? []) {
    scanRefValue(data[field], field, "media", null);
  }
  for (const field of def.markdownFields ?? []) {
    const val = data[field];
    if (typeof val === "string") {
      const analysis = analyzeMarkdown(val);
      for (const mediaId of analysis.mediaIds) {
        pushRef(field, "media", mediaId, null);
      }
    }
  }

  // SEO OG image reference
  const seoField = def.kind !== "single" ? (def.seoField ?? "seo") : undefined;
  if (seoField) {
    const seo = data[seoField] as SeoMetadata | undefined;
    if (seo && typeof seo.ogImageId === "string" && seo.ogImageId.trim()) {
      pushRef(`${seoField}.ogImageId`, "media", seo.ogImageId, null);
    }
  }

  // Page builder blocks
  if (def.kind === "page" && def.blocksField && def.blocks) {
    const blocks = data[def.blocksField];
    if (Array.isArray(blocks)) {
      blocks.forEach((rawBlock, idx) => {
        if (!rawBlock || typeof rawBlock !== "object") return;
        const bObj = rawBlock as Record<string, unknown>;
        const bType = typeof bObj.type === "string" ? bObj.type : "";
        const bDef = def.blocks?.[bType];
        if (!bDef) return;
        for (const [field, targetCol] of Object.entries(bDef.refFields ?? {})) {
          scanRefValue(bObj[field], `${def.blocksField}[${idx}].${field}`, "entry", targetCol);
        }
        for (const field of bDef.mediaFields ?? []) {
          scanRefValue(bObj[field], `${def.blocksField}[${idx}].${field}`, "media", null);
        }
        for (const field of bDef.markdownFields ?? []) {
          const val = bObj[field];
          if (typeof val === "string") {
            for (const mediaId of analyzeMarkdown(val).mediaIds) {
              pushRef(`${def.blocksField}[${idx}].${field}`, "media", mediaId, null);
            }
          }
        }
      });
    }
  }

  return out;
}

export class AuthoringEngine {
  readonly schema: ResolvedGalleySchema;
  readonly db: DatabaseAdapter;
  readonly storage: StorageAdapter;
  readonly secret: string;
  readonly authoringBaseUrl: string;
  readonly basePath: string;
  private readonly imageOptions: ImageOptimizationOptions;
  private readonly ogCardOptions?: OgCardRenderOptions;
  private readonly onInvalidate?: (event: InvalidationEvent) => void | Promise<void>;
  private readonly webhooks: readonly WebhookTarget[];
  private readonly fetchFn: typeof globalThis.fetch;

  constructor(options: AuthoringOptions) {
    if (!options.secret || options.secret.length < 16) {
      throw new ValidationError("GalleyCMS authoring requires a secret of at least 16 characters.");
    }
    this.schema = options.schema;
    this.db = options.db;
    this.storage = options.storage;
    this.secret = options.secret;
    this.authoringBaseUrl = (options.authoringBaseUrl ?? "").replace(/\/+$/, "");
    this.basePath = `/${(options.basePath ?? "/galley").replace(/^\/+|\/+$/g, "")}`;
    this.imageOptions = options.imageOptions ?? {};
    this.ogCardOptions = options.ogCardOptions;
    this.onInvalidate = options.onInvalidate;
    this.webhooks = options.webhooks ?? [];
    this.fetchFn = options.fetch ?? globalThis.fetch;
  }

  getDefinition(name: string): AnyContentDefinition {
    const def = this.schema.definitions.get(name);
    if (!def) {
      throw new NotFoundError(`Content definition "${name}" does not exist.`);
    }
    return def;
  }

  describeSchema(): Record<string, unknown> {
    return describeSchemaForAgents(this.schema);
  }

  async listEntries(actor: Actor, filter?: ListEntriesFilter) {
    assertScope(actor, "read");
    return this.db.listEntries(filter);
  }

  async getEntry(
    actor: Actor,
    id: string,
    options?: { readonly includeRefs?: boolean; readonly includeChecks?: boolean },
  ) {
    assertScope(actor, "read");
    const entry = await this.db.getEntryById(id);
    if (!entry) throw new NotFoundError(`Entry "${id}" not found.`);
    const def = this.getDefinition(entry.collection);
    const [refs, checkRuns, reviewNotes] = await Promise.all([
      options?.includeRefs ? this.db.listRefsFrom(id) : Promise.resolve(undefined),
      options?.includeChecks ? this.db.listCheckRuns(id) : Promise.resolve(undefined),
      options?.includeChecks ? this.db.listReviewNotes(id) : Promise.resolve(undefined),
    ]);
    const gate =
      checkRuns && reviewNotes
        ? evaluatePublishGate(entry, def, this.schema, checkRuns, reviewNotes)
        : undefined;
    return { entry, refs, checkRuns, reviewNotes, publishGate: gate };
  }

  async getEntryBySlug(actor: Actor, collection: string, slug: string) {
    assertScope(actor, "read");
    const entry = await this.db.getEntryBySlug(collection, slug);
    if (!entry) throw new NotFoundError(`Entry "${collection}/${slug}" not found.`);
    return entry;
  }

  private async validateEntryData(
    def: AnyContentDefinition,
    rawData: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const validated = await validateWithSchema(def.schema, rawData, def.name);

    // Validate page builder blocks individually and ensure every block has a stable id
    if (def.kind === "page" && def.blocksField && def.blocks) {
      const blocksVal = validated[def.blocksField];
      if (Array.isArray(blocksVal)) {
        const normalizedBlocks: BlockInstance[] = [];
        for (let i = 0; i < blocksVal.length; i++) {
          const rawBlock = blocksVal[i];
          if (!rawBlock || typeof rawBlock !== "object") {
            throw new ValidationError(`Block at index ${i} must be an object.`);
          }
          const bObj = rawBlock as Record<string, unknown>;
          const bType = typeof bObj.type === "string" ? bObj.type : "";
          const bDef = def.blocks[bType];
          if (!bDef) {
            throw new ValidationError(
              `Unknown block type "${bType}" at index ${i} in template "${def.name}". Allowed: ${Object.keys(def.blocks).join(", ")}.`,
            );
          }
          const validBlock = await validateWithSchema(
            bDef.schema,
            bObj,
            `${def.blocksField}[${i}] (${bType})`,
          );
          normalizedBlocks.push({
            ...validBlock,
            type: bType,
            id: typeof bObj.id === "string" && bObj.id.trim() ? bObj.id.trim() : newId(),
          });
        }
        return { ...validated, [def.blocksField]: normalizedBlocks };
      }
    }

    return validated;
  }

  async saveDraft(
    actor: Actor,
    input: SaveDraftInput,
  ): Promise<{
    readonly entry: EntryRecord;
    readonly checks: readonly CheckRunRecord[];
  }> {
    assertScope(actor, "draft:write");
    const def = this.getDefinition(input.collection);
    const data = await this.validateEntryData(def, input.data);
    const { slug, path } = deriveEntrySlugAndPath(def, data);
    const hash = contentHash(data);
    const nowIso = new Date().toISOString();

    let existing: EntryRecord | null = null;
    if (input.id) {
      existing = await this.db.getEntryById(input.id);
      if (!existing) throw new NotFoundError(`Entry "${input.id}" not found.`);
      if (existing.collection !== def.name) {
        throw new ValidationError(
          `Entry "${input.id}" belongs to collection "${existing.collection}", not "${def.name}".`,
        );
      }
      if (input.expectedVersion === undefined) {
        throw new ValidationError("expectedVersion is required when updating an existing entry.");
      }
    } else if (def.kind === "single") {
      existing = await this.db.getEntryBySlug(def.name, def.name);
      if (existing && input.expectedVersion === undefined) {
        throw new ValidationError(
          `Single "${def.name}" already exists (v${existing.draftVersion}). Pass expectedVersion to update it.`,
        );
      }
    }

    // Uniqueness checks for slug & path
    const slugConflict = await this.db.getEntryBySlug(def.name, slug);
    if (slugConflict && (!existing || slugConflict.id !== existing.id)) {
      throw new ConflictError(`Slug "${slug}" already exists in "${def.name}".`, {
        existingId: slugConflict.id,
      });
    }
    if (path) {
      const pathConflict = await this.db.getEntryByPath(path);
      if (pathConflict && (!existing || pathConflict.id !== existing.id)) {
        throw new ConflictError(`Path "${path}" is already used by entry "${pathConflict.id}".`, {
          existingId: pathConflict.id,
        });
      }
    }

    let saved: EntryRecord;
    if (existing) {
      const nextVersion = existing.draftVersion + 1;
      const candidate: EntryRecord = {
        ...existing,
        slug,
        path,
        draftVersion: nextVersion,
        draftData: data,
        draftHash: hash,
        updatedAt: nowIso,
        updatedBy: actor.id,
      };
      const updated = await this.db.updateEntryCas(candidate, input.expectedVersion!);
      if (!updated) {
        const latest = await this.db.getEntryById(existing.id);
        throw new ConflictError(
          `Version conflict on entry "${existing.id}": expected v${input.expectedVersion}, current is v${latest?.draftVersion ?? "unknown"}. Fetch latest before saving.`,
          { currentVersion: latest?.draftVersion ?? null },
        );
      }
      saved = updated;
    } else {
      const entryId = newId();
      const created: EntryRecord = {
        id: entryId,
        collection: def.name,
        kind: def.kind,
        template: def.kind === "page" ? def.name : null,
        slug,
        path,
        status: "draft",
        draftVersion: 1,
        liveVersion: null,
        draftData: data,
        publishedData: null,
        draftHash: hash,
        publishedHash: null,
        publishedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        createdBy: actor.id,
        updatedBy: actor.id,
      };
      saved = await this.db.insertEntry(created);
    }

    await this.db.insertVersion({
      id: newId(),
      entryId: saved.id,
      version: saved.draftVersion,
      kind: "draft_save",
      data: saved.draftData,
      contentHash: saved.draftHash,
      message: input.message ?? null,
      actorId: actor.id,
      actorName: actor.name,
      actorKind: actor.kind,
      createdAt: nowIso,
    });

    const draftRefs = extractRefsFromData(saved.id, def, saved.draftData, "draft");
    await this.db.replaceRefs(saved.id, "draft", draftRefs);

    const checks = await this.runDeterministicChecksInternal(actor, saved, def);
    await this.emitWebhook("draft.saved", {
      entryId: saved.id,
      collection: saved.collection,
      version: saved.draftVersion,
      contentHash: saved.draftHash,
    });

    return { entry: saved, checks };
  }

  /**
   * Token-efficient partial update: field updates, exact search/replace on Markdown fields,
   * and structured block operations for marketing page templates.
   */
  async patchDraft(
    actor: Actor,
    input: PatchDraftInput,
  ): Promise<{
    readonly entry: EntryRecord;
    readonly checks: readonly CheckRunRecord[];
    readonly diff: EntryDiff;
  }> {
    assertScope(actor, "draft:write");
    const existing = await this.db.getEntryById(input.id);
    if (!existing) throw new NotFoundError(`Entry "${input.id}" not found.`);
    if (existing.draftVersion !== input.expectedVersion) {
      throw new ConflictError(
        `Version conflict on entry "${input.id}": expected v${input.expectedVersion}, current is v${existing.draftVersion}.`,
        { currentVersion: existing.draftVersion },
      );
    }

    const def = this.getDefinition(existing.collection);
    const nextData: Record<string, unknown> = structuredClone(existing.draftData);

    // 1. Shallow field updates
    if (input.setFields) {
      for (const [k, v] of Object.entries(input.setFields)) {
        nextData[k] = v;
      }
    }

    // 2. Exact search/replace edits on Markdown/string fields
    for (const edit of input.markdownEdits ?? []) {
      const current = nextData[edit.field];
      if (typeof current !== "string") {
        throw new ValidationError(`Field "${edit.field}" is not a string and cannot be patched.`);
      }
      if (!edit.search) {
        throw new ValidationError(`markdownEdits.search on "${edit.field}" cannot be empty.`);
      }
      const occurrences = current.split(edit.search).length - 1;
      if (occurrences === 0) {
        throw new ValidationError(
          `Search string not found in field "${edit.field}". Fetch latest draft to verify exact text.`,
        );
      }
      if (occurrences > 1 && !edit.replaceAll) {
        throw new ValidationError(
          `Search string matched ${occurrences} times in "${edit.field}". Provide more surrounding context or set replaceAll: true.`,
        );
      }
      nextData[edit.field] = edit.replaceAll
        ? current.replaceAll(edit.search, edit.replace)
        : current.replace(edit.search, edit.replace);
    }

    // 3. Structured block operations (page templates)
    if (input.blockOps && input.blockOps.length > 0) {
      if (def.kind !== "page" || !def.blocksField) {
        throw new ValidationError(`Entry "${input.id}" is not a block-based page template.`);
      }
      const blocks = Array.isArray(nextData[def.blocksField])
        ? [...(nextData[def.blocksField] as BlockInstance[])]
        : [];

      for (const op of input.blockOps) {
        if (op.op === "insert") {
          const withId: BlockInstance = { ...op.block, id: op.block.id ?? newId() };
          const idx =
            op.index !== undefined ? Math.max(0, Math.min(blocks.length, op.index)) : blocks.length;
          blocks.splice(idx, 0, withId);
        } else if (op.op === "update") {
          const idx = blocks.findIndex((b) => b.id === op.blockId);
          if (idx === -1) throw new NotFoundError(`Block "${op.blockId}" not found.`);
          blocks[idx] = { ...blocks[idx]!, ...op.patch, id: blocks[idx]!.id };
        } else if (op.op === "remove") {
          const idx = blocks.findIndex((b) => b.id === op.blockId);
          if (idx === -1) throw new NotFoundError(`Block "${op.blockId}" not found.`);
          blocks.splice(idx, 1);
        } else if (op.op === "move") {
          const idx = blocks.findIndex((b) => b.id === op.blockId);
          if (idx === -1) throw new NotFoundError(`Block "${op.blockId}" not found.`);
          const [moved] = blocks.splice(idx, 1);
          const targetIdx = Math.max(0, Math.min(blocks.length, op.toIndex));
          blocks.splice(targetIdx, 0, moved!);
        }
      }
      nextData[def.blocksField] = blocks;
    }

    const { entry, checks } = await this.saveDraft(actor, {
      collection: existing.collection,
      id: existing.id,
      expectedVersion: input.expectedVersion,
      data: nextData,
      message: input.message ?? "Patched draft",
    });

    const diff = diffEntryData(existing.draftData, entry.draftData, {
      markdownFields: def.markdownFields,
      blocksField: def.kind === "page" ? def.blocksField : undefined,
    });

    return { entry, checks, diff };
  }

  async diffEntry(
    actor: Actor,
    id: string,
    options?: { readonly fromVersion?: number; readonly toVersion?: number },
  ): Promise<{
    readonly fromLabel: string;
    readonly toLabel: string;
    readonly diff: EntryDiff;
  }> {
    assertScope(actor, "read");
    const entry = await this.db.getEntryById(id);
    if (!entry) throw new NotFoundError(`Entry "${id}" not found.`);
    const def = this.getDefinition(entry.collection);

    let beforeData: Record<string, unknown> | null = entry.publishedData;
    let afterData: Record<string, unknown> = entry.draftData;
    let fromLabel = entry.liveVersion !== null ? `live (v${entry.liveVersion})` : "empty";
    let toLabel = `draft (v${entry.draftVersion})`;

    if (options?.fromVersion !== undefined) {
      const v = await this.db.getVersion(id, options.fromVersion);
      if (!v) throw new NotFoundError(`Version v${options.fromVersion} not found.`);
      beforeData = v.data;
      fromLabel = `v${v.version}`;
    }
    if (options?.toVersion !== undefined) {
      const v = await this.db.getVersion(id, options.toVersion);
      if (!v) throw new NotFoundError(`Version v${options.toVersion} not found.`);
      afterData = v.data;
      toLabel = `v${v.version}`;
    }

    const diff = diffEntryData(beforeData, afterData, {
      markdownFields: def.markdownFields,
      blocksField: def.kind === "page" ? def.blocksField : undefined,
    });
    return { fromLabel, toLabel, diff };
  }

  async listVersions(
    actor: Actor,
    entryId: string,
    limit = 50,
  ): Promise<readonly EntryVersionRecord[]> {
    assertScope(actor, "read");
    const entry = await this.db.getEntryById(entryId);
    if (!entry) throw new NotFoundError(`Entry "${entryId}" not found.`);
    return this.db.listVersions(entryId, limit);
  }

  async rollbackEntry(
    actor: Actor,
    input: {
      readonly id: string;
      readonly targetVersion: number;
      readonly target?: "draft" | "live";
      readonly message?: string;
    },
  ): Promise<EntryRecord> {
    const mode = input.target ?? "live";
    assertScope(actor, mode === "live" ? "rollback" : "draft:write");

    const entry = await this.db.getEntryById(input.id);
    if (!entry) throw new NotFoundError(`Entry "${input.id}" not found.`);
    const def = this.getDefinition(entry.collection);
    const snap = await this.db.getVersion(input.id, input.targetVersion);
    if (!snap) {
      throw new NotFoundError(`Version v${input.targetVersion} not found for entry "${input.id}".`);
    }

    const nowIso = new Date().toISOString();
    const { slug, path } = deriveEntrySlugAndPath(def, snap.data);
    const nextVersion = entry.draftVersion + 1;

    const updatedCandidate: EntryRecord =
      mode === "live"
        ? {
            ...entry,
            slug,
            path,
            status: "published",
            draftVersion: nextVersion,
            liveVersion: nextVersion,
            draftData: snap.data,
            publishedData: snap.data,
            draftHash: snap.contentHash,
            publishedHash: snap.contentHash,
            publishedAt: entry.publishedAt ?? nowIso,
            updatedAt: nowIso,
            updatedBy: actor.id,
          }
        : {
            ...entry,
            slug,
            path,
            draftVersion: nextVersion,
            draftData: snap.data,
            draftHash: snap.contentHash,
            updatedAt: nowIso,
            updatedBy: actor.id,
          };

    const updated = await this.db.updateEntryCas(updatedCandidate, entry.draftVersion);
    if (!updated) {
      throw new ConflictError("Entry changed concurrently during rollback. Retry.");
    }

    await this.db.insertVersion({
      id: newId(),
      entryId: updated.id,
      version: nextVersion,
      kind: "rollback",
      data: snap.data,
      contentHash: snap.contentHash,
      message: input.message ?? `Rollback (${mode}) to v${input.targetVersion}`,
      actorId: actor.id,
      actorName: actor.name,
      actorKind: actor.kind,
      createdAt: nowIso,
    });

    const draftRefs = extractRefsFromData(updated.id, def, updated.draftData, "draft");
    await this.db.replaceRefs(updated.id, "draft", draftRefs);

    if (mode === "live") {
      const pubRefs = extractRefsFromData(updated.id, def, updated.publishedData!, "published");
      await this.db.replaceRefs(updated.id, "published", pubRefs);
      await this.triggerInvalidation("rollback", [updated]);
    }

    return updated;
  }

  async evaluatePublishGate(actor: Actor, entryId: string): Promise<PublishGateEvaluation> {
    assertScope(actor, "read");
    const entry = await this.db.getEntryById(entryId);
    if (!entry) throw new NotFoundError(`Entry "${entryId}" not found.`);
    const def = this.getDefinition(entry.collection);
    const [runs, notes] = await Promise.all([
      this.db.listCheckRuns(entryId),
      this.db.listReviewNotes(entryId),
    ]);
    return evaluatePublishGate(entry, def, this.schema, runs, notes);
  }

  async publishEntry(actor: Actor, input: PublishInput): Promise<EntryRecord> {
    assertScope(actor, "publish");
    const entry = await this.db.getEntryById(input.id);
    if (!entry) throw new NotFoundError(`Entry "${input.id}" not found.`);
    if (input.expectedVersion !== undefined && entry.draftVersion !== input.expectedVersion) {
      throw new ConflictError(
        `Version conflict: expected v${input.expectedVersion}, current draft is v${entry.draftVersion}.`,
        { currentVersion: entry.draftVersion },
      );
    }

    const def = this.getDefinition(entry.collection);
    const policy = { ...this.schema.defaultPublishPolicy, ...def.publishPolicy };

    if (policy.requireHumanApproval && actor.kind !== "human") {
      throw new ForbiddenError(
        `Collection "${def.name}" requires human approval to publish (agent "${actor.id}" can save drafts and submit checks only).`,
      );
    }

    // Ensure deterministic checks are fresh before evaluating publish gate
    await this.runDeterministicChecksInternal(actor, entry, def);
    const [runs, notes] = await Promise.all([
      this.db.listCheckRuns(entry.id),
      this.db.listReviewNotes(entry.id),
    ]);
    const gate = evaluatePublishGate(entry, def, this.schema, runs, notes);
    if (!gate.allowed) {
      const canOverride =
        Boolean(policy.allowHumanOverride) &&
        actor.kind === "human" &&
        Boolean(input.overrideReason?.trim());
      if (!canOverride) {
        throw new PublishGateError(
          `Publish gate failed for "${entry.collection}/${entry.slug}": ${gate.reasons.join(" | ")}`,
          gate,
        );
      }
    }

    const nowIso = new Date().toISOString();
    const publishedAt = input.publishedAt ? new Date(input.publishedAt).toISOString() : nowIso;
    if (Number.isNaN(new Date(publishedAt).getTime())) {
      throw new ValidationError(`Invalid publishedAt timestamp "${input.publishedAt}".`);
    }
    const isFuture = publishedAt > nowIso;

    // Auto-create 301 redirect if a previously published path changed
    const oldPublishedPath =
      entry.liveVersion !== null && entry.publishedData
        ? deriveEntrySlugAndPath(def, entry.publishedData).path
        : null;
    if (
      input.autoRedirect !== false &&
      oldPublishedPath &&
      entry.path &&
      oldPublishedPath !== entry.path
    ) {
      await this.db.upsertRedirect({
        id: newId(),
        fromPath: oldPublishedPath,
        toPath: entry.path,
        statusCode: 301,
        entryId: entry.id,
        createdAt: nowIso,
        createdBy: actor.id,
      });
    }

    const nextVersion = entry.draftVersion + 1;
    const candidate: EntryRecord = {
      ...entry,
      status: isFuture ? "scheduled" : "published",
      draftVersion: nextVersion,
      liveVersion: nextVersion,
      publishedData: entry.draftData,
      publishedHash: entry.draftHash,
      publishedAt,
      updatedAt: nowIso,
      updatedBy: actor.id,
    };

    const updated = await this.db.updateEntryCas(candidate, entry.draftVersion);
    if (!updated) {
      throw new ConflictError("Entry modified concurrently during publish. Retry.");
    }

    await this.db.insertVersion({
      id: newId(),
      entryId: updated.id,
      version: nextVersion,
      kind: isFuture ? "schedule" : "publish",
      data: updated.publishedData!,
      contentHash: updated.publishedHash!,
      message:
        input.message ??
        (input.overrideReason
          ? `Published with override: ${input.overrideReason}`
          : isFuture
            ? `Scheduled for ${publishedAt}`
            : "Published"),
      actorId: actor.id,
      actorName: actor.name,
      actorKind: actor.kind,
      createdAt: nowIso,
    });

    // Promote check runs matching the draft hash to the published version number so history stays green
    for (const run of runs) {
      if (run.version === entry.draftVersion && run.contentHash === entry.draftHash) {
        await this.db.upsertCheckRun({
          ...run,
          id: newId(),
          version: nextVersion,
          updatedAt: nowIso,
        });
      }
    }

    const pubRefs = extractRefsFromData(updated.id, def, updated.publishedData!, "published");
    await this.db.replaceRefs(updated.id, "published", pubRefs);

    await this.triggerInvalidation("publish", [updated]);
    return updated;
  }

  async unpublishEntry(actor: Actor, id: string, message?: string): Promise<EntryRecord> {
    assertScope(actor, "publish");
    const entry = await this.db.getEntryById(id);
    if (!entry) throw new NotFoundError(`Entry "${id}" not found.`);

    const nowIso = new Date().toISOString();
    const nextVersion = entry.draftVersion + 1;
    const candidate: EntryRecord = {
      ...entry,
      status: "draft",
      draftVersion: nextVersion,
      liveVersion: null,
      publishedData: null,
      publishedHash: null,
      publishedAt: null,
      updatedAt: nowIso,
      updatedBy: actor.id,
    };
    const updated = await this.db.updateEntryCas(candidate, entry.draftVersion);
    if (!updated) {
      throw new ConflictError("Entry modified concurrently during unpublish. Retry.");
    }

    await this.db.insertVersion({
      id: newId(),
      entryId: updated.id,
      version: nextVersion,
      kind: "unpublish",
      data: updated.draftData,
      contentHash: updated.draftHash,
      message: message ?? "Unpublished",
      actorId: actor.id,
      actorName: actor.name,
      actorKind: actor.kind,
      createdAt: nowIso,
    });

    await this.db.replaceRefs(updated.id, "published", []);
    await this.triggerInvalidation("unpublish", [updated]);
    return updated;
  }

  // --- CI Check Runs & Zero-API-Key Agent Reviews ---

  private async runDeterministicChecksInternal(
    actor: Actor,
    entry: EntryRecord,
    def: AnyContentDefinition,
  ): Promise<readonly CheckRunRecord[]> {
    const rules = [...this.schema.defaultDeterministicChecks, ...(def.deterministicChecks ?? [])];
    if (rules.length === 0) return [];

    const nowIso = new Date().toISOString();
    const [publishedList, redirectList] = await Promise.all([
      this.db.listEntries({ publishedOnly: true, nowIso, limit: 200 }),
      this.db.listRedirects(),
    ]);
    const allPublishedPaths = new Set<string>();
    for (const item of publishedList.items) {
      if (item.path) allPublishedPaths.add(item.path);
    }
    for (const red of redirectList) {
      allPublishedPaths.add(red.fromPath);
    }

    const savedRuns: CheckRunRecord[] = [];
    for (const rule of rules) {
      const annotations = await rule.run({
        entry,
        data: entry.draftData,
        collection: def,
        allPublishedPaths,
      });
      const hasError = annotations.some((a) => a.severity === "error");
      const hasWarning = annotations.some((a) => a.severity === "warning");
      const status: CheckStatus = hasError ? "fail" : hasWarning ? "warn" : "pass";
      const summary =
        annotations.length === 0
          ? "Passed"
          : `${annotations.filter((a) => a.severity === "error").length} error(s), ${annotations.filter((a) => a.severity === "warning").length} warning(s)`;

      const run = await this.db.upsertCheckRun({
        id: newId(),
        entryId: entry.id,
        version: entry.draftVersion,
        contentHash: entry.draftHash,
        checkName: rule.name,
        source: "deterministic",
        status,
        summary,
        annotations,
        actorId: actor.id,
        actorName: actor.name,
        actorKind: "system",
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      savedRuns.push(run);
    }

    return savedRuns;
  }

  async runDeterministicChecks(actor: Actor, entryId: string): Promise<readonly CheckRunRecord[]> {
    assertScope(actor, "read");
    const entry = await this.db.getEntryById(entryId);
    if (!entry) throw new NotFoundError(`Entry "${entryId}" not found.`);
    const def = this.getDefinition(entry.collection);
    return this.runDeterministicChecksInternal(actor, entry, def);
  }

  /**
   * Returns all configured agent check rubrics + current draft snapshot + open review notes
   * so any BYO coding agent (Claude Code, Codex, Cursor, Antigravity) can perform CI reviews
   * with zero LLM API key configured in GalleyCMS.
   */
  async getCheckRubrics(actor: Actor, entryId: string) {
    assertScope(actor, "read");
    const entry = await this.db.getEntryById(entryId);
    if (!entry) throw new NotFoundError(`Entry "${entryId}" not found.`);
    const def = this.getDefinition(entry.collection);
    const [runs, openNotes] = await Promise.all([
      this.db.listCheckRuns(entryId),
      this.db.listReviewNotes(entryId, { status: "open" }),
    ]);
    const rubrics = [...this.schema.defaultAgentChecks, ...(def.agentChecks ?? [])];
    const gate = evaluatePublishGate(entry, def, this.schema, runs, openNotes);

    return {
      entryId: entry.id,
      collection: entry.collection,
      version: entry.draftVersion,
      contentHash: entry.draftHash,
      draftData: entry.draftData,
      rubrics,
      openReviewNotes: openNotes,
      currentChecks: gate.checks,
    };
  }

  async submitCheckRun(actor: Actor, input: SubmitCheckInput): Promise<CheckRunRecord> {
    assertScope(actor, "check:submit");
    const entry = await this.db.getEntryById(input.entryId);
    if (!entry) throw new NotFoundError(`Entry "${input.entryId}" not found.`);

    const targetVersion = input.version ?? entry.draftVersion;
    const versionSnap =
      targetVersion === entry.draftVersion
        ? { version: entry.draftVersion, contentHash: entry.draftHash }
        : await this.db.getVersion(entry.id, targetVersion);
    if (!versionSnap) {
      throw new NotFoundError(`Version v${targetVersion} not found for entry "${entry.id}".`);
    }

    const nowIso = new Date().toISOString();
    return this.db.upsertCheckRun({
      id: newId(),
      entryId: entry.id,
      version: versionSnap.version,
      contentHash: versionSnap.contentHash,
      checkName: input.checkName.trim(),
      source: input.source ?? (actor.kind === "agent" ? "agent" : "human"),
      status: input.status,
      summary: input.summary.trim(),
      annotations: input.annotations ?? [],
      actorId: actor.id,
      actorName: actor.name,
      actorKind: actor.kind,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  async listCheckRuns(actor: Actor, entryId: string, version?: number) {
    assertScope(actor, "read");
    return this.db.listCheckRuns(entryId, version);
  }

  // --- Human Review Notes (Review without editing) ---

  async addReviewNote(
    actor: Actor,
    input: {
      readonly entryId: string;
      readonly body: string;
      readonly fieldPath?: string;
      readonly blockId?: string;
    },
  ): Promise<ReviewNoteRecord> {
    assertScope(actor, "review:write");
    const entry = await this.db.getEntryById(input.entryId);
    if (!entry) throw new NotFoundError(`Entry "${input.entryId}" not found.`);
    if (!input.body.trim()) throw new ValidationError("Review note body cannot be empty.");

    return this.db.insertReviewNote({
      id: newId(),
      entryId: entry.id,
      version: entry.draftVersion,
      fieldPath: input.fieldPath ?? null,
      blockId: input.blockId ?? null,
      body: input.body.trim(),
      status: "open",
      authorId: actor.id,
      authorName: actor.name,
      authorKind: actor.kind,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: new Date().toISOString(),
    });
  }

  async listReviewNotes(
    actor: Actor,
    entryId: string,
    options?: { readonly status?: "open" | "resolved" },
  ) {
    assertScope(actor, "read");
    return this.db.listReviewNotes(entryId, options);
  }

  async resolveReviewNote(actor: Actor, noteId: string): Promise<ReviewNoteRecord> {
    assertScope(actor, "draft:write");
    const resolved = await this.db.resolveReviewNote(noteId, actor.id, new Date().toISOString());
    if (!resolved) throw new NotFoundError(`Review note "${noteId}" not found.`);
    return resolved;
  }

  // --- Atomic Multi-Entry Releases ---

  async createRelease(
    actor: Actor,
    input: {
      readonly name: string;
      readonly description?: string;
      readonly entryIds?: readonly string[];
      readonly scheduledAt?: string;
    },
  ): Promise<ReleaseRecord> {
    assertScope(actor, "release:manage");
    if (!input.name.trim()) throw new ValidationError("Release name is required.");

    const items: ReleaseItem[] = [];
    for (const entryId of input.entryIds ?? []) {
      const entry = await this.db.getEntryById(entryId);
      if (!entry) throw new NotFoundError(`Entry "${entryId}" not found.`);
      items.push({
        entryId: entry.id,
        targetVersion: entry.draftVersion,
        previousLiveVersion: entry.liveVersion,
      });
    }

    const nowIso = new Date().toISOString();
    return this.db.insertRelease({
      id: newId(),
      name: input.name.trim(),
      description: input.description?.trim() || null,
      status: "open",
      items,
      scheduledAt: input.scheduledAt ?? null,
      publishedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: actor.id,
    });
  }

  async addReleaseEntry(actor: Actor, releaseId: string, entryId: string): Promise<ReleaseRecord> {
    assertScope(actor, "release:manage");
    const release = await this.db.getReleaseById(releaseId);
    if (!release) throw new NotFoundError(`Release "${releaseId}" not found.`);
    if (release.status !== "open") {
      throw new ConflictError(`Release "${release.name}" is already "${release.status}".`);
    }
    const entry = await this.db.getEntryById(entryId);
    if (!entry) throw new NotFoundError(`Entry "${entryId}" not found.`);

    const filtered = release.items.filter((i) => i.entryId !== entry.id);
    const updated: ReleaseRecord = {
      ...release,
      items: [
        ...filtered,
        {
          entryId: entry.id,
          targetVersion: entry.draftVersion,
          previousLiveVersion: entry.liveVersion,
        },
      ],
      updatedAt: new Date().toISOString(),
    };
    return this.db.updateRelease(updated);
  }

  async listReleases(actor: Actor) {
    assertScope(actor, "read");
    return this.db.listReleases();
  }

  async publishRelease(
    actor: Actor,
    releaseId: string,
    options?: { readonly overrideReason?: string },
  ): Promise<{ readonly release: ReleaseRecord; readonly entries: readonly EntryRecord[] }> {
    assertScope(actor, "publish");
    assertScope(actor, "release:manage");
    const release = await this.db.getReleaseById(releaseId);
    if (!release) throw new NotFoundError(`Release "${releaseId}" not found.`);
    if (release.status !== "open") {
      throw new ConflictError(
        `Release "${release.name}" cannot be published (status: ${release.status}).`,
      );
    }
    if (release.items.length === 0) {
      throw new ValidationError("Cannot publish an empty release.");
    }

    // Pre-flight check gates across ALL entries before mutating any of them
    const preflightFailures: Array<{ entryId: string; reasons: readonly string[] }> = [];
    const refreshedItems: ReleaseItem[] = [];
    for (const item of release.items) {
      const entry = await this.db.getEntryById(item.entryId);
      if (!entry) {
        preflightFailures.push({ entryId: item.entryId, reasons: ["Entry no longer exists."] });
        continue;
      }
      const def = this.getDefinition(entry.collection);
      await this.runDeterministicChecksInternal(actor, entry, def);
      const [runs, notes] = await Promise.all([
        this.db.listCheckRuns(entry.id),
        this.db.listReviewNotes(entry.id),
      ]);
      const gate = evaluatePublishGate(entry, def, this.schema, runs, notes);
      if (!gate.allowed && !(actor.kind === "human" && options?.overrideReason)) {
        preflightFailures.push({ entryId: entry.id, reasons: gate.reasons });
      }
      refreshedItems.push({
        entryId: entry.id,
        targetVersion: entry.draftVersion,
        previousLiveVersion: entry.liveVersion,
      });
    }

    if (preflightFailures.length > 0) {
      throw new PublishGateError(
        `Release "${release.name}" failed pre-flight checks on ${preflightFailures.length} entry(ies).`,
        { failures: preflightFailures },
      );
    }

    const publishedEntries: EntryRecord[] = [];
    for (const item of refreshedItems) {
      const pub = await this.publishEntry(actor, {
        id: item.entryId,
        publishedAt: release.scheduledAt ?? undefined,
        message: `Published via release "${release.name}"`,
        overrideReason: options?.overrideReason,
      });
      publishedEntries.push(pub);
    }

    const nowIso = new Date().toISOString();
    const updatedRelease = await this.db.updateRelease({
      ...release,
      status: "published",
      items: refreshedItems,
      publishedAt: nowIso,
      updatedAt: nowIso,
    });

    await this.triggerInvalidation("release", publishedEntries);
    return { release: updatedRelease, entries: publishedEntries };
  }

  async rollbackRelease(actor: Actor, releaseId: string): Promise<ReleaseRecord> {
    assertScope(actor, "rollback");
    assertScope(actor, "release:manage");
    const release = await this.db.getReleaseById(releaseId);
    if (!release) throw new NotFoundError(`Release "${releaseId}" not found.`);
    if (release.status !== "published") {
      throw new ConflictError(
        `Only published releases can be rolled back (status: ${release.status}).`,
      );
    }

    for (const item of release.items) {
      if (item.previousLiveVersion !== null) {
        await this.rollbackEntry(actor, {
          id: item.entryId,
          targetVersion: item.previousLiveVersion,
          target: "live",
          message: `Rolled back release "${release.name}"`,
        });
      } else {
        await this.unpublishEntry(actor, item.entryId, `Rolled back release "${release.name}"`);
      }
    }

    return this.db.updateRelease({
      ...release,
      status: "rolled_back",
      updatedAt: new Date().toISOString(),
    });
  }

  // --- Media & Built-In Programmatic OG Cards ---

  async uploadMedia(actor: Actor, input: IngestImageInput): Promise<MediaAssetRecord> {
    assertScope(actor, "media:write");
    const candidateHash = (await import("../core/crypto.js")).sha256Hex(input.bytes);
    const existing = await this.db.getMediaBySha256(candidateHash);
    if (existing) return existing;

    const asset = await optimizeAndStoreImage(this.storage, actor, input, this.imageOptions);
    const dup = await this.db.getMediaBySha256(asset.sha256);
    if (dup) return dup;
    return this.db.insertMedia(asset);
  }

  async generateOgCard(
    actor: Actor,
    input: GenerateOgCardInput,
  ): Promise<{ readonly media: MediaAssetRecord; readonly entry?: EntryRecord }> {
    assertScope(actor, "media:write");

    let entry: EntryRecord | null = null;
    let def: AnyContentDefinition | null = null;
    if (input.entryId) {
      entry = await this.db.getEntryById(input.entryId);
      if (!entry) throw new NotFoundError(`Entry "${input.entryId}" not found.`);
      def = this.getDefinition(entry.collection);
    }

    const data = entry?.draftData ?? {};
    const ogCfg = def && def.kind !== "single" ? def.ogCard : undefined;
    const seoField = def && def.kind !== "single" ? (def.seoField ?? "seo") : "seo";
    const seo = (data[seoField] as SeoMetadata | undefined) ?? {};

    const title =
      input.title ??
      seo.ogTitle ??
      seo.title ??
      (def && def.kind !== "single" && typeof data[ogCfg?.titleField ?? def.titleField] === "string"
        ? String(data[ogCfg?.titleField ?? def.titleField])
        : this.schema.site.name);

    const subtitle =
      input.subtitle ??
      seo.ogDescription ??
      seo.description ??
      (typeof data[ogCfg?.subtitleField ?? "summary"] === "string"
        ? String(data[ogCfg?.subtitleField ?? "summary"])
        : undefined);

    const pngBytes = await renderOgCardPng(
      {
        title,
        subtitle,
        eyebrow: input.eyebrow ?? ogCfg?.eyebrow ?? def?.label ?? this.schema.site.name,
        siteName: this.schema.site.name,
        author: input.author,
        date: input.date,
        template: input.template ?? seo.ogCardTemplate ?? ogCfg?.template ?? "editorial",
        accentColor: input.accentColor ?? ogCfg?.accentColor ?? this.schema.site.brandColor,
      },
      this.ogCardOptions,
    );

    const slugHint = entry?.slug ?? "og-card";
    const media = await this.uploadMedia(actor, {
      filename: `${slugHint}-og.png`,
      alt: `Open Graph card for ${title}`,
      bytes: pngBytes,
      isGeneratedOg: true,
      metadata: {
        generatedOg: true,
        entryId: entry?.id ?? null,
        template: input.template ?? ogCfg?.template ?? "editorial",
      },
    });

    if (entry && input.attachToEntry) {
      assertScope(actor, "draft:write");
      const nextSeo: SeoMetadata = { ...seo, ogImageId: media.id };
      const { entry: updated } = await this.patchDraft(actor, {
        id: entry.id,
        expectedVersion: input.expectedVersion ?? entry.draftVersion,
        setFields: { [seoField]: nextSeo },
        message: "Attached generated Open Graph card",
      });
      return { media, entry: updated };
    }

    return { media, ...(entry ? { entry } : {}) };
  }

  async listMedia(actor: Actor, options?: { readonly limit?: number; readonly offset?: number }) {
    assertScope(actor, "read");
    return this.db.listMedia(options);
  }

  async getMedia(actor: Actor, id: string): Promise<MediaAssetRecord> {
    assertScope(actor, "read");
    const asset = await this.db.getMediaById(id);
    if (!asset) throw new NotFoundError(`Media "${id}" not found.`);
    return asset;
  }

  async readMediaObject(
    mediaId: string,
    variantName?: string,
  ): Promise<{
    readonly asset: MediaAssetRecord;
    readonly data: Uint8Array;
    readonly contentType: string;
    readonly etag?: string;
  } | null> {
    const asset = await this.db.getMediaById(mediaId);
    if (!asset) return null;
    const variant = variantName ? asset.variants.find((v) => v.name === variantName) : undefined;
    const key = variant?.storageKey ?? asset.storageKey;
    const obj = await this.storage.get(key);
    if (!obj) return null;
    return {
      asset,
      data: obj.data,
      contentType: variant?.mimeType ?? obj.contentType,
      etag: obj.etag,
    };
  }

  async deleteMedia(actor: Actor, id: string, options?: { readonly force?: boolean }) {
    assertScope(actor, "media:write");
    const asset = await this.db.getMediaById(id);
    if (!asset) throw new NotFoundError(`Media "${id}" not found.`);
    if (!options?.force) {
      const refs = await this.db.listRefsTo("media", id);
      if (refs.length > 0) {
        throw new ConflictError(
          `Media "${id}" is still referenced by ${refs.length} entry field(s). Pass force: true to delete anyway.`,
          { referencingEntries: [...new Set(refs.map((r) => r.sourceEntryId))] },
        );
      }
    }
    for (const v of asset.variants) {
      await this.storage.delete(v.storageKey);
    }
    await this.storage.delete(asset.storageKey);
    return this.db.deleteMedia(id);
  }

  // --- Redirects ---

  async listRedirects(actor: Actor) {
    assertScope(actor, "read");
    return this.db.listRedirects();
  }

  async upsertRedirect(
    actor: Actor,
    input: {
      readonly fromPath: string;
      readonly toPath: string;
      readonly statusCode?: 301 | 302 | 307 | 308;
      readonly entryId?: string | null;
    },
  ): Promise<RedirectRecord> {
    assertScope(actor, "redirect:manage");
    const fromPath = normalizePath(input.fromPath);
    const toPath = normalizePath(input.toPath);
    if (fromPath === toPath) {
      throw new ValidationError("Redirect fromPath and toPath cannot be identical.");
    }
    const saved = await this.db.upsertRedirect({
      id: newId(),
      fromPath,
      toPath,
      statusCode: input.statusCode ?? 301,
      entryId: input.entryId ?? null,
      createdAt: new Date().toISOString(),
      createdBy: actor.id,
    });
    await this.triggerInvalidation("redirect", []);
    return saved;
  }

  async deleteRedirect(actor: Actor, id: string): Promise<boolean> {
    assertScope(actor, "redirect:manage");
    const deleted = await this.db.deleteRedirect(id);
    if (deleted) await this.triggerInvalidation("redirect", []);
    return deleted;
  }

  // --- Authoring-Only Private Previews ---

  async createPreviewLink(
    actor: Actor,
    entryId: string,
    options?: { readonly version?: number; readonly ttlSeconds?: number },
  ): Promise<{
    readonly entryId: string;
    readonly token: string;
    readonly path: string;
    readonly url: string;
    readonly expiresAt: string;
  }> {
    assertScope(actor, "read");
    const entry = await this.db.getEntryById(entryId);
    if (!entry) throw new NotFoundError(`Entry "${entryId}" not found.`);

    const ttlSeconds = options?.ttlSeconds ?? 15 * 60;
    const nowMs = Date.now();
    const token = createPreviewToken(entry.id, this.secret, {
      version: options?.version,
      ttlSeconds,
      nowMs,
    });
    const path = `${this.basePath}/preview/${encodeURIComponent(entry.id)}?token=${encodeURIComponent(token)}`;
    const url = this.authoringBaseUrl ? `${this.authoringBaseUrl}${path}` : path;
    return {
      entryId: entry.id,
      token,
      path,
      url,
      expiresAt: new Date(nowMs + ttlSeconds * 1000).toISOString(),
    };
  }

  verifyPreview(token: string | null | undefined) {
    return verifyPreviewToken(token, this.secret);
  }

  // --- Cache Invalidation & Signed Webhooks ---

  private async triggerInvalidation(
    type: InvalidationEvent["type"],
    entries: readonly EntryRecord[],
  ): Promise<void> {
    const tags = new Set<string>(["sitemap", "rss", "llms"]);
    if (type === "redirect") tags.add("redirects");
    for (const entry of entries) {
      tags.add(`collection:${entry.collection}`);
      tags.add(`entry:${entry.collection}:${entry.slug}`);
      tags.add(`entry-id:${entry.id}`);
      if (entry.path) tags.add(`path:${entry.path}`);
      if (entry.kind === "single") tags.add(`single:${entry.collection}`);
    }
    const event: InvalidationEvent = {
      type,
      tags: [...tags],
      entryIds: entries.map((e) => e.id),
      timestamp: new Date().toISOString(),
    };

    if (this.onInvalidate) {
      await this.onInvalidate(event);
    }

    const webhookEventName =
      type === "publish"
        ? "entry.published"
        : type === "unpublish"
          ? "entry.unpublished"
          : type === "rollback"
            ? "entry.rolled_back"
            : type === "release"
              ? "release.published"
              : "redirect.changed";

    await this.emitWebhook(webhookEventName, event);
  }

  private async emitWebhook(
    eventName: NonNullable<WebhookTarget["events"]>[number],
    payload: unknown,
  ): Promise<void> {
    if (this.webhooks.length === 0) return;
    const body = JSON.stringify({ event: eventName, payload });
    const timestamp = String(Math.floor(Date.now() / 1000));

    await Promise.allSettled(
      this.webhooks
        .filter((w) => !w.events || w.events.includes(eventName))
        .map(async (target) => {
          const signature = signWebhookPayload(body, timestamp, target.secret);
          await this.fetchFn(target.url, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-galley-event": eventName,
              "x-galley-timestamp": timestamp,
              "x-galley-signature": signature,
            },
            body,
            signal: AbortSignal.timeout(5_000),
          });
        }),
    );
  }
}

export function createAuthoring(options: AuthoringOptions): AuthoringEngine {
  return new AuthoringEngine(options);
}
