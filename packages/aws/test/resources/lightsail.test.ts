import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import {
  LightsailDisk,
  LightsailGeneratedKeyPair,
  LightsailInstance,
  LightsailKeyPair,
  LightsailStaticIp,
} from "src/resources/lightsail";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";
import { secretStore } from "./secret-store";

type Live = Record<string, any>;
const PRIVATE_KEY = "private-key-text";

let instances: Map<string, Live>;
let disks: Map<string, Live>;
let ips: Map<string, Live>;
let keys: Map<string, Live>;
/** The errors that the next calls throw, before or after they take effect. */
let failures: Record<string, Error[]>;
/** The answer of the next call in place of one without operations. */
let answers: Record<string, object>;
/** How many reads don't show a change yet. */
let lag: number;
let delayed: { reads: number; apply: () => void }[];
let store: ReturnType<typeof secretStore>;
let fake: ReturnType<typeof fakeDeploys>;

const lost = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
const named = (all: Map<string, Live>, name: string): Live => {
  const live = all.get(name);
  if (!live) throw awsError("NotFoundException", `No ${name}`, 404);
  return live;
};
const tagsOf = (tags?: object[]) => tags ?? [];
const fromAddOn = (request: any) => ({
  name: request.addOnType,
  status: "Enabled",
  snapshotTimeOfDay: "06:00",
  ...request.autoSnapshotAddOnRequest,
  ...request.stopInstanceOnIdleRequest,
});

/** A call that takes effect only after some reads, as in Lightsail. */
const change = (name: string, apply: (input: any) => void) => (input: any) => {
  const before = failures[name]?.shift();
  if (before) throw before;
  const answer = answers[name];
  delete answers[name];
  if (answer) return answer;
  if (lag) delayed.push({ reads: lag, apply: () => apply(input) });
  else apply(input);
  const after = failures[`${name}:reply`]?.shift();
  if (after) throw after;
  return { operations: [{ status: "Started" }] };
};
const read =
  <T>(get: (input: any) => T) =>
  (input: any) => {
    for (const entry of delayed.splice(0)) {
      if (entry.reads-- > 0) delayed.push(entry);
      else entry.apply();
    }
    return get(input);
  };
const withName = (input: any) =>
  [instances, disks, ips, keys]
    .map((all) => all.get(input.resourceName))
    .find(Boolean)!;

const createInstance = (input: any) => {
  const name = input.instanceNames[0];
  instances.set(name, {
    name,
    arn: `arn:${name}`,
    blueprintId: input.blueprintId,
    bundleId: input.bundleId,
    ipAddressType: input.ipAddressType ?? "dualstack",
    state: { name: "running" },
    publicIpAddress: "203.0.113.1",
    username: "ubuntu",
    metadataOptions: {
      httpTokens: "optional",
      httpEndpoint: "enabled",
      httpPutResponseHopLimit: 1,
      httpProtocolIpv6: "disabled",
    },
    addOns: (input.addOns ?? []).map(fromAddOn),
    tags: tagsOf(input.tags),
  });
};
const createDisk = (input: any) => {
  disks.set(input.diskName, {
    name: input.diskName,
    arn: `arn:${input.diskName}`,
    sizeInGb: input.sizeInGb,
    state: "available",
    isAttached: false,
    addOns: (input.addOns ?? []).map(fromAddOn),
    tags: tagsOf(input.tags),
  });
};

