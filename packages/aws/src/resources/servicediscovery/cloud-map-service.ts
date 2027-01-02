// Checking level: untested
import * as v from "valibot";
import type {
  GetServiceOutput,
  UpdateServiceInput,
} from "@notation/blueprints-aws-servicediscovery";
import {
  isUnknownAfterApply,
  resource,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { tagsValue } from "src/resources/tags";
import { isSet } from "src/resources/utils/config-params";
import { configureNew } from "src/resources/utils/configure-new";
import { onlyConfigured } from "src/resources/utils/only-configured";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { replaceTags, tagList } from "src/resources/utils/tags";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { cloudMapClient } from "./client";
import { CloudMapHttpNamespace } from "./cloud-map-http-namespace";
import { CloudMapPrivateDnsNamespace } from "./cloud-map-private-dns-namespace";
import { CloudMapPublicDnsNamespace } from "./cloud-map-public-dns-namespace";
import {
  change,
  changeWithOperation,
  create,
  descriptionValue,
  isStarted,
  ownId,
  read,
  readTags,
  remove,
  setTags,
  ttlValue,
  whileNew,
} from "./shared";

const values = (
  await optionalPackage(
    "servicediscovery",
    () => import("@notation/blueprints-aws-servicediscovery/service"),
  )
).values;

const NAME = "CloudMapService";

export type CloudMapServiceKey = { Id: string };

export type CloudMapDnsConfig = {
  /** Can't change. AWS's default is `MULTIVALUE`. */
  RoutingPolicy?: (typeof values)["DnsConfig.RoutingPolicy"][number];
  /** The records of each instance. Only the TTL of a record can change. */
  DnsRecords: {
    Type: (typeof values)["DnsConfig.DnsRecords[].Type"][number];
    TTL: number;
  }[];
};

export type CloudMapHealthCheckConfig = {
  Type: (typeof values)["HealthCheckConfig.Type"][number];
  ResourcePath?: string;
  FailureThreshold?: number;
};

export type CloudMapServiceUpdateParams = {
  Description?: string;
  DnsConfig?: CloudMapDnsConfig;
  /** A Route 53 health check for each instance, which costs money. */
  HealthCheckConfig?: CloudMapHealthCheckConfig;
  /** All attributes of the service. Anyone who may discover it can read them. */
  Attributes?: Record<string, string>;
  Tags?: Record<string, string>;
};

export type CloudMapServiceCreateParams = CloudMapServiceUpdateParams & {
  Name: string;
  NamespaceId: string;
  /** `{}` if your own code reports the health of each instance. */
  HealthCheckCustomConfig?: {};
  /** `HTTP` if only the API finds the service in a DNS namespace. */
  Type?: "HTTP";
};

export type CloudMapServiceReadResult = { Arn?: string };

export type CloudMapServiceSchema = {
  Key: CloudMapServiceKey;
  CreateParams: CloudMapServiceCreateParams;
  UpdateParams: CloudMapServiceUpdateParams;
  ReadResult: CloudMapServiceReadResult;
};

const cloudMapService = resource<CloudMapServiceSchema>({
  type: "aws/servicediscovery/CloudMapService",
  provider: "@notation/aws/resources/servicediscovery",
  deletes: "service attributes",
  untested: true,
  readLagsCreate: true,
  blocksDeleteOf: [
    CloudMapHttpNamespace.type,
    CloudMapPrivateDnsNamespace.type,
    CloudMapPublicDnsNamespace.type,
  ],
});

/**
 * Untested. Replacement is disabled. A Cloud Map service, which says which DNS
 * records and health checks each of its instances gets. Deploy refuses a name
 * that is taken in the namespace.
 *
 * Cloud Map can't change a service in an HTTP namespace, except for its tags
 * and attributes.
 *
 * Follows the blueprint `aws/servicediscovery/service` at version 1.0.0.
 */
export const CloudMapService = cloudMapService
  .defineSchema({
    /** The ID that Cloud Map assigns to the service. */
    Id: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** The name, which comes before that of the namespace in DNS. */
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(127)),
    },
    NamespaceId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: ownId("namespace"),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      value: descriptionValue,
    },
    DnsConfig: {
      propertyType: "param",
      presence: "optional",
      value: v.object({
        RoutingPolicy: v.optional(
          v.picklist(values["DnsConfig.RoutingPolicy"]),
        ),
        DnsRecords: v.pipe(
          v.array(
            v.object({
              Type: v.picklist(values["DnsConfig.DnsRecords[].Type"]),
              /** In seconds. */
              TTL: ttlValue,
            }),
          ),
          v.minLength(1, "Expected at least one record"),
          v.check(
            (list) =>
              new Set(list.map(({ Type }) => Type)).size === list.length,
            "Expected each Type once",
          ),
        ),
      }),
    },
    HealthCheckConfig: {
      propertyType: "param",
      presence: "optional",
      value: v.object({
        Type: v.picklist(values["HealthCheckConfig.Type"]),
        /** [HTTP and HTTPS] The path to request. The default is `/`. */
        ResourcePath: v.optional(v.pipe(v.string(), v.maxLength(255))),
        /** The checks in a row that change the state of an instance. */
        FailureThreshold: v.optional(
          v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10)),
        ),
      }),
    },
    HealthCheckCustomConfig: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.strictObject({}),
    },
    Type: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.literal("HTTP"),
    },
    Attributes: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.record(
          v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
          v.pipe(v.string(), v.maxLength(1024)),
        ),
        v.maxEntries(30, "Expected at most 30 attributes"),
      ),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: tagsValue,
    },
    Arn: { propertyType: "computed", presence: "optional", value: v.string() },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { Attributes } = params;
      const Id =
        typeof context?.serviceId === "string"
          ? context.serviceId
          : await createService(params, context);
      if (Attributes && Object.keys(Attributes).length > 0) {
        const client = cloudMapClient();
        await configureNew(
          `the service ${params.Name}`,
          context,
          { serviceId: Id },
          {
            configure: () =>
              whileNew(context, () =>
                client.updateServiceAttributes({ ServiceId: Id, Attributes }),
              ),
            delete: () => client.deleteService({ Id }),
          },
        );
      }
      return { Id };
    },

    read: async (key, _context, params) => {
      const live = await describe(key);
      return {
        Id: key.Id,
        Arn: live.Arn,
        // Deploy compares only what the read returns, so a setting that someone
        // removed has to be empty.
        Description: live.Description ?? "",
        DnsConfig: observedDns(live, params?.DnsConfig),
        HealthCheckConfig: live.HealthCheckConfig
          ? onlyConfigured(live.HealthCheckConfig, params?.HealthCheckConfig)
          : params?.HealthCheckConfig && ({} as CloudMapHealthCheckConfig),
        ...(params?.Attributes && { Attributes: await readAttributes(key) }),
        Tags: await readTags(live.Arn),
      };
    },

    update: async (key, patch, params, _state, context) => {
      if (!isStarted(context)) {
        if ("Tags" in patch) {
          const { Arn } = await describe(key);
          await setTags(Arn, params.Tags);
        }
        if ("Attributes" in patch) await setAttributes(key, params.Attributes);
      }
      if (
        !("Description" in patch) &&
        !("DnsConfig" in patch) &&
        !("HealthCheckConfig" in patch)
      ) {
        return;
      }
      await changeWithOperation("the update of the service", context, () =>
        updateService(key, patch, params),
      );
    },

    delete: async ({ Id }) => {
      await remove(
        () => cloudMapClient().deleteService({ Id }),
        "Cloud Map deletes a service only when it has no instances. Deregister them first, also those that Notation didn't register, such as the tasks of an ECS service.",
      );
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this service would give it another ID and delete its attributes, and Cloud Map deletes a service only when it has no instances. Declare another service with another ID, move the instances, then remove this one.";
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      return (
        rejectDnsChange(previous.DnsConfig, desired.DnsConfig) ??
        rejectHealthCheckChange(
          previous.HealthCheckConfig,
          desired.HealthCheckConfig,
        )
      );
    },

    deriveParams: ({ config }) => {
      if (
        isSet(config, "HealthCheckConfig") &&
        isSet(config, "HealthCheckCustomConfig")
      ) {
        throw new Error(
          "Set either HealthCheckConfig or HealthCheckCustomConfig.",
        );
      }
      return {};
    },
  });

