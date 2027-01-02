import { isDeepStrictEqual } from "node:util";
import { eventContext } from "../events";
import {
  containsUnknownAfterApply,
  isCredentialMarker,
  isCredentialRef,
  isCredentialSource,
  validateParams,
  type BaseCredentialSource,
  type BaseResource,
  type CredentialSourceContext,
  type DurableObject,
  type ResourceGroupRef,
} from "@notation/resource";
import { isCreatingRecord } from "@notation/state";
import {
  getCredentialVersion,
  holdCredential,
  holdsCredential,
} from "../credentials";
import { emitErrorEvent, emitLifecycleEvent } from "../operations";
import { getDependencyIds, hasSameEdges } from "../plan";
import { assertSameType } from "../resource-type";
import { messageScrubber, recordedConfig, scrubCallError } from "../sensitive";
import { readPlanParams } from "../sensitive-outputs";
import { canPrefetch, prefetchedFor } from "../prefetch";
import {
  dependsOnCreation,
  loadSourceValue,
  readAndDecideSource,
  replacementSourceError,
} from "../sources";
import { mustPropagate } from "./graph";
import { openStateSession, readParamsStep, sameGroup } from "./reconcile";
import { durableEmitter, type DurableStepRunner } from "./step";
import type { CheckedSource, DeployContext } from "./types";

async function sourceContext(
  opts: DeployContext,
  source: BaseCredentialSource,
): Promise<CredentialSourceContext> {
  return {
    id: source.qualifiedId,
    executionId: opts.executionId,
    app: opts.app,
    stage: opts.stage,
    ...(canPrefetch(source)
      ? prefetchedFor(await opts.getPrefetched(), source)
      : {}),
  };
}

/**
 * Reconciles a source: reads its revision, and records its params and
 * outputs. A source with no record is created, and one whose params or
 * outputs changed is updated. Nothing is called at a provider but `read`.
 * `step` must already be scoped to the source.
 */
export async function* reconcileSource(
  step: DurableStepRunner,
  source: BaseCredentialSource,
  opts: DeployContext,
): AsyncGenerator<any, void, any> {
  const session = yield* openStateSession(step, opts, source);
  assertSameType(source, session.node);
  const record =
    session.node && !isCreatingRecord(session.node) ? session.node : undefined;

  const params = yield* readParamsStep(step, source, {
    recordedOutputs: opts.recordedOutputs,
  });
  await validateParams(source, params, "deploy");
  const dependsOn = getDependencyIds(source);

  const checked = opts.sources?.get(source.id);
  const { decision, output } =
    checked && isDeepStrictEqual(checked.params, params)
      ? checked.change
      : yield* readAndDecideSource(
          step.scope("source-read"),
          (scope) => durableEmitter(scope, opts.emit),
          source,
          params,
          () => sourceContext(opts, source),
          record,
        );
  source.setOutput(output);
  yield* durableEmitter(
    step,
    opts.emit,
  )({
    level: "info",
    event: "reconciler.deploy.decision",
    ...eventContext(source.group),
    resourceId: source.id,
    resourceType: source.type,
    decision,
  });

  const group = (record?.group ?? null) as ResourceGroupRef | null;
  const rewrite =
    record &&
    (session.unhidden ||
      !hasSameEdges(record, dependsOn) ||
      record.provider !== source.provider ||
      !sameGroup(group, source.group));
  if (!opts.dryRun && (decision !== "noop" || rewrite)) {
    yield* session.persist({
      id: source.id,
      group: source.group,
      type: source.type,
      provider: source.provider,
      kind: "credential-source",
      lastOperation: decision === "create" ? "create" : "update",
      lastOperationAt: new Date().toISOString(),
      config: recordedConfig(source, params),
      params: source.toState(params),
      output: source.toState(output),
      dependsOn,
    });
  }
}

/**
 * Calls the source's `loadCredential`, and holds the value under the
 * version of its credential, which does not change. Nothing records the
 * value. The source's output holds the params and the revision that deploy
 * reconciled it with, so a redelivery, which replays the reconcile, loads
 * the same value. A redelivery that still has the value in memory only
 * replays the events.
 */
export async function* loadSourceCredential(
  step: DurableStepRunner,
  opts: DeployContext,
  source: BaseCredentialSource,
): AsyncGenerator<any, void, any> {
  const name = "value";
  const version = getCredentialVersion(source, name);
  // The source's apply node sets the version, and runs before the nodes
  // of its consumers.
  if (version === null) {
    throw new Error(
      `Cannot load the credential of ${source.id}: deploy has not applied the source`,
    );
  }
  const event = { resource: source, emit: durableEmitter(step, opts.emit) };
  yield* emitLifecycleEvent(event, "load", "start", { credential: name });
  try {
    if (!opts.applied && !holdsCredential(version)) {
      const value = await loadSourceValue(
        source,
        source.output as Record<string, unknown>,
        await sourceContext(opts, source),
      );
      holdCredential(value, version);
    }
  } catch (error) {
    const scrubbed = scrubCallError(
      error,
      messageScrubber(source.schema, source.output),
    );
    yield* emitErrorEvent(event, "load", scrubbed, { credential: name });
    throw scrubbed;
  }
  yield* emitLifecycleEvent(event, "load", "success", { credential: name });
}

// The dependent's ordinary obtain step runs after the parent's delete.
// Check its source now and keep only the revision in the journal.
export async function* checkReplacementSources(
  step: DurableStepRunner,
  opts: DeployContext,
  consumers: BaseResource[],
  recreated: ReadonlySet<string>,
): AsyncGenerator<any, DeployContext["sources"], any> {
  if (opts.dryRun) return;
  const checked = new Map<string, CheckedSource>();
  for (const consumer of consumers) {
    for (const ref of consumer.getOutputRefs()) {
      const source = ref.resource;
      if (!isCredentialRef(ref) || !isCredentialSource(source)) continue;
      if (checked.has(source.id) || dependsOnCreation(source, recreated)) {
        continue;
      }
      const scope = step.scope(encodeURIComponent(source.id));
      try {
        const params = yield* scope.run(
          "params",
          async () =>
            (await readPlanParams(source, {
              recordedOutputs: opts.recordedOutputs,
            })) as DurableObject,
        );
        if (containsUnknownAfterApply(params)) continue;
        const record = yield* scope.run("record", () =>
          opts.state.get(source.id),
        );
        const change = yield* readAndDecideSource(
          scope,
          (part) => durableEmitter(part, opts.emit),
          source,
          params,
          () => sourceContext(opts, source),
          record,
        );
        const { output } = change;
        const marker = output.value;
        if (!isCredentialMarker(marker) || !marker.$credential.version) {
          throw new Error("Missing credential version");
        }
        const version = marker.$credential.version;
        // After the apply graph has finished, a redelivery repeats the steps
        // but needs no value.
        if (!opts.applied && !holdsCredential(version)) {
          const value = await loadSourceValue(
            source,
            output,
            await sourceContext(opts, source),
          );
          holdCredential(value, version);
        }
        checked.set(source.id, { params, change });
      } catch (error) {
        if (mustPropagate(error)) throw error;
        throw replacementSourceError(consumer.id, source.id, error);
      }
    }
  }
  return checked;
}
