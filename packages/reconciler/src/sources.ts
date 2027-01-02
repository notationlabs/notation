import { isDeepStrictEqual } from "node:util";
import {
  credentialMarker,
  credentialNames,
  diffParams,
  hideSensitive,
  paramChanges,
  revealSensitive,
  type ParamChange,
  displayValue,
  validateValues,
  type BaseCredentialSource,
  type CredentialSourceContext,
  type DurableObject,
  type ParamsDiffDisplay,
} from "@notation/resource";
import { isCreatingRecord, type StateNode } from "@notation/state";
import { scrubSecretValues } from "@notation/utils";
import {
  computeSourceCredentialVersion,
  omitCredentials,
  recordSecretStrings,
} from "./credentials";
import {
  comparedSchema,
  messageScrubber,
  revealForCall,
  scrubCallError,
} from "./sensitive";
import { eventContext, type EmitStep } from "./events";
import {
  emitLifecycleEvent,
  emitErrorEvent,
  type StepRunner,
} from "./operations";

export type SourceDecision = "create" | "update" | "noop";

export type SourceRead = {
  /** The outputs that `read` returned, which the schema declares. */
  result: Record<string, unknown>;
  /** The messages that `read` passed to `warn`. */
  warnings: string[];
};

/**
 * The outputs in the source's record without its credential, as its
 * operations receive them, with `undefined` in place of each sensitive value
 * that is only in state. Undefined without a record.
 */
export function sourceState(
  source: BaseCredentialSource,
  output: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
  if (!output) return undefined;
  return revealSensitive(
    source.toState(omitCredentials(source, output)),
    () => undefined,
  );
}

export function replacementSourceError(
  consumer: string,
  source: string,
  error: unknown,
) {
  const message = scrubSecretValues(
    error instanceof Error ? error.message : String(error),
  );
  return new Error(
    `Cannot recreate ${consumer}. Could not load ${source}.value. ${message}`,
  );
}

export async function loadSourceValue(
  source: BaseCredentialSource,
  output: Record<string, unknown>,
  context: CredentialSourceContext,
) {
  const value = await source.loadCredential(
    sourceState(source, output),
    context,
  );
  if (value === undefined) {
    throw new Error(
      `The load of ${source.id} (${source.type}) returned no value`,
    );
  }
  recordSecretStrings(value);
  await validateValues(source, { value }, "load");
  return value;
}

// A source can depend on an unchanged resource. Defer only the sources
// whose inputs come from an instance this deploy has yet to create.
export function dependsOnCreation(
  source: BaseCredentialSource,
  recreated: ReadonlySet<string>,
): boolean {
  const pending = new Set(source.getDependencies());
  for (const resource of pending) {
    if (recreated.has(resource.id)) return true;
    for (const parent of resource.getDependencies()) pending.add(parent);
  }
  return false;
}

/** Calls the source's `read`, and checks what it returns. */
export async function readSource(
  source: BaseCredentialSource,
  params: Record<string, unknown>,
  context: CredentialSourceContext,
  record: StateNode | undefined,
): Promise<SourceRead> {
  const warnings: string[] = [];
  const recorded = record && !isCreatingRecord(record) ? record : undefined;
  const returned = await source.readSource(revealForCall(source, params), {
    ...context,
    state: sourceState(source, recorded?.output),
    warn: (message) => warnings.push(message),
  });
  const result = omitCredentials(source, source.toResult(returned ?? {}));
  await validateValues(source, result, "read");
  if (result.revision === undefined) {
    throw new Error(
      `The read of ${source.id} (${source.type}) returned no revision`,
    );
  }
  // Durable journals the warnings with the read, before the CLI prints them.
  const scrub = messageScrubber(
    source.schema,
    params,
    recorded?.output,
    result,
  );
  return {
    result: hideSensitive(source, result),
    warnings: warnings.map(scrub),
  };
}

/**
 * Reads the source, emits the lifecycle events of the read and a warning for
 * each message that `read` passed to `warn`, and decides what deploy does
 * with the source. See `decideSource`. The read runs in a step of `step`, so
 * that a redelivery of the deploy gets the same revision. `emit` gives the
 * emitter for a scope of `step`. `getContext` is called only when the read
 * runs, and not when the step is replayed from the journal.
 */
export async function* readAndDecideSource(
  step: StepRunner,
  emit: (step: StepRunner) => EmitStep,
  source: BaseCredentialSource,
  params: Record<string, unknown>,
  getContext: () => Promise<CredentialSourceContext>,
  record: StateNode | undefined,
): AsyncGenerator<unknown, ReturnType<typeof decideSource>, unknown> {
  const event = {
    resource: source,
    emit: emit(step),
    resourceParams: params,
    persistedOutput: record?.output,
  };
  yield* emitLifecycleEvent(event, "read", "start");
  let read: SourceRead;
  try {
    read = (yield* step.run("read", async () => {
      try {
        return (await readSource(
          source,
          params,
          await getContext(),
          record,
        )) as DurableObject;
      } catch (error) {
        throw scrubCallError(
          error,
          messageScrubber(source.schema, params, record?.output),
        );
      }
    })) as unknown as SourceRead;
  } catch (error) {
    yield* emitErrorEvent(event, "read", error);
    throw error;
  }
  yield* emitLifecycleEvent(event, "read", "success");
  for (const [index, message] of read.warnings.entries()) {
    yield* emit(step.scope(`warning:${index}`))({
      level: "warn",
      event: "reconciler.source.warning",
      ...eventContext(source.group),
      resourceId: source.id,
      resourceType: source.type,
      message: messageScrubber(
        source.schema,
        params,
        record?.output,
        read.result,
      )(message),
    });
  }
  return decideSource(source, record, params, read.result);
}

/**
 * Decides what deploy does with a source, from its record and a read. The
 * source is created when it has no record, and updated when a param, a
 * computed output or a credential's marker differs from the record. It is never replaced. `output`
 * holds a marker for each credential, with the version that the params and
 * the revision make.
 */
export function decideSource(
  source: BaseCredentialSource,
  record: StateNode | undefined,
  params: Record<string, unknown>,
  result: Record<string, unknown>,
): {
  decision: SourceDecision;
  output: Record<string, unknown>;
  diff?: ParamsDiffDisplay;
  changes?: ParamChange[];
} {
  const output: Record<string, unknown> = { ...params, ...result };
  for (const name of credentialNames(source.schema)) {
    output[name] = credentialMarker(
      source.id,
      name,
      computeSourceCredentialVersion(source, name, params, result.revision),
    );
  }
  if (!record || isCreatingRecord(record)) {
    return { decision: "create", output };
  }

  const schema = comparedSchema(source, record.params, params);
  const { patch, diff } = diffParams(schema, record.params, params, {
    canUpdate: true,
  });
  // The markers are compared too, so that a record whose version is not the
  // one that the params and the revision make is updated.
  const computed = {
    ...result,
    ...Object.fromEntries(
      credentialNames(source.schema).map((name) => [name, output[name]]),
    ),
  };
  for (const [key, value] of Object.entries(computed)) {
    const previous = record.output[key];
    if (isDeepStrictEqual(previous, value)) continue;
    const fields = previous === undefined ? diff.added : diff.updated;
    fields[key] = displayValue(source.schema[key]!, value);
    patch[key] = value;
  }
  const decision = Object.keys(patch).length > 0 ? "update" : "noop";
  if (decision === "noop") return { decision, output };
  const changes = paramChanges(
    schema,
    { ...record.output, ...record.params },
    output,
    Object.keys(patch),
    "state",
  );
  return { decision, output, diff, changes };
}
