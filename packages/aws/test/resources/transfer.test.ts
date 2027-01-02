import { beforeEach, describe, expect, it } from "vitest";
import {
  TransferFamilySshPublicKey,
  TransferFamilyUser,
  TransferFamilyWebApp,
} from "src/resources/transfer";
import { refusal, useFakeAws } from "../fake-aws";
import { sdkClient } from "./fake-aws-deploy";

type Entry = Record<string, any>;
const ServerId = "s-0123456789abcdef0";
const role = (name: string) => `arn:aws:iam::123456789012:role/${name}`;

let user: Entry | undefined;
let app: Entry | undefined;
/** The error that the next create throws after it took effect. */
let lost: Error | undefined;
let ids: number;

// AWS answers with 400, although the blueprints expect 404.
const live = (entry: Entry | undefined): Entry => {
  if (!entry) throw refusal("ResourceNotFoundException", 400, "Unknown");
  return entry;
};
const defined = (input: Entry = {}) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const fail = () => {
  const error = lost;
  lost = undefined;
  if (error) throw error;
};
const tagged = (Arn: string) => (Arn.includes("webapp") ? app : user)!;

// An update forgets what it leaves out. AWS doesn't say what it does, and this
// is the case in which a setting could be lost.
const aws = useFakeAws({
  client: sdkClient("transfer", "TransferClient"),
  classes: [
    TransferFamilySshPublicKey,
    TransferFamilyUser,
    TransferFamilyWebApp,
  ],
  answers: {
    DescribeUser: () => ({ ServerId, User: live(user) }),
    CreateUser(input) {
      user = {
        ...defined(input),
        Arn: `arn:aws:transfer:us-west-2:123456789012:user/${ServerId}/ana`,
        SshPublicKeys: [],
      };
      fail();
      return { ServerId, UserName: "ana" };
    },
    UpdateUser(input) {
      const { Arn, Tags, SshPublicKeys } = live(user);
      user = { ...defined(input), Arn, Tags, SshPublicKeys };
      return { ServerId, UserName: "ana" };
    },
    DeleteUser() {
      live(user);
      user = undefined;
    },
    ImportSshPublicKey({ SshPublicKeyBody }) {
      const SshPublicKeyId = `key-${++ids}`;
      live(user).SshPublicKeys.push({ SshPublicKeyId, SshPublicKeyBody });
      fail();
      return { SshPublicKeyId };
    },
    DeleteSshPublicKey({ SshPublicKeyId }) {
      user!.SshPublicKeys = live(user).SshPublicKeys.filter(
        (key: Entry) => key.SshPublicKeyId !== SshPublicKeyId,
      );
    },
    DescribeWebApp: () => ({ WebApp: live(app) }),
    CreateWebApp(input) {
      const { IdentityCenterConfig } = input.IdentityProviderDetails;
      const vpc = input.EndpointDetails?.Vpc;
      app = defined({
        Arn: "arn:aws:transfer:us-west-2:123456789012:webapp/webapp-1",
        WebAppId: "webapp-1",
        WebAppEndpoint: "https://webapp-1.example.com",
        AccessEndpoint: input.AccessEndpoint ?? "https://webapp-1.example.com",
        WebAppUnits: input.WebAppUnits ?? { Provisioned: 1 },
        DescribedIdentityProviderDetails: {
          IdentityCenterConfig: {
            ...IdentityCenterConfig,
            ApplicationArn: "arn:aws:sso::123456789012:application/x/y",
          },
        },
        DescribedEndpointDetails: vpc && {
          Vpc: {
            VpcId: vpc.VpcId,
            SubnetIds: vpc.SubnetIds,
            VpcEndpointId: "vpce-1",
          },
        },
        Tags: input.Tags ?? [],
      });
      return { WebAppId: "webapp-1" };
    },
    UpdateWebApp(input) {
      const entry = live(app);
      entry.AccessEndpoint = input.AccessEndpoint ?? entry.WebAppEndpoint;
      entry.WebAppUnits = input.WebAppUnits;
      entry.DescribedIdentityProviderDetails.IdentityCenterConfig.Role =
        input.IdentityProviderDetails.IdentityCenterConfig.Role;
      if (input.EndpointDetails) {
        entry.DescribedEndpointDetails.Vpc.SubnetIds =
          input.EndpointDetails.Vpc.SubnetIds;
      }
      return { WebAppId: "webapp-1" };
    },
    DeleteWebApp() {
      live(app);
      app = undefined;
    },
    TagResource({ Arn, Tags }) {
      const entry = tagged(Arn);
      const keys = Tags.map(({ Key }: Entry) => Key);
      entry.Tags = [
        ...(entry.Tags ?? []).filter(({ Key }: Entry) => !keys.includes(Key)),
        ...Tags,
      ];
    },
    UntagResource({ Arn, TagKeys }) {
      const entry = tagged(Arn);
      entry.Tags = entry.Tags.filter(
        ({ Key }: Entry) => !TagKeys.includes(Key),
      );
    },
  },
});

