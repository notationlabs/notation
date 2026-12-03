import { type BlueprintError, propertyKey, errorId } from "./blueprint.ts";
import type { Expression, Import } from "./encoding.ts";

/** A message to match exactly, or a regex in `matches`. */
export type MessageMatcher = string | { matches: string };

/**
 * Returns the message that tells the error apart from errors with the same
 * code, or `undefined` when the code or status is enough. Throws when nothing
 * tells it apart.
 */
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
    // The other errors with this code have a message, so their matchers are
    // more exact and win.
    return undefined;
  }

  const parts = error.message.split(/\{[^}]+\}/);
  if (parts.length === 1) return error.message;
  return {
    matches: `^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`,
  };
}

// Input types are flat: `status.ssl` becomes `status_ssl`.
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

/**
 * Writes one import statement for each module, with every name imported from
 * it. A namespace import gets its own statement. Throws for an import without
 * names or a namespace, which would import nothing.
 */
export function importLines(imports: Import[]): string[] {
  const modules = new Map<
    string,
    { names: Set<string>; types: Set<string>; namespace?: string }
  >();

  for (const entry of imports) {
    if (!entry.namespace && !entry.names?.length && !entry.types?.length) {
      throw new Error(`An import from ${entry.from} has no names`);
    }
    const key = entry.namespace
      ? `${entry.namespace} ${entry.from}`
      : entry.from;
    const module = modules.get(key) ?? {
      names: new Set<string>(),
      types: new Set<string>(),
      namespace: entry.namespace,
    };
    for (const name of entry.names ?? []) module.names.add(name);
    for (const name of entry.types ?? []) module.types.add(name);
    modules.set(key, module);
  }

  return [...modules].map(([key, module]) => {
    if (module.namespace) {
      return `import * as ${module.namespace} from "${key.slice(module.namespace.length + 1)}";`;
    }
    const types = [...module.types].filter((name) => !module.names.has(name));
    if (module.names.size === 0) {
      return `import type { ${types.join(", ")} } from "${key}";`;
    }
    const names = [...module.names, ...types.map((name) => `type ${name}`)];
    return `import { ${names.join(", ")} } from "${key}";`;
  });
}

/**
 * Writes an expression as TS. `owner` names the call in the error of a
 * request whose paths conflict.
 */
export function writeExpression(value: Expression, owner: string): string {
  const write = (inner: Expression) => writeExpression(inner, owner);
  if (typeof value === "string") return value;

  if ("template" in value) {
    const parts = value.template.map((part) =>
      typeof part === "object" && "text" in part
        ? part.text.replace(/[`\\]|\$\{/g, (c) => `\\${c}`)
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

  const name = "call" in value ? value.call : `shared.${value.shared}`;
  return `${name}(${value.args.map(write).join(", ")})`;
}

// An object literal must be in parentheses to be an arrow function's body.
export function arrowBody(code: string): string {
  return code.startsWith("{") ? `(${code})` : code;
}

/** The names of the shared.ts functions that the expression calls. */
export function sharedCalls(value: Expression): string[] {
  if (typeof value === "string") return [];
  if ("template" in value) {
    return value.template.flatMap((part) =>
      typeof part === "object" && "text" in part ? [] : sharedCalls(part),
    );
  }
  if ("object" in value) {
    return [
      ...(value.spread ?? []),
      ...value.object.map(([, inner]) => inner),
    ].flatMap(sharedCalls);
  }
  if ("request" in value) {
    return value.request.flatMap(([inner]) => sharedCalls(inner));
  }
  const own = "shared" in value ? [value.shared] : [];
  return [...own, ...value.args.flatMap(sharedCalls)];
}
