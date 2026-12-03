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

type Tree = Map<string, Tree | string>;

/**
 * Builds an object literal from `[expression, path]` entries: `a[0].b` gives
 * `{ a: [{ b: expression }] }`. An object whose keys are all positions is
 * written as a list. Throws for a path with `[]`. `owner` names the call in
 * the error.
 */
export function literal(
  entries: (readonly [expression: string, path: string])[],
  owner = "The request",
): string {
  const root: Tree = new Map();

  for (const [expression, path] of entries) {
    if (path.includes("[]")) {
      throw new Error(
        `${owner} sends ${path}, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]`,
      );
    }
    const keys = path.split(/\.|\[(\d+)\]/).filter(Boolean);
    const last = keys.pop()!;
    let node = root;
    for (const key of keys) {
      let child = node.get(key);
      if (!(child instanceof Map)) {
        child = new Map();
        node.set(key, child);
      }
      node = child;
    }
    node.set(last, expression);
  }

  const print = (node: Tree | string, root = false): string => {
    if (typeof node === "string") return node;
    const keys = [...node.keys()];
    if (!root && keys.every((key) => /^\d+$/.test(key))) {
      const items = keys
        .sort((a, b) => Number(a) - Number(b))
        .map((key) => print(node.get(key)!));
      return `[${items.join(", ")}]`;
    }
    const members = [...node].map(
      ([key, value]) => `${propertyKey(key)}: ${print(value)},`,
    );
    return `{ ${members.join(" ")} }`;
  };

  return print(root, true);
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
