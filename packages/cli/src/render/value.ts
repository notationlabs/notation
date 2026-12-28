import type { PlanNode } from "@notation/core";
import { diffLines } from "./line-diff";
import type { DetailLine } from "./diff";

/**
 * One changed part of a resource's params. A side that is absent wasn't set.
 * `{ $unknown: "after-apply" }` stands for a value that isn't known yet, and
 * `{ $hidden: true }` for one that must not be printed.
 */
export type FieldChange = NonNullable<PlanNode["changes"]>[number];

/** A change to a longer value prints only the lines that changed. */
const LONG_VALUE = 60;

/**
 * The lines for a changed field. `notes` go after the values, such as
 * `forces replacement`.
 */
export function fieldLines(
  { field, before, after }: FieldChange,
  notes: { before?: string; after?: string } = {},
): DetailLine[] {
  if (isHidden(before) || isHidden(after)) {
    const what =
      before === undefined
        ? "added"
        : after === undefined
          ? "removed"
          : "changed";
    const note = notes.after ?? notes.before;
    return [
      {
        kind: "notice",
        text: `${field}: secret ${what}${note ? `  # ${note}` : ""}`,
      },
    ];
  }

  const [old, now] = [lines(before), lines(after)];
  if (old && now && (old.length > 1 || now.length > 1)) {
    const changed = diffLines(old, now);
    if (!changed) {
      return [
        {
          kind: "notice",
          text: `${field}: changed, from ${old.length} to ${now.length} lines${comment(notes.after)}`,
        },
      ];
    }
    return changed.map(({ kind, text }, index) => ({
      kind,
      text: `${field}: ${text.trim()}${index === changed.length - 1 ? comment(notes.after) : ""}`,
    }));
  }
  return [
    ...(before === undefined
      ? []
      : [
          {
            kind: "removed" as const,
            text: `${field}: ${format(before)}${comment(notes.before ?? (after === undefined ? notes.after : undefined))}`,
          },
        ]),
    ...(after === undefined
      ? []
      : [
          {
            kind: "added" as const,
            text: `${field}: ${format(after)}${comment(notes.after)}`,
          },
        ]),
  ];
}

function comment(note: string | undefined): string {
  return note ? `  # ${note}` : "";
}

function format(value: unknown): string {
  return isUnknown(value) ? "(known after deploy)" : JSON.stringify(value);
}

/**
 * The lines of a long value, or its only line. A string that contains a JSON
 * document, such as a policy, is split like the document.
 */
function lines(value: unknown): string[] | undefined {
  if (value === undefined || isUnknown(value)) return undefined;
  const text = JSON.stringify(value);
  if (typeof value === "string") {
    const parsed = parseDocument(value);
    if (parsed !== undefined)
      return JSON.stringify(parsed, null, 2).split("\n");
    return value.includes("\n") ? value.split("\n") : [text];
  }
  return text.length > LONG_VALUE && typeof value === "object"
    ? JSON.stringify(value, null, 2).split("\n")
    : [text];
}

function parseDocument(text: string): unknown {
  if (text.length <= LONG_VALUE || !/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function hasMarker(value: unknown, marker: string): boolean {
  return typeof value === "object" && value !== null && marker in value;
}

const isHidden = (value: unknown) => hasMarker(value, "$hidden");
const isUnknown = (value: unknown) => hasMarker(value, "$unknown");
