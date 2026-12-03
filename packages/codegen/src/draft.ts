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
import {
  kebab,
  literal,
  lowerFirst,
  member,
  messageMatcher,
  pascal,
  wrap,
} from "./code.ts";
import type { Dialect } from "./dialect.ts";
import { dialects } from "./dialects/index.ts";

export type DraftOptions = {
  /** The blueprints of the `related` list that the blueprints repo has, by id. */
  related: Map<string, Blueprint>;

  /**
   * Returns the contents of a file of the provider package, by its path in
   * the package, or `undefined` when the file doesn't exist.
   */
  existing: (path: string) => string | undefined;
};

export type Draft = {
  /** The provider package's directory in `packages`, such as `cloudflare`. */
  packageName: string;

  /** The code of each file to write, by its path in the package. */
  files: Map<string, string>;
};

/**
 * The paths of a blueprint's resource and api modules in its package. A
 * blueprint's id is `<package>/<service>/<name>`, such as
 * `cloudflare/r2/custom-domain`.
 */
export function draftPaths(blueprint: Blueprint) {
  const service = serviceDir(blueprint);
  return {
    packageName: idParts(blueprint)[0],
    resource: `src/resources/${service}/${kebab(resourceName(blueprint))}.ts`,
    api: `src/api/${service}/${kebab(blueprint.name)}.ts`,
    shared: `src/api/${service}/shared.ts`,
  };
}

function idParts(blueprint: Blueprint): [string, string, string] {
  const parts = blueprint.id.split("/");
  if (parts.length !== 3) {
    throw new Error(
      `The blueprint id ${blueprint.id} is not <package>/<service>/<name>`,
    );
  }
  return parts as [string, string, string];
}

function serviceDir(blueprint: Blueprint): string {
  return idParts(blueprint)[1];
}

