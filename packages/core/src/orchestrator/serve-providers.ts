import {
  assertComputedFields,
  credentialMarker,
  credentialNames,
  type CredentialMarker,
  declareDetached,
  generatedPhysicalName,
  isCredentialSource,
  hideSensitive,
  onlyReplaceChanges,
  revealSensitive,
  sensitivePaths,
  resourceName,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  validateValues,
  type AnswerRequest,
  type BaseResource,
  type DurableObject,
  type NameScope,
  type ResourceDeletion,
  type ResourceType,
  type SchemaItem,
} from "@notation/resource";
import {
  addCredentialMarkers,
  assertChangeAllowed,
  assertOrphanDeleteAllowed,
  assertOverrides,
  getChangedCredentials,
  holdCreated,
  holdCredential,
  holdsCredential,
  keepsResource,
  isRequestedOnly,
  revealCredentials,
  revealForCall,
  revealForLookup,
  type CredentialTarget,
  createStepRunner,
  decideAction,
  deletionLoss,
  decideDriftAction,
  decideRecovery,
  getOperationState,
  guardChanges,
  omitCredentials,
  paramsWithoutChange,
  operationScrubber,
  PendingAttemptsExhaustedError,
  placeholderParamsBlocker,
  readDriftOperation,
  readRemoteOperation,
  recordSecretStrings,
  recordedUrls,
  replaceOrder,
  reportWait,
  runOperation,
  runPendingOperation,
  takeoverParams,
  toEmitStep,
  updatableParams,
  withDrift,
  withPossibleDrift,
  withUndoneDrift,
  mayUpdateUnread,
  type DriftRead,
  workflowRegistry,
  type EmitStep,
  type ResourceRegistry,
  type OperationEvent,
  type ResourceAction,
} from "@notation/reconciler";
import { scrubSecretValues } from "@notation/utils";
import type { StateNode } from "@notation/state";
import {
  expectProjectAwsAccount,
  loadProviderRegistry,
  stateProviderPackages,
} from "../provisioner/resource-registry";
import { sourceSession, type SourceRequest } from "./serve-sources";
import { writeNotice, type Channel } from "./line-protocol";

type Instance = {
  id: string;
  type: ResourceType;
  config: DurableObject;
  params: DurableObject;
  outputs: DurableObject;
};

type Change = {
  op: "change";
  previous: StateNode;
  params: DurableObject;
  requested: boolean;
  override: boolean;
  partial: boolean;
  drift: boolean;
  observed?: { output: DurableObject; invalidFields: string[] };
  mayKeep: boolean;
};

type Operation = { instance: Instance } & (
  | { op: "find" | "read" }
  | { op: "observe"; sent: boolean }
  | { op: "create" }
  | { op: "update"; changed: string[]; previous: DurableObject }
  | {
      op: "delete";
      retired: boolean;
      dependents: ResourceDeletion["dependents"];
    }
  | { op: "rotate"; name: string }
);

export type ProviderRequest =
  | { op: "resume"; id: string; lost?: string }
  | {
      op: "register";
      records: StateNode[];
      /** The AWS account that Blood checked, if the run uses AWS. */
      awsAccount?: string;
    }
  | { op: "loss"; type: ResourceType; params: DurableObject }
  | { op: "urls"; id: string; params: DurableObject; output: DurableObject }
  | { op: "source"; request: SourceRequest }
  | { op: "validate"; records: StateNode[]; targets: CredentialTarget[] }
  | { op: "pass"; target: CredentialTarget }
  | { op: "bind"; marker: CredentialMarker; value: string }
  | { op: "reveal"; marker: CredentialMarker }
  | { op: "orphan"; record: StateNode }
  | {
      op: "cascade";
      id: string;
      previous: DurableObject;
      params: DurableObject;
    }
  | { op: "placeholder"; id: string; peers: string[] }
  | {
      op: "name";
      id: string;
      field: string;
      suffix: string;
      params: DurableObject;
    }
  | Change
  | Operation;

/** The graph process owns the classes, their closures and the source session.
 * Blood owns the deployment lock and records each operation's outcome. */
