import { analyzeMarkdown, isSafeHref } from "../core/markdown.js";
import type {
  AnyContentDefinition,
  CheckRuleContext,
  DeterministicCheckRule,
  PublishPolicy,
  ResolvedGalleySchema,
} from "../core/schema.js";
import type {
  CheckAnnotation,
  CheckRunRecord,
  EntryRecord,
  ReviewNoteRecord,
  SeoMetadata,
} from "../core/types.js";

export const DEFAULT_AI_CLICHE_PHRASES: readonly string[] = [
  "delve",
  "tapestry",
  "game changer",
  "game-changer",
  "paradigm shift",
  "cutting-edge",
  "best-in-class",
  "industry-leading",
  "seamlessly",
  "supercharge",
  "unlock the power",
  "in today's fast-paced world",
  "it's worth noting",
  "let's dive in",
  "at the end of the day",
  "stands as a testament",
  "marks a pivotal moment",
  "in conclusion,",
  "we're thrilled to announce",
  "we're excited to announce",
  "let that sink in",
  "read that again",
];

function collectMarkdownValues(
  data: Record<string, unknown>,
  def: AnyContentDefinition,
): Array<{ readonly fieldPath: string; readonly value: string; readonly blockId?: string }> {
  const results: Array<{ fieldPath: string; value: string; blockId?: string }> = [];
  for (const field of def.markdownFields ?? []) {
    const val = data[field];
    if (typeof val === "string") {
      results.push({ fieldPath: field, value: val });
    }
  }
  if (def.kind === "page" && def.blocksField && def.blocks) {
    const blocks = data[def.blocksField];
    if (Array.isArray(blocks)) {
      blocks.forEach((rawBlock, idx) => {
        if (!rawBlock || typeof rawBlock !== "object") return;
        const blockObj = rawBlock as Record<string, unknown>;
        const blockType = typeof blockObj.type === "string" ? blockObj.type : "";
        const blockDef = def.blocks?.[blockType];
        const blockId = typeof blockObj.id === "string" ? blockObj.id : `${blockType}#${idx}`;
        for (const field of blockDef?.markdownFields ?? []) {
          const val = blockObj[field];
          if (typeof val === "string") {
            results.push({
              fieldPath: `${def.blocksField}[${idx}].${field}`,
              value: val,
              blockId,
            });
          }
        }
      });
    }
  }
  return results;
}

export interface BannedPhrasesRuleOptions {
  readonly phrases?: readonly string[];
  readonly severity?: "error" | "warning";
}

/**
 * Deterministic check catching LLM-isms, corporate filler, and custom banned phrases.
 */
