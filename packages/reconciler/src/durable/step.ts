import type { NodeOutcome } from "./graph";
import type {
  EmitStep,
  ReconcilerEvent,
  ReconcilerEventEmitter,
} from "../events";
import type { StepRunner } from "../operations";
import type { DurableStep } from "./sdk";
import type { OutcomeReporter } from "./types";

/**
 * The operation seam (`StepRunner`) plus the store handle, which only the
 * durable driver uses. `DurableStep` is @notation/durable's raw step primitive;
 * `scopeStep` wraps one of those into one of these.
 */
export interface DurableStepRunner extends StepRunner {
  /**
   * Narrower than StepRunner's, so a scope keeps its store handle. See
   * `scopeStep` for `stateKey`.
   */
  scope(prefix: string, stateKey?: string): DurableStepRunner;
  store: DurableStep["store"];
  /** The prefix of the step keys, which names this scope in the journal. */
  prefix: string;
  /** Added to the keys of the resource state writes made through this step. */
  stateKey?: string;
}

/**
 * Namespaces the step keys of `step` so an operation can be written once and
 * replayed at several call sites without its keys colliding.
 *
 * The keys a store handle takes are caller-supplied and are not prefixed: a
 * store outlives the scope that opened it, so its call sites qualify their
 * own keys. The one exception is opt-in: a scope given `stateKey` adds it to
 * the keys of the resource state writes made through it and its nested
 * scopes. Deploy writes a member of a cycle more than once, and each write
 * needs its own key.
 */
export function scopeStep(
  step: DurableStep,
  prefix: string,
  stateKey?: string,
): DurableStepRunner {
  const scoped = (key: string) => `${prefix}:${key}`;

  return {
    run: (key, fn) => step.run(scoped(key), fn),
    effect: (key, descriptor) => step.effect(scoped(key), descriptor),
    delay: (key: string, ms: number) => step.delay(scoped(key), ms),
    store: step.store,
    prefix,
    stateKey,
    scope: (nested: string, nestedStateKey = stateKey) =>
      scopeStep(step, scoped(nested), nestedStateKey),
  };
}

/**
 * Checkpoints delivery so that replaying a workflow does not re-emit. The key
 * is derived from the event itself, which keeps it deterministic across a
 * replay; the enclosing scope is what keeps it unique, since an operation
 * emits each (operation, status) pair, and each field's warning, at most
 * once.
 *
 * Emitters must still tolerate a duplicate: the process can crash after the
 * event is delivered but before the checkpoint is written.
 */
export function durableEmitter(
  step: Pick<StepRunner, "run">,
  emit: ReconcilerEventEmitter | undefined,
): EmitStep {
  return async function* (event) {
    if (!emit) return;
    const deliver = () => emit({ ...event, at: new Date().toISOString() });
    emitSteps.add(deliver);
    yield* step.run(emitKey(event), deliver);
  };
}

/** Each graph node may be the first failure of its resource. Give it a distinct
 * checkpoint even if a second node also fails. */
export async function* reportOutcome(
  step: DurableStep,
  reporter: OutcomeReporter,
  phase: "apply" | "delete",
  id: string,
  outcome: NodeOutcome,
  nodeId = id,
) {
  if (outcome.status === "blocked") return;
  const deliver = () =>
    outcome.status === "failed"
      ? reporter.fail(id, outcome.error)
      : reporter.done(id, phase === "delete");
  emitSteps.add(deliver);
  yield* step.run(
    "notation:finished:" + phase + ":" + encodeURIComponent(nodeId),
    deliver,
  );
}

// The step functions that deliver an event, which the deployment hold's
// guard leaves out.
const emitSteps = new WeakSet<() => unknown>();

/** Returns true for a step function that `durableEmitter` made. */
export function isEmitStep(fn: unknown): boolean {
  return typeof fn === "function" && emitSteps.has(fn as () => unknown);
}

function emitKey(event: ReconcilerEvent): string {
  switch (event.event) {
    case "reconciler.operation.waiting":
      return `emit:${event.event}:${event.operation}:${event.attempt}`;
    case "reconciler.operation.lifecycle":
      return `emit:${event.event}:${event.operation}:${event.status}`;
    // A read can warn about several of its fields.
    case "reconciler.read.invalid-value":
      return `emit:${event.event}:${event.field}`;
    default:
      return `emit:${event.event}`;
  }
}
