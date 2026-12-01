import {
  BlueprintEmitter,
  FieldIndex,
  callList,
  describeCondition,
  errorId,
  isMapped,
  jsDocOf,
  parseType,
  propertyKey,
  requestType,
  requiredBy,
  responseType,
  type Blueprint,
  type BlueprintError,
  type Call,
  type ErrorRef,
  type Field,
} from "./blueprint.ts";
import { kebab, literal, lowerFirst, matcher, pascal, wrap } from "./code.ts";

export type DraftOptions = {
  /** The blueprints of the `related` list that the blueprints repo has, by id. */
  related: Map<string, Blueprint>;

  /**
   * Returns the contents of a file of the provider package, by its path in
   * the package, or `undefined` when the file doesn't exist.
   */
  existing: (path: string) => string | undefined;

  /** The runtime module and its test, written when the package lacks them. */
  templates: { operation: string; operationTest: string };
};

export type Draft = {
  /** The provider package's directory in `packages`, such as `cloudflare`. */
  packageName: string;

  /** The code of each file to write, by its path in the package. */
  files: Map<string, string>;
};

/** The paths of a blueprint's resource and api modules in its package. */
export function draftPaths(blueprint: Blueprint) {
  const service = serviceDir(blueprint);
  return {
    packageName: kebab(blueprint.provider),
    resource: `src/resources/${service}/${kebab(resourceName(blueprint))}.ts`,
    api: `src/api/${service}/${kebab(blueprint.name)}.ts`,
    shared: `src/api/${service}/shared.ts`,
    operation: "src/api/operation.ts",
    operationTest: "test/api/operation.test.ts",
  };
}

function serviceDir(blueprint: Blueprint): string {
  return kebab(blueprint.service.replace(/\W+/g, ""));
}

function resourceName(blueprint: Blueprint): string {
  return `${blueprint.service.replace(/\W+/g, "")}${blueprint.name}`;
}

// A field called `name` or `id` is named after the resource, such as
// `BucketName`, so that it reads well in another resource's config.
function paramName(blueprint: Blueprint, fieldName: string): string {
  if (fieldName === "name" || fieldName === "id") {
    return `${blueprint.name}${pascal(fieldName)}`;
  }
  return pascal(fieldName);
}

type Lifecycle = "create" | "read" | "update" | "delete";

type DraftOperation = {
  lifecycle: Lifecycle;
  /** The operation's name in the api module, such as `CreateCustomDomain`. */
  name: string;
  call: Call;
  todos: string[];
};

type Param = {
  name: string;
  path: string;
  field: Field;
  propertyType: "param" | "computed";
  role?: "primaryKey" | "secondaryKey";
  required: boolean;
  immutable: boolean;
  todos: string[];
};

type Dependency = {
  /** The dependency's name in `deps`, such as `bucket`. */
  key: string;
  className: string;
  module: string;

  /** The params that the dependency gives, and its output for each. */
  gives: Map<string, string>;

  /** Why the resource blocks the delete of the dependency, if it does. */
  blocksDelete?: string;
};

const VERBS: Record<Lifecycle, string> = {
  create: "Create",
  read: "Get",
  update: "Update",
  delete: "Delete",
};

/**
 * Drafts a resource from a blueprint: the resource module, the api module
 * with its calls, and the modules they import when the package lacks them.
 */
