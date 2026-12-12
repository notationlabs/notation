import type { BaseResource, RecordedOutputs } from "@notation/resource";
import { isCreatingRecord, type StateNode } from "@notation/state";

/**
 * Reads, from state, the outputs of the targets of `~state` refs among
 * `resources`. A target with no record, or with a "creating" record, which
 * holds no outputs, gets null. A target whose record has `needsRead` gets an
 * `UnreadOutputs` entry, unless `finished` has its outputs. So does a target
 * in `finished.failed`, whose record can be settled: the read found a value
 * that the schema does not allow, and only its readers report that.
 */
export async function readRecordedOutputs(
  resources: BaseResource[],
  state: { get(id: string): Promise<StateNode | undefined> },
  finished: {
    outputs: RecordedOutputs;
    failed: Record<string, string>;
  } = { outputs: {}, failed: {} },
): Promise<RecordedOutputs> {
  const recorded: RecordedOutputs = {};
  for (const resource of resources) {
    if (!resource.isStateRefTarget()) continue;
    const { id } = resource;
    const node = await state.get(id);
    if (id in finished.outputs) {
      recorded[id] = finished.outputs[id]!;
    } else if (id in finished.failed) {
      recorded[id] = { $unread: finished.failed[id]! };
    } else if (!node || isCreatingRecord(node)) {
      recorded[id] = null;
    } else {
      recorded[id] = node.needsRead
        ? { $unread: "it has not been read yet" }
        : node.output;
    }
  }
  return recorded;
}
