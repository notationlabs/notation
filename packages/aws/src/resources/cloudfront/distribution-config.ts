import * as v from "valibot";
import type {
  CreateDistributionWithTagsInput,
  GetDistributionOutput,
} from "@notation/blueprints-aws-cloudfront";
import { containsUnknownAfterApply } from "@notation/resource";
import { canonical, inFormOf } from "src/resources/utils/live-form";
import { optionalPackage } from "src/resources/utils/optional-package";

// The settings of a distribution as config gives them, and their translation
// to and from CloudFront's form. CloudFront writes a list as its entries and
// their number, and needs nearly every setting on an update. Config has plain
// lists, and can leave out what has a default.

const values = (
  await optionalPackage(
    "cloudfront",
    () => import("@notation/blueprints-aws-cloudfront/distribution"),
  )
).values;

export type DistributionInput =
  CreateDistributionWithTagsInput["DistributionConfigWithTags"]["DistributionConfig"];
export type DistributionOutput =
  GetDistributionOutput["Distribution"]["DistributionConfig"];

const text = v.pipe(v.string(), v.minLength(1));
const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const positive = v.pipe(v.number(), v.integer(), v.minValue(1));
const oneOrMore = <T extends v.GenericSchema>(entry: T) =>
  v.pipe(v.array(entry), v.minLength(1));
/** CloudFront keeps the values of this list once each. */
const oneOfEach = <const T extends readonly string[]>(options: T) =>
  v.pipe(
    v.array(v.picklist(options)),
    v.minLength(1),
    v.check(
      (entries) => new Set(entries).size === entries.length,
      "Expected each value once",
    ),
  );
const uniqueBy = <K extends string, T extends Record<K, unknown>>(
  name: K,
  entry: v.GenericSchema<T>,
) =>
  v.pipe(
    v.array(entry),
    v.check(
      (entries) =>
        new Set(entries.map((each) => each[name])).size === entries.length,
      `Expected a different ${name} for each entry`,
    ),
  );

// Lowercase only, because the blueprint doesn't say how CloudFront returns
// other names.
const hostName = v.pipe(
  v.string(),
  v.maxLength(253),
  v.regex(
    /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9])?$/,
    "Expected a domain name in lowercase, without https://",
  ),
);

const httpVersions =
  values["Origins.Items[].CustomOriginConfig.OriginHttpVersion"];

const origin = v.pipe(
  v.strictObject({
    /** The name that cache behaviors and origin groups use. */
    Id: text,
    DomainName: hostName,
    /** A path that goes before the one of each request, such as `/v2`. */
    OriginPath: v.optional(
      v.pipe(
        v.string(),
        v.regex(
          /^$|^\/.*[^/]$/,
          "Expected a path that starts with / and doesn't end with one",
        ),
      ),
    ),
    /** For a bucket. Leave out the identity if you use access control. */
    S3OriginConfig: v.optional(
      v.strictObject({
        OriginAccessIdentity: v.optional(v.string()),
        OriginReadTimeout: v.optional(positive),
      }),
    ),
    /** For a web server, a load balancer or a bucket that is a website. */
    CustomOriginConfig: v.optional(
      v.strictObject({
        HTTPPort: wholeNumber(1, 65_535),
        HTTPSPort: wholeNumber(1, 65_535),
        OriginProtocolPolicy: v.picklist(
          values["Origins.Items[].CustomOriginConfig.OriginProtocolPolicy"],
        ),
        OriginSslProtocols: v.optional(
          oneOfEach(
            values[
              "Origins.Items[].CustomOriginConfig.OriginSslProtocols.Items"
            ],
          ),
        ),
        OriginReadTimeout: v.optional(wholeNumber(1, 180)),
        OriginKeepaliveTimeout: v.optional(positive),
        IpAddressType: v.optional(
          v.picklist(
            values["Origins.Items[].CustomOriginConfig.IpAddressType"],
          ),
        ),
        OriginMtlsConfig: v.optional(
          v.strictObject({ ClientCertificateArn: text }),
        ),
        OriginHttpVersion: v.optional(v.picklist(httpVersions)),
      }),
    ),
    /** For a private origin in a VPC of this account. */
    VpcOriginConfig: v.optional(
      v.strictObject({
        VpcOriginId: text,
        OriginReadTimeout: positive,
        OriginKeepaliveTimeout: positive,
        OriginHttpVersion: v.optional(
          v.picklist(
            values["Origins.Items[].VpcOriginConfig.OriginHttpVersion"],
          ),
        ),
      }),
    ),
    ConnectionAttempts: v.optional(wholeNumber(1, 3)),
    ConnectionTimeout: v.optional(wholeNumber(1, 10)),
    ResponseCompletionTimeout: v.optional(positive),
    OriginShield: v.optional(
      v.strictObject({
        Enabled: v.boolean(),
        OriginShieldRegion: v.optional(
          v.pipe(
            v.string(),
            v.regex(/^([a-z]+-){2,3}\d+$/, "Expected a region"),
          ),
        ),
      }),
    ),
    OriginAccessControlId: v.optional(v.string()),
  }),
  v.check(
    (entry) =>
      [
        entry.S3OriginConfig,
        entry.CustomOriginConfig,
        entry.VpcOriginConfig,
      ].filter((config) => config !== undefined).length === 1,
    "Expected one of S3OriginConfig, CustomOriginConfig and VpcOriginConfig",
  ),
);
export type Origin = v.InferOutput<typeof origin>;
export const originsValue = v.pipe(uniqueBy("Id", origin), v.minLength(1));

