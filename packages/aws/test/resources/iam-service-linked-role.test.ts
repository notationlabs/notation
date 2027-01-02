import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  IAMGroup,
  IAMGroupMembership,
  IAMGroupPolicyAttachment,
  IAMServiceLinkedRole,
  IAMUser,
  IAMUserPolicyAttachment,
} from "src/resources/iam";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { IAMClient } = createRequire(
  require.resolve("@notation/blueprints-aws-iam"),
)("@aws-sdk/client-iam");

const noSuch = () => refusal("NoSuchEntityException", 404);

let role: { RoleName: string; Arn: string; Description?: string } | undefined;
/** What IAM answers about the deletion, in order. The last one stays. */
let deletion: { Status: string; Reason?: object }[];
/** How many times IAM answers that it can't find the deletion. */
let unknownTask: number;
let afterCreate: () => void;
let groups: Set<string>;
let users: Set<string>;
let members: Set<string>;
let attached: Set<string>;

/** Refuses to delete what something else still uses, as IAM does. */
const refuseUsed = (...names: (string | undefined)[]) => {
  const used = [...members, ...attached].some((entry) =>
    names.includes(entry.split(" ")[0]),
  );
  if (used) throw refusal("DeleteConflictException", 409);
};
const attachments = (kind: "User" | "Group") => ({
  [`ListAttached${kind}Policies`]: (input: any) => ({
    AttachedPolicies: [...attached]
      .filter((entry) => entry.startsWith(`${input[`${kind}Name`]} `))
      .map((entry) => ({ PolicyArn: entry.split(" ")[1] })),
    IsTruncated: false,
  }),
  [`Attach${kind}Policy`]: (input: any) => {
    attached.add(`${input[`${kind}Name`]} ${input.PolicyArn}`);
  },
  [`Detach${kind}Policy`]: (input: any) => {
    if (!attached.delete(`${input[`${kind}Name`]} ${input.PolicyArn}`)) {
      throw noSuch();
    }
  },
});

const aws = useFakeAws({
  client: IAMClient,
  classes: [
    IAMGroup,
    IAMGroupMembership,
    IAMGroupPolicyAttachment,
    IAMServiceLinkedRole,
    IAMUser,
    IAMUserPolicyAttachment,
  ],
  answers: {
    CreateServiceLinkedRole({ AWSServiceName, CustomSuffix, Description }) {
      if (role) {
        throw refusal(
          "InvalidInputException",
          400,
          "Service role name has been taken in this account",
        );
      }
      const RoleName = `AWSServiceRoleForShop${CustomSuffix ? `_${CustomSuffix}` : ""}`;
      role = {
        RoleName,
        Arn: `arn:aws:iam::123456789012:role/aws-service-role/${AWSServiceName}/${RoleName}`,
        Description: Description ?? "Written by the service",
      };
      afterCreate();
      return { Role: role };
    },
    GetRole() {
      if (!role) throw noSuch();
      return { Role: role };
    },
    UpdateRoleDescription({ Description }) {
      if (!role) throw noSuch();
      role.Description = Description;
    },
    DeleteServiceLinkedRole() {
      if (!role) throw noSuch();
      return { DeletionTaskId: "task/1" };
    },
    GetServiceLinkedRoleDeletionStatus({ DeletionTaskId }) {
      expect(DeletionTaskId).toBe("task/1");
      if (unknownTask > 0) {
        unknownTask -= 1;
        throw noSuch();
      }
      const answer = deletion.length > 1 ? deletion.shift()! : deletion[0]!;
      if (answer.Status === "SUCCEEDED") role = undefined;
      return answer;
    },

    CreateUser: ({ UserName }) => void users.add(UserName),
    GetUser({ UserName }) {
      if (!users.has(UserName)) throw noSuch();
      return {
        User: { UserName, UserId: "AIDA1", Arn: "arn:user", Path: "/" },
      };
    },
    DeleteUser({ UserName }) {
      refuseUsed(UserName);
      if (!users.delete(UserName)) throw noSuch();
    },
    CreateGroup: ({ GroupName }) => void groups.add(GroupName),
    GetGroup({ GroupName }) {
      if (!groups.has(GroupName)) throw noSuch();
      return {
        Group: { GroupName, GroupId: "AGPA1", Arn: "arn:group", Path: "/" },
      };
    },
    DeleteGroup({ GroupName }) {
      if ([...members].some((entry) => entry.endsWith(` ${GroupName}`))) {
        throw refusal("DeleteConflictException", 409);
      }
      refuseUsed(GroupName);
      if (!groups.delete(GroupName)) throw noSuch();
    },
    AddUserToGroup: ({ UserName, GroupName }) =>
      void members.add(`${UserName} ${GroupName}`),
    RemoveUserFromGroup({ UserName, GroupName }) {
      if (!members.delete(`${UserName} ${GroupName}`)) throw noSuch();
    },
    // One group on each page.
    ListGroupsForUser({ UserName, Marker = "0" }) {
      const all = [...members].filter((entry) =>
        entry.startsWith(`${UserName} `),
      );
      const next = Number(Marker) + 1;
      return {
        Groups: all
          .slice(next - 1, next)
          .map((entry) => ({ GroupName: entry.split(" ")[1] })),
        IsTruncated: next < all.length,
        ...(next < all.length && { Marker: String(next) }),
      };
    },
    ...attachments("User"),
    ...attachments("Group"),
  },
});