export function dialectOf(blueprint: Blueprint): Dialect {
  const { packageName } = draftPaths(blueprint);
  const dialect = dialects[packageName];
  if (!dialect) {
    throw new Error(
      `The generator has no dialect for the package ${packageName}. Add one in packages/codegen/src/dialects.`,
    );
  }
  return dialect;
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

type BlueprintOperation = Blueprint["operations"][number];

// An operation that makes the call of one step. The other steps, and the
// condition of the step, become TODOs.
function draftOperation(
  blueprint: Blueprint,
  index: FieldIndex,
  operation: BlueprintOperation & { name: Lifecycle },
  main: number,
): DraftOperation {
  const step = operation.steps[main]!;
  const todos: string[] = [];

  if (step.when) todos.push(`make ${step.call} only when ${step.when}`);
  operation.steps.forEach((other, i) => {
    if (i === main) return;
    todos.push(
      `${i < main ? "before" : "after"} ${step.call}, make ${other.call}${other.when ? ` when ${other.when}` : ""}`,
    );
  });

  if (operation.whenExists) {
    const { sameInput, otherInput, error } = operation.whenExists;
    todos.push(
      `when the resource exists, ${blueprint.provider} answers a create with the same input with "${sameInput ?? "unknown"}" and one with other input with "${otherInput ?? "unknown"}"${error ? `, with ${refId(index, error)}` : ""}`,
    );
  }

  if (operation.readLag && operation.readLag.seconds > 0) {
    todos.push(
      `the read can show the old state for ${operation.readLag.seconds} seconds after the ${operation.name}`,
    );
  }

  for (const note of operation.notes) todos.push(note.behaviour);

  return {
    lifecycle: operation.name,
    name: `${VERBS[operation.name]}${blueprint.name}`,
    call: index.call(step.call),
    todos,
  };
}

/**
 * Drafts a resource from a blueprint: the resource module, the api module
 * with its calls, and the modules they import when the package lacks them.
 */
export function draft(blueprint: Blueprint, options: DraftOptions): Draft {
  const index = new FieldIndex(blueprint);
  const paths = draftPaths(blueprint);
  const dialect = dialectOf(blueprint);
  const name = resourceName(blueprint);
  const files = new Map<string, string>();

  if (options.existing(`${dialect.runtime}.ts`) === undefined) {
    throw new Error(
      `The package has no ${dialect.runtime}.ts, which the draft imports send and sendCreate from`,
    );
  }

  // An import of `src/api/<service>` resolves to the file before the folder,
  // so the file and the draft's folder would be two modules with one name.
  const serviceFile = `src/api/${serviceDir(blueprint)}.ts`;
  if (options.existing(serviceFile) !== undefined) {
    throw new Error(
      `The package has ${serviceFile}, and the draft writes its api modules into the folder src/api/${serviceDir(blueprint)}/. Move ${serviceFile} to src/api/${serviceDir(blueprint)}/index.ts first. Its imports then stay the same.`,
    );
  }

  // 1. A blueprint operation lists one or more calls, called steps, and a
  // step can have a condition (`when`). The draft makes one call for each
  // operation: the first step without a condition. It writes the other
  // steps, and the condition, as TODOs, for a person to add.
  const blueprintOperation = (lifecycle: Lifecycle) =>
    blueprint.operations.find(
      (operation): operation is BlueprintOperation & { name: Lifecycle } =>
        operation.name === lifecycle,
    );
  const mainStep = (lifecycle: "create" | "read" | "delete") => {
    const operation = blueprintOperation(lifecycle);
    if (!operation) {
      throw new Error(`The blueprint has no ${lifecycle} operation`);
    }
    const unconditional = operation.steps.findIndex((step) => !step.when);
    return draftOperation(
      blueprint,
      index,
      operation,
      unconditional === -1 ? 0 : unconditional,
    );
  };

  const create = mainStep("create");
  const read = mainStep("read");
  const remove = mainStep("delete");

  const sends = (call: Call, path: string) =>
    call.sends.some((entry) => isMapped(entry) && entry.field === path);

  const resourceTodos: string[] = [];
  const identity = callList(blueprint.identity.key);

  // A field is a param when the create call sends it. Step 3 uses the same
  // rule.
  const isParam = (path: string) =>
    identity.includes(path) ||
    (index.children("").includes(path) &&
      index.get(path).role !== "output" &&
      sends(create.call, path));

  // Every step of an update can have a condition, such as the log group's
  // AssociateKmsKey, which is made only when `kmsKeyId` is set or changed.
  // Then the draft makes the first step that changes a param and sends
  // nothing but the key and params, because the resource's update gets only
  // those to build the request from.
  let update: DraftOperation | undefined;
  const updateOperation = blueprintOperation("update");
  if (updateOperation) {
    let main = updateOperation.steps.findIndex((step) => !step.when);
    if (main === -1) {
      main = updateOperation.steps.findIndex((step) => {
        const fields = index
          .call(step.call)
          .sends.filter(isMapped)
          .map((entry) => entry.field);
        return (
          fields.every(isParam) &&
          fields.some((field) => !identity.includes(field))
        );
      });
    }

    if (main === -1) {
      resourceTodos.push(
        `write the update. The draft has none, since no step of the blueprint's update operation changes a param and sends only the key and params: ${updateOperation.steps.map((step) => step.call).join(", ")}`,
      );
    } else {
      update = draftOperation(blueprint, index, updateOperation, main);
    }
  }

  // 2. The fields of the blueprint's `identity.key` become the resource's
  // keys. When there is more than one, the last is the primary key and the
  // others are secondary keys.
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

  // 3. Every other top-level field becomes a param, which the user sets in
  // the config, or a computed value, which the read returns (`role:
  // "output"`). An input field that the create call doesn't send can't be
  // set at create, so it isn't a param. The draft writes a TODO that names
  // the calls that set it.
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

    if (!sends(create.call, path)) {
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

  // 4. Blueprint rules that the schema can't check, such as a value that the
  // provider refuses, become TODOs above the param.
  for (const param of params) {
    param.todos.push(...unchecked(index, param.path));
  }

  // 5. Find where the read call's response holds each param and computed
  // value, so that the read can return it. A response can hold an object's
  // fields as separate members, such as `status.ssl` and `status.ownership`
  // for `status`. A value that the response doesn't hold gets a TODO.
  const shape = readShape(dialect, read.call);
  const readMembers = new Map<string, string>();
  for (const param of params) {
    if (param.role) continue;
    if (param.field.sensitive) continue;
    const returned = shape.members.find((entry) => entry.field === param.path);
    const at = returned
      ? returned.path
      : objectReturned(index, shape, param.path);
    if (at) {
      readMembers.set(param.name, at);
    } else {
      param.todos.push(`${read.call.name} doesn't return it`);
    }
  }

  // 6. A blueprint's `related` lists the resources that this one refers to,
  // such as the bucket of a custom domain. When the package has a resource
  // for one, the draft adds it as a dependency, so that the user passes the
  // bucket instead of copying its keys. The dependency gives each key that
  // refers to it, and each key with the same name as one of its own keys.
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

  // The runtime knows some params, such as Cloudflare's account ID, so the
  // user doesn't set them.
  const runtimeGives = new Map(
    params
      .filter((param) => !given.has(param.name))
      .filter((param) => Object.hasOwn(dialect.runtimeParams, param.field.name))
      .map((param) => [param.name, dialect.runtimeParams[param.field.name]!]),
  );

  // 7. shared.ts holds what every call of the service uses, such as the R2
  // path prefix and the errors that any call can return. When the package
  // already has shared.ts, the draft leaves it alone and uses only what it
  // exports.
  const shared = sharedModule(index, dialect);
  const existingShared = options.existing(paths.shared);
  const sharedNames = new Set(
    existingShared === undefined
      ? shared.names
      : [...existingShared.matchAll(/export (?:const|function) (\w+)/g)].map(
          (match) => match[1]!,
        ),
  );

  if (existingShared === undefined && shared.names.length > 0) {
    files.set(paths.shared, shared.code);
  }

  // 8. Write the api module and the resource module.
  const ordered = [create, update, read, remove].filter(
    (operation): operation is DraftOperation => operation !== undefined,
  );

  files.set(
    paths.api,
    apiModule({
      blueprint,
      index,
      dialect,
      operations: ordered,
      read,
      shape,
      shared,
      sharedNames,
    }),
  );
  files.set(
    paths.resource,
    resourceModule({
      blueprint,
      index,
      dialect,
      name,
      params,
      paramOf,
      operations: { create, read, update, delete: remove },
      readMembers,
      shape,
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
        `${at}${index.blueprint.provider} refuses${refusal.when ? ` when ${describeCondition(refusal.when)}` : ""}${refusal.calls ? ` in ${refusal.calls.join(", ")}` : ""} with ${refId(index, refusal.error)}: ${refusal.input}`,
      );
    }

    for (const rule of field.uniqueBy ?? []) {
      out.push(
        `${at}${index.blueprint.provider} refuses two entries with the same ${rule.fields.join(" and ")}${rule.error ? `, with ${refId(index, rule.error)}` : ""}`,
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
          ? `${at}when the ${field.references.resource} doesn't exist, ${index.blueprint.provider} refuses the call${error ? ` with ${refId(index, error)}` : ""}`
          : `${at}when the ${field.references.resource} doesn't exist, ${index.blueprint.provider} accepts the call`,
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

type ReadShape = {
  /**
   * The list in the read's result that holds the resource as an entry, such
   * as `logGroups`, or `undefined` when the result is the resource.
   */
  list?: string;

  /** The members that the read returns, by their path in the resource. */
  members: { path: string; field: string }[];
};

// The shape of the read's result. When every member that the read returns
// is in the entries of one list, the resource is an entry of the list.
function readShape(dialect: Dialect, call: Call): ReadShape {
  const members = call.returns.filter(isMapped).map((entry) => ({
    path: dialect.responsePath(call, entry.path),
    field: entry.field,
  }));
  const lists = new Set(
    members.map((entry) => /^([^.[]+)\[\]\./.exec(entry.path)?.[1]),
  );
  const [list] = lists;
  if (members.length === 0 || lists.size !== 1 || list === undefined) {
    return { members };
  }

  return {
    list,
    members: members.map((entry) => ({
      path: entry.path.slice(`${list}[].`.length),
      field: entry.field,
    })),
  };
}

// The path of an object field that the read returns field by field, such as
// `status` for `status.ssl` and `status.ownership`.
function objectReturned(
  index: FieldIndex,
  shape: ReadShape,
  path: string,
): string | undefined {
  if (index.get(path).type !== "object") return undefined;
  let parent: string | undefined;
  for (const child of index.children(index.container(path))) {
    const entry = shape.members.find((entry) => entry.field === child);
    const name = index.get(child).name;
    if (!entry?.path.endsWith(`.${name}`)) return undefined;
    const prefix = entry.path.slice(0, -name.length - 1);
    if (parent !== undefined && parent !== prefix) return undefined;
    parent = prefix;
  }
  return parent;
}

type Shared = {
  code: string;
  names: string[];

  /** The errors of every call, by error id. */
  errors: Map<string, string>;
};

function matcherOf(
  dialect: Dialect,
  error: BlueprintError,
  errors: BlueprintError[],
) {
  return dialect.matcher(error, messageMatcher(error, errors));
}

// The parts that every call of the blueprint shares: the dialect's code and
// the errors that every call can return.
function sharedModule(index: FieldIndex, dialect: Dialect): Shared {
  const out: Shared = { code: "", names: [], errors: new Map() };
  const parts: string[] = [];

  for (const [name, code] of dialect.shared(index)) {
    parts.push(code);
    out.names.push(name);
  }

  const errors = index.blueprint.errors.filter((error) => !error.calls);
  for (const error of errors) {
    const name = `${lowerFirst(pascal(error.kind.replace(/ /g, "_")))}${error.code ?? `Status${error.status}`}`;
    parts.push(
      `export const ${name} = {\n  tag: ${JSON.stringify(errorId(error))},\n  matchers: ${JSON.stringify([matcherOf(dialect, error, index.blueprint.errors)])},\n} as const;`,
    );
    out.names.push(name);
    out.errors.set(errorId(error), name);
  }

  out.code = `${parts.join("\n\n")}\n`;
  return out;
}

type ApiInput = {
  blueprint: Blueprint;
  index: FieldIndex;
  dialect: Dialect;
  operations: DraftOperation[];
  read: DraftOperation;
  shape: ReadShape;
  shared: Shared;
  sharedNames: Set<string>;
};

// The api module: each operation's input type, the read's output type, and
// each operation's call and errors.
function apiModule(input: ApiInput): string {
  const { index, dialect, operations, read, shape } = input;
  const parts: string[] = [];
  const imports = new Set<string>();
  const runtimeImports = new Set<string>();

  for (const operation of operations) {
    const { call } = operation;
    const required = (path: string) => requiredBy(index.get(path), call.name);
    const members = new Map<string, string>();
    for (const entry of call.sends.filter(isMapped)) {
      if (members.has(entry.field)) continue;
      const field = index.get(entry.field);
      // A list can't hold an entry without a value.
      const inList = /\[\d+\]/.test(entry.path);
      const optional =
        entry.in === "path" || inList || required(entry.field) ? "" : "?";
      members.set(
        entry.field,
        `${jsDocOf(field, "  ")}  ${member(entry.field)}${optional}: ${requestType(index, entry.field, required)};`,
      );
    }
    parts.push(
      `export type ${operation.name}Input = {\n${[...members.values()].join("\n")}\n};`,
    );
  }

  // The members of the resource that the read returns. A member inside an
  // object is typed as a member of the object.
  const nullable = dialect.nulls ? " | null" : "";
  const resourceMembers = shape.members
    .filter((entry) => !entry.path.includes("["))
    .map(
      (entry) =>
        `  ${propertyKey(entry.path.split(".")[0]!)}?: ${topResponseType(index, dialect, shape, entry.path)}${nullable};`,
    )
    .filter((line, i, all) => all.indexOf(line) === i)
    .join("\n");

  if (shape.list) {
    parts.push(
      `/** An entry of the ${shape.list} list in the ${read.name} result. */\nexport type ${read.name}Entry = {\n${resourceMembers}\n};`,
      `/** The members of the ${read.name} result. */\nexport type ${read.name}Output = {\n  ${propertyKey(shape.list)}?: ${read.name}Entry[]${nullable};\n};`,
    );
  } else {
    parts.push(
      `/** The members of the ${read.name} result. */\nexport type ${read.name}Output = {\n${resourceMembers}\n};`,
    );
  }

  let usesShared = false;
  for (const operation of operations) {
    const code = operationCode(input, operation, imports, runtimeImports);
    if (code.includes("shared.")) usesShared = true;
    parts.push(code);
  }

  const lines = [
    ...imports,
    `import { ${[...runtimeImports, "type Operation"].join(", ")} } from "${dialect.runtime}";`,
    usesShared ? `import * as shared from "./shared";` : "",
  ].filter(Boolean);

  return `${[lines.join("\n"), ...parts].join("\n\n")}\n`;
}

// The type of the top-level member of the resource that holds the member at
// `path`, such as `status` for `status.ssl`.
function topResponseType(
  index: FieldIndex,
  dialect: Dialect,
  shape: ReadShape,
  path: string,
): string {
  const top = path.split(".")[0]!;
  const direct = shape.members.find((entry) => entry.path === top);
  if (direct) return responseType(index, direct.field, dialect.nulls);

  const nullable = dialect.nulls ? " | null" : "";
  const members = shape.members
    .filter((entry) => entry.path.startsWith(`${top}.`))
    .map((entry) => {
      const name = entry.path.slice(`${top}.`.length);
      return `${propertyKey(name)}?: ${responseType(index, entry.field, dialect.nulls)}${nullable};`;
    });
  return `{ ${members.join(" ")} }`;
}

// The action of an error, from its kind. A not-found error on a read or a
// delete means that the resource is gone, and every other error fails.
// Whether deploy takes over a resource that exists is a choice for each
// resource, so an already-exists error fails with a TODO.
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

  const exists = blueprint.operations.find((other) => other.name === "create")
    ?.whenExists?.error;
  if (
    operation.lifecycle === "create" &&
    (error.kind === "already exists" ||
      (exists && refId(index, exists) === errorId(error)))
  ) {
    return {
      code: `"fail"`,
      comment:
        'TODO: fail, or use "alreadyExists" so that deploy takes over the existing resource.',
    };
  }

  // The runtime throws a server error without its action, since the call may
  // have taken effect.
  if ((error.status ?? 0) >= 500 && error.callMayHaveApplied?.value !== false) {
    return { code: `"fail"` };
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
  input: ApiInput,
  operation: DraftOperation,
  imports: Set<string>,
  runtimeImports: Set<string>,
): string {
  const { blueprint, index, dialect, shared, sharedNames } = input;
  const { call } = operation;

  const callCode = dialect.call({
    blueprint,
    index,
    call,
    inputType: `${operation.name}Input`,
    sharedNames,
  });
  for (const line of callCode.imports) imports.add(line);
  for (const name of callCode.runtimeImports) runtimeImports.add(name);

  // The errors, each with the default action of its kind. The runtime takes
  // the first of two errors with the same matcher.
  const errors = index.errorsOf(call.name);
  const seen = new Map<string, string>();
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
    const matchers = JSON.stringify([matcherOf(dialect, error, errors)]);
    const comments = [
      comment,
      seen.has(matchers)
        ? `TODO: ${errorId(error)} has the same matcher as ${seen.get(matchers)}, so the runtime takes it for ${seen.get(matchers)}.`
        : undefined,
    ].filter(Boolean);
    if (!seen.has(matchers)) seen.set(matchers, errorId(error));
    const lines = comments.map((line) => `    // ${line}\n`).join("");

    const sharedName = !error.calls
      ? shared.errors.get(errorId(error))
      : undefined;
    if (sharedName && sharedNames.has(sharedName)) {
      return `${lines}    { ...shared.${sharedName}, action: ${action},${notApplied} },`;
    }
    return `${lines}    { tag: ${JSON.stringify(errorId(error))}, matchers: ${matchers}, action: ${action},${notApplied} },`;
  });

  const fields = [
    `  name: "${operation.name}",`,
    ...callCode.members,
    operation === input.read
      ? `  result: undefined as unknown as ${operation.name}Output,`
      : "",
    `  errors: [\n${entries.join("\n")}\n  ],`,
  ].filter(Boolean);

  return `/** ${call.name} */\nexport const ${lowerFirst(operation.name)} = {\n${fields.join("\n")}\n} as const satisfies Operation;`;
}

type ResourceInput = {
  blueprint: Blueprint;
  index: FieldIndex;
  dialect: Dialect;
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
  shape: ReadShape;
  dependencies: Dependency[];

  /** The params that the runtime gives, by the runtime's function. */
  runtimeGives: Map<string, string>;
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
  const { blueprint, index, dialect, name, params, operations, dependencies } =
    input;
  const local = lowerFirst(name);
  const itemsName = `${local}Items`;
  const { create, read, update } = operations;
  const remove = operations.delete;

  // 1. The schema: a validator for each param. An output field inside an
  // input object is left out, because the request would send it.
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

  // 2. The TS types of the params. An object's type is inferred from its
  // validator, so that the two can't disagree.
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

  // 3. The functions that build each call's input from the resource's key
  // and params. A call that sends a field that is neither fails the draft,
  // because the resource has no value to send.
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

  // 4. The function that turns the read's response into params. A provider
  // that returns `null` for a missing value needs the nulls removed, because
  // the params leave such a value out.
  const readEntries = params
    .filter((param) => input.readMembers.has(param.name))
    .map((param) => {
      const at = `output.${input.readMembers.get(param.name)!.replace(/\./g, "?.")}`;
      if (!dialect.nulls) return `  ${param.name}: ${at},`;
      return parseType(param.field.type).item === "object"
        ? `  ${param.name}: ${at} ? withoutNulls(${at}) : undefined,`
        : `  ${param.name}: ${at} ?? undefined,`;
    });

  if (keyEntries.length === 0) {
    read.todos.push(
      `${read.call.name} sends no field of the key, so the request doesn't name the resource`,
    );
  }
  // A key sent as a list entry, such as `logGroupIdentifiers[0]`, asks for
  // that resource only, so the first page holds it.
  const asksForKey = read.call.sends
    .filter(isMapped)
    .some(
      (entry) =>
        /\[\d+\]$/.test(entry.path) &&
        keys.some((param) => param.path === entry.field),
    );
  if (read.call.pages && !asksForKey) {
    read.todos.push(
      `${read.call.name} returns its result in pages, and the draft reads only the first page`,
    );
  }

  // A resource that is an entry of a list is found by the members of its key
  // that the entry has.
  const { shape } = input;
  let readCode: string;
  if (shape.list) {
    const conditions = keys
      .map((param) => {
        const returned = shape.members.find(
          (entry) => entry.field === param.path,
        );
        return returned && `entry.${returned.path} === key.${param.name}`;
      })
      .filter(Boolean);
    if (conditions.length === 0) {
      read.todos.push(
        `find the resource's entry, since the entries of ${shape.list} have no field of the key`,
      );
    }
    const lookup =
      conditions.length > 0
        ? `find((entry) => ${conditions.join(" && ")})`
        : "at(0)";
    readCode = `      const entry = output?.${shape.list}?.${lookup};\n      if (!entry) throw new ResourceNotFoundError("${name} was not found");\n      return { ...key, ...readParams(entry) };`;
  } else {
    readCode = `      if (!output) throw new ResourceNotFoundError("${name} was not found");\n      return { ...key, ...readParams(output) };`;
  }

  const usesWithoutNulls = readEntries.some((entry) =>
    entry.includes("withoutNulls("),
  );

  // 5. The resource's create, read, update and delete, and where the params
  // that the user doesn't set come from: dependencies and the runtime.
  const body = [
    `${todoLines(create.todos, "    ")}    create: async (params) => {\n      await sendCreate(${api(create)}, createRequest(params));\n    },`,
    `${todoLines(read.todos, "    ")}    read: async (key) => {\n      const output = await send(${api(read)}, ${sameKey ? "keyRequest" : "readRequest"}(key));\n${readCode}\n    },`,
    update
      ? `${todoLines(update.todos, "    ")}    update: async (key, _patch, params) => {\n      await send(${api(update)}, updateRequest(key, params));\n    },`
      : "",
    `${todoLines(remove.todos, "    ")}    delete: async (key) => {\n      await send(${api(remove)}, ${sameKey ? "keyRequest" : "deleteRequest"}(key));\n    },`,
  ];

  const runtimeEntries = [...input.runtimeGives].map(
    ([param, runtimeFunction]) => `${param}: ${runtimeFunction}()`,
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
    `  type: ${JSON.stringify(`${draftPaths(blueprint).packageName}/${serviceDir(blueprint)}/${name}`)},`,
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
    ...new Set(input.runtimeGives.values()),
    "send",
    "sendCreate",
    usesWithoutNulls ? "withoutNulls" : "",
  ].filter(Boolean);

  const imports = [
    `import * as v from "valibot";`,
    `import { resource, ResourceNotFoundError } from "@notation/resource";`,
    `import { ${runtime.join(", ")} } from "${dialect.runtime}";`,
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
    `const readParams = (output: api.${read.name}${shape.list ? "Entry" : "Output"}) => ({\n${readEntries.join("\n")}\n});`,
    `/**\n${summary}\n *\n * Follows the blueprint \`${blueprint.id}\` at version ${blueprint.version}.\n */\nexport const ${name} = ${local}\n  .defineSchema(${itemsName})\n  .defineOperations({\n${body.filter(Boolean).join("\n\n")}\n  })${chain};`,
    `export type ${name}Instance = InstanceType<typeof ${name}>;`,
  ].filter(Boolean);

  return `${code.join("\n\n")}\n`;
}