export function draft(blueprint: Blueprint, options: DraftOptions): Draft {
  const index = new FieldIndex(blueprint);
  const paths = draftPaths(blueprint);
  const name = resourceName(blueprint);
  const files = new Map<string, string>();

  // An import of `src/api/<service>` resolves to the file before the folder,
  // so the file and the draft's folder would be two modules with one name.
  const serviceFile = `src/api/${serviceDir(blueprint)}.ts`;
  if (options.existing(serviceFile) !== undefined) {
    throw new Error(
      `The package has ${serviceFile}, and the draft writes its api modules into the folder src/api/${serviceDir(blueprint)}/. Move ${serviceFile} to src/api/${serviceDir(blueprint)}/index.ts first. Its imports then stay the same.`,
    );
  }

  // 1. The call of each operation. An operation with more than one step makes
  // its first call, and the other steps become TODOs.
  const operations = new Map<Lifecycle, DraftOperation>();
  for (const operation of blueprint.operations) {
    if (operation.name === "list") continue;
    const [first, ...rest] = operation.steps;
    const todos = rest.map(
      (step) =>
        `make ${step.call}${step.when ? ` when ${step.when}` : ""}, which is also a step of the blueprint's ${operation.name} operation`,
    );

    if (operation.whenExists) {
      const { sameInput, otherInput, error } = operation.whenExists;
      todos.push(
        `when the resource exists, Cloudflare answers a create with the same input with "${sameInput ?? "unknown"}" and one with other input with "${otherInput ?? "unknown"}"${error ? `, with ${refId(index, error)}` : ""}`,
      );
    }

    if (operation.readLag && operation.readLag.seconds > 0) {
      todos.push(
        `the read can show the old state for ${operation.readLag.seconds} seconds after the ${operation.name}`,
      );
    }

    for (const note of operation.notes) todos.push(note.behaviour);

    operations.set(operation.name, {
      lifecycle: operation.name,
      name: `${VERBS[operation.name]}${blueprint.name}`,
      call: index.call(first.call),
      todos,
    });
  }

  for (const lifecycle of ["create", "read", "delete"] as const) {
    if (!operations.has(lifecycle)) {
      throw new Error(`The blueprint has no ${lifecycle} operation`);
    }
  }

  const create = operations.get("create")!;
  const read = operations.get("read")!;
  const update = operations.get("update");
  const remove = operations.get("delete")!;

  const sends = (operation: DraftOperation, path: string) =>
    operation.call.sends.some(
      (entry) => isMapped(entry) && entry.field === path,
    );

  // 2. The keys, from the identity key. The last field is the primary key.
  const resourceTodos: string[] = [];
  const identity = callList(blueprint.identity.key);
  const params: Param[] = identity.map((path, i) => ({
    name: paramName(blueprint, index.get(path).name),
    path,
    field: index.get(path),
    propertyType: "param",
    role: i === identity.length - 1 ? "primaryKey" : "secondaryKey",
    required: true,
    immutable: true,
    todos: [],
  }));

  for (const note of blueprint.identity.notes) {
    resourceTodos.push(note.behaviour);
  }

  // 3. The params and computed values, from the other top-level fields. An
  // input field that the create call doesn't send is left out.
  for (const path of index.children("")) {
    if (identity.includes(path)) continue;
    const field = index.get(path);
    const todos: string[] = [];

    if (field.role === "output") {
      params.push({
        name: paramName(blueprint, field.name),
        path,
        field,
        propertyType: "computed",
        required: false,
        immutable: true,
        todos,
      });
      continue;
    }

    if (!sends(create, path)) {
      const calls = [
        ...callList(field.createCall),
        ...callList(field.changeCall),
      ];
      resourceTodos.push(
        `${path} is not a param, since ${create.call.name} doesn't send it${calls.length > 0 ? `. It is set by ${calls.join(", ")}` : ""}`,
      );
      continue;
    }

    let required = requiredBy(field, create.call.name);
    if (update && requiredBy(field, update.call.name) && !required) {
      required = true;
      todos.push(
        `required, since ${update.call.name} refuses a request without it, though ${create.call.name} accepts one`,
      );
    }

    const change = callList(field.changeCall);
    let immutable = true;
    if (update && change.includes(update.call.name)) {
      immutable = false;
    } else if (change.length > 0) {
      todos.push(
        `immutable, since it is changed by ${change.join(", ")}, which the update doesn't make`,
      );
    }

    params.push({
      name: paramName(blueprint, field.name),
      path,
      field,
      propertyType: "param",
      required,
      immutable,
      todos,
    });
  }

  const paramOf = (path: string) => params.find((param) => param.path === path);

  // 4. The facts of each field that the schema doesn't check.
  for (const param of params) {
    param.todos.push(...unchecked(index, param.path));
  }

  // 5. The read result: each param or computed value that the read call
  // returns. An object can be returned field by field.
  const readMembers = new Map<string, string>();
  for (const param of params) {
    if (param.role) continue;
    if (param.field.sensitive) continue;
    const returned = read.call.returns
      .filter(isMapped)
      .find((entry) => entry.field === param.path);
    const at = returned
      ? resultPath(read.call, returned.path)
      : objectReturned(index, read.call, param.path);
    if (at) {
      readMembers.set(param.name, at);
    } else {
      param.todos.push(`${read.call.name} doesn't return it`);
    }
  }

  // 6. The dependencies: one per related blueprint that has a resource in the
  // package. A dependency gives each key that refers to it, and each key with
  // the name of a field of its identity key.
  const dependencies: Dependency[] = [];
  for (const related of blueprint.related) {
    const other = options.related.get(related.id);
    const module = other && draftPaths(other).resource;
    if (!other || !module || options.existing(module) === undefined) {
      resourceTodos.push(
        `depend on ${related.id}, which has no resource in the package yet`,
      );
      continue;
    }

    const otherIdentity = callList(other.identity.key);
    const gives = new Map<string, string>();
    let blocksDelete: string | undefined;

    for (const param of params) {
      if (param.propertyType !== "param") continue;
      if (dependencies.some((dependency) => dependency.gives.has(param.name)))
        continue;
      const reference = param.field.references;
      if (reference?.resource === related.id) {
        gives.set(param.name, paramName(other, reference.field));
        if (reference.whenDeleted) {
          blocksDelete = reference.whenDeleted.behaviour;
        }
      } else if (param.role && otherIdentity.includes(param.field.name)) {
        gives.set(param.name, paramName(other, param.field.name));
      }
    }

    dependencies.push({
      key: lowerFirst(related.name),
      className: resourceName(other),
      module: module.replace(/\.ts$/, ""),
      gives,
      blocksDelete,
    });
  }

  const given = new Set(
    dependencies.flatMap((dependency) => [...dependency.gives.keys()]),
  );

  // Cloudflare's runtime knows the account.
  const runtimeGives = params
    .filter(
      (param) => param.field.name === "account_id" && !given.has(param.name),
    )
    .map((param) => param.name);

  // 7. The shared module of the service: the path that every call starts
  // with, the headers that every call sends, and the errors of every call.
  const shared = sharedModule(index);
  const existingShared = options.existing(paths.shared);
  const sharedNames = new Set(
    existingShared === undefined
      ? shared.names
      : [...existingShared.matchAll(/export (?:const|function) (\w+)/g)].map(
          (match) => match[1]!,
        ),
  );

  if (existingShared === undefined) files.set(paths.shared, shared.code);
  if (options.existing(paths.operation) === undefined) {
    files.set(paths.operation, options.templates.operation);
  }
  if (options.existing(paths.operationTest) === undefined) {
    files.set(paths.operationTest, options.templates.operationTest);
  }

  // 8. The api module and the resource module.
  const ordered = [create, update, read, remove].filter(
    (operation): operation is DraftOperation => operation !== undefined,
  );

  files.set(
    paths.api,
    apiModule(blueprint, index, ordered, read, shared, sharedNames),
  );
  files.set(
    paths.resource,
    resourceModule({
      blueprint,
      index,
      name,
      params,
      paramOf,
      operations: { create, read, update, delete: remove },
      readMembers,
      dependencies,
      runtimeGives,
      resourceTodos,
      apiModule: paths.api.replace(/\.ts$/, ""),
    }),
  );

  return { packageName: paths.packageName, files };
}

