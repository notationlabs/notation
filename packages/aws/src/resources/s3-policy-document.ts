import { isDeepStrictEqual } from "node:util";
import type { PolicyStatement } from "src/resources/templates/iam.policy";

/** A statement of a bucket policy, which says who it applies to. */
export type BucketPolicyStatement = PolicyStatement<string>;

export type BucketPolicyDocument = {
  Version: "2012-10-17" | "2008-10-17";
  Id?: string;
  Statement: BucketPolicyStatement[];
};

/** A policy document of any service. ECR's statements have no resource. */
type ResourcePolicyDocument = {
  Version: string;
  Id?: string;
  Statement: object[];
};

/** Whether two policies differ at most in ways that AWS rewrites a document. */
export function samePolicy(
  a: ResourcePolicyDocument,
  b: ResourcePolicyDocument,
): boolean {
  return isDeepStrictEqual(canonical(a), canonical(b));
}

/**
 * Whether `live` is the policy that `recorded` describes. After a role or user
 * is deleted, S3 returns its unique ID in place of its ARN. The IDs can't be
 * looked up. So an ID that `recorded` lacks equals a role or user that `live`
 * lacks, and all else must be the same.
 */
export function isRecordedPolicy(
  live: BucketPolicyDocument,
  recorded: BucketPolicyDocument,
): boolean {
  if (samePolicy(live, recorded)) return true;
  const inLive = JSON.stringify(live);
  const inRecorded = JSON.stringify(recorded);
  const mask = (pattern: RegExp, other: string) => (principal: string) =>
    pattern.test(principal) && !other.includes(JSON.stringify(principal))
      ? "a deleted role or user"
      : principal;
  return isDeepStrictEqual(
    canonical(live, mask(/^A(ROA|IDA)[A-Z0-9]+$/, inRecorded)),
    canonical(
      recorded,
      mask(/^arn:[^:]+:iam::\d{12}:(role|user)\/.+$/, inLive),
    ),
  );
}

const asIs = (principal: string) => principal;

function canonical(
  document: ResourcePolicyDocument,
  principalName: (principal: string) => string = asIs,
) {
  return {
    // S3 stores the older version when a document names none.
    Version: document.Version ?? "2008-10-17",
    Id: document.Id,
    Statement: toList(document.Statement)
      .map((statement) => canonicalStatement(statement, principalName))
      .map((statement) => JSON.stringify(statement))
      .sort(),
  };
}

function canonicalStatement(
  statement: object,
  principalName: (principal: string) => string,
) {
  return sortedEntries(statement, (name, value) => {
    switch (name) {
      case "Principal":
      case "NotPrincipal":
        // IAM reads "*" as { AWS: "*" } in a policy of a resource.
        return sortedEntries(
          value === "*" ? { AWS: "*" } : value,
          (type, names) =>
            type === "AWS"
              ? toSet(names)
                  // S3 returns an account ID as the ARN of the account's root.
                  .map((id) =>
                    id.replace(/^arn:[^:]+:iam::(\d{12}):root$/, "$1"),
                  )
                  .map(principalName)
                  .sort()
              : toSet(names),
        );
      case "Condition":
        return sortedEntries(value, (_operator, keys) =>
          sortedEntries(keys, (_key, values) => toSet(values)),
        );
      case "Sid":
      case "Effect":
        return value;
      default:
        return toSet(value);
    }
  });
}

function sortedEntries(
  value: unknown,
  map: (name: string, entry: unknown) => unknown,
): [string, unknown][] {
  return Object.entries(value as object)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, entry]) => [name, map(name, entry)]);
}

const toList = <T>(value: T | T[]): T[] =>
  Array.isArray(value) ? value : [value];

/** A policy means the same with one value as with a list of it, in any order. */
const toSet = (value: unknown): string[] =>
  [
    ...new Set(
      toList(value).map((entry) =>
        typeof entry === "string" ? entry : JSON.stringify(entry),
      ),
    ),
  ].sort();
