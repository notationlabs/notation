// Checking level: standard
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { amazonRoute53Client } from "./client";

export type AmazonRoute53ReusableDelegationSetKey = { Id: string };

export type AmazonRoute53ReusableDelegationSetSchema = {
  Key: AmazonRoute53ReusableDelegationSetKey;
  CreateParams: { HostedZoneId?: string };
  UpdateParams: {};
  ReadResult: { NameServers: string[] };
};

const amazonRoute53ReusableDelegationSet =
  resource<AmazonRoute53ReusableDelegationSetSchema>({
    type: "aws/route53/AmazonRoute53ReusableDelegationSet",
    provider: "@notation/aws/resources/route53",
    // Route 53 refuses to delete a set that a zone uses.
    deletes: "assigned name servers",
  });

const amazonRoute53ReusableDelegationSetSchema =
  amazonRoute53ReusableDelegationSet.defineSchema({
    /** The ID without `/delegationset/`, such as `N0123456789ABCDEFGHIJ`. */
    Id: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** A zone whose name servers the set takes, in place of new ones. */
    HostedZoneId: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[A-Z0-9]{1,32}$/,
          "Expected the ID of a hosted zone without /hostedzone/",
        ),
      ),
    },
    NameServers: {
      propertyType: "computed",
      presence: "required",
      value: v.array(v.string()),
    },
  } as const);

/**
 * Four name servers that several public hosted zones can share. Deploy refuses
 * to replace a set, because the new one would have other name servers.
 *
 * Follows the blueprint `aws/route53/reusable-delegation-set` at version 1.0.1.
 */
export const AmazonRoute53ReusableDelegationSet =
  amazonRoute53ReusableDelegationSetSchema.defineOperations({
    create: async ({ HostedZoneId }) => {
      const route53 = amazonRoute53Client();
      // Route 53 never takes a reference again, not even after the set is
      // deleted, so each create needs a new one.
      const CallerReference = randomUUID();
      let Id: string | undefined;
      try {
        const { DelegationSet } = await route53.createReusableDelegationSet({
          CallerReference,
          HostedZoneId,
        });
        Id = DelegationSet.Id?.replace(/^\/delegationset\//, "");
      } catch (error) {
        const known = matchError(error, route53.createReusableDelegationSet);
        // The SDK sends the request again when an answer is lost.
        if (known?.code === "DelegationSetAlreadyCreated") {
          throw new ResourceCreationUnknownError(
            `Route 53 created a reusable delegation set, but its answer was lost. Find the set with the caller reference ${CallerReference} in Route 53, and delete it before you deploy again.`,
            { cause: error },
          );
        }
        // The zone's set is already reusable, and deploy must not take it over.
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
      if (!Id) {
        throw new ResourceCreationUnknownError(
          `Route 53 returned no ID for the reusable delegation set with the caller reference ${CallerReference}. Look for it in Route 53 before you deploy again.`,
        );
      }
      return { Id };
    },

    // HostedZoneId is left out, because Route 53 doesn't return it.
    read: async ({ Id }) => {
      const route53 = amazonRoute53Client();
      try {
        const { DelegationSet } = await route53.getReusableDelegationSet({
          Id,
        });
        // Sorted, because AWS doesn't document the order.
        return { Id, NameServers: [...DelegationSet.NameServers].sort() };
      } catch (error) {
        const known = matchError(error, route53.getReusableDelegationSet);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError(
            "AmazonRoute53ReusableDelegationSet was not found",
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },

    delete: async ({ Id }) => {
      const route53 = amazonRoute53Client();
      try {
        await route53.deleteReusableDelegationSet({ Id });
      } catch (error) {
        const known = matchError(error, route53.deleteReusableDelegationSet);
        if (known?.kind === "not found") return;
        if (known?.code === "DelegationSetInUse") {
          throw new ResourceDeletionRefusedError(
            `A hosted zone still uses the name servers of the reusable delegation set ${Id}. Delete every zone that uses it, including the one that it was made from, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this reusable delegation set would give it other name servers. Declare another set with its own ID, and remove this one once no zone uses it."
        : undefined,
  });

export type AmazonRoute53ReusableDelegationSetInstance = InstanceType<
  typeof AmazonRoute53ReusableDelegationSet
>;