// The facts of a field and the fields inside it that the schema doesn't
// check, as TODOs.
function unchecked(index: FieldIndex, path: string): string[] {
  const out: string[] = [];
  const paths = [
    path,
    ...index.paths().filter((other) => other.startsWith(`${path}.`)),
    ...index.paths().filter((other) => other.startsWith(`${path}[].`)),
  ];

  for (const current of paths) {
    const field = index.get(current);
    const at = current === path ? "" : `${current}: `;
    if (field.constraint) out.push(`${at}check: ${field.constraint}`);

    if (field.role === "output" && current !== path) {
      const parent = index.ancestors(current)[0];
      if (parent && index.get(parent).role !== "output") {
        out.push(`${at}an output inside an input value, left out`);
      }
    }

    for (const refusal of field.refuses ?? []) {
      out.push(
        `${at}Cloudflare refuses ${refusal.input}${refusal.when ? ` when ${describeCondition(refusal.when)}` : ""}${refusal.calls ? ` in ${refusal.calls.join(", ")}` : ""}, with ${refId(index, refusal.error)}`,
      );
    }

    for (const rule of field.uniqueBy ?? []) {
      out.push(
        `${at}Cloudflare refuses two entries with the same ${rule.fields.join(" and ")}${rule.error ? `, with ${refId(index, rule.error)}` : ""}`,
      );
    }

    if (field.requiredWhen) {
      out.push(
        `${at}required when ${describeCondition(field.requiredWhen)}, which the schema may not check`,
      );
    }
    if (field.acceptedWhen) {
      out.push(
        `${at}accepted only when ${describeCondition(field.acceptedWhen)}`,
      );
    }
    if (field.precondition) {
      out.push(`${at}a precondition of ${field.precondition.calls.join(", ")}`);
    }
    if (field.omittedEntries) {
      const verb =
        field.omittedEntries.entries === "removed" ? "removes" : "keeps";
      out.push(`${at}a change ${verb} the entries that it leaves out`);
    }
    if (field.blocks) {
      out.push(
        `${at}while ${field.blocks.values.join(" or ")}, blocks ${field.blocks.calls.join(", ")}`,
      );
    }
    if (field.references?.whenMissing) {
      const { result, error } = field.references.whenMissing;
      out.push(
        result === "refused"
          ? `${at}when the ${field.references.resource} doesn't exist, Cloudflare refuses the call${error ? ` with ${refId(index, error)}` : ""}`
          : `${at}when the ${field.references.resource} doesn't exist, Cloudflare accepts the call`,
      );
    }

    for (const note of field.notes) {
      out.push(`${at}${note.behaviour}`);
    }
  }

  return out;
}

