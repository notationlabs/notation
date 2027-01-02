import {
  assertImmutableOutputs,
  assertRequiredOutputs,
  onlyReplaceChanges,
  type BaseResource,
} from "@notation/resource";
import {
  type StepRunner,
  type UpdateResourceParams,
  callProvider,
  emitLifecycleEvent,
  emitErrorEvent,
} from "./operation.types";
import {
  appliedSentVersions,
  markSentVersions,
  runPendingOperation,
  reportWait,
} from "./operation.pending";
import { readResourceOperation } from "./operation.read";
import { recentUpdates } from "../read-lag";
import { recordedConfig, revealForCall } from "../sensitive";
import { recordMutation } from "./deferred-checks";
import {
  getCredentialOutputs,
  getOperationState,
  getRecordedParams,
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
          const reveal = (values: Record<string, unknown>) =>
            revealCredentials(
              revealForCall(params.resource, values),
              params.resource,
              params.recordedParams,
            );
          await callProvider(params, async () =>
            params.resource.update!(
              params.resource.key,
              reveal(params.patch),
              reveal(params.resourceParams),
              getOperationState(params.resource),
              context,
              params.lastParams &&
                getRecordedParams(params.resource, params.lastParams),
            ),
          );
        } catch (error) {
          throw markSentVersions(error, sent);
        }
        return { sent, updatedAt: Date.now() };
      },
      params.maxOperationAttempts,
      versions.pending,
      reportWait(params, "update"),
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

    // The resource keeps its outputs from before the update until the read
    // has every new one. Another resource can decide in the meantime, and a
    // missing output could make it decide a replace.
    let output: Record<string, unknown> = {
      ...getCredentialOutputs(params.resource),
      ...params.resource.key,
      ...params.resourceParams,
    };

    // When a check fails, the update was still made, so it is recorded with
    // the outputs known at that point.
    let outputsRead = false;
    yield* recordMutation(
      params.persist,
      () => ({
        id: params.resource.id,
        group: params.resource.group,
        type: params.resource.type,
        provider: params.resource.provider,
        lastOperation: "update",
        lastOperationAt: new Date().toISOString(),
        ...(typeof result?.updatedAt === "number"
          ? recentUpdates(params, result.updatedAt)
          : {}),
        config:
          params.config ??
          recordedConfig(params.resource, params.resourceParams),
        params: params.resource.toState(params.resourceParams),
        output: params.resource.toState(output),
        dependsOn: params.dependsOn,
      }),
      [
        async function* () {
          try {
            const readResult = yield* readResourceOperation(step, {
              resource: params.resource,
              key: params.resource.keyOf(output),
              resourceParams: params.resourceParams,
              persistedOutput: params.persistedOutput,
              emit: params.emit,
              maxOperationAttempts: params.maxOperationAttempts,
            });
            output = { ...output, ...readResult };
            assertRequiredOutputs(params.resource, output);
            outputsRead = true;
            params.resource.setOutput(output);
          } catch (error) {
            // The read that finishes the update later compares with these. An
            // incomplete read can have returned a changed immutable output,
            // which must not replace the value to compare with.
            output = {
              ...definedOutputs(output),
              ...immutableOutputs(params.resource, {
                ...params.persistedOutput,
                ...params.observedOutput,
              }),
            };
            throw error;
          }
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
            output,
            "An update changed them, and state records the new values. The schema must not make this claim for an output that an update can change, as a resource that reads the output through ~state then reads a stale value",
          );
        },
      ],
      () => Boolean(params.resource.read) && !outputsRead,
    );

    yield* emitLifecycleEvent(params, "update", "success");
  } catch (err) {
    yield* emitErrorEvent(params, "update", err);
    throw err;
  }
}

const definedOutputs = (output: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(output).filter(([, value]) => value !== undefined),
  );

/** The values in `output` of the outputs that only a replace changes. */
function immutableOutputs(
  resource: BaseResource,
  output: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(resource.schema)
      .filter(
        ([name, item]) =>
          item.propertyType === "computed" &&
          onlyReplaceChanges(item) &&
          output[name] !== undefined,
      )
      .map(([name]) => [name, output[name]]),
  );
}
