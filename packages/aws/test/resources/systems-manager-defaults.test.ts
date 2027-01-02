import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SystemsManagerDefaultPatchBaseline,
  SystemsManagerDocumentPermission,
} from "src/resources/ssm";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const arn = (id: string) =>
  `arn:aws:ssm:us-west-2:111122223333:patchbaseline/${id}`;
const AWS_ID = arn("pb-0000000000000000a");
const MINE = "pb-00000000000000001";
const OTHER = "pb-00000000000000002";
const WINDOWS = "pb-00000000000000003";

let systems: Record<string, string>;
let defaults: Record<string, string>;
let predefined: { BaselineId: string; BaselineName: string }[];
let accounts: string[] | undefined;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};

beforeEach(() => {
  systems = {
    [AWS_ID]: "UBUNTU",
    [MINE]: "UBUNTU",
    [OTHER]: "UBUNTU",
    [WINDOWS]: "WINDOWS",
  };
  defaults = { UBUNTU: AWS_ID };
  predefined = [
    { BaselineId: AWS_ID, BaselineName: "AWS-UbuntuDefaultPatchBaseline" },
    { BaselineId: arn("pb-b"), BaselineName: "AWS-UbuntuOther" },
  ];
  accounts = [];
  failures = {};
  fake = fakeDeploys(
    sdkClient("ssm", "SSMClient"),
    [SystemsManagerDefaultPatchBaseline, SystemsManagerDocumentPermission],
    {
      GetDefaultPatchBaseline: ({ OperatingSystem }) => ({
        OperatingSystem,
        BaselineId: defaults[OperatingSystem],
      }),
      GetPatchBaseline({ BaselineId }) {
        if (!systems[BaselineId]) throw awsError("DoesNotExistException");
        return { BaselineId, OperatingSystem: systems[BaselineId] };
      },
      RegisterDefaultPatchBaseline({ BaselineId }) {
        defaults[systems[BaselineId]!] = BaselineId;
        failing("RegisterDefaultPatchBaseline");
      },
      DescribePatchBaselines: ({ NextToken }) =>
        NextToken
          ? { BaselineIdentities: predefined }
          : { BaselineIdentities: [], NextToken: "more" },
      DescribeDocumentPermission({ NextToken }) {
        if (!accounts) throw awsError("InvalidDocument");
        // Two pages, of which the first can be empty.
        return NextToken
          ? { AccountIds: accounts.slice(1) }
          : { AccountIds: accounts.slice(0, 1), NextToken: "more" };
      },
      ModifyDocumentPermission({
        AccountIdsToAdd = [],
        AccountIdsToRemove = [],
      }) {
        failing("ModifyDocumentPermission");
        if (!accounts) throw awsError("InvalidDocument");
        expect(AccountIdsToAdd.length).toBeLessThanOrEqual(20);
        expect(AccountIdsToRemove.length).toBeLessThanOrEqual(20);
        accounts = [
          ...accounts.filter((id) => !AccountIdsToRemove.includes(id)),
          ...AccountIdsToAdd,
        ];
        if (accounts.includes("All") && accounts.length > 1) {
          throw awsError("InvalidPermissionType");
        }
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const records = () => fake.runtime.state.values();

describe("SystemsManagerDefaultPatchBaseline", () => {
  const deploy = (BaselineId: string, Replaces?: string) =>
    fake.deploy(
      () =>
        void new SystemsManagerDefaultPatchBaseline("default", {
          config: { OperatingSystem: "UBUNTU", BaselineId, Replaces },
        }),
    );

  it("takes the place of AWS's baseline, and goes back to it", async () => {
    await deploy(MINE);
    await deploy(MINE);
    expect(calls()).toEqual(["RegisterDefaultPatchBaseline"]);
    expect(defaults).toEqual({ UBUNTU: MINE });
    await fake.destroy();
    expect(defaults).toEqual({ UBUNTU: AWS_ID });
    expect(await records()).toEqual([]);
  });

  it("refuses a default that someone chose, unless Replaces names it", async () => {
    defaults.UBUNTU = OTHER;
    await expect(deploy(MINE)).rejects.toThrow(`set Replaces to "${OTHER}"`);
    expect(calls()).toEqual([]);
    await deploy(MINE, OTHER);
    expect(defaults.UBUNTU).toBe(MINE);
  });

  it("refuses a baseline for another system", async () => {
    await expect(deploy(WINDOWS)).rejects.toThrow("is for WINDOWS");
    await deploy(MINE);
    await expect(deploy(WINDOWS)).rejects.toThrow("is for WINDOWS");
    expect(defaults).toEqual({ UBUNTU: MINE });
  });

  it("goes on after a lost answer with Replaces", async () => {
    failures.RegisterDefaultPatchBaseline = [awsError("Lost", "lost", 500)];
    await expect(deploy(MINE)).rejects.toThrow();
    await expect(deploy(MINE)).rejects.toThrow("is already the default");
    await deploy(MINE, MINE);
    expect(defaults.UBUNTU).toBe(MINE);
  });

  it("changes and restores the default", async () => {
    await deploy(MINE);
    await deploy(OTHER);
    expect(defaults.UBUNTU).toBe(OTHER);
    defaults.UBUNTU = MINE;
    await deploy(OTHER);
    expect(defaults.UBUNTU).toBe(OTHER);
  });

  it("takes AWS's baseline by its ID or its ARN", async () => {
    await deploy(AWS_ID);
    calls();
    defaults.UBUNTU = "pb-0000000000000000a";
    await deploy(AWS_ID);
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("leaves a default that someone else chose since", async () => {
    await deploy(MINE);
    defaults.UBUNTU = OTHER;
    await fake.destroy();
    expect(defaults.UBUNTU).toBe(OTHER);
  });

  it("keeps the record if it can't tell which baseline is AWS's", async () => {
    await deploy(MINE);
    predefined.push(predefined[0]!);
    await expect(fake.destroy()).rejects.toThrow("but found 2");
    expect(defaults.UBUNTU).toBe(MINE);
    expect(await records()).toHaveLength(1);
  });
});

describe("SystemsManagerDocumentPermission", () => {
  type Sharing = { AccountIds?: string[]; Public?: true };
  const deploy = (sharing: Sharing) =>
    fake.deploy(
      () =>
        void new SystemsManagerDocumentPermission("sharing", {
          config: { Name: "shop-restart", ...sharing },
        }),
    );
  const ids = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) =>
      String(from + i).padStart(12, "0"),
    );

  it("shares with many accounts, in any order, and settles", async () => {
    await deploy({ AccountIds: ids(0, 45) });
    expect(calls()).toHaveLength(3);
    expect(accounts).toEqual(ids(0, 45));
    accounts!.reverse();
    await deploy({ AccountIds: ids(0, 45) });
    expect(calls()).toEqual([]);
  });

  it("sends only the difference, and removes accounts first", async () => {
    await deploy({ AccountIds: ids(0, 3) });
    fake.takeWrites();
    await deploy({ AccountIds: ids(1, 4) });
    expect(fake.takeWrites().map(([, input]) => input)).toMatchObject([
      { AccountIdsToRemove: ids(0, 1) },
      { AccountIdsToAdd: ids(3, 4) },
    ]);
  });

  it("removes access that someone else gave", async () => {
    await deploy({ AccountIds: ids(0, 1) });
    accounts!.push(...ids(7, 8));
    await deploy({ AccountIds: ids(0, 1) });
    expect(accounts).toEqual(ids(0, 1));

    // The public access of someone else is a change too.
    accounts = ["all"];
    await deploy({ AccountIds: ids(0, 1) });
    expect(accounts).toContain(ids(0, 1)[0]);
  });

  it("shares with everyone only by an explicit choice", async () => {
    await expect(deploy({ AccountIds: ["All"] })).rejects.toThrow(
      "set Public to true",
    );
    await expect(deploy({})).rejects.toThrow("needs either AccountIds");
    await expect(
      deploy({ AccountIds: ids(0, 1), Public: true }),
    ).rejects.toThrow("needs either AccountIds");
    expect(calls()).toEqual([]);

    await deploy({ Public: true });
    expect(accounts).toEqual(["All"]);
    await deploy({ Public: true });
    expect(calls()).toHaveLength(1);
    await deploy({ AccountIds: ids(0, 2) });
    expect(accounts).toEqual(ids(0, 2));
  });

  it("refuses a document that is shared or doesn't exist", async () => {
    accounts = ids(0, 2);
    await expect(deploy({ AccountIds: ids(0, 2) })).rejects.toThrow(
      "already shared with 2 accounts",
    );
    accounts = ["All"];
    await expect(deploy({ AccountIds: ids(0, 2) })).rejects.toThrow(
      "already shared with every AWS account",
    );
    accounts = undefined;
    await expect(deploy({ AccountIds: ids(0, 2) })).rejects.toThrow(
      "doesn't exist",
    );
    expect(calls()).toEqual([]);
  });

  it("finishes the sharing that a deploy left half done", async () => {
    const denied = awsError("AccessDenied");
    const first = fake.deploy(() => {
      new SystemsManagerDocumentPermission("sharing", {
        config: { Name: "shop-restart", AccountIds: ids(0, 30) },
      });
      // The first call succeeds, and the second one fails.
      failures.ModifyDocumentPermission = [undefined as never, denied];
    });
    await expect(first).rejects.toThrow("couldn't configure it");
    expect(accounts).toEqual(ids(0, 20));
    await deploy({ AccountIds: ids(0, 30) });
    expect(accounts).toEqual(ids(0, 30));
  });

  it("stops all sharing on delete, also of a document that is gone", async () => {
    await deploy({ AccountIds: ids(0, 2) });
    accounts!.push(...ids(7, 8));
    await fake.destroy();
    expect(accounts).toEqual([]);
    await deploy({ AccountIds: ids(0, 2) });
    accounts = undefined;
    await fake.destroy();
    expect(await records()).toEqual([]);
  });
});
