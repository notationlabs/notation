import { afterEach, beforeEach, expect, it } from "vitest";
import { DAXCluster } from "src/resources/dax";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const ClusterName = "shop";
const ClusterArn = `arn:aws:dax:us-west-2:123456789012:cache/${ClusterName}`;

let cluster: Record<string, any> | undefined;
/** The states that the next reads return before `available`. */
let states: string[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  if (!cluster) throw awsError("ClusterNotFoundFault", "", 400);
  return cluster;
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const resize = ({ NewReplicationFactor }: any) => {
  failing("Resize");
  live().TotalNodes = NewReplicationFactor;
  states = ["modifying"];
};

beforeEach(() => {
  cluster = undefined;
  states = [];
  failures = {};
  fake = fakeDeploys(sdkClient("dax", "DAXClient"), [DAXCluster], {
    CreateCluster(input) {
      failing("AssumeRole");
      cluster = {
        TotalNodes: input.ReplicationFactor,
        groups: input.SecurityGroupIds,
        Description: input.Description,
        PreferredMaintenanceWindow:
          input.PreferredMaintenanceWindow ?? "mon:01:00-mon:02:00",
        topic: { TopicArn: input.NotificationTopicArn, TopicStatus: "active" },
        ParameterGroup: {
          ParameterGroupName: input.ParameterGroupName ?? "default.dax.1.0",
        },
        tags: input.Tags ?? [],
      };
      states = ["creating", "creating"];
      failing("CreateCluster");
    },
    DescribeClusters() {
      failing("DescribeClusters");
      const { groups, topic, tags: _, ...rest } = live();
      const Status = states.shift() ?? "available";
      if (Status === "gone") {
        cluster = undefined;
        live();
      }
      return {
        Clusters: [
          {
            ...rest,
            ClusterName,
            ClusterArn,
            Status,
            // DAX can return the groups in another order.
            SecurityGroups: [...groups]
              .reverse()
              .map((SecurityGroupIdentifier: string) => ({
                SecurityGroupIdentifier,
              })),
            NotificationConfiguration: topic.TopicArn && topic,
            ClusterDiscoveryEndpoint: {
              Address: "shop.dax.amazonaws.com",
              Port: 8111,
              URL: "dax://shop.dax.amazonaws.com",
            },
          },
        ],
      };
    },
    UpdateCluster(input) {
      failing("UpdateCluster");
      const target = live();
      // As the blueprint notes, DAX resets these two if they are missing.
      target.groups = input.SecurityGroupIds ?? ["sg-default"];
      target.PreferredMaintenanceWindow =
        input.PreferredMaintenanceWindow ?? "random";
      if (input.Description) target.Description = input.Description;
      if (input.ParameterGroupName) {
        target.ParameterGroup = {
          ParameterGroupName: input.ParameterGroupName,
        };
      }
      if (input.NotificationTopicArn) {
        target.topic.TopicArn = input.NotificationTopicArn;
      }
      if (input.NotificationTopicStatus) {
        target.topic.TopicStatus = input.NotificationTopicStatus;
      }
      states = ["modifying"];
    },
    IncreaseReplicationFactor: resize,
    DecreaseReplicationFactor: resize,
    ListTags: () => ({ Tags: live().tags }),
    TagResource({ Tags }) {
      live().tags.push(...Tags);
    },
    UntagResource({ TagKeys }) {
      live().tags = live().tags.filter(
        ({ Key }: any) => !TagKeys.includes(Key),
      );
    },
    DeleteCluster() {
      failing("DeleteCluster");
      live();
      states = ["available", "deleting", "gone"];
    },
  });
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof DAXCluster>[1]
>["config"];
const base = {
  ClusterName,
  NodeType: "dax.t3.small",
  ReplicationFactor: 1,
  IamRoleArn: "arn:aws:iam::123456789012:role/dax",
  SecurityGroupIds: ["sg-1", "sg-2"],
} satisfies Config;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new DAXCluster("cluster", { config });
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it("waits until DAX can assume a new role", async () => {
  const message = "No permission to assume role: arn:aws:iam::1:role/dax";
  const refused = () => awsError("InvalidParameterValueException", message);
  failures.AssumeRole = [refused(), refused()];
  await deploy(base);
  expect(calls()).toEqual(Array(3).fill("CreateCluster"));
});

it("leaves no record if DAX never accepts the role", async () => {
  const message = "No permission to assume role: arn:aws:iam::1:role/dax";
  failures.AssumeRole = Array.from({ length: 99 }, () =>
    awsError("InvalidParameterValueException", message),
  );
  await expect(deploy(base)).rejects.toThrow("Gave up waiting for DAX");
  expect(await fake.runtime.state.values()).toEqual([]);
});

it("creates a cluster, and then changes nothing", async () => {
  const config = { ...base, Tags: { team: "shop" }, Description: "Shop" };
  await deploy(config);
  expect(calls()).toEqual(["CreateCluster"]);
  await deploy(config);
  expect(calls()).toEqual([]);
  const [record] = await fake.runtime.state.values();
  expect(record!.output).toMatchObject({
    Endpoint: "shop.dax.amazonaws.com",
    Port: 8111,
    URL: "dax://shop.dax.amazonaws.com",
  });
});

it("keeps the groups and the window when it changes something else", async () => {
  await deploy(base);
  calls();
  await deploy({
    ...base,
    Description: "Shop",
    ReplicationFactor: 3,
    Tags: { team: "shop" },
  });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateCluster",
      {
        ClusterName,
        SecurityGroupIds: ["sg-1", "sg-2"],
        PreferredMaintenanceWindow: "mon:01:00-mon:02:00",
        Description: "Shop",
      },
    ],
    ["IncreaseReplicationFactor", { ClusterName, NewReplicationFactor: 3 }],
    [
      "TagResource",
      { ResourceName: ClusterArn, Tags: [{ Key: "team", Value: "shop" }] },
    ],
  ]);
  await expect(
    deploy({ ...base, ReplicationFactor: 3, Tags: { team: "shop" } }),
  ).rejects.toThrow("DAX keeps Description");
});

