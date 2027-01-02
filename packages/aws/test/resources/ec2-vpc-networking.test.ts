import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import { AwsNetworkError } from "@notation/blueprints-aws-ec2";
import {
  EC2ManagedPrefixList,
  EC2NetworkAclEntry,
  EC2NetworkInterface,
  EC2VolumeAttachment,
  EC2VpcCidrBlockAssociation,
  EC2VpcEndpointService,
  EC2VpcPeeringConnection,
} from "src/resources/ec2";
import { awsFailure, fails, mockClient } from "../mock-client";

const ec2 = vi.hoisted(() => ({ current: undefined as any }));
vi.mock("src/resources/ec2/client", () => ({
  ec2Client: () => ec2.current.client,
}));

const mock = mockClient();
ec2.current = mock;
const { answers, names, inputs } = mock;

const missing = (code: string) => awsFailure(code, { code, kind: "not found" });
const lostReply = () =>
  new AwsNetworkError({ service: "ec2", call: "Test", message: "reset" });
const noState = {} as any;

/** Runs an operation once, and returns its pending error. */
async function pending(run: Promise<unknown>): Promise<any> {
  const error = await run.then(
    () => new Error("The operation ended"),
    (caught) => caught,
  );
  if (!ResourceOperationPendingError.is(error)) throw error;
  return error;
}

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

const derive = async (subject: BaseResource, config: object) =>
  subject.deriveParams!({ id: "subject", config, deps: {} } as any);

beforeEach(() => {
  mock.reset();
  vi.stubEnv("AWS_REGION", "eu-west-2");
});
afterEach(() => vi.unstubAllEnvs());

describe("EC2VolumeAttachment", () => {
  const key = { VolumeId: "vol-1", InstanceId: "i-1", Device: "/dev/sdh" };
  const subject: BaseResource = new EC2VolumeAttachment("a", { config: key });
  let volume: any;
  const attach = (State: string, more: object = {}) => {
    volume.Attachments = [{ ...key, State, ...more }];
  };

  beforeEach(() => {
    volume = { VolumeId: "vol-1", State: "available", Attachments: [] };
    answers.describeVolumes = () => ({ Volumes: [volume] });
  });

  it("attaches the volume", async () => {
    await subject.create({ ...key, EbsCardIndex: 1 });
    expect(inputs("attachVolume")).toEqual([{ ...key, EbsCardIndex: 1 }]);
  });

  it("waits for a volume that EC2 still creates", async () => {
    volume.State = "creating";
    await pending(subject.create(key));
    expect(names()).not.toContain("attachVolume");
  });

  it("doesn't take over an attachment to the instance", async () => {
    attach("attached", { Device: "/dev/sdx" });
    await expect(subject.create(key)).rejects.toThrow(
      /already attached to i-1 as \/dev\/sdx/,
    );
    expect(names()).toEqual(["describeVolumes"]);
  });

  it("can't tell who attached the volume after a lost reply", async () => {
    answers.attachVolume = fails(lostReply());
    await expect(subject.create(key)).rejects.toThrow(
      ResourceCreationUnknownError,
    );
  });

  it("knows that a failed read before the create made nothing", async () => {
    answers.describeVolumes = fails(lostReply());
    const error = await subject.create(key).catch((caught) => caught);
    expect(ResourceCreationUnknownError.is(error)).toBe(false);
  });

  it("waits until the volume is attached", async () => {
    attach("attaching");
    await pending(subject.read!(key, undefined, key));
    attach("attached", { DeleteOnTermination: true });
    expect(await subject.read!(key, undefined, key)).toEqual({
      ...key,
      DeleteOnTermination: true,
    });
  });

  it("is missing when the volume is on another device", async () => {
    attach("attached", { Device: "/dev/sdx" });
    await expect(subject.read!(key, undefined, key)).rejects.toThrow(
      ResourceNotFoundError,
    );
  });

  it("detaches the volume without force, and waits", async () => {
    attach("attached");
    answers.detachVolume = () => attach("detaching");
    const first = await pending(subject.delete(key, noState));
    expect(inputs("detachVolume")).toEqual([key]);
    volume.Attachments = [];
    await subject.delete(key, noState, first.callbackContext);
    expect(inputs("detachVolume")).toHaveLength(1);
  });

  it("asks to unmount a volume that stays in use", async () => {
    attach("busy");
    await expect(
      settle((context) => subject.delete(key, noState, context)),
    ).rejects.toThrow(/still uses the volume vol-1. Unmount it/);
    expect(inputs("detachVolume")).toEqual([key]);
  });

  it("goes on when the volume is already being detached", async () => {
    attach("detaching");
    answers.detachVolume = fails(
      awsFailure("detaching", { code: "IncorrectState" }),
    );
    await pending(subject.delete(key, noState));
  });

  it("succeeds when the attachment is gone", async () => {
    answers.detachVolume = fails(
      awsFailure("available", { code: "IncorrectState" }),
    );
    await subject.delete(key, noState);
  });

  it("reports a refusal while the volume stays attached", async () => {
    attach("attached");
    const refusal = awsFailure("root volume", {
      code: "OperationNotPermitted",
    });
    answers.detachVolume = fails(refusal);
    await expect(subject.delete(key, noState)).rejects.toThrow(/root volume/);
  });
});

