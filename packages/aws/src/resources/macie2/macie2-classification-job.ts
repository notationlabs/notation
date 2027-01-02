// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { macie2Client } from "src/resources/macie2/client";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "macie2",
    () => import("@notation/blueprints-aws-macie2/classification-job"),
  )
).values;

const NAME = "Macie2ClassificationJob";

const comparator = v.picklist(
  values[
    "s3JobDefinition.bucketCriteria.includes.and[].simpleCriterion.comparator"
  ],
);

const tagValues = v.optional(
  v.array(
    v.strictObject({
      key: v.optional(v.string()),
      value: v.optional(v.string()),
    }),
  ),
);

const bucketConditions = v.optional(
  v.strictObject({
    and: v.array(
      v.strictObject({
        simpleCriterion: v.optional(
          v.strictObject({
            comparator: v.optional(comparator),
            key: v.optional(
              v.picklist(
                values[
                  "s3JobDefinition.bucketCriteria.includes.and[].simpleCriterion.key"
                ],
              ),
            ),
            values: v.optional(v.array(v.string())),
          }),
        ),
        tagCriterion: v.optional(
          v.strictObject({ comparator: v.optional(comparator), tagValues }),
        ),
      }),
    ),
  }),
);

const objectConditions = v.optional(
  v.strictObject({
    and: v.array(
      v.strictObject({
        simpleScopeTerm: v.optional(
          v.strictObject({
            comparator: v.optional(comparator),
            key: v.optional(
              v.picklist(
                values[
                  "s3JobDefinition.scoping.includes.and[].simpleScopeTerm.key"
                ],
              ),
            ),
            values: v.optional(v.array(v.string())),
          }),
        ),
        tagScopeTerm: v.optional(
          v.strictObject({
            comparator: v.optional(comparator),
            key: v.optional(v.string()),
            tagValues,
            target: v.optional(v.literal("S3_OBJECT")),
          }),
        ),
      }),
    ),
  }),
);

const s3JobDefinition = v.pipe(
  v.strictObject({
    /** Selects the buckets on each run. */
    bucketCriteria: v.optional(
      v.strictObject({
        includes: bucketConditions,
        excludes: bucketConditions,
      }),
    ),
    /** Names the buckets. */
    bucketDefinitions: v.optional(
      v.array(
        v.strictObject({ accountId: v.string(), buckets: v.array(v.string()) }),
      ),
    ),
    /** Selects the objects in the buckets. */
    scoping: v.optional(
      v.strictObject({
        includes: objectConditions,
        excludes: objectConditions,
      }),
    ),
  }),
  v.check(
    ({ bucketCriteria, bucketDefinitions }) =>
      !bucketCriteria || !bucketDefinitions,
    "Expected bucketCriteria or bucketDefinitions, not both",
  ),
);

const scheduleFrequency = v.strictObject({
  dailySchedule: v.optional(v.strictObject({})),
  weeklySchedule: v.optional(
    v.strictObject({
      dayOfWeek: v.picklist(
        values["scheduleFrequency.weeklySchedule.dayOfWeek"],
      ),
    }),
  ),
  /** Macie skips a month that doesn't have the day. */
  monthlySchedule: v.optional(
    v.strictObject({
      dayOfMonth: v.pipe(
        v.number(),
        v.integer(),
        v.minValue(1),
        v.maxValue(31),
      ),
    }),
  ),
});

export type Macie2ClassificationJobKey = { JobId: string };

export type Macie2ClassificationJobUpdateParams = {
  JobStatus?: "RUNNING" | "USER_PAUSED";
  Tags?: Tags;
};

export type Macie2ClassificationJobCreateParams = {
  ClassificationJobName: string;
  Description?: string;
  JobType: (typeof values)["jobType"][number];
  S3JobDefinition: v.InferOutput<typeof s3JobDefinition>;
  ScheduleFrequency?: v.InferOutput<typeof scheduleFrequency>;
  InitialRun?: boolean;
  SamplingPercentage?: number;
  AllowListIds?: string[];
  CustomDataIdentifierIds?: string[];
  ManagedDataIdentifierSelector?: (typeof values)["managedDataIdentifierSelector"][number];
  ManagedDataIdentifierIds?: string[];
} & Macie2ClassificationJobUpdateParams;

