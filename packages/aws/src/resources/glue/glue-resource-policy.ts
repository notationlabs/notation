// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { isRecordedPolicy } from "src/resources/s3-policy-document";
import { change, remove } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  observedPolicy,
  parsePolicy,
  policyDocument,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { glueClient } from "./client";

export type GlueResourcePolicyParams = {
  Policy: PolicyDocument;
  EnableHybrid?: boolean;
};

export type GlueResourcePolicySchema = {
  Key: { AccountScope: string };
  CreateParams: GlueResourcePolicyParams;
  UpdateParams: GlueResourcePolicyParams;
  ReadResult: {};
};

const glueResourcePolicy = resource<GlueResourcePolicySchema>({
  type: "aws/glue/GlueResourcePolicy",
  provider: "@notation/aws/resources/glue",
  // Deploy can write the same policy again.
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const glueResourcePolicySchema = glueResourcePolicy.defineSchema({
  /** Always `account`, because an account has one policy in each region. */
  AccountScope: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.literal("account"),
  },
  /** The whole policy of the Data Catalog. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(10_240),
  },
  /**
   * Confirms that the catalog is also shared with AWS Lake Formation. Glue
   * refuses the policy without it if such shares exist. Glue never returns it.
   */
  EnableHybrid: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
} as const);

type LivePolicy = { Policy: PolicyDocument; PolicyHash: string };

async function findPolicy(): Promise<LivePolicy | undefined> {
  const glue = glueClient();
  try {
    const { PolicyInJson, PolicyHash } = await glue.getResourcePolicy({});
    const Policy = parsePolicy(PolicyInJson);
    return Policy && { Policy, PolicyHash };
  } catch (error) {
    const known = matchError(error, glue.getResourcePolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

const policyRequest = ({ Policy, EnableHybrid }: GlueResourcePolicyParams) => ({
  PolicyInJson: JSON.stringify(Policy),
  ...(EnableHybrid !== undefined && {
    EnableHybrid: EnableHybrid ? ("TRUE" as const) : ("FALSE" as const),
  }),
});

/**
 * Untested. Replacement is disabled. The policy of the Glue Data Catalog of an
 * account and region, which says who else can use the catalog. Glue refuses the
 * create when there is a policy, and deploy doesn't take it over. Delete leaves
 * a policy alone that someone else has changed, and succeeds when there is
 * none.
 *
 * Follows the blueprint `aws/glue/resource-policy` at version 1.0.0.
 */
export const GlueResourcePolicy = glueResourcePolicySchema.defineOperations({
  create: async (params) => {
    const glue = glueClient();
    try {
      await glue.putResourcePolicy({
        ...policyRequest(params),
        PolicyExistsCondition: "NOT_EXIST",
      });
    } catch (error) {
      const known = matchError(error, glue.putResourcePolicy);
      if (known?.code === "ConditionCheckFailureException") {
        throw new Error(
          "The Data Catalog already has a policy in this account and region, and Notation can't confirm that this deployment created it. Declare the policy in one stage only. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in Glue and deploy again.",
          { cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
    return { AccountScope: "account" };
  },

  read: async ({ AccountScope }, _context, params) => {
    const live = await findPolicy();
    if (!live) throw new ResourceNotFoundError("GlueResourcePolicy not found");
    return {
      AccountScope,
      Policy: observedPolicy(live.Policy, params?.Policy),
    };
  },

  // The hash makes Glue refuse the update if someone changes the policy after
  // the read.
  update: async (_key, _patch, params) => {
    const live = await findPolicy();
    if (!live) throw new ResourceNotFoundError("GlueResourcePolicy not found");
    await change(() =>
      glueClient().putResourcePolicy({
        ...policyRequest(params),
        PolicyExistsCondition: "MUST_EXIST",
        PolicyHashCondition: live.PolicyHash,
      }),
    );
  },

  delete: async (_key, { Policy }) => {
    const live = await findPolicy();
    if (!live) return;
    if (!isRecordedPolicy(live.Policy, Policy)) {
      throw new ResourceDeletionRefusedError(
        "Someone changed the policy of the Data Catalog outside Notation, and a delete would also remove their statements. Deploy the policy again to overwrite it, or delete it in Glue yourself.",
      );
    }
    await remove(() =>
      glueClient().deleteResourcePolicy({
        PolicyHashCondition: live.PolicyHash,
      }),
    );
  },
});

export type GlueResourcePolicyInstance = InstanceType<
  typeof GlueResourcePolicy
>;
