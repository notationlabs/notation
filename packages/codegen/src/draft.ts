import {
  BlueprintEmitter,
  FieldIndex,
  callList,
  describeCondition,
  errorId,
  isMapped,
  jsDocOf,
  parseType,
  requestType,
  requiredBy,
  type Blueprint,
  type Call,
  type ErrorRef,
  type Field,
} from "./blueprint.ts";
import {
  importLines,
  kebab,
  literal,
  lowerFirst,
  pascal,
  wrap,
  type Import,
} from "./code.ts";

/**
 * The AWS SDK package of a blueprint's service, and the provider package's
 * function that returns the service's client.
 */
export type AwsSdk = {
  /** Such as `@aws-sdk/client-cloudwatch-logs`. */
  sdkPackage: string;

  /** Such as `cloudWatchLogsClient`. */
  client: string;

  /** The module that exports `client`, such as `src/resources/utils/aws-clients`. */
  clientModule: string;
};

export type DraftOptions = {
  /** The blueprints of the `related` list that the blueprints repo has, by id. */
  related: Map<string, Blueprint>;

  /**
   * Returns the contents of a file of the provider package, by its path in
   * the package, or `undefined` when the file doesn't exist.
   */
  existing: (path: string) => string | undefined;

  /** Needed for an AWS blueprint, whose calls the draft makes with the SDK. */
  aws?: AwsSdk;
};

export type Draft = {
  /** The provider package's directory in `packages`, such as `cloudflare`. */
  packageName: string;

  /** The code of each file to write, by its path in the package. */
  files: Map<string, string>;
};

type DraftPaths = ReturnType<typeof draftPaths>;

/**
 * The path of a blueprint's resource module in its package. A blueprint's id
 * is `<package>/<service>/<name>`, such as `cloudflare/r2/custom-domain`.
 */
