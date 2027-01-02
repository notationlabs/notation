import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  WorkSpacesIpGroup,
  WorkSpacesWorkspace,
  WorkSpacesWorkspaceDirectory,
} from "src/resources/workspaces";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const DIRECTORY = "d-0123456789";
const ROLE = "arn:aws:iam::123456789012:role/desktop";

let desktops: Record<string, any>[];
let directories: Record<string, any>[];
let client: Record<string, any>;
let group: Record<string, any> | undefined;
/** The states that the next reads return before the last one, which stays. */
let states: string[];
/** How many reads still show a change of a desktop that runs. */
let modifying: number;
/** Makes the next change of a desktop fail after WorkSpaces accepted it. */
let modificationFails: boolean;
/** Why WorkSpaces refuses the next request, without an error. */
let refused: string | undefined;
let tags: Record<string, string>;
let failures: Record<string, Error[]>;
/** Errors that come after the call took effect. */
let lost: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const fail = (from: Record<string, Error[]>, call: string) => {
  const error = from[call]?.shift();
  if (error) throw error;
};
const defined = (input: object = {}) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const failedRequests = () => {
  const ErrorMessage = refused;
  refused = undefined;
  return ErrorMessage && { FailedRequests: [{ ErrorCode: "X", ErrorMessage }] };
};
/** Moves to the next state. The state GONE removes the only entry. */
const withStates = (entries: Record<string, any>[]) => {
  if (entries[0] && states.length > 0) {
    entries[0].State = states.length > 1 ? states.shift() : states[0];
    if (entries[0].State === "GONE") entries.length = 0;
  }
  return entries;
};
const directory = (id: string) => {
  const found = directories.find(({ DirectoryId }) => DirectoryId === id);
  if (!found) throw awsError("ResourceNotFoundException");
  return found;
};
const modify =
  (name: string) =>
  ({ ResourceId, PropertiesToDelete, ...input }: any) => {
    fail(failures, `Modify${name}`);
    // AWS doesn't say that it keeps what is left out, so the fake doesn't.
    directory(ResourceId)[name] = defined(input[name]);
  };
const saveTags = ({ Tags }: any) => {
  for (const { Key, Value } of Tags ?? []) tags[Key] = Value;
};

