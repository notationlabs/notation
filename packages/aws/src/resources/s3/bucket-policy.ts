// Checking level: core
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { s3Client } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { Bucket } from "./bucket";
import {
  isRecordedPolicy,
  samePolicy,
  type BucketPolicyDocument,
  type BucketPolicyStatement,
} from "src/resources/s3-policy-document";
import {
  bucketTarget,
  s3Error,
  type BucketTarget,
} from "src/resources/s3-request";

export type { BucketPolicyDocument, BucketPolicyStatement };

export type BucketPolicySchema = AwsSchema<{
  Key: { Bucket: string };
  CreateParams: { Bucket: string; Policy: BucketPolicyDocument };
  UpdateParams: { Policy: BucketPolicyDocument };
  ReadResult: { Bucket: string; Policy: BucketPolicyDocument };
}>;

const bucketPolicy = resource<BucketPolicySchema>({
  type: "aws/s3/BucketPolicy",
  provider: "@notation/aws/resources",
  deletes: false,
  // PutBucketPolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // Only another bucket replaces the resource, so both policies can exist. If
  // the new bucket has a policy, the old bucket keeps its own.
  replaceCreatesFirst: true,
  // S3 deletes the policy with the bucket.
  blocksDeleteOf: [Bucket.type],
});

const oneOrMore = v.union([
  v.string(),
  v.pipe(v.array(v.string()), v.minLength(1)),
]);

const principal = v.union([v.literal("*"), v.record(v.string(), oneOrMore)]);

const conditionValue = v.union([v.string(), v.number(), v.boolean()]);

const statement = v.pipe(
  v.strictObject({
    Sid: v.optional(v.string()),
    Effect: v.picklist(["Allow", "Deny"]),
    Principal: v.optional(principal),
    NotPrincipal: v.optional(principal),
    Action: v.optional(oneOrMore),
    NotAction: v.optional(oneOrMore),
    Resource: v.optional(oneOrMore),
    NotResource: v.optional(oneOrMore),
    Condition: v.optional(
      v.record(
        v.string(),
        v.record(
          v.string(),
          v.union([conditionValue, v.array(conditionValue)]),
        ),
      ),
    ),
  }),
  v.check(
    (entry) =>
      (["Principal", "Action", "Resource"] as const).every(
        (name) =>
          (entry[name] === undefined) !== (entry[`Not${name}`] === undefined),
      ),
    "Expected a Principal or NotPrincipal, an Action or NotAction, and a Resource or NotResource",
  ),
) as unknown as v.GenericSchema<BucketPolicyStatement>;

