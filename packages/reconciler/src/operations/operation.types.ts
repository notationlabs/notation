import { eventContext } from "../events";
import { scrubSecretValues } from "@notation/utils";
import { errorMetadata } from "@notation/blueprints-core";
import type {
  CreateAnswer,
  CreateRequest,
  ResourceDeletion,
  BaseResource,
  DurableValue,
  ResourceGroupRef,
} from "@notation/resource";
import type { RetiredInstance, StateNode } from "@notation/state";
import type {
  DurableStepFn,
  StepRunner as DurableStepRunner,
} from "@notation/durable";
import type {
  EmitStep,
  OperationEvent,
  OperationLifecycleEvent,
  OperationLifecycleStatus,
  OperationName,
} from "../events";
import { messageScrubber, scrubCallError } from "../sensitive";
import { markReported } from "../reported-error";

export type {
  OperationEvent,
  OperationLifecycleEvent,
  OperationLifecycleStatus,
  OperationName,
} from "../events";

/**
 * How an operation runs a step. Keys identify a step's cached result across a
 * replay; `scope` namespaces them so one operation can run at several call
 * sites in a single execution. `createStepRunner` ignores both.
 */
export type StepRunner = {
  /** The keyed overload of @notation/durable's `step.run`. */
  run<F extends () => unknown>(
    key: string,
    fn: F & DurableStepFn<F>,
  ): AsyncGenerator<unknown, Awaited<ReturnType<F>>, unknown>;
  effect: DurableStepRunner["effect"];
  delay(key: string, ms: number): AsyncGenerator<unknown, void, unknown>;
  scope(prefix: string): StepRunner;
};

/**
 * The record an operation wants persisted; the driver owns the version.
 * Not derived with Omit, which would collapse against StateNode's index
 * signature and widen every field to unknown.
 */
export type PersistedResourceState = Pick<
  StateNode,
  | "id"
  | "type"
  | "provider"
  | "config"
  | "params"
  | "output"
  | "lastOperation"
  | "lastOperationAt"
  | "recentUpdates"
  | "pendingUpdate"
  | "pendingDelete"
  | "needsRead"
  | "hasObservedParams"
  | "urls"
> & {
  group: ResourceGroupRef | null;
  // Required here, though optional on StateNode: every write records edges.
  dependsOn: string[];
  /**
   * Left out, or `undefined`, to carry forward the list that the record
   * holds. See `PersistState`.
   */
  retired?: RetiredInstance[];
  [key: string]: DurableValue;
};

/** The record to write for `node`, with `dependsOn` as its edges. */
export function toPersistedState(
  node: StateNode,
  dependsOn: string[],
): PersistedResourceState {
  const { version: _, ...record } = node;
  return {
    ...record,
    group: record.group ?? null,
    dependsOn,
  };
}

/**
 * How the driver writes state. Both are steps so the driver can carry its own
 * concurrency control: in a workflow that is a store write stamped with the
 * step that made it, so a replay does not repeat it.
 *
 * An operation that writes the record more than once names each write but
 * the last with a `stage`, so that each write has its own step key. Each
 * write is made against the record the one before it left. `null` clears the
 * record.
 *
 * A write whose `retired` is `undefined` keeps the retired instances that
 * the record lists. Only an empty list clears them. Neither `null` nor a
 * removal may drop a record that lists retired instances.
 */
export type PersistState = (
  next: PersistedResourceState | null,
  stage?: PersistStage,
) => AsyncGenerator<unknown, void, unknown>;

/**
 * `created` records a create that the provider answered, before the read that
 * follows it. `restored` writes back the record that a failed create started
 * from, or that the replaced resource had. It clears the record if there is
 * none. `retired:<n>` removes retired instance <n>, from 0, once deploy has
 * deleted it.
 */
export type PersistStage =
  | "creating"
  // `create` asked a question. `asking` writes back the record that the create
  // started from. After the answer, `creating` writes the "creating" record
  // again.
  | `asking:${string}`
  | `creating:${string}`
  | "created"
  | "updating"
  | "deleting"
  // The delete failed, and the resource is still there.
  | "not-deleted"
  | "observed"
  | "taken-over"
  | "restored"
  | `retired:${number}`
  // Destroy deleted the current instance, and a retired one takes its place.
  | "promoted"
  // Records a credential's new version.
  | `credential:${string}`;

export type RemoveState = () => AsyncGenerator<unknown, void, unknown>;

export type ResourceOperationBaseParams = {
  resource: BaseResource;
  dryRun?: boolean;
  /** Always present: an absent emitter is absorbed where the step is made
   * (`toEmitStep`, `durableEmitter`), not guarded here. */
  emit: EmitStep<OperationEvent>;
  maxOperationAttempts?: number;
};

/**
 * Inputs resolved before an operation starts: the desired params, and — for
 * a resource with no read operation — the output the last write persisted.
 * An operation that resolved either itself could see a different answer from
 * the one the decision was taken against. Read takes exactly this; create
 * and update add their write.
 */
export type ResolvedResourceParams = ResourceOperationBaseParams & {
  /**
   * The key of the resource to read, when it is not the key in the
   * resource's outputs.
   */
  key?: Record<string, unknown>;
  resourceParams: Record<string, unknown>;
  persistedOutput?: Record<string, unknown>;
};

