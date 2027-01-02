import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BaseResource } from "@notation/resource";
import { EC2Image } from "src/resources/ec2";
import { lostReply, settle } from "../settle";
import { fakeDeploys, refusal } from "./fake-deploy";

type Config = NonNullable<ConstructorParameters<typeof EC2Image>[1]>["config"];

const answers: Record<string, (input: any) => any> = {};
let fake: ReturnType<typeof fakeDeploys>;
let images: Record<string, any>[];
let shared: object[];

const config = { InstanceId: "i-1", Name: "web-1" } satisfies Config;
const declare = (changes: Partial<Config> = {}) =>
  new EC2Image("web", { config: { ...config, ...changes } });
const deploy = (changes?: Partial<Config>) =>
  fake.deploy(() => void declare(changes));
const drift = (changes?: Partial<Config>) =>
  fake.deployWithDrift(() => void declare(changes));
const create = (changes: Partial<Config> = {}) => {
  const resource: BaseResource = declare(changes);
  return settle(
    (context) =>
      resource.create({ ...config, ...changes }, context) as Promise<any>,
  );
};

beforeEach(() => {
  for (const name of Object.keys(answers)) delete answers[name];
  fake = fakeDeploys("ec2", "EC2Client", answers, [EC2Image]);
  images = [];
  shared = [];
  answers.DescribeImages = ({
    ImageIds,
    Filters,
    IncludeDisabled,
    IncludeDeprecated,
  }) => {
    const found = images.filter(
      (image) =>
        (IncludeDisabled || image.State !== "disabled") &&
        (IncludeDeprecated || !image.DeprecationTime) &&
        (!ImageIds || ImageIds.includes(image.ImageId)) &&
        (!Filters || Filters[0].Values.includes(image.Name)),
    );
    if (ImageIds && !found.length) throw refusal("InvalidAMIID.NotFound");
    return { Images: found };
  };
  answers.CreateImage = (input) => {
    images.push({
      ImageId: "ami-1",
      Name: input.Name,
      Description: input.Description,
      SourceInstanceId: input.InstanceId,
      State: "available",
      BlockDeviceMappings: [
        { DeviceName: "/dev/xvda", Ebs: { SnapshotId: "snap-1" } },
        { DeviceName: "/dev/sdb", VirtualName: "ephemeral0" },
      ],
      Tags: input.TagSpecifications?.[0].Tags ?? [],
    });
    return { ImageId: "ami-1" };
  };
  answers.DescribeImageAttribute = () => ({ LaunchPermissions: shared });
  answers.ModifyImageAttribute = ({ Description, LaunchPermission }) => {
    if (Description) images[0]!.Description = Description.Value;
    const { Add = [], Remove = [] } = LaunchPermission ?? {};
    const removed = Remove.map((entry: object) => JSON.stringify(entry));
    shared = [
      ...shared.filter((entry) => !removed.includes(JSON.stringify(entry))),
      ...Add,
    ];
  };
  answers.EnableImageDeprecation = ({ DeprecateAt }) => {
    // EC2 returns milliseconds.
    images[0]!.DeprecationTime = DeprecateAt.toISOString();
  };
  answers.DisableImageDeprecation = () => {
    delete images[0]!.DeprecationTime;
  };
  answers.DeregisterImage = () => {
    images = [];
  };
});
afterEach(() => fake.close());

describe("the reboot", () => {
  it("never reboots the instance unless config says so", async () => {
    await deploy();
    expect(fake.writes).toEqual([
      ["CreateImage", { ...config, NoReboot: true }],
    ]);
  });

  it("reboots with an explicit false", async () => {
    await deploy({ NoReboot: false });
    expect(fake.writes[0]![1].NoReboot).toBe(false);
  });

  it("makes no new image when only NoReboot changes", async () => {
    await deploy({ NoReboot: false });
    await deploy();
    await deploy({ NoReboot: true });
    expect(fake.calls()).toEqual(["CreateImage"]);
  });
});

describe("ownership", () => {
  it("never takes over an image with the same name", async () => {
    images = [
      {
        ImageId: "ami-9",
        Name: "web-1",
        SourceInstanceId: "i-1",
        State: "disabled",
      },
    ];
    await expect(deploy()).rejects.toThrow();
    expect(fake.reported()).toContain("ami-9 already has the name web-1");
    expect(fake.writes).toEqual([]);
  });

  it("finds its image after a lost reply, and makes only one", async () => {
    const createOne = answers.CreateImage!;
    answers.CreateImage = (input) => {
      createOne(input);
      throw lostReply();
    };
    await expect(create()).resolves.toEqual({ ImageId: "ami-1" });
    expect(fake.calls()).toEqual(["CreateImage"]);
  });

  it("doesn't take another instance's image after a lost reply", async () => {
    answers.CreateImage = () => {
      images = [
        {
          ImageId: "ami-9",
          Name: "web-1",
          SourceInstanceId: "i-9",
          State: "available",
        },
      ];
      throw lostReply();
    };
    await expect(create()).rejects.toThrow("ami-9 already has the name");
  });
});