const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};
const lastInput = (name: string) =>
  aws.calls.filter(([call]) => call === name).at(-1)?.[1];
const noAnswer = () => refusal("InternalServiceError", 500, "No answer");

beforeEach(() => {
  user = app = lost = undefined;
  ids = 0;
});

describe("TransferFamilyUser", () => {
  const ana = { ServerId, UserName: "ana", Role: role("files") };
  const deploy = (changes: object = {}) =>
    aws.deploy(() => {
      new TransferFamilyUser("ana", { config: { ...ana, ...changes } });
    });
  const mappings = (Target: string) => ({
    HomeDirectoryType: "LOGICAL",
    HomeDirectoryMappings: [{ Entry: "/", Target }],
  });
  const allow = (Action: string | string[]) => ({
    Version: "2012-10-17" as const,
    Statement: [{ Effect: "Allow" as const, Action, Resource: "*" }],
  });

  it("creates, repairs and deletes a user", async () => {
    const config = {
      HomeDirectory: "/shop/ana",
      Policy: allow("s3:GetObject"),
      Tags: { team: "shop" },
    };
    await deploy(config);
    user!.Policy = JSON.stringify(allow(["s3:GetObject"]));
    await deploy(config);
    expect(takeWrites()).toEqual(["CreateUser"]);

    user!.Policy = JSON.stringify(allow("s3:*"));
    user!.Role = role("other");
    user!.Tags = [{ Key: "extra", Value: "1" }];
    await deploy(config);
    expect(user!.Role).toBe(ana.Role);
    expect(JSON.parse(user!.Policy)).toEqual(allow("s3:GetObject"));
    expect(user!.Tags).toEqual([{ Key: "team", Value: "shop" }]);
    await aws.destroy();
    expect(user).toBeUndefined();
  });

  it("repairs a policy that isn't JSON", async () => {
    await deploy({ Policy: allow("s3:GetObject") });
    user!.Policy = "oops";
    await deploy({ Policy: allow("s3:GetObject") });
    expect(JSON.parse(user!.Policy)).toEqual(allow("s3:GetObject"));
  });

  it("keeps the settings that someone else set", async () => {
    await deploy();
    const theirs = {
      HomeDirectoryType: "LOGICAL",
      HomeDirectoryMappings: [{ Entry: "/", Target: "/shop/theirs" }],
      Policy: JSON.stringify(allow("s3:GetObject")),
      PosixProfile: { Uid: 1, Gid: 1 },
    };
    Object.assign(user!, theirs);
    await deploy({ Role: role("new") });
    expect(user).toMatchObject({ ...theirs, Role: role("new") });
  });

  it("removes its own secondary groups, and keeps those of someone else", async () => {
    const profile = { Uid: 1, Gid: 1 };
    await deploy({ PosixProfile: { ...profile, SecondaryGids: [2] } });
    await deploy({ PosixProfile: profile });
    expect(user!.PosixProfile).toEqual(profile);
    user!.PosixProfile.SecondaryGids = [3];
    await deploy({ PosixProfile: profile, Role: role("new") });
    expect(user!.PosixProfile).toEqual({ ...profile, SecondaryGids: [3] });
    await deploy({ PosixProfile: { Uid: 1, Gid: 4 }, Role: role("new") });
    expect(user!.PosixProfile).toEqual({ Uid: 1, Gid: 4, SecondaryGids: [3] });
  });

  it("switches between the kinds of home directory", async () => {
    await deploy({ HomeDirectory: "/shop/ana" });
    await deploy(mappings("/shop/ana"));
    expect(user).toMatchObject(mappings("/shop/ana"));
    expect(user!.HomeDirectory).toBeUndefined();
    takeWrites();
    await deploy(mappings("/shop/ana"));
    expect(takeWrites()).toEqual([]);
    await deploy({ HomeDirectoryType: "PATH", HomeDirectory: "/shop/ana" });
    expect(user).toMatchObject({
      HomeDirectoryType: "PATH",
      HomeDirectory: "/shop/ana",
    });
    expect(user!.HomeDirectoryMappings).toBeUndefined();
  });

  it("doesn't take over a user, also after a create without an answer", async () => {
    lost = noAnswer();
    await expect(deploy()).rejects.toThrow();
    expect(user).toBeDefined();
    takeWrites();
    await expect(deploy()).rejects.toThrow("already has the user ana");
    await expect(aws.destroy()).rejects.toThrow("Check ownership");
    expect(takeWrites()).toEqual([]);
  });

  it.each([
    [{ Policy: undefined }, "AWS removes Policy"],
    [{ HomeDirectory: undefined }, "AWS removes HomeDirectory"],
    [{ PosixProfile: undefined }, "AWS removes PosixProfile"],
    [{ HomeDirectoryType: "LOGICAL" }, "needs HomeDirectoryMappings"],
    [
      { HomeDirectoryMappings: mappings("/a").HomeDirectoryMappings },
      'need HomeDirectoryType "LOGICAL"',
    ],
    [mappings("/a"), 'only for HomeDirectoryType "PATH"'],
    [{ UserName: "ben" }, "Cannot replace"],
  ])("refuses %o", async (changes, text) => {
    const config = {
      HomeDirectory: "/shop/ana",
      Policy: allow("s3:GetObject"),
      PosixProfile: { Uid: 1, Gid: 1, SecondaryGids: [2] },
    };
    await deploy(config);
    takeWrites();
    await expect(deploy({ ...config, ...changes })).rejects.toThrow(text);
    expect(takeWrites()).toEqual([]);
  });
});