export function providerSession(
  resources: BaseResource[],
  scope: NameScope,
  mode: "plan" | "apply",
  write?: Channel["write"],
) {
  const declared = new Map(
    resources.map((resource) => [resource.id, resource]),
  );
  const source = sourceSession(resources, write);
  const driftEvents = toEmitStep<OperationEvent>((event) =>
    writeNotice(write, event),
  );
  const notices = toEmitStep<OperationEvent>((event) => {
    // The caller reports the lifecycle of explicit operations.
    if (
      event.level === "warn" ||
      event.event === "reconciler.operation.waiting"
    ) {
      writeNotice(write, event);
    }
  });
  let registry = workflowRegistry({ resources });
  const { ask, resume } = lockQuestions();

  function inCode(id: string) {
    const resource = declared.get(id);
    if (!resource) {
      throw new Error(`The app has no resource ${id}`);
    }
    return resource;
  }

  function reconstruct({
    id,
    type,
    config,
  }: Pick<Instance, "id" | "type" | "config">) {
    const Resource = registry.get(type);
    if (!Resource) {
      throw new Error(`No provider for ${type}`);
    }
    const resource = declareDetached(
      () => new Resource(resourceName(id), { config }) as BaseResource,
    );
    resource.id = id;
    return resource;
  }

  return async (request: ProviderRequest) => {
    if (request.op === "resume") return resume(request.id, request.lost);
    if (request.op === "register") {
      if (request.awsAccount) await expectProjectAwsAccount(request.awsAccount);
      const { registry: installed, failures } = await loadProviderRegistry(
        stateProviderPackages(request.records, resources),
      );
      registry = workflowRegistry({ resources, registry: installed });
      const kinds = new Map<ResourceType, ReturnType<typeof describe>>();
      for (const resource of resources) {
        kinds.set(
          resource.type,
          describe(resource, registry.get(resource.type)!),
        );
      }
      for (const record of request.records) {
        const type = record.type as ResourceType;
        const Resource = registry.get(type);
        if (
          !kinds.has(type) &&
          Resource &&
          record.kind !== "credential-source"
        ) {
          const resource = reconstruct({
            id: record.id,
            type,
            config: record.config,
          });
          kinds.set(type, describe(resource, Resource));
        }
      }
      return {
        kinds: Object.fromEntries(kinds),
        warnings: failures.map((failure) => ({
          ...failure,
          errorMessage: scrubSecretValues(failure.errorMessage),
        })),
      };
    }
    if (request.op === "loss") {
      const Resource = registry.get(request.type);
      return {
        deletes: deletionLoss(Resource, request.params),
        varies: typeof Resource?.deletes === "function",
      };
    }
    if (request.op === "urls") {
      const { id, params, output } = request;
      return { urls: recordedUrls(inCode(id), { params, output }) };
    }
    if (request.op === "source") {
      const read = request.request;
      if (mode === "plan" && (read.op === "load" || !read.plan)) {
        throw new Error("A plan cannot load credentials");
      }
      return source(read);
    }
    if (request.op === "validate") {
      assertOverrides(
        { replace: [], credential: request.targets },
        {
          resources,
          records: request.records,
          deploymentId: `${scope.app}:${scope.stage}`,
          point: mode === "plan" ? "plan" : "deploy",
        },
      );
      return {};
    }
    if (request.op === "placeholder") {
      return {
        blocked:
          placeholderParamsBlocker(
            inCode(request.id),
            new Set(request.peers.map(inCode)),
          ) ?? "",
      };
    }
    if (request.op === "orphan") {
      assertOrphanDeleteAllowed(registry, request.record);
      return {};
    }
    if (request.op === "cascade") {
      const { id, previous, params } = request;
      const { rejectChange, schema } = inCode(id);
      const context = { replace: true };
      assertChangeAllowed(
        id,
        rejectChange,
        previous,
        params,
        context,
        undefined,
        schema,
      );
      return {};
    }
    if (request.op === "name") {
      const field = inCode(request.id).schema[request.field];
      if (field?.propertyType !== "param" || !field.physicalName) {
        throw new Error(`${request.id} has no physical name ${request.field}`);
      }
      return {
        name: generatedPhysicalName(
          scope,
          request.id,
          request.suffix,
          field.physicalName,
          request.params,
        ),
      };
    }
    if (request.op === "change") {
      return decide(inCode(request.previous.id), request, driftEvents);
    }
    if (mode === "plan" && request.op !== "read" && request.op !== "find") {
      throw new Error("A plan cannot change a resource");
    }
    if (request.op === "pass") {
      const { id, name, variable } = request.target;
      const value = process.env[variable];
      if (!value) {
        throw new Error(`Missing variable ${variable} for ${id}.${name}`);
      }
      const producer = inCode(id);
      recordSecretStrings(value);
      await validateValues(producer, { [name]: value }, "deploy");
      return { marker: credentialMarker(id, name, holdCredential(value)) };
    }
    if (request.op === "bind") {
      const { version } = request.marker.$credential;
      if (!version) throw new Error("Expected a credential version");
      recordSecretStrings(request.value);
      holdCredential(request.value, version);
      return {};
    }
    if (request.op === "reveal") {
      const producer = inCode(request.marker.$credential.resource);
      return { value: revealCredentials(request.marker, producer) };
    }
    const { instance } = request;
    const live = declared.get(instance.id);
    const retired = request.op === "delete" && request.retired;
    const resource =
      !retired && live?.type === instance.type ? live : reconstruct(instance);
    if (isCredentialSource(resource)) {
      throw new Error(`${resource.id} is a credential source`);
    }
    resource.setOutput(
      request.op === "read" || request.op === "observe" || request.op === "find"
        ? { ...instance.params, ...instance.outputs }
        : instance.outputs,
    );
    if (request.op === "create" || request.op === "update") {
      const previous = request.op === "update" ? request.previous : undefined;
      for (const marker of getChangedCredentials(instance.params, previous)) {
        const { resource: id, version } = marker.$credential;
        if (
          version &&
          !holdsCredential(version) &&
          isCredentialSource(inCode(id))
        ) {
          const loaded = await source({ op: "load", marker });
          if ("value" in loaded) holdCredential(loaded.value, version);
        }
      }
    }
    const run = () => operation(resource, request, notices);
    // A plan has no lock.
    return mode === "plan" ? run() : ask(run);
  };
}

