// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { tagList } from "src/resources/utils/tags";
import { cloudMapClient } from "./client";
import {
  deleteNamespace,
  dnsNamespaceItems,
  namespaceTaken,
  readNamespace,
  rejectTtlRemoval,
  updateDnsNamespace,
  type DnsNamespaceReadResult,
  type DnsNamespaceUpdateParams,
  type NamespaceKey,
} from "./namespace";
import { createWithOperation, newNamespaceId } from "./shared";

const NAME = "CloudMapPrivateDnsNamespace";

export type CloudMapPrivateDnsNamespaceSchema = {
  Key: NamespaceKey;
  CreateParams: DnsNamespaceUpdateParams & { Name: string; Vpc: string };
  UpdateParams: DnsNamespaceUpdateParams;
  ReadResult: DnsNamespaceReadResult;
};

const cloudMapPrivateDnsNamespace = resource<CloudMapPrivateDnsNamespaceSchema>(
  {
    type: "aws/servicediscovery/CloudMapPrivateDnsNamespace",
    provider: "@notation/aws/resources/servicediscovery",
    deletes: "private hosted zone",
    untested: true,
    readLagsCreate: true,
  },
);

/**
 * Untested. Replacement is disabled. A Cloud Map namespace whose services have
 * DNS names inside a VPC. Cloud Map creates a private hosted zone for it, and
 * deletes the zone with the namespace. Deploy refuses a name that is taken. It
 * can't see whether the VPC differs from your code.
 *
 * Follows the blueprint `aws/servicediscovery/private-dns-namespace` at version 1.0.0.
 */
export const CloudMapPrivateDnsNamespace = cloudMapPrivateDnsNamespace
  .defineSchema({
    ...dnsNamespaceItems,
    /** The domain, such as `shop.internal`. */
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^(?!arn:)[!-~]{1,253}$/,
          "Expected 1 to 253 visible ASCII characters without spaces, not starting with arn:",
        ),
      ),
    },
    /** The ID of the VPC in which the names work. */
    Vpc: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { Name } = params;
      const operation = await createWithOperation(
        `the namespace ${Name}`,
        context,
        (CreatorRequestId) =>
          cloudMapClient().createPrivateDnsNamespace({
            Name,
            Vpc: params.Vpc,
            CreatorRequestId,
            Description: params.Description,
            Properties: params.Properties,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
        namespaceTaken(Name),
      );
      return { Id: newNamespaceId(operation) };
    },

    read: async (key) => {
      const { namespace, dns } = await readNamespace(NAME, key);
      return { ...namespace, ...dns };
    },

    update: (key, patch, params, _state, context) =>
      updateDnsNamespace(NAME, key, patch, params, context, (input) =>
        cloudMapClient().updatePrivateDnsNamespace(input),
      ),

    delete: (key, _state, context) => deleteNamespace(key, context),

    rejectChange: (previous, desired, { replace }) =>
      replace
        ? "Replacing this namespace would delete its hosted zone, and the DNS names of its services. Declare another namespace with another ID, move the services, then remove this one."
        : rejectTtlRemoval(previous, desired),
  });

export type CloudMapPrivateDnsNamespaceInstance = InstanceType<
  typeof CloudMapPrivateDnsNamespace
>;
