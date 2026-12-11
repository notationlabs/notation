/**
 * What the nodes of deploy's and destroy's graphs return, and how a run of a
 * graph reports its failures. A node catches the failure of its own
 * operation and returns it as an outcome, so that `step.dag` never stops the
 * other nodes for it. The errors that `mustPropagate` accepts still stop the
 * whole run.
 */
import { VersionConflict } from "@notation/state";
import { SourcePrefetchError } from "../prefetch";
import { DeploymentHoldLostError } from "./deployment-hold";
import { InfrastructureError, WorkflowCancelledError } from "./sdk";

export type NodeOutcome =
  | { status: "done" }
  | { status: "failed"; error: unknown }
  /** The node did not act, because of the outcomes of the nodes in `after`. */
  | { status: "blocked"; after: string[] };

/**
 * Returns true for an error that stops the whole deploy or destroy, rather
 * than the node that hit it:
 *
 * - An `InfrastructureError`, so that the execution is delivered again.
 * - A `DeploymentHoldLostError`, so that no node starts another operation.
 * - A `WorkflowCancelledError`.
 * - A `VersionConflict`, the failed write of a state record.
 * - A `SourcePrefetchError`, which a deploy fetches once for all its
 *   sources, so that every node that reads a source would fail with it.
 */
export function mustPropagate(error: unknown): boolean {
  return (
    InfrastructureError.is(error) ||
    DeploymentHoldLostError.is(error) ||
    error instanceof WorkflowCancelledError ||
    error instanceof VersionConflict ||
    SourcePrefetchError.is(error)
  );
}

/**
 * Runs the operation of a node, and returns its failure as an outcome,
 * unless `mustPropagate` accepts the error.
 */
export async function* settle(
  operation: AsyncGenerator<any, void, any>,
): AsyncGenerator<any, NodeOutcome, any> {
  try {
    yield* operation;
    return { status: "done" };
  } catch (error) {
    if (mustPropagate(error)) throw error;
    return { status: "failed", error };
  }
}

/**
 * Thrown at the end of a deploy or destroy in which a node failed, unless
 * a single node failed and no node was blocked. Then the error of that node
 * is thrown as it is.
 *
 * It keeps only messages, so that the durable runtime can record it whatever
 * the errors of the nodes hold.
 */
export class ResourcesFailedError extends Error {
  readonly failed: { resourceId: string; message: string }[];
  readonly blocked: { resourceId: string; after: string[] }[];

  constructor(params: {
    workflow: "deploy" | "destroy";
    failed: ResourcesFailedError["failed"];
    blocked: ResourcesFailedError["blocked"];
    /** Says why a blocked resource was left as it is. */
    blockedReason: string;
  }) {
    const lines = [`The ${params.workflow} failed.`];
    if (params.failed.length > 0) {
      lines.push(
        "These resources failed:",
        ...params.failed.map(
          ({ resourceId, message }) => `  ${resourceId}: ${message}`,
        ),
      );
    }
    if (params.blocked.length > 0) {
      lines.push(
        `These resources were left as they are, because ${params.blockedReason}:`,
        ...params.blocked.map(
          ({ resourceId, after }) =>
            `  ${resourceId} (after ${after.join(", ")})`,
        ),
      );
    }
    super(lines.join("\n"));
    this.name = "ResourcesFailedError";
    this.failed = params.failed;
    this.blocked = params.blocked;
  }
}

/**
 * Throws if a node in `outcomes` failed or was blocked. See
 * `ResourcesFailedError` for what it throws.
 */
export function throwIfFailed(
  outcomes: ReadonlyMap<string, NodeOutcome>,
  workflow: "deploy" | "destroy",
  blockedReason: string,
): void {
  const failed: { resourceId: string; error: unknown }[] = [];
  const blocked: ResourcesFailedError["blocked"] = [];
  for (const [resourceId, outcome] of outcomes) {
    if (outcome.status === "failed") {
      failed.push({ resourceId, error: outcome.error });
    }
    if (outcome.status === "blocked") {
      blocked.push({ resourceId, after: outcome.after });
    }
  }
  if (failed.length === 1 && blocked.length === 0) throw failed[0]!.error;
  if (failed.length === 0 && blocked.length === 0) return;
  throw new ResourcesFailedError({
    workflow,
    failed: failed.map(({ resourceId, error }) => ({
      resourceId,
      message: error instanceof Error ? error.message : String(error),
    })),
    blocked,
    blockedReason,
  });
}
