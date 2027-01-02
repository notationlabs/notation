import { afterEach, beforeEach, expect, it } from "vitest";
import { ECSCapacityProvider, ECSTaskSet } from "src/resources/ecs";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const ASG = "arn:aws:autoscaling:::autoScalingGroup:1:name/web";
const CLUSTER = "arn:aws:ecs:::cluster/shop";
const SERVICE = "arn:aws:ecs:::service/shop/web";
const TASK_SET = "arn:aws:ecs:::task-set/shop/web/1";

let provider: Record<string, any> | undefined;
let taskSet: Record<string, any> | undefined;
/** The states that the next reads return instead of the last one. */
let states: string[];
/** The states after the next change. */
let afterUpdate: string[];
let afterDelete: string[];
let reason: string | undefined;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const missing = [{ arn: "x", reason: "MISSING" }];
/** Merges the members of objects, as ECS might. */
const merge = (a: any, b: any): any =>
  a && b && typeof b === "object" && !Array.isArray(b)
    ? Object.fromEntries(
        [...new Set([...Object.keys(a), ...Object.keys(b)])].map((name) => [
          name,
          name in b ? merge(a[name], b[name]) : a[name],
        ]),
      )
    : b;

beforeEach(() => {
  provider = undefined;
  taskSet = undefined;
  states = [];
  afterUpdate = ["UPDATE_IN_PROGRESS"];
  afterDelete = ["DELETE_IN_PROGRESS", "DELETE_COMPLETE"];
  reason = undefined;
  failures = {};
  fake = fakeDeploys(
    sdkClient("ecs", "ECSClient"),
    [ECSCapacityProvider, ECSTaskSet],
    {
      CreateCapacityProvider(input) {
        failing("CreateCapacityProvider");
        const created: Record<string, any> = {
          ...input,
          capacityProviderArn: `arn:aws:ecs:::capacity-provider/${input.name}`,
          status: "ACTIVE",
          updateStatus: "CREATE_COMPLETE",
        };
        // ECS fills in defaults.
        if (input.autoScalingGroupProvider) {
          created.autoScalingGroupProvider = merge(
            {
              managedScaling: { status: "DISABLED", instanceWarmupPeriod: 300 },
              managedDraining: "ENABLED",
            },
            input.autoScalingGroupProvider,
          );
        }
        provider = created;
        states = ["CREATE_IN_PROGRESS"];
      },
      DescribeCapacityProviders({ include, cluster }) {
        expect(include).toEqual(["TAGS"]);
        if (!provider) return { capacityProviders: [], failures: missing };
        expect(cluster).toBe(provider.cluster);
        const updateStatus = states.shift() ?? provider.updateStatus;
        if (!updateStatus?.endsWith("_IN_PROGRESS")) {
          provider.updateStatus = updateStatus;
        }
        return {
          capacityProviders: [
            { ...provider, updateStatus, updateStatusReason: reason },
          ],
        };
      },
      UpdateCapacityProvider(input) {
        failing("UpdateCapacityProvider");
        const { name: _, cluster: __, ...settings } = input;
        // The worst that ECS could do with a member that is left out, except
        // for those that an update doesn't take.
        const fixed = {
          autoScalingGroupArn:
            provider!.autoScalingGroupProvider?.autoScalingGroupArn,
        };
        for (const [member, value] of Object.entries<any>(settings)) {
          if (value) provider![member] = { ...fixed, ...value };
        }
        provider!.updateStatus = "UPDATE_COMPLETE";
        states = [...afterUpdate];
      },
      DeleteCapacityProvider() {
        failing("DeleteCapacityProvider");
        states = [...afterDelete];
      },
      CreateTaskSet(input) {
        failing("CreateTaskSet");
        taskSet = {
          ...input,
          taskSetArn: TASK_SET,
          runningCount: 2,
          pendingCount: 0,
          computedDesiredCount: 2,
          stabilityStatus: "STEADY_STATE",
        };
        states = ["STABILIZING", "STABILIZING"];
        return { taskSet };
      },
      DescribeTaskSets({ cluster, service, taskSets }) {
        expect([cluster, service, taskSets]).toEqual([
          CLUSTER,
          SERVICE,
          [TASK_SET],
        ]);
        failing("DescribeTaskSets");
        if (!taskSet) return { taskSets: [], failures: missing };
        const stabilityStatus = states.shift() ?? taskSet.stabilityStatus;
        return { taskSets: [{ ...taskSet, stabilityStatus }] };
      },
      UpdateTaskSet({ scale }) {
        Object.assign(taskSet!, {
          scale,
          runningCount: scale.value > 0 ? 2 : 0,
        });
        states = ["STABILIZING"];
      },
      DeleteTaskSet({ force }) {
        expect(force).toBeUndefined();
        taskSet = undefined;
      },
      TagResource({ tags }) {
        provider!.tags = [...(provider!.tags ?? []), ...tags];
      },
      UntagResource({ tagKeys }) {
        provider!.tags = provider!.tags.filter(
          ({ key }: { key: string }) => !tagKeys.includes(key),
        );
      },
    },
  );
});

