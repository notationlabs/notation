import { createRequire } from "node:module";
import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { ECSGateway, ECSService } from "src/resources/ecs";

// These tests run whole deploys, because the engine decides what an
// interrupted operation repeats. The fake replaces the `send` of the SDK's
// client, so that the errors are matched as those of ECS are.
const require = createRequire(import.meta.url);
const { ECSClient } = createRequire(
  require.resolve("@notation/blueprints-aws-ecs"),
)("@aws-sdk/client-ecs");

const scope = { app: "shop", stage: "dev" };
const arnOf = (path: string) => `arn:aws:ecs:us-west-2:123456789012:${path}`;
const ClusterArn = arnOf("cluster/shop");
const ServiceArn = arnOf("service/shop/web");
const GatewayArn = arnOf("gateway/web");
const RoleArn = "arn:aws:iam::123456789012:role/ecs";

let answers: Record<string, (input: any) => unknown>;
let writes: [call: string, input: Record<string, any>][];
let runtime: NodeDurableRuntime;
let executions: number;

const refusal = (code: string, message = code) =>
  Object.assign(new Error(message), {
    name: code,
    $metadata: { httpStatusCode: 400 },
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  // Deploy checks the account with the built package, which shares this client.
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
    Account: "123456789012",
    Arn: "arn:aws:iam::123456789012:user/test",
  }));
  writes = [];
  executions = 0;
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  vi.spyOn(ECSClient.prototype, "send").mockImplementation((async (
    command: any,
  ) => {
    const call = command.constructor.name.replace(/Command$/, "");
    if (!/^(List|Describe)/.test(call)) writes.push([call, command.input]);
    return structuredClone(answers[call]!(command.input) ?? {});
  }) as any);
});

