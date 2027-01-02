import { afterEach, beforeEach, expect, it } from "vitest";
import { EKSNodegroup } from "src/resources/eks";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const key = { clusterName: "shop", nodegroupName: "web" };

let group: Record<string, any> | undefined;
/** The states that the next reads return before `status`. */
let states: string[];
/** The results of the next updates. Others are successful. */
let results: object[];
let failures: Record<string, Error[]>;
let running: { id: string; reads: number; result: any } | undefined;
let updateCount = 0;
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  if (!group) throw awsError("ResourceNotFoundException", "No group", 404);
  return group;
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
/** Starts an update. */
const change = (call: string, apply: (input: any) => void) => (input: any) => {
  failing(call);
  if (running) throw awsError("ResourceInUseException", "Busy", 409);
  const result: any = results.shift() ?? { status: "Successful" };
  if (result.status === "Successful") apply(input);
  running = { id: `update-${++updateCount}`, reads: 0, result };
  return { update: { id: running.id, status: "InProgress" } };
};
const taintOf = ({ key, effect }: any) => `${key} ${effect}`;

beforeEach(() => {
  group = undefined;
  states = [];
  results = [];
  failures = {};
  running = undefined;
  fake = fakeDeploys(sdkClient("eks", "EKSClient"), [EKSNodegroup], {
    CreateNodegroup({ clientRequestToken: _, launchTemplate, ...settings }) {
      failing("CreateNodegroup");
      group = {
        version: "1.33",
        releaseVersion: "1.33.1-20250501",
        amiType: "AL2023_x86_64_STANDARD",
        ...JSON.parse(JSON.stringify(settings)),
        ...(launchTemplate && {
          launchTemplate: { id: "lt-1", name: "web", ...launchTemplate },
        }),
        status: "ACTIVE",
      };
      states = ["CREATING", "CREATING"];
      failing("CreateNodegroup:reply");
    },
    DescribeNodegroup() {
      const target = live();
      const status = states.shift() ?? target.status;
      if (status === "GONE") {
        group = undefined;
        live();
      }
      return {
        nodegroup: {
          ...target,
          status,
          nodegroupArn: "arn:aws:eks:us-west-2:123456789012:nodegroup/web",
          resources: { autoScalingGroups: [{ name: "eks-web" }] },
        },
      };
    },
    UpdateNodegroupConfig: change(
      "UpdateNodegroupConfig",
      ({ labels, taints, ...input }) => {
        const target = live();
        for (const name of [
          "scalingConfig",
          "updateConfig",
          "nodeRepairConfig",
          "warmPoolConfig",
        ]) {
          // Forgets what the request leaves out, which AWS may do.
          if (input[name]) target[name] = input[name];
        }
        target.labels = { ...target.labels, ...labels?.addOrUpdateLabels };
        for (const name of labels?.removeLabels ?? []) {
          delete target.labels[name];
        }
        const gone = new Set(
          [
            ...(taints?.removeTaints ?? []),
            ...(taints?.addOrUpdateTaints ?? []),
          ].map(taintOf),
        );
        target.taints = [
          ...(target.taints ?? []).filter((t: any) => !gone.has(taintOf(t))),
          ...(taints?.addOrUpdateTaints ?? []),
        ];
      },
    ),
    UpdateNodegroupVersion: change("UpdateNodegroupVersion", (input) => {
      const target = live();
      // Without a version, EKS upgrades to that of the cluster.
      if (target.amiType !== "CUSTOM") {
        target.version = input.version ?? "1.35";
        target.releaseVersion =
          input.releaseVersion ?? `${target.version}.9-20260101`;
      }
      if (input.launchTemplate) {
        target.launchTemplate.version = input.launchTemplate.version;
      }
    }),
    DescribeUpdate({ name, nodegroupName, updateId }) {
      expect([name, nodegroupName]).toEqual(["shop", "web"]);
      expect(updateId).toBe(running?.id);
      const { id, result } = running!;
      if (++running!.reads < 2) return { update: { id, status: "InProgress" } };
      running = undefined;
      return { update: { id, type: "ConfigUpdate", ...result } };
    },
    TagResource({ tags }) {
      live().tags = { ...live().tags, ...tags };
    },
    UntagResource({ tagKeys }) {
      for (const name of tagKeys) delete live().tags[name];
    },
    DeleteNodegroup() {
      live();
      failing("DeleteNodegroup");
      states = ["ACTIVE", "DELETING", "DELETING", "GONE"];
    },
  });
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof EKSNodegroup>[1]
>["config"];
const base = {
  ClusterName: "shop",
  NodegroupName: "web",
  NodeRole: "arn:aws:iam::123456789012:role/nodes",
  Subnets: ["subnet-1", "subnet-2"],
  ScalingConfig: { minSize: 1, maxSize: 10, desiredSize: 3 },
} satisfies Config;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new EKSNodegroup("web", { config });
  });
