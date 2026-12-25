# Contributing to GalleyCMS

A clearer error message, a new built-in content check rule, a storage/database adapter improvement, or an integration example for another TypeScript framework makes a great first contribution. If you are planning a major schema or protocol change, [open an issue](https://github.com/kado-so/galleycms/issues/new/choose) first so we can discuss compatibility.

## Get set up

Fork and clone the repository. You will need Node.js 22+ and `pnpm`.

```sh
git config core.hooksPath .githooks
pnpm install
pnpm check
pnpm demo
```

The dual-server demo starts a separate Authoring server (with MCP, review console, private previews, image optimizer, and OG card renderer) and Showing server (cached delivery + SEO/sitemap/RSS/`llms.txt`), exercises the full agent draft → CI check → preview → publish → rollback flow, and cleans up after itself.

## Find your way around

- [src/core/](src/core/) — Content model builders (`collection`, `pageTemplate`, `block`, `single`, `seo`), schema introspection, and shared types.
- [src/db/](src/db/) — Database adapter interface, Drizzle Postgres & SQLite schemas/adapters, SQL DDL emitters, and in-memory adapter.
- [src/storage/](src/storage/) — Pluggable media storage (`local`, `s3`, `azure-blob`, `memory`).
- [src/media/](src/media/) — Zero-external-service WASM image optimization pipeline, ThumbHash placeholders, SVG sanitizer, and programmatic `1200×630` OG card renderer.
- [src/authoring/](src/authoring/) — Authoring engine (drafts, CAS versions, patches, diffs, rollback, atomic releases, redirects), CI check & review engine, Streamable HTTP MCP server, HTTP router, and zero-editor Review Console UI.
- [src/delivery/](src/delivery/) — Read-only Delivery plane (Direct DB + HTTP client modes), LRU/Redis caching with tag invalidation & schedule-aware TTLs, and SEO/OG/JSON-LD/sitemap/RSS/`llms.txt` helpers.
- [src/skills/](src/skills/) — Bundled `SKILL.md` guides for agent authoring, zero-API-key CI review, and showing↔authoring preview layout sync.

Keep `galleycms` framework-agnostic and independent of any single hosting provider. Never introduce a WYSIWYG editor, hidden migrations, or external SaaS dependencies.

## Before opening a pull request

Run the full quality gate before committing and pushing:

```sh
pnpm check
```

Use [Conventional Commits](https://www.conventionalcommits.org/), for example `fix(delivery): clamp cache TTL to next scheduled publish timestamp`. Explain what changed, how you tested it, and any impact on existing deployments.

Remove tokens, private hostnames, and credentials from examples and logs. For suspected vulnerabilities, contact a maintainer privately before posting details publicly.

Contributions are accepted under the [Apache License 2.0](LICENSE).
