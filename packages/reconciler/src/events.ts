import type { ErrorMetadata } from "@notation/blueprints-core";
import type {
  ReplaceField,
  ResourceType,
  ResourceGroupId,
} from "@notation/resource";

export function eventContext(group?: ResourceGroupId | null) {
  return {
    at: new Date().toISOString(),
    ...(group ? { group: { type: group.type, id: group.id } } : {}),
  };
}

type EventContext = { at?: string; group?: ResourceGroupId };

/** `load` is a source's `loadCredential`. */
export type OperationName =
  "create" | "read" | "update" | "delete" | "rotate" | "load";

/**
 * The order of the two halves of a replace.
 *
 * `create-first`:
 * 1. Create the replacement.
 * 2. Update the dependents to use the replacement.
 * 3. Delete the replaced resource at the end of the deploy.
 *
 * `delete-first`:
 * 1. Delete the resource.
 * 2. Create it again.
 */
export type ReplaceOrder = "create-first" | "delete-first";

// `skip` ends an operation, like `success` and `error`.
export type OperationLifecycleStatus =
  "start" | "success" | "error" | "skip" | "dry-run";

export type OperationLifecycleReason =
  | "taken-over"
  | "dependency-replaced"
  | "retired"
  | "read-not-implemented"
  | "not-created"
  | "key-unknown"
  | "passed";

export type OperationLifecycleEvent = {
  level: "info" | "error";
  event: "reconciler.operation.lifecycle";
  operation: OperationName;
  status: OperationLifecycleStatus;
  resourceId: string;
  resourceType: ResourceType;
  /**
   * `dependency-replaced`: the delete of a dependent that blocks the delete
   * of a replaced resource.
   * `taken-over`: a create that took over a resource that already existed.
   * `retired`: the delete of an instance that a create-first replace
   * retired.
   * `read-not-implemented`: a skipped read of a class with no read.
   * `not-created`: a skipped delete of a creating record whose resource
   * `find` did not find.
   * `key-unknown`: a skipped delete of a creating record whose key has
   * undefined values.
   * `passed`: the rotate of a credential whose value `--credential` passed.
   */
  reason?: OperationLifecycleReason;
  /**
   * With the reason `dependency-replaced`: the resource whose replacement
   * deletes this one first. Plan names it in `PlanNode.replacedDependency`.
   */
  replacedDependency?: string;
  /** With the operations `rotate` and `load`: the name of the credential. */
  credential?: string;
  errorName?: string;
  errorMessage?: string;
  /**
   * With the status `error`, when a Blueprints client threw the error or an
   * error in its chain of `cause`: the call that failed.
   */
  errorCall?: ErrorMetadata;
};

/**
 * A field of a resource's read failed its validator. The read still counts:
 * the value is what the provider holds, and drift compares it with the
 * params, so deploy can correct it. Drift skips the field when changing it
 * would replace the resource.
 */
export type ReadInvalidValueEvent = {
  level: "warn";
  event: "reconciler.read.invalid-value";
  resourceId: string;
  resourceType: ResourceType;
  field: string;
  /** As in `ValueValidationError`, which hides a sensitive value. */
  issues: string[];
};

/**
 * Deploy creates a resource again over an earlier create that did not
 * finish. The class has no `find`, and either the provider assigns the key
 * or the class has no `read`, so deploy can't tell whether the earlier create
 * made the resource. If it did, that resource is left with no record, and
 * only a person can find and delete it.
 */
export type CreateRepeatedEvent = {
  level: "warn";
  event: "reconciler.create.repeated";
  resourceId: string;
  resourceType: ResourceType;
};

export type OperationWaitingEvent = EventContext & {
  level: "info";
  event: "reconciler.operation.waiting";
  resourceId: string;
  resourceType: ResourceType;
  operation: OperationName;
  attempt: number;
  message: string;
  cause?: string;
  advice?: string;
};

export type OperationEvent =
  | OperationLifecycleEvent
  | OperationWaitingEvent
  | ReadInvalidValueEvent
  | CreateRepeatedEvent;

export type DeployDecisionEvent = {
  level: "info";
  event: "reconciler.deploy.decision";
  resourceId: string;
  resourceType: ResourceType;
  decision:
    | "create"
    | "update"
    | "replace"
    | "drift-update"
    | "drift-replace"
    | "drift-recreate"
    | "noop";
  replaceFields?: ReplaceField[];
  ignoredDrift?: string[];
  /** Set with the decisions `replace` and `drift-replace`. */
  replaceOrder?: ReplaceOrder;
  /**
   * Set when deploy creates the resource without its contributions, as the
   * first member of a dependency cycle. A later decision for the same
   * resource applies its full params.
   */
  placeholder?: true;
};

export type DriftDetectedEvent = {
  level: "info";
  event: "reconciler.drift.detected";
  resourceId: string;
  resourceType: ResourceType;
  diff: Record<string, unknown>;
};

export type HoldWaitingEvent = {
  level: "warn";
  event: "reconciler.hold.waiting";
  deploymentId: string;
  executionId: string;
  holderExecutionId: string;
};

