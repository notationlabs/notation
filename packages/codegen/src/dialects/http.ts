import { isMapped, type Blueprint, type Call } from "../blueprint.ts";
import { lowerFirst, member, pascal } from "../code.ts";
import type {
  CallCode,
  Dialect,
  DialectInput,
  Expression,
  Member,
  PreparedDialect,
  SharedFunction,
} from "../dialect.ts";

// Such as `GET /accounts/{account_id}/r2/buckets`.
const CALL = /^(GET|PUT|POST|PATCH|DELETE) (\/\S*)$/;
const LABEL = /\{([^}]+)\}/g;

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

type TemplatePart = { text: string } | Expression;

const input = (field: string) => `input.${member(field)}`;
const argName = (label: string) => lowerFirst(pascal(label));

// Literal text, with each `{label}` replaced by the encoded `value(label)`.
function pathParts(
  path: string,
  value: (label: string) => Expression,
): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let at = 0;
  for (const match of path.matchAll(LABEL)) {
    if (match.index > at) parts.push({ text: path.slice(at, match.index) });
    parts.push({ call: "encodeURIComponent", args: [value(match[1]!)] });
    at = match.index + match[0].length;
  }
  if (at < path.length) parts.push({ text: path.slice(at) });
  return parts;
}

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
  const labels = [...prefix.matchAll(LABEL)].map((m) => m[1]!);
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

// A label gets one parameter, so every call must map it to a field of one
// type.
function labelType(input: DialectInput, label: string): string {
  const fields = new Map<string, string>();
  for (const call of input.blueprint.calls) {
    const field = call.sends
      .filter(isMapped)
      .find((entry) => entry.in === "path" && entry.path === label)?.field;
    if (field) fields.set(input.fieldType(field), field);
  }
  if (fields.size > 1) {
    throw new Error(
      `The calls map the path parameter ${label} to fields of different types: ${[...fields].map(([type, field]) => `${field} (${type})`).join(", ")}`,
    );
  }
  return [...fields.keys()][0] ?? "string";
}

function pathFunction(input: DialectInput, path: SharedPath): SharedFunction {
  return {
    name: path.name,
    doc: `\`${path.prefix}\``,
    params: path.labels.map((label) => ({
      name: argName(label),
      type: labelType(input, label),
    })),
    returns: { template: pathParts(path.prefix, argName) },
  };
}

function headersFunction(
  input: DialectInput,
  headers: SharedHeaders,
): SharedFunction {
  const { blueprint, fieldType, requiredBy } = input;
  const typeOf = (field: string) =>
    blueprint.calls.every((call) => requiredBy(field, call.name))
      ? fieldType(field)
      : `${fieldType(field)} | undefined`;
  return {
    name: headers.name,
    doc: "The headers that every call sends.",
    params: headers.entries.map((entry) => ({
      name: argName(entry.field),
      type: typeOf(entry.field),
    })),
    returns: {
      object: headers.entries.map((entry) => [
        entry.header,
        argName(entry.field),
      ]),
    },
  };
}

type HttpOptions = Pick<Dialect, "matcher"> &
  Partial<
    Pick<Dialect, "runtime" | "nulls" | "runtimeParams" | "responsePath">
  >;

/**
 * A dialect for an HTTP API, whose calls are named by method and path. Give
 * only what differs from the defaults: the runtime at `src/api/operation`,
 * no nulls, no runtime params, and a response that `send` returns whole.
 */
export function httpDialect(options: HttpOptions): Dialect {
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
    shared: [
      ...(path ? [pathFunction(input, path)] : []),
      ...(headers ? [headersFunction(input, headers)] : []),
    ],
    call: (call) =>
      httpCall(call, {
        path: path && hasShared(path.name) ? path : undefined,
        headers: headers && hasShared(headers.name) ? headers : undefined,
      }),
  };
}

function httpCall(
  call: Call,
  shared: { path?: SharedPath; headers?: SharedHeaders },
): CallCode {
  const [method, uri] = methodAndPath(call);
  const mapped = call.sends.filter(isMapped);
  const of = (part: string | undefined) =>
    mapped.filter((entry) => entry.in === part);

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

  const labels = new Map(of("path").map((entry) => [entry.path, entry.field]));
  const labelValue = (label: string) => {
    const field = labels.get(label);
    if (!field) {
      throw new Error(
        `${call.name} sends no field for the path parameter ${label}`,
      );
    }
    return input(field);
  };

  const path: TemplatePart[] = [];
  let rest = uri;
  if (shared.path && rest.startsWith(shared.path.prefix)) {
    path.push({
      shared: shared.path.name,
      args: shared.path.labels.map(labelValue),
    });
    rest = rest.slice(shared.path.prefix.length);
  }
  path.push(...pathParts(rest, labelValue));

  const query = of("query");
  if (query.length > 0) {
    path.push({
      call: "query",
      args: [
        { object: query.map((entry) => [entry.path, input(entry.field)]) },
      ],
    });
  }

  const members: Member[] = [
    { name: "method", value: JSON.stringify(method) },
    { name: "path", value: { template: path }, ofInput: true },
  ];

  const headers = headerValue(of("header"), shared.headers);
  if (headers) members.push({ name: "headers", value: headers, ofInput: true });

  const body = of(undefined);
  if (body.length > 0) {
    members.push({
      name: "body",
      value: {
        request: body.map((entry) => [input(entry.field), entry.path]),
      },
      ofInput: true,
    });
  }

  return {
    members,
    imports:
      query.length > 0
        ? [{ from: "@notation/resource", names: ["query"] }]
        : [],
  };
}

// The call uses the shared headers when it sends each of them from the same
// field, and sends the rest itself.
function headerValue(
  sent: { path: string; field: string }[],
  headers: SharedHeaders | undefined,
): Expression | undefined {
  const usesShared =
    headers !== undefined &&
    headers.entries.every((entry) =>
      sent.some(
        (other) => other.path === entry.header && other.field === entry.field,
      ),
    );
  const own = usesShared
    ? sent.filter(
        (entry) =>
          !headers.entries.some((other) => other.header === entry.path),
      )
    : sent;
  if (!usesShared && own.length === 0) return undefined;

  return {
    spread: usesShared
      ? [
          {
            shared: headers.name,
            args: headers.entries.map((entry) => input(entry.field)),
          },
        ]
      : [],
    object: own.map((entry) => [entry.path, input(entry.field)]),
  };
}