export type CloudMapServiceInstance = InstanceType<typeof CloudMapService>;

type Key = CloudMapServiceKey;
type Live = GetServiceOutput["Service"];

async function createService(
  params: CloudMapServiceCreateParams,
  context: ResourceOperationContext | undefined,
): Promise<string> {
  const { Service } = await create(
    context,
    (CreatorRequestId) =>
      cloudMapClient().createService({
        Name: params.Name,
        NamespaceId: params.NamespaceId,
        CreatorRequestId,
        Description: params.Description,
        DnsConfig: params.DnsConfig,
        HealthCheckConfig: params.HealthCheckConfig,
        HealthCheckCustomConfig: params.HealthCheckCustomConfig,
        Type: params.Type,
        Tags: tagList(params.Tags, "Key", "Value"),
      }),
    `The namespace already has the service ${params.Name}, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it. If it is yours and has no instances, delete it and deploy again. Otherwise, choose another name.`,
  );
  if (!Service?.Id) {
    throw new Error(
      `Cloud Map returned no ID for the new service ${params.Name}. Find the service in your account before you deploy again.`,
    );
  }
  return Service.Id;
}

async function describe({ Id }: Key): Promise<Live> {
  const { Service } = await read(NAME, () =>
    cloudMapClient().getService({ Id }),
  );
  return Service;
}

