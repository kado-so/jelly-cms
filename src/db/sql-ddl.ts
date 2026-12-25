export interface SqlDdlOptions {
  /** Postgres schema name (default: "galley"). Ignored for SQLite. */
  readonly schemaName?: string;
}

/**
 * Generates clean, idempotent SQL DDL for Postgres or SQLite.
 * Use this with Prisma, Kysely, Goose, Atlas, Flyway, Knex, or raw SQL migrations.
 * Drizzle users should import `galleyPgSchema` or `galleySqliteSchema` directly instead.
 */
export function getMigrationSql(dialect: "postgres" | "sqlite", options?: SqlDdlOptions): string {
  if (dialect === "sqlite") {
    return `-- GalleyCMS SQLite schema (fixed 8-table core)
CREATE TABLE IF NOT EXISTS galley_entries (
  id TEXT PRIMARY KEY NOT NULL,
  collection TEXT NOT NULL,
  kind TEXT NOT NULL,
  template TEXT,
  slug TEXT NOT NULL,
  path TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  draft_version INTEGER NOT NULL DEFAULT 1,
  live_version INTEGER,
  draft_data TEXT NOT NULL,
  published_data TEXT,
  draft_hash TEXT NOT NULL,
  published_hash TEXT,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS galley_entries_collection_slug_idx ON galley_entries (collection, slug);
CREATE UNIQUE INDEX IF NOT EXISTS galley_entries_path_idx ON galley_entries (path) WHERE path IS NOT NULL;
CREATE INDEX IF NOT EXISTS galley_entries_status_pub_idx ON galley_entries (collection, status, published_at);

CREATE TABLE IF NOT EXISTS galley_versions (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES galley_entries(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  message TEXT,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS galley_versions_entry_ver_idx ON galley_versions (entry_id, version);

CREATE TABLE IF NOT EXISTS galley_media (
  id TEXT PRIMARY KEY NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  alt TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  aspect_ratio REAL,
  thumb_hash TEXT,
  dominant_color TEXT,
  storage_key TEXT NOT NULL,
  variants TEXT NOT NULL,
  savings_bytes INTEGER NOT NULL DEFAULT 0,
  is_generated_og INTEGER NOT NULL DEFAULT 0,
  metadata TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS galley_refs (
  id TEXT PRIMARY KEY NOT NULL,
  source_entry_id TEXT NOT NULL REFERENCES galley_entries(id) ON DELETE CASCADE,
  field_path TEXT NOT NULL,
  ref_kind TEXT NOT NULL,
  target_collection TEXT,
  target_id TEXT NOT NULL,
  scope TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS galley_refs_source_idx ON galley_refs (source_entry_id, scope);
CREATE INDEX IF NOT EXISTS galley_refs_target_idx ON galley_refs (ref_kind, target_id, scope);

CREATE TABLE IF NOT EXISTS galley_check_runs (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES galley_entries(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  check_name TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT NOT NULL,
  annotations TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS galley_check_runs_unique_idx ON galley_check_runs (entry_id, version, check_name);

CREATE TABLE IF NOT EXISTS galley_review_notes (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES galley_entries(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  field_path TEXT,
  block_id TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS galley_review_notes_entry_idx ON galley_review_notes (entry_id, status);

CREATE TABLE IF NOT EXISTS galley_releases (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  items TEXT NOT NULL,
  scheduled_at TEXT,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS galley_redirects (
  id TEXT PRIMARY KEY NOT NULL,
  from_path TEXT NOT NULL UNIQUE,
  to_path TEXT NOT NULL,
  status_code INTEGER NOT NULL DEFAULT 301,
  entry_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
`;
  }

  const s = options?.schemaName ?? "galley";
  if (!/^[a-z_][a-z0-9_]*$/i.test(s)) {
    throw new Error(`Invalid Postgres schema name "${s}".`);
  }
  const q = `"${s}"`;
  return `-- GalleyCMS PostgreSQL schema (fixed 8-table core)
CREATE SCHEMA IF NOT EXISTS ${q};

CREATE TABLE IF NOT EXISTS ${q}.galley_entries (
  id TEXT PRIMARY KEY NOT NULL,
  collection TEXT NOT NULL,
  kind TEXT NOT NULL,
  template TEXT,
  slug TEXT NOT NULL,
  path TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  draft_version INTEGER NOT NULL DEFAULT 1,
  live_version INTEGER,
  draft_data JSONB NOT NULL,
  published_data JSONB,
  draft_hash TEXT NOT NULL,
  published_hash TEXT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS galley_entries_collection_slug_idx ON ${q}.galley_entries (collection, slug);
CREATE UNIQUE INDEX IF NOT EXISTS galley_entries_path_idx ON ${q}.galley_entries (path) WHERE path IS NOT NULL;
CREATE INDEX IF NOT EXISTS galley_entries_status_pub_idx ON ${q}.galley_entries (collection, status, published_at);

CREATE TABLE IF NOT EXISTS ${q}.galley_versions (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES ${q}.galley_entries(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  data JSONB NOT NULL,
  content_hash TEXT NOT NULL,
  message TEXT,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS galley_versions_entry_ver_idx ON ${q}.galley_versions (entry_id, version);

CREATE TABLE IF NOT EXISTS ${q}.galley_media (
  id TEXT PRIMARY KEY NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  alt TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  aspect_ratio DOUBLE PRECISION,
  thumb_hash TEXT,
  dominant_color TEXT,
  storage_key TEXT NOT NULL,
  variants JSONB NOT NULL DEFAULT '[]'::jsonb,
  savings_bytes INTEGER NOT NULL DEFAULT 0,
  is_generated_og BOOLEAN NOT NULL DEFAULT FALSE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ${q}.galley_refs (
  id TEXT PRIMARY KEY NOT NULL,
  source_entry_id TEXT NOT NULL REFERENCES ${q}.galley_entries(id) ON DELETE CASCADE,
  field_path TEXT NOT NULL,
  ref_kind TEXT NOT NULL,
  target_collection TEXT,
  target_id TEXT NOT NULL,
  scope TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS galley_refs_source_idx ON ${q}.galley_refs (source_entry_id, scope);
CREATE INDEX IF NOT EXISTS galley_refs_target_idx ON ${q}.galley_refs (ref_kind, target_id, scope);

CREATE TABLE IF NOT EXISTS ${q}.galley_check_runs (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES ${q}.galley_entries(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  check_name TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT NOT NULL,
  annotations JSONB NOT NULL DEFAULT '[]'::jsonb,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS galley_check_runs_unique_idx ON ${q}.galley_check_runs (entry_id, version, check_name);

CREATE TABLE IF NOT EXISTS ${q}.galley_review_notes (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES ${q}.galley_entries(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  field_path TEXT,
  block_id TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS galley_review_notes_entry_idx ON ${q}.galley_review_notes (entry_id, status);

CREATE TABLE IF NOT EXISTS ${q}.galley_releases (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  scheduled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ${q}.galley_redirects (
  id TEXT PRIMARY KEY NOT NULL,
  from_path TEXT NOT NULL UNIQUE,
  to_path TEXT NOT NULL,
  status_code INTEGER NOT NULL DEFAULT 301,
  entry_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by TEXT NOT NULL
);
`;
}
