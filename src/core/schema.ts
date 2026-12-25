import { ValidationError } from "./errors.js";
import type { CheckAnnotation, EntryRecord, SeoMetadata } from "./types.js";

/**
 * Minimal Standard Schema v1 interface (supported by Zod v3.24+/v4, Valibot, ArkType).
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly value: Output; readonly issues?: undefined }
      | { readonly issues: readonly StandardSchemaIssue[] }
      | Promise<
          | { readonly value: Output; readonly issues?: undefined }
          | { readonly issues: readonly StandardSchemaIssue[] }
        >;
    readonly types?: {
      readonly input: Input;
      readonly output: Output;
    };
  };
}

export interface StandardSchemaIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[];
}

export type InferSchemaOutput<S> =
  S extends StandardSchemaV1<unknown, infer Out> ? Out : Record<string, unknown>;

export type FieldHintKind = "markdown" | "ref" | "mediaRef" | "blocks" | "seo";

export interface FieldHint {
  readonly kind: FieldHintKind;
  readonly path: string;
  readonly targetCollection?: string;
  readonly many?: boolean;
}

export interface CheckRuleContext {
  readonly entry: EntryRecord;
  readonly data: Record<string, unknown>;
  readonly collection: AnyContentDefinition;
  readonly allPublishedPaths: ReadonlySet<string>;
}

export interface DeterministicCheckRule {
  readonly name: string;
  readonly description: string;
  readonly run: (
    ctx: CheckRuleContext,
  ) => readonly CheckAnnotation[] | Promise<readonly CheckAnnotation[]>;
}

export interface AgentCheckRubric {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly skillName?: string;
  readonly required?: boolean;
}

export interface PublishPolicy {
  readonly requiredChecks?: readonly string[];
  readonly requireHumanApproval?: boolean;
  readonly allowHumanOverride?: boolean;
}

export interface OgCardConfig {
  readonly template?: string;
  readonly accentColor?: string;
  readonly eyebrow?: string;
  readonly titleField?: string;
  readonly subtitleField?: string;
}

export interface CollectionDefinition<
  TSchema extends StandardSchemaV1<unknown, Record<string, unknown>> = StandardSchemaV1<
    unknown,
    Record<string, unknown>
  >,
> {
  readonly kind: "collection";
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly schema: TSchema;
  readonly jsonSchema?: Record<string, unknown>;
  readonly slugField: string;
  readonly titleField: string;
  readonly pathPrefix?: string;
  readonly markdownFields?: readonly string[];
  readonly refFields?: Readonly<Record<string, string>>;
  readonly mediaFields?: readonly string[];
  readonly seoField?: string;
  readonly ogCard?: OgCardConfig;
  readonly deterministicChecks?: readonly DeterministicCheckRule[];
  readonly agentChecks?: readonly AgentCheckRubric[];
  readonly publishPolicy?: PublishPolicy;
}

export interface BlockDefinition<
  TSchema extends StandardSchemaV1<unknown, Record<string, unknown>> = StandardSchemaV1<
    unknown,
    Record<string, unknown>
  >,
> {
  readonly type: string;
  readonly label: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly schema: TSchema;
  readonly jsonSchema?: Record<string, unknown>;
  readonly markdownFields?: readonly string[];
  readonly refFields?: Readonly<Record<string, string>>;
  readonly mediaFields?: readonly string[];
}

export interface PageTemplateDefinition<
  TSchema extends StandardSchemaV1<unknown, Record<string, unknown>> = StandardSchemaV1<
    unknown,
    Record<string, unknown>
  >,
> {
  readonly kind: "page";
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly schema: TSchema;
  readonly jsonSchema?: Record<string, unknown>;
  readonly blocks?: Readonly<Record<string, BlockDefinition>>;
  readonly blocksField?: string;
  readonly slugField: string;
  readonly titleField: string;
  readonly pathField: string;
  readonly markdownFields?: readonly string[];
  readonly refFields?: Readonly<Record<string, string>>;
  readonly mediaFields?: readonly string[];
  readonly seoField?: string;
  readonly ogCard?: OgCardConfig;
  readonly deterministicChecks?: readonly DeterministicCheckRule[];
  readonly agentChecks?: readonly AgentCheckRubric[];
  readonly publishPolicy?: PublishPolicy;
}

export interface SingleDefinition<
  TSchema extends StandardSchemaV1<unknown, Record<string, unknown>> = StandardSchemaV1<
    unknown,
    Record<string, unknown>
  >,
> {
  readonly kind: "single";
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly schema: TSchema;
  readonly jsonSchema?: Record<string, unknown>;
  readonly markdownFields?: readonly string[];
  readonly refFields?: Readonly<Record<string, string>>;
  readonly mediaFields?: readonly string[];
  readonly deterministicChecks?: readonly DeterministicCheckRule[];
  readonly agentChecks?: readonly AgentCheckRubric[];
  readonly publishPolicy?: PublishPolicy;
}

export type AnyContentDefinition = CollectionDefinition | PageTemplateDefinition | SingleDefinition;

export interface SiteConfig {
  readonly name: string;
  readonly baseUrl: string;
  readonly defaultOgImageUrl?: string;
  readonly twitterHandle?: string;
  readonly language?: string;
  readonly description?: string;
  readonly brandColor?: string;
}

export interface GalleySchemaConfig {
  readonly site?: SiteConfig;
  readonly collections?: Readonly<Record<string, Omit<CollectionDefinition, "kind" | "name">>>;
  readonly pages?: Readonly<Record<string, Omit<PageTemplateDefinition, "kind" | "name">>>;
  readonly singles?: Readonly<Record<string, Omit<SingleDefinition, "kind" | "name">>>;
  readonly defaultPublishPolicy?: PublishPolicy;
  readonly defaultDeterministicChecks?: readonly DeterministicCheckRule[];
  readonly defaultAgentChecks?: readonly AgentCheckRubric[];
}

export interface ResolvedGalleySchema {
  readonly site: SiteConfig;
  readonly definitions: ReadonlyMap<string, AnyContentDefinition>;
  readonly collections: ReadonlyMap<string, CollectionDefinition>;
  readonly pages: ReadonlyMap<string, PageTemplateDefinition>;
  readonly singles: ReadonlyMap<string, SingleDefinition>;
  readonly defaultPublishPolicy: PublishPolicy;
  readonly defaultDeterministicChecks: readonly DeterministicCheckRule[];
  readonly defaultAgentChecks: readonly AgentCheckRubric[];
}

export function block<TSchema extends StandardSchemaV1<unknown, Record<string, unknown>>>(input: {
  readonly label: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly schema: TSchema;
  readonly jsonSchema?: Record<string, unknown>;
  readonly markdownFields?: readonly string[];
  readonly refFields?: Readonly<Record<string, string>>;
  readonly mediaFields?: readonly string[];
}): Omit<BlockDefinition<TSchema>, "type"> {
  return input;
}

export function collection<
  TSchema extends StandardSchemaV1<unknown, Record<string, unknown>>,
>(input: {
  readonly label: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly schema: TSchema;
  readonly jsonSchema?: Record<string, unknown>;
  readonly slugField?: string;
  readonly titleField?: string;
  readonly pathPrefix?: string;
  readonly markdownFields?: readonly string[];
  readonly refFields?: Readonly<Record<string, string>>;
  readonly mediaFields?: readonly string[];
  readonly seoField?: string;
  readonly ogCard?: OgCardConfig;
  readonly deterministicChecks?: readonly DeterministicCheckRule[];
  readonly agentChecks?: readonly AgentCheckRubric[];
  readonly publishPolicy?: PublishPolicy;
}): Omit<CollectionDefinition<TSchema>, "kind" | "name"> {
  return {
    ...input,
    slugField: input.slugField ?? "slug",
    titleField: input.titleField ?? "title",
  };
}

export function pageTemplate<
  TSchema extends StandardSchemaV1<unknown, Record<string, unknown>>,
>(input: {
  readonly label: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly schema: TSchema;
  readonly jsonSchema?: Record<string, unknown>;
  readonly blocks?: Readonly<Record<string, Omit<BlockDefinition, "type">>>;
  readonly blocksField?: string;
  readonly slugField?: string;
  readonly titleField?: string;
  readonly pathField?: string;
  readonly markdownFields?: readonly string[];
  readonly refFields?: Readonly<Record<string, string>>;
  readonly mediaFields?: readonly string[];
  readonly seoField?: string;
  readonly ogCard?: OgCardConfig;
  readonly deterministicChecks?: readonly DeterministicCheckRule[];
  readonly agentChecks?: readonly AgentCheckRubric[];
  readonly publishPolicy?: PublishPolicy;
}): Omit<PageTemplateDefinition<TSchema>, "kind" | "name"> {
  const resolvedBlocks: Record<string, BlockDefinition> = {};
  if (input.blocks) {
    for (const [type, def] of Object.entries(input.blocks)) {
      resolvedBlocks[type] = { ...def, type };
    }
  }
  return {
    ...input,
    blocks: input.blocks ? resolvedBlocks : undefined,
    blocksField: input.blocksField ?? "blocks",
    slugField: input.slugField ?? "slug",
    titleField: input.titleField ?? "title",
    pathField: input.pathField ?? "path",
  };
}

export function single<TSchema extends StandardSchemaV1<unknown, Record<string, unknown>>>(input: {
  readonly label: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly schema: TSchema;
  readonly jsonSchema?: Record<string, unknown>;
  readonly markdownFields?: readonly string[];
  readonly refFields?: Readonly<Record<string, string>>;
  readonly mediaFields?: readonly string[];
  readonly deterministicChecks?: readonly DeterministicCheckRule[];
  readonly agentChecks?: readonly AgentCheckRubric[];
  readonly publishPolicy?: PublishPolicy;
}): Omit<SingleDefinition<TSchema>, "kind" | "name"> {
  return input;
}

/**
 * Lightweight, zero-dependency Standard Schema v1 validator for SEO metadata.
 * Also automatically enforced by AuthoringEngine on any entry's `seo` field.
 */
