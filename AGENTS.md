# Repository Agent Instructions (`galleycms`)

Standalone open-source TypeScript headless CMS built for AI agents to author content and humans to inspect, preview, review, and ship it.

## Core Rules

- **Zero vendor/org lock-in:** Keep this repository 100% open-source and framework/host-agnostic. Never add organization-specific imports, URLs, secret paths, or cluster assumptions.
- **No WYSIWYG editor, no CLI:** Content is authored by agents via the TypeScript SDK, REST API, or Streamable HTTP MCP server. Humans inspect lists, visual previews, diffs, CI review checks, and lifecycle actions in the read-only Authoring Console. Do not add a rich-text editor or a CLI wrapper.
- **Hard separation of planes:** Keep **Authoring** (`galleycms/authoring`) and **Showing / Delivery** (`galleycms/delivery`) strictly separated. Drafts, private previews, review notes, and write endpoints must never leak into the delivery plane.
- **Migration-tool agnostic:** Export Drizzle schemas (`galleyPgSchema`, `galleySqliteSchema`) and raw SQL DDL (`getMigrationSql`), never run hidden database migrations automatically.
- **Conventional Commits everywhere:** Every commit must follow Conventional Commits (`feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert` with optional `(scope)` and `!`). Enforced via `.githooks/commit-msg` (`git config core.hooksPath .githooks`). Never bypass hooks with `--no-verify`.
- **Quality gates:** Run `pnpm check` (`pnpm lint && pnpm format:check && pnpm typecheck && pnpm test && pnpm build`) before committing/pushing.
- **No secrets in git:** Never commit tokens, credentials, keys, or `.env*` files.
- **Security defaults:** Authoring endpoints fail closed when `authenticate` is missing or returns `null`. Preview links require HMAC-SHA256 signed expiring tokens verified in constant time. Delivery endpoints enforce `status === "published" && publishedAt <= now` and only serve media referenced by currently live published entries.
