import * as v from "valibot";
import type {
  BucketPolicyDocument,
  BucketPolicyStatement,
} from "src/resources/s3-policy-document";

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

/** The policy of a resource, whose statements say who they apply to. */
export const resourcePolicyValue: v.GenericSchema<BucketPolicyDocument> =
  v.strictObject({
    Version: v.picklist(["2012-10-17", "2008-10-17"]),
    Id: v.optional(v.string()),
    Statement: v.pipe(v.array(statement), v.minLength(1)),
  });

/** The policy of a resource, with at most `maxLength` characters. */
export const resourcePolicy = (
  maxLength: number,
): v.GenericSchema<BucketPolicyDocument> =>
  v.pipe(
    resourcePolicyValue,
    v.check(
      (document) => JSON.stringify(document).length <= maxLength,
      `Expected a document of at most ${maxLength.toLocaleString("en-US")} characters`,
    ),
  );
