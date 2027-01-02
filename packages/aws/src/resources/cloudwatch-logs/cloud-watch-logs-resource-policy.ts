// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import {
  observedPolicy,
  parsePolicy,
  policyDocument,
  type PolicyDocument,
} from "src/resources/utils/policy-document";

export type CloudWatchLogsResourcePolicyKey = { PolicyName: string };

export type CloudWatchLogsResourcePolicyUpdateParams = {
  PolicyDocument: PolicyDocument;
};

export type CloudWatchLogsResourcePolicyCreateParams =
  CloudWatchLogsResourcePolicyKey & CloudWatchLogsResourcePolicyUpdateParams;

export type CloudWatchLogsResourcePolicySchema = {
  Key: CloudWatchLogsResourcePolicyKey;
  CreateParams: CloudWatchLogsResourcePolicyCreateParams;
  UpdateParams: CloudWatchLogsResourcePolicyUpdateParams;
  ReadResult: {};
};

const cloudWatchLogsResourcePolicy =
  resource<CloudWatchLogsResourcePolicySchema>({
    type: "aws/cloudwatch-logs/CloudWatchLogsResourcePolicy",
    provider: "@notation/aws/resources",
    deletes: false,
    // PutResourcePolicy replaces a policy with the name, whoever wrote it.
    requireCreateResult: true,
    // The blueprint doesn't say how soon a list has a new policy.
    readLagsCreate: true,
  });

const cloudWatchLogsResourcePolicySchema =
  cloudWatchLogsResourcePolicy.defineSchema({
    /** Unique in the account and region. */
    PolicyName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** What AWS services can do with the log groups of the account. */
    PolicyDocument: {
      propertyType: "param",
      presence: "required",
      value: policyDocument(51_200),
    },
  } as const);

/**
 * A policy of the whole account that lets AWS services write to its log groups.
 * Create fails when the account has a policy with the name. Policies of a
 * single log group aren't managed.
 *
 * Follows the blueprints `aws/cloudwatch-logs/resource-policy` at version 1.1.0
 * and `aws/cloudwatch-logs/log-group` at version 1.3.0.
 */
export const CloudWatchLogsResourcePolicy =
  cloudWatchLogsResourcePolicySchema.defineOperations({
    // CloudWatch Logs has no conditional write for a policy of the account. A
    // policy that someone writes between the read and the put is lost.
    create: async (params) => {
      if (await getPolicy(params.PolicyName)) {
        throw new Error(
          `The account already has a CloudWatch Logs policy named ${params.PolicyName}, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and made this policy, delete it and deploy again.`,
        );
      }
      try {
        await putPolicy(params);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async ({ PolicyName }, _context, params) => {
      const live = await getPolicy(PolicyName);
      if (!live) {
        throw new ResourceNotFoundError(
          "CloudWatchLogsResourcePolicy was not found",
        );
      }
      return {
        PolicyName,
        PolicyDocument: observedPolicy(live.document, params?.PolicyDocument),
      };
    },

    update: async (key, _patch, params) => {
      try {
        await putPolicy({ ...params, ...key });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async ({ PolicyName }) => {
      const logs = cloudWatchLogsClient();
      try {
        // Without an ARN, this is the policy of the account.
        await logs.deleteResourcePolicy({ policyName: PolicyName });
      } catch (error) {
        const known = matchError(error, logs.deleteResourcePolicy);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CloudWatchLogsResourcePolicy would stop the services that it lets in from writing logs. To change the name, declare a second policy with its own ID and the new name, deploy, and then remove this one."
        : undefined,
  });

export type CloudWatchLogsResourcePolicyInstance = InstanceType<
  typeof CloudWatchLogsResourcePolicy
>;

/** Returns undefined if the account has no policy with the name. */
async function getPolicy(
  PolicyName: string,
): Promise<{ document: PolicyDocument } | undefined> {
  const logs = cloudWatchLogsClient();
  let live;
  try {
    live = await findEntry(
      async (nextToken) => {
        const page = await logs.describeResourcePolicies({
          policyScope: "ACCOUNT",
          nextToken,
        });
        return { entries: page.resourcePolicies, next: page.nextToken };
      },
      (policy) => [policy.policyName],
      [PolicyName],
    );
  } catch (error) {
    throw mapToStandardError(error);
  }
  return (
    live && {
      // A policy without statements still has the name.
      document: parsePolicy(live.policyDocument) ?? {
        Version: "2012-10-17",
        Statement: [],
      },
    }
  );
}

const putPolicy = (params: CloudWatchLogsResourcePolicyCreateParams) =>
  cloudWatchLogsClient().putResourcePolicy({
    policyName: params.PolicyName,
    policyDocument: JSON.stringify(params.PolicyDocument),
  });
