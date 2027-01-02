import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import {
  collectResourceGraph,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import { AwsError, AwsNetworkError } from "@notation/blueprints-aws-ec2";
import { sources } from "@notation/std/resources";
import {
  EC2ElasticIp,
  EC2Instance,
  EC2LaunchTemplate,
  EC2SecurityGroup,
  EC2Volume,
} from "src/resources/ec2";

const calls: [name: string, input: any][] = [];
let answers: Record<string, (input: any) => unknown>;

vi.mock("src/resources/ec2/client", () => ({
  ec2Client: () =>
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
    service: "ec2",
    call: "Test",
    message: code,
    ...details,
    matched: { kind, ...details },
  });
}

const lostReply = () =>
  new AwsNetworkError({ service: "ec2", call: "Test", message: "reset" });
const fails = (error: unknown) => () => {
  throw error;
};
const names = () => calls.map(([name]) => name);
const inputOf = (name: string) => calls.find(([call]) => call === name)?.[1];
const inputsOf = (name: string) =>
  calls.filter(([call]) => call === name).map(([, input]) => input);
const base64 = (text: string) => Buffer.from(text).toString("base64");

/** Runs an operation as deploy does, until it ends. */
async function settle<T>(run: (context?: any) => Promise<T>): Promise<T> {
  let context: any;
  for (let i = 0; i < 20; i++) {
    try {
      return await run(context);
    } catch (error) {
      if (!ResourceOperationPendingError.is(error)) throw error;
      context = error.callbackContext;
    }
  }
  throw new Error("still pending");
}

beforeEach(() => {
  calls.length = 0;
  answers = {};
});

describe("EC2LaunchTemplate", () => {
  const LaunchTemplateData = {
    ImageId: "ami-1",
    InstanceType: "t3.micro" as const,
  };
  const config = { LaunchTemplateName: "web", LaunchTemplateData };
  const template: BaseResource = new EC2LaunchTemplate("template", { config });
  const key = { LaunchTemplateId: "lt-1" };
  const marker = {
    $credential: { resource: "secret", name: "value", version: "1" },
  };
  // A small EC2: version 1 is the default one.
  let versions: any[];
  let defaultVersion: number;

  beforeEach(() => {
    defaultVersion = 1;
    versions = [{ VersionNumber: 1, LaunchTemplateData }];
    answers.createLaunchTemplate = () => ({ LaunchTemplate: key });
    answers.describeLaunchTemplates = () => ({
      LaunchTemplates: [{ ...key, DefaultVersionNumber: defaultVersion }],
    });
    answers.describeLaunchTemplateVersions = ({ Versions }) => ({
      LaunchTemplateVersions: Versions.map((name: string) =>
        name === "$Latest"
          ? versions.at(-1)
          : versions.find(
              ({ VersionNumber }) =>
                VersionNumber ===
                (name === "$Default" ? defaultVersion : Number(name)),
            ),
      ),
    });
    answers.createLaunchTemplateVersion = (input) => {
      const version = { ...input, VersionNumber: versions.length + 1 };
      versions.push(version);
      return { LaunchTemplateVersion: version };
    };
    answers.modifyLaunchTemplate = ({ DefaultVersion }) => {
      defaultVersion = Number(DefaultVersion);
    };
  });

  const update = (patch: any, params: any, state: any = {}) =>
    settle((context) =>
      template.update!(key, patch, { ...config, ...params }, state, context),
    );

  it("never takes over a template that has the name", async () => {
    answers.createLaunchTemplate = fails(
      failure(
        "InvalidLaunchTemplateName.AlreadyExistsException",
        "already exists",
      ),
    );
    const error = await template.create(config).catch((caught) => caught);
    expect(error.message).toMatch(/can't confirm that this deployment/);
    expect(error._tag).toBeUndefined();
  });

  it("sends the same token again after a lost reply", async () => {
    let attempts = 0;
    answers.createLaunchTemplate = () => {
      if (attempts++ === 0) throw lostReply();
      return { LaunchTemplate: key };
    };
    await expect(
      settle((context) => template.create(config, context)),
    ).resolves.toEqual(key);
    const [first, second] = inputsOf("createLaunchTemplate");
    expect(first.ClientToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toEqual(first);
  });

  it("doesn't call a refusal definite after an attempt without an answer", async () => {
    answers.createLaunchTemplate = fails(
      failure("UnauthorizedOperation", "permission", 403),
    );
    const error = await template
      .create(config, { token: "earlier", waits: 1 })
      .catch((caught) => caught);
    expect(ResourceCreationUnknownError.is(error)).toBe(true);
  });

  it("deletes a template that EC2 made with a warning", async () => {
    answers.createLaunchTemplate = () => ({
      LaunchTemplate: key,
      Warning: { Errors: [{ Code: "InvalidAMIID", Message: "no such AMI" }] },
    });
    await expect(template.create(config)).rejects.toThrow(/no such AMI/);
    expect(calls.at(-1)).toEqual(["deleteLaunchTemplate", key]);
  });

  it("encodes the user data", async () => {
    await template.create({ ...config, UserData: "#!/bin/sh" });
    expect(inputOf("createLaunchTemplate").LaunchTemplateData.UserData).toBe(
      base64("#!/bin/sh"),
    );
  });

  it("refuses user data inside LaunchTemplateData", () => {
    expect(
      () =>
        new EC2LaunchTemplate("bad", {
          config: {
            ...config,
            LaunchTemplateData: { ...LaunchTemplateData, UserData: "x" } as any,
          },
        }),
    ).toThrow(/UserData/);
  });

  it("never returns the user data that it read", async () => {
    versions[0].LaunchTemplateData = {
      ...LaunchTemplateData,
      UserData: base64("password"),
    };
    const read = async (UserData?: any) => {
      const result: any = await template.read!(key, undefined, {
        ...config,
        UserData,
      });
      expect(JSON.stringify(result)).not.toContain(base64("password"));
      return result;
    };
    expect((await read("password")).UserData).toBe("password");
    for (const other of [undefined, "other"]) {
      const { UserData } = await read(other);
      expect(UserData).not.toContain("password");
      expect(UserData).not.toBe(other);
    }
    // Deploy holds no value of a credential when it reads.
    expect(await read(marker)).not.toHaveProperty("UserData");
  });

  it("sees a setting that was added outside deploy", async () => {
    versions[0].LaunchTemplateData = { ...LaunchTemplateData, KeyName: "key" };
    const read: any = await template.read!(key, undefined, config);
    expect(read.LaunchTemplateData).toEqual({
      ...LaunchTemplateData,
      KeyName: "key",
    });
  });

  it("makes a new version the default one", async () => {
    const changed = { ImageId: "ami-2", InstanceType: "t3.micro" };
    await update(
      { LaunchTemplateData: changed },
      { LaunchTemplateData: changed },
    );
    expect(inputOf("createLaunchTemplateVersion")).toMatchObject({
      LaunchTemplateData: changed,
    });
    expect(inputOf("modifyLaunchTemplate")).toEqual({
      ...key,
      DefaultVersion: "2",
    });
  });

  it("uses the version that an interrupted deploy made", async () => {
    const changed = { ImageId: "ami-2" };
    versions.push({ VersionNumber: 2, LaunchTemplateData: changed });
    await update(
      { LaunchTemplateData: changed },
      { LaunchTemplateData: changed },
    );
    expect(names()).not.toContain("createLaunchTemplateVersion");
    expect(defaultVersion).toBe(2);
  });

  it("makes one version when the second call has to wait", async () => {
    let attempts = 0;
    const modify = answers.modifyLaunchTemplate!;
    answers.modifyLaunchTemplate = (input) => {
      if (attempts++ === 0) {
        throw failure("RequestLimitExceeded", "retry", 503);
      }
      modify(input);
    };
    const changed = { ImageId: "ami-2" };
    await update(
      { LaunchTemplateData: changed },
      { LaunchTemplateData: changed },
    );
    expect(inputsOf("createLaunchTemplateVersion")).toHaveLength(1);
    expect(defaultVersion).toBe(2);
  });

  it("keeps the default version when the new one has a warning", async () => {
    const create = answers.createLaunchTemplateVersion!;
    answers.createLaunchTemplateVersion = (input) => ({
      ...(create(input) as object),
      Warning: { Errors: [{ Code: "Bad", Message: "can't launch" }] },
    });
    const changed = { ImageId: "ami-2" };
    await expect(
      update({ LaunchTemplateData: changed }, { LaunchTemplateData: changed }),
    ).rejects.toThrow(/can't launch/);
    expect(calls.at(-1)).toEqual([
      "deleteLaunchTemplateVersions",
      { ...key, Versions: ["2"] },
    ]);
    expect(defaultVersion).toBe(1);
  });

  // The engine decides what `update` gets for a credential, so these tests run
  // whole deploys.
  describe("with user data from a credential", () => {
    let runtime: NodeDurableRuntime;
    let executions: number;

    beforeEach(() => {
      executions = 0;
      vi.stubEnv("AWS_PROFILE", undefined);
      vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
      vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
      vi.stubEnv("USER_DATA", "password");
      // Deploy checks the account with the built package, which shares this client.
      vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
        Account: "123456789012",
        Arn: "arn:aws:iam::123456789012:user/test",
      }));
      runtime = new NodeDurableRuntime({
        deployment: { app: "shop", stage: "dev" },
        databasePath: ":memory:",
      });
      answers.createLaunchTemplate = ({ LaunchTemplateData }) => {
        versions = [{ VersionNumber: 1, LaunchTemplateData }];
        return { LaunchTemplate: key };
      };
    });

    afterEach(() => {
      runtime.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    async function deploy(
      InstanceType: "t3.micro" | "t3.small",
      version: string | undefined,
    ) {
      const { resources } = await collectResourceGraph(
        () => {
          const script = new sources.Env("script", {
            config: { key: "USER_DATA", version: version ?? "1" },
          });
          new EC2LaunchTemplate("template", {
            config: {
              ...config,
              LaunchTemplateData: { ...LaunchTemplateData, InstanceType },
              ...(version && { UserData: script.credentials.value }),
            },
          });
        },
        { scope: { app: "shop", stage: "dev" } },
      );
      await runHoldingDeployment({
        workflowId: "deploy",
        executionId: `deploy-${++executions}`,
        runtime,
        resources,
        registry: createResourceRegistry([EC2LaunchTemplate]),
        emit: () => {},
      });
      return versions.find((entry) => entry.VersionNumber === defaultVersion)
        .LaunchTemplateData;
    }

    it("keeps it when another setting changes", async () => {
      const UserData = base64("password");
      expect(await deploy("t3.micro", "1")).toMatchObject({ UserData });
      expect(await deploy("t3.small", "1")).toEqual({
        ...LaunchTemplateData,
        InstanceType: "t3.small",
        UserData,
      });
      expect(defaultVersion).toBe(2);
    });

    it("sends it again when its version changes", async () => {
      await deploy("t3.micro", "1");
      vi.stubEnv("USER_DATA", "password-2");
      expect(await deploy("t3.micro", "2")).toMatchObject({
        UserData: base64("password-2"),
      });
    });

    it("removes it when the config leaves it out", async () => {
      await deploy("t3.micro", "1");
      expect(await deploy("t3.small", undefined)).toEqual({
        ...LaunchTemplateData,
        InstanceType: "t3.small",
      });
    });
  });

  it("removes user data that the config leaves out", async () => {
    versions[0].LaunchTemplateData = {
      ...LaunchTemplateData,
      UserData: base64("password"),
    };
    await update({ UserData: null }, {}, { UserData: "password" });
    expect(versions[1].LaunchTemplateData).toEqual(LaunchTemplateData);
  });

  it("makes no version for a change of the tags", async () => {
    await update({ Tags: { a: "1" } }, { Tags: { a: "1" } });
    expect(names()).toEqual(["describeLaunchTemplates", "createTags"]);
  });
});

describe("EC2Instance", () => {
  const config = { ImageId: "ami-1", InstanceType: "t3.micro" as const };
  const instance: BaseResource = new EC2Instance("instance", { config });
  const key = { InstanceId: "i-1" };
  let live: any;

  beforeEach(() => {
    live = {
      ...key,
      State: { Name: "running" },
      InstanceType: "t3.micro",
      Tags: [],
    };
    answers.runInstances = () => ({ Instances: [key] });
    answers.describeInstances = () => ({
      Reservations: [{ Instances: [live] }],
    });
  });

  const update = (patch: any, params: any = patch, state: any = {}) =>
    instance.update!(key, patch, { ...config, ...params }, state);

  it("starts exactly one instance with a token", async () => {
    await expect(
      instance.create({ ...config, UserData: "echo", Tags: { Name: "web" } }),
    ).resolves.toEqual(key);
    expect(inputOf("runInstances")).toEqual({
      ...config,
      UserData: base64("echo"),
      MinCount: 1,
      MaxCount: 1,
      ClientToken: expect.any(String),
      TagSpecifications: [
        { ResourceType: "instance", Tags: [{ Key: "Name", Value: "web" }] },
      ],
    });
  });

  it("doesn't start a second instance after a lost reply", async () => {
    let attempts = 0;
    answers.runInstances = () => {
      if (attempts++ === 0) throw lostReply();
      return { Instances: [key] };
    };
    await settle((context) => instance.create(config, context));
    const [first, second] = inputsOf("runInstances");
    expect(second.ClientToken).toBe(first.ClientToken);
  });

  it("knows that EC2 made nothing without capacity", async () => {
    answers.runInstances = fails(
      failure("InsufficientInstanceCapacity", "retry", 500),
    );
    const error = await instance.create(config).catch((caught) => caught);
    expect(ResourceOperationPendingError.is(error)).toBe(true);
    expect(error.callbackContext).toBeUndefined();
  });

  it("terminates the new instance when EC2 refuses the second call", async () => {
    const refusal = failure("UnauthorizedOperation", "permission", 403);
    answers.modifyInstanceAttribute = fails(refusal);
    await expect(
      instance.create({ ...config, SourceDestCheck: false }),
    ).rejects.toBe(refusal);
    expect(calls.at(-1)).toEqual([
      "terminateInstances",
      { InstanceIds: ["i-1"] },
    ]);
  });

  it("reports a terminated instance as missing, with the reason", async () => {
    live.State.Name = "terminated";
    live.StateReason = { Message: "Client.InvalidSnapshot" };
    const error = await instance.read!(key, undefined, config).catch(
      (caught: unknown) => caught,
    );
    expect(ResourceNotFoundError.is(error)).toBe(true);
    expect((error as Error).message).toContain("Client.InvalidSnapshot");
  });

  it("accepts a stopped instance", async () => {
    live.State.Name = "stopped";
    await expect(instance.read!(key, undefined, config)).resolves.toMatchObject(
      { InstanceType: "t3.micro" },
    );
  });

  it("reads only the attributes that the config sets", async () => {
    await instance.read!(key, undefined, config);
    expect(names()).toEqual(["describeInstances"]);
    answers.describeInstanceAttribute = ({ Attribute }) =>
      Attribute === "userData"
        ? { UserData: { Value: base64("password") } }
        : { Groups: [{ GroupId: "sg-2" }, { GroupId: "sg-1" }] };
    const read: any = await instance.read!(key, undefined, {
      ...config,
      UserData: "other",
      SecurityGroupIds: ["sg-1", "sg-2"],
    });
    expect(read.SecurityGroupIds).toEqual(["sg-1", "sg-2"]);
    expect(JSON.stringify(read)).not.toContain(base64("password"));
    expect(read.UserData).not.toContain("password");
  });

  it("changes nothing when a change needs a stopped instance", async () => {
    await expect(
      update({ InstanceType: "t3.large", DisableApiStop: true }),
    ).rejects.toThrow(/InstanceType only while the instance i-1 is stopped/);
    expect(names()).toEqual(["describeInstances"]);
  });

  it("changes a stopped instance, one attribute in a call", async () => {
    live.State.Name = "stopped";
    await update({ InstanceType: "t3.large", UserData: "new" });
    expect(inputsOf("modifyInstanceAttribute")).toEqual([
      { ...key, InstanceType: { Value: "t3.large" } },
      { ...key, UserData: { Value: Buffer.from("new") } },
    ]);
  });

  it("accepts the same user data for a running instance", async () => {
    answers.describeInstanceAttribute = () => ({
      UserData: { Value: base64("same") },
    });
    await update({ UserData: "same" });
    expect(names()).not.toContain("modifyInstanceAttribute");
  });

  it("reports credits that EC2 refuses in a successful answer", async () => {
    answers.modifyInstanceCreditSpecification = () => ({
      UnsuccessfulInstanceCreditSpecifications: [
        {
          ...key,
          Error: {
            Code: "InstanceCreditSpecification.NotSupported",
            Message: "not a T instance",
          },
        },
      ],
    });
    await expect(
      update({ CreditSpecification: { CpuCredits: "standard" } }),
    ).rejects.toThrow(/not a T instance/);
  });

  it("leaves the tags that a launch template added", async () => {
    live.Tags = [
      { Key: "team", Value: "web" },
      { Key: "old", Value: "1" },
    ];
    const params = {
      LaunchTemplate: { LaunchTemplateId: "lt-1" },
      Tags: { Name: "web" },
    };
    const read: any = await instance.read!(key, undefined, params);
    expect(read.Tags).toEqual({});
    await update({ Tags: params.Tags }, params, { Tags: { old: "1" } });
    expect(inputOf("deleteTags").Tags).toEqual([{ Key: "old" }]);
  });

  it("waits until the instance is terminated", async () => {
    answers.terminateInstances = () => {
      live.State.Name = "shutting-down";
    };
    const pending = await instance.delete(key, {} as any).catch((e) => e);
    expect(ResourceOperationPendingError.is(pending)).toBe(true);
    await expect(
      instance.delete(key, {} as any, pending.callbackContext),
    ).rejects.toThrow(/to terminate/);
    live.State.Name = "terminated";
    await instance.delete(key, {} as any, pending.callbackContext);
    expect(inputsOf("terminateInstances")).toHaveLength(1);
  });

  it("refuses to remove a protected instance", () => {
    const previous = { ...config, DisableApiTermination: true };
    expect(
      instance.rejectChange!(previous, undefined, { replace: false }),
    ).toMatch(/Termination protection/);
  });

  it("refuses every replacement", () => {
    expect(
      instance.rejectChange!(
        config,
        { ...config, ImageId: "ami-2" },
        { replace: true },
      ),
    ).toMatch(/would delete its data/);
  });

  it("refuses a Spot request that would start another instance", async () => {
    await expect(
      instance.deriveParams!({
        id: "instance",
        config: {
          ...config,
          InstanceMarketOptions: {
            MarketType: "spot",
            SpotOptions: { SpotInstanceType: "persistent" },
          },
        },
        deps: {},
      }),
    ).rejects.toThrow(/persistent Spot request/);
  });
});

describe("EC2Volume", () => {
  const config = {
    AvailabilityZone: "eu-west-2a",
    Size: 10,
    VolumeType: "gp3" as const,
    Iops: 3000,
  };
  const volume: BaseResource = new EC2Volume("volume", { config });
  const key = { VolumeId: "vol-1" };
  let live: any;
  let modification: any;

  beforeEach(() => {
    live = { ...key, State: "available", ...config, Throughput: 125 };
    modification = undefined;
    answers.createVolume = () => key;
    answers.describeVolumes = () => ({ Volumes: [live] });
    answers.describeVolumesModifications = () => ({
      VolumesModifications: modification ? [modification] : [],
    });
    answers.modifyVolume = () => {
      modification = { ModificationState: "modifying" };
    };
  });

  const update = (params: any, context?: any, patch: any = params) =>
    volume.update!(key, patch, { ...config, ...params }, {} as any, context);

  it("waits until EC2 can use the change", async () => {
    const pending = await update({ Size: 20 }).catch((caught) => caught);
    expect(inputOf("modifyVolume")).toEqual({ ...key, Size: 20 });
    const again = await update({ Size: 20 }, pending.callbackContext).catch(
      (caught) => caught,
    );
    expect(ResourceOperationPendingError.is(again)).toBe(true);
    live.Size = 20;
    modification.ModificationState = "optimizing";
    await update({ Size: 20 }, again.callbackContext);
    expect(inputsOf("modifyVolume")).toHaveLength(1);
  });

  it("reports a change that fails", async () => {
    modification = { ModificationState: "failed", StatusMessage: "no space" };
    await expect(
      update({ Size: 20 }, { modified: true, waits: 1 }),
    ).rejects.toThrow(/no space/);
  });

  it("doesn't send a change while EC2 optimizes the volume", async () => {
    modification = { ModificationState: "optimizing" };
    await expect(update({ Size: 20 })).rejects.toThrow(/Deploy again when/);
    expect(names()).not.toContain("modifyVolume");
  });

  it("sends the performance with another type", async () => {
    await update({ VolumeType: "io2" }).catch(() => {});
    expect(inputOf("modifyVolume")).toEqual({
      ...key,
      VolumeType: "io2",
      Iops: 3000,
    });
  });

  it("never makes a volume smaller", async () => {
    expect(
      volume.rejectChange!(config, { ...config, Size: 5 }, { replace: false }),
    ).toMatch(/can't make a volume smaller/);
    // Someone made it larger outside deploy.
    live.Size = 50;
    await expect(update({ Size: 20 })).rejects.toThrow(/has 50 GiB/);
    expect(names()).not.toContain("modifyVolume");
  });

  it("refuses a replacement", () => {
    expect(
      volume.rejectChange!(
        config,
        { ...config, AvailabilityZone: "eu-west-2b" },
        { replace: true },
      ),
    ).toMatch(/replace an untested resource/);
  });

  it("leaves the fixed fields out of a read", async () => {
    live.AvailabilityZone = "eu-west-2c";
    live.Encrypted = true;
    const read: any = await volume.read!(key, undefined, config);
    expect(read).not.toHaveProperty("AvailabilityZone");
    expect(read).not.toHaveProperty("Encrypted");
  });

  it("asks to detach a volume that is in use", async () => {
    answers.deleteVolume = fails(failure("VolumeInUse", "refused"));
    await expect(volume.delete(key, {} as any)).rejects.toThrow(/Detach it/);
  });
});

describe("EC2ElasticIp", () => {
  const ip: BaseResource = new EC2ElasticIp("ip", { config: {} });
  const key = { AllocationId: "eipalloc-1" };
  let live: any;

  beforeEach(() => {
    live = { ...key, PublicIp: "192.0.2.1", NetworkBorderGroup: "eu-west-2" };
    answers.describeAddresses = () => ({ Addresses: [live] });
  });

  it("doesn't release an address that is in use", async () => {
    live.AssociationId = "eipassoc-1";
    live.InstanceId = "i-1";
    await expect(ip.delete(key, {} as any)).rejects.toThrow(
      /192.0.2.1 is still associated with i-1/,
    );
    expect(names()).toEqual(["describeAddresses"]);
  });

  it("releases an address that nothing uses", async () => {
    await ip.delete(key, {} as any);
    expect(calls.at(-1)).toEqual([
      "releaseAddress",
      { ...key, NetworkBorderGroup: "eu-west-2" },
    ]);
  });

  it("succeeds when the address is gone", async () => {
    answers.describeAddresses = fails(
      failure("InvalidAllocationID.NotFound", "not found"),
    );
    await ip.delete(key, {} as any);
    expect(names()).toEqual(["describeAddresses"]);
  });

  it("doesn't allocate a second address after a lost reply", async () => {
    answers.allocateAddress = fails(lostReply());
    const error = await ip.create({}).catch((caught) => caught);
    expect(ResourceCreationUnknownError.is(error)).toBe(true);
  });
});

describe("EC2SecurityGroup", () => {
  const group = new EC2SecurityGroup("group", { config: {} as any });
  const remove = (context?: any) =>
    group.delete({ GroupId: "sg-1" }, {} as any, context);

  it("waits until a deleted service has released the group", async () => {
    let refusals = 3;
    answers.deleteSecurityGroup = () => {
      if (refusals-- > 0) throw failure("DependencyViolation", "refused");
    };
    await settle(remove);
    expect(names()).toHaveLength(4);
  });

  it("fails if the group stays in use", async () => {
    answers.deleteSecurityGroup = fails(
      failure("DependencyViolation", "refused"),
    );
    await expect(settle(remove)).rejects.toThrow("DependencyViolation");
  });
});