export function draftPaths(blueprint: Blueprint) {
  const [packageName, service] = idParts(blueprint);
  return {
    packageName,
    service,
    resource: `src/resources/${service}/${kebab(resourceName(blueprint))}.ts`,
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

// The module that drafts import `send` and `sendCreate` from.
const RUNTIME = "src/api/send";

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
  paths: DraftPaths;
  client: ClientWriter;

  /** The names that the runtime module exports. */
  runtime: Set<string>;

  /** The resource's class name, such as `R2CustomDomain`. */
  name: string;

  /** The fields of the identity key, in order. */
  identity: string[];
  operations: Map<Lifecycle, BlueprintOperation>;
};

type DraftOperation = {
  lifecycle: Lifecycle;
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

/**
 * Drafts the resource module of a blueprint. The module makes its calls with
 * the blueprint's client from `@notation/blueprints`, or with the AWS SDK.
 */
export function draft(blueprint: Blueprint, options: DraftOptions): Draft {
  const context = draftContext(blueprint, options);
  const { index, paths } = context;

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
  const shape = readShape(read.call);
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

  const operations = { create, read, update: update.value, delete: remove };
  const files = new Map<string, string>();
  files.set(
    paths.resource,
    resourceModule(context, {
      params,
      operations,
      readValues: readValues.at,
      shape,
      dependencies: dependencies.value,
      runtimeGives: runtimeParamsOf(context, params, dependencies.value),
      resourceTodos,
    }),
  );

  return { packageName: paths.packageName, files };
}

function draftContext(blueprint: Blueprint, options: DraftOptions): Context {
  const paths = draftPaths(blueprint);
  if (blueprint.calls.length === 0) {
    throw new Error(`The blueprint ${blueprint.id} has no calls`);
  }

  const runtime = options.existing(`${RUNTIME}.ts`);
  if (runtime === undefined) {
    throw new Error(
      `The package has no ${RUNTIME}.ts, which the draft imports send and sendCreate from`,
    );
  }

  return {
    blueprint,
    index: new FieldIndex(blueprint),
    paths,
    client: clientWriter(blueprint, options.aws),
    runtime: exportsOf(runtime),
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

// The names that a module exports, found in its text.
function exportsOf(code: string): Set<string> {
  const declared = [
    ...code.matchAll(/export (?:async )?(?:const|function) (\w+)/g),
  ].map((match) => match[1]!);
  const listed = [...code.matchAll(/export (?:type )?\{([^}]*)\}/g)].flatMap(
    (match) =>
      match[1]!
        .split(",")
        .map((name) =>
          name
            .trim()
            .split(/\s+as\s+/)
            .pop()!,
        )
        .filter(Boolean),
  );
  return new Set([...declared, ...listed]);
}

/** How the resource module makes the blueprint's calls. */
type ClientWriter = {
  /** The imports of the calls, and of the types that the module names. */
  imports(calls: Call[], types: string[]): Import[];

  /** A function that makes the call with `request`, for `send`. */
  call(call: Call, request: string): string;

  /** The call's errors in the blueprint's client. */
  errors(call: Call): string;
  inputType(call: Call): string;
  outputType(call: Call): string;
};

// The client of a blueprint is generated at its id in @notation/blueprints. It
// has a function for each REST call, and the errors of every call.
function clientWriter(
  blueprint: Blueprint,
  aws: AwsSdk | undefined,
): ClientWriter {
  const module = `@notation/blueprints/${blueprint.id}`;
  const errors = (call: Call) =>
    `errors${propertyAccess(call.function ?? call.name)}`;

  if (blueprint.calls.every((call) => call.function !== undefined)) {
    const name = (call: Call) => call.function!;
    const type = (call: Call, suffix: string) =>
      `${name(call).charAt(0).toUpperCase()}${name(call).slice(1)}${suffix}`;
    return {
      imports: (calls, types) => [
        { from: module, names: ["errors", ...calls.map(name)], types },
      ],
      call: (call, request) => `() => ${name(call)}(${request})`,
      errors,
      inputType: (call) => type(call, "Input"),
      outputType: (call) => type(call, "Output"),
    } satisfies ClientWriter;
  }

  if (blueprint.provider !== "AWS") {
    const call = blueprint.calls.find((call) => call.function === undefined)!;
    throw new Error(
      `The call ${call.name} has no function in the blueprint, and the draft makes a call without one only with the AWS SDK`,
    );
  }
  if (!aws) {
    throw new Error(
      `The draft of ${blueprint.id} needs the AWS SDK package of ${blueprint.service}, and its client`,
    );
  }
  return {
    imports: () => [
      { from: module, names: ["errors"] },
      { from: aws.sdkPackage, namespace: "sdk" },
      { from: aws.clientModule, names: [aws.client] },
    ],
    call: (call, request) =>
      `() => ${aws.client}().send(new sdk.${call.name}Command(${request}))`,
    errors,
    inputType: (call) => `sdk.${call.name}CommandInput`,
    outputType: (call) => `sdk.${call.name}CommandOutput`,
  } satisfies ClientWriter;
}

const propertyAccess = (name: string) =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;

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

// A field that the runtime module exports a function for, such as
// `accountId` for `account_id`, takes its value from that function.
function runtimeParamsOf(
  context: Context,
  params: Param[],
  dependencies: Dependency[],
): Map<string, string> {
  const given = new Set(
    dependencies.flatMap((dependency) => [...dependency.gives.keys()]),
  );
  const runtimeFunction = (param: Param) =>
    lowerFirst(pascal(param.field.name));
  return new Map(
    params
      .filter((param) => param.role && !given.has(param.name))
      .filter(
        (param) => !["send", "sendCreate"].includes(runtimeFunction(param)),
      )
      .filter((param) => context.runtime.has(runtimeFunction(param)))
      .map((param) => [param.name, runtimeFunction(param)]),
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
   * The list in the read's response that holds the resource as an entry, such
   * as `logGroups`, or `undefined` when the response holds the resource.
   */
  list?: string;

  /** The members that the read returns, by their path in the resource. */
  members: { path: string; field: string }[];
};

// When every member that the read returns is in the entries of one list, the
// resource is an entry of the list.
function readShape(call: Call): ReadShape {
  const members = call.returns.filter(isMapped).map((entry) => ({
    path: entry.path,
    field: entry.field,
  }));
  const lists = new Set(
    members.map((entry) => /^([^[]+?)\[\]\./.exec(entry.path)?.[1]),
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

// `send` takes over a resource that already exists after a create, tries a
// retry error again, and fails every other error, unless the call gives the
// error's kind or code another action.
function callActions(
  context: Context,
  operation: DraftOperation,
): { code: string; todos: string[] } {
  const { blueprint, index } = context;
  const errors = index.errorsOf(operation.call.name);
  const actions: string[] = [];
  const todos: string[] = [];

  if (
    (operation.lifecycle === "read" || operation.lifecycle === "delete") &&
    errors.some((error) => error.kind === "not found")
  ) {
    actions.push(`"not found": { value: undefined }`);
  }

  if (operation.lifecycle === "create") {
    const reuse = blueprint.identity.reuseDelay;
    const code = reuse?.error?.code;
    if (reuse && reuse.seconds > 0 && code !== undefined) {
      actions.push(
        `${JSON.stringify(code)}: { retryAfterSeconds: ${reuse.seconds} }`,
      );
    }
    const exists = context.operations.get("create")?.whenExists?.error;
    if (
      errors.some((error) => error.kind === "already exists") ||
      (exists && exists.kind === "already exists")
    ) {
      todos.push(
        `sendCreate takes over the existing resource after an "already exists" error. Give the error the action { message } to fail instead`,
      );
    }
  }

  return {
    code: actions.length > 0 ? `, { ${actions.join(", ")} }` : "",
    todos,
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
    ...operationBodies(
      context,
      operations,
      requests.sameKey,
      readTodos,
      lookup.code,
    ),
    ...(derived.option ? [derived.option] : []),
  ];

  const code = [
    resourceImports(context, input, [...requests.types, read.type]).join("\n"),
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
  types: string[],
): string[] {
  const blocks = input.dependencies.filter(
    (dependency) => dependency.blocksDelete,
  );
  return importLines([
    { from: "valibot", namespace: "v" },
    {
      from: "@notation/resource",
      names: ["resource", "ResourceNotFoundError"],
    },
    ...context.client.imports(
      inOrder(input.operations).map((operation) => operation.call),
      types,
    ),
    {
      from: RUNTIME,
      names: [...new Set(input.runtimeGives.values()), "send", "sendCreate"],
    },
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
  for (const entry of operation.call.sends.filter(isMapped)) {
    const param = params.find((param) => param.path === entry.field);
    const expression = param && source(param);
    if (!expression) {
      throw new Error(
        `${operation.call.name} sends ${entry.field}, which the request can't set`,
      );
    }
    entries.push([expression, entry.path]);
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
): { code: string[]; types: string[]; sameKey: boolean; keySent: boolean } {
  const { name, client } = context;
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
  const request = (operation: DraftOperation, entries: [string, string][]) =>
    literal(entries, operation.call.name);

  const types = [client.inputType(create.call)];
  const code = [
    `const createRequest = (\n  params: ${name}CreateParams,\n): ${client.inputType(create.call)} => (${request(create, createEntries)});`,
  ];
  if (update) {
    const updateEntries = requestEntries(update, params, updateSource(update));
    types.push(client.inputType(update.call));
    code.push(
      `const updateRequest = (\n  key: ${name}Key,\n  params: ${name}UpdateParams,\n): ${client.inputType(update.call)} => (${request(update, updateEntries)});`,
    );
  }
  code.push(
    sameKey
      ? `const keyRequest = (key: ${name}Key) => (${request(read, readEntries)});`
      : `const readRequest = (key: ${name}Key) => (${request(read, readEntries)});\n\nconst deleteRequest = (key: ${name}Key) => (${request(operations.delete, deleteEntries)});`,
  );

  return { code, types, sameKey, keySent: readEntries.length > 0 };
}

function readParams(
  context: Context,
  read: DraftOperation,
  params: Param[],
  readValues: Map<string, string>,
  shape: ReadShape,
): { code: string; type: string } {
  const type = context.client.outputType(read.call);
  const entries = params
    .filter((param) => readValues.has(param.name))
    .map(
      (param) =>
        `  ${param.name}: output.${readValues.get(param.name)!.replace(/\./g, "?.")},`,
    );

  return {
    code: `const readParams = (output: ${shape.list ? listEntryType(type, shape.list) : type}) => ({\n${entries.join("\n")}\n});`,
    type,
  };
}

// The type of an entry of the list at `list` in the type `output`, such as
// `NonNullable<NonNullable<Output["result"]>["domains"]>[number]`.
function listEntryType(output: string, list: string): string {
  const member = list
    .split(".")
    .reduce(
      (type, name) => `NonNullable<${type}[${JSON.stringify(name)}]>`,
      output,
    );
  return `${member}[number]`;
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
    code: `      const entry = output?.${shape.list.replace(/\./g, "?.")}?.${lookup};\n      if (!entry) throw new ResourceNotFoundError("${name} was not found");\n      return { ...key, ...readParams(entry) };`,
    todos:
      conditions.length > 0
        ? []
        : [
            `find the resource's entry, since the entries of ${shape.list} have no field of the key`,
          ],
  };
}

function operationBodies(
  context: Context,
  operations: Operations,
  sameKey: boolean,
  readTodos: string[],
  lookup: string,
): string[] {
  const { create, read, update } = operations;
  const remove = operations.delete;
  const { client } = context;
  const send = (operation: DraftOperation, request: string) => {
    const actions = callActions(context, operation);
    return {
      code: `${client.call(operation.call, request)}, ${client.errors(operation.call)}${actions.code}`,
      todos: actions.todos,
    };
  };

  const created = send(create, "createRequest(params)");
  const readCall = send(read, `${sameKey ? "keyRequest" : "readRequest"}(key)`);
  const deleted = send(
    remove,
    `${sameKey ? "keyRequest" : "deleteRequest"}(key)`,
  );
  return [
    `${todoLines([...create.todos, ...created.todos], "    ")}    create: async (params) => {\n      await sendCreate(${created.code});\n    },`,
    `${todoLines(readTodos, "    ")}    read: async (key) => {\n      const output = await send(${readCall.code});\n${lookup}\n    },`,
    ...(update
      ? [
          `${todoLines(update.todos, "    ")}    update: async (key, _patch, params) => {\n      await send(${send(update, "updateRequest(key, params)").code});\n    },`,
        ]
      : []),
    `${todoLines(remove.todos, "    ")}    delete: async (key) => {\n      await send(${deleted.code});\n    },`,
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