export const seoSchema: StandardSchemaV1<SeoMetadata | undefined, SeoMetadata | undefined> = {
  "~standard": {
    version: 1,
    vendor: "galleycms",
    validate(value: unknown) {
      if (value === undefined || value === null) {
        return { value: undefined };
      }
      if (typeof value !== "object" || Array.isArray(value)) {
        return { issues: [{ message: "seo must be an object." }] };
      }
      const record = value as Record<string, unknown>;
      const issues: StandardSchemaIssue[] = [];
      const checkOptString = (field: string, maxLen?: number) => {
        const v = record[field];
        if (v === undefined || v === null) return;
        if (typeof v !== "string") {
          issues.push({ message: `${field} must be a string.`, path: [field] });
        } else if (maxLen && v.length > maxLen) {
          issues.push({
            message: `${field} must be at most ${maxLen} characters.`,
            path: [field],
          });
        }
      };
      checkOptString("title", 200);
      checkOptString("description", 500);
      checkOptString("canonicalUrl", 2048);
      checkOptString("robots", 100);
      checkOptString("ogTitle", 200);
      checkOptString("ogDescription", 500);
      checkOptString("ogImageId", 128);
      checkOptString("ogCardTemplate", 64);

      if (
        record.twitterCard !== undefined &&
        record.twitterCard !== "summary" &&
        record.twitterCard !== "summary_large_image"
      ) {
        issues.push({
          message: 'twitterCard must be "summary" or "summary_large_image".',
          path: ["twitterCard"],
        });
      }
      if (
        record.jsonLdType !== undefined &&
        !["Article", "BlogPosting", "WebPage", "FAQPage", "Product", "None"].includes(
          String(record.jsonLdType),
        )
      ) {
        issues.push({
          message: "Invalid jsonLdType.",
          path: ["jsonLdType"],
        });
      }
      if (record.keywords !== undefined) {
        if (
          !Array.isArray(record.keywords) ||
          !record.keywords.every((k) => typeof k === "string")
        ) {
          issues.push({ message: "keywords must be an array of strings.", path: ["keywords"] });
        }
      }
      if (issues.length > 0) return { issues };
      return { value: record as SeoMetadata };
    },
  },
};

