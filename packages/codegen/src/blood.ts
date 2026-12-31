import type {
  BloodFunction,
  BloodMember,
  BloodType,
} from "@notation/blueprints-blood";
import { parseType } from "./blueprint.ts";
import { kebab, pascal, wrap } from "./code.ts";
import {
  handlesNotFound,
  replacementRejection,
  requestEntries,
  valueOfNull,
  type DraftOperation,
  type Lifecycle,
  type Param,
  type Plan,
} from "./draft.ts";

/**
 * The functions of a service in the Blood SDK, keyed by the name of their call,
 * such as `GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}`.
 */
export type SdkFunctions = Map<string, BloodFunction>;

export type BloodResource = {
  /** The code of each file, keyed by its path in the Blood package `notation`. */
  files: Map<string, string>;

  /** The namespace of the resource's operations, such as `tunnel_route`. */
  module: string;

  /** The resource's type, such as `cloudflare/tunnels/TunnelRoute`. */
  type: string;
  updates: boolean;
};

const NAMESPACE = "notation.cloudflare";
const MAP = "Map<str, std.json.Value>";

/**
 * The Blood type of an input, and the method of `std.json.Value` that reads it,
 * keyed by the input's type in the blueprint.
 */
const SCALARS: Record<string, { type: string; as: string }> = {
  string: { type: "str", as: "as_str" },
  enum: { type: "str", as: "as_str" },
  integer: { type: "i64", as: "as_i64" },
  long: { type: "i64", as: "as_i64" },
  number: { type: "f64", as: "as_f64" },
  double: { type: "f64", as: "as_f64" },
  float: { type: "f64", as: "as_f64" },
  boolean: { type: "bool", as: "as_bool" },
};

// The same list as in @notation/blueprints-blood, which doesn't export it.
const KEYWORDS = new Set(
  "match mut move priv fn struct enum let if else for while loop break continue return provide const test namespace region recur requires ensures self true false try".split(
    " ",
  ),
);

/**
 * Returns the name in Blood's style, such as `virtual_network_id`. Adds `_` to
 * a name that is a keyword.
 */
export function snake(name: string): string {
  const words = kebab(name).replace(/-/g, "_");
  return KEYWORDS.has(words) ? `${words}_` : words;
}

/** Returns the text as a Blood string literal. */
export function text(value: string): string {
  return JSON.stringify(value).replace(/\$/g, "$$$$");
}

function value(json: unknown): string {
  return typeof json === "string" ? text(json) : JSON.stringify(json);
}

/** Returns the names of the calls that the resource makes. */
export function callsOf(plan: Plan): string[] {
  return Object.values(plan.operations).flatMap((operation) =>
    operation ? [operation.call.name] : [],
  );
}

/**
 * Generates the function that declares the resource in an app, and the
 * operations that deploy calls. Throws if the resource needs something that the
 * generator can't write in Blood yet.
 */
export function bloodResource(plan: Plan, sdk: SdkFunctions): BloodResource {
  const { blueprint, name } = plan;
  const [provider, service] = blueprint.id.split("/") as [string, string];
  checkSupported(plan);

  const module = snake(name);
  const type = `${provider}/${service}/${name}`;
  const origin = `// TypeScript: packages/${provider}/src/resources/${service}/${kebab(name)}.ts`;
  return {
    module,
    type,
    updates: plan.operations.update !== undefined,
    files: new Map([
      [
        `${provider}/${service.replace(/-/g, "_")}/${module}.blood`,
        `namespace ${NAMESPACE}\n\n${origin}\n\n${declaration(plan, type)}`,
      ],
      [
        `${provider}/resources/${module}.blood`,
        `namespace ${NAMESPACE}.${module}\n\n${origin}\n\n${kind(plan)}\n\n${operations(plan, sdk)}`,
      ],
    ]),
  };
}

