// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import {
  observedPolicy,
  parsePolicy,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { resourcePolicy } from "src/resources/utils/resource-policy";
import { networkFirewallClient } from "./client";
import { NetworkFirewallFirewall } from "./network-firewall-firewall";
import { NetworkFirewallFirewallPolicy } from "./network-firewall-firewall-policy";
import { NetworkFirewallFirewallPolicyV2 } from "./network-firewall-firewall-policy-v2";
import { NetworkFirewallRuleGroup } from "./network-firewall-rule-group";

const NAME = "NetworkFirewallResourcePolicy";

export type NetworkFirewallResourcePolicyDocument = PolicyDocument;

type Policy = { Policy: NetworkFirewallResourcePolicyDocument };

export type NetworkFirewallResourcePolicySchema = {
  Key: { ResourceArn: string };
  CreateParams: { ResourceArn: string } & Policy;
  UpdateParams: Policy;
  ReadResult: Policy;
};

const networkFirewallResourcePolicy =
  resource<NetworkFirewallResourcePolicySchema>({
    type: "aws/network-firewall/NetworkFirewallResourcePolicy",
    provider: "@notation/aws/resources/network-firewall",
    // An account that gets the share again has to accept a new invitation.
    deletes: "shares that other accounts have accepted",
    untested: true,
    // PutResourcePolicy replaces a policy that exists, whoever wrote it.
    requireCreateResult: true,
    // The policy belongs to the resource that it shares.
    blocksDeleteOf: [
      NetworkFirewallFirewall.type,
      NetworkFirewallFirewallPolicy.type,
      NetworkFirewallFirewallPolicyV2.type,
      NetworkFirewallRuleGroup.type,
    ],
  });

const networkFirewallResourcePolicySchema =
  networkFirewallResourcePolicy.defineSchema({
    /** The ARN of the firewall, firewall policy or rule group to share. */
    ResourceArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.maxLength(256),
        v.regex(
          /^arn:[^:]+:network-firewall:[^:]+:\d{12}:.+$/,
          "Expected the ARN of a firewall, a firewall policy or a rule group",
        ),
      ),
    },
    /** The accounts that get the share, and what they can do with it. */
    Policy: {
      propertyType: "param",
      presence: "required",
      value: resourcePolicy(395_000),
    },
  } as const);

/**
 * Untested. Replacement is disabled. Shares a firewall, a firewall policy or a
 * rule group with other accounts. Create fails when there is a policy, and
 * deploy doesn't take it over. Delete succeeds when the policy is already gone.
 *
 * Follows the blueprint `aws/network-firewall/resource-policy` at version 1.0.0.
 */
export const NetworkFirewallResourcePolicy =
  networkFirewallResourcePolicySchema.defineOperations({
    // AWS can't make the write depend on there being no policy. One that
    // someone writes between the read and the put is lost.
    create: async ({ ResourceArn, Policy }) => {
      if (await orMissing(getPolicy(ResourceArn))) {
        throw new Error(
          `${ResourceArn} already has a policy, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have done so. Check the policy in AWS. Delete it and deploy again only if it is yours.`,
        );
      }
      try {
        await put(ResourceArn, Policy);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async ({ ResourceArn }, _context, params) => ({
      ResourceArn,
      Policy: observedPolicy(await getPolicy(ResourceArn), params?.Policy),
    }),

    update: async ({ ResourceArn }, _patch, { Policy }) => {
      await change(() => put(ResourceArn, Policy));
    },

    delete: ({ ResourceArn }) =>
      remove(() =>
        networkFirewallClient().deleteResourcePolicy({ ResourceArn }),
      ),
  });

export type NetworkFirewallResourcePolicyInstance = InstanceType<
  typeof NetworkFirewallResourcePolicy
>;

const put = (ResourceArn: string, Policy: PolicyDocument) =>
  networkFirewallClient().putResourcePolicy({
    ResourceArn,
    Policy: JSON.stringify(Policy),
  });

async function getPolicy(ResourceArn: string): Promise<PolicyDocument> {
  const { Policy } = await readOrMissing(NAME, () =>
    networkFirewallClient().describeResourcePolicy({ ResourceArn }),
  );
  const live = parsePolicy(Policy);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}
