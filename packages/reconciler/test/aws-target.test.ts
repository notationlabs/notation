import type { StateNode } from "@notation/state";
import { describe, expect, it, vi } from "vitest";
import {
  AwsTargetError,
  checkAwsStage,
  checkAwsTarget,
  type AwsOperation,
  type AwsTarget,
} from "../src/aws-target";

const west: AwsTarget = { accountId: "111111111111", region: "eu-west-2" };
const east: AwsTarget = { accountId: "111111111111", region: "us-east-1" };
const other: AwsTarget = { accountId: "222222222222", region: "eu-west-2" };

const record = (
  id: string,
  type: string,
  output: StateNode["output"] = {},
  rest: Partial<StateNode> = {},
): StateNode => ({
  version: 1,
  id,
  type,
  provider: "test",
  config: {},
  params: {},
  output,
  lastOperation: "create",
  lastOperationAt: "",
  ...rest,
});

const busArn = ({ accountId, region }: AwsTarget) =>
  `arn:aws:events:${region}:${accountId}:event-bus/audit`;
const bus = (at: AwsTarget) =>
  record("bus", "aws/eventBridge/EventBus", { Arn: busArn(at) });
const queue = (at: AwsTarget) =>
  record("queue", "aws/sqs/Queue", {
    QueueUrl: `https://sqs.${at.region}.amazonaws.com/${at.accountId}/jobs`,
  });
const role = (at: AwsTarget) =>
  record("role", "aws/lambda/LambdaIamRole", {
    Arn: `arn:aws:iam::${at.accountId}:role/app`,
  });
const logs = record("logs", "aws/lambda/LambdaLogGroup");
const policy = record("policy", "aws/lambda/LambdaRolePolicy");
const worker = record("worker", "cloudflare/workers/WorkerScript");

type Case = {
  records: StateNode[];
  current?: { region: string; accountId?: string };
  saved?: AwsTarget;
  confirmed?: string;
};

const check = (
  operation: AwsOperation,
  { records, current = west, saved, confirmed }: Case,
) =>
  checkAwsTarget({
    deploymentId: "shop:dev",
    operation,
    records,
    current,
    saved,
    confirmed,
  });

function refusal(operation: AwsOperation, options: Case): AwsTargetError {
  try {
    check(operation, options);
  } catch (error) {
    if (AwsTargetError.is(error)) return error;
    throw error;
  }
  throw new Error("The check passed");
}

describe.each(["plan", "deploy", "destroy"] as const)("%s", (operation) => {
  it.each([
    ["no records", { records: [] }],
    ["another provider", { records: [worker] }],
    ["its own ARN", { records: [bus(west), logs, policy, worker] }],
    ["its own queue URL", { records: [queue(west)] }],
    ["a role in another region", { records: [role(west)], current: east }],
    ["the saved target", { records: [logs, policy], saved: west }],
    ["evidence that is newer", { records: [bus(west)], saved: east }],
    [
      "a confirmation",
      { records: [logs], confirmed: "111111111111/eu-west-2" },
    ],
  ])("accepts %s", (_, options) => {
    expect(check(operation, options)).toEqual({ keep: [] });
  });

  it.each([
    ["a bus", { records: [bus(west), logs], current: east }],
    ["a queue", { records: [queue(west)], current: east }],
    ["a saved target", { records: [logs], saved: west, current: east }],
    [
      "a region before the account is known",
      { records: [bus(west)], current: { region: "us-east-1" } },
    ],
    [
      "a role beside a bus",
      { records: [role(west), bus(west)], current: east },
    ],
  ])("refuses %s in another region", (_, options) => {
    expect(refusal(operation, options).message).toBe(
      "shop:dev is deployed to AWS account 111111111111 in eu-west-2, but AWS_REGION is us-east-1. Notation has changed nothing. Set AWS_REGION to eu-west-2 and run the command again.",
    );
  });

  it("refuses another account", () => {
    expect(
      refusal(operation, { records: [role(west), bus(west)], current: other })
        .message,
    ).toBe(
      "shop:dev is deployed to AWS account 111111111111 in eu-west-2, but the current AWS credentials belong to account 222222222222. Notation has changed nothing. Use credentials for account 111111111111 and run the command again.",
    );
    expect(
      refusal(operation, { records: [role(west)], current: other }).message,
    ).toContain("account 111111111111, but");
  });

  it("asks when no record says where it is", () => {
    const error = refusal(operation, { records: [logs, worker] });
    expect(error.confirm).toBe("111111111111/eu-west-2");
    expect(error.message).toContain("shop:dev are in: logs.");
    // A role gives the account, but not the region of the log group.
    const partly = refusal(operation, { records: [role(west), logs] });
    expect(partly.message).toContain("are in: logs.");
    expect(
      check(operation, { records: [logs], current: { region: "eu-west-2" } }),
    ).toEqual({ keep: [] });
  });

  it("refuses a confirmation of another target", () => {
    const error = refusal(operation, {
      records: [bus(west)],
      confirmed: "111111111111/us-east-1",
    });
    expect(error.message).toContain(
      "--confirm-target is 111111111111/us-east-1, but the current AWS target is 111111111111/eu-west-2.",
    );
    expect(error.confirm).toBeUndefined();
  });

  it("does not let a confirmation override an ARN", () => {
    const error = refusal(operation, {
      records: [bus(west)],
      current: east,
      confirmed: "111111111111/us-east-1",
    });
    expect(error.message).toContain("is deployed to AWS account 111111111111");
  });

  it("reads the retired instances", () => {
    const { retired: _, ...rest } = bus(west);
    const replaced = {
      ...rest,
      retired: [
        {
          config: {},
          params: {},
          output: { Arn: busArn(east) },
          dependsOn: [],
          retiredAt: "",
        },
      ],
    };
    expect(refusal(operation, { records: [replaced] }).message).toContain(
      "in more than one place",
    );
  });
});

