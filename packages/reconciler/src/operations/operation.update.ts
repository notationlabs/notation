import {
  assertImmutableOutputs,
  assertRequiredOutputs,
  deployLookup,
  resolveOutputRefs,
  type DurableObject,
} from "@notation/resource";
import {
  type StepRunner,
  type UpdateResourceParams,
  emitLifecycleEvent,
  emitErrorEvent,
} from "./operation.types";
import {
  appliedSentVersions,
  markSentVersions,
  runPendingOperation,
} from "./operation.pending";
import { readResourceOperation } from "./operation.read";
import { firstDeferredError } from "./deferred-checks";
import {
  getCredentialOutputs,
  getOperationState,
  getSentVersions,
  revealCredentials,
  withSentVersions,
} from "../credentials";

export async function* updateResourceOperation(
  step: StepRunner,
  params: UpdateResourceParams,
): AsyncGenerator<unknown, void, unknown> {
  yield* emitLifecycleEvent(params, "update", "start");

  if (params.dryRun) {
    yield* emitLifecycleEvent(params, "update", "dry-run");
    return;
  }

  try {
    // A resource with no update is replaced on any change, so the decision
    // never routes it here; skipping would drop the change silently.
    if (!params.resource.update) {
      throw new Error(`${params.resource.type} has no update operation`);
    }

    const versions = appliedSentVersions();
    const result = yield* runPendingOperation(
      step,
      "update:remote",
      async (context) => {
        const sent = getSentVersions(params.resourceParams);
        try {
          await params.resource.update!(
            params.resource.key,
            revealCredentials(
              params.patch,
              params.resource,
              params.recordedParams,
            ),
            revealCredentials(
              params.resourceParams,
              params.resource,
              params.recordedParams,
            ),
            getOperationState(params.resource),
            context,
          );
        } catch (error) {
          throw markSentVersions(error, sent);
        }
        return { sent };
      },
      params.maxOperationAttempts,
      versions.pending,
    );
    // On a redelivery, the replayed steps return the versions that the
    // first delivery sent, so the record holds those versions.
    params = {
      ...params,
      resourceParams: withSentVersions(
        params.resourceParams,
        versions.sent(
          // A step recorded before steps returned versions holds no `sent`.
          (result as { sent?: Record<string, string> } | undefined)?.sent,
        ),
      ),
    };

    params.resource.setOutput({
      ...getCredentialOutputs(params.resource),
      ...params.resource.key,
      ...params.resourceParams,
    });

    // When a check fails, the update was still made, so it is recorded with
    // the outputs known at that point.
    const deferredError = yield* firstDeferredError([
      async function* () {
        try {
          const readResult = yield* readResourceOperation(step, {
            resource: params.resource,
            resourceParams: params.resourceParams,
            persistedOutput: params.persistedOutput,
            emit: params.emit,
            maxOperationAttempts: params.maxOperationAttempts,
          });
          params.resource.setOutput({
            ...params.resource.output,
            ...readResult,
          });
        } catch (error) {
          params.resource.setOutput({
            ...params.persistedOutput,
            ...params.resource.output,
          });
          throw error;
        }
      },
      async function* () {
        assertRequiredOutputs(params.resource, params.resource.output);
      },
      async function* () {
        if (!params.persistedOutput) return;
        // For a drift update, the check takes the outputs that the drift
        // read found in place of the record's. If an immutable output
        // differs from the record, the resource was created again outside
        // notation, and the update did not change that output.
        assertImmutableOutputs(
          params.resource,
          { ...params.persistedOutput, ...params.observedOutput },
          params.resource.output,
          "An update changed them, and state records the new values. The schema must not make this claim for an output that an update can change, as a resource that reads the output through ~state then reads a stale value",
        );
      },
    ]);

    yield* params.persist({
      id: params.resource.id,
      group: params.resource.group,
      type: params.resource.type,
      provider: params.resource.provider,
      lastOperation: "update",
      lastOperationAt: new Date().toISOString(),
      // State records the real outputs in place of output refs.
      config: resolveOutputRefs(
        params.resource.config,
        deployLookup,
      ) as DurableObject,
      params: params.resource.toState(params.resourceParams),
      output: params.resource.toState(params.resource.output),
      dependsOn: params.dependsOn,
      dependsOnInstances: params.dependsOnInstances,
    });
    // Thrown only once the record is written, so that state still records
    // the update.
    if (deferredError) throw deferredError;

    yield* emitLifecycleEvent(params, "update", "success");
  } catch (err) {
    yield* emitErrorEvent(params, "update", err);
    throw err;
  }
}
