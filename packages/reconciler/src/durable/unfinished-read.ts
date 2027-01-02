import {
  SchemaStructureError,
  assertImmutableOutputs,
  assertRequiredOutputs,
  type BaseResource,
  type RecordedOutputs,
} from "@notation/resource";
import type { StateNode } from "@notation/state";
import { addCredentialMarkers } from "../credentials";
import { toPersistedState } from "../operations";
import { READ_AFTER_CREATE_RETRY_MS } from "../operations/operation.create";
import { readDriftOperation } from "../operations/operation.read";
import type { DriftRead } from "../plan";
import { settle } from "./graph";
import { openStateSession, type ResourceStateSession } from "./reconcile";
import { durableEmitter, scopeStep, type DurableStepRunner } from "./step";
import type { DurableStep } from "./sdk";
import type { DurableDeployOptions } from "./types";

/**
 * Checks for an interrupted delete or finishes a read after a write. Reads
 * the resource by the recorded key and params, never repeats the mutation,
 * and records the outputs. Also runs with drift detection off.
 *
 * Throws when the read fails, or when a required output is still missing. The
 * record keeps its read or delete mark until a read succeeds or deploy
 * creates the resource again.
 */
export async function* finishRead(
  step: DurableStepRunner,
  opts: DurableDeployOptions,
  resource: BaseResource,
  session: ResourceStateSession & { node: StateNode },
): AsyncGenerator<any, { node: StateNode; driftRead: DriftRead }, any> {
  const { node } = session;
  if (!resource.read) {
    throw new Error(
      `Cannot finish the read of ${resource.id}: its class no longer has a read operation.`,
    );
  }
  const driftRead = yield* readDriftOperation(
    step,
    {
      resource,
      key: resource.keyOf(node.output),
      resourceParams: node.params,
      persistedOutput: node.output,
      emit: durableEmitter(step, opts.emit),
      maxOperationAttempts: opts.maxOperationAttempts,
    },
    // As in the read after the create, which may have stopped a moment ago.
    // Without it, deploy would create a resource that exists again.
    node.needsRead && resource.readLagsCreate && node.lastOperation === "create"
      ? { retryNotFoundMs: READ_AFTER_CREATE_RETRY_MS }
      : undefined,
  );
  if (driftRead.kind === "absent") return { node, driftRead };

  // The record can hold immutable outputs from before the update. They are
  // only compared below, so that one that the read lacks counts as missing.
  const output = addCredentialMarkers(resource, {
    ...Object.fromEntries(
      Object.entries(node.output).filter(([name]) => {
        const item = resource.schema[name];
        return item?.propertyType !== "computed" || item.primaryKey;
      }),
    ),
    ...driftRead.output,
  });
  assertRequiredOutputs(resource, output);
  // An update gets these outputs as its state. If a param differs from the
  // record, someone changed it outside notation. The record keeps the value that
  // deploy sent, as it does after any other read. Otherwise, the update would
  // take a setting that someone else made for one that the code has removed.
  const settledOutput = {
    ...output,
    ...Object.fromEntries(
      Object.keys(output)
        .filter((name) => resource.schema[name]?.propertyType === "param")
        .map((name) => [name, node.output[name]]),
    ),
  };
  resource.setOutput(settledOutput);
  const { needsRead: _, pendingDelete: _deleted, ...settled } = node;
  const observed = { ...settled, output: resource.toState(settledOutput) };
  if (!opts.dryRun) {
    yield* session.persist(
      toPersistedState(observed, node.dependsOn ?? []),
      "observed",
    );
  }
  // As after an update: the record has the new values before this throws.
  if (node.lastOperation === "update") {
    assertImmutableOutputs(
      resource,
      node.output,
      output,
      "An update changed them, and state records the new values. The schema must not make this claim for an output that an update can change, as a resource that reads the output through ~state then reads a stale value",
    );
  }
  return { node: observed, driftRead };
}

/**
 * What `finishStateReads` found, by the ID of the target: its outputs, null
 * if it no longer exists, or why its read failed. A map, as an ID can be the
 * name of a property that every object has, such as `constructor`.
 */
export type FinishedReads = Map<string, RecordedOutputs[string]>;

/**
 * Finishes the reads of the targets of `~state` refs, before deploy takes
 * the snapshot that the refs read. A `~state` ref is no edge in the graph, so
 * its target can depend on its reader. If the read waited for the target's
 * decide node, that reader would wait for the read, and neither would ever
 * run. A read that fails here does not stop the deploy: only the readers of
 * the target fail, and the resources that wait for them are blocked.
 */
export async function* finishStateReads(
  step: DurableStep,
  opts: DurableDeployOptions,
): AsyncGenerator<any, FinishedReads, any> {
  const found: FinishedReads = new Map();
  const targets = opts.resources.filter((r) => r.isStateRefTarget());
  if (targets.length === 0) return found;
  const unread = yield* step.run("notation:unfinished-reads", async () => {
    const ids: string[] = [];
    for (const { id } of targets) {
      const node = await opts.state.get(id);
      if (node?.needsRead || node?.pendingDelete) ids.push(id);
    }
    return ids;
  });
  for (const id of unread) {
    const resource = targets.find((target) => target.id === id)!;
    const result = yield* settle(async function* () {
      const scope = scopeStep(
        step,
        `notation:unfinished:${encodeURIComponent(id)}`,
        "unfinished",
      );
      const session = yield* openStateSession(scope, opts, resource);
      return yield* finishRead(
        scope,
        opts,
        resource,
        session as ResourceStateSession & { node: StateNode },
      );
    });
    if ("status" in result) {
      const { error } = result;
      // The record is settled when only this check fails. See `finishRead`.
      found.set(id, {
        unread:
          error instanceof Error || SchemaStructureError.is(error)
            ? (error as Error).message
            : String(error),
      });
    } else {
      found.set(
        id,
        result.driftRead.kind === "absent"
          ? null
          : { outputs: result.node.output },
      );
    }
  }
  return found;
}
