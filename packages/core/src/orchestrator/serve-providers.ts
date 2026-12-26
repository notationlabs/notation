import {
  credentialNames,
  declareDetached,
  generatedPhysicalName,
  isCredentialSource,
  onlyReplaceChanges,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  validateValues,
  type BaseResource,
  type DurableObject,
  type NameScope,
  type ResourceDeletion,
  type ResourceType,
} from "@notation/resource";
import {
  assertOrphanDeleteAllowed,
  createStepRunner,
  decideAction,
  decideDriftAction,
  decideRecovery,
  getOperationState,
  omitCredentials,
  paramsWithoutChange,
  PendingAttemptsExhaustedError,
  placeholderParamsBlocker,
  readDriftOperation,
  readRemoteOperation,
  recordSecretStrings,
  runOperation,
  runPendingOperation,
  toEmitStep,
  withPossibleDrift,
  workflowRegistry,
  type OperationEvent,
  type ResourceAction,
} from "@notation/reconciler";
import { scrubSecretValues } from "@notation/utils";
import type { StateNode } from "@notation/state";
import {
  loadProviderRegistry,
  stateProviderPackages,
} from "../provisioner/resource-registry";
import { sourceSession, type SourceRequest } from "./serve-sources";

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
  mayKeep: boolean;
};

type Operation = { instance: Instance } & (
  | { op: "find" | "read" }
  | { op: "create"; secrets?: unknown[] }
  | { op: "update"; changed: string[]; secrets?: unknown[] }
  | { op: "delete"; dependents: ResourceDeletion["dependents"] }
  | { op: "rotate"; name: string }
);

export type ProviderRequest =
  | { op: "register"; records: StateNode[] }
  | { op: "source"; request: SourceRequest }
  | { op: "orphan"; record: StateNode }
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
) {
  const declared = new Map(
    resources.map((resource) => [resource.id, resource]),
  );
  const source = sourceSession(resources);
  let registry = workflowRegistry({ resources });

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
    return declareDetached(() => new Resource(id, { config }) as BaseResource);
  }

  return async (request: ProviderRequest) => {
    if (request.op === "register") {
      const { registry: installed, failures } = await loadProviderRegistry(
        stateProviderPackages(request.records, resources),
      );
      registry = workflowRegistry({ resources, registry: installed });
      const kinds = new Map<ResourceType, ReturnType<typeof describe>>();
      for (const resource of resources) {
        kinds.set(
          resource.type,
          describe(resource, registry.get(resource.type)!.blocksDeleteOf),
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
          kinds.set(type, describe(resource, Resource.blocksDeleteOf));
        }
      }
      return {
        kinds: Object.fromEntries(kinds),
        warnings: failures.map((failure) =>
          scrubSecretValues(failure.errorMessage),
        ),
      };
    }
    if (request.op === "source") {
      const read = request.request;
      if (mode === "plan" && (read.op !== "read" || !read.plan)) {
        throw new Error("A plan cannot load credentials");
      }
      return source(read);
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
      return decide(inCode(request.previous.id), request);
    }
    if (mode === "plan" && request.op !== "read" && request.op !== "find") {
      throw new Error("A plan cannot change a resource");
    }
    const { instance } = request;
    const live = declared.get(instance.id);
    const resource =
      request.op !== "delete" && live?.type === instance.type
        ? live
        : reconstruct(instance);
    if (isCredentialSource(resource)) {
      throw new Error(`${resource.id} is a credential source`);
    }
    resource.setOutput(
      request.op === "read" || request.op === "find"
        ? { ...instance.params, ...instance.outputs }
        : instance.outputs,
    );
    return operation(resource, request);
  };
}

function describe(resource: BaseResource, blocks: readonly ResourceType[]) {
  const entries = Object.entries(resource.schema);
  const keys = entries
    .filter(([, item]) => "primaryKey" in item && item.primaryKey)
    .map(([name]) => name)
    .sort();
  const stable = entries
    .filter(([, item]) => onlyReplaceChanges(item))
    .map(([name]) => name);
  const physical = entries.flatMap(([param, item]) =>
    item.propertyType === "param" && item.physicalName
      ? [{ param, max: item.physicalName.maxLength }]
      : [],
  );
  return {
    provider: resource.provider,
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
    ...(physical.length && { name: physical[0] }),
    updates: Boolean(resource.update),
    reads: Boolean(resource.read),
    finds: Boolean(resource.find),
    blocks: blocks ?? [],
    createFirst: Boolean(resource.replaceCreatesFirst || physical.length),
    deleteTakesDependents: Boolean(resource.deleteTakesDependents),
    readLagsCreate: Boolean(resource.readLagsCreate),
    credentials: credentialNames(resource.schema),
    rotates: Object.keys(resource.rotate ?? {}),
    manual: resource.rotateManually ?? {},
  };
}

