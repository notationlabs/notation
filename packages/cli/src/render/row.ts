import { stripVTControlCharacters } from "node:util";
import type { Style } from "../style";

export type Action = "create" | "update" | "replace" | "delete";
export type Status = "running" | "waiting" | "stopped" | "failed" | "not-run";

const symbols = {
  create: "+",
  update: "~",
  replace: "±",
  delete: "-",
} as const;
export const colours = {
  create: "green",
  update: "yellow",
  replace: "yellow",
  delete: "red",
} as const;

const doing = {
  create: "creating",
  update: "updating",
  replace: "replacing",
  delete: "deleting",
} as const;

export function symbol(style: Style, action: Action): string {
  return style(colours[action], symbols[action]);
}

export function statusSymbol(style: Style, status: Status): string {
  switch (status) {
    case "running":
      return style("yellow", "○");
    case "waiting":
    case "stopped":
      return style("yellow", "!");
    case "failed":
      return style("red", "✗");
    case "not-run":
      return style("dim", "–");
  }
}

/**
 * The row of a change. The symbol is that of the action, or of the status if
 * there is one, and then the action comes after the ID.
 */
export function row(
  style: Style,
  action: Action,
  id: string,
  { status, seconds }: { status?: Status; seconds?: string } = {},
): string {
  const said = status && statusText(action, status);
  const notes = [said, seconds && `${seconds}s`].filter(Boolean).join(", ");
  return [
    `${status ? statusSymbol(style, status) : symbol(style, action)} ${resourceId(style, action, id)}`,
    ...(notes ? [style("dim", notes)] : []),
  ].join("  ");
}

function statusText(action: Action, status: Status): string | undefined {
  switch (status) {
    case "running":
    case "waiting":
      return doing[action];
    case "failed":
      return `${action} failed`;
    case "stopped":
      return `${action} started, and may still finish`;
    case "not-run":
      return undefined;
  }
}

export function resourceId(style: Style, action: Action, id: string): string {
  return style([colours[action], "bold"], id);
}

/** Lines below a row, which start in the column of the ID. */
export function indent(lines: string[]): string[] {
  return lines.map((line) => `  ${line}`);
}

/** The width of a line on the screen, without its colour codes. */
export function width(line: string): number {
  return [...stripVTControlCharacters(line)].length;
}

const colourCode = /(\x1b\[[0-9;]*m)/;

/** Cuts a line that is wider than `columns`, and keeps its colours. */
export function cut(line: string, columns = Infinity): string {
  if (width(line) <= columns) return line;
  let room = columns - 1;
  let out = "";
  for (const part of line.split(colourCode)) {
    if (colourCode.test(part)) {
      out += part;
    } else {
      const text = [...part].slice(0, room);
      room -= text.length;
      out += text.join("");
    }
    if (room <= 0) break;
  }
  return `${out}…${out === stripVTControlCharacters(out) ? "" : "\x1b[0m"}`;
}

/** Breaks plain text between words, into lines of at most `columns`. */
export function wrap(text: string, columns = Infinity): string[] {
  return text.split("\n").flatMap((line) => {
    const lines: string[] = [];
    let current = "";
    for (const word of line.split(" ")) {
      if (current && current.length + 1 + word.length > columns) {
        lines.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    return [...lines, current];
  });
}

export type Count = {
  count: number;
  /** An action, or the symbol of another kind of count. */
  kind: Action | "failed" | "not-run" | "unchanged" | "kept";
  text: string;
};

/** The counts as a list, without the ones that are zero. */
export function tally(style: Style, counts: Count[]): string[] {
  return counts
    .filter(({ count }) => count > 0)
    .map(({ count, kind, text }) => {
      const mark =
        kind === "failed" || kind === "not-run"
          ? statusSymbol(style, kind)
          : kind === "unchanged"
            ? style("dim", "·")
            : kind === "kept"
              ? style("yellow", "!")
              : symbol(style, kind);
      return `  ${mark} ${count} ${text}`;
    });
}
