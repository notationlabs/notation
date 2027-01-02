// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  ChangeResourceRecordSetsInput,
  ListResourceRecordSetsInput,
  ListResourceRecordSetsOutput,
} from "@notation/blueprints-aws-route53";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AmazonRoute53HostedZone } from "./amazon-route53-hosted-zone";
import { amazonRoute53Client } from "./client";

const values = (
  await optionalPackage(
    "route53",
    () => import("@notation/blueprints-aws-route53/resource-record-set"),
  )
).values;

const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const text = (max: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max));

const resourceRecords = v.pipe(
  v.array(
    v.strictObject({
      /** The value as in a zone file, such as `"v=spf1 -all"` with quotes. */
      Value: text(4_000),
    }),
  ),
  v.minLength(1),
  v.maxLength(400),
);

const aliasTarget = v.strictObject({
  /** The zone ID of the target, such as the one of a load balancer. */
  HostedZoneId: text(32),
  DNSName: text(1_024),
  EvaluateTargetHealth: v.boolean(),
});

const geoLocation = v.strictObject({
  ContinentCode: v.optional(v.pipe(v.string(), v.length(2))),
  /** A country, or `*` for every location without a record. */
  CountryCode: v.optional(text(2)),
  /** A state of the US. */
  SubdivisionCode: v.optional(text(3)),
});

const geoProximityLocation = v.strictObject({
  AWSRegion: v.optional(text(64)),
  LocalZoneGroup: v.optional(text(64)),
  Coordinates: v.optional(
    v.strictObject({ Latitude: text(6), Longitude: text(7) }),
  ),
  /** Above 0 takes traffic from a larger area, and below 0 from a smaller. */
  Bias: wholeNumber(-99, 99),
});

const cidrRoutingConfig = v.strictObject({
  CollectionId: v.string(),
  /** A location of the collection, or `*` for every other address. */
  LocationName: text(16),
});

const azAffinity = v.strictObject({
  LocationType: v.picklist(values["AZAffinity.LocationType"]),
  LocationId: text(64),
});

export type AmazonRoute53ResourceRecordSetKey = {
  HostedZoneId: string;
  Name: string;
  Type: (typeof values)["Type"][number];
  SetIdentifier?: string;
};

export type AmazonRoute53ResourceRecordSetUpdateParams = {
  TTL?: number | null;
  ResourceRecords?: v.InferOutput<typeof resourceRecords> | null;
  AliasTarget?: v.InferOutput<typeof aliasTarget> | null;
  HealthCheckId?: string | null;
  Weight?: number | null;
  Region?: (typeof values)["Region"][number] | null;
  Failover?: (typeof values)["Failover"][number] | null;
  MultiValueAnswer?: boolean;
  GeoLocation?: v.InferOutput<typeof geoLocation> | null;
  GeoProximityLocation?: v.InferOutput<typeof geoProximityLocation> | null;
  CidrRoutingConfig?: v.InferOutput<typeof cidrRoutingConfig> | null;
  AZAffinity?: v.InferOutput<typeof azAffinity> | null;
};

export type AmazonRoute53ResourceRecordSetCreateParams =
  AmazonRoute53ResourceRecordSetKey &
    AmazonRoute53ResourceRecordSetUpdateParams;

export type AmazonRoute53ResourceRecordSetSchema = {
  Key: AmazonRoute53ResourceRecordSetKey;
  CreateParams: AmazonRoute53ResourceRecordSetCreateParams;
  UpdateParams: AmazonRoute53ResourceRecordSetUpdateParams;
  ReadResult: {};
};

const amazonRoute53ResourceRecordSet =
  resource<AmazonRoute53ResourceRecordSetSchema>({
    type: "aws/route53/AmazonRoute53ResourceRecordSet",
    provider: "@notation/aws/resources/route53",
    deletes: false,
    requireCreateResult: true,
    // Route 53 deletes only a zone without records.
    blocksDeleteOf: [AmazonRoute53HostedZone.type],
  });

