import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import {
  TransferFamilyAccess,
  TransferFamilyServer,
} from "src/resources/transfer";
import { fakeDeploys, refusal } from "./fake-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Live = Record<string, any>;

const ID = "s-0123456789abcdef0";
const ACCOUNT = "123456789012";
const ROLE = `arn:aws:iam::${ACCOUNT}:role/files`;
const VPC = "vpc-0123456789abcdef0";
const SUBNETS = ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"];
const ADDRESSES = ["eipalloc-0123456789abcdef0", "eipalloc-0123456789abcdef1"];

let server: Live | undefined;
let access: Live | undefined;
/** Each state that the server has had. */
let history: string[];
/** The state that the server has after the next reads. */
let later: { reads: number; state: string | undefined } | undefined;
/** The state in which a start ends. */
let startsAs: string;
let errors: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const becomes = (now: string, state: string | undefined) => {
  server!.State = now;
  later = { reads: 1, state };
};

beforeEach(() => {
  server = undefined;
  access = undefined;
  history = [];
  later = undefined;
  startsAs = "ONLINE";
  errors = {};
  fake = fakeDeploys(
    "transfer",
    "TransferClient",
    {
      CreateServer({ HostKey: _key, Tags = [], ...settings }) {
        failing("CreateServer");
        if (settings.EndpointDetails?.AddressAllocationIds) {
          throw refusal("InvalidRequestException", 400, "Not for a new server");
        }
        const { SecurityGroupIds: _groups, ...EndpointDetails } =
          settings.EndpointDetails ?? {};
        server = {
          SecurityPolicyName: "TransferSecurityPolicy-2024-01",
          ...settings,
          EndpointDetails,
          Tags,
          ServerId: ID,
          Arn: `arn:aws:transfer:us-east-1:${ACCOUNT}:server/${ID}`,
          HostKeyFingerprint: "SHA256:first",
        };
        becomes("STARTING", startsAs);
        return { ServerId: ID };
      },
      DescribeServer() {
        if (later && later.reads-- <= 0) {
          if (later.state) server!.State = later.state;
          else server = undefined;
          later = undefined;
        }
        if (!server) throw refusal("ResourceNotFoundException", 404);
        if (history.at(-1) !== server.State) history.push(server.State);
        return { Server: server };
      },
      UpdateServer({ ServerId: _id, HostKey, ...settings }) {
        failing("UpdateServer");
        const offline = server!.State === "OFFLINE";
        if ((settings.EndpointDetails || settings.IpAddressType) && !offline) {
          throw refusal("ConflictException", 409, "Must be offline");
        }
        Object.assign(server!, settings);
        if (HostKey) server!.HostKeyFingerprint = `SHA256:${HostKey.length}`;
      },
      StopServer: () => {
        failing("StopServer");
        becomes("STOPPING", "OFFLINE");
      },
      StartServer: () => {
        failing("StartServer");
        becomes("STARTING", startsAs);
      },
      DeleteServer: () => void (later = { reads: 1, state: undefined }),
      TagResource: ({ Tags }) => void server!.Tags.push(...Tags),
      UntagResource({ TagKeys }) {
        server!.Tags = server!.Tags.filter(
          ({ Key }: Live) => !TagKeys.includes(Key),
        );
      },
      CreateAccess(input) {
        failing("CreateAccess");
        access = input;
      },
      DescribeAccess({ ExternalId }) {
        if (access?.ExternalId !== ExternalId) {
          throw refusal("ResourceNotFoundException", 404);
        }
        return { ServerId: ID, Access: access };
      },
      UpdateAccess(input) {
        failing("UpdateAccess");
        access = { ...access, ...JSON.parse(JSON.stringify(input)) };
      },
      DeleteAccess() {
        if (!access) throw refusal("ResourceNotFoundException", 404);
        access = undefined;
      },
    },
    [TransferFamilyServer, TransferFamilyAccess],
  );
});

afterEach(() => fake.close());

