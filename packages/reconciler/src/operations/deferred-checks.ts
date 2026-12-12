import { SchemaStructureError, ValueValidationError } from "@notation/resource";
import { mustPropagate } from "../durable/graph";
import type { PersistState, PersistedResourceState } from "./operation.types";

export type DeferredCheck = () => AsyncGenerator<unknown, void, unknown>;

// A failed observation must not undo evidence of an acknowledged mutation.
// Fatal workflow errors instead resume the original journal or stop the writer.
export async function* recordMutation(
  persist: PersistState,
  record: () => PersistedResourceState,
  checks: DeferredCheck[],
): AsyncGenerator<unknown, void, unknown> {
  try {
    for (const check of checks) yield* check();
  } catch (error) {
    if (mustPropagate(error)) throw error;
    const invalid =
      ValueValidationError.is(error) || SchemaStructureError.is(error);
    yield* persist(invalid ? record() : { ...record(), needsRead: true });
    throw error;
  }
  yield* persist(record());
}