/**
 * How old an answer about the lock can be, in milliseconds. The lock is safe
 * for 30 seconds when Blood answers, but the answer can wait in the pipe for
 * another operation.
 */
const ANSWER_LIFETIME = 15_000;

/**
 * Blood has the lock of the deployment, so an operation asks it before each
 * request that changes the provider. `ask` returns the operation's result, or
 * a question. `resume` answers the question, and returns what comes next.
 */
function lockQuestions() {
  type Reply = object;
  const paused = new Map<string, (lost?: string) => Promise<Reply>>();
  let questions = 0;

  function ask(operation: () => Promise<Reply>): Promise<Reply> {
    let question = Promise.withResolvers<Reply>();
    let confirming: Promise<void> | undefined;
    const cancelled = new AbortController();

    const askForLock = () =>
      new Promise<void>((confirmed, stop) => {
        const id = String(questions++);
        paused.set(id, (lost) => {
          question = Promise.withResolvers();
          // A parallel request can fail while the caller checks the lock.
          if (cancelled.signal.aborted) {
            stop(cancelled.signal.reason);
          } else if (lost) {
            const error = new ResourceCreationUnknownError(lost);
            cancelled.abort(error);
            stop(error);
          } else {
            confirmed();
          }
          return reply();
        });
        question.resolve({ confirm: id });
      });

    async function confirm(): Promise<void> {
      let age: () => number;
      do {
        age = stopwatch();
        cancelled.signal.throwIfAborted();
        await askForLock();
      } while (age() > ANSWER_LIFETIME);
    }

    // Requests that the operation sends at the same time share a question.
    const check = () =>
      (confirming ??= confirm().finally(() => (confirming = undefined)));

    // The answer may already be 15 seconds old. Bound SDK retries by
    // the remaining 15 seconds, even if no further questions are asked.
    const signal = () =>
      AbortSignal.any([cancelled.signal, AbortSignal.timeout(ANSWER_LIFETIME)]);
    const result = guardChanges(check, operation, signal).finally(() =>
      cancelled.abort(),
    );
    function reply() {
      return Promise.race([result, question.promise]);
    }
    return reply();
  }

  function resume(id: string, lost?: string): Promise<Reply> {
    const answer = paused.get(id);
    if (!answer) throw new Error(`No operation waits for ${id}`);
    paused.delete(id);
    return answer(lost);
  }

  return { ask, resume };
}

