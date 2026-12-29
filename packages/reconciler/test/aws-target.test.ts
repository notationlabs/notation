import { readFileSync } from "node:fs";
import type { StateNode } from "@notation/state";
import { describe, expect, it, vi } from "vitest";
import {
  AwsTargetError,
  checkAwsStage,
  type AwsOperation,
  type AwsTarget,
} from "../src/aws-target";

type Fixture = {
  type: string;
  output?: StateNode["output"];
  retired?: string[];
  lastOperation?: StateNode["lastOperation"];
  needsRead?: boolean;
};
type Case = {
  name: string;
  records?: string[];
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
        const result = await checkAwsStage(
          {
            deploymentId: "shop:dev",
            resources: [],
            records,
            state: {
              values: async () => records,
              awsTarget: async () =>
                row.saved ? target(row.saved) : undefined,
            },
            aws: async () => ({ region: () => current.region, accountId }),
            confirmTarget: row.confirmed,
          },
          operation,
        ).catch((error) => {
          if (!AwsTargetError.is(error)) throw error;
          return error;
        });
        const context = JSON.stringify(records);
        if (row.local || row.error || row.confirm) {
          if (!AwsTargetError.is(result)) {
            throw new Error("Accepted " + context);
          }
          expect(result.message, context).toContain(
            row.local ?? row.error ?? "--confirm-target " + text,
          );
          expect(result.confirm).toBe(row.confirm ? text : undefined);
          expect(accountId).toHaveBeenCalledTimes(row.local ? 0 : 1);
        } else {
          if (AwsTargetError.is(result)) throw result;
          const kept = Object.fromEntries(
            result.keep.map((id) => [
              id,
              result.retired?.find((r) => r.id === id)?.indexes ?? [],
            ]),
          );
          expect(kept, context).toEqual(row.keep ?? {});
          expect(result.save, context).toEqual(row.save ? current : null);
        }
      }
    },
  );
}

const west = target("111111111111/eu-west-2");
const east = target("111111111111/us-east-1");
const worker = record("worker");

describe("the requests of a check", () => {
  const stage = (records: StateNode[], resources: { type: string }[] = []) => {
    const accountId = vi.fn(async () => "111111111111");
    const region = vi.fn(() => "eu-west-2");
    const awsTarget = vi.fn(async (): Promise<AwsTarget | undefined> => west);
    const opts = {
      deploymentId: "shop:dev",
      resources,
      records,
      state: { values: async () => records, awsTarget },
      aws: async () => ({ region, accountId }),
    };
    return { opts, accountId, awsTarget };
  };

  it("asks AWS for nothing without AWS resources", async () => {
    const { opts, accountId, awsTarget } = stage([worker], [worker]);
    for (const operation of ["plan", "deploy", "destroy"] as const) {
      expect(await checkAwsStage(opts, operation)).toEqual({
        keep: [],
        save: null,
      });
    }
    expect(accountId).not.toHaveBeenCalled();
    expect(awsTarget).not.toHaveBeenCalled();
  });

  it("doesn't ask for the account in the wrong region", async () => {
    const { opts, accountId } = stage([record("east")]);
    await expect(checkAwsStage(opts, "destroy")).rejects.toThrow(
      "AWS_REGION is eu-west-2",
    );
    expect(accountId).not.toHaveBeenCalled();
  });

  it("ignores the saved target of a stage without AWS records", async () => {
    const { opts, awsTarget } = stage([], [record("bus")]);
    awsTarget.mockResolvedValue(east);
    expect(await checkAwsStage(opts, "deploy")).toEqual({
      keep: [],
      save: west,
    });
    expect((await checkAwsStage(opts, "plan")).save).toBeNull();
  });

  it("saves a target once", async () => {
    const { opts, awsTarget } = stage([record("bus")]);
    expect((await checkAwsStage(opts, "deploy")).save).toBeNull();
    awsTarget.mockResolvedValue(undefined);
    expect((await checkAwsStage(opts, "deploy")).save).toEqual(west);
  });
});
