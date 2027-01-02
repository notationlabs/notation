import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GuardDutyDetector,
  GuardDutyFilter,
  GuardDutyMalwareProtectionPlan,
} from "src/resources/guardduty";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const DetectorId = "d1";

let detector: Record<string, any> | undefined;
let filter: Record<string, any> | undefined;
let plan: Record<string, any> | undefined;
let failures: Record<string, Error[]>;
let unprocessed: object | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const fail = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
/** What GuardDuty answers for a missing detector or filter, as far as known. */
const missing = () => awsError("BadRequestException", "The request is invalid");
const live = <T>(target: T | undefined): T => {
  if (!target) throw missing();
  return target;
};
const livePlan = () => {
  if (!plan) throw awsError("ResourceNotFoundException", "", 404);
  return plan;
};
const defined = (input: object) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const tagged = (arn: string) =>
  arn.includes("/filter/")
    ? filter!
    : arn.includes("malware-protection-plan")
      ? plan!
      : detector!;

beforeEach(() => {
  detector = undefined;
  filter = undefined;
  plan = undefined;
  failures = {};
  unprocessed = undefined;
  fake = fakeDeploys(
    sdkClient("guardduty", "GuardDutyClient"),
    [GuardDutyDetector, GuardDutyFilter, GuardDutyMalwareProtectionPlan],
    {
      ListDetectors: () => ({ DetectorIds: detector ? [DetectorId] : [] }),
      CreateDetector({ Enable, ClientToken, ...input }) {
        detector = {
          FindingPublishingFrequency: "SIX_HOURS",
          ...defined(input),
          Status: Enable ? "ENABLED" : "DISABLED",
          Features: [
            ...(input.Features ?? []),
            { Name: "FLOW_LOGS", Status: "ENABLED" },
          ],
        };
        return { DetectorId, UnprocessedDataSources: unprocessed };
      },
      GetDetector() {
        fail("GetDetector");
        return live(detector);
      },
      UpdateDetector({ DetectorId: _, Enable, Features, ...input }) {
        Object.assign(live(detector), defined(input), {
          Status: Enable ? "ENABLED" : "DISABLED",
        });
        for (const feature of Features ?? []) {
          const rest = detector!.Features.filter(
            ({ Name }: any) => Name !== feature.Name,
          );
          detector!.Features = [...rest, feature];
        }
      },
      DeleteDetector() {
        fail("DeleteDetector");
        live(detector);
        detector = undefined;
      },
      ListFilters: () => ({ FilterNames: filter ? [filter.Name] : [] }),
      CreateFilter({ DetectorId: _, ClientToken, ...input }) {
        filter = { Rank: 1, ...defined(input) };
        return { Name: input.Name };
      },
      GetFilter() {
        fail("GetFilter");
        return live(filter);
      },
      UpdateFilter({ DetectorId: _, FilterName, ...input }) {
        Object.assign(live(filter), defined(input));
      },
      DeleteFilter() {
        fail("DeleteFilter");
        live(filter);
        filter = undefined;
      },
      CreateMalwareProtectionPlan({ ClientToken, ...input }) {
        plan = { Status: "ACTIVE", ...defined(input) };
        if (failures.status) setStatus(failures.status.shift()!.message);
        return { MalwareProtectionPlanId: "p1" };
      },
      GetMalwareProtectionPlan: () => livePlan(),
      UpdateMalwareProtectionPlan({
        MalwareProtectionPlanId: _,
        ProtectedResource,
        ...input
      }) {
        Object.assign(livePlan(), defined(input));
        Object.assign(plan!.ProtectedResource.S3Bucket, {
          ...ProtectedResource.S3Bucket,
        });
        plan!.Status = "ACTIVE";
      },
      DeleteMalwareProtectionPlan() {
        livePlan();
        plan = undefined;
      },
      TagResource({ ResourceArn, Tags }) {
        const target = tagged(ResourceArn);
        target.Tags = { ...target.Tags, ...Tags };
      },
      UntagResource({ ResourceArn, TagKeys }) {
        for (const key of TagKeys) delete tagged(ResourceArn).Tags[key];
      },
    },
  );
});