it("removes nodes and a tag, and repairs the groups", async () => {
  await deploy({ ...base, ReplicationFactor: 3, Tags: { a: "1" } });
  calls();
  await deploy(base);
  expect(calls()).toEqual(["DecreaseReplicationFactor", "UntagResource"]);
  cluster!.groups = ["sg-open"];
  await deploy(base);
  expect(calls()).toEqual(["UpdateCluster"]);
  expect(cluster).toMatchObject({ TotalNodes: 1, groups: ["sg-1", "sg-2"] });
});

it("turns the notifications on and off", async () => {
  const config = { ...base, NotificationTopicArn: "arn:aws:sns:topic" };
  await deploy(config);
  cluster!.topic.TopicStatus = "inactive";
  await deploy(config);
  expect(cluster!.topic.TopicStatus).toBe("active");
  await deploy(base);
  expect(cluster!.topic.TopicStatus).toBe("inactive");
  calls();
  await deploy(base);
  expect(calls()).toEqual([]);
});

it("waits while DAX is busy, and gives up when that lasts", async () => {
  await deploy(base);
  const busy = () => awsError("InvalidClusterStateFault", "Busy");
  failures.Resize = [busy(), busy()];
  await deploy({ ...base, ReplicationFactor: 3 });
  expect(cluster!.TotalNodes).toBe(3);
  failures.Resize = Array.from({ length: 20 }, busy);
  await expect(deploy({ ...base, ReplicationFactor: 4 })).rejects.toThrow(
    "Busy",
  );
});

it("refuses a change that needs a new cluster", async () => {
  await deploy(base);
  calls();
  await expect(deploy({ ...base, NodeType: "dax.r5.large" })).rejects.toThrow(
    "DAX uses NodeType only when it creates the cluster",
  );
  await expect(
    deploy({ ...base, ClusterEndpointEncryptionType: "TLS" }),
  ).rejects.toThrow("uses ClusterEndpointEncryptionType only");
  expect(calls()).toEqual([]);
});

it("doesn't take over a cluster", async () => {
  await deploy(base);
  const existing = cluster;
  await fake.destroy();
  cluster = existing;
  calls();
  await expect(deploy(base)).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(calls()).toEqual([]);

  // Someone else creates it between the read and the create.
  cluster = undefined;
  failures.CreateCluster = [awsError("ClusterAlreadyExistsFault", "Exists")];
  await expect(deploy(base)).rejects.toThrow("Exists");
  await fake.destroy().catch(() => {});
  expect(cluster).toBeDefined();
});

it("doesn't own a cluster after a create whose answer was lost", async () => {
  failures.CreateCluster = [awsError("InternalFailure", "", 500)];
  await expect(deploy(base)).rejects.toThrow();
  states = [];
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm that deploy");
  expect(cluster).toBeDefined();
});

it("doesn't take a missing service-linked role for a missing cluster", async () => {
  await deploy(base);
  calls();
  failures.DescribeClusters = [
    awsError("ServiceLinkedRoleNotFoundFault", "No role"),
  ];
  await expect(deploy(base)).rejects.toThrow("No role");
  expect(calls()).toEqual([]);
});

it("sends the delete once, and waits until the cluster is gone", async () => {
  await deploy(base);
  calls();
  await fake.destroy();
  expect(cluster).toBeUndefined();
  expect(calls()).toEqual(["DeleteCluster"]);
});