afterEach(() => fake.restore());

type ProviderConfig = NonNullable<
  ConstructorParameters<typeof ECSCapacityProvider>[1]
>["config"];
const deployProvider = (config: Partial<ProviderConfig>) =>
  fake.deploy(
    () =>
      new ECSCapacityProvider("capacity", {
        config: { Name: "web", ...config } as ProviderConfig,
      }),
  );
const scaling = (
  managedScaling: object = { status: "ENABLED", targetCapacity: 80 },
  autoScalingGroupArn = ASG,
) =>
  deployProvider({
    AutoScalingGroupProvider: { autoScalingGroupArn, managedScaling },
  });
const launchTemplate = {
  ec2InstanceProfileArn: "arn:aws:iam:::instance-profile/ecs",
  networkConfiguration: { subnets: ["subnet-1", "subnet-2"] },
};
const managed = (template: object = {}, Cluster = "shop") =>
  deployProvider({
    Cluster,
    ManagedInstancesProvider: {
      infrastructureRoleArn: "arn:aws:iam:::role/ecs",
      instanceLaunchTemplate: { ...launchTemplate, ...template },
    },
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it("scales an Auto Scaling group, and sends back what config leaves out", async () => {
  await scaling();
  await scaling();
  expect(calls()).toEqual(["CreateCapacityProvider"]);
  await scaling({ status: "ENABLED", targetCapacity: 90 });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateCapacityProvider",
      {
        name: "web",
        cluster: undefined,
        managedInstancesProvider: undefined,
        autoScalingGroupProvider: {
          managedScaling: {
            status: "ENABLED",
            targetCapacity: 90,
            instanceWarmupPeriod: 300,
          },
          managedDraining: "ENABLED",
        },
      },
    ],
  ]);
  provider!.autoScalingGroupProvider.managedScaling.targetCapacity = 10;
  await scaling({ status: "ENABLED", targetCapacity: 90 });
  expect(provider!.autoScalingGroupProvider.managedScaling.targetCapacity).toBe(
    90,
  );
  calls();
  await fake.destroy();
  expect(calls()).toEqual(["DeleteCapacityProvider"]);
});

it("creates and updates a provider of Managed Instances", async () => {
  await managed({ capacityOptionType: "SPOT", fipsEnabled: true });
  // ECS doesn't return this member.
  delete provider!.managedInstancesProvider.instanceLaunchTemplate.fipsEnabled;
  calls();
  await managed({
    capacityOptionType: "SPOT",
    fipsEnabled: true,
    monitoring: "DETAILED",
  });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateCapacityProvider",
      expect.objectContaining({
        cluster: "shop",
        managedInstancesProvider: {
          infrastructureRoleArn: "arn:aws:iam:::role/ecs",
          instanceLaunchTemplate: { ...launchTemplate, monitoring: "DETAILED" },
        },
      }),
    ],
  ]);
});

it("refuses what ECS can't change, or might keep", async () => {
  await scaling();
  await expect(scaling({ status: "ENABLED" })).rejects.toThrow(
    "AutoScalingGroupProvider.managedScaling.targetCapacity",
  );
  await expect(scaling(undefined, `${ASG}-new`)).rejects.toThrow(
    "can't change AutoScalingGroupProvider.autoScalingGroupArn",
  );
  await expect(managed()).rejects.toThrow();
  expect(calls()).toEqual(["CreateCapacityProvider"]);
});

it("changes only the tags", async () => {
  const AutoScalingGroupProvider = { autoScalingGroupArn: ASG };
  await deployProvider({ AutoScalingGroupProvider, Tags: { a: "1" } });
  await deployProvider({ AutoScalingGroupProvider, Tags: { b: "2" } });
  expect(provider!.tags).toEqual([{ key: "b", value: "2" }]);
  expect(calls()).toEqual([
    "CreateCapacityProvider",
    "UntagResource",
    "TagResource",
  ]);
});

it("reports an update that failed, and repairs it later", async () => {
  await scaling();
  reason = "The group is gone.";
  afterUpdate = ["UPDATE_IN_PROGRESS", "UPDATE_FAILED"];
  const wanted = { status: "ENABLED", targetCapacity: 90 };
  await expect(scaling(wanted)).rejects.toThrow("The group is gone.");
  provider!.autoScalingGroupProvider.managedScaling.targetCapacity = 80;
  // The first read after the update still has the old failure.
  afterUpdate = ["UPDATE_FAILED", "UPDATE_IN_PROGRESS", "UPDATE_COMPLETE"];
  await scaling(wanted);
  expect(provider!.autoScalingGroupProvider.managedScaling.targetCapacity).toBe(
    90,
  );
});