const originGroup = v.strictObject({
  Id: text,
  FailoverCriteria: v.strictObject({
    /** The status codes of the first origin that lead to the second one. */
    StatusCodes: oneOrMore(wholeNumber(400, 599)),
  }),
  /** The first origin, and then the one that takes over. */
  Members: v.pipe(v.array(v.strictObject({ OriginId: text })), v.length(2)),
  SelectionCriteria: v.optional(
    v.picklist(values["OriginGroups.Items[].SelectionCriteria"]),
  ),
});
type OriginGroup = v.InferOutput<typeof originGroup>;
export const originGroupsValue = uniqueBy("Id", originGroup);

const methods = values["DefaultCacheBehavior.AllowedMethods.Items"];
const behavior = {
  /** The `Id` of an origin or an origin group. */
  TargetOriginId: text,
  ViewerProtocolPolicy: v.picklist(
    values["DefaultCacheBehavior.ViewerProtocolPolicy"],
  ),
  CachePolicyId: text,
  OriginRequestPolicyId: v.optional(text),
  ResponseHeadersPolicyId: v.optional(text),
  AllowedMethods: v.optional(oneOfEach(methods)),
  /** In CloudFront's API, this is a part of `AllowedMethods`. */
  CachedMethods: v.optional(oneOfEach(methods)),
  Compress: v.optional(v.boolean()),
  /** The key groups whose signatures a request needs. */
  TrustedKeyGroups: v.optional(v.array(text)),
  TrustedSigners: v.optional(
    v.array(
      v.pipe(
        v.string(),
        v.regex(/^\d{12}$/, "Expected an account ID of 12 digits"),
      ),
    ),
  ),
  FunctionAssociations: v.optional(
    uniqueBy(
      "EventType",
      v.strictObject({
        EventType: v.picklist(["viewer-request", "viewer-response"]),
        FunctionARN: text,
      }),
    ),
  ),
  /** Lambda@Edge functions. The ARN must name a version. */
  LambdaFunctionAssociations: v.optional(
    uniqueBy(
      "EventType",
      v.strictObject({
        EventType: v.picklist(
          values[
            "DefaultCacheBehavior.LambdaFunctionAssociations.Items[].EventType"
          ],
        ),
        LambdaFunctionARN: text,
        IncludeBody: v.optional(v.boolean()),
      }),
    ),
  ),
  RealtimeLogConfigArn: v.optional(text),
  GrpcConfig: v.optional(v.strictObject({ Enabled: v.boolean() })),
  SmoothStreaming: v.optional(v.boolean()),
  FieldLevelEncryptionId: v.optional(v.string()),
};

export const defaultCacheBehaviorValue = v.strictObject(behavior);
type Behavior = v.InferOutput<typeof defaultCacheBehaviorValue>;

const cacheBehavior = v.strictObject({ PathPattern: text, ...behavior });
type CacheBehavior = v.InferOutput<typeof cacheBehavior>;
export const cacheBehaviorsValue = uniqueBy("PathPattern", cacheBehavior);

const errorResponse = v.strictObject({
  ErrorCode: wholeNumber(400, 599),
  /** How many seconds CloudFront keeps the error before it asks again. */
  ErrorCachingMinTTL: v.pipe(v.number(), v.integer(), v.minValue(0)),
  /** The page to answer with, such as `/404.html`. */
  ResponsePagePath: v.optional(v.string()),
  /** The status to answer with, such as `"200"`. */
  ResponseCode: v.optional(v.string()),
});
type ErrorResponse = v.InferOutput<typeof errorResponse>;
export const customErrorResponsesValue = uniqueBy("ErrorCode", errorResponse);