// The id of the error that a reference names. A reference without a code is
// found by its kind and message.
function refId(index: FieldIndex, ref: ErrorRef): string {
  if (ref.code !== undefined) return errorId(ref);
  const error = index.blueprint.errors.find(
    (e) =>
      e.code === undefined && e.kind === ref.kind && e.message === ref.message,
  );
  return error ? errorId(error) : `${ref.kind} (${ref.message})`;
}

// The path of a response member inside the Cloudflare envelope's `result`.
function resultPath(call: Call, path: string): string {
  if (!path.startsWith("result.")) {
    throw new Error(
      `${call.name} returns ${path} outside the envelope's result`,
    );
  }
  return path.slice("result.".length);
}

// The result path of an object field that the call returns field by field,
// such as `status` for `result.status.ssl` and `result.status.ownership`.
function objectReturned(
  index: FieldIndex,
  call: Call,
  path: string,
): string | undefined {
  if (index.get(path).type !== "object") return undefined;
  let parent: string | undefined;
  for (const child of index.children(index.container(path))) {
    const entry = call.returns
      .filter(isMapped)
      .find((entry) => entry.field === child);
    const name = index.get(child).name;
    if (!entry?.path.endsWith(`.${name}`)) return undefined;
    const prefix = entry.path.slice(0, -name.length - 1);
    if (parent !== undefined && parent !== prefix) return undefined;
    parent = prefix;
  }
  return parent && resultPath(call, parent);
}

type Shared = {
  code: string;
  names: string[];

  /** The path that every call starts with, and the function that builds it. */
  path?: { prefix: string; name: string; labels: string[] };

  /** The headers that every call sends, and the function that builds them. */
  headers?: { name: string; entries: { header: string; field: string }[] };

  /** The errors of every call, by error id. */
  errors: Map<string, string>;
};

// The parts that every call of the blueprint shares.
function sharedModule(index: FieldIndex): Shared {
  const calls = index.blueprint.calls;
  const pathOf = (call: Call) => call.name.split(" ")[1]!;
  const out: Shared = { code: "", names: [], errors: new Map() };
  const parts: string[] = [];

  // The longest prefix of whole segments that every path has, up to its last
  // path parameter.
  const segments = calls.map((call) => pathOf(call).split("/"));
  const common: string[] = [];
  for (let i = 0; segments.every((list) => i < list.length); i++) {
    const segment = segments[0]![i]!;
    if (!segments.every((list) => list[i] === segment)) break;
    common.push(segment);
  }
  const last = common.findLastIndex((segment) => segment.startsWith("{"));
  if (last > 0) {
    const prefix = common.slice(0, last + 1).join("/");
    const labels = [...prefix.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
    const base = labels.at(-1)!.replace(/(_name|_id|Name|Id)$/, "");
    const name = `${lowerFirst(pascal(base))}Path`;
    const args = labels.map((label) => lowerFirst(pascal(label)));
    const template = prefix.replace(
      /\{([^}]+)\}/g,
      (_, label: string) =>
        `\${encodeURIComponent(${lowerFirst(pascal(label))})}`,
    );
    parts.push(
      `/** \`${prefix}\` */\nexport const ${name} = (${args.map((arg) => `${arg}: string`).join(", ")}) =>\n  \`${template}\`;`,
    );
    out.names.push(name);
    out.path = { prefix, name, labels };
  }

  // The headers that every call sends from the same field.
  const headersOf = (call: Call) =>
    call.sends
      .filter(isMapped)
      .filter((entry) => entry.in === "header")
      .map((entry) => ({ header: entry.path, field: entry.field }));
  const everyCall = headersOf(calls[0]!).filter((header) =>
    calls.every((call) =>
      headersOf(call).some(
        (other) =>
          other.header === header.header && other.field === header.field,
      ),
    ),
  );
  if (everyCall.length > 0) {
    const name = "headers";
    const args = everyCall.map((entry) => lowerFirst(pascal(entry.field)));
    parts.push(
      `/** The headers that every call sends. */\nexport const ${name} = (${args.map((arg) => `${arg}: string | undefined`).join(", ")}) => (${literal(everyCall.map((entry, i) => [args[i]!, entry.header] as const))});`,
    );
    out.names.push(name);
    out.headers = { name, entries: everyCall };
  }

  // The errors that every call can return.
  const errors = index.blueprint.errors.filter((error) => !error.calls);
  for (const error of errors) {
    const name = `${lowerFirst(pascal(error.kind.replace(/ /g, "_")))}${error.code ?? `Status${error.status}`}`;
    parts.push(
      `export const ${name} = {\n  tag: ${JSON.stringify(errorId(error))},\n  matchers: ${JSON.stringify([matcher(error, index.blueprint.errors)])},\n} as const;`,
    );
    out.names.push(name);
    out.errors.set(errorId(error), name);
  }

  out.code = `${parts.join("\n\n")}\n`;
  return out;
}