function setStatus(status: string) {
  plan!.Status = status;
  plan!.StatusReasons = [{ Code: "NO_ROLE", Message: "Can't use the role" }];
}

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("GuardDutyDetector", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof GuardDutyDetector>[1]
  >["config"];
  const base = { Enable: true } satisfies Config;
  const full = {
    ...base,
    FindingPublishingFrequency: "ONE_HOUR",
    Features: [
      { Name: "S3_DATA_EVENTS", Status: "ENABLED" },
      {
        Name: "RUNTIME_MONITORING",
        Status: "ENABLED",
        AdditionalConfiguration: [
          { Name: "EC2_AGENT_MANAGEMENT", Status: "ENABLED" },
        ],
      },
    ],
    Tags: { team: "shop" },
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new GuardDutyDetector("detector", { config });
    });

  it.each([
    ["few", base],
    ["many", full],
  ])("creates one with %s settings, and then changes nothing", async (_, c) => {
    await deploy(c);
    expect(calls()).toEqual(["CreateDetector"]);
    await deploy(c);
    expect(calls()).toEqual([]);
  });

  it("repairs a protection that someone turned off", async () => {
    await deploy(full);
    calls();
    detector!.Features[1].AdditionalConfiguration[0].Status = "DISABLED";
    await deploy(full);
    expect(calls()).toEqual(["UpdateDetector"]);
    expect(
      detector!.Features.find(({ Name }: any) => Name === "RUNTIME_MONITORING"),
    ).toEqual(full.Features[1]);
  });

  it("sends back the frequency that the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    detector!.FindingPublishingFrequency = "FIFTEEN_MINUTES";
    await deploy({ Enable: false });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateDetector",
        expect.objectContaining({
          Enable: false,
          FindingPublishingFrequency: "FIFTEEN_MINUTES",
        }),
      ],
    ]);
  });

  it("changes tags", async () => {
    await deploy(full);
    await deploy({ ...full, Tags: { owner: "me" } });
    expect(detector!.Tags).toEqual({ owner: "me" });
  });

  it.each<[Partial<Config>, string]>([
    [{ FindingPublishingFrequency: undefined }, "FindingPublishingFrequency"],
    [{ Features: [full.Features[1]] }, "Status of S3_DATA_EVENTS"],
    [
      {
        Features: [
          full.Features[0],
          { ...full.Features[1], AdditionalConfiguration: [] },
        ],
      },
      "Status of RUNTIME_MONITORING.EC2_AGENT_MANAGEMENT",
    ],
  ])("refuses to remove a setting: %#", async (edit, message) => {
    await deploy(full);
    calls();
    await expect(deploy({ ...full, ...edit })).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("doesn't take over the detector of the region", async () => {
    detector = { Status: "ENABLED", Features: [] };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(detector).toBeDefined();
    expect(calls()).toEqual([]);
  });

  it("says that GuardDuty didn't turn on a protection, and keeps the detector", async () => {
    unprocessed = {
      MalwareProtection: {
        ScanEc2InstanceWithFindings: { EbsVolumes: { Reason: "No role." } },
      },
    };
    await expect(deploy(base)).rejects.toThrow(/AWS created the .*No role\./);
    calls();
    await deploy(base);
    expect(calls()).toEqual([]);
  });

  it("only takes a detector for gone if the list doesn't have it", async () => {
    await deploy(base);
    calls();
    failures.GetDetector = [missing()];
    await expect(deploy(base)).rejects.toThrow("The request is invalid");
    expect(calls()).toEqual([]);
    detector = undefined;
    await deploy(base);
    expect(calls()).toEqual(["CreateDetector"]);
  });

  it("explains why GuardDuty refuses a delete", async () => {
    await deploy(base);
    failures.DeleteDetector = [
      awsError("BadRequestException", "It has members."),
    ];
    await expect(fake.destroy()).rejects.toThrow(
      /It has members\. Disassociate or delete its member accounts/,
    );
    await fake.destroy();
    expect(detector).toBeUndefined();
  });

  it("destroys a detector that is gone", async () => {
    await deploy(base);
    detector = undefined;
    await fake.destroy();
  });
});

