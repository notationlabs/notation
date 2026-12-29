import type { BaseResource, RecordedOutputs } from "@notation/resource";
import { isCreatingRecord, type StateNode } from "@notation/state";

/**
 * Reads, from state, the outputs of the targets of `~state` refs among
 * `resources`. A target with no record, or with a "creating" record, which
 * holds no outputs, gets null. An unfinished read or delete leaves the target
 * unread until deploy checks whether the instance exists.
 *
 * An entry in `finished` is used in place of the record. It can be an
 * `unread` entry for a target whose record is settled: the read found
 * a value that the schema does not allow, and only its readers report that.
 */
export async function readRecordedOutputs(
  resources: BaseResource[],
  state: { get(id: string): Promise<StateNode | undefined> },
  finished: ReadonlyMap<string, RecordedOutputs[string]> = new Map(),
): Promise<RecordedOutputs> {
  const recorded: [string, RecordedOutputs[string]][] = [];
  for (const resource of resources) {
    if (!resource.isStateRefTarget()) continue;
    const { id } = resource;
    const known = finished.get(id);
    recorded.push([
      id,
      known === undefined ? recordedOutput(await state.get(id)) : known,
    ]);
  }
  // Unlike an assignment, this also sets an entry for the ID `__proto__`.
  return Object.fromEntries(recorded);
}

function recordedOutput(node: StateNode | undefined): RecordedOutputs[string] {
  if (!node || isCreatingRecord(node)) return null;
  return node.needsRead || node.pendingDelete
    ? { unread: "it has not been read yet" }
    : { outputs: node.output };
}