describe("TransferFamilySshPublicKey", () => {
  const body = (data: string, comment = "ana@example.com") =>
    `ssh-ed25519 AAAA${data} ${comment}`;
  const key = (SshPublicKeyBody: string, id = "key") =>
    new TransferFamilySshPublicKey(id, {
      config: { ServerId, UserName: "ana", SshPublicKeyBody },
    });
  const deploy = (SshPublicKeyBody = body("one")) =>
    aws.deploy(() => void key(SshPublicKeyBody));
  const keys = () =>
    user!.SshPublicKeys.map((entry: Entry) => entry.SshPublicKeyId);

  beforeEach(() => void (user = { SshPublicKeys: [] }));

  it("imports a key, imports it again if it's gone, and deletes only it", async () => {
    await deploy();
    await deploy();
    expect(takeWrites()).toEqual(["ImportSshPublicKey"]);
    user!.SshPublicKeys = [
      { SshPublicKeyId: "theirs", SshPublicKeyBody: body("two") },
    ];
    await deploy();
    expect(keys()).toEqual(["theirs", "key-2"]);
    await aws.destroy();
    expect(keys()).toEqual(["theirs"]);
  });

  it("deletes a key whose user is gone", async () => {
    await deploy();
    user = undefined;
    await aws.destroy();
  });

  it("rotates with a second key", async () => {
    await deploy();
    await aws.deploy(() => {
      key(body("one"));
      key(body("two"), "next");
    });
    await aws.deploy(() => void key(body("two"), "next"));
    expect(keys()).toEqual(["key-2"]);
  });

  it("doesn't import a key twice after a create without an answer", async () => {
    lost = noAnswer();
    await expect(deploy()).rejects.toThrow();
    await expect(deploy(body("one", "laptop"))).rejects.toThrow(
      "already has this key as key-1",
    );
    expect(keys()).toEqual(["key-1"]);
  });

  it("refuses another key, a private key, and a missing user", async () => {
    await deploy();
    await expect(deploy(body("two"))).rejects.toThrow("can't change a key");
    await expect(
      deploy("-----BEGIN OPENSSH PRIVATE KEY-----\nabc"),
    ).rejects.toThrow("Expected a public key");
    expect(keys()).toEqual(["key-1"]);
    await aws.destroy();
    user = undefined;
    await expect(deploy()).rejects.toThrow("has no user ana");
  });

  it("deletes the key before its user", async () => {
    user = undefined;
    await aws.deploy(() => {
      const ana = new TransferFamilyUser("ana", {
        config: { ServerId, UserName: "ana", Role: role("files") },
      });
      new TransferFamilySshPublicKey("key", {
        config: {
          ServerId,
          UserName: ana.outputRef("UserName"),
          SshPublicKeyBody: body("one"),
        },
      });
    });
    takeWrites();
    await aws.destroy();
    expect(takeWrites()).toEqual(["DeleteSshPublicKey", "DeleteUser"]);
  });
});