describe("EC2NetworkInterface", () => {
  const config = { SubnetId: "subnet-1" };
  const subject: BaseResource = new EC2NetworkInterface("eni", { config });
  const key = { NetworkInterfaceId: "eni-1" };
  let live: any;

  beforeEach(() => {
    live = {
      ...key,
      ...config,
      PrivateIpAddress: "10.0.0.4",
      PrivateIpAddresses: [
        { Primary: true, PrivateIpAddress: "10.0.0.4" },
        { Primary: false, PrivateIpAddress: "10.0.0.5" },
      ],
      Groups: [{ GroupId: "sg-1" }, { GroupId: "sg-2" }],
      Description: "",
      SourceDestCheck: true,
      TagSet: [],
    };
    answers.createNetworkInterface = () => ({ NetworkInterface: key });
    answers.describeNetworkInterfaces = () => ({ NetworkInterfaces: [live] });
  });

  const update = (patch: any, params: any = patch) =>
    subject.update!(key, patch, { ...config, ...params }, noState);

  it("makes one interface with a token after a lost reply", async () => {
    let attempts = 0;
    answers.createNetworkInterface = () => {
      if (attempts++ === 0) throw lostReply();
      return { NetworkInterface: key };
    };
    const params = { ...config, Ipv6Addresses: ["2001:db8::1"], Tags: {} };
    expect(await settle((at) => subject.create(params, at))).toEqual(key);
    const [first, second] = inputs("createNetworkInterface");
    expect(second).toEqual(first);
    expect(first).toMatchObject({
      ...config,
      Ipv6Addresses: [{ Ipv6Address: "2001:db8::1" }],
      ClientToken: expect.any(String),
    });
  });

  it("sets what the create doesn't take, and takes no used address", async () => {
    await subject.create({
      ...config,
      SecondaryPrivateIpAddresses: ["10.0.0.5", "10.0.0.6"],
      SourceDestCheck: false,
    });
    expect(inputs("createNetworkInterface")[0]).not.toHaveProperty(
      "SourceDestCheck",
    );
    expect(inputs("assignPrivateIpAddresses")).toEqual([
      {
        ...key,
        PrivateIpAddresses: ["10.0.0.6"],
        AllowReassignment: false,
      },
    ]);
    expect(inputs("modifyNetworkInterfaceAttribute")).toEqual([
      { ...key, SourceDestCheck: { Value: false } },
    ]);
  });

  it("creates with one list or count for each family, and adds the rest", async () => {
    await subject.create({
      ...config,
      SecondaryPrivateIpAddressCount: 2,
      Ipv4Prefixes: ["10.0.0.32/28"],
      Ipv6Addresses: ["2001:db8::1"],
      Ipv6Prefixes: ["2001:db8:0:0:1::/80"],
    });
    const [created] = inputs("createNetworkInterface");
    expect(created).toMatchObject({
      SecondaryPrivateIpAddressCount: 2,
      Ipv6Addresses: [{ Ipv6Address: "2001:db8::1" }],
    });
    expect(created.Ipv4Prefixes).toBeUndefined();
    expect(created.Ipv6Prefixes).toBeUndefined();
    expect(inputs("assignPrivateIpAddresses")).toEqual([
      { ...key, Ipv4Prefixes: ["10.0.0.32/28"], AllowReassignment: false },
    ]);
    expect(inputs("assignIpv6Addresses")).toEqual([
      { ...key, Ipv6Prefixes: ["2001:db8:0:0:1::/80"] },
    ]);
    expect(names()).not.toContain("unassignPrivateIpAddresses");
  });

  it("goes on with the same interface after a lost second reply", async () => {
    let attempts = 0;
    answers.modifyNetworkInterfaceAttribute = () => {
      if (attempts++ === 0) throw lostReply();
    };
    const params = { ...config, SourceDestCheck: false };
    await settle((context) => subject.create(params, context));
    expect(inputs("createNetworkInterface")).toHaveLength(1);
    expect(attempts).toBe(2);
  });

  it("deletes the new interface when EC2 refuses an address", async () => {
    answers.assignPrivateIpAddresses = fails(awsFailure("in use"));
    await expect(
      subject.create({ ...config, SecondaryPrivateIpAddresses: ["10.0.0.9"] }),
    ).rejects.toThrow(/in use/);
    expect(names().at(-1)).toBe("deleteNetworkInterface");
  });

  it("reads the lists in the order of the config", async () => {
    live.SubnetId = "subnet-2";
    const read: any = await subject.read!(key, undefined, {
      ...config,
      Groups: ["sg-2", "sg-1"],
      ConnectionTrackingSpecification: { UdpTimeout: 60 },
    });
    expect(read).toMatchObject({
      PrivateIpAddress: "10.0.0.4",
      SecondaryPrivateIpAddresses: ["10.0.0.5"],
      Groups: ["sg-2", "sg-1"],
      EnablePrimaryIpv6: false,
    });
    expect(read).not.toHaveProperty("SubnetId");
  });

  it("changes one attribute in a call", async () => {
    await update({
      Description: "web",
      Groups: ["sg-3"],
      SourceDestCheck: undefined,
    });
    expect(inputs("modifyNetworkInterfaceAttribute")).toEqual([
      { ...key, Description: { Value: "web" } },
      { ...key, Groups: ["sg-3"] },
      { ...key, SourceDestCheck: { Value: true } },
    ]);
    expect(names()).not.toContain("unassignPrivateIpAddresses");
  });

  it("sends the other timeouts back", async () => {
    live.ConnectionTrackingConfiguration = {
      TcpEstablishedTimeout: 600,
      UdpTimeout: 30,
    };
    await update({ ConnectionTrackingSpecification: { UdpTimeout: 60 } });
    expect(
      inputs("modifyNetworkInterfaceAttribute")[0]
        .ConnectionTrackingSpecification,
    ).toEqual({ TcpEstablishedTimeout: 600, UdpTimeout: 60 });
  });

  it("adds addresses before it removes any", async () => {
    live.Ipv6Addresses = [{ Ipv6Address: "2001:db8::1" }];
    const patch = {
      SecondaryPrivateIpAddresses: ["10.0.0.6"],
      Ipv6Addresses: ["2001:db8::2"],
      EnablePrimaryIpv6: true,
    };
    await update(patch);
    expect(names().slice(1)).toEqual([
      "assignPrivateIpAddresses",
      "assignIpv6Addresses",
      "unassignPrivateIpAddresses",
      "unassignIpv6Addresses",
      "modifyNetworkInterfaceAttribute",
    ]);
    // Never the primary address.
    expect(inputs("unassignPrivateIpAddresses")[0].PrivateIpAddresses).toEqual([
      "10.0.0.5",
    ]);
  });

  it("sends addresses and prefixes in separate calls", async () => {
    live.Ipv4Prefixes = [{ Ipv4Prefix: "10.0.0.32/28" }];
    live.Ipv6Addresses = [{ Ipv6Address: "2001:db8::1" }];
    live.Ipv6Prefixes = [{ Ipv6Prefix: "2001:db8:0:0:1::/80" }];
    await update({
      SecondaryPrivateIpAddresses: ["10.0.0.6"],
      Ipv4Prefixes: ["10.0.0.48/28"],
      Ipv6Addresses: ["2001:db8::2"],
      Ipv6Prefixes: ["2001:db8:0:0:2::/80"],
    });
    const lists = (name: string) =>
      inputs(name).map(
        ({ NetworkInterfaceId, AllowReassignment, ...rest }) => rest,
      );
    expect(lists("assignPrivateIpAddresses")).toEqual([
      { PrivateIpAddresses: ["10.0.0.6"] },
      { Ipv4Prefixes: ["10.0.0.48/28"] },
    ]);
    expect(lists("assignIpv6Addresses")).toEqual([
      { Ipv6Addresses: ["2001:db8::2"] },
      { Ipv6Prefixes: ["2001:db8:0:0:2::/80"] },
    ]);
    expect(lists("unassignPrivateIpAddresses")).toEqual([
      { PrivateIpAddresses: ["10.0.0.5"] },
      { Ipv4Prefixes: ["10.0.0.32/28"] },
    ]);
    expect(lists("unassignIpv6Addresses")).toEqual([
      { Ipv6Addresses: ["2001:db8::1"] },
      { Ipv6Prefixes: ["2001:db8:0:0:1::/80"] },
    ]);
  });

  it("removes no address when EC2 refuses a new one", async () => {
    answers.assignPrivateIpAddresses = fails(awsFailure("in use"));
    await expect(
      update({ SecondaryPrivateIpAddresses: ["10.0.0.6"] }),
    ).rejects.toThrow(/in use/);
    expect(names()).not.toContain("unassignPrivateIpAddresses");
  });

  it("doesn't delete an interface that is attached", async () => {
    answers.deleteNetworkInterface = fails(
      awsFailure("in use", { code: "InvalidNetworkInterface.InUse" }),
    );
    live.Attachment = { Status: "attached", InstanceId: "i-1" };
    await expect(subject.delete(key, noState)).rejects.toThrow(
      /still attached to i-1. Detach it/,
    );
    live.Attachment.Status = "detaching";
    await pending(subject.delete(key, noState));
  });

  it("refuses to remove what EC2 can't reset", () => {
    const reject = (previous: object, desired: object) =>
      subject.rejectChange!(
        { ...config, ...previous },
        { ...config, ...desired },
        { replace: false },
      );
    expect(reject({ EnablePrimaryIpv6: true }, {})).toMatch(
      /EnablePrimaryIpv6/,
    );
    expect(
      reject(
        { ConnectionTrackingSpecification: { UdpTimeout: 60 } },
        { ConnectionTrackingSpecification: { UdpStreamTimeout: 60 } },
      ),
    ).toMatch(/ConnectionTrackingSpecification.UdpTimeout/);
    // Deploy then leaves the addresses alone.
    expect(
      reject({ SecondaryPrivateIpAddresses: ["10.0.0.5"] }, {}),
    ).toBeUndefined();
  });

  it("refuses a count together with a list", async () => {
    await expect(
      derive(subject, { Ipv6AddressCount: 1, Ipv6Addresses: [] }),
    ).rejects.toThrow(/either Ipv6AddressCount or Ipv6Addresses/);
    await expect(
      derive(subject, { Ipv6AddressCount: 1, Ipv6PrefixCount: 1 }),
    ).rejects.toThrow(/either Ipv6AddressCount or Ipv6PrefixCount/);
  });
});

