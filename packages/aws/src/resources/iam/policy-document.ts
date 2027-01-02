import * as v from "valibot";
import type {
  PolicyDocument,
  ResolvedPolicyStatement,
} from "src/resources/templates/iam.policy";

const oneOrMore = v.union([v.string(), v.array(v.string())]);
const conditionValue = v.union([v.string(), v.number(), v.boolean()]);

const hasAcceptedCharacters = (value: unknown) =>
  !/[^\u0000-\u00FF]/.test(JSON.stringify(value));
const charactersMessage = "Expected only characters up to U+00FF";

// A strict object also refuses a Principal, which IAM doesn't accept in the
// policy of a user, group or role.
const statement = v.pipe(
  v.strictObject({
    Sid: v.optional(
      v.pipe(
        v.string(),
        v.regex(/^[0-9A-Za-z]*$/, "Expected only letters and digits"),
      ),
    ),
    Effect: v.picklist(["Allow", "Deny"]),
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
      (["Action", "Resource"] as const).every(
        (name) =>
          (entry[name] === undefined) !== (entry[`Not${name}`] === undefined),
      ),
    "Expected an Action or NotAction, and a Resource or NotResource",
  ),
  v.check((entry) => hasAcceptedCharacters(entry), charactersMessage),
) as unknown as v.GenericSchema<ResolvedPolicyStatement>;

/** The document of a policy with at most `maxLength` characters. */
export const policyDocument = (
  maxLength: number,
): v.GenericSchema<PolicyDocument> =>
  v.pipe(
    v.strictObject({
      Version: v.optional(v.picklist(["2012-10-17", "2008-10-17"])),
      Id: v.optional(
        v.pipe(
          v.string(),
          v.check((id) => hasAcceptedCharacters(id), charactersMessage),
        ),
      ),
      Statement: v.pipe(v.array(statement), v.minLength(1)),
    }),
    // IAM doesn't count white space.
    v.check(
      (document) =>
        JSON.stringify(document).replace(/\s/g, "").length <= maxLength,
      `Expected a document of at most ${maxLength} characters, white space aside`,
    ),
  );

/**
 * Decodes the URL-encoded document that IAM returns. A single statement object
 * is put in an array, so that it equals the same statement in config.
 */
export function decodeDocument(encoded: string): PolicyDocument {
  const document = JSON.parse(decodeURIComponent(encoded));
  if (document?.Statement && !Array.isArray(document.Statement)) {
    document.Statement = [document.Statement];
  }
  return document;
}
