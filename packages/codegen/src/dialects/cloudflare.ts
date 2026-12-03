import { isMapped, type Call, type FieldIndex } from "../blueprint.ts";
import { literal, lowerFirst, member, pascal } from "../code.ts";
import type { CallContext, Dialect } from "../dialect.ts";

// A call is named by its HTTP method and path.
const CALL = /^(GET|PUT|POST|PATCH|DELETE) (\/\S*)$/;

function methodAndPath(call: Call): [method: string, path: string] {
  const match = CALL.exec(call.name);
  if (!match) throw new Error(`${call.name} is not an HTTP method and path`);
  return [match[1]!, match[2]!];
}

/** The path that every call of the service starts with. */
type SharedPath = { name: string; prefix: string; labels: string[] };

/** The headers that every call of the service sends from the same field. */
type SharedHeaders = {
  name: string;
  entries: { header: string; field: string }[];
};

// The longest prefix of whole segments that every path has, up to its last
// path parameter.
function sharedPath(index: FieldIndex): SharedPath | undefined {
  const segments = index.blueprint.calls.map((call) =>
    methodAndPath(call)[1].split("/"),
  );

  const common: string[] = [];
  for (let i = 0; segments.every((list) => i < list.length); i++) {
    const segment = segments[0]![i]!;
    if (!segments.every((list) => list[i] === segment)) break;
    common.push(segment);
  }

  const last = common.findLastIndex((segment) => segment.startsWith("{"));
  if (last <= 0) return undefined;

  const prefix = common.slice(0, last + 1).join("/");
  const labels = [...prefix.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
  const base = labels.at(-1)!.replace(/(_name|_id|Name|Id)$/, "");
  return { name: `${lowerFirst(pascal(base))}Path`, prefix, labels };
}

function headersOf(call: Call) {
  return call.sends
    .filter(isMapped)
    .filter((entry) => entry.in === "header")
    .map((entry) => ({ header: entry.path, field: entry.field }));
}

function sharedHeaders(index: FieldIndex): SharedHeaders | undefined {
  const calls = index.blueprint.calls;
  const entries = headersOf(calls[0]!).filter((header) =>
    calls.every((call) =>
      headersOf(call).some(
        (other) =>
          other.header === header.header && other.field === header.field,
      ),
    ),
  );

  return entries.length > 0 ? { name: "headers", entries } : undefined;
}

function shared(index: FieldIndex): Map<string, string> {
  const out = new Map<string, string>();

  const path = sharedPath(index);
  if (path) {
    const args = path.labels.map((label) => lowerFirst(pascal(label)));
    const template = path.prefix.replace(
      /\{([^}]+)\}/g,
      (_, label: string) =>
        `\${encodeURIComponent(${lowerFirst(pascal(label))})}`,
    );
    out.set(
      path.name,
      `/** \`${path.prefix}\` */\nexport const ${path.name} = (${args.map((arg) => `${arg}: string`).join(", ")}) =>\n  \`${template}\`;`,
    );
  }

  const headers = sharedHeaders(index);
  if (headers) {
    const args = headers.entries.map((entry) =>
      lowerFirst(pascal(entry.field)),
    );
    out.set(
      headers.name,
      `/** The headers that every call sends. */\nexport const ${headers.name} = (${args.map((arg) => `${arg}: string | undefined`).join(", ")}) => (${literal(headers.entries.map((entry, i) => [args[i]!, entry.header] as const))});`,
    );
  }

  return out;
}

// The method, the path with its query, the headers and the body.
function call({ index, call, inputType, sharedNames }: CallContext) {
  const [method, uri] = methodAndPath(call);
  const mapped = call.sends.filter(isMapped);
  const of = (part: string | undefined) =>
    mapped.filter((entry) => entry.in === part);
  const input = (field: string) => `input.${member(field)}`;

  const labels = new Map(of("path").map((entry) => [entry.path, entry.field]));
  const fieldOf = (label: string) => {
    const field = labels.get(label);
    if (!field) {
      throw new Error(
        `${call.name} sends no field for the path parameter ${label}`,
      );
    }
    return field;
  };

  // The path, which starts with the shared path when the package has it.
  const shared = sharedPath(index);
  let rest = uri;
  let start = "";
  if (
    shared &&
    sharedNames.has(shared.name) &&
    rest.startsWith(shared.prefix)
  ) {
    const args = shared.labels.map((label) => input(fieldOf(label)));
    start = `\${shared.${shared.name}(${args.join(", ")})}`;
    rest = rest.slice(shared.prefix.length);
  }

  const pathCode =
    start +
    rest.replace(
      /\{([^}]+)\}/g,
      (_, label: string) => `\${encodeURIComponent(${input(fieldOf(label))})}`,
    );
  const query = of("query").map(
    (entry) => `${JSON.stringify(entry.path)}: ${input(entry.field)}`,
  );
  const path =
    query.length > 0
      ? `\`${pathCode}\${query({ ${query.join(", ")} })}\``
      : `\`${pathCode}\``;

  // The headers, which use the shared headers when the package has them.
  const headers = sharedHeaders(index);
  let headerEntries = of("header");
  const headerParts: string[] = [];
  if (
    headers &&
    sharedNames.has(headers.name) &&
    headers.entries.every((entry) =>
      headerEntries.some(
        (other) => other.path === entry.header && other.field === entry.field,
      ),
    )
  ) {
    headerParts.push(
      `...shared.${headers.name}(${headers.entries.map((entry) => input(entry.field)).join(", ")})`,
    );
    headerEntries = headerEntries.filter(
      (entry) => !headers.entries.some((other) => other.header === entry.path),
    );
  }
  headerParts.push(
    ...headerEntries.map(
      (entry) => `${JSON.stringify(entry.path)}: ${input(entry.field)}`,
    ),
  );

  if (of("part").length > 0) {
    throw new Error(
      `${call.name} sends a multipart body, which the generator doesn't build`,
    );
  }
  const body = of(undefined).map(
    (entry) => [input(entry.field), entry.path] as const,
  );

  const members = [
    `  method: "${method}",`,
    `  path: (input: ${inputType}) => ${path},`,
    headerParts.length === 1 && headerParts[0]!.startsWith("...")
      ? `  headers: (input: ${inputType}) => ${headerParts[0]!.slice(3)},`
      : headerParts.length > 0
        ? `  headers: (input: ${inputType}) => ({ ${headerParts.join(", ")} }),`
        : "",
    body.length > 0
      ? `  body: (input: ${inputType}) => (${literal(body)}),`
      : "",
  ].filter(Boolean);

  return {
    members,
    imports: [],
    runtimeImports: query.length > 0 ? ["query"] : [],
  };
}

/**
 * The Cloudflare API: a call is an HTTP request, and a response wraps its
 * value in an envelope's `result`. An error has a numeric code.
 */
export const cloudflare: Dialect = {
  runtime: "src/api/operation",
  nulls: true,
  runtimeParams: { account_id: "accountId" },

  // The runtime returns the envelope's `result`.
  responsePath(call, path) {
    if (!path.startsWith("result.")) {
      throw new Error(
        `${call.name} returns ${path} outside the envelope's result`,
      );
    }
    return path.slice("result.".length);
  },

  matcher(error, message) {
    return {
      ...(error.code !== undefined && { code: Number(error.code) }),
      ...(error.status !== undefined && { status: error.status }),
      ...(message !== undefined && { message }),
    };
  },

  shared,
  call,
};