afterEach(() => {
  runtime.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy", declare: () => void) {
  const { resources } = await collectResourceGraph(declare, { scope });
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([ECSGateway, ECSService]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  const execution =
    workflowId === "deploy"
      ? runHoldingDeployment({ ...options, workflowId })
      : runHoldingDeployment({
          ...options,
          workflowId,
          params: { approval: "all" },
        });
  // Skips the waits between two polls.
  let settled = false;
  const done = execution.finally(() => (settled = true));
  done.catch(() => {});
  while (!settled) await vi.advanceTimersByTimeAsync(5_000);
  return done;
}

const calls = () => writes.map(([call]) => call);
const inputsOf = (call: string) =>
  writes.filter(([name]) => name === call).map(([, input]) => input);

describe("ECSService", () => {
  type Config = NonNullable<ConstructorParameters<typeof ECSService>[1]>;
  const deploy = (config: Partial<Config["config"]> = {}) =>
    run("deploy", () => {
      new ECSService("web", {
        config: { ClusterArn, ServiceName: "web", DesiredCount: 0, ...config },
      } as Config);
    });

  // What ECS stores. Like the real one, a read returns none of the settings
  // in `hidden`, except for those that it returns with each deployment.
  let service: Record<string, any> | undefined;
  const hidden = [
    "serviceConnectConfiguration",
    "volumeConfigurations",
    "vpcLatticeConfigurations",
    "monitoring",
  ];

  beforeEach(() => {
    service = undefined;
    answers = {
      CreateService({ cluster, tags = [], ...input }) {
        if (service) {
          throw refusal(
            "InvalidParameterException",
            "Creation of service was not idempotent.",
          );
        }
        service = {
          loadBalancers: [],
          serviceRegistries: [],
          placementConstraints: [],
          ...input,
          tags,
          serviceArn: ServiceArn,
          status: "ACTIVE",
        };
        return { service };
      },
      DescribeServices() {
        if (!service) return { failures: [{ reason: "MISSING" }] };
        const visible = Object.entries(service).filter(
          ([name]) => !hidden.includes(name),
        );
        const { volumeConfigurations, vpcLatticeConfigurations } = service;
        const deployments = [
          { status: "PRIMARY", volumeConfigurations, vpcLatticeConfigurations },
        ];
        return { services: [{ deployments, ...Object.fromEntries(visible) }] };
      },
      UpdateService({ cluster, service: _, ...input }) {
        const sent = Object.entries(input).filter(([, value]) => value != null);
        Object.assign(service!, Object.fromEntries(sent));
        return { service };
      },
      DeleteService() {
        service = undefined;
      },
    };
  });

  const settings = {
    ServiceConnectConfiguration: {
      enabled: true,
      namespace: "shop",
      services: [{ portName: "web", clientAliases: [{ port: 80 }] }],
    },
    VolumeConfigurations: [
      {
        name: "data",
        managedEBSVolume: { roleArn: RoleArn, sizeInGiB: 20 },
      },
    ],
    VpcLatticeConfigurations: [
      { roleArn: RoleArn, targetGroupArn: "arn:group", portName: "web" },
    ],
    Monitoring: {
      metricConfigurations: [
        { metricNames: ["CPUUtilization"], resolutionSeconds: 20 },
      ],
    },
  };
  const sent = {
    serviceConnectConfiguration: settings.ServiceConnectConfiguration,
    volumeConfigurations: settings.VolumeConfigurations,
    vpcLatticeConfigurations: settings.VpcLatticeConfigurations,
    monitoring: settings.Monitoring,
  };

  it("creates the settings that ECS never returns, without a later change", async () => {
    await deploy(settings);
    expect(writes).toEqual([["CreateService", expect.objectContaining(sent)]]);
    writes = [];
    await deploy(settings);
    expect(writes).toEqual([]);
  });

  it("doesn't send a setting that could start a deployment unless it changed", async () => {
    await deploy(settings);
    writes = [];
    await deploy({ ...settings, DesiredCount: 1 });
    const [scaled] = inputsOf("UpdateService");
    expect(scaled).toMatchObject({
      desiredCount: 1,
      monitoring: sent.monitoring,
    });
    for (const name of hidden.slice(0, 3))
      expect(scaled).not.toHaveProperty(name);

    writes = [];
    const ServiceConnectConfiguration = { enabled: false };
    await deploy({ ...settings, DesiredCount: 1, ServiceConnectConfiguration });
    const [disabled] = inputsOf("UpdateService");
    expect(disabled).toMatchObject({
      serviceConnectConfiguration: { enabled: false },
    });
    expect(disabled).not.toHaveProperty("volumeConfigurations");
    expect(disabled).not.toHaveProperty("vpcLatticeConfigurations");
  });

  it("keeps the settings that someone else has made", async () => {
    const outside = {
      enableExecuteCommand: true,
      enableECSManagedTags: true,
      propagateTags: "SERVICE",
      healthCheckGracePeriodSeconds: 30,
    };
    await deploy();
    Object.assign(service!, outside);
    await deploy({ DesiredCount: 1 });
    expect(service).toMatchObject({ desiredCount: 1, ...outside });
  });

  it("doesn't keep a grace period without a load balancer", async () => {
    const LoadBalancers = [
      { targetGroupArn: "arn:group", containerName: "web", containerPort: 80 },
    ];
    await deploy({ LoadBalancers });
    service!.healthCheckGracePeriodSeconds = 30;
    await deploy();
    expect(service!.healthCheckGracePeriodSeconds).toBe(0);
  });

  it("resets a setting that the last deploy had", async () => {
    await deploy({ EnableExecuteCommand: true, PropagateTags: "SERVICE" });
    await deploy();
    expect(service).toMatchObject({
      enableExecuteCommand: false,
      propagateTags: "NONE",
    });
  });

  it("sends a setting again after an update with an unknown outcome", async () => {
    await deploy(settings);
    const update = answers.UpdateService!;
    answers.UpdateService = () => {
      throw refusal("InvalidParameterException", "The role is not valid.");
    };
    const larger = [
      {
        name: "data",
        managedEBSVolume: { roleArn: RoleArn, sizeInGiB: 50 },
      },
    ];
    const changed = { ...settings, VolumeConfigurations: larger };
    await expect(deploy(changed)).rejects.toThrow("The role is not valid");

    answers.UpdateService = update;
    writes = [];
    await deploy(changed);
    expect(inputsOf("UpdateService")).toEqual([
      expect.objectContaining({ volumeConfigurations: larger }),
    ]);
    expect(service!.volumeConfigurations).toEqual(larger);
  });

  it.each([
    ["ServiceConnectConfiguration", "Set enabled to false"],
    ["VolumeConfigurations", "It isn't known how ECS removes"],
    ["VpcLatticeConfigurations", "It isn't known how ECS removes"],
    ["Monitoring", "Set resolutionSeconds to 60"],
    ["DesiredCount", "ECS keeps the last DesiredCount"],
  ])("refuses to remove %s", async (name, message) => {
    await deploy(settings);
    writes = [];
    await expect(deploy({ ...settings, [name]: undefined })).rejects.toThrow(
      message,
    );
    expect(writes).toEqual([]);
  });

  describe.each([
    ["VolumeConfigurations", "volumeConfigurations"],
    ["VpcLatticeConfigurations", "vpcLatticeConfigurations"],
  ] as const)("%s that only a failed update had", (name, field) => {
    const added = { [name]: settings[name] };

    it("can be removed if ECS refused the update", async () => {
      await deploy();
      const update = answers.UpdateService!;
      answers.UpdateService = () => {
        throw refusal("InvalidParameterException", "The role is not valid.");
      };
      await expect(deploy(added)).rejects.toThrow("The role is not valid");

      answers.UpdateService = update;
      writes = [];
      await deploy({ DesiredCount: 1 });
      const [input, ...others] = inputsOf("UpdateService");
      expect(others).toEqual([]);
      expect(input).toMatchObject({ desiredCount: 1 });
      expect(input![field]).toBeUndefined();

      writes = [];
      await deploy({ DesiredCount: 1 });
      expect(writes).toEqual([]);
    });

    it("can't be removed if ECS applied the update", async () => {
      await deploy();
      const update = answers.UpdateService!;
      answers.UpdateService = (input) => {
        update(input);
        throw new Error("The answer was lost.");
      };
      await expect(deploy(added)).rejects.toThrow("The answer was lost");

      answers.UpdateService = update;
      writes = [];
      await expect(deploy()).rejects.toThrow("It isn't known how ECS removes");
      expect(writes).toEqual([]);

      await deploy(added);
      expect(service![field]).toEqual(settings[name]);
    });

    it("can't be removed if ECS returns no deployment", async () => {
      await deploy();
      const update = answers.UpdateService!;
      answers.UpdateService = () => {
        throw refusal("InvalidParameterException", "The role is not valid.");
      };
      await expect(deploy(added)).rejects.toThrow("The role is not valid");

      answers.UpdateService = update;
      service!.deployments = [];
      writes = [];
      await expect(deploy()).rejects.toThrow("It isn't known how ECS removes");
      expect(writes).toEqual([]);
    });
  });

  it.each(["VolumeConfigurations", "VpcLatticeConfigurations"])(
    "refuses an empty list of %s",
    async (name) => {
      await expect(deploy({ [name]: [] })).rejects.toThrow("It isn't known");
      expect(writes).toEqual([]);
    },
  );

  it("refuses a log option that can be a secret, without its value", async () => {
    const withOptions = (logDriver: string, options: object) =>
      deploy({
        ServiceConnectConfiguration: {
          enabled: true,
          logConfiguration: { logDriver, options },
        } as any,
      });
    const error = await withOptions("splunk", {
      "splunk-token": "hunter2",
    }).catch((error) => error);
    expect(String(error)).toContain("splunk-token");
    expect(String(error)).not.toContain("hunter2");
    expect(JSON.stringify(await runtime.state.values())).not.toContain(
      "hunter2",
    );
    expect(writes).toEqual([]);

    await withOptions("awslogs", { "awslogs-group": "web" });
    expect(calls()).toEqual(["CreateService"]);
  });

  it("refuses a change that would replace the service", async () => {
    await deploy(settings);
    writes = [];
    await expect(deploy({ ...settings, ServiceName: "api" })).rejects.toThrow(
      "would delete its running tasks",
    );
    expect(writes).toEqual([]);
  });

  it("doesn't take over or delete a service that has the name", async () => {
    service = { serviceArn: ServiceArn, status: "ACTIVE" };
    await expect(deploy(settings)).rejects.toThrow("not idempotent");
    await run("destroy", () => {});
    expect(calls()).toEqual(["CreateService"]);
  });
});

describe("ECSGateway", () => {
  type Config = NonNullable<ConstructorParameters<typeof ECSGateway>[1]>;
  const deploy = (config: Partial<Config["config"]> = {}) =>
    run("deploy", () => {
      new ECSGateway("web", {
        config: {
          GatewayName: "web",
          InfrastructureRoleArn: RoleArn,
          Configuration: { hostSharedAlb: {} },
          ...config,
        },
      } as Config);
    });

  let gateway: Record<string, any> | undefined;

  beforeEach(() => {
    gateway = undefined;
    const stored = (input: Record<string, any>) => ({
      infrastructureRoleArn: input.infrastructureRoleArn,
      deletionProtection: input.deletionProtection ?? true,
      propagateTags: input.propagateTags ?? "GATEWAY",
    });
    // ECS fills in its defaults, and an update can't send the fixed settings.
    const withDefaults = (alb: Record<string, any>, fixed: object) => ({
      hostSharedAlb: {
        maxAlbCount: 10,
        httpDesync: "defensive",
        currentAlbCount: 0,
        port: 443,
        protocol: "HTTPS",
        ...fixed,
        ...alb,
      },
    });
    answers = {
      ListGateways: () => ({ gateways: gateway ? [gateway] : [] }),
      CreateGateway(input) {
        const alb = input.configuration.hostSharedAlb;
        gateway = {
          ...stored(input),
          name: input.name,
          gatewayArn: GatewayArn,
          status: "ACTIVE",
          tags: input.tags ?? [],
          configuration: withDefaults(alb, {
            scheme: alb.scheme ?? "internet-facing",
          }),
        };
        return gateway;
      },
      DescribeGateway() {
        if (!gateway) throw refusal("GatewayNotFoundException");
        return { gateway };
      },
      UpdateGateway(input) {
        const { scheme, networkConfiguration = {} } =
          gateway!.configuration.hostSharedAlb;
        const alb = input.configuration.hostSharedAlb;
        const { subnets, ipAddressType } = networkConfiguration;
        gateway = {
          ...gateway,
          ...stored(input),
          status: "UPDATE_COMPLETE",
          configuration: withDefaults(
            {
              ...alb,
              networkConfiguration: {
                subnets,
                ipAddressType,
                ...alb.networkConfiguration,
              },
            },
            { scheme },
          ),
        };
        return gateway;
      },
      DeleteGateway() {
        gateway = undefined;
      },
    };
  });

  const network = {
    Scheme: "internal" as const,
    Subnets: ["subnet-1", "subnet-2"],
    IpAddressType: "ipv4" as const,
  };

  it("creates a private gateway, and then finds no change", async () => {
    await deploy({
      ...network,
      Configuration: {
        hostSharedAlb: {
          networkConfiguration: { inboundSecurityGroup: "sg-1" },
        },
      },
    });
    expect(inputsOf("CreateGateway")).toEqual([
      expect.objectContaining({
        configuration: {
          hostSharedAlb: {
            scheme: "internal",
            networkConfiguration: {
              inboundSecurityGroup: "sg-1",
              subnets: ["subnet-1", "subnet-2"],
              ipAddressType: "ipv4",
            },
          },
        },
      }),
    ]);

    // The settings that ECS added aren't drift.
    writes = [];
    await deploy({
      ...network,
      Configuration: {
        hostSharedAlb: {
          networkConfiguration: { inboundSecurityGroup: "sg-1" },
        },
      },
    });
    expect(writes).toEqual([]);
  });

  it("finds no change without a security group", async () => {
    await deploy(network);
    writes = [];
    await deploy(network);
    expect(writes).toEqual([]);
  });

  it("updates without the settings that only the create takes", async () => {
    await deploy(network);
    writes = [];
    const hostSharedAlb = { maxAlbCount: 2 };
    await deploy({ ...network, Configuration: { hostSharedAlb } });
    expect(inputsOf("UpdateGateway")).toEqual([
      expect.objectContaining({
        infrastructureRoleArn: RoleArn,
        configuration: { hostSharedAlb },
      }),
    ]);
  });

  it("repairs a default that someone changed", async () => {
    await deploy();
    gateway!.configuration.hostSharedAlb.httpDesync = "monitor";
    writes = [];
    await deploy();
    expect(calls()).toEqual(["UpdateGateway"]);
    expect(gateway!.configuration.hostSharedAlb.httpDesync).toBe("defensive");
  });

  it.each([
    ["Scheme", { Scheme: "internet-facing" as const }],
    ["Subnets", { Subnets: ["subnet-3"] }],
    ["IpAddressType", { IpAddressType: "dualstack" as const }],
  ])("refuses a change of %s", async (_name, change) => {
    await deploy(network);
    writes = [];
    await expect(deploy({ ...network, ...change })).rejects.toThrow(
      "Cannot replace an untested resource",
    );
    expect(writes).toEqual([]);
  });

  it.each(["scheme", "port", "protocol"])(
    "refuses %s inside the configuration",
    async (name) => {
      const hostSharedAlb = { [name]: "internal" };
      await expect(
        deploy({ Configuration: { hostSharedAlb } as any }),
      ).rejects.toThrow(name);
      expect(writes).toEqual([]);
    },
  );

  it("says which load balancer failed, and updates again", async () => {
    await deploy();
    const update = answers.UpdateGateway!;
    answers.UpdateGateway = (input) => {
      update(input);
      gateway!.status = "UPDATE_FAILED";
      gateway!.failures = [
        {
          arn: "arn:alb",
          errors: [
            {
              operation: "elasticloadbalancing:ModifyLoadBalancerAttributes",
              code: "AccessDenied",
              message: "No permission.",
            },
          ],
        },
      ];
    };
    const Configuration = { hostSharedAlb: { maxAlbCount: 2 } };
    await expect(deploy({ Configuration })).rejects.toThrow(
      "elasticloadbalancing:ModifyLoadBalancerAttributes of arn:alb failed with AccessDenied: No permission.",
    );
    answers.UpdateGateway = update;
    writes = [];
    await deploy({ Configuration });
    expect(calls()).toEqual(["UpdateGateway"]);
  });

  it("doesn't take over or delete a gateway that has the name", async () => {
    gateway = { name: "web", gatewayArn: GatewayArn };
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await run("destroy", () => {});
    expect(writes).toEqual([]);
  });
});
