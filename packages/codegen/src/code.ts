import { propertyKey } from "./blueprint.ts";

/**
 * `import { names, type types } from "from"`, or `import * as namespace from
 * "from"`.
 */
export type Import = {
  from: string;
  names?: string[];
  types?: string[];
  namespace?: string;
};

export function pascal(name: string): string {
  return name
    .replace(/(^|[_-])([a-z0-9])/g, (_, __, c: string) => c.toUpperCase())
    .replace(/^[a-z]/, (c) => c.toUpperCase());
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

type LiteralNode =
  | { kind: "value"; expression: string }
  | { kind: "object"; members: Map<string, LiteralNode> }
  | { kind: "list"; items: LiteralNode[] };

const KIND = { value: "a value", object: "an object", list: "a list" };

const SEGMENT = /^([^[\]]+)((?:\[(?:0|[1-9]\d*)\])*)$/;

// `a[0].b` gives `["a", 0, "b"]`.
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
 * Builds an object literal from `[expression, path]` entries: `a[0].b` gives
 * `{ a: [{ b: expression }] }`. Throws when two paths conflict. `owner` names
 * the call in the error.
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

/**
 * Writes one import statement for each module, with every name imported from
 * it. A namespace import gets its own statement. Packages come first, then
 * modules of the package's `src/`, then relative modules. Throws for an import
 * without names or a namespace, which would import nothing.
 */
export function importLines(imports: Import[]): string[] {
  const modules = new Map<
    string,
    { from: string; names: Set<string>; types: Set<string>; namespace?: string }
  >();

  for (const entry of imports) {
    if (!entry.namespace && !entry.names?.length && !entry.types?.length) {
      throw new Error(`An import from ${entry.from} has no names`);
    }
    const key = entry.namespace
      ? `${entry.namespace} ${entry.from}`
      : entry.from;
    const module = modules.get(key) ?? {
      from: entry.from,
      names: new Set<string>(),
      types: new Set<string>(),
      namespace: entry.namespace,
    };
    for (const name of entry.names ?? []) module.names.add(name);
    for (const name of entry.types ?? []) module.types.add(name);
    modules.set(key, module);
  }

  const group = (from: string) =>
    from.startsWith(".") ? 2 : from.startsWith("src/") ? 1 : 0;
  const sorted = [...modules.values()].sort(
    (a, b) => group(a.from) - group(b.from),
  );

  return sorted.map((module) => {
    const { from, namespace } = module;
    if (namespace) return `import * as ${namespace} from "${from}";`;
    const types = [...module.types].filter((name) => !module.names.has(name));
    if (module.names.size === 0) {
      return `import type { ${types.join(", ")} } from "${from}";`;
    }
    const names = [...module.names, ...types.map((name) => `type ${name}`)];
    return `import { ${names.join(", ")} } from "${from}";`;
  });
}
