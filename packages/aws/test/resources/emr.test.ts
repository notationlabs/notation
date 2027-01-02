import { afterEach, beforeEach, expect, it } from "vitest";
import {
  EMRCluster,
  EMRManagedScalingPolicy,
  EMRSecurityConfiguration,
} from "src/resources/emr";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

let clusters: Record<string, any>[];
let configurations: Record<string, string>;
/** The states that the next reads of a cluster return before its own. */
let states: string[];
/** The errors of the next calls. A call without one succeeds. */
let failures: Record<string, (Error | undefined)[]>;
let fake: ReturnType<typeof fakeDeploys>;

const invalid = (message: string) =>
  awsError("InvalidRequestException", message);
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const live = (id: string) => {
  const cluster = clusters.find((entry) => entry.Id === id);
  if (!cluster) throw invalid("Cluster id is not valid.");
  return cluster;
};
const last = () => clusters.at(-1)!;

beforeEach(() => {
  clusters = [];
  configurations = {};
  states = [];
  failures = {};
  fake = fakeDeploys(
    sdkClient("emr", "EMRClient"),
    [EMRCluster, EMRManagedScalingPolicy, EMRSecurityConfiguration],
    {
      RunJobFlow({ Instances, ...rest }) {
        const Id = `j-${clusters.length + 1}`;
        clusters.push({
          Id,
          Name: rest.Name,
          State: "WAITING",
          AutoTerminate: !Instances.KeepJobFlowAliveWhenNoSteps,
          TerminationProtected: Instances.TerminationProtected,
          UnhealthyNodeReplacement: Instances.UnhealthyNodeReplacement,
          StepConcurrencyLevel: rest.StepConcurrencyLevel ?? 1,
          Tags: rest.Tags ?? [],
        });
        states = ["STARTING", "BOOTSTRAPPING"];
        failing("RunJobFlow");
        return { JobFlowId: Id };
      },
      DescribeCluster({ ClusterId }) {
        failing("DescribeCluster");
        const {
          State,
          StateChangeReason,
          policy: _,
          ...cluster
        } = live(ClusterId);
        return {
          Cluster: {
            ...cluster,
            ClusterArn: `arn:aws:elasticmapreduce:us-west-2:123456789012:cluster/${ClusterId}`,
            MasterPublicDnsName: "ec2-1.compute.amazonaws.com",
            Status: { State: states.shift() ?? State, StateChangeReason },
          },
        };
      },
      // Two pages, to check that the search takes both.
      ListClusters({ ClusterStates, Marker }) {
        const found = clusters
          .filter((entry) => ClusterStates.includes(entry.State))
          .map(({ Id, Name }) => ({ Id, Name }));
        return Marker ? { Clusters: found } : { Clusters: [], Marker: "2" };
      },
      SetKeepJobFlowAliveWhenNoSteps({
        JobFlowIds,
        KeepJobFlowAliveWhenNoSteps,
      }) {
        live(JobFlowIds[0]).AutoTerminate = !KeepJobFlowAliveWhenNoSteps;
      },
      SetTerminationProtection({ JobFlowIds, TerminationProtected }) {
        live(JobFlowIds[0]).TerminationProtected = TerminationProtected;
      },
      SetUnhealthyNodeReplacement({ JobFlowIds, UnhealthyNodeReplacement }) {
        live(JobFlowIds[0]).UnhealthyNodeReplacement = UnhealthyNodeReplacement;
      },
      ModifyCluster({ ClusterId, StepConcurrencyLevel }) {
        live(ClusterId).StepConcurrencyLevel = StepConcurrencyLevel;
      },
      AddTags({ ResourceId, Tags }) {
        live(ResourceId).Tags.push(...Tags);
      },
      RemoveTags({ ResourceId, TagKeys }) {
        const target = live(ResourceId);
        target.Tags = target.Tags.filter(
          ({ Key }: any) => !TagKeys.includes(Key),
        );
      },
      TerminateJobFlows({ JobFlowIds }) {
        failing("TerminateJobFlows");
        live(JobFlowIds[0]).State = "TERMINATED";
        states = ["WAITING", "TERMINATING"];
      },
      GetManagedScalingPolicy({ ClusterId }) {
        return { ManagedScalingPolicy: live(ClusterId).policy };
      },
      PutManagedScalingPolicy({ ClusterId, ManagedScalingPolicy }) {
        failing("PutManagedScalingPolicy");
        const { ComputeLimits } = ManagedScalingPolicy;
        live(ClusterId).policy = {
          ScalingStrategy: "DEFAULT",
          ...ManagedScalingPolicy,
          ComputeLimits: {
            MaximumOnDemandCapacityUnits: ComputeLimits.MaximumCapacityUnits,
            MaximumCoreCapacityUnits: ComputeLimits.MaximumCapacityUnits,
            ...ComputeLimits,
          },
        };
      },
      RemoveManagedScalingPolicy({ ClusterId }) {
        delete live(ClusterId).policy;
      },
      CreateSecurityConfiguration({ Name, SecurityConfiguration }) {
        configurations[Name] = SecurityConfiguration;
        failing("CreateSecurityConfiguration");
      },
      ListSecurityConfigurations: ({ Marker }) =>
        Marker
          ? {
              SecurityConfigurations: Object.keys(configurations).map(
                (Name) => ({ Name }),
              ),
            }
          : { SecurityConfigurations: [], Marker: "2" },
      DeleteSecurityConfiguration({ Name }) {
        failing("DeleteSecurityConfiguration");
        delete configurations[Name];
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof EMRCluster>[1]
>["config"];
const base = {
  Name: "shop",
  ReleaseLabel: "emr-7.9.0",
  JobFlowRole: "nodes",
  ServiceRole: "emr",
  TerminationProtected: false,
  Applications: [{ Name: "Spark" }],
  Instances: {
    InstanceGroups: [
      { InstanceRole: "MASTER", InstanceType: "m7g.xlarge", InstanceCount: 1 },
      { InstanceRole: "CORE", InstanceType: "m7g.xlarge", InstanceCount: 2 },
    ],
    Ec2SubnetId: "subnet-1",
  },
} satisfies Config;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new EMRCluster("cluster", { config });
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it("starts a cluster that stays on, and then changes nothing", async () => {
  await deploy(base);
  expect(fake.takeWrites()).toEqual([
    [
      "RunJobFlow",
      {
        Name: "shop",
        ReleaseLabel: "emr-7.9.0",
        JobFlowRole: "nodes",
        ServiceRole: "emr",
        Applications: [{ Name: "Spark" }],
        Instances: {
          ...base.Instances,
          KeepJobFlowAliveWhenNoSteps: true,
          TerminationProtected: false,
        },
      },
    ],
  ]);
  await deploy(base);
  expect(calls()).toEqual([]);
  const [record] = await fake.runtime.state.values();
  expect(record!.output).toMatchObject({
    Id: "j-1",
    MasterPublicDnsName: "ec2-1.compute.amazonaws.com",
  });
});

it("changes only what differs", async () => {
  await deploy({ ...base, Tags: { a: "1", b: "1" } });
  calls();
  const config = {
    ...base,
    TerminationProtected: true,
    UnhealthyNodeReplacement: true,
    StepConcurrencyLevel: 4,
    Tags: { b: "1", c: "1" },
  };
  await deploy(config);
  expect(fake.takeWrites()).toEqual([
    [
      "SetTerminationProtection",
      { JobFlowIds: ["j-1"], TerminationProtected: true },
    ],
    [
      "SetUnhealthyNodeReplacement",
      { JobFlowIds: ["j-1"], UnhealthyNodeReplacement: true },
    ],
    ["ModifyCluster", { ClusterId: "j-1", StepConcurrencyLevel: 4 }],
    ["RemoveTags", { ResourceId: "j-1", TagKeys: ["a"] }],
    ["AddTags", { ResourceId: "j-1", Tags: [{ Key: "c", Value: "1" }] }],
  ]);
  await expect(
    deploy({ ...config, UnhealthyNodeReplacement: undefined }),
  ).rejects.toThrow("EMR keeps UnhealthyNodeReplacement");
});

it("turns protections on again that someone turned off", async () => {
  const config = { ...base, TerminationProtected: true };
  await deploy(config);
  calls();
  Object.assign(last(), { AutoTerminate: true, TerminationProtected: false });
  await deploy(config);
  expect(last()).toMatchObject({
    AutoTerminate: false,
    TerminationProtected: true,
  });
  expect(calls()).toEqual([
    "SetKeepJobFlowAliveWhenNoSteps",
    "SetTerminationProtection",
  ]);
});

it.each<Partial<Config>>([
  { ReleaseLabel: "emr-7.10.0" },
  { Name: "other" },
  {
    Instances: {
      ...base.Instances,
      InstanceGroups: [{ ...base.Instances.InstanceGroups[0]! }],
    },
  },
])("refuses a change that needs a new cluster: %#", async (edit) => {
  await deploy(base);
  calls();
  await expect(deploy({ ...base, ...edit })).rejects.toThrow(
    "only when it starts the cluster",
  );
  expect(calls()).toEqual([]);
});

it.each([
  { Configurations: [] },
  { Steps: [] },
  { KerberosAttributes: {} },
  {
    BootstrapActions: [
      {
        Name: "a",
        ScriptBootstrapAction: { Path: "s3://b/c", Args: ["token"] },
      },
    ],
  },
  { Applications: [{ Name: "Spark", AdditionalInfo: { password: "x" } }] },
])("takes nothing that can hold a secret: %#", async (extra) => {
  await expect(deploy({ ...base, ...extra } as Config)).rejects.toThrow();
  expect(calls()).toEqual([]);
});

it("doesn't start a second cluster after a lost answer", async () => {
  failures.RunJobFlow = [awsError("InternalServerError", "Oops", 500)];
  await expect(deploy(base)).rejects.toThrow();
  await expect(deploy(base)).rejects.toThrow("j-1 has the name shop");
  expect(calls()).toEqual(["RunJobFlow"]);
  await fake.destroy().catch(() => {});
  expect(last().State).toBe("WAITING");
});

it("says why a cluster didn't start, and then starts another", async () => {
  // Deploy reads STARTING and BOOTSTRAPPING, and then gets a server error.
  failures.DescribeCluster = [
    undefined,
    undefined,
    awsError("InternalServerException", "Oops", 500),
  ];
  const deployed = deploy(base);
  while (clusters.length === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  Object.assign(last(), {
    State: "TERMINATED_WITH_ERRORS",
    StateChangeReason: { Code: "VALIDATION_ERROR", Message: "No such subnet" },
  });
  await expect(deployed).rejects.toThrow("VALIDATION_ERROR: No such subnet");
  expect(failures.DescribeCluster).toEqual([]);
  await deploy(base);
  expect(clusters.map(({ State }) => State)).toEqual([
    "TERMINATED_WITH_ERRORS",
    "WAITING",
  ]);
});

it("starts a cluster again that EMR no longer knows, but not after another error", async () => {
  await deploy(base);
  failures.DescribeCluster = [invalid("Something else is wrong.")];
  await expect(deploy(base)).rejects.toThrow("Something else is wrong.");
  expect(clusters).toHaveLength(1);
  clusters = [];
  await deploy(base);
  expect(clusters).toHaveLength(1);
});

it("doesn't terminate a protected cluster", async () => {
  await deploy({ ...base, TerminationProtected: true });
  calls();
  await expect(fake.destroy()).rejects.toThrow(
    "Set TerminationProtected to false",
  );
  expect(calls()).toEqual([]);
  await deploy(base);
  calls();
  await fake.destroy();
  expect(calls()).toEqual(["TerminateJobFlows"]);
  expect(last().State).toBe("TERMINATED");
});

const limits = {
  UnitType: "Instances" as const,
  MinimumCapacityUnits: 2,
  MaximumCapacityUnits: 10,
};
type PolicyConfig = Omit<
  NonNullable<
    ConstructorParameters<typeof EMRManagedScalingPolicy>[1]
  >["config"],
  "ClusterId"
>;
const deployPolicy = (config: PolicyConfig = { ComputeLimits: limits }) =>
  fake.deploy(() => {
    const cluster = new EMRCluster("cluster", { config: base });
    new EMRManagedScalingPolicy("scaling", {
      config: { ClusterId: cluster.outputRef("Id"), ...config },
    });
  });

it("sets a scaling policy, and repairs it", async () => {
  await deployPolicy();
  expect(calls()).toEqual(["RunJobFlow", "PutManagedScalingPolicy"]);
  await deployPolicy();
  expect(calls()).toEqual([]);

  last().policy.ComputeLimits.MaximumOnDemandCapacityUnits = 1;
  await deployPolicy();
  expect(last().policy.ComputeLimits.MaximumOnDemandCapacityUnits).toBe(10);

  const advanced = {
    ComputeLimits: { ...limits, MaximumCapacityUnits: 20 },
    ScalingStrategy: "ADVANCED" as const,
    UtilizationPerformanceIndex: 50,
  };
  await deployPolicy(advanced);
  expect(last().policy).toMatchObject(advanced);
  last().policy = { ComputeLimits: advanced.ComputeLimits };
  await deployPolicy(advanced);
  expect(last().policy).toMatchObject(advanced);
  await expect(
    deployPolicy({ ...advanced, UtilizationPerformanceIndex: undefined }),
  ).rejects.toThrow("how to remove UtilizationPerformanceIndex");
  await expect(
    deployPolicy({ ...advanced, ScalingStrategy: undefined }),
  ).rejects.toThrow("how to remove ScalingStrategy");

  await fake.destroy();
  expect(last()).toMatchObject({ State: "TERMINATED" });
  expect(last().policy).toBeUndefined();
});

it("keeps the scaling strategy that someone else has set", async () => {
  await deployPolicy();
  const theirs = {
    ScalingStrategy: "ADVANCED",
    UtilizationPerformanceIndex: 9,
  };
  Object.assign(last().policy, theirs);
  const ComputeLimits = { ...limits, MaximumCapacityUnits: 20 };
  await deployPolicy({ ComputeLimits });
  expect(last().policy).toMatchObject(theirs);
  await deployPolicy({ ComputeLimits, ScalingStrategy: "DEFAULT" });
  expect(last().policy.UtilizationPerformanceIndex).toBeUndefined();
});

it("doesn't replace a scaling policy that someone else set", async () => {
  await deploy(base);
  last().policy = { ComputeLimits: { ...limits, MaximumCapacityUnits: 3 } };
  await expect(deployPolicy()).rejects.toThrow(
    "already has a managed scaling policy",
  );
  await fake.destroy();
  expect(last().policy.ComputeLimits.MaximumCapacityUnits).toBe(3);
});

// An untested resource is never replaced, and the policy has another cluster.
it("sets the policy of a cluster that it started again only after the old policy is removed", async () => {
  await deployPolicy();
  last().State = "TERMINATED";
  await expect(deployPolicy()).rejects.toThrow("Cannot replace");
  expect(last().policy).toBeUndefined();
  await deploy(base);
  await deployPolicy();
  expect(clusters).toHaveLength(2);
  expect(last().policy.ComputeLimits.MaximumCapacityUnits).toBe(10);
});

it("destroys the policy of a cluster that has terminated", async () => {
  await deployPolicy();
  calls();
  last().State = "TERMINATED";
  await fake.destroy();
  expect(calls()).toEqual([]);
});

const security = {
  InstanceMetadataServiceConfiguration: {
    MinimumInstanceMetadataServiceVersion: 2 as const,
    HttpPutResponseHopLimit: 1,
  },
};
const deploySecurity = (SecurityConfiguration: object = security) =>
  fake.deploy(() => {
    new EMRSecurityConfiguration("security", {
      config: { Name: "shop", SecurityConfiguration },
    });
  });

it("creates a security configuration once, and deletes it", async () => {
  await deploySecurity();
  expect(JSON.parse(configurations.shop!)).toEqual(security);
  calls();
  await deploySecurity();
  expect(calls()).toEqual([]);
  await expect(
    deploySecurity({
      InstanceMetadataServiceConfiguration: {
        ...security.InstanceMetadataServiceConfiguration,
        HttpPutResponseHopLimit: 2,
      },
    }),
  ).rejects.toThrow();
  expect(calls()).toEqual([]);

  failures.DeleteSecurityConfiguration = [invalid("It is in use.")];
  await expect(fake.destroy()).rejects.toThrow("It is in use.");
  await fake.destroy();
  expect(configurations).toEqual({});
});

it("creates a security configuration again that someone deleted", async () => {
  await deploySecurity();
  configurations = {};
  await deploySecurity();
  expect(configurations.shop).toBeDefined();
});

it("doesn't take over a security configuration", async () => {
  configurations.shop = "{}";
  await expect(deploySecurity()).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  configurations = {};
  failures.CreateSecurityConfiguration = [
    awsError("InternalServerException", "Oops", 500),
  ];
  await expect(deploySecurity()).rejects.toThrow();
  await fake.destroy().catch(() => {});
  expect(configurations.shop).toBeDefined();
});

it("refuses a member that it doesn't know, which could be a secret", async () => {
  await expect(
    deploySecurity({ ...security, Password: "x" }),
  ).rejects.toThrow();
  expect(calls()).toEqual([]);
});
