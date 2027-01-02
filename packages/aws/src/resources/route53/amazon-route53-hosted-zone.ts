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
import type { GetHostedZoneOutput } from "@notation/blueprints-aws-route53";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import type { Tags } from "src/resources/utils/tags";
import { amazonRoute53Client } from "./client";
import { readTags, route53Tags, tagCreated, writeTags } from "./tags";

const values = (
  await optionalPackage(
    "route53",
    () => import("@notation/blueprints-aws-route53/hosted-zone"),
  )
).values;

const vpc = v.strictObject({
  VPCRegion: v.picklist(values["VPC.VPCRegion"]),
  VPCId: v.pipe(v.string(), v.minLength(1)),
});

export type AmazonRoute53HostedZoneKey = { Id: string };

export type AmazonRoute53HostedZoneUpdateParams = {
  Comment?: string;
  Tags?: Tags;
};

export type AmazonRoute53HostedZoneCreateParams = {
  Name: string;
  VPC?: v.InferOutput<typeof vpc>;
  DelegationSetId?: string;
} & AmazonRoute53HostedZoneUpdateParams;

export type AmazonRoute53HostedZoneSchema = {
  Key: AmazonRoute53HostedZoneKey;
  CreateParams: AmazonRoute53HostedZoneCreateParams;
  UpdateParams: AmazonRoute53HostedZoneUpdateParams;
  ReadResult: { NameServers: string[] };
};

const amazonRoute53HostedZone = resource<AmazonRoute53HostedZoneSchema>({
  type: "aws/route53/AmazonRoute53HostedZone",
  provider: "@notation/aws/resources/route53",
  // Route 53 refuses to delete a zone that has records of its own.
  deletes: "zone ID and assigned name servers",
});

const amazonRoute53HostedZoneSchema = amazonRoute53HostedZone.defineSchema({
  /** The ID without `/hostedzone/`, such as `Z0123456789ABCDEFGHIJ`. */
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The name of the domain, in the form that Route 53 stores it, but without
   * the dot at its end. Route 53 escapes other characters.
   */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(253),
      v.regex(
        /^([a-z0-9_-]{1,63}\.)+[a-z0-9_-]{1,63}$/,
        "Expected a domain name of lowercase letters, digits, - and _, without a dot at its end",
      ),
    ),
  },
  /** A VPC that can resolve the names. It makes the zone private. */
  VPC: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: vpc,
  },
  /** The reusable delegation set that gives a public zone its name servers. */
  DelegationSetId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  Comment: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(256)),
    default: "",
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: route53Tags,
    default: {},
  },
  /** The name servers of a public zone. A private zone has none here. */
  NameServers: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.array(v.string()),
  },
} as const);

/**
 * A public or private DNS zone. An account can have several zones with the same
 * name, so create always makes another one. Deploy refuses to replace a zone,
 * because the new one would have other name servers. Delete fails while the
 * zone has records other than its own NS and SOA records.
 *
 * The resource doesn't manage the tier, guardrails, public DNS fallback or
 * accelerated recovery of the zone. Deploy leaves them as they are.
 *
 * Follows the blueprints `aws/route53/hosted-zone` at version 1.1.1 and
 * `aws/route53/tag` at version 1.0.1.
 */
export const AmazonRoute53HostedZone =
  amazonRoute53HostedZoneSchema.defineOperations({
    // `Id` is in the context once an attempt has made the zone.
    create: async (params, context) => {
      const Id =
        typeof context?.Id === "string" ? context.Id : await createZone(params);
      await tagCreated("hostedzone", Id, params.Tags, () =>
        amazonRoute53Client().deleteHostedZone({ Id }),
      );
      return { Id };
    },

    // Name, VPC and DelegationSetId are left out. Route 53 can't change the
    // name or the delegation set, and someone else can change the VPCs.
    read: async ({ Id }) => {
      const { HostedZone, DelegationSet } = await getZone(Id);
      return {
        Id,
        Comment: HostedZone.Config?.Comment ?? "",
        Tags: await readTags("hostedzone", Id),
        // Sorted, because AWS doesn't document the order.
        NameServers: [...(DelegationSet?.NameServers ?? [])].sort(),
      };
    },

    update: async ({ Id }, patch, params) => {
      if ("Comment" in patch) {
        try {
          // Without Comment, Route 53 removes the comment.
          await amazonRoute53Client().updateHostedZoneComment({
            Id,
            Comment: params.Comment || undefined,
          });
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if ("Tags" in patch) await writeTags("hostedzone", Id, params.Tags ?? {});
    },

    delete: async ({ Id }) => {
      const route53 = amazonRoute53Client();
      try {
        await route53.deleteHostedZone({ Id });
      } catch (error) {
        const known = matchError(error, route53.deleteHostedZone);
        if (known?.kind === "not found") return;
        if (known?.code === "HostedZoneNotEmpty") {
          throw new ResourceDeletionRefusedError(
            `The hosted zone ${Id} still has records that this deployment doesn't manage, or DNSSEC signing is on. Route 53 deletes only a zone without them. Delete the records and turn off the signing yourself if you don't need them, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this hosted zone would delete its records and give it other name servers, so its names would stop resolving. Declare another zone with its own ID, move the records and the registrar to it, then remove this one."
        : undefined,
  });

export type AmazonRoute53HostedZoneInstance = InstanceType<
  typeof AmazonRoute53HostedZone
>;

async function createZone(
  params: AmazonRoute53HostedZoneCreateParams,
): Promise<string> {
  const route53 = amazonRoute53Client();
  const CallerReference = randomUUID();
  const config = {
    ...(params.Comment && { Comment: params.Comment }),
    ...(params.VPC && { PrivateZone: true }),
  };
  try {
    const { HostedZone } = await route53.createHostedZone({
      CallerReference,
      Name: params.Name,
      VPC: params.VPC,
      DelegationSetId: params.DelegationSetId,
      HostedZoneConfig: Object.keys(config).length > 0 ? config : undefined,
    });
    // The tag calls take the ID without the prefix that Route 53 can return.
    const Id = HostedZone.Id.replace(/^\/hostedzone\//, "");
    if (!Id) {
      throw new ResourceCreationUnknownError(
        "Create did not return Id. Check Route 53 before retrying.",
      );
    }
    return Id;
  } catch (error) {
    if (ResourceCreationUnknownError.is(error)) throw error;
    const known = matchError(error, route53.createHostedZone);
    // The reference is new, so only this request can have used it. The SDK
    // sends the request again when an answer is lost.
    if (known?.code === "HostedZoneAlreadyExists") {
      throw new ResourceCreationUnknownError(
        `Route 53 created a hosted zone for ${params.Name}, but its answer was lost. Find the zone with the caller reference ${CallerReference} in Route 53, and delete it before you deploy again.`,
        { cause: error },
      );
    }
    // Another zone is in the way, which deploy must not take over.
    if (known?.kind === "already exists") throw error;
    throw mapToStandardCreateError(error, { known });
  }
}

async function getZone(Id: string): Promise<GetHostedZoneOutput> {
  const route53 = amazonRoute53Client();
  try {
    return await route53.getHostedZone({ Id });
  } catch (error) {
    const known = matchError(error, route53.getHostedZone);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("AmazonRoute53HostedZone was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}
