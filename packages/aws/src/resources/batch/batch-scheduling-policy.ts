// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { batchClient } from "src/resources/batch/client";
import {
  batchTagsValue,
  createError,
  nameValue,
  setTags,
  text,
  unlessMissing,
  wholeNumber,
} from "src/resources/batch/shared";
import { change } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { isSet } from "src/resources/utils/is-set";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagMap, tagsOfMap, type Tags } from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "batch",
    () => import("@notation/blueprints-aws-batch/scheduling-policy"),
  )
).values;

const fairsharePolicy = v.strictObject({
  /**
   * The period over which Batch counts what a share has used, in seconds. Batch
   * uses at least 600, whatever it is told, so a lower value is refused.
   */
  shareDecaySeconds: v.optional(wholeNumber(600, 604_800)),
  /** How much capacity stays free for shares that have no jobs yet. */
  computeReservation: v.optional(wholeNumber(0)),
  /** The weight of each share. A lower weight gives more capacity. */
  shareDistribution: v.optional(
    v.array(
      v.strictObject({
        shareIdentifier: text,
        weightFactor: v.optional(v.pipe(v.number(), v.gtValue(0))),
      }),
    ),
  ),
});

const quotaSharePolicy = v.strictObject({
  idleResourceAssignmentStrategy: v.picklist(
    values["quotaSharePolicy.idleResourceAssignmentStrategy"],
  ),
});

export type BatchSchedulingPolicyUpdateParams = {
  FairsharePolicy?: v.InferOutput<typeof fairsharePolicy>;
  QuotaSharePolicy?: v.InferOutput<typeof quotaSharePolicy>;
  Tags?: Tags;
};

export type BatchSchedulingPolicyCreateParams =
  BatchSchedulingPolicyUpdateParams & { Name: string };

export type BatchSchedulingPolicySchema = {
  Key: { Arn: string };
  CreateParams: BatchSchedulingPolicyCreateParams;
  UpdateParams: BatchSchedulingPolicyUpdateParams;
  ReadResult: {};
};