describe("TransferFamilyServer", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof TransferFamilyServer>[1]
  >["config"];
  const base = { EndpointType: "PUBLIC", Protocols: ["SFTP"] };
  const inVpc = (details: object = {}) => ({
    EndpointType: "VPC",
    Protocols: ["SFTP"],
    EndpointDetails: { VpcId: VPC, SubnetIds: SUBNETS, ...details },
  });
  const declare =
    (config: object = {}) =>
    () =>
      void new TransferFamilyServer("server", {
        config: { ...base, ...config } as Config,
      });
  const deploy = (config?: object) => fake.deploy(declare(config));
  const taken = () => fake.writes.splice(0);

  it("creates a server, waits for it, and then changes nothing", async () => {
    const config = {
      LoggingRole: ROLE,
      ProtocolDetails: { TlsSessionResumptionMode: "ENFORCED" },
      WorkflowDetails: {
        OnUpload: [{ WorkflowId: `w-${"1".repeat(17)}`, ExecutionRole: ROLE }],
      },
      Tags: { team: "shop" },
    };
    await deploy(config);
    expect(taken()).toEqual([
      [
        "CreateServer",
        expect.objectContaining({
          ...base,
          ...config,
          Tags: [{ Key: "team", Value: "shop" }],
        }),
      ],
    ]);
    expect(server!.State).toBe("ONLINE");
    // AWS adds what config leaves out.
    Object.assign(server!.ProtocolDetails, {
      PassiveIp: "AUTO",
      SetStatOption: "DEFAULT",
    });
    await fake.deployWithDrift(declare(config));
    expect(fake.writes).toEqual([]);
  });

  it("gives a new server its Elastic IP addresses while it is offline", async () => {
    const config = inVpc({
      AddressAllocationIds: ADDRESSES,
      SecurityGroupIds: ["sg-0123456789abcdef0"],
    });
    await deploy(config);
    const writes = taken();
    expect(writes.map(([call]) => call)).toEqual([
      "CreateServer",
      "StopServer",
      "UpdateServer",
      "StartServer",
    ]);
    expect(writes[0]![1].EndpointDetails).not.toHaveProperty(
      "AddressAllocationIds",
    );
    expect(writes[2]![1]).toEqual({
      ServerId: ID,
      EndpointDetails: {
        VpcId: VPC,
        SubnetIds: SUBNETS,
        AddressAllocationIds: ADDRESSES,
      },
    });
    expect(server!.State).toBe("ONLINE");
    await fake.deployWithDrift(declare(config));
    expect(fake.writes).toEqual([]);
  });

  it("adds the addresses in the next deploy after AWS refused them", async () => {
    const config = inVpc({ AddressAllocationIds: ADDRESSES });
    errors.UpdateServer = [refusal("InvalidRequestException", 400, "In use")];
    await expect(deploy(config)).rejects.toThrow("In use");
    // The server isn't left offline.
    expect(taken().at(-1)![0]).toBe("StartServer");
    await deploy(config);
    expect(fake.calls()).toEqual(["StopServer", "UpdateServer", "StartServer"]);
    expect(server!.EndpointDetails.AddressAllocationIds).toEqual(ADDRESSES);
  });

  it("creates a server that stays offline", async () => {
    await deploy({ State: "OFFLINE" });
    expect(fake.calls()).toEqual(["CreateServer", "StopServer"]);
    taken();
    await deploy({ State: "ONLINE" });
    expect(fake.calls()).toEqual(["StartServer"]);
  });

  it("makes a change of the settings without a stop", async () => {
    await deploy({ ProtocolDetails: { SetStatOption: "DEFAULT" } });
    server!.ProtocolDetails.PassiveIp = "192.0.2.1";
    taken();
    history = [];
    await deploy({
      ProtocolDetails: { SetStatOption: "ENABLE_NO_OP" },
      LoggingRole: ROLE,
    });
    expect(fake.writes).toEqual([
      [
        "UpdateServer",
        {
          ServerId: ID,
          LoggingRole: ROLE,
          ProtocolDetails: {
            PassiveIp: "192.0.2.1",
            SetStatOption: "ENABLE_NO_OP",
          },
        },
      ],
    ]);
    expect(history).toEqual(["ONLINE"]);
  });

  it("stops the server for another endpoint, and starts it again", async () => {
    await deploy();
    taken();
    await deploy(inVpc());
    expect(fake.calls()).toEqual(["StopServer", "UpdateServer", "StartServer"]);
    expect(server).toMatchObject({ EndpointType: "VPC", State: "ONLINE" });
  });

  it("starts the server again when AWS refuses the change", async () => {
    await deploy();
    taken();
    errors.UpdateServer = [refusal("InvalidRequestException", 400, "No")];
    await expect(deploy(inVpc())).rejects.toThrow("No");
    expect(fake.calls()).toEqual(["StopServer", "UpdateServer", "StartServer"]);
    taken();
    await deploy(inVpc());
    expect(server).toMatchObject({ EndpointType: "VPC", State: "ONLINE" });
  });

  it("says that the server is offline when it couldn't start it", async () => {
    await deploy();
    errors.UpdateServer = [refusal("InvalidRequestException", 400, "No")];
    errors.StartServer = [refusal("InvalidRequestException", 400, "Nor this")];
    await expect(deploy(inVpc())).rejects.toThrow("so it is offline");
    // The next deploy brings it back, also without the change.
    await fake.deployWithDrift(declare());
    expect(server!.State).toBe("ONLINE");
  });

  it("waits while AWS changes the VPC endpoint", async () => {
    await deploy();
    taken();
    errors.UpdateServer = [1, 2].map(() => refusal("ConflictException", 409));
    await deploy({ LoggingRole: ROLE });
    expect(fake.calls()).toEqual(Array(3).fill("UpdateServer"));
  });

  it("fails when the server doesn't start, and starts it next time", async () => {
    startsAs = "START_FAILED";
    await expect(deploy()).rejects.toThrow("couldn't start the server");
    expect(await fake.record("server")).toBeDefined();
    startsAs = "ONLINE";
    taken();
    await deploy();
    expect(fake.calls()).toEqual(["StartServer"]);
    expect(server!.State).toBe("ONLINE");
  });

  it("corrects what someone else changed", async () => {
    await deploy({ LoggingRole: ROLE });
    server!.State = "OFFLINE";
    server!.LoggingRole = `${ROLE}-other`;
    taken();
    await fake.deployWithDrift(declare({ LoggingRole: ROLE }));
    expect(fake.calls()).toEqual(["UpdateServer", "StartServer"]);
    expect(server).toMatchObject({ LoggingRole: ROLE, State: "ONLINE" });
  });

  it("detaches a workflow and the log group with an empty list", async () => {
    const LOGS = `arn:aws:logs:us-east-1:${ACCOUNT}:log-group:files:*`;
    const workflow = { WorkflowId: `w-${"1".repeat(17)}`, ExecutionRole: ROLE };
    await deploy({
      StructuredLogDestinations: [LOGS],
      WorkflowDetails: { OnUpload: [workflow] },
    });
    taken();
    await deploy();
    expect(fake.writes).toEqual([
      [
        "UpdateServer",
        {
          ServerId: ID,
          StructuredLogDestinations: [],
          WorkflowDetails: { OnUpload: [] },
        },
      ],
    ]);
  });

  it.each([
    ["other subnets", inVpc({ SubnetIds: SUBNETS.slice(0, 1) })],
    [
      "other subnets, also with the addresses in config",
      inVpc({
        SubnetIds: [SUBNETS[0], "subnet-0123456789abcdef2"],
        AddressAllocationIds: ADDRESSES,
      }),
    ],
    ["a public endpoint", base],
  ])(
    "doesn't drop addresses that someone else added for %s",
    async (_name, after) => {
      await deploy(inVpc());
      server!.EndpointDetails.AddressAllocationIds = ADDRESSES;
      taken();
      await expect(deploy(after)).rejects.toThrow("has Elastic IP addresses");
      expect(fake.writes).toEqual([]);
      expect(server!.State).toBe("ONLINE");
      // Other changes still work.
      await deploy({ ...inVpc(), LoggingRole: ROLE });
      expect(fake.calls()).toEqual(["UpdateServer"]);
      expect(server!.EndpointDetails.AddressAllocationIds).toEqual(ADDRESSES);
    },
  );

  it("keeps a workflow for partial uploads that someone else added", async () => {
    const workflow = (digit: string) => [
      { WorkflowId: `w-${digit.repeat(17)}`, ExecutionRole: ROLE },
    ];
    const config = { WorkflowDetails: { OnUpload: workflow("1") } };
    await deploy(config);
    taken();
    server!.WorkflowDetails = {
      ...config.WorkflowDetails,
      OnPartialUpload: workflow("2"),
    };
    await fake.deployWithDrift(declare(config));
    expect(fake.writes).toEqual([]);
    await deploy({ WorkflowDetails: { OnUpload: workflow("3") } });
    expect(server!.WorkflowDetails).toEqual({
      OnUpload: workflow("3"),
      OnPartialUpload: workflow("2"),
    });
  });

  it("changes the tags", async () => {
    await deploy({ Tags: { team: "shop" } });
    taken();
    await deploy({ Tags: { owner: "web" } });
    expect(fake.calls()).toEqual(["UntagResource", "TagResource"]);
    expect(server!.Tags).toEqual([{ Key: "owner", Value: "web" }]);
  });

  describe("the host key", () => {
    const deployKey = (version: string, config: object = {}) =>
      fake.deploy(() => {
        vi.stubEnv("HOST_KEY", `private-key-${version}`);
        const key = new sources.Env("key", {
          config: { key: "HOST_KEY", version },
        });
        declare({ HostKey: key.credentials.value, ...config })();
      });

    it("is sent only when it changes, and isn't stored", async () => {
      await deployKey("1");
      expect(taken()[0]![1].HostKey).toBe("private-key-1");
      await deployKey("1", { LoggingRole: ROLE });
      expect(taken()).toEqual([
        ["UpdateServer", { ServerId: ID, LoggingRole: ROLE }],
      ]);
      await deployKey("2", { LoggingRole: ROLE });
      expect(taken()).toEqual([
        ["UpdateServer", { ServerId: ID, HostKey: "private-key-2" }],
      ]);
      errors.UpdateServer = [
        refusal("InvalidRequestException", 400, "Bad private-key-3"),
      ];
      const failed = await deployKey("3", { LoggingRole: ROLE }).catch(String);
      expect(failed).toContain("Bad");
      const record = JSON.stringify(await fake.record("server"));
      expect(`${failed}${record}${fake.reported()}`).not.toContain(
        "private-key",
      );
    });

    it("is refused as plain text, and other params take no credential", async () => {
      await expect(deploy({ HostKey: "private-key" })).rejects.toThrow(
        "must be a credential",
      );
      await expect(
        fake.deploy(() => {
          const key = new sources.Env("key", { config: { key: "HOST_KEY" } });
          declare({ PreAuthenticationLoginBanner: key.credentials.value })();
        }),
      ).rejects.toThrow("Only HostKey takes one");
      expect(fake.writes).toEqual([]);
    });
  });

  it.each([
    ["PUBLIC with details", { EndpointDetails: { VpcId: VPC } }, "PUBLIC"],
    [
      "VPC without subnets",
      { EndpointType: "VPC", EndpointDetails: { VpcId: VPC } },
      "needs SubnetIds",
    ],
    [
      "one address for two subnets",
      inVpc({ AddressAllocationIds: ADDRESSES.slice(1) }),
      "one Elastic IP address for each",
    ],
    [
      "a provider without its details",
      { IdentityProviderType: "AWS_LAMBDA" },
      "needs Function",
    ],
  ])("refuses a config with %s", async (_name, config, message) => {
    await expect(deploy(config)).rejects.toThrow(message);
    expect(fake.writes).toEqual([]);
  });

  const withAddresses = inVpc({ AddressAllocationIds: ADDRESSES });
  it.each([
    ["the domain", { Domain: "S3" }, { Domain: "EFS" }, "only when it creates"],
    ["a removed role", { LoggingRole: ROLE }, {}, "remove LoggingRole"],
    [
      "removed addresses",
      withAddresses,
      inVpc(),
      "remove AddressAllocationIds",
    ],
    [
      "other subnets with addresses",
      withAddresses,
      inVpc({
        AddressAllocationIds: ADDRESSES,
        SubnetIds: [SUBNETS[0], "subnet-0123456789abcdef2"],
      }),
      "change the subnets",
    ],
    [
      "other security groups",
      inVpc({ SecurityGroupIds: ["sg-0123456789abcdef0"] }),
      inVpc({ SecurityGroupIds: ["sg-0123456789abcdef1"] }),
      "takes SecurityGroupIds only",
    ],
    [
      "another VPC",
      inVpc(),
      inVpc({ VpcId: "vpc-0123456789abcdef1" }),
      "another VPC",
    ],
  ])("refuses %s", async (_name, before, after, message) => {
    await deploy(before);
    taken();
    await expect(deploy(after)).rejects.toThrow(message);
    expect(fake.writes).toEqual([]);
  });

  it("deletes the server once, and waits until it is gone", async () => {
    await deploy();
    taken();
    await fake.destroy();
    expect(fake.calls()).toEqual(["DeleteServer"]);
    expect(server).toBeUndefined();
  });
});