// The api module: each operation's input type, the read's output type, and
// each operation's call and errors.
function apiModule(
  blueprint: Blueprint,
  index: FieldIndex,
  operations: DraftOperation[],
  read: DraftOperation,
  shared: Shared,
  sharedNames: Set<string>,
): string {
  const parts: string[] = [];
  let usesShared = false;
  let usesQuery = false;

  for (const operation of operations) {
    const { call } = operation;
    const required = (path: string) => requiredBy(index.get(path), call.name);
    const members = new Map<string, string>();
    for (const entry of call.sends.filter(isMapped)) {
      if (members.has(entry.field)) continue;
      const field = index.get(entry.field);
      const optional = entry.in === "path" || required(entry.field) ? "" : "?";
      members.set(
        entry.field,
        `${jsDocOf(field, "  ")}  ${member(entry.field)}${optional}: ${requestType(index, entry.field, required)};`,
      );
    }
    parts.push(
      `export type ${operation.name}Input = {\n${[...members.values()].join("\n")}\n};`,
    );
  }

  parts.push(
    `/** The members of the ${read.name} result. */\nexport type ${read.name}Output = {\n${read.call.returns
      .filter(isMapped)
      .filter((entry) => entry.path.startsWith("result."))
      .filter((entry) => !entry.path.slice("result.".length).includes("["))
      .map(
        (entry) =>
          `  ${propertyKey(entry.path.slice("result.".length).split(".")[0]!)}?: ${topResponseType(index, read.call, entry.path)} | null;`,
      )
      .filter((line, i, all) => all.indexOf(line) === i)
      .join("\n")}\n};`,
  );

  for (const operation of operations) {
    const code = operationCode(
      blueprint,
      index,
      operation,
      operation === read,
      shared,
      sharedNames,
    );
    if (code.includes("shared.")) usesShared = true;
    if (code.includes("${query(")) usesQuery = true;
    parts.push(code);
  }

  const imports = [
    `import { ${usesQuery ? "query, " : ""}type Operation } from "src/api/operation";`,
    usesShared ? `import * as shared from "./shared";` : "",
  ].filter(Boolean);

  return `${[imports.join("\n"), ...parts].join("\n\n")}\n`;
}

// The type of the top-level member of a result that holds the entry at
// `path`, such as `status` for `result.status.ssl`.
function topResponseType(index: FieldIndex, call: Call, path: string): string {
  const top = path.slice("result.".length).split(".")[0]!;
  const direct = call.returns
    .filter(isMapped)
    .find((entry) => entry.path === `result.${top}`);
  if (direct) return responseType(index, direct.field);

  const nested = call.returns
    .filter(isMapped)
    .filter((entry) => entry.path.startsWith(`result.${top}.`));
  const members = nested.map((entry) => {
    const name = entry.path.slice(`result.${top}.`.length);
    return `${propertyKey(name)}?: ${responseType(index, entry.field)} | null;`;
  });
  return `{ ${members.join(" ")} }`;
}

// An input member is named by its field's path, with `_` for each dot.
function member(path: string): string {
  return path.replace(/\./g, "_");
}

// The action of an error, from its kind. A not-found error on a read or a
// delete means that the resource is gone, and every other error fails.
function defaultAction(
  blueprint: Blueprint,
  index: FieldIndex,
  operation: DraftOperation,
  error: BlueprintError,
): { code: string; comment?: string } {
  const reuse = blueprint.identity.reuseDelay;
  if (
    operation.lifecycle === "create" &&
    reuse?.error &&
    reuse.seconds > 0 &&
    refId(index, reuse.error) === errorId(error)
  ) {
    return {
      code: `{ retryAfterSeconds: ${reuse.seconds} }`,
      comment: `The identifier can be used again ${reuse.seconds} seconds after a delete.`,
    };
  }

  if (error.kind === "retry") {
    return {
      code: "{ retryAfterSeconds: 10 }",
      comment: "TODO: the blueprint doesn't say how long to wait.",
    };
  }

  if (
    error.kind === "not found" &&
    (operation.lifecycle === "read" || operation.lifecycle === "delete")
  ) {
    return { code: "{ value: undefined }" };
  }

  return { code: `"fail"` };
}

