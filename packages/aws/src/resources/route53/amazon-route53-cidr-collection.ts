// Checking level: standard
import { randomUUID } from "node:crypto";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import * as v from "valibot";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { amazonRoute53Client } from "./client";

export type AmazonRoute53CidrCollectionKey = { Id: string };

export type AmazonRoute53CidrCollectionSchema = {
  Key: AmazonRoute53CidrCollectionKey;
  CreateParams: { Name: string };
  UpdateParams: {};
  ReadResult: { Arn?: string };
};

const amazonRoute53CidrCollection = resource<AmazonRoute53CidrCollectionSchema>(
  {
    type: "aws/route53/AmazonRoute53CidrCollection",
    provider: "@notation/aws/resources/route53",
    // Route 53 refuses to delete a collection that has CIDR blocks.
    deletes: false,
  },
);

const amazonRoute53CidrCollectionSchema =
  amazonRoute53CidrCollection.defineSchema({
    Id: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** A name that no other collection of the account has. */
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[0-9A-Za-z_-]{1,64}$/,
          "Expected 1 to 64 letters, digits, - and _",
        ),
      ),
      rejectReplace: () =>
        "Route 53 can't rename a CIDR collection, and a new one would have no CIDR blocks. Set Name back, or declare another collection with its own ID.",
    },
    Arn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

/**
 * A named collection of IP ranges for IP-based routing. Create fails if the
 * account has a collection with the name. Deploy doesn't manage the locations
 * and CIDR blocks in it, refuses to replace it, and can't delete a collection
 * that has any.
 *
 * Follows the blueprint `aws/route53/cidr-collection` at version 1.0.1.
 */
export const AmazonRoute53CidrCollection =
  amazonRoute53CidrCollectionSchema.defineOperations({
    create: async ({ Name }) => {
      if (await findCollection("Name", Name)) {
        throw new Error(
          `Refusing to take over an existing CIDR collection named ${Name}. Choose another name. If a deploy that was interrupted made it, you can also delete it in Route 53.`,
        );
      }
      const route53 = amazonRoute53Client();
      let Id: string | undefined;
      try {
        // Only a request with the same reference returns an existing
        // collection, so a new one always makes another.
        const output = await route53.createCidrCollection({
          Name,
          CallerReference: randomUUID(),
        });
        Id = output.Collection?.Id;
      } catch (error) {
        const known = matchError(error, route53.createCidrCollection);
        // Someone else made it since the check.
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
      if (!Id) {
        throw new ResourceCreationUnknownError(
          `Route 53 returned no ID for the CIDR collection ${Name}. Look for it in Route 53 before you deploy again.`,
        );
      }
      return { Id };
    },

    // Name is left out, because it can't change.
    read: async ({ Id }) => {
      const live = await findCollection("Id", Id);
      if (!live) {
        throw new ResourceNotFoundError(
          "AmazonRoute53CidrCollection was not found",
        );
      }
      return { Id, Arn: live.Arn };
    },

    delete: async ({ Id }) => {
      const route53 = amazonRoute53Client();
      try {
        await route53.deleteCidrCollection({ Id });
      } catch (error) {
        const known = matchError(error, route53.deleteCidrCollection);
        if (known?.kind === "not found") return;
        if (known?.code === "CidrCollectionInUseException") {
          throw new ResourceDeletionRefusedError(
            `The CIDR collection ${Id} still has CIDR blocks, which deploy doesn't manage. Delete them in Route 53 if no record set needs them, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CIDR collection would change its ID, and a new one would have no CIDR blocks. Declare another collection with its own ID, move the record sets to it, then remove this one."
        : undefined,
  });

export type AmazonRoute53CidrCollectionInstance = InstanceType<
  typeof AmazonRoute53CidrCollection
>;

async function findCollection(by: "Id" | "Name", value: string) {
  const route53 = amazonRoute53Client();
  try {
    return await findEntry(
      async (NextToken) => {
        const page = await route53.listCidrCollections({ NextToken });
        return { entries: page.CidrCollections, next: page.NextToken };
      },
      (entry) => [entry[by]],
      [value],
    );
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, route53.listCidrCollections),
    });
  }
}
