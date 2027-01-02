import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Macie2Account,
  Macie2ClassificationJob,
  Macie2CustomDataIdentifier,
} from "src/resources/macie2";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Job = Record<string, any>;

let session: Record<string, any> | undefined;
let jobs: Job[];
let identifier: Record<string, any> | undefined;
let failures: Record<string, Error[]>;
let lost: boolean;
/** How many reads still show the old state. */
let lag: number;
let fake: ReturnType<typeof fakeDeploys>;

const fail = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const off = () =>
  awsError("AccessDeniedException", "Macie is not enabled.", 403);
const jobOf = (id: string) => {
  const job = jobs.find(({ jobId }) => jobId === id);
  if (!job) throw awsError("ResourceNotFoundException", "No job", 404);
  return job;
};

beforeEach(() => {
  vi.stubEnv("AWS_REGION", "eu-west-1");
  session = undefined;
  jobs = [];
  identifier = undefined;
  failures = {};
  lost = false;
  lag = 0;
  fake = fakeDeploys(
    sdkClient("macie2", "Macie2Client"),
    [Macie2Account, Macie2ClassificationJob, Macie2CustomDataIdentifier],
    {
      GetMacieSession() {
        fail("GetMacieSession");
        if (!session || lag-- > 0) throw off();
        return session;
      },
      EnableMacie({ status, findingPublishingFrequency }) {
        if (session) throw awsError("ConflictException", "On", 409);
        session = {
          status,
          findingPublishingFrequency:
            findingPublishingFrequency ?? "FIFTEEN_MINUTES",
          serviceRole: "arn:aws:iam::123456789012:role/macie",
        };
      },
      UpdateMacieSession: (input) => void Object.assign(session!, input),
      DisableMacie() {
        fail("DisableMacie");
        session = undefined;
      },
      // The jobs are on the second page.
      ListClassificationJobs: ({ nextToken }) =>
        nextToken ? { items: jobs } : { items: [], nextToken: "2" },
      CreateClassificationJob({ clientToken, ...input }) {
        expect(clientToken).toBeTruthy();
        const jobId = `job${jobs.length + 1}`;
        jobs.push({
          ...input,
          jobId,
          jobArn: `arn:${jobId}`,
          jobStatus: "RUNNING",
        });
        if (lost) {
          lost = false;
          throw Object.assign(new Error("hang up"), { code: "ECONNRESET" });
        }
        return { jobId, jobArn: `arn:${jobId}` };
      },
      DescribeClassificationJob({ jobId }) {
        const job = jobOf(jobId);
        if (job.next && lag-- <= 0) {
          job.jobStatus = job.next;
          delete job.next;
        }
        return job;
      },
      UpdateClassificationJob({ jobId, jobStatus }) {
        fail("UpdateClassificationJob");
        if (jobStatus === "CANCELLED") jobOf(jobId).next = jobStatus;
        else jobOf(jobId).jobStatus = jobStatus;
      },
      TagResource({ resourceArn, tags }) {
        const target = jobs.find(({ jobArn }) => jobArn === resourceArn)!;
        target.tags = { ...target.tags, ...tags };
      },
      UntagResource({ resourceArn, tagKeys }) {
        const target = jobs.find(({ jobArn }) => jobArn === resourceArn)!;
        for (const key of tagKeys) delete target.tags[key];
      },
      CreateCustomDataIdentifier(input) {
        identifier = { ...input, arn: "arn:identifier" };
        return { customDataIdentifierId: "c1" };
      },
      GetCustomDataIdentifier: () => identifier,
      DeleteCustomDataIdentifier: () => void (identifier!.deleted = true),
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("Macie2Account", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof Macie2Account>[1]
  >["config"];
  const deploy = (config: Config = {}) =>
    fake.deploy(() => {
      new Macie2Account("macie", { config });
    });

  it("turns Macie on, waits for it, and turns it off", async () => {
    lag = 3;
    await deploy();
    await deploy();
    expect(calls()).toEqual(["EnableMacie"]);
    await fake.destroy();
    expect(calls()).toEqual(["DisableMacie"]);
  });

  it("changes one setting, and sends back the other", async () => {
    await deploy();
    Object.assign(session!, { status: "PAUSED" });
    await deploy({ FindingPublishingFrequency: "ONE_HOUR" });
    expect(session).toMatchObject({
      status: "PAUSED",
      findingPublishingFrequency: "ONE_HOUR",
    });
    await deploy({ Status: "ENABLED" });
    expect(session).toMatchObject({
      status: "ENABLED",
      findingPublishingFrequency: "FIFTEEN_MINUTES",
    });
  });

  it("pauses Macie only if the jobs may be cancelled", async () => {
    await deploy();
    calls();
    await expect(deploy({ Status: "PAUSED" })).rejects.toThrow("CancelJobs");
    expect(calls()).toEqual([]);
    await deploy({ Status: "PAUSED", CancelJobs: true });
    expect(session!.status).toBe("PAUSED");
  });

  it("doesn't take over Macie", async () => {
    session = { status: "ENABLED" };
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    // The read can't tell this from a Macie that is off.
    failures.GetMacieSession = [off()];
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(session).toBeDefined();
  });

  it("doesn't take Macie for off if the read isn't allowed", async () => {
    await deploy();
    calls();
    const denied = () =>
      awsError(
        "AccessDeniedException",
        "User: u is not authorized to perform: macie2:GetMacieSession",
        403,
      );
    failures.GetMacieSession = [denied()];
    await expect(deploy()).rejects.toThrow("not authorized");
    failures.GetMacieSession = [denied()];
    await expect(fake.destroy()).rejects.toThrow("not authorized");
    expect(calls()).toEqual([]);
    expect(session).toBeDefined();
  });

  it("says why Macie can't be turned off, and keeps it", async () => {
    await deploy();
    failures.DisableMacie = [awsError("ConflictException", "Members.", 409)];
    await expect(fake.destroy()).rejects.toThrow("remove its member accounts");
    await fake.destroy();
    expect(session).toBeUndefined();
  });
});

describe("Macie2ClassificationJob", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof Macie2ClassificationJob>[1]
  >["config"];
  const base = {
    ClassificationJobName: "weekly",
    JobType: "SCHEDULED",
    ScheduleFrequency: { weeklySchedule: { dayOfWeek: "MONDAY" } },
    S3JobDefinition: {
      bucketDefinitions: [{ accountId: "123456789012", buckets: ["shop"] }],
    },
  } satisfies Config;
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(() => {
      new Macie2ClassificationJob("job", { config: { ...base, ...config } });
    });

  it("creates a job, changes its tags, and cancels it", async () => {
    await deploy({ Tags: { team: "shop" } });
    jobs[0]!.jobStatus = "IDLE";
    await deploy({ Tags: { team: "shop" } });
    expect(calls()).toEqual(["CreateClassificationJob"]);
    await deploy({ Tags: { owner: "me" } });
    expect(jobs[0]!.tags).toEqual({ owner: "me" });
    calls();
    lag = 2;
    await fake.destroy();
    expect(calls()).toEqual(["UpdateClassificationJob"]);
    expect(jobs[0]!.jobStatus).toBe("CANCELLED");
  });

  it("pauses and resumes", async () => {
    await deploy();
    await deploy({ JobStatus: "USER_PAUSED" });
    expect(jobs[0]!.jobStatus).toBe("USER_PAUSED");
    await deploy({ JobStatus: "RUNNING" });
    expect(jobs[0]!.jobStatus).toBe("RUNNING");
    jobs[0]!.jobStatus = "IDLE";
    calls();
    await deploy({ JobStatus: "RUNNING" });
    expect(calls()).toEqual([]);
  });

  it.each(["COMPLETE", "CANCELLED"])(
    "doesn't pay for a %s job again",
    async (jobStatus) => {
      await deploy();
      calls();
      jobs[0]!.jobStatus = jobStatus;
      await deploy();
      await fake.destroy();
      expect(calls()).toEqual([]);
      expect(jobs).toHaveLength(1);
    },
  );

  it("says that a job that should run is cancelled", async () => {
    await deploy({ JobStatus: "RUNNING" });
    calls();
    jobs[0]!.jobStatus = "CANCELLED";
    await expect(deploy({ JobStatus: "RUNNING" })).rejects.toThrow(
      "can't start it again",
    );
    expect(calls()).toEqual([]);
  });

  it("doesn't create a second job after a lost answer", async () => {
    lost = true;
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow("second job with the name weekly");
    expect(jobs).toHaveLength(1);
    jobs[0]!.jobStatus = "CANCELLED";
    await deploy();
    expect(jobs).toHaveLength(2);
  });

  it("refuses a change of the settings", async () => {
    await deploy();
    calls();
    await expect(deploy({ SamplingPercentage: 50 })).rejects.toThrow("eplac");
    expect(calls()).toEqual([]);
  });

  it("doesn't create a paused job", async () => {
    await expect(deploy({ JobStatus: "USER_PAUSED" })).rejects.toThrow(
      "can't create the job weekly paused",
    );
    expect(calls()).toEqual([]);
  });

  it("keeps the job if Macie refuses to cancel it", async () => {
    await deploy();
    failures.UpdateClassificationJob = [
      awsError("ConflictException", "Busy.", 409),
    ];
    await expect(fake.destroy()).rejects.toThrow("Busy.");
    await fake.destroy();
    expect(jobs[0]!.jobStatus).toBe("CANCELLED");
  });

  it("refuses two ways to select the buckets", () =>
    expect(
      deploy({
        S3JobDefinition: { ...base.S3JobDefinition, bucketCriteria: {} },
      }),
    ).rejects.toThrow("not both"));
});

describe("Macie2CustomDataIdentifier", () => {
  const deploy = () =>
    fake.deploy(() => {
      new Macie2CustomDataIdentifier("order", {
        config: { CustomDataIdentifierName: "order", Regex: "ORD-[0-9]{8}" },
      });
    });

  it("takes an identifier for missing that Macie only marks as deleted", async () => {
    await deploy();
    await fake.destroy();
    expect(identifier!.deleted).toBe(true);
    await deploy();
    identifier!.deleted = true;
    calls();
    await deploy();
    expect(calls()).toEqual(["CreateCustomDataIdentifier"]);
  });
});