it("reports a delete that failed, and deletes later", async () => {
  await scaling();
  reason = "A service uses it.";
  afterDelete = ["DELETE_IN_PROGRESS", "DELETE_FAILED"];
  await expect(fake.destroy()).rejects.toThrow("A service uses it.");
  failures.DeleteCapacityProvider = [
    awsError("InvalidParameterException", "still in use"),
  ];
  await expect(fake.destroy()).rejects.toThrow("still in use");
  await scaling();
  afterDelete = ["DELETE_FAILED", "DELETE_IN_PROGRESS", "DELETE_COMPLETE"];
  await fake.destroy();
  expect(provider!.updateStatus).toBe("DELETE_COMPLETE");
});

it("doesn't take over a capacity provider, but uses the name of a deleted one", async () => {
  provider = { name: "web", status: "ACTIVE", updateStatus: "CREATE_COMPLETE" };
  await expect(scaling()).rejects.toThrow("Refusing to take over");
  await fake.destroy().catch(() => {});
  expect(calls()).toEqual([]);
  provider = { name: "web", status: "INACTIVE" };
  await scaling();
  expect(calls()).toEqual(["CreateCapacityProvider"]);
});

it.each([
  [{}, "Set either"],
  [
    { Cluster: "shop", AutoScalingGroupProvider: { autoScalingGroupArn: ASG } },
    "Leave out Cluster",
  ],
  [
    { Name: "ecs-web", AutoScalingGroupProvider: { autoScalingGroupArn: ASG } },
    "not starting with",
  ],
])("refuses the capacity provider %j", async (config, message) => {
  await expect(deployProvider(config)).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});

const deployTasks = (value: number, config: object = {}) =>
  fake.deploy(
    () =>
      new ECSTaskSet("blue", {
        config: {
          ClusterArn: CLUSTER,
          ServiceArn: SERVICE,
          TaskDefinition: "arn:aws:ecs:::task-definition/web:1",
          LaunchType: "FARGATE",
          Scale: { value, unit: "PERCENT" },
          ...config,
        },
      }),
  );

it("starts, scales and deletes a task set", async () => {
  await deployTasks(100);
  await deployTasks(100);
  expect(fake.takeWrites()).toEqual([
    [
      "CreateTaskSet",
      expect.objectContaining({
        cluster: CLUSTER,
        service: SERVICE,
        scale: { value: 100, unit: "PERCENT" },
        clientToken: expect.any(String),
      }),
    ],
  ]);
  await expect(fake.destroy()).rejects.toThrow("scaled to 100%");
  await expect(fake.deploy(() => {})).rejects.toThrow("scaled to 100%");
  await expect(
    deployTasks(100, { TaskDefinition: "arn:aws:ecs:::task-definition/web:2" }),
  ).rejects.toThrow("can't change TaskDefinition");
  expect(calls()).toEqual([]);
  await deployTasks(0);
  await fake.destroy();
  expect(taskSet).toBeUndefined();
  expect(calls()).toEqual(["UpdateTaskSet", "DeleteTaskSet"]);
});

it("doesn't delete a task set that someone scaled up again", async () => {
  await deployTasks(0);
  taskSet!.scale.value = 50;
  await expect(fake.destroy()).rejects.toThrow("scaled to 50%");
  expect(taskSet).toBeDefined();
});

it("records a task set whose tasks don't start", async () => {
  const deployed = deployTasks(100);
  while (!taskSet) await new Promise((resolve) => setImmediate(resolve));
  taskSet.stabilityStatus = "STABILIZING";
  taskSet.runningCount = 0;
  await expect(deployed).rejects.toThrow("0 of 2 are running");
  taskSet.stabilityStatus = "STEADY_STATE";
  await deployTasks(100);
  expect(calls()).toEqual(["CreateTaskSet"]);
}, 30_000);

it("is done when the service is gone, but not when a read fails", async () => {
  await deployTasks(0);
  failures.DescribeTaskSets = [awsError("AccessDeniedException", "No", 403)];
  await expect(fake.destroy()).rejects.toThrow("No");
  failures.DescribeTaskSets = [
    awsError("ServiceNotActiveException", "Service was not ACTIVE"),
  ];
  await fake.destroy();
  expect(calls()).toEqual(["CreateTaskSet"]);
});

it("refuses a launch type with a capacity provider", async () => {
  await expect(
    deployTasks(100, {
      CapacityProviderStrategy: [{ capacityProvider: "web" }],
    }),
  ).rejects.toThrow("Set either LaunchType");
});