describe("EC2ManagedPrefixList", () => {
  const config = {
    PrefixListName: "offices",
    AddressFamily: "IPv4" as const,
    MaxEntries: 3,
  };
  const a = { Cidr: "10.1.0.0/16", Description: "a" };
  const b = { Cidr: "10.2.0.0/16", Description: "b" };
  const c = { Cidr: "10.3.0.0/16" };
  const subject: BaseResource = new EC2ManagedPrefixList("list", { config });
  const key = { PrefixListId: "pl-1" };
  let live: any;
  let entries: any[];

  // A small EC2, which makes a new version for each change of the entries.
  beforeEach(() => {
    entries = [a, b];
    live = { ...key, ...config, Version: 1, State: "create-complete" };
    answers.createManagedPrefixList = () => ({ PrefixList: key });
    answers.describeManagedPrefixLists = () => ({ PrefixLists: [live] });
    answers.getManagedPrefixListEntries = () => ({ Entries: entries });
    answers.modifyManagedPrefixList = ({
      PrefixListId,
      CurrentVersion,
      AddEntries = [],
      RemoveEntries = [],
      ...settings
    }) => {
      if (CurrentVersion !== undefined) {
        expect(CurrentVersion).toBe(live.Version++);
      }
      const removed = RemoveEntries.map(({ Cidr }: any) => Cidr);
      entries = [
        ...entries.filter(({ Cidr }) => !removed.includes(Cidr)),
        ...AddEntries,
      ];
      Object.assign(live, settings, { State: "modify-complete" });
      expect(entries.length).toBeLessThanOrEqual(live.MaxEntries);
    };
  });

  const update = (params: any, patch: any = params) =>
    settle((context) =>
      subject.update!(key, patch, { ...config, ...params }, noState, context),
    );
  const changes = () =>
    inputs("modifyManagedPrefixList").map(({ PrefixListId, ...rest }) => rest);

  it("creates the list with its entries and a token", async () => {
    const params = { ...config, Entries: [a], Tags: { team: "web" } };
    expect(await subject.create(params)).toEqual(key);
    expect(inputs("createManagedPrefixList")).toEqual([
      {
        ...config,
        Entries: [a],
        ClientToken: expect.any(String),
        TagSpecifications: [
          {
            ResourceType: "prefix-list",
            Tags: [{ Key: "team", Value: "web" }],
          },
        ],
      },
    ]);
  });

  it("reads all pages, and only the entries that are in code", async () => {
    answers.getManagedPrefixListEntries = ({ NextToken }) =>
      NextToken ? { Entries: [b] } : { Entries: [a], NextToken: "2" };
    const params = { ...config, Entries: [b, a] };
    const read: any = await subject.read!(key, undefined, params);
    expect(read.Entries).toEqual([b, a]);
    expect(await subject.read!(key, undefined, config)).not.toHaveProperty(
      "Entries",
    );
  });

  it("waits while EC2 changes the list, and reports a failure", async () => {
    live.State = "create-in-progress";
    await pending(subject.read!(key, undefined, config));
    live = { ...live, State: "create-failed", StateMessage: "no quota" };
    await expect(subject.read!(key, undefined, config)).rejects.toThrow(
      /create-failed for pl-1: no quota/,
    );
    // The next deploy can repair this one.
    live.State = "modify-failed";
    await subject.read!(key, undefined, config);
  });

  it("changes nothing when the list already matches", async () => {
    await update({ Entries: [b, a] });
    expect(changes()).toEqual([]);
  });

  it("grows the list before it adds entries", async () => {
    const d = { Cidr: "10.4.0.0/16" };
    await update({ MaxEntries: 4, Entries: [a, b, c, d] });
    expect(changes()).toEqual([
      { MaxEntries: 4 },
      { CurrentVersion: 1, AddEntries: [c, d] },
    ]);
  });

  it("shrinks the list after it removed entries", async () => {
    await update({ MaxEntries: 1, Entries: [c] });
    expect(changes()).toEqual([
      {
        CurrentVersion: 1,
        AddEntries: [c],
        RemoveEntries: [{ Cidr: a.Cidr }, { Cidr: b.Cidr }],
      },
      { MaxEntries: 1 },
    ]);
  });

  it("removes a range before it adds it with another description", async () => {
    const changed = { ...a, Description: "new" };
    await update({ Entries: [changed, b] });
    expect(changes()).toEqual([
      { CurrentVersion: 1, RemoveEntries: [{ Cidr: a.Cidr }] },
      { CurrentVersion: 2, AddEntries: [changed] },
    ]);
  });

  it("removes more than 100 entries in several requests", async () => {
    live.MaxEntries = 200;
    entries = Array.from({ length: 150 }, (_, i) => ({
      Cidr: `10.9.${i}.0/24`,
    }));
    await update({ MaxEntries: 200, Entries: [a] });
    expect(changes().map(({ RemoveEntries }) => RemoveEntries.length)).toEqual([
      100, 50,
    ]);
    expect(entries).toEqual([a]);
  });

  it("leaves entries that aren't in code", async () => {
    await update({ PrefixListName: "new" });
    expect(changes()).toEqual([{ PrefixListName: "new" }]);
    expect(names()).not.toContain("getManagedPrefixListEntries");
  });

  it("doesn't make a change twice after an interruption", async () => {
    answers.modifyManagedPrefixList = () => {
      live.State = "modify-in-progress";
    };
    const run = (context?: any) =>
      subject.update!(
        key,
        { MaxEntries: 5 },
        { ...config, MaxEntries: 5 },
        noState,
        context,
      );
    let error = await pending(run());
    error = await pending(run(error.callbackContext));
    live.State = "modify-complete";
    // EC2 can answer with the old values for a while.
    error = await pending(run(error.callbackContext));
    live.MaxEntries = 5;
    await run(error.callbackContext);
    expect(changes()).toHaveLength(1);
  });

  it("reports a change that fails", async () => {
    answers.modifyManagedPrefixList = () => {
      Object.assign(live, {
        State: "modify-failed",
        StateMessage: "a security group has too many rules",
      });
    };
    await expect(update({ MaxEntries: 50 })).rejects.toThrow(/too many rules/);
  });

  it("leaves entries to an IPAM that keeps them up to date", async () => {
    live.IpamPrefixListResolverSyncEnabled = true;
    await expect(update({ Entries: [] })).rejects.toThrow(/IPAM keeps/);
    expect(changes()).toEqual([]);
  });

  it("waits until the list is gone", async () => {
    answers.deleteManagedPrefixList = () => {
      live.State = "delete-in-progress";
    };
    const first = await pending(subject.delete(key, noState));
    live.State = "delete-complete";
    await subject.delete(key, noState, first.callbackContext);
    expect(inputs("deleteManagedPrefixList")).toEqual([key]);
  });

  it("reports a delete that fails", async () => {
    answers.deleteManagedPrefixList = () => {
      live.State = "delete-failed";
      live.StateMessage = "in use";
    };
    await expect(subject.delete(key, noState)).rejects.toThrow(/in use/);
  });

  it("says what a delete loses only if the code doesn't have it", () => {
    const { deletes } = EC2ManagedPrefixList as any;
    const loss = deletes ?? (subject as any).deletes;
    expect(loss({ ...config, Entries: [a] })).toBe(false);
    expect(loss(config)).toMatch(/entries of the prefix list/);
  });

  it("refuses entries that don't fit", async () => {
    await expect(
      derive(subject, { ...config, MaxEntries: 1, Entries: [a, b] }),
    ).rejects.toThrow(/Entries has 2 ranges, but MaxEntries is 1/);
    await expect(
      derive(subject, { ...config, Entries: [{ Cidr: "2001:db8::/32" }] }),
    ).rejects.toThrow(/isn't an IPv4 range/);
  });
});

describe("EC2NetworkAclEntry", () => {
  const key = { NetworkAclId: "acl-1", Egress: false, RuleNumber: 100 };
  const https = {
    Protocol: "6",
    RuleAction: "allow" as const,
    CidrBlock: "0.0.0.0/0",
    PortRange: { From: 443, To: 443 },
  };
  const defaults = { Ipv6CidrBlock: null, IcmpTypeCode: null };
  const config = { ...key, ...https };
  const subject: BaseResource = new EC2NetworkAclEntry("rule", { config });

  it("creates an entry without the empty fields", async () => {
    await subject.create({ ...config, ...defaults });
    expect(inputs("createNetworkAclEntry")).toEqual([config]);
  });

  it("doesn't take over an entry with the same number", async () => {
    const conflict = awsFailure("exists", {
      code: "NetworkAclEntryAlreadyExists",
      kind: "already exists",
    });
    answers.createNetworkAclEntry = fails(conflict);
    await expect(subject.create(config)).rejects.toBe(conflict);
  });

  it("doesn't take over the same entry, which EC2 would accept", async () => {
    answers.describeNetworkAcls = () => ({
      NetworkAcls: [{ Entries: [config] }],
    });
    await expect(subject.create(config)).rejects.toThrow(
      /already has an inbound entry 100/,
    );
    expect(names()).toEqual(["describeNetworkAcls"]);
  });

  it("finds the entry of its direction", async () => {
    answers.describeNetworkAcls = () => ({
      NetworkAcls: [
        {
          Entries: [
            { ...config, Egress: true, RuleAction: "deny" },
            { ...config, Ipv6CidrBlock: undefined },
          ],
        },
      ],
    });
    expect(await subject.read!(key, undefined, config)).toEqual({
      ...config,
      ...defaults,
    });
    await expect(
      subject.read!({ ...key, RuleNumber: 7 }, undefined, config),
    ).rejects.toThrow(ResourceNotFoundError);
  });

  it("sends the whole entry in an update", async () => {
    const params = {
      ...config,
      ...defaults,
      CidrBlock: null,
      Ipv6CidrBlock: "::/0",
    };
    await subject.update!(key, { CidrBlock: null }, params, noState);
    const { CidrBlock, ...rest } = config;
    expect(inputs("replaceNetworkAclEntry")).toEqual([
      { ...rest, Ipv6CidrBlock: "::/0" },
    ]);
  });

  it("succeeds when the entry is gone", async () => {
    answers.deleteNetworkAclEntry = fails(
      missing("InvalidNetworkAclEntry.NotFound"),
    );
    await subject.delete(key, noState);
    expect(inputs("deleteNetworkAclEntry")).toEqual([key]);
  });

  it.each([
    [{ Ipv6CidrBlock: "::/0" }, /either CidrBlock or Ipv6CidrBlock/],
    [{ CidrBlock: undefined }, /either CidrBlock or Ipv6CidrBlock/],
    // EC2 would otherwise open all ports.
    [{ PortRange: undefined }, /Protocol 6 needs a PortRange/],
    [{ Protocol: "-1" }, /Protocol -1 can't have a PortRange/],
    [{ Protocol: "1", PortRange: undefined }, /needs an IcmpTypeCode/],
    [{ IcmpTypeCode: { Type: 8, Code: 0 } }, /can't have an IcmpTypeCode/],
  ])("refuses %j", async (change, message) => {
    await expect(derive(subject, { ...config, ...change })).rejects.toThrow(
      message,
    );
    await expect(subject.create({ ...config, ...change })).rejects.toThrow(
      message,
    );
    expect(names()).toEqual([]);
  });

  it("takes only the number of a protocol", () => {
    const declare = () =>
      new EC2NetworkAclEntry("named", {
        config: { ...config, Protocol: "tcp" },
      });
    expect(declare).toThrow(/Expected the number of a protocol/);
  });
});

describe("EC2VpcEndpointService", () => {
  const arn = (name: string) => `arn:aws:iam::123456789012:${name}`;
  const config = { NetworkLoadBalancerArns: ["nlb-1"] };
  const subject: BaseResource = new EC2VpcEndpointService("service", {
    config,
  });
  const key = { ServiceId: "vpce-svc-1" };
  let live: any;
  let principals: any[];

  beforeEach(() => {
    principals = [{ Principal: arn("root"), PrincipalType: "Account" }];
    live = {
      ...key,
      ...config,
      ServiceState: "Available",
      ServiceName: "com.amazonaws.vpce.eu-west-2.vpce-svc-1",
      AcceptanceRequired: true,
      SupportedRegions: [{ Region: "eu-west-2" }, { Region: "us-east-1" }],
      SupportedIpAddressTypes: ["ipv4"],
    };
    answers.createVpcEndpointServiceConfiguration = () => ({
      ServiceConfiguration: key,
    });
    answers.describeVpcEndpointServiceConfigurations = () => ({
      ServiceConfigurations: [live],
    });
    answers.describeVpcEndpointServicePermissions = () => ({
      AllowedPrincipals: principals,
    });
    answers.modifyVpcEndpointServicePermissions = ({
      AddAllowedPrincipals = [],
      RemoveAllowedPrincipals = [],
    }) => {
      principals = [
        ...principals.filter(
          ({ Principal }) => !RemoveAllowedPrincipals.includes(Principal),
        ),
        ...AddAllowedPrincipals.map((Principal: string) => ({ Principal })),
      ];
    };
  });

  const update = (params: any) =>
    settle((context) =>
      subject.update!(
        key,
        params,
        { ...config, AllowedPrincipals: [arn("root")], ...params },
        noState,
        context,
      ),
    );

  it("accepts nobody by default", async () => {
    await subject.create(config);
    expect(inputs("createVpcEndpointServiceConfiguration")).toEqual([
      {
        ...config,
        AcceptanceRequired: true,
        ClientToken: expect.any(String),
      },
    ]);
    expect(names()).toHaveLength(1);
  });

  it("sets who pays before anyone can connect", async () => {
    await subject.create({
      ...config,
      PayerResponsibility: "ServiceOwner",
      AllowedPrincipals: [arn("root")],
    });
    expect(names().slice(1)).toEqual([
      "modifyVpcEndpointServicePayerResponsibility",
      "modifyVpcEndpointServicePermissions",
    ]);
  });

  it("deletes the new service when EC2 refuses a principal", async () => {
    answers.modifyVpcEndpointServicePermissions = fails(awsFailure("unknown"));
    const create = () =>
      subject.create({ ...config, AllowedPrincipals: [arn("root")] });
    await expect(create()).rejects.toThrow(/unknown/);
    expect(inputs("deleteVpcEndpointServiceConfigurations")).toEqual([
      { ServiceIds: ["vpce-svc-1"] },
    ]);
    answers.deleteVpcEndpointServiceConfigurations = () => ({
      Unsuccessful: [{ Error: { Code: "Denied", Message: "no" } }],
    });
    await expect(create()).rejects.toThrow(
      /created vpce-svc-1, but Notation couldn't configure it.*delete it yourself/,
    );
  });

  it("reads the service without its own region", async () => {
    const params = { ...config, SupportedRegions: ["us-east-1"] };
    const read: any = await subject.read!(key, undefined, params);
    expect(read).toMatchObject({
      AcceptanceRequired: true,
      AllowedPrincipals: [arn("root")],
      GatewayLoadBalancerArns: [],
      PrivateDnsName: null,
      SupportedRegions: ["us-east-1"],
    });
    const declared = {
      ...config,
      SupportedRegions: ["us-east-1", "eu-west-2"],
    };
    const own: any = await subject.read!(key, undefined, declared);
    expect(own.SupportedRegions).toEqual(declared.SupportedRegions);
  });

  it("waits for a service in any spelling of its state", async () => {
    live.ServiceState = "pending";
    await pending(subject.read!(key, undefined, config));
    live.ServiceState = "Failed";
    await expect(subject.read!(key, undefined, config)).rejects.toThrow(
      /failed/i,
    );
    live.ServiceState = "Deleted";
    await expect(subject.read!(key, undefined, config)).rejects.toThrow(
      ResourceNotFoundError,
    );
  });

  it("removes access first and gives it last", async () => {
    answers.modifyVpcEndpointServiceConfiguration = (input) => {
      live.NetworkLoadBalancerArns = input.AddNetworkLoadBalancerArns;
    };
    await update({
      NetworkLoadBalancerArns: ["nlb-2"],
      AllowedPrincipals: [arn("role/new")],
    });
    const writes = mock.calls.filter(([name]) => name.startsWith("modify"));
    expect(writes).toEqual([
      [
        "modifyVpcEndpointServicePermissions",
        { ...key, RemoveAllowedPrincipals: [arn("root")] },
      ],
      [
        "modifyVpcEndpointServiceConfiguration",
        {
          ...key,
          AddNetworkLoadBalancerArns: ["nlb-2"],
          RemoveNetworkLoadBalancerArns: ["nlb-1"],
        },
      ],
      [
        "modifyVpcEndpointServicePermissions",
        { ...key, AddAllowedPrincipals: [arn("role/new")] },
      ],
    ]);
  });

  it("removes a private DNS name that isn't in code", async () => {
    live.PrivateDnsName = "api.example.com";
    answers.modifyVpcEndpointServiceConfiguration = () => {
      live.PrivateDnsName = undefined;
    };
    await update({ PrivateDnsName: null });
    expect(inputs("modifyVpcEndpointServiceConfiguration")).toEqual([
      { ...key, RemovePrivateDnsName: true },
    ]);
  });

  it("reports connected endpoints, which a successful answer hides", async () => {
    answers.deleteVpcEndpointServiceConfigurations = () => ({
      Unsuccessful: [
        {
          Error: { Code: "ExistingVpcEndpointConnections", Message: "in use" },
        },
      ],
    });
    await expect(subject.delete(key, noState)).rejects.toThrow(
      /Endpoints are still connected to vpce-svc-1/,
    );
  });

  it("succeeds when the service is gone", async () => {
    answers.deleteVpcEndpointServiceConfigurations = () => ({
      Unsuccessful: [
        { Error: { Code: "InvalidVpcEndpointService.NotFound", Message: "" } },
      ],
    });
    answers.describeVpcEndpointServiceConfigurations = fails(
      missing("InvalidVpcEndpointServiceId.NotFound"),
    );
    await subject.delete(key, noState);
  });

  it("needs one kind of load balancer", async () => {
    await expect(derive(subject, {})).rejects.toThrow(/at least one/);
    await expect(
      derive(subject, { ...config, GatewayLoadBalancerArns: ["gwlb"] }),
    ).rejects.toThrow(/Set either/);
  });

  it("refuses an account ID, which EC2 stores as an ARN", () => {
    expect(
      () =>
        new EC2VpcEndpointService("id", {
          config: { ...config, AllowedPrincipals: ["123456789012"] },
        }),
    ).toThrow(/Expected an ARN/);
  });
});

describe("EC2VpcCidrBlockAssociation", () => {
  const config = { VpcId: "vpc-1", CidrBlock: "10.1.0.0/16" };
  const subject: BaseResource = new EC2VpcCidrBlockAssociation("range", {
    config,
  });
  const key = { AssociationId: "vpc-cidr-2", VpcId: "vpc-1" };
  const association = (id: string, CidrBlock: string, State: string) => ({
    AssociationId: id,
    CidrBlock,
    CidrBlockState: { State } as any,
  });
  let vpc: any;

  beforeEach(() => {
    vpc = {
      CidrBlockAssociationSet: [
        association("vpc-cidr-1", "10.0.0.0/16", "associated"),
      ],
    };
    answers.describeVpcs = () => ({ Vpcs: [vpc] });
    answers.associateVpcCidrBlock = () => ({
      CidrBlockAssociation: { AssociationId: "vpc-cidr-2" },
    });
  });

  it("adds a range of either family", async () => {
    expect(await subject.create(config)).toEqual({
      AssociationId: "vpc-cidr-2",
    });
    expect(inputs("associateVpcCidrBlock")).toEqual([config]);
    answers.associateVpcCidrBlock = () => ({
      Ipv6CidrBlockAssociation: { AssociationId: "vpc-cidr-6" },
    });
    expect(
      await subject.create({
        VpcId: "vpc-1",
        AmazonProvidedIpv6CidrBlock: true,
      }),
    ).toEqual({ AssociationId: "vpc-cidr-6" });
  });

  it("doesn't take over a range that the VPC has", async () => {
    answers.associateVpcCidrBlock = () => ({
      CidrBlockAssociation: { AssociationId: "vpc-cidr-1" },
    });
    await expect(subject.create(config)).rejects.toThrow(
      /already has a CIDR block association of vpc-1.*vpc-cidr-1/,
    );
  });

  it("reads the range that the VPC got", async () => {
    vpc.Ipv6CidrBlockAssociationSet = [
      {
        AssociationId: "vpc-cidr-2",
        Ipv6CidrBlock: "2001:db8::/56",
        Ipv6CidrBlockState: { State: "associating" },
      },
    ];
    await pending(subject.read!(key, undefined, config));
    vpc.Ipv6CidrBlockAssociationSet[0].Ipv6CidrBlockState.State = "associated";
    expect(await subject.read!(key, undefined, config)).toEqual({
      ...key,
      AssociatedCidrBlock: "2001:db8::/56",
    });
  });

  it("reports a range that EC2 couldn't add", async () => {
    const failed = association("vpc-cidr-2", "10.1.0.0/16", "failed");
    failed.CidrBlockState.StatusMessage = "overlaps";
    vpc.CidrBlockAssociationSet.push(failed);
    await expect(subject.read!(key, undefined, config)).rejects.toThrow(
      /couldn't add the range to vpc-1: overlaps/,
    );
  });

  it("waits until the range is gone", async () => {
    const range = association("vpc-cidr-2", "10.1.0.0/16", "disassociating");
    vpc.CidrBlockAssociationSet.push(range);
    const first = await pending(subject.delete(key, noState));
    range.CidrBlockState.State = "disassociated";
    await subject.delete(key, noState, first.callbackContext);
    expect(inputs("disassociateVpcCidrBlock")).toEqual([
      { AssociationId: "vpc-cidr-2" },
    ]);
  });

  it.each([
    [{}, /either an IPv4 range or an IPv6 range/],
    [
      { CidrBlock: "10.1.0.0/16", AmazonProvidedIpv6CidrBlock: true },
      /either an IPv4 range or an IPv6 range/,
    ],
    [{ Ipv4NetmaskLength: 24 }, /Ipv4NetmaskLength needs a range or a pool/],
  ])("refuses %j", async (params, message) => {
    await expect(derive(subject, params)).rejects.toThrow(message);
  });
});

describe("EC2VpcPeeringConnection", () => {
  const config = { VpcId: "vpc-1", PeerVpcId: "vpc-2" };
  const subject: BaseResource = new EC2VpcPeeringConnection("peering", {
    config,
  });
  const key = { VpcPeeringConnectionId: "pcx-1" };
  let live: any[];

  beforeEach(() => {
    live = [];
    answers.describeVpcPeeringConnections = () => ({
      VpcPeeringConnections: live,
    });
    answers.createVpcPeeringConnection = () => {
      // EC2 returns the connection that the VPCs already have.
      if (live.length === 0) live = [{ ...key, Status: { Code: "active" } }];
      return { VpcPeeringConnection: live[0] };
    };
  });

  it("sends a request", async () => {
    expect(await subject.create({ ...config, Tags: { a: "b" } })).toEqual(key);
    expect(inputs("createVpcPeeringConnection")[0]).toMatchObject(config);
  });

  it("doesn't take over the connection that the VPCs have", async () => {
    live = [{ ...key, Status: { Code: "active" } }];
    await expect(subject.create(config)).rejects.toThrow(
      /already has a peering connection .* pcx-1, .* doesn't take it over/,
    );
  });

  it("looks at every page for a connection", async () => {
    live = [{ ...key, Status: { Code: "active" } }];
    answers.describeVpcPeeringConnections = ({ NextToken }) =>
      NextToken
        ? { VpcPeeringConnections: live }
        : { VpcPeeringConnections: [], NextToken: "2" };
    await expect(subject.create(config)).rejects.toThrow(/take it over/);
  });

  it.each(["deleted", "rejected", "failed", "expired"])(
    "counts a %s connection as missing, and can destroy it",
    async (Code) => {
      live = [{ ...key, Status: { Code, Message: "why" } }];
      await expect(subject.read!(key)).rejects.toThrow(ResourceNotFoundError);
      answers.deleteVpcPeeringConnection = fails(
        awsFailure("Invalid state transition", {
          code: "InvalidStateTransition",
        }),
      );
      await subject.delete(key, noState);
    },
  );

  it("waits until a deleted connection is gone", async () => {
    live = [{ ...key, Status: { Code: "deleting" } }];
    const first = await pending(subject.delete(key, noState));
    live = [{ ...key, Status: { Code: "deleted" } }];
    await subject.delete(key, noState, first.callbackContext);
    expect(inputs("deleteVpcPeeringConnection")).toEqual([key]);
  });
});