describe("TransferFamilyWebApp", () => {
  const identity = (Role: string, instance = "ssoins-0123456789abcdef") => ({
    IdentityProviderDetails: {
      IdentityCenterConfig: {
        InstanceArn: `arn:aws:sso:::instance/${instance}`,
        Role,
      },
    },
  });
  const vpc = (changes: object = {}) => ({
    EndpointDetails: {
      Vpc: {
        VpcId: "vpc-1",
        SubnetIds: ["subnet-1"],
        SecurityGroupIds: ["sg-01234567"],
        IpAddressType: "IPV4" as const,
        ...changes,
      },
    },
  });
  const deploy = (changes: object = {}) =>
    aws.deploy(() => {
      new TransferFamilyWebApp("app", {
        config: { ...identity(role("files")), ...changes },
      });
    });

  it("creates, repairs and deletes a web app", async () => {
    const config = { WebAppUnits: { Provisioned: 1 }, Tags: { team: "shop" } };
    await deploy(config);
    await deploy(config);
    expect(takeWrites()).toEqual(["CreateWebApp"]);
    app!.WebAppUnits = { Provisioned: 5 };
    app!.Tags = [];
    await deploy(config);
    expect(app).toMatchObject({
      WebAppUnits: { Provisioned: 1 },
      Tags: [{ Key: "team", Value: "shop" }],
    });
    await aws.destroy();
    expect(app).toBeUndefined();
  });

  it("deletes a web app that is already gone", async () => {
    await deploy();
    app = undefined;
    await aws.destroy();
  });

  it("keeps the address and units that someone else set", async () => {
    await deploy();
    await deploy({ ...identity(role("new")) });
    // The address of AWS isn't an address of your own.
    expect(lastInput("UpdateWebApp").AccessEndpoint).toBeUndefined();
    Object.assign(app!, {
      AccessEndpoint: "https://files.example.com",
      WebAppUnits: { Provisioned: 3 },
    });
    await deploy();
    expect(app).toMatchObject({
      AccessEndpoint: "https://files.example.com",
      WebAppUnits: { Provisioned: 3 },
    });
  });

  it("changes the network settings that AWS can change", async () => {
    await deploy(vpc());
    await deploy(vpc());
    expect(takeWrites()).toEqual(["CreateWebApp"]);
    await deploy(vpc({ SubnetIds: ["subnet-1", "subnet-2"] }));
    expect(lastInput("UpdateWebApp").EndpointDetails).toEqual({
      Vpc: { SubnetIds: ["subnet-1", "subnet-2"], IpAddressType: "IPV4" },
    });
    await deploy(
      vpc({
        SubnetIds: ["subnet-1", "subnet-2"],
        IpAddressType: "DUALSTACK",
      }),
    );
    expect(lastInput("UpdateWebApp").EndpointDetails.Vpc.IpAddressType).toBe(
      "DUALSTACK",
    );
  });

  it.each([
    [{}, "into or out of a VPC"],
    [vpc({ VpcId: "vpc-2" }), "change the VpcId"],
    [vpc({ SecurityGroupIds: ["sg-76543210"] }), "only when it creates"],
    [vpc({ IpAddressType: undefined }), "removes IpAddressType"],
    [
      { ...vpc(), ...identity(role("files"), "ssoins-fedcba9876543210") },
      "change the InstanceArn",
    ],
    [{ ...vpc(), WebAppEndpointPolicy: "FIPS" }, "WebAppEndpointPolicy"],
  ])("refuses what AWS can't change: %o", async (changes, text) => {
    await deploy(vpc());
    takeWrites();
    await expect(deploy(changes)).rejects.toThrow(text);
    expect(takeWrites()).toEqual([]);
  });

  it("refuses to remove a setting", async () => {
    await deploy({ AccessEndpoint: "https://files.example.com" });
    takeWrites();
    await expect(deploy()).rejects.toThrow("AWS removes AccessEndpoint");
    expect(takeWrites()).toEqual([]);
  });
});
