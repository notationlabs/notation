import { type BlueprintError, propertyKey, errorId } from "./blueprint.ts";
import type { MessageMatcher } from "./dialect.ts";

// The message that tells an error apart from the other errors. An error with
// a code of its own needs no message. An error without a code is matched by
// its message, or by its status alone when no other error without a code has
// that status. An error without a message needs no message when the other
// errors with its code all have one: their matchers then have more
// constraints and win.
export function messageMatcher(
  error: BlueprintError,
  errors: BlueprintError[],
): MessageMatcher | undefined {
  if (error.code === undefined && !error.message) {
    const sameStatus = errors.filter(
      (other) => other.code === undefined && other.status === error.status,
    );
    if (error.status === undefined || sameStatus.length > 1) {
      throw new Error(
        `The error ${errorId(error)} has no code or message, and no status of its own`,
      );
    }
    return undefined;
  }

  const sameCode = errors.filter((other) => other.code === error.code);
  if (error.code !== undefined && sameCode.length === 1) return undefined;

  if (!error.message) {
    if (sameCode.filter((other) => !other.message).length > 1) {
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

type LiteralNode =
  | { kind: "value"; expression: string }
  | { kind: "object"; members: Map<string, LiteralNode> }
  | { kind: "list"; items: LiteralNode[] };

const KIND = { value: "a value", object: "an object", list: "a list" };

const SEGMENT = /^([^[\]]+)((?:\[(?:0|[1-9]\d*)\])*)$/;

// The members and list positions of a path, such as `a`, `0` and `b` for
// `a[0].b`.
function pathSegments(path: string, owner: string): (string | number)[] {
  return path.split(".").flatMap((part) => {
    if (part.includes("[]")) {
      throw new Error(
        `${owner} sends ${path}, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]`,
      );
    }
    const match = SEGMENT.exec(part);
    if (!match) throw new Error(`${owner} sends ${path}, which is not a path`);
    const positions = [...match[2]!.matchAll(/\d+/g)].map(Number);
    return [match[1]!, ...positions];
  });
}

function childOf(
  node: LiteralNode,
  segment: string | number,
): LiteralNode | undefined {
  if (node.kind === "list") return node.items[segment as number];
  if (node.kind === "object") return node.members.get(segment as string);
  return undefined;
}

function setChild(
  node: LiteralNode,
  segment: string | number,
  child: LiteralNode,
) {
  if (node.kind === "list") node.items[segment as number] = child;
  if (node.kind === "object") node.members.set(segment as string, child);
}

/**
 * Builds an object literal from request paths and their expressions. A path
 * is members joined by dots, and `[n]` is the entry at position n of a list:
 * `a[0].b` gives `{ a: [{ b: ... }] }`. `owner` names the call in errors.
 */
export function literal(
  entries: (readonly [expression: string, path: string])[],
  owner = "The request",
): string {
  const root: LiteralNode = { kind: "object", members: new Map() };

  for (const [expression, path] of entries) {
    const segments = pathSegments(path, owner);
    let node: LiteralNode = root;
    let at = "";
    for (const [i, segment] of segments.entries()) {
      const last = i === segments.length - 1;
      const kind = typeof segment === "number" ? "list" : "object";
      if (node.kind !== kind) {
        throw new Error(
          `${owner} sends ${path}, which uses ${at} as ${KIND[kind]}, but another path uses it as ${KIND[node.kind]}`,
        );
      }
      at =
        typeof segment === "number"
          ? `${at}[${segment}]`
          : at
            ? `${at}.${segment}`
            : segment;

      const existing = childOf(node, segment);

      if (last) {
        if (existing === undefined) {
          setChild(node, segment, { kind: "value", expression });
        } else if (existing.kind !== "value") {
          throw new Error(
            `${owner} sends a value to ${path}, but another path uses it as ${KIND[existing.kind]}`,
          );
        } else if (existing.expression !== expression) {
          throw new Error(`${owner} sends two values to ${path}`);
        }
        break;
      }

      if (existing) {
        node = existing;
      } else {
        const next = segments[i + 1]!;
        const child: LiteralNode =
          typeof next === "number"
            ? { kind: "list", items: [] }
            : { kind: "object", members: new Map() };
        setChild(node, segment, child);
        node = child;
      }
    }
  }

  const print = (node: LiteralNode, at: string): string => {
    if (node.kind === "value") return node.expression;
    if (node.kind === "list") {
      const items = Array.from(node.items, (item, i) => {
        if (item === undefined) {
          throw new Error(
            `${owner} sends entry ${node.items.length - 1} of ${at}, but not entry ${i}`,
          );
        }
        return print(item, `${at}[${i}]`);
      });
      return `[${items.join(", ")}]`;
    }
    return `{ ${[...node.members]
      .map(
        ([member, value]) =>
          `${propertyKey(member)}: ${print(value, at ? `${at}.${member}` : member)},`,
      )
      .join(" ")} }`;
  };

  return print(root, "");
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