export function noBannedPhrasesRule(
  options: BannedPhrasesRuleOptions = {},
): DeterministicCheckRule {
  const phrases = options.phrases ?? DEFAULT_AI_CLICHE_PHRASES;
  const severity = options.severity ?? "error";

  return {
    name: "no-banned-phrases",
    description: "Flags banned words, corporate filler, and common AI-writing tells.",
    run(ctx: CheckRuleContext): readonly CheckAnnotation[] {
      const annotations: CheckAnnotation[] = [];
      const textTargets: Array<{ fieldPath: string; text: string; blockId?: string }> = [];

      // Check title/summary/headline strings + all markdown fields
      for (const key of ["title", "summary", "subtitle", "description"]) {
        const v = ctx.data[key];
        if (typeof v === "string") textTargets.push({ fieldPath: key, text: v });
      }
      for (const md of collectMarkdownValues(ctx.data, ctx.collection)) {
        textTargets.push({ fieldPath: md.fieldPath, text: md.value, blockId: md.blockId });
      }

      for (const target of textTargets) {
        const lines = target.text.split(/\r?\n/);
        let inFence = false;
        lines.forEach((line, idx) => {
          if (/^\s*```/.test(line)) {
            inFence = !inFence;
            return;
          }
          if (inFence) return;
          const lower = line.toLowerCase();
          for (const phrase of phrases) {
            const needle = phrase.toLowerCase();
            // Word boundary check for single words so "delve" doesn't match unrelated substrings
            const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const re = /^[a-z0-9-]+$/.test(needle)
              ? new RegExp(`\\b${escaped}\\b`, "i")
              : new RegExp(escaped, "i");
            if (re.test(lower)) {
              annotations.push({
                fieldPath: target.fieldPath,
                blockId: target.blockId,
                line: idx + 1,
                severity,
                ruleId: "no-banned-phrases",
                message: `Banned phrase or AI tell found: "${phrase}".`,
                suggestion: "Rewrite concretely in plain, direct language.",
              });
            }
          }
        });
      }

      return annotations;
    },
  };
}

export interface EmDashLimitRuleOptions {
  readonly maxCount?: number;
  readonly severity?: "error" | "warning";
}

/**
 * Deterministic check capping em-dashes and en-dashes outside code blocks.
 */
export function emDashLimitRule(options: EmDashLimitRuleOptions = {}): DeterministicCheckRule {
  const maxCount = options.maxCount ?? 0;
  const severity = options.severity ?? "warning";

  return {
    name: "em-dash-limit",
    description: `Enforces at most ${maxCount} em/en dashes outside code blocks.`,
    run(ctx: CheckRuleContext): readonly CheckAnnotation[] {
      const annotations: CheckAnnotation[] = [];
      for (const md of collectMarkdownValues(ctx.data, ctx.collection)) {
        const lines = md.value.split(/\r?\n/);
        let inFence = false;
        let total = 0;
        const hitLines: number[] = [];

        lines.forEach((line, idx) => {
          if (/^\s*```/.test(line)) {
            inFence = !inFence;
            return;
          }
          if (inFence) return;
          const withoutCode = line.replace(/`[^`]+`/g, "");
          const matches = withoutCode.match(/[—–]/g);
          if (matches && matches.length > 0) {
            total += matches.length;
            hitLines.push(idx + 1);
          }
        });

        if (total > maxCount) {
          annotations.push({
            fieldPath: md.fieldPath,
            blockId: md.blockId,
            line: hitLines[0],
            severity,
            ruleId: "em-dash-limit",
            message: `Found ${total} em/en dash(es) (limit: ${maxCount}) on lines ${hitLines.slice(0, 5).join(", ")}.`,
            suggestion: "Use periods, commas, colons, or parentheses instead.",
          });
        }
      }
      return annotations;
    },
  };
}

/**
 * Deterministic check enforcing Markdown structure:
 * - No H1 in body when entry already has a title field
 * - No skipped heading levels (e.g. H2 -> H4)
 * - Every Markdown image must have descriptive alt text
 * - Every Markdown link must use a safe URL scheme
 */
export function markdownStructureRule(): DeterministicCheckRule {
  return {
    name: "markdown-structure",
    description: "Validates heading hierarchy, image alt text, and link safety in Markdown fields.",
    run(ctx: CheckRuleContext): readonly CheckAnnotation[] {
      const annotations: CheckAnnotation[] = [];
      const hasSeparateTitle =
        ctx.collection.kind !== "single" && Boolean(ctx.data[ctx.collection.titleField]);

      for (const md of collectMarkdownValues(ctx.data, ctx.collection)) {
        const analysis = analyzeMarkdown(md.value);

        let prevLevel = hasSeparateTitle ? 1 : 0;
        for (const h of analysis.headings) {
          if (hasSeparateTitle && h.level === 1) {
            annotations.push({
              fieldPath: md.fieldPath,
              blockId: md.blockId,
              line: h.line,
              severity: "error",
              ruleId: "no-body-h1",
              message: `Do not use an H1 ("# ${h.text}") inside ${md.fieldPath}; the entry title renders as H1.`,
              suggestion: "Start body sections at H2 (##).",
            });
          } else if (prevLevel > 0 && h.level > prevLevel + 1) {
            annotations.push({
              fieldPath: md.fieldPath,
              blockId: md.blockId,
              line: h.line,
              severity: "warning",
              ruleId: "heading-hierarchy",
              message: `Skipped heading level from H${prevLevel} to H${h.level} ("${h.text}").`,
              suggestion: `Use H${prevLevel + 1} instead.`,
            });
          }
          prevLevel = h.level;
        }

        for (const img of analysis.images) {
          if (!img.alt.trim()) {
            annotations.push({
              fieldPath: md.fieldPath,
              blockId: md.blockId,
              line: img.line,
              severity: "error",
              ruleId: "image-alt-required",
              message: `Image "${img.src}" is missing alt text.`,
              suggestion: "Provide descriptive alt text inside ![alt text](...).",
            });
          }
        }

        for (const link of analysis.links) {
          if (!isSafeHref(link.href)) {
            annotations.push({
              fieldPath: md.fieldPath,
              blockId: md.blockId,
              line: link.line,
              severity: "error",
              ruleId: "unsafe-link-href",
              message: `Unsafe link URL "${link.href}".`,
              suggestion: "Use https://, http://, mailto:, /relative, or #anchor URLs.",
            });
          }
        }
      }

      return annotations;
    },
  };
}

/**
 * Deterministic SEO, SERP & Open Graph quality check:
 * - Optimal SEO title length (30-60 chars; errors if > 70)
 * - Optimal meta description length (110-160 chars; warns outside range)
 * - Valid canonical URL if specified
 * - Warns when no OG image or cover image is attached
 */
export function seoAndOgRule(): DeterministicCheckRule {
  return {
    name: "seo-and-og",
    description:
      "Validates SERP title/description bounds, canonical URLs, and Open Graph image readiness.",
    run(ctx: CheckRuleContext): readonly CheckAnnotation[] {
      if (ctx.collection.kind === "single") return [];
      const annotations: CheckAnnotation[] = [];
      const seoField = ctx.collection.seoField ?? "seo";
      const seo = (ctx.data[seoField] as SeoMetadata | undefined) ?? {};

      const title =
        seo.title ??
        (typeof ctx.data[ctx.collection.titleField] === "string"
          ? String(ctx.data[ctx.collection.titleField])
          : "");
      const description =
        seo.description ??
        (typeof ctx.data.summary === "string"
          ? ctx.data.summary
          : typeof ctx.data.description === "string"
            ? ctx.data.description
            : "");

      if (title.length > 65) {
        annotations.push({
          fieldPath: seo.title ? `${seoField}.title` : ctx.collection.titleField,
          severity: title.length > 80 ? "error" : "warning",
          ruleId: "serp-title-length",
          message: `SERP title is ${title.length} characters (Google typically truncates above ~60 chars).`,
          suggestion: "Keep title or seo.title between 30 and 60 characters.",
        });
      }

      if (!description.trim()) {
        annotations.push({
          fieldPath: `${seoField}.description`,
          severity: "warning",
          ruleId: "serp-description-missing",
          message: "Missing meta description (summary or seo.description).",
          suggestion: "Add a 120–160 character description for Google SERP and social previews.",
        });
      } else if (description.length < 70 || description.length > 165) {
        annotations.push({
          fieldPath: seo.description ? `${seoField}.description` : "summary",
          severity: "warning",
          ruleId: "serp-description-length",
          message: `Meta description is ${description.length} characters (optimal SERP range is 120–160 chars).`,
          suggestion: "Tighten or expand to 120–160 characters.",
        });
      }

      if (seo.canonicalUrl) {
        try {
          const parsed = new URL(seo.canonicalUrl);
          if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            throw new Error("Invalid scheme");
          }
        } catch {
          annotations.push({
            fieldPath: `${seoField}.canonicalUrl`,
            severity: "error",
            ruleId: "seo-canonical-invalid",
            message: `Invalid canonicalUrl "${seo.canonicalUrl}".`,
            suggestion: "Use a full https:// URL.",
          });
        }
      }

      const hasOgImage = Boolean(
        seo.ogImageId ||
        (typeof ctx.data.coverImage === "string" && ctx.data.coverImage) ||
        (typeof ctx.data.ogImage === "string" && ctx.data.ogImage),
      );
      if (!hasOgImage) {
        annotations.push({
          fieldPath: `${seoField}.ogImageId`,
          severity: "warning",
          ruleId: "og-image-missing",
          message: "No Open Graph or cover image set.",
          suggestion:
            "Upload an image or call generate_og_card to render a 1200x630 Open Graph card automatically.",
        });
      }

      return annotations;
    },
  };
}

/**
 * Verifies internal Markdown links resolve to published paths (when paths exist).
 */
export function internalLinksRule(
  options: { readonly allowPrefixes?: readonly string[] } = {},
): DeterministicCheckRule {
  const allowPrefixes = options.allowPrefixes ?? [];
  return {
    name: "internal-links",
    description: "Warns if internal Markdown links point to unknown paths.",
    run(ctx: CheckRuleContext): readonly CheckAnnotation[] {
      if (ctx.allPublishedPaths.size === 0) return [];
      const annotations: CheckAnnotation[] = [];
      for (const md of collectMarkdownValues(ctx.data, ctx.collection)) {
        const analysis = analyzeMarkdown(md.value);
        for (const link of analysis.links) {
          if (!link.isInternal) continue;
          const cleanPath = link.href.split(/[?#]/)[0] ?? link.href;
          if (cleanPath === "/") continue;
          if (allowPrefixes.some((prefix) => cleanPath.startsWith(prefix))) continue;
          if (!ctx.allPublishedPaths.has(cleanPath)) {
            annotations.push({
              fieldPath: md.fieldPath,
              blockId: md.blockId,
              line: link.line,
              severity: "warning",
              ruleId: "internal-link-unresolved",
              message: `Internal link "${cleanPath}" does not match any published GalleyCMS path or redirect.`,
              suggestion:
                "Verify the target path exists or publish the linked page in the same release.",
            });
          }
        }
      }
      return annotations;
    },
  };
}

export function builtinEditorialChecks(options?: {
  readonly bannedPhrases?: readonly string[];
  readonly maxEmDashes?: number;
  readonly allowLinkPrefixes?: readonly string[];
}): readonly DeterministicCheckRule[] {
  return [
    noBannedPhrasesRule({ phrases: options?.bannedPhrases }),
    emDashLimitRule({ maxCount: options?.maxEmDashes ?? 0 }),
    markdownStructureRule(),
    seoAndOgRule(),
    internalLinksRule({ allowPrefixes: options?.allowLinkPrefixes }),
  ];
}

export interface EvaluatedCheckStatus {
  readonly checkName: string;
  readonly required: boolean;
  readonly status: "pass" | "warn" | "fail" | "pending" | "stale" | "missing";
  readonly run: CheckRunRecord | null;
}

export interface PublishGateEvaluation {
  readonly allowed: boolean;
  readonly checks: readonly EvaluatedCheckStatus[];
  readonly openReviewNotes: number;
  readonly reasons: readonly string[];
}

export function evaluatePublishGate(
  entry: EntryRecord,
  def: AnyContentDefinition,
  schema: ResolvedGalleySchema,
  allRuns: readonly CheckRunRecord[],
  reviewNotes: readonly ReviewNoteRecord[],
): PublishGateEvaluation {
  const policy: PublishPolicy = {
    ...schema.defaultPublishPolicy,
    ...def.publishPolicy,
  };

  const agentRequired = [...schema.defaultAgentChecks, ...(def.agentChecks ?? [])]
    .filter((c) => c.required)
    .map((c) => c.name);

  const requiredSet = new Set<string>([...(policy.requiredChecks ?? []), ...agentRequired]);

  // Index latest run per checkName (prefer current draftVersion + draftHash)
  const latestByName = new Map<string, CheckRunRecord>();
  for (const run of allRuns) {
    const existing = latestByName.get(run.checkName);
    if (!existing) {
      latestByName.set(run.checkName, run);
      continue;
    }
    const runMatchesCurrent =
      run.version === entry.draftVersion && run.contentHash === entry.draftHash;
    const existingMatchesCurrent =
      existing.version === entry.draftVersion && existing.contentHash === entry.draftHash;
    if (runMatchesCurrent && !existingMatchesCurrent) {
      latestByName.set(run.checkName, run);
    } else if (runMatchesCurrent === existingMatchesCurrent && run.updatedAt > existing.updatedAt) {
      latestByName.set(run.checkName, run);
    }
  }

  const allCheckNames = new Set<string>([
    ...requiredSet,
    ...latestByName.keys(),
    ...[...schema.defaultDeterministicChecks, ...(def.deterministicChecks ?? [])].map(
      (r) => r.name,
    ),
    ...[...schema.defaultAgentChecks, ...(def.agentChecks ?? [])].map((r) => r.name),
  ]);

  const evaluated: EvaluatedCheckStatus[] = [];
  const reasons: string[] = [];

  for (const checkName of allCheckNames) {
    const required = requiredSet.has(checkName);
    const run = latestByName.get(checkName) ?? null;

    if (!run) {
      evaluated.push({ checkName, required, status: "missing", run: null });
      if (required) {
        reasons.push(
          `Required check "${checkName}" has not been run on version ${entry.draftVersion}.`,
        );
      }
      continue;
    }

    const isStale = run.version !== entry.draftVersion || run.contentHash !== entry.draftHash;
    if (isStale) {
      evaluated.push({ checkName, required, status: "stale", run });
      if (required) {
        reasons.push(
          `Required check "${checkName}" is stale (ran on v${run.version}, current draft is v${entry.draftVersion}).`,
        );
      }
      continue;
    }

    evaluated.push({ checkName, required, status: run.status, run });
    if (required && (run.status === "fail" || run.status === "pending")) {
      reasons.push(`Required check "${checkName}" status is "${run.status}": ${run.summary}`);
    }
  }

  const openNotes = reviewNotes.filter((n) => n.status === "open").length;
  if (openNotes > 0 && policy.requireHumanApproval) {
    reasons.push(`There ${openNotes === 1 ? "is" : "are"} ${openNotes} unresolved review note(s).`);
  }

  return {
    allowed: reasons.length === 0,
    checks: evaluated,
    openReviewNotes: openNotes,
    reasons,
  };
}
