/**
 * What the nodes of deploy's and destroy's graphs return, and how a run of a
 * graph reports its failures. A node catches the failure of its own
 * operation and returns it as an outcome, so that `step.dag` never stops the
 * other nodes for it. The errors that `mustPropagate` accepts still stop the
 * whole run.
 */
import { VersionConflict } from "@notation/state";
import type { Overrides } from "../overrides";
import { SourcePrefetchError } from "../prefetch";
import { findReportedError, type ReportedOperation } from "../reported-error";
import {
  UnobtainableCredentialError,
  uniqueCredentials,
  type UnobtainableCredential,
} from "../unobtainable-credential";
import { DeploymentHoldLostError } from "./deployment-hold";
import {
  InfrastructureError,
  WorkflowCancelledError,
  WorkflowEffectError,
  WorkflowValueError,
} from "./sdk";

/**
 * The number of nodes of a graph that may have a provider call or a state
 * write in flight at once, when the options set no limit.
 */
export const DEFAULT_CONCURRENCY = 10;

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
 * - A `SourcePrefetchError`. A deploy fetches all of its sources together,
 *   so every node that reads a source would fail with the same error.
 * - An error that the durable runtime records for a step that the reconciler
 *   got wrong: a `WorkflowValueError`, for a value that is not durable or
 *   that fails its schema, and a `WorkflowEffectError` for an effect request
 *   that is invalid or differs from the recorded one. An effect whose
 *   outcome stays unknown fails only its resource.
 */
export function mustPropagate(error: unknown): boolean {
  return (
    InfrastructureError.is(error) ||
    DeploymentHoldLostError.is(error) ||
    error instanceof WorkflowCancelledError ||
    error instanceof VersionConflict ||
    SourcePrefetchError.is(error) ||
    error instanceof WorkflowValueError ||
    (error instanceof WorkflowEffectError &&
      error.code !== "EFFECT_OUTCOME_UNKNOWN")
  );
}

/**
 * Runs the operation of a node, and returns its failure as an outcome,
 * unless `mustPropagate` accepts the error.
 */
export async function* settle<T>(
  run: () => AsyncGenerator<any, T, any>,
): AsyncGenerator<any, T | { status: "failed"; error: unknown }, any> {
  try {
    return yield* run();
  } catch (error) {
    if (mustPropagate(error)) throw error;
    return { status: "failed", error };
  }
}

/** A resource whose node failed, in a `ResourcesFailedError`. */
export type FailedResource = {
  resourceId: string;
  /** The `name` of the node's error, such as `CredentialsProviderError`. */
  name: string;
  message: string;
  /**
   * The stack of the node's error, then the stack of each of its causes,
   * each after `Caused by: `. The CLI prints the frames that are in the
   * user's project, or the whole stack with `--debug`.
   */
  stack?: string;
  /**
   * The operation whose error event printed the error, if one did. The CLI
   * then names the operation instead of printing the message again.
   */
  reportedOperation?: ReportedOperation;
};

/**
 * Thrown at the end of a deploy or destroy in which a node failed, unless
 * a single node failed and no node was blocked. Then the error of that node
 * is thrown as it is.
 *
 * It contains only strings and plain data, so that the durable runtime can
 * record it whatever the errors of the nodes contain.
 */
export class ResourcesFailedError extends Error {
  readonly _tag = "ResourcesFailedError" as const;
  readonly workflow: "deploy" | "destroy";
  readonly failed: FailedResource[];
  readonly blocked: { resourceId: string; after: string[] }[];
  /** Says why a blocked resource was left as it is. */
  readonly blockedReason: string;
  /**
   * The credentials of each `UnobtainableCredentialError` among the
   * failures, each once, so that the CLI can print one deploy command for
   * all of them.
   */
  readonly credentials?: UnobtainableCredential[];
  /** The overrides of those errors, for that command. */
  readonly overrides?: Overrides;

  constructor(params: {
    workflow: "deploy" | "destroy";
    failed: FailedResource[];
    blocked: ResourcesFailedError["blocked"];
    blockedReason: string;
    credentials?: UnobtainableCredential[];
    overrides?: Overrides;
  }) {
    const lines = [`The ${params.workflow} failed.`];
    if (params.failed.length > 0) {
      lines.push(
        "These resources failed:",
        ...params.failed.map(({ resourceId, message }) =>
          indentFollowing(`  ${resourceId}: ${message}`),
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
    this.workflow = params.workflow;
    this.failed = params.failed;
    this.blocked = params.blocked;
    this.blockedReason = params.blockedReason;
    if (params.credentials) this.credentials = params.credentials;
    if (params.overrides) this.overrides = params.overrides;
  }

  static is(error: unknown): error is ResourcesFailedError {
    return (
      typeof error === "object" &&
      error !== null &&
      (error as { _tag?: unknown })._tag === "ResourcesFailedError"
    );
  }
}

/**
 * Indents every line of `text` after the first by four spaces, so that a
 * message of several lines stays under the line that names its resource.
 */
function indentFollowing(text: string): string {
  return text.replaceAll("\n", "\n    ");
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
  const unobtainable = failed
    .map(({ error }) => error)
    .filter(UnobtainableCredentialError.is);
  const overrides = unobtainable.find((error) => error.overrides)?.overrides;
  throw new ResourcesFailedError({
    workflow,
    failed: failed.map(({ resourceId, error }) => {
      const reported = findReportedError(error)?.reportedOperation;
      return {
        resourceId,
        name: error instanceof Error ? error.name : "UnknownError",
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof Error ? { stack: stackOf(error) } : {}),
        ...(reported ? { reportedOperation: reported } : {}),
      };
    }),
    blocked,
    blockedReason,
    ...(unobtainable.length > 0
      ? {
          credentials: uniqueCredentials(
            unobtainable.flatMap((error) => error.credentials),
          ),
        }
      : {}),
    ...(overrides ? { overrides } : {}),
  });
}

/** The stack of `error`, then the stack of each of its causes. */
function stackOf(error: Error): string {
  const stacks: string[] = [];
  const seen = new Set<unknown>();
  for (
    let current: unknown = error;
    current instanceof Error && !seen.has(current);
    current = current.cause
  ) {
    seen.add(current);
    stacks.push(current.stack ?? `${current.name}: ${current.message}`);
  }
  return stacks.join("\nCaused by: ");
}
