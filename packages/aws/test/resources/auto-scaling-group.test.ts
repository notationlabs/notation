import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import {
  AwsError,
  AwsNetworkError,
} from "@notation/blueprints-aws-auto-scaling";
import { AutoScalingGroup } from "src/resources/auto-scaling";

const calls: [name: string, input: any][] = [];
let answers: Record<string, (input: any) => unknown>;

vi.mock("src/resources/auto-scaling/client", () => ({
  autoScalingClient: () =>
    new Proxy(
      {},
      {
        get: (_, name: string) => async (input: unknown) => {
          calls.push([name, input]);
          return answers[name]?.(input) ?? {};
        },
      },
    ),
}));

function failure(code: string, kind: any, status = 400) {
  const details = { code, status };
  return new AwsError({
    service: "autoscaling",
    call: "Test",
    message: code,
    ...details,
    matched: { kind, ...details },
  });
}

const fails = (error: unknown) => () => {
  throw error;
};
const names = () => calls.map(([name]) => name);
const inputsOf = (name: string) =>
  calls.filter(([call]) => call === name).map(([, input]) => input);
const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error) => error,
  );

const key = { AutoScalingGroupName: "web" };
const config = {
  ...key,
  LaunchTemplate: { LaunchTemplateId: "lt-1", Version: "1" },
  SubnetIds: ["subnet-1", "subnet-2"],
  MinSize: 1,
  MaxSize: 3,
};
const mixed = {
  LaunchTemplate: {
    LaunchTemplateSpecification: { LaunchTemplateId: "lt-1" },
    Overrides: [{ InstanceType: "t3.micro" }, { InstanceType: "t3a.micro" }],
  },
  InstancesDistribution: {
    OnDemandBaseCapacity: 1,
    SpotAllocationStrategy: "capacity-optimized",
  },
};
const { LaunchTemplate: _, ...rest } = config;
const mixedConfig = { ...rest, MixedInstancesPolicy: mixed };
const group: BaseResource = new AutoScalingGroup("group", { config });
const state = { AutoScalingGroupARN: "arn:group:1" } as any;
let live: any;

beforeEach(() => {
  calls.length = 0;
  live = {
    ...key,
    AutoScalingGroupARN: "arn:group:1",
    LaunchTemplate: { ...config.LaunchTemplate, LaunchTemplateName: "web" },
    VPCZoneIdentifier: "subnet-2,subnet-1",
    MinSize: 1,
    MaxSize: 3,
    DesiredCapacity: 2,
    DefaultCooldown: 300,
    HealthCheckType: "EC2",
    HealthCheckGracePeriod: 0,
    Instances: [],
    Tags: [],
  };
  answers = {
    describeAutoScalingGroups: () => ({
      AutoScalingGroups: live ? [live] : [],
    }),
  };
});

const update = (patch: any, params: any = {}, context?: any) =>
  group.update!(key, patch, { ...config, ...patch, ...params }, state, context);