/** Measures milliseconds, also if the machine sleeps or its clock is set back. */
function stopwatch(): () => number {
  const wall = Date.now();
  const uptime = performance.now();
  return () => Math.max(Date.now() - wall, performance.now() - uptime);
}

/**
 * The terminal belongs to Blood, so a `create` in this process can't ask a
 * person for a value.
 */
const cannotAsk: AnswerRequest = async () => ({
  kind: "declined",
  reason:
    "The Blood engine can't ask for this value. Run the command again with --live --engine typescript.",
});

function describe(
  resource: BaseResource,
  { blocksDeleteOf, schema }: NonNullable<ReturnType<ResourceRegistry["get"]>>,
) {
  // A ref can make a param sensitive in one resource of the class. The
  // manifest names those params.
  const sensitive = Object.entries<SchemaItem>(schema).filter(
    ([, item]) => item.sensitive,
  );
  const entries = Object.entries(resource.schema);
  const keys = entries
    .filter(([, item]) => "primaryKey" in item && item.primaryKey)
    .map(([name]) => name)
    .sort();
  const stable = entries
    .filter(
      ([, item]) =>
        item.propertyType === "computed" && onlyReplaceChanges(item),
    )
    .map(([name]) => name);
  const physical = entries.flatMap(([param, item]) =>
    item.propertyType === "param" && item.physicalName
      ? [{ param, max: item.physicalName.maxLength }]
      : [],
  );
  return {
    provider: resource.provider,
    hasPublicUrls: !!resource.publicUrls,
    sensitive: Object.fromEntries(
      sensitive.map(([field, item]) => [field, sensitivePath(item)]),
    ),
    sensitiveParts: Object.fromEntries(
      sensitive.map(([field, item]) => [field, sensitivePaths(item)]),
    ),
    schemaFields: entries.map(([name]) => name),
    source: isCredentialSource(resource),
    primary: keys[0] ?? "",
    primaryKeys: keys,
    secondary: [
      ...keys.slice(1),
      ...entries
        .filter(
          ([, item]) => item.propertyType === "param" && item.secondaryKey,
        )
        .map(([name]) => name),
    ],
    fixed: entries
      .filter(([, item]) => item.propertyType === "param" && item.immutable)
      .map(([name]) => name),
    hidden: entries.filter(([, item]) => item.hidden).map(([name]) => name),
    stable,
    changing: entries
      .filter(
        ([name, item]) =>
          item.propertyType === "computed" && !stable.includes(name),
      )
      .map(([name]) => name),
    required: entries
      .filter(
        ([, item]) =>
          item.propertyType === "computed" && item.presence === "required",
      )
      .map(([name]) => name),
    defaults: Object.fromEntries(
      entries.flatMap(([name, item]) =>
        item.propertyType === "param" && "default" in item
          ? [[name, item.default]]
          : [],
      ),
    ),
    names: physical,
    updatable: updatableParams(resource),
    reads: Boolean(resource.read),
    finds: Boolean(resource.find),
    blocks: blocksDeleteOf ?? [],
    checksChanges: Boolean(resource.rejectChange),
    createFirst: Boolean(resource.replaceCreatesFirst || physical.length),
    deleteTakesDependents: Boolean(resource.deleteTakesDependents),
    readLagsCreate: Boolean(resource.readLagsCreate),
    readLagMs: Object.fromEntries(
      entries.flatMap(([field, item]) => {
        if (
          item.propertyType !== "param" ||
          item.volatile ||
          item.hidden ||
          item.sensitive
        ) {
          return [];
        }
        const lag = resource.readLag;
        const seconds = typeof lag === "function" ? lag(field) : lag;
        return seconds ? [[field, Math.round(seconds * 1000)]] : [];
      }),
    ),
    credentials: credentialNames(resource.schema),
    rotates: Object.keys(resource.rotate ?? {}),
    manual: resource.rotateManually ?? {},
  };
}

/**
 * The path that the Blood engine hides in a plan. It takes one path, without
 * exceptions, so it hides the whole field of any other item.
 */