/** The calls, without the key and the token that the SDK adds. */
const writes = () =>
  fake
    .takeWrites()
    .map(
      ([
        call,
        { clientRequestToken: _, clusterName: _c, nodegroupName: _n, ...input },
      ]) => [call, input],
    );

it("creates a group, and then changes nothing", async () => {
  const config: Config = {
    ...base,
    InstanceTypes: ["m7g.large"],
    AmiType: "AL2023_ARM_64_STANDARD",
    Version: "1.33",
    RemoteAccess: { ec2SshKey: "ops", sourceSecurityGroups: ["sg-1"] },
    Labels: { tier: "web" },
    Taints: [
      { key: "a", value: "1", effect: "NO_SCHEDULE" },
      { key: "b", effect: "NO_EXECUTE" },
    ],
    UpdateConfig: { maxUnavailable: 1 },
    NodeRepairConfig: { enabled: true },
    WarmPoolConfig: { enabled: false },
    Tags: { team: "shop" },
  };
  await deploy(config);
  expect(writes().map(([call]) => call)).toEqual(["CreateNodegroup"]);
  // EKS can return the taints in another order, and its own defaults.
  group!.taints.reverse();
  group!.updateConfig.updateStrategy = "DEFAULT";
  await deploy(config);
  expect(writes()).toEqual([]);
  const [record] = await fake.runtime.state.values();
  expect(record!.output).toMatchObject({
    NodegroupArn: expect.stringContaining("nodegroup/web"),
    AutoScalingGroupNames: ["eks-web"],
  });
});

it("leaves the number of nodes to an autoscaler", async () => {
  const { desiredSize: _, ...limits } = base.ScalingConfig;
  await deploy({ ...base, ScalingConfig: limits });
  expect(group!.scalingConfig).toEqual({ ...limits, desiredSize: 1 });
  group!.scalingConfig.desiredSize = 7;
  writes();

  await deploy({ ...base, ScalingConfig: limits });
  expect(writes()).toEqual([]);
  // A change of the limits keeps the live number.
  await deploy({ ...base, ScalingConfig: { ...limits, maxSize: 20 } });
  // The limits can add nodes.
  await deploy({ ...base, ScalingConfig: { minSize: 8, maxSize: 20 } });
  expect(writes()).toEqual([
    [
      "UpdateNodegroupConfig",
      { scalingConfig: { minSize: 1, maxSize: 20, desiredSize: 7 } },
    ],
    [
      "UpdateNodegroupConfig",
      { scalingConfig: { minSize: 8, maxSize: 20, desiredSize: 8 } },
    ],
  ]);
});

it("removes only nodes that config knew of", async () => {
  await deploy(base);
  writes();
  const sized = (desiredSize: number, maxSize = 10): Config => ({
    ...base,
    ScalingConfig: { minSize: 1, maxSize, desiredSize },
  });
  await deploy(sized(2));
  expect(group!.scalingConfig.desiredSize).toBe(2);

  group!.scalingConfig.desiredSize = 6;
  writes();
  await deploy(sized(2));
  await expect(deploy(sized(1))).rejects.toThrow("It has 6 nodes now");
  await expect(deploy(sized(4))).rejects.toThrow("doesn't remove nodes");
  await expect(deploy(sized(2, 5))).rejects.toThrow("would leave 5");
  expect(writes()).toEqual([]);

  // As the message says.
  await deploy(sized(6));
  await deploy(sized(4));
  expect(group!.scalingConfig.desiredSize).toBe(4);
});

it("changes labels and taints by their difference", async () => {
  await deploy({
    ...base,
    Labels: { keep: "1", change: "1", drop: "1" },
    Taints: [
      { key: "keep", value: "x", effect: "NO_SCHEDULE" },
      { key: "change", value: "x", effect: "NO_SCHEDULE" },
      { key: "drop", effect: "NO_SCHEDULE" },
    ],
  });
  writes();
  await deploy({
    ...base,
    Labels: { keep: "1", change: "2", add: "1" },
    Taints: [
      { key: "keep", value: "x", effect: "NO_SCHEDULE" },
      { key: "change", effect: "NO_SCHEDULE" },
      { key: "drop", effect: "NO_EXECUTE" },
    ],
  });
  expect(writes()).toEqual([
    [
      "UpdateNodegroupConfig",
      {
        labels: {
          addOrUpdateLabels: { change: "2", add: "1" },
          removeLabels: ["drop"],
        },
        taints: {
          addOrUpdateTaints: [
            { key: "change", value: "", effect: "NO_SCHEDULE" },
            { key: "drop", value: "", effect: "NO_EXECUTE" },
          ],
          removeTaints: [{ key: "drop", effect: "NO_SCHEDULE" }],
        },
      },
    ],
  ]);
  // Removes what someone else added, such as a taint with another value.
  group!.labels.other = "1";
  group!.taints[0].value = "y";
  await deploy(base);
  expect(group).toMatchObject({ labels: {}, taints: [] });
});