function checkSupported({ blueprint, index, spec, params, ...plan }: Plan) {
  const refuse = (reason: string): never => {
    throw new Error(
      `${blueprint.id}: The generator can't write this in Blood yet: ${reason}.`,
    );
  };
  if (blueprint.provider !== "Cloudflare") {
    refuse(`the Blood SDK has no ${blueprint.provider} calls`);
  }
  if (spec.level === "untested") refuse("a resource marked untested");
  if (!plan.assignedKey) refuse("a key that the provider doesn't assign");
  if (/[.[]/.test(plan.assignedKey!)) refuse("a key inside another value");
  if (spec.outputs.length) refuse("outputs other than the key");
  if (spec.deletionRefused) refuse("deletionRefused");
  const lag =
    spec.readLagSeconds ??
    blueprint.operations.find((op) => op.name === "update")?.readLag?.seconds;
  if (plan.operations.update && lag) refuse("a read that lags an update");
  for (const operation of Object.values(plan.operations)) {
    if (!operation) continue;
    const errors = index.errorsOf(operation.call.name);
    if (errors.some((error) => error.kind === "retry")) {
      refuse(`an error of ${operation.call.name} that asks for a retry`);
    }
  }
  for (const { path, field } of params) {
    const { collections, item } = parseType(field.type);
    if (collections.length || !SCALARS[item]) {
      refuse(`${path}, of the type ${field.type}`);
    }
    const { default: unset, clear } = spec.fields[path] ?? {};
    if (
      spec.fields[path]?.pattern &&
      (field.sensitive || spec.fields[path]?.external)
    ) {
      refuse(`a pattern for ${path}, which isn't plain text`);
    }
    if (unset === null || clear === null) {
      refuse(`null as the default or the cleared value of ${path}`);
    }
    if (spec.fields[path]?.writeOnly && !field.sensitive) {
      refuse(`writeOnly for ${path}, which isn't sensitive`);
    }
  }
}

function docs(paragraphs: (string | undefined)[], indent = ""): string[] {
  return paragraphs
    .filter((entry): entry is string => Boolean(entry))
    .flatMap((entry, i) => [
      ...(i > 0 ? ["///"] : []),
      ...wrap(entry.replace(/\s*\n\s*/g, " ").trim(), 80).map(
        (line) => `/// ${line}`,
      ),
    ])
    .map((line) => indent + line);
}

function sentence(words: string): string {
  const start = words.charAt(0).toUpperCase() + words.slice(1);
  return /[.!?]$/.test(start) ? start : `${start}.`;
}

/** Returns the name of an input in the options, such as `virtual_network_id`. */
function optionName(plan: Plan, param: Param): string {
  const chosen = plan.spec.fields[param.path]?.name;
  // The options already use `id` for the resource's ID in the app, so a field
  // with that name gets the name of its param.
  const own = chosen ?? (param.path === "id" ? param.name : param.path);
  return snake(own);
}

const isAccount = (param: Param) => param.path === "account_id";

function enumName(plan: Plan, param: Param): string {
  return plan.name + pascal(param.path);
}

function valuesOf(param: Param): string[] {
  const readOnly: readonly string[] = param.field.readOnlyValues?.values ?? [];
  return (param.field.values ?? []).filter(
    (entry) => !readOnly.includes(entry),
  );
}

function enumType(plan: Plan, param: Param): string {
  const variants = valuesOf(param).map((entry) => ({
    entry,
    variant: pascal(entry),
  }));
  const name = enumName(plan, param);
  if (
    variants.some(({ variant }) => !/^[A-Z][A-Za-z0-9]*$/.test(variant)) ||
    new Set(variants.map(({ variant }) => variant)).size !== variants.length
  ) {
    throw new Error(
      `${plan.blueprint.id}: The values of ${param.path} can't be variants of ${name} in Blood`,
    );
  }
  return [
    "@derive(std.Json, Copy)",
    '@std.Json(rename_all: "kebab-case")',
    `pub enum ${name} {`,
    ...variants.flatMap(({ entry, variant }) => [
      ...(kebab(variant) === entry
        ? []
        : [`    @std.Json(rename: ${text(entry)})`]),
      `    ${variant}`,
    ]),
    "}",
  ].join("\n");
}

function optionType(plan: Plan, param: Param): string {
  const { field, path } = param;
  if (field.sensitive) return "notation.Credential";
  if (plan.spec.fields[path]?.external) return "notation.Reference";
  if (field.values) return enumName(plan, param);
  return SCALARS[field.type]!.type;
}

/** Writes the function, the options and the handle that an app uses. */
function declaration(plan: Plan, type: string): string {
  const { name, spec, blueprint } = plan;
  const inputs = plan.params.filter(
    (param) => param.propertyType === "param" && !isAccount(param),
  );
  // Required options come first, as in the hand-written resources.
  const ordered = [
    ...inputs.filter((param) => param.required),
    ...inputs.filter((param) => !param.required),
  ];
  const names = ["id", ...ordered.map((param) => optionName(plan, param))];
  if (new Set(names).size !== names.length) {
    throw new Error(`${blueprint.id}: Two options have the same name in Blood`);
  }

  const options = ordered.flatMap((param) => {
    const type = optionType(plan, param);
    const unset = spec.fields[param.path]?.default;
    return [
      ...docs(
        [
          param.field.description && sentence(param.field.description),
          param.field.constraints && sentence(param.field.constraints),
          unset === undefined
            ? undefined
            : `Default: \`${typeof unset === "string" && unset ? unset : JSON.stringify(unset)}\`.`,
        ],
        "    ",
      ),
      `    pub ${optionName(plan, param)}: ${param.required ? type : `Option<${type}> = .None`}`,
    ];
  });

  const checks = ordered.flatMap((param) => {
    const pattern = spec.fields[param.path]?.pattern;
    if (!pattern) return [];
    const option = optionName(plan, param);
    const rule = param.field.constraints
      ? ` ${sentence(param.field.constraints)}`
      : "";
    const given = param.required ? `options.${option}` : option;
    const check = [
      `if !matches(${rawText(portablePattern(pattern))}, ${given}) {`,
      `    notation.Infra.refuse("\\"$${given.includes(".") ? `{${given}}` : given}\\" isn't a valid ${option} for $id.${text(rule).slice(1, -1)}")`,
      "}",
    ];
    return param.required
      ? check
      : [
          `if options.${option} is .Some(${option}) {`,
          ...check.map((line) => `    ${line}`),
          "}",
        ];
  });

  const json = (param: Param, given: string) =>
    optionType(plan, param) === "notation.Reference"
      ? `${given}.value()`
      : `notation.value(${given})`;
  const inserts = plan.params.flatMap((param) => {
    if (param.propertyType !== "param") return [];
    const key = text(param.name);
    if (isAccount(param)) {
      return [`params.insert(${key}, notation.value(Provider.account_id()))`];
    }
    const option = optionName(plan, param);
    return param.required
      ? [`params.insert(${key}, ${json(param, `options.${option}`)})`]
      : [
          `if options.${option} is .Some(${option}) {`,
          `    params.insert(${key}, ${json(param, option)})`,
          "}",
        ];
  });

  const fixed = plan.params.filter(
    (param) => param.propertyType === "param" && param.immutable,
  );
  const module = snake(name);
  const key = primaryKey(plan);
  const lines = [
    ...ordered
      .filter((param) => param.field.values)
      .map((param) => `${enumType(plan, param)}\n`),
    `pub struct ${name}Options {`,
    "    pub id: str",
    ...options,
    "}\n",
    "@derive(Copy)",
    `pub struct ${name} {`,
    "    pub id: notation.Id",
    "}\n",
    ...docs([
      blueprint.summary,
      spec.deletes ? `A delete loses its ${spec.deletes}.` : undefined,
    ]),
    `pub fn ${module}(options: ${name}Options) -> ${name} needs { Infra } {`,
    `    let id = notation.resource_id("cloudflare.${module}", options.id)`,
    ...checks.map((line) => `    ${line}`),
    `    let params: ${MAP} = Map.new()`,
    ...inserts.map((line) => `    ${line}`),
    "    notation.Infra.declare(notation.Resource {",
    `        id: id.text(), kind: ${text(type)}, params,`,
    `        fixed: ${list(fixed)},`,
    "    })",
    `    ${name} { id }`,
    "}\n",
    `pub fn ${name}.${snake(key.name)}(resource: ${name}) -> notation.Output {`,
    `    notation.output(resource.id.text(), ${text(key.name)})`,
    "}\n",
  ];
  return lines.join("\n");
}

function primaryKey(plan: Plan): Param {
  return plan.params.find(
    (param) => param.role && param.propertyType === "computed",
  )!;
}

function list(params: Param[]): string {
  return `[${params.map((param) => text(param.name)).join(", ")}]`;
}

/** Writes the function that returns the resource's `notation.Kind`. */
function kind(plan: Plan): string {
  const { spec, params, name } = plan;
  const inputs = params.filter((param) => param.propertyType === "param");
  const key = primaryKey(plan);
  const fixed = inputs.filter((param) => param.immutable && !param.role);
  const updatable = inputs.filter((param) => !param.immutable);

  const maps: string[] = [];
  const fields = [
    `primary: ${text(key.name)}`,
    `secondary: ${list(params.filter((param) => param.role && param !== key))}`,
    `required: ${list([key])}`,
    `stable: ${list([key])}`,
  ];
  if (fixed.length) fields.push(`fixed: ${list(fixed)}`);
  if (updatable.length) fields.push(`updatable: ${list(updatable)}`);
  const map = (
    field: string,
    type: string,
    entries: (readonly [Param, string])[],
  ) => {
    if (!entries.length) return;
    maps.push(
      `    let ${field}: Map<str, ${type}> = Map.new()`,
      ...entries.map(
        ([param, code]) => `    ${field}.insert(${text(param.name)}, ${code})`,
      ),
    );
    fields.push(field);
  };
  map(
    "defaults",
    "std.json.Value",
    inputs.flatMap((param) => {
      const unset = spec.fields[param.path]?.default;
      return unset === undefined
        ? []
        : [[param, `notation.value(${value(unset)})`] as const];
    }),
  );
  map(
    "sensitive",
    "Vec<str>",
    inputs
      .filter((param) => param.field.sensitive)
      .map((param) => [param, "[]"] as const),
  );
  map(
    "keeps",
    "str",
    inputs.flatMap((param) => {
      const reason = spec.fields[param.path]?.rejectReplace;
      return reason ? [[param, text(reason)] as const] : [];
    }),
  );
  const creation = plan.blueprint.operations.find((op) => op.name === "create");
  if (spec.readLagsCreate ?? Boolean(creation?.readLag?.seconds)) {
    fields.push("read_lags_create: true");
  }
  const loss = replacementRejection(name, spec);
  if (loss) fields.push("protect: true", `loss: ${text(loss)}`);
  if (spec.deletes) fields.push(`deletes: ${text(spec.deletes)}`);

  return [
    "pub fn kind() -> notation.Kind {",
    ...maps,
    "    notation.Kind {",
    ...fields.map((field) => `        ${field},`),
    "    }",
    "}",
  ].join("\n");
}

function operations(plan: Plan, sdk: SdkFunctions): string {
  const { create, read, update, delete: remove } = plan.operations;
  const key = primaryKey(plan);
  const deletedAt = plan.spec.deletedWhenSet;
  const readFunction = functionOf(sdk, read);
  const output = (path: string) => {
    const member = readFunction.output.members?.get(path);
    if (!member) {
      throw new Error(
        `${plan.blueprint.id}: The Blood SDK's ${readFunction.name} doesn't return ${path}`,
      );
    }
    return member;
  };
  const secondary = plan.params.filter((param) => param.role);

  // Some blueprints don't list the error that a call gives for a missing
  // resource. For such a call, a 404 that matches none of the listed errors
  // means that the resource is missing. The TypeScript resource does the same.
  const unlisted404 = "error.matched.is_none() && error.status == .Some(404)";
  const lists404 = (operation: DraftOperation) =>
    handlesNotFound(plan, operation);
  const compared = plan.params.filter((param) =>
    plan.readValues.has(param.name),
  );

  const signature = (operation: string, returns: string) =>
    `pub fn ${operation}(i: notation.Instance)${returns} needs { blueprints.cloudflare.Http } fails { notation.Fault } {`;
  const notFound = `fail .NotFound(${text(`${plan.name} was not found`)})`;
  const call = (
    operation: DraftOperation,
    result: string,
    handlers: string[],
  ) => [
    `    let ${result} = ${functionOf(sdk, operation).name}(${input(plan, operation, sdk)}) catch {`,
    ...(handlers.length === 1
      ? [`        error => ${handlers[0]},`]
      : [
          "        error => {",
          ...handlers.map((handler) => `            ${handler}`),
          "        },",
        ]),
    "    }",
  ];

  const created = functionOf(sdk, create).output.members?.get(
    plan.assignedKey!,
  );
  if (created?.type.type !== "str") {
    throw new Error(
      `${plan.blueprint.id}: The Blood SDK doesn't return ${key.name} as text`,
    );
  }
  const blocks = [
    [
      signature("create", ` -> ${MAP}`),
      ...call(create, "reply", ["fail notation.cloudflare.fault(error)"]),
      `    let id = if reply.output is .Some(made) { made.${created.field} } else { Option<str>.None }`,
      `    notation.cloudflare.created(${text(key.name)}, id)?`,
      "}",
    ],
    [
      signature("read", ` -> ${MAP}`),
      ...call(read, "reply", [
        ...(lists404(read) ? [] : [`if ${unlisted404} { ${notFound} }`]),
        "fail notation.cloudflare.fault(error)",
      ]),
      `    let ${deletedAt || compared.length ? "found" : "_"} = notation.cloudflare.found(reply, ${text(plan.name)})?`,
      ...(deletedAt
        ? [
            `    if found.${output(deletedAt).field}.is_some() {`,
            `        ${notFound}`,
            "    }",
          ]
        : []),
      `    let out = notation.cloudflare.key_of(i, ${list(secondary)})`,
      ...compared.map((param) => {
        const path = plan.readValues.get(param.name)!;
        const member = output(path);
        const unset = valueOfNull(param, plan.spec);
        const found = `found.${member.field}${
          member.type.variants ? ".map { move x => x.text() }" : ""
        }${unset === undefined ? "" : ` ?? ${value(unset)}`}`;
        return `    out.insert(${text(param.name)}, notation.value(${found}))`;
      }),
      "    out",
      "}",
    ],
    ...(update
      ? [
          [
            signature("update", ""),
            ...call(update, "_", ["fail notation.cloudflare.fault(error)"]),
            "}",
          ],
        ]
      : []),
    [
      signature("delete", ""),
      ...call(remove, "_", [
        `if error.kind == .NotFound${lists404(remove) ? "" : ` || (${unlisted404})`} { return }`,
        "fail notation.cloudflare.fault(error)",
      ]),
      "}",
    ],
  ];
  return `${blocks.map((block) => block.join("\n")).join("\n\n")}\n`;
}

function functionOf(sdk: SdkFunctions, { call }: DraftOperation) {
  const found = sdk.get(call.name);
  if (!found) throw new Error(`The Blood SDK has no call ${call.name}`);
  return found;
}

/** Writes the input of a call, from the params and the key of the instance `i`. */
function input(plan: Plan, operation: DraftOperation, sdk: SdkFunctions) {
  const { lifecycle } = operation;
  const members = functionOf(sdk, operation).input?.members;
  const entries = requestEntries(
    plan.index,
    operation,
    plan.params,
    (param) => sentParam(param, lifecycle),
    [],
    lifecycle === "read" || lifecycle === "delete",
    true,
  );
  const fields = entries.map(([source, path]) => {
    const member = members?.get(path);
    const param = plan.params.find((param) => param.path === source);
    if (!member || !param) {
      throw new Error(
        `${plan.blueprint.id}: The generator can't write this in Blood yet: ${operation.call.name} with a value at ${path}.`,
      );
    }
    return `        ${member.field}: ${argument(plan, param, member, lifecycle)},`;
  });
  return `.{\n${fields.join("\n")}\n    }`;
}

/**
 * Returns the param's path if the operation sends the param. The TypeScript
 * resource sends the same params.
 */
function sentParam(param: Param, lifecycle: Lifecycle): string | undefined {
  if (lifecycle === "create") {
    return param.propertyType === "param" ? param.path : undefined;
  }
  if (param.role) return param.path;
  return lifecycle === "update" && !param.immutable ? param.path : undefined;
}

function argument(
  plan: Plan,
  param: Param,
  member: BloodMember,
  lifecycle: Lifecycle,
): string {
  const { type, as } = SCALARS[param.field.type]!;
  checkType(plan, param, member.type, type);
  const convert = (code: string) =>
    member.type.variants ? `${member.type.type}.of(${code})` : code;
  const given = `notation.cloudflare.param(i, ${text(param.name)}).${as}()`;
  const clear = plan.spec.fields[param.path]?.clear;

  let certain: string | undefined;
  if (param.role || (param.required && type === "str")) {
    certain = convert(`i.text(${text(param.name)})`);
  } else if (lifecycle === "update" && clear !== undefined) {
    certain = convert(`${given} ?? ${value(clear)}`);
  }
  if (certain) return member.optional ? `.Some(${certain})` : certain;
  if (!member.optional) {
    return `${given} ?? fail .Refused("\${i.id} has no ${param.name}")`;
  }
  return member.type.variants
    ? `${given}.map { move text => ${convert("text")} }`
    : given;
}

function checkType(plan: Plan, param: Param, sent: BloodType, type: string) {
  if (sent.variants ? type === "str" : sent.type === type) return;
  throw new Error(
    `${plan.blueprint.id}: The generator can't write this in Blood yet: ${param.path} as ${sent.type}.`,
  );
}

function rawText(pattern: string): string {
  return pattern.includes('"') ? `r#"${pattern}"#` : `r"${pattern}"`;
}

/**
 * What `\d` and `\w` match in JavaScript. Each value ends with a range, so that
 * a `-` after it in a character class is an ordinary character.
 */
const RANGES: Record<string, string> = { d: "0-9", w: "_A-Za-z0-9" };

/**
 * Rewrites a JavaScript pattern as one that means the same to the PCRE engine
 * of Blood's `regex` package. There, `$` also matches before a last line break,
 * `\d` and `\w` can match characters outside ASCII, and `.` matches `\r`. Throws
 * for syntax that isn't known to mean the same. JavaScript counts an emoji as
 * two characters and Blood counts it as one, so a length limit can differ.
 */
export function portablePattern(pattern: string): string {
  const refuse = (syntax: string): never => {
    throw new Error(`Blood can't check ${syntax} in ${pattern}`);
  };
  if (/[^\x20-\x7e]/.test(pattern)) refuse("characters outside ASCII");
  const escape = (token: string, inClass: boolean) => {
    const range = RANGES[token.slice(1)];
    if (range) return inClass ? range : `[${range}]`;
    return /^\\[^A-Za-z0-9]$/.test(token) ? token : refuse(token);
  };
  return pattern.replace(
    /\\.?|\[(?:\\.|[^\]\\])*\]|\(\?(?:<?.)?|[.$]/g,
    (token) => {
      if (token === ".") return "[^\\r\\n]";
      if (token === "$") return "\\z";
      if (token.startsWith("\\")) return escape(token, false);
      if (token.startsWith("(")) {
        return /^\(\?(?:[:=!]|<[=!])$/.test(token) ? token : refuse(token);
      }
      if (/^\[\^?\]$|[^[^]-\\[dw]/.test(token)) refuse(token);
      const members = token
        .slice(1, -1)
        .replace(/\\.|\[/g, (member) =>
          member === "[" ? "\\[" : escape(member, true),
        );
      return `[${members}]`;
    },
  );
}

/**
 * Writes the functions that find a generated resource by its type and run its
 * operations.
 */
export function bloodRegistry(resources: BloodResource[]): string {
  const sorted = [...resources].sort((a, b) => (a.type < b.type ? -1 : 1));
  const match = (
    name: string,
    of: (resource: BloodResource) => string,
    otherwise: string,
    from = sorted,
  ) => [
    `match ${name} {`,
    ...from.map((entry) => `    ${text(entry.type)} => ${of(entry)},`),
    `    _ => ${otherwise},`,
    "}",
  ];
  const operation = (
    name: string,
    returns: string,
    from = sorted,
  ) => `pub fn ${name}(i: notation.Instance)${returns} needs { notation.cloudflare.Client } fails { notation.Fault } {
    provide { notation.cloudflare.Client.Blueprints } {
${match(
  "i.kind",
  (entry) => `notation.cloudflare.${entry.module}.${name}(i)?`,
  "fail notation.cloudflare.not_here(i)",
  from,
)
  .map((line) => `        ${line}`)
  .join("\n")}
    }
}`;
  return [
    `namespace ${NAMESPACE}.generated\n`,
    "// Finds a generated resource by its type, and runs its operations.\n",
    `pub fn kind_of(kind: str) -> Option<notation.Kind> {
${match(
  "kind",
  (entry) => `.Some(notation.cloudflare.${entry.module}.kind())`,
  ".None",
)
  .map((line) => `    ${line}`)
  .join("\n")}
}\n`,
    `${operation("create", ` -> ${MAP}`)}\n`,
    `${operation("read", ` -> ${MAP}`)}\n`,
    `${operation(
      "update",
      "",
      sorted.filter((entry) => entry.updates),
    )}\n`,
    `${operation("delete", "")}\n`,
  ].join("\n");
}
