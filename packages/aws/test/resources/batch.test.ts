import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import {
  BatchComputeEnvironment,
  BatchJobDefinition,
  BatchJobQueue,
} from "src/resources/batch";
import { awsFailure, fails } from "../mock-client";

const mock = await vi.hoisted(async () =>
  (await import("../mock-client")).mockClient(),
);
const { calls, answers, names, inputs } = mock;
vi.mock("src/resources/batch/client", () => ({
  batchClient: () => mock.client,
}));

beforeEach(() => mock.reset());

const arn = (kind: string) =>
  `arn:aws:batch:eu-west-2:123456789012:${kind}/main`;
const taken = awsFailure("Object already exists", { status: 409 });
const none = {} as any;

/** Repeats an operation with the context of each wait, as deploy does. */
async function settle(
  operation: (context?: any) => Promise<unknown>,
): Promise<number> {
  let context: any;
  for (let waits = 0; waits < 10; waits++) {
    try {
      await operation(context);
      return waits;
    } catch (error) {
      if (!ResourceOperationPendingError.is(error)) throw error;
      context = error.callbackContext;
    }
  }
  throw new Error("It never settled");
}

describe("BatchComputeEnvironment", () => {
  const key = { ComputeEnvironmentArn: arn("compute-environment") };
  const ComputeResources = {
    type: "FARGATE" as const,
    maxvCpus: 4,
    subnets: ["subnet-2", "subnet-1"],
    securityGroupIds: ["sg-1"],
  };
  const params = {
    ComputeEnvironmentName: "main",
    Type: "MANAGED" as const,
    ComputeResources,
  };
  const environment = new BatchComputeEnvironment("main", { config: params });
  const live = (changes: object = {}) => ({
    computeEnvironmentArn: key.ComputeEnvironmentArn,
    status: "VALID",
    state: "ENABLED",
    serviceRole:
      "arn:aws:iam::123456789012:role/aws-service-role/batch.amazonaws.com/AWSServiceRoleForBatch",
    computeResources: {
      ...ComputeResources,
      subnets: ["subnet-1", "subnet-2"],
      instanceTypes: [],
      desiredvCpus: 3,
    },
    tags: {},
    ...changes,
  });
  const describes = (...states: (object | undefined)[]) => {
    answers.describeComputeEnvironments = () => {
      const state = states.length > 1 ? states.shift() : states[0];
      return { computeEnvironments: state ? [state] : [] };
    };
  };

  it("doesn't take over an environment that has the name", async () => {
    answers.createComputeEnvironment = fails(taken);
    await expect(environment.create(params)).rejects.toThrow(
      /main already exists.*only if it is yours/,
    );
  });

  it("refuses to create a disabled environment before it calls Batch", async () => {
    await expect(
      environment.create({ ...params, State: "DISABLED" }),
    ).rejects.toThrow(/without State first/);
    expect(calls).toEqual([]);
  });

  it("reads no difference from what Batch fills in or changes itself", async () => {
    describes(live());
    await expect(environment.read!(key, undefined, params)).resolves.toEqual({
      ...key,
      State: "ENABLED",
      ComputeResources,
      Tags: {},
    });
  });

  it("finds a change of a setting that the config has", async () => {
    describes(
      live({ computeResources: { ...ComputeResources, maxvCpus: 256 } }),
    );
    await expect(
      environment.read!(key, undefined, params),
    ).resolves.toMatchObject({ ComputeResources: { maxvCpus: 256 } });
  });

  it("waits for a new environment, and says why it is invalid", async () => {
    describes(live({ status: "CREATING" }));
    await expect(environment.read!(key)).rejects.toThrow(/CREATING/);
    describes(live({ status: "INVALID", statusReason: "no such role" }));
    await expect(environment.read!(key)).rejects.toThrow(
      /INVALID: no such role.*or delete \S+ in AWS/,
    );
  });

  it("only sends the members that differ", async () => {
    describes(live(), live({ status: "UPDATING" }), live());
    const wanted = {
      ...params,
      ComputeResources: { ...ComputeResources, maxvCpus: 8 },
      Tags: { team: "data" },
    };
    await settle((context) =>
      environment.update!(key, wanted, wanted, none, context),
    );
    expect(inputs("updateComputeEnvironment")).toEqual([
      {
        computeEnvironment: key.ComputeEnvironmentArn,
        computeResources: { maxvCpus: 8 },
      },
    ]);
    expect(names().at(-1)).toBe("tagResource");
  });

  it("changes the tags without a call that could replace instances", async () => {
    describes(live({ tags: { old: "1", "aws:system": "x" } }));
    const patch = { Tags: { team: "data" } };
    await environment.update!(key, patch as any, { ...params, ...patch }, none);
    expect(names()).toEqual([
      "describeComputeEnvironments",
      "untagResource",
      "tagResource",
    ]);
  });

  it("removes an image and a launch template with an empty value", async () => {
    const resources = { ...ComputeResources, type: "EC2" as const };
    describes(
      live({
        computeResources: {
          ...resources,
          imageId: "ami-1",
          launchTemplate: { launchTemplateId: "lt-1" },
        },
      }),
    );
    const wanted = { ...params, ComputeResources: resources };
    await expect(
      environment.update!(key, wanted, wanted, none),
    ).rejects.toThrow(/Waiting/);
    expect(inputs("updateComputeEnvironment")[0].computeResources).toEqual({
      imageId: "",
      launchTemplate: { launchTemplateId: "" },
    });
  });

  it("fails if an update ends as INVALID", async () => {
    describes(live(), live({ status: "INVALID", statusReason: "bad subnet" }));
    const wanted = { ...params, State: "DISABLED" as const };
    await expect(
      settle((context) =>
        environment.update!(key, wanted, wanted, none, context),
      ),
    ).rejects.toThrow(/bad subnet/);
  });

  it("disables, waits, deletes and waits until it is gone", async () => {
    describes(
      live(),
      live({ status: "UPDATING", state: "DISABLED" }),
      live({ state: "DISABLED" }),
      live({ state: "DISABLED" }),
      undefined,
    );
    await settle((context) => environment.delete(key, none, context));
    expect(
      names().filter((name) => name !== "describeComputeEnvironments"),
    ).toEqual([
      "describeJobQueues",
      "updateComputeEnvironment",
      "deleteComputeEnvironment",
    ]);
  });

  it("doesn't disable an environment that a queue uses", async () => {
    describes(live());
    answers.describeJobQueues = ({ nextToken }) =>
      nextToken
        ? {
            jobQueues: [
              {
                jobQueueName: "orders",
                computeEnvironmentOrder: [
                  { order: 1, computeEnvironment: key.ComputeEnvironmentArn },
                ],
              },
            ],
          }
        : { jobQueues: [], nextToken: "2" };
    await expect(environment.delete(key, none)).rejects.toThrow(/orders/);
    expect(names()).not.toContain("updateComputeEnvironment");
  });

  it("fails if the delete ends as INVALID", async () => {
    describes(live({ state: "DISABLED", status: "INVALID" }));
    await expect(
      environment.delete(key, none, { deleting: true }),
    ).rejects.toThrow(/couldn't delete/);
  });

  describe("rejectChange", () => {
    const reject = (previous: object, desired: object, replace = false) =>
      (environment as BaseResource).rejectChange!(previous, desired, {
        replace,
      } as any);
    const eks = {
      eksClusterArn: "arn:aws:eks:eu-west-2:123456789012:cluster/a",
      kubernetesNamespace: "jobs",
    };

    it("refuses a replacement", () => {
      expect(reject(params, params, true)).toMatch(/running jobs/);
    });

    it.each([
      [
        "a member that is only set at creation",
        { EksConfiguration: eks },
        { EksConfiguration: { ...eks, kubernetesNamespace: "other" } },
        /EksConfiguration.kubernetesNamespace/,
      ],
      [
        "BEST_FIT",
        { ComputeResources: { type: "EC2", allocationStrategy: "BEST_FIT" } },
        {
          ComputeResources: {
            type: "EC2",
            allocationStrategy: "BEST_FIT_PROGRESSIVE",
          },
        },
        /allocationStrategy/,
      ],
      [
        "a move to managed instances",
        { ComputeResources: { type: "EC2" } },
        { ComputeResources: { type: "ECS_MANAGED_INSTANCES" } },
        /ComputeResources.type/,
      ],
      [
        "another type of Fargate",
        { ComputeResources },
        { ComputeResources: { ...ComputeResources, type: "FARGATE_SPOT" } },
        /ComputeResources.type/,
      ],
      [
        "an update policy for Fargate",
        { ComputeResources },
        {
          ComputeResources,
          UpdatePolicy: {
            terminateJobsOnUpdate: false,
            jobExecutionTimeoutMinutes: 60,
          },
        },
        /no UpdatePolicy for a Fargate/,
      ],
      [
        "a removed member without a reset",
        { ComputeResources: { ...ComputeResources, bidPercentage: 50 } },
        { ComputeResources },
        /reset ComputeResources.bidPercentage/,
      ],
    ])("refuses %s", (_, previous, desired, message) => {
      expect(reject(previous, desired)).toMatch(message);
    });

    it("allows what Batch can change", () => {
      const wanted = { ...ComputeResources, type: "SPOT", maxvCpus: 9 };
      expect(
        reject(
          {
            ComputeResources: {
              ...ComputeResources,
              type: "EC2",
              imageId: "ami-1",
            },
          },
          { ComputeResources: wanted },
        ),
      ).toBeUndefined();
    });
  });
});

describe("BatchJobQueue", () => {
  const key = { JobQueueArn: arn("job-queue") };
  const params = {
    JobQueueName: "main",
    Priority: 1,
    ComputeEnvironmentOrder: [
      { order: 1, computeEnvironment: arn("compute-environment") },
    ],
  };
  const queue = new BatchJobQueue("main", { config: params });
  const live = (changes: object = {}) => ({
    status: "VALID",
    state: "ENABLED",
    priority: 1,
    computeEnvironmentOrder: params.ComputeEnvironmentOrder,
    serviceEnvironmentOrder: [],
    jobStateTimeLimitActions: [],
    tags: {},
    ...changes,
  });
  const describes = (...states: (object | undefined)[]) => {
    answers.describeJobQueues = () => {
      const state = states.length > 1 ? states.shift() : states[0];
      return { jobQueues: state ? [state] : [] };
    };
  };

  it("doesn't take over a queue that has the name", async () => {
    answers.createJobQueue = fails(taken);
    await expect(queue.create(params)).rejects.toThrow(/already exists/);
  });

  it("sends every setting with an update, because Batch resets one that is left out", async () => {
    const JobStateTimeLimitActions = [
      {
        reason: "CAPACITY:INSUFFICIENT_INSTANCE_CAPACITY",
        state: "RUNNABLE" as const,
        maxTimeSeconds: 600,
        action: "CANCEL" as const,
      },
    ];
    describes(live());
    const wanted = { ...params, Priority: 5, JobStateTimeLimitActions };
    const patch = { Priority: 5 };
    await settle((context) =>
      queue.update!(key, patch as any, wanted, none, context),
    );
    expect(inputs("updateJobQueue")).toEqual([
      {
        jobQueue: key.JobQueueArn,
        state: "ENABLED",
        priority: 5,
        computeEnvironmentOrder: params.ComputeEnvironmentOrder,
        jobStateTimeLimitActions: JobStateTimeLimitActions,
      },
    ]);
  });

  it("disables, deletes and waits until it is gone", async () => {
    describes(
      live(),
      live({ state: "DISABLED" }),
      live({ state: "DISABLED", status: "DELETING" }),
      undefined,
    );
    await settle((context) => queue.delete(key, none, context));
    expect(names().filter((name) => name !== "describeJobQueues")).toEqual([
      "updateJobQueue",
      "deleteJobQueue",
    ]);
  });

  it("doesn't delete again while Batch still returns the deleted queue", async () => {
    describes(live({ state: "DISABLED" }));
    await expect(queue.delete(key, none, { deleting: true })).rejects.toThrow(
      /Waiting/,
    );
    expect(names()).not.toContain("deleteJobQueue");
  });

  it("refuses a replacement, and a change between fair share and FIFO", () => {
    const fair = { ...params, SchedulingPolicyArn: "arn:policy" };
    const reject = (previous: object, desired: object, replace = false) =>
      (queue as BaseResource).rejectChange!(previous, desired, {
        replace,
      } as any);
    expect(reject(params, params, true)).toMatch(/end the jobs/);
    expect(reject(params, fair)).toMatch(/can't add/);
    expect(reject(fair, params)).toMatch(/can't remove/);
    expect(
      reject(fair, { ...fair, SchedulingPolicyArn: "arn:other" }),
    ).toBeUndefined();
  });
});

describe("BatchJobDefinition", () => {
  const key = { JobDefinitionArn: `${arn("job-definition")}:3` };
  const declare = (ContainerProperties: any) =>
    new BatchJobDefinition("main", {
      config: {
        JobDefinitionName: "main",
        Type: "container",
        ContainerProperties,
      },
    });
  const definition = declare({ image: "busybox" });

  it.each([
    ["environment", { environment: [{ name: "TOKEN", value: "s3cret" }] }],
    [
      "the options of another log driver",
      {
        logConfiguration: {
          logDriver: "splunk",
          options: { "splunk-token": "s3cret" },
        },
      },
    ],
  ])("refuses %s without showing its value", (_, properties) => {
    let message = "";
    try {
      declare({ image: "busybox", ...properties });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/plain text/);
    expect(message).not.toContain("s3cret");
  });

  it("accepts a reference to a secret and the awslogs options", () => {
    expect(() =>
      declare({
        image: "busybox",
        secrets: [{ name: "TOKEN", valueFrom: "/orders/token" }],
        logConfiguration: {
          logDriver: "awslogs",
          options: { "awslogs-group": "/batch/orders" },
        },
      }),
    ).not.toThrow();
  });

  it("registers a new revision before it deregisters the old one", () => {
    expect(definition.replaceCreatesFirst).toBe(true);
  });

  it("counts a revision that was deregistered as missing", async () => {
    answers.describeJobDefinitions = () => ({
      jobDefinitions: [{ status: "INACTIVE" }],
    });
    await expect(definition.read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("only deregisters its own revision", async () => {
    await definition.delete(key, none);
    expect(calls).toEqual([
      ["deregisterJobDefinition", { jobDefinition: key.JobDefinitionArn }],
    ]);
  });
});