it("keeps the live members of a setting, except for a switched limit", async () => {
  await deploy({
    ...base,
    UpdateConfig: { maxUnavailable: 1 },
    NodeRepairConfig: { enabled: true, maxUnhealthyNodeThresholdCount: 2 },
  });
  group!.updateConfig.updateStrategy = "MINIMAL";
  group!.nodeRepairConfig.maxParallelNodesRepairedCount = 1;
  writes();
  const NodeRepairConfig = {
    enabled: true,
    maxUnhealthyNodeThresholdPercentage: 20,
  };
  await deploy({
    ...base,
    UpdateConfig: { maxUnavailablePercentage: 33 },
    NodeRepairConfig,
  });
  expect(writes()).toEqual([
    [
      "UpdateNodegroupConfig",
      {
        updateConfig: {
          updateStrategy: "MINIMAL",
          maxUnavailablePercentage: 33,
        },
        nodeRepairConfig: {
          ...NodeRepairConfig,
          maxParallelNodesRepairedCount: 1,
        },
      },
    ],
  ]);
});

it("changes the settings, then the version, then the tags", async () => {
  await deploy({ ...base, Version: "1.33" });
  writes();
  const config: Config = {
    ...base,
    Version: "1.34",
    UpdateConfig: { maxUnavailable: 2 },
    Tags: { team: "shop" },
  };
  await deploy(config);
  expect(writes()).toEqual([
    ["UpdateNodegroupConfig", { updateConfig: { maxUnavailable: 2 } }],
    ["UpdateNodegroupVersion", { version: "1.34" }],
    ["TagResource", expect.objectContaining({ tags: { team: "shop" } })],
  ]);
  // A newer version is no change to undo, and an older one is refused.
  group!.version = "1.35";
  await deploy(config);
  await expect(deploy({ ...config, Version: "1.33" })).rejects.toThrow(
    "can't go back to 1.33",
  );
  expect(writes()).toEqual([]);
});

it("doesn't go back to an older AMI, and installs a newer one", async () => {
  const release = (ReleaseVersion: string): Config => ({
    ...base,
    ReleaseVersion,
  });
  await deploy(release("1.33.1-20250501"));
  group!.releaseVersion = "1.33.2-20250701";
  writes();
  await deploy(release("1.33.1-20250501"));
  await expect(deploy(release("1.33.1-20250401"))).rejects.toThrow(
    "can't go back",
  );
  expect(writes()).toEqual([]);
  await deploy(release("1.33.2-20250801"));
  expect(writes()).toEqual([
    [
      "UpdateNodegroupVersion",
      { version: "1.33", releaseVersion: "1.33.2-20250801" },
    ],
  ]);
});

it("keeps the versions when only the launch template changes", async () => {
  const template = (version: string): Config => ({
    ...base,
    LaunchTemplate: { name: "web", version },
  });
  await deploy(template("1"));
  writes();
  await deploy(template("2"));
  expect(writes()).toEqual([
    [
      "UpdateNodegroupVersion",
      {
        version: "1.33",
        releaseVersion: "1.33.1-20250501",
        launchTemplate: { id: "lt-1", version: "2" },
      },
    ],
  ]);
  // A launch template with an AMI of its own.
  group!.amiType = "CUSTOM";
  await deploy(template("3"));
  expect(writes()).toEqual([
    [
      "UpdateNodegroupVersion",
      { launchTemplate: { id: "lt-1", version: "3" } },
    ],
  ]);
  await expect(deploy({ ...template("3"), Version: "1.34" })).rejects.toThrow(
    "AMI of your own",
  );
  // EKS could upgrade the nodes if a request names no version.
  Object.assign(group!, { amiType: "AL2_x86_64", version: undefined });
  await expect(deploy(template("4"))).rejects.toThrow("returned no version");
  expect(writes()).toEqual([]);
});

it("reports a failed update, and makes it again", async () => {
  await deploy(base);
  writes();
  results = [
    {
      status: "Failed",
      errors: [{ errorCode: "PodEvictionFailure", errorMessage: "Blocked" }],
    },
  ];
  const config = { ...base, Labels: { tier: "web" } };
  await expect(deploy(config)).rejects.toThrow(/PodEvictionFailure: Blocked/);
  await deploy(config);
  expect(group!.labels).toEqual({ tier: "web" });
  expect(writes()).toHaveLength(2);
});