const dnsRecords = (live: Live) => live.DnsConfig?.DnsRecords ?? [];

/**
 * Returns the live records in the order of the config, because each type of
 * record exists once. Without records, returns an empty list if the config has
 * some, so that deploy sees the difference.
 */
function observedDns(
  live: Live,
  wanted: CloudMapDnsConfig | undefined,
): CloudMapDnsConfig | undefined {
  const records = dnsRecords(live);
  if (records.length === 0 && !wanted) return undefined;
  const order = (wanted?.DnsRecords ?? []).map(({ Type }) => Type);
  const last = order.length;
  const place = (type: (typeof order)[number]) =>
    order.includes(type) ? order.indexOf(type) : last;
  const sorted = [...records].sort((a, b) => place(a.Type) - place(b.Type));
  return {
    ...((!wanted || wanted.RoutingPolicy !== undefined) && {
      RoutingPolicy: live.DnsConfig?.RoutingPolicy,
    }),
    DnsRecords: sorted.map(({ Type, TTL }) => ({ Type, TTL })),
  };
}

async function readAttributes({ Id }: Key): Promise<Record<string, string>> {
  const { ServiceAttributes } = await change(() =>
    cloudMapClient().getServiceAttributes({ ServiceId: Id }),
  );
  return ServiceAttributes?.Attributes ?? {};
}

async function setAttributes(
  key: Key,
  wanted: Record<string, string> = {},
): Promise<void> {
  const client = cloudMapClient();
  const current = await readAttributes(key);
  // Cloud Map keeps the attributes that a request leaves out, as with tags.
  await change(() =>
    replaceTags(current, wanted, {
      untag: (keys) =>
        client.deleteServiceAttributes({ ServiceId: key.Id, Attributes: keys }),
      tag: (Attributes) =>
        client.updateServiceAttributes({ ServiceId: key.Id, Attributes }),
    }),
  );
}

/**
 * Sends the whole configuration, because Cloud Map removes the DNS records and
 * the health check that the request leaves out.
 */