beforeEach(() => {
  role = undefined;
  deletion = [{ Status: "SUCCEEDED" }];
  unknownTask = 0;
  afterCreate = () => {};
  groups = new Set();
  users = new Set();
  members = new Set();
  attached = new Set();
});

const takeWrites = () => {
  const writes = aws.writes();
  aws.calls.length = 0;
  return writes;
};

describe("IAMServiceLinkedRole", () => {
  const deploy = (config: Record<string, unknown> = {}) =>
    aws.deploy(() => {
      new IAMServiceLinkedRole("role", {
        config: { AWSServiceName: "shop.amazonaws.com", ...config },
      });
    });

  it("changes the description, but leaves the one of the service alone", async () => {
    await deploy();
    takeWrites();
    role!.Description = "Changed by the service";
    await deploy();
    expect(takeWrites()).toEqual([]);
    await deploy({ Description: "Ours" });
    expect(role!.Description).toBe("Ours");
    role!.Description = "Theirs";
    await deploy({ Description: "Ours" });
    expect(role!.Description).toBe("Ours");
    await expect(deploy()).rejects.toThrow('Set Description to ""');
    await deploy({ Description: "" });
    expect(role!.Description).toBe("");
  });

  it("doesn't take over a role, also after a lost answer", async () => {
    role = { RoleName: "AWSServiceRoleForShop", Arn: "arn:theirs" };
    await expect(deploy()).rejects.toThrow("leave it out of your code");
    await aws.destroy();
    expect(role).toBeDefined();

    role = undefined;
    afterCreate = () => {
      throw refusal("TimeoutError", 500, "socket hang up");
    };
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow("an earlier deploy was interrupted");
    expect(role).toBeDefined();
  });

  it("starts one deletion and waits for it", async () => {
    await deploy();
    takeWrites();
    deletion = [
      { Status: "NOT_STARTED" },
      { Status: "IN_PROGRESS" },
      { Status: "SUCCEEDED" },
    ];
    await aws.destroy();
    expect(takeWrites()).toEqual(["DeleteServiceLinkedRole"]);
    expect(role).toBeUndefined();
  });

  it("waits while IAM can't find the deletion that it started", async () => {
    await deploy();
    takeWrites();
    unknownTask = 2;
    await aws.destroy();
    expect(takeWrites()).toEqual(["DeleteServiceLinkedRole"]);
    expect(role).toBeUndefined();
  });

  it("says what still uses the role, and can try again", async () => {
    await deploy();
    deletion = [
      {
        Status: "FAILED",
        Reason: {
          Reason: "The role is in use.",
          RoleUsageList: [{ Region: "us-west-2", Resources: ["arn:cluster"] }],
        },
      },
    ];
    await expect(aws.destroy()).rejects.toThrow(
      "The role is in use. Used by us-west-2: arn:cluster. Delete what uses",
    );
    expect(role).toBeDefined();
    deletion = [{ Status: "SUCCEEDED" }];
    await aws.destroy();
    expect(role).toBeUndefined();
  });

  it("refuses another service", async () => {
    await deploy();
    await expect(
      deploy({ AWSServiceName: "other.amazonaws.com" }),
    ).rejects.toThrow("Replacing this IAMServiceLinkedRole would delete");
  });
});

describe("attachments", () => {
  const PolicyArn = "arn:aws:iam::aws:policy/ReadOnlyAccess";
  const declare = () => {
    const user = new IAMUser("user", { config: { UserName: "ada" } });
    const group = new IAMGroup("group", { config: { GroupName: "support" } });
    new IAMGroupMembership("member", {
      config: {
        GroupName: group.outputRef("GroupName"),
        UserName: user.outputRef("UserName"),
      },
    });
    new IAMUserPolicyAttachment("user:read", {
      config: { UserName: user.outputRef("UserName"), PolicyArn },
    });
    new IAMGroupPolicyAttachment("group:read", {
      config: { GroupName: group.outputRef("GroupName"), PolicyArn },
    });
  };

  it("repairs, and deletes before the user and the group", async () => {
    await aws.deploy(declare);
    members = new Set(["ada other"]);
    attached.clear();
    await aws.deploy(declare);
    expect(members).toEqual(new Set(["ada other", "ada support"]));
    expect(attached.size).toBe(2);
    takeWrites();
    await aws.deploy(declare);
    expect(takeWrites()).toEqual([]);

    members.delete("ada other");
    await aws.destroy();
    expect([members, attached, users, groups].map(({ size }) => size)).toEqual([
      0, 0, 0, 0,
    ]);
  });

  it("refuses an attachment or a membership that exists", async () => {
    users.add("ada");
    members = new Set(["ada support"]);
    attached = new Set([`ada ${PolicyArn}`, `support ${PolicyArn}`]);
    for (const create of [
      () =>
        new IAMGroupMembership("member", {
          config: { GroupName: "support", UserName: "ada" },
        }),
      () =>
        new IAMUserPolicyAttachment("user:read", {
          config: { UserName: "ada", PolicyArn },
        }),
      () =>
        new IAMGroupPolicyAttachment("group:read", {
          config: { GroupName: "support", PolicyArn },
        }),
    ]) {
      await expect(aws.deploy(() => void create())).rejects.toThrow(
        "Refusing to take over",
      );
    }
    await aws.destroy();
    expect(members.size + attached.size).toBe(3);
  });
});
