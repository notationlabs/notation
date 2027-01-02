// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateHealthCheckInput,
  GetHealthCheckOutput,
  UpdateHealthCheckInput,
} from "@notation/blueprints-aws-route53";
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
    () => import("@notation/blueprints-aws-route53/health-check"),
  )
).values;

const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const text = (max: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max));

const alarm = v.strictObject({
  Region: v.picklist(values["HealthCheckConfig.AlarmIdentifier.Region"]),
  Name: text(256),
});

type Values = typeof values;

export type AmazonRoute53HealthCheckKey = { Id: string };

export type AmazonRoute53HealthCheckUpdateParams = {
  IPAddress?: string;
  Port?: number;
  ResourcePath?: string;
  FullyQualifiedDomainName?: string;
  SearchString?: string;
  FailureThreshold?: number;
  Inverted?: boolean;
  Disabled?: boolean;
  HealthThreshold?: number;
  ChildHealthChecks?: string[];
  EnableSNI?: boolean;
  Regions?: Values["HealthCheckConfig.Regions"][number][];
  AlarmIdentifier?: v.InferOutput<typeof alarm>;
  InsufficientDataHealthStatus?: Values["HealthCheckConfig.InsufficientDataHealthStatus"][number];
  HealthCheckSourceId?: string;
  Tags?: Tags;
};

export type AmazonRoute53HealthCheckCreateParams = {
  Type: Values["HealthCheckConfig.Type"][number];
  RequestInterval?: 10 | 30;
  MeasureLatency?: boolean;
  RoutingControlArn?: string;
  EndpointType?: Values["HealthCheckConfig.EndpointType"][number];
} & AmazonRoute53HealthCheckUpdateParams;

export type AmazonRoute53HealthCheckSchema = {
  Key: AmazonRoute53HealthCheckKey;
  CreateParams: AmazonRoute53HealthCheckCreateParams;
  UpdateParams: AmazonRoute53HealthCheckUpdateParams;
  ReadResult: {};
};

const amazonRoute53HealthCheck = resource<AmazonRoute53HealthCheckSchema>({
  type: "aws/route53/AmazonRoute53HealthCheck",
  provider: "@notation/aws/resources/route53",
  deletes: false,
  untested: true,
});

const amazonRoute53HealthCheckSchema = amazonRoute53HealthCheck.defineSchema({
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values["HealthCheckConfig.Type"]),
  },
  /** The address to check. Without it, Route 53 looks up the domain name. */
  IPAddress: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[0-9a-f.:]{2,45}$/,
        "Expected an IPv4 address, or an IPv6 address in lower case",
      ),
    ),
  },
  Port: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(1, 65_535),
  },
  /** The path to request, which can have a query string. */
  ResourcePath: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      text(255),
      v.startsWith("/", "Expected a path that starts with /"),
    ),
  },
  /** The name to look up, or to send in the Host header with `IPAddress`. */
  FullyQualifiedDomainName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      text(255),
      v.regex(/^[^A-Z\s]+$/, "Expected a domain name in lower case"),
    ),
  },
  /** The text to find in the first 5,120 bytes of the response. */
  SearchString: {
    propertyType: "param",
    presence: "optional",
    value: text(255),
  },
  /** The seconds between two checks. 10 costs more. */
  RequestInterval: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist([10, 30]),
    default: 30,
  },
  /**
   * The successes or failures in a row that change the status. Route 53 uses 3
   * if it isn't set.
   */
  FailureThreshold: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(1, 10),
  },
  /** Whether CloudWatch gets a graph of the latency. */
  MeasureLatency: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    default: false,
  },
  /** Whether healthy counts as unhealthy, and the other way round. */
  Inverted: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: false,
  },
  /** Stops the checks. Route 53 then takes the endpoint for healthy. */
  Disabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: false,
  },
  /** How many of the `ChildHealthChecks` must be healthy. */
  HealthThreshold: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(0, 256),
  },
  /** The IDs of the checks that a `CALCULATED` check combines. */
  ChildHealthChecks: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.array(text(64)), v.maxLength(255)),
    default: [],
  },
  /** Whether the TLS handshake sends the domain name. */
  EnableSNI: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The regions to check from. Route 53 uses all of them if it isn't set. */
  Regions: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.picklist(values["HealthCheckConfig.Regions"])),
      v.minLength(3, "Expected at least 3 regions"),
    ),
  },
  /** The CloudWatch alarm of a `CLOUDWATCH_METRIC` check. */
  AlarmIdentifier: {
    propertyType: "param",
    presence: "optional",
    value: alarm,
  },
  /** The status while the alarm has too little data. */
  InsufficientDataHealthStatus: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values["HealthCheckConfig.InsufficientDataHealthStatus"]),
  },
  /** The routing control of a `RECOVERY_CONTROL` check. */
  RoutingControlArn: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: text(255),
  },
  /** `PRIVATE` checks an endpoint in a VPC, from `HealthCheckSourceId`. */
  EndpointType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values["HealthCheckConfig.EndpointType"]),
    default: "PUBLIC",
  },
  HealthCheckSourceId: {
    propertyType: "param",
    presence: "optional",
    value: text(64),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: route53Tags,
    default: {},
  },
} as const);