function operationCode(
  blueprint: Blueprint,
  index: FieldIndex,
  operation: DraftOperation,
  isRead: boolean,
  shared: Shared,
  sharedNames: Set<string>,
): string {
  const { call } = operation;
  const match = /^(GET|PUT|POST|PATCH|DELETE) (\/\S*)$/.exec(call.name);
  if (!match) throw new Error(`${call.name} is not an HTTP method and path`);
  const [, method, uri] = match;

  const mapped = call.sends.filter(isMapped);
  const of = (part: string | undefined) =>
    mapped.filter((entry) => entry.in === part);
  const inputType = `${operation.name}Input`;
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
  let rest = uri!;
  let start = "";
  if (
    shared.path &&
    sharedNames.has(shared.path.name) &&
    rest.startsWith(shared.path.prefix)
  ) {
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

  // The headers, which use the shared headers when the package has them.
  let headerEntries = of("header");
  const headerParts: string[] = [];
  if (shared.headers && sharedNames.has(shared.headers.name)) {
    const sharedHeaders = shared.headers.entries;
    if (
      sharedHeaders.every((entry) =>
        headerEntries.some(
          (other) => other.path === entry.header && other.field === entry.field,
        ),
      )
    ) {
      headerParts.push(
        `...shared.${shared.headers.name}(${sharedHeaders.map((entry) => input(entry.field)).join(", ")})`,
      );
      headerEntries = headerEntries.filter(
        (entry) => !sharedHeaders.some((other) => other.header === entry.path),
      );
    }
  }
  headerParts.push(
    ...headerEntries.map(
      (entry) => `${JSON.stringify(entry.path)}: ${input(entry.field)}`,
    ),
  );

  const body = of(undefined).map(
    (entry) => [input(entry.field), entry.path] as const,
  );
  if (of("part").length > 0) {
    throw new Error(
      `${call.name} sends a multipart body, which the generator doesn't build`,
    );
  }

  // The errors, each with the default action of its kind.
  const errors = index.errorsOf(call.name);
  const entries = errors.map((error) => {
    const { code: action, comment } = defaultAction(
      blueprint,
      index,
      operation,
      error,
    );
    const notApplied =
      (error.status ?? 0) >= 500 && error.callMayHaveApplied?.value === false
        ? " notApplied: true,"
        : "";
    const sharedName = !error.calls
      ? shared.errors.get(errorId(error))
      : undefined;
    const lines = comment ? `    // ${comment}\n` : "";

    if (sharedName && sharedNames.has(sharedName)) {
      return `${lines}    { ...shared.${sharedName}, action: ${action},${notApplied} },`;
    }
    const matchers = JSON.stringify([matcher(error, errors)]);
    return `${lines}    { tag: ${JSON.stringify(errorId(error))}, matchers: ${matchers}, action: ${action},${notApplied} },`;
  });

  const fields = [
    `  name: "${operation.name}",`,
    `  method: "${method}",`,
    `  path: (input: ${inputType}) => ${path},`,
    isRead ? `  result: undefined as unknown as ${operation.name}Output,` : "",
    headerParts.length === 1 && headerParts[0]!.startsWith("...")
      ? `  headers: (input: ${inputType}) => ${headerParts[0]!.slice(3)},`
      : headerParts.length > 0
        ? `  headers: (input: ${inputType}) => ({ ${headerParts.join(", ")} }),`
        : "",
    body.length > 0
      ? `  body: (input: ${inputType}) => (${literal(body)}),`
      : "",
    `  errors: [\n${entries.join("\n")}\n  ],`,
  ].filter(Boolean);

  return `/** ${call.name} */\nexport const ${lowerFirst(operation.name)} = {\n${fields.join("\n")}\n} as const satisfies Operation;`;
}

type ResourceInput = {
  blueprint: Blueprint;
  index: FieldIndex;
  name: string;
  params: Param[];
  paramOf: (path: string) => Param | undefined;
  operations: {
    create: DraftOperation;
    read: DraftOperation;
    update: DraftOperation | undefined;
    delete: DraftOperation;
  };
  readMembers: Map<string, string>;
  dependencies: Dependency[];
  runtimeGives: string[];
  resourceTodos: string[];
  apiModule: string;
};

function todoLines(todos: string[], indent: string): string {
  return todos
    .map((todo) => (/[.!?]$/.test(todo) ? todo : `${todo}.`))
    .flatMap((todo) =>
      wrap(`TODO: ${todo}`, 77 - indent.length).map(
        (line, j) => `${indent}// ${j === 0 ? "" : "  "}${line}`,
      ),
    )
    .map((line) => `${line}\n`)
    .join("");
}

function resourceModule(input: ResourceInput): string {
  const { blueprint, index, name, params, operations, dependencies } = input;
  const local = lowerFirst(name);
  const itemsName = `${local}Items`;
  const { create, read, update } = operations;
  const remove = operations.delete;

  // 1. The schema items. An output inside an input value is left out.
  const excluded = (path: string) => {
    const field = index.get(path);
    if (field.role !== "output") return false;
    return index
      .ancestors(path)
      .some((ancestor) => index.get(ancestor).role !== "output");
  };

  const emitter = new BlueprintEmitter(index, excluded, (path) =>
    requiredBy(index.get(path), create.call.name),
  );

  const items = params.map((param) => {
    const value = emitter.value(param.path);
    const flags = [
      `propertyType: "${param.propertyType}"`,
      `presence: "${param.required ? "required" : "optional"}"`,
      param.propertyType === "param" && param.immutable
        ? "immutable: true"
        : "",
      param.role ? `${param.role}: true` : "",
      param.field.sensitive ? "sensitive: true" : "",
      `value: ${value}`,
    ].filter(Boolean);
    return `${todoLines(param.todos, "  ")}${jsDocOf(param.field, "  ")}  ${param.name}: {\n    ${flags.join(",\n    ")},\n  },`;
  });

  for (const line of emitter.report) {
    input.resourceTodos.push(line);
  }

  // 2. The types. A value that holds an object takes its type from the
  // schema item.
  const typeOf = (param: Param) => {
    const { item } = parseType(param.field.type);
    return item === "object"
      ? `v.InferOutput<(typeof ${itemsName})["${param.name}"]["value"]>`
      : requestType(index, param.path, () => true);
  };

  const typeMembers = (list: Param[], allRequired = false) =>
    list
      .map(
        (param) =>
          `  ${param.name}${param.required || allRequired ? "" : "?"}: ${typeOf(param)};`,
      )
      .join("\n");

  const keys = params.filter((param) => param.role);
  const inputs = params.filter((param) => param.propertyType === "param");
  const mutable = inputs.filter((param) => !param.immutable);
  const computed = params.filter((param) => param.propertyType === "computed");

  // 3. The requests. A request member comes from the key or the params.
  const entriesOf = (
    operation: DraftOperation,
    source: (param: Param) => string | undefined,
  ) => {
    const entries: (readonly [string, string])[] = [];
    const seen = new Set<string>();
    for (const entry of operation.call.sends.filter(isMapped)) {
      if (seen.has(entry.field)) continue;
      seen.add(entry.field);
      const param = input.paramOf(entry.field);
      const expression = param && source(param);
      if (!expression) {
        throw new Error(
          `${operation.call.name} sends ${entry.field}, which the request can't set`,
        );
      }
      entries.push([expression, member(entry.field)] as const);
    }
    return entries;
  };

  const fromKey = (param: Param) =>
    param.role ? `key.${param.name}` : undefined;
  const createEntries = entriesOf(create, (param) => `params.${param.name}`);
  const keyEntries = entriesOf(read, fromKey);
  const deleteEntries = entriesOf(remove, fromKey);
  const sameKey = JSON.stringify(keyEntries) === JSON.stringify(deleteEntries);

  const updateEntries = update
    ? entriesOf(update, (param) => {
        if (param.role) return `key.${param.name}`;
        if (param.immutable) return undefined;

        // A param left out of the config is unset with the value that the
        // blueprint gives for the update call.
        const unset = param.field.unsetRequest?.value;
        if (
          unset !== undefined &&
          callList(param.field.unsetCall).includes(update.call.name)
        ) {
          return `params.${param.name} ?? ${unset}`;
        }
        return `params.${param.name}`;
      })
    : [];

  const api = (operation: DraftOperation) =>
    `api.${lowerFirst(operation.name)}`;

  // 4. The read result. An object's members can be null in a response, and a
  // resource leaves them out.
  const readEntries = params
    .filter((param) => input.readMembers.has(param.name))
    .map((param) => {
      const at = `output.${input.readMembers.get(param.name)!.replace(/\./g, "?.")}`;
      return parseType(param.field.type).item === "object"
        ? `  ${param.name}: ${at} ? withoutNulls(${at}) : undefined,`
        : `  ${param.name}: ${at} ?? undefined,`;
    });

  const usesWithoutNulls = readEntries.some((entry) =>
    entry.includes("withoutNulls("),
  );

  // 5. The operations, and the params that come from the dependencies and
  // the runtime.
  const body = [
    `${todoLines(create.todos, "    ")}    create: async (params) => {\n      await sendCreate(${api(create)}, createRequest(params));\n    },`,
    `${todoLines(read.todos, "    ")}    read: async (key) => {\n      const output = await send(${api(read)}, ${sameKey ? "keyRequest" : "readRequest"}(key));\n      if (!output) throw new ResourceNotFoundError("${name} was not found");\n      return { ...key, ...readParams(output) };\n    },`,
    update
      ? `${todoLines(update.todos, "    ")}    update: async (key, _patch, params) => {\n      await send(${api(update)}, updateRequest(key, params));\n    },`
      : "",
    `${todoLines(remove.todos, "    ")}    delete: async (key) => {\n      await send(${api(remove)}, ${sameKey ? "keyRequest" : "deleteRequest"}(key));\n    },`,
  ];

  const runtimeEntries = input.runtimeGives.map(
    (param) => `${param}: accountId()`,
  );
  let chain = "";
  if (dependencies.length > 0) {
    const derived = [
      ...dependencies.flatMap((dependency) =>
        [...dependency.gives].map(
          ([own, theirs]) =>
            `    ${own}: deps.${dependency.key}.output.${theirs},`,
        ),
      ),
      ...runtimeEntries.map((entry) => `    ${entry},`),
    ];
    chain = `\n  .requireDependencies<${name}Dependencies>()\n  .deriveParams(async (${derived.some((line) => line.includes("deps.")) ? "{ deps }" : ""}) => ({\n${derived.join("\n")}\n  }))`;
  } else if (runtimeEntries.length > 0) {
    body.push(`    deriveParams: () => ({ ${runtimeEntries.join(", ")} }),`);
  }

  const blocks = dependencies.filter((dependency) => dependency.blocksDelete);
  const meta = [
    `  type: ${JSON.stringify(`${draftPaths(blueprint).packageName}/${kebab(blueprint.service.replace(/\W+/g, ""))}/${name}`)},`,
    `  provider: ${JSON.stringify(`@notation/${draftPaths(blueprint).packageName}/resources`)},`,
    blocks.length > 0
      ? `${blocks
          .map((dependency) =>
            wrap(dependency.blocksDelete!, 75)
              .map((line) => `  // ${line}\n`)
              .join(""),
          )
          .join(
            "",
          )}  blocksDeleteOf: [${blocks.map((dependency) => `${dependency.className}.type`).join(", ")}],`
      : "",
  ].filter(Boolean);

  const runtime = [
    input.runtimeGives.length > 0 ? "accountId" : "",
    "send",
    "sendCreate",
    usesWithoutNulls ? "withoutNulls" : "",
  ].filter(Boolean);

  const imports = [
    `import * as v from "valibot";`,
    `import { resource, ResourceNotFoundError } from "@notation/resource";`,
    `import { ${runtime.join(", ")} } from "src/api/operation";`,
    `import * as api from "${input.apiModule}";`,
    ...dependencies.map((dependency) =>
      blocks.includes(dependency)
        ? `import { ${dependency.className}, type ${dependency.className}Instance } from "${dependency.module}";`
        : `import type { ${dependency.className}Instance } from "${dependency.module}";`,
    ),
  ];

  const summary = wrap(blueprint.summary, 77)
    .map((line) => ` * ${line}`)
    .join("\n");

  const code = [
    imports.join("\n"),
    `export type ${name}Key = {\n${typeMembers(keys, true)}\n};`,
    `export type ${name}CreateParams = {\n${typeMembers(inputs)}\n};`,
    `export type ${name}UpdateParams = {\n${typeMembers(mutable)}\n};`,
    `export type ${name}ReadResult = {\n${typeMembers(computed)}\n};`,
    `export type ${name}Schema = {\n  Key: ${name}Key;\n  CreateParams: ${name}CreateParams;\n  UpdateParams: ${name}UpdateParams;\n  ReadResult: ${name}ReadResult;\n};`,
    dependencies.length > 0
      ? `// TODO: delete the dependencies that the resource doesn't need.\nexport type ${name}Dependencies = {\n${dependencies.map((dependency) => `  ${dependency.key}: ${dependency.className}Instance;`).join("\n")}\n};`
      : "",
    `${todoLines(input.resourceTodos, "")}const ${local} = resource<${name}Schema>({\n${meta.join("\n")}\n});`,
    `const ${itemsName} = {\n${items.join("\n")}\n} as const;`,
    `const createRequest = (\n  params: ${name}CreateParams,\n): api.${create.name}Input => (${literal(createEntries)});`,
    update
      ? `const updateRequest = (\n  key: ${name}Key,\n  params: ${name}UpdateParams,\n): api.${update.name}Input => (${literal(updateEntries)});`
      : "",
    sameKey
      ? `const keyRequest = (key: ${name}Key) => (${literal(keyEntries)});`
      : `const readRequest = (key: ${name}Key) => (${literal(keyEntries)});\n\nconst deleteRequest = (key: ${name}Key) => (${literal(deleteEntries)});`,
    `const readParams = (output: api.${read.name}Output) => ({\n${readEntries.join("\n")}\n});`,
    `/**\n${summary}\n *\n * Follows the blueprint \`${blueprint.id}\` at version ${blueprint.version}.\n */\nexport const ${name} = ${local}\n  .defineSchema(${itemsName})\n  .defineOperations({\n${body.filter(Boolean).join("\n\n")}\n  })${chain};`,
    `export type ${name}Instance = InstanceType<typeof ${name}>;`,
  ].filter(Boolean);

  return `${code.join("\n\n")}\n`;
}
