import { readFileSync } from "node:fs";
import type { StateNode } from "@notation/state";
import { expect, it, vi } from "vitest";
import {
  AwsTargetError,
  checkAwsStage,
  type AwsOperation,
  type AwsTarget,
} from "../src/aws-target";

type Fixture = {
  type: string;
  provider?: string;
  output?: StateNode["output"];
  retired?: string[];
  lastOperation?: StateNode["lastOperation"];
  needsRead?: boolean;
};
type Case = {
  name: string;
  records?: string[];
  declared?: string;
  provider?: string;
  skip?: boolean;
  each?: string;
  unrelated?: boolean;
  operations?: AwsOperation[];
  current?: string;
  confirmed?: string;
  saved?: string;
  local?: string;
  error?: string;
  confirm?: boolean;
  keep?: Record<string, number[]>;
  save?: boolean;
};

const table: {
  records: Record<string, Fixture>;
  groups: Record<string, string[]>;
  states: (Pick<Fixture, "lastOperation" | "needsRead"> & {
    pendingUpdate?: StateNode["pendingUpdate"];
    retired?: boolean;
  })[];
  unrelated: StateNode["output"];
  cases: Case[];
} = JSON.parse(
  readFileSync(
    new URL("../../../blood/packages/cli/aws-target.json", import.meta.url),
    "utf8",
  ),
);

function target(text: string): AwsTarget {
  const [accountId, region] = text.split("/");
  return { accountId, region };
}

function record(
  id: string,
  unrelated = false,
  state: (typeof table.states)[number] = {},
): StateNode {
  const { retired = [], output = {}, ...fields } = table.records[id]!;
  const { retired: replaced, ...status } = state;
  const own = unrelated ? table.unrelated : output;
  const old = replaced
    ? [own]
    : retired.map((name) => table.records[name]!.output ?? {});
  return {
    id,
    version: 1,
    provider: "test",
    config: {},
    params: {},
    lastOperation: "create",
    lastOperationAt: "",
    ...fields,
    ...status,
    output: own,
    retired: old.map((output) => ({
      config: {},
      params: {},
      output,
      dependsOn: [],
      retiredAt: "",
    })),
  };
}

const operations: AwsOperation[] = ["plan", "deploy", "destroy"];
for (const row of table.cases) {
  const inputs = row.each
    ? table.groups[row.each]!.flatMap((id) =>
        table.states.map((state) => [record(id, row.unrelated, state)]),
      )
    : [row.records!.map((id) => record(id))];
  it.each(row.operations ?? operations)(
    row.name + " (%s)",
    async (operation) => {
      const text = row.current ?? "111111111111/eu-west-2";
      const current = target(text);
      for (const records of inputs) {
        const accountId = vi.fn(async () => current.accountId);
        const awsTarget = vi.fn(async () =>
          row.saved ? target(row.saved) : undefined,
        );
        const result = await checkAwsStage(
          {
            deploymentId: "shop:dev",
            resources: row.declared
              ? [{ type: row.declared, provider: row.provider }]
              : [],
            records,
            state: { values: async () => records, awsTarget },
            aws: async () => ({ region: () => current.region, accountId }),
            confirmTarget: row.confirmed,
          },
          operation,
        ).catch((error) => {
          if (!AwsTargetError.is(error)) throw error;
          return error;
        });
        const context = JSON.stringify(records);
        expect(accountId, context).toHaveBeenCalledTimes(
          row.skip || row.local ? 0 : 1,
        );
        if (row.skip || !records.length) {
          expect(awsTarget).not.toHaveBeenCalled();
        }
        if (row.local || row.error || row.confirm) {
          if (!AwsTargetError.is(result)) {
            throw new Error("Accepted " + context);
          }
          expect(result.message, context).toContain(
            row.local ?? row.error ?? "--confirm-target " + text,
          );
          expect(result.confirm).toBe(row.confirm ? text : undefined);
        } else {
          if (AwsTargetError.is(result)) throw result;
          expect(result.keep, context).toEqual(row.keep ?? {});
          expect(result.save, context).toEqual(row.save ? current : null);
        }
      }
    },
  );
}
