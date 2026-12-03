import { type BlueprintError, propertyKey, errorId } from "./blueprint.ts";
import type { MessageMatcher } from "./dialect.ts";

// The message that tells an error apart from the other errors with its code.
// An error without a message needs no message when the other errors with its
// code all have one: their matchers then have more constraints and win.
export function messageMatcher(
  error: BlueprintError,
  errors: BlueprintError[],
): MessageMatcher | undefined {
  const same = errors.filter((other) => other.code === error.code);
  if (error.code !== undefined && same.length === 1) return undefined;

  if (!error.message) {
    const withoutMessage = same.filter((other) => !other.message).length;
    if (error.code === undefined || withoutMessage > 1) {
      throw new Error(
        `The error ${errorId(error)} has neither a code of its own nor a message to match`,
      );
    }
    return undefined;
  }

  const parts = error.message.split(/\{[^}]+\}/);
  if (parts.length === 1) return error.message;
  return {
    matches: `^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`,
  };
}

// An input member is named by its field's path, with `_` for each dot.
export function member(path: string): string {
  return path.replace(/\./g, "_");
}

export function pascal(name: string): string {
  return name
    .replace(/(^|[_-])([a-z0-9])/g, (_, __, c: string) => c.toUpperCase())
    .replace(/^[a-z]/, (c) => c.toUpperCase());
}

// Builds an object literal from dotted paths.
export function literal(entries: (readonly [string, string])[]): string {
  type Tree = { [member: string]: Tree | string };
  const tree: Tree = {};

  for (const [expression, path] of entries) {
    const segments = path.split(".");
    let node = tree;
    for (const segment of segments.slice(0, -1)) {
      node = (node[segment] ??= {}) as Tree;
    }
    node[segments.at(-1)!] = expression;
  }

  const print = (node: Tree | string): string => {
    if (typeof node === "string") return node;
    return `{ ${Object.entries(node)
      .map(([member, value]) => `${propertyKey(member)}: ${print(value)},`)
      .join(" ")} }`;
  };

  return print(tree);
}

export function kebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
}

export function lowerFirst(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/** Splits text into lines of at most `width` characters, at spaces. */
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";

  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }

  if (line) out.push(line);
  return out;
}