/**
 * A record was not deleted because its type has no class. In destroy, this
 * includes a desired resource whose record has a different type.
 */
export type OrphanDeletionSkippedEvent = {
  level: "warn";
  event: "reconciler.orphan-deletion.skipped";
  reason: "resource-type-not-registered";
  workflow: "deploy" | "destroy";
  resourceId: string;
  resourceType: ResourceType;
  /**
   * The orphans the skipped orphan depends on, directly or through another
   * orphan. In destroy, also the desired resources it depends on. These are
   * kept in place, because the skipped orphan still refers to them.
   */
  keptDependencies: string[];
};

/**
 * A resource that this deploy did not finish still has a credential value
 * that the deploy replaced, and deploy could not give it the new one.
 */
export type CredentialNotRenewedEvent = {
  level: "warn";
  event: "reconciler.credential.not-renewed";
  resourceId: string;
  resourceType: ResourceType;
  message: string;
};

/** A message that a source's `read` passed to `warn`. */
export type SourceWarningEvent = {
  level: "warn";
  event: "reconciler.source.warning";
  resourceId: string;
  resourceType: ResourceType;
  message: string;
};

/** A message that a source's `prefetch` passed to `notify`. */
export type SourceNoticeEvent = {
  level: "info";
  event: "reconciler.source.notice";
  /** The class of the sources that `prefetch` fetches. */
  resourceType: ResourceType;
  message: string;
};

/** A provider package named in state could not be loaded. */
export type ProviderLoadFailedEvent = {
  level: "warn";
  event: "reconciler.provider.load-failed";
  provider: string;
  errorMessage: string;
};

export type ResourceIdsRenamingEvent = {
  level: "info";
  event: "reconciler.state.renaming";
  count: number;
};

export type RunStartedEvent = {
  level: "info";
  event: "reconciler.run.started";
  workflow: "deploy" | "destroy";
  total: number;
};

export type ResourceOutcome =
  | "created"
  | "updated"
  | "replaced"
  | "deleted"
  | "unchanged"
  | "kept"
  | "failed"
  | "needs-approval"
  | "not-run";
export type ResourceResult = {
  id: string;
  resourceType: ResourceType;
  group?: ResourceGroupId;
  durationMs: number;
  action?: "create" | "update" | "replace" | "delete";
  outcome: ResourceOutcome;
  /** Fields that still read as their value before a recent update. */
  ignoredDrift?: string[];
  /** For needs-approval, what would be lost and the exact --replace target. */
  deletes?: string;
  replace?: string;
  error?: {
    message: string;
    call?: ErrorMetadata;
    cause?: string;
    advice?: string;
  };
  declaredAt?: string;
  exists?: boolean;
  oldCopy?: "kept" | "deleted";
  needs?: string[];
};

export type ResourceFinishedEvent = Omit<ResourceResult, "id"> & {
  level: "info" | "error";
  event: "reconciler.resource.finished";
  resourceId: string;
};

export type RunResult = Record<ResourceOutcome, number> & {
  workflow: "deploy" | "destroy";
  status: "ok" | "failed";
  durationMs: number;
  resources: ResourceResult[];
  /** A failure outside a resource, such as opening the state store. */
  error?: { message: string };
  urls: Record<string, string[]>;
};

export type RunFinishedEvent = RunResult & {
  level: "info" | "error";
  event: "reconciler.run.finished";
};

export type ReconcilerEvent = EventContext &
  (
    | RunStartedEvent
    | RunFinishedEvent
    | ResourceFinishedEvent
    | OperationWaitingEvent
    | ResourceIdsRenamingEvent
    | OperationLifecycleEvent
    | ReadInvalidValueEvent
    | CreateRepeatedEvent
    | CredentialNotRenewedEvent
    | DeployDecisionEvent
    | DriftDetectedEvent
    | HoldWaitingEvent
    | OrphanDeletionSkippedEvent
    | ProviderLoadFailedEvent
    | SourceNoticeEvent
    | SourceWarningEvent
  );

export type ReconcilerEventEmitter = (
  event: ReconcilerEvent,
) => void | Promise<void>;

/**
 * The seam a driver fills in to deliver an event. Emission is a step so that
 * each driver decides how it is recorded: `toEmitStep` simply awaits the
 * emitter, while the durable driver's `durableEmitter` checkpoints it so that
 * replaying a workflow does not re-emit events it has already delivered.
 */
export type EmitStep<TEvent = ReconcilerEvent> = (
  event: TEvent,
) => AsyncGenerator<unknown, void, unknown>;

/**
 * Adapts a plain emitter to the driver seam, for drivers that just await.
 * Absorbs an absent emitter: the returned step then delivers nothing, so
 * downstream code always has an emit step and never guards.
 */
export function toEmitStep<TEvent>(
  emit?: (event: TEvent) => void | Promise<void>,
): EmitStep<TEvent> {
  return async function* (event) {
    await emit?.(event);
  };
}