function sensitivePath(item: SchemaItem): readonly string[] {
  const [first, ...others] = sensitivePaths(item);
  return first && !first.except && !others.length ? first.path : [];
}

async function decide(
  resource: BaseResource,
  request: Change,
  events: EmitStep<OperationEvent>,
) {
  const { requested, partial, mayKeep } = request;
  // Blood sends the values that it has, and a marker for any other. Two
  // markers are equal if their values are.
  const params = hideSensitive(resource, request.params);
  const previous = {
    ...request.previous,
    params: hideSensitive(resource, request.previous.params),
    output: hideSensitive(resource, request.previous.output),
  };
  resource.setOutput(previous.output);
  let action: ResourceAction =
    previous.lastOperation === "creating"
      ? decideRecovery(resource, previous, params)
      : decideAction({
          resource,
          stateNode: previous,
          params,
          // Plan, which sets `mayKeep`, sends all the params of a placeholder.
          partial: partial && !mayKeep,
          mayKeep,
          ...(requested && {
            replaceOverride: { overrideLossProtection: request.override },
          }),
        });
  if (
    request.drift &&
    resource.read &&
    (partial || action.decision === "noop" || action.decision === "update")
  ) {
    const unchanged =
      action.decision === "update"
        ? paramsWithoutChange(resource, previous, params)
        : params;
    const isCertain = action.decision === "update" && !unchanged && !partial;
    const driftRead = request.observed
      ? {
          kind: "present" as const,
          readAt: Date.now(),
          ...request.observed,
          output: hideSensitive(resource, request.observed.output),
        }
      : await runOperation(
          readDriftOperation(createStepRunner(), {
            resource,
            resourceParams: previous.params,
            persistedOutput: previous.output,
            emit: events,
          }),
        ).catch((error) => {
          if (!isCertain || !mayUpdateUnread(previous)) throw error;
        });
    const decideDrift = (driftRead: DriftRead) =>
      decideDriftAction({
        resource,
        params: unchanged ?? params,
        driftRead,
        onlyPossible: action.decision === "update" && unchanged !== undefined,
        recentUpdates: previous.recentUpdates,
      });
    // As in the planner of the TypeScript engine.
    if (!driftRead) {
      // The update goes ahead without the read.
    } else if (action.decision !== "update") {
      const drift = decideDrift(driftRead);
      if (action.decision === "noop" || drift.decision === "drift-recreate") {
        action = drift;
      }
    } else if (unchanged) {
      action = withPossibleDrift(action, decideDrift(driftRead));
    } else {
      // Deploy replaces a placeholder with such drift before any update.
      const drift = partial ? decideDrift(driftRead) : undefined;
      action =
        drift && !keepsResource(drift.decision)
          ? withDrift(action, drift)
          : withUndoneDrift(action, {
              resource,
              stateNode: previous,
              params,
              driftRead,
            });
    }
  }
  const replace = "replaceFields" in action ? action.replaceFields : undefined;
  return {
    decision: action.decision,
    ignoredDrift: action.ignoredDrift ?? [],
    names: "patch" in action ? Object.keys(action.patch) : [],
    replaceFields: replace ?? [],
    order: replace ? replaceOrder(resource, isRequestedOnly(replace)) : null,
    diff: "diff" in action ? action.diff : {},
    ...("observed" in action && {
      observed: revealSensitive(action.observed),
    }),
  };
}

