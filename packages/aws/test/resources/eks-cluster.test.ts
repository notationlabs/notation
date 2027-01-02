import { afterEach, beforeEach, expect, it } from "vitest";
import { EKSCluster } from "src/resources/eks";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const name = "shop";
const keyArn = "arn:aws:kms:us-west-2:123456789012:key/1";

let cluster: Record<string, any> | undefined;
/** The states that the next reads return before `status`. */
let states: string[];
/** The results of the next updates. Others are successful. */
let results: object[];
let failures: Record<string, Error[]>;
let running: { id: string; reads: number; result: any } | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  if (!cluster) throw awsError("ResourceNotFoundException", "", 404);
  return cluster;
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
let updateCount = 0;
/** How many reads an update takes. */
let updateReads: number;
/** Starts an update. */
const change = (call: string, apply: (input: any) => void) => (input: any) => {
  failing(call);
  if (running) throw awsError("ResourceInUseException", "Busy", 409);
  const result: any = results.shift() ?? { status: "Successful" };
  if (result.status === "Successful") apply(input);
  running = { id: `update-${++updateCount}`, reads: 0, result };
  return { update: { id: running.id, status: "InProgress" } };
};

beforeEach(() => {
  cluster = undefined;
  states = [];
  results = [];
  failures = {};
  running = undefined;
  updateReads = 2;
  fake = fakeDeploys(sdkClient("eks", "EKSClient"), [EKSCluster], {
    CreateCluster({ clientRequestToken: _, ...settings }) {
      cluster = { ...settings, status: "ACTIVE" };
      states = ["CREATING", "CREATING"];
      failing("CreateCluster");
    },
    DescribeCluster() {
      const target = live();
      const status = states.shift() ?? target.status;
      if (status === "GONE") {
        cluster = undefined;
        live();
      }
      return {
        cluster: {
          ...target,
          status,
          arn: `arn:aws:eks:us-west-2:123456789012:cluster/${name}`,
          endpoint: "https://shop.eks.amazonaws.com",
          certificateAuthority: { data: "Q0E=" },
          identity: { oidc: { issuer: "https://oidc.eks/1" } },
          resourcesVpcConfig: {
            endpointPublicAccess: true,
            endpointPrivateAccess: false,
            publicAccessCidrs: ["0.0.0.0/0"],
            securityGroupIds: [],
            ...target.resourcesVpcConfig,
            clusterSecurityGroupId: "sg-eks",
            vpcId: "vpc-1",
          },
        },
      };
    },
    UpdateClusterConfig: change(
      "UpdateClusterConfig",
      ({ name: _name, clientRequestToken: _, resourcesVpcConfig, ...rest }) => {
        const target = live();
        Object.assign(target, rest);
        Object.assign(target.resourcesVpcConfig, resourcesVpcConfig);
      },
    ),
    UpdateClusterVersion: change("UpdateClusterVersion", ({ version }) => {
      live().version = version;
    }),
    AssociateEncryptionConfig: change(
      "AssociateEncryptionConfig",
      ({ encryptionConfig }) => {
        live().encryptionConfig = encryptionConfig;
      },
    ),
    DescribeUpdate({ updateId }) {
      // EKS reports the cluster as active during and after a failed update.
      expect(updateId).toBe(running?.id);
      const { id, result } = running!;
      if (++running!.reads < updateReads)
        return { update: { id, status: "InProgress" } };
      running = undefined;
      return { update: { id, ...result } };
    },
    TagResource({ tags }) {
      live().tags = { ...live().tags, ...tags };
    },
    UntagResource({ tagKeys }) {
      for (const key of tagKeys) delete live().tags[key];
    },
    DeleteCluster() {
      live();
      failing("DeleteCluster");
      states = ["ACTIVE", "DELETING", "DELETING", "GONE"];
    },
  });
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof EKSCluster>[1]
>["config"];
const base = {
  Name: name,
  Version: "1.33",
  RoleArn: "arn:aws:iam::123456789012:role/eks",
  ResourcesVpcConfig: { subnetIds: ["subnet-1", "subnet-2"] },
  DeletionProtection: false,
} satisfies Config;
const full = {
  ...base,
  ResourcesVpcConfig: {
    ...base.ResourcesVpcConfig,
    securityGroupIds: ["sg-1"],
    endpointPrivateAccess: true,
  },
  KubernetesNetworkConfig: {
    serviceIpv4Cidr: "10.100.0.0/16",
    elasticLoadBalancing: { enabled: true },
  },
  EnabledLogTypes: ["api", "audit"],
  EncryptionConfig: [{ resources: ["secrets"], provider: { keyArn } }],
  AccessConfig: {
    authenticationMode: "API_AND_CONFIG_MAP",
    bootstrapClusterCreatorAdminPermissions: false,
  },
  ComputeConfig: {
    enabled: true,
    nodePools: ["general-purpose", "system"],
    nodeRoleArn: "arn:aws:iam::123456789012:role/nodes",
  },
  StorageConfig: { blockStorage: { enabled: true } },
  KubeApiServerConfig: { eventTtl: "1h" },
  Tags: { team: "shop" },
} satisfies Config;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new EKSCluster("cluster", { config });
  });
