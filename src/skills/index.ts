export const AUTHORING_SKILL_MD = `---
name: galley-authoring
description: Author, update, patch, optimize media for, preview, and publish blogs, marketing pages, blocks, and globals in GalleyCMS via MCP or HTTP API.
---

# GalleyCMS Agent Authoring Skill

GalleyCMS is an agent-native headless CMS with no WYSIWYG editor. All content writes go through the Authoring plane (MCP or REST API), while humans inspect visual previews, diffs, and CI checks in the Authoring Console.

## Workflow

1. **Inspect the schema first:** Call \`galley_describe\` (or read \`galley://schema\`) to discover every collection, page template, block type, single/global, required field, editorial \`instructions\`, and required CI checks.
2. **Read before updating:** Always call \`galley_get\` before modifying an existing entry so you have the latest \`draftVersion\` (optimistic concurrency token) and any open human \`reviewNotes\`.
3. **Prefer targeted patches over full rewrites:**
   - Use \`galley_save_draft\` to create a new entry or replace a full document.
   - Use \`galley_patch_draft\` with \`markdownEdits\` (exact search/replace) or \`blockOps\` (\`insert\`, \`update\`, \`remove\`, \`move\`) when revising an existing draft. Always pass \`expectedVersion\`.
4. **Media & Open Graph cards:**
   - Upload images via \`galley_upload_media\` (returns canonical \`mediaId\`, dimensions, and ThumbHash). Reference images in Markdown using \`![descriptive alt text](media://<mediaId>)\`.
   - Generate a crisp \`1200x630\` Open Graph card anytime via \`galley_generate_og_card\` with \`attachToEntry: true\`.
5. **Checks, review notes, and previews:**
   - Deterministic checks run automatically on save. Inspect any failures or warnings and fix them.
   - Address every open human review note and mark each resolved via \`galley_review_notes\`.
   - Call \`galley_preview_url\` to mint a time-limited private preview link (Authoring plane only) for human visual review.
6. **Publishing & Releases:**
   - Single entry: call \`galley_publish\` (if your actor scope and publish policy permit it) or hand the preview link to a human reviewer.
   - Multi-page launches: group entries into a release via \`galley_releases\` so all pages, blog posts, and globals pass checks and go live (or roll back) atomically together.
`;

export const REVIEW_SKILL_MD = `---
name: galley-ci-review
description: Run zero-API-key CI-style content reviews against GalleyCMS drafts using your own coding agent session and submit structured Check Runs via MCP.
---

# GalleyCMS CI Content Review Skill (Zero API Key)

GalleyCMS models content reviews like GitHub Pull Request Checks pinned to \`(entryId, version, contentHash)\`. You do not need an LLM API key configured inside the CMS—your active coding agent performs the review and reports a structured Check Run back via MCP.

## Review Procedure

1. Call \`galley_get_check_rubrics\` with the target \`entryId\`. This returns:
   - The current \`version\` and \`contentHash\`
   - Full \`draftData\` (title, summary, Markdown body, marketing blocks, SEO/OG metadata)
   - All configured \`rubrics\` (e.g., \`editorial-voice\`, \`fact-check\`, \`seo-audit\`, \`claim-verification\`)
   - Open human \`reviewNotes\` and existing deterministic check statuses
2. Evaluate the draft strictly against each requested rubric:
   - Check for unsupported claims, vague marketing hype, AI-writing tells, broken narrative flow, missing technical specificity, weak SERP titles/descriptions, or unfulfilled human review notes.
   - Record concrete, actionable annotations with exact \`fieldPath\`, \`blockId\` or \`line\`, \`severity\` (\`error\` | \`warning\` | \`info\`), \`ruleId\`, \`message\`, and \`suggestion\`.
3. Submit each rubric result with \`galley_submit_check\`:
   - Pass \`entryId\`, \`version\` (must match the reviewed draft version), \`checkName\`, \`status\` (\`pass\` | \`warn\` | \`fail\`), a crisp 1-sentence \`summary\`, and the \`annotations\` array.
   - Use \`fail\` only for real defects that should block publication; use \`warn\` for non-blocking suggestions; use \`pass\` when the draft meets the bar.
4. Note: Any subsequent draft edit increments \`draftVersion\` and automatically marks older check runs stale until re-verified.
`;

export const PREVIEW_SYNC_SKILL_MD = `---
name: galley-preview-sync
description: Reconcile and sync frontend page layouts and CSS from a separate Showing site into the GalleyCMS Authoring plane so private previews stay pixel-accurate without deploying preview routes to production.
---

# GalleyCMS Showing-to-Authoring Preview Sync Skill

GalleyCMS keeps private previews strictly on the **Authoring** plane (e.g. an internal ops dashboard) while public traffic is served by the **Showing** plane (e.g. your public marketing site).

## Strategy 1: Monorepo Shared Renderers (Preferred)

When both apps live in the same monorepo:
1. Place shared article/marketing section renderers in a shared UI package (e.g. \`@org/ui/blog\`, \`@org/ui/marketing\`).
2. Import those exact components in both the Showing app and the Authoring app.
3. Pass \`previewRenderers\` to \`createAuthoringHandler({ engine, previewRenderers })\` on the Authoring plane.
4. Pass \`resolveMediaUrl\` pointing to \`<authoringBasePath>/media/<id>?token=<previewToken>\` so private draft images render without exposing them publicly.

## Strategy 2: Separate Repos / Polyrepo Layout Sync

When the Showing frontend lives in another repository or framework:
1. Locate the Showing site's typography/layout CSS and template components for each GalleyCMS collection and page template.
2. Export or copy the compiled stylesheet into the Authoring app and register it via \`previewStylesheets\` on \`createAuthoringHandler\`.
3. Mirror each collection/page template's semantic HTML structure in \`previewRenderers[name]\` (matching class names, container widths, heading scales, and block layouts).
4. Whenever the Showing site changes layout classes, typography tokens, or block markup:
   - Diff the Showing templates and CSS against the Authoring \`previewRenderers\` and \`previewStylesheets\`.
   - Update the Authoring preview renderers to match so previews remain faithful while keeping zero preview code on the public Showing site.
`;

export const GALLEY_SKILLS = {
  authoring: {
    name: "galley-authoring",
    uri: "galley://skills/authoring",
    description: "Author, patch, optimize media, preview, and publish content via MCP.",
    content: AUTHORING_SKILL_MD,
  },
  review: {
    name: "galley-ci-review",
    uri: "galley://skills/review",
    description: "Run zero-API-key CI-style content reviews and submit Check Runs via MCP.",
    content: REVIEW_SKILL_MD,
  },
  previewSync: {
    name: "galley-preview-sync",
    uri: "galley://skills/preview-sync",
    description: "Reconcile Showing frontend layouts & CSS into Authoring-only private previews.",
    content: PREVIEW_SYNC_SKILL_MD,
  },
} as const;