/**
 * Convenience Zod-compatible SEO field validator helper: `seo: zodSeoSchema(z).optional()`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function zodSeoSchema<Z extends Record<string, any>>(z: Z) {
  return z.object({
    title: z.string().max(200).optional(),
    description: z.string().max(500).optional(),
    canonicalUrl: z.string().max(2048).optional(),
    robots: z.string().max(100).optional(),
    ogTitle: z.string().max(200).optional(),
    ogDescription: z.string().max(500).optional(),
    ogImageId: z.string().max(128).nullable().optional(),
    ogCardTemplate: z.string().max(64).optional(),
    twitterCard: z.enum(["summary", "summary_large_image"]).optional(),
    jsonLdType: z
      .enum(["Article", "BlogPosting", "WebPage", "FAQPage", "Product", "None"])
      .optional(),
    keywords: z.array(z.string()).optional(),
  });
}

export function defineGalleySchema(config: GalleySchemaConfig): ResolvedGalleySchema {
  const definitions = new Map<string, AnyContentDefinition>();
  const collections = new Map<string, CollectionDefinition>();
  const pages = new Map<string, PageTemplateDefinition>();
  const singles = new Map<string, SingleDefinition>();

  const register = (name: string, def: AnyContentDefinition) => {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name)) {
      throw new ValidationError(
        `Invalid content definition name "${name}". Use letters, digits, hyphens, or underscores starting with a letter.`,
      );
    }
    if (definitions.has(name)) {
      throw new ValidationError(`Duplicate content definition name "${name}".`);
    }
    definitions.set(name, def);
  };

  for (const [name, col] of Object.entries(config.collections ?? {})) {
    const def: CollectionDefinition = { ...col, kind: "collection", name };
    register(name, def);
    collections.set(name, def);
  }
  for (const [name, page] of Object.entries(config.pages ?? {})) {
    const def: PageTemplateDefinition = { ...page, kind: "page", name };
    register(name, def);
    pages.set(name, def);
  }
  for (const [name, s] of Object.entries(config.singles ?? {})) {
    const def: SingleDefinition = { ...s, kind: "single", name };
    register(name, def);
    singles.set(name, def);
  }

  return {
    site: {
      name: config.site?.name ?? "GalleyCMS Site",
      baseUrl: (config.site?.baseUrl ?? "https://example.com").replace(/\/+$/, ""),
      defaultOgImageUrl: config.site?.defaultOgImageUrl,
      twitterHandle: config.site?.twitterHandle,
      language: config.site?.language ?? "en",
      description: config.site?.description,
      brandColor: config.site?.brandColor ?? "#0f766e",
    },
    definitions,
    collections,
    pages,
    singles,
    defaultPublishPolicy: config.defaultPublishPolicy ?? {},
    defaultDeterministicChecks: config.defaultDeterministicChecks ?? [],
    defaultAgentChecks: config.defaultAgentChecks ?? [],
  };
}

export async function validateWithSchema<T>(
  schema: StandardSchemaV1<unknown, T>,
  input: unknown,
  label = "data",
): Promise<T> {
  const result = await schema["~standard"].validate(input);
  if ("issues" in result && result.issues && result.issues.length > 0) {
    const formatted = result.issues.map((issue) => {
      const path = (issue.path ?? [])
        .map((segment) =>
          typeof segment === "object" && segment !== null && "key" in segment
            ? String(segment.key)
            : String(segment),
        )
        .join(".");
      return { path: path || label, message: issue.message };
    });
    throw new ValidationError(
      `Validation failed for ${label}: ${formatted.map((f) => `${f.path}: ${f.message}`).join("; ")}`,
      { issues: formatted },
    );
  }
  return (result as { readonly value: T }).value;
}

/**
 * Best-effort JSON Schema extraction for MCP & OpenAPI introspection.
 * Supports explicit `jsonSchema`, Zod v4 `toJSONSchema()`, or lightweight structural fallback.
 */
