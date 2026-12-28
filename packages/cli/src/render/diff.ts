import type { Style } from "../style";
import { cut, indent, width } from "./row";

/** A line below a row: a line of a diff, or a notice. */
export type DetailLine =
  | { kind: "removed" | "added"; text: string }
  | { kind: "notice"; text: string };

// A dark background with light text, so that it can be read whatever the
// colours of the terminal are. `styleText` has no format for 24-bit colours.
const lightText = "38;2;225;225;225";
const backgrounds = {
  removed: `${lightText};48;2;66;42;38`,
  added: `${lightText};48;2;38;59;42`,
};
const signs = { removed: ["red", "-"], added: ["green", "+"] } as const;

/**
 * The lines below a row that has a diff. Dotted lines separate the diff from
 * the notices, and the background of each changed line is as wide as the
 * widest line.
 */
export function detailBlock(
  style: Style,
  lines: DetailLine[],
  columns = Infinity,
): string[] {
  const texts = lines.map((line) =>
    line.kind === "notice"
      ? line.text
      : // One space on each side of the text, inside the background.
        cut(` ${line.text} `, columns - 3),
  );
  const widest = Math.min(
    Math.max(
      ...lines.map(({ kind }, index) =>
        kind === "notice" ? width(texts[index]!) : width(texts[index]!) + 1,
      ),
    ),
    columns - 2,
  );
  const rule = style("dim", "·".repeat(widest));

  const out: string[] = [];
  let inDiff: boolean | undefined;
  lines.forEach(({ kind }, index) => {
    const text = texts[index]!;
    if (inDiff !== (kind !== "notice")) {
      out.push(rule);
      inDiff = kind !== "notice";
    }
    out.push(kind === "notice" ? text : changedLine(style, kind, text, widest));
  });
  return indent([...out, rule]);
}

function changedLine(
  style: Style,
  kind: "removed" | "added",
  text: string,
  lineWidth: number,
): string {
  const [colour, sign] = signs[kind];
  const padded = text.padEnd(lineWidth - 1);
  const mark = style(colour, sign);
  // Without colour there's no background, so there's nothing to pad.
  if (mark === sign) return `${sign}${text.trimEnd()}`;
  // An older terminal would read a 24-bit colour as other formats.
  if ((process.stdout.getColorDepth?.() ?? 24) < 24) {
    return style(colour, `${sign}${text.trimEnd()}`);
  }
  const background = `\x1b[${backgrounds[kind]}m`;
  return `${background}${mark}${background}${padded}\x1b[0m`;
}
