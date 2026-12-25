import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  block,
  collection,
  ConflictError,
  defineGalleySchema,
  ForbiddenError,
  pageTemplate,
  single,
  ValidationError,
  zodSeoSchema,
  type Actor,
} from "../src/index.js";
import { createAuthoring } from "../src/authoring.js";
import { createMemoryDatabaseAdapter } from "../src/drizzle.js";
import { createMemoryStorageAdapter } from "../src/storage.js";

const adminActor: Actor = {
  id: "human-1",
  name: "Vaishnav",
  kind: "human",
  scopes: ["admin"],
};

const agentDraftOnly: Actor = {
  id: "agent-1",
  name: "Writer Agent",
  kind: "agent",
  scopes: ["read", "draft:write", "media:write", "check:submit"],
};

function makeTestSchema() {
  return defineGalleySchema({
    site: {
      name: "TestPress",
      baseUrl: "https://testpress.dev",
      brandColor: "#0f766e",
    },
    collections: {
      authors: collection({
        label: "Authors",
        slugField: "slug",
        titleField: "name",
        schema: z.object({
          name: z.string().min(1),
          slug: z.string().min(1),
          role: z.string().optional(),
        }),
      }),
      posts: collection({
        label: "Posts",
        pathPrefix: "/blog",
        markdownFields: ["body"],
        refFields: { authorId: "authors" },
        mediaFields: ["coverImage"],
        schema: z.object({
          title: z.string().min(3),
          slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
          summary: z.string().min(10),
          authorId: z.string().optional(),
          coverImage: z.string().optional(),
          body: z.string().min(5),
          seo: zodSeoSchema(z).optional(),
        }),
      }),
    },
    pages: {
      landing: pageTemplate({
        label: "Landing Pages",
        schema: z.object({
          title: z.string().min(2),
          slug: z.string().min(1),
          path: z.string().startsWith("/"),
          blocks: z.array(z.record(z.string(), z.unknown())).min(1),
          seo: zodSeoSchema(z).optional(),
        }),
        blocks: {
          hero: block({
            label: "Hero",
            schema: z.object({
              type: z.literal("hero"),
              heading: z.string().min(2),
              subheading: z.string().optional(),
            }),
          }),
          faq: block({
            label: "FAQ",
            schema: z.object({
              type: z.literal("faq"),
              heading: z.string(),
              items: z.array(z.object({ question: z.string(), answer: z.string() })).min(1),
            }),
          }),
        },
      }),
    },
    singles: {
      siteNav: single({
        label: "Site Nav",
        schema: z.object({
          links: z.array(z.object({ label: z.string(), href: z.string() })),
        }),
      }),
    },
  });
}

