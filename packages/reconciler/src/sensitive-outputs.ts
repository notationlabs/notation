import {
  MissingSensitiveValue,
  ResourceNotFoundError,
  UNKNOWN_AFTER_APPLY,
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

/**
 * `readParams` for a plan, in which a param can be unknown. That includes one
 * that takes a sensitive output which this deploy changes, because state no
 * longer has the value from before the change.
 */
export async function readPlanParams(
  resource: BaseResource,
  options: PlanReadOptions = {},
): Promise<Record<string, unknown>> {
  const unknown = new Set<string>();
  return withSensitiveOutputs(
    resource,
    options,
    () =>
      resource.planParams({
        ...options,
        isUnknownOutput: (producer, output) =>
          unknown.has(outputKey(producer, output)),
      }),
    unknown,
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
  /** Set for a plan. Gets each output that `compute` must treat as unknown. */
  unknown?: Set<string>,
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
      const key = outputKey(producer, output);
      if (tried.has(key)) {
        throw new Error(
          `${error.message}. ${resource.id} takes it. ${remedy(producer, output)}`,
        );
      }
      tried.add(key);
      const changes = await recoverOutput(producer, output, options);
      if (changes) unknown?.add(key);
    }
  }
}

const outputKey = (producer: BaseResource, output: string) =>
  JSON.stringify([producer.id, output]);

// A replace can delete data, so it is suggested only when nothing else gives
// the value. The value of a param comes from the code.
function remedy(producer: BaseResource, output: string): string {
  return producer.schema[output]?.propertyType === "param"
    ? `If ${output} changed in the code during this deploy, start a new deploy. Otherwise set ${output} in the code to the value that was deployed, or take the value from a credential.`
    : `Replace ${producer.id} with --replace ${producer.id}, so that the provider returns a new value, or take the value from a credential.`;
}

/**
 * Gets the value of an output that state has only as a marker, from the code
 * or the provider. Returns whether deploy changes the output before another
 * resource takes it, if neither has the value.
 */
async function recoverOutput(
  producer: BaseResource,
  output: string,
  options: PlanReadOptions,
): Promise<boolean> {
  const recorded = () =>
    (producer.output as Record<string, unknown> | null)?.[output];
  await holdDeclaredValues(producer, options);
  if (!lacksSensitiveValue(recorded())) return false;
  // The value in the code would be held if it were the recorded one, so the
  // code has another, and deploy updates or replaces the producer. It doesn't
  // for a volatile param, whose changes it ignores.
  const item = producer.schema[output];
  const changes = item?.propertyType === "param" && !item.volatile;
  if (!producer.read) return changes;
  const params = revealSensitive(producer.output);
  const scrub = messageScrubber(producer.schema, params);
  const read = await runOperation(
    runPendingOperation(createStepRunner(), "sensitive:read", async (context) =>
      producer.read!(producer.key, context, params)
        .then((result) => hideSensitive(producer, producer.toResult(result)))
        .catch((error) => {
          // Deploy creates it again, with new outputs.
          if (ResourceNotFoundError.is(error)) return undefined;
          throw scrubCallError(error, scrub);
        }),
    ),
  );
  if (!read) return true;
  const live = (read as Record<string, unknown>)[output];
  if (live === undefined || lacksSensitiveValue(live)) return changes;
  // Deploy can have updated the producer during the read.
  if (!lacksSensitiveValue(recorded())) return false;
  // The provider can have changed the value since deploy recorded it.
  producer.setOutput({ ...producer.output, [output]: live });
  return false;
}

/**
 * Marks as unknown each sensitive output whose value this process never had.
 * For a resource that deploy creates again, which gives each a new value.
 */
export function forgetLostOutputs(resource: BaseResource): void {
  const output = resource.output as Record<string, unknown> | null;
  if (!output || !lacksSensitiveValue(output)) return;
  resource.setOutput(
    Object.fromEntries(
      Object.entries(output).map(([name, value]) => [
        name,
        lacksSensitiveValue(value) ? UNKNOWN_AFTER_APPLY : value,
      ]),
    ),
  );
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