async function updateService(
  key: Key,
  patch: object,
  params: CloudMapServiceUpdateParams,
) {
  const live = await describe(key);
  const records = dnsRecords(live);
  const rejected =
    "DnsConfig" in patch &&
    records.length > 0 &&
    rejectDnsChange(
      { DnsRecords: records, RoutingPolicy: live.DnsConfig?.RoutingPolicy },
      params.DnsConfig && {
        ...params.DnsConfig,
        RoutingPolicy:
          params.DnsConfig.RoutingPolicy ?? live.DnsConfig?.RoutingPolicy,
      },
    );
  if (rejected) throw new Error(rejected);
  const unset = unsetSettings(
    patch,
    params,
    {
      Description: live.Description,
      DnsConfig: records.length > 0 ? { DnsRecords: records } : undefined,
      HealthCheckConfig: live.HealthCheckConfig,
    },
    ["Description", "DnsConfig", "HealthCheckConfig"],
  );
  const { Description, DnsConfig, HealthCheckConfig } = params;
  const Service: UpdateServiceInput["Service"] = {
    ...(unset as UpdateServiceInput["Service"]),
    ...("Description" in patch || Description !== undefined
      ? { Description: Description ?? "" }
      : {}),
    ...(DnsConfig && { DnsConfig: { DnsRecords: DnsConfig.DnsRecords } }),
    ...(HealthCheckConfig && {
      HealthCheckConfig: {
        // The path and the threshold that the config leaves out.
        ...(live.HealthCheckConfig?.Type === HealthCheckConfig.Type &&
          live.HealthCheckConfig),
        ...HealthCheckConfig,
      },
    }),
  };
  try {
    return await change(() =>
      cloudMapClient().updateService({ Id: key.Id, Service }),
    );
  } catch (error) {
    throw explainUnsetSettings(error, unset);
  }
}

const types = (config: CloudMapDnsConfig) =>
  config.DnsRecords.map(({ Type }) => Type).sort();

/** Refuses what Cloud Map can change only by making the service again. */
function rejectDnsChange(
  previous: CloudMapDnsConfig | undefined,
  desired: CloudMapDnsConfig | undefined,
): string | undefined {
  const advice =
    "Declare another service with another ID and name, move the instances, then remove this one.";
  if (isUnknownAfterApply(desired)) return undefined;
  if (!previous && !desired) return undefined;
  if (!previous)
    return `Cloud Map can't add DNS records to a service. ${advice}`;
  if (!desired) {
    return `This change would delete the DNS records of all instances of the service. ${advice}`;
  }
  if (removedMember(previous, desired) === "RoutingPolicy") {
    return "Cloud Map keeps the RoutingPolicy of a service. Put it back into your code.";
  }
  if (
    previous.RoutingPolicy !== undefined &&
    previous.RoutingPolicy !== desired.RoutingPolicy &&
    !isUnknownAfterApply(desired.RoutingPolicy)
  ) {
    return `Cloud Map can't change the RoutingPolicy of a service. ${advice}`;
  }
  const records: unknown = desired.DnsRecords;
  if (!Array.isArray(records) || records.some(isUnknownAfterApply)) {
    return undefined;
  }
  return sameValue(types(previous), types(desired))
    ? undefined
    : `Cloud Map can't change the types of the DNS records of a service. ${advice}`;
}

function rejectHealthCheckChange(
  previous: CloudMapHealthCheckConfig | undefined,
  desired: CloudMapHealthCheckConfig | undefined,
): string | undefined {
  // Cloud Map removes a health check that the config no longer has.
  if (!previous || !desired || isUnknownAfterApply(desired)) return undefined;
  if (!isUnknownAfterApply(desired.Type) && desired.Type !== previous.Type) {
    return "Cloud Map can't change the Type of a health check. Remove HealthCheckConfig and deploy, then add the new one and deploy again. The instances have no health check in the meantime.";
  }
  const removed = removedMember(previous, desired, "HealthCheckConfig");
  return (
    removed &&
    `Deploy can't reset ${removed}. Set the value that you want instead of removing it.`
  );
}