const bucketPolicySchema = bucketPolicy.defineSchema({
  Bucket: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  /** The whole policy of the bucket. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: v.strictObject({
      Version: v.picklist(["2012-10-17", "2008-10-17"]),
      Id: v.optional(v.string()),
      Statement: v.pipe(v.array(statement), v.minLength(1)),
    }),
  },
} as const);

const notOurs = (bucket: string) =>
  `The policy of the S3 bucket ${bucket} isn't the one that Notation last recorded. S3 keeps one policy for each bucket, so someone may have replaced it, and Notation doesn't change or delete it. If a deploy was interrupted while it changed the policy, deploy the same code again. Otherwise, copy the statements that you need into your code, delete the policy in S3 and try again.`;

/**
 * The policy of an S3 bucket. S3 keeps one policy for each bucket. Create
 * fails when the bucket has a policy. Update and delete fail when the bucket
 * has another policy than the one that the last deploy wrote. Delete succeeds
 * when the policy or the bucket is already gone.
 *
 * Follows the blueprint `aws/s3/policy` at version 1.3.0.
 */
export const BucketPolicy = bucketPolicySchema.defineOperations({
  // S3 has no conditional write for a policy. A policy that someone writes
  // between the read and the put is lost.
  create: async (params) => {
    const target = await bucketTarget(params.Bucket);
    if (await getPolicy(target)) {
      throw new Error(
        // If only the ID of the resource changed, deploy still has a record
        // with the old ID, and deletes that record's policy after this one is
        // written.
        `The S3 bucket ${params.Bucket} already has a policy, and Notation can't confirm that this deployment created it. S3 keeps one policy for each bucket. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in S3 and deploy again.`,
      );
    }
    try {
      await putPolicy(target, params.Policy);
    } catch (error) {
      throw (
        principalPendingError(error) ??
        mapToStandardCreateError(error, { known: s3Error(error) })
      );
    }
  },

  // S3 rewrites a document, for example an account ID. The document of config
  // is returned if S3 has the same policy. Deploy records what a read returns,
  // and update and delete then take it for Notation's own policy. So a read
  // fails when the policy is another one.
  read: async (key, _context, params) => {
    const live = await getPolicy(await bucketTarget(key.Bucket));
    if (!live)
      throw new ResourceNotFoundError("S3 bucket policy was not found");
    const sent = params?.Policy;
    if (!sent || samePolicy(live, sent)) {
      return { Bucket: key.Bucket, Policy: sent ?? live };
    }
    if (!isRecordedPolicy(live, sent)) throw new Error(notOurs(key.Bucket));
    return { Bucket: key.Bucket, Policy: live };
  },

  update: async (key, _patch, params, state) => {
    const target = await bucketTarget(key.Bucket);
    const live = await getPolicy(target);
    // An earlier update can have written the policy before it was interrupted.
    if (live && samePolicy(live, params.Policy)) return;
    if (live && !isRecordedPolicy(live, state.Policy)) {
      throw new Error(notOurs(key.Bucket));
    }
    try {
      await putPolicy(target, params.Policy);
    } catch (error) {
      throw (
        principalPendingError(error) ??
        mapToStandardError(error, { known: s3Error(error) })
      );
    }
  },

  delete: async (key, state) => {
    const target = await bucketTarget(key.Bucket);
    const live = await getPolicy(target);
    if (!live) return;
    if (!isRecordedPolicy(live, state.Policy)) {
      throw new ResourceDeletionRefusedError(notOurs(key.Bucket));
    }
    const s3 = s3Client();
    try {
      await s3.deleteBucketPolicy(target);
    } catch (error) {
      if (matchError(error, s3.deleteBucketPolicy)?.kind === "not found") {
        return;
      }
      throw mapToStandardError(error, { known: s3Error(error) });
    }
  },
});

export type BucketPolicyInstance = InstanceType<typeof BucketPolicy>;

/** Returns undefined when the bucket has no policy, or doesn't exist. */
async function getPolicy(
  target: BucketTarget,
): Promise<BucketPolicyDocument | undefined> {
  const s3 = s3Client();
  try {
    const { Policy } = await s3.getBucketPolicy(target);
    // Only a missing-policy error proves that the bucket has none.
    if (!Policy) {
      throw new Error(`S3 returned no policy for the bucket ${target.Bucket}`);
    }
    const document = JSON.parse(Policy);
    return { ...document, Statement: [document.Statement].flat() };
  } catch (error) {
    const known = matchError(error, s3.getBucketPolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

const putPolicy = (target: BucketTarget, policy: BucketPolicyDocument) =>
  s3Client().putBucketPolicy({ ...target, Policy: JSON.stringify(policy) });

/**
 * Returns a pending error, so that deploy tries again, when S3 doesn't know a
 * principal. S3 can refuse a role for some seconds after it is created. It
 * gives the same answer for a role that doesn't exist, so deploy then gives up
 * after its attempts.
 */
function principalPendingError(
  error: unknown,
): ResourceOperationPendingError | undefined {
  if (
    matchError(error)?.code !== "MalformedPolicy" ||
    !(error as Error).message.includes("Invalid principal in policy")
  ) {
    return undefined;
  }
  return new ResourceOperationPendingError(
    "Waiting for S3 to accept the principals of the bucket policy",
    {
      retryAfterMs: 2_000,
      cause: error,
      advice: "Check that each role and user in the policy exists.",
    },
  );
}