export const loggingValue = v.strictObject({
  Enabled: v.boolean(),
  /** The domain name of the bucket, such as `logs.s3.amazonaws.com`. */
  Bucket: v.optional(v.string()),
  Prefix: v.optional(v.string()),
  IncludeCookies: v.optional(v.boolean()),
});

const tls = {
  SSLSupportMethod: v.picklist(values["ViewerCertificate.SSLSupportMethod"]),
  MinimumProtocolVersion: v.picklist(
    values["ViewerCertificate.MinimumProtocolVersion"],
  ),
};
export const viewerCertificateValue = v.union([
  v.strictObject({ CloudFrontDefaultCertificate: v.literal(true) }),
  v.strictObject({
    ACMCertificateArn: v.pipe(
      v.string(),
      v.regex(
        /^arn:[^:]+:acm:us-east-1:\d{12}:certificate\/.+$/,
        "Expected the ARN of an ACM certificate in us-east-1",
      ),
    ),
    ...tls,
  }),
  v.strictObject({
    IAMCertificateId: v.pipe(text, v.maxLength(32)),
    ...tls,
  }),
]);

const countries = oneOrMore(
  v.pipe(
    v.string(),
    v.regex(/^[A-Z]{2}$/, "Expected a country code of two capital letters"),
  ),
);
export const restrictionsValue = v.strictObject({
  GeoRestriction: v.variant("RestrictionType", [
    v.strictObject({ RestrictionType: v.literal("none") }),
    v.strictObject({
      RestrictionType: v.picklist(["whitelist", "blacklist"]),
      Items: countries,
    }),
  ]),
});

export const aliasesValue = v.pipe(
  v.array(
    v.pipe(
      v.string(),
      v.maxLength(253),
      v.regex(
        /^(\*\.)?([a-z0-9_-]{1,63}\.)+[a-z0-9-]{2,63}$/,
        "Expected a domain name in lowercase, such as www.example.com or *.example.com",
      ),
    ),
  ),
  v.check(
    (names) => new Set(names).size === names.length,
    "Expected each name once",
  ),
);

export const httpVersionValue = v.picklist(values.HttpVersion);
export const priceClassValue = v.picklist([
  "PriceClass_100",
  "PriceClass_200",
  "PriceClass_All",
]);

/** The settings that a read returns in the form of config. */
export type Settings = {
  Enabled: boolean;
  Origins: Origin[];
  DefaultCacheBehavior: Behavior;
  CacheBehaviors?: CacheBehavior[];
  OriginGroups?: OriginGroup[];
  CustomErrorResponses?: ErrorResponse[];
  Aliases?: string[];
  ViewerCertificate?: v.InferOutput<typeof viewerCertificateValue>;
  DefaultRootObject?: string;
  Comment?: string;
  PriceClass?: v.InferOutput<typeof priceClassValue>;
  HttpVersion?: v.InferOutput<typeof httpVersionValue>;
  IsIPV6Enabled?: boolean;
  Logging?: v.InferOutput<typeof loggingValue>;
  Restrictions?: v.InferOutput<typeof restrictionsValue>;
};

export type HeaderEntry = { HeaderName: string; HeaderValue: string };

/** Entries and their number. CloudFront takes no empty `Items`. */
const list = <const T>(
  entries: readonly T[] | undefined,
): { Quantity: number; Items?: T[] } =>
  entries?.length
    ? { Quantity: entries.length, Items: [...entries] }
    : { Quantity: 0 };
const filled = <const T>(entries: readonly T[]) => ({
  Quantity: entries.length,
  Items: [...entries],
});

/**
 * Returns the settings in CloudFront's form, with every default, because an
 * update needs the settings that config leaves out too. `headersOf` returns the
 * custom headers of an origin.
 */
