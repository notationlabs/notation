import { propertyKey } from "./blueprint.ts";

/**
 * A TS expression, as data:
 * - `literal`: a string, number or boolean.
 * - `param`: a parameter of the shared function that returns the expression.
 * - `global`: a global function.
 * - `input`: a field of the operation's input, such as `input.status_ssl` for
 *   `status.ssl`.
 * - `imported`: a name that the module imports. With `namespace`, the module
 *   imports the namespace and the expression is `namespace.imported`.
 * - `template`: a template literal. A `literal` part is written as text.
 * - `object`: an object literal with flat keys, after the spread expressions.
 * - `request`: an object literal from request paths, such as `a[0].b`.
 * - `call`: a call of the function that `call` names.
 * - `shared`: a call of a function of shared.ts.
 */
export type Expression =
  | { literal: string | number | boolean }
  | { param: string }
  | { global: "encodeURIComponent" }
  | { input: string }
  | { imported: string; from: string; namespace?: string }
  | { template: Expression[] }
  | { object: [key: string, value: Expression][]; spread?: Expression[] }
  | { request: [value: Expression, path: string][] }
  | { call: Expression; args: Expression[] }
  | { shared: string; args: Expression[] };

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

// Input types are flat: `status.ssl` becomes `status_ssl`.
export function member(path: string): string {
  return path.replace(/\./g, "_");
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

/**
 * Writes an expression as TS. `owner` names the call in the error of a
 * request whose paths conflict.
 */
export function writeExpression(value: Expression, owner: string): string {
  const write = (inner: Expression) => writeExpression(inner, owner);
  if ("literal" in value) return JSON.stringify(value.literal);
  if ("param" in value) return value.param;
  if ("global" in value) return value.global;
  if ("input" in value) return `input.${member(value.input)}`;
  if ("imported" in value) {
    return value.namespace
      ? `${value.namespace}.${value.imported}`
      : value.imported;
  }

  if ("template" in value) {
    const parts = value.template.map((part) =>
      "literal" in part
        ? String(part.literal).replace(/[`\\]|\$\{/g, (c) => `\\${c}`)
        : `\${${write(part)}}`,
    );
    return `\`${parts.join("")}\``;
  }

  if ("object" in value) {
    const spread = value.spread ?? [];
    if (value.object.length === 0 && spread.length === 1) {
      return write(spread[0]!);
    }
    const members = [
      ...spread.map((inner) => `...${write(inner)}`),
      ...value.object.map(
        ([key, inner]) => `${JSON.stringify(key)}: ${write(inner)}`,
      ),
    ];
    return `{ ${members.join(", ")} }`;
  }

  if ("request" in value) {
    return literal(
      value.request.map(([inner, path]) => [write(inner), path] as const),
      owner,
    );
  }

  const name = "call" in value ? write(value.call) : `shared.${value.shared}`;
  return `${name}(${value.args.map(write).join(", ")})`;
}

// An object literal must be in parentheses to be an arrow function's body.
export function arrowBody(code: string): string {
  return code.startsWith("{") ? `(${code})` : code;
}

function children(value: Expression): Expression[] {
  if ("template" in value) return value.template;
  if ("object" in value) {
    return [...(value.spread ?? []), ...value.object.map(([, inner]) => inner)];
  }
  if ("request" in value) return value.request.map(([inner]) => inner);
  if ("call" in value) return [value.call, ...value.args];
  if ("shared" in value) return value.args;
  return [];
}

/** The names of the shared.ts functions that the expression calls. */
export function sharedCalls(value: Expression): string[] {
  const own = "shared" in value ? [value.shared] : [];
  return [...own, ...children(value).flatMap(sharedCalls)];
}

/** The shared function parameters that the expression uses. */
export function paramsOf(value: Expression): string[] {
  const own = "param" in value ? [value.param] : [];
  return [...own, ...children(value).flatMap(paramsOf)];
}

/** The imports of the names that the expression uses. */
export function importsOf(value: Expression): Import[] {
  const own: Import[] = [];
  if ("imported" in value) {
    const { imported, from, namespace } = value;
    own.push(namespace ? { from, namespace } : { from, names: [imported] });
  }
  return [...own, ...children(value).flatMap(importsOf)];
}