/** The calls, without the token that the SDK adds. */
const writes = () =>
  fake
    .takeWrites()
    .map(([call, { clientRequestToken: _, name: _name, ...input }]) => [
      call,
      input,
    ]);

it.each([
  ["few", base],
  ["many", full],
])(
  "creates a cluster with %s settings, and then changes nothing",
  async (_, config) => {
    await deploy(config);
    expect(writes().map(([call]) => call)).toEqual(["CreateCluster"]);
    await deploy(config);
    expect(writes()).toEqual([]);
    const [record] = await fake.runtime.state.values();
    expect(record!.output).toMatchObject({
      CertificateAuthorityData: "Q0E=",
      ClusterSecurityGroupId: "sg-eks",
      OidcIssuer: "https://oidc.eks/1",
      VpcId: "vpc-1",
    });
  },
);

it("makes one update for each kind of change, one after the other", async () => {
  updateReads = 1;
  await deploy(base);
  writes();
  await deploy({
    ...full,
    Version: "1.34",
    DeletionProtection: true,
    // Used only by a create, so they can't be added later.
    KubernetesNetworkConfig: { elasticLoadBalancing: { enabled: true } },
    AccessConfig: { authenticationMode: "API_AND_CONFIG_MAP" },
  });
  expect(writes()).toEqual([
    ["UpdateClusterConfig", { deletionProtection: true }],
    [
      "UpdateClusterConfig",
      { accessConfig: { authenticationMode: "API_AND_CONFIG_MAP" } },
    ],
    [
      "UpdateClusterConfig",
      {
        resourcesVpcConfig: {
          endpointPublicAccess: true,
          endpointPrivateAccess: true,
          publicAccessCidrs: ["0.0.0.0/0"],
        },
      },
    ],
    [
      "UpdateClusterConfig",
      {
        resourcesVpcConfig: {
          subnetIds: ["subnet-1", "subnet-2"],
          securityGroupIds: ["sg-1"],
        },
      },
    ],
    [
      "UpdateClusterConfig",
      {
        logging: {
          clusterLogging: [
            { types: ["api", "audit"], enabled: true },
            {
              types: ["authenticator", "controllerManager", "scheduler"],
              enabled: false,
            },
          ],
        },
      },
    ],
    [
      "UpdateClusterConfig",
      {
        computeConfig: full.ComputeConfig,
        storageConfig: full.StorageConfig,
        kubernetesNetworkConfig: { elasticLoadBalancing: { enabled: true } },
      },
    ],
    ["UpdateClusterConfig", { kubeApiServerConfig: { eventTtl: "1h" } }],
    [
      "AssociateEncryptionConfig",
      { clusterName: name, encryptionConfig: full.EncryptionConfig },
    ],
    ["UpdateClusterVersion", { version: "1.34" }],
    ["TagResource", expect.objectContaining({ tags: { team: "shop" } })],
  ]);
}, 20_000);

it("repairs the public access that someone opened", async () => {
  const config = {
    ...base,
    ResourcesVpcConfig: {
      ...base.ResourcesVpcConfig,
      publicAccessCidrs: ["203.0.113.0/24"],
    },
  };
  await deploy(config);
  cluster!.resourcesVpcConfig.publicAccessCidrs = ["0.0.0.0/0"];
  await deploy(config);
  expect(cluster!.resourcesVpcConfig.publicAccessCidrs).toEqual([
    "203.0.113.0/24",
  ]);
});

it("reports the errors of an update that failed, and tries it again", async () => {
  await deploy(base);
  writes();
  results = [
    {
      status: "Failed",
      type: "VersionUpdate",
      errors: [{ errorCode: "IpNotAvailable", errorMessage: "No free IPs" }],
    },
  ];
  const config = { ...base, Version: "1.34" };
  await expect(deploy(config)).rejects.toThrow(
    /VersionUpdate.*IpNotAvailable: No free IPs/,
  );
  await deploy(config);
  expect(cluster!.version).toBe("1.34");
  expect(writes()).toHaveLength(2);
});