export type Macie2ClassificationJobSchema = {
  Key: Macie2ClassificationJobKey;
  CreateParams: Macie2ClassificationJobCreateParams;
  UpdateParams: Macie2ClassificationJobUpdateParams;
  ReadResult: { JobArn?: string; CurrentStatus?: string };
};

const macie2ClassificationJob = resource<Macie2ClassificationJobSchema>({
  type: "aws/macie2/Macie2ClassificationJob",
  provider: "@notation/aws/resources/macie2",
  deletes: "progress and schedule of the job, which can't start again",
  untested: true,
  readLagsCreate: true,
});

const ids = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
  value: v.array(v.string()),
} as const;

const macie2ClassificationJobSchema = macie2ClassificationJob.defineSchema({
  /** The ID that Macie gives the job. */
  JobId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ClassificationJobName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** `ONE_TIME` runs at once. `SCHEDULED` needs `ScheduleFrequency`. */
  JobType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.jobType),
  },
  /** The buckets and objects to analyze. */
  S3JobDefinition: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: s3JobDefinition,
  },
  ScheduleFrequency: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: scheduleFrequency,
  },
  /** Whether a scheduled job analyzes the objects that exist, at once. */
  InitialRun: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
  },
  /** The percentage of the objects to analyze. */
  SamplingPercentage: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
  },
  AllowListIds: ids,
  CustomDataIdentifierIds: ids,
  ManagedDataIdentifierSelector: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.managedDataIdentifierSelector),
  },
  /** Only with the selector `INCLUDE` or `EXCLUDE`. */
  ManagedDataIdentifierIds: ids,
  /**
   * Whether the job is paused. Without it, deploy leaves that as it is. Macie
   * cancels a one-time job that stays paused for 30 days.
   */
  JobStatus: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["RUNNING", "USER_PAUSED"]),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  JobArn: { propertyType: "computed", presence: "optional", value: v.string() },
  /** What Macie reports, such as `IDLE`, `COMPLETE` or `CANCELLED`. */
  CurrentStatus: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. A job in which Macie looks for sensitive
 * data in S3, once or on a schedule. Macie can't change a job, apart from its
 * status and tags, and can't delete one, so delete cancels it. Deploy doesn't
 * start a job again that is complete or cancelled.
 *
 * Follows the blueprint `aws/macie2/classification-job` at version 1.0.0.
 */
