import { decisions, type Decisions } from "./decisions.ts";
import {
  BlueprintEmitter,
  FieldIndex,
  callRefName,
  describeCondition,
  errorId,
  isMapped,
  isRequiredBy,
  jsDocOf,
  namesCall,
  parseType,
  propertyAccess,
  propertyKey,
  requestType,
  type Blueprint,
  type Call,
  type CallRef,
  type ErrorRef,
  type Field,
  type Mapping,
  type RejectedInput,
  type Timestamp,
} from "./blueprint.ts";
import {
  camel,
  importLines,
  kebab,
  literal,
  lowerFirst,
  wordsToKey,
  pascal,
  wrap,
} from "./code.ts";
import {
  awsBlueprints,
  awsClientClass,
  awsClientName,
  clientName,
  folderArgument,
  serviceNames,
} from "./services.ts";
import {
  isReadOption,
  pageOf,
  tagPlan,
  tagShape,
  tagsField,
  type TagPlan,
  type TagShape,
} from "./tags.ts";

export type DraftOptions = {
  /** The related blueprints that are available, by id. */
  related: Map<string, Blueprint>;

  /** Returns whether the provider package has a file, by its path in it. */
  exists: (path: string) => boolean;

  /** Whether the service is optional, as `isOptionalService` says. */
  optional?: boolean;
};

export type Draft = {
  /** The provider package's directory in `packages`, such as `cloudflare`. */
  packageName: string;

  /** The resource module's path in the package. */
  path: string;

  /** The resource module's code. */
  code: string;

  /**
   * What the requests of the calls that the module makes leave out, which
   * the module's TODOs list too.
   */
  omitted: Omission[];
};

/** A path that a call can send, which the draft's request leaves out. */
export type Omission = {
  operation: Lifecycle;
  call: string;

  /** The path in the request, as the blueprint gives it. */
  path: string;

  /** Why the request leaves it out, such as `which no field maps`. */
  reason: string;
};

type DraftPaths = ReturnType<typeof draftPaths>;

/**
 * The path of a blueprint's resource module in its package. A blueprint's id
 * is `<package>/<service>/<name>`, such as `cloudflare/r2/custom-domain`.
 */