export function extractJsonSchema(
  schema: StandardSchemaV1,
  explicit?: Record<string, unknown>,
): Record<string, unknown> {
  if (explicit) return explicit;
  // Zod v4 exposes `toJSONSchema` on the z module or internal `_zod` metadata.
  const maybeZod = schema as unknown as Record<string, unknown>;
  if (typeof maybeZod.toJSONSchema === "function") {
    try {
      return (maybeZod.toJSONSchema as () => Record<string, unknown>)();
    } catch {
      // fall through
    }
  }
  // Inspect Zod v4 `_zod.def` or Zod v3 `_def` for object shapes
  const zodDef =
    (maybeZod._zod as { def?: Record<string, unknown> } | undefined)?.def ??
    (maybeZod._def as Record<string, unknown> | undefined);
  if (zodDef) {
    return introspectZodDef(zodDef);
  }
  return { type: "object", additionalProperties: true };
}

function introspectZodDef(def: Record<string, unknown>): Record<string, unknown> {
  const type = String(def.type ?? def.typeName ?? "");
  if (type === "object" || type === "ZodObject") {
    const rawShape =
      typeof def.shape === "function" ? (def.shape as () => Record<string, unknown>)() : def.shape;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    if (rawShape && typeof rawShape === "object") {
      for (const [key, fieldSchema] of Object.entries(rawShape as Record<string, unknown>)) {
        const fObj = fieldSchema as Record<string, unknown> | undefined;
        const fDef =
          (fObj?._zod as { def?: Record<string, unknown> } | undefined)?.def ??
          (fObj?._def as Record<string, unknown> | undefined);
        if (!fDef) {
          properties[key] = {};
          continue;
        }
        const fType = String(fDef.type ?? fDef.typeName ?? "");
        const isOptional =
          fType === "optional" ||
          fType === "ZodOptional" ||
          fType === "default" ||
          fType === "ZodDefault";
        if (!isOptional) required.push(key);
        properties[key] = introspectZodDef(fDef);
      }
    }
    return {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
    };
  }
  if (
    type === "optional" ||
    type === "ZodOptional" ||
    type === "default" ||
    type === "ZodDefault"
  ) {
    const inner = (def.innerType as Record<string, unknown> | undefined) ?? undefined;
    const innerDef =
      (inner?._zod as { def?: Record<string, unknown> } | undefined)?.def ??
      (inner?._def as Record<string, unknown> | undefined);
    return innerDef ? introspectZodDef(innerDef) : {};
  }
  if (type === "nullable" || type === "ZodNullable") {
    const inner = (def.innerType as Record<string, unknown> | undefined) ?? undefined;
    const innerDef =
      (inner?._zod as { def?: Record<string, unknown> } | undefined)?.def ??
      (inner?._def as Record<string, unknown> | undefined);
    const base = innerDef ? introspectZodDef(innerDef) : {};
    return { anyOf: [base, { type: "null" }] };
  }
  if (type === "string" || type === "ZodString") return { type: "string" };
  if (type === "number" || type === "ZodNumber" || type === "int") return { type: "number" };
  if (type === "boolean" || type === "ZodBoolean") return { type: "boolean" };
  if (type === "literal" || type === "ZodLiteral") {
    const values = Array.isArray(def.values) ? def.values : [def.value];
    return values.length === 1 ? { const: values[0] } : { enum: values };
  }
  if (type === "enum" || type === "ZodEnum") {
    const entries = def.entries as Record<string, unknown> | undefined;
    const values = Array.isArray(def.values) ? def.values : entries ? Object.values(entries) : [];
    return { type: "string", enum: values };
  }
  if (type === "array" || type === "ZodArray") {
    const elem = (def.element ?? def.type) as Record<string, unknown> | undefined;
    const elemDef =
      (elem?._zod as { def?: Record<string, unknown> } | undefined)?.def ??
      (elem?._def as Record<string, unknown> | undefined);
    return { type: "array", items: elemDef ? introspectZodDef(elemDef) : {} };
  }
  if (type === "record" || type === "ZodRecord") {
    return { type: "object", additionalProperties: true };
  }
  if (type === "union" || type === "ZodUnion" || type === "discriminatedUnion") {
    const options = Array.isArray(def.options) ? def.options : [];
    return {
      anyOf: options.map((opt: unknown) => {
        const o = opt as Record<string, unknown> | undefined;
        const oDef =
          (o?._zod as { def?: Record<string, unknown> } | undefined)?.def ??
          (o?._def as Record<string, unknown> | undefined);
        return oDef ? introspectZodDef(oDef) : {};
      }),
    };
  }
  return {};
}