export function toCloudFront(
  settings: Settings,
  headersOf: (originId: string) => HeaderEntry[],
) {
  return {
    Enabled: settings.Enabled,
    Comment: settings.Comment ?? "",
    DefaultRootObject: settings.DefaultRootObject ?? "",
    PriceClass: settings.PriceClass ?? "PriceClass_All",
    HttpVersion: settings.HttpVersion ?? "http2",
    IsIPV6Enabled: settings.IsIPV6Enabled ?? true,
    Aliases: list(settings.Aliases),
    Origins: filled(
      settings.Origins.map((entry) => toOrigin(entry, headersOf(entry.Id))),
    ),
    OriginGroups: list(
      settings.OriginGroups?.map((group) => ({
        Id: group.Id,
        FailoverCriteria: {
          StatusCodes: filled(group.FailoverCriteria.StatusCodes),
        },
        Members: filled(group.Members),
        SelectionCriteria: group.SelectionCriteria ?? ("default" as const),
      })),
    ),
    DefaultCacheBehavior: toBehavior(settings.DefaultCacheBehavior),
    CacheBehaviors: list(
      settings.CacheBehaviors?.map((entry) => ({
        PathPattern: entry.PathPattern,
        ...toBehavior(entry),
      })),
    ),
    CustomErrorResponses: list(
      settings.CustomErrorResponses?.map((entry) => ({
        ErrorCode: entry.ErrorCode,
        ErrorCachingMinTTL: entry.ErrorCachingMinTTL,
        ResponsePagePath: entry.ResponsePagePath ?? "",
        ResponseCode: entry.ResponseCode ?? "",
      })),
    ),
    Logging: {
      Enabled: settings.Logging?.Enabled ?? false,
      IncludeCookies: settings.Logging?.IncludeCookies ?? false,
      Bucket: settings.Logging?.Bucket ?? "",
      Prefix: settings.Logging?.Prefix ?? "",
    },
    ViewerCertificate: settings.ViewerCertificate ?? {
      CloudFrontDefaultCertificate: true,
    },
    Restrictions: { GeoRestriction: toGeoRestriction(settings.Restrictions) },
  } satisfies Partial<DistributionInput>;
}

const toOrigin = (entry: Origin, headers: HeaderEntry[]) => ({
  Id: entry.Id,
  DomainName: entry.DomainName,
  OriginPath: entry.OriginPath ?? "",
  CustomHeaders: list(headers),
  S3OriginConfig: entry.S3OriginConfig && {
    OriginAccessIdentity: entry.S3OriginConfig.OriginAccessIdentity ?? "",
    OriginReadTimeout: entry.S3OriginConfig.OriginReadTimeout ?? 30,
  },
  CustomOriginConfig: entry.CustomOriginConfig && {
    ...entry.CustomOriginConfig,
    OriginSslProtocols: filled(
      entry.CustomOriginConfig.OriginSslProtocols ?? [
        "TLSv1",
        "TLSv1.1",
        "TLSv1.2",
      ],
    ),
    OriginReadTimeout: entry.CustomOriginConfig.OriginReadTimeout ?? 30,
    OriginKeepaliveTimeout:
      entry.CustomOriginConfig.OriginKeepaliveTimeout ?? 5,
  },
  VpcOriginConfig: entry.VpcOriginConfig,
  ConnectionAttempts: entry.ConnectionAttempts ?? 3,
  ConnectionTimeout: entry.ConnectionTimeout ?? 10,
  ResponseCompletionTimeout: entry.ResponseCompletionTimeout,
  OriginShield: entry.OriginShield ?? { Enabled: false },
  OriginAccessControlId: entry.OriginAccessControlId ?? "",
});

const toBehavior = (entry: Behavior) => ({
  TargetOriginId: entry.TargetOriginId,
  ViewerProtocolPolicy: entry.ViewerProtocolPolicy,
  CachePolicyId: entry.CachePolicyId,
  OriginRequestPolicyId: entry.OriginRequestPolicyId,
  ResponseHeadersPolicyId: entry.ResponseHeadersPolicyId,
  AllowedMethods: {
    ...filled(entry.AllowedMethods ?? ["GET", "HEAD"]),
    CachedMethods: filled(entry.CachedMethods ?? ["GET", "HEAD"]),
  },
  Compress: entry.Compress ?? false,
  TrustedKeyGroups: trusted(entry.TrustedKeyGroups),
  TrustedSigners: trusted(entry.TrustedSigners),
  FunctionAssociations: list(entry.FunctionAssociations),
  LambdaFunctionAssociations: list(
    entry.LambdaFunctionAssociations?.map((association) => ({
      ...association,
      IncludeBody: association.IncludeBody ?? false,
    })),
  ),
  RealtimeLogConfigArn: entry.RealtimeLogConfigArn,
  GrpcConfig: entry.GrpcConfig ?? { Enabled: false },
  SmoothStreaming: entry.SmoothStreaming ?? false,
  FieldLevelEncryptionId: entry.FieldLevelEncryptionId ?? "",
});