export const Macie2ClassificationJob =
  macie2ClassificationJobSchema.defineOperations({
    create: async (params) => {
      const { ClassificationJobName: name } = params;
      if (params.JobStatus === "USER_PAUSED") {
        throw new Error(
          `Macie can't create the job ${name} paused. Deploy it without JobStatus first, and then pause it.`,
        );
      }
      // Two jobs would cost twice as much, and nothing else would show it.
      const existing = await findByName(name);
      if (existing) {
        throw new Error(
          `Refusing to create a second job with the name ${name}. The job ${existing} has it, and an interrupted deploy can have made that one. Cancel it in Macie if nobody needs it, or choose another name.`,
        );
      }
      let output;
      try {
        output = await macie2Client().createClassificationJob({
          clientToken: randomUUID(),
          name,
          description: params.Description,
          jobType: params.JobType,
          s3JobDefinition: params.S3JobDefinition,
          scheduleFrequency: params.ScheduleFrequency,
          initialRun: params.InitialRun,
          samplingPercentage: params.SamplingPercentage,
          allowListIds: params.AllowListIds,
          customDataIdentifierIds: params.CustomDataIdentifierIds,
          managedDataIdentifierSelector: params.ManagedDataIdentifierSelector,
          managedDataIdentifierIds: params.ManagedDataIdentifierIds,
          tags: tagMap(params.Tags),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      if (!output.jobId) {
        throw new ResourceCreationUnknownError(
          `Macie didn't return the ID of the new job ${name}. Look for it in Macie, and cancel it before you deploy again.`,
        );
      }
      return { JobId: output.jobId };
    },

    // The settings are left out, because they can't change.
    read: async ({ JobId }, _context, params) => {
      const live = await describe(JobId);
      return {
        JobId,
        ...(params?.JobStatus && observedStatus(live.jobStatus)),
        Tags: tagsOfMap(live.tags),
        JobArn: live.jobArn,
        CurrentStatus: live.jobStatus,
      };
    },

    update: async ({ JobId }, patch, { JobStatus, Tags = {} }) => {
      const live = await describe(JobId);
      if ("Tags" in patch) {
        const resourceArn = tagTarget(live.jobArn, "jobArn");
        await change(() =>
          replaceTags(tagsOfMap(live.tags), Tags, {
            untag: (tagKeys) =>
              macie2Client().untagResource({ resourceArn, tagKeys }),
            tag: (tags) => macie2Client().tagResource({ resourceArn, tags }),
          }),
        );
      }
      if (!("JobStatus" in patch) || !JobStatus) return;
      if (live.jobStatus === "CANCELLED") {
        throw new Error(
          `The Macie job ${JobId} is cancelled, and Macie can't start it again. To run it again, declare another job with a new ID and a new name, and remove this one.`,
        );
      }
      if (observedStatus(live.jobStatus).JobStatus === JobStatus) return;
      if (live.jobStatus === "COMPLETE") return;
      await change(() =>
        macie2Client().updateClassificationJob({
          jobId: JobId,
          jobStatus: JobStatus,
        }),
      );
    },

    // Macie keeps the record of a job that is complete or cancelled.
    delete: ({ JobId }, _state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(describe(JobId));
        if (!live || isFinished(live.jobStatus)) return;
        if (!context?.cancelled) {
          try {
            await macie2Client().updateClassificationJob({
              jobId: JobId,
              jobStatus: "CANCELLED",
            });
          } catch (error) {
            const known = matchError(error);
            if (known?.kind === "not found") return;
            if (known?.kind === "refused") {
              throw new ResourceDeletionRefusedError(
                `${(error as Error).message} Look at the job in Macie, then try again.`,
                { cause: error },
              );
            }
            throw mapToStandardError(error, { known });
          }
        }
        throw waiting(`Macie to cancel the job ${JobId}`, context, {
          cancelled: true,
        });
      }),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Macie can't change a job. Replacing it would cancel it and pay for another analysis. Declare another job with a new ID and a new name instead."
        : undefined,
  });

export type Macie2ClassificationJobInstance = InstanceType<
  typeof Macie2ClassificationJob
>;

const isFinished = (status: string | undefined) =>
  status === "COMPLETE" || status === "CANCELLED";

const describe = (jobId: string) =>
  readOrMissing(NAME, () =>
    macie2Client().describeClassificationJob({ jobId }),
  );

/**
 * Returns the live status in the form of the config. A job that waits for its
 * next run counts as running. `CANCELLED` is no value that the config accepts,
 * so deploy sees a difference, and the update then says what to do.
 */
function observedStatus(
  status: string | undefined,
): Macie2ClassificationJobUpdateParams {
  if (status === undefined || status === "COMPLETE") return {};
  const JobStatus =
    status === "IDLE" || status === "PAUSED" ? "RUNNING" : status;
  return { JobStatus } as Macie2ClassificationJobUpdateParams;
}

/** Returns the ID of a job with the name, unless it is cancelled. */
async function findByName(name: string): Promise<string | undefined> {
  const tokens = new Set<string>();
  let nextToken: string | undefined;
  do {
    const page = await change(() =>
      macie2Client().listClassificationJobs({ nextToken }),
    );
    const found = page.items?.find(
      (job) => job.name === name && job.jobStatus !== "CANCELLED",
    );
    if (found) return found.jobId ?? name;
    nextToken = page.nextToken || undefined;
    if (nextToken && tokens.has(nextToken)) {
      throw new Error("The list returned the same page again");
    }
    if (nextToken) tokens.add(nextToken);
  } while (nextToken);
  return undefined;
}