const events = toEmitStep<OperationEvent>((event) => {
  if (event.level === "warn") {
    console.error(scrubSecretValues(JSON.stringify(event)));
  }
});

async function decide(resource: BaseResource, request: Change) {
  const { previous, params, requested, partial, mayKeep } = request;
  resource.setOutput(previous.output);
  let action: ResourceAction =
    previous.lastOperation === "creating"
      ? decideRecovery(resource, previous, params)
      : decideAction({
          resource,
          stateNode: previous,
          params,
          partial,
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
    const settled =
      action.decision === "update" && !partial
        ? paramsWithoutChange(resource, previous, params)
        : params;
    if (settled) {
      const driftRead = await runOperation(
        readDriftOperation(createStepRunner(), {
          resource,
          resourceParams: previous.params,
          persistedOutput: previous.output,
          emit: events,
        }),
      );
      const drift = decideDriftAction({ resource, params: settled, driftRead });
      if (action.decision === "update") {
        action = withPossibleDrift(action, drift);
      } else if (
        action.decision === "noop" ||
        drift.decision === "drift-recreate"
      ) {
        action = drift;
      }
    }
  }
  const replace = "replaceFields" in action ? action.replaceFields : undefined;
  const first =
    resource.replaceCreatesFirst ||
    Object.values(resource.schema).some(
      (field) => field.propertyType === "param" && field.physicalName,
    );
  return {
    decision: action.decision,
    names: "patch" in action ? Object.keys(action.patch) : [],
    replaceFields: replace ?? [],
    order: replace ? (first ? "create-first" : "delete-first") : null,
    diff: "diff" in action ? action.diff : {},
    ...("observed" in action && { observed: action.observed }),
  };
}

async function operation(resource: BaseResource, request: Operation) {
  const { params, outputs } = request.instance;
  const step = createStepRunner();
  if ("secrets" in request) {
    recordSecretStrings(request.secrets);
  }
  try {
    if (request.op === "read") {
      const { output } = await runOperation(
        readRemoteOperation(step, {
          resource,
          resourceParams: params,
          persistedOutput: outputs,
          emit: events,
        }),
      );
      return { output };
    }
    if (request.op === "rotate") {
      const rotate = resource.rotate?.[request.name];
      if (!rotate) {
        throw new Error(`${resource.id} cannot rotate ${request.name}`);
      }
      const value = await rotate(resource.key, getOperationState(resource));
      recordSecretStrings(value);
      await validateValues(resource, { [request.name]: value }, "rotate");
      return { output: { [request.name]: value } };
    }
    const output = await runOperation(
      runPendingOperation(step, request.op, async (context) => {
        switch (request.op) {
          case "find": {
            if (!resource.find) {
              throw new Error(`${resource.type} has no find operation`);
            }
            return omitCredentials(
              resource,
              resource.toResult(await resource.find(params)),
            );
          }
          case "create": {
            const created = resource.toResult(
              (await resource.create(params, context)) ?? {},
            );
            for (const name of credentialNames(resource.schema)) {
              if (created[name] !== undefined) {
                recordSecretStrings(created[name]);
                try {
                  await validateValues(
                    resource,
                    { [name]: created[name] },
                    "create",
                  );
                } catch {
                  // The resource exists. Keep its key so deploy can recover
                  // without writing the invalid value or creating it twice.
                  delete created[name];
                  console.error(
                    `Invalid credential ${resource.id}.${name} on create`,
                  );
                }
              }
            }
            return created;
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
              patch,
              params,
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
      }),
    );
    return { output: output ?? {} };
  } catch (error) {
    const uncertain =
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
      message: scrubSecretValues(
        error instanceof Error ? error.message : String(error),
      ),
    };
  }
}