describe("TransferFamilyAccess", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof TransferFamilyAccess>[1]
  >["config"];
  const key = { ServerId: ID, ExternalId: "S-1-5-21-1-2-3-4" };
  const real = { HomeDirectoryType: "PATH", HomeDirectory: "/shop/files" };
  const logical = {
    HomeDirectoryType: "LOGICAL",
    HomeDirectoryMappings: [{ Entry: "/", Target: "/shop/files" }],
  };
  const declare =
    (config: object = real) =>
    () =>
      void new TransferFamilyAccess("access", {
        config: { ...key, Role: ROLE, ...config } as Config,
      });
  const policy = (effect: string) => JSON.stringify({ Statement: [effect] });

  it("gives access, and then changes nothing", async () => {
    const config = { ...logical, Policy: policy("Allow") };
    await fake.deploy(declare(config));
    expect(fake.writes).toEqual([
      ["CreateAccess", { ...key, Role: ROLE, ...config }],
    ]);
    access!.Policy = JSON.stringify(JSON.parse(access!.Policy), null, 2);
    access!.HomeDirectoryMappings[0].Type = "DIRECTORY";
    await fake.deployWithDrift(declare(config));
    expect(fake.calls()).toEqual(["CreateAccess"]);
  });

  it("refuses an access that exists", async () => {
    access = { ...key, Role: ROLE };
    await expect(fake.deploy(declare())).rejects.toThrow("already has access");
    access = undefined;
    errors.CreateAccess = [refusal("ResourceExistsException", 409)];
    await expect(fake.deploy(declare())).rejects.toThrow("already has access");
    expect(await fake.record("access")).toBeUndefined();
  });

  it("changes the type of the home directory in both directions", async () => {
    await fake.deploy(declare());
    await fake.deploy(declare(logical));
    // The fake keeps the old HomeDirectory, which LOGICAL doesn't use.
    expect(access).toMatchObject({ ...real, ...logical });
    await fake.deployWithDrift(declare(logical));
    expect(fake.calls()).toEqual(["CreateAccess", "UpdateAccess"]);
    await fake.deploy(declare(real));
    await fake.deployWithDrift(declare(real));
    expect(fake.calls()).toHaveLength(3);
    expect(access!.HomeDirectoryType).toBe("PATH");
  });

  it("sends back the limits that someone else added", async () => {
    await fake.deploy(declare());
    access!.Policy = policy("Deny");
    access!.PosixProfile = { Uid: 1, Gid: 1 };
    await fake.deploy(declare({ ...real, HomeDirectory: "/shop/other" }));
    expect(fake.writes[1]).toEqual([
      "UpdateAccess",
      {
        ...key,
        Role: ROLE,
        HomeDirectoryType: "PATH",
        HomeDirectory: "/shop/other",
        Policy: policy("Deny"),
        PosixProfile: { Uid: 1, Gid: 1 },
      },
    ]);
  });

  it("corrects what someone else changed", async () => {
    const config = { ...real, Policy: policy("Deny") };
    await fake.deploy(declare(config));
    access!.Policy = undefined;
    await fake.deployWithDrift(declare(config));
    expect(access!.Policy).toBe(policy("Deny"));
  });

  it("refuses to remove a limit, or to move to another group", async () => {
    const config = { ...real, Policy: policy("Deny") };
    await fake.deploy(declare(config));
    await expect(fake.deploy(declare())).rejects.toThrow("remove Policy");
    await expect(
      fake.deploy(declare({ ...config, ExternalId: "S-1-5-21-9" })),
    ).rejects.toThrow("belongs to one group");
    expect(fake.calls()).toEqual(["CreateAccess"]);
  });

  it.each([
    { HomeDirectoryType: "PATH" },
    { HomeDirectoryType: "LOGICAL", HomeDirectory: "/shop" },
    { ...logical, HomeDirectory: "/shop" },
  ])("refuses the home directory %o", async (config) => {
    await expect(fake.deploy(declare(config))).rejects.toThrow("needs Home");
    expect(fake.writes).toEqual([]);
  });

  it("deletes the access, also when it is gone", async () => {
    await fake.deploy(declare());
    access = undefined;
    await fake.destroy();
    expect(await fake.record("access")).toBeUndefined();
  });
});
