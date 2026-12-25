import { GalleyError } from "../core/errors.js";
import type { Actor, CheckAnnotation, CheckStatus } from "../core/types.js";
import { GALLEY_SKILLS } from "../skills/index.js";
import type { AuthoringEngine, BlockPatchOp, MarkdownSearchReplaceEdit } from "./engine.js";

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
}

const MCP_PROTOCOL_VERSION = "2025-03-26";

export const GALLEY_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "galley_describe",
    description:
      "Inspect all GalleyCMS collections, marketing page templates, block types, singles/globals, JSON Schemas, editorial instructions, and CI check rubrics.",
    inputSchema: { type: "object", properties: {} },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "galley_list",
    description:
      "List entries across collections, marketing pages, or singles with optional filters.",
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        kind: { type: "string", enum: ["collection", "page", "single"] },
        status: { type: "string", enum: ["draft", "published", "scheduled", "archived"] },
        query: { type: "string" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "galley_get",
    description:
      "Read a single entry (draft + published metadata, version token, references, CI check statuses, publish gate, and open human review notes).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        collection: { type: "string" },
        slug: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "galley_save_draft",
    description:
      "Create a new draft or replace an existing draft. Updates require expectedVersion (optimistic CAS). Automatically runs deterministic CI checks.",
    inputSchema: {
      type: "object",
      required: ["collection", "data"],
      properties: {
        collection: { type: "string" },
        id: { type: "string" },
        expectedVersion: { type: "number" },
        data: { type: "object" },
        message: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_patch_draft",
    description:
      "Token-efficient targeted draft patch: update specific fields, apply exact search/replace edits on Markdown fields, or insert/update/move/remove page blocks.",
    inputSchema: {
      type: "object",
      required: ["id", "expectedVersion"],
      properties: {
        id: { type: "string" },
        expectedVersion: { type: "number" },
        setFields: { type: "object" },
        markdownEdits: {
          type: "array",
          items: {
            type: "object",
            required: ["field", "search", "replace"],
            properties: {
              field: { type: "string" },
              search: { type: "string" },
              replace: { type: "string" },
              replaceAll: { type: "boolean" },
            },
          },
        },
        blockOps: { type: "array", items: { type: "object" } },
        message: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_diff",
    description:
      "Inspect line-level Markdown diffs and semantic block diffs between draft and live or between any two versions.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        fromVersion: { type: "number" },
        toVersion: { type: "number" },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "galley_versions",
    description: "List immutable version history for an entry.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, limit: { type: "number" } },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "galley_rollback",
    description: "Roll back an entry's draft or live published snapshot to a prior version number.",
    inputSchema: {
      type: "object",
      required: ["id", "targetVersion"],
      properties: {
        id: { type: "string" },
        targetVersion: { type: "number" },
        target: { type: "string", enum: ["draft", "live"] },
        message: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_publish",
    description:
      "Publish (or schedule via ISO publishedAt) an entry if all required CI checks pass and actor scope permits.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        expectedVersion: { type: "number" },
        publishedAt: { type: "string" },
        message: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_unpublish",
    description: "Take a live entry offline while keeping its draft and version history intact.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, message: { type: "string" } },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_get_check_rubrics",
    description:
      "Fetch CI review rubrics, current draft snapshot, and open human review notes so your coding agent can review the draft with zero CMS LLM API key.",
    inputSchema: {
      type: "object",
      required: ["entryId"],
      properties: { entryId: { type: "string" } },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "galley_submit_check",
    description:
      "Submit a CI-style Check Run (pass | warn | fail | pending) with structured annotations pinned to (entryId, version).",
    inputSchema: {
      type: "object",
      required: ["entryId", "checkName", "status", "summary"],
      properties: {
        entryId: { type: "string" },
        version: { type: "number" },
        checkName: { type: "string" },
        status: { type: "string", enum: ["pass", "warn", "fail", "pending"] },
        summary: { type: "string" },
        annotations: { type: "array", items: { type: "object" } },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "galley_review_notes",
    description:
      "List open/resolved human review notes on an entry, add a note, or resolve an addressed note.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["list", "add", "resolve"] },
        entryId: { type: "string" },
        noteId: { type: "string" },
        body: { type: "string" },
        fieldPath: { type: "string" },
        blockId: { type: "string" },
        status: { type: "string", enum: ["open", "resolved"] },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_upload_media",
    description:
      "Upload an image (base64). GalleyCMS optimizes it internally (WebP responsive variants, EXIF strip, ThumbHash, optional 1200x630 OG variant) and returns mediaId.",
    inputSchema: {
      type: "object",
      required: ["filename", "alt", "base64"],
      properties: {
        filename: { type: "string" },
        alt: { type: "string" },
        base64: { type: "string" },
        generateOgVariant: { type: "boolean" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "galley_generate_og_card",
    description:
      "Render a crisp 1200x630 Open Graph PNG card internally (zero external services) and optionally attach it to an entry's seo.ogImageId.",
    inputSchema: {
      type: "object",
      properties: {
        entryId: { type: "string" },
        title: { type: "string" },
        subtitle: { type: "string" },
        eyebrow: { type: "string" },
        author: { type: "string" },
        date: { type: "string" },
        template: { type: "string", enum: ["editorial", "dark", "minimal"] },
        accentColor: { type: "string" },
        attachToEntry: { type: "boolean" },
        expectedVersion: { type: "number" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_preview_url",
    description:
      "Generate a time-limited HMAC-signed private preview URL on the Authoring plane for human inspection.",
    inputSchema: {
      type: "object",
      required: ["entryId"],
      properties: {
        entryId: { type: "string" },
        version: { type: "number" },
        ttlSeconds: { type: "number" },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_releases",
    description:
      "Create, inspect, add entries to, publish, or roll back atomic multi-entry Releases.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["list", "create", "add_entry", "publish", "rollback"] },
        releaseId: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        entryId: { type: "string" },
        entryIds: { type: "array", items: { type: "string" } },
        scheduledAt: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "galley_redirects",
    description: "List, create/update, or delete URL redirects (301/302/307/308).",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["list", "upsert", "delete"] },
        id: { type: "string" },
        fromPath: { type: "string" },
        toPath: { type: "string" },
        statusCode: { type: "number", enum: [301, 302, 307, 308] },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

export async function executeMcpTool(
  engine: AuthoringEngine,
  actor: Actor,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (toolName) {
    case "galley_describe":
      return engine.describeSchema();

    case "galley_list":
      return engine.listEntries(actor, {
        collection: typeof args.collection === "string" ? args.collection : undefined,
        kind: args.kind as "collection" | "page" | "single" | undefined,
        status: args.status as "draft" | "published" | "scheduled" | "archived" | undefined,
        query: typeof args.query === "string" ? args.query : undefined,
        limit: typeof args.limit === "number" ? args.limit : undefined,
        offset: typeof args.offset === "number" ? args.offset : undefined,
      });

    case "galley_get": {
      if (typeof args.id === "string" && args.id) {
        return engine.getEntry(actor, args.id, { includeRefs: true, includeChecks: true });
      }
      if (typeof args.collection === "string" && typeof args.slug === "string") {
        const entry = await engine.getEntryBySlug(actor, args.collection, args.slug);
        return engine.getEntry(actor, entry.id, { includeRefs: true, includeChecks: true });
      }
      throw new GalleyError("VALIDATION_ERROR", "Provide either id or collection + slug.", 400);
    }

    case "galley_save_draft":
      return engine.saveDraft(actor, {
        collection: String(args.collection ?? ""),
        id: typeof args.id === "string" ? args.id : undefined,
        expectedVersion:
          typeof args.expectedVersion === "number" ? args.expectedVersion : undefined,
        data: (args.data as Record<string, unknown>) ?? {},
        message: typeof args.message === "string" ? args.message : undefined,
      });

    case "galley_patch_draft":
      return engine.patchDraft(actor, {
        id: String(args.id ?? ""),
        expectedVersion: Number(args.expectedVersion),
        setFields: args.setFields as Record<string, unknown> | undefined,
        markdownEdits: args.markdownEdits as readonly MarkdownSearchReplaceEdit[] | undefined,
        blockOps: args.blockOps as readonly BlockPatchOp[] | undefined,
        message: typeof args.message === "string" ? args.message : undefined,
      });

    case "galley_diff":
      return engine.diffEntry(actor, String(args.id ?? ""), {
        fromVersion: typeof args.fromVersion === "number" ? args.fromVersion : undefined,
        toVersion: typeof args.toVersion === "number" ? args.toVersion : undefined,
      });

    case "galley_versions":
      return engine.listVersions(
        actor,
        String(args.id ?? ""),
        typeof args.limit === "number" ? args.limit : 50,
      );

    case "galley_rollback":
      return engine.rollbackEntry(actor, {
        id: String(args.id ?? ""),
        targetVersion: Number(args.targetVersion),
        target: args.target === "draft" ? "draft" : "live",
        message: typeof args.message === "string" ? args.message : undefined,
      });

    case "galley_publish":
      return engine.publishEntry(actor, {
        id: String(args.id ?? ""),
        expectedVersion:
          typeof args.expectedVersion === "number" ? args.expectedVersion : undefined,
        publishedAt: typeof args.publishedAt === "string" ? args.publishedAt : undefined,
        message: typeof args.message === "string" ? args.message : undefined,
      });

    case "galley_unpublish":
      return engine.unpublishEntry(
        actor,
        String(args.id ?? ""),
        typeof args.message === "string" ? args.message : undefined,
      );

    case "galley_get_check_rubrics":
      return engine.getCheckRubrics(actor, String(args.entryId ?? ""));

    case "galley_submit_check":
      return engine.submitCheckRun(actor, {
        entryId: String(args.entryId ?? ""),
        version: typeof args.version === "number" ? args.version : undefined,
        checkName: String(args.checkName ?? ""),
        status: args.status as CheckStatus,
        summary: String(args.summary ?? ""),
        annotations: (args.annotations as readonly CheckAnnotation[] | undefined) ?? [],
      });

    case "galley_review_notes": {
      const action = String(args.action ?? "list");
      if (action === "list") {
        return engine.listReviewNotes(actor, String(args.entryId ?? ""), {
          status: args.status as "open" | "resolved" | undefined,
        });
      }
      if (action === "add") {
        return engine.addReviewNote(actor, {
          entryId: String(args.entryId ?? ""),
          body: String(args.body ?? ""),
          fieldPath: typeof args.fieldPath === "string" ? args.fieldPath : undefined,
          blockId: typeof args.blockId === "string" ? args.blockId : undefined,
        });
      }
      if (action === "resolve") {
        return engine.resolveReviewNote(actor, String(args.noteId ?? ""));
      }
      throw new GalleyError("VALIDATION_ERROR", `Unknown review_notes action "${action}".`, 400);
    }

    case "galley_upload_media": {
      const b64 = String(args.base64 ?? "");
      const bytes = new Uint8Array(Buffer.from(b64, "base64"));
      const media = await engine.uploadMedia(actor, {
        filename: String(args.filename ?? "upload.png"),
        alt: String(args.alt ?? ""),
        bytes,
        generateOgVariant: Boolean(args.generateOgVariant),
      });
      return {
        ...media,
        markdownEmbed: `![${media.alt}](media://${media.id})`,
      };
    }

    case "galley_generate_og_card":
      return engine.generateOgCard(actor, {
        entryId: typeof args.entryId === "string" ? args.entryId : undefined,
        title: typeof args.title === "string" ? args.title : undefined,
        subtitle: typeof args.subtitle === "string" ? args.subtitle : undefined,
        eyebrow: typeof args.eyebrow === "string" ? args.eyebrow : undefined,
        author: typeof args.author === "string" ? args.author : undefined,
        date: typeof args.date === "string" ? args.date : undefined,
        template: typeof args.template === "string" ? args.template : undefined,
        accentColor: typeof args.accentColor === "string" ? args.accentColor : undefined,
        attachToEntry: Boolean(args.attachToEntry),
        expectedVersion:
          typeof args.expectedVersion === "number" ? args.expectedVersion : undefined,
      });

    case "galley_preview_url":
      return engine.createPreviewLink(actor, String(args.entryId ?? ""), {
        version: typeof args.version === "number" ? args.version : undefined,
        ttlSeconds: typeof args.ttlSeconds === "number" ? args.ttlSeconds : undefined,
      });

    case "galley_releases": {
      const action = String(args.action ?? "list");
      if (action === "list") return engine.listReleases(actor);
      if (action === "create") {
        return engine.createRelease(actor, {
          name: String(args.name ?? ""),
          description: typeof args.description === "string" ? args.description : undefined,
          entryIds: Array.isArray(args.entryIds) ? (args.entryIds as string[]) : undefined,
          scheduledAt: typeof args.scheduledAt === "string" ? args.scheduledAt : undefined,
        });
      }
      if (action === "add_entry") {
        return engine.addReleaseEntry(
          actor,
          String(args.releaseId ?? ""),
          String(args.entryId ?? ""),
        );
      }
      if (action === "publish") {
        return engine.publishRelease(actor, String(args.releaseId ?? ""));
      }
      if (action === "rollback") {
        return engine.rollbackRelease(actor, String(args.releaseId ?? ""));
      }
      throw new GalleyError("VALIDATION_ERROR", `Unknown releases action "${action}".`, 400);
    }

    case "galley_redirects": {
      const action = String(args.action ?? "list");
      if (action === "list") return engine.listRedirects(actor);
      if (action === "upsert") {
        return engine.upsertRedirect(actor, {
          fromPath: String(args.fromPath ?? ""),
          toPath: String(args.toPath ?? ""),
          statusCode:
            typeof args.statusCode === "number" ? (args.statusCode as 301 | 302 | 307 | 308) : 301,
        });
      }
      if (action === "delete") {
        return { deleted: await engine.deleteRedirect(actor, String(args.id ?? "")) };
      }
      throw new GalleyError("VALIDATION_ERROR", `Unknown redirects action "${action}".`, 400);
    }

    default:
      throw new GalleyError("NOT_FOUND", `Unknown MCP tool "${toolName}".`, 404);
  }
}

interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

async function handleSingleRpc(
  engine: AuthoringEngine,
  actor: Actor,
  rpc: JsonRpcRequest,
): Promise<Record<string, unknown> | null> {
  const id = rpc.id ?? null;
  const method = rpc.method ?? "";
  const params = rpc.params ?? {};

  // JSON-RPC notifications (no id) require no response payload
  if (method.startsWith("notifications/")) {
    return null;
  }

  try {
    switch (method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: {},
              resources: {},
              prompts: {},
            },
            serverInfo: {
              name: "galleycms",
              version: "1.0.0",
            },
          },
        };

      case "ping":
        return { jsonrpc: "2.0", id, result: {} };

      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: GALLEY_MCP_TOOLS },
        };

      case "tools/call": {
        const name = String(params.name ?? "");
        const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
        try {
          const result = await executeMcpTool(engine, actor, name, args);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            },
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : "Tool execution failed.";
          const payload = err instanceof GalleyError ? err.toJSON() : { error: { message } };
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
            },
          };
        }
      }

      case "resources/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              {
                uri: "galley://schema",
                name: "GalleyCMS Content Schema",
                description: "All collections, page templates, blocks, singles, and check rubrics.",
                mimeType: "application/json",
              },
              ...Object.values(GALLEY_SKILLS).map((s) => ({
                uri: s.uri,
                name: s.name,
                description: s.description,
                mimeType: "text/markdown",
              })),
            ],
          },
        };

      case "resources/read": {
        const uri = String(params.uri ?? "");
        if (uri === "galley://schema") {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: "application/json",
                  text: JSON.stringify(engine.describeSchema(), null, 2),
                },
              ],
            },
          };
        }
        const skill = Object.values(GALLEY_SKILLS).find((s) => s.uri === uri);
        if (skill) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [{ uri, mimeType: "text/markdown", text: skill.content }],
            },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown resource URI "${uri}".` },
        };
      }

      case "prompts/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            prompts: [
              {
                name: "review_entry",
                description:
                  "Run a zero-API-key CI review of a GalleyCMS draft against its rubrics and submit structured Check Runs.",
                arguments: [{ name: "entryId", description: "Entry ID to review", required: true }],
              },
              {
                name: "sync_preview_layout",
                description:
                  "Guide for reconciling Showing frontend layouts and CSS into Authoring-only previews.",
                arguments: [],
              },
            ],
          },
        };

      case "prompts/get": {
        const promptName = String(params.name ?? "");
        const promptArgs = (params.arguments as Record<string, string> | undefined) ?? {};
        if (promptName === "review_entry") {
          const entryId = promptArgs.entryId ?? "<entryId>";
          return {
            jsonrpc: "2.0",
            id,
            result: {
              description: "Zero-API-key CI content review prompt",
              messages: [
                {
                  role: "user",
                  content: {
                    type: "text",
                    text: `${GALLEY_SKILLS.review.content}\n\nTarget entryId: ${entryId}\nCall \`galley_get_check_rubrics\` for this entry now, review the draft carefully, and submit each rubric result with \`galley_submit_check\`.`,
                  },
                },
              ],
            },
          };
        }
        if (promptName === "sync_preview_layout") {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              description: "Showing-to-Authoring preview layout sync guide",
              messages: [
                {
                  role: "user",
                  content: { type: "text", text: GALLEY_SKILLS.previewSync.content },
                },
              ],
            },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown prompt "${promptName}".` },
        };
      }

      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method "${method}" not found.` },
        };
    }
  } catch (err) {
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message: err instanceof Error ? err.message : "Internal MCP error",
      },
    };
  }
}

/**
 * Standards-compliant, zero-dependency Streamable HTTP MCP endpoint handler.
 */
export async function handleMcpHttpRequest(
  engine: AuthoringEngine,
  actor: Actor,
  request: Request,
): Promise<Response> {
  if (request.method === "GET") {
    return Response.json(
      {
        name: "galleycms",
        protocol: "mcp-streamable-http",
        protocolVersion: MCP_PROTOCOL_VERSION,
        tools: GALLEY_MCP_TOOLS.map((t) => t.name),
      },
      { headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION } },
    );
  }

  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  }

  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON payload." } },
      { status: 400 },
    );
  }

  if (Array.isArray(parsed)) {
    const responses = (
      await Promise.all(
        parsed.map((item) => handleSingleRpc(engine, actor, item as JsonRpcRequest)),
      )
    ).filter((r): r is Record<string, unknown> => r !== null);
    if (responses.length === 0) return new Response(null, { status: 202 });
    return Response.json(responses, {
      headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION },
    });
  }

  const response = await handleSingleRpc(engine, actor, parsed as JsonRpcRequest);
  if (response === null) {
    return new Response(null, { status: 202 });
  }
  return Response.json(response, {
    headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION },
  });
}
