import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { CheckAnnotation, MediaVariant, ReleaseItem } from "../core/types.js";

/**
 * Fixed 8-table Drizzle PostgreSQL schema for GalleyCMS.
 * Spread or export these tables inside your app's Drizzle schema so `drizzle-kit generate`
 * manages GalleyCMS tables alongside your application tables with zero hidden migrations.
 */
export function galleyPgSchema(schemaName = "galley") {
  const schema = pgSchema(schemaName);

  const entries = schema.table(
    "galley_entries",
    {
      id: text("id").primaryKey(),
      collection: text("collection").notNull(),
      kind: text("kind").notNull(),
      template: text("template"),
      slug: text("slug").notNull(),
      path: text("path"),
      status: text("status").notNull().default("draft"),
      draftVersion: integer("draft_version").notNull().default(1),
      liveVersion: integer("live_version"),
      draftData: jsonb("draft_data").$type<Record<string, unknown>>().notNull(),
      publishedData: jsonb("published_data").$type<Record<string, unknown> | null>(),
      draftHash: text("draft_hash").notNull(),
      publishedHash: text("published_hash"),
      publishedAt: timestamp("published_at", { withTimezone: true, mode: "string" }),
      createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
        .notNull()
        .defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
        .notNull()
        .defaultNow(),
      createdBy: text("created_by").notNull(),
      updatedBy: text("updated_by").notNull(),
    },
    (table) => [
      uniqueIndex("galley_entries_collection_slug_idx").on(table.collection, table.slug),
      uniqueIndex("galley_entries_path_idx").on(table.path),
      index("galley_entries_status_pub_idx").on(table.collection, table.status, table.publishedAt),
    ],
  );

  const versions = schema.table(
    "galley_versions",
    {
      id: text("id").primaryKey(),
      entryId: text("entry_id")
        .notNull()
        .references(() => entries.id, { onDelete: "cascade" }),
      version: integer("version").notNull(),
      kind: text("kind").notNull(),
      data: jsonb("data").$type<Record<string, unknown>>().notNull(),
      contentHash: text("content_hash").notNull(),
      message: text("message"),
      actorId: text("actor_id").notNull(),
      actorName: text("actor_name").notNull(),
      actorKind: text("actor_kind").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
        .notNull()
        .defaultNow(),
    },
    (table) => [uniqueIndex("galley_versions_entry_ver_idx").on(table.entryId, table.version)],
  );

  const media = schema.table("galley_media", {
    id: text("id").primaryKey(),
    sha256: text("sha256").notNull().unique(),
    filename: text("filename").notNull(),
    alt: text("alt").notNull(),
    mimeType: text("mime_type").notNull(),
    bytes: integer("bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    aspectRatio: doublePrecision("aspect_ratio"),
    thumbHash: text("thumb_hash"),
    dominantColor: text("dominant_color"),
    storageKey: text("storage_key").notNull(),
    variants: jsonb("variants").$type<readonly MediaVariant[]>().notNull(),
    savingsBytes: integer("savings_bytes").notNull().default(0),
    isGeneratedOg: boolean("is_generated_og").notNull().default(false),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    createdBy: text("created_by").notNull(),
  });

  const refs = schema.table(
    "galley_refs",
    {
      id: text("id").primaryKey(),
      sourceEntryId: text("source_entry_id")
        .notNull()
        .references(() => entries.id, { onDelete: "cascade" }),
      fieldPath: text("field_path").notNull(),
      refKind: text("ref_kind").notNull(),
      targetCollection: text("target_collection"),
      targetId: text("target_id").notNull(),
      scope: text("scope").notNull(),
    },
    (table) => [
      index("galley_refs_source_idx").on(table.sourceEntryId, table.scope),
      index("galley_refs_target_idx").on(table.refKind, table.targetId, table.scope),
    ],
  );

  const checkRuns = schema.table(
    "galley_check_runs",
    {
      id: text("id").primaryKey(),
      entryId: text("entry_id")
        .notNull()
        .references(() => entries.id, { onDelete: "cascade" }),
      version: integer("version").notNull(),
      contentHash: text("content_hash").notNull(),
      checkName: text("check_name").notNull(),
      source: text("source").notNull(),
      status: text("status").notNull(),
      summary: text("summary").notNull(),
      annotations: jsonb("annotations").$type<readonly CheckAnnotation[]>().notNull(),
      actorId: text("actor_id").notNull(),
      actorName: text("actor_name").notNull(),
      actorKind: text("actor_kind").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
        .notNull()
        .defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      uniqueIndex("galley_check_runs_unique_idx").on(table.entryId, table.version, table.checkName),
    ],
  );

  const reviewNotes = schema.table(
    "galley_review_notes",
    {
      id: text("id").primaryKey(),
      entryId: text("entry_id")
        .notNull()
        .references(() => entries.id, { onDelete: "cascade" }),
      version: integer("version").notNull(),
      fieldPath: text("field_path"),
      blockId: text("block_id"),
      body: text("body").notNull(),
      status: text("status").notNull().default("open"),
      authorId: text("author_id").notNull(),
      authorName: text("author_name").notNull(),
      authorKind: text("author_kind").notNull(),
      resolvedBy: text("resolved_by"),
      resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "string" }),
      createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
        .notNull()
        .defaultNow(),
    },
    (table) => [index("galley_review_notes_entry_idx").on(table.entryId, table.status)],
  );

  const releases = schema.table("galley_releases", {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").notNull().default("open"),
    items: jsonb("items").$type<readonly ReleaseItem[]>().notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true, mode: "string" }),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    createdBy: text("created_by").notNull(),
  });

  const redirects = schema.table("galley_redirects", {
    id: text("id").primaryKey(),
    fromPath: text("from_path").notNull().unique(),
    toPath: text("to_path").notNull(),
    statusCode: integer("status_code").notNull().default(301),
    entryId: text("entry_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    createdBy: text("created_by").notNull(),
  });

  return {
    schema,
    entries,
    versions,
    media,
    refs,
    checkRuns,
    reviewNotes,
    releases,
    redirects,
  };
}

export type GalleyPgTables = ReturnType<typeof galleyPgSchema>;
