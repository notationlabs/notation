import {
  type BlueprintError,
  type Call,
  propertyKey,
  errorId,
  isMapped,
} from "./blueprint.ts";
import type { ErrorAction, OperationCall } from "./mapping.ts";

// An input member is named by its field's path, with `_` for each dot,
// since `literal` splits a path at its dots.
export function member(path: string): string {
  return path.replace(/\./g, "_");
}
export function literalOf(entries: (readonly [string, string])[]): string {
  return literal(
    entries.map(([expression, path]) => [expression, member(path)] as const),
  );
}
// An error matches on its code and status. When another error of the call
// has the same code, or the error has no code, the message tells them apart.
export function matcher(error: BlueprintError, errors: BlueprintError[]) {
  const shared = errors.filter((other) => other.code === error.code).length > 1;
  const out: Record<string, unknown> = {};
  if (error.code !== undefined) out.code = Number(error.code);
  if (error.status !== undefined) out.status = error.status;
  if (error.code === undefined || shared) {
    if (!error.message) {
      throw new Error(
        `The error ${errorId(error)} has neither a code of its own nor a message to match`,
      );
    }
    const parts = error.message.split(/\{[^}]+\}/);
    out.message =
      parts.length === 1
        ? error.message
        : {
            matches: `^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`,
          };
  }
  return out;
}
export function descriptor(
  operation: OperationCall,
  call: Call,
  isRead: boolean,
  errors: string[],
): string {
  const match = /^(GET|PUT|POST|PATCH|DELETE) (\/\S*)$/.exec(call.name);
  if (!match) throw new Error(`${call.name} is not an HTTP method and path`);
  const [, method, uri] = match;
  const sends = call.sends.filter(isMapped);
  const of = (part: string | undefined) =>
    sends.filter((entry) => entry.in === part);
  const inputType = `${operation.name}Input`;
  const input = (field: string) => `input.${member(field)}`;
  const labels = new Map(of("path").map((entry) => [entry.path, entry.field!]));
  const path = uri!.replace(/\{([^}]+)\}/g, (_, label: string) => {
    const field = labels.get(label);
    if (!field)
      throw new Error(
        `${call.name} sends no field for the path parameter ${label}`,
      );
    return `\${encodeURIComponent(${input(field)})}`;
  });
  const query = of("query").map(
    (entry) => `${JSON.stringify(entry.path)}: ${input(entry.field!)}`,
  );
  const pathCode =
    query.length > 0
      ? `\`${path}\${query({ ${query.join(", ")} })}\``
      : `\`${path}\``;
  const headers = of("header").map(
    (entry) => `${JSON.stringify(entry.path)}: ${input(entry.field!)}`,
  );
  const body = of(undefined).map(
    (entry) => [input(entry.field!), entry.path] as const,
  );
  const fields = [
    `  name: "${operation.name}",`,
    `  method: "${method}",`,
    `  path: (input: ${inputType}) => ${pathCode},`,
    isRead ? `  result: undefined as unknown as ${operation.name}Output,` : "",
    headers.length > 0
      ? `  headers: (input: ${inputType}) => ({ ${headers.join(", ")} }),`
      : "",
    body.length > 0
      ? `  body: (input: ${inputType}) => (${literal(body)}),`
      : "",
    `  errors: [\n${errors.join("\n")}\n  ],`,
  ].filter(Boolean);
  return `/** ${call.name} */\nexport const ${lowerFirst(operation.name)} = {\n${fields.join("\n")}\n} as const satisfies Operation;`;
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
export function action(action: ErrorAction): string {
  if (action === "fail") return `"fail"`;
  if (action === "notFound") return "{ value: undefined }";
  if ("value" in action) return `{ value: ${JSON.stringify(action.value)} }`;
  return `{ message: ${JSON.stringify(action.message)} }`;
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
