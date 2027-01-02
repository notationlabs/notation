// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import { addEntry, found } from "src/resources/ec2/client-vpn";
import {
  deleteAndWait,
  isFound,
  readOrMissing,
} from "src/resources/ec2/shared";
import { findEntry } from "src/resources/utils/find-entry";
import { isSet } from "src/resources/utils/is-set";
import { checkState } from "src/resources/utils/wait";

export type EC2ClientVpnAuthorizationRuleKey = {
  ClientVpnEndpointId: string;
  TargetNetworkCidr: string;
  AccessGroupId?: string;
  AuthorizeAllGroups?: true;
};

export type EC2ClientVpnAuthorizationRuleSchema = {
  Key: EC2ClientVpnAuthorizationRuleKey;
  CreateParams: EC2ClientVpnAuthorizationRuleKey & { Description?: string };
  UpdateParams: {};
  ReadResult: {};
};

const ec2ClientVpnAuthorizationRule =
  resource<EC2ClientVpnAuthorizationRuleSchema>({
    type: "aws/ec2/EC2ClientVpnAuthorizationRule",
    provider: "@notation/aws/resources/ec2",
    deletes: false,
    requireCreateResult: true,
    readLagsCreate: true,
    untested: true,
  });

const fixed = { propertyType: "param", immutable: true } as const;

const ec2ClientVpnAuthorizationRuleSchema =
  ec2ClientVpnAuthorizationRule.defineSchema({
    ClientVpnEndpointId: {
      ...fixed,
      presence: "required",
      secondaryKey: true,
      value: v.string(),
    },
    /** The addresses that the clients may reach, such as `10.0.0.0/16`. */
    TargetNetworkCidr: {
      ...fixed,
      presence: "required",
      primaryKey: true,
      value: v.union([ipv4Cidr, ipv6Cidr]),
    },
    /** The ID of a group in Active Directory or the identity provider. */
    AccessGroupId: {
      ...fixed,
      presence: "optional",
      secondaryKey: true,
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
    },
    /** Lets every client in that can connect. Instead of `AccessGroupId`. */
    AuthorizeAllGroups: {
      ...fixed,
      presence: "optional",
      secondaryKey: true,
      value: v.literal(true),
    },
    Description: { ...fixed, presence: "optional", value: v.string() },
  } as const);

/**
 * Lets the clients of a Client VPN endpoint reach a network. Deploy fails if
 * the endpoint already has the rule.
 *
 * Follows the blueprint `aws/ec2/client-vpn-authorization-rule` at version
 * 1.1.0.
 */
export const EC2ClientVpnAuthorizationRule =
  ec2ClientVpnAuthorizationRuleSchema.defineOperations({
    create: (params, context) =>
      addEntry(nameOf(params), context, (ClientToken) =>
        ec2Client().authorizeClientVpnIngress({ ...params, ClientToken }),
      ),

    // The description is left out, because EC2 can't change it.
    read: async (key, context) => {
      const { Status } = await describe(key);
      checkState(
        nameOf(key),
        Status?.Code,
        { changing: ["authorizing", "revoking"], failed: ["failed"] },
        context,
      );
      return key;
    },

    delete: ({ AuthorizeAllGroups, ...key }, _state, context) =>
      deleteAndWait(nameOf({ ...key, AuthorizeAllGroups }), context, {
        delete: () =>
          ec2Client().revokeClientVpnIngress({
            ...key,
            RevokeAllGroups: AuthorizeAllGroups,
          }),
        exists: () => isFound(() => describe({ ...key, AuthorizeAllGroups })),
      }),

    deriveParams: ({ config }) => {
      if (
        isSet(config, "AccessGroupId") === isSet(config, "AuthorizeAllGroups")
      ) {
        throw new Error(
          "Set either AccessGroupId, or AuthorizeAllGroups to true.",
        );
      }
      return {};
    },
  });

export type EC2ClientVpnAuthorizationRuleInstance = InstanceType<
  typeof EC2ClientVpnAuthorizationRule
>;

const nameOf = (key: EC2ClientVpnAuthorizationRuleKey) =>
  `the rule that lets ${key.AccessGroupId ? `the group ${key.AccessGroupId}` : "all clients"} reach ${key.TargetNetworkCidr}`;

const describe = async (key: EC2ClientVpnAuthorizationRuleKey) =>
  found(
    nameOf(key),
    await readOrMissing(nameOf(key), () =>
      findEntry(
        async (NextToken) => {
          const page = await ec2Client().describeClientVpnAuthorizationRules({
            ClientVpnEndpointId: key.ClientVpnEndpointId,
            NextToken,
          });
          return { entries: page.AuthorizationRules, next: page.NextToken };
        },
        (rule) => [
          rule.DestinationCidr,
          rule.AccessAll ?? false,
          rule.AccessAll ? "" : rule.GroupId,
        ],
        [
          key.TargetNetworkCidr,
          key.AuthorizeAllGroups ?? false,
          key.AccessGroupId ?? "",
        ],
      ),
    ),
  );