describe("Authoring Engine: drafts, CAS, patches, blocks, versioning, rollback & releases", () => {
  it("supports drafts, CAS conflicts, targeted markdown patches, diffs, publish & live rollback", async () => {
    const db = createMemoryDatabaseAdapter();
    const storage = createMemoryStorageAdapter();
    const invalidations: string[][] = [];

    const engine = createAuthoring({
      schema: makeTestSchema(),
      db,
      storage,
      secret: "super-secret-signing-key-32bytes",
      authoringBaseUrl: "https://ops.testpress.dev",
      onInvalidate: (ev) => {
        invalidations.push([...ev.tags]);
      },
    });

    // 1. Agent creates draft v1
    const { entry: v1 } = await engine.saveDraft(agentDraftOnly, {
      collection: "posts",
      data: {
        title: "First Engineering Post",
        slug: "first-post",
        summary: "A concise summary explaining how GalleyCMS separates authoring from showing.",
        body: "## Problem\n\nOld CMS slowed deploys.\n\n## Solution\n\nUse GalleyCMS.",
      },
      message: "Initial draft",
    });
    expect(v1.draftVersion).toBe(1);
    expect(v1.liveVersion).toBeNull();
    expect(v1.path).toBe("/blog/first-post");

    // 2. CAS conflict when wrong expectedVersion is passed
    await expect(
      engine.saveDraft(agentDraftOnly, {
        collection: "posts",
        id: v1.id,
        expectedVersion: 99,
        data: { ...v1.draftData, title: "Stale write" },
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // 3. Targeted search/replace markdown patch
    const { entry: v2, diff } = await engine.patchDraft(agentDraftOnly, {
      id: v1.id,
      expectedVersion: 1,
      markdownEdits: [
        {
          field: "body",
          search: "Old CMS slowed deploys.",
          replace: "Payload required a separate Next.js webpack build.",
        },
      ],
      message: "Be concrete about the problem",
    });
    expect(v2.draftVersion).toBe(2);
    expect(diff.hasChanges).toBe(true);
    expect(diff.fieldDiffs[0]?.unifiedDiff).toContain(
      "+Payload required a separate Next.js webpack build.",
    );

    // 4. Draft-only agent cannot publish
    await expect(engine.publishEntry(agentDraftOnly, { id: v1.id })).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    // 5. Human publishes v2 -> liveVersion becomes v3
    const pub = await engine.publishEntry(adminActor, { id: v1.id });
    expect(pub.status).toBe("published");
    expect(pub.liveVersion).toBe(3);
    expect(invalidations.length).toBe(1);

    // 6. Changing slug on a live post creates an automatic 301 redirect when republished
    await engine.patchDraft(agentDraftOnly, {
      id: v1.id,
      expectedVersion: 3,
      setFields: { slug: "agent-native-cms", title: "Updated Live Title" },
    });
    const pub2 = await engine.publishEntry(adminActor, { id: v1.id });
    expect(pub2.path).toBe("/blog/agent-native-cms");
    expect(pub2.liveVersion).toBe(5);

    const redirects = await engine.listRedirects(adminActor);
    expect(redirects).toHaveLength(1);
    expect(redirects[0]).toMatchObject({
      fromPath: "/blog/first-post",
      toPath: "/blog/agent-native-cms",
      statusCode: 301,
    });

    // 7. Diff between v3 and v5
    const verDiff = await engine.diffEntry(adminActor, v1.id, { fromVersion: 3, toVersion: 5 });
    expect(verDiff.diff.hasChanges).toBe(true);

    // 8. Roll back live to v3
    const rolled = await engine.rollbackEntry(adminActor, {
      id: v1.id,
      targetVersion: 3,
      target: "live",
    });
    expect(rolled.publishedData?.title).toBe("First Engineering Post");
    expect(rolled.slug).toBe("first-post");
    expect(rolled.liveVersion).toBe(6);

    const history = await engine.listVersions(adminActor, v1.id);
    expect(history[0]?.kind).toBe("rollback");
    expect(history.length).toBe(6);
  });

  it("validates marketing page templates, structured block patch ops, and semantic block diffs", async () => {
    const engine = createAuthoring({
      schema: makeTestSchema(),
      db: createMemoryDatabaseAdapter(),
      storage: createMemoryStorageAdapter(),
      secret: "super-secret-signing-key-32bytes",
    });

    // Unknown block type rejected
    await expect(
      engine.saveDraft(adminActor, {
        collection: "landing",
        data: {
          title: "Pricing",
          slug: "pricing",
          path: "/pricing",
          blocks: [{ type: "unknownWidget", foo: "bar" }],
        },
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Create valid landing page with hero + faq blocks
    const { entry } = await engine.saveDraft(adminActor, {
      collection: "landing",
      data: {
        title: "Pricing",
        slug: "pricing",
        path: "/pricing",
        blocks: [
          { id: "hero-1", type: "hero", heading: "Simple Pricing", subheading: "Free forever" },
          {
            id: "faq-1",
            type: "faq",
            heading: "Questions",
            items: [{ question: "Is it OSS?", answer: "Yes, Apache 2.0." }],
          },
        ],
      },
    });
    await engine.publishEntry(adminActor, { id: entry.id });

    // Apply structured blockOps: update hero, move faq before hero
    const { entry: patched, diff } = await engine.patchDraft(adminActor, {
      id: entry.id,
      expectedVersion: 2,
      blockOps: [
        { op: "update", blockId: "hero-1", patch: { heading: "Transparent Pricing" } },
        { op: "move", blockId: "faq-1", toIndex: 0 },
      ],
    });

    const blocks = patched.draftData.blocks as Array<{ id: string; heading: string }>;
    expect(blocks[0]?.id).toBe("faq-1");
    expect(blocks[1]?.heading).toBe("Transparent Pricing");
    expect(diff.blockDiffs.some((b) => b.blockId === "hero-1" && b.kind === "modified")).toBe(true);
    expect(diff.blockDiffs.some((b) => b.blockId === "faq-1" && b.kind === "moved")).toBe(true);
  });

  it("publishes and rolls back multi-entry Releases atomically", async () => {
    const engine = createAuthoring({
      schema: makeTestSchema(),
      db: createMemoryDatabaseAdapter(),
      storage: createMemoryStorageAdapter(),
      secret: "super-secret-signing-key-32bytes",
    });

    const { entry: post } = await engine.saveDraft(adminActor, {
      collection: "posts",
      data: {
        title: "Launch Post",
        slug: "launch-post",
        summary: "Launching our new product pages alongside this announcement post.",
        body: "## Launch\n\nEverything ships together.",
      },
    });
    const { entry: nav } = await engine.saveDraft(adminActor, {
      collection: "siteNav",
      data: { links: [{ label: "Blog", href: "/blog" }] },
    });
    await engine.publishEntry(adminActor, { id: nav.id });

    // Update nav draft v3 + include brand-new post v1 in a single Release
    await engine.saveDraft(adminActor, {
      collection: "siteNav",
      id: nav.id,
      expectedVersion: 2,
      data: {
        links: [
          { label: "Blog", href: "/blog" },
          { label: "Launch", href: "/blog/launch-post" },
        ],
      },
    });

    const rel = await engine.createRelease(adminActor, {
      name: "Q1 Launch",
      entryIds: [post.id, nav.id],
    });
    const published = await engine.publishRelease(adminActor, rel.id);
    expect(published.release.status).toBe("published");
    expect(published.entries).toHaveLength(2);

    const navAfterPub = (await engine.getEntry(adminActor, nav.id)).entry;
    expect(((navAfterPub.publishedData?.links as unknown[] | undefined) ?? []).length).toBe(2);

    // Rollback the entire release: post returns to draft (unpublished), nav returns to 1 link!
    const rolled = await engine.rollbackRelease(adminActor, rel.id);
    expect(rolled.status).toBe("rolled_back");

    const postAfterRb = (await engine.getEntry(adminActor, post.id)).entry;
    const navAfterRb = (await engine.getEntry(adminActor, nav.id)).entry;
    expect(postAfterRb.liveVersion).toBeNull();
    expect(((navAfterRb.publishedData?.links as unknown[] | undefined) ?? []).length).toBe(1);
  });

  it("signs and verifies time-limited preview links and rejects tampered tokens", async () => {
    const engine = createAuthoring({
      schema: makeTestSchema(),
      db: createMemoryDatabaseAdapter(),
      storage: createMemoryStorageAdapter(),
      secret: "super-secret-signing-key-32bytes",
      authoringBaseUrl: "https://ops.testpress.dev",
    });

    const { entry } = await engine.saveDraft(adminActor, {
      collection: "posts",
      data: {
        title: "Private Draft",
        slug: "private-draft",
        summary: "Preview links only work on the Authoring plane and expire automatically.",
        body: "## Draft\n\nSecret numbers here.",
      },
    });

    const link = await engine.createPreviewLink(adminActor, entry.id, { ttlSeconds: 600 });
    expect(link.url).toContain("https://ops.testpress.dev/galley/preview/");
    expect(engine.verifyPreview(link.token)?.entryId).toBe(entry.id);
    expect(engine.verifyPreview(`${link.token}tampered`)).toBeNull();
  });
});