const trusted = (names: string[] | undefined) => ({
  Enabled: Boolean(names?.length),
  ...list(names),
});

const toGeoRestriction = (restrictions: Settings["Restrictions"]) => {
  const geo = restrictions?.GeoRestriction;
  return geo === undefined || geo.RestrictionType === "none"
    ? { RestrictionType: "none" as const, Quantity: 0 }
    : { RestrictionType: geo.RestrictionType, ...filled(geo.Items) };
};

/**
 * Returns CloudFront's settings in the form of config, with every default. It
 * leaves out the settings that config can't set, and the custom headers.
 */
function fromCloudFront(live: Partial<DistributionOutput>) {
  return {
    Enabled: live.Enabled,
    Comment: live.Comment,
    DefaultRootObject: live.DefaultRootObject,
    PriceClass: live.PriceClass,
    HttpVersion: live.HttpVersion,
    IsIPV6Enabled: live.IsIPV6Enabled,
    Aliases: live.Aliases?.Items ?? [],
    Origins: (live.Origins?.Items ?? []).map(fromOrigin),
    OriginGroups: (live.OriginGroups?.Items ?? []).map((group) => ({
      Id: group.Id,
      FailoverCriteria: {
        StatusCodes: group.FailoverCriteria.StatusCodes.Items,
      },
      Members: group.Members.Items.map(({ OriginId }) => ({ OriginId })),
      SelectionCriteria: group.SelectionCriteria ?? "default",
    })),
    DefaultCacheBehavior:
      live.DefaultCacheBehavior && fromBehavior(live.DefaultCacheBehavior),
    CacheBehaviors: (live.CacheBehaviors?.Items ?? []).map((entry) => ({
      PathPattern: entry.PathPattern,
      ...fromBehavior(entry),
    })),
    CustomErrorResponses: (live.CustomErrorResponses?.Items ?? []).map(
      (entry) => ({
        ErrorCode: entry.ErrorCode,
        ErrorCachingMinTTL: entry.ErrorCachingMinTTL,
        ResponsePagePath: entry.ResponsePagePath ?? "",
        ResponseCode: entry.ResponseCode ?? "",
      }),
    ),
    Logging: {
      Enabled: live.Logging?.Enabled ?? false,
      IncludeCookies: live.Logging?.IncludeCookies ?? false,
      Bucket: live.Logging?.Bucket ?? "",
      Prefix: live.Logging?.Prefix ?? "",
    },
    ViewerCertificate: fromCertificate(live.ViewerCertificate),
    Restrictions: {
      GeoRestriction: {
        RestrictionType:
          live.Restrictions?.GeoRestriction.RestrictionType ?? "none",
        Items: live.Restrictions?.GeoRestriction.Items?.length
          ? live.Restrictions.GeoRestriction.Items
          : undefined,
      },
    },
  };
}

type LiveOrigin = DistributionOutput["Origins"]["Items"][number];
type LiveBehavior = Omit<
  NonNullable<
    NonNullable<DistributionOutput["CacheBehaviors"]>["Items"]
  >[number],
  "PathPattern"
>;

const fromOrigin = (entry: LiveOrigin) => {
  const s3 = entry.S3OriginConfig;
  const custom = entry.CustomOriginConfig;
  const vpc = entry.VpcOriginConfig;
  return {
    Id: entry.Id,
    DomainName: entry.DomainName,
    OriginPath: entry.OriginPath ?? "",
    S3OriginConfig: s3 && {
      OriginAccessIdentity: s3.OriginAccessIdentity,
      OriginReadTimeout: s3.OriginReadTimeout ?? 30,
    },
    CustomOriginConfig: custom && {
      HTTPPort: custom.HTTPPort,
      HTTPSPort: custom.HTTPSPort,
      OriginProtocolPolicy: custom.OriginProtocolPolicy,
      OriginSslProtocols: custom.OriginSslProtocols?.Items ?? [],
      OriginReadTimeout: custom.OriginReadTimeout,
      OriginKeepaliveTimeout: custom.OriginKeepaliveTimeout,
      IpAddressType: custom.IpAddressType,
      OriginMtlsConfig: custom.OriginMtlsConfig && {
        ClientCertificateArn: custom.OriginMtlsConfig.ClientCertificateArn,
      },
      OriginHttpVersion: custom.OriginHttpVersion,
    },
    VpcOriginConfig: vpc && {
      VpcOriginId: vpc.VpcOriginId,
      OriginReadTimeout: vpc.OriginReadTimeout,
      OriginKeepaliveTimeout: vpc.OriginKeepaliveTimeout,
      OriginHttpVersion: vpc.OriginHttpVersion,
    },
    ConnectionAttempts: entry.ConnectionAttempts ?? 3,
    ConnectionTimeout: entry.ConnectionTimeout ?? 10,
    ResponseCompletionTimeout: entry.ResponseCompletionTimeout,
    OriginShield: {
      Enabled: entry.OriginShield?.Enabled ?? false,
      OriginShieldRegion: entry.OriginShield?.OriginShieldRegion,
    },
    OriginAccessControlId: entry.OriginAccessControlId ?? "",
  };
};

