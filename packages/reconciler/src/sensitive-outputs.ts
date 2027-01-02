import {
  MissingSensitiveValue,
  hideSensitive,
  lacksSensitiveValue,
  revealSensitive,
  type BaseResource,
  type DurableObject,
} from "@notation/resource";
import { runPendingOperation } from "./operations/operation.pending";
import { messageScrubber, scrubCallError } from "./sensitive";
import { createStepRunner, runOperation } from "./step-runner";

type ReadOptions = NonNullable<Parameters<BaseResource["getParams"]>[0]>;
type PlanReadOptions = NonNullable<Parameters<BaseResource["planParams"]>[0]>;

/**
 * The params that deploy records and compares, with a marker in place of each
 * sensitive value. See `hideSensitive`.
 */
export async function readParams(
  resource: BaseResource,
  options: ReadOptions = {},
): Promise<DurableObject> {
  return withSensitiveOutputs(resource, options, () =>
    resource.getParams(options),
  );
}

/** `readParams` for a plan, in which a param can be unknown. */
export async function readPlanParams(
  resource: BaseResource,
  options: PlanReadOptions = {},
): Promise<Record<string, unknown>> {
  return withSensitiveOutputs(resource, options, () =>
    resource.planParams(options),
  );
}

/**
 * Runs the code that computes the params of `resource`. That code can read a
 * sensitive output of another resource, which state has only as a marker. Its
 * value then comes from the code of that resource, or from a read of it, and
 * the code runs again.
 */
async function withSensitiveOutputs<T extends object>(
  resource: BaseResource,
  options: PlanReadOptions,
  compute: () => Promise<T>,
): Promise<T> {
  const tried = new Set<string>();
  for (;;) {
    try {
      const params = await compute();
      return hideSensitive(resource, params);
    } catch (error) {
      if (!(error instanceof MissingSensitiveValue)) {
        throw scrubInputs(resource, error);
      }
      const { output } = error;
      const producer = error.resource as BaseResource;
      const key = JSON.stringify([producer.id, output]);
      if (tried.has(key)) {
        throw new Error(
          `${error.message}. ${resource.id} takes it. Replace ${producer.id} with --replace ${producer.id}, so that the provider returns a new value, or take the value from a credential.`,
        );
      }
      tried.add(key);
      await recoverOutput(producer, output, options);
    }
  }
}

async function recoverOutput(
  producer: BaseResource,
  output: string,
  options: PlanReadOptions,
): Promise<void> {
  const recorded = () =>
    (producer.output as Record<string, unknown> | null)?.[output];
  await holdDeclaredValues(producer, options);
  if (!lacksSensitiveValue(recorded()) || !producer.read) return;
  const params = revealSensitive(producer.output);
  const scrub = messageScrubber(producer.schema, params);
  const read = await runOperation(
    runPendingOperation(createStepRunner(), "sensitive:read", async (context) =>
      producer.read!(producer.key, context, params)
        .then((result) => hideSensitive(producer, producer.toResult(result)))
        .catch((error) => {
          throw scrubCallError(error, scrub);
        }),
    ),
  );
  const live = (read as Record<string, unknown> | undefined)?.[output];
  // The provider can have changed the value since deploy recorded it.
  if (live !== undefined && !lacksSensitiveValue(live)) {
    producer.setOutput({ ...producer.output, [output]: live });
  }
}

/**
 * Computes the params in code, so that the process has the values that state
 * has only as markers. An error is ignored: the operation that needs a value
 * says so itself.
 */
export async function holdDeclaredValues(
  resource: BaseResource,
  options: PlanReadOptions = {},
): Promise<void> {
  await readPlanParams(resource, options).catch(() => {});
}

/** User code can put a value that it read in its error. */
function scrubInputs(resource: BaseResource, error: unknown): unknown {
  const scrubs = [resource, ...resource.getDependencies()].map((source) =>
    messageScrubber(
      source.schema,
      source.config as Record<string, unknown>,
      source.output as Record<string, unknown> | null,
    ),
  );
  return scrubCallError(error, (text) =>
    scrubs.reduce((scrubbed, scrub) => scrub(scrubbed), text),
  );
}