it("waits while another update runs", async () => {
  await deploy(base);
  failures.UpdateClusterVersion = [
    awsError("ResourceInUseException", "Busy", 409),
    awsError("ServerException", "Oops", 500),
  ];
  await deploy({ ...base, Version: "1.34" });
  expect(cluster!.version).toBe("1.34");
});

it("upgrades one minor version at a time, and never goes back", async () => {
  await deploy(base);
  writes();
  await expect(deploy({ ...base, Version: "1.35" })).rejects.toThrow(
    "deploy 1.34 first",
  );
  // EKS or someone else upgraded the cluster.
  cluster!.version = "1.34";
  await deploy(base);
  await expect(deploy({ ...base, Version: "1.32" })).rejects.toThrow(
    "Set Version to 1.34",
  );
  await deploy({ ...base, Version: "1.34" });
  expect(writes()).toEqual([]);
});

it.each<[Partial<Config>, string]>([
  [{ RoleArn: "arn:aws:iam::123456789012:role/other" }, "uses RoleArn only"],
  [
    {
      KubernetesNetworkConfig: {
        ...full.KubernetesNetworkConfig,
        serviceIpv4Cidr: "10.0.0.0/16",
      },
    },
    "uses KubernetesNetworkConfig.serviceIpv4Cidr only",
  ],
  [
    { ResourcesVpcConfig: base.ResourcesVpcConfig },
    "Set ResourcesVpcConfig.endpointPrivateAccess to the value",
  ],
  [{ EncryptionConfig: [] }, "can't change or remove the KMS key"],
  [
    {
      AccessConfig: { ...full.AccessConfig, authenticationMode: "CONFIG_MAP" },
    },
    "back to CONFIG_MAP",
  ],
  [
    { ComputeConfig: { ...full.ComputeConfig, enabled: false } },
    "doesn't turn off ComputeConfig",
  ],
  [
    { ComputeConfig: { ...full.ComputeConfig, nodePools: ["system"] } },
    "doesn't remove the node pools general-purpose",
  ],
  [
    { ComputeConfig: { ...full.ComputeConfig, nodeRoleArn: "other" } },
    "can't change nodeRoleArn",
  ],
])(
  "refuses a change that can't be made in place: %#",
  async (edit, message) => {
    await deploy(full);
    writes();
    await expect(deploy({ ...full, ...edit })).rejects.toThrow(message);
    expect(writes()).toEqual([]);
  },
);

it("doesn't take over a cluster", async () => {
  cluster = { name, status: "ACTIVE", resourcesVpcConfig: {} };
  await expect(deploy(base)).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(cluster).toBeDefined();
  expect(writes()).toEqual([]);

  // Someone else creates it between the read and the create.
  cluster = undefined;
  failures.CreateCluster = [awsError("ResourceInUseException", "Exists", 409)];
  await expect(deploy(base)).rejects.toThrow("Exists");
  await fake.destroy().catch(() => {});
  expect(cluster).toBeDefined();
  expect(writes().map(([call]) => call)).toEqual(["CreateCluster"]);
});

it("doesn't delete a cluster with deletion protection or nodes", async () => {
  await deploy({ ...base, DeletionProtection: true });
  writes();
  await expect(fake.destroy()).rejects.toThrow(
    "Set DeletionProtection to false",
  );
  expect(writes()).toEqual([]);

  await deploy(base);
  writes();
  failures.DeleteCluster = [
    awsError("ResourceInUseException", "Cluster has nodegroups.", 409),
  ];
  await expect(fake.destroy()).rejects.toThrow(
    /has nodegroups.*Delete its node groups/,
  );
  await fake.destroy();
  expect(cluster).toBeUndefined();
  expect(writes().map(([call]) => call)).toEqual([
    "DeleteCluster",
    "DeleteCluster",
  ]);
});

it("reports a cluster that failed, and can delete it", async () => {
  const deployed = deploy(base);
  while (!cluster) await new Promise((resolve) => setImmediate(resolve));
  cluster.status = "FAILED";
  cluster.health = {
    issues: [{ code: "IamRoleNotFound", message: "No role" }],
  };
  await expect(deployed).rejects.toThrow(/FAILED.*IamRoleNotFound: No role/);
  await fake.destroy();
  expect(cluster).toBeUndefined();
});