export function draftPaths(blueprint: Blueprint) {
  const [packageName, service] = idParts(blueprint);
  const { folder, type } = serviceNames(packageName, service);
  return {
    packageName,
    service,
    folder,
    type,
    resource: `src/resources/${folder}/${kebab(resourceName(blueprint))}.ts`,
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

/**
 * Where a provider's Blueprints packages and its provider package keep the
 * modules that a draft imports.
 */
type Layout = {
  /**
   * The module of a service's client class and of its methods' `Input` and
   * `Output` types. A blueprint's module, with its `values`, is at the
   * blueprint's name in it, such as
   * `@notation/blueprints-cloudflare/r2/custom-domain`.
   */
  serviceModule: (service: string) => string;

  /** The provider package's module that exports the service's client. */
  clientModule: (service: string) => string;

  /**
   * The name that `clientModule` exports the client of a service's client
   * class under. With `local`, the export is a function that returns the
   * client, and each operation keeps the client in a constant of that name.
   */
  client: (
    service: string,
    className: string,
  ) => { name: string; local?: string };

  /** The provider package's module of the error mappers. */
  errorsModule: string;

  /** The value of a `timestamp` field, as the service's client types it. */
  timestamp: Timestamp;

  /**
   * Set for a service whose Blueprints package the user installs. Its classes
   * are in a subpath of the provider package, and load the package themselves.
   */
  optional?: true;
};

// Cloudflare has one Blueprints package with a module for each service. Each
// AWS service has its own package, so that a provider package installs the
// AWS SDK packages of only the services that it uses.
const LAYOUTS: Record<string, Layout> = {
  cloudflare: {
    serviceModule: (service) => `@notation/blueprints-cloudflare/${service}`,
    clientModule: (service) => `src/api/${service}`,
    client: (service) => ({ name: clientName(service) }),
    errorsModule: "src/api/errors",
    // The client returns the JSON of Cloudflare's API, which gives a
    // timestamp as an ISO 8601 string.
    timestamp: { validator: "v.string()", type: "string" },
  },
  aws: {
    serviceModule: awsBlueprints,
    clientModule: () => "src/resources/utils/aws-clients",
    // Constructing an AWS client reads the AWS config, so the package
    // exports a function that constructs the client on its first call.
    client: (_, className) => ({
      name: awsClientName(className),
      local: camel(className),
    }),
    errorsModule: "src/resources/utils/errors",
    // The AWS SDK parses a timestamp into a Date.
    timestamp: { validator: "v.date()", type: "Date" },
  },
};

/**
 * The layout of a provider without an entry in `LAYOUTS`. Its Blueprints
 * package and its provider package have the same modules as Cloudflare's.
 */
function layoutOf(provider: string): Layout {
  return (
    LAYOUTS[provider] ?? {
      ...LAYOUTS.cloudflare!,
      serviceModule: (service) => `@notation/blueprints-${provider}/${service}`,
      errorsModule: "@notation/resource",
    }
  );
}

function isSharedProvider(blueprint: Blueprint): boolean {
  return isSharedLayout(layoutOf(blueprint.provider.toLowerCase()));
}

/** Whether the provider has no layout of its own, as AWS and Cloudflare do. */
function isSharedLayout(layout: Layout): boolean {
  return layout.errorsModule === "@notation/resource";
}

const OPTIONAL_AWS: Layout = {
  ...LAYOUTS.aws!,
  clientModule: (service) =>
    `src/resources/${serviceNames("aws", service).folder}/client`,
  optional: true,
};

function resourceName(blueprint: Blueprint): string {
  return `${blueprint.service.replace(/\W+/g, "")}${blueprint.name}`;
}

// A field `name` or `id` gets the blueprint's name in front, such as
// `BucketName`, so that it reads well in another resource's config.
function paramName(blueprint: Blueprint, fieldName: string): string {
  if (fieldName === "name" || fieldName === "id") {
    return `${blueprint.name}${pascal(fieldName)}`;
  }
  return pascal(fieldName);
}

export type Lifecycle = "create" | "read" | "update" | "delete";

type BlueprintOperation = Blueprint["operations"][number] & {
  name: Lifecycle;
};

type Step = BlueprintOperation["steps"][number];

/**
 * Returns the call that the draft makes for a step. A step can name
 * alternative calls, and the draft makes the call that the step names first.
 */
function stepCall(step: Step): string {
  return step.oneOfCalls[0];
}

function stepCalls(step: Step): string {
  return step.oneOfCalls.join(" or ");
}

/** What every part of the draft reads, worked out once. */
type Context = {
  blueprint: Blueprint;
  index: FieldIndex;
  paths: DraftPaths;
  layout: Layout;

  /** The resource's class name, such as `R2CustomDomain`. */
  name: string;

  /**
   * The fields of the resource's key, in order, the primary key last. They
   * are the fields of the blueprint's identity, unless the read addresses the
   * resource by another field, as `keyFields` says.
   */
  keys: string[];
  operations: Map<Lifecycle, BlueprintOperation>;
};

/** `Context` with the writer of the blueprint's calls. */
type CallContext = Context & {
  client: ClientWriter;
  spec?: Decisions;
  lookup?: UniqueLookup;
};

/** The error mappers of the provider package. */
type Mapper =
  "mapToStandardError" | "mapToStandardCreateError" | "mapToCreatedError";

export type DraftOperation = {
  lifecycle: Lifecycle;
  call: Call;
  todos: string[];

  /** What an update sends back to the service as it was read. */
  sendsBack?: SentBack[];

  /** The params that an update sends back if the config leaves them out. */
  keeps?: Param[];

  /** The params whose value an update might remove if the config leaves them out. */
  loses?: Param[];
};

/** A field that the resource leaves out, which an update would remove. */
type SentBack = {
  /** The expression of the value in the `output` of a read. */
  value: string;

  /** The expression that the update sends. */
  sent: string;

  /** The path in the update's request. */
  path: string;
};

export type Param = {
  name: string;
  path: string;
  field: Field;
  propertyType: "param" | "computed";
  role?: "primaryKey" | "secondaryKey";
  required: boolean;
  immutable: boolean;
  /**
   * For an output: the schema item has `immutable: true`, as the blueprint
   * proves that only a replace changes the output.
   */
  declaredImmutable?: boolean;

  /** Set if the param holds the tags, which have calls of their own. */
  tags?: TagPlan;

  /** The update that changes the param, in a generated resource. */
  update?: DraftOperation;

  /** The call that removes the value, if `update` can only set it. */
  clear?: Call;
  todos: string[];
};

type Dependency = {
  /** The dependency's name in `deps`, such as `bucket`. */
  key: string;
  className: string;
  module: string;

  /**
   * The params whose values come from the dependency, and the dependency's
   * output for each.
   */
  gives: Map<string, string>;

  /** Why the resource blocks the delete of the dependency, if it does. */
  blocksDelete?: string;
};

/** A value chosen while drafting, and the TODOs that go with it. */
type WithTodos<T> = { value: T; todos: string[] };

/**
 * Drafts the resource module of a blueprint. The module makes its calls with
 * the provider package's client of the blueprint's service, a client class of
 * the service's Blueprints package. For an error that the module doesn't
 * handle, it throws what the provider package's error mappers return.
 */
export function draft(blueprint: Blueprint, options: DraftOptions): Draft {
  const context = draftContext(blueprint, options.optional);
  const { index, paths } = context;
  context.keys = assignedLast(
    context.keys,
    (path) => index.get(path).role === "output",
  );

  const create = draftRequiredOperation(context, "create");
  const read = draftRequiredOperation(context, "read");
  const remove = draftRequiredOperation(context, "delete");
  const createSends = new Set(sentFields(index, create.call));
  const update = draftUpdate(context, configurableFields(context, createSends));

  const fieldParams = configAndComputedParams(
    context,
    create,
    createSends,
    update.value,
  );
  const allParams = [...keyParams(context), ...fieldParams.value];
  const shape = readShape(read.call, outputPath(blueprint, read.call));
  const readValues = findReadValues(index, shape, allParams);
  const params = allParams.map((param) => ({
    ...param,
    todos: [
      ...param.todos,
      ...uncheckedRules(index, param.path),
      ...(readValues.missing.has(param.name)
        ? [
            readValues.inEntries.has(param.name)
              ? `${read.call.name} returns it in the entries of a list`
              : `${read.call.name} doesn't return it`,
          ]
        : []),
    ],
  }));

  const dependencies = dependenciesOf(context, options, params);
  const given = new Set(
    dependencies.value.flatMap((dependency) => [...dependency.gives.keys()]),
  );
  const paramsToWrite = params.map((param) =>
    param.role === "secondaryKey" && !given.has(param.name)
      ? {
          ...param,
          todos: [
            ...param.todos,
            `derive ${param.name}, or leave it a param that the user sets`,
          ],
        }
      : param,
  );
  const resourceTodos = [
    ...update.todos,
    ...blueprint.identity.notes.map((note) => note.behaviour),
    ...keyTodos(context),
    ...fieldParams.todos,
    ...dependencies.todos,
  ];

  const operations = { create, read, update: update.value, delete: remove };
  const client = clientWriter(
    context,
    inOrder(operations).map((operation) => operation.call),
  );
  const { code, omitted } = resourceModule(
    { ...context, client },
    {
      params: paramsToWrite,
      operations,
      readValues: readValues.at,
      shape,
      dependencies: dependencies.value,
      resourceTodos,
    },
  );

  return {
    packageName: paths.packageName,
    path: paths.resource,
    code,
    omitted,
  };
}

/** What the TypeScript and the Blood generator both need to write a resource. */
export type Plan = {
  blueprint: Blueprint;
  index: FieldIndex;
  spec: Decisions;

  /** The resource's class name, such as `TunnelRoute`. */
  name: string;

  /** The keys come first, the primary key last of them. */
  params: Param[];
  operations: Operations;

  /** The path of each param in the read's output, keyed by the param's name. */
  readValues: Map<string, string>;

  /**
   * The path in the create's output of the key that the provider assigns.
   * Undefined if the app chooses the whole key.
   */
  assignedKey?: string;

  /** Whether the read finds the resource in a list. */
  inList: boolean;
};

/**
 * Generates only single-call CRUD resources with a direct read by key. An AWS
 * resource can also have calls for its tags.
 */
export function generate(
  source: Blueprint,
  choices: unknown,
  /** The blueprints of the service by ID, which can have the tag calls. */
  related = new Map<string, Blueprint>(),
  optional = false,
  /** The blueprints that each resource type of the package follows. */
  types = new Map<string, string[]>(),
): Draft & { name: string; plan: Plan } {
  const spec = decisions.parse(choices);
  if (spec.blueprint !== source.id) throw new Error("Blueprint ID mismatch");
  const marked = withSecrets(
    source,
    spec.key ?? draftContext(source, optional).keys,
    spec,
  );
  const blueprint = withKey(withoutFields(marked, spec.omitFields), spec.key);
  const context = draftContext(blueprint, optional, spec.key);
  const { index, paths } = context;
  // The fields that identify the resource. The decisions can add others that the
  // calls need, which then become a part of the key.
  const identity = context.keys;
  const keys = [...spec.keyFields, ...identity];
  context.keys = keys;
  const name = spec.name ?? context.name;
  const unsupported = (reason: string): never => {
    throw new Error(`${blueprint.id}: ${reason}.`);
  };
  const tagSteps = new Set<string>();
  const calls = new Map<string, Call>();
  const otherPaths = new Set<string>();
  function operation(lifecycle: Lifecycle, selected?: string): DraftOperation {
    // A read can find the resource in a list. The decisions can choose the
    // list if the read doesn't take the key that they choose.
    const lists =
      lifecycle === "read"
        ? context.operations.get("list" as Lifecycle)
        : undefined;
    const declared =
      selected && spec.key && lists?.steps[0]?.oneOfCalls.includes(selected)
        ? lists
        : (context.operations.get(lifecycle) ?? lists);
    const op = declared && {
      ...declared,
      steps: declared.steps.filter(
        (step) => !isTagStep(lifecycle, step.oneOfCalls),
      ),
    };
    const at = op?.steps.findIndex(
      (step) => selected && step.oneOfCalls.includes(selected),
    );
    const step = op?.steps[Math.max(at ?? 0, 0)];
    // The decisions can leave out a step that isn't always needed, such as a
    // call that stops the resource before its delete.
    const others = op?.steps.filter((_, i) => i !== Math.max(at ?? 0, 0)) ?? [];
    const canLeaveOut =
      lifecycle === "read" || others.every((other) => other.when);
    const isAlternative = lifecycle === "create" && createsAnotherWay(op);
    if (
      !op ||
      !step ||
      (others.length > 0 && !(selected && canLeaveOut)) ||
      (selected
        ? !step.oneOfCalls.includes(selected)
        : step.oneOfCalls.length !== 1) ||
      (step.when && lifecycle !== "update" && !isAlternative)
    ) {
      const required = op?.steps.filter((step) => !step.when) ?? [];
      const calls =
        lifecycle === "read" || isAlternative
          ? op?.steps.flatMap((step) => step.oneOfCalls)
          : required.length === 1 && lifecycle !== "update"
            ? required[0]!.oneOfCalls
            : undefined;
      const choose =
        others.length > 0 && calls
          ? `. If the resource needs only one of its calls, set ${lifecycle}Call to ${calls.join(" or ")}`
          : op?.steps.length === 1 &&
              step &&
              step.oneOfCalls.length > 1 &&
              (!step.when || lifecycle === "update")
            ? `. Set ${lifecycle}Call to ${step.oneOfCalls.join(" or ")}`
            : "";
      return unsupported(`Expected a single ${lifecycle} call${choose}`);
    }
    return { lifecycle, call: callOf(selected ?? stepCall(step)), todos: [] };
  }
  function callOf(callName: string): Call {
    let call = calls.get(callName);
    if (!call) {
      call = withOneEntry(
        index,
        withWholeObjects(
          index,
          withoutRepeatedSends(index, index.call(callName)),
        ),
      );
      if (blueprint.provider === "AWS") call = withOnePath(call);
    }
    calls.set(callName, call);
    return call;
  }
  // A request can have two names for a field, such as `IpAddress` and the older
  // `PublicIp`. The decisions can leave out all but one of them.
  function withOnePath(call: Call): Call {
    const sends = call.sends.filter((entry) => {
      const leftOut =
        isMapped(entry) &&
        spec.omitRequests.includes(entry.path) &&
        call.sends.some(
          (other) =>
            isMapped(other) &&
            other.field === entry.field &&
            !spec.omitRequests.includes(other.path),
        );
      if (leftOut) otherPaths.add(entry.path);
      return !leftOut;
    });
    return { ...call, sends };
  }
  function chosenUpdates(names: string[]): DraftOperation[] {
    const steps = context.operations.get("update")?.steps ?? [];
    const order = names.map((name) =>
      steps.findIndex((step) => step.oneOfCalls.includes(name)),
    );
    if (
      spec.updateCall ||
      order.some((at, i) => at < 0 || (i > 0 && at <= order[i - 1]!))
    ) {
      unsupported(
        "updateCalls needs calls of different steps of the update, in the blueprint's order",
      );
    }
    return names.map((name) => ({
      lifecycle: "update",
      call: callOf(name),
      todos: [],
    }));
  }
  // The steps are left out here, and checked below against the calls that the
  // module makes for the tags.
  function isTagStep(lifecycle: Lifecycle, names: string[]) {
    if (
      blueprint.provider !== "AWS" ||
      (lifecycle !== "read" && lifecycle !== "update") ||
      !tagsField(blueprint) ||
      !names.every((name) =>
        /^(Tag|Untag|(Add|Remove|List|Get|Describe)\w*Tags|(Create|Delete)Tags$)/.test(
          name,
        ),
      )
    ) {
      return false;
    }
    for (const name of names) tagSteps.add(name);
    return true;
  }
  const create = operation("create", spec.createCall);
  const read = operation("read", spec.readCall);
  const updates = spec.updateCalls
    ? chosenUpdates(spec.updateCalls)
    : spec.updateCall ||
        context.operations
          .get("update")
          ?.steps.some((step) => !isTagStep("update", step.oneOfCalls))
      ? [operation("update", spec.updateCall)]
      : [];
  const remove = operation("delete", spec.deleteCall);
  checkOmittedFields(
    new FieldIndex(marked),
    spec,
    create.call,
    updates.map((op) => op.call),
    unsupported,
  );
  for (const path of Object.keys(spec.documents)) {
    if (!index.has(path) || !isInputDocument(index, path)) {
      unsupported(
        `Remove ${path} from documents, which needs an AWS input of the type json`,
      );
    }
  }
  const operations: Operations = {
    create,
    read,
    update: updates[0],
    laterUpdates: updates.slice(1),
    delete: remove,
  };
  const entryIssue = entryProblem(index, operations, spec.listEvidence);
  if (entryIssue) unsupported(entryIssue);
  const tagged = {
    create: create.call,
    read: read.call,
    update: updates.find((op) =>
      namesCall(tagsField(blueprint)?.updatedBy, op.call.name),
    )?.call,
  };
  const tags = tagPlan(blueprint, related, spec, tagged, keys);
  const unmade =
    spec.tags !== false && [...tagSteps].find((name) => !tags?.calls.has(name));
  if (unmade) unsupported(`Expected no call ${unmade}`);
  if (spec.tags && !tags) unsupported("No tags need a choice");
  const creation = context.operations.get("create")!;
  const existing = creation.onCreateIfExists;
  const sent = sentFields(index, create.call);
  const problem = keyFieldsProblem(context, spec, identity, create.call, [
    read.call,
    ...updates.map((op) => op.call),
    remove.call,
  ]);
  if (problem) unsupported(problem);
  const chosenKey = keys.every((path) => sent.includes(path));
  const { replayToken } = spec;
  if (replayToken && chosenKey) {
    unsupported("replayToken needs a key that the service assigns");
  }
  const replayProblem =
    replayToken &&
    tokenReplayProblem(blueprint, creation, create.call, replayToken);
  if (replayProblem) unsupported(replayProblem);
  for (const { call, operation } of spec.sendValues) {
    const made = [create, ...updates, read, remove].filter((op) =>
      isValueOf({ call, operation }, op),
    );
    if (made.length > 1) {
      unsupported(
        `${call} is the ${made.map((op) => op.lifecycle).join(" and the ")} call. In sendValues, set operation to the one that sends the value`,
      );
    }
  }
  const valueOnCreate = spec.sendValues.find((entry) =>
    isValueOf(entry, create),
  );
  // The recorded answers are for a repeated token, and each create sends a new
  // one. So the blueprint doesn't say what a create does to other resources. Nor
  // does it for a create with a fixed value, such as `Overwrite`.
  const outcomes =
    replayToken || valueOnCreate
      ? [undefined, undefined]
      : [existing?.sameInput, existing?.differentInput];
  const adopts = outcomes.some(
    (answer) => answer === "kept" || answer === "changed",
  );
  const upserts =
    outcomes.includes(undefined) &&
    (Boolean(valueOnCreate) ||
      !onlyCreates(create.call.name) ||
      updates.some((op) => op.call === create.call) ||
      // The sources disagree about a repeated create. For an assigned key,
      // newKeyEvidence settles it.
      (chosenKey &&
        [...creation.notes, ...(create.call.notes ?? [])].some(
          (note) =>
            note.conflicts?.length &&
            /idempoten|duplicate|already exist/i.test(JSON.stringify(note)),
        )));
  // A create can answer with a list, and an answer with several entries would
  // leave resources that deploy doesn't know. So each question about the new key
  // asks about the list too.
  const listed =
    !isSharedProvider(blueprint) &&
    !chosenKey &&
    create.call.returns
      .filter(isMapped)
      .some(
        ({ field, path }) =>
          keys.includes(field) && !sent.includes(field) && path.includes("[]"),
      )
      ? ", and that the answer lists only that resource"
      : "";
  const single = listed && `, that each request makes exactly one${listed}`;
  // A call such as `AllocateAddress` can make a new resource each time. Its name
  // doesn't say so, and neither does the blueprint.
  const mayBeNew =
    upserts &&
    !chosenKey &&
    !/^(PUT |PATCH |(Put|Update|Modify|Set)[A-Z])/.test(create.call.name) &&
    create.call !== remove.call &&
    !context.operations
      .get("update")
      ?.steps?.some((step) => step.oneOfCalls.includes(create.call.name));
  const disputed = Boolean(
    blueprint.identity.conflicts?.length || existing?.conflicts?.length,
  );
  if (disputed || (adopts && !spec.acceptCreateRace)) {
    const token = create.call.sends.find(
      ({ path }) => !tokenReplayProblem(blueprint, creation, create.call, path),
    );
    const advice =
      token && !chosenKey
        ? `. If it does so only for a repeated ${token.path}, set replayToken to ${token.path}`
        : raceAdvice(chosenKey, blueprint);
    unsupported(
      `Create can adopt or change an existing resource${disputed ? "" : advice}`,
    );
  }
  if (valueOnCreate && chosenKey && !spec.acceptCreateRace) {
    unsupported(
      `With ${valueOnCreate.path}, ${create.call.name} might overwrite or return an existing resource${raceAdvice(chosenKey, blueprint)}`,
    );
  }
  // The service assigns the key, so the read before the create looks for
  // another unique value, such as the name.
  if (chosenKey && spec.acceptCreateRace?.readByNameEvidence) {
    unsupported(
      "Leave out readByNameEvidence, because deploy reads the key before the create",
    );
  }
  const lookup =
    spec.acceptCreateRace && !chosenKey
      ? uniqueLookup(context, spec, create.call, read.call, unsupported)
      : undefined;
  if (mayBeNew && !spec.newKeyEvidence && !lookup) {
    unsupported(
      `${create.call.name} might return or change an existing resource. Set newKeyEvidence to the evidence that it always makes a new resource and changes no other one${single}`,
    );
  }
  if (!chosenKey && createsAnotherWay(creation) && !spec.newKeyEvidence) {
    unsupported(
      `The service creates this resource in several ways. Set newKeyEvidence to the evidence that ${create.call.name} always makes a new resource and changes no other one${single}`,
    );
  }
  if (
    (upserts && !mayBeNew && !spec.acceptCreateRace) ||
    ((outcomes.includes(undefined) || spec.acceptCreateRace) &&
      create.call === remove.call)
  ) {
    unsupported(
      `Cannot establish ownership with an upsert${upserts && create.call !== remove.call ? raceAdvice(chosenKey, blueprint) : ""}`,
    );
  }
  // The blueprint says that the name is unique, but not what a create with a
  // taken name does.
  if (
    spec.key &&
    outcomes.includes(undefined) &&
    !spec.newKeyEvidence &&
    !spec.acceptCreateRace
  ) {
    unsupported(
      `${create.call.name} might return or change an existing resource with the same ${keys.join(" and ")}. If it always fails, set newKeyEvidence to the evidence${raceAdvice(chosenKey, blueprint)}`,
    );
  }
  if (spec.acceptCreateRace) {
    if (!adopts && !outcomes.includes(undefined)) {
      unsupported(
        `Leave out acceptCreateRace, because the blueprint says that ${create.call.name} refuses an existing resource`,
      );
    }
    // The read before the create looks for the whole key only.
    const other = (chosenKey ? blueprint.identity.lookups : undefined)?.find(
      (lookup) =>
        (lookup.unique || lookup.conflicts?.length) &&
        (lookup.fields.some((path) => !identity.includes(path)) ||
          identity.some((path) => !lookup.fields.includes(path))),
    );
    if (other) {
      unsupported(
        `${create.call.name} might overwrite or return a resource with another key and the same ${other.fields.join(" and ")}`,
      );
    }
  }
  const shape =
    blueprint.provider === "AWS"
      ? awsReadShape(context, read.call, remove.call, spec)
      : withDeletedStates(
          context,
          read.call,
          remove.call,
          spec.deletedStates,
          readShape(read.call, outputPath(blueprint, read.call)),
        );
  if (
    blueprint.provider === "Cloudflare" &&
    [create, read].some((op) =>
      op.call.returns.some(
        (entry) =>
          isMapped(entry) &&
          !entry.path.startsWith("result.") &&
          !entry.path.startsWith("result[]"),
      ),
    )
  ) {
    unsupported("The client does not expose a typed result");
  }
  if (shape.list !== undefined) {
    const unseen = spec.keyFields.find(
      (path) =>
        !sentFields(index, read.call).includes(path) &&
        !shape.members.some(
          (entry) => entry.field === path && !entry.path.includes("["),
        ),
    );
    const problem = unseen
      ? `${read.call.name} neither takes nor returns ${unseen}, so deploy could take another resource for this one`
      : listProblem(index, identity, read.call, shape, spec);
    if (problem) unsupported(problem);
  } else if (read.call.pageParameter) {
    unsupported("Need a direct read by key");
  }
  // A list shows that the resource is gone by not having it.
  if (
    isGraphql(read.call) &&
    shape.list === undefined &&
    !handlesNotFound(context, read)
  ) {
    unsupported(
      `The blueprint has no "not found" error for ${read.call.name}, and a GraphQL answer has no status that says so`,
    );
  }
  const shared = !["AWS", "Cloudflare"].includes(blueprint.provider);
  if (blueprint.provider !== "AWS") {
    spec.deletedWhenSet ??= shape.members.find(
      (entry) =>
        /^deleted_?(at|on)$/i.test(entry.field) &&
        index.get(entry.field).role === "output",
    )?.field;
  }
  if (shared) {
    // A 404 can also mean that the parent is missing, or that the token can't
    // see the resource. Deploy would then create it again.
    const unproven = [read, remove].filter(
      (op) => !isGraphql(op.call) && !handlesNotFound(context, op),
    );
    if (spec.parentCall !== undefined) {
      const parent = blueprint.calls.find(
        ({ name }) => name === spec.parentCall,
      );
      const isMutation = !/^(GET |Query\.)/.test(spec.parentCall);
      const sent = parent ? sentFields(index, parent) : [];
      const parents = keys.filter((key) => index.get(key).role === "input");
      // Without an assigned ID, one part of the key is the resource's own name.
      // The call must take all others, such as the organization and the app.
      const ownNames = parents.length === keys.length ? 1 : 0;
      if (
        !parent ||
        isMutation ||
        spec.notFoundEvidence !== false ||
        parent === read.call ||
        !parents.length ||
        sent.some((field) => !keys.includes(field)) ||
        !sent.length ||
        parents.filter((key) => !sent.includes(key)).length > ownNames ||
        sent.some((field) => index.get(field).role === "output")
      ) {
        unsupported(
          "parentCall needs notFoundEvidence to be false, and a call that only reads, and that takes every parent in the key but not the resource's own ID",
        );
      }
    }
    if (!unproven.length && spec.notFoundEvidence === false) {
      unsupported(
        "Remove notFoundEvidence, because the blueprint says what the read and the delete return for a missing resource. If that is wrong, correct the blueprint",
      );
    }
    if (unproven.length && spec.notFoundEvidence === undefined) {
      unsupported(
        `The blueprint doesn't say what ${unproven.map(({ call }) => call.name).join(" and ")} return for a missing resource. Set notFoundEvidence to the evidence that a 404 means only that, or to false to treat a 404 as an error`,
      );
    }
  }
  if (shared && shape.list !== undefined) {
    // Every page has to be read, so the sizes and the other direction of a
    // connection stay at their defaults.
    const paging = read.call.sends.filter(
      (entry) =>
        !isMapped(entry) &&
        !("required" in entry && entry.required) &&
        (entry.path === read.call.pageParameter ||
          /^(after|before|first|last|limit|per_?page|page_?size)$/i.test(
            entry.path,
          )),
    );
    spec.omitRequests = [
      ...new Set([...spec.omitRequests, ...paging.map(({ path }) => path)]),
    ];
    // Without a filter that says where the resource is, the list can lack it.
    const given = sentFields(index, create.call);
    const hidden = read.call.sends
      .filter(isMapped)
      .find(
        (entry) => !keys.includes(entry.field) && given.includes(entry.field),
      );
    if (hidden) {
      unsupported(
        `${read.call.name} takes ${hidden.field}, which create sends too but isn't part of the key. A list without it can lack the resource`,
      );
    }
  }
  const failed = failurePaths(blueprint, read, read);
  const reason = Object.entries(spec.missingReasons ?? {});
  if (spec.missingReasons && !failed.length) {
    unsupported(`${read.call.name} lists no failures for missingReasons`);
  }
  if (failed.length) {
    const lists = failed.join(" and ");
    if (shape.list === undefined) {
      unsupported(
        `${read.call.name} lists failures in ${lists}, so deploy could take a resource that it can't read for missing`,
      );
    }
    if (!spec.missingReasons) {
      unsupported(
        `${read.call.name} lists what it can't read in ${lists}. Set missingReasons to the values that mean that the resource doesn't exist, such as { "${failed[0]}[].reason": ["MISSING"] }, or to {} if it never lists a missing resource`,
      );
    }
    const [[path, values] = []] = reason;
    const list = failed.find((list) => path?.startsWith(`${list}[].`));
    if (
      reason.length > 1 ||
      (path &&
        (!list || !read.call.returns.some((entry) => entry.path === path)))
    ) {
      unsupported(
        `missingReasons needs one member of the entries in ${lists} that ${read.call.name} returns`,
      );
    }
    shape.failures = failed.map((name) => ({
      list: name,
      ...(name === list && {
        missing: { path: path!.slice(`${name}[].`.length), values: values! },
      }),
    }));
  }
  if (lookup?.key) {
    lookup.missing = { deleted: shape.deleted, failures: shape.failures };
  }
  for (const op of [read, ...updates, remove]) {
    if (op === read && shape.list !== undefined) continue;
    const sent = sentFields(index, op.call);
    // A call that takes only the ID that the provider assigned needs no parent.
    const needed =
      shared && op !== read
        ? identity.filter((key) => index.get(key).role === "output")
        : [];
    const addressed = needed.length ? needed : identity;
    if (!addressed.length || addressed.some((key) => !sent.includes(key))) {
      unsupported(`${op.lifecycle} does not address the full key${advice(op)}`);
    }
  }
  function advice(op: DraftOperation): string {
    if (spec.key) {
      const [list] = context.operations.get("list" as Lifecycle)?.steps ?? [];
      return op === read && list && !list.oneOfCalls.includes(read.call.name)
        ? `. To find the key in a list, set readCall to ${list.oneOfCalls.join(" or ")}`
        : "";
    }
    const sent = sentFields(index, op.call);
    const name = blueprint.identity.lookups?.find(
      (lookup) =>
        isUniqueName(blueprint, lookup) &&
        lookup.fields.every((path) => sent.includes(path)),
    );
    return name
      ? `. To use the unique ${name.fields.join(" and ")} as the key, set key to ${JSON.stringify(name.fields)}`
      : "";
  }
  // A path parameter can be an input on later calls even though only
  // create can supply its value. The schema has one computed primary key.
  const inputs = sentFields(index, create.call);
  const assigned = keys.filter((path) => !inputs.includes(path));
  if (
    (outcomes.includes(undefined) &&
      identity.every((key) => key === "account_id" || key === "zone_id")) ||
    (spec.acceptCreateRace &&
      identity.every((key) => /^((aws)?account_?id|zone_id)$/i.test(key)))
  ) {
    unsupported("Cannot establish ownership of a shared setting");
  }
  if (
    assigned.length > 1 ||
    keys.some(
      (path) => inputs.includes(path) && index.get(path).role === "output",
    )
  ) {
    unsupported("Ambiguous assigned key");
  }
  if (
    assigned.length &&
    blueprint.identity.fields.some((path) => !identity.includes(path)) &&
    outcomes.includes(undefined)
  ) {
    unsupported(
      "A returned address does not prove ownership of a named resource",
    );
  }
  // A successful create can return the ID of an existing instance when
  // the provider also enforces a unique name. A read by ID cannot tell.
  if (
    assigned.length &&
    outcomes.includes(undefined) &&
    !spec.newKeyEvidence &&
    !lookup &&
    (blueprint.identity.lookups?.some(
      (lookup) => lookup.unique || lookup.conflicts?.length,
    ) ||
      [...creation.notes, ...(create.call.notes ?? [])].some(
        (note) => note.status !== "verified" || note.conflicts?.length,
      ))
  ) {
    unsupported(
      `Record newKeyEvidence that a successful create returns a fresh key${single}`,
    );
  }
  const given = assigned.length ? givenName(index, create.call) : undefined;
  if (
    given &&
    outcomes.includes(undefined) &&
    !spec.newKeyEvidence &&
    !lookup?.fields.some(({ path }) => path === given)
  ) {
    unsupported(
      `${create.call.name} might return an existing resource with the same ${given}. Set newKeyEvidence to the evidence that it fails or returns a new key${single}`,
    );
  }
  if (replayToken && !spec.newKeyEvidence) {
    unsupported(
      `replayToken needs newKeyEvidence that ${create.call.name} with a new ${replayToken} never returns an existing resource${single}`,
    );
  }
  if (listed && !spec.newKeyEvidence) {
    unsupported(
      `${create.call.name} returns a list of resources. Set newKeyEvidence to the evidence that each request makes exactly one new resource${listed}`,
    );
  }
  context.keys = assignedLast(keys, (path) => assigned.includes(path));
  const params = generatedParams(
    context,
    spec,
    create,
    updates,
    tags,
    unsupported,
  );
  for (const type of Object.keys(spec.blocksDeleteOf)) {
    const problem = blockedProblem(index, params, type, types.get(type));
    if (problem) unsupported(problem);
  }
  const unnamed = lookup?.fields.find(
    ({ path }) =>
      !params.some((param) => param.path === path) ||
      create.call.sends.some(
        (entry) =>
          isMapped(entry) &&
          entry.field === path &&
          spec.omitRequests.includes(entry.path),
      ),
  );
  if (unnamed) {
    unsupported(
      `Deploy can't look for an existing resource without ${unnamed.path}. Take it out of omitRequests, or write the resource by hand`,
    );
  }
  // Some update operations only trigger an action, such as refreshing
  // a pipeline's tables. Config changes still require replacement.
  const needed = updates.filter((op) =>
    params.some((param) => param.update === op),
  );
  // The decisions can also name a call to say that a change of its field
  // replaces the resource instead.
  const replaced = params.filter(({ path }) => {
    const choice = spec.fields[path];
    return choice?.replace || choice?.rejectReplace;
  });
  const clears = params.flatMap(({ clear }) => (clear ? [clear] : []));
  const idle =
    spec.updateCalls &&
    updates.find(
      (op) =>
        !needed.includes(op) &&
        !clears.includes(op.call) &&
        !replaced.some(({ field }) => namesCall(field.updatedBy, op.call.name)),
    );
  if (idle) {
    unsupported(
      `${idle.call.name} changes no field of the resource, so deploy would never make it. Leave it out of updateCalls`,
    );
  }
  checkPrerequisites(
    context,
    spec,
    [...needed.map((op) => op.call), ...clears].map(({ name }) => name),
    [read.call.name, ...(tags?.calls.keys() ?? [])],
    unsupported,
  );
  operations.update = needed[0];
  operations.laterUpdates = needed.slice(1);
  if (shared) {
    // The module doesn't make these calls, so it leaves out nothing of them.
    for (const op of updates.filter((op) => !needed.includes(op))) {
      for (const { path } of op.call.sends) {
        if (
          ![create, read, remove, ...needed].some((other) =>
            other.call.sends.some((entry) => entry.path === path),
          )
        ) {
          otherPaths.add(path);
        }
      }
    }
  }
  const withOmitted = new FieldIndex(marked);
  addSentBack(withOmitted, spec, read.call, shape, needed, unsupported);
  checkOmittedValues(
    withOmitted,
    spec,
    needed.map((op) => op.call),
    unsupported,
  );
  applyFieldChoices(index, params, spec, create, read, needed, unsupported);
  operations.beforeDelete = beforeDelete(
    context,
    spec,
    shape,
    remove,
    callOf,
    unsupported,
  );
  for (const param of params) {
    const { path } = param;
    const takers = [
      read.call,
      ...blueprint.calls.filter(({ name }) =>
        spec.laterReadCalls?.includes(name),
      ),
      remove.call,
    ].filter((call) => sentFields(index, call).includes(path));
    const update = needed.find((op) =>
      isRepeated(context, param, op.call, spec),
    );
    const proven = spec.fields[path]?.keyOnlyEvidence !== undefined;
    if (update && takers.length && !proven) {
      const names = [...new Set(takers.map(({ name }) => name))].join(" and ");
      unsupported(
        `${update.call.name} gets ${path}, but ${names} can take it too and would get only the key. They could miss the resource or find another one if ${path} selects where it is, such as the cluster of an ECS service. If it does, add ${path} to keyFields. Otherwise, set keyOnlyEvidence in fields.${path} to the evidence that the key is enough for every value of ${path}`,
      );
    }
    if (proven && !(update && takers.length)) {
      unsupported(`${path} needs no keyOnlyEvidence`);
    }
  }
  const delayed = inOrder(operations).find((op) => delayPaths(op.call).length);
  if (delayed && spec.applyImmediately === undefined) {
    unsupported(
      `Without ${delayPaths(delayed.call)[0]}, ${delayed.call.name} leaves changes to the maintenance window. Set applyImmediately to true to make them at once, or to false to accept the delay`,
    );
  }
  if (!delayed && spec.applyImmediately !== undefined) {
    unsupported("No call takes applyImmediately");
  }
  const compared = params.filter(
    (param) =>
      !param.tags && (!param.immutable || param.propertyType === "computed"),
  );
  const values = findReadValues(index, shape, compared);
  const readSteps = context.operations.get("read")?.steps ?? [];
  const conditionOf = (name: string) => {
    const steps = readSteps.filter((step) => step.oneOfCalls.includes(name));
    return steps.every((step) => step.when) ? steps[0]?.when : undefined;
  };
  operations.laterReads = (spec.laterReadCalls ?? []).map((name) => {
    if (
      blueprint.provider !== "AWS" ||
      name === read.call.name ||
      !readSteps.some((step) => step.oneOfCalls.includes(name))
    ) {
      unsupported(`laterReadCalls needs other calls of the read than ${name}`);
    }
    const call = callOf(name);
    const sent = sentFields(index, call);
    const later = readShape(call, (path) => path);
    if (
      keys.some((key) => !sent.includes(key)) ||
      later.list !== undefined ||
      pageOf(call) !== undefined
    ) {
      unsupported(
        `${name} must take the full key and return a single resource to be in laterReadCalls`,
      );
    }
    const found = findReadValues(
      index,
      later,
      compared.filter((param) => values.missing.has(param.name)),
    ).at;
    if (!found.size) {
      unsupported(
        `Remove ${name} from laterReadCalls, because it returns no other field that an update changes`,
      );
    }
    const condition = conditionOf(name);
    if (condition && !spec.laterReadEvidence[name]) {
      unsupported(
        `Every read would make ${name}, but the blueprint has a condition for it: "${condition}" Remove ${name} from laterReadCalls, or set laterReadEvidence.${name} to the evidence that it succeeds for every resource that the config can describe`,
      );
    }
    // Deploy polls only the main read.
    const state = ownStates(statesOf(index, later), later).find(
      ({ path, field }) =>
        !path.includes("[") &&
        isState(field) &&
        index.get(field).role === "output" &&
        index.get(field).values?.some(isChanging) &&
        !statesOf(index, shape).some((entry) => entry.field === field),
    );
    if (state && !spec.waitStates) {
      unsupported(
        `${name} returns ${state.field}, which shows that the service is still changing the resource, but deploy can wait only for a state that ${read.call.name} returns. Remove ${name} from laterReadCalls, or set waitStates to the values of a state that ${read.call.name} returns, or to {} if deploy doesn't need to wait`,
      );
    }
    for (const param of found.keys()) values.missing.delete(param);
    return {
      lifecycle: "read",
      call,
      todos: [],
      shape: later,
      values: found,
    };
  });
  for (const entry of spec.sendValues) {
    const { call, path, value } = entry;
    const made = inOrder(operations).find((op) => isValueOf(entry, op));
    const field = fieldOfOption(index, path);
    const own = made
      ? [
          ...includedParts({ blueprint, spec }, made, params).map(
            ([, path]) => path,
          ),
          ...(made === read ? (shape.options ?? []) : []).map(
            (option) => option.path,
          ),
        ]
      : [];
    const problem = !made
      ? "the resource doesn't make the call"
      : field
        ? `it sets ${field} of the resource`
        : own.includes(path)
          ? "codegen decides what to send for it"
          : spec.sendValues.some(
                (other) =>
                  other !== entry &&
                  other.path === path &&
                  isValueOf(other, made),
              )
            ? "it has two values"
            : sentValueProblem(blueprint, made, path, value);
    if (problem) {
      unsupported(
        `sendValues can't set ${path} of ${call}, because ${problem}`,
      );
    }
    // Another call can still leave the option out.
    const isLeftOut = inOrder(operations).some(
      (op) =>
        op.call.sends.some((send) => send.path === path) &&
        !spec.sendValues.some(
          (other) => other.path === path && isValueOf(other, op),
        ),
    );
    if (spec.omitRequests.includes(path) && !isLeftOut) {
      unsupported(
        `Remove ${path} from omitRequests, because sendValues has it`,
      );
    }
  }
  const unneeded = Object.keys(spec.laterReadEvidence).find(
    (name) => !spec.laterReadCalls?.includes(name) || !conditionOf(name),
  );
  if (unneeded) {
    unsupported(
      `Leave out laterReadEvidence.${unneeded}, because laterReadCalls has no such call with a condition`,
    );
  }
  for (const param of params) {
    if (
      spec.fields[param.path]?.writeOnly &&
      !values.missing.delete(param.name) &&
      // Another provider can add its defaults to an object that it returns.
      // Deploy would take them for a change, and update the resource each time.
      !(shared && !param.immutable && values.at.delete(param.name))
    ) {
      unsupported(`${param.path} is not an unreadable mutable input`);
    }
  }
  const unseen = params.find(
    ({ name, clear }) => clear && !values.at.has(name),
  );
  if (unseen) {
    unsupported(
      `${unseen.clear!.name} can't be in updateCalls, because ${read.call.name} doesn't return ${unseen.path}`,
    );
  }
  if (values.missing.size) {
    const listed = [...values.missing].filter((name) =>
      values.inEntries.has(name),
    );
    const others = readSteps
      .flatMap((step) => step.oneOfCalls)
      .filter(
        (name) =>
          name !== read.call.name &&
          !spec.laterReadCalls?.includes(name) &&
          params.some(
            (param) =>
              values.missing.has(param.name) &&
              index
                .call(name)
                .returns.some(
                  (entry) => isMapped(entry) && entry.field === param.path,
                ),
          ),
      );
    const conditional = others.filter(conditionOf);
    const more = `. To read more, add ${others.join(" or ")} to laterReadCalls`;
    const proof = conditional.length
      ? `. The blueprint has a condition for ${conditional.join(" and ")}, so also set ${conditional.map((name) => `laterReadEvidence.${name}`).join(" and ")} to the evidence that the call succeeds for every resource that the config can describe`
      : "";
    unsupported(
      `Read lacks ${[...values.missing].join(", ")}${blueprint.provider === "AWS" && others.length ? more + proof : ""}${listed.length ? `. It returns ${listed.join(" and ")} in the entries of a list, which deploy can't compare. Set writeOnly to true to manage a field without detecting drift` : ""}`,
    );
  }
  for (const path of Object.keys(spec.emptyWhenUnset)) {
    const param = params.find((param) => param.path === path);
    if (
      blueprint.provider !== "AWS" ||
      param?.field.type !== "object" ||
      !param.update
    ) {
      unsupported(
        `Remove ${path} from emptyWhenUnset, which needs an AWS object that an update changes`,
      );
    }
  }
  for (const op of needed) {
    Object.assign(
      op,
      unsetParams(withOmitted, spec, params, operations, op, values.at),
    );
  }
  const isIn = (group: Param[] | undefined, path: string) =>
    group?.some((param) => param.path === path) ?? false;
  const needless = Object.keys(spec.fields).find(
    (path) =>
      spec.fields[path]!.notSentBack &&
      !needed.some(({ loses }) => isIn(loses, path)),
  );
  if (needless) {
    unsupported(
      `Remove notSentBack from fields.${needless}, because no update would send the value back`,
    );
  }
  const limit = Object.keys(spec.fields).find(
    (path) => spec.fields[path]!.refuseLoss,
  );
  if (limit) {
    if (!spec.blueprint.startsWith("cloudflare/")) {
      unsupported(`refuseLoss of fields.${limit} works only for Cloudflare`);
    }
    if (!isIn(params, limit)) {
      unsupported(`refuseLoss of fields.${limit} needs a setting`);
    }
    if (updatesOf(operations).length !== 1) {
      unsupported(`refuseLoss of fields.${limit} needs a single update`);
    }
  }
  for (const [path, { sentBackWith }] of Object.entries(spec.fields)) {
    if (!sentBackWith) continue;
    if (!needed.some(({ keeps }) => isIn(keeps, path))) {
      unsupported(
        `Remove sentBackWith from fields.${path}, because no update sends the value back`,
      );
    }
    if (!params.some((param) => param.path === sentBackWith)) {
      unsupported(
        `sentBackWith of fields.${path} needs a setting, and ${sentBackWith} is none`,
      );
    }
  }
  for (const pair of spec.exclusive) {
    const isSent = pair.some((path) =>
      needed.some(({ keeps }) => isIn(keeps, path)),
    );
    if (!isSent || pair[0] === pair[1] || !pair.every((p) => isIn(params, p))) {
      unsupported(
        `Remove ${pair.join(" and ")} from exclusive, which needs two settings of the resource, one of which an update sends back`,
      );
    }
  }
  for (const path of Object.keys(spec.unordered)) {
    const returned = [
      values.at,
      ...operations.laterReads.map((later) => later.values),
    ];
    const problem = unorderedProblem(index, path, params, (name) =>
      returned.some((read) => read.has(name)),
    );
    if (problem) unsupported(problem);
  }
  // Deploy would lose the resource if the create threw, and would report an input
  // that the service didn't apply as made if it didn't.
  const [failures] = assigned.length
    ? failurePaths(blueprint, create, read)
    : [];
  if (failures) {
    unsupported(
      `${create.call.name} can make the resource and list what it failed for in ${failures}`,
    );
  }
  if (
    spec.deletedWhenSet &&
    (!shape.members.some((entry) => entry.field === spec.deletedWhenSet) ||
      index.get(spec.deletedWhenSet).role !== "output")
  ) {
    unsupported(
      `${spec.deletedWhenSet} is not an output that the read returns`,
    );
  }
  if (
    typeof tags?.target === "string" &&
    !keys.includes(tags.target) &&
    !shape.members.some((entry) => entry.field === tags.target)
  ) {
    unsupported(`Read lacks ${tags.target}, which the tag calls take`);
  }
  if (blueprint.provider === "AWS" || isSharedLayout(context.layout)) {
    shape.waits = waitsOf(context, spec, shape, operations, unsupported);
  }
  const client = clientWriter(
    context,
    inOrder(operations).map((op) => op.call),
  );
  const result = resourceModule(
    {
      ...context,
      client,
      name,
      lookup,
      spec: {
        ...spec,
        omitRequests: spec.omitRequests.filter((path) => !otherPaths.has(path)),
      },
    },
    {
      params,
      operations,
      shape,
      readValues: values.at,
      dependencies: [],
      resourceTodos: [],
    },
  );
  const [left] = result.omitted;
  if (left) {
    const entry = index
      .call(left.call)
      .sends.find((send) => send.path === left.path);
    const canSend =
      blueprint.provider === "AWS" &&
      entry &&
      !isMapped(entry) &&
      "required" in entry &&
      entry.required &&
      /^(boolean|enum|list<enum>)$/.test(entry.type) &&
      !left.path.includes("[") &&
      !fieldOfOption(index, left.path);
    // Such a field might say where the call looks for the resource.
    const isScope =
      blueprint.provider === "AWS" &&
      (left.operation === "read" || left.operation === "delete") &&
      entry &&
      isMapped(entry) &&
      !keyFieldsProblem(
        context,
        { ...spec, keyFields: [...spec.keyFields, entry.field] },
        identity,
        create.call,
        [read.call, ...updates.map((op) => op.call), remove.call],
      );
    const advice = isInUrl(left)
      ? "The call's path needs it"
      : canSend
        ? `${left.call} requires it, so if every resource needs the same value, add it to sendValues`
        : isScope
          ? `If ${left.call} looks in another place without it, add ${entry.field} to keyFields. Otherwise, add ${left.path} to omitRequests`
          : "Only optional fields may be listed in omitRequests";
    unsupported(`Unmapped request field ${left.path}. ${advice}`);
  }
  const [assignedPath] = assigned;
  const returned = create.call.returns
    .filter(isMapped)
    .find((entry) => entry.field === assignedPath);
  return {
    ...result,
    name,
    plan: {
      blueprint,
      index,
      spec,
      name,
      params,
      operations,
      readValues: values.at,
      inList: shape.list !== undefined,
      assignedKey:
        returned && outputPath(blueprint, create.call)(returned.path),
    },
    packageName: paths.packageName,
    path: `src/resources/${paths.folder}/${kebab(name)}.ts`,
  };
}

/**
 * Returns why `blocksDeleteOf` can't have the type, if so. Deploy follows the
 * references in the config, so without one the type would have no effect.
 */
function blockedProblem(
  index: FieldIndex,
  params: Param[],
  type: string,
  /** The blueprints of the type, or undefined if the package lacks the type. */
  blueprints: string[] | undefined,
): string | undefined {
  if (!blueprints) {
    return `blocksDeleteOf has ${type}, which isn't the type of a resource in the package`;
  }
  const refersTo = (path: string) => {
    const { role, references } = index.get(path);
    return (
      role !== "output" &&
      references !== undefined &&
      blueprints.includes(references.resource)
    );
  };
  const configured = params
    .filter((param) => param.propertyType === "param")
    .flatMap(({ path }) => [
      path,
      ...index.paths().filter((inside) => topField(index, inside) === path),
    ]);
  return configured.some(refersTo)
    ? undefined
    : `Remove ${type} from blocksDeleteOf, because the blueprint has no input that refers to it`;
}

/** Whether the call's name says that it creates, and never updates instead. */
function onlyCreates(name: string): boolean {
  return (
    /^(POST |Create[A-Z]|Mutation\.(create[A-Z]|\w+Create$))/.test(name) &&
    !/^Mutation\..*(Or[A-Z]|[uU]psert)/.test(name)
  );
}

/** Returns why the decisions' `keyFields` are wrong or incomplete, if so. */
function keyFieldsProblem(
  { blueprint, index }: Context,
  spec: Decisions,
  identity: string[],
  create: Call,
  /** The calls that read, update and delete the resource. */
  later: Call[],
): string | undefined {
  const created = sentFields(index, create);
  const isFixed = (path: string) =>
    created.includes(path) &&
    index.get(path).role === "input" &&
    !index.get(path).updatedBy?.length;
  for (const path of spec.keyFields) {
    if (blueprint.provider !== "AWS") return "keyFields is only for AWS";
    if (!index.has(path) || index.ancestors(path).length) {
      return `Unknown top-level field ${path} in keyFields`;
    }
    const { role, sensitive, type, updatedBy } = index.get(path);
    if (
      identity.includes(path) ||
      role !== "input" ||
      !created.includes(path) ||
      !later.some((call) => sentFields(index, call).includes(path))
    ) {
      return `Remove ${path} from keyFields, which needs an input outside the key that the create and a later call send`;
    }
    if (sensitive || !/^(string|enum|integer)$/.test(type)) {
      return `${path} can't be a part of the key`;
    }
    // Another value would replace the resource, and a call with it could miss
    // the resource after a change outside deploy.
    if (updatedBy?.length) {
      return `Remove ${path} from keyFields, because ${updatedBy.map(callRefName).join(" and ")} can change it`;
    }
  }
  if (blueprint.provider !== "AWS") return undefined;
  const [read, remove] = [later[0]!, later.at(-1)!];
  const deletes = sentFields(index, remove);
  // Such a call finds the resource by other fields, not inside a parent.
  if (identity.some((path) => !deletes.includes(path))) return undefined;
  for (const path of created) {
    if ([...identity, ...spec.keyFields].includes(path)) continue;
    const takers = later.filter((call) =>
      sentFields(index, call).includes(path),
    );
    const requiring = [read, remove].find(
      (call) =>
        takers.includes(call) && isRequiredBy(index.get(path), call.name),
    );
    if (requiring && isFixed(path)) {
      return `${requiring.name} requires ${path}, which the key lacks. Add ${path} to keyFields`;
    }
    // Without the parent, such as the cluster of an ECS service, the calls look
    // in a default one, and could find another resource or none.
    if (
      index.get(path).references &&
      isFixed(path) &&
      takers.includes(read) &&
      takers.includes(remove)
    ) {
      return `${read.name} and ${remove.name} might look for the resource in another place without ${path}. Add ${path} to keyFields`;
    }
  }
  return undefined;
}

function generatedParams(
  context: Context,
  spec: Decisions,
  create: DraftOperation,
  updates: DraftOperation[],
  tags: TagPlan | undefined,
  unsupported: (reason: string) => never,
) {
  const { index, blueprint, keys } = context;
  const inputs = sentFields(index, create.call);
  const senders = (path: string) =>
    updates.filter((op) => sentFields(index, op.call).includes(path));
  const clears = (field: Field, path: string) =>
    senders(path).some(
      ({ call }) =>
        call.onOmittedFields !== "kept" && !unchangedBy(field, call),
    );
  // An update can require a field that the config leaves out. It then sends the
  // value that clears the field, or is made only when this field changes.
  const alwaysSent = (path: string, call: Call) =>
    spec.fields[path]?.clear !== undefined ||
    (spec.fields[path]?.rejectClear !== undefined &&
      sentFields(index, call).every(
        (other) =>
          other === path || keys.includes(other) || !inputs.includes(other),
      ));
  const steps = context.operations.get("update")?.steps ?? [];
  const updateCalls = blueprint.calls.filter((call) =>
    steps.some((step) => namesCall(step.oneOfCalls, call.name)),
  );
  const params = keyParams(context, inputs);
  for (const path of spec.outputs) {
    if (
      index.get(path).role !== "output" ||
      keys.includes(path) ||
      path.includes(".")
    ) {
      unsupported(`${path} is not a top-level non-key output`);
    }
    const secret = [
      path,
      ...index
        .paths()
        .filter((member) => index.ancestors(member).includes(path)),
    ].find((member) => index.get(member).sensitive);
    if (secret) {
      unsupported(
        `Remove ${path} from outputs, because deploy would write ${secret} to the state`,
      );
    }
  }
  for (const path of index.children("")) {
    if (keys.includes(path)) continue;
    const field = index.get(path);
    if (field.role === "output") {
      if (spec.outputs.includes(path)) {
        params.push({
          path,
          field,
          name: paramName(blueprint, path),
          propertyType: "computed",
          required: false,
          immutable: true,
          declaredImmutable: declaresImmutable(context, field),
          todos: [],
        });
      }
      continue;
    }
    if (spec.tags === false && field === tagsField(blueprint)) {
      if (clears(field, path)) {
        unsupported(`Cannot tell whether an update without ${path} clears it`);
      }
      continue;
    }
    if (tags?.path === path) {
      const needed = senders(path).find(({ call }) =>
        isRequiredBy(field, call.name),
      );
      if (needed) unsupported(`${needed.call.name} requires ${path}`);
      tags.restore = clears(field, path);
      params.push({
        path,
        field,
        name: paramName(blueprint, path),
        propertyType: "param",
        // Deploy can restore only the tags that it knows.
        required: tags.restore,
        immutable: false,
        tags,
        todos: [],
      });
      continue;
    }
    if (!inputs.includes(path)) {
      for (const { call } of senders(path)) {
        const sends = call.sends
          .filter(isMapped)
          .filter((entry) => topField(index, entry.field) === path);
        const whenOmitted = withoutParam(index, call, sends);
        if (
          whenOmitted === "kept" ||
          (whenOmitted === "unrecorded" &&
            sends.every((entry) => spec.omitRequests.includes(entry.path)))
        ) {
          continue;
        }
        unsupported(
          `${path} cannot be set on create${
            whenOmitted === "unrecorded"
              ? `. To leave it out of updates, add ${sends.map((entry) => entry.path).join(", ")} to omitRequests`
              : ""
          }`,
        );
      }
      continue;
    }
    const clear = clearingCall(context, updates, path);
    const changes = updates.filter(
      (op) => op.call !== clear && namesCall(field.updatedBy, op.call.name),
    );
    const choice = spec.fields[path];
    // The blueprint names a call that changes the field, but not where the call
    // takes the value, such as a call that only adds entries. The decisions say
    // what a change does instead.
    const unsent =
      (blueprint.provider === "AWS" || isSharedLayout(context.layout)) &&
      field !== tagsField(blueprint) &&
      field.updatedBy?.some(isOwnCall) &&
      !(
        // The decisions can leave out an update call that sends the field.
        (
          isSharedLayout(context.layout)
            ? updates.map(({ call }) => call)
            : updateCalls
        ).some((call) => sentFields(index, call).includes(path))
      );
    // A call that the resource makes for other fields might clear this one.
    const unsure = unsent
      ? changes.filter(({ call }) => call.onOmittedFields !== "kept")
      : [];
    const clearing = unsure.find(
      ({ call }) => call.onOmittedFields === "removed",
    );
    if (clearing) {
      unsupported(
        `${clearing.call.name} clears ${path}, because the blueprint doesn't say where the call takes it`,
      );
    }
    if (unsent) changes.length = 0;
    const immutable = changes.length === 0;
    // The blueprint can name the call only for a member, or only in its request.
    const inside = [path, ...inputsInside(index, path)];
    const leftOut =
      spec.updateCalls && immutable && !unsent && !field.createOnly
        ? updateCalls.find(
            (call) =>
              !updates.some((op) => op.call === call) &&
              inside.some(
                (member) =>
                  sentFields(index, call).includes(member) ||
                  namesCall(index.get(member).updatedBy, call.name),
              ),
          )
        : undefined;
    if (leftOut && !field.updatedBy?.some(isOwnCall)) {
      unsupported(
        `updateCalls leaves out ${leftOut.name}, which can change ${path}, so a change would replace the resource`,
      );
    }
    if (
      changes.some((op) => !senders(path).includes(op)) ||
      senders(path).some(
        (op) =>
          !changes.includes(op) &&
          !unchangedBy(field, op.call) &&
          !repeats(blueprint, field, op.call, choice),
      ) ||
      (immutable &&
        !unsent &&
        field.updatedBy?.length &&
        (field === tagsField(blueprint) ||
          ((updates.length ||
            spec.updateCalls ||
            blueprint.provider === "AWS") &&
            field.updatedBy.some(isOwnCall))))
    ) {
      unsupported(
        `Cannot determine how to update ${path}${
          immutable && field.updatedBy?.length
            ? `. ${field.updatedBy.map(callRefName).join(" and ")} can change it`
            : immutable && !isUpdated(field) && blueprint.provider !== "AWS"
              ? `. ${senders(path)[0]!.call.name} sends it, but the blueprint doesn't say that it changes it. In fields.${path}, set replace to true to replace the resource after a change, or rejectReplace to a message that refuses the change`
              : ""
        }`,
      );
    }
    const others = unsent
      ? field.updatedBy!
      : immutable
        ? otherUpdates(index, path)
        : [];
    const resent = immutable
      ? senders(path).find(
          ({ call }) =>
            !unchangedBy(field, call) && !repeats(blueprint, field, call),
        )
      : undefined;
    if (
      choice?.replace &&
      ((!others.length && !resent) || choice.rejectReplace)
    ) {
      unsupported(`Leave out replace for ${path}`);
    }
    if (others.length && !choice?.replace && !choice?.rejectReplace) {
      unsupported(
        `Only ${others.map(callRefName).join(" and ")} can change ${path}, so a change would replace the resource. In fields.${path}, set replace to true to accept that, or rejectReplace to a message that refuses the change${unsure.length ? `. First check that ${unsure.map(({ call }) => call.name).join(" and ")} keeps ${path} when a request leaves it out` : ""}`,
      );
    }
    if (changes.length > 1) {
      unsupported(
        `${changes.map((op) => op.call.name).join(" and ")} both change ${path}`,
      );
    }
    const member = memberProblem(
      index,
      path,
      create.call,
      (changes[0] ?? resent)?.call,
      spec.documents,
    );
    if (member) unsupported(member);
    const sender = senders(path).find(({ call }) => !unchangedBy(field, call));
    const lost = sender && entriesMadeAgain(index, path, create.call);
    if (lost) {
      unsupported(
        `The config can't give the ID of an entry of ${lost}, so ${sender!.call.name} might make the entries again with new IDs`,
      );
    }
    if (immutable && field === tagsField(blueprint) && !field.createOnly) {
      unsupported(
        `The blueprint has no call that changes ${path}, so a changed tag would replace the resource. Set tags to false to leave them out`,
      );
    }
    const overwriting = updates.find((op) =>
      overwrites(index, op.call, create.call, path),
    );
    if (overwriting) {
      unsupported(
        `${overwriting.call.name} sends other fields inside ${path} without the rest of its value, so it might overwrite ${path}`,
      );
    }
    const partial =
      changes[0] && changesPart(index, path, create.call, changes[0].call);
    if (partial) unsupported(partial);
    params.push({
      path,
      field,
      name: paramName(blueprint, path),
      propertyType: "param",
      required:
        isRequiredBy(field, create.call.name) ||
        updates.some(
          (op) =>
            isRequiredBy(field, op.call.name) &&
            !(changes.includes(op) && alwaysSent(path, op.call)),
        ),
      immutable,
      update: changes[0],
      clear,
      todos: [],
    });
  }
  for (const param of params.filter(({ clear }) => clear)) {
    const problem = clearProblem(context, param, params);
    if (problem) unsupported(problem);
  }
  for (const path of Object.keys(spec.fields)) {
    if (!params.some((param) => param.path === path)) {
      unsupported(`Unknown field ${path}`);
    }
  }
  const [update] = updates;
  if (!update || spec.updateCalls) return params;
  const when = context.operations
    .get("update")!
    .steps.find((step) => namesCall(step.oneOfCalls, update.call.name))!.when;
  const changed = params.filter((param) => param.update);
  if (!changed.length) return params;
  if (
    when &&
    (changed.length !== 1 || when !== `${changed[0]!.path} changes`)
  ) {
    unsupported(
      `Conditional update when ${when}. If a change of a field that ${update.call.name} changes is the only condition, set updateCalls to ["${update.call.name}"]`,
    );
  }
  return params;
}

/**
 * Returns the call of the updates that removes the value of an AWS field, such as
 * `DeleteRolePermissionsBoundary`, if the blueprint says that it does and another
 * update sets the value.
 */
function clearingCall(
  { blueprint, index }: Context,
  updates: DraftOperation[],
  path: string,
): Call | undefined {
  const field = index.get(path);
  if (
    blueprint.provider !== "AWS" ||
    field === tagsField(blueprint) ||
    !field.clearRequest?.removes ||
    !updates.some((op) => sentFields(index, op.call).includes(path))
  ) {
    return undefined;
  }
  return updates.find(
    ({ call }) =>
      namesCall(field.clearedBy, call.name) &&
      !sentFields(index, call).includes(path),
  )?.call;
}

/** Returns why deploy can't make the call that removes the value, if so. */
function clearProblem(
  context: Context,
  { path, field, clear, update, required }: Param,
  params: Param[],
): string | undefined {
  const { blueprint, index, keys } = context;
  const { name, sends, returns } = clear!;
  const step = context.operations
    .get("update")!
    .steps.find((step) => step.oneOfCalls.includes(name));
  if (required) {
    return `Leave ${name} out of updateCalls, because the config always has ${path}`;
  }
  // Otherwise a read would hide that someone removed the value.
  if (!field.readWhenNeverSet?.omitted) {
    return `The blueprint doesn't say that a read leaves out ${path} when it isn't set, so ${name} can't be in updateCalls`;
  }
  if (
    !update ||
    params.some((param) => param.path !== path && param.update === update) ||
    step?.poll ||
    sends.some((entry) => !isMapped(entry) || !keys.includes(entry.field)) ||
    returns.some((entry) => FAILURES.test(entry.path.split("[]")[0]!)) ||
    blueprint.fields.some(
      (one) =>
        one.name !== path &&
        [one.updatedBy, one.clearedBy].some((calls) => namesCall(calls, name)),
    )
  ) {
    return `${name} must take only the key and change only ${path} to be in updateCalls`;
  }
  return undefined;
}

/**
 * Returns why a resource can't take an object whole, if so. The create and the
 * update get the same object. The AWS client drops a member that the call
 * doesn't have, and Cloudflare can ignore one, so a configured value would be
 * lost without an error.
 */
function memberProblem(
  index: FieldIndex,
  path: string,
  create: Call,
  update: Call | undefined,
  documents: Decisions["documents"],
): string | undefined {
  const unknown = [path, ...inputsInside(index, path)].filter(
    (member) => isInputDocument(index, member) && !documents[member],
  );
  const advice = unknown.length
    ? `. If the service accepts any JSON in ${unknown.join(", ")}, set documents to the evidence for each path`
    : "";
  if (unknown.includes(path)) {
    return `The blueprint doesn't give the shape of ${path}${advice}`;
  }
  const calls = update ? [create, update] : [create];
  const requiring = (path: string) =>
    calls.find((call) => isRequiredBy(index.get(path), call.name));
  let omit: string[] = [];
  const leaveOut = (path: string) => {
    omit = omit.filter((other) => !index.ancestors(other).includes(path));
    omit.push(path);
  };
  let first: string | undefined;
  for (const member of inputsInside(index, path)) {
    const problem = refusedMember(index, member, create, update, documents);
    const inside = [member, ...index.ancestors(member)];
    if (!problem || inside.some((path) => omit.includes(path))) continue;
    const optional = inside.find((path) => !requiring(path));
    if (!optional)
      return `${problem}, but ${requiring(member)!.name} requires it${advice}`;
    first ??= problem;
    leaveOut(optional);
  }
  // An object without a member left is left out itself.
  for (;;) {
    const empty = emptiedObject(index, omit);
    if (!empty) break;
    const optional = [empty, ...index.ancestors(empty)].find(
      (path) => !requiring(path),
    );
    if (!optional)
      return `${first}, but ${requiring(empty)!.name} requires ${empty}${advice}`;
    leaveOut(optional);
  }
  return (
    first &&
    `${first}. To leave out what the resource can't manage, add ${omit.join(", ")} to omitFields${advice}`
  );
}

/**
 * Whether an update sends another field inside a value that only the create
 * sends, such as `description` at `metadata.description`, where the create sends
 * the field `metadata`.
 */
function overwrites(
  index: FieldIndex,
  update: Call,
  create: Call,
  path: string,
): boolean {
  if (update === create || sentFields(index, update).includes(path)) {
    return false;
  }
  const places = create.sends
    .filter(isMapped)
    .filter((entry) => entry.field === path)
    .map((entry) => entry.path);
  return update.sends.some(
    (entry) =>
      isMapped(entry) &&
      places.some((place) => entry.path.startsWith(`${place}.`)),
  );
}

/**
 * Returns a list in a Cloudflare field whose entries an update might make again,
 * if any. Cloudflare takes an entry without its ID for a new one, and other
 * resources can use the old ID. An entry that must refer to another resource has
 * that reference to identify it.
 */
function entriesMadeAgain(
  index: FieldIndex,
  path: string,
  create: Call,
): string | undefined {
  const { provider, id } = index.blueprint;
  if (provider !== "Cloudflare") return undefined;
  // An entry can also have the ID of the resource itself, such as `profile_id`.
  const own = id.split(/[/-]/).at(-1)!;
  const isOwnId = (name: string) =>
    /^(id|uid|uuid)$|(_|[a-z](?=I))(id|uid|uuid)$/i.test(name) &&
    !new RegExp(`^(${own}|account|zone)_?id$`, "i").test(name);
  return [
    path,
    ...index.paths().filter((inside) => index.ancestors(inside).includes(path)),
  ].find((list) => {
    const field = index.get(list);
    if (field.role === "output" || !field.fields) return false;
    if (!parseType(field.type).collections.includes("list")) return false;
    const members = index
      .children(index.container(list))
      .map((member) => index.get(member));
    return (
      members.some(({ name, role }) => role === "output" && isOwnId(name)) &&
      !members.some(
        (member) => member.references && isRequiredBy(member, create.name),
      )
    );
  });
}

/**
 * Returns the paths, inside a Cloudflare object, of the secrets that the config
 * gives and a read takes from there. A secret in an entry of a list isn't one,
 * because the read can't tell which entry of the config it belongs to.
 */
function secretsInside(index: FieldIndex, path: string): string[] {
  if (
    index.blueprint.provider !== "Cloudflare" ||
    index.get(path).type !== "object"
  ) {
    return [];
  }
  return inputsInside(index, path)
    .filter((member) => {
      const { sensitive, type } = index.get(member);
      return (
        sensitive &&
        !member.includes("[]") &&
        (type === "string" || type === "map<string, string>")
      );
    })
    .map((member) => member.slice(path.length + 1));
}

/**
 * Returns the secrets inside an object of a provider with a package of its own.
 * The read must not return the object, because the secrets would be in it.
 */
function unreadSecrets(index: FieldIndex, path: string): string[] {
  if (!isSharedProvider(index.blueprint)) return [];
  const secrets = inputsInside(index, path).filter(
    (member) => index.get(member).sensitive,
  );
  return secrets.filter(
    (member) =>
      !index.ancestors(member).some((outer) => secrets.includes(outer)),
  );
}

/** Returns where the schema finds a secret inside a field. */
function sensitivePath(index: FieldIndex, path: string, member: string) {
  const inside = member.slice(path.length).replaceAll("[]", ".*");
  const { collections } = parseType(index.get(member).type);
  const names = inside.split(".").filter(Boolean);
  return [...names, ...collections.map(() => "*")];
}

/** Returns the `sensitive` of an object's schema item, which hides its secrets. */
function hiddenSecrets(secrets: string[]): string {
  // The schema takes one path, so several secrets hide the whole object.
  return secrets.length === 1
    ? `sensitive: { path: ${JSON.stringify(secrets[0]!.split("."))} }`
    : "sensitive: true";
}

/**
 * Returns why deploy can't compare a list without its order, if so. An entry of
 * another list has no fixed place, so a list inside it has no counterpart in the
 * config.
 */
function unorderedProblem(
  index: FieldIndex,
  path: string,
  params: Param[],
  isRead: (name: string) => boolean,
): string | undefined {
  const isList =
    index.blueprint.provider === "AWS" &&
    index.has(path) &&
    index.get(path).role === "input" &&
    parseType(index.get(path).type).collections[0] === "list" &&
    index.ancestors(path).every((other) => index.get(other).type === "object");
  if (!isList) {
    return `Remove ${path} from unordered, which needs an AWS input that is a list and isn't inside another list or a map`;
  }
  const param = params.find((param) => param.path === topField(index, path));
  if (!param || param.tags || param.immutable || !isRead(param.name)) {
    return `Remove ${path} from unordered, because deploy doesn't compare it with a read`;
  }
  return undefined;
}

/** Returns an object that has no input left without the fields, if any. */
function emptiedObject(
  index: FieldIndex,
  omitted: string[],
): string | undefined {
  return omitted
    .flatMap((path) => index.ancestors(path).slice(0, 1))
    .find((parent) =>
      index
        .children(index.container(parent))
        .every(
          (path) => index.get(path).role === "output" || omitted.includes(path),
        ),
    );
}

/**
 * Whether a field is JSON that an AWS request sends. Most of these have a shape
 * in the AWS client, which drops a mistyped member without an error. The
 * Cloudflare client sends any JSON as it is.
 */
function isInputDocument(index: FieldIndex, path: string): boolean {
  const { role, type } = index.get(path);
  return (
    index.blueprint.provider === "AWS" &&
    role === "input" &&
    parseType(type).item === "json"
  );
}

function inputsInside(index: FieldIndex, path: string): string[] {
  return index
    .paths()
    .filter(
      (member) =>
        index.ancestors(member).includes(path) &&
        index.get(member).role === "input",
    );
}

/** Returns why the calls can't manage a member of an object, if so. */
function refusedMember(
  index: FieldIndex,
  member: string,
  create: Call,
  update: Call | undefined,
  documents: Decisions["documents"],
): string | undefined {
  const {
    acceptedBy,
    cannotClear,
    createOnly,
    neverReturned,
    sensitive,
    updatedBy,
  } = index.get(member);
  // The read takes such a secret from the config, and the schema hides it.
  const top = topField(index, member);
  const isManaged = secretsInside(index, top).includes(
    member.slice(top.length + 1),
  );
  const isHidden = [member, ...index.ancestors(member)].some((part) =>
    unreadSecrets(index, top).includes(part),
  );
  if (sensitive && !isManaged && !isHidden) {
    return `Deploy can't protect ${member}, a secret inside an object`;
  }
  for (const call of update ? [create, update] : [create]) {
    if (acceptedBy && !namesCall(acceptedBy, call.name)) {
      return `${call.name} does not accept ${member}`;
    }
    if (unsentMembers(index, call, topField(index, member)).includes(member)) {
      return `${call.name} does not send ${member}`;
    }
  }
  if (isInputDocument(index, member) && !documents[member]) {
    return `The blueprint doesn't give the shape of ${member}`;
  }
  if (!update) return undefined;
  if (createOnly || (updatedBy?.length && !namesCall(updatedBy, update.name))) {
    return `${update.name} does not change ${member}`;
  }
  // The config could remove the member, and the service would keep it.
  const isAlwaysSent = [create, update].some((call) =>
    isRequiredBy(index.get(member), call.name),
  );
  if (cannotClear && !isAlwaysSent) {
    return `No call removes ${member} once it is set`;
  }
  // Deploy compares the whole object, so it would update it every time.
  if (neverReturned && !isManaged) {
    return `The service never returns ${member}, so every deploy would update ${topField(index, member)}`;
  }
  return undefined;
}

/** Returns the members that a call leaves out of an object that it sends. */
function unsentMembers(index: FieldIndex, { name }: Call, top: string) {
  const sent = index
    .call(name)
    .sends.filter(isMapped)
    .map((entry) => entry.field)
    .filter((path) => topField(index, path) === top);
  if (!sent.length) return [];
  return inputsInside(index, top).filter(
    (member) =>
      ![member, ...index.ancestors(member)].some((path) =>
        sent.includes(path),
      ) && !sent.some((path) => index.ancestors(path).includes(member)),
  );
}

/**
 * Returns whether a request can hold the value of the field. The call takes the
 * value whole, or takes each of its members at another place. Cloudflare can take
 * members at any depth, but a list inside the object must be sent whole.
 */
function sendsMembers(index: FieldIndex, call: Call, path: string): boolean {
  const sent = call.sends
    .filter(isMapped)
    .filter((entry) => topField(index, entry.field) === path);
  const members = sent.filter((entry) => entry.field !== path);
  const place =
    index.blueprint.provider === "AWS" ? /^(\[\])?\.[^.[]+$/ : /^\.[^[]+$/;
  return (
    members.length === 0 ||
    (members.length === sent.length &&
      members.every((entry) => place.test(entry.field.slice(path.length))))
  );
}

/**
 * Returns the members of a field that an update might keep when the config no
 * longer has them: an optional member that the update sends one by one, and a
 * member that it sends as a list of values, such as `SubnetIds[]`. Also a list
 * or a map that a POST might add to. `kept` has those that the blueprint says it
 * keeps.
 */
function keepableMembers(
  index: FieldIndex,
  path: string,
  create: Call,
  { name }: Call,
  isWriteOnly: boolean,
) {
  const call = index.call(name);
  const sends = withoutRepeatedSends(index, call)
    .sends.filter(isMapped)
    .filter((entry) => topField(index, entry.field) === path);
  const mightGrow =
    isSharedProvider(index.blueprint) &&
    name !== create.name &&
    name.startsWith("POST ")
      ? [path, ...inputsInside(index, path)].filter(
          (member) =>
            /^((list|map|set)<|json$)/.test(index.get(member).type) &&
            index.get(member).onOmittedEntries?.entries !== "removed",
        )
      : [];
  if (sends.some((entry) => entry.field === path)) {
    const unseen = unseenMembers(index, path, [create.name, name], isWriteOnly);
    return {
      members: [...new Set([...unseen, ...mightGrow])],
      mightGrow,
      kept: [],
    };
  }
  const listed = sends
    .filter((entry) => entry.path.endsWith("[]") && entry.field.includes("[]."))
    .map((entry) => entry.field);
  const optional =
    call.onOmittedFields === "removed"
      ? []
      : inputsInside(index, path).filter(
          (member) =>
            !isRequiredBy(index.get(member), name) && !listed.includes(member),
        );
  const replacesList = index.get(path).onOmittedEntries?.entries === "removed";
  return {
    members: [
      ...new Set([...optional, ...(replacesList ? [] : listed), ...mightGrow]),
    ],
    mightGrow,
    // `onOmittedFields` is only about the fields of the request itself.
    kept:
      call.onOmittedFields === "kept"
        ? optional.filter((member) =>
            sends.some(
              (entry) => entry.field === member && !entry.path.includes("."),
            ),
          )
        : [],
  };
}

/**
 * Returns the optional members of a Cloudflare object, sent whole, whose value
 * deploy never reads: the secrets, or all of them if the object is write-only.
 * Nobody would notice that an update keeps one that the config no longer has.
 * Not even a PUT proves that it removes a member inside a field.
 */
function unseenMembers(
  index: FieldIndex,
  path: string,
  calls: string[],
  isWriteOnly: boolean,
): string[] {
  if (index.blueprint.provider === "AWS" || index.get(path).type !== "object") {
    return [];
  }
  const isOptional = (member: string) =>
    !calls.some((call) => isRequiredBy(index.get(member), call));
  const secrets = secretsInside(index, path).map((name) => `${path}.${name}`);
  return (isWriteOnly ? inputsInside(index, path) : secrets).filter(
    (member) =>
      !member.includes("[]") &&
      [member, ...index.ancestors(member)].some(
        (part) => part !== path && isOptional(part),
      ),
  );
}

type Lookup = NonNullable<Blueprint["identity"]["lookups"]>[number];

/**
 * Whether the config can give an AWS resource a value of the fields that no
 * other resource has at the same time.
 */
function isUniqueName(blueprint: Blueprint, lookup: Lookup): boolean {
  return (
    blueprint.provider === "AWS" &&
    lookup.unique === true &&
    !lookup.conflicts?.length &&
    lookup.fields.every(
      (path) =>
        blueprint.fields.find((field) => field.name === path)?.role === "input",
    )
  );
}

/**
 * Returns the blueprint with other fields as the key, which also identify the
 * resource. A service can give a resource an ID that its calls don't take, such
 * as the `UserId` of an IAM user, whose calls take the `UserName`.
 */
function withKey(blueprint: Blueprint, key: string[] | undefined): Blueprint {
  if (!key) return blueprint;
  const { identity } = blueprint;
  const same = (fields: string[]) =>
    fields.length === key.length && fields.every((path) => key.includes(path));
  const lookup = identity.lookups?.find(({ fields }) => same(fields));
  if (!lookup || !isUniqueName(blueprint, lookup)) {
    throw new Error(
      `${blueprint.id}: The blueprint doesn't say that the config can set a unique ${key.join(" and ")}.`,
    );
  }
  return { ...blueprint, identity: { ...identity, fields: lookup.fields } };
}

/**
 * Returns the values that might be a secret, but that the blueprint doesn't mark
 * as sensitive. Deploy would write them to the state as text.
 */
function possibleSecrets(
  index: FieldIndex,
  keys: string[],
  spec: Decisions,
): string[] {
  // Deploy also stores the key and these outputs.
  const stored = [...keys, ...spec.outputs];
  const isMarked = (path: string) => Boolean(index.get(path).sensitive);
  const typeOf = (path: string) => parseType(index.get(path).type).item;
  const paths = index
    .paths()
    .filter(
      (path) =>
        (index.get(path).role === "input" ||
          stored.includes(topField(index, path))) &&
        ![path, ...index.ancestors(path)].some(isMarked),
    );
  const named = paths.filter((path) => {
    const { description = "", name, references } = index.get(path);
    return (
      !references &&
      /^(string|binary)$/.test(typeOf(path)) &&
      SECRET_NAME.test(name) &&
      // `AdminSecret` can be the ARN of a secret. A password never is.
      (/(password|passphrase)$/i.test(name) ||
        !/\b(ARN|Amazon Resource Name)\b/i.test(description))
    );
  });
  // A member without a known shape can repeat the secrets next to it, such as
  // the steps inside a step of an ARC plan.
  const tops = new Set(
    index
      .paths()
      .filter(
        (path) => isMarked(path) || named.includes(path) || spec.secrets[path],
      )
      .filter((path) => index.ancestors(path).length)
      .map((path) => topField(index, path)),
  );
  const shapeless = paths.filter(
    (path) =>
      typeOf(path) === "json" &&
      index.ancestors(path).length > 0 &&
      tops.has(topField(index, path)),
  );
  // Only the create of another provider might return a secret, so it must not
  // get lost. A needless question does less harm than a lost secret.
  const answers = createAnswers(index.blueprint)
    .filter(isMapped)
    .map((entry) => entry.field);
  const returned = index
    .paths()
    .filter(
      (path) =>
        index.get(path).role === "output" &&
        !index.get(path).fields?.length &&
        [path, ...index.ancestors(path)].some((part) =>
          answers.includes(part),
        ) &&
        ![path, ...index.ancestors(path)].some(isMarked) &&
        mightBeSecret(path, index.get(path).description),
    );
  return [...new Set([...named, ...shapeless, ...returned])];
}

const SECRET_NAME =
  /(password|passphrase|secret|(private|api|secret|shared|access|restricted|application|(?<!meta)data)_?key|(access|auth|authorization|bearer|refresh|api|jwt)_?token|^token|authorization_?code|credentials?(_?map)?)$/i;

/** Whether a name on the path or the description speaks of a secret. */
function mightBeSecret(path: string, description = ""): boolean {
  return (
    path
      .replace(/\[\]/g, "")
      .split(".")
      .some(
        (name) =>
          SECRET_NAME.test(name) ||
          /secret|passw|passphrase|token|credential|private|connection_?(uri|url|string)|^key$|(?<!public)_?key$/i.test(
            name,
          ),
      ) ||
    /\b(secret|password|passphrase|credentials?|(private|access|api) key)\b/i.test(
      description,
    )
  );
}

/** Returns what the create calls return, for a provider on the shared path. */
function createAnswers(blueprint: Blueprint): Call["returns"] {
  if (!isSharedProvider(blueprint)) return [];
  const steps = blueprint.operations
    .filter(({ name }) => name === "create")
    .flatMap(({ steps }) => steps);
  return blueprint.calls
    .filter(({ name }) =>
      steps.some(({ oneOfCalls }) => namesCall(oneOfCalls, name)),
    )
    .flatMap(({ returns }) => returns);
}

/** Returns the blueprint with the secrets that the decisions mark. */
function withSecrets(
  blueprint: Blueprint,
  keys: string[],
  spec: Decisions,
): Blueprint {
  const copy = structuredClone(blueprint);
  const index = new FieldIndex(copy);
  const refuse = (reason: string): never => {
    throw new Error(`${blueprint.id}: ${reason}.`);
  };
  const possible = possibleSecrets(index, keys, spec);
  const isLeftOut = (path: string) =>
    [path, ...index.ancestors(path)].some((part) =>
      spec.omitFields.includes(part),
    );
  const unmapped = createAnswers(blueprint)
    .filter((entry) => !isMapped(entry))
    .filter(({ path, text }) => mightBeSecret(path, text))
    .map(({ path }) => path);
  const lost = unmapped.filter((path) => spec.secrets[path] !== false);
  if (lost.length) {
    refuse(
      `The create returns ${lost.join(", ")}, which might be a secret and isn't a field of the blueprint, so the resource would lose it. In secrets, set each path to false if the resource can do without it`,
    );
  }
  for (const [path, isSecret] of Object.entries(spec.secrets)) {
    if (unmapped.includes(path)) continue;
    if (!index.has(path)) refuse(`Unknown field ${path} in secrets`);
    if (index.get(path).sensitive) {
      refuse(
        `Leave ${path} out of secrets, because the blueprint marks it as sensitive`,
      );
    }
    if (!isSecret && !possible.includes(path)) {
      refuse(
        `Leave ${path} out of secrets, because codegen doesn't ask for it`,
      );
    }
  }
  const isAnswered = (path: string) =>
    spec.secrets[path] !== undefined ||
    index.ancestors(path).some((part) => spec.secrets[part]);
  const open = possible.filter((path) => !isAnswered(path) && !isLeftOut(path));
  if (open.length) {
    refuse(
      `${open.join(", ")} might be a secret, but the blueprint doesn't mark it as sensitive. In secrets, set each path to true, or to false if its value never is or contains a secret`,
    );
  }
  for (const path of index.paths()) {
    if (
      spec.secrets[path] ||
      (possible.includes(path) &&
        spec.secrets[path] === undefined &&
        isLeftOut(path))
    ) {
      index.get(path).sensitive = true;
    }
  }
  return copy;
}

/**
 * Returns the blueprint with the fields as outputs, which no request sends. A
 * read leaves out an output inside an input.
 */
function withoutFields(blueprint: Blueprint, omitted: string[]): Blueprint {
  if (!omitted.length) return blueprint;
  const copy = structuredClone(blueprint);
  const index = new FieldIndex(copy);
  for (const path of omitted) {
    if (!index.has(path)) {
      throw new Error(`${blueprint.id}: Unknown field ${path} in omitFields.`);
    }
    const field = index.get(path);
    const { name } = field;
    for (const key of Object.keys(field)) delete field[key as keyof Field];
    Object.assign(field, { name, type: "json", role: "output", notes: [] });
  }
  const isLeftOut = (path: string) =>
    [path, ...index.ancestors(path)].some((part) => omitted.includes(part));
  for (const call of copy.calls) {
    call.sends = call.sends.filter(
      (entry) => !isMapped(entry) || !isLeftOut(entry.field),
    );
    call.returns = call.returns.filter(
      (entry) => !isMapped(entry) || !isLeftOut(entry.field),
    );
  }
  return copy;
}

/** Checks that the decisions leave out only what the resource can't manage. */
function checkOmittedFields(
  /** Of the blueprint with these fields. */
  index: FieldIndex,
  { documents, omitEvidence, omitFields: omitted }: Decisions,
  create: Call,
  updates: Call[],
  unsupported: (reason: string) => never,
) {
  const shared = isSharedLayout(
    layoutOf(index.blueprint.provider.toLowerCase()),
  );
  for (const path of omitted) {
    const top = topField(index, path);
    const { role, sensitive, updatedBy } = index.get(top);
    const update = updates.find((call) => namesCall(updatedBy, call.name));
    const resets = updates.find(
      (call) =>
        call.onOmittedFields !== "kept" &&
        !omitEvidence[path] &&
        sentFields(index, index.call(call.name)).includes(path),
    );
    // Another resource can manage a whole field, such as a network policy.
    // A resource can also do without a secret that the create returns.
    const managedElsewhere =
      shared &&
      index.ancestors(path).length === 0 &&
      (role === "input" || Boolean(sensitive)) &&
      !resets;
    const refused = [path, ...inputsInside(index, path)].some(
      (member) =>
        index.ancestors(member).length > 0 &&
        // A secret can be left out if the update might keep it.
        (index.get(member).sensitive ||
          refusedMember(index, member, create, update, documents)),
    );
    if (shared && resets) {
      unsupported(
        `${resets.name} might reset ${path}, so omitFields can't have it. If nothing can get lost, set omitEvidence.${path} to the evidence`,
      );
    }
    if (!refused && !managedElsewhere) {
      unsupported(
        `omitFields is only for what a resource can't manage. Remove ${path}`,
      );
    }
    const requiring = [create, ...(update ? [update] : [])].find((call) =>
      isRequiredBy(index.get(path), call.name),
    );
    if (requiring) {
      unsupported(
        `${requiring.name} requires ${path}, so omitFields can't have it`,
      );
    }
  }
  const empty = emptiedObject(index, omitted);
  if (empty) unsupported(`omitFields leaves no member in ${empty}`);
}

/**
 * Makes the updates send back the fields in `sendBack`, which the resource
 * leaves out. Refuses a field that the read returns in another form than the
 * update takes, because the service could then lose a part of it.
 */
function addSentBack(
  index: FieldIndex,
  { omitFields: omitted, sendBack, sendValues }: Decisions,
  read: Call,
  { list }: ReadShape,
  updates: DraftOperation[],
  unsupported: (reason: string) => never,
) {
  const entriesOf = (entries: Call["sends"] | Call["returns"], path: string) =>
    entries.filter(
      (entry) => isMapped(entry) && topField(index, entry.field) === path,
    );
  for (const path of Object.keys(sendBack)) {
    if (index.blueprint.provider !== "AWS") {
      unsupported("sendBack is only for AWS resources");
    }
    if (!omitted.includes(path) || path !== topField(index, path)) {
      unsupported(`sendBack.${path} needs the whole field in omitFields`);
    }
    const field = index.get(path);
    const hidden = [path, ...membersInside(index, path)].find((member) => {
      const { neverReturned, returnedBy } = index.get(member);
      return neverReturned || !namesCall(returnedBy, read.name);
    });
    if (hidden) {
      unsupported(
        `${read.name} doesn't return ${hidden}, so sendBack can't have ${path}`,
      );
    }
    // The update would take a value that the read wasn't asked for as missing,
    // and remove it.
    const option = unaskedOption(index, read, path, sendValues);
    if (option) {
      unsupported(
        `${read.name} might return ${path} only with ${option}. Set it in sendValues, so that the update doesn't send back less than there is`,
      );
    }
    const prefix = list ? `${list}[].` : "";
    const returned = entriesOf(index.call(read.name).returns, path);
    const at = returned[0]?.path.startsWith(prefix)
      ? returned[0].path.slice(prefix.length)
      : undefined;
    const takers = updates.filter(
      ({ call }) => entriesOf(index.call(call.name).sends, path).length,
    );
    if (!takers.length) {
      unsupported(`No update takes ${path}. Leave out sendBack.${path}`);
    }
    for (const update of takers) {
      const sent = entriesOf(index.call(update.call.name).sends, path);
      const isWhole = (entries: typeof sent | typeof returned) =>
        entries.length === 1 &&
        isMapped(entries[0]!) &&
        entries[0].field === path;
      if (
        [returned, sent].some((entries) =>
          /[[\]]/.test(
            (entries[0]?.path ?? "").slice(
              entries === returned ? prefix.length : 0,
            ),
          ),
        )
      ) {
        unsupported(
          `${path} is inside a list of ${read.name} or ${update.call.name}, so sendBack can't have it. Write the resource by hand`,
        );
      }
      const fixed = membersInside(index, path).find(
        (member) => !namesCall(index.get(member).updatedBy, update.call.name),
      );
      if (!isWhole(returned) || !isWhole(sent) || !at || fixed) {
        unsupported(
          `${read.name} returns ${path} in another form than ${update.call.name} takes, so sendBack can't have it. Write the resource by hand`,
        );
      }
      const value = `output.${at!.replace(/\./g, "?.")}`;
      (update.sendsBack ??= []).push({
        value,
        // A call can refuse an empty list.
        sent: field.type.startsWith("list")
          ? `${value}?.length ? ${value} : undefined`
          : value,
        path: sent[0]!.path,
      });
    }
  }
}

/**
 * Returns the params that a config can leave out without an effect in the plan,
 * and whose value the update removes, or might remove, when its request leaves
 * them out. The update sends back those in `keeps`. It can't do that for those
 * in `loses`, because a part of the value is a secret, or isn't read or kept.
 */
function unsetParams(
  index: FieldIndex,
  spec: Decisions,
  params: Param[],
  { read, laterReads = [] }: Operations,
  update: DraftOperation,
  readValues: Map<string, string>,
): { keeps: Param[]; loses: Param[] } {
  const { call } = update;
  if (call.onOmittedFields === "kept") {
    return { keeps: [], loses: [] };
  }
  const sent = sentFields(index, index.call(call.name));
  const atRisk = params.filter(
    (param) =>
      param.propertyType === "param" &&
      param.update === update &&
      !param.role &&
      !param.required &&
      !param.tags &&
      // Another call removes the value.
      !param.clear &&
      // Deploy compares an unset param with its default, and resets it.
      spec.fields[param.path]?.default === undefined &&
      sent.includes(param.path) &&
      !unchangedBy(param.field, call),
  );
  const isKept = ({ path, name }: Param) => {
    const reader = readValues.has(name)
      ? read
      : laterReads.find((later) => later.values.has(name));
    if (!reader || spec.fields[path]?.notSentBack) return false;
    const members = [path, ...membersInside(index, path)];
    return (
      // The read strips these, so the update would send back a value that
      // lacks them.
      !members.some(
        (member) =>
          spec.omitFields.includes(member) &&
          index.get(member).role !== "output" &&
          takesMember(index, call, member),
      ) &&
      members.every((member) => {
        const { role, sensitive, neverReturned, returnedBy } =
          index.get(member);
        if (sensitive) return false;
        if (role === "output") return true;
        return !neverReturned && namesCall(returnedBy, reader.call.name);
      }) &&
      !unaskedOption(index, reader.call, path, spec.sendValues)
    );
  };
  return {
    keeps: atRisk.filter(isKept),
    loses: atRisk.filter((param) => !isKept(param)),
  };
}

/**
 * Returns whether a call takes a member of a field. It does if it sends the
 * member, a part of it, or an object around it.
 */
function takesMember(index: FieldIndex, call: Call, member: string): boolean {
  const related = [
    member,
    ...membersInside(index, member),
    ...index.ancestors(member),
  ];
  return index
    .call(call.name)
    .sends.filter(isMapped)
    .some(({ field }) => related.includes(field));
}

/**
 * Returns the option of a read without which its answer might lack the field,
 * if the read doesn't send that option.
 */
function unaskedOption(
  index: FieldIndex,
  read: Call,
  path: string,
  sendValues: Decisions["sendValues"],
): string | undefined {
  const condition = JSON.stringify(
    index.get(path).omittedFromResponseWhen ?? "",
  );
  return index
    .call(read.name)
    .sends.find(
      (entry) =>
        !isMapped(entry) &&
        new RegExp(`\\b${entry.path}\\b`).test(condition) &&
        !new RegExp(`^(include|show)${path}$`, "i").test(entry.path) &&
        !sendValues.some(
          (sent) => sent.call === read.name && sent.path === entry.path,
        ),
    )?.path;
}

/** Says which settings someone must not make outside deploy. */
function lostSettings(
  operations: Operations,
  params: Param[],
  fields: Decisions["fields"],
): string {
  const names = updatesOf(operations).flatMap(({ loses = [] }) =>
    loses.map(({ name }) => name),
  );
  const lost = names.length
    ? ` An update might remove a value that someone sets outside deploy for ${names.join(", ")}, if the config leaves it out.`
    : "";
  const dependents = new Map<string, string[]>();
  for (const { name, path } of params) {
    const decider = params.find(
      (param) => param.path === fields[path]?.sentBackWith,
    );
    if (!decider) continue;
    dependents.set(decider.name, [
      ...(dependents.get(decider.name) ?? []),
      name,
    ]);
  }
  const dropped = [...dependents].map(
    ([decider, settings]) =>
      ` An update that changes ${decider} removes a value that someone sets outside deploy for ${settings.join(", ")}, if the config leaves it out.`,
  );
  return [lost, ...dropped].join("");
}

/** Returns the paths of all fields inside a field. */
function membersInside(index: FieldIndex, path: string): string[] {
  return index
    .paths()
    .filter((member) => index.ancestors(member).includes(path));
}

/**
 * Asks for evidence that an update keeps the value of a field in `omitFields`.
 * Deploy never reads such a field, so it would lose the value without a sign.
 */
function checkOmittedValues(
  index: FieldIndex,
  { omitEvidence, omitFields: omitted, sendBack }: Decisions,
  updates: Call[],
  unsupported: (reason: string) => never,
) {
  const unused = new Set(Object.keys(omitEvidence));
  for (const path of omitted) {
    if (path !== topField(index, path) || sendBack[path]) continue;
    for (const { name } of updates) {
      const call = index.call(name);
      const field = index.get(path);
      const advice =
        index.blueprint.provider === "AWS"
          ? `, or sendBack.${path} to the evidence that a read returns all of it, so that the update can send it back`
          : "";
      if (
        call.onOmittedFields === "kept" ||
        unchangedBy(field, call) ||
        !sentFields(index, call).includes(path)
      ) {
        continue;
      }
      if (
        // Some fields only belong to one request, so an update loses nothing.
        !(isSharedProvider(index.blueprint) && omitEvidence[path]) &&
        (call.onOmittedFields === "removed" ||
          (field.clearRequest?.omit && namesCall(field.clearedBy, name)))
      ) {
        unsupported(
          `${name} removes ${path} when a request leaves it out, so omitFields can't have it alone${advice.replace(", or", ". Set")}`,
        );
      }
      if (!omitEvidence[path]) {
        unsupported(
          `${name} might remove ${path} when a request leaves it out, and deploy can't notice that. Set omitEvidence.${path} to the evidence that it keeps the value${advice}`,
        );
      }
      unused.delete(path);
    }
  }
  const [needless] = unused;
  if (needless) unsupported(`Leave out omitEvidence.${needless}`);
}

/**
 * Refuses an update that needs another call first, if the resource doesn't make
 * that call, such as `DetachVolume` before `AttachVolume`.
 */
function checkPrerequisites(
  context: Context,
  spec: Decisions,
  updates: string[],
  otherCalls: string[],
  unsupported: (reason: string) => never,
) {
  const steps = context.operations.get("update")?.steps ?? [];
  const stepOf = (name: string) =>
    steps.find((step) => step.oneOfCalls.includes(name));
  const evidence = { ...spec.leftOutCalls };
  for (const update of updates) {
    for (const call of stepOf(update)?.dependsOn?.calls ?? []) {
      if (updates.includes(call) || otherCalls.includes(call)) continue;
      if (!stepOf(call)?.when) {
        unsupported(`${update} needs ${call}, which the resource doesn't make`);
      }
      if (!spec.leftOutCalls?.[call]) {
        unsupported(
          `${update} can need ${call} first, which the resource doesn't make. Write the resource by hand, or set leftOutCalls.${call} to the evidence that ${update} usually works without it, and fails with an error if not`,
        );
      }
      delete evidence[call];
    }
  }
  const [needless] = Object.keys(evidence);
  if (needless) unsupported(`Leave out leftOutCalls.${needless}`);
}

/**
 * Whether each step of a create is for another kind of resource, such as
 * `CreateKey` for a new KMS key and `ReplicateKey` for a replica.
 */
function createsAnotherWay(create: { steps: Step[] } | undefined): boolean {
  return Boolean(
    create?.steps.every((step) => step.when) && create.steps.length > 1,
  );
}

function isOwnCall(ref: CallRef): boolean {
  return typeof ref === "string";
}

/**
 * Returns the calls of other blueprints that can change a field or a member
 * of it.
 */
function otherUpdates(index: FieldIndex, path: string): CallRef[] {
  const refs = [path, ...inputsInside(index, path)].flatMap(
    (path) => index.get(path).updatedBy ?? [],
  );
  const names = new Set<string>();
  return refs.filter((ref) => {
    const name = callRefName(ref);
    if (isOwnCall(ref) || names.has(name)) return false;
    names.add(name);
    return true;
  });
}

/**
 * Returns the field with which an AWS create names the resource, if any. The
 * service could find an existing resource by it. `CallerReference` identifies
 * the request, and a repeated one can return the earlier resource.
 */
function givenName(index: FieldIndex, create: Call): string | undefined {
  if (index.blueprint.provider !== "AWS") return undefined;
  const inputs = sentFields(index, create);
  return index.paths().find((path) => {
    const { role, type, references } = index.get(path);
    return (
      role === "input" &&
      type === "string" &&
      !references &&
      inputs.includes(topField(index, path)) &&
      /^(\w*(?<!file)(name|alias|identifier)|callerReference|\w+\.name)$/i.test(
        path,
      )
    );
  });
}

/**
 * Returns the paths of the params that make a change at once. Without them, the
 * service accepts the change, but makes it in the next maintenance window.
 */
function delayPaths(call: Call): string[] {
  return call.sends
    .map((entry) => entry.path)
    .filter((path) => /^apply\w*immediately$/i.test(path));
}

/**
 * Returns why a call can't replace the value of a field, if so. An AWS call
 * such as `AddPrincipals` keeps the entries that the config no longer has.
 */
function changesPart(
  index: FieldIndex,
  path: string,
  create: Call,
  update: Call,
): string | undefined {
  const isCollection = /^(list|map|set)</.test(index.get(path).type);
  const pathsIn = (call: Call) =>
    call.sends
      .filter(isMapped)
      .filter((entry) => topField(index, entry.field) === path)
      .flatMap((entry) => entry.path.split("."));
  const onCreate = pathsIn(create);
  const part = pathsIn(update).find(
    (name) =>
      (/^(add|append|remove|delete|assign|unassign|associate|disassociate|attach|detach)([A-Z_]|$)/.test(
        name[0]!.toLowerCase() + name.slice(1),
      ) ||
        // Such as `UserIdsToAdd` and `UserIdsToRemove`.
        /To(Be)?(Add|Append|Remove|Delete|Assign|Unassign|Associate|Disassociate|Attach|Detach|Update)(e?d)?$/.test(
          name,
        )) &&
      !onCreate.includes(name),
  );
  if (part) {
    return `${update.name} changes only a part of ${path}, with ${part}`;
  }
  const kept = [path, ...index.paths()].find(
    (member) =>
      (member === path || index.ancestors(member).includes(path)) &&
      index.get(member).onOmittedEntries?.entries === "kept",
  );
  if (kept) {
    return `${update.name} keeps the entries of ${kept} that the request leaves out`;
  }
  if (
    update !== create &&
    /^(POST|DELETE) /.test(update.name) &&
    // Other providers often change a single value with POST, or replace a list.
    // `keepableMembers` asks for evidence of the second.
    !(isSharedProvider(index.blueprint) && update.name.startsWith("POST "))
  ) {
    return `${update.name} might add to ${path} or remove from it, and not replace it`;
  }
  return /^(Batch)?(Remove|Unassign|Disassociate|Revoke|Detach|Deregister|Delete|Increase|Decrease)[A-Z]/.test(
    update.name,
  ) ||
    (isCollection &&
      /^(Batch)?(Add|Assign|Associate|Authorize|Attach|Register|Grant|Allow|Merge|Subscribe)[A-Z]/.test(
        update.name,
      ))
    ? `${update.name} changes only a part of ${path}`
    : undefined;
}

/** Returns why a `filledIn` decision doesn't fit the field, if so. */
function filledInProblem(
  index: FieldIndex,
  { path, field, propertyType }: Param,
  choice: Decisions["fields"][string] | undefined,
): string | undefined {
  if (!choice?.filledIn) return undefined;
  const fits =
    index.blueprint.provider === "AWS" &&
    propertyType === "param" &&
    ["object", "list<object>"].includes(field.type) &&
    !choice.writeOnly;
  return fits
    ? undefined
    : `Leave out filledIn for ${path}, which needs an AWS object or list that a read returns`;
}

/** Returns why a decision that only Cloudflare needs doesn't fit the field, if so. */
function cloudflareProblem(
  index: FieldIndex,
  { path, field, propertyType, immutable }: Param,
  choice: Decisions["fields"][string] | undefined,
  updates: DraftOperation[],
): string | undefined {
  const isInput =
    index.blueprint.provider === "Cloudflare" && propertyType === "param";
  if (choice?.storedAs && (!isInput || immutable || choice.writeOnly)) {
    return `Leave out storedAs for ${path}, which needs a Cloudflare input that an update changes and a read returns`;
  }
  if (choice?.addedMembers) {
    const unfit = Object.keys(choice.addedMembers).find(
      (member) => index.has(`${path}.${member}`) || index.has(path + member),
    );
    if (unfit) {
      return `Leave out ${unfit} of addedMembers for ${path}, because the blueprint has it`;
    }
    if (!isInput || choice.writeOnly || !/object/.test(field.type)) {
      return `Leave out addedMembers for ${path}, which needs a Cloudflare object or list that a read returns`;
    }
  }
  if (!choice?.resetByUpdate) return undefined;
  const isReset =
    isInput &&
    immutable &&
    ["string", "number", "boolean"].includes(field.type) &&
    updates.length === 1 &&
    !sentFields(index, updates[0]!.call).includes(path);
  return isReset
    ? undefined
    : `Leave out resetByUpdate for ${path}, which needs a text, number or boolean of Cloudflare that the resource's only update doesn't send`;
}

/** Returns why the decision on a URL-encoded field is missing or wrong, if so. */
function encodingProblem(
  index: FieldIndex,
  { path, field, propertyType, immutable }: Param,
  choice: Decisions["fields"][string] | undefined,
  read: Call,
): string | undefined {
  const { provider, operations } = index.blueprint;
  const isCompared =
    provider === "AWS" &&
    propertyType === "param" &&
    !immutable &&
    field.type === "string" &&
    !choice?.writeOnly;
  const chosen = (["urlEncoded", "reformatted"] as const).find(
    (name) => choice?.[name] !== undefined,
  );
  if (chosen) {
    return isCompared
      ? undefined
      : `Leave out ${chosen} for ${path}, which needs an AWS string that an update changes and a read returns`;
  }
  if (!isCompared) return undefined;
  // A note of the read names the field in words, such as `policy document`.
  const words = path.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const notes = [
    ...field.notes,
    ...[
      ...(operations.find((op) => op.name === "read")?.notes ?? []),
      ...(read.notes ?? []),
    ].filter(({ behaviour }) => behaviour.toLowerCase().includes(words)),
  ];
  const note = notes.find(({ behaviour }) =>
    /return[^.]*(URL|percent)-encoded/i.test(behaviour),
  );
  return (
    note &&
    `The blueprint says about ${path}: "${note.behaviour}" If it is JSON that ${read.name} returns URL-encoded, set urlEncoded in fields.${path} to the evidence. Otherwise, set it to false`
  );
}

function applyFieldChoices(
  index: FieldIndex,
  params: Param[],
  spec: Decisions,
  create: DraftOperation,
  read: DraftOperation,
  updates: DraftOperation[],
  unsupported: (reason: string) => never,
) {
  const used = new Set<string>();
  for (const param of params) {
    const { path, field } = param;
    const { update } = param;
    const choice = spec.fields[path];
    param.name = choice?.name ?? param.name;
    const form =
      encodingProblem(index, param, choice, read.call) ??
      filledInProblem(index, param, choice) ??
      cloudflareProblem(index, param, choice, updates);
    if (form) unsupported(form);
    if (choice?.required) {
      if (param.propertyType !== "param") {
        unsupported(`${path} is not an input`);
      }
      param.required = true;
    }
    if (!/^[A-Z][A-Za-z0-9]*$/.test(param.name) || used.has(param.name)) {
      unsupported(`Invalid or duplicate field name ${param.name}`);
    }
    used.add(param.name);
    if (param.tags) {
      if (Object.keys(choice ?? {}).some((key) => key !== "name")) {
        unsupported(`${path} accepts only a name`);
      }
      spec.fields[path] = keepsOthers(param.tags)
        ? { ...choice }
        : { ...choice, default: {} };
      continue;
    }
    if (
      field.references &&
      !choice?.external &&
      !(path === "account_id" && index.blueprint.provider === "Cloudflare")
    ) {
      unsupported(
        `${path} needs custom handling, because it refers to another resource. To take its ID as a plain value, set external`,
      );
    }
    if (
      (field.acceptedWhen && choice?.required) ||
      (field.sensitive &&
        (param.role ||
          param.propertyType !== "param" ||
          (field.type !== "string" &&
            // Such as environment variables, which deploy hides as a whole.
            !(
              isSharedLayout(
                layoutOf(index.blueprint.provider.toLowerCase()),
              ) && /^map<string, (string|json)>$/.test(field.type)
            )) ||
          choice?.default !== undefined ||
          choice?.clear !== undefined))
    ) {
      unsupported(`${path} needs custom handling`);
    }
    // A draft sends text as bytes, which fits a certificate but not an image.
    if (Boolean(choice?.text) !== hasBinary(index, path)) {
      unsupported(
        choice?.text
          ? `${path} holds no bytes`
          : `${path} holds bytes. If they are always text, set text`,
      );
    }
    let hasReference = Boolean(field.references);
    if (field.fields) {
      const nested = index
        .paths()
        .filter((member) => index.ancestors(member).includes(path));
      for (const member of nested) {
        const child = index.get(member);
        // A service can show such a secret only once.
        const shown =
          child.sensitive &&
          child.role === "output" &&
          [create, ...updates].find(({ call }) =>
            call.returns.some(
              (entry) =>
                isMapped(entry) &&
                [member, ...index.ancestors(member)].includes(entry.field),
            ),
          );
        if (shown) {
          unsupported(
            `${shown.call.name} returns the secret ${member}, which the resource would lose. Write the resource by hand, or add ${member} to omitFields and say in the docs how to get the secret`,
          );
        }
        // The schema and the read leave these out.
        if (
          outputsInside(index, path).some(
            (output) =>
              member === output || index.ancestors(member).includes(output),
          )
        ) {
          continue;
        }
        if (child.references) hasReference = true;
        const isHidden = [member, ...index.ancestors(member)].some((part) =>
          unreadSecrets(index, path).includes(part),
        );
        if (child.sensitive && isHidden && !param.immutable) {
          if (!choice?.writeOnly) {
            unsupported(
              `${member} is a secret, and the read returns ${path}. Set writeOnly to true in fields.${path}, so that no read puts the secret into state`,
            );
          }
        }
        if (
          (child.sensitive &&
            !isHidden &&
            !secretsInside(index, path).includes(
              member.slice(path.length + 1),
            )) ||
          (child.references && !choice?.external)
        ) {
          unsupported(`${member} needs custom handling`);
        }
      }
      for (const call of [create.call, ...updates.map((op) => op.call)]) {
        if (!sendsMembers(index, call, path)) {
          unsupported(`${path} must be sent as a whole`);
        }
      }
    }
    const { members, mightGrow, kept } = update
      ? keepableMembers(
          index,
          path,
          create.call,
          update.call,
          Boolean(choice?.writeOnly),
        )
      : { members: [], mightGrow: [], kept: [] };
    if (kept.length) {
      unsupported(
        `${update!.call.name} keeps ${kept.join(", ")} when a request leaves it out`,
      );
    }
    if (mightGrow.length && !choice?.membersEvidence) {
      unsupported(
        `${update!.call.name} might add to ${mightGrow.join(", ")} and keep the old entries. Set membersEvidence in fields.${path} to the evidence that it replaces ${members.join(", ")} with what the request has, and removes or resets what the request leaves out`,
      );
    }
    if (members.length && !choice?.membersEvidence) {
      unsupported(
        `${update!.call.name} might keep ${members.join(", ")} when a request leaves it out. Set membersEvidence in fields.${path} to the evidence that it removes or resets what is left out`,
      );
    }
    if (!members.length && choice?.membersEvidence) {
      unsupported(`Leave out membersEvidence for ${path}`);
    }
    if (choice?.external && !hasReference) {
      unsupported(`${path} does not reference another resource`);
    }
    if (choice?.pattern) {
      const isEnum = field.type === "enum" && isSharedProvider(index.blueprint);
      if (!isEnum && (field.type !== "string" || field.values)) {
        unsupported(`Cannot check a pattern on ${path}`);
      }
      new RegExp(choice.pattern);
    }
    if (
      choice?.rejectReplace &&
      (!param.immutable || param.propertyType !== "param")
    ) {
      unsupported(`${path} cannot force a replacement`);
    }
    if (
      choice?.default !== undefined &&
      (param.required || param.propertyType !== "param")
    ) {
      unsupported(`${path} cannot have a default`);
    }
    if (param.clear) {
      if (
        choice?.required ||
        (choice?.default ?? null) !== null ||
        choice?.clear !== undefined ||
        choice?.clearByOmission ||
        choice?.rejectClear
      ) {
        unsupported(
          `${param.clear.name} removes ${path}, so leave out required, default, clear, clearByOmission and rejectClear`,
        );
      }
      spec.fields[path] = { ...choice, default: null };
      continue;
    }
    const clear = field.clearRequest?.value;
    const clearsUnset =
      update &&
      ((clear !== undefined && field.clearedBy?.includes(update.call.name)) ||
        (!field.cannotClear &&
          (update.call.onOmittedFields === "removed" ||
            (field.clearRequest?.omit &&
              field.clearedBy?.includes(update.call.name)))));
    if (choice?.rejectClear) {
      if (
        !update ||
        param.required ||
        param.immutable ||
        clearsUnset ||
        choice.default !== undefined ||
        choice.clear !== undefined ||
        choice.clearByOmission
      ) {
        unsupported(`Leave out rejectClear for ${path}`);
      }
      // Deploy never compares the value of a field that isn't set.
      continue;
    }
    if (choice?.clear !== undefined || choice?.clearByOmission) {
      if (
        param.required ||
        param.immutable ||
        field.cannotClear ||
        (choice.clearByOmission && update?.call.onOmittedFields === "kept") ||
        (choice.clear !== undefined && choice.clearByOmission)
      ) {
        unsupported(`Invalid clear operation for ${path}`);
      }
    } else if (update && !param.required && !param.immutable) {
      if (clear !== undefined && field.clearedBy?.includes(update.call.name)) {
        spec.fields[path] = { ...choice, clear: JSON.parse(clear) };
      } else if (!clearsUnset) {
        unsupported(
          `Specify required, clear, clearByOmission or rejectClear for ${path}`,
        );
      }
    }
    if (
      choice?.default === undefined &&
      !param.required &&
      param.propertyType === "param"
    ) {
      const value = field.sensitive ? undefined : field.readWhenNeverSet?.value;
      if (value !== undefined) {
        spec.fields[path] = {
          ...spec.fields[path],
          default: defaultOf(
            field.type,
            value,
          ) as Decisions["fields"][string]["default"],
        };
      } else if (
        !["AWS", "Cloudflare"].includes(index.blueprint.provider) &&
        !param.immutable &&
        !field.sensitive &&
        !field.readWhenNeverSet &&
        read.call.returns.some(
          (entry) =>
            isMapped(entry) &&
            entry.field === path &&
            "nullWhen" in entry &&
            saysUnset(String(entry.nullWhen)),
        )
      ) {
        spec.fields[path] = { ...spec.fields[path], default: null };
      }
    }
  }
}

function draftContext(
  blueprint: Blueprint,
  optional = false,
  key?: string[],
): Context {
  const paths = draftPaths(blueprint);
  if (blueprint.calls.length === 0) {
    throw new Error(`The blueprint ${blueprint.id} has no calls`);
  }

  const layout = optional ? OPTIONAL_AWS : layoutOf(paths.packageName);

  const index = new FieldIndex(blueprint);
  const operations = new Map(
    blueprint.operations.map((operation) => [
      operation.name as Lifecycle,
      operation as BlueprintOperation,
    ]),
  );
  return {
    layout,
    blueprint,
    index,
    paths,
    name: resourceName(blueprint),
    keys: key
      ? blueprint.identity.fields
      : keyFields(blueprint, index, operations),
    operations,
  };
}

/** The call that the draft makes for an operation, if the blueprint has it. */
function mainCall(
  index: FieldIndex,
  operations: Map<Lifecycle, BlueprintOperation>,
  lifecycle: Lifecycle,
): Call | undefined {
  const operation = operations.get(lifecycle);
  if (!operation) return undefined;
  return index.call(stepCall(operation.steps[stepToMake(operation)]!));
}

// A read can address the resource by an output that the create returns, in
// place of a field of its identity, as SQS reads a queue by its URL, not its
// name. That output is then the key, so that the read and the delete can
// send it, and the fields of the identity that the read doesn't send are
// params.
function keyFields(
  blueprint: Blueprint,
  index: FieldIndex,
  operations: Map<Lifecycle, BlueprintOperation>,
): string[] {
  const identity = blueprint.identity.fields;
  const read = mainCall(index, operations, "read");
  const create = mainCall(index, operations, "create");
  if (!read || !create) return identity;

  const sent = read.sends.filter(isMapped).map((entry) => entry.field);
  const unsent = identity.filter((path) => !sent.includes(path));
  const returned = new Set(
    create.returns.filter(isMapped).map((entry) => entry.field),
  );
  const addresses = sent.filter(
    (path) =>
      !identity.includes(path) &&
      index.has(path) &&
      index.ancestors(path).length === 0 &&
      index.get(path).role === "output" &&
      returned.has(path),
  );
  if (unsent.length === 0 || addresses.length === 0) return identity;
  return [...identity.filter((path) => sent.includes(path)), ...addresses];
}

/**
 * Returns the fields of the key with those that the provider assigns last. The
 * primary key is the last field, and a blueprint can list its fields in any
 * order, such as `id` before `account_id`.
 */
function assignedLast(
  keys: string[],
  isAssigned: (path: string) => boolean,
): string[] {
  return [
    ...keys.filter((path) => !isAssigned(path)),
    ...keys.filter(isAssigned),
  ];
}

function keyTodos(context: Context): string[] {
  const { blueprint, index, keys } = context;
  const todos: string[] = [];
  const replaced = blueprint.identity.fields.filter(
    (path) => !keys.includes(path),
  );
  if (replaced.length > 0) {
    const added = keys.filter(
      (path) => !blueprint.identity.fields.includes(path),
    );
    const names = (paths: string[]) =>
      paths
        .map((path) => paramName(blueprint, index.get(path).name))
        .join(" and ");
    todos.push(
      `the key is ${names(added)}, in place of ${names(replaced)} of the blueprint's identity, since the read addresses the resource by it`,
    );
  }
  const assigned = keys.filter((path) => index.get(path).role === "output");
  if (assigned.length > 0) {
    todos.push(
      `write find, which returns the key of the resource that a create with the params makes, since ${blueprint.provider} assigns ${assigned.map((path) => paramName(blueprint, index.get(path).name)).join(" and ")}`,
    );
  }
  return todos;
}

/** How the resource module makes the blueprint's calls. */
type ClientWriter = {
  /** The module of the client class and of its methods' types. */
  serviceModule: string;

  /** The module of the blueprint's `values`. */
  blueprintModule: string;

  /** The provider package's module that exports the client. */
  clientModule: string;

  /** The name of the client that `clientModule` exports. */
  clientName: string;

  /** The statement that gets the client before an operation's call, if any. */
  setup?: string;

  /** The method of the call, such as `r2.getCustomDomain`. */
  method(call: Call): string;
  inputType(call: Call): string;
  outputType(call: Call): string;
};

function isGraphql(call: Call): boolean {
  return /^(Query|Mutation)\./.test(call.name);
}

// A Blueprints client has a method for each call. The method of a REST call is
// its `clientFunction`, and a REST call without one has no method. The method of
// an AWS call is its name in camelCase, such as `createLogGroup`. The method of
// a GraphQL call without a `clientFunction` is its root field, such as
// `teamCreate` for `Mutation.teamCreate`.
function clientWriter(
  context: Context,
  // The calls that the draft makes.
  used: Call[],
): ClientWriter {
  const { blueprint, layout, paths } = context;
  const missing = used.find(
    (call) => / /.test(call.name) && call.clientFunction === undefined,
  );
  if (missing) {
    throw new Error(
      `The call ${missing.name} has no clientFunction in the blueprint, so the client of ${blueprint.service} has no method for it`,
    );
  }

  const serviceModule = layout.serviceModule(paths.service);
  const id = idParts(blueprint)[2];
  const className = awsClientClass(blueprint);
  const { name: clientName, local } = layout.client(paths.service, className);
  const expression = local ?? clientName;
  const name = (call: Call) =>
    call.clientFunction ??
    lowerFirst(call.name.replace(/^(Query|Mutation)\./, ""));
  const type = (call: Call, suffix: string) =>
    `${name(call).charAt(0).toUpperCase()}${name(call).slice(1)}${suffix}`;

  return {
    serviceModule,
    // In the package of an AWS service, `index` is the root, so a blueprint
    // with that name has another module.
    blueprintModule: `${serviceModule}/${blueprint.provider === "AWS" && id === "index" ? "search-index" : id}`,
    clientModule: layout.clientModule(paths.service),
    clientName,
    setup: local && `const ${local} = ${clientName}();`,
    method: (call) => `${expression}${propertyAccess(name(call))}`,
    inputType: (call) => type(call, "Input"),
    outputType: (call) => type(call, "Output"),
  };
}

/**
 * Returns a function that turns a call's request path into a path in the
 * input of the call's method. A Cloudflare method takes the request's body,
 * at the path `$`, as `body`.
 *
 * A create whose body is a list of resources, at `$[]`, as Cloudflare's
 * create of secrets is, sends the resource as the list's one entry.
 */
function inputPath(blueprint: Blueprint, operation: DraftOperation) {
  if (blueprint.provider === "AWS") return (path: string) => path;
  return (path: string) => {
    if (operation.lifecycle === "create" && /^\$\[\](\.|$)/.test(path)) {
      return path.replace(/^\$\[\]/, "body[0]");
    }
    return path.replace(/^\$(?=\.|\[|$)/, "body");
  };
}

/** Whether a create sends the resource as the one entry of a list body. */
function sendsOneEntry(blueprint: Blueprint, create: Call): boolean {
  return (
    blueprint.provider !== "AWS" &&
    create.sends.some((entry) => isMapped(entry) && /^\$\[\]/.test(entry.path))
  );
}

/**
 * Returns a function that turns a call's response path into a path in what
 * the call's method returns. A Cloudflare method returns the `result` of the
 * answer, unless the answer has members in `result_info`, such as the cursor
 * of a list's pages. Then it returns `{ result, result_info }`. A method whose
 * answer is bytes, at the path `$`, returns them as `body`.
 *
 * Calls for a single resource can list `result_info` without members, and
 * their methods return only the `result`.
 *
 * The methods of providers other than AWS and Cloudflare return the JSON answer
 * as it is, so `$[].id` is the `id` of an entry of the output. If the call also
 * maps a response header, the answer is at `body`, next to the headers.
 */
function outputPath(blueprint: Blueprint, call: Call) {
  const paged = call.returns.some((entry) => /^result_info\./.test(entry.path));
  if (blueprint.provider === "AWS") return (path: string) => path;
  if (blueprint.provider !== "Cloudflare") {
    const headers = new Set(
      call.returns
        .filter((entry) => entry.in === "header")
        .map((entry) => entry.path),
    );
    return (path: string) => {
      const inBody = path.replace(/^\$\.?/, "");
      if (!headers.size || headers.has(path)) return inBody;
      return `body${/^(\[|$)/.test(inBody) ? "" : "."}${inBody}`;
    };
  }
  return (path: string) => {
    if (path === "$") return "body";
    return paged ? path : path.replace(/^result(\.|(?=\[\]))/, "");
  };
}

function draftOperation(
  context: Context,
  operation: BlueprintOperation,
  main: number,
): DraftOperation {
  const { blueprint, index } = context;
  const step = operation.steps[main]!;
  const call = stepCall(step);
  const todos: string[] = [];

  const alternatives = step.oneOfCalls.slice(1);
  if (alternatives.length > 0) {
    todos.push(
      `${alternatives.join(" or ")} can make the step instead of ${call}`,
    );
  }
  if (step.when) todos.push(`make ${call} only when ${step.when}`);
  operation.steps.forEach((other, i) => {
    if (i === main) return;
    todos.push(
      `${i < main ? "before" : "after"} ${call}, make ${stepCalls(other)}${other.when ? ` when ${other.when}` : ""}`,
    );
  });
  if (operation.name === "create" && main < operation.steps.length - 1) {
    todos.push(
      `make the calls after ${call} in a try whose catch ends with throw mapToCreatedError(error). The resource exists by then, so deploy reads it and updates it to match the config`,
    );
  }

  if (operation.onCreateIfExists) {
    const { sameInput, differentInput, error } = operation.onCreateIfExists;
    todos.push(
      `when the resource exists, ${blueprint.provider} answers a create with the same input with "${sameInput ?? "unknown"}" and one with other input with "${differentInput ?? "unknown"}"${error ? `, with ${refId(index, error)}` : ""}`,
    );
  }

  if (
    operation.name !== "update" &&
    operation.readLag &&
    operation.readLag.seconds > 0
  ) {
    todos.push(
      `the read can show the old state for ${operation.readLag.seconds} seconds after the ${operation.name}`,
    );
  }

  for (const note of operation.notes) todos.push(note.behaviour);

  return {
    lifecycle: operation.name,
    call: index.call(call),
    todos,
  };
}

function raceAdvice(chosenKey: boolean, blueprint: Blueprint): string {
  const lookups = uniqueLookups(blueprint);
  const key = chosenKey
    ? "key"
    : blueprint.provider === "AWS" && lookups.length === 1
      ? lookups[0]!.fields.join(" and ")
      : undefined;
  return key
    ? `. If deploy may overwrite or take over a resource that someone else creates between its read and its create, set acceptCreateRace.createEvidence to the evidence that the create affects only the resource with the same ${key}, and readEvidence to the evidence that the read finds it, for every form of the ${key} that the create accepts`
    : "";
}

/** Returns the names of the params that the lookup compares, if there is one. */
function lookupNames({ lookup }: CallContext, params: Param[]) {
  const names = lookup?.fields.map(({ path }) => nameOf(params, path)) ?? [];
  return [names.slice(0, -1).join(", "), ...names.slice(-1)]
    .filter(Boolean)
    .join(" and ");
}

function nameOf(params: Param[], path: string): string {
  return params.find((param) => param.path === path)!.name;
}

function uniqueLookups({ identity }: Blueprint) {
  return (identity.lookups ?? []).filter(
    (lookup) => lookup.unique || lookup.conflicts?.length,
  );
}

/**
 * How to find an existing resource before a create, if the service assigns the
 * key but refuses a second resource with the same value of other fields.
 */
type UniqueLookup = {
  call: Call;

  /** The list in the answer of the call. */
  list: string;

  /** The fields, with their paths in an entry of the list. */
  fields: { path: string; member: string; required: boolean }[];

  /** The key field whose place in the request takes the unique name instead. */
  key?: string;

  /** What the answer of the read says about missing resources. */
  missing?: Pick<ReadShape, "deleted" | "failures">;
};

function uniqueLookup(
  { blueprint, index, operations }: Context,
  spec: Decisions,
  create: Call,
  read: Call,
  unsupported: (reason: string) => never,
): UniqueLookup {
  const [unique, ...others] = uniqueLookups(blueprint);
  if (blueprint.provider !== "AWS" || !unique || others.length) {
    return unsupported(
      "acceptCreateRace needs a key that the config contains, or a single unique lookup of an AWS resource",
    );
  }
  const names = unique.fields.join(" and ");
  const sent = create.sends.filter(isMapped).map((entry) => entry.field);
  if (
    unique.conflicts?.length ||
    unique.fields.some((path) => !sent.includes(path))
  ) {
    unsupported(
      `${create.name} might overwrite or return a resource with the same ${names}, which the config can't rule out`,
    );
  }
  // The errors of the search contain the values.
  const secret = unique.fields.find((path) => index.get(path).sensitive);
  if (secret) {
    unsupported(
      `Deploy can't look for an existing resource by ${secret}, because it is sensitive`,
    );
  }
  const required = (path: string) =>
    isRequiredBy(index.get(path), create.name) ||
    Boolean(spec.fields[path]?.required);
  // Without any value to compare, every resource in the list would match.
  if (!unique.fields.some(required)) {
    unsupported(
      `The service can choose ${names}. Set required to true for it, so that deploy can look for an existing resource`,
    );
  }
  const lists = operations.get("list" as Lifecycle)?.steps ?? [];
  const calls = [
    read,
    ...lists
      .flatMap((step) => step.oneOfCalls)
      .map((name) => withOneEntry(index, index.call(name))),
  ];
  for (const call of calls) {
    const shape = readShape(call, (path) => path);
    const search: DraftOperation = { lifecycle: "read", call, todos: [] };
    const fields = unique.fields.map((path) => ({
      path,
      member: shape.members.find(
        (entry) => entry.field === path && !entry.path.includes("["),
      )?.path,
      required: required(path),
    }));
    if (
      shape.list !== undefined &&
      pageOf(call) !== null &&
      !failurePaths(blueprint, search, search).length &&
      fields.every(({ member }) => member) &&
      call.sends.every((entry) =>
        isMapped(entry)
          ? !isRequiredBy(index.get(entry.field), call.name) ||
            fields.some((f) => f.path === entry.field && f.required)
          : !("required" in entry && entry.required),
      )
    ) {
      if (spec.acceptCreateRace!.readByNameEvidence) {
        unsupported(
          `Leave out readByNameEvidence, because ${call.name} lists the resources with their ${names}`,
        );
      }
      return {
        call,
        list: shape.list,
        fields: fields as UniqueLookup["fields"],
      };
    }
  }
  // A call such as `DescribeClusters` takes either the key or the name.
  const shape = readShape(read, (path) => path);
  const [key, ...otherKeys] = blueprint.identity.fields;
  const [path, ...otherPaths] = unique.fields;
  const member = shape.members.find((entry) => entry.field === path)?.path;
  const takesName =
    shape.list !== undefined &&
    !spec.readList &&
    !spec.key &&
    !spec.keyFields.length &&
    !otherKeys.length &&
    !otherPaths.length &&
    member &&
    !member.includes("[") &&
    sentFields(index, read).join() === key;
  if (takesName && spec.acceptCreateRace!.readByNameEvidence) {
    const fields = [{ path: path!, member, required: true }];
    return { call: read, list: shape.list!, fields, key };
  }
  return unsupported(
    `No call lists the resources with their ${names}, so deploy can't look for an existing one before the create${takesName ? `. If ${read.name} also finds a resource by its ${names} in place of ${key}, set acceptCreateRace.readByNameEvidence to the evidence` : ""}`,
  );
}

/**
 * Returns the function that looks for an existing resource before a create. An
 * optional field that the config leaves out matches every value, because the
 * service can choose it.
 */
function existingLookup(
  { client, index, name, spec }: CallContext,
  { call, list, fields: unique, key, missing: gone }: UniqueLookup,
  params: Param[],
): string {
  // The search looks only in the place that these fields select, such as a
  // cluster. An entry can have such a field in another form than the config.
  const scope = sentFields(index, call).filter((path) =>
    spec?.keyFields.includes(path),
  );
  const rest = unique.filter(({ path }) => !scope.includes(path));
  const fields = rest.length ? rest : unique;
  const value = (path: string) => `params.${nameOf(params, path)}`;
  const request = call.sends.filter(isMapped).flatMap((entry) => {
    if (key) return [[value(fields[0]!.path), entry.path] as [string, string]];
    const field = fields.find(({ path }) => path === entry.field);
    return field?.required || scope.includes(entry.field)
      ? [[value(entry.field), entry.path] as [string, string]]
      : [];
  });
  const found = fields.map(({ path, member, required }) => {
    const entry = `entry.${member.replace(/\./g, "?.")}`;
    return required
      ? entry
      : `${value(path)} === undefined ? undefined : ${entry}`;
  });
  const entries = listSearch(
    client,
    call,
    request.length ? literal(request, call.name) : undefined,
    { list, ...gone },
    found,
    fields.map(({ path }) => value(path)),
  );
  const missing = index
    .errorsOf(call.name)
    .some((error) => error.kind === "not found");
  return `const findExisting = async (params: ${name}CreateParams) => {
      ${client.setup}
      try {
        return await ${entries};
      } catch (error) {
        const known = matchError(error, ${client.method(call)});${missing ? '\n        if (known?.kind === "not found") return undefined;' : ""}
        throw mapToStandardError(error, { known });
      }
};`;
}

/** Returns the docs of a resource whose decisions have `acceptCreateRace`. */
function createRace(
  context: CallContext,
  spec: Decisions,
  params: Param[],
): string {
  const lag = context.operations.get("create")?.readLag?.seconds;
  const lags = spec.readLagsCreate ?? Boolean(lag);
  const seconds = spec.readLagSeconds ?? lag;
  const when = seconds
    ? `in the last ${seconds} seconds`
    : "a short time before";
  const names = lookupNames(context, params);
  if (names) {
    return ` Deploy looks for a resource with the same ${names} before it creates one, and refuses to take it over. If someone else creates it between the search and the create, deploy takes it over or overwrites it.${lags ? ` The search can also miss a resource that was created ${when}.` : ""}`;
  }
  return ` Deploy reads the resource before it creates it, and refuses one that exists. If someone else creates it between the read and the create, deploy overwrites it or takes it over.${lags ? ` A read can also miss a resource that was created ${when}.` : ""}`;
}

/** Returns the docs of a resource whose chosen key the service can change. */
function renameRisk({ identity }: Blueprint): string {
  const name = identity.lookups?.find(
    ({ fields }) => fields === identity.fields,
  );
  return name?.mutable
    ? ` Deploy finds the resource by its ${name.fields.join(" and ")}. If someone renames it outside deploy, deploy no longer finds it and creates a new one.`
    : "";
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

/**
 * Returns the top-level fields that a call sends. A call sends a top-level
 * field when it sends the field or a field inside it, as a POST sends
 * `durable_objects` by sending `durable_objects.namespace_id`.
 */
function sentFields(index: FieldIndex, call: Call): string[] {
  return [
    ...new Set(
      call.sends.filter(isMapped).map((entry) => topField(index, entry.field)),
    ),
  ];
}

function topField(index: FieldIndex, path: string): string {
  return index.ancestors(path).at(-1) ?? path;
}

function configurableFields(
  context: Context,
  createSends: Set<string>,
): Set<string> {
  const { index, keys } = context;
  return new Set([
    ...keys,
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

  // A step that only looks the resource up, such as SQS's GetQueueUrl,
  // sends a param but changes none, so the step must send a field that the
  // blueprint says its call changes.
  const { index } = context;
  const buildable = operation.steps.findIndex((step) => {
    const call = index.call(stepCall(step));
    const fields = sentFields(index, call);
    const changes = call.sends
      .filter(isMapped)
      .some((entry) =>
        [entry.field, ...index.ancestors(entry.field)].some(
          (path) =>
            !context.keys.includes(path) &&
            namesCall(index.get(path).updatedBy, call.name),
        ),
      );
    return fields.every((field) => configurable.has(field)) && changes;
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
        `write the update. The draft has none, since no step of the blueprint's update operation changes a param and sends only the key and params: ${operation.steps.map(stepCalls).join(", ")}`,
      ],
    };
  }
  return { value: draftOperation(context, operation, step), todos: [] };
}

// A key that the provider assigns is computed, and the create returns it.
// Only the primary key can be, as the create returns only that part of the
// key.
function keyParams(context: Context, inputs?: string[]): Param[] {
  const { blueprint, index, keys } = context;
  return keys.map((path, i) => {
    const field = index.get(path);
    const primary = i === keys.length - 1;
    const assigned = inputs ? !inputs.includes(path) : field.role === "output";
    if (assigned && !primary) {
      throw new Error(
        `${blueprint.provider} assigns ${path} and ${keys.at(-1)}, but it can assign only one field of the key`,
      );
    }
    return {
      name: paramName(blueprint, field.name),
      path,
      field,
      propertyType: assigned ? "computed" : "param",
      role: primary ? "primaryKey" : "secondaryKey",
      required: true,
      immutable: true,
      todos: [],
    };
  });
}

// Deploy compares an immutable output with its record after each update, and
// a Date from the record never compares equal to the Date that a read
// returns. So a timestamp that the provider's client returns as a Date is
// left without the flag.
function declaresImmutable(context: Context, field: Field): boolean {
  return Boolean(field.immutable) && !isDateTimestamp(context, field);
}

function outputTodos(context: Context, field: Field): string[] {
  return field.immutable && isDateTimestamp(context, field)
    ? [
        `${field.name} is not immutable, though the blueprint says that only a replace changes it, as the check after an update counts an equal Date as changed`,
      ]
    : [];
}

function isDateTimestamp(context: Context, field: Field): boolean {
  return (
    parseType(field.type).item === "timestamp" &&
    context.layout.timestamp.type === "Date"
  );
}

function configAndComputedParams(
  context: Context,
  create: DraftOperation,
  createSends: Set<string>,
  update: DraftOperation | undefined,
): WithTodos<Param[]> {
  const { blueprint, index, keys } = context;
  const params: Param[] = [];
  const todos: string[] = [];

  for (const path of index.children("")) {
    if (keys.includes(path)) continue;
    const field = index.get(path);

    if (field.role === "output") {
      params.push({
        name: paramName(blueprint, field.name),
        path,
        field,
        propertyType: "computed",
        required: false,
        // No request sends an output, so it is kept out of updates like an
        // immutable param. Whether the schema item says `immutable` is
        // `declaredImmutable`.
        immutable: true,
        declaredImmutable: declaresImmutable(context, field),
        todos: outputTodos(context, field),
      });
    } else if (createSends.has(path)) {
      params.push(configParam(context, path, create, update));
    } else {
      const calls = [
        ...(field.setOnCreateBy ?? []),
        ...(field.updatedBy ?? []).map(callRefName),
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

  let required = isRequiredBy(field, create.call.name);
  if (update && isRequiredBy(field, update.call.name) && !required) {
    required = true;
    todos.push(
      `required, since ${update.call.name} refuses a request without it, though ${create.call.name} accepts one`,
    );
  }

  const change = field.updatedBy ?? [];
  let immutable = true;
  if (update && namesCall(field.updatedBy, update.call.name)) {
    immutable = false;
  } else if (change.length > 0) {
    todos.push(
      `immutable, since it is changed by ${change.map(callRefName).join(", ")}, which the update doesn't make`,
    );
  }

  const sent = new Set(
    create.call.sends.filter(isMapped).map((entry) => entry.field),
  );
  const unsent = outermostInside(context.index, path, (inside) => {
    if (sent.has(inside)) return "skip";
    const sendsInside = [...sent].some(
      (other) =>
        other.startsWith(`${inside}.`) || other.startsWith(`${inside}[].`),
    );
    return sendsInside ? "descend" : "take";
  });
  if (!sent.has(path) && unsent.length > 0) {
    todos.push(
      `${create.call.name} doesn't send ${unsent.join(", ")}, which the value accepts`,
    );
  }
  if (
    update &&
    immutable &&
    update.call.sends.some(
      (entry) => isMapped(entry) && entry.field === path,
    ) &&
    unchangedBy(field, update.call)
  ) {
    todos.push(
      `${update.call.name} sends it, and the update leaves it out, since ${update.call.name} doesn't change it`,
    );
  }
  if (update && immutable) {
    const changed = outermostInside(context.index, path, (inside) =>
      namesCall(context.index.get(inside).updatedBy, update.call.name)
        ? "take"
        : "descend",
    );
    if (changed.length > 0) {
      todos.push(
        `${update.call.name} changes ${changed.join(", ")}, which the update doesn't send, since the param is immutable`,
      );
    }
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

/**
 * Returns the input fields inside the field at `path` that the test takes,
 * without looking inside the fields that it takes or skips.
 */
function outermostInside(
  index: FieldIndex,
  path: string,
  test: (inside: string) => "take" | "skip" | "descend",
): string[] {
  const out: string[] = [];
  const visit = (container: string) => {
    for (const inside of index.children(container)) {
      if (index.get(inside).role === "output") continue;
      const result = test(inside);
      if (result === "take") out.push(inside);
      else if (result === "descend" && index.get(inside).fields) {
        visit(index.container(inside));
      }
    }
  };
  if (index.get(path).fields) visit(index.container(path));
  return out;
}

/**
 * Finds where the read's response holds each param. A key param is skipped,
 * because its value comes from the key. A sensitive param is skipped, because
 * the read doesn't return it.
 */
function findReadValues(
  index: FieldIndex,
  shape: ReadShape,
  params: Param[],
): { at: Map<string, string>; missing: Set<string>; inEntries: Set<string> } {
  const at = new Map<string, string>();
  const inEntries = new Set<string>();
  const missing = new Set<string>();
  for (const param of params) {
    if (param.role || param.field.sensitive) continue;
    const returned = shape.members.find((entry) => entry.field === param.path);
    const path = returned
      ? returned.path
      : objectReturned(index, shape, param.path);
    // The whole answer is at an empty path.
    if (path !== undefined && !path.includes("[]")) {
      at.set(param.name, path);
      continue;
    }
    missing.add(param.name);
    // A path such as `Memberships[].Domain` can have several values.
    if (path !== undefined) inEntries.add(param.name);
  }
  return { at, missing, inEntries };
}

// The keys that refer to a related resource come from a dependency on it, so
// the user doesn't copy them.
function dependenciesOf(
  context: Context,
  options: DraftOptions,
  params: Param[],
): WithTodos<Dependency[]> {
  const dependencies: Dependency[] = [];
  const todos: string[] = [];
  for (const related of context.blueprint.referencedResources) {
    const other = options.related.get(related.id);
    const module = other && draftPaths(other).resource;
    if (!other || !module || !options.exists(module)) {
      todos.push(
        `depend on ${related.id}, which has no resource in the package yet`,
      );
      continue;
    }

    const otherIdentity = other.identity.fields;
    const gives = new Map<string, string>();
    let blocksDelete: string | undefined;

    for (const param of params) {
      if (param.propertyType !== "param") continue;
      if (dependencies.some((dependency) => dependency.gives.has(param.name))) {
        continue;
      }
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
      key: wordsToKey(related.name),
      className: resourceName(other),
      module: module.replace(/\.ts$/, ""),
      gives,
      blocksDelete,
    });
  }
  return { value: dependencies, todos };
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
    if (field.constraints) out.push(`${at}check: ${field.constraints}`);

    if (field.role === "output" && current !== path) {
      const parent = index.ancestors(current)[0];
      if (parent && index.get(parent).role !== "output") {
        out.push(`${at}an output inside an input value, left out`);
      }
    }

    for (const rejected of field.rejectedInputs ?? []) {
      out.push(
        `${at}${index.blueprint.provider} refuses${rejected.when ? ` when ${describeCondition(rejected.when)}` : ""}${rejectingCalls(rejected)} with ${refId(index, rejected.error)}: ${rejected.valueOrPattern}`,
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
    if (field.onOmittedEntries) {
      const verb =
        field.onOmittedEntries.entries === "removed" ? "removes" : "keeps";
      out.push(`${at}a change ${verb} the entries that it leaves out`);
    }
    if (field.blocksCalls) {
      out.push(
        `${at}while ${field.blocksCalls.values.join(" or ")}, blocks ${field.blocksCalls.calls.join(", ")}`,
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
    if (field.immutable?.note) out.push(`${at}${field.immutable.note}`);
  }

  return out;
}

// Without `calls` or `everySetter`, the blueprint doesn't record which of the
// calls that set the field reject the values, only that one of them does.
function rejectingCalls(rejected: RejectedInput): string {
  if (rejected.calls)
    return ` in ${rejected.calls.map(callRefName).join(", ")}`;
  if (rejected.everySetter) return " in every call that sets it";
  return " in at least one of the calls that set it";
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
   * as `logGroups`, `""` when the response is the list, or `undefined` when
   * the response is the resource.
   */
  list?: string;

  /**
   * The other lists of the response, if each has another kind of resource.
   * A key in one of them is taken, although the resource isn't there.
   */
  others?: string[];

  /** The options that the read sends so that it returns every kind. */
  options?: { path: string; values: string[] }[];

  /** The members that the read returns, by their path in the resource. */
  members: { path: string; field: string }[];

  /** The member whose given values mean that the resource is deleted. */
  deleted?: { path: string; values: string[] };

  /**
   * The lists of what the call couldn't read. An entry whose member has one of
   * the `missing` values says that the resource doesn't exist.
   */
  failures?: { list: string; missing?: { path: string; values: string[] } }[];

  waits?: Waits;
};

// When every member that the read returns is in the entries of one list, the
// resource is an entry of the list. `outputPath` turns a response path into a
// path in what the client's method returns.
function readShape(
  call: Call,
  outputPath: (path: string) => string,
): ReadShape {
  const members = call.returns.filter(isMapped).map((entry) => ({
    path: outputPath(entry.path),
    field: entry.field,
  }));
  const lists = new Set(
    members.map((entry) => /^([^[]*?)\[\]\./.exec(entry.path)?.[1]),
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

// A read can return an object's fields one by one: when it returns
// `status.ssl` and `status.ownership`, the object is returned at `status`. It
// can return the entries of a list in the same way.
function objectReturned(
  index: FieldIndex,
  shape: ReadShape,
  path: string,
): string | undefined {
  const { type } = index.get(path);
  if (type !== "object" && type !== "list<object>") return undefined;
  const entry = type === "object" ? "" : "[]";
  let parent: string | undefined;
  for (const child of index.children(index.container(path))) {
    const { name, role } = index.get(child);
    const at =
      shape.members.find((entry) => entry.field === child)?.path ??
      objectReturned(index, shape, child);
    // Deploy doesn't compare an output inside an input.
    if (at === undefined && role === "output") continue;
    const suffix = `${entry}.${name}`;
    if (!at?.endsWith(suffix)) return undefined;
    const prefix = at.slice(0, -suffix.length);
    if (parent !== undefined && parent !== prefix) return undefined;
    parent = prefix;
  }
  return parent;
}

export type Operations = {
  create: DraftOperation;
  read: DraftOperation;
  update: DraftOperation | undefined;

  /** The updates of other fields, which an AWS resource can need. */
  laterUpdates?: DraftOperation[];

  /** The calls that read fields which the main read doesn't return. */
  laterReads?: LaterRead[];
  delete: DraftOperation;
  beforeDelete?: BeforeDelete;
};

/** A call that the delete needs while the resource is in some states. */
type BeforeDelete = {
  call: Call;

  /** The member of the read's output with the state, and these states. */
  when: { path: string; values: string[] };

  /** The request's expressions, which have the `key` and the `current` read. */
  entries: [string, string][];

  /**
   * The states that deploy waits for after the call, those that it waits out
   * even if an earlier deploy made the call, and those of a failure.
   */
  wait?: {
    path: string;
    ready: string[];
    changing: string[];
    failed: string[];
  };
};

/**
 * Returns the call that the decisions make before the delete. Asks for a
 * decision if the blueprint says that the delete depends on such a call.
 */
function beforeDelete(
  context: Context,
  spec: Decisions,
  shape: ReadShape,
  remove: DraftOperation,
  callOf: (name: string) => Call,
  unsupported: (reason: string) => never,
): BeforeDelete | undefined {
  const { blueprint, index, keys } = context;
  const { steps } = context.operations.get("delete")!;
  const own = steps.find((step) =>
    namesCall(step.oneOfCalls, remove.call.name),
  )!;
  const chosen = spec.beforeDelete;
  if (!chosen) {
    const first = steps.find(
      (step) =>
        step !== own &&
        step.when &&
        step.oneOfCalls.some((name) => own.dependsOn?.calls.includes(name)),
    );
    if (first && chosen === undefined) {
      const make =
        blueprint.provider === "AWS"
          ? "Set beforeDelete to the call, the states in which deploy makes it, and the evidence that it affects only this resource and that the delete isn't then refused for another reason. Or set it"
          : "Set beforeDelete";
      unsupported(
        `${remove.call.name} needs ${stepCalls(first)} first. The blueprint says when: ${first.when!.replace(/\.$/, "")}. ${make} to false to let the delete fail`,
      );
    }
    return undefined;
  }
  const step = steps.find(
    (step) =>
      step !== own && step.when && namesCall(step.oneOfCalls, chosen.call),
  );
  if (!step || blueprint.provider !== "AWS") {
    return unsupported(
      `beforeDelete needs a conditional call of the delete, not ${chosen.call}`,
    );
  }
  const memberOf = (field: string) =>
    shape.members.find(
      (entry) => entry.field === field && !entry.path.includes("["),
    );
  const [[field, values] = []] = Object.entries(chosen.when);
  const member = field && memberOf(field);
  if (!field || !values || !member || Object.keys(chosen.when).length > 1) {
    return unsupported("beforeDelete needs one field that the read returns");
  }
  const known =
    index.get(field).type === "boolean"
      ? ["true", "false"]
      : index.get(field).values;
  const unknown = values.find((value) => known && !known.includes(value));
  if (unknown) unsupported(`${field} can't be ${unknown}`);

  const call = callOf(chosen.call);
  // Someone has turned the protection on so that a delete fails.
  if (
    [chosen.call, field, ...Object.keys(chosen.send)].some((name) =>
      /protect/i.test(name),
    )
  ) {
    unsupported(
      "Deploy must not turn off a protection against deletion. Set beforeDelete to false",
    );
  }
  const operation: DraftOperation = { lifecycle: "delete", call, todos: [] };
  const entries = call.sends.flatMap((entry): [string, string][] => {
    const value = chosen.send[entry.path];
    if (isMapped(entry) && keys.includes(entry.field)) {
      const name =
        spec.fields[entry.field]?.name ??
        paramName(blueprint, index.get(entry.field).name);
      return [[`key.${name}`, entry.path]];
    }
    if (value !== undefined) {
      const unfixed = isMapped(entry)
        ? { ...index.get(entry.field), path: entry.path }
        : entry;
      const sends = call.sends.map((other) =>
        other === entry ? (unfixed as typeof entry) : other,
      );
      const problem = sentValueProblem(
        blueprint,
        { ...operation, call: { ...call, sends } },
        entry.path,
        value,
      );
      if (problem) {
        unsupported(
          `beforeDelete can't send ${entry.path} of ${call.name}, because ${problem}`,
        );
      }
      return [[fixedValue(value), entry.path]];
    }
    if (isToken(entry) && "required" in entry && entry.required) {
      return [["randomUUID()", entry.path]];
    }
    // Such as the lock token of the resource.
    const output =
      isMapped(entry) &&
      isRequiredBy(index.get(entry.field), call.name) &&
      index.get(entry.field).role === "output" &&
      memberOf(entry.field);
    return output
      ? [[`current.${output.path.replace(/\./g, "?.")}`, entry.path]]
      : [];
  });
  const sent = entries.map(([, path]) => path);
  const unsentKey = context.keys.find(
    (key) =>
      !spec.keyFields.includes(key) &&
      !call.sends.some((entry) => isMapped(entry) && entry.field === key),
  );
  const unsentPath = [
    ...call.sends.map((entry) => entry.path),
    ...Object.keys(chosen.send),
  ].find((path) => {
    const entry = call.sends.find((send) => send.path === path);
    const required =
      !entry ||
      (isMapped(entry)
        ? isRequiredBy(index.get(entry.field), call.name)
        : "required" in entry && entry.required);
    return (
      required &&
      !/[.[]/.test(path) &&
      !sent.some((other) => other.split(/[.[]/)[0] === path)
    );
  });
  if (unsentKey || unsentPath) {
    unsupported(
      `beforeDelete can't make ${call.name}, which ${unsentKey ? `doesn't take the key's ${unsentKey}` : `needs a value for ${unsentPath}. Add it to send`}`,
    );
  }

  // The delete returns early for a resource that the read takes for gone.
  const present = [
    { path: member.path, values },
    {
      path: step.poll && memberOf(step.poll.field)?.path,
      values: Array.isArray(step.poll?.succeedsWhen)
        ? step.poll.succeedsWhen
        : [],
    },
  ]
    .filter(({ path }) => path === shape.deleted?.path)
    .flatMap(({ values }) => values)
    .find((state) => shape.deleted!.values.includes(state));
  if (present) {
    unsupported(
      `Remove ${present} from deletedStates, because the resource still needs its delete in that state`,
    );
  }

  const { poll } = step;
  if (!poll) return { call, when: { path: member.path, values }, entries };
  // The delete would fail while the service still makes the change.
  const { failsWhen: failed = [], succeedsWhen: ready } = poll;
  const polled = memberOf(poll.field);
  if (!polled || !Array.isArray(ready)) {
    return unsupported(
      `Cannot tell when ${call.name} has finished, because the read doesn't show it`,
    );
  }
  return {
    call,
    when: { path: member.path, values },
    entries,
    wait: {
      path: polled.path,
      ready,
      changing: (index.get(poll.field).values ?? []).filter(
        (state) =>
          isChanging(state) &&
          !/creat|delet/i.test(state) &&
          ![...ready, ...failed].includes(state) &&
          !(poll.field === field && values.includes(state)),
      ),
      failed,
    },
  };
}

type LaterRead = DraftOperation & {
  shape: ReadShape;

  /** Where the response has the value of each param, by the param's name. */
  values: Map<string, string>;
};

function updatesOf({ update, laterUpdates = [] }: Operations) {
  return update ? [update, ...laterUpdates] : [];
}

function inOrder(operations: Operations): DraftOperation[] {
  return [
    operations.create,
    ...updatesOf(operations),
    operations.read,
    ...(operations.laterReads ?? []),
    operations.delete,
  ];
}

/**
 * Returns whether the operation handles the call's `not found` error itself:
 * a read finds no resource, and a delete has nothing to delete.
 */
export function handlesNotFound(
  { index }: { index: FieldIndex },
  operation: DraftOperation,
) {
  return (
    (operation.lifecycle === "read" || operation.lifecycle === "delete") &&
    index
      .errorsOf(operation.call.name)
      .some((error) => error.kind === "not found")
  );
}

// `mapToStandardCreateError` returns `ResourceAlreadyExistsError` for an
// `already exists` error, which deploy answers by taking the resource over.
function createTodos(context: Context, create: DraftOperation): string[] {
  const exists = context.operations.get("create")?.onCreateIfExists?.error;
  const alreadyExists =
    context.index
      .errorsOf(create.call.name)
      .some((error) => error.kind === "already exists") ||
    exists?.kind === "already exists";
  return alreadyExists
    ? [
        `mapToStandardCreateError returns ResourceAlreadyExistsError after an "already exists" error, and deploy takes the existing resource over. Throw another error in the catch to fail instead`,
      ]
    : [];
}

/**
 * Returns the call without the sends that repeat part of another send. An AWS
 * blueprint can map both a list and the members of its entries. The request
 * sends the list as a whole, unless the call doesn't take all of its members.
 */
function withoutRepeatedSends(index: FieldIndex, call: Call): Call {
  const sent = new Map(
    call.sends.filter(isMapped).map((entry) => [entry.field, entry.path]),
  );
  const repeats = (entry: Call["sends"][number]) => {
    if (!isMapped(entry)) return false;
    const whole = index
      .ancestors(entry.field)
      .find(
        (path) =>
          sent.has(path) && !index.ancestors(path).some((p) => sent.has(p)),
      );
    if (!whole) return false;
    const inside = entry.field.slice(whole.length);
    return (
      entry.path === sent.get(whole) + inside &&
      index
        .paths()
        .every(
          (path) =>
            !index.ancestors(path).includes(whole) ||
            index.get(path).role === "output" ||
            sent.has(path),
        )
    );
  };
  return { ...call, sends: call.sends.filter((entry) => !repeats(entry)) };
}

/**
 * Returns an AWS call that sends an object or a list whole if the blueprint maps
 * every member of it to the same place in the request's value.
 */
function withWholeObjects(index: FieldIndex, call: Call): Call {
  if (index.blueprint.provider !== "AWS") return call;
  const whole = new Map<string, string>();
  for (const top of sentFields(index, call)) {
    const entries = call.sends
      .filter(isMapped)
      .filter((entry) => topField(index, entry.field) === top);
    const [first] = entries;
    const inside = first!.field.slice(top.length);
    const path = first!.path.slice(0, -inside.length || undefined);
    if (
      path &&
      inside &&
      entries.every(
        (entry) => entry.path === path + entry.field.slice(top.length),
      ) &&
      unsentMembers(index, call, top).length === 0
    ) {
      whole.set(top, path);
    }
  }
  if (!whole.size) return call;
  const sends = call.sends.filter(
    (entry) => !isMapped(entry) || !whole.has(topField(index, entry.field)),
  );
  for (const [field, path] of whole) sends.push({ path, field });
  return { ...call, sends };
}

/**
 * Returns an AWS call that sends one value where the call takes a list of them.
 * A read by key sends its key this way, such as at `VpcIds[]`.
 */
function withOneEntry(index: FieldIndex, call: Call): Call {
  if (index.blueprint.provider !== "AWS") return call;
  const lists = entryLists(call);
  const sends = call.sends.map((entry) =>
    isMapped(entry) &&
    (lists.includes(entry.path.split("[]")[0]!) ||
      (/^[^[]*\[\]$/.test(entry.path) &&
        !entry.field.includes("[]") &&
        parseType(index.get(entry.field).type).collections.length === 0))
      ? { ...entry, path: entry.path.replace("[]", "[0]") }
      : entry,
  );
  return { ...call, sends: sends as Call["sends"] };
}

// A path in the entries of a list, or the entries themselves. `Origins[]` is a
// list of bare keys, such as URLs.
const IN_LIST = /^([^[]*?)\[\](?:\.|$)/;

/**
 * Returns the lists of a request in which the resource is an entry, such as
 * `Targets` of `RegisterTargets`, which has the ID of the target at
 * `Targets[].Id`. The fields of a list that belongs to the resource are inside
 * a list too, such as `Actions[].Type`.
 */
function entryLists(call: Call): string[] {
  const inside = call.sends
    .filter(isMapped)
    .filter((entry) => entry.path.includes("[]."));
  const lists = new Set(inside.map((entry) => entry.path.split("[]")[0]!));
  return [...lists].filter((list) =>
    inside.every(
      ({ path, field }) =>
        !path.startsWith(`${list}[]`) ||
        (path.split("[]").length === 2 && !field.includes("[]")),
    ),
  );
}

/** Returns why the calls can't take the resource as an entry of a list, if so. */
function entryProblem(
  index: FieldIndex,
  operations: Operations,
  evidence: string | undefined,
): string | undefined {
  if (index.blueprint.provider !== "AWS") return undefined;
  const inLists = inOrder(operations).flatMap(({ lifecycle, call }) =>
    entryLists(index.call(call.name)).map((list) => ({
      lifecycle,
      name: call.name,
      list,
    })),
  );
  const changesListed =
    /^(Batch)?(Add|Append|Associate|Attach|Authorize|Create|Delete|Deregister|Detach|Disassociate|Register|Remove|Tag|Untag)[A-Z]/;
  const unsure = inLists
    .filter(
      ({ lifecycle, name }) =>
        lifecycle !== "read" && !changesListed.test(name),
    )
    .map(
      ({ name, list }) => `${name} sends the resource as an entry of ${list}`,
    );
  if (evidence) {
    return unsure.length ? undefined : "No call needs listEvidence";
  }
  return unsure.length
    ? `${[...new Set(unsure)].join(", and ")}. Set listEvidence to the evidence that no such call changes or removes the entries that the request leaves out`
    : undefined;
}

/**
 * Returns where an AWS read has the resource. If a list has all of the key that
 * the read returns, the resource is an entry of the list. The response can also
 * repeat a part of the key that the request sends, such as the cluster.
 */
function awsReadShape(
  context: Context,
  call: Call,
  remove: Call,
  { deletedStates, readList }: Decisions,
): ReadShape {
  const { blueprint, index, keys } = context;
  const members = call.returns.filter(isMapped);
  const sent = sentFields(index, call);
  const places = keys.map((key) => ({
    key,
    lists: members
      .filter((entry) => entry.field === key)
      .map(({ path }) => {
        // A list of bare keys shows nothing new if the request has the key.
        const entry = sent.includes(key) ? /^([^[]*?)\[\]\./ : IN_LIST;
        return entry.exec(path)?.[1];
      }),
  }));
  const inEntries = places.some(
    ({ lists }) => lists.length > 0 && !lists.includes(undefined),
  );
  const lists = new Set(
    places.flatMap(({ key, lists }) =>
      inEntries && sent.includes(key)
        ? lists.filter((list) => list !== undefined)
        : lists,
    ),
  );
  const separate =
    lists.size > 1 && !lists.has(undefined) ? ([...lists] as string[]) : [];
  if (readList ? !separate.includes(readList) : separate.length) {
    throw new Error(
      `${blueprint.id}: ${
        separate.length
          ? `${call.name} returns ${separate.join(", ")} in separate lists. Set readList to the one that has the resource`
          : `${call.name} has no separate lists for readList`
      }.`,
    );
  }
  const list = readList ?? [...lists][0];
  const shape: ReadShape =
    (readList || lists.size === 1) && list !== undefined
      ? {
          list,
          ...(readList && {
            others: separate.filter((other) => other !== list),
            options: kindOptions(call),
          }),
          members: members
            .filter((entry) => `${entry.path}.`.startsWith(`${list}[].`))
            .map((entry) => ({
              // An entry can be the key itself, such as a URL. Its path is "".
              path: entry.path.slice(`${list}[].`.length),
              field: entry.field,
            })),
        }
      : readShape(call, (path) => path);
  return withDeletedStates(context, call, remove, deletedStates, shape);
}

/** Returns the shape with the states that mean that the resource is gone. */
function withDeletedStates(
  { blueprint, index, operations }: Context,
  call: Call,
  remove: Call,
  deletedStates: Decisions["deletedStates"],
  shape: ReadShape,
): ReadShape {
  const states = statesOf(index, shape);
  // A service can return a deleted resource for a while, such as EC2 with the
  // state `deleted`. The wait for the delete names these states.
  if (deletedStates) {
    const [[field, values] = []] = Object.entries(deletedStates);
    const state = states.find((entry) => entry.field === field);
    if (Object.keys(deletedStates).length > 1 || (field && !state)) {
      throw new Error(
        `${blueprint.id}: deletedStates needs one field that the read returns.`,
      );
    }
    if (state) shape.deleted = { path: state.path, values: values! };
    return shape;
  }
  for (const { oneOfCalls, poll } of operations.get("delete")?.steps ?? []) {
    // Another step can wait for the resource to stop, which doesn't delete it.
    if (!namesCall(oneOfCalls, remove.name)) continue;
    if (poll?.call !== call.name || !Array.isArray(poll.succeedsWhen)) continue;
    const state = states.find((entry) => entry.field === poll.field);
    if (state && !state.path.includes("[")) {
      const other = poll.succeedsWhen.find(
        (value) => !stateWords(value).some((word) => GONE.test(word)),
      );
      if (other) {
        throw new Error(
          `${blueprint.id}: The state ${other} might not mean that the resource is gone. Set deletedStates to the values of ${poll.field}, or of another field, that only a deleted resource has.`,
        );
      }
      shape.deleted = { path: state.path, values: poll.succeedsWhen };
    }
  }
  if (shape.deleted) return shape;
  const gone = ownStates(states, shape).find(
    (entry) =>
      !entry.path.includes("[") &&
      isState(entry.field) &&
      index.get(entry.field).values?.some((value) =>
        blueprint.provider === "AWS"
          ? /^(deleted|terminated)$/i.test(value)
          : // Such as `SNAPSHOT_STATUS_DELETED`.
            stateWords(value).some((word) =>
              /^(deleted|destroyed|revoked|terminated)$/.test(word),
            ),
      ),
  );
  if (gone) {
    throw new Error(
      `${blueprint.id}: The read can return a deleted resource. Set deletedStates to the values of ${gone.field} that mean it is gone.`,
    );
  }
  return shape;
}

/**
 * Returns the members of a read with those inside an object that it returns
 * whole, such as `State.Code` in `State`.
 */
function statesOf(index: FieldIndex, { members }: ReadShape) {
  const inside = (entry: ReadShape["members"][number]): typeof members =>
    index.has(entry.field) && index.get(entry.field).type === "object"
      ? index.children(entry.field).flatMap((field) => {
          const path = `${entry.path}.${index.get(field).name}`;
          return [{ path, field }, ...inside({ path, field })];
        })
      : [];
  const nested = members.flatMap(inside);
  return [
    ...members,
    ...nested.filter(
      ({ field }) => !members.some((entry) => entry.field === field),
    ),
  ];
}

/**
 * Leaves out the states of a part of the resource, such as
 * `EncryptionControl.State` of a VPC.
 */
function ownStates(states: ReadShape["members"], { members }: ReadShape) {
  return states.filter(
    (entry) =>
      members.includes(entry) || /(state|status)\.\w+$/i.test(entry.field),
  );
}

/**
 * Returns the options that choose the kinds of resources that a list has, such
 * as `AlarmTypes`, with every value. Without them, the service can leave out a
 * kind, as CloudWatch does with composite alarms.
 */
function kindOptions(call: Call): { path: string; values: string[] }[] {
  return call.sends.flatMap((entry) =>
    !isMapped(entry) && entry.type === "list<enum>" && entry.values?.length
      ? [{ path: entry.path, values: entry.values }]
      : [],
  );
}

/** The states in which a resource is still changing, and those of a failure. */
type StateWait = { path: string; changing: string[]; failed: string[] };

/** What deploy waits for after the calls of an operation. */
type Waits = {
  /** The states that a read waits for, so that a new resource is ready. */
  create?: StateWait;

  /** For each update, in order. */
  updates: (StateWait | undefined)[];

  /** Set if a deleted resource can be read until the service has removed it. */
  delete?: { failed?: StateWait };
};

/** Returns the words of a state's name in lower case. */
function stateWords(state: string): string[] {
  return state
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

// The name of a state that the service leaves by itself. A state such as
// `PENDING_ACCEPTANCE` can last until another resource or a person acts.
function isChanging(state: string): boolean {
  const words = stateWords(state);
  return (
    words.some((word) =>
      /ing$|^(pending|progress|queued|requested|submitted|initiated)$/.test(
        word,
      ),
    ) &&
    !words.some((word) =>
      /^(running|warning|existing|streaming|routing|billing|a?waiting|accept\w*|valid(?!ating$)\w*|verif\w*|confirm\w*|approv\w*|review\w*|auth\w*|attach(?!ing$)\w*|associat(?!ing$)\w*|user|customer|action|payment|fail(?!ing$)\w*|error|complete\w*|success\w*|unsuccessful|not)$/.test(
        word,
      ),
    )
  );
}

// The name of a state that says that the create or the update failed. Some
// blueprints list such a value without saying that it is a failure. Another
// operation can leave a state such as `RESTORE_FAILED`.
function isFailureOf(lifecycle: Lifecycle, state: string): boolean {
  const own =
    lifecycle === "create" ? /^creat(e|ion|ing)$/ : /^(updat(e|ing)|modif\w+)$/;
  const failure = /^(fail(ed|ure)|error|unsuccessful)$/;
  const words = stateWords(state);
  return (
    (words.some((word) => failure.test(word)) &&
      words.every((word) => failure.test(word) || own.test(word))) ||
    /^(invalid|incompatible) |limit exceeded$/.test(words.join(" "))
  );
}

function waitsOf(
  { blueprint, index, layout, operations: steps }: Context,
  spec: Decisions,
  shape: ReadShape,
  operations: Operations,
  unsupported: (reason: string) => never,
): Waits | undefined {
  const states = statesOf(index, shape);
  const memberOf = (field: string) =>
    states.find((entry) => entry.field === field && !entry.path.includes("["));
  const pollOf = (operation: DraftOperation | undefined) =>
    operation &&
    steps
      .get(operation.lifecycle)
      ?.steps.find((step) => namesCall(step.oneOfCalls, operation.call.name))
      ?.poll;
  const chosen = spec.waitStates && Object.entries(spec.waitStates);
  if (chosen && (chosen.length > 1 || (chosen[0] && !memberOf(chosen[0][0])))) {
    unsupported("waitStates needs one field that the read returns");
  }
  const shared = isSharedLayout(layout);
  const waited = chosen?.[0]?.[0];
  const [[failedField, failures = []] = []] = Object.entries(
    spec.failedStates ?? {},
  );
  if (
    spec.failedStates &&
    (!shared ||
      !waited ||
      Object.keys(spec.failedStates).length > 1 ||
      (failedField && failedField !== waited))
  ) {
    unsupported("failedStates needs the field of waitStates");
  }
  if (shared) {
    for (const decision of [
      "waitStates",
      "failedStates",
      "deletedStates",
    ] as const) {
      for (const [field, chosenValues] of Object.entries(
        spec[decision] ?? {},
      )) {
        const { values } = index.get(field);
        const wrong = values && chosenValues.find((v) => !values.includes(v));
        if (wrong) {
          unsupported(
            `${field} has no value ${wrong}, which ${decision} names. It has ${values.join(", ")}`,
          );
        }
      }
    }
  }
  // The names of states vary too much to guess what they mean. So codegen asks
  // about each of them that the blueprint doesn't explain.
  if (shared && !chosen && !pollOf(operations.create)) {
    const open = states.filter(({ path, field }) => {
      const { role, type, values } = index.get(field);
      return (
        role === "output" &&
        !path.includes("[") &&
        (values
          ? [field, ...index.ancestors(field)].some(isState)
          : type === "string" && /^(state|status)$/i.test(field))
      );
    });
    if (open.length) {
      unsupported(
        `The blueprint doesn't say which states a new resource goes through. The read returns ${open.map(({ field }) => `${field} (${index.get(field).values?.join(", ") ?? "values unknown"})`).join(" and ")}. Set waitStates to the values of one of them that mean that the resource is still changing, or to {}`,
      );
    }
  }
  if (shared && waited && !spec.failedStates) {
    const poll = pollOf(operations.create);
    const explained = [
      ...chosen![0]![1],
      ...(spec.deletedStates?.[waited] ?? []),
      ...(poll?.field === waited
        ? [
            ...(Array.isArray(poll.succeedsWhen) ? poll.succeedsWhen : []),
            ...(poll.failsWhen ?? []),
          ]
        : []),
    ];
    const open = index
      .get(waited)
      .values?.filter((value) => !explained.includes(value));
    if (!index.get(waited).values || open?.length) {
      unsupported(
        `${open?.length ? `${open.join(", ")} of ${waited}` : `The other values of ${waited}`} would mean that a create or an update has succeeded. Set failedStates to those that mean it has failed, or to {}`,
      );
    }
  }

  const wait = (
    operation: DraftOperation | undefined,
  ): StateWait | undefined => {
    if (!operation) return undefined;
    const { lifecycle } = operation;
    let poll = pollOf(operation);
    if (chosen) {
      const [[field, changing = []] = []] = chosen;
      if (!field) return undefined;
      const recorded = poll?.field === field ? poll : undefined;
      const known = [
        ...changing,
        ...(Array.isArray(recorded?.succeedsWhen) ? recorded.succeedsWhen : []),
      ];
      const failed = failedStates(lifecycle, index.get(field).values ?? [], [
        ...(recorded?.failsWhen ?? []),
        ...failures,
      ]).filter((value) => !known.includes(value));
      return { path: memberOf(field)!.path, changing, failed };
    }
    if (!poll && lifecycle === "create") {
      const member = ownStates(states, shape).find(
        (entry) =>
          !entry.path.includes("[") &&
          isState(entry.field) &&
          index.get(entry.field).role === "output" &&
          index
            .get(entry.field)
            .values?.some((value) =>
              /^(creating|creat(e|ion) in progress)$/.test(
                stateWords(value).join(" "),
              ),
            ),
      );
      if (member) {
        unsupported(
          `The read can return a resource that the service is still creating. Set waitStates to the values of ${member.field} that mean so, or to {}`,
        );
      }
    }
    // A blueprint can record the state of an update only for the create.
    const created = pollOf(operations.create);
    if (!poll && lifecycle === "update") {
      const can = (field: string, test: (value: string) => boolean) =>
        index.get(field).values?.some(test);
      const isUpdating = (value: string) =>
        isChanging(value) && /updat|modif/i.test(value);
      const own = created && memberOf(created.field) && created.field;
      const other = ownStates(states, shape).find(
        ({ path, field }) =>
          !path.includes("[") && isState(field) && can(field, isUpdating),
      );
      if (own && can(own, isUpdating)) {
        poll = created;
      } else if (other) {
        unsupported(
          `${operation.call.name} can return before the service has finished. Set waitStates to the values of ${other.field} that mean so, or to {}`,
        );
      } else if (
        own &&
        // Such as `PENDING`, which an update can cause too.
        can(
          own,
          (value) =>
            isChanging(value) &&
            !/creat|delet/i.test(value) &&
            !(
              Array.isArray(created!.succeedsWhen) &&
              created!.succeedsWhen.includes(value)
            ),
        )
      ) {
        poll = created;
      }
    }
    if (!poll) return undefined;
    const { call, field, succeedsWhen: ready } = poll;
    const member = memberOf(field);
    const values = member && index.get(field).values;
    if (
      call !== operations.read.call.name ||
      !values ||
      !Array.isArray(ready)
    ) {
      return unsupported(
        `Cannot tell when ${operation.call.name} has finished. Set waitStates to the values of a state that mean the resource is still changing, or to {}`,
      );
    }
    const failed = failedStates(lifecycle, values, poll.failsWhen).filter(
      (value) => !ready.includes(value),
    );
    // The service leaves such a state by itself, unless it waits for the user,
    // such as for the upload of a file.
    const initial = values.find(
      (value) =>
        /^(new|initiali[sz]ed|not started)$/.test(
          stateWords(value).join(" "),
        ) && ![...ready, ...failed].includes(value),
    );
    if (lifecycle === "create" && initial) {
      unsupported(
        `Cannot tell whether the service ends the state ${initial} by itself. Set waitStates to the values of ${field} that mean the resource is still changing`,
      );
    }
    const unknown = values.filter(
      (value) =>
        !ready.includes(value) &&
        !failed.includes(value) &&
        !isChanging(value) &&
        !isDeleting(value) &&
        !stateWords(value).some((word) => GONE.test(word)),
    );
    if (unknown.length && shared) {
      unsupported(
        `Cannot tell whether ${unknown.join(", ")} of ${field} means that the resource is still changing. Set waitStates to all values that do`,
      );
    }
    return {
      path: member!.path,
      changing: values.filter(
        (value) =>
          isChanging(value) &&
          !ready.includes(value) &&
          !failed.includes(value),
      ),
      failed,
    };
  };

  function failedStates(
    lifecycle: Lifecycle,
    values: string[],
    recorded: string[] = [],
  ) {
    return [
      ...new Set([
        ...recorded,
        ...values.filter((value) => isFailureOf(lifecycle, value)),
      ]),
    ];
  }

  const removal = pollOf(operations.delete);
  if (removal && spec.waitForDelete !== undefined) {
    unsupported(
      "Leave out waitForDelete, because the blueprint says how to wait",
    );
  }
  const unfinished = removal ? undefined : unfinishedDelete();
  if (unfinished && spec.waitForDelete === undefined) {
    unsupported(
      `${operations.delete.call.name} can return before the resource is gone. ${unfinished}. Set waitForDelete to true to wait until a read no longer finds it, or to false`,
    );
  }
  const state = removal && memberOf(removal.field);
  // Without any state to check, there is nothing to wait for.
  const checked = (operation: DraftOperation | undefined) => {
    const states = wait(operation);
    return states?.changing.length || states?.failed.length
      ? states
      : undefined;
  };
  const waits: Waits = {
    create: checked(operations.create),
    updates: updatesOf(operations).map(checked),
    delete: removal
      ? {
          failed:
            state && removal.failsWhen
              ? { path: state.path, changing: [], failed: removal.failsWhen }
              : undefined,
        }
      : spec.waitForDelete
        ? { failed: failedDelete() }
        : undefined,
  };
  return waits.create || waits.delete || waits.updates.some(Boolean)
    ? waits
    : undefined;

  /** Returns what shows that the service deletes the resource later, if so. */
  function unfinishedDelete(): string | undefined {
    for (const path of index.paths()) {
      const value =
        !path.includes("[") &&
        isState(path) &&
        index.get(path).values?.find(isDeleting);
      if (value) return `${path} can be ${value}`;
    }
    const later = [
      ...(steps.get("delete")?.notes ?? []),
      ...(operations.delete.call.notes ?? []),
    ].some(({ behaviour }) =>
      /\b([Aa]synchronous(ly)?|[Pp]oll|DELETING|DELETE_IN_PROGRESS)\b/.test(
        behaviour,
      ),
    );
    return later ? "See the blueprint's notes on the delete" : undefined;
  }

  function failedDelete(): StateWait | undefined {
    for (const { path, field } of ownStates(states, shape)) {
      if (path.includes("[") || !isState(field)) continue;
      const failed = index
        .get(field)
        .values?.filter(
          (value) =>
            stateWords(value).some((word) => DELETION.test(word)) &&
            /fail|error/i.test(value),
        );
      if (failed?.length) return { path, changing: [], failed };
    }
    return undefined;
  }
}

function isState(path: string): boolean {
  // Such as `State`, and `State.Code` or `Status.StatusCode` inside an object.
  return /(state|status)(\.(\w*code|name|value))?$/i.test(path);
}

// The words of a state that only a deleted resource has. A state such as
// `STOPPED` or `INACTIVE` can have another cause.
const GONE =
  /^(delet|terminat|remov|destroy|deprovision)\w*$|^(disassociated|deregistered|detached|revoked|cancell?ed|rejected)$/;

const DELETION = /^(delet|terminat|remov|destroy|deprovision)(e|ion|al)?$/;

// A failed delete also shows that the service deletes the resource later.
function isDeleting(state: string): boolean {
  const words = stateWords(state);
  return (
    words.some((word) =>
      /^(delet|terminat|remov|destroy|deprovision)ing$/.test(word),
    ) ||
    (words.some((word) => DELETION.test(word)) &&
      words.some((word) =>
        /^(progress|pending|waiting|scheduled|requested|fail(ed|ure))$/.test(
          word,
        ),
      ))
  );
}

/** Whether the URL of a Cloudflare call has the request path. */
function isInUrl({ call, path }: Omission): boolean {
  return call.includes(`{${path}}`);
}

/** Returns why a read that lists resources can't find one by its key, if so. */
function listProblem(
  index: FieldIndex,
  keys: string[],
  call: Call,
  shape: ReadShape,
  spec: Decisions,
): string | undefined {
  const returned = (key: string) =>
    shape.members.some(
      (entry) => entry.field === key && !entry.path.includes("["),
    );
  const sent = sentFields(index, call);
  const unknown = keys.find((key) => !returned(key) && !sent.includes(key));
  if (unknown) return `The entries of the read lack ${unknown}`;
  // Such as the Worker of a build trigger, whose key has only the trigger.
  const parent = call.sends.find(
    (entry) =>
      call.name.includes(`{${entry.path}}`) &&
      !(isMapped(entry) && keys.includes(entry.field)),
  );
  if (parent)
    return `${call.name} needs ${parent.path}, which isn't in the key`;
  // The request and the entries can each have a part of the key, such as the user
  // and the group of a membership. An optional filter might match more than the
  // key, so the entries have to show such a part, or the response next to them.
  const own = keys.filter((key) => index.get(key).role === "output");
  const names = own.length ? own : keys.slice(-1);
  const certain = (key: string) =>
    index.blueprint.provider === "AWS" &&
    sent.includes(key) &&
    (isRequiredBy(index.get(key), call.name) ||
      call.returns.some(
        (entry) =>
          isMapped(entry) && entry.field === key && !entry.path.includes("["),
      ));
  const unmatched = names.find((key) => !returned(key) && !certain(key));
  if (unmatched || !keys.some(returned)) {
    return `The entries of the read lack ${unmatched ?? names[0]}`;
  }
  // A missing page would make deploy create the resource again.
  return listPage(index.blueprint, call, shape.list!, spec) === null
    ? `Cannot tell how to read every page of ${call.name}${index.blueprint.provider === "AWS" ? "" : ". If the provider's documentation says that deploy gets every entry without the other parameters, set completeList to that evidence"}`
    : undefined;
}

/** Whether a Cloudflare call lists its result in pages that it counts. */
function numberedPages(call: Call): boolean {
  const returns = (name: string) =>
    call.returns.some((entry) => entry.path === `result_info.${name}`);
  return (
    (call.pageParameter === "page" ||
      call.sends.some(({ path }) => path === "page")) &&
    (returns("total_pages") || (returns("total_count") && returns("per_page")))
  );
}

/** Where a list call takes and returns what leads to the next page. */
type ListPage = {
  sent?: string;
  returned?: string;
  more?: string;

  /** Whether the list has numbered pages, as many lists of Cloudflare do. */
  numbered?: boolean;
};

/**
 * Returns how to read every page of the list at `list`, undefined if one answer
 * has every entry, or null if there is no evidence that deploy sees them all. A
 * GraphQL connection returns its cursor in the `pageInfo` next to its entries.
 * Paths are those of what the client's method returns.
 */
function listPage(
  blueprint: Blueprint,
  call: Call,
  list: string,
  spec?: Decisions,
): ListPage | undefined | null {
  if (blueprint.provider === "AWS") return pageOf(call);
  if (blueprint.provider === "Cloudflare") {
    if (numberedPages(call)) return { numbered: true };
    return spec?.completeList ? undefined : null;
  }
  const toOutput = outputPath(blueprint, call);
  const returns = call.returns.map((entry) => ({
    path: toOutput(entry.path),
    mapped: isMapped(entry),
  }));
  const has = (path: string) => returns.some((entry) => entry.path === path);
  const sent = call.pageParameter;
  const connection = /^(.*\.)?(edges|nodes)$/.exec(list);
  const info = `${connection?.[1] ?? ""}pageInfo`;
  let page: ListPage | undefined;
  if (connection && has(`${info}.hasNextPage`)) {
    const more = `${info}.hasNextPage`;
    const returned = `${info}.endCursor`;
    page = sent && has(returned) ? { sent, returned, more } : { more };
  } else if (!connection && sent) {
    // An answer can repeat the cursor or offset that was sent, so only a name
    // that says `next` is the next one.
    const plain = (name: string) => name.toLowerCase().replace(/[-_]/g, "");
    const next = /^next/i.test(sent) ? plain(sent) : `next${plain(sent)}`;
    const returned = returns.find(
      ({ path }) => plain(path.replace(/^body\./, "")) === next,
    )?.path;
    const more = returns.find(({ path }) =>
      /^(body\.)?has_?(more|next)(_?page)?$/i.test(path),
    )?.path;
    if (returned) page = { sent, returned, more };
  }
  // The names of paging vary too much to recognise them all, and a blueprint
  // can lack a page parameter that the provider has. So one answer is the whole
  // list only with evidence. Otherwise it could hide the resource.
  if (spec?.completeList) return page;
  // Such as `includeDeleted`, which hides entries if it's left out.
  const hides = call.sends.some(
    (entry) =>
      !isMapped(entry) &&
      entry.path !== sent &&
      !/^(after|before|first|last|limit|per_?page|page_?size)$/i.test(
        entry.path,
      ),
  );
  return page && !hides ? page : null;
}

type ResourceInput = {
  params: Param[];
  operations: Operations;

  /** Where the read's response holds each param's value, by param name. */
  readValues: Map<string, string>;
  shape: ReadShape;
  dependencies: Dependency[];

  resourceTodos: string[];
};

function todoLines(todos: string[], indent: string): string {
  return todos
    .map((todo) => (/[.!?]$/.test(todo) ? todo : `${todo}.`))
    .flatMap((todo) =>
      wrap(`TODO: ${onOneLine(todo)}`, 77 - indent.length).map(
        (line, j) => `${indent}// ${j === 0 ? "" : "  "}${line}`,
      ),
    )
    .map((line) => `${line}\n`)
    .join("");
}

function resourceModule(
  context: CallContext,
  input: ResourceInput,
): { code: string; omitted: Omission[] } {
  const { blueprint, name, spec } = context;
  const { params, shape, dependencies } = input;
  const keys = params.filter((param) => param.role);
  const itemsName = `${camel(name)}Items`;

  const uses = { values: false };
  const schema = schemaItems(context, params, input.operations.create);
  const requests = requestBuilders(context, params, input.operations, shape);
  const omitted = requests.omitted.filter((item) => {
    if (!spec) return true;
    if (isInUrl(item)) return true;
    const tags = params.find((param) => param.tags)?.tags;
    if (
      item.operation === "create" &&
      tags?.create.path === item.path.split(/[.[]/)[0]
    ) {
      return false;
    }
    const op = inOrder(input.operations).find(
      (op) => op.lifecycle === item.operation && op.call.name === item.call,
    )!;
    if (
      item.operation === "read" &&
      (isReadOption(op.call, item.path) ||
        (item.path === "page" && numberedPages(op.call)) ||
        shape.options?.some((option) => option.path === item.path))
    ) {
      return false;
    }
    if (newTokens(context, op).includes(item.path)) return false;
    if (
      includedParts(context, op, params).some(([, path]) => path === item.path)
    ) {
      return false;
    }
    if (sentValues(context, op).some(([, path]) => path === item.path)) {
      return false;
    }
    // `generate` has checked that the decisions say what to send.
    if (delayPaths(op.call).includes(item.path)) return false;
    const entry = op.call.sends.find((send) => send.path === item.path);
    if (
      entry &&
      isMapped(entry) &&
      item.operation === "update" &&
      unchangedBy(context.index.get(entry.field), op.call)
    ) {
      return false;
    }
    // `generatedParams` has checked that the update can leave the field out.
    if (
      entry &&
      isMapped(entry) &&
      item.operation === "update" &&
      !params.some(
        (param) => param.path === topField(context.index, entry.field),
      )
    ) {
      return false;
    }
    // A read and a delete send the whole key, so another field of the resource
    // that they can take isn't needed to find it.
    // Without an optional filter, a list still has the resource.
    if (
      entry &&
      isMapped(entry) &&
      blueprint.provider === "AWS" &&
      op.call === input.operations.read.call &&
      shape.list !== undefined &&
      !isRequiredBy(context.index.get(entry.field), op.call.name)
    ) {
      return false;
    }
    if (
      entry &&
      isMapped(entry) &&
      (item.operation === "read" || item.operation === "delete") &&
      !isRequiredBy(context.index.get(entry.field), op.call.name)
    ) {
      return !spec.omitRequests.includes(item.path);
    }
    return (
      !entry ||
      isMapped(entry) ||
      ("required" in entry && entry.required) ||
      !spec.omitRequests.includes(item.path)
    );
  });
  if (spec) {
    for (const path of spec.omitRequests) {
      const items = requests.omitted.filter((item) => item.path === path);
      if (!items.length) throw new Error(`Unknown request omission ${path}`);
      const sent = [
        input.operations.read,
        ...(input.operations.laterReads ?? []),
      ].flatMap((op) => [
        ...(op === input.operations.read ? (shape.options ?? []) : []).map(
          (option) => ({ call: op.call.name, path: option.path }),
        ),
        ...includedParts(context, op, params).map(([, path]) => ({
          call: op.call.name,
          path,
        })),
      ]);
      const isSent = (item: Omission) =>
        item.operation === "read" &&
        sent.some((one) => one.call === item.call && one.path === path);
      if (items.every(isSent)) {
        throw new Error(
          `Remove ${path} from omitRequests, because the read needs it`,
        );
      }
    }
  }
  const operations = withOmissions(input.operations, omitted);
  const read = readParams(
    context,
    operations.read,
    params,
    input.readValues,
    shape,
  );
  const laterReads = (operations.laterReads ?? []).map((later) =>
    readParams(context, later, params, later.values, later.shape),
  );
  const lookup = readLookup(
    name,
    operations.read,
    keys,
    shape,
    spec?.deletedWhenSet,
    Boolean(spec),
  );
  const derived = derivedParams(name, dependencies);
  const readTodos = [
    ...operations.read.todos,
    ...(spec ? [] : pagingTodos(operations.read, keys, requests.keySent)),
    ...lookup.todos,
  ];

  const summary = wrap(
    (spec?.level === "untested" ? "Untested. Replacement is disabled. " : "") +
      blueprint.summary +
      (spec?.applyImmediately === false
        ? " A change can wait for the maintenance window."
        : "") +
      (spec?.acceptCreateRace ? createRace(context, spec, params) : "") +
      (spec?.key ? renameRisk(blueprint) : "") +
      lostSettings(operations, params, spec?.fields ?? {}),
    77,
  )
    .map((line) => ` * ${line}`)
    .join("\n");
  const types = paramTypes(context, itemsName, params, uses);
  const body = operationBodies(
    context,
    operations,
    requests.takesOutput,
    requests.sameKey,
    readTodos,
    lookup,
    tagsCode(context, operations.read, params, shape),
    shape,
    params,
    createdKey(context, operations.create, params),
    read.takesConfig,
    spec
      ? memberDefaults(
          context.index,
          spec,
          params,
          (name) =>
            input.readValues.has(name) ||
            (operations.laterReads ?? []).some(({ values }) =>
              values.has(name),
            ),
        )
      : {},
  );

  if (spec) {
    const account = accountParam(context, params);
    if (account) {
      body.code.push(
        `    deriveParams: () => ({ ${account.name}: accountId() }),`,
      );
    }
    const rejection = replacementRejection(name, spec);
    const kept = params.filter((param) => spec.fields[param.path]?.rejectClear);
    if (kept.length) {
      body.code.push(
        `    rejectChange: (previous, desired, { replace }) => {
      if (replace) return ${JSON.stringify(rejection || undefined)};
      if (!desired || isUnknownAfterApply(desired)) return undefined;
${kept
  .map(
    (param) =>
      `      if (previous.${param.name} !== undefined && desired.${param.name} === undefined) return ${JSON.stringify(spec.fields[param.path]!.rejectClear)};`,
  )
  .join("\n")}
      return undefined;
    },`,
      );
    } else if (rejection) {
      body.code.push(
        `    rejectChange: (_previous, _desired, { replace }) => replace ? ${JSON.stringify(rejection)} : undefined,`,
      );
    }
  }
  const usesValues = schema.usesValues || uses.values;
  const code = [
    resourceImports(context, input, {
      types: [
        ...requests.types,
        read.type,
        ...laterReads.map((later) => later.type),
      ],
      usesValues,
      matchError: body.matchError,
      mappers: body.mappers,
      secretHelpers: ["checkedSecrets", "withSecrets"].filter((name) =>
        [...requests.code, read.code].some((code) => code.includes(`${name}(`)),
      ),
      makesToken: [...requests.code, ...body.code].some((code) =>
        code.includes("randomUUID()"),
      ),
      leavesOutputs: [read, ...laterReads].some(({ code }) =>
        code.includes("withoutOutputs("),
      ),
      decodesJson: body.code.some((code) => code.includes("withDecodedJson(")),
      dropsFilledIn: body.code.some((code) =>
        code.includes("withoutFilledIn("),
      ),
      dropsDefaults: body.code.some((code) =>
        code.includes("withoutDefaults("),
      ),
      waits: ["checkState", "keepContext", "waiting"].filter((name) =>
        body.code.some((code) => code.includes(`${name}(`)),
      ),
      checksFailures: body.code.some((code) => code.includes("checkFailures(")),
      ordersLists: body.code.some((code) => code.includes("inConfigOrder(")),
      findsEntry:
        Boolean(spec) &&
        (shape.list !== undefined || context.lookup !== undefined)
          ? ["findEntry", "findInPages"].filter((name) =>
              body.helpers.some((code) => code.includes(`${name}(`)),
            )
          : [],
      tagHelpers: tagHelpers(
        [...requests.code, ...body.helpers, ...body.code].join("\n"),
      ),
      arnHelpers: arnHelpers(body.code.join("\n")),
      sendsBack: body.code.join("\n").includes("hideSentBack("),
      dropsEmpty: [read, ...laterReads].some(({ code }) =>
        code.includes("withoutEmpty("),
      ),
      keepsUnset: body.code.join("\n").includes("unsetSettings("),
      refusesLoss: body.code.join("\n").includes("refuseLostSettings("),
      refusesResets: body.code.join("\n").includes("refuseResets("),
      readsOwnForm: body.code.join("\n").includes("withOwnForm("),
    }).join("\n"),
    // Not destructured, because the build can't write types for that.
    usesValues && context.layout.optional
      ? `const values = (await optionalPackage(${JSON.stringify(context.paths.service)}, () => import(${JSON.stringify(context.client.blueprintModule)})${folderArgument(context.paths)})).values;`
      : "",
    ...types,
    dependencies.length > 0
      ? `// TODO: delete the dependencies that the resource doesn't need.\nexport type ${name}Dependencies = {\n${dependencies.map((dependency) => `  ${dependency.key}: ${dependency.className}Instance;`).join("\n")}\n};`
      : "",
    `${todoLines([...input.resourceTodos, ...(spec ? [] : schema.todos)], "")}const ${camel(name)} = resource<${name}Schema>({\n${resourceMeta(context, dependencies, input.operations.create.call).join("\n")}\n});`,
    `const ${itemsName} = {\n${[...schema.items, ...createdSecrets(context, input.operations.create.call).map(({ item }) => item)].join("\n")}\n} as const;`,
    binaryHelpers(
      [...requests.code, read.code, ...laterReads.map(({ code }) => code)].join(
        "\n",
      ),
      Boolean(spec),
    ),
    ...requests.code,
    read.code,
    ...laterReads.map(({ code }, i) =>
      code.replace(
        "readParams",
        `${camel(operations.laterReads![i]!.call.name)}Params`,
      ),
    ),
    ...body.helpers,
    `/**\n${summary}\n *\n * Follows the blueprint \`${blueprint.id}\` at version ${blueprint.version}.\n */\nexport const ${name} = ${camel(name)}\n  .defineSchema(${itemsName})\n  .defineOperations({\n${body.code.join("\n\n")}\n  })${derived};`,
    `export type ${name}Instance = InstanceType<typeof ${name}>;`,
  ].filter(Boolean);

  return { code: `${code.join("\n\n")}\n`, omitted };
}

/** Returns why a change of the param must never replace the resource, if it mustn't. */
export function replaceRejection(param: Param, spec: Decisions) {
  return (
    spec.fields[param.path]?.rejectReplace ??
    (param.path === "account_id" && spec.blueprint.startsWith("cloudflare/")
      ? "Restore CLOUDFLARE_ACCOUNT_ID. This resource cannot move to another account."
      : undefined)
  );
}

/**
 * Returns the params that an update resets, because it can't send them. `live`
 * is the path of the setting in the read's output, if the read returns it.
 */
export function resetParams(
  blueprint: Blueprint,
  params: Param[],
  spec: Decisions | undefined,
  read: Call,
): (Param & { live?: string })[] {
  return params
    .filter(({ path }) => spec?.fields[path]?.resetByUpdate)
    .map((param) => {
      const returned = read.returns
        .filter(isMapped)
        .find(({ field }) => field === param.path);
      return {
        ...param,
        live: returned && outputPath(blueprint, read)(returned.path),
      };
    });
}

/** Returns why deploy refuses to replace the resource, or undefined if it doesn't. */
export function replacementRejection(name: string, spec: Decisions) {
  return (
    spec.rejectReplacement ??
    (spec.deletes && `Replacing this ${name} would delete its ${spec.deletes}.`)
  );
}

// An operation says, in a TODO, each path that its call can send and its
// request leaves out, so that a draft whose call needs one doesn't look
// finished.
function withOmissions(
  operations: Operations,
  omitted: Omission[],
): Operations {
  const add = <T extends DraftOperation>(operation: T): T => ({
    ...operation,
    todos: [
      ...operation.todos,
      ...omitted
        .filter(
          (entry) =>
            entry.operation === operation.lifecycle &&
            entry.call === operation.call.name,
        )
        .map(
          (entry) =>
            `the request of ${entry.call} leaves out ${entry.path}, ${entry.reason}`,
        ),
    ],
  });
  return {
    create: add(operations.create),
    read: add(operations.read),
    update: operations.update && add(operations.update),
    laterUpdates: operations.laterUpdates?.map(add),
    laterReads: operations.laterReads?.map(add),
    delete: add(operations.delete),
    beforeDelete: operations.beforeDelete,
  };
}

/** What the resource module names from the modules that it imports. */
type ImportedNames = {
  /** The types of the methods' inputs and outputs. */
  types: string[];

  /** Whether the module reads the `values` of the blueprint's module. */
  usesValues: boolean;
  matchError: boolean;
  mappers: Set<Mapper>;

  /** Whether a request has an idempotency token. */
  makesToken: boolean;

  /** The functions of `src/resources/utils/secrets`. */
  secretHelpers: string[];

  /** Whether the read leaves out the outputs inside an input. */
  leavesOutputs: boolean;

  /** Whether the read decodes JSON. */
  decodesJson: boolean;
  dropsFilledIn: boolean;
  dropsDefaults: boolean;

  /** The functions that make deploy wait. */
  waits: string[];

  /** Whether a call can list failures in its answer. */
  checksFailures: boolean;
  keepsUnset: boolean;
  refusesLoss: boolean;
  refusesResets: boolean;
  readsOwnForm: boolean;
  dropsEmpty: boolean;
  /** The functions that find the resource in a list, if the read does. */
  findsEntry: string[];

  /** Whether the read puts lists in the order of the config. */
  ordersLists: boolean;

  /** The functions of `src/resources/utils/resource-arn`. */
  arnHelpers: string[];

  /** Whether an update sends back what the resource leaves out. */
  sendsBack: boolean;

  /** The functions of `src/resources/utils/tags`. */
  tagHelpers: string[];
};

function accountParam(context: CallContext, params: Param[]) {
  if (context.spec && context.paths.packageName === "cloudflare") {
    return params.find((param) => param.path === "account_id");
  }
}

function resourceImports(
  context: CallContext,
  input: ResourceInput,
  names: ImportedNames,
): string[] {
  const { client } = context;
  const blocks = input.dependencies.filter(
    (dependency) => dependency.blocksDelete,
  );
  const sharedLayout = isSharedLayout(context.layout);
  return importLines([
    ...(names.makesToken
      ? [{ from: "node:crypto", names: ["randomUUID"] }]
      : []),
    { from: "valibot", namespace: "v" },
    {
      from: "@notation/resource",
      names: [
        "resource",
        "ResourceNotFoundError",
        ...(context.spec?.deletionRefused
          ? ["ResourceDeletionRefusedError"]
          : []),
        ...(Object.values(context.spec?.fields ?? {}).some(
          (field) => field.rejectClear,
        )
          ? ["isUnknownAfterApply"]
          : []),
      ],
    },
    ...(accountParam(context, input.params)
      ? [{ from: "src/api/client", names: ["accountId"] }]
      : []),
    ...(names.matchError
      ? [
          {
            from: "@notation/blueprints-core",
            names: [
              "matchError",
              ...(context.spec &&
              (context.spec.notFoundEvidence !== false ||
                context.spec.parentCall !== undefined) &&
              [input.operations.read, input.operations.delete].some(
                (op) => !handlesNotFound(context, op),
              )
                ? ["errorMetadata"]
                : []),
            ],
          },
        ]
      : []),
    { from: client.serviceModule, types: names.types },
    ...(names.usesValues
      ? [
          context.layout.optional
            ? {
                from: "src/resources/utils/optional-package",
                names: ["optionalPackage"],
              }
            : { from: client.blueprintModule, names: ["values"] },
        ]
      : []),
    {
      from: context.layout.errorsModule,
      names: [
        ...names.mappers,
        ...(sharedLayout ? names.findsEntry : []),
        ...(sharedLayout ? names.waits : []),
        ...(sharedLayout && names.leavesOutputs ? ["withoutOutputs"] : []),
      ].sort(),
    },
    { from: client.clientModule, names: [client.clientName] },
    ...(names.waits.length && !sharedLayout
      ? [{ from: "src/resources/utils/wait", names: names.waits }]
      : []),
    ...(names.checksFailures
      ? [
          {
            from: sharedLayout
              ? "@notation/resource"
              : "src/resources/utils/failures",
            names: ["checkFailures"],
          },
        ]
      : []),
    ...(names.findsEntry.length && !sharedLayout
      ? [{ from: "src/resources/utils/find-entry", names: names.findsEntry }]
      : []),
    ...(names.secretHelpers.length
      ? [{ from: "src/resources/utils/secrets", names: names.secretHelpers }]
      : []),
    ...(names.ordersLists
      ? [{ from: "src/resources/utils/config-order", names: ["inConfigOrder"] }]
      : []),
    ...(names.leavesOutputs && !sharedLayout
      ? [
          {
            from: "src/resources/utils/without-outputs",
            names: ["withoutOutputs"],
          },
        ]
      : []),
    ...(names.decodesJson
      ? [
          {
            from: "src/resources/utils/decoded-json",
            names: ["withDecodedJson"],
          },
        ]
      : []),
    ...(names.dropsFilledIn
      ? [
          {
            from: "src/resources/utils/only-configured",
            names: ["withoutFilledIn"],
          },
        ]
      : []),
    ...(names.dropsDefaults
      ? [
          {
            from: "src/resources/utils/member-defaults",
            names: ["withoutDefaults"],
          },
        ]
      : []),
    ...(names.tagHelpers.length > 0
      ? [{ from: "src/resources/utils/tags", names: names.tagHelpers }]
      : []),
    ...(names.arnHelpers.length > 0
      ? [{ from: "src/resources/utils/resource-arn", names: names.arnHelpers }]
      : []),
    ...(names.sendsBack
      ? [
          {
            from: sharedLayout
              ? "@notation/resource"
              : "src/resources/utils/sent-back",
            names: ["hideSentBack"],
          },
        ]
      : []),
    ...(names.dropsEmpty
      ? [{ from: "src/resources/utils/without-empty", names: ["withoutEmpty"] }]
      : []),
    ...(names.keepsUnset
      ? [
          {
            from: sharedLayout
              ? "@notation/resource"
              : "src/resources/utils/unset-settings",
            names: ["explainUnsetSettings", "unsetSettings"],
          },
        ]
      : []),
    ...(names.refusesResets
      ? [{ from: "src/resources/utils/resets", names: ["refuseResets"] }]
      : []),
    ...(names.readsOwnForm
      ? [{ from: "src/resources/utils/own-form", names: ["withOwnForm"] }]
      : []),
    ...(names.refusesLoss
      ? [
          {
            from: "src/resources/utils/lost-limits",
            names: ["lostSettings", "refuseLostSettings"],
          },
        ]
      : []),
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
  context: CallContext,
  params: Param[],
  create: DraftOperation,
): { items: string[]; todos: string[]; usesValues: boolean } {
  const { index } = context;
  const excluded = (path: string) => {
    const field = index.get(path);
    if (field.role !== "output") return false;
    return index
      .ancestors(path)
      .some((ancestor) => index.get(ancestor).role !== "output");
  };
  // An update that takes the members of an object one by one also needs those
  // that only it requires.
  const updateRequires = (path: string) => {
    const top = topField(index, path);
    const call = params.find((param) => param.path === top)?.update?.call;
    return Boolean(
      context.spec &&
      call?.sends.some((entry) => isMapped(entry) && entry.field === path) &&
      isRequiredBy(index.get(path), call.name),
    );
  };
  const emitter = new BlueprintEmitter(
    index,
    excluded,
    (path) =>
      isRequiredBy(index.get(path), create.call.name) || updateRequires(path),
    context.layout.timestamp,
    context.spec?.omitFields,
  );

  const items = params.map((param) => {
    const choice = context.spec?.fields[param.path];
    let value = param.tags
      ? "v.record(v.string(), v.string())"
      : emitter.value(param.path);
    if (choice?.pattern) {
      value = `v.pipe(${value}, v.regex(new RegExp(${JSON.stringify(choice.pattern)})))`;
    }
    if (context.spec && param.field.type === "json" && param.required) {
      value = "v.custom<{} | null>((value) => value !== undefined)";
    }
    if (choice?.default === null) value = `v.nullable(${value})`;
    const reject = context.spec && replaceRejection(param, context.spec);
    const flags = [
      `propertyType: "${param.propertyType}"`,
      `presence: "${param.required ? "required" : "optional"}"`,
      (param.propertyType === "param" && param.immutable) ||
      param.declaredImmutable
        ? "immutable: true"
        : "",
      param.role ? `${param.role}: true` : "",
      param.field.sensitive
        ? "sensitive: true"
        : context.spec && unreadSecrets(index, param.path).length
          ? `sensitive: ${JSON.stringify(
              unreadSecrets(index, param.path).map((member) => ({
                path: sensitivePath(index, param.path, member),
              })),
            )}`
          : context.spec && secretsInside(index, param.path).length
            ? hiddenSecrets(secretsInside(index, param.path))
            : "",
      choice?.default !== undefined
        ? `default: ${Array.isArray(choice.default) ? `v.parse(${value}, ${JSON.stringify(choice.default)})` : JSON.stringify(choice.default)}`
        : "",
      reject ? `rejectReplace: () => ${JSON.stringify(reject)}` : "",
      `value: ${value}`,
    ].filter(Boolean);
    return `${todoLines(param.todos, "  ")}${jsDocOf(context.spec ? documented(param, choice?.default) : param.field, "  ")}  ${param.name}: {\n    ${flags.join(",\n    ")},\n  },`;
  });

  return { items, todos: emitter.report, usesValues: emitter.usesValues };
}

/**
 * True if deploy leaves the tags alone while the config has none. Resources
 * with such tags had `tags: false` before codegen could make the calls, so
 * deploy must not remove the tags that someone else has set since.
 */
function keepsOthers(tags: TagPlan): boolean {
  return typeof tags.target !== "string" || tags.targetArn !== undefined;
}

// Returns the field with the default to document. The default in the decisions
// replaces the blueprint's `readWhenNeverSet`. A required field has no default.
function documented({ field, required, tags }: Param, unset: unknown): Field {
  if (tags && !tags.restore && keepsOthers(tags)) {
    const warning =
      "Deploy changes the tags only if the config sets them, or did so in the last deploy. It then removes all tags that aren't in the config, also those that someone else added.";
    return {
      ...field,
      description: [field.description, warning].filter(Boolean).join(" "),
      readWhenNeverSet: undefined,
    };
  }
  if (tags?.restore) {
    const warning =
      "Each update removes the tags that aren't in the config, also those that someone else added.";
    return {
      ...field,
      description: [field.description, warning].filter(Boolean).join(" "),
      readWhenNeverSet: undefined,
    };
  }
  if (required) return { ...field, readWhenNeverSet: undefined };
  if (unset === undefined) return field;
  const value =
    typeof unset === "string" && unset ? unset : JSON.stringify(unset);
  return { ...field, readWhenNeverSet: { value } };
}

// An object's type comes from its validator, so the two can't disagree.
function paramTypes(
  context: CallContext,
  itemsName: string,
  params: Param[],
  uses: { values: boolean },
) {
  const { index, name } = context;
  const typeOf = (param: Param) =>
    param.tags
      ? "Record<string, string>"
      : parseType(param.field.type).item === "object" ||
          (context.spec && param.field.type === "json" && param.required) ||
          context.spec?.fields[param.path]?.default === null
        ? `v.InferOutput<(typeof ${itemsName})["${param.name}"]["value"]>`
        : requestType(
            index,
            param.path,
            () => true,
            uses,
            context.layout.timestamp,
          );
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
  const computed = params.filter(
    (param) => param.propertyType === "computed" && !param.role,
  );

  return [
    `export type ${name}Key = {\n${members(keys, true)}\n};`,
    `export type ${name}CreateParams = {\n${members(config)}\n};`,
    `export type ${name}UpdateParams = {\n${members(mutable)}\n};`,
    `export type ${name}ReadResult = {\n${members(computed)}\n};`,
    `export type ${name}Schema = {\n  Key: ${name}Key;\n  CreateParams: ${name}CreateParams;\n  UpdateParams: ${name}UpdateParams;\n  ReadResult: ${name}ReadResult;\n};`,
  ];
}

// A request built from the key leaves out a field that the call accepts
// without, such as a filter of a read that lists the resources. An update
// leaves out an immutable param when it sends only fields inside the param.
export function requestEntries(
  index: FieldIndex,
  operation: DraftOperation,
  params: Param[],
  source: (param: Param) => string | undefined,
  /** Gets each path that the request leaves out. */
  omitted: Omission[],
  fromKey = false,
  generated = false,
  /** Returns the expression of an output that the call requires, if known. */
  current: (field: string) => string | undefined = () => undefined,
): [string, string][] {
  const { call } = operation;
  const omit = (mappings: SentMapping[], reason: string) => {
    for (const entry of mappings) {
      omitted.push({
        operation: operation.lifecycle,
        call: call.name,
        path: entry.blueprintPath,
        reason,
      });
    }
  };
  omitted.push(...unmappedSends(operation));
  const toInput = inputPath(index.blueprint, operation);
  const sent = new Map<string, SentMapping[]>();
  for (const mapping of call.sends.filter(isMapped)) {
    const entry = {
      ...mapping,
      path: toInput(mapping.path),
      blueprintPath: mapping.path,
    };
    const top = topField(index, entry.field);
    sent.set(top, [...(sent.get(top) ?? []), entry]);
  }

  const entries: [string, string][] = [];
  for (const [top, mappings] of sent) {
    const param = params.find((param) => param.path === top);
    if (
      param?.tags ||
      (generated &&
        !param &&
        top === tagsField(index.blueprint)?.name &&
        !isRequired(index, call, mappings))
    ) {
      continue;
    }
    if (!param && operation.lifecycle === "update") {
      const whenOmitted = withoutParam(index, call, mappings);
      if (whenOmitted === "kept" && generated) continue;
      if (whenOmitted === "kept" || whenOmitted === "unrecorded") {
        omit(
          mappings,
          `since the create doesn't send ${top}${
            whenOmitted === "kept"
              ? ""
              : `. The blueprint doesn't record whether ${call.name} keeps the value of a field that it leaves out`
          }`,
        );
        continue;
      }
      // Without the version that the service compares, the update is always made.
      if (
        whenOmitted === "removed" &&
        index.get(top).precondition &&
        isSharedProvider(index.blueprint)
      ) {
        omit(mappings, `since an update doesn't compare ${top}`);
        continue;
      }
      if (whenOmitted === "removed") {
        throw new Error(
          `${call.name} sends ${top}, which the create doesn't send, and removes the value when the request leaves it out`,
        );
      }
    }
    if (!param && fromKey && !isRequired(index, call, mappings)) {
      omit(mappings, "since the request is built from the key");
      continue;
    }
    const expression = param && source(param);
    const inside = mappings.filter((entry) => entry.field !== top);
    if (!expression && param) {
      if (fromKey && !isRequiredBy(param.field, call.name)) {
        omit(mappings, "since the request is built from the key");
        continue;
      }
      if (
        param.propertyType === "computed" &&
        !isRequiredBy(param.field, call.name)
      ) {
        omit(
          mappings,
          `since ${top} is an output, which the params don't have`,
        );
        continue;
      }
      if (!fromKey && param.immutable && inside.length === mappings.length) {
        omit(mappings, "since the param is immutable");
        continue;
      }
      if (!fromKey && param.immutable && unchangedBy(param.field, call)) {
        omit(
          mappings,
          `since the param is immutable, and ${call.name} doesn't change it`,
        );
        continue;
      }
      if (!fromKey && param.immutable) {
        throw new Error(
          `${call.name} sends ${top}, which the update can't send, since the param is immutable. The blueprint doesn't record that ${call.name} leaves ${top} unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names ${call.name} would`,
        );
      }
    }
    const output = expression ? undefined : current(top);
    if (output && mappings.length === 1 && inside.length === 0) {
      entries.push([output, mappings[0]!.path]);
      continue;
    }
    if (!expression) {
      throw new Error(
        `${call.name} sends ${mappings[0]!.field}, which the request can't set`,
      );
    }
    for (const entry of mappings) {
      if (entry.field === top) {
        entries.push([binaryAs(index, top, expression, "bytes"), entry.path]);
      }
    }
    if (inside.length > 0) {
      entries.push(...insideEntries(index, call, top, expression, inside));
    }
  }
  return entries;
}

function isRequired(index: FieldIndex, call: Call, mappings: Mapping[]) {
  return mappings.some((entry) =>
    isRequiredBy(index.get(entry.field), call.name),
  );
}

/**
 * Returns what an update does to a field that no param has, because only the
 * update can send it, when the request leaves the field out. The create leaves
 * such a field at the provider's default, so an update can lose only a value
 * that was set outside deploy. `unrecorded` means that the blueprint doesn't
 * say, and `required` that the call refuses the request.
 */
function withoutParam(
  index: FieldIndex,
  call: Call,
  mappings: Mapping[],
): "required" | "kept" | "removed" | "unrecorded" {
  if (isRequired(index, call, mappings)) return "required";
  return call.onOmittedFields ?? "unrecorded";
}

/**
 * Returns the paths of the idempotency tokens that a request sends. Each request
 * gets a new token. A token made from the config could match an older request,
 * and the service would then answer with that request's resource.
 */
function newTokens(context: CallContext, operation: DraftOperation): string[] {
  const replayToken =
    operation.lifecycle === "create" ? context.spec?.replayToken : undefined;
  return operation.call.sends.flatMap((entry) =>
    isToken(entry) &&
    (("required" in entry && entry.required) || entry.path === replayToken)
      ? [entry.path]
      : [],
  );
}

/**
 * Returns the options with which a read asks for parts of the resource that AWS
 * leaves out by default, such as `include: ["TAGS"]` of an ECS service. Without
 * them, deploy would take the tags for missing and never remove one. A read
 * doesn't ask for what deploy doesn't compare, such as the value of an API key,
 * unless an update sends it back.
 */
function includedParts(
  context: Pick<CallContext, "blueprint" | "spec">,
  { lifecycle, call }: DraftOperation,
  params: Param[],
): [string, string][] {
  const { blueprint, spec } = context;
  if (!spec || blueprint.provider !== "AWS" || lifecycle !== "read") return [];
  return call.sends.flatMap((entry): [string, string][] => {
    if (isMapped(entry) || !("type" in entry)) return [];
    const { path, type } = entry;
    if (/^include$/i.test(path) && type === "list<enum>" && entry.values) {
      const values = entry.values.map(
        (value) => `${JSON.stringify(value)} as const`,
      );
      return [[`[${values.join(", ")}]`, path]];
    }
    const part = /^(?:include|show)(\w+)$/i.exec(path)?.[1]?.toLowerCase();
    const isSentBack = Object.keys(spec.sendBack).some(
      (field) => field.toLowerCase() === part,
    );
    return type === "boolean" &&
      (isSentBack ||
        params.some(
          (param) =>
            param.propertyType === "param" &&
            !param.immutable &&
            !param.field.sensitive &&
            !spec.fields[param.path]?.writeOnly &&
            param.path.toLowerCase() === part,
        ))
      ? [["true", path]]
      : [];
  });
}

/** Whether a request entry is an idempotency token without a field. */
function isToken(entry: Call["sends"][number]): boolean {
  return (
    !isMapped(entry) &&
    /^(client|idempotency|clientRequest|creatorRequest|request)(Token|Id)$/i.test(
      entry.path,
    ) &&
    (/token$/i.test(entry.path) ||
      /idempoten|unique/i.test(("text" in entry && entry.text) || ""))
  );
}

/**
 * Returns why `replayToken` can't be `path`. Every claim of the blueprint about
 * a repeated create must mention a token. Otherwise the create might also return
 * an existing resource for another reason, such as its name.
 */
function tokenReplayProblem(
  blueprint: Blueprint,
  creation: BlueprintOperation,
  create: Call,
  path: string,
): string | undefined {
  const entry = create.sends.find((send) => send.path === path);
  if (blueprint.provider !== "AWS" || !entry || !isToken(entry)) {
    return `${create.name} has no idempotency token ${path}`;
  }
  const existing = creation.onCreateIfExists;
  const answers = [existing?.sameInput, existing?.differentInput];
  const claims = Object.values(existing?.claims ?? {});
  if (
    answers.includes("changed") ||
    !answers.includes("kept") ||
    !claims.length ||
    claims.some(({ statement }) => !/token/i.test(statement))
  ) {
    return `The blueprint doesn't say that ${create.name} keeps a resource only for a repeated token`;
  }
}

/**
 * Returns why the decisions can't give a request entry a fixed value, if so. The
 * value must not decide which resource a call finds, nor hide a field of the
 * config.
 */
function sentValueProblem(
  blueprint: Blueprint,
  operation: DraftOperation,
  path: string,
  value: Decisions["sendValues"][number]["value"],
): string | undefined {
  const { call, lifecycle } = operation;
  const entry = call.sends.find((send) => send.path === path);
  if (blueprint.provider === "Cloudflare") {
    return "a Cloudflare call can't have one";
  }
  if (!entry) return "the call doesn't take it";
  if (isMapped(entry)) return `it sets ${entry.field} of the resource`;
  if (path.includes("[")) return "it is in an entry of a list";
  const required = "required" in entry && entry.required;
  if (
    isToken(entry) ||
    delayPaths(call).includes(path) ||
    /^dry_?run$/i.test(path) ||
    (lifecycle === "read" && !required && isReadOption(call, path))
  ) {
    return "codegen decides what to send for it";
  }
  const { type, values } = entry as { type?: string; values?: string[] };
  const list = /^list<(.*)>$/.exec(type ?? "")?.[1];
  const entries = Array.isArray(value) ? value : [value];
  const expected = {
    boolean: "boolean",
    integer: "number",
    long: "number",
    number: "number",
    string: "string",
    enum: "string",
  }[list ?? type ?? ""];
  if (
    Boolean(list) !== Array.isArray(value) ||
    entries.some(
      (one) =>
        typeof one !== expected || (values && !values.includes(String(one))),
    )
  ) {
    return `the value isn't ${values ? `one of ${values.join(", ")}` : `of the type ${type}`}`;
  }
  return undefined;
}

/** Whether the decisions give the value to this operation. */
function isValueOf(
  entry: Pick<Decisions["sendValues"][number], "call" | "operation">,
  { call, lifecycle }: DraftOperation,
): boolean {
  return (
    entry.call === call.name && (entry.operation ?? lifecycle) === lifecycle
  );
}

/**
 * Returns the input that a request option belongs to, if any. One call can take
 * it without a mapping when another call sets the field with it, and a fixed
 * value would then hide what the config says.
 */
function fieldOfOption(index: FieldIndex, path: string): string | undefined {
  const mapped = index.blueprint.calls
    .flatMap((call) => call.sends)
    .filter(isMapped)
    .find((entry) => entry.path === path);
  if (mapped) return mapped.field;
  return index
    .children("")
    .find(
      (field) =>
        index.get(field).role === "input" &&
        field.toLowerCase() === path.toLowerCase(),
    );
}

/** Returns the values that the decisions say a request always has. */
function sentValues(
  { spec }: CallContext,
  operation: DraftOperation,
): [string, string][] {
  return (spec?.sendValues ?? [])
    .filter((entry) => isValueOf(entry, operation))
    .map(({ path, value }) => [fixedValue(value), path]);
}

function fixedValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(fixedValue).join(", ")}]`;
  // A literal type, because the client has one for the values of an enum.
  return `${JSON.stringify(value)}${typeof value === "string" ? " as const" : ""}`;
}

/** Matches a list of the entries that a call failed for. */
const FAILURES =
  /^(un(successful|processed)\w*|fail(ures|ed)\w*|errors|errorEntries|invalid\w+s|\w+(errors|failures|errordetails))$/i;

/**
 * Matches what a Cloudflare call reports about itself inside a result. The
 * client checks only the `success` and the `errors` next to the result.
 */
const CLOUDFLARE_FAILURES =
  /^result\.(success|errors?|un(successful|processed)\w*|fail(ures|ed)\w*|invalid\w*)$/;

/** A mapping whose path is in the method's input, with the blueprint's path. */
type SentMapping = Mapping & { blueprintPath: string };

/**
 * Returns the paths at which a call lists the entries of the request that it
 * failed for. Such a call answers without an error. A list that the read maps to
 * the same field is a part of the resource's state.
 */
function failurePaths(
  blueprint: Blueprint,
  { call }: DraftOperation,
  read: DraftOperation,
): string[] {
  if (isSharedProvider(blueprint)) return [];
  if (blueprint.provider === "Cloudflare") {
    const reported = call.returns
      .filter((entry) => !isMapped(entry))
      .map(({ path }) => path.split("[]")[0]!)
      .filter((path) => CLOUDFLARE_FAILURES.test(path));
    return [...new Set(reported)].map(outputPath(blueprint, call));
  }
  const fields = read.call.returns.filter(isMapped).map(({ field }) => field);
  // Some blueprints have only the members of the entries, as `failed[].reason`.
  const listOf = (path: string) => path.split("[]")[0]!;
  // A member such as `failed[].id` can map to the key, which isn't a list.
  const state = call.returns
    .filter(isMapped)
    .filter(
      ({ path, field }) =>
        fields.includes(field) &&
        (path.replace(/\[\]$/, "") === listOf(path) || field.includes("[]")),
    )
    .map(({ path }) => listOf(path));
  const paths = call.returns
    .map(({ path }) => listOf(path))
    .filter((path) => !state.includes(path))
    .filter((path) => FAILURES.test(path));
  return [...new Set(paths)];
}

/** Returns the statements that throw if a call lists failures. */
function failureChecks(
  context: CallContext,
  operation: DraftOperation,
  read: DraftOperation,
): string[] {
  if (!context.spec) return [];
  return failurePaths(context.blueprint, operation, read).map(
    (path) =>
      `checkFailures(${JSON.stringify(operation.call.name)}, output${context.blueprint.provider === "AWS" ? "" : "?"}${propertyAccess(path)});`,
  );
}

// A send that no field maps has no value in the params. A send whose members
// are mapped, such as SetQueueAttributes' `Attributes`, is sent with them.
function unmappedSends(operation: DraftOperation): Omission[] {
  const { call } = operation;
  const mapped = call.sends.filter(isMapped).map((entry) => entry.path);
  return call.sends
    .filter((entry) => !isMapped(entry))
    .filter(
      (entry) =>
        !mapped.some(
          (path) =>
            path.startsWith(`${entry.path}.`) ||
            path.startsWith(`${entry.path}[`),
        ),
    )
    .map((entry) => {
      const required = "required" in entry && entry.required;
      const text = "text" in entry && entry.text ? `. ${entry.text}` : "";
      return {
        operation: operation.lifecycle,
        call: call.name,
        path: entry.path,
        reason: `which no field maps${required ? `, though ${call.name} requires it` : ""}${text}`,
      };
    });
}

/**
 * Whether a request of the call can leave out the field without changing it:
 * the call accepts a request without it, and the blueprint records that the
 * call keeps the field. The field is createOnly, so no call changes it, or
 * its ignoredOnUpdateBy names the call, which ignores the field on an
 * existing resource. Without that record, a call that sends the whole
 * resource may clear a field that the request leaves out. An `updatedBy`
 * that doesn't name the call isn't that record, as the blueprint format
 * doesn't say that the list names every call that changes the field.
 */
function unchangedBy(field: Field, call: Call): boolean {
  if (isRequiredBy(field, call.name)) return false;
  return (
    field.createOnly === true ||
    (field.ignoredOnUpdateBy?.calls.includes(call.name) ?? false)
  );
}

/**
 * Whether an update repeats the value that the create sent, because it takes a
 * field that it isn't known to change, such as the type of the resource. The
 * param is immutable, so the value is always the same. Without it, the call
 * could refuse the request or reset the field.
 *
 * An object can have members that the update doesn't take, so it is repeated
 * only if the call requires it. A token such as `UpdateToken` changes with each
 * update, and a field such as `Condition` or `VersionBump` is about one request.
 * For a provider other than AWS, the decisions must say that a change replaces
 * the resource.
 */
export function repeats(
  blueprint: Blueprint,
  field: Field,
  call: Call,
  choice?: Decisions["fields"][string],
): boolean {
  if (isUpdated(field)) return false;
  if (isRequiredBy(field, call.name)) return true;
  if (unchangedBy(field, call)) return false;
  return blueprint.provider === "AWS"
    ? !/\b(object|json)\b/.test(field.type) &&
        !/(token|hash|etag|version(id)?|condition|bump)$/i.test(field.name)
    : Boolean(choice?.replace || choice?.rejectReplace);
}

/** Whether an update sends the param only because it repeats the value. */
function isRepeated(
  { blueprint, index }: Context,
  param: Param,
  call: Call,
  spec: Decisions,
): boolean {
  return (
    !param.role &&
    !param.tags &&
    param.immutable &&
    param.propertyType === "param" &&
    sentFields(index, call).includes(param.path) &&
    repeats(blueprint, param.field, call, spec.fields[param.path])
  );
}

/** Whether a call is known to change the field or one of its members. */
function isUpdated(field: Field): boolean {
  return Boolean(field.updatedBy?.length || field.fields?.some(isUpdated));
}

// The fields that a call sends inside a param's object go in one object, such
// as `durable_objects: params.DurableObjects && { namespace_id: ... }`, so
// that the request leaves the object out when the param is unset. When they
// aren't in one object of the request, each is sent on its own.
function insideEntries(
  index: FieldIndex,
  call: Call,
  top: string,
  expression: string,
  mappings: Mapping[],
): [string, string][] {
  const value = /^[\w$.]+!?$/.test(expression) ? expression : `(${expression})`;
  const inEntries = mappings.filter((entry) => entry.field.includes("[]"));
  const inside = mappings.filter((entry) => !inEntries.includes(entry));
  const projected =
    inEntries.length > 0
      ? entryProjections(index, call, top, value, inEntries)
      : [];
  if (inside.length === 0) return projected;

  const access = (entry: Mapping, optional: boolean) =>
    `${value}${memberAccess(entry.field.slice(top.length + 1), optional)}`;

  const segments = inside.map((entry) => entry.path.split("."));
  const shared: string[] = [];
  for (const [i, name] of segments[0]!.entries()) {
    if (segments.some((path) => path.length <= i + 1 || path[i] !== name)) {
      break;
    }
    shared.push(name);
  }
  if (shared.length === 0) {
    return [
      ...projected,
      ...inside.map((entry): [string, string] => [
        binaryAs(
          index,
          entry.field,
          access(entry, !expression.endsWith("!")),
          "bytes",
        ),
        entry.path,
      ]),
    ];
  }

  const object = literal(
    inside.map((entry, i) => [
      binaryAs(index, entry.field, access(entry, false), "bytes"),
      segments[i]!.slice(shared.length).join("."),
    ]),
    call.name,
  );
  return [...projected, [`${value} && ${object}`, shared.join(".")]];
}

// A param can't hold bytes, as the reconciler records params and a class
// instance such as Uint8Array isn't durable. So a binary field is a string
// param, which a request sends as its UTF-8 bytes, and a read decodes. The
// helpers that convert them are named so that no property access matches.
const BINARY_HELPERS = { bytes: "utf8Bytes", text: "utf8Text" } as const;

function hasBinary(index: FieldIndex, path: string): boolean {
  const field = index.get(path);
  if (parseType(field.type).item === "binary") return true;
  if (!field.fields) return false;
  return index
    .children(index.container(path))
    .some((member) => hasBinary(index, member));
}

/**
 * Returns the expression of the field's value with each binary value in it
 * converted to bytes for a request, or to text from a response. An object
 * with a binary member is copied with the member converted, and a list or a
 * map with binary entries is mapped.
 */
function binaryAs(
  index: FieldIndex,
  path: string,
  expression: string,
  to: keyof typeof BINARY_HELPERS,
): string {
  if (!hasBinary(index, path)) return expression;
  const field = index.get(path);
  const { collections, item } = parseType(field.type);

  const entry = (value: string): string => {
    if (item === "binary") return `${BINARY_HELPERS[to]}(${value})`;
    const members = index
      .children(index.container(path))
      .filter((member) => index.get(member).role !== "output" || to === "text")
      .filter((member) => hasBinary(index, member))
      .map((member) => {
        const name = index.get(member).name;
        const converted = binaryAs(
          index,
          member,
          `${value}${propertyAccess(name)}`,
          to,
        );
        return `${propertyKey(name)}: ${converted}`;
      });
    return `${value} && { ...${value}, ${members.join(", ")} }`;
  };

  const wrap = (value: string, depth: number): string => {
    if (depth === collections.length) return entry(value);
    const name = `entry${depth}`;
    const inner = wrap(name, depth + 1);
    if (collections[depth] === "list") {
      return `${value}?.map((${name}) => ${inner})`;
    }
    return `${value} && Object.fromEntries(Object.entries(${value}).map(([key${depth}, ${name}]) => [key${depth}, ${inner}]))`;
  };

  const value = /^[\w$.?]+$/.test(expression) ? expression : `(${expression})`;
  return wrap(value, 0);
}

/** Escapes the line breaks and tabs of a pattern, which would end a comment. */
const onOneLine = (text: string) =>
  text.replace(/[\n\r\t]/g, (character) =>
    JSON.stringify(character).slice(1, -1),
  );

/** The helpers that `binaryAs` calls in the code, with a TODO. */
function binaryHelpers(code: string, generated: boolean): string {
  const uses = (name: string) =>
    new RegExp(`(?<![\\w$.])${name}\\(`).test(code);
  const helpers: string[] = [];
  if (uses(BINARY_HELPERS.bytes)) {
    helpers.push(
      `function ${BINARY_HELPERS.bytes}(text: string): Uint8Array;`,
      `function ${BINARY_HELPERS.bytes}(text: string | undefined): Uint8Array | undefined;`,
      `function ${BINARY_HELPERS.bytes}(text: string | undefined): Uint8Array | undefined {\n  return text === undefined ? undefined : new TextEncoder().encode(text);\n}`,
    );
  }
  if (uses(BINARY_HELPERS.text)) {
    helpers.push(
      `function ${BINARY_HELPERS.text}(bytes: Uint8Array): string;`,
      `function ${BINARY_HELPERS.text}(bytes: Uint8Array | null | undefined): string | undefined;`,
      `function ${BINARY_HELPERS.text}(bytes: Uint8Array | null | undefined): string | undefined {\n  return bytes == null ? undefined : new TextDecoder().decode(bytes);\n}`,
    );
  }
  if (helpers.length === 0) return "";
  if (generated) return helpers.join("\n");
  return `${todoLines(
    [
      "a binary field is a string param, which a request sends as its UTF-8 bytes and a read decodes as UTF-8. Change the encoding when the param holds other data, such as base64",
    ],
    "",
  )}${helpers.join("\n")}`;
}

/** `.a?.b` for `a.b`, with `?.` before the first name too when `optional`. */
function memberAccess(path: string, optional: boolean): string {
  return path
    .split(".")
    .map((name, i) => `${i > 0 || optional ? "?" : ""}${propertyAccess(name)}`)
    .join("");
}

// A request can send a list whose entries are built from the entries of a
// list param, such as Lambda's `Layers`, a list of ARNs, from the `Arn` of
// each entry of the param `Layers`. Each list of the request becomes a `map`
// over the param. A field in a list inside an entry, and a list param sent to
// a request path without a list, are refused, as no request entry matches
// one entry of the param.
function entryProjections(
  index: FieldIndex,
  call: Call,
  top: string,
  value: string,
  mappings: Mapping[],
): [string, string][] {
  const lists = new Map<string, [string, string][]>();
  for (const entry of mappings) {
    const member = entry.field.startsWith(`${top}[].`)
      ? entry.field.slice(top.length + 3)
      : undefined;
    const [list, rest, ...more] = entry.path.split("[]");
    if (
      parseType(index.get(top).type).collections[0] !== "list" ||
      member === undefined ||
      member.includes("[]") ||
      rest === undefined ||
      more.length > 0
    ) {
      throw new Error(
        `${call.name} sends ${entry.field}, a field of an entry of a list in ${top}, which the request can't set`,
      );
    }
    const entries = lists.get(list!) ?? [];
    entries.push([
      binaryAs(
        index,
        entry.field,
        `entry${memberAccess(member, false)}`,
        "bytes",
      ),
      rest.replace(/^\./, ""),
    ]);
    lists.set(list!, entries);
  }

  return [...lists].map(([list, entries]) => {
    const whole = entries.find(([, path]) => path === "");
    if (whole && entries.length > 1) {
      throw new Error(
        `${call.name} sends ${list}[] as a value, and also values inside its entries`,
      );
    }
    const built = whole ? whole[0] : `(${literal(entries, call.name)})`;
    return [`${value}?.map((entry) => ${built})`, list];
  });
}

/**
 * Whether a call fails without the param. The call can also take a required
 * member of the param by itself, such as the ARN in a permissions boundary. It
 * is then made only when this param changes.
 */
function needsValue(index: FieldIndex, { path, field }: Param, call: Call) {
  return (
    isRequiredBy(field, call.name) ||
    (sentFields(index, call).every(
      (other) => other === path || index.get(other).createOnly,
    ) &&
      call.sends
        .filter(isMapped)
        .some(
          (entry) =>
            index.ancestors(entry.field)[0] === path &&
            isRequiredBy(index.get(entry.field), call.name),
        ))
  );
}

// A param left out of the config is unset with the value that the blueprint
// lists for the update call.
function updateSource(
  index: FieldIndex,
  update: DraftOperation,
  repeated: Param[],
  spec?: Decisions,
) {
  return (param: Param) => {
    if (param.role) return `key.${param.name}`;
    if (repeated.some(({ path }) => path === param.path)) {
      return `params.${param.name}`;
    }
    if (param.immutable) return undefined;
    if (spec) {
      const choice = spec.fields[param.path];
      const secrets = secretsInside(index, param.path);
      const value = secrets.length
        ? `checkedSecrets(params.${param.name}, ${JSON.stringify(secrets)})`
        : `params.${param.name}`;
      if (choice?.clear !== undefined) {
        return `${value} ?? ${JSON.stringify(choice.clear)}`;
      }
      if (
        param.clear ||
        (choice?.rejectClear && needsValue(index, param, update.call))
      ) {
        return `${value}!`;
      }
      return `${value}${choice?.default === null ? " ?? undefined" : ""}`;
    }
    const unset = param.field.clearRequest?.value;
    if (
      unset !== undefined &&
      param.field.clearedBy?.includes(update.call.name)
    ) {
      return `params.${param.name} ?? ${unset}`;
    }
    return `params.${param.name}`;
  };
}

// The read and the delete share one builder when they send the same key.
function requestBuilders(
  context: CallContext,
  params: Param[],
  operations: Operations,
  shape: ReadShape,
): {
  code: string[];
  types: string[];
  /** The calls whose request takes the output of a read. */
  takesOutput: Set<string>;
  sameKey: boolean;
  keySent: boolean;
  omitted: Omission[];
} {
  const { name, client } = context;
  const omitted: Omission[] = [];
  const { create, read } = operations;
  const updates = updatesOf(operations);
  const fromKey = (param: Param) =>
    param.role ? `key.${param.name}` : undefined;
  // Some calls require an output from the last read, such as a lock token, and
  // refuse the change if the resource has changed since.
  const current = (field: string) => {
    const member = shape.members.find(
      (entry) => entry.field === field && !entry.path.includes("["),
    );
    return context.spec &&
      context.blueprint.provider === "AWS" &&
      context.index.get(field).role === "output" &&
      member
      ? `output.${member.path.replace(/\./g, "?.")}`
      : undefined;
  };
  const withOutput = (entries: [string, string][]) =>
    entries.some(([expression]) => expression.startsWith("output."))
      ? `, output: ${readOutputType(client.outputType(read.call), shape)}`
      : "";

  const createEntries = requestEntries(
    context.index,
    create,
    params,
    (param) => {
      if (param.propertyType === "computed") return undefined;
      const unset = context.spec?.fields[param.path]?.default === null;
      return `params.${param.name}${unset ? " ?? undefined" : ""}`;
    },
    omitted,
    false,
    Boolean(context.spec),
  );
  const tags = params.find((param) => param.tags);
  if (tags) createEntries.push(tagsOnCreate(tags));
  const tokens = (operation: DraftOperation): [string, string][] =>
    context.spec
      ? [
          ...newTokens(context, operation).map((path): [string, string] => [
            "randomUUID()",
            path,
          ]),
          ...delayPaths(operation.call).map((path): [string, string] => [
            String(context.spec!.applyImmediately),
            path,
          ]),
          ...sentValues(context, operation),
        ]
      : [];
  createEntries.push(...tokens(create));
  const readEntries = requestEntries(
    context.index,
    read,
    params,
    fromKey,
    omitted,
    true,
  );
  const laterReads = (operations.laterReads ?? []).map(
    (later) =>
      `const ${camel(later.call.name)}Request = (key: ${name}Key): ${client.inputType(later.call)} => (${literal(
        [
          ...requestEntries(
            context.index,
            later,
            params,
            fromKey,
            omitted,
            true,
            true,
          ),
          ...includedParts(context, later, params),
          ...sentValues(context, later),
        ],
        later.call.name,
      )});`,
  );
  for (const { path, values } of shape.options ?? []) {
    readEntries.push([
      `[${values.map((value) => `${JSON.stringify(value)} as const`).join(", ")}]`,
      path,
    ]);
  }
  readEntries.push(
    ...includedParts(context, read, params).filter(
      ([, path]) => !shape.options?.some((option) => option.path === path),
    ),
  );
  readEntries.push(...sentValues(context, read));
  const deleteEntries = requestEntries(
    context.index,
    operations.delete,
    params,
    fromKey,
    omitted,
    true,
    Boolean(context.spec),
    current,
  );
  deleteEntries.push(...tokens(operations.delete));
  const sameKey = JSON.stringify(readEntries) === JSON.stringify(deleteEntries);
  const request = (operation: DraftOperation, entries: [string, string][]) =>
    literal(entries, operation.call.name);
  // An AWS client's type is a union if the call needs one of several fields, such
  // as `MetricName` or `Metrics`. The params don't say which, and the service
  // refuses a request without any.
  // It also requires the new name of a rename, such as `NewClusterIdentifier`,
  // because the blueprint maps it to the key. The service doesn't.
  const leavesOutNewName = (call: Call) => {
    const names = context.blueprint.calls
      .find((entry) => entry.name === call.name)!
      .sends.filter(isMapped)
      .filter((entry) => context.keys.includes(entry.field));
    return names.some(
      ({ path, field }) =>
        names.some((other) => other.field === field && other.path !== path) &&
        !call.sends.some((sent) => sent.path === path),
    );
  };
  const asInput = ({ call }: DraftOperation) =>
    context.spec &&
    context.blueprint.provider === "AWS" &&
    (call.requiresAtLeastOneOf || call.inputChoices || leavesOutNewName(call))
      ? ` as ${client.inputType(call)}`
      : "";

  const takesOutput = new Set<string>();
  if (withOutput(deleteEntries)) takesOutput.add(operations.delete.call.name);
  const types = [
    client.inputType(create.call),
    ...(operations.laterReads ?? []).map(({ call }) => client.inputType(call)),
  ];
  const code = [
    ...laterReads,
    `const createRequest = (\n  params: ${name}CreateParams,\n): ${client.inputType(create.call)} => (${request(create, createEntries)}${asInput(create)});`,
  ];
  for (const update of updates) {
    const repeated = context.spec
      ? params.filter((param) =>
          isRepeated(context, param, update.call, context.spec!),
        )
      : [];
    const paramsType = [
      `${name}UpdateParams`,
      ...(repeated.length
        ? [
            `Pick<${name}CreateParams, ${repeated.map((param) => JSON.stringify(param.name)).join(" | ")}>`,
          ]
        : []),
    ].join(" & ");
    const updateEntries = requestEntries(
      context.index,
      update,
      // Another update sends the other params.
      context.spec
        ? params.map((param) => ({
            ...param,
            immutable: param.immutable || param.update !== update,
          }))
        : params,
      updateSource(context.index, update, repeated, context.spec),
      omitted,
      false,
      Boolean(context.spec),
      current,
    );
    updateEntries.push(
      ...tokens(update),
      ...(update.sendsBack ?? []).map(({ sent, path }): [string, string] => [
        sent,
        path,
      ]),
    );
    types.push(client.inputType(update.call));
    if (withOutput(updateEntries)) takesOutput.add(update.call.name);
    code.push(
      `const ${updateRequest(updates, update)} = (\n  key: ${name}Key,\n  params: ${paramsType}${withOutput(updateEntries)},\n): ${client.inputType(update.call)} => (${request(update, updateEntries)}${asInput(update)});`,
    );
  }
  code.push(
    sameKey
      ? `const keyRequest = (key: ${name}Key) => (${request(read, readEntries)});`
      : `const readRequest = (key: ${name}Key) => (${request(read, readEntries)});\n\nconst deleteRequest = (key: ${name}Key${withOutput(deleteEntries)}) => (${request(operations.delete, deleteEntries)});`,
  );

  return {
    code,
    types,
    takesOutput,
    sameKey,
    keySent: readEntries.length > 0,
    omitted,
  };
}

/** Returns the name of the function that builds an update's request. */
function updateRequest(updates: DraftOperation[], update: DraftOperation) {
  return updates.length > 1
    ? `${camel(/^\w+$/.test(update.call.name) ? update.call.name : update.call.clientFunction!)}Request`
    : "updateRequest";
}

/** Returns the access to a path in the output, or "" for the whole output. */
function memberOf(path: string): string {
  return path && `.${path.replace(/\./g, "?.")}`;
}

// A draft sets `nullWhen` wherever the API model allows null, which doesn't say
// what null means.
function saysUnset(nullWhen: string): boolean {
  return (
    /\bunset\b|(\b(not|never)|n't) (been )?set\b/i.test(nullWhen) &&
    !/API model allows/i.test(nullWhen)
  );
}

/**
 * Returns the default to use when the provider reads an unset param as null.
 * Otherwise, every plan would show a change from null to the default.
 */
export function valueOfNull(param: Param, spec: Decisions) {
  const value = spec.fields[param.path]?.default;
  return param.field.readWhenNeverSet?.value === "null" && value !== null
    ? value
    : undefined;
}

/**
 * Returns the default of each optional member inside an input that an AWS read
 * returns, by the path of the member. AWS fills these in, so a read has more
 * members than the config.
 */
function memberDefaults(
  index: FieldIndex,
  spec: Decisions,
  params: Param[],
  isRead: (name: string) => boolean,
): Record<string, unknown> {
  if (index.blueprint.provider !== "AWS") return {};
  const compared = params.filter(
    ({ path, name, propertyType, immutable, tags }) =>
      propertyType === "param" &&
      !immutable &&
      !tags &&
      isRead(name) &&
      // These decisions already leave out what AWS fills in.
      !spec.fields[path]?.filledIn &&
      !spec.emptyWhenUnset[path],
  );
  return Object.fromEntries(
    index.paths().flatMap((path) => {
      const param = compared.find(
        (param) => param.path === topField(index, path),
      );
      const { role, sensitive, type, readWhenNeverSet } = index.get(path);
      const value = readWhenNeverSet?.value;
      if (
        !param ||
        param.path === path ||
        role !== "input" ||
        sensitive ||
        value === undefined
      ) {
        return [];
      }
      return [
        [
          `${param.name}${path.slice(param.path.length)}`,
          defaultOf(type, value),
        ],
      ];
    }),
  );
}

/** Returns the default of a field, which a blueprint can write without quotes if it is text. */
function defaultOf(type: string, value: string): unknown {
  return (type === "string" || type === "enum") && !value.startsWith('"')
    ? value
    : JSON.parse(value);
}

/**
 * Returns the outermost outputs inside an input, which the provider adds to the
 * value, such as the time of the next backup in the settings of a backup.
 */
function outputsInside(index: FieldIndex, path: string): string[] {
  if (index.get(path).role === "output") return [];
  const isOutput = (member: string) => index.get(member).role === "output";
  return index
    .paths()
    .filter(
      (member) =>
        isOutput(member) &&
        index.ancestors(member).includes(path) &&
        !index.ancestors(member).some(isOutput),
    );
}

function readParams(
  context: CallContext,
  read: DraftOperation,
  params: Param[],
  readValues: Map<string, string>,
  shape: ReadShape,
): { code: string; type: string; takesConfig: boolean } {
  const type = context.client.outputType(read.call);
  const entries = params
    .filter((param) => readValues.has(param.name))
    .map((param) => {
      const value = binaryAs(
        context.index,
        param.path,
        `output${memberOf(readValues.get(param.name)!)}`,
        "text",
      );
      const unset = param.clear
        ? null
        : context.spec && valueOfNull(param, context.spec);
      const outputs = context.spec
        ? [
            ...outputsInside(context.index, param.path).map((path) =>
              path.slice(param.path.length).replace(/^\./, ""),
            ),
            ...Object.keys(context.spec.fields[param.path]?.addedMembers ?? {}),
          ]
        : [];
      const own = outputs.length
        ? `withoutOutputs(${value}, ${JSON.stringify(outputs)})`
        : value;
      const input = context.spec?.emptyWhenUnset[param.path]
        ? `withoutEmpty(${own})`
        : own;
      const secrets = context.spec
        ? secretsInside(context.index, param.path)
        : [];
      const whole = secrets.length
        ? `withSecrets(${input}, config?.${param.name}, ${JSON.stringify(secrets)})`
        : input;
      return `  ${param.name}: ${whole}${unset === undefined ? "" : ` ?? ${JSON.stringify(unset)}`},`;
    });
  const config = entries.some((entry) => entry.includes("config?."))
    ? `, config?: ${context.name}CreateParams`
    : "";

  return {
    code: `const readParams = (output: ${context.spec ? readOutputType(type, shape) : shape.list === undefined ? type : listEntryType(type, shape.list)}${config}) => ({\n${entries.join("\n")}\n});`,
    type,
    takesConfig: config !== "",
  };
}

/** Returns the type of the resource in a generated read, as it was found. */
function readOutputType(type: string, { list }: ReadShape): string {
  return list === undefined
    ? `NonNullable<${type}>`
    : listEntryType(type, list);
}

/**
 * Returns the type of an entry of the list at `list` in the type `output`,
 * such as `NonNullable<NonNullable<Output["result"]>["domains"]>[number]`, or
 * `Output[number]` when `list` is `""`.
 */
function listEntryType(output: string, list: string): string {
  if (list === "") return `${output}[number]`;
  const member = list
    .split(".")
    .reduce(
      (type, name) => `NonNullable<${type}[${JSON.stringify(name)}]>`,
      output,
    );
  return `${member}[number]`;
}

// When a key is sent as a list entry, such as `logGroupIdentifiers[0]`, the
// response has only that resource, so the first page holds it.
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
  if (read.call.pageParameter && !asksForKey) {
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
  deletedWhenSet?: string,
  generated = false,
): { check: string; value: string; todos: string[] } {
  if (generated || shape.list === undefined) {
    const deleted = shape.members.find(
      (entry) => entry.field === deletedWhenSet,
    );
    const missing = [
      "!output",
      ...(deleted
        ? [`output.${deleted.path.replace(/\./g, "?.")} != null`]
        : []),
      // The search of a list leaves out the deleted resources itself.
      ...(shape.deleted && shape.list === undefined
        ? [isDeleted("output", shape.deleted)]
        : []),
    ].join(" || ");
    return {
      check: `      if (${missing}) {\n        throw new ResourceNotFoundError("${name} was not found");\n      }`,
      value: "output",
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
    check: `      const entry = output?.${shape.list ? `${shape.list.replace(/\./g, "?.")}?.` : ""}${lookup};\n      if (!entry) {\n        throw new ResourceNotFoundError("${name} was not found");\n      }`,
    value: "entry",
    todos:
      conditions.length > 0
        ? []
        : [
            `find the resource's entry, since the entries of ${shape.list || "the list"} have no field of the key`,
          ],
  };
}

function isDeleted(
  output: string,
  { path, values }: NonNullable<ReadShape["deleted"]>,
): string {
  return `${JSON.stringify(values)}.includes(String(${output}.${path.replace(/\./g, "?.")}))`;
}

// Each operation makes its call in a try, whose catch handles the errors that
// the operation expects and throws what an error mapper returns for every
// other error.
function operationBodies(
  context: CallContext,
  operations: Operations,
  takesOutput: Set<string>,
  sameKey: boolean,
  readTodos: string[],
  lookup: { check: string; value: string },
  tags: TagsCode | undefined,
  shape: ReadShape,
  params: Param[],
  /** The statements that return the create's result from its call's `output`. */
  created: string[] | undefined,
  /** Whether `readParams` takes the config too. */
  takesConfig: boolean,
  /** The defaults of the members inside the params, by path. */
  defaults: Record<string, unknown>,
): {
  code: string[];
  /** The functions that the operations share, if any. */
  helpers: string[];
  matchError: boolean;
  mappers: Set<Mapper>;
} {
  const { create, read, update } = operations;
  const remove = operations.delete;
  const { client, spec } = context;
  const { waits } = shape;
  const keys = params.filter((param) => param.role);
  const mappers = new Set<Mapper>();
  if (created?.some((line) => line.includes("mapToCreatedError("))) {
    mappers.add("mapToCreatedError");
  }
  let matchError = false;

  const call = (operation: DraftOperation, request: string) =>
    `${client.method(operation.call)}(${request})`;
  const tryCall = (
    statement: string,
    handler: string[],
    mapper: Mapper,
    setup = true,
  ) => {
    mappers.add(mapper);
    return [
      ...(setup && client.setup ? [`      ${client.setup}`] : []),
      "      try {",
      `        ${statement}`,
      "      } catch (error) {",
      ...handler.map((line) => `        ${line}`),
      "      }",
    ].join("\n");
  };
  // `known` is the blueprint's entry of the error, which `notFound` reads.
  const handler = (operation: DraftOperation, notFound: string[]) => {
    if (!spec && !handlesNotFound(context, operation)) {
      return ["throw mapToStandardError(error);"];
    }
    matchError = true;
    const isStrict =
      spec?.notFoundEvidence === false && !handlesNotFound(context, operation);
    if (isStrict && operation !== remove && spec.parentCall) {
      const parent = context.blueprint.calls.find(
        ({ name }) => name === spec.parentCall,
      )!;
      const request = parent.sends
        .filter(isMapped)
        .flatMap(({ path, field }) => {
          const param = keys.find((key) => key.path === field);
          return param ? [`${JSON.stringify(path)}: key.${param.name}`] : [];
        });
      return [
        `const known = matchError(error, ${client.method(operation.call)});`,
        "if (errorMetadata(error)?.status !== 404) {",
        "  throw mapToStandardError(error, { known });",
        "}",
        "// The token might not see the parent. Only if it does is the resource missing.",
        `await ${client.method(parent)}({ ${request.join(", ")} }).catch(() => {`,
        "  throw mapToStandardError(error, { known });",
        "});",
      ];
    }
    if (isStrict && operation !== remove) {
      return [
        `throw mapToStandardError(error, { known: matchError(error, ${client.method(operation.call)}) });`,
      ];
    }
    const known = `matchError(error, ${client.method(operation.call)})`;
    const missing = '{ kind: "not found" as const }';
    // The blueprint can list a 404 without saying what it means. Then the
    // evidence of the decisions counts, and not the kind of that error.
    const hasVague404 =
      isSharedLayout(context.layout) &&
      context.blueprint.errors.some(
        ({ kind, status, calls }) =>
          status === 404 &&
          kind === "unknown" &&
          (!calls || namesCall(calls, operation.call.name)),
      );
    return [
      ...(hasVague404 && !isStrict && !handlesNotFound(context, operation)
        ? [
            `const matched = ${known};`,
            'const isVague = !matched || matched.kind === "unknown";',
          ]
        : []),
      isStrict || handlesNotFound(context, operation)
        ? `const known = ${known};`
        : hasVague404
          ? `const known = isVague && errorMetadata(error)?.status === 404 ? ${missing} : matched;`
          : `const known = ${known} ?? (errorMetadata(error)?.status === 404 ? ${missing} : undefined);`,
      ...notFound,
    ];
  };

  const unordered = Object.keys(spec?.unordered ?? {}).map((path) => {
    const top = topField(context.index, path);
    const { name } = params.find((param) => param.path === top)!;
    return `${name}${path.slice(top.length)}`;
  });
  const inOrderOfConfig = (value: string) =>
    unordered.length
      ? `inConfigOrder(${value}, params, ${JSON.stringify(unordered)})`
      : value;
  const hasDefaults = Object.keys(defaults).length > 0;
  const withoutDefaults = (value: string) =>
    hasDefaults
      ? `withoutDefaults(${value}, params, ${JSON.stringify(defaults)})`
      : value;
  const readRequest = `${sameKey ? "keyRequest" : "readRequest"}(key)`;
  // A GraphQL answer has no status, so a delete whose blueprint has no `not
  // found` error can't tell a missing resource from a real failure. Nor can a
  // delete whose 404 the decisions don't trust.
  const unsettledDelete =
    (isGraphql(remove.call) || spec?.notFoundEvidence === false) &&
    !handlesNotFound(context, remove);
  const checksOf = (operation: DraftOperation) =>
    failureChecks(context, operation, read);
  // The statements that make a call whose output isn't used otherwise.
  const make = (operation: DraftOperation, request: string) => {
    const checks = checksOf(operation);
    const made = `await ${call(operation, request)};`;
    return checks.length
      ? [`const output = ${made}`, ...checks].join("\n        ")
      : made;
  };
  const encoded = params.filter(({ path }) => {
    const choice = spec?.fields[path];
    return choice?.urlEncoded || choice?.reformatted;
  });
  const filledIn = params.filter(({ path }) => spec?.fields[path]?.filledIn);
  const stored = params.filter(({ path }) => spec?.fields[path]?.storedAs);
  const names = (chosen: Param[]) =>
    JSON.stringify(chosen.map(({ name }) => name));
  const inForm = (value: string) => {
    const decoded = encoded.length
      ? `withDecodedJson(${value}, params, ${names(encoded)})`
      : value;
    if (stored.length) {
      const forms = stored.map(({ name, path }) => [
        name,
        spec!.fields[path]!.storedAs!.form,
      ]);
      return `withOwnForm(${decoded}, params, ${JSON.stringify(Object.fromEntries(forms))})`;
    }
    return filledIn.length
      ? `withoutFilledIn(${decoded}, params, ${names(filledIn)})`
      : decoded;
  };
  const limits = params.filter((param) => spec?.fields[param.path]?.refuseLoss);
  const limitNames = JSON.stringify(limits.map(({ name }) => name));
  const limitRule = `{ names: ${limitNames}, lists: ${limitNames} }`;
  const resets = resetParams(context.blueprint, params, spec, read.call).map(
    ({ name, live }) =>
      `${name}: [params.${name}${live ? `, current${memberOf(live)}` : ""}]`,
  );
  const readArguments =
    takesConfig ||
    encoded.length ||
    filledIn.length ||
    stored.length ||
    unordered.length ||
    hasDefaults
      ? `, ${waits?.create ? "context" : "_context"}, params`
      : waits?.create
        ? ", context"
        : "";
  // A list answers without an error when it has no such resource.
  const sharedRead = Boolean(
    tags ||
    operations.beforeDelete ||
    (spec &&
      (limits.length > 0 ||
        updatesOf(operations).some(({ keeps }) => keeps?.length) ||
        encoded.length > 0 ||
        filledIn.length > 0 ||
        stored.length > 0 ||
        resets.length > 0 ||
        unordered.length > 0 ||
        hasDefaults ||
        params.some((param) => param.clear) ||
        checksOf(remove).length > 0 ||
        shape.list !== undefined ||
        shape.deleted ||
        shape.waits ||
        takesOutput.size ||
        spec.parentCall !== undefined ||
        unsettledDelete)),
  );
  const preflight =
    // A create can also return only secrets. The key then comes from the config.
    spec && !keys.some((param) => param.propertyType === "computed")
      ? sharedRead
        ? `
      const existing = await readOutput(params).catch((error) => {
        if (ResourceNotFoundError.is(error)) return undefined;
        throw error;
      });
      if (existing) {
        throw new Error("Refusing to take over an existing ${context.name}.");
      }`
        : `\n${tryCall(
            `await ${call(read, sameKey ? "keyRequest(params)" : "readRequest(params)")};
           throw new Error("Refusing to take over an existing ${context.name}.");`,
            handler(read, [
              'if (known?.kind !== "not found") { throw mapToStandardError(error, { known }); }',
            ]),
            "mapToStandardError",
          )}`
      : context.lookup
        ? `
      if (await findExisting(params)) {
        throw new Error("Refusing to take over an existing ${context.name} with the same ${lookupNames(context, params)}.");
      }`
        : "";
  const outputFor = ({ call }: DraftOperation) =>
    takesOutput.has(call.name) ? ", await readOutput(key)" : "";
  // An update that sends something back reads it before the `try`, so that the
  // catch can hide it.
  const sendUpdate = (op: DraftOperation, request: string, setup: boolean) => {
    const { sendsBack = [], keeps = [] } = op;
    const refusal = [
      limits.length
        ? `      refuseLostSettings("This ${context.name}", lostSettings(readParams(current), { patch, params, state }, ${limitRule}));\n`
        : "",
      resets.length
        ? `      refuseResets("${context.name}", { ${resets.join(", ")} });\n`
        : "",
    ].join("");
    if (!sendsBack.length && !keeps.length) {
      const checked = operations.laterUpdates?.length ? "" : sameKind;
      return (
        checked +
        (refusal &&
          `      const current = await readOutput(key);\n${refusal}`) +
        tryCall(
          make(op, `${request}(key, params${outputFor(op)})`),
          ["throw mapToStandardError(error);"],
          "mapToStandardError",
          setup,
        )
      );
    }
    const reads = (operations.laterReads ?? []).filter((later) =>
      keeps.some(({ name }) => later.values.has(name)),
    );
    const own = `readParams(current${takesConfig ? ", params" : ""})`;
    const values = inForm(
      reads.length
        ? `{ ...${own}, ${reads.map((later) => `...(await ${camel(later.call.name)}Read(key))`).join(", ")} }`
        : own,
    );
    const names = JSON.stringify(keeps.map(({ name }) => name));
    const pairs = (spec?.exclusive ?? [])
      .filter((pair) => keeps.some(({ path }) => pair.includes(path)))
      .map((pair) =>
        pair.map((path) => params.find((param) => param.path === path)!.name),
      );
    // The service accepts such a setting only with some values of another one.
    const accepted = keeps.flatMap(({ name, path, field }) => {
      const when = field.acceptedWhen;
      const partner = spec?.fields[path]?.sentBackWith;
      const values = !partner && when && "is" in when ? when.is : null;
      const decider = partner ?? (values ? when?.field : undefined);
      const other = params.find((param) => param.path === decider);
      if (!other) return [];
      const fallback = spec?.fields[other.path]?.default;
      const rule = [
        other.name,
        values,
        ...(fallback == null ? [] : [fallback]),
      ];
      return [[name, rule] as const];
    });
    const rules = [
      ...(pairs.length || accepted.length ? [pairs] : []),
      ...(accepted.length ? [Object.fromEntries(accepted)] : []),
    ]
      .map((rule) => `, ${JSON.stringify(rule)}`)
      .join("");
    let error = "mapToStandardError(error)";
    if (sendsBack.length) {
      const sent = sendsBack.map(({ value }) =>
        value.replace(/^output\b/, "current"),
      );
      error = `hideSentBack(${error}, [${sent.join(", ")}])`;
    }
    if (keeps.length) error = `explainUnsetSettings(${error}, unset)`;
    return [
      "      const current = await readOutput(key);",
      ...(refusal ? [refusal.trimEnd()] : []),
      ...(keeps.length
        ? [
            `      const unset = unsetSettings(patch, params, ${values}, ${names}${rules});`,
          ]
        : []),
      tryCall(
        make(
          op,
          `${request}(key, ${keeps.length ? "{ ...params, ...unset }" : "params"}${takesOutput.has(op.call.name) ? ", current" : ""})`,
        ),
        [`throw ${error};`],
        "mapToStandardError",
        setup,
      ),
    ].join("\n");
  };
  const deleteRequest = `${sameKey ? "keyRequest" : "deleteRequest"}(key${outputFor(remove)})`;
  const inList = Boolean(spec) && shape.list !== undefined;
  const outputType = inList
    ? listEntryType(client.outputType(read.call), shape.list!)
    : client.outputType(read.call);
  const readOutput = `      let output: ${outputType} | undefined;\n${tryCall(
    inList
      ? `output = await ${findInList(context, client, read.call, readRequest, shape, keys, spec?.keyFields)};`
      : `output = await ${call(read, readRequest)};`,
    handler(read, [
      `if (known?.kind !== "not found") {`,
      "  throw mapToStandardError(error, { known });",
      "}",
    ]),
    "mapToStandardError",
  )}\n${lookup.check}`;
  const before = operations.beforeDelete;
  const removal = waits?.delete || before?.wait;
  const helpers: string[] = [];
  if (context.lookup) {
    helpers.push(existingLookup(context, context.lookup, params));
    matchError = true;
    mappers.add("mapToStandardError");
  }
  if (sharedRead) {
    helpers.push(
      `const readOutput = async (key: ${context.name}Key) => {\n${readOutput}\n      return ${lookup.value};\n};`,
      ...(tags?.list
        ? [
            `const readTags = async (target: string) => {\n${tryCall(
              `return await ${tags.list.code};`,
              [
                `const known = matchError(error, ${client.method(tags.list.call)});`,
                // The read has found the resource, so `not found` can come from
                // a wrong target. Deploy would make the resource again if it
                // took that for a missing resource.
                "throw mapToStandardError(error, { known });",
              ],
              "mapToStandardError",
            )}\n};`,
          ]
        : []),
    );
  }
  const config = takesConfig ? ", params" : "";
  // The read has found the resource, so this can't be for a missing one. Deploy
  // would make the resource again if it took the error for that.
  const laterReads = (operations.laterReads ?? []).map((later) => {
    const own = camel(later.call.name);
    helpers.push(
      `const ${own}Read = async (key: ${context.name}Key) => {\n${tryCall(
        `return ${own}Params(await ${call(later, `${own}Request(key)`)});`,
        [
          `const known = matchError(error, ${client.method(later.call)});`,
          "throw mapToStandardError(error, { known });",
        ],
        "mapToStandardError",
      )}\n};`,
    );
    return `, ...(await ${own}Read(key))`;
  });
  const later = laterReads.join("");
  // An update or a delete by the key would change another kind of resource.
  const sameKind = shape.others ? "      await readOutput(key);\n" : "";
  const checked = tags?.beforeCreate
    ? `\n      // Without the ARN, deploy couldn't read or change the tags of the new resource.\n      ${tags.beforeCreate}`
    : "";
  const code = [
    `${todoLines([...create.todos, ...(spec ? [] : createTodos(context, create))], "    ")}    create: async (params) => {${checked}${preflight}\n${tryCall(
      created
        ? [
            `const output = await ${call(create, "createRequest(params)")};`,
            ...created,
          ].join("\n        ")
        : make(create, "createRequest(params)"),
      spec
        ? [
            "const known = matchError(error);",
            'if (known?.kind === "already exists") throw error;',
            "throw mapToStandardCreateError(error, { known });",
          ]
        : ["throw mapToStandardCreateError(error);"],
      "mapToStandardCreateError",
      !preflight || sharedRead || Boolean(context.lookup),
    )}\n    },`,
    `${todoLines(readTodos, "    ")}    read: async (key${readArguments}) => {\n${
      sharedRead
        ? `      const output = await readOutput(key);\n${waits?.create ? checkState(waits.create) : ""}      return ${inForm(withoutDefaults(inOrderOfConfig(`{ ...key, ...readParams(output${config})${later}${tags ? `, ${tags.name}: ${tags.read}` : ""} }`)))};`
        : `${readOutput}\n      return { ...key, ...readParams(${lookup.value}${config})${later} };`
    }\n    },`,
    ...(update || tags ? [updateOperation()] : []),
    `${todoLines(remove.todos, "    ")}    delete: async (key${removal ? ", _state, context" : ""}) => ${body(removal)}\n${waits?.delete ? untilGone(waits.delete.failed) : ""}${sameKind}${before ? prepared(before) : ""}${tryCall(
      deleted(),
      handler(remove, [
        ...(checksOf(remove).length
          ? ["if (ResourceNotFoundError.is(error)) return;"]
          : []),
        ...(spec && unsettledDelete
          ? [
              "const existing = await readOutput(key).catch((readError) => {",
              "  if (ResourceNotFoundError.is(readError)) return undefined;",
              "  throw readError;",
              "});",
              "if (!existing) return;",
            ]
          : [`if (known?.kind === "not found") return;`]),
        ...(spec?.deletionRefused
          ? [
              'if (known?.kind === "refused") {',
              `  throw new ResourceDeletionRefusedError((error as Error).message + ${JSON.stringify(". " + spec.deletionRefused)}, { cause: error });`,
              "}",
            ]
          : []),
        "throw mapToStandardError(error, { known });",
      ]),
      "mapToStandardError",
      !before,
    )}${waits?.delete ? `\n      throw waiting("the service to delete ${context.name}", context, { deleting: true });` : ""}\n    ${bodyEnd(removal)},`,
  ];
  return { code, helpers, matchError, mappers };

  // The read throws if the resource is gone, as after an earlier attempt.
  function deleted(): string {
    const checks = checksOf(remove);
    if (!checks.length) return `await ${call(remove, deleteRequest)};`;
    return `const output = await ${call(remove, deleteRequest)};
        try {
          ${checks.join("\n          ")}
        } catch (error) {
          await readOutput(key);
          throw error;
        }`;
  }

  // An operation that waits keeps its context when a call has to be repeated.
  function body(waits: unknown): string {
    return waits ? "keepContext(context, async () => {" : "{";
  }

  function bodyEnd(waits: unknown): string {
    return waits ? "})" : "}";
  }

  function checkState(wait: StateWait): string {
    return `      checkState("${context.name}", output.${wait.path.replace(/\./g, "?.")}, ${JSON.stringify({ changing: wait.changing, failed: wait.failed })}, context);\n`;
  }

  // The first attempt makes the call, and the later ones check the result.
  function untilGone(failed: StateWait | undefined): string {
    return `      if (context?.deleting) {
        const output = await readOutput(key).catch((error) => {
          if (ResourceNotFoundError.is(error)) return undefined;
          throw error;
        });
        if (!output) return;
${failed ? checkState(failed) : ""}        throw waiting("the service to delete ${context.name}", context);
      }
`;
  }

  // Makes the call that the delete needs first. The attempts after it wait for
  // its result, and don't make it again. The call can find no resource although
  // the read does, such as a part that is already gone. The delete goes on then.
  function prepared({ call, when, entries, wait }: BeforeDelete): string {
    const operation: DraftOperation = { lifecycle: "delete", call, todos: [] };
    const reason = `"${call.name} of ${context.name}"`;
    const made = tryCall(
      make(operation, literal(entries, call.name)),
      handler(operation, [
        'if (known?.kind !== "not found") throw mapToStandardError(error, { known });',
        ...(wait ? ["found = false;"] : []),
      ]),
      "mapToStandardError",
      false,
    );
    return `${client.setup ? `      ${client.setup}\n` : ""}      const current = await readOutput(key).catch((error) => {
        if (ResourceNotFoundError.is(error)) return undefined;
        throw error;
      });
      if (!current) return;
      const needed = ${JSON.stringify(when.values)}.includes(String(current.${when.path.replace(/\./g, "?.")}));
${
  wait
    ? `      if (context?.preparing) {
        const state = String(current.${wait.path.replace(/\./g, "?.")});
        checkState("${context.name}", state, ${JSON.stringify({ changing: [], failed: wait.failed })}, context);
        if (needed || !${JSON.stringify(wait.ready)}.includes(state)) throw waiting(${reason}, context);
      } else `
    : "      "
}if (needed) {
${wait ? "        let found = true;\n" : ""}${made}
${wait ? `        if (found) throw waiting(${reason}, context, { preparing: true });\n` : ""}      }
${
  wait?.changing.length
    ? `      else checkState("${context.name}", String(current.${wait.path.replace(/\./g, "?.")}), ${JSON.stringify({ changing: wait.changing, failed: [] })}, context);\n`
    : ""
}`;
  }

  // `rejectChange` compares the config with the params of the last finished
  // deploy. They lack a value that an interrupted update might have set, but
  // the next patch contains its field.
  function refusedRemovals(): string {
    return params
      .filter((param) => spec?.fields[param.path]?.rejectClear)
      .map(
        ({ path, name }) =>
          `      if (${JSON.stringify(name)} in patch && params.${name} === undefined) throw new Error(${JSON.stringify(spec!.fields[path]!.rejectClear)});`,
      )
      .join("\n");
  }

  function updateOperation(): string {
    if (
      operations.laterUpdates?.length ||
      params.some((param) => param.clear)
    ) {
      return updateOperations();
    }
    const wait = update && waits?.updates[0];
    const sent = update && sendUpdate(update, "updateRequest", !tags);
    const main = wait
      ? `      if (context?.updated) {
        const output = await readOutput(key);
${checkState(wait)}      } else {
${sent}
        throw waiting("the service to update ${context.name}", context, { updated: true });
      }`
      : sent;
    const last = limits.length ? ", state" : wait ? ", _state, context" : "";
    const refused = refusedRemovals();
    if (!tags) {
      return `${todoLines(update!.todos, "    ")}    update: async (key, ${refused || update!.keeps?.length || limits.length ? "patch" : "_patch"}, params${last}) => ${body(wait)}\n${refused ? `${refused}\n` : ""}${main}\n    ${bodyEnd(wait)},`;
    }
    return [
      `    update: async (key, patch, params${last}) => ${body(wait)}`,
      ...(refused ? [refused] : []),
      ...(client.setup ? [`      ${client.setup}`] : []),
      ...(main
        ? [
            `      if (Object.keys(patch).some((name) => name !== "${tags.name}")) {`,
            main,
            "      }",
          ]
        : []),
      ...tagUpdate(tags),
      `    ${bodyEnd(wait)},`,
    ].join("\n");
  }

  // `done` counts the updates whose calls an earlier attempt has made, so that
  // the attempt after a wait makes only the later ones.
  function updateOperations(): string {
    const updates = updatesOf(operations);
    const waiting = updates.some((_, i) => waits?.updates[i]);
    const refused = refusedRemovals();
    const steps = updates.map((op, i) => {
      const names = params
        .filter((param) => param.update?.call.name === op.call.name)
        .map((param) => `${JSON.stringify(param.name)} in patch`);
      const wait = waits?.updates[i];
      const cleared = params.find(
        (param) => param.clear && param.update?.call.name === op.call.name,
      );
      const set = sendUpdate(op, updateRequest(updates, op), false);
      const sent = cleared
        ? `if (params.${cleared.name} == null) {\n${removed(cleared)}\n} else {\n${set}\n}`
        : set;
      return `${todoLines(op.todos, "      ")}      if (${names.join(" || ")}) {
${waiting ? `        if (done < ${i + 1}) {\n` : ""}${sent}
${
  wait
    ? `          throw waiting("the service to update ${context.name}", context, { done: ${i + 1} });
        }
        if (done === ${i + 1}) {
          const output = await readOutput(key);
${checkState(wait)}        }`
    : waiting
      ? "        }"
      : ""
}
      }`;
    });
    return [
      `    update: async (key, patch, params${waiting ? ", _state, context" : ""}) => ${body(waiting)}`,
      ...(refused ? [refused] : []),
      ...(client.setup ? [`      ${client.setup}`] : []),
      ...(waiting
        ? [
            '      const done = typeof context?.done === "number" ? context.done : 0;',
          ]
        : []),
      ...(sameKind ? [sameKind.trimEnd()] : []),
      ...steps,
      ...(tags ? tagUpdate(tags) : []),
      `    ${bodyEnd(waiting)},`,
    ].join("\n");
  }

  // The service can refuse the call if an interrupted update or someone else has
  // already removed the value.
  function removed({ name, clear }: Param): string {
    const request = literal(
      clear!.sends.filter(isMapped).map((entry): [string, string] => {
        const key = keys.find((param) => param.path === entry.field)!;
        return [`key.${key.name}`, entry.path];
      }),
      clear!.name,
    );
    return tryCall(
      `await ${client.method(clear!)}(${request});`,
      [
        "const output = await readOutput(key);",
        `if (readParams(output).${name} !== null) throw mapToStandardError(error);`,
      ],
      "mapToStandardError",
      false,
    );
  }

  function tagUpdate(tags: TagsCode): string[] {
    return [
      ...(tags.restore
        ? ["      // The update might have removed the tags."]
        : [`      if (!("${tags.name}" in patch)) return;`]),
      ...(tags.needsOutput
        ? ["      const output = await readOutput(key);"]
        : []),
      `      const target = ${tags.target};`,
      ...(tags.targetArn ? [`      const targetArn = ${tags.targetArn};`] : []),
      `      const current = ${tags.current};`,
      tryCall(
        `await replaceTags(current, params.${tags.name} ?? {}, { untag: (keys) => ${tags.untag}, tag: (tags) => ${tags.tag} });`,
        ["throw mapToStandardError(error);"],
        "mapToStandardError",
        false,
      ),
    ];
  }
}

/** Returns the expression that finds the resource in the pages of a list. */
function findInList(
  { blueprint, index, layout, spec }: CallContext,
  client: ClientWriter,
  call: Call,
  request: string,
  { list, others, members, deleted, failures }: ReadShape,
  keys: Param[],
  /** The fields that the decisions add to the key. */
  added: string[] = [],
): string {
  const own = keys.flatMap((param) => {
    // The request has selected the place. An entry can have it in another form,
    // such as the ARN of a cluster that the config gives by name.
    const isSent = call.sends.some(
      (entry) => isMapped(entry) && entry.field === param.path,
    );
    if (added.includes(param.path) && isSent) return [];
    const member = members.find((entry) => entry.field === param.path);
    return member && !member.path.includes("[")
      ? [
          [
            `entry${member.path && `.${member.path.replace(/\./g, "?.")}`}`,
            `key.${param.name}`,
            param.path,
          ] as const,
        ]
      : [];
  });
  const sent = sentFields(index, call);
  const sentParts = own.flatMap(([, , field], i) =>
    sent.includes(field) ? [i] : [],
  );
  const options =
    blueprint.provider !== "AWS"
      ? `, { needsList: true${sentParts.length ? `, sent: [${sentParts.join(", ")}]` : ""} }`
      : "";
  return listSearch(
    client,
    call,
    request,
    { list, others, deleted, failures },
    own.map(([entry]) => entry),
    own.map(([, key]) => key),
    { page: listPage(blueprint, call, list!, spec) ?? undefined, options },
  );
}

/** Returns the expression that finds the entry with the wanted values. */
function listSearch(
  client: ClientWriter,
  call: Call,
  request: string | undefined,
  { list, others, deleted, failures }: Omit<ReadShape, "members">,
  found: string[],
  wanted: string[],
  { page, options = "" }: { page?: ListPage; options?: string } = {
    page: pageOf(call) ?? undefined,
  },
): string {
  const inPage = (path: string) => `page.${path.replace(/\./g, "?.")}`;
  // An answer can leave out the flag, and then its cursor decides.
  const next =
    page?.returned &&
    (page.more
      ? `${inPage(page.more)} !== false ? ${inPage(page.returned)} : undefined`
      : `page.${page.returned}`);
  const at = (list: string) =>
    `page${list ? `.${list.replace(/\./g, "?.")}` : ""}`;
  const entries = at(list!);
  const keyOf = `(entry) => [${found.join(", ")}]`;
  const taken = others?.map((list) => `...(${at(list)} ?? []).map(${keyOf})`);
  const failed = failures?.map(
    ({ list, missing }) =>
      `...(${at(list)} ?? [])${missing ? `.filter((entry) => !${isDeleted("entry", missing)})` : ""}`,
  );
  const live = deleted && `.filter((entry) => !${isDeleted("entry", deleted)})`;
  // Keeps the difference between no list and an empty one.
  const listed = live
    ? options
      ? `${entries} && ${entries}${live}`
      : `${entries}?${live}`
    : entries;
  if (page?.numbered) {
    return `findInPages(async (number) => { const page = await ${client.method(call)}({ ${request ? `...${request}, ` : ""}page: number }); return { entries: ${listed}, info: page.result_info }; }, ${keyOf}, [${wanted.join(", ")}]${options})`;
  }
  const input = page?.sent
    ? `{ ${request ? `...${request}, ` : ""}${page.sent}: token }`
    : (request ?? "{}");
  const answer = [
    `entries: ${listed}`,
    ...(next ? [`next: ${next}`] : []),
    ...(page?.more ? [`more: ${inPage(page.more)}`] : []),
    ...(taken ? [`others: [${taken.join(", ")}]`] : []),
    ...(failed ? [`failures: [${failed.join(", ")}]`] : []),
  ].join(", ");
  return `findEntry(async (${page?.sent ? "token" : ""}) => { const page = await ${client.method(call)}(${input}); return { ${answer} }; }, ${keyOf}, [${wanted.join(", ")}]${options})`;
}

/** The code that reads and changes a resource's tags. */
type TagsCode = {
  /** The name of the param. */
  name: string;

  /** The expression of the tags in a read, which has the read's `output`. */
  read: string;

  /** The expression of the ARN or ID that the tag calls take. */
  target: string;

  /** The expression of the ARN, if the tag calls take it next to a name. */
  targetArn?: string;

  /** The statement that refuses a key from the config that the ARN can't have. */
  beforeCreate?: string;

  /** The expression of the tags before an update, which has the `target`. */
  current: string;

  /** Whether the update needs the read's `output` for these expressions. */
  needsOutput: boolean;

  /** Whether every update sets the tags, as another call might remove them. */
  restore: boolean;

  /** The call that reads the tags of the `target`, if the read doesn't. */
  list?: { call: Call; code: string };
  tag: string;
  untag: string;
};

function tagsCode(
  context: CallContext,
  read: DraftOperation,
  params: Param[],
  shape: ReadShape,
): TagsCode | undefined {
  const param = params.find((param) => param.tags);
  if (!param) return undefined;
  const plan = param.tags!;
  const { client } = context;
  const access = (path: string) =>
    `output.${path.replace(/\./g, "?.").replace(/\[(\d+)\]/g, "?.[$1]")}`;

  const keyOf = (path: string) =>
    params.find((param) => param.role && param.path === path)!;
  const returned = (path: string) =>
    `tagTarget(${access(shape.members.find((entry) => entry.field === path)!.path)}, ${JSON.stringify(path)})`;
  const built = typeof plan.target === "string" ? undefined : plan.target;
  const key = params.find((param) => param.role && param.path === plan.target);
  const target =
    typeof plan.target !== "string"
      ? `await resourceArn(${JSON.stringify(plan.target.template)}, { ${plan.target.fields.map((path) => `${path}: key.${keyOf(path).name}`).join(", ")} })`
      : key
        ? `key.${key.name}`
        : returned(plan.target);
  // The service assigns the other fields.
  const chosen = (built?.fields ?? []).filter(
    (path) => keyOf(path).propertyType === "param",
  );

  const request = (
    call: { call: Call; target: string; arn?: string },
    entries: [string, string][] = [],
  ) =>
    `${client.method(call.call)}(${literal([["target", call.target], ...(call.arn ? [["targetArn", call.arn] as [string, string]] : []), ...entries], call.call.name)})`;

  let inRead = "";
  let list: TagsCode["list"];
  if (plan.list) {
    const { page, tags } = plan.list;
    const output = tagsIn(access(tags), plan.list.shape);
    list = {
      call: plan.list.call,
      code: page
        ? `allTags(async (token) => { const output = await ${request(plan.list, [["token", page.sent]])}; return { tags: ${output}, next: output.${page.returned} }; })`
        : `${request(plan.list)}.then((output) => ${output})`,
    };
    inRead = `await readTags(${target})`;
  } else {
    const own = shape.members.find(
      (entry) => topField(context.index, entry.field) === plan.path,
    );
    if (!own) {
      throw new Error(`${read.call.name} returns no ${plan.path}`);
    }
    inRead = tagsIn(access(own.path.split("[]")[0]!), tagShape(param.field)!);
  }

  const { member: keyMember } = plan.untag;
  return {
    name: param.name,
    read: inRead,
    target,
    current: plan.list ? "await readTags(target)" : inRead,
    targetArn: plan.targetArn && returned(plan.targetArn),
    beforeCreate: chosen.length
      ? `checkArnParts({ ${chosen.map((path) => `${path}: params.${keyOf(path).name}`).join(", ")} });`
      : undefined,
    needsOutput: !(key || built) || !plan.list,
    restore: plan.restore ?? false,
    list,
    tag: request(plan.tag, [
      [
        plan.tag.shape === "map"
          ? "tags"
          : `tagList(tags, ${JSON.stringify(plan.tag.shape.key)}, ${JSON.stringify(plan.tag.shape.value)}) ?? []`,
        plan.tag.tags,
      ],
    ]),
    untag: request(plan.untag, [
      [
        keyMember ? `keys.map((${keyMember}) => ({ ${keyMember} }))` : "keys",
        plan.untag.keys,
      ],
    ]),
  };
}

/** Returns the expression of the tags by key from a response's tags. */
function tagsIn(expression: string, shape: TagShape): string {
  return shape === "map"
    ? `tagsOfMap(${expression})`
    : `tagsOfList(${expression}, ${JSON.stringify(shape.key)}, ${JSON.stringify(shape.value)})`;
}

/** Returns the expression and the request path of the tags in a create. */
function tagsOnCreate({ name, tags }: Param): [string, string] {
  const { path, shape, resourceType } = tags!.create;
  const source = `params.${name}`;
  if (resourceType) {
    return [
      `tagSpecifications(${source}, ${JSON.stringify(resourceType)})`,
      path,
    ];
  }
  return [
    shape === "map"
      ? `tagMap(${source})`
      : `tagList(${source}, ${JSON.stringify(shape.key)}, ${JSON.stringify(shape.value)})`,
    path,
  ];
}

// The functions of the provider package's module of tag helpers.
const TAG_HELPERS = [
  "allTags",
  "replaceTags",
  "tagList",
  "tagMap",
  "tagSpecifications",
  "tagTarget",
  "tagsOfList",
  "tagsOfMap",
];

function tagHelpers(code: string): string[] {
  return TAG_HELPERS.filter((name) => new RegExp(`\\b${name}\\(`).test(code));
}

function arnHelpers(code: string): string[] {
  return ["checkArnParts", "resourceArn"].filter((name) =>
    code.includes(`${name}(`),
  );
}

/**
 * Returns the statements that return the key that the provider assigns, read
 * from the create call's `output`, or undefined when the provider assigns no
 * key.
 */
function createdKey(
  context: CallContext,
  create: DraftOperation,
  params: Param[],
): string[] | undefined {
  const { blueprint } = context;
  const assigned = params.filter(
    (param) => param.role && param.propertyType === "computed",
  );
  const secrets = createdSecrets(context, create.call);
  if (assigned.length === 0 && secrets.length === 0) return undefined;

  // A create that sends one entry of a list body answers with a list too. The
  // blueprint doesn't record that the answer has an entry for each entry of
  // the request, so the create checks that it has one.
  const shared = isSharedLayout(context.layout);
  const oneEntry =
    (!context.spec || shared) && sendsOneEntry(blueprint, create.call);
  let inList = false;
  // The call succeeded, so the resource may exist.
  const unknownOutcome = (error: string) =>
    shared ? `mapToCreatedError(${error})` : error;
  const toOutput = outputPath(blueprint, create.call);
  const guards: string[] = [];
  const members = [...assigned, ...secrets].map((param) => {
    const returned = create.call.returns
      .filter(isMapped)
      .find((entry) => entry.field === param.path);
    if (!returned) {
      throw new Error(
        `${create.call.name} doesn't return ${param.path}, a key that ${blueprint.provider} assigns`,
      );
    }
    let path = toOutput(returned.path);
    if (oneEntry && path.startsWith("[].")) {
      inList = true;
      path = path.slice(3);
    } else if (context.spec && !shared) {
      // `generate` has checked that the create makes one resource.
      const entry = /^([^[]*)\[\]\.?([^[]*)$/.exec(path);
      if (entry) {
        const list = entry[1]
          ? `output.${entry[1].replace(/\./g, "?.")}`
          : "output";
        const member = entry[2]?.replace(/\./g, "?.");
        const shown = param.field.sensitive
          ? "${created.length} values"
          : '[${created.join(", ")}]';
        guards.push(
          `const created = ${list}${member ? `?.map((entry) => entry.${member})` : ""} ?? [];`,
          `if (created.length !== 1 || created[0] == null${param.field.type === "string" ? ' || created[0] === ""' : ""}) { throw new Error(\`Create returned ${shown} instead of one ${param.name}. Check the provider before retrying.\`); }`,
        );
        return `${param.name}: created[0]`;
      }
    }
    if (path.includes("[]")) {
      throw new Error(
        `${create.call.name} returns ${param.path} at ${returned.path}, in a list, so the draft can't tell which entry is the resource's`,
      );
    }
    const access = path && path.split(".").map(propertyAccess).join("");
    const source = `${inList ? "output[0]!" : "output"}${access}`;
    // Deploy records the key before it reports that a secret is missing. An
    // error here would lose the key.
    if (secrets.some((secret) => secret.path === param.path)) {
      return `${param.name}: ${inList ? "output[0]" : "output"}${path && memberAccess(path, true)}!`;
    }
    if (context.spec && shared && !inList) {
      const optional = `output${path && memberAccess(path, true)}`;
      guards.push(
        `if (${optional} == null${param.field.type === "string" ? ` || ${source} === ""` : ""}) { throw mapToCreatedError(new Error("Create did not return ${param.name}. Check the provider before retrying.")); }`,
      );
    } else if (context.spec) {
      guards.push(
        `if (output == null || ${source} == null${param.field.type === "string" ? ` || ${source} === ""` : ""}) { throw ${unknownOutcome(`new Error("Create did not return ${param.name}. Check the provider before retrying.")`)}; }`,
      );
    }
    return `${param.name}: ${source}`;
  });

  const value = `return { ${members.join(", ")} };`;
  if (!inList) return [...guards, value];
  return [
    `if (${shared ? "output?.length" : "output.length"} !== 1) {`,
    `  throw ${unknownOutcome(`new Error(\`${create.call.clientFunction ?? create.call.name} answered with \${output${shared ? "?" : ""}.length} entries for a request of one\`)`)};`,
    "}",
    ...guards,
    value,
  ];
}

/**
 * Returns the secrets that the create call returns, such as the value of an API
 * key. Deploy passes them on as credentials, because state can't hold them and
 * no read returns them later.
 */
function createdSecrets(
  { blueprint, index, layout, spec }: CallContext,
  create: Call,
): { path: string; name: string; field: Field; item: string }[] {
  if (!spec || !isSharedLayout(layout)) return [];
  const returned = (path: string) =>
    create.returns.find((entry) => isMapped(entry) && entry.field === path);
  const refuse = (path: string, reason: string): never => {
    throw new Error(
      `${blueprint.id}: ${path} needs custom handling, because ${reason}.`,
    );
  };
  const nested = index.paths().find((path) => {
    const ancestors = index.ancestors(path);
    return (
      ancestors.length > 0 &&
      index.get(path).sensitive &&
      index.get(path).role === "output" &&
      [path, ...ancestors].some(returned)
    );
  });
  if (nested) refuse(nested, "the create returns this secret in an object");
  return index.children("").flatMap((path) => {
    const field = index.get(path);
    if (field.role !== "output" || !field.sensitive || !returned(path)) {
      return [];
    }
    if (field.type !== "string") {
      refuse(path, `it's a secret of the type ${field.type}`);
    }
    // Deploy fails if a create doesn't return a credential.
    const entry = returned(path)!;
    if (field.omittedFromResponseWhen || "nullWhen" in entry) {
      refuse(
        path,
        "the create doesn't always return this secret. If the resource can do without it, add it to omitFields",
      );
    }
    const name = paramName(blueprint, path);
    const item = `${jsDocOf(field, "  ")}  ${name}: { propertyType: "credential", value: v.string() },`;
    return [{ path, name, field, item }];
  });
}

// A resource with dependencies derives its params from them.
function derivedParams(name: string, dependencies: Dependency[]): string {
  if (dependencies.length === 0) return "";

  const derived = dependencies.flatMap((dependency) =>
    [...dependency.gives].map(
      ([own, theirs]) => `    ${own}: deps.${dependency.key}.output.${theirs},`,
    ),
  );
  return `\n  .requireDependencies<${name}Dependencies>()\n  .deriveParams(async (${derived.length > 0 ? "{ deps }" : ""}) => ({\n${derived.join("\n")}\n  }))`;
}

function resourceMeta(
  context: CallContext,
  dependencies: Dependency[],
  create: Call,
): string[] {
  const { layout, paths, name, spec } = context;
  const blocks = dependencies.filter((dependency) => dependency.blocksDelete);
  const meta = [
    `  type: ${JSON.stringify(`${paths.packageName}/${paths.type}/${name}`)},`,
    `  provider: ${JSON.stringify(`@notation/${paths.packageName}/resources${layout.optional ? `/${paths.folder}` : ""}`)},`,
  ];
  if (spec) {
    meta.push(`  deletes: ${JSON.stringify(spec.deletes)},`);
    if (
      context.keys.every((key) =>
        sentFields(context.index, create).includes(key),
      )
    ) {
      meta.push("  requireCreateResult: true,");
    }
    if (spec.level === "untested") meta.push("  untested: true,");
    if (
      spec.readLagsCreate ??
      Boolean(context.operations.get("create")?.readLag?.seconds)
    ) {
      meta.push("  readLagsCreate: true,");
    }
  } else {
    meta.push(
      "  // TODO: Name the data a delete loses, or set deletes to false if it loses none.",
      '  deletes: "data",',
    );
  }
  const lag =
    spec?.readLagSeconds ?? context.operations.get("update")?.readLag?.seconds;
  if (lag && lag > 0) meta.push(`  readLag: ${lag},`);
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
  for (const [i, [type, evidence]] of Object.entries(
    spec?.blocksDeleteOf ?? {},
  ).entries()) {
    if (i === 0) meta.push("  blocksDeleteOf: [");
    meta.push(
      ...wrap(evidence, 73).map((line) => `    // ${line}`),
      `    ${JSON.stringify(type)},`,
    );
  }
  if (Object.keys(spec?.blocksDeleteOf ?? {}).length) meta.push("  ],");
  return meta;
}
