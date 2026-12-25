import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  collection,
  defineGalleySchema,
  PublishGateError,
  zodSeoSchema,
  type Actor,
} from "../src/index.js";
import {
  builtinEditorialChecks,
  createAuthoring,
  createAuthoringHandler,
} from "../src/authoring.js";
import { createMemoryDatabaseAdapter } from "../src/drizzle.js";
import { createMemoryStorageAdapter } from "../src/storage.js";

const agentActor: Actor = {
  id: "agent-reviewer",
  name: "Claude Review Session",
  kind: "agent",
  scopes: ["admin"],
};

const humanActor: Actor = {
  id: "human-editor",
  name: "Alex",
  kind: "human",
  scopes: ["admin"],
};

function makeCheckedEngine() {
  const schema = defineGalleySchema({
    site: { name: "CheckPress", baseUrl: "https://checkpress.dev" },
    defaultDeterministicChecks: builtinEditorialChecks({ maxEmDashes: 0 }),
    collections: {
      posts: collection({
        label: "Posts",
        pathPrefix: "/blog",
        markdownFields: ["body"],
        schema: z.object({
          title: z.string(),
          slug: z.string(),
          summary: z.string(),
          body: z.string(),
          seo: zodSeoSchema(z).optional(),
        }),
        agentChecks: [
          {
            name: "editorial-voice",
            description: "Check concrete claims and voice.",
            instructions: "Verify zero hype and clear structure.",
            required: true,
          },
        ],
        publishPolicy: {
          requiredChecks: ["no-banned-phrases", "markdown-structure", "editorial-voice"],
          allowHumanOverride: true,
        },
      }),
    },
  });

  return createAuthoring({
    schema,
    db: createMemoryDatabaseAdapter(),
    storage: createMemoryStorageAdapter(),
    secret: "checks-test-secret-32-bytes-minimum",
  });
}

