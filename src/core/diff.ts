import { canonicalJson } from "./crypto.js";
import type { BlockInstance } from "./types.js";

export interface DiffLine {
  readonly type: "equal" | "add" | "remove";
  readonly text: string;
  readonly oldLine?: number;
  readonly newLine?: number;
}

export interface FieldDiff {
  readonly field: string;
  readonly kind: "added" | "removed" | "changed";
  readonly before?: unknown;
  readonly after?: unknown;
  readonly lineDiff?: readonly DiffLine[];
  readonly unifiedDiff?: string;
}

export interface BlockDiff {
  readonly blockId: string;
  readonly blockType: string;
  readonly kind: "added" | "removed" | "modified" | "moved";
  readonly oldIndex?: number;
  readonly newIndex?: number;
  readonly fieldDiffs?: readonly FieldDiff[];
}

export interface EntryDiff {
  readonly hasChanges: boolean;
  readonly fieldDiffs: readonly FieldDiff[];
  readonly blockDiffs: readonly BlockDiff[];
  readonly summary: string;
}

/**
 * Computes a clean line-by-line LCS diff for Markdown and multi-line text fields.
 */
export function diffLines(beforeText: string, afterText: string): readonly DiffLine[] {
  const a = beforeText === "" ? [] : beforeText.split(/\r?\n/);
  const b = afterText === "" ? [] : afterText.split(/\r?\n/);

  // Cap O(N*M) matrix size for huge documents by falling back to prefix/suffix trim
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const result: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    result.push({ type: "equal", text: a[i]!, oldLine: i + 1, newLine: i + 1 });
  }

  if (midA.length * midB.length > 250_000) {
    for (let i = 0; i < midA.length; i++) {
      result.push({ type: "remove", text: midA[i]!, oldLine: prefix + i + 1 });
    }
    for (let j = 0; j < midB.length; j++) {
      result.push({ type: "add", text: midB[j]!, newLine: prefix + j + 1 });
    }
  } else {
    const m = midA.length;
    const n = midB.length;
    const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i]![j] = dp[i + 1]![j + 1]! + 1;
        } else {
          dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        result.push({
          type: "equal",
          text: midA[i]!,
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
        });
        i++;
        j++;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        result.push({ type: "remove", text: midA[i]!, oldLine: prefix + i + 1 });
        i++;
      } else {
        result.push({ type: "add", text: midB[j]!, newLine: prefix + j + 1 });
        j++;
      }
    }
    while (i < m) {
      result.push({ type: "remove", text: midA[i]!, oldLine: prefix + i + 1 });
      i++;
    }
    while (j < n) {
      result.push({ type: "add", text: midB[j]!, newLine: prefix + j + 1 });
      j++;
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    result.push({ type: "equal", text: a[oldIdx]!, oldLine: oldIdx + 1, newLine: newIdx + 1 });
  }

  return result;
}

export function formatUnifiedDiff(lines: readonly DiffLine[], context = 3): string {
  const changedIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.type !== "equal") changedIndices.push(i);
  }
  if (changedIndices.length === 0) return "";

  const out: string[] = [];
  let idx = 0;
  while (idx < changedIndices.length) {
    const start = Math.max(0, changedIndices[idx]! - context);
    let end = Math.min(lines.length - 1, changedIndices[idx]! + context);
    while (idx + 1 < changedIndices.length && changedIndices[idx + 1]! - context <= end + 1) {
      idx++;
      end = Math.min(lines.length - 1, changedIndices[idx]! + context);
    }
    const hunk = lines.slice(start, end + 1);
    const oldStart = hunk.find((l) => l.oldLine !== undefined)?.oldLine ?? 1;
    const newStart = hunk.find((l) => l.newLine !== undefined)?.newLine ?? 1;
    const oldCount = hunk.filter((l) => l.type !== "add").length;
    const newCount = hunk.filter((l) => l.type !== "remove").length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const line of hunk) {
      const prefix = line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
      out.push(`${prefix}${line.text}`);
    }
    idx++;
  }
  return out.join("\n");
}