describe("a stage in two places", () => {
  const records = [bus(east), queue(west), role(west), worker];

  it.each(["plan", "deploy"] as const)("stops %s with the places", (name) => {
    expect(refusal(name, { records }).message).toBe(
      [
        "shop:dev has AWS resources in more than one place.",
        "  111111111111: role",
        "  111111111111/eu-west-2: queue",
        "  111111111111/us-east-1: bus",
        `Notation can't ${name} it. Run notation destroy in each listed account and region, starting with retired instances, and then deploy again. Set AWS_REGION and the credentials for that place. Each run deletes only the resources that are there.`,
      ].join("\n"),
    );
  });

  it("lets destroy delete only the resources that are there", () => {
    expect(check("destroy", { records })).toEqual({
      keep: ["bus", "role", "worker"],
    });
    expect(check("destroy", { records, current: east })).toEqual({
      keep: ["queue", "role", "worker"],
    });
    const [, ...left] = records;
    expect(check("destroy", { records: left })).toEqual({ keep: [] });
  });

  it("refuses a destroy in a third place", () => {
    const current = { ...west, region: "eu-north-1" };
    expect(refusal("destroy", { records, current }).message).toContain(
      "None of them can be deleted from 111111111111/eu-north-1.",
    );
  });

  it("asks about a record that doesn't say where it is", () => {
    const options = { records: [...records, logs] };
    expect(refusal("destroy", options).message).toContain("are in: logs.");
    expect(
      check("destroy", { ...options, confirmed: "111111111111/eu-west-2" }),
    ).toEqual({ keep: ["bus", "role", "worker"] });
    expect(check("destroy", { ...options, saved: east })).toEqual({
      keep: ["bus", "role", "worker", "logs"],
    });
  });
});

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
    const { opts, accountId } = stage([bus(east)]);
    await expect(checkAwsStage(opts, "destroy")).rejects.toThrow(
      "AWS_REGION is eu-west-2",
    );
    expect(accountId).not.toHaveBeenCalled();
  });

  it("ignores the saved target of a stage without AWS records", async () => {
    const { opts, awsTarget } = stage([], [bus(west)]);
    awsTarget.mockResolvedValue(east);
    expect(await checkAwsStage(opts, "deploy")).toEqual({
      keep: [],
      save: west,
    });
    expect((await checkAwsStage(opts, "plan")).save).toBeNull();
  });

  it("saves a target once", async () => {
    const { opts, awsTarget } = stage([bus(west)]);
    expect((await checkAwsStage(opts, "deploy")).save).toBeNull();
    awsTarget.mockResolvedValue(undefined);
    expect((await checkAwsStage(opts, "deploy")).save).toEqual(west);
  });
});

it("can finish destroying roles left in two accounts", () => {
  const records = [role(west), { ...role(other), id: "other" }];
  expect(check("destroy", { records })).toEqual({ keep: ["other"] });
  expect(check("destroy", { records, current: other })).toEqual({
    keep: ["role"],
  });
  expect(refusal("destroy", { records: [...records, policy] }).confirm).toBe(
    "111111111111/eu-west-2",
  );
});