describe("the settings", () => {
  const settings: Partial<Config> = {
    Description: "Web server",
    DeprecationTime: "2028-01-31T00:00:00Z",
    LaunchPermissions: [{ UserId: "111122223333" }],
    Tags: { team: "web" },
  };

  it("waits for the image, and shares it last", async () => {
    const createOne = answers.CreateImage!;
    answers.CreateImage = (input) => {
      const created = createOne(input);
      images[0]!.State = "pending";
      return created;
    };
    let reads = 0;
    const describeAll = answers.DescribeImages!;
    answers.DescribeImages = (input) => {
      if (input.ImageIds && ++reads > 2) images[0]!.State = "available";
      return describeAll(input);
    };
    const waited: string[] = [];
    const deprecate = answers.EnableImageDeprecation!;
    answers.EnableImageDeprecation = (input) => {
      waited.push(images[0]!.State);
      deprecate(input);
    };
    await create(settings);
    expect(waited).toEqual(["available"]);
    expect(fake.calls()).toEqual([
      "CreateImage",
      "EnableImageDeprecation",
      "ModifyImageAttribute",
    ]);
  });

  it("finds nothing to change in the next deploy", async () => {
    await deploy(settings);
    const calls = fake.calls().length;
    await drift(settings);
    expect(fake.calls()).toHaveLength(calls);
    expect((await fake.record("web")).output).toMatchObject({
      State: "available",
      SnapshotIds: ["snap-1"],
    });
  });

  it("keeps the image if a setting fails, and sets it in the next deploy", async () => {
    answers.EnableImageDeprecation = () => {
      throw refusal("UnauthorizedOperation", 403);
    };
    await expect(deploy(settings)).rejects.toThrow();
    expect((await fake.record("web")).output.ImageId).toBe("ami-1");
    answers.EnableImageDeprecation = ({ DeprecateAt }) => {
      images[0]!.DeprecationTime = DeprecateAt.toISOString();
    };
    await deploy(settings);
    expect(images[0]!.DeprecationTime).toBe("2028-01-31T00:00:00.000Z");
    expect(shared).toEqual(settings.LaunchPermissions);
    expect(fake.calls().filter((call) => call === "CreateImage")).toHaveLength(
      1,
    );
  });

  it("stops sharing with an account that was added outside deploy", async () => {
    await deploy(settings);
    shared.push({ Group: "all" });
    await drift(settings);
    expect(fake.writes.at(-1)).toEqual([
      "ModifyImageAttribute",
      { ImageId: "ami-1", LaunchPermission: { Remove: [{ Group: "all" }] } },
    ]);
  });

  it("doesn't look at the permissions unless config has them", async () => {
    await deploy();
    delete answers.DescribeImageAttribute;
    await drift();
    expect(fake.calls()).toEqual(["CreateImage"]);
  });

  it("changes each setting in place", async () => {
    await deploy(settings);
    fake.writes.length = 0;
    await deploy({
      Description: "New",
      LaunchPermissions: [],
      Tags: settings.Tags,
    });
    expect(fake.writes).toEqual([
      [
        "ModifyImageAttribute",
        { ImageId: "ami-1", Description: { Value: "New" } },
      ],
      ["DisableImageDeprecation", { ImageId: "ami-1" }],
      [
        "ModifyImageAttribute",
        {
          ImageId: "ami-1",
          LaunchPermission: { Remove: settings.LaunchPermissions },
        },
      ],
    ]);
  });

  it.each([
    [{ Description: undefined }, "remove the Description"],
    [{ LaunchPermissions: undefined }, "the image would stay shared"],
  ])("refuses to remove %o", async (removed, message) => {
    await deploy(settings);
    await expect(deploy({ ...settings, ...removed })).rejects.toThrow(message);
  });

  it.each([
    "2028-01-31",
    "2028-01-31T00:00:30Z",
    "2028-02-31T00:00:00Z",
    "2028-01-31T00:00:00+01:00",
  ])("refuses the time %s, which would never be equal", async (time) => {
    await expect(deploy({ DeprecationTime: time })).rejects.toThrow(
      "Expected a time in UTC and whole minutes",
    );
  });
});

describe("loss", () => {
  it("keeps the record of an image that someone disabled", async () => {
    const wanted: Partial<Config> = {
      LaunchPermissions: [{ UserId: "111122223333" }],
    };
    await deploy(wanted);
    images[0]!.State = "disabled";
    shared = [];
    await drift(wanted);
    expect(fake.calls()).toEqual(["CreateImage", "ModifyImageAttribute"]);
    expect(images).toHaveLength(1);
  });

  it("refuses to make the image again from another instance", async () => {
    await deploy();
    await expect(deploy({ InstanceId: "i-2" })).rejects.toThrow(
      "Cannot replace an untested resource",
    );
    expect(images).toHaveLength(1);
  });

  it("keeps the record when EC2 protects the image from the delete", async () => {
    await deploy();
    answers.DeregisterImage = () => {
      throw refusal("OperationNotPermitted", 400, "The image is protected");
    };
    await expect(fake.destroy()).rejects.toThrow();
    expect(fake.reported()).toContain("The image is protected");
    expect((await fake.record("web")).output.ImageId).toBe("ami-1");
  });

  it("keeps the snapshots when it deletes the image", async () => {
    await deploy();
    await fake.destroy();
    expect(fake.writes.at(-1)).toEqual([
      "DeregisterImage",
      { ImageId: "ami-1" },
    ]);
  });

  it("has nothing to delete when the image is deregistered", async () => {
    await deploy();
    images[0]!.State = "deregistered";
    await fake.destroy();
    expect(fake.calls()).toEqual(["CreateImage"]);
  });

  it("says why EC2 couldn't make the image", async () => {
    images = [
      {
        ImageId: "ami-1",
        State: "failed",
        StateReason: { Message: "No space" },
      },
    ];
    const resource: BaseResource = declare();
    await expect(resource.read!({ ImageId: "ami-1" })).rejects.toThrow(
      "the state failed for the image ami-1: No space",
    );
  });
});