describe("create", () => {
  it("never takes over a group that has the name", async () => {
    answers.createAutoScalingGroup = fails(
      failure("AlreadyExists", "already exists"),
    );
    const error = await caught(group.create(config));
    expect(error.message).toMatch(/can't confirm that this deployment/);
    expect(error._tag).toBeUndefined();
  });

  it("doesn't know the outcome after a lost reply", async () => {
    answers.createAutoScalingGroup = fails(
      new AwsNetworkError({
        service: "autoscaling",
        call: "Test",
        message: "reset",
      }),
    );
    expect((await caught(group.create(config)))._tag).toBe(
      "ResourceCreationUnknownError",
    );
  });

  it("sends only what the config sets", async () => {
    await group.create({
      ...config,
      PlacementGroup: null,
      Tags: { a: "1" },
      PropagatedTags: { Name: "web" },
    });
    const tag = { ResourceId: "web", ResourceType: "auto-scaling-group" };
    expect(calls).toEqual([
      [
        "createAutoScalingGroup",
        {
          ...key,
          LaunchTemplate: config.LaunchTemplate,
          VPCZoneIdentifier: "subnet-1,subnet-2",
          MinSize: 1,
          MaxSize: 3,
          TrafficSources: undefined,
          Tags: [
            { ...tag, Key: "a", Value: "1", PropagateAtLaunch: false },
            { ...tag, Key: "Name", Value: "web", PropagateAtLaunch: true },
          ],
        },
      ],
    ]);
  });
});

describe("read", () => {
  const read = (params: any = config, context?: any): Promise<any> =>
    group.read!(key, context, params);

  it("returns the config for an equivalent group", async () => {
    live.HealthCheckType = "EBS,ELB";
    live.Tags = [
      { Key: "a", Value: "1", PropagateAtLaunch: false },
      { Key: "Name", Value: "web", PropagateAtLaunch: true },
      { Key: "aws:cloudformation:stack", Value: "x", PropagateAtLaunch: true },
    ];
    expect(await read({ ...config, HealthCheckType: "ELB,EC2,EBS" })).toEqual(
      expect.objectContaining({
        ...config,
        HealthCheckType: "ELB,EC2,EBS",
        MaxInstanceLifetime: null,
        InstanceMaintenancePolicy: null,
        Tags: { a: "1" },
        PropagatedTags: { Name: "web" },
      }),
    );
  });

  it("leaves out the capacity, which scaling changes", async () => {
    expect(await read()).not.toHaveProperty("DesiredCapacity");
  });

  it("leaves out the defaults that AWS adds to a mixed policy", async () => {
    live.LaunchTemplate = undefined;
    live.MixedInstancesPolicy = {
      LaunchTemplate: {
        ...mixed.LaunchTemplate,
        LaunchTemplateSpecification: {
          LaunchTemplateId: "lt-1",
          LaunchTemplateName: "web",
          Version: "$Default",
        },
      },
      InstancesDistribution: {
        ...mixed.InstancesDistribution,
        OnDemandAllocationStrategy: "prioritized",
      },
    };
    expect((await read(mixedConfig)).MixedInstancesPolicy).toEqual(mixed);
  });

  it("sees another version of the template", async () => {
    live.LaunchTemplate.Version = "7";
    const LaunchTemplate = { LaunchTemplateId: "lt-1" };
    expect((await read({ ...config, LaunchTemplate })).LaunchTemplate).toEqual({
      LaunchTemplateId: "lt-1",
      Version: "7",
    });
  });

  it("waits while AWS deletes the group", async () => {
    live.Status = "Delete in progress";
    expect(ResourceOperationPendingError.is(await caught(read()))).toBe(true);
    live = undefined;
    expect(ResourceNotFoundError.is(await caught(read()))).toBe(true);
  });
});

describe("update", () => {
  it("sends only the changes, and not the capacity", async () => {
    await update({ MaxSize: 5 }, { DesiredCapacity: 1 });
    expect(inputsOf("updateAutoScalingGroup")).toEqual([
      { ...key, MaxSize: 5 },
    ]);
  });

  it("clears the settings that the config leaves out", async () => {
    await group.update!(
      key,
      {
        DefaultInstanceWarmup: null,
        InstanceMaintenancePolicy: null,
        MaxInstanceLifetime: null,
        PlacementGroup: null,
        HealthCheckType: "EC2",
      } as any,
      config,
      state,
    );
    expect(inputsOf("updateAutoScalingGroup")).toEqual([
      {
        ...key,
        DefaultInstanceWarmup: -1,
        InstanceMaintenancePolicy: {
          MinHealthyPercentage: -1,
          MaxHealthyPercentage: -1,
        },
        MaxInstanceLifetime: 0,
        PlacementGroup: "",
        HealthCheckType: "EC2",
      },
    ]);
  });

  it("names the default version, which AWS would otherwise not change", async () => {
    await update({ LaunchTemplate: { LaunchTemplateId: "lt-1" } });
    expect(inputsOf("updateAutoScalingGroup")[0].LaunchTemplate).toEqual({
      LaunchTemplateId: "lt-1",
      Version: "$Default",
    });
  });

  it("doesn't change back a group that now has a mixed policy", async () => {
    live.MixedInstancesPolicy = mixed;
    await expect(
      update({ LaunchTemplate: config.LaunchTemplate }),
    ).rejects.toThrow(/outside Notation/);
    expect(names()).toEqual(["describeAutoScalingGroups"]);
  });

  it("doesn't change another group that now has the name", async () => {
    live.AutoScalingGroupARN = "arn:group:2";
    await expect(update({ MaxSize: 5 })).rejects.toThrow(
      /created again outside/,
    );
    expect(names()).toEqual(["describeAutoScalingGroups"]);
  });

  it("changes the tags in parts that AWS accepts", async () => {
    live.Tags = [
      { Key: "old", Value: "1", PropagateAtLaunch: false },
      { Key: "same", Value: "1", PropagateAtLaunch: false },
      { Key: "moved", Value: "1", PropagateAtLaunch: false },
      { Key: "aws:x", Value: "1", PropagateAtLaunch: false },
    ];
    const PropagatedTags = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`k${i}`, "1"]),
    );
    await update(
      { Tags: { same: "1" } },
      { PropagatedTags: { moved: "1", ...PropagatedTags } },
    );
    expect(inputsOf("deleteTags")).toEqual([
      {
        Tags: [
          { ResourceId: "web", ResourceType: "auto-scaling-group", Key: "old" },
        ],
      },
    ]);
    const sent = inputsOf("createOrUpdateTags").map(({ Tags }) => Tags);
    expect(sent.map((tags) => tags.length)).toEqual([25, 6]);
    expect(sent[0][0]).toMatchObject({ Key: "moved", PropagateAtLaunch: true });
  });

  it("attaches new traffic sources before it detaches old ones", async () => {
    const source = (Identifier: string) => ({
      Identifier,
      Type: "elbv2" as const,
    });
    let sources: any[] = [{ ...source("old"), State: "InService" }];
    answers.describeTrafficSources = () => ({ TrafficSources: sources });
    const patch = { MaxSize: 4, TrafficSources: [source("new")] };
    let context: any;
    const attempt = async () => {
      const error = await caught(update(patch, {}, context));
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      context = error.callbackContext;
    };

    await attempt();
    expect(inputsOf("attachTrafficSources")).toEqual([
      { ...key, TrafficSources: [source("new")] },
    ]);
    sources = [...sources, { ...source("new"), State: "Adding" }];
    await attempt();
    expect(names()).not.toContain("detachTrafficSources");
    sources[1].State = "Added";
    await attempt();
    expect(inputsOf("detachTrafficSources")).toEqual([
      { ...key, TrafficSources: [source("old")] },
    ]);
    sources[0].State = "Removing";
    await attempt();
    sources = [sources[1]];
    await update(patch, {}, context);

    expect(inputsOf("detachTrafficSources")).toHaveLength(1);
    // The waits don't send the rest of the update again.
    expect(inputsOf("updateAutoScalingGroup")).toHaveLength(1);
  });
});