const evidence = [
  ["aws/apiGateway/Api", "ExecuteApiSourceArn", "execute-api", "id/*/*"],
  ["aws/eventBridge/DefaultEventBus", "Arn", "events", "event-bus/default"],
  ["aws/eventBridge/EventBus", "Arn", "events", "event-bus/test"],
  ["aws/eventBridge/rule", "Arn", "events", "rule/test"],
  [
    "aws/lambda/LambdaEventSourceMapping",
    "EventSourceMappingArn",
    "lambda",
    "event-source-mapping:abc",
  ],
  ["aws/lambda/LambdaFunction", "FunctionArn", "lambda", "function:test"],
  ["aws/lambda/LambdaIamRole", "Arn", "iam", "role/test"],
  ["aws/sqs/Queue", "QueueArn", "sqs", "jobs"],
] as const;

describe("upgrading every built-in AWS type", () => {
  for (const [type, field, service, key] of evidence) {
    it(type, () => {
      const region = service === "iam" ? "" : west.region;
      const output = {
        [field]: `arn:aws:${service}:${region}:${west.accountId}:${key}`,
      };
      const old = {
        config: {},
        params: {},
        output,
        dependsOn: [],
        retiredAt: "",
      };
      for (const node of [
        record("id", type, output),
        record("id", type, output, {
          lastOperation: "update",
          pendingUpdate: { fields: ["Description"], dependsOn: [] },
        }),
        record("id", type, output, { retired: [old] }),
      ]) {
        for (const operation of ["plan", "deploy", "destroy"] as const) {
          expect(
            refusal(operation, { records: [node], current: other }).message,
          ).toContain(west.accountId);
          if (region) {
            expect(
              refusal(operation, { records: [node], current: east }).message,
            ).toContain(west.region);
          }
        }
      }
    });
  }

  it.each([
    ...evidence.map(([type]) => type),
    "aws/apiGateway/Authorizer",
    "aws/apiGateway/LambdaIntegration",
    "aws/apiGateway/Route",
    "aws/apiGateway/Stage",
    "aws/lambda/LambdaFunctionConcurrency",
    "aws/lambda/LambdaLogGroup",
    "aws/lambda/LambdaPermission",
    "aws/lambda/LambdaRolePolicy",
    "aws/lambda/LambdaRolePolicyAttachment",
  ])("preserves %s without its own ARN", (type) => {
    const output = { SourceArn: busArn(east), RoleArn: role(other).output.Arn };
    for (const state of [
      { lastOperation: "creating" },
      { needsRead: true },
      { lastOperation: "create" },
      { lastOperation: "update" },
      { lastOperation: "update", needsRead: true },
      { pendingUpdate: { fields: ["Description"], dependsOn: [] } },
      {
        retired: [
          { config: {}, params: {}, output, dependsOn: [], retiredAt: "" },
        ],
      },
    ] satisfies Partial<StateNode>[]) {
      const records = [record("id", type, output, state)];
      for (const operation of ["plan", "deploy", "destroy"] as const) {
        expect(refusal(operation, { records }).confirm).toBe(
          "111111111111/eu-west-2",
        );
        expect(
          refusal(operation, { records, saved: west, current: other }).message,
        ).toContain(west.accountId);
      }
    }
  });
});

it.each(["us-gov-west-1", "cn-north-1"])(
  "recognizes the HTTP API ARN older releases computed in %s",
  (region) => {
    const current = { ...west, region };
    const api = record("api", "aws/apiGateway/Api", {
      ExecuteApiSourceArn: `arn:aws:execute-api:${region}:${west.accountId}:id/*/*`,
    });
    for (const operation of ["plan", "deploy", "destroy"] as const) {
      expect(check(operation, { records: [api], current })).toEqual({
        keep: [],
      });
      expect(
        refusal(operation, {
          records: [api],
          current: { ...current, accountId: other.accountId },
        }).message,
      ).toContain(west.accountId);
      expect(
        refusal(operation, { records: [api], current: west }),
      ).toBeInstanceOf(AwsTargetError);
    }
  },
);

it("ignores malformed addresses and ARNs from other services", () => {
  for (const node of [
    record("id", "aws/eventBridge/EventBus", {
      Arn: "arn:aws:events:eu-west-2:111111111111",
    }),
    record("id", "aws/eventBridge/EventBus", {
      Arn: "arn:aws:sqs:eu-west-2:111111111111:jobs",
    }),
    record("id", "aws/sqs/Queue", {
      QueueUrl: "https://sqs.eu-west-2.amazonaws.com/111111111111/jobs/extra",
    }),
    record("id", "aws/sqs/Queue", {
      QueueUrl: "https://sqs.eu-west-2.amazonaws.com/111111111111/jobs?query",
    }),
  ]) {
    expect(refusal("destroy", { records: [node] }).confirm).toBe(
      "111111111111/eu-west-2",
    );
  }
});
