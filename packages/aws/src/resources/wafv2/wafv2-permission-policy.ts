// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { samePolicy } from "src/resources/s3-policy-document";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { parsePolicy } from "src/resources/utils/policy-document";
import { wafv2Client } from "./client";
import { notReady } from "./shared";
import { WAFV2RuleGroup } from "./wafv2-rule-group";

const NAME = "WAFV2PermissionPolicy";

const REQUIRED = [
  "wafv2:CreateWebACL",
  "wafv2:UpdateWebACL",
  "wafv2:PutFirewallManagerRuleGroups",
] as const;

const principalId = v.pipe(
  v.string(),
  v.minLength(1),
  v.check(
    (id) => id !== "*",
    "Expected an account, a role or a user. With *, every AWS account could use the rule group",
  ),
);

/** AWS WAF refuses any other member of a statement and any other action. */
const statement = v.strictObject({
  Sid: v.optional(v.string()),
  Effect: v.literal("Allow"),
  Principal: v.strictObject({
    AWS: v.union([principalId, v.pipe(v.array(principalId), v.minLength(1))]),
  }),
  Action: v.pipe(
    v.array(v.picklist([...REQUIRED, "wafv2:GetRuleGroup"])),
    v.check(
      (actions) => REQUIRED.every((action) => actions.includes(action)),
      `Expected ${REQUIRED.join(", ")}, and wafv2:GetRuleGroup if the other account may read the rules`,
    ),
  ),
});

const policyValue = v.pipe(
  v.strictObject({
    Version: v.literal("2012-10-17"),
    Id: v.optional(v.string()),
    Statement: v.pipe(v.array(statement), v.minLength(1)),
  }),
  v.check(
    (policy) => JSON.stringify(policy).length <= 395_000,
    "Expected a document of at most 395,000 characters",
  ),
);

export type WAFV2PermissionPolicyDocument = v.InferOutput<typeof policyValue>;

type Policy = { Policy: WAFV2PermissionPolicyDocument };

export type WAFV2PermissionPolicySchema = {
  Key: { ResourceArn: string };
  CreateParams: { ResourceArn: string } & Policy;
  UpdateParams: Policy;
  ReadResult: Policy;
};

const wafv2PermissionPolicy = resource<WAFV2PermissionPolicySchema>({
  type: "aws/wafv2/WAFV2PermissionPolicy",
  provider: "@notation/aws/resources/wafv2",
  deletes: false,
  untested: true,
  // The blueprint doesn't say what PutPermissionPolicy does to a policy that
  // someone else attached.
  requireCreateResult: true,
  // The policy belongs to the rule group.
  blocksDeleteOf: [WAFV2RuleGroup.type],
});

const wafv2PermissionPolicySchema = wafv2PermissionPolicy.defineSchema({
  /** The ARN of a rule group of this account. */
  ResourceArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.maxLength(2_048),
      v.regex(
        /^arn:[^:]+:wafv2:[^:]+:\d{12}:[^/]+\/rulegroup\/.+$/,
        "Expected the ARN of a rule group",
      ),
    ),
  },
  /** Who can use the rule group. The statements name no `Resource`. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: policyValue,
  },
} as const);

/**
 * Untested. Replacement is disabled. Lets other accounts use a rule group in
 * their web ACLs. Create fails when the rule group already has a policy, and
 * deploy doesn't take it over. Delete succeeds when the policy or the rule
 * group is already gone.
 *
 * Follows the blueprint `aws/wafv2/permission-policy` at version 1.0.0.
 */
export const WAFV2PermissionPolicy =
  wafv2PermissionPolicySchema.defineOperations({
    create: async ({ ResourceArn, Policy }) => {
      if (await orMissing(getPolicy(ResourceArn))) {
        throw new Error(
          `The rule group ${ResourceArn} already has a policy, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have done so. Check the policy in AWS WAF. Delete it and deploy again only if it is yours.`,
        );
      }
      const waf = wafv2Client();
      try {
        await waf.putPermissionPolicy({
          ResourceArn,
          Policy: JSON.stringify(Policy),
        });
      } catch (error) {
        const known = matchError(error, waf.putPermissionPolicy);
        throw (
          notReady(error, {
            what: "the rule group",
            advice: "Check that its ARN exists and is in this region.",
          }) ?? mapToStandardCreateError(error, { known })
        );
      }
    },

    read: async ({ ResourceArn }, _context, params) => {
      const live = await getPolicy(ResourceArn);
      const sent = params?.Policy;
      return {
        ResourceArn,
        Policy: sent && samePolicy(live, sent) ? sent : live,
      };
    },

    // The blueprint names no call for an update. A put takes the whole policy,
    // and the read after it shows what the rule group has.
    update: async ({ ResourceArn }, _patch, { Policy }) => {
      await change(() =>
        wafv2Client().putPermissionPolicy({
          ResourceArn,
          Policy: JSON.stringify(Policy),
        }),
      );
    },

    delete: ({ ResourceArn }) =>
      remove(() => wafv2Client().deletePermissionPolicy({ ResourceArn })),
  });

export type WAFV2PermissionPolicyInstance = InstanceType<
  typeof WAFV2PermissionPolicy
>;

async function getPolicy(
  ResourceArn: string,
): Promise<WAFV2PermissionPolicyDocument> {
  const { Policy } = await readOrMissing(NAME, () =>
    wafv2Client().getPermissionPolicy({ ResourceArn }),
  );
  const live = parsePolicy(Policy);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live as unknown as WAFV2PermissionPolicyDocument;
}