describe("GuardDutyFilter", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof GuardDutyFilter>[1]
  >["config"];
  const base = {
    DetectorId,
    Name: "low-severity",
    Action: "ARCHIVE",
    FindingCriteria: {
      Criterion: {
        severity: { LessThan: 4 },
        type: { Matches: ["Recon:*"] },
      },
    },
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new GuardDutyFilter("filter", { config });
    });

  beforeEach(() => {
    detector = { Status: "ENABLED", Features: [] };
  });

  it("knows its conditions by their older names and without patterns", async () => {
    await deploy(base);
    expect(calls()).toEqual(["CreateFilter"]);
    filter!.FindingCriteria = {
      Criterion: { severity: { Lt: 4, LessThan: 4 }, type: {} },
    };
    await deploy(base);
    expect(calls()).toEqual([]);
  });

  it("removes a condition that someone added", async () => {
    await deploy(base);
    calls();
    filter!.FindingCriteria = {
      Criterion: {
        ...base.FindingCriteria.Criterion,
        region: { Equals: ["eu-west-1"] },
      },
    };
    await deploy(base);
    expect(calls()).toEqual(["UpdateFilter"]);
    expect(filter!.FindingCriteria).toEqual(base.FindingCriteria);
  });

  it("sends back the rank and description that the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    Object.assign(filter!, { Rank: 7, Description: "Theirs" });
    await deploy({ ...base, Action: "NOOP" });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateFilter",
        expect.objectContaining({
          Action: "NOOP",
          Rank: 7,
          Description: "Theirs",
        }),
      ],
    ]);
  });

  it("refuses to remove a setting or to replace a filter", async () => {
    const config = { ...base, Rank: 2 };
    await deploy(config);
    calls();
    await expect(deploy(base)).rejects.toThrow("removes Rank");
    await expect(deploy({ ...config, Name: "other" })).rejects.toThrow(
      "Cannot replace an untested",
    );
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a filter", async () => {
    filter = { Name: base.Name, Action: "NOOP" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(filter.Action).toBe("NOOP");
  });

  it("only takes a filter for gone if the list doesn't have it", async () => {
    await deploy(base);
    calls();
    failures.GetFilter = [missing()];
    await expect(deploy(base)).rejects.toThrow("The request is invalid");
    failures.DeleteFilter = [missing()];
    await expect(fake.destroy()).rejects.toThrow("The request is invalid");
    filter = undefined;
    await deploy(base);
    expect(calls()).toEqual(["DeleteFilter", "CreateFilter"]);
    // The detector takes its filters with it.
    filter = undefined;
    detector = undefined;
    await fake.destroy();
  });
});

describe("GuardDutyMalwareProtectionPlan", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof GuardDutyMalwareProtectionPlan>[1]
  >["config"];
  const bucket = (BucketName: string, ObjectPrefixes?: string[]) => ({
    ProtectedResource: { S3Bucket: { BucketName, ObjectPrefixes } },
  });
  const base: Config = { Role: "role", ...bucket("uploads") };
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new GuardDutyMalwareProtectionPlan("plan", { config });
    });

  it("creates a plan, and then changes nothing", async () => {
    const config: Config = {
      Role: "role",
      ...bucket("uploads", ["in/", "b/"]),
      Actions: { Tagging: { Status: "ENABLED" } },
    };
    await deploy(config);
    plan!.ProtectedResource.S3Bucket.ObjectPrefixes.reverse();
    plan!.Status = "WARNING";
    await deploy(config);
    expect(calls()).toEqual(["CreateMalwareProtectionPlan"]);
  });

  it("scans the whole bucket again without prefixes", async () => {
    await deploy({ ...base, ...bucket("uploads", ["in/"]) });
    await deploy(base);
    expect(plan!.ProtectedResource.S3Bucket.ObjectPrefixes).toEqual([]);
    // Someone limits the scan.
    plan!.ProtectedResource.S3Bucket.ObjectPrefixes = ["safe/"];
    await deploy(base);
    expect(plan!.ProtectedResource.S3Bucket.ObjectPrefixes).toEqual([]);
  });

  it("reports the error of a plan, keeps it, and repairs it", async () => {
    failures.status = [new Error("ERROR")];
    await expect(deploy(base)).rejects.toThrow(
      /isn't protected\. NO_ROLE: Can't use the role/,
    );
    calls();
    await deploy(base);
    expect(calls()).toEqual(["UpdateMalwareProtectionPlan"]);
    expect(plan!.Status).toBe("ACTIVE");
    setStatus("ERROR");
    await deploy(base);
    expect(calls()).toEqual(["UpdateMalwareProtectionPlan"]);
  });

  it("refuses another bucket, and to remove the actions", async () => {
    const config: Config = {
      ...base,
      Actions: { Tagging: { Status: "ENABLED" } },
    };
    await deploy(config);
    calls();
    await expect(deploy({ ...config, ...bucket("other") })).rejects.toThrow(
      "can't move a plan",
    );
    await expect(deploy(base)).rejects.toThrow("removes Actions");
    expect(calls()).toEqual([]);
  });

  it("changes only the tags, and deletes the plan", async () => {
    await deploy(base);
    await deploy({ ...base, Tags: { team: "shop" } });
    expect(plan!.Tags).toEqual({ team: "shop" });
    expect(calls()).toEqual(["CreateMalwareProtectionPlan", "TagResource"]);
    await fake.destroy();
    expect(plan).toBeUndefined();
  });
});