const batchSchedulingPolicy = resource<BatchSchedulingPolicySchema>({
  type: "aws/batch/BatchSchedulingPolicy",
  provider: "@notation/aws/resources/batch",
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const batchSchedulingPolicySchema = batchSchedulingPolicy.defineSchema({
  Arn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: nameValue,
    rejectReplace: () =>
      "AWS Batch can't rename a scheduling policy. Declare another policy with a new ID and name, and another queue that uses it.",
  },
  /** Divides the capacity of a queue between shares, by their weight. */
  FairsharePolicy: {
    propertyType: "param",
    presence: "optional",
    value: fairsharePolicy,
  },
  /** For a queue with quota shares. It can't become a fair-share policy. */
  QuotaSharePolicy: {
    propertyType: "param",
    presence: "optional",
    value: quotaSharePolicy,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: batchTagsValue,
    default: {},
  },
} as const);

const POLICIES = ["FairsharePolicy", "QuotaSharePolicy"] as const;

/**
 * Untested. Replacement is disabled. How a job queue divides its capacity. Deploy
 * looks for a policy with the name first, and refuses to take it over.
 *
 * Follows the blueprint `aws/batch/scheduling-policy` at version 1.0.0.
 */
export const BatchSchedulingPolicy =
  batchSchedulingPolicySchema.defineOperations({
    create: async (params) => {
      const name = params.Name;
      // The blueprint doesn't say what Batch does with a name that is taken.
      if (await nameIsTaken(name)) {
        throw new Error(
          `A scheduling policy named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the policy. Check it in AWS Batch, and delete it only if it is yours.`,
        );
      }
      let arn: string | undefined;
      try {
        ({ arn } = await batchClient().createSchedulingPolicy({
          name,
          fairsharePolicy: params.FairsharePolicy,
          quotaSharePolicy: params.QuotaSharePolicy,
          tags: tagMap(params.Tags),
        }));
      } catch (error) {
        throw createError(error, "scheduling policy", name);
      }
      if (!arn) {
        throw new Error(
          `AWS Batch returned no ARN for ${name}. Check the scheduling policy in AWS before you deploy again.`,
        );
      }
      return { Arn: arn };
    },

    // The name is left out, because Batch can't change it.
    read: async ({ Arn }, _context, params) => {
      const live = await describe(Arn);
      return {
        Arn,
        ...observedSettings(POLICIES, settingsOf(live), params),
        Tags: tagsOfMap(live.tags),
      };
    },

    update: async ({ Arn }, patch, params) => {
      const live = await describe(Arn);
      if (POLICIES.some((name) => name in patch)) {
        const current = settingsOf(live);
        // It isn't documented that Batch keeps a member that a request leaves
        // out, so the request also has the live ones.
        await change(() =>
          batchClient().updateSchedulingPolicy({
            arn: Arn,
            fairsharePolicy: params.FairsharePolicy && {
              ...current.FairsharePolicy,
              ...params.FairsharePolicy,
            },
            quotaSharePolicy: params.QuotaSharePolicy,
          }),
        );
      }
      if ("Tags" in patch) await setTags(Arn, live.tags, params.Tags);
    },

    // The blueprint has no error for a policy that is gone.
    delete: async ({ Arn }) => {
      if (!(await unlessMissing(describe(Arn)))) return;
      await change(() => batchClient().deleteSchedulingPolicy({ arn: Arn }));
    },

    rejectChange: (previous, desired) => {
      if (!desired) return undefined;
      const before = POLICIES.find((name) => previous[name] !== undefined);
      if (!before || isUnknownAfterApply(desired[before])) return undefined;
      if (desired[before] === undefined) {
        return `AWS Batch can't remove ${before} from a scheduling policy, or change the policy to the other kind. Declare another policy with a new ID and name instead.`;
      }
      const removed = removedMember(previous[before], desired[before], before);
      return removed
        ? `AWS Batch doesn't say how to remove ${removed}. Set it to the value that you want instead.`
        : undefined;
    },

    deriveParams: ({ config }) => {
      const set = POLICIES.filter((name) => isSet(config, name));
      if (set.length !== 1) {
        throw new Error("Set either FairsharePolicy or QuotaSharePolicy.");
      }
      return {};
    },
  });

export type BatchSchedulingPolicyInstance = InstanceType<
  typeof BatchSchedulingPolicy
>;

type Live = Awaited<ReturnType<typeof describe>>;

const settingsOf = (live: Live) =>
  ({
    FairsharePolicy: live.fairsharePolicy,
    QuotaSharePolicy: live.quotaSharePolicy,
  }) as BatchSchedulingPolicyUpdateParams;

async function describe(arn: string) {
  let found;
  try {
    found = await batchClient().describeSchedulingPolicies({ arns: [arn] });
  } catch (error) {
    throw mapToStandardError(error);
  }
  const entry = found.schedulingPolicies?.find((policy) => policy.arn === arn);
  if (!entry) {
    throw new ResourceNotFoundError("The scheduling policy was not found");
  }
  return entry;
}

/** The list has only ARNs, so the policies of each page are read by them. */
async function nameIsTaken(name: string): Promise<boolean> {
  const batch = batchClient();
  const found = await change(() =>
    findEntry(
      async (nextToken) => {
        // A description takes at most 100 ARNs.
        const page = await batch.listSchedulingPolicies({
          maxResults: 100,
          nextToken,
        });
        const arns = (page.schedulingPolicies ?? []).flatMap(({ arn }) =>
          arn ? [arn] : [],
        );
        const entries =
          arns.length > 0
            ? (await batch.describeSchedulingPolicies({ arns }))
                .schedulingPolicies
            : [];
        return { entries, next: page.nextToken };
      },
      (policy) => [policy.name],
      [name],
    ),
  );
  return found !== undefined;
}
