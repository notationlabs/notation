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
import { kebab, lowerFirst, messageMatcher, pascal, wrap } from "./code.ts";
import type { PreparedEncoding } from "./encoding.ts";
import {
  arrowBody,
  importLines,
  importsOf,
  literal,
  member,
  paramsOf,
  sharedCalls,
  writeExpression,
  type Import,
} from "./expr.ts";
import { encodingOf } from "./encodings/index.ts";
import type { DialectFacts } from "./facts.ts";

export type DraftOptions = {
  /** The facts of the provider package, from its `src/api/dialect.ts`. */
  dialect: DialectFacts;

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

type DraftPaths = ReturnType<typeof draftPaths>;

/**
 * The paths of a blueprint's resource and api modules in its package. A
 * blueprint's id is `<package>/<service>/<name>`, such as
 * `cloudflare/r2/custom-domain`.
 */
export function draftPaths(blueprint: Blueprint) {
  const [packageName, service] = idParts(blueprint);
  return {
    packageName,
    service,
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

// The module that drafts import `send`, `sendCreate` and `Operation` from.
const RUNTIME = "src/api/operation";

/** The dialect facts, with a value for each optional fact that has a default. */
type Dialect = DialectFacts &
  Required<Pick<DialectFacts, "nulls" | "runtimeParams">>;

function withDefaults(facts: DialectFacts): Dialect {
  return {
    ...facts,
    nulls: facts.nulls ?? false,
    runtimeParams: facts.runtimeParams ?? {},
  };
}

function resourceName(blueprint: Blueprint): string {
  return `${blueprint.service.replace(/\W+/g, "")}${blueprint.name}`;
}

// `name` becomes `BucketName`, so that it reads well in another resource's
// config.
function paramName(blueprint: Blueprint, fieldName: string): string {
  if (fieldName === "name" || fieldName === "id") {
    return `${blueprint.name}${pascal(fieldName)}`;
  }
  return pascal(fieldName);
}

type Lifecycle = "create" | "read" | "update" | "delete";

type BlueprintOperation = Blueprint["operations"][number] & {
  name: Lifecycle;
};

/** What every part of the draft reads, worked out once. */
type Context = {
  blueprint: Blueprint;
  index: FieldIndex;
  dialect: Dialect;
  prepared: PreparedEncoding;
  paths: DraftPaths;

  /**
   * What the package's shared.ts exports, or `undefined` when the package has
   * no shared.ts, so the draft writes it.
   */
  existingShared: Set<string> | undefined;

  /** The resource's class name, such as `R2CustomDomain`. */
  name: string;

  /** The fields of the identity key, in order. */
  identity: string[];
  operations: Map<Lifecycle, BlueprintOperation>;
};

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

/** Something the draft decided, and the TODOs that go with it. */
type WithTodos<T> = { value: T; todos: string[] };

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
  const context = draftContext(blueprint, options);
  const { index, dialect, paths } = context;

  const create = draftRequiredOperation(context, "create");
  const read = draftRequiredOperation(context, "read");
  const remove = draftRequiredOperation(context, "delete");
  const createSends = new Set(sentFields(create.call));
  const update = draftUpdate(context, configurableFields(context, createSends));

  const fieldParams = configAndComputedParams(
    context,
    create,
    createSends,
    update.value,
  );
  const allParams = [...keyParams(context), ...fieldParams.value];
  const shape = readShape(dialect, read.call);
  const readValues = findReadValues(index, shape, allParams);
  const params = allParams.map((param) => ({
    ...param,
    todos: [
      ...param.todos,
      ...uncheckedRules(index, param.path),
      ...(readValues.missing.has(param.name)
        ? [`${read.call.name} doesn't return it`]
        : []),
    ],
  }));

  const dependencies = dependenciesOf(context, options, params);
  const resourceTodos = [
    ...update.todos,
    ...blueprint.identity.notes.map((note) => note.behaviour),
    ...fieldParams.todos,
    ...dependencies.todos,
  ];

  const shared = sharedModule(context);
  const files = new Map<string, string>();
  if (context.existingShared === undefined && shared.names.length > 0) {
    files.set(paths.shared, shared.code);
  }

  const operations = { create, read, update: update.value, delete: remove };
  files.set(paths.api, apiModule(context, operations, shape, shared));
  files.set(
    paths.resource,
    resourceModule(context, {
      params,
      operations,
      readValues: readValues.at,
      shape,
      dependencies: dependencies.value,
      runtimeGives: runtimeParamsOf(dialect, params, dependencies.value),
      resourceTodos,
    }),
  );

  return { packageName: paths.packageName, files };
}

// The encoding is prepared before anything else, so that a blueprint that it
// can't draft fails with the encoding's reason.
function draftContext(blueprint: Blueprint, options: DraftOptions): Context {
  const paths = draftPaths(blueprint);
  const dialect = withDefaults(options.dialect);
  if (blueprint.calls.length === 0) {
    throw new Error(`The blueprint ${blueprint.id} has no calls`);
  }

  const index = new FieldIndex(blueprint);
  const prepared = encodingOf(dialect)({
    blueprint,
    fieldType: (path) => requestType(index, path, () => true),
    requiredBy: (path, call) => requiredBy(index.get(path), call),
  });
  checkPackage(paths, options);

  return {
    blueprint,
    index,
    dialect,
    prepared,
    paths,
    existingShared: sharedExports(options.existing(paths.shared)),
    name: resourceName(blueprint),
    identity: callList(blueprint.identity.key),
    operations: new Map(
      blueprint.operations.map((operation) => [
        operation.name as Lifecycle,
        operation as BlueprintOperation,
      ]),
    ),
  };
}

function sharedExports(code: string | undefined): Set<string> | undefined {
  if (code === undefined) return undefined;
  return new Set(
    [...code.matchAll(/export (?:const|function) (\w+)/g)].map(
      (match) => match[1]!,
    ),
  );
}

function checkPackage(paths: DraftPaths, options: DraftOptions) {
  if (options.existing(`${RUNTIME}.ts`) === undefined) {
    throw new Error(
      `The package has no ${RUNTIME}.ts, which the draft imports send and sendCreate from`,
    );
  }

  // An import of `src/api/<service>` resolves to the file before the folder,
  // so the file and the draft's folder would be two modules with one name.
  const serviceFile = `src/api/${paths.service}.ts`;
  if (options.existing(serviceFile) !== undefined) {
    throw new Error(
      `The package has ${serviceFile}, and the draft writes its api modules into the folder src/api/${paths.service}/. Move ${serviceFile} to src/api/${paths.service}/index.ts first. Its imports then stay the same.`,
    );
  }
}

function draftOperation(
  context: Context,
  operation: BlueprintOperation,
  main: number,
): DraftOperation {
  const { blueprint, index } = context;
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

function stepToMake(operation: BlueprintOperation): number {
  const unconditional = operation.steps.findIndex((step) => !step.when);
  return unconditional === -1 ? 0 : unconditional;
}

function draftRequiredOperation(
  context: Context,
  lifecycle: "create" | "read" | "delete",
): DraftOperation {
  const operation = context.operations.get(lifecycle);
  if (!operation) {
    throw new Error(`The blueprint has no ${lifecycle} operation`);
  }
  return draftOperation(context, operation, stepToMake(operation));
}

function sentFields(call: Call): string[] {
  return call.sends.filter(isMapped).map((entry) => entry.field);
}

function configurableFields(
  context: Context,
  createSends: Set<string>,
): Set<string> {
  const { index, identity } = context;
  return new Set([
    ...identity,
    ...index
      .children("")
      .filter(
        (path) => index.get(path).role !== "output" && createSends.has(path),
      ),
  ]);
}

function updateStepToMake(
  context: Context,
  operation: BlueprintOperation,
  configurable: Set<string>,
): number | undefined {
  const unconditional = operation.steps.findIndex((step) => !step.when);
  if (unconditional !== -1) return unconditional;

  const buildable = operation.steps.findIndex((step) => {
    const fields = sentFields(context.index.call(step.call));
    return (
      fields.every((field) => configurable.has(field)) &&
      fields.some((field) => !context.identity.includes(field))
    );
  });
  return buildable === -1 ? undefined : buildable;
}

function draftUpdate(
  context: Context,
  configurable: Set<string>,
): WithTodos<DraftOperation | undefined> {
  const operation = context.operations.get("update");
  if (!operation) return { value: undefined, todos: [] };

  const step = updateStepToMake(context, operation, configurable);
  if (step === undefined) {
    return {
      value: undefined,
      todos: [
        `write the update. The draft has none, since no step of the blueprint's update operation changes a param and sends only the key and params: ${operation.steps.map((step) => step.call).join(", ")}`,
      ],
    };
  }
  return { value: draftOperation(context, operation, step), todos: [] };
}

function keyParams(context: Context): Param[] {
  const { blueprint, index, identity } = context;
  return identity.map((path, i) => ({
    name: paramName(blueprint, index.get(path).name),
    path,
    field: index.get(path),
    propertyType: "param",
    role: i === identity.length - 1 ? "primaryKey" : "secondaryKey",
    required: true,
    immutable: true,
    todos: [],
  }));
}

function configAndComputedParams(
  context: Context,
  create: DraftOperation,
  createSends: Set<string>,
  update: DraftOperation | undefined,
): WithTodos<Param[]> {
  const { blueprint, index, identity } = context;
  const params: Param[] = [];
  const todos: string[] = [];

  for (const path of index.children("")) {
    if (identity.includes(path)) continue;
    const field = index.get(path);

    if (field.role === "output") {
      params.push({
        name: paramName(blueprint, field.name),
        path,
        field,
        propertyType: "computed",
        required: false,
        immutable: true,
        todos: [],
      });
    } else if (createSends.has(path)) {
      params.push(configParam(context, path, create, update));
    } else {
      const calls = [
        ...callList(field.createCall),
        ...callList(field.changeCall),
      ];
      todos.push(
        `${path} is not a param, since ${create.call.name} doesn't send it${calls.length > 0 ? `. It is set by ${calls.join(", ")}` : ""}`,
      );
    }
  }

  return { value: params, todos };
}

// A param is required when either call refuses a request without it, and
// mutable only when the drafted update changes it.
function configParam(
  context: Context,
  path: string,
  create: DraftOperation,
  update: DraftOperation | undefined,
): Param {
  const field = context.index.get(path);
  const todos: string[] = [];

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

  return {
    name: paramName(context.blueprint, field.name),
    path,
    field,
    propertyType: "param",
    required,
    immutable,
    todos,
  };
}

// Keys come from the key, not from the read, and a read doesn't return a
// sensitive value.
function findReadValues(
  index: FieldIndex,
  shape: ReadShape,
  params: Param[],
): { at: Map<string, string>; missing: Set<string> } {
  const at = new Map<string, string>();
  const missing = new Set<string>();
  for (const param of params) {
    if (param.role || param.field.sensitive) continue;
    const returned = shape.members.find((entry) => entry.field === param.path);
    const path = returned
      ? returned.path
      : objectReturned(index, shape, param.path);
    if (path) at.set(param.name, path);
    else missing.add(param.name);
  }
  return { at, missing };
}

// A dependency on a related resource gives the keys that refer to it, so the
// user doesn't copy them.
function dependenciesOf(
  context: Context,
  options: DraftOptions,
  params: Param[],
): WithTodos<Dependency[]> {
  const dependencies: Dependency[] = [];
  const todos: string[] = [];
  for (const related of context.blueprint.related) {
    const other = options.related.get(related.id);
    const module = other && draftPaths(other).resource;
    if (!other || !module || options.existing(module) === undefined) {
      todos.push(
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
  return { value: dependencies, todos };
}

function runtimeParamsOf(
  dialect: Dialect,
  params: Param[],
  dependencies: Dependency[],
): Map<string, string> {
  const given = new Set(
    dependencies.flatMap((dependency) => [...dependency.gives.keys()]),
  );
  return new Map(
    params
      .filter((param) => !given.has(param.name))
      .filter((param) => Object.hasOwn(dialect.runtimeParams, param.field.name))
      .map((param) => [param.name, dialect.runtimeParams[param.field.name]!]),
  );
}

function uncheckedRules(index: FieldIndex, path: string): string[] {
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

// A reference without a code is found by its kind and message.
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

// Maps a blueprint response path to its path in what `send` returns, such as
// `result.id` to `id`.
function responsePath(dialect: Dialect, call: Call, path: string): string {
  const { result } = dialect;
  if (result === undefined) return path;
  if (!path.startsWith(`${result}.`)) {
    throw new Error(
      `${call.name} returns ${path}, which is outside ${result}, the member of the response that send returns`,
    );
  }
  return path.slice(result.length + 1);
}

// When every member that the read returns is in the entries of one list, the
// resource is an entry of the list.
function readShape(dialect: Dialect, call: Call): ReadShape {
  const members = call.returns.filter(isMapped).map((entry) => ({
    path: responsePath(dialect, call, entry.path),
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

// A read can return an object's fields one by one: `status.ssl` and
// `status.ownership` give `status`.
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

  /** What the package's shared.ts exports, or what the draft writes in it. */
  exported: Set<string>;
};

// The runtime's `ErrorMatcher` for the error, such as `{ code: 10052 }`.
function matcherOf(
  dialect: Dialect,
  error: BlueprintError,
  errors: BlueprintError[],
): Record<string, unknown> {
  const message = messageMatcher(error, errors);
  return {
    ...(error.code !== undefined && { code: errorCode(dialect, error.code) }),
    ...(error.status !== undefined && { status: error.status }),
    ...(message !== undefined && { message }),
  };
}

function errorCode(dialect: Dialect, code: string): string | number {
  if (dialect.errorCode === "string") return code;
  if (!/^\d+$/.test(code)) {
    throw new Error(
      `The error code ${code} is not a number, and the package's ErrorMatcher takes a number as its code`,
    );
  }
  return Number(code);
}

// shared.ts holds the encoding's shared functions and the errors that any call
// can return, so that each call doesn't repeat them.
function sharedModule(context: Context): Shared {
  const { index, dialect, prepared } = context;
  const parts: string[] = [];
  const names: string[] = [];
  const errors = new Map<string, string>();

  for (const fn of prepared.shared) {
    const declared = new Set(fn.params.map((param) => param.name));
    for (const param of paramsOf(fn.returns)) {
      if (!declared.has(param)) {
        throw new Error(
          `The shared function ${fn.name} uses ${param}, which is not one of its parameters`,
        );
      }
    }
    const params = fn.params.map((param) => `${param.name}: ${param.type}`);
    const body = arrowBody(writeExpression(fn.returns, fn.name));
    parts.push(
      `/** ${fn.doc} */\nexport const ${fn.name} = (${params.join(", ")}) =>\n  ${body};`,
    );
    names.push(fn.name);
  }

  for (const error of index.blueprint.errors.filter((error) => !error.calls)) {
    const name = `${lowerFirst(pascal(error.kind.replace(/ /g, "_")))}${error.code ?? `Status${error.status}`}`;
    parts.push(
      `export const ${name} = {\n  tag: ${JSON.stringify(errorId(error))},\n  matchers: ${JSON.stringify([matcherOf(dialect, error, index.blueprint.errors)])},\n} as const;`,
    );
    names.push(name);
    errors.set(errorId(error), name);
  }

  return {
    code: `${parts.join("\n\n")}\n`,
    names,
    errors,
    exported: context.existingShared ?? new Set(names),
  };
}

type Operations = {
  create: DraftOperation;
  read: DraftOperation;
  update: DraftOperation | undefined;
  delete: DraftOperation;
};

function inOrder(operations: Operations): DraftOperation[] {
  return [
    operations.create,
    operations.update,
    operations.read,
    operations.delete,
  ].filter((operation): operation is DraftOperation => operation !== undefined);
}

function apiModule(
  context: Context,
  operations: Operations,
  shape: ReadShape,
  shared: Shared,
): string {
  const drafted = inOrder(operations).map((operation) =>
    operationCode(context, operation, operations.read, shared),
  );
  const imports: Import[] = [
    ...drafted.flatMap((code) => code.imports),
    { from: RUNTIME, types: ["Operation"] },
  ];
  if (drafted.some((code) => code.usesShared)) {
    imports.push({ from: "./shared", namespace: "shared" });
  }

  return `${[
    importLines(imports).join("\n"),
    ...inOrder(operations).map((operation) => inputType(context, operation)),
    ...outputTypes(context, operations.read, shape),
    ...drafted.map((code) => code.code),
  ].join("\n\n")}\n`;
}

function inputType(context: Context, operation: DraftOperation): string {
  const { index } = context;
  const { call } = operation;
  const required = (path: string) => requiredBy(index.get(path), call.name);
  const members = new Map<string, string>();
  for (const entry of call.sends.filter(isMapped)) {
    if (members.has(entry.field)) continue;
    // A list can't hold an entry without a value.
    const inList = /\[\d+\]/.test(entry.path);
    const optional =
      entry.in === "path" || inList || required(entry.field) ? "" : "?";
    members.set(
      entry.field,
      `${jsDocOf(index.get(entry.field), "  ")}  ${member(entry.field)}${optional}: ${requestType(index, entry.field, required)};`,
    );
  }
  return `export type ${operation.name}Input = {\n${[...members.values()].join("\n")}\n};`;
}

function outputTypes(
  context: Context,
  read: DraftOperation,
  shape: ReadShape,
): string[] {
  const nullable = context.dialect.nulls ? " | null" : "";
  // `status.ssl` and `status.ownership` give one member, `status`.
  const members = shape.members
    .filter((entry) => !entry.path.includes("["))
    .map(
      (entry) =>
        `  ${propertyKey(entry.path.split(".")[0]!)}?: ${topLevelType(context, shape, entry.path)}${nullable};`,
    )
    .filter((line, i, all) => all.indexOf(line) === i)
    .join("\n");

  if (!shape.list) {
    return [
      `/** The members of the ${read.name} result. */\nexport type ${read.name}Output = {\n${members}\n};`,
    ];
  }
  return [
    `/** An entry of the ${shape.list} list in the ${read.name} result. */\nexport type ${read.name}Entry = {\n${members}\n};`,
    `/** The members of the ${read.name} result. */\nexport type ${read.name}Output = {\n  ${propertyKey(shape.list)}?: ${read.name}Entry[]${nullable};\n};`,
  ];
}

/**
 * Returns the type of the top-level response member that holds `path`, such
 * as the type of `status` for `status.ssl`.
 */
function topLevelType(context: Context, shape: ReadShape, path: string) {
  const { index, dialect } = context;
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

// Taking over a resource that already exists is a choice for each resource,
// so an already-exists error fails with a TODO.
function defaultAction(
  context: Context,
  operation: DraftOperation,
  error: BlueprintError,
): { code: string; comment?: string } {
  const { blueprint, index } = context;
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

  const exists = context.operations.get("create")?.whenExists?.error;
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

// The runtime takes the first of two errors with the same matcher.
function errorEntries(
  context: Context,
  operation: DraftOperation,
  shared: Shared,
): { lines: string[]; usesShared: boolean } {
  const { dialect, index } = context;
  const errors = index.errorsOf(operation.call.name);
  const seen = new Map<string, string>();
  let usesShared = false;

  const lines = errors.map((error) => {
    const { code: action, comment } = defaultAction(context, operation, error);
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
    const commentLines = comments.map((line) => `    // ${line}\n`).join("");

    const sharedName = !error.calls
      ? shared.errors.get(errorId(error))
      : undefined;
    if (sharedName && shared.exported.has(sharedName)) {
      usesShared = true;
      return `${commentLines}    { ...shared.${sharedName}, action: ${action},${notApplied} },`;
    }
    return `${commentLines}    { tag: ${JSON.stringify(errorId(error))}, matchers: ${matchers}, action: ${action},${notApplied} },`;
  });

  return { lines, usesShared };
}

function operationCode(
  context: Context,
  operation: DraftOperation,
  read: DraftOperation,
  shared: Shared,
): { code: string; imports: Import[]; usesShared: boolean } {
  const { call } = operation;
  const callMembers = context.prepared.call(call, shared.exported);

  const members = callMembers.map(({ name, value, ofInput }) => {
    const code = writeExpression(value, call.name);
    return ofInput
      ? `  ${name}: (input: ${operation.name}Input) => ${arrowBody(code)},`
      : `  ${name}: ${code},`;
  });
  for (const { name, value } of callMembers) {
    const [param] = paramsOf(value);
    if (param !== undefined) {
      throw new Error(
        `The ${name} of ${call.name} uses the parameter ${param}, which only a shared function has`,
      );
    }
  }

  const usedShared = callMembers.flatMap(({ value }) => sharedCalls(value));
  for (const name of usedShared) {
    if (!shared.exported.has(name)) {
      throw new Error(
        `${call.name} uses shared.${name}, which shared.ts doesn't export`,
      );
    }
  }

  const errors = errorEntries(context, operation, shared);
  const fields = [
    `  name: "${operation.name}",`,
    ...members,
    operation === read
      ? `  result: undefined as unknown as ${operation.name}Output,`
      : "",
    `  errors: [\n${errors.lines.join("\n")}\n  ],`,
  ].filter(Boolean);

  return {
    code: `/** ${call.name} */\nexport const ${lowerFirst(operation.name)} = {\n${fields.join("\n")}\n} as const satisfies Operation;`,
    imports: callMembers.flatMap(({ value }) => importsOf(value)),
    usesShared: errors.usesShared || usedShared.length > 0,
  };
}

type ResourceInput = {
  params: Param[];
  operations: Operations;

  /** Where the read's response holds each param's value, by param name. */
  readValues: Map<string, string>;
  shape: ReadShape;
  dependencies: Dependency[];

  /** The params that the runtime gives, by the runtime's function. */
  runtimeGives: Map<string, string>;
  resourceTodos: string[];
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

function resourceModule(context: Context, input: ResourceInput): string {
  const { blueprint, name } = context;
  const { params, operations, shape, dependencies } = input;
  const keys = params.filter((param) => param.role);
  const itemsName = `${lowerFirst(name)}Items`;

  const schema = schemaItems(context, params, operations.create);
  const requests = requestBuilders(context, params, operations);
  const read = readParams(
    context,
    operations.read,
    params,
    input.readValues,
    shape,
  );
  const lookup = readLookup(name, operations.read, keys, shape);
  const derived = derivedParams(name, dependencies, input.runtimeGives);
  const readTodos = [
    ...operations.read.todos,
    ...pagingTodos(operations.read, keys, requests.keySent),
    ...lookup.todos,
  ];

  const summary = wrap(blueprint.summary, 77)
    .map((line) => ` * ${line}`)
    .join("\n");
  const body = [
    ...operationBodies(operations, requests.sameKey, readTodos, lookup.code),
    ...(derived.option ? [derived.option] : []),
  ];

  const code = [
    resourceImports(context, input, read.usesWithoutNulls).join("\n"),
    ...paramTypes(context, itemsName, params),
    dependencies.length > 0
      ? `// TODO: delete the dependencies that the resource doesn't need.\nexport type ${name}Dependencies = {\n${dependencies.map((dependency) => `  ${dependency.key}: ${dependency.className}Instance;`).join("\n")}\n};`
      : "",
    `${todoLines([...input.resourceTodos, ...schema.todos], "")}const ${lowerFirst(name)} = resource<${name}Schema>({\n${resourceMeta(context, dependencies).join("\n")}\n});`,
    `const ${itemsName} = {\n${schema.items.join("\n")}\n} as const;`,
    ...requests.code,
    read.code,
    `/**\n${summary}\n *\n * Follows the blueprint \`${blueprint.id}\` at version ${blueprint.version}.\n */\nexport const ${name} = ${lowerFirst(name)}\n  .defineSchema(${itemsName})\n  .defineOperations({\n${body.join("\n\n")}\n  })${derived.chain};`,
    `export type ${name}Instance = InstanceType<typeof ${name}>;`,
  ].filter(Boolean);

  return `${code.join("\n\n")}\n`;
}

function resourceImports(
  context: Context,
  input: ResourceInput,
  usesWithoutNulls: boolean,
): string[] {
  const blocks = input.dependencies.filter(
    (dependency) => dependency.blocksDelete,
  );
  return importLines([
    { from: "valibot", namespace: "v" },
    {
      from: "@notation/resource",
      names: [
        "resource",
        "ResourceNotFoundError",
        ...(usesWithoutNulls ? ["withoutNulls"] : []),
      ],
    },
    {
      from: RUNTIME,
      names: [...new Set(input.runtimeGives.values()), "send", "sendCreate"],
    },
    { from: context.paths.api.replace(/\.ts$/, ""), namespace: "api" },
    ...input.dependencies.map((dependency) => ({
      from: dependency.module,
      names: blocks.includes(dependency) ? [dependency.className] : [],
      types: [`${dependency.className}Instance`],
    })),
  ]);
}

// An output inside an input object is left out, since the request would send
// it.
function schemaItems(
  context: Context,
  params: Param[],
  create: DraftOperation,
): { items: string[]; todos: string[] } {
  const { index } = context;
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

  return { items, todos: emitter.report };
}

// An object's type comes from its validator, so the two can't disagree.
function paramTypes(context: Context, itemsName: string, params: Param[]) {
  const { index, name } = context;
  const typeOf = (param: Param) =>
    parseType(param.field.type).item === "object"
      ? `v.InferOutput<(typeof ${itemsName})["${param.name}"]["value"]>`
      : requestType(index, param.path, () => true);
  const members = (list: Param[], allRequired = false) =>
    list
      .map(
        (param) =>
          `  ${param.name}${param.required || allRequired ? "" : "?"}: ${typeOf(param)};`,
      )
      .join("\n");

  const keys = params.filter((param) => param.role);
  const config = params.filter((param) => param.propertyType === "param");
  const mutable = config.filter((param) => !param.immutable);
  const computed = params.filter((param) => param.propertyType === "computed");

  return [
    `export type ${name}Key = {\n${members(keys, true)}\n};`,
    `export type ${name}CreateParams = {\n${members(config)}\n};`,
    `export type ${name}UpdateParams = {\n${members(mutable)}\n};`,
    `export type ${name}ReadResult = {\n${members(computed)}\n};`,
    `export type ${name}Schema = {\n  Key: ${name}Key;\n  CreateParams: ${name}CreateParams;\n  UpdateParams: ${name}UpdateParams;\n  ReadResult: ${name}ReadResult;\n};`,
  ];
}

function requestEntries(
  operation: DraftOperation,
  params: Param[],
  source: (param: Param) => string | undefined,
): [string, string][] {
  const entries: [string, string][] = [];
  const seen = new Set<string>();
  for (const entry of operation.call.sends.filter(isMapped)) {
    if (seen.has(entry.field)) continue;
    seen.add(entry.field);
    const param = params.find((param) => param.path === entry.field);
    const expression = param && source(param);
    if (!expression) {
      throw new Error(
        `${operation.call.name} sends ${entry.field}, which the request can't set`,
      );
    }
    entries.push([expression, member(entry.field)]);
  }
  return entries;
}

// A param left out of the config is unset with the value that the blueprint
// gives for the update call.
function updateSource(update: DraftOperation) {
  return (param: Param) => {
    if (param.role) return `key.${param.name}`;
    if (param.immutable) return undefined;
    const unset = param.field.unsetRequest?.value;
    if (
      unset !== undefined &&
      callList(param.field.unsetCall).includes(update.call.name)
    ) {
      return `params.${param.name} ?? ${unset}`;
    }
    return `params.${param.name}`;
  };
}

// The read and the delete share one builder when they send the same key.
function requestBuilders(
  context: Context,
  params: Param[],
  operations: Operations,
): { code: string[]; sameKey: boolean; keySent: boolean } {
  const { name } = context;
  const { create, read, update } = operations;
  const fromKey = (param: Param) =>
    param.role ? `key.${param.name}` : undefined;

  const createEntries = requestEntries(
    create,
    params,
    (param) => `params.${param.name}`,
  );
  const readEntries = requestEntries(read, params, fromKey);
  const deleteEntries = requestEntries(operations.delete, params, fromKey);
  const sameKey = JSON.stringify(readEntries) === JSON.stringify(deleteEntries);

  const code = [
    `const createRequest = (\n  params: ${name}CreateParams,\n): api.${create.name}Input => (${literal(createEntries)});`,
  ];
  if (update) {
    const updateEntries = requestEntries(update, params, updateSource(update));
    code.push(
      `const updateRequest = (\n  key: ${name}Key,\n  params: ${name}UpdateParams,\n): api.${update.name}Input => (${literal(updateEntries)});`,
    );
  }
  code.push(
    sameKey
      ? `const keyRequest = (key: ${name}Key) => (${literal(readEntries)});`
      : `const readRequest = (key: ${name}Key) => (${literal(readEntries)});\n\nconst deleteRequest = (key: ${name}Key) => (${literal(deleteEntries)});`,
  );

  return { code, sameKey, keySent: readEntries.length > 0 };
}

// A provider that returns `null` for a missing value needs the nulls removed,
// since the params leave such a value out.
function readParams(
  context: Context,
  read: DraftOperation,
  params: Param[],
  readValues: Map<string, string>,
  shape: ReadShape,
): { code: string; usesWithoutNulls: boolean } {
  const { dialect } = context;
  const values = params
    .filter((param) => readValues.has(param.name))
    .map((param) => ({
      param,
      at: `output.${readValues.get(param.name)!.replace(/\./g, "?.")}`,
      object: parseType(param.field.type).item === "object",
    }));

  const entries = values.map(({ param, at, object }) => {
    if (!dialect.nulls) return `  ${param.name}: ${at},`;
    return object
      ? `  ${param.name}: ${at} ? withoutNulls(${at}) : undefined,`
      : `  ${param.name}: ${at} ?? undefined,`;
  });

  return {
    code: `const readParams = (output: api.${read.name}${shape.list ? "Entry" : "Output"}) => ({\n${entries.join("\n")}\n});`,
    usesWithoutNulls: dialect.nulls && values.some(({ object }) => object),
  };
}

// A key sent as a list entry, such as `logGroupIdentifiers[0]`, asks for that
// resource only, so the first page holds it.
function pagingTodos(
  read: DraftOperation,
  keys: Param[],
  keySent: boolean,
): string[] {
  const todos: string[] = [];
  if (!keySent) {
    todos.push(
      `${read.call.name} sends no field of the key, so the request doesn't name the resource`,
    );
  }

  const asksForKey = read.call.sends
    .filter(isMapped)
    .some(
      (entry) =>
        /\[\d+\]$/.test(entry.path) &&
        keys.some((param) => param.path === entry.field),
    );
  if (read.call.pages && !asksForKey) {
    todos.push(
      `${read.call.name} returns its result in pages, and the draft reads only the first page`,
    );
  }
  return todos;
}

function readLookup(
  name: string,
  read: DraftOperation,
  keys: Param[],
  shape: ReadShape,
): { code: string; todos: string[] } {
  if (!shape.list) {
    return {
      code: `      if (!output) throw new ResourceNotFoundError("${name} was not found");\n      return { ...key, ...readParams(output) };`,
      todos: [],
    };
  }

  const conditions = keys
    .map((param) => {
      const returned = shape.members.find(
        (entry) => entry.field === param.path,
      );
      return returned && `entry.${returned.path} === key.${param.name}`;
    })
    .filter(Boolean);
  const lookup =
    conditions.length > 0
      ? `find((entry) => ${conditions.join(" && ")})`
      : "at(0)";
  return {
    code: `      const entry = output?.${shape.list}?.${lookup};\n      if (!entry) throw new ResourceNotFoundError("${name} was not found");\n      return { ...key, ...readParams(entry) };`,
    todos:
      conditions.length > 0
        ? []
        : [
            `find the resource's entry, since the entries of ${shape.list} have no field of the key`,
          ],
  };
}

function operationBodies(
  operations: Operations,
  sameKey: boolean,
  readTodos: string[],
  lookup: string,
): string[] {
  const { create, read, update } = operations;
  const remove = operations.delete;
  const api = (operation: DraftOperation) =>
    `api.${lowerFirst(operation.name)}`;

  return [
    `${todoLines(create.todos, "    ")}    create: async (params) => {\n      await sendCreate(${api(create)}, createRequest(params));\n    },`,
    `${todoLines(readTodos, "    ")}    read: async (key) => {\n      const output = await send(${api(read)}, ${sameKey ? "keyRequest" : "readRequest"}(key));\n${lookup}\n    },`,
    ...(update
      ? [
          `${todoLines(update.todos, "    ")}    update: async (key, _patch, params) => {\n      await send(${api(update)}, updateRequest(key, params));\n    },`,
        ]
      : []),
    `${todoLines(remove.todos, "    ")}    delete: async (key) => {\n      await send(${api(remove)}, ${sameKey ? "keyRequest" : "deleteRequest"}(key));\n    },`,
  ];
}

// A resource with dependencies derives its params in the chain, and one
// without them in its operations.
function derivedParams(
  name: string,
  dependencies: Dependency[],
  runtimeGives: Map<string, string>,
): { chain: string; option?: string } {
  const runtimeEntries = [...runtimeGives].map(
    ([param, runtimeFunction]) => `${param}: ${runtimeFunction}()`,
  );
  if (dependencies.length === 0) {
    return {
      chain: "",
      option:
        runtimeEntries.length > 0
          ? `    deriveParams: () => ({ ${runtimeEntries.join(", ")} }),`
          : undefined,
    };
  }

  const derived = [
    ...dependencies.flatMap((dependency) =>
      [...dependency.gives].map(
        ([own, theirs]) =>
          `    ${own}: deps.${dependency.key}.output.${theirs},`,
      ),
    ),
    ...runtimeEntries.map((entry) => `    ${entry},`),
  ];
  const usesDeps = derived.some((line) => line.includes("deps."));
  return {
    chain: `\n  .requireDependencies<${name}Dependencies>()\n  .deriveParams(async (${usesDeps ? "{ deps }" : ""}) => ({\n${derived.join("\n")}\n  }))`,
  };
}

function resourceMeta(context: Context, dependencies: Dependency[]): string[] {
  const { paths, name } = context;
  const blocks = dependencies.filter((dependency) => dependency.blocksDelete);
  const meta = [
    `  type: ${JSON.stringify(`${paths.packageName}/${paths.service}/${name}`)},`,
    `  provider: ${JSON.stringify(`@notation/${paths.packageName}/resources`)},`,
  ];
  if (blocks.length > 0) {
    const reasons = blocks
      .map((dependency) =>
        wrap(dependency.blocksDelete!, 75)
          .map((line) => `  // ${line}\n`)
          .join(""),
      )
      .join("");
    meta.push(
      `${reasons}  blocksDeleteOf: [${blocks.map((dependency) => `${dependency.className}.type`).join(", ")}],`,
    );
  }
  return meta;
}