it("waits for an update that someone else started", async () => {
  await deploy(base);
  failures.UpdateNodegroupConfig = [
    awsError("ResourceInUseException", "Busy", 409),
  ];
  await deploy({ ...base, Labels: { tier: "web" } });
  expect(group!.labels).toEqual({ tier: "web" });
});

it.each<[Partial<Config>, string]>([
  [{ NodeRole: "other" }, "Set NodeRole back"],
  [{ Subnets: ["subnet-3"] }, "Set Subnets back"],
  [{ NodegroupName: "api" }, "Set NodegroupName back"],
  [{ InstanceTypes: ["t3.large"] }, "Set InstanceTypes back"],
  [{ LaunchTemplate: undefined }, "LaunchTemplate, except for its version"],
  [
    { LaunchTemplate: { name: "other", version: "1" } },
    "LaunchTemplate, except for its version",
  ],
  [{ UpdateConfig: undefined }, "Set UpdateConfig to the value"],
  [
    { UpdateConfig: { maxUnavailable: 1 } },
    "Set UpdateConfig.updateStrategy to the value",
  ],
  [{ DiskSize: 50 }, "Set DiskSize back"],
  [{ ScalingConfig: { minSize: 3, maxSize: 2 } }, "must be between"],
])("refuses an unsafe change: %#", async (edit, message) => {
  const config: Config = {
    ...base,
    LaunchTemplate: { name: "web", version: "1" },
    UpdateConfig: { maxUnavailable: 1, updateStrategy: "MINIMAL" },
  };
  await deploy(config);
  writes();
  const error = await deploy({ ...config, ...edit }).catch(
    (error: Error) => error,
  );
  expect(String(error)).toContain(message);
  expect(writes()).toEqual([]);
  expect(group).toBeDefined();
});

it.each<[object, string]>([
  [
    { RemoteAccess: { ec2SshKey: "ops", sourceSecurityGroups: [] } },
    "RemoteAccess",
  ],
  [{ RemoteAccess: { ec2SshKey: "ops" } }, "RemoteAccess"],
  [{ LaunchTemplate: { name: "web", version: "$Latest" } }, "number"],
  [{ UpdateConfig: {} }, "either maxUnavailable"],
  [
    { LaunchTemplate: { name: "web", version: "1" }, DiskSize: 50 },
    "can't have DiskSize",
  ],
])("refuses an unsafe setting of a new group: %#", async (edit, message) => {
  await expect(deploy({ ...base, ...edit } as Config)).rejects.toThrow(message);
  expect(writes()).toEqual([]);
});

it("doesn't take over or delete the group of someone else", async () => {
  group = { ...key, status: "ACTIVE" };
  await expect(deploy(base)).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(group).toBeDefined();
  expect(writes()).toEqual([]);

  // Someone else creates it between the read and the create.
  group = undefined;
  failures.CreateNodegroup = [
    awsError("ResourceInUseException", "Exists", 409),
  ];
  await expect(deploy(base)).rejects.toThrow("Exists");
  await fake.destroy();
  expect(writes().map(([call]) => call)).toEqual(["CreateNodegroup"]);
});

it("doesn't claim a group after a lost reply", async () => {
  failures["CreateNodegroup:reply"] = [awsError("ServerException", "", 500)];
  await expect(deploy(base)).rejects.toThrow();
  await expect(deploy(base)).rejects.toThrow("Refusing to take over");
  states = [];
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(group).toBeDefined();
  expect(writes().map(([call]) => call)).toEqual(["CreateNodegroup"]);
});

it("reports a group that failed, and can delete it", async () => {
  const deployed = deploy(base);
  while (!group) await new Promise((resolve) => setImmediate(resolve));
  group.status = "CREATE_FAILED";
  group.health = { issues: [{ code: "AccessDenied", message: "No role" }] };
  await expect(deployed).rejects.toThrow(
    /CREATE_FAILED.*AccessDenied: No role/,
  );
  await fake.destroy();
  expect(group).toBeUndefined();
});

it("deletes a group once, and says why EKS refuses", async () => {
  await deploy(base);
  writes();
  failures.DeleteNodegroup = [
    awsError("ResourceInUseException", "Busy", 409),
    awsError("InvalidParameterException", "Broken"),
  ];
  await expect(fake.destroy()).rejects.toThrow("Broken");
  expect(group).toBeDefined();
  await fake.destroy();
  expect(group).toBeUndefined();
  expect(writes()).toHaveLength(3);
});