const amazonRoute53ResourceRecordSetSchema =
  amazonRoute53ResourceRecordSet.defineSchema({
    HostedZoneId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[A-Z0-9]{1,32}$/,
          "Expected the ID of a hosted zone without /hostedzone/",
        ),
      ),
    },
    /**
     * The whole name, with the zone's name at its end, such as
     * `www.example.com`. `*` as the first label makes a wildcard.
     */
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(
        v.string(),
        v.maxLength(253),
        v.regex(
          /^(\*\.)?([a-z0-9_-]{1,63}\.)+[a-z0-9_-]{1,63}$/,
          "Expected a domain name of lowercase letters, digits, - and _, without a dot at its end",
        ),
      ),
    },
    Type: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.picklist(values.Type),
    },
    /**
     * Tells apart the record sets with the same name and type, which a routing
     * policy needs. It is empty for a record set without a policy.
     */
    SetIdentifier: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(v.string(), v.maxLength(128)),
    },
    /** How many seconds resolvers keep the answer. An alias has none. */
    TTL: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(wholeNumber(0, 2_147_483_647)),
      default: null,
    },
    /** The values of the record set, unless it is an alias. */
    ResourceRecords: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(resourceRecords),
      default: null,
    },
    /** The AWS resource, or the record set of the same zone, that answers. */
    AliasTarget: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(aliasTarget),
      default: null,
    },
    /** Route 53 leaves out the record set while this check is unhealthy. */
    HealthCheckId: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(text(64)),
      default: null,
    },
    /** Weighted routing. The share of the sum of the group's weights. */
    Weight: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(wholeNumber(0, 255)),
      default: null,
    },
    /** Latency routing. The region of the resource that answers. */
    Region: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(v.picklist(values.Region)),
      default: null,
    },
    /** Failover routing. */
    Failover: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(v.picklist(values.Failover)),
      default: null,
    },
    /** Multivalue answer routing, which returns up to 8 healthy records. */
    MultiValueAnswer: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
      default: false,
    },
    /** Geolocation routing, by where the query comes from. */
    GeoLocation: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(geoLocation),
      default: null,
    },
    /** Geoproximity routing, by the distance to the resource. */
    GeoProximityLocation: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(geoProximityLocation),
      default: null,
    },
    /** IP-based routing, by the address that the query comes from. */
    CidrRoutingConfig: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(cidrRoutingConfig),
      default: null,
    },
    /** Availability Zone affinity, for queries through the VPC resolver. */
    AZAffinity: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(azAffinity),
      default: null,
    },
  } as const);

/**
 * The DNS records of a hosted zone with the same name and type. With a routing
 * policy, each `SetIdentifier` has its own record set. Deploy refuses to
 * replace a record set, because its name would stop resolving.
 *
 * Create fails when the record set exists, and deploy doesn't take it over.
 * Deploy doesn't wait until all name servers have a change.
 *
 * Follows the blueprint `aws/route53/resource-record-set` at version 1.0.1.
 */
