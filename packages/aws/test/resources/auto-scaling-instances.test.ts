import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AutoScalingInstanceAttachment,
  AutoScalingWarmPool,
} from "src/resources/auto-scaling";
import { fakeDeploys, refusal } from "./fake-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Live = Record<string, any>;

const GROUP = "web";
const INSTANCE = "i-0123456789abcdef0";

let groupExists: boolean;
let desired: number;
let pool: Live | undefined;
let instance: Live | undefined;
/** The states that the next reads of the instance return. */
let states: string[];
/** The states of an instance that joins the group. */
let joining: string[];
/** How many reads still show what is being deleted. */
let reads: number;
let errors: Record<string, Error>;
let fake: ReturnType<typeof fakeDeploys>;

const answering = (call: string) => {
  const error = errors[call];
  delete errors[call];
  if (error) throw error;
};

beforeEach(() => {
  groupExists = true;
  desired = 1;
  pool = undefined;
  instance = undefined;
  states = [];
  joining = ["Pending", "InService"];
  reads = 0;
  errors = {};
  fake = fakeDeploys(
    "auto-scaling",
    "AutoScalingClient",
    {
      DescribeAutoScalingGroups: () => ({
        AutoScalingGroups: groupExists ? [{ AutoScalingGroupName: GROUP }] : [],
      }),
      DescribeWarmPool() {
        if (!groupExists) throw refusal("ValidationError", 400, "No group");
        if (pool?.Status && reads-- <= 0) pool = undefined;
        return { WarmPoolConfiguration: pool, Instances: [] };
      },
      PutWarmPool({ AutoScalingGroupName: _name, ...settings }) {
        answering("PutWarmPool");
        pool = settings;
      },
      DeleteWarmPool() {
        answering("DeleteWarmPool");
        pool!.Status = "PendingDelete";
        reads = 2;
      },
      DescribeAutoScalingInstances() {
        const LifecycleState = states.shift();
        if (LifecycleState === "Detached") instance = undefined;
        if (instance && LifecycleState)
          instance.LifecycleState = LifecycleState;
        return { AutoScalingInstances: instance ? [instance] : [] };
      },
      AttachInstances({ AutoScalingGroupName, InstanceIds }) {
        answering("AttachInstances");
        desired++;
        instance = {
          InstanceId: InstanceIds[0],
          AutoScalingGroupName,
          LifecycleState: "Pending",
          ProtectedFromScaleIn: false,
        };
        states = [...joining];
      },
      SetInstanceProtection({ ProtectedFromScaleIn }) {
        answering("SetInstanceProtection");
        instance!.ProtectedFromScaleIn = ProtectedFromScaleIn;
      },
      DetachInstances({ ShouldDecrementDesiredCapacity }) {
        answering("DetachInstances");
        if (ShouldDecrementDesiredCapacity) desired--;
        states = ["Detaching", "Detached"];
      },
    },
    [AutoScalingInstanceAttachment, AutoScalingWarmPool],
  );
});

afterEach(() => fake.close());

describe("AutoScalingWarmPool", () => {
  const declare =
    (config: object = {}) =>
    () =>
      void new AutoScalingWarmPool("pool", {
        config: { AutoScalingGroupName: GROUP, ...config },
      });
  const defaults = {
    MaxGroupPreparedCapacity: -1,
    MinSize: 0,
    PoolState: "Stopped",
  };

  it("creates a pool, and then changes nothing", async () => {
    await fake.deploy(declare());
    expect(fake.writes).toEqual([
      ["PutWarmPool", { AutoScalingGroupName: GROUP, ...defaults }],
    ]);
    // AWS can leave out what isn't set.
    pool = {};
    await fake.deployWithDrift(declare());
    expect(fake.calls()).toEqual(["PutWarmPool"]);
  });

  it("refuses a pool that exists", async () => {
    pool = { MinSize: 3 };
    await expect(fake.deploy(declare())).rejects.toThrow("already has a warm");
    expect(fake.writes).toEqual([]);
  });

  it("waits for a pool that is being deleted, and then creates one", async () => {
    pool = { Status: "PendingDelete" };
    reads = 2;
    await fake.deploy(declare({ MinSize: 1 }));
    expect(pool).toMatchObject({ MinSize: 1 });
  });

  it("sends every setting when it changes one", async () => {
    await fake.deploy(declare({ MaxGroupPreparedCapacity: 4, MinSize: 2 }));
    pool!.InstanceReusePolicy = { ReuseOnScaleIn: true };
    await fake.deploy(declare({ MinSize: 2, PoolState: "Running" }));
    expect(fake.writes[1]).toEqual([
      "PutWarmPool",
      {
        AutoScalingGroupName: GROUP,
        MaxGroupPreparedCapacity: -1,
        MinSize: 2,
        PoolState: "Running",
        InstanceReusePolicy: { ReuseOnScaleIn: true },
      },
    ]);
  });

  it("corrects a pool that someone changed or deleted", async () => {
    await fake.deploy(declare({ MinSize: 2 }));
    pool!.MinSize = 0;
    await fake.deployWithDrift(declare({ MinSize: 2 }));
    expect(pool!.MinSize).toBe(2);
    pool = undefined;
    await fake.deployWithDrift(declare({ MinSize: 2 }));
    expect(pool).toMatchObject({ MinSize: 2 });
  });

  it("refuses to remove InstanceReusePolicy, or to move to another group", async () => {
    const config = { InstanceReusePolicy: { ReuseOnScaleIn: true } };
    await fake.deploy(declare(config));
    await expect(fake.deploy(declare())).rejects.toThrow("ReuseOnScaleIn");
    await expect(
      fake.deploy(declare({ ...config, AutoScalingGroupName: "other" })),
    ).rejects.toThrow("belongs to one group");
    expect(fake.calls()).toEqual(["PutWarmPool"]);
  });

  it("deletes the pool without force, and waits until it is gone", async () => {
    await fake.deploy(declare());
    await fake.destroy();
    expect(fake.writes[1]).toEqual([
      "DeleteWarmPool",
      { AutoScalingGroupName: GROUP },
    ]);
    expect(pool).toBeUndefined();
  });

  it("finishes a destroy when the group is gone", async () => {
    await fake.deploy(declare());
    groupExists = false;
    await fake.destroy();
    expect(fake.calls()).toEqual(["PutWarmPool"]);
    expect(await fake.record("pool")).toBeUndefined();
  });

  it("keeps the pool in state when AWS refuses to delete it", async () => {
    await fake.deploy(declare());
    errors.DeleteWarmPool = refusal("ResourceInUse", 400, "In use");
    await fake.destroy().catch(() => {});
    expect(fake.reported()).toContain("In use");
    expect(pool).toBeDefined();
    expect(await fake.record("pool")).toBeDefined();
  });
});

