import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GuardDutyMember,
  GuardDutyOrganizationAdminAccount,
  GuardDutyOrganizationConfiguration,
} from "src/resources/guardduty";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const DetectorId = "d1";
const AccountId = "210987654321";

let member: Record<string, any> | undefined;
let admins: { AdminAccountId: string; AdminStatus: string }[];
let configuration: Record<string, any>;
/** The state that a new member gets. */
let newStatus: string;
let unprocessed: Record<string, string>;
/** How many reads still show the old state. */
let lag: number;
let detector: boolean;
let fake: ReturnType<typeof fakeDeploys>;

/** Answers as GuardDuty does for one account, which can be refused. */
const forMember = (call: string, apply: () => void) => () => {
  if (!detector) throw awsError("BadRequestException", "No detector");
  const Result = unprocessed[call];
  if (Result) return { UnprocessedAccounts: [{ AccountId, Result }] };
  apply();
  return { UnprocessedAccounts: [] };
};
const settled = () => lag-- <= 0;

beforeEach(() => {
  member = undefined;
  admins = [];
  configuration = { AutoEnableOrganizationMembers: "NONE", Features: [] };
  newStatus = "Enabled";
  unprocessed = {};
  lag = 0;
  detector = true;
  fake = fakeDeploys(
    sdkClient("guardduty", "GuardDutyClient"),
    [
      GuardDutyMember,
      GuardDutyOrganizationAdminAccount,
      GuardDutyOrganizationConfiguration,
    ],
    {
      ListDetectors: () => ({ DetectorIds: detector ? [DetectorId] : [] }),
      GetMembers() {
        if (!detector) throw awsError("BadRequestException", "No detector");
        if (!member || unprocessed.GetMembers) {
          return {
            Members: [],
            UnprocessedAccounts: [{ AccountId, Result: "Can't read it" }],
          };
        }
        if (member.next && settled()) {
          member.RelationshipStatus = member.next;
          delete member.next;
        }
        return { Members: [member], UnprocessedAccounts: [] };
      },
      ListMembers: ({ OnlyAssociated, NextToken }) => {
        expect(OnlyAssociated).toBe("false");
        return NextToken
          ? { Members: member ? [member] : [] }
          : { Members: [], NextToken: "2" };
      },
      CreateMembers({ AccountDetails: [details] }) {
        return forMember("CreateMembers", () => {
          member = { ...details, RelationshipStatus: newStatus };
        })();
      },
      InviteMembers: forMember("InviteMembers", () => {
        Object.assign(member!, {
          RelationshipStatus: "Invited",
          InvitedAt: "2027-01-01",
        });
      }),
      StartMonitoringMembers: forMember("StartMonitoringMembers", () => {
        member!.next = "Enabled";
      }),
      StopMonitoringMembers: forMember("StopMonitoringMembers", () => {
        member!.next = "Disabled";
      }),
      DisassociateMembers: forMember("DisassociateMembers", () => {
        member!.RelationshipStatus = "Removed";
      }),
      DeleteMembers: forMember("DeleteMembers", () => {
        member = undefined;
      }),
      ListOrganizationAdminAccounts() {
        if (admins[0]?.AdminStatus === "DISABLE_IN_PROGRESS" && settled()) {
          admins = [];
        }
        return { AdminAccounts: admins };
      },
      EnableOrganizationAdminAccount({ AdminAccountId }) {
        admins.push({ AdminAccountId, AdminStatus: "ENABLED" });
      },
      DisableOrganizationAdminAccount() {
        if (!admins.length) throw awsError("BadRequestException", "No admin");
        admins[0]!.AdminStatus = "DISABLE_IN_PROGRESS";
      },
      // One feature on each page.
      DescribeOrganizationConfiguration({ NextToken }) {
        const { Features, ...settings } = configuration;
        const at = Number(NextToken ?? 0);
        return {
          ...settings,
          Features: Features.slice(at, at + 1),
          NextToken: at + 1 < Features.length ? String(at + 1) : undefined,
        };
      },
      UpdateOrganizationConfiguration({ DetectorId: _, ...input }) {
        if (unprocessed.UpdateOrganizationConfiguration) {
          throw awsError("BadRequestException", "Refused.");
        }
        configuration = { Features: [], ...input };
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("GuardDutyMember", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof GuardDutyMember>[1]
  >["config"];
  const base = { DetectorId, AccountId, Email: "a@example.com" };
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(() => {
      new GuardDutyMember("member", { config: { ...base, ...config } });
    });

  it("adds an account of the organization, and removes it", async () => {
    await deploy();
    await deploy();
    expect(calls()).toEqual(["CreateMembers"]);
    await fake.destroy();
    expect(calls()).toEqual(["DisassociateMembers", "DeleteMembers"]);
    expect(member).toBeUndefined();
  });

  it("invites another account once", async () => {
    newStatus = "Created";
    await deploy({ Invite: true, Message: "Hi" });
    expect(fake.takeWrites()[1]).toEqual([
      "InviteMembers",
      expect.objectContaining({ AccountIds: [AccountId], Message: "Hi" }),
    ]);
    await deploy({ Invite: true, Message: "Hello" });
    expect(calls()).toEqual([]);
    await fake.destroy();
    expect(calls()).toEqual(["DeleteMembers"]);
  });

  it("invites again after GuardDuty refused the invitation", async () => {
    newStatus = "Created";
    unprocessed.InviteMembers = "No GuardDuty there";
    await expect(deploy({ Invite: true })).rejects.toThrow(
      /AWS created the .*No GuardDuty there/,
    );
    unprocessed = {};
    calls();
    await deploy({ Invite: true });
    expect(calls()).toEqual(["InviteMembers"]);
  });

  it("fails if GuardDuty refuses the account, and forgets it", async () => {
    unprocessed.CreateMembers = "Wrong address";
    await expect(deploy()).rejects.toThrow("Wrong address");
    unprocessed = {};
    await deploy();
    expect(member).toBeDefined();
  });

  it("stops and starts to monitor, and waits for it", async () => {
    await deploy();
    calls();
    lag = 3;
    await deploy({ Monitoring: "DISABLED" });
    expect(calls()).toEqual(["StopMonitoringMembers"]);
    expect(member!.RelationshipStatus).toBe("Disabled");
    await deploy({ Monitoring: "ENABLED" });
    expect(calls()).toEqual(["StartMonitoringMembers"]);
    member!.RelationshipStatus = "Disabled";
    await deploy({ Monitoring: "ENABLED" });
    expect(member!.RelationshipStatus).toBe("Enabled");
  });

  it("waits for the account to accept before it stops to monitor", async () => {
    newStatus = "Created";
    await deploy({ Invite: true });
    calls();
    await deploy({ Invite: true, Monitoring: "ENABLED" });
    await expect(
      deploy({ Invite: true, Monitoring: "DISABLED" }),
    ).rejects.toThrow("has to accept the invitation first");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over or remove a member of someone else", async () => {
    member = { AccountId, RelationshipStatus: "Enabled" };
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(member).toBeDefined();
    expect(calls()).toEqual([]);
  });

  it("finds a member in the list if GetMembers can't read it", async () => {
    await deploy();
    calls();
    unprocessed.GetMembers = "Later";
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("keeps a member that GuardDuty refuses to remove", async () => {
    await deploy();
    unprocessed.DisassociateMembers = "ALL is set.";
    await expect(fake.destroy()).rejects.toThrow(/ALL is set.*NEW or NONE/);
    unprocessed = {};
    await fake.destroy();
    expect(member).toBeUndefined();
  });

  it("succeeds to delete when the detector is gone", async () => {
    await deploy();
    detector = false;
    await fake.destroy();
  });

  it("refuses to replace it", async () => {
    await deploy();
    await expect(deploy({ Email: "b@example.com" })).rejects.toThrow("eplac");
  });
});

describe("GuardDutyOrganizationAdminAccount", () => {
  const deploy = (AdminAccountId = AccountId) =>
    fake.deploy(() => {
      new GuardDutyOrganizationAdminAccount("admin", {
        config: { AdminAccountId },
      });
    });

  it("chooses the administrator, and waits until it is removed", async () => {
    await deploy();
    await deploy();
    expect(calls()).toEqual(["EnableOrganizationAdminAccount"]);
    lag = 3;
    await fake.destroy();
    expect(calls()).toEqual(["DisableOrganizationAdminAccount"]);
    expect(admins).toEqual([]);
  });

  it.each([AccountId, "111122223333"])(
    "doesn't take over the administrator %s",
    async (AdminAccountId) => {
      admins = [{ AdminAccountId, AdminStatus: "ENABLED" }];
      await expect(deploy()).rejects.toThrow("Refusing to take over");
      await fake.destroy();
      expect(admins).toHaveLength(1);
      expect(calls()).toEqual([]);
    },
  );

  it("doesn't choose one while GuardDuty removes another", async () => {
    admins = [
      { AdminAccountId: AccountId, AdminStatus: "DISABLE_IN_PROGRESS" },
    ];
    lag = 5;
    await expect(deploy()).rejects.toThrow("still removing");
    expect(calls()).toEqual([]);
  });

  it("refuses to move the administration", async () => {
    await deploy();
    calls();
    await expect(deploy("111122223333")).rejects.toThrow("doesn't move");
    expect(calls()).toEqual([]);
  });
});

describe("GuardDutyOrganizationConfiguration", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof GuardDutyOrganizationConfiguration>[1]
  >["config"];
  const s3 = { Name: "S3_DATA_EVENTS", AutoEnable: "ALL" } as const;
  const runtime = {
    Name: "RUNTIME_MONITORING",
    AutoEnable: "NEW",
    AdditionalConfiguration: [
      { Name: "EC2_AGENT_MANAGEMENT", AutoEnable: "NEW" },
    ],
  } as const;
  const base = {
    DetectorId,
    AutoEnableOrganizationMembers: "NEW",
    Features: [s3, runtime],
  } as unknown as Config;
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(() => {
      new GuardDutyOrganizationConfiguration("organization", {
        config: { ...base, ...config },
      });
    });
  const feature = (name: string) =>
    configuration.Features.find(({ Name }: any) => Name === name);

  it("sets the settings, repairs them, and leaves them on delete", async () => {
    await deploy();
    await deploy();
    expect(calls()).toEqual(["UpdateOrganizationConfiguration"]);
    configuration.AutoEnableOrganizationMembers = "NONE";
    feature("RUNTIME_MONITORING").AdditionalConfiguration[0].AutoEnable =
      "NONE";
    await deploy();
    expect(configuration).toEqual({
      AutoEnableOrganizationMembers: "NEW",
      Features: [s3, runtime],
    });
    calls();
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("sends back the features and parts that the config leaves out", async () => {
    const part = { Name: "ECS_FARGATE_AGENT_MANAGEMENT", AutoEnable: "ALL" };
    const rds = { Name: "RDS_LOGIN_EVENTS", AutoEnable: "ALL" };
    configuration.Features = [
      { ...runtime, AdditionalConfiguration: [part] },
      { Name: "EKS_RUNTIME_MONITORING", AutoEnable: "NONE" },
      { Name: "SOMETHING_NEW", AutoEnable: "NEW" },
      rds,
    ];
    await deploy();
    expect(configuration.Features).toEqual([
      s3,
      {
        ...runtime,
        AdditionalConfiguration: [...runtime.AdditionalConfiguration, part],
      },
      rds,
    ]);
  });

  it("sends one kind of runtime monitoring if the config has none", async () => {
    configuration.Features = [
      { Name: "EKS_RUNTIME_MONITORING", AutoEnable: "NONE" },
      runtime,
    ];
    await deploy({ Features: undefined });
    expect(configuration.Features).toEqual([runtime]);
  });

  it.each([
    [{ AutoEnableOrganizationMembers: "ALL" }, "AutoEnableOrganizationMembers"],
    [{ Features: [{ ...s3, AutoEnable: "NEW" }] }, "S3_DATA_EVENTS to NEW"],
    [
      {
        Features: [
          {
            ...runtime,
            AdditionalConfiguration: [
              { Name: "EC2_AGENT_MANAGEMENT", AutoEnable: "ALL" },
            ],
          },
        ],
      },
      "RUNTIME_MONITORING.EC2_AGENT_MANAGEMENT to ALL",
    ],
  ])("doesn't overwrite a setting of someone else: %#", async (live, text) => {
    Object.assign(configuration, live);
    await expect(deploy()).rejects.toThrow(text);
    expect(calls()).toEqual([]);
  });

  it("accepts settings that are the same already", async () => {
    Object.assign(configuration, {
      AutoEnableOrganizationMembers: "NEW",
      Features: [s3, runtime],
    });
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("refuses to remove a feature or a part", async () => {
    await deploy();
    calls();
    await expect(
      deploy({ Features: [s3] as Config["Features"] }),
    ).rejects.toThrow("AutoEnable of RUNTIME_MONITORING");
    await expect(
      deploy({
        Features: [
          s3,
          { ...runtime, AdditionalConfiguration: [] },
        ] as Config["Features"],
      }),
    ).rejects.toThrow("RUNTIME_MONITORING.EC2_AGENT_MANAGEMENT");
    expect(calls()).toEqual([]);
  });

  it("names the features that it sent back when GuardDuty refuses", async () => {
    configuration.Features = [{ Name: "RDS_LOGIN_EVENTS", AutoEnable: "ALL" }];
    unprocessed.UpdateOrganizationConfiguration = "yes";
    await expect(deploy()).rejects.toThrow("RDS_LOGIN_EVENTS");
  });

  it("refuses both kinds of runtime monitoring", () =>
    expect(
      deploy({
        Features: [
          runtime,
          { Name: "EKS_RUNTIME_MONITORING", AutoEnable: "NEW" },
        ] as unknown as Config["Features"],
      }),
    ).rejects.toThrow("together"));
});