const fromBehavior = (entry: LiveBehavior) => ({
  TargetOriginId: entry.TargetOriginId,
  ViewerProtocolPolicy: entry.ViewerProtocolPolicy,
  CachePolicyId: entry.CachePolicyId,
  OriginRequestPolicyId: entry.OriginRequestPolicyId,
  ResponseHeadersPolicyId: entry.ResponseHeadersPolicyId,
  AllowedMethods: entry.AllowedMethods?.Items ?? ["GET", "HEAD"],
  CachedMethods: entry.AllowedMethods?.CachedMethods?.Items ?? ["GET", "HEAD"],
  Compress: entry.Compress ?? false,
  TrustedKeyGroups: entry.TrustedKeyGroups?.Items ?? [],
  TrustedSigners: entry.TrustedSigners?.Items ?? [],
  FunctionAssociations: (entry.FunctionAssociations?.Items ?? []).map(
    ({ EventType, FunctionARN }) => ({ EventType, FunctionARN }),
  ),
  LambdaFunctionAssociations: (
    entry.LambdaFunctionAssociations?.Items ?? []
  ).map((association) => ({
    EventType: association.EventType,
    LambdaFunctionARN: association.LambdaFunctionARN,
    IncludeBody: association.IncludeBody ?? false,
  })),
  RealtimeLogConfigArn: entry.RealtimeLogConfigArn,
  GrpcConfig: { Enabled: entry.GrpcConfig?.Enabled ?? false },
  SmoothStreaming: entry.SmoothStreaming ?? false,
  FieldLevelEncryptionId: entry.FieldLevelEncryptionId ?? "",
});

const fromCertificate = (
  live: DistributionOutput["ViewerCertificate"] | undefined,
) => {
  const { SSLSupportMethod, MinimumProtocolVersion } = live ?? {};
  if (live?.ACMCertificateArn) {
    return {
      ACMCertificateArn: live.ACMCertificateArn,
      SSLSupportMethod,
      MinimumProtocolVersion,
    };
  }
  if (live?.IAMCertificateId) {
    return {
      IAMCertificateId: live.IAMCertificateId,
      SSLSupportMethod,
      MinimumProtocolVersion,
    };
  }
  return { CloudFrontDefaultCertificate: true };
};

// CloudFront uses the first behavior whose pattern matches, and the first
// member of an origin group is its main origin. It returns other lists in an
// order of its own.
const ordered = new Set(["CacheBehaviors", "Members"]);

/** Returns the live settings in the form that `params` gives them. */
export function readSettings(
  live: DistributionOutput,
  params: Partial<Settings> | undefined,
): Settings {
  const all = canonical(fromCloudFront(live), ordered) as Settings;
  // Deploy can't compare a value that it doesn't know yet.
  const config: Partial<Settings> = Object.fromEntries(
    Object.entries(params ?? {}).filter(
      ([, value]) => value != null && !containsUnknownAfterApply(value),
    ),
  );
  const { Enabled, Origins, DefaultCacheBehavior } = all;
  const sent = toCloudFront(
    { Enabled, Origins, DefaultCacheBehavior, ...config },
    () => [],
  );
  const full = canonical(
    fromCloudFront(sent as DistributionOutput),
    ordered,
  ) as Settings;
  return Object.fromEntries(
    (Object.keys(all) as (keyof Settings)[]).map((name) => {
      const value = inFormOf(
        config[name],
        full[name],
        all[name],
        ordered,
        name,
      );
      // Without a value in config, a default is returned as the schema has it.
      return [name, value ?? all[name]];
    }),
  ) as Settings;
}
