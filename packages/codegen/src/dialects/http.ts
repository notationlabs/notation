import { isMapped, type Blueprint, type Call } from "../blueprint.ts";
import { literal, lowerFirst, member, pascal } from "../code.ts";
import type {
  CallCode,
  Dialect,
  DialectInput,
  PreparedDialect,
} from "../dialect.ts";

// Such as `GET /accounts/{account_id}/r2/buckets`.
const CALL = /^(GET|PUT|POST|PATCH|DELETE) (\/\S*)$/;

function methodAndPath(call: Call): [method: string, path: string] {
  const match = CALL.exec(call.name);
  if (!match) throw new Error(`${call.name} is not an HTTP method and path`);
  return [match[1]!, match[2]!];
}

type SharedPath = { name: string; prefix: string; labels: string[] };

type SharedHeaders = {
  name: string;
  entries: { header: string; field: string }[];
};

// The prefix that every call's path shares, up to its last parameter, such as
// `/accounts/{account_id}/r2/buckets/{bucket_name}`.
function sharedPath(blueprint: Blueprint): SharedPath | undefined {
  const segments = blueprint.calls.map((call) =>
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

function sharedHeaders(blueprint: Blueprint): SharedHeaders | undefined {
  const calls = blueprint.calls;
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

function sharedCode(
  input: DialectInput,
  path: SharedPath | undefined,
  headers: SharedHeaders | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  const { blueprint, fieldType, requiredBy } = input;

  if (path) {
    const first = blueprint.calls[0]!.sends.filter(isMapped);
    const typeOf = (label: string) => {
      const field = first.find(
        (entry) => entry.in === "path" && entry.path === label,
      )?.field;
      return field ? fieldType(field) : "string";
    };
    const args = path.labels.map(
      (label) => `${lowerFirst(pascal(label))}: ${typeOf(label)}`,
    );
    const template = path.prefix.replace(
      /\{([^}]+)\}/g,
      (_, label: string) =>
        `\${encodeURIComponent(${lowerFirst(pascal(label))})}`,
    );
    out.set(
      path.name,
      `/** \`${path.prefix}\` */\nexport const ${path.name} = (${args.join(", ")}) =>\n  \`${template}\`;`,
    );
  }

  if (headers) {
    const args = headers.entries.map((entry) =>
      lowerFirst(pascal(entry.field)),
    );
    const typeOf = (field: string) =>
      blueprint.calls.every((call) => requiredBy(field, call.name))
        ? fieldType(field)
        : `${fieldType(field)} | undefined`;
    out.set(
      headers.name,
      `/** The headers that every call sends. */\nexport const ${headers.name} = (${args.map((arg, i) => `${arg}: ${typeOf(headers.entries[i]!.field)}`).join(", ")}) => ({ ${headers.entries.map((entry, i) => `${JSON.stringify(entry.header)}: ${args[i]}`).join(", ")} });`,
    );
  }

  return out;
}

/**
 * A dialect for an HTTP API, whose calls are named by method and path. Give
 * only what differs from the defaults: the runtime at `src/api/operation`,
 * no nulls, no runtime params, and a response that `send` returns whole.
 */
export function httpDialect(
  options: Pick<Dialect, "matcher"> &
    Partial<
      Pick<Dialect, "runtime" | "nulls" | "runtimeParams" | "responsePath">
    >,
): Dialect {
  return {
    runtime: "src/api/operation",
    nulls: false,
    runtimeParams: {},
    responsePath: (_call, path) => path,
    ...options,
    prepare: prepareHttp,
  };
}

// The path prefix and the headers that every call shares go in shared.ts.
function prepareHttp(input: DialectInput): PreparedDialect {
  const { blueprint, hasShared } = input;
  const hasCalls = blueprint.calls.length > 0;
  const path = hasCalls ? sharedPath(blueprint) : undefined;
  const headers = hasCalls ? sharedHeaders(blueprint) : undefined;
  return {
    shared: sharedCode(input, path, headers),
    call: (call, inputType) =>
      httpCall(call, inputType, {
        path: path && hasShared(path.name) ? path : undefined,
        headers: headers && hasShared(headers.name) ? headers : undefined,
      }),
  };
}

function httpCall(
  call: Call,
  inputType: string,
  shared: { path?: SharedPath; headers?: SharedHeaders },
): CallCode {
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

  const usesShared: string[] = [];
  let rest = uri;
  let start = "";
  if (shared.path && rest.startsWith(shared.path.prefix)) {
    usesShared.push(shared.path.name);
    const args = shared.path.labels.map((label) => input(fieldOf(label)));
    start = `\${shared.${shared.path.name}(${args.join(", ")})}`;
    rest = rest.slice(shared.path.prefix.length);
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

  const { headers } = shared;
  let headerEntries = of("header");
  const headerParts: string[] = [];
  if (
    headers &&
    headers.entries.every((entry) =>
      headerEntries.some(
        (other) => other.path === entry.header && other.field === entry.field,
      ),
    )
  ) {
    usesShared.push(headers.name);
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

  // Only a JSON body can hold a list.
  for (const entry of mapped) {
    if (entry.in !== undefined && entry.path.includes("[")) {
      throw new Error(
        `${call.name} sends ${entry.path} in the ${entry.in}, where a list position has no meaning`,
      );
    }
  }

  if (of("part").length > 0) {
    throw new Error(
      `${call.name} sends a multipart body, which the generator doesn't build`,
    );
  }
  const body = of(undefined).map(
    (entry) => [input(entry.field), entry.path] as const,
  );

  const members: [string, string][] = [
    ["method", JSON.stringify(method)],
    ["path", `(input: ${inputType}) => ${path}`],
  ];
  if (headerParts.length === 1 && headerParts[0]!.startsWith("...")) {
    members.push([
      "headers",
      `(input: ${inputType}) => ${headerParts[0]!.slice(3)}`,
    ]);
  } else if (headerParts.length > 0) {
    members.push([
      "headers",
      `(input: ${inputType}) => ({ ${headerParts.join(", ")} })`,
    ]);
  }
  if (body.length > 0) {
    members.push([
      "body",
      `(input: ${inputType}) => (${literal(body, call.name)})`,
    ]);
  }

  return {
    members,
    imports:
      query.length > 0
        ? [{ from: "@notation/resource", names: ["query"] }]
        : [],
    shared: usesShared,
  };
}
