import * as v from "valibot";
import {
  samePolicy,
  type BucketPolicyDocument,
  type BucketPolicyStatement,
} from "src/resources/s3-policy-document";

/** A policy document has the same form as that of an S3 bucket. */
export type PolicyDocument = BucketPolicyDocument;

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

/** The policy of a resource, as an object that takes up to `maxBytes` as JSON. */
export const policyDocument = (maxBytes: number) =>
  v.pipe(
    v.strictObject({
      Version: v.picklist(["2012-10-17", "2008-10-17"]),
      Id: v.optional(v.string()),
      Statement: v.pipe(v.array(statement), v.minLength(1)),
    }),
    v.check(
      (document) => Buffer.byteLength(JSON.stringify(document)) <= maxBytes,
      `Expected a policy of at most ${maxBytes} bytes`,
    ),
  );

/**
 * Parses the policy that a service returns. Returns undefined for no text and
 * for a document without statements, which allows nothing.
 */
export function parsePolicy(
  text: string | null | undefined,
): PolicyDocument | undefined {
  if (!text) return undefined;
  const document = JSON.parse(text);
  const Statement = [document?.Statement ?? []].flat();
  return Statement.length > 0 ? { ...document, Statement } : undefined;
}

/**
 * Returns the live policy for a read. AWS can return a document in another
 * form, so this is the document of config if both mean the same.
 */
export const observedPolicy = (
  live: PolicyDocument,
  sent: PolicyDocument | undefined,
): PolicyDocument => (sent && samePolicy(live, sent) ? sent : live);