beforeEach(() => {
  instances = new Map();
  disks = new Map();
  ips = new Map();
  keys = new Map();
  failures = {};
  answers = {};
  lag = 0;
  delayed = [];
  store = secretStore();
  fake = fakeDeploys(
    sdkClient("lightsail", "LightsailClient"),
    [
      LightsailDisk,
      LightsailGeneratedKeyPair,
      LightsailInstance,
      LightsailKeyPair,
      LightsailStaticIp,
      store.Store,
    ],
    {
      GetInstance: read((i) => ({
        instance: named(instances, i.instanceName),
      })),
      GetDisk: read((i) => ({ disk: named(disks, i.diskName) })),
      GetStaticIp: read((i) => ({ staticIp: named(ips, i.staticIpName) })),
      GetKeyPair: read((i) => ({ keyPair: named(keys, i.keyPairName) })),
      CreateInstances: change("CreateInstances", createInstance),
      CreateInstancesFromSnapshot: change(
        "CreateInstancesFromSnapshot",
        createInstance,
      ),
      UpdateInstanceMetadataOptions: change(
        "UpdateInstanceMetadataOptions",
        // Forgets what the request leaves out, which AWS may do.
        ({ instanceName, ...options }) => {
          named(instances, instanceName).metadataOptions = options;
        },
      ),
      SetIpAddressType: change("SetIpAddressType", (i) => {
        named(instances, i.resourceName).ipAddressType = i.ipAddressType;
      }),
      DeleteInstance: change("DeleteInstance", (i) => {
        instances.delete(i.instanceName);
      }),
      CreateDisk: change("CreateDisk", createDisk),
      CreateDiskFromSnapshot: change("CreateDiskFromSnapshot", createDisk),
      AttachDisk: change("AttachDisk", (i) => {
        named(instances, i.instanceName);
        Object.assign(named(disks, i.diskName), {
          state: "in-use",
          isAttached: true,
          attachedTo: i.instanceName,
          path: i.diskPath,
        });
      }),
      DetachDisk: change("DetachDisk", (i) => {
        const disk = named(disks, i.diskName);
        disk.state = "available";
        disk.isAttached = false;
        delete disk.attachedTo;
        delete disk.path;
      }),
      DeleteDisk: change("DeleteDisk", (i) => {
        disks.delete(i.diskName);
      }),
      AllocateStaticIp: change("AllocateStaticIp", (i) => {
        ips.set(i.staticIpName, {
          name: i.staticIpName,
          ipAddress: "203.0.113.9",
          isAttached: false,
        });
      }),
      AttachStaticIp: change("AttachStaticIp", (i) => {
        named(instances, i.instanceName);
        const ip = named(ips, i.staticIpName);
        Object.assign(ip, { isAttached: true, attachedTo: i.instanceName });
      }),
      DetachStaticIp: change("DetachStaticIp", (i) => {
        const ip = named(ips, i.staticIpName);
        ip.isAttached = false;
        delete ip.attachedTo;
      }),
      ReleaseStaticIp: change("ReleaseStaticIp", (i) => {
        ips.delete(i.staticIpName);
      }),
      ImportKeyPair: change("ImportKeyPair", (i) => {
        keys.set(i.keyPairName, { name: i.keyPairName, fingerprint: "aa" });
      }),
      CreateKeyPair(i) {
        change("CreateKeyPair", ({ keyPairName, tags }) => {
          keys.set(keyPairName, { name: keyPairName, tags });
        })(i);
        return { privateKeyBase64: PRIVATE_KEY };
      },
      DeleteKeyPair: change("DeleteKeyPair", (i) => {
        keys.delete(i.keyPairName);
      }),
      TagResource: change("TagResource", (i) => {
        const live = withName(i);
        const names = i.tags.map(({ key }: any) => key);
        live.tags = [
          ...tagsOf(live.tags).filter(({ key }: any) => !names.includes(key)),
          ...i.tags,
        ];
      }),
      UntagResource: change("UntagResource", (i) => {
        const live = withName(i);
        live.tags = live.tags.filter(
          ({ key }: any) => !i.tagKeys.includes(key),
        );
      }),
      EnableAddOn: change("EnableAddOn", (i) => {
        const live = withName(i);
        live.addOns = [
          ...(live.addOns ?? []).filter(
            ({ name }: any) => name !== i.addOnRequest.addOnType,
          ),
          fromAddOn(i.addOnRequest),
        ];
      }),
      DisableAddOn: change("DisableAddOn", (i) => {
        const live = withName(i);
        live.addOns = live.addOns.filter(
          ({ name }: any) => name !== i.addOnType,
        );
      }),
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const written = async () =>
  JSON.stringify([await fake.runtime.state.values(), fake.events]);

type ConfigOf<T extends abstract new (...args: any) => any> = NonNullable<
  ConstructorParameters<T>[1]
>["config"];
const other = (name: string) =>
  createInstance({ instanceNames: [name], bundleId: "small_3_0" });

describe("LightsailInstance", () => {
  const deploy = (config: Partial<ConfigOf<typeof LightsailInstance>> = {}) =>
    fake.deploy(() => {
      new LightsailInstance("web", {
        config: {
          InstanceName: "web",
          AvailabilityZone: "eu-west-1a",
          BlueprintId: "ubuntu_24_04",
          BundleId: "small_3_0",
          ...config,
        } as any,
      });
    });

  it("creates an instance once, and deletes it once", async () => {
    lag = 2;
    await deploy({ HttpTokens: "required", Tags: { team: "web" } });
    expect(fake.takeWrites()).toEqual([
      [
        "CreateInstances",
        expect.objectContaining({
          instanceNames: ["web"],
          blueprintId: "ubuntu_24_04",
          tags: [{ key: "team", value: "web" }],
        }),
      ],
      [
        "UpdateInstanceMetadataOptions",
        {
          instanceName: "web",
          httpTokens: "required",
          httpEndpoint: "enabled",
          httpPutResponseHopLimit: 1,
          httpProtocolIpv6: "disabled",
        },
      ],
    ]);
    await deploy({ HttpTokens: "required", Tags: { team: "web" } });
    expect(calls()).toEqual([]);

    await fake.destroy();
    expect(fake.takeWrites()).toEqual([
      ["DeleteInstance", { instanceName: "web", forceDeleteAddOns: true }],
    ]);
    expect(instances.size).toBe(0);
  });

  it("doesn't take over an instance, also after a lost answer", async () => {
    other("web");
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    expect(calls()).toEqual([]);

    instances.clear();
    failures["CreateInstances:reply"] = [lost()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    expect(calls()).toEqual(["CreateInstances"]);
    await fake.destroy().catch(() => {});
    expect(calls()).toEqual([]);
    expect(instances.size).toBe(1);
  });

  it("reports an operation that failed", async () => {
    answers.CreateInstances = {
      operations: [{ status: "Failed", errorDetails: "No capacity" }],
    };
    await expect(deploy()).rejects.toThrow("No capacity");
  });

  it("copies a snapshot, and refuses settings that don't go together", async () => {
    await expect(deploy({ InstanceSnapshotName: "backup" })).rejects.toThrow(
      "Set either BlueprintId",
    );
    await expect(
      deploy({ BlueprintId: undefined, SourceInstanceName: "old" }),
    ).rejects.toThrow("needs SourceInstanceName, and either RestoreDate");
    expect(calls()).toEqual([]);
    await deploy({ BlueprintId: undefined, InstanceSnapshotName: "backup" });
    expect(calls()).toEqual(["CreateInstancesFromSnapshot"]);
  });

  it("refuses another bundle until Lightsail has it", async () => {
    await deploy();
    calls();
    await expect(deploy({ BundleId: "large_3_0" })).rejects.toThrow(
      "web has the bundle small_3_0",
    );
    expect(calls()).toEqual([]);
    instances.get("web")!.bundleId = "large_3_0";
    await expect(deploy()).rejects.toThrow("web has the bundle large_3_0");
    await deploy({ BundleId: "large_3_0" });
    expect(calls()).toEqual([]);
  });

  it("changes the IP address type, but not to or from ipv6", async () => {
    await deploy({ IpAddressType: "dualstack" });
    calls();
    await expect(deploy({ IpAddressType: "ipv6" })).rejects.toThrow(
      "also changes its bundle",
    );
    expect(calls()).toEqual([]);
    await deploy({ IpAddressType: "ipv4" });
    expect(calls()).toEqual(["SetIpAddressType"]);
    await expect(deploy()).rejects.toThrow("no call that resets IpAddressType");
  });

  it("changes add-ons and tags, and undoes a change from outside", async () => {
    const config = {
      AddOns: [
        {
          addOnType: "AutoSnapshot",
          autoSnapshotAddOnRequest: { snapshotTimeOfDay: "03:00" },
        },
      ],
      Tags: { team: "web" },
    } as const;
    lag = 1;
    await deploy();
    calls();
    await deploy(config as any);
    expect(calls()).toEqual(["EnableAddOn", "TagResource"]);
    instances.get("web")!.addOns[0].snapshotTimeOfDay = "09:00";
    instances.get("web")!.tags.push({ key: "extra", value: "1" });
    await deploy(config as any);
    expect(calls()).toEqual(["EnableAddOn", "UntagResource"]);
    await deploy();
    expect(calls()).toEqual(["DisableAddOn", "UntagResource"]);
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("refuses to replace the instance", async () => {
    await deploy();
    calls();
    await expect(deploy({ AvailabilityZone: "eu-west-1b" })).rejects.toThrow(
      "AvailabilityZone",
    );
    expect(calls()).toEqual([]);
  });

  it("takes the script only as a credential", async () => {
    vi.stubEnv("SCRIPT", "password=hunter2");
    await expect(deploy({ UserData: "password=hunter2" })).rejects.toThrow(
      "must be a credential",
    );
    const source = () =>
      new sources.Env("script", { config: { key: "SCRIPT", version: "1" } });
    await fake.deploy(() => {
      new LightsailInstance("web", {
        config: {
          InstanceName: "web",
          AvailabilityZone: "eu-west-1a",
          BlueprintId: "ubuntu_24_04",
          BundleId: "small_3_0",
          UserData: source().credentials.value,
        },
      });
    });
    expect(fake.takeWrites()[0]![1].userData).toBe("password=hunter2");
    expect(await written()).not.toContain("hunter2");
  });
});

describe("LightsailDisk", () => {
  const deploy = (config: Partial<ConfigOf<typeof LightsailDisk>> = {}) =>
    fake.deploy(() => {
      new LightsailDisk("data", {
        config: {
          DiskName: "data",
          AvailabilityZone: "eu-west-1a",
          SizeInGb: 32,
          ...config,
        } as any,
      });
    });
  const attached = { AttachedTo: "web", Path: "/dev/xvdf" };
  const stop = (name: string) =>
    (instances.get(name)!.state = { name: "stopped" });

  it("creates and attaches a disk, each once", async () => {
    other("web");
    lag = 2;
    await deploy(attached);
    expect(calls()).toEqual(["CreateDisk", "AttachDisk"]);
    await deploy(attached);
    expect(calls()).toEqual([]);
  });

  it("keeps a disk that it couldn't attach, and attaches it later", async () => {
    await expect(deploy(attached)).rejects.toThrow("couldn't configure it");
    expect(calls()).toEqual(["CreateDisk", "AttachDisk"]);
    other("web");
    await deploy(attached);
    expect(calls()).toEqual(["AttachDisk"]);
    expect(disks.get("data")!.attachedTo).toBe("web");
  });

  it("moves a disk only from a stopped instance to one that exists", async () => {
    other("web");
    await deploy(attached);
    calls();
    const moved = { ...attached, AttachedTo: "api" };
    await expect(deploy(moved)).rejects.toThrow("no instance named api");
    other("api");
    await expect(deploy(moved)).rejects.toThrow("only from a stopped instance");
    expect(calls()).toEqual([]);
    stop("web");
    lag = 1;
    await deploy(moved);
    expect(calls()).toEqual(["DetachDisk", "AttachDisk"]);
    expect(disks.get("data")!.attachedTo).toBe("api");
  });

  it("detaches only what config attached", async () => {
    other("web");
    other("api");
    stop("web");
    await deploy(attached);
    calls();
    await deploy();
    expect(calls()).toEqual(["DetachDisk"]);
    Object.assign(disks.get("data")!, {
      isAttached: true,
      attachedTo: "api",
      path: "/dev/xvdg",
    });
    await deploy();
    await deploy({ Tags: { a: "1" } });
    expect(calls()).toEqual(["TagResource"]);
    expect(disks.get("data")!.attachedTo).toBe("api");
  });

  it("deletes an attached disk only when its instance is stopped", async () => {
    other("web");
    await deploy(attached);
    calls();
    await expect(fake.destroy()).rejects.toThrow(
      "only from a stopped instance",
    );
    expect(calls()).toEqual([]);
    stop("web");
    lag = 1;
    await fake.destroy();
    expect(calls()).toEqual(["DetachDisk", "DeleteDisk"]);
    expect(disks.size).toBe(0);
  });

  it("refuses to replace a disk, or to attach it without a path", async () => {
    await expect(deploy({ AttachedTo: "web" })).rejects.toThrow(
      "needs both AttachedTo and Path",
    );
    await deploy();
    calls();
    await expect(deploy({ SizeInGb: 64 })).rejects.toThrow("can't resize");
    expect(calls()).toEqual([]);
  });
});

describe("LightsailStaticIp", () => {
  const deploy = (AttachedTo?: string) =>
    fake.deploy(() => {
      new LightsailStaticIp("ip", {
        config: { StaticIpName: "main-ip", ...(AttachedTo && { AttachedTo }) },
      });
    });

  it("allocates, attaches, moves and releases an address", async () => {
    other("web");
    other("api");
    lag = 1;
    await deploy("web");
    expect(calls()).toEqual(["AllocateStaticIp", "AttachStaticIp"]);
    await deploy("web");
    expect(calls()).toEqual([]);
    await expect(deploy("typo-name")).rejects.toThrow("no instance named");
    expect(calls()).toEqual([]);
    await deploy("api");
    expect(calls()).toEqual(["DetachStaticIp", "AttachStaticIp"]);
    await deploy();
    expect(calls()).toEqual(["DetachStaticIp"]);
    await fake.destroy();
    expect(calls()).toEqual(["ReleaseStaticIp"]);
  });

  it("leaves an attachment alone that config doesn't set", async () => {
    other("web");
    await deploy();
    Object.assign(ips.get("main-ip")!, { isAttached: true, attachedTo: "web" });
    calls();
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("doesn't take over an address", async () => {
    ips.set("main-ip", { name: "main-ip", ipAddress: "203.0.113.9" });
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });
});

describe("LightsailKeyPair", () => {
  const deploy = (PublicKeyBase64: string, Tags?: Record<string, string>) =>
    fake.deploy(() => {
      new LightsailKeyPair("key", {
        config: { KeyPairName: "ops", PublicKeyBase64, ...(Tags && { Tags }) },
      });
    });

  it("imports a public key, and refuses a private one", async () => {
    await expect(deploy("-----BEGIN OPENSSH PRIVATE KEY-----")).rejects.toThrow(
      "this is a private key",
    );
    await expect(
      deploy(Buffer.from("-----BEGIN RSA PRIVATE KEY").toString("base64")),
    ).rejects.toThrow("this is a private key");
    expect(calls()).toEqual([]);
    lag = 1;
    await deploy("ssh-rsa AAAA", { team: "ops" });
    expect(calls()).toEqual(["ImportKeyPair", "TagResource"]);
    await expect(deploy("ssh-rsa BBBB", { team: "ops" })).rejects.toThrow(
      "can't change PublicKeyBase64",
    );
    expect(calls()).toEqual([]);
    await fake.destroy();
    expect(calls()).toEqual(["DeleteKeyPair"]);
  });

  it("doesn't take over a key pair", async () => {
    keys.set("ops", { name: "ops" });
    await expect(deploy("ssh-rsa AAAA")).rejects.toThrow("take over");
    expect(calls()).toEqual([]);
  });
});

describe("LightsailGeneratedKeyPair", () => {
  const deploy = (...stores: string[]) =>
    fake.deploy(() => {
      const key = new LightsailGeneratedKeyPair("key", {
        config: { KeyPairName: "ops" },
      });
      for (const Name of stores) {
        new store.Store(Name, {
          config: { Name, Value: key.credentials.PrivateKeyBase64 },
        });
      }
    });

  it("gives the private key to another resource, and writes it nowhere", async () => {
    await deploy("one");
    await deploy("one");
    expect(store.received).toEqual([PRIVATE_KEY]);
    expect(calls()).toEqual(["CreateKeyPair"]);
    expect(await written()).toContain("ops");
    expect(await written()).not.toContain(PRIVATE_KEY);
    await expect(deploy("one", "two")).rejects.toThrow(
      "declare another LightsailGeneratedKeyPair",
    );
    expect(calls()).toEqual([]);
  });

  it("doesn't delete a key pair whose create has an unknown outcome", async () => {
    failures["CreateKeyPair:reply"] = [lost()];
    await expect(deploy()).rejects.toThrow();
    await fake.destroy().catch(() => {});
    expect(calls()).toEqual(["CreateKeyPair"]);
    expect(keys.size).toBe(1);
  });
});
