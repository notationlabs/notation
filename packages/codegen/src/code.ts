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

/** Returns a name of one or more words, such as `D1 Database`, as a key. */
export function wordsToKey(name: string): string {
  return lowerFirst(
    name.replace(/[^A-Za-z0-9]+(.)/g, (_, c: string) => c.toUpperCase()),
  );
}

/**
 * Returns a class name in camelCase, with a leading acronym in lower case,
 * so `IAM` becomes `iam`, and `APIGatewayV2` becomes `apiGatewayV2`.
 */
export function camel(name: string): string {
  return name.replace(/^[A-Z]+(?![a-z])|^[A-Z]/, (head) => head.toLowerCase());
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

type Tree = { kind: "object" | "list"; members: Map<string, Tree | string> };

/**
 * Builds an object literal from `[expression, path]` entries: `a[0].b` becomes
 * `{ a: [{ b: expression }] }`. Throws for a path with `[]`, for a list whose
 * positions aren't 0 to its length less one, for a name that is both a value
 * and an object or a list, and for a path with two expressions.
 */
export function literal(
  entries: (readonly [expression: string, path: string])[],
  /** The name of the call at the start of an error's message. */
  owner = "The request",
): string {
  const root: Tree = { kind: "object", members: new Map() };

  for (const [expression, path] of entries) {
    if (path.includes("[]")) {
      throw new Error(
        `${owner} sends ${path}, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]`,
      );
    }
    const keys = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((match) =>
      match[2] === undefined
        ? { name: match[1]!, kind: "object" as const }
        : { name: match[2], kind: "list" as const },
    );
    const prefix = (end: number) =>
      keys
        .slice(0, end)
        .map((key) => (key.kind === "list" ? `[${key.name}]` : `.${key.name}`))
        .join("")
        .replace(/^\./, "");
    let node = root;
    keys.forEach((key, i) => {
      const at = prefix(i + 1);
      if (node !== root && node.members.size === 0) node.kind = key.kind;
      if (node.kind !== key.kind) {
        throw new Error(
          `${owner} sends ${path}, which gives ${prefix(i) || "the request"} both names and positions`,
        );
      }
      const child = node.members.get(key.name);
      if (i === keys.length - 1) {
        if (typeof child === "object") {
          throw new Error(
            `${owner} sends ${path} as a value, and also values inside it`,
          );
        }
        if (child !== undefined && child !== expression) {
          throw new Error(`${owner} sends two values at ${path}`);
        }
        node.members.set(key.name, expression);
        return;
      }
      if (typeof child === "string") {
        throw new Error(
          `${owner} sends ${at} as a value, and also ${path} inside it`,
        );
      }
      const next = child ?? { kind: "object" as const, members: new Map() };
      node.members.set(key.name, next);
      node = next;
    });
  }

  const print = (node: Tree | string, path: string): string => {
    if (typeof node === "string") return node;
    if (node.kind === "list") {
      const positions = [...node.members.keys()]
        .map(Number)
        .sort((a, b) => a - b);
      if (positions.some((position, i) => position !== i)) {
        throw new Error(
          `${owner} sends ${positions.length === 1 ? "the position" : "the positions"} ${positions.join(", ")} of ${path}, but a list must have each position from 0`,
        );
      }
      const items = positions.map((position) =>
        print(node.members.get(String(position))!, `${path}[${position}]`),
      );
      return `[${items.join(", ")}]`;
    }
    const members = [...node.members].map(
      ([key, value]) =>
        `${propertyKey(key)}: ${print(value, path ? `${path}.${key}` : key)},`,
    );
    return `{ ${members.join(" ")} }`;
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