beforeEach(() => {
  desktops = [];
  directories = [];
  client = { ReconnectEnabled: "DISABLED", LogUploadEnabled: "ENABLED" };
  group = undefined;
  states = [];
  modifying = 0;
  modificationFails = false;
  refused = undefined;
  tags = {};
  failures = {};
  lost = {};
  fake = fakeDeploys(
    sdkClient("workspaces", "WorkSpacesClient"),
    [WorkSpacesIpGroup, WorkSpacesWorkspace, WorkSpacesWorkspaceDirectory],
    {
      CreateWorkspaces({ Workspaces: [request] }) {
        const answer = failedRequests();
        if (answer) return answer;
        const { Tags, WorkspaceProperties, ...rest } = request;
        desktops.push({
          ...defined(rest),
          WorkspaceId: "ws-0123456789",
          ComputerName: "PC-1",
          WorkspaceProperties: {
            RunningMode: "AUTO_STOP",
            RunningModeAutoStopTimeoutInMinutes: 60,
            RootVolumeSizeGib: 80,
            UserVolumeSizeGib: 50,
            ComputeTypeName: "VALUE",
            Protocols: ["WSP"],
            OperatingSystemName: "AMAZON_LINUX_2",
            ...defined(WorkspaceProperties),
          },
        });
        if (states.length === 0) states = ["PENDING", "PENDING", "AVAILABLE"];
        saveTags({ Tags });
        fail(lost, "CreateWorkspaces");
        return { PendingRequests: desktops };
      },
      DescribeWorkspaces({ WorkspaceIds, UserName }) {
        const Workspaces = withStates(desktops).filter((entry) =>
          WorkspaceIds
            ? WorkspaceIds.includes(entry.WorkspaceId)
            : !UserName || entry.UserName === UserName,
        );
        return {
          Workspaces: Workspaces.map(({ pending, ...entry }) => {
            if (!pending) return entry;
            if (modifying-- > 0) {
              return {
                ...entry,
                ModificationStates: [
                  { Resource: pending.resource, State: "UPDATE_IN_PROGRESS" },
                ],
              };
            }
            delete desktops[0]!.pending;
            if (modificationFails) {
              modificationFails = false;
              desktops[0]!.ModificationStates = [
                { Resource: pending.resource, State: "UPDATE_FAILED" },
              ];
            } else Object.assign(entry.WorkspaceProperties, pending.change);
            return structuredClone(desktops[0]);
          }),
        };
      },
      ModifyWorkspaceProperties({ WorkspaceProperties: change }) {
        if (desktops[0]!.pending) {
          throw awsError("OperationInProgressException");
        }
        const sent = defined(change);
        const slow = {
          ComputeTypeName: "COMPUTE_TYPE",
          RootVolumeSizeGib: "ROOT_VOLUME",
          UserVolumeSizeGib: "USER_VOLUME",
        };
        const names = Object.keys(slow).filter((name) => name in sent);
        if (names.length > 1) throw awsError("InvalidParameterValuesException");
        if (names.length === 0) {
          Object.assign(desktops[0]!.WorkspaceProperties, sent);
          return;
        }
        modifying = 2;
        const resource = slow[names[0] as keyof typeof slow];
        desktops[0]!.pending = { change: sent, resource };
      },
      ModifyWorkspaceIamProperties({ ResourceId, WorkspaceIamRoleArn }) {
        const target =
          desktops.find((entry) => entry.WorkspaceId === ResourceId) ??
          directory(ResourceId);
        target.IamProperties = WorkspaceIamRoleArn
          ? { WorkspaceIamRoleArn }
          : undefined;
      },
      TerminateWorkspaces() {
        const answer = failedRequests();
        if (answer) return answer;
        states = ["AVAILABLE", "TERMINATING", "GONE"];
        return { FailedRequests: [] };
      },
      RegisterWorkspaceDirectory({ Tags, ...request }) {
        fail(failures, "RegisterWorkspaceDirectory");
        const DirectoryId = request.DirectoryId ?? "wsd-012345678";
        directories.push({
          ...defined(request),
          DirectoryId,
          ErrorMessage: "The subnets are full.",
          RegistrationCode: "SLiad+SECRET",
          WorkspaceSecurityGroupId: "sg-01234567",
          WorkspaceCreationProperties: {
            EnableInternetAccess: false,
            UserEnabledAsLocalAdministrator: true,
          },
          SelfservicePermissions: {
            RestartWorkspace: "ENABLED",
            RebuildWorkspace: "DISABLED",
          },
          SamlProperties: { Status: "DISABLED" },
          ipGroupIds: [],
        });
        if (states.length === 0) states = ["REGISTERING", "REGISTERED"];
        saveTags({ Tags });
        fail(lost, "RegisterWorkspaceDirectory");
        return { DirectoryId, State: "REGISTERING" };
      },
      DescribeWorkspaceDirectories: ({ DirectoryIds }) => ({
        Directories: withStates(directories).filter(
          (entry) => !DirectoryIds || DirectoryIds.includes(entry.DirectoryId),
        ),
      }),
      ModifyWorkspaceCreationProperties: modify("WorkspaceCreationProperties"),
      ModifySelfservicePermissions: modify("SelfservicePermissions"),
      ModifySamlProperties: modify("SamlProperties"),
      DescribeClientProperties: ({ ResourceIds: [ResourceId] }) => ({
        ClientPropertiesList: [{ ResourceId, ClientProperties: client }],
      }),
      ModifyClientProperties({ ClientProperties }) {
        client = defined(ClientProperties);
      },
      AssociateIpGroups({ DirectoryId, GroupIds }) {
        directory(DirectoryId).ipGroupIds.push(...GroupIds);
      },
      DisassociateIpGroups({ DirectoryId, GroupIds }) {
        const target = directory(DirectoryId);
        target.ipGroupIds = target.ipGroupIds.filter(
          (id: string) => !GroupIds.includes(id),
        );
      },
      DeregisterWorkspaceDirectory() {
        fail(failures, "DeregisterWorkspaceDirectory");
        states = ["REGISTERED", "DEREGISTERING", "GONE"];
      },
      CreateIpGroup({ GroupName, GroupDesc, UserRules, Tags }) {
        group = {
          groupId: "wsipg-012345678",
          groupName: GroupName,
          groupDesc: GroupDesc,
          userRules: UserRules,
        };
        saveTags({ Tags });
        return { GroupId: group.groupId };
      },
      DescribeIpGroups: () => ({ Result: group ? [group] : [] }),
      UpdateRulesOfIpGroup({ UserRules }) {
        group!.userRules = UserRules;
      },
      DeleteIpGroup() {
        if (directories.some((entry) => entry.ipGroupIds.length > 0)) {
          throw awsError("ResourceAssociatedException", "It is in use");
        }
        group = undefined;
      },
      DescribeTags: () => ({
        TagList: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      }),
      CreateTags: saveTags,
      DeleteTags({ TagKeys }) {
        for (const key of TagKeys) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("WorkSpacesWorkspace", () => {
  type Config = ConstructorParameters<typeof WorkSpacesWorkspace>[1]["config"];
  const base = {
    DirectoryId: DIRECTORY,
    UserName: "sam",
    BundleId: "wsb-0123456789",
  } satisfies Config;
  const full = {
    ...base,
    WorkspaceProperties: {
      RunningMode: "AUTO_STOP",
      ComputeTypeName: "STANDARD",
      UserVolumeSizeGib: 100,
    },
    IamProperties: { WorkspaceIamRoleArn: ROLE },
    Tags: { team: "shop" },
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new WorkSpacesWorkspace("sam", { config });
    });

  it("waits for the desktop, and then changes nothing", async () => {
    await deploy(full);
    expect(states).toEqual(["AVAILABLE"]);
    await deploy(full);
    expect(calls()).toEqual(["CreateWorkspaces"]);
  });

  it("makes slow changes one after the other", async () => {
    await deploy(full);
    fake.takeWrites();
    await deploy({
      ...full,
      WorkspaceProperties: {
        RunningMode: "ALWAYS_ON",
        ComputeTypeName: "PERFORMANCE",
        UserVolumeSizeGib: 200,
      },
    });
    expect(
      fake.takeWrites().map(([, input]) => defined(input.WorkspaceProperties)),
    ).toEqual([
      { ComputeTypeName: "PERFORMANCE" },
      { UserVolumeSizeGib: 200 },
      { RunningMode: "ALWAYS_ON" },
    ]);
    expect(desktops[0]!.WorkspaceProperties).toMatchObject({
      ComputeTypeName: "PERFORMANCE",
      UserVolumeSizeGib: 200,
      RunningMode: "ALWAYS_ON",
    });
  });

  it("repairs what someone else changed, and keeps what config leaves out", async () => {
    await deploy(full);
    Object.assign(desktops[0]!.WorkspaceProperties, {
      ComputeTypeName: "POWER",
      RootVolumeSizeGib: 175,
    });
    calls();
    await deploy(full);
    expect(calls()).toEqual(["ModifyWorkspaceProperties"]);
    expect(desktops[0]!.WorkspaceProperties).toMatchObject({
      ComputeTypeName: "STANDARD",
      RootVolumeSizeGib: 175,
    });
  });

  it("reports a change that failed, and repeats it", async () => {
    await deploy(full);
    const config = {
      ...full,
      WorkspaceProperties: {
        ...full.WorkspaceProperties,
        UserVolumeSizeGib: 200,
      },
    };
    modificationFails = true;
    await expect(deploy(config)).rejects.toThrow(
      "couldn't change UserVolumeSizeGib",
    );
    await deploy(config);
    expect(desktops[0]!.WorkspaceProperties.UserVolumeSizeGib).toBe(200);
  });

  it("never makes a volume smaller", async () => {
    await deploy(full);
    calls();
    const properties = { ...full.WorkspaceProperties, UserVolumeSizeGib: 50 };
    await expect(
      deploy({ ...full, WorkspaceProperties: properties }),
    ).rejects.toThrow("can't make a volume smaller");
    // The user made it larger.
    desktops[0]!.WorkspaceProperties.UserVolumeSizeGib = 500;
    await expect(deploy(full)).rejects.toThrow("UserVolumeSizeGib to 500");
    expect(calls()).toEqual([]);
  });

  it("refuses each change that would need a new desktop", async () => {
    await deploy(full);
    calls();
    for (const change of [
      { UserName: "kim" },
      { BundleId: "wsb-9876543210" },
      { DirectoryId: "d-9876543210" },
      { RootVolumeEncryptionEnabled: true },
    ]) {
      await expect(deploy({ ...full, ...change })).rejects.toThrow(
        "would delete the files of the user",
      );
    }
    await expect(
      deploy({ ...full, WorkspaceProperties: undefined }),
    ).rejects.toThrow("removes WorkspaceProperties");
    expect(calls()).toEqual([]);
  });

  it("removes the role of a desktop", async () => {
    await deploy(full);
    await deploy({ ...full, IamProperties: undefined });
    expect(desktops[0]!.IamProperties).toBeUndefined();
  });

  it("doesn't create a second desktop for a user, also after a lost create", async () => {
    lost.CreateWorkspaces = [
      awsError("InternalServerException", "Server error", 500),
    ];
    await expect(deploy(base)).rejects.toThrow();
    states = ["AVAILABLE"];
    await expect(deploy(base)).rejects.toThrow(
      /ws-0123456789 exists .*An interrupted deploy/,
    );
    states = ["TERMINATING"];
    await expect(deploy(base)).rejects.toThrow("still deleting");
    expect(desktops).toHaveLength(1);
    expect(calls()).not.toContain("TerminateWorkspaces");
  });

  it("finds a desktop without a user by its name", async () => {
    const shared = { ...base, UserName: "[UNDEFINED]" };
    await expect(deploy(shared)).rejects.toThrow("needs a WorkspaceName");
    await expect(deploy({ ...base, WorkspaceName: "kiosk" })).rejects.toThrow(
      "belongs to nobody",
    );
    desktops = [{ ...shared, WorkspaceId: "theirs", WorkspaceName: "kiosk" }];
    states = ["AVAILABLE"];
    await expect(deploy({ ...shared, WorkspaceName: "kiosk" })).rejects.toThrow(
      "because theirs exists",
    );
    await deploy({ ...shared, WorkspaceName: "lobby" });
    expect(desktops).toHaveLength(2);
  });

  it("reports a create that WorkSpaces refuses without an error", async () => {
    refused = "The bundle is missing.";
    await expect(deploy(base)).rejects.toThrow("The bundle is missing.");
    await deploy(base);
    expect(desktops).toHaveLength(1);
  });

  it("reports a broken desktop, keeps it, and can still delete it", async () => {
    states = ["PENDING", "ERROR"];
    await expect(deploy(base)).rejects.toThrow("reports ERROR");
    await expect(deploy(base)).rejects.toThrow("reports ERROR");
    expect(calls()).toEqual(["CreateWorkspaces"]);
    await fake.destroy();
    expect(desktops).toEqual([]);
  });

  it("waits until the desktop is gone", async () => {
    await deploy(base);
    calls();
    await fake.destroy();
    expect(desktops).toEqual([]);
    expect(calls()).toEqual(["TerminateWorkspaces"]);
  });

  it("reports a delete that WorkSpaces refuses without an error", async () => {
    await deploy(base);
    refused = "It is suspended.";
    await expect(fake.destroy()).rejects.toThrow("It is suspended.");
    expect(desktops).toHaveLength(1);
  });
});

describe("WorkSpacesWorkspaceDirectory", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof WorkSpacesWorkspaceDirectory>[1]
  >["config"];
  const base = { DirectoryServiceId: DIRECTORY } satisfies Config;
  const full = {
    ...base,
    SubnetIds: ["subnet-01234567", "subnet-89abcdef"],
    WorkspaceCreationProperties: { UserEnabledAsLocalAdministrator: false },
    SelfservicePermissions: { RebuildWorkspace: "DISABLED" },
    SamlProperties: {
      Status: "ENABLED",
      UserAccessUrl: "https://login.example.com/",
    },
    ClientProperties: { ReconnectEnabled: "ENABLED" },
    IamProperties: { WorkspaceIamRoleArn: ROLE },
    GroupIds: ["wsipg-012345678"],
    Tags: { team: "shop" },
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new WorkSpacesWorkspaceDirectory("office", { config });
    });

  it("registers a directory, sets it up, and then changes nothing", async () => {
    await deploy(full);
    expect(calls()).toEqual([
      "RegisterWorkspaceDirectory",
      "ModifyWorkspaceCreationProperties",
      "ModifySelfservicePermissions",
      "ModifySamlProperties",
      "ModifyClientProperties",
      "ModifyWorkspaceIamProperties",
      "AssociateIpGroups",
    ]);
    expect(directories[0]).toMatchObject({
      // Each call also sends the live members that config doesn't set.
      WorkspaceCreationProperties: {
        EnableInternetAccess: false,
        UserEnabledAsLocalAdministrator: false,
      },
      SelfservicePermissions: {
        RestartWorkspace: "ENABLED",
        RebuildWorkspace: "DISABLED",
      },
    });
    expect(client).toEqual({
      ReconnectEnabled: "ENABLED",
      LogUploadEnabled: "ENABLED",
    });
    await deploy(full);
    expect(calls()).toEqual([]);
  });

  it("doesn't put the registration code into its outputs", async () => {
    await deploy(full);
    expect(JSON.stringify(fake.events)).not.toContain("SLiad+SECRET");
  });

  it("finishes a directory whose setup failed", async () => {
    failures.ModifySamlProperties = [
      awsError("AccessDeniedException", "Not allowed"),
    ];
    await expect(deploy(full)).rejects.toThrow(/AWS created the .*Not allowed/);
    calls();
    await deploy(full);
    expect(calls()).not.toContain("RegisterWorkspaceDirectory");
    expect(directories[0]!.SamlProperties).toEqual(full.SamlProperties);
    await deploy(full);
    expect(calls()).toEqual([]);
  });

  it("reports a registration that failed, keeps it, and can remove it", async () => {
    states = ["REGISTERING", "ERROR"];
    await expect(deploy(base)).rejects.toThrow("The subnets are full.");
    await expect(deploy(base)).rejects.toThrow("The subnets are full.");
    expect(calls()).toEqual(["RegisterWorkspaceDirectory"]);
    await fake.destroy();
    expect(directories).toEqual([]);
  });

  it("adds IP groups before it removes others", async () => {
    await deploy(full);
    fake.takeWrites();
    await deploy({ ...full, GroupIds: ["wsipg-876543210"] });
    expect(fake.takeWrites()).toEqual([
      [
        "AssociateIpGroups",
        { DirectoryId: DIRECTORY, GroupIds: ["wsipg-876543210"] },
      ],
      [
        "DisassociateIpGroups",
        { DirectoryId: DIRECTORY, GroupIds: ["wsipg-012345678"] },
      ],
    ]);
    directories[0]!.ipGroupIds = [];
    await deploy({ ...full, GroupIds: ["wsipg-876543210"] });
    expect(directories[0]!.ipGroupIds).toEqual(["wsipg-876543210"]);
    await expect(deploy({ ...full, GroupIds: undefined })).rejects.toThrow(
      "can connect from every address",
    );
    await deploy({ ...full, GroupIds: [] });
    expect(directories[0]!.ipGroupIds).toEqual([]);
  });

  it("removes what an update can delete, and refuses the rest", async () => {
    await deploy(full);
    fake.takeWrites();
    const SamlProperties = { Status: "DISABLED" } as const;
    await deploy({ ...full, SamlProperties, IamProperties: undefined });
    expect(fake.takeWrites()).toEqual([
      [
        "ModifySamlProperties",
        {
          ResourceId: DIRECTORY,
          SamlProperties,
          PropertiesToDelete: ["SAML_PROPERTIES_USER_ACCESS_URL"],
        },
      ],
      [
        "ModifyWorkspaceIamProperties",
        {
          ResourceId: DIRECTORY,
          PropertiesToDelete: ["WORKSPACE_IAM_ROLE_ARN"],
        },
      ],
    ]);
    const rest = { ...full, SamlProperties, IamProperties: undefined };
    await expect(
      deploy({ ...rest, SamlProperties: undefined }),
    ).rejects.toThrow('Set Status of SamlProperties to "DISABLED"');
    await expect(
      deploy({ ...rest, WorkspaceCreationProperties: {} }),
    ).rejects.toThrow("removes WorkspaceCreationProperties.UserEnabledAs");
    expect(calls()).toEqual([]);
  });

  it("refuses what only the registration sets", async () => {
    await deploy(full);
    calls();
    await expect(deploy({ ...full, Tenancy: "DEDICATED" })).rejects.toThrow(
      "only when it registers",
    );
    await expect(
      deploy({ ...full, DirectoryServiceId: "d-9876543210" }),
    ).rejects.toThrow("only when it registers");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a directory", async () => {
    directories = [{ DirectoryId: DIRECTORY, ipGroupIds: [] }];
    states = ["REGISTERED"];
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    states = ["DEREGISTERING"];
    await expect(deploy(base)).rejects.toThrow("still deregistering");
    directories = [];
    failures.RegisterWorkspaceDirectory = [
      awsError("ResourceAlreadyExistsException", "It is registered."),
    ];
    await expect(deploy(base)).rejects.toThrow("It is registered.");
    await fake.destroy();
    expect(calls()).not.toContain("DeregisterWorkspaceDirectory");
  });

  it("finds a directory of its own after a lost create by its name", async () => {
    await expect(deploy({ WorkspaceType: "POOLS" })).rejects.toThrow(
      "needs a DirectoryServiceId, or a WorkspaceDirectoryName",
    );
    const config = { WorkspaceDirectoryName: "pool" };
    lost.RegisterWorkspaceDirectory = [
      awsError("InternalServerException", "Server error", 500),
    ];
    await expect(deploy(config)).rejects.toThrow();
    states = ["REGISTERED"];
    await expect(deploy(config)).rejects.toThrow("Refusing to take over");
    expect(directories).toHaveLength(1);
  });

  it("waits until the directory is gone, and explains a refusal", async () => {
    await deploy(base);
    failures.DeregisterWorkspaceDirectory = [
      awsError("InvalidResourceStateException", "It has desktops."),
    ];
    await expect(fake.destroy()).rejects.toThrow(
      /It has desktops\. Delete its WorkSpaces first/,
    );
    calls();
    await fake.destroy();
    expect(directories).toEqual([]);
    expect(calls()).toEqual(["DeregisterWorkspaceDirectory"]);
  });
});

describe("WorkSpacesIpGroup", () => {
  it("changes its rules, and outlives the directory that uses it", async () => {
    const deploy = (ipRule: string) =>
      fake.deploy(() => {
        const office = new WorkSpacesIpGroup("office-ips", {
          config: { GroupName: "office", UserRules: [{ ipRule }] },
        });
        new WorkSpacesWorkspaceDirectory("office", {
          config: {
            DirectoryServiceId: DIRECTORY,
            GroupIds: [office.outputRef("GroupId")],
          },
        });
      });
    await deploy("203.0.113.0/24");
    await deploy("203.0.113.0/24");
    expect(calls()).toEqual([
      "CreateIpGroup",
      "RegisterWorkspaceDirectory",
      "AssociateIpGroups",
    ]);
    await deploy("198.51.100.0/24");
    expect(calls()).toEqual(["UpdateRulesOfIpGroup"]);
    await fake.destroy();
    expect(calls()).toEqual(["DeregisterWorkspaceDirectory", "DeleteIpGroup"]);
  });
});