describe("delete", () => {
  const remove = (context?: any) => group.delete(key, state, context);
  const running = { InstanceId: "i-1", ProtectedFromScaleIn: false };

  it("terminates the instances, and never forces the delete", async () => {
    live.Instances = [running];
    const first = await caught(remove());
    expect(ResourceOperationPendingError.is(first)).toBe(true);
    expect(inputsOf("updateAutoScalingGroup")).toEqual([
      { ...key, MinSize: 0, MaxSize: 0, DesiredCapacity: 0 },
    ]);
    const second = await caught(remove(first.callbackContext));
    expect(inputsOf("updateAutoScalingGroup")).toHaveLength(1);
    expect(names()).not.toContain("deleteAutoScalingGroup");
    live.Instances = [];
    const third = await caught(remove(second.callbackContext));
    expect(inputsOf("deleteAutoScalingGroup")).toEqual([key]);
    live.Status = "Delete in progress";
    const fourth = await caught(remove(third.callbackContext));
    expect(ResourceOperationPendingError.is(fourth)).toBe(true);
    live = undefined;
    await remove(fourth.callbackContext);
    expect(inputsOf("deleteAutoScalingGroup")).toHaveLength(1);
  });

  it.each([
    [
      "deletion protection",
      { DeletionProtection: "prevent-all-deletion" },
      /prevent-all-deletion/,
    ],
    [
      "protection of a group with instances",
      { DeletionProtection: "prevent-force-deletion", Instances: [running] },
      /prevent-force-deletion/,
    ],
    [
      "a protected instance",
      { Instances: [{ ...running, ProtectedFromScaleIn: true }] },
      /scale-in: i-1/,
    ],
    ["a warm pool", { WarmPoolConfiguration: { MinSize: 1 } }, /warm pool/],
    [
      "another group with the same name",
      { AutoScalingGroupARN: "arn:group:2" },
      /created again outside/,
    ],
  ])("changes nothing because of %s", async (_, settings, message) => {
    Object.assign(live, settings);
    await expect(remove()).rejects.toThrow(message);
    expect(names()).toEqual(["describeAutoScalingGroups"]);
  });

  it("succeeds when the group is gone", async () => {
    live = undefined;
    await remove();
    expect(names()).toEqual(["describeAutoScalingGroups"]);
  });

  it("succeeds when the group goes before the call", async () => {
    answers.deleteAutoScalingGroup = () => {
      live = undefined;
      throw failure("ValidationError", undefined);
    };
    await remove();
  });
});