async function operation(
  resource: BaseResource,
  request: Operation,
  events: EmitStep<OperationEvent>,
) {
  const { outputs } = request.instance;
  const step = createStepRunner();
  const scrub = operationScrubber({
    resource,
    resourceParams: request.instance.params,
    ...(request.op === "update" && { recordedParams: request.previous }),
  });
  try {
    const params =
      request.op === "create" || request.op === "update"
        ? revealForCall(resource, request.instance.params)
        : request.instance.params;
    if (request.op === "read" || request.op === "observe") {
      const { output, remote, invalidFields } = await runOperation(
        readRemoteOperation(step, {
          resource,
          resourceParams: params,
          persistedOutput: outputs,
          emit: events,
        }),
      );
      if (request.op === "observe") {
        const observed = takeoverParams(
          resource,
          params,
          remote,
          invalidFields,
          request.sent,
        );
        return revealSensitive({
          output: {
            params: resource.toState(observed),
            output: resource.toState(
              addCredentialMarkers(resource, { ...outputs, ...output }),
            ),
          },
        });
      }
      return { output: revealSensitive(output), invalidFields };
    }
    if (request.op === "rotate") {
      const rotate = resource.rotate?.[request.name];
      if (!rotate) {
        throw new Error(`${resource.id} cannot rotate ${request.name}`);
      }
      const value = await rotate(resource.key, getOperationState(resource));
      recordSecretStrings(value);
      await validateValues(resource, { [request.name]: value }, "rotate");
      return {
        output: {
          [request.name]: credentialMarker(
            resource.id,
            request.name,
            holdCredential(value),
          ),
        },
      };
    }
    let problem: string | undefined;
    const attempts = runPendingOperation(
      step,
      request.op,
      async (context) => {
        switch (request.op) {
          case "find": {
            if (!resource.find) {
              throw new Error(`${resource.type} has no find operation`);
            }
            return omitCredentials(
              resource,
              resource.toResult(
                await resource.find(revealForLookup(resource, params)),
              ),
            );
          }
          case "create": {
            // A create result can include one-time values. Only their
            // versions may leave this process in the operation result.
            const { key, credentials, invalid } = await holdCreated(
              resource,
              await resource.create(
                revealCredentials(params, resource),
                context,
                cannotAsk,
              ),
            );
            const fields = resource.toResult(key ?? {});
            // The remote write has succeeded. Give the engine its key even
            // when a check fails so the next deploy can read the resource.
            try {
              if (invalid?.length) {
                throw new Error(
                  `Invalid credentials on create: ${invalid.join(", ")}`,
                );
              }
              const missing = credentialNames(resource.schema).filter(
                (name) => credentials?.[name] === undefined,
              );
              if (missing.length) {
                throw new Error(
                  `Create did not return credentials: ${missing.join(", ")}`,
                );
              }
              assertComputedFields(resource, fields);
              await validateValues(resource, fields, "create");
            } catch (error) {
              problem = scrub(
                error instanceof Error ? error.message : String(error),
              );
            }
            return addCredentialMarkers(resource, {
              ...fields,
              ...Object.fromEntries(
                Object.entries(credentials ?? {}).map(([name, version]) => [
                  name,
                  credentialMarker(resource.id, name, version),
                ]),
              ),
            }) as DurableObject;
          }
          case "update": {
            if (!resource.update) {
              throw new Error(`${resource.type} has no update operation`);
            }
            const patch = Object.fromEntries(
              request.changed.map((name) => {
                const item = resource.schema[name];
                return [
                  name,
                  Object.hasOwn(params, name)
                    ? params[name]
                    : item?.propertyType === "param"
                      ? item.default
                      : undefined,
                ];
              }),
            );
            await resource.update(
              resource.key,
              revealCredentials(patch, resource, request.previous),
              revealCredentials(params, resource, request.previous),
              getOperationState(resource),
              context,
            );
            return;
          }
          case "delete":
            await resource.delete(
              resource.key,
              getOperationState(resource),
              context,
              resource.deleteTakesDependents
                ? { dependents: request.dependents }
                : undefined,
            );
        }
      },
      undefined,
      undefined,
      reportWait(
        {
          resource,
          emit: events,
          resourceParams: params,
          persistedOutput: outputs,
          ...(request.op === "update" && { recordedParams: request.previous }),
        },
        request.op === "find" ? "read" : request.op,
      ),
    );
    const output = await runOperation(attempts);
    return { output: output ?? {}, ...(problem && { problem }) };
  } catch (error) {
    const uncertain =
      (request.op === "delete" && !ResourceDeletionRefusedError.is(error)) ||
      ResourceCreationUnknownError.is(error) ||
      (error instanceof PendingAttemptsExhaustedError &&
        error.pending.callbackContext !== undefined);
    const fault = ResourceNotFoundError.is(error)
      ? "not-found"
      : ResourceAlreadyExistsError.is(error)
        ? "exists"
        : uncertain
          ? "unknown"
          : "refused";
    return {
      fault,
      message: scrub(error instanceof Error ? error.message : String(error)),
    };
  }
}