describe("AutoScalingInstanceAttachment", () => {
  const declare =
    (ProtectedFromScaleIn = true, config: object = {}) =>
    () =>
      void new AutoScalingInstanceAttachment("attachment", {
        config: {
          AutoScalingGroupName: GROUP,
          InstanceId: INSTANCE,
          ProtectedFromScaleIn,
          ...config,
        },
      });

  it("attaches, waits, and then sets the protection", async () => {
    await fake.deploy(declare());
    expect(fake.writes).toEqual([
      [
        "AttachInstances",
        { AutoScalingGroupName: GROUP, InstanceIds: [INSTANCE] },
      ],
      [
        "SetInstanceProtection",
        {
          AutoScalingGroupName: GROUP,
          InstanceIds: [INSTANCE],
          ProtectedFromScaleIn: true,
        },
      ],
    ]);
    await fake.deployWithDrift(declare());
    expect(fake.writes).toHaveLength(2);
  });

  it.each([GROUP, "other"])(
    "refuses an instance that is in the group %s",
    async (AutoScalingGroupName) => {
      instance = {
        InstanceId: INSTANCE,
        AutoScalingGroupName,
        LifecycleState: "InService",
      };
      await expect(fake.deploy(declare())).rejects.toThrow(
        `already in the Auto Scaling group ${AutoScalingGroupName}`,
      );
      expect(fake.writes).toEqual([]);
    },
  );

  it("sets the protection in the next deploy after that failed", async () => {
    errors.SetInstanceProtection = refusal("ValidationError", 400, "Not now");
    await expect(fake.deploy(declare())).rejects.toThrow("Not now");
    expect(await fake.record("attachment")).toBeDefined();
    await fake.deploy(declare());
    expect(instance!.ProtectedFromScaleIn).toBe(true);
    expect(fake.calls().filter((call) => call === "AttachInstances")).toEqual([
      "AttachInstances",
    ]);
  });

  it("fails when the group terminates the new instance", async () => {
    joining = ["Pending", "Terminating"];
    await expect(fake.deploy(declare())).rejects.toThrow("Terminating");
    instance = undefined;
    joining = ["InService"];
    await fake.deploy(declare());
    expect(fake.calls()).toEqual([
      "AttachInstances",
      "AttachInstances",
      "SetInstanceProtection",
    ]);
  });

  it("corrects and changes the protection", async () => {
    await fake.deploy(declare());
    instance!.ProtectedFromScaleIn = false;
    await fake.deployWithDrift(declare());
    expect(instance!.ProtectedFromScaleIn).toBe(true);
    await fake.deploy(declare(false));
    expect(instance!.ProtectedFromScaleIn).toBe(false);
  });

  it("detaches once and makes the group smaller", async () => {
    await fake.deploy(declare());
    expect(desired).toBe(2);
    await fake.destroy();
    expect(desired).toBe(1);
    expect(fake.writes.slice(2)).toEqual([
      [
        "DetachInstances",
        {
          AutoScalingGroupName: GROUP,
          InstanceIds: [INSTANCE],
          ShouldDecrementDesiredCapacity: true,
        },
      ],
    ]);
  });

  it("leaves an instance alone that moved to another group", async () => {
    await fake.deploy(declare());
    instance!.AutoScalingGroupName = "other";
    await fake.destroy();
    expect(fake.calls()).not.toContain("DetachInstances");
  });

  it.each([
    ["Standby", "on standby"],
    ["Warmed:Stopped", "in the warm pool"],
  ])("doesn't detach an instance in the state %s", async (state, message) => {
    await fake.deploy(declare());
    instance!.LifecycleState = state;
    await fake.destroy().catch(() => {});
    expect(fake.reported()).toContain(message);
    expect(fake.calls()).not.toContain("DetachInstances");
    expect(await fake.record("attachment")).toBeDefined();
  });

  it("explains a refusal because of the minimum size", async () => {
    await fake.deploy(declare());
    errors.DetachInstances = refusal("ValidationError", 400, "Too small.");
    await fake.destroy().catch(() => {});
    expect(fake.reported()).toContain("lower MinSize first");
    expect(await fake.record("attachment")).toBeDefined();
  });

  it("refuses another instance", async () => {
    await fake.deploy(declare());
    await expect(
      fake.deploy(declare(true, { InstanceId: "i-0fedcba9876543210" })),
    ).rejects.toThrow("belongs to one instance");
    expect(fake.calls()).not.toContain("DetachInstances");
  });
});
