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

const NAME = "CloudMapPublicDnsNamespace";

const LABEL = "[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?";

export type CloudMapPublicDnsNamespaceSchema = {
  Key: NamespaceKey;
  CreateParams: DnsNamespaceUpdateParams & { Name: string };
  UpdateParams: DnsNamespaceUpdateParams;
  ReadResult: DnsNamespaceReadResult;
};

const cloudMapPublicDnsNamespace = resource<CloudMapPublicDnsNamespaceSchema>({
  type: "aws/servicediscovery/CloudMapPublicDnsNamespace",
  provider: "@notation/aws/resources/servicediscovery",
  deletes: "public hosted zone and its name servers",
  untested: true,
  readLagsCreate: true,
});

/**
 * Untested. Replacement is disabled. A Cloud Map namespace whose services have
 * public DNS names. Cloud Map creates a public hosted zone for it, and deletes
 * the zone with the namespace. Deploy refuses a name that is taken.
 *
 * Follows the blueprint `aws/servicediscovery/public-dns-namespace` at version 1.0.0.
 */
export const CloudMapPublicDnsNamespace = cloudMapPublicDnsNamespace
  .defineSchema({
    ...dnsNamespaceItems,
    /** A domain that you have registered, or a subdomain of it. */
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.maxLength(253),
        v.regex(
          new RegExp(`^(${LABEL}\\.)+${LABEL}$`),
          "Expected a domain name, such as services.example.com",
        ),
      ),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { Name } = params;
      const operation = await createWithOperation(
        `the namespace ${Name}`,
        context,
        (CreatorRequestId) =>
          cloudMapClient().createPublicDnsNamespace({
            Name,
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
        cloudMapClient().updatePublicDnsNamespace(input),
      ),

    delete: (key, _state, context) => deleteNamespace(key, context),

    rejectChange: (previous, desired, { replace }) =>
      replace
        ? "Replacing this namespace would delete its hosted zone, so the domain would need other name servers. Declare another namespace with another ID, move the services, then remove this one."
        : rejectTtlRemoval(previous, desired),
  });

export type CloudMapPublicDnsNamespaceInstance = InstanceType<
  typeof CloudMapPublicDnsNamespace
>;