describe("CI-Style Checks, Zero-API-Key Agent Reviews & Streamable HTTP MCP", () => {
  it("runs deterministic checks, blocks publish on failures/stale checks, and accepts BYO-agent reviews", async () => {
    const engine = makeCheckedEngine();

    // Draft contains banned phrase ("delve"), em-dash, H1 in body, and image missing alt text
    const { entry, checks } = await engine.saveDraft(agentActor, {
      collection: "posts",
      data: {
        title: "Benchmarking Postgres JSONB",
        slug: "benchmarking-postgres-jsonb",
        summary:
          "How we benchmarked Postgres JSONB indexing across ten million content rows with predictable p99 latencies.",
        body: "# Wrong H1\n\nLet's delve into our results — fast!\n\n![](media://abc)",
      },
    });

    const banned = checks.find((c) => c.checkName === "no-banned-phrases");
    const emDash = checks.find((c) => c.checkName === "em-dash-limit");
    const md = checks.find((c) => c.checkName === "markdown-structure");
    expect(banned?.status).toBe("fail");
    expect(emDash?.status).toBe("warn");
    expect(md?.status).toBe("fail");
    expect(md?.annotations.some((a) => a.ruleId === "no-body-h1")).toBe(true);
    expect(md?.annotations.some((a) => a.ruleId === "image-alt-required")).toBe(true);

    // Publish fails publish gate
    await expect(engine.publishEntry(agentActor, { id: entry.id })).rejects.toBeInstanceOf(
      PublishGateError,
    );

    // Fix deterministic issues -> v2
    const { entry: v2 } = await engine.saveDraft(agentActor, {
      collection: "posts",
      id: entry.id,
      expectedVersion: 1,
      data: {
        title: "Benchmarking Postgres JSONB",
        slug: "benchmarking-postgres-jsonb",
        summary:
          "How we benchmarked Postgres JSONB indexing across ten million content rows with predictable p99 latencies.",
        body: "## Methodology\n\nWe measured p99 query latency at 4.2ms.\n\n![Latency histogram](media://abc)",
      },
    });

    // Still blocked until BYO agent submits required "editorial-voice" check on v2
    const rubrics = await engine.getCheckRubrics(agentActor, v2.id);
    expect(rubrics.rubrics.map((r) => r.name)).toContain("editorial-voice");
    await expect(engine.publishEntry(agentActor, { id: v2.id })).rejects.toBeInstanceOf(
      PublishGateError,
    );

    // Agent submits review on v2 (zero LLM API key in CMS!)
    await engine.submitCheckRun(agentActor, {
      entryId: v2.id,
      version: 2,
      checkName: "editorial-voice",
      status: "pass",
      summary: "Concrete methodology and latency figures.",
    });

    // Editing draft to v3 must automatically mark v2's editorial-voice check STALE!
    const { entry: v3 } = await engine.patchDraft(agentActor, {
      id: v2.id,
      expectedVersion: 2,
      markdownEdits: [{ field: "body", search: "4.2ms", replace: "3.9ms" }],
    });
    const gateOnV3 = await engine.evaluatePublishGate(agentActor, v3.id);
    expect(gateOnV3.allowed).toBe(false);
    expect(gateOnV3.checks.find((c) => c.checkName === "editorial-voice")?.status).toBe("stale");

    // Re-submit check on v3 -> publish succeeds!
    await engine.submitCheckRun(agentActor, {
      entryId: v3.id,
      version: 3,
      checkName: "editorial-voice",
      status: "pass",
      summary: "Re-verified after latency update.",
    });
    const published = await engine.publishEntry(agentActor, { id: v3.id });
    expect(published.status).toBe("published");
  });

  it("supports human review notes that agents can read and resolve without an editor", async () => {
    const engine = makeCheckedEngine();
    const { entry } = await engine.saveDraft(agentActor, {
      collection: "posts",
      data: {
        title: "Clean Architecture Notes",
        slug: "clean-architecture",
        summary: "Short summary of how we isolate delivery caching from authoring mutations.",
        body: "## Overview\n\nTwo planes keep public pages fast.",
      },
    });

    const note = await engine.addReviewNote(humanActor, {
      entryId: entry.id,
      fieldPath: "body",
      body: "Add concrete p95 cache hit latency numbers.",
    });
    expect(note.status).toBe("open");

    const openNotes = await engine.listReviewNotes(agentActor, entry.id, { status: "open" });
    expect(openNotes).toHaveLength(1);

    const resolved = await engine.resolveReviewNote(agentActor, note.id);
    expect(resolved.status).toBe("resolved");
  });

  it("serves full Streamable HTTP MCP JSON-RPC 2.0 (tools, resources, prompts) and fail-closed auth", async () => {
    const engine = makeCheckedEngine();
    const handler = createAuthoringHandler({
      engine,
      authenticate: async (req) => {
        if (req.headers.get("authorization") === "Bearer valid-token") return agentActor;
        return null;
      },
    });

    // Fail closed without token
    const unauth = await handler(
      new Request("https://ops.checkpress.dev/galley/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      }),
    );
    expect(unauth.status).toBe(401);

    const mcpCall = async (method: string, params?: Record<string, unknown>) => {
      const res = await handler(
        new Request("https://ops.checkpress.dev/galley/mcp", {
          method: "POST",
          headers: {
            authorization: "Bearer valid-token",
            "content-type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { result: Record<string, unknown> };
    };

    const init = await mcpCall("initialize");
    expect((init.result.serverInfo as { name: string }).name).toBe("galleycms");

    const tools = await mcpCall("tools/list");
    const toolNames = (tools.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toContain("galley_describe");
    expect(toolNames).toContain("galley_patch_draft");
    expect(toolNames).toContain("galley_get_check_rubrics");
    expect(toolNames).toContain("galley_submit_check");
    expect(toolNames).toContain("galley_generate_og_card");

    const resources = await mcpCall("resources/list");
    const uris = (resources.result.resources as Array<{ uri: string }>).map((r) => r.uri);
    expect(uris).toContain("galley://schema");
    expect(uris).toContain("galley://skills/review");
    expect(uris).toContain("galley://skills/preview-sync");

    const skillRes = await mcpCall("resources/read", { uri: "galley://skills/review" });
    const skillText = (skillRes.result.contents as Array<{ text: string }>)[0]!.text;
    expect(skillText).toContain("galley_submit_check");

    const promptRes = await mcpCall("prompts/get", {
      name: "review_entry",
      arguments: { entryId: "entry-123" },
    });
    expect(JSON.stringify(promptRes.result)).toContain("entry-123");

    // Console UI renders with zero WYSIWYG editor
    const consoleRes = await handler(
      new Request("https://ops.checkpress.dev/galley", {
        headers: { authorization: "Bearer valid-token" },
      }),
    );
    expect(consoleRes.status).toBe(200);
    const consoleHtml = await consoleRes.text();
    expect(consoleHtml).toContain("Review Only");
    expect(consoleHtml).toContain("OG &amp; SERP");
  });
});
