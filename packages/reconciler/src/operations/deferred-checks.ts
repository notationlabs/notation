import { mustPropagate } from "../durable/graph";
import type { PersistState, PersistedResourceState } from "./operation.types";

export type DeferredCheck = () => AsyncGenerator<unknown, void, unknown>;

/**
 * Runs the checks that follow a create or update, in order, and then writes
 * the record. Stops at the first check that fails, and writes the record
 * before it throws, as the resource exists and the change was made. If
 * `unread` then says that the outputs were not read in full, the record gets
 * `needsRead`.
 *
 * Writes no record for an error that `mustPropagate` accepts. The redelivery
 * then continues from the journal.
 */
export async function* recordMutation(
  persist: PersistState,
  record: () => PersistedResourceState,
  checks: DeferredCheck[],
  unread: () => boolean,
): AsyncGenerator<unknown, void, unknown> {
  try {
    for (const check of checks) yield* check();
  } catch (error) {
    if (mustPropagate(error)) throw error;
    yield* persist(unread() ? { ...record(), needsRead: true } : record());
    throw error;
  }
  yield* persist(record());
}