/**
 * The params that an update can change but not clear. The blueprint gives no
 * call that clears them, and an update keeps what its request leaves out.
 */
const KEPT = [
  "IPAddress",
  "Port",
  "SearchString",
  "HealthThreshold",
  "EnableSNI",
  "AlarmIdentifier",
  "InsufficientDataHealthStatus",
  "HealthCheckSourceId",
] as const;

/** The params that an update clears through `ResetElements`. */
const RESETTABLE = [
  "ResourcePath",
  "FullyQualifiedDomainName",
  "Regions",
  "ChildHealthChecks",
] as const;

/**
 * Untested. Replacement is disabled. A check of an endpoint, of other health
 * checks, of a CloudWatch alarm or of a routing control, which DNS records can
 * follow. Route 53 checks which params fit the `Type`.
 *
 * Delete succeeds even if records still use the check, and their routing can
 * then change.
 *
 * Follows the blueprints `aws/route53/health-check` at version 1.1.1 and
 * `aws/route53/tag` at version 1.0.1.
 */
export const AmazonRoute53HealthCheck =
  amazonRoute53HealthCheckSchema.defineOperations({
    // `Id` is in the context once an attempt has made the check.
    create: async (params, context) => {
      const Id =
        typeof context?.Id === "string"
          ? context.Id
          : await createCheck(params);
      await tagCreated("healthcheck", Id, params.Tags, () =>
        amazonRoute53Client().deleteHealthCheck({ HealthCheckId: Id }),
      );
      return { Id };
    },

    // The params that Route 53 can't change are left out, so they can't drift.
    read: async ({ Id }, _context, params) => {
      const { HealthCheck } = await getCheck(Id);
      const live = HealthCheck.HealthCheckConfig;
      return {
        Id,
        IPAddress: live.IPAddress,
        Port: live.Port,
        ResourcePath: live.ResourcePath,
        FullyQualifiedDomainName: live.FullyQualifiedDomainName,
        SearchString: live.SearchString,
        FailureThreshold: live.FailureThreshold,
        Inverted: live.Inverted ?? false,
        Disabled: live.Disabled ?? false,
        HealthThreshold: live.HealthThreshold,
        ChildHealthChecks: inOrderOf(
          live.ChildHealthChecks ?? [],
          params?.ChildHealthChecks,
        ),
        EnableSNI: live.EnableSNI,
        Regions: live.Regions && inOrderOf(live.Regions, params?.Regions),
        AlarmIdentifier: live.AlarmIdentifier,
        InsufficientDataHealthStatus: live.InsufficientDataHealthStatus,
        HealthCheckSourceId: live.HealthCheckSourceId,
        Tags: await readTags("healthcheck", Id),
      };
    },

    update: async ({ Id }, patch, params) => {
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        try {
          await amazonRoute53Client().updateHealthCheck(
            updateRequest(Id, patch, params),
          );
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if ("Tags" in patch) {
        await writeTags("healthcheck", Id, params.Tags ?? {});
      }
    },

    delete: async ({ Id }) => {
      const route53 = amazonRoute53Client();
      try {
        await route53.deleteHealthCheck({ HealthCheckId: Id });
      } catch (error) {
        const known = matchError(error, route53.deleteHealthCheck);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired) => {
      if (!desired) return undefined;
      const removed = KEPT.find(
        (name) => previous[name] !== undefined && desired[name] === undefined,
      );
      if (removed) {
        return `Route 53 can change ${removed} of a health check, but not remove it. Set ${removed} again, or declare another health check with its own ID.`;
      }
      if (previous.IPAddress === undefined && desired.IPAddress !== undefined) {
        return "Route 53 can't add an IPAddress to a health check that was created without one. Remove IPAddress, or declare another health check with its own ID.";
      }
      return undefined;
    },
  });

export type AmazonRoute53HealthCheckInstance = InstanceType<
  typeof AmazonRoute53HealthCheck
>;

/**
 * Returns `live` in the order of `wanted` if both have the same entries, so
 * that the order doesn't count as a change.
 */
function inOrderOf<T extends string>(live: T[], wanted: T[] | undefined): T[] {
  const same =
    Array.isArray(wanted) &&
    wanted.length === live.length &&
    wanted.every((entry) => live.includes(entry)) &&
    live.every((entry) => wanted.includes(entry));
  return same ? wanted : live;
}

async function createCheck(
  params: AmazonRoute53HealthCheckCreateParams,
): Promise<string> {
  const route53 = amazonRoute53Client();
  const { Tags: _tags, ChildHealthChecks, ...config } = params;
  try {
    const { HealthCheck } = await route53.createHealthCheck({
      // With a new reference, Route 53 never returns an existing check, except
      // when the SDK sends this request again after a lost answer.
      CallerReference: randomUUID(),
      // The client has a type for each `Type`, which one object can't match.
      HealthCheckConfig: {
        ...config,
        ...(ChildHealthChecks?.length && { ChildHealthChecks }),
      } as CreateHealthCheckInput["HealthCheckConfig"],
    });
    if (!HealthCheck.Id) {
      throw new ResourceCreationUnknownError(
        "Create did not return Id. Check Route 53 before retrying.",
      );
    }
    return HealthCheck.Id;
  } catch (error) {
    if (ResourceCreationUnknownError.is(error)) throw error;
    const known = matchError(error, route53.createHealthCheck);
    // Never report a check as existing, because deploy would take it over.
    if (known?.kind === "already exists") throw error;
    throw mapToStandardCreateError(error, { known });
  }
}

/** Route 53 keeps the settings that the request leaves out. */
function updateRequest(
  HealthCheckId: string,
  patch: AmazonRoute53HealthCheckUpdateParams,
  params: AmazonRoute53HealthCheckUpdateParams,
): UpdateHealthCheckInput {
  const { Tags: _tags, ChildHealthChecks, ...changed } = patch;
  const reset = RESETTABLE.filter(
    (name) =>
      name in patch &&
      (params[name] === undefined || params[name]?.length === 0),
  );
  return {
    ...changed,
    HealthCheckId,
    ...("FailureThreshold" in patch && {
      FailureThreshold: params.FailureThreshold ?? 3,
    }),
    ...(ChildHealthChecks?.length && { ChildHealthChecks }),
    // A check without an address needs its name in each update.
    FullyQualifiedDomainName: params.FullyQualifiedDomainName,
    ResetElements: reset.length > 0 ? reset : undefined,
  };
}

async function getCheck(Id: string): Promise<GetHealthCheckOutput> {
  const route53 = amazonRoute53Client();
  try {
    return await route53.getHealthCheck({ HealthCheckId: Id });
  } catch (error) {
    const known = matchError(error, route53.getHealthCheck);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(
        "AmazonRoute53HealthCheck was not found",
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}