function diffBlocksArray(
  beforeBlocks: readonly BlockInstance[],
  afterBlocks: readonly BlockInstance[],
): readonly BlockDiff[] {
  const beforeMap = new Map<string, { block: BlockInstance; index: number }>();
  const afterMap = new Map<string, { block: BlockInstance; index: number }>();

  beforeBlocks.forEach((b, index) => {
    const id = b.id ?? `${b.type}#${index}`;
    beforeMap.set(id, { block: b, index });
  });
  afterBlocks.forEach((b, index) => {
    const id = b.id ?? `${b.type}#${index}`;
    afterMap.set(id, { block: b, index });
  });

  const diffs: BlockDiff[] = [];

  for (const [id, beforeEntry] of beforeMap) {
    const afterEntry = afterMap.get(id);
    if (!afterEntry) {
      diffs.push({
        blockId: id,
        blockType: beforeEntry.block.type,
        kind: "removed",
        oldIndex: beforeEntry.index,
      });
      continue;
    }
    const innerDiffs = diffRecordFields(beforeEntry.block, afterEntry.block);
    if (innerDiffs.length > 0) {
      diffs.push({
        blockId: id,
        blockType: afterEntry.block.type,
        kind: "modified",
        oldIndex: beforeEntry.index,
        newIndex: afterEntry.index,
        fieldDiffs: innerDiffs,
      });
    } else if (beforeEntry.index !== afterEntry.index) {
      diffs.push({
        blockId: id,
        blockType: afterEntry.block.type,
        kind: "moved",
        oldIndex: beforeEntry.index,
        newIndex: afterEntry.index,
      });
    }
  }

  for (const [id, afterEntry] of afterMap) {
    if (!beforeMap.has(id)) {
      diffs.push({
        blockId: id,
        blockType: afterEntry.block.type,
        kind: "added",
        newIndex: afterEntry.index,
      });
    }
  }

  return diffs;
}

function diffRecordFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  markdownFields: ReadonlySet<string> = new Set(),
): readonly FieldDiff[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const diffs: FieldDiff[] = [];

  for (const key of keys) {
    const hasBefore = key in before && before[key] !== undefined;
    const hasAfter = key in after && after[key] !== undefined;
    const bVal = before[key];
    const aVal = after[key];

    if (!hasBefore && hasAfter) {
      diffs.push({ field: key, kind: "added", after: aVal });
    } else if (hasBefore && !hasAfter) {
      diffs.push({ field: key, kind: "removed", before: bVal });
    } else if (canonicalJson(bVal) !== canonicalJson(aVal)) {
      if (
        typeof bVal === "string" &&
        typeof aVal === "string" &&
        (markdownFields.has(key) || bVal.includes("\n") || aVal.includes("\n"))
      ) {
        const lineDiff = diffLines(bVal, aVal);
        diffs.push({
          field: key,
          kind: "changed",
          before: bVal,
          after: aVal,
          lineDiff,
          unifiedDiff: formatUnifiedDiff(lineDiff),
        });
      } else {
        diffs.push({ field: key, kind: "changed", before: bVal, after: aVal });
      }
    }
  }

  return diffs;
}

export function diffEntryData(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
  options?: { readonly markdownFields?: readonly string[]; readonly blocksField?: string },
): EntryDiff {
  const base = before ?? {};
  const markdownSet = new Set(options?.markdownFields ?? []);
  const blocksField = options?.blocksField;

  let blockDiffs: readonly BlockDiff[] = [];
  const filteredBefore = { ...base };
  const filteredAfter = { ...after };

  if (blocksField && (Array.isArray(base[blocksField]) || Array.isArray(after[blocksField]))) {
    const bArr = Array.isArray(base[blocksField]) ? (base[blocksField] as BlockInstance[]) : [];
    const aArr = Array.isArray(after[blocksField]) ? (after[blocksField] as BlockInstance[]) : [];
    blockDiffs = diffBlocksArray(bArr, aArr);
    delete filteredBefore[blocksField];
    delete filteredAfter[blocksField];
  }

  const fieldDiffs = diffRecordFields(filteredBefore, filteredAfter, markdownSet);
  const hasChanges = fieldDiffs.length > 0 || blockDiffs.length > 0;

  const summaryParts: string[] = [];
  if (fieldDiffs.length > 0) {
    summaryParts.push(`${fieldDiffs.length} field${fieldDiffs.length === 1 ? "" : "s"} changed`);
  }
  if (blockDiffs.length > 0) {
    summaryParts.push(`${blockDiffs.length} block${blockDiffs.length === 1 ? "" : "s"} changed`);
  }

  return {
    hasChanges,
    fieldDiffs,
    blockDiffs,
    summary: summaryParts.length > 0 ? summaryParts.join(", ") : "No changes",
  };
}
