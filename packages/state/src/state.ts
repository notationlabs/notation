import type {
  DurableObject,
  DurableValue,
  ResourceGroupRef,
} from "@notation/resource";

export type StateNode = {
  /**
   * The backing store's version of the record. The store exists at version 0
   * before the record is written, so a new record is version 1.
   */
  version: number;
  id: string;
  type: string;
  provider: string;
  group?: ResourceGroupRef | null;
  urls?: string[];
  /**
   * `credential-source` marks the record of a source. Deploy and destroy
   * delete such a record without its class. Absent on the record of any
   * other resource.
   */
  kind?: "credential-source";
  config: DurableObject;
  params: DurableObject;
  output: DurableObject;
  /**
   * The IDs of the resources this one depends on, sorted. Absent on a record
   * written before edges were recorded.
   */
  dependsOn?: string[];
  /** Previous non-sensitive values by field, with the update time in Unix milliseconds. */
  recentUpdates?: Record<string, { at: number; previous: DurableValue }>;
  /** An unacknowledged update may have changed these fields and dependencies. */
  pendingUpdate?: {
    dependsOn: string[];
    fields: string[];
    /**
     * The data that the resource has if the update arrived, or `false`. Absent
     * in a record from v0.40, which didn't know.
     */
    deletes?: string | false;
  };
  /** An interrupted delete may have removed the resource. */
  pendingDelete?: boolean;
  /**
   * The mutation succeeded, and its read-back failed or did not finish. Only
   * the key and sent values are known.
   */
  needsRead?: boolean;
  /**
   * `output` was read later than the last write, by the deploy that finished a
   * read or found out that a delete had failed. It can have settings that someone
   * else made. Absent once another write has finished, unless the Blood engine or
   * v0.45.0 made that write.
   */
  hasLateOutput?: boolean;
  /**
   * `creating` marks a record written before a create is attempted. The
   * create may or may not have made the resource. Its output holds the key
   * fields that params supply.
   */
  lastOperation: "creating" | "create" | "update";
  lastOperationAt: string;
  /**
   * The instances of the resource that a create-first replace retired and
   * that deploy has not deleted yet, oldest first. Absent when there are
   * none.
   */
  retired?: RetiredInstance[];
  [key: string]: DurableValue;
};

/**
 * What the record held for an instance of the resource that a replacement
 * superseded. The instance has the type and provider of its record.
 */
export type RetiredInstance = {
  config: DurableObject;
  params: DurableObject;
  output: DurableObject;
  dependsOn: string[];
  /** When the replace that retired the instance started. */
  retiredAt: string;
  /**
   * The `pendingUpdate.deletes` of the record when it was retired, or `false`
   * if it had no such update. Absent if v0.40 retired it.
   */
  mayLose?: string | false;
};

// The predicate names the "creating" operation, so that a false result
// leaves `node` as a record with another operation, not as undefined.
export function isCreatingRecord(
  node: StateNode | undefined,
): node is StateNode & { lastOperation: "creating" } {
  return node?.lastOperation === "creating";
}

/**
 * Read-only: state writes happen inside the durable workflow, through the
 * store handle, so each write is stamped with the step that made it.
 */
export interface StateBackend {
  get(id: string): Promise<StateNode | undefined>;
  values(): Promise<StateNode[]>;
}

export class MemoryStateBackend implements StateBackend {
  #state: Record<string, StateNode>;

  constructor(initialState: Record<string, StateNode> = {}) {
    this.#state = cloneAsPersistedState(initialState);
  }

  async get(id: string): Promise<StateNode | undefined> {
    const state = await this.readState();
    return state[id];
  }

  async values(): Promise<StateNode[]> {
    const state = await this.readState();
    return Object.entries(state)
      .sort(([leftId], [rightId]) => {
        if (leftId < rightId) {
          return -1;
        }

        if (leftId > rightId) {
          return 1;
        }

        return 0;
      })
      .map(([, value]) => value);
  }

  private async readState(): Promise<Record<string, StateNode>> {
    return cloneAsPersistedState(this.#state);
  }
}

// Seeds and reads are cloned, so callers cannot mutate the backend through a
// shared reference.
function cloneAsPersistedState(
  state: Record<string, StateNode>,
): Record<string, StateNode> {
  return structuredClone(state);
}

export function publicUrlsById(records: StateNode[]): Record<string, string[]> {
  return Object.fromEntries(
    records.flatMap(({ id, urls }) => (urls?.length ? [[id, urls]] : [])),
  );
}