/**
 * Answers the requests of a resource's `create`, for example with a prompt.
 * Without it, every request is declined. Creates that run at the same time
 * can call it at the same time.
 */
export type ResourceAnswerer = (
  request: CreateRequest & { resourceId: string },
) => Promise<CreateAnswer>;

export type CreateResourceParams = ResolvedResourceParams & {
  /** Names the create effects, together with the resource ID. */
  executionId: string;
  /**
   * The record that an earlier execution left and this create started from:
   * a "creating" record, or the record of a resource that the drift read
   * reported as gone.
   */
  prior?: StateNode;
  /**
   * Set for the create of a replacement: the record of the resource that it
   * replaces, which the delete removed.
   */
  replaces?: StateNode;
  /**
   * Set for a create-first replace: the list of retired instances that the
   * "creating" record holds, with the replaced resource added.
   */
  retired?: RetiredInstance[];
  /** The edges to record with the resource. */
  dependsOn: string[];
  persist: PersistState;
  /**
   * Set when other resources can read the resource's outputs while the
   * create runs, as in a refresh or a repair. A takeover then fails if the
   * read lacks a required output.
   */
  outputsInUse?: boolean;
  /** See `ResourceAnswerer`. */
  answer?: ResourceAnswerer;
};

export type UpdateResourceParams = ResolvedResourceParams & {
  prior?: StateNode;
  patch: Record<string, unknown>;
  /**
   * The params in the resource's record. The update receives the value of a
   * credential only when these do not hold its marker, and `undefined` in
   * its place otherwise.
   */
  recordedParams: Record<string, unknown>;
  /**
   * All the params in the record, also those that an unfinished update could
   * have changed. `recordedParams` leaves those out, and has the values of the
   * drift read for a drift update. Absent if the record has params that deploy
   * read when it took over the resource.
   */
  lastParams?: Record<string, unknown>;
  /**
   * The output that the drift read found, set for a drift update. Where
   * the remote's outputs before the update differ from the record, this
   * holds the remote's values.
   */
  observedOutput?: Record<string, unknown>;
  /** The config to record, when it is not the resource's own. */
  config?: Record<string, DurableValue>;
  /** The edges to record with the resource. */
  dependsOn: string[];
  persist: PersistState;
};

export type DeleteResourceParams = ResourceOperationBaseParams & {
  remove: RemoveState;
  /**
   * Runs after an explicit refusal and a read that found the instance,
   * before the operation rethrows the refusal.
   */
  keep?: () => AsyncGenerator<unknown, void, unknown>;
  /** The params in the record, which the read after a failed delete gets. */
  recordedParams: Record<string, unknown>;
  /** Passed to the resource's `delete`. */
  deletion?: ResourceDeletion;
  /** Set when the record is a "creating" record. */
  creating?: boolean;
};

export function getErrorDetails(
  err: unknown,
  scrub: (text: string) => string = scrubSecretValues,
): Pick<OperationLifecycleEvent, "errorName" | "errorMessage" | "errorCall"> {
  const call = errorMetadata(err);
  const errorCall =
    call && "path" in call ? { ...call, path: scrub(call.path) } : call;
  return {
    errorName: err instanceof Error ? scrub(err.name) : "UnknownError",
    errorMessage: scrub(err instanceof Error ? err.message : String(err)),
    ...(errorCall && { errorCall }),
  };
}

export async function* emitLifecycleEvent(
  params: ResourceOperationBaseParams,
  operation: OperationName,
  status: OperationLifecycleStatus,
  extra: Partial<OperationLifecycleEvent> = {},
): AsyncGenerator<unknown, void, unknown> {
  yield* params.emit({
    level: status === "error" ? "error" : "info",
    event: "reconciler.operation.lifecycle",
    ...eventContext(params.resource.group),
    operation,
    status,
    resourceId: params.resource.id,
    resourceType: params.resource.type,
    ...extra,
  });
}

/**
 * Emits the error event of an operation, and marks `error` as reported, so
 * that the CLI does not print it again.
 */
export async function* emitErrorEvent(
  params: OperationEventParams,
  operation: OperationName,
  error: unknown,
  extra: Partial<OperationLifecycleEvent> = {},
): AsyncGenerator<unknown, void, unknown> {
  markReported(error, {
    operation,
    resourceId: params.resource.id,
    ...(extra.credential ? { credential: extra.credential } : {}),
  });
  const scrub = operationScrubber(params);
  yield* emitLifecycleEvent(params, operation, "error", {
    ...extra,
    ...getErrorDetails(error, scrub),
  });
}

export type OperationEventParams = ResourceOperationBaseParams &
  Partial<
    Pick<
      UpdateResourceParams & DeleteResourceParams,
      "resourceParams" | "recordedParams" | "persistedOutput" | "observedOutput"
    >
  >;

/**
 * Makes a call to the provider. A step records what it throws, so the
 * sensitive values that the error repeats are removed first.
 */
export async function callProvider<T>(
  params: Omit<OperationEventParams, "emit">,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw scrubCallError(error, operationScrubber(params));
  }
}

export function operationScrubber(params: Omit<OperationEventParams, "emit">) {
  return messageScrubber(
    params.resource.schema,
    params.resource.output,
    params.resourceParams,
    params.recordedParams,
    params.persistedOutput,
    params.observedOutput,
  );
}