export const AmazonRoute53ResourceRecordSet =
  amazonRoute53ResourceRecordSetSchema.defineOperations({
    // A key needs all of its fields, so that a read can tell the record sets
    // of a routing policy apart. The type is empty, because config would
    // otherwise not take SetIdentifier.
    deriveParams: ({ config }) =>
      ({ SetIdentifier: config.SetIdentifier ?? "" }) as {},

    create: async (params) => {
      if (await findRecordSet(params)) throw new Error(existsMessage(params));
      const route53 = amazonRoute53Client();
      try {
        // Not UPSERT, which would overwrite a record set.
        await route53.changeResourceRecordSets(
          changeRequest(params.HostedZoneId, "CREATE", recordSet(params)),
        );
      } catch (error) {
        const known = matchError(error, route53.changeResourceRecordSets);
        // The record set wasn't there a moment ago. The SDK sends the request
        // again when an answer is lost, so this deploy may have made it.
        if (
          known?.code === "InvalidChangeBatch" &&
          (await findRecordSet(params))
        ) {
          throw new ResourceCreationUnknownError(existsMessage(params), {
            cause: error,
          });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, _context, params) => {
      const live = await findRecordSet(key);
      if (!live) {
        throw new ResourceNotFoundError(
          "AmazonRoute53ResourceRecordSet was not found",
        );
      }
      return {
        ...key,
        TTL: live.TTL ?? null,
        ResourceRecords: readRecords(live, params?.ResourceRecords),
        AliasTarget: readAlias(live, params?.AliasTarget),
        HealthCheckId: live.HealthCheckId ?? null,
        Weight: live.Weight ?? null,
        Region: live.Region ?? null,
        Failover: live.Failover ?? null,
        MultiValueAnswer: live.MultiValueAnswer ?? false,
        GeoLocation: live.GeoLocation ?? null,
        GeoProximityLocation: live.GeoProximityLocation
          ? {
              ...live.GeoProximityLocation,
              Bias: live.GeoProximityLocation.Bias ?? 0,
            }
          : null,
        CidrRoutingConfig: live.CidrRoutingConfig ?? null,
        AZAffinity: live.AZAffinity ?? null,
      };
    },

    // UPSERT replaces the whole record set, so it also clears what config
    // leaves out.
    update: async (key, _patch, params) => {
      try {
        await amazonRoute53Client().changeResourceRecordSets(
          changeRequest(key.HostedZoneId, "UPSERT", recordSet(params)),
        );
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    // Route 53 deletes a record set only if the request has its exact values.
    delete: async (key) => {
      const live = await findRecordSet(key);
      if (!live) return;
      if (live.TrafficPolicyInstanceId) {
        throw new ResourceDeletionRefusedError(
          `A traffic policy manages the record set ${describe(key)} now. Delete the traffic policy instance ${live.TrafficPolicyInstanceId} in Route 53, which also deletes the record set, then try again.`,
        );
      }
      const route53 = amazonRoute53Client();
      try {
        await route53.changeResourceRecordSets(
          changeRequest(key.HostedZoneId, "DELETE", live as RecordSet),
        );
      } catch (error) {
        const known = matchError(error, route53.changeResourceRecordSets);
        if (known?.code === "NoSuchHostedZone") return;
        // The answer to an earlier send of this request can be lost.
        if (
          known?.code === "InvalidChangeBatch" &&
          !(await findRecordSet(key))
        ) {
          return;
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this record set would delete it, so its name would stop resolving. Declare another record set with its own ID, and remove this one once nothing needs it."
        : undefined,
  });

export type AmazonRoute53ResourceRecordSetInstance = InstanceType<
  typeof AmazonRoute53ResourceRecordSet
>;

type Change = ChangeResourceRecordSetsInput["ChangeBatch"]["Changes"][number];
type RecordSet = Change["ResourceRecordSet"];
type LiveRecordSet = ListResourceRecordSetsOutput["ResourceRecordSets"][number];

const changeRequest = (
  HostedZoneId: string,
  Action: Change["Action"],
  ResourceRecordSet: RecordSet,
): ChangeResourceRecordSetsInput => ({
  HostedZoneId,
  ChangeBatch: { Changes: [{ Action, ResourceRecordSet }] },
});

const recordSet = (
  params: AmazonRoute53ResourceRecordSetCreateParams,
): RecordSet => ({
  Name: params.Name,
  Type: params.Type,
  SetIdentifier: params.SetIdentifier || undefined,
  TTL: params.TTL ?? undefined,
  ResourceRecords: params.ResourceRecords ?? undefined,
  AliasTarget: params.AliasTarget ?? undefined,
  HealthCheckId: params.HealthCheckId ?? undefined,
  Weight: params.Weight ?? undefined,
  Region: params.Region ?? undefined,
  Failover: params.Failover ?? undefined,
  MultiValueAnswer: params.MultiValueAnswer || undefined,
  GeoLocation: params.GeoLocation ?? undefined,
  GeoProximityLocation: params.GeoProximityLocation ?? undefined,
  CidrRoutingConfig: params.CidrRoutingConfig ?? undefined,
  AZAffinity: params.AZAffinity ?? undefined,
});

const describe = (key: AmazonRoute53ResourceRecordSetKey) =>
  `${key.Name} ${key.Type}${key.SetIdentifier ? ` ${key.SetIdentifier}` : ""} of the hosted zone ${key.HostedZoneId}`;

const existsMessage = (key: AmazonRoute53ResourceRecordSetKey) =>
  `The record set ${describe(key)} already exists, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. If an earlier deploy was interrupted, it may have made the record set. Delete it in Route 53 and deploy again only if nothing else needs it.`;

/**
 * Route 53 stores a name in lower case. It can return a dot at the end, and
 * octal codes such as `\052` for `*`.
 */
const plainName = (name: string) =>
  name
    .replace(/\\([0-7]{3})/g, (_, code) =>
      String.fromCharCode(parseInt(code, 8)),
    )
    .replace(/\.$/, "")
    .toLowerCase();

/** Returns undefined when there is no such record set, or no such zone. */
async function findRecordSet(
  key: AmazonRoute53ResourceRecordSetKey,
): Promise<LiveRecordSet | undefined> {
  const route53 = amazonRoute53Client();
  const named = (name: string | undefined, type: string | undefined) =>
    name !== undefined && plainName(name) === key.Name && type === key.Type;
  // The list starts at the name and type. Record sets of the same name and
  // type follow each other, and can go on over several pages.
  let start: Omit<ListResourceRecordSetsInput, "HostedZoneId"> | undefined = {
    StartRecordName: key.Name,
    StartRecordType: key.Type,
  };
  while (start) {
    let page: ListResourceRecordSetsOutput;
    try {
      page = await route53.listResourceRecordSets({
        HostedZoneId: key.HostedZoneId,
        ...start,
      });
    } catch (error) {
      const known = matchError(error, route53.listResourceRecordSets);
      if (known?.code === "NoSuchHostedZone") return undefined;
      throw mapToStandardError(error, { known });
    }
    const found = page.ResourceRecordSets.find(
      (entry) =>
        named(entry.Name, entry.Type) &&
        (entry.SetIdentifier ?? "") === (key.SetIdentifier ?? ""),
    );
    if (found) return found;
    const next =
      page.IsTruncated && named(page.NextRecordName, page.NextRecordType);
    if (next && page.NextRecordIdentifier === start.StartRecordIdentifier) {
      throw new Error("The list of record sets returned the same page again");
    }
    start = next
      ? {
          StartRecordName: page.NextRecordName,
          StartRecordType: page.NextRecordType,
          StartRecordIdentifier: page.NextRecordIdentifier,
        }
      : undefined;
  }
  return undefined;
}

/** Returns the records of config if Route 53 has the same in another order. */
function readRecords(
  { ResourceRecords: live }: LiveRecordSet,
  wanted: AmazonRoute53ResourceRecordSetUpdateParams["ResourceRecords"],
) {
  if (!live?.length) return null;
  const sorted = (records: { Value: string }[]) =>
    JSON.stringify(records.map(({ Value }) => Value).sort());
  return Array.isArray(wanted) && sorted(wanted) === sorted(live)
    ? wanted
    : live;
}

/** Returns the spelling of config if Route 53 has the same name. */
function readAlias(
  { AliasTarget: live }: LiveRecordSet,
  wanted: AmazonRoute53ResourceRecordSetUpdateParams["AliasTarget"],
) {
  if (!live) return null;
  // A value of config can be unknown at plan.
  const name: unknown = wanted?.DNSName;
  return typeof name === "string" && plainName(name) === plainName(live.DNSName)
    ? { ...live, DNSName: name }
    : live;
}