export function describeSchemaForAgents(schema: ResolvedGalleySchema): Record<string, unknown> {
  const describeDef = (def: AnyContentDefinition) => ({
    name: def.name,
    kind: def.kind,
    label: def.label,
    description: def.description ?? null,
    instructions: def.instructions ?? null,
    ...(def.kind !== "single"
      ? {
          slugField: def.slugField,
          titleField: def.titleField,
          ...(def.kind === "collection" ? { pathPrefix: def.pathPrefix ?? null } : {}),
          ...(def.kind === "page"
            ? { pathField: def.pathField, blocksField: def.blocksField }
            : {}),
        }
      : {}),
    markdownFields: def.markdownFields ?? [],
    refFields: def.refFields ?? {},
    mediaFields: def.mediaFields ?? [],
    schema: extractJsonSchema(def.schema, def.jsonSchema),
    ...(def.kind === "page" && def.blocks
      ? {
          blocks: Object.values(def.blocks).map((b) => ({
            type: b.type,
            label: b.label,
            description: b.description ?? null,
            instructions: b.instructions ?? null,
            markdownFields: b.markdownFields ?? [],
            refFields: b.refFields ?? {},
            mediaFields: b.mediaFields ?? [],
            schema: extractJsonSchema(b.schema, b.jsonSchema),
          })),
        }
      : {}),
    publishPolicy: {
      ...schema.defaultPublishPolicy,
      ...def.publishPolicy,
    },
    agentChecks: [...schema.defaultAgentChecks, ...(def.agentChecks ?? [])].map((c) => ({
      name: c.name,
      description: c.description,
      required: c.required ?? false,
      skillName: c.skillName ?? null,
    })),
    deterministicChecks: [
      ...schema.defaultDeterministicChecks,
      ...(def.deterministicChecks ?? []),
    ].map((c) => ({
      name: c.name,
      description: c.description,
    })),
  });

  return {
    site: schema.site,
    collections: [...schema.collections.values()].map(describeDef),
    pages: [...schema.pages.values()].map(describeDef),
    singles: [...schema.singles.values()].map(describeDef),
  };
}