describe("loss protection", () => {
  const reject = (previous: any, desired: any, replace = false, more = {}) =>
    group.rejectChange!(previous, desired, { replace, ...more });

  it("refuses a replacement that the user didn't ask for", () => {
    const renamed = { ...config, AutoScalingGroupName: "other" };
    expect(reject(config, renamed, true)).toMatch(/terminates its instances/);
    expect(reject(config, config, true, { requested: true })).toBeUndefined();
  });

  it("refuses to change what the group launches from", () => {
    expect(reject(config, mixedConfig)).toMatch(/can replace the running/);
  });

  it("refuses to remove what AWS would keep", () => {
    const without = {
      ...mixedConfig,
      MixedInstancesPolicy: {
        ...mixed,
        InstancesDistribution: { OnDemandBaseCapacity: 1 },
      },
    };
    expect(reject(mixedConfig, without)).toMatch(
      /MixedInstancesPolicy.InstancesDistribution.SpotAllocationStrategy/,
    );
    expect(reject({ ...config, TrafficSources: [] }, config)).toMatch(
      /TrafficSources/,
    );
  });

  it("allows an ordinary change", () => {
    const LaunchTemplate = { LaunchTemplateId: "lt-1" };
    expect(reject(config, { ...config, LaunchTemplate })).toBeUndefined();
    expect(reject(config, undefined)).toBeUndefined();
  });

  it("refuses to remove a protected group", () => {
    const DeletionProtection = "prevent-all-deletion";
    expect(reject({ ...config, DeletionProtection }, undefined)).toMatch(
      /Deletion protection/,
    );
  });
});

describe("config", () => {
  const derive = async (params: any) =>
    group.deriveParams!({ id: "group", config: params, deps: {} });

  it("needs exactly one source of instances", async () => {
    await expect(derive(rest)).rejects.toThrow(/Set either/);
    await expect(
      derive({ ...config, MixedInstancesPolicy: mixed }),
    ).rejects.toThrow(/Set either/);
    await expect(derive(config)).resolves.toBeDefined();
  });

  it("refuses a tag in both lists", async () => {
    await expect(
      derive({ ...config, Tags: { a: "1" }, PropagatedTags: { a: "2" } }),
    ).rejects.toThrow(/tag a is in both/);
  });
});
