// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import {
  isCredentialMarker,
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { recordSecretValue } from "@notation/utils";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { cloudFrontClient } from "./client";
import {
  aliasesValue,
  cacheBehaviorsValue,
  customErrorResponsesValue,
  defaultCacheBehaviorValue,
  httpVersionValue,
  loggingValue,
  originGroupsValue,
  originsValue,
  priceClassValue,
  readSettings,
  restrictionsValue,
  toCloudFront,
  viewerCertificateValue,
  type DistributionOutput,
  type HeaderEntry,
  type Settings,
} from "./distribution-config";

const UNDECLARED = "[undeclared]";

/** The custom headers of each origin, by the origin's ID and by name. */
type OriginCustomHeaders = Record<string, Record<string, string>>;

// The validator refuses every text but the one that a read returns. Deploy
// doesn't apply it to a credential.
const headersOfOrigin = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(/^[\w!#$%&'*+.^`|~-]+$/, "Expected the name of an HTTP header"),
    ),
    v.custom<string>(
      (value) => value === UNDECLARED,
      "Expected a credential, such as `secret.credentials.value`. The value of a header can be a secret, so config can't hold it as text",
    ),
  ),
  v.minEntries(1),
  v.check((headers) => {
    const names = Object.keys(headers).map((name) => name.toLowerCase());
    return new Set(names).size === names.length;
  }, "Expected each header once, in upper or lower case"),
);

export type CloudFrontDistributionKey = { Id: string };

export type CloudFrontDistributionCreateParams = Settings & {
  OriginCustomHeaders?: OriginCustomHeaders;
  WebACLId?: string;
  Tags?: Tags;
};

export type CloudFrontDistributionSchema = {
  Key: CloudFrontDistributionKey;
  CreateParams: CloudFrontDistributionCreateParams;
  UpdateParams: CloudFrontDistributionCreateParams;
  ReadResult: { ARN: string; DomainName: string };
};

// It sets no `blocksDeleteOf`. Replacing a cache policy or a certificate would
// then delete the distribution first, which takes the site down.
const cloudFrontDistribution = resource<CloudFrontDistributionSchema>({
  type: "aws/cloudfront/CloudFrontDistribution",
  provider: "@notation/aws/resources/cloudfront",
  deletes: "CloudFront domain name of the distribution, and its cache",
  untested: true,
});

const cloudFrontDistributionSchema = cloudFrontDistribution.defineSchema({
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The name that CloudFront gives it, such as `d111111abcdef8.cloudfront.net`. */
  DomainName: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** Whether the distribution answers requests. */
  Enabled: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /** The servers and buckets that CloudFront gets the content from. */
  Origins: {
    propertyType: "param",
    presence: "required",
    value: originsValue,
  },
  /**
   * The headers that CloudFront adds to its requests to an origin, by the `Id`
   * of the origin and the name of the header. Each value must be a credential.
   */
  OriginCustomHeaders: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), headersOfOrigin),
    default: {},
  },
  /** Pairs of origins, where the second takes over from a failing first one. */
  OriginGroups: {
    propertyType: "param",
    presence: "optional",
    value: originGroupsValue,
    default: [],
  },
  /** How CloudFront answers the requests that match no `CacheBehaviors`. */
  DefaultCacheBehavior: {
    propertyType: "param",
    presence: "required",
    value: defaultCacheBehaviorValue,
  },
  /** Rules by path. CloudFront uses the first one that matches. */
  CacheBehaviors: {
    propertyType: "param",
    presence: "optional",
    value: cacheBehaviorsValue,
    default: [],
  },
  CustomErrorResponses: {
    propertyType: "param",
    presence: "optional",
    value: customErrorResponsesValue,
    default: [],
  },
  /** Your own domain names. They need a `ViewerCertificate` that covers them. */
  Aliases: {
    propertyType: "param",
    presence: "optional",
    value: aliasesValue,
    default: [],
  },
  ViewerCertificate: {
    propertyType: "param",
    presence: "optional",
    value: viewerCertificateValue,
    default: { CloudFrontDefaultCertificate: true },
  },
  /** The object to return for `/`, such as `index.html`. */
  DefaultRootObject: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
    default: "",
  },
  Comment: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(128)),
    default: "",
  },
  PriceClass: {
    propertyType: "param",
    presence: "optional",
    value: priceClassValue,
    default: "PriceClass_All",
  },
  HttpVersion: {
    propertyType: "param",
    presence: "optional",
    value: httpVersionValue,
    default: "http2",
  },
  IsIPV6Enabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: true,
  },
  /** Standard access logs in an S3 bucket. */
  Logging: {
    propertyType: "param",
    presence: "optional",
    value: loggingValue,
    default: { Enabled: false, Bucket: "", Prefix: "", IncludeCookies: false },
  },
  Restrictions: {
    propertyType: "param",
    presence: "optional",
    value: restrictionsValue,
    default: { GeoRestriction: { RestrictionType: "none" } },
  },
  /**
   * The ARN of an AWS WAF web ACL with the scope `CLOUDFRONT`. Without it,
   * deploy leaves a web ACL that someone else attached as it is.
   */
  WebACLId: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^(arn:[^:]+:wafv2:us-east-1:\d{12}:global\/webacl\/.+|[A-Za-z0-9-]{1,128})$/,
        "Expected the ARN of a web ACL with the scope CLOUDFRONT",
      ),
    ),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * Untested. Replacement is disabled. A standard CloudFront distribution. Create
 * always makes another one, and doesn't wait until all edge locations have it.
 * An update waits for them. Delete first disables the distribution, then waits
 * until all edge locations have stopped it, which takes some minutes.
 *
 * An update keeps the settings that the resource doesn't manage, such as the
 * continuous deployment policy.
 *
 * Follows the blueprint `aws/cloudfront/distribution` at version 2.0.0.
 */
export const CloudFrontDistribution = refuseCredentials(
  cloudFrontDistributionSchema.defineOperations({
    create: async (params) => {
      assertHeaderOrigins(params);
      const cloudFront = cloudFrontClient();
      const headers = params.OriginCustomHeaders ?? {};
      try {
        const { Distribution } = await cloudFront.createDistributionWithTags({
          DistributionConfigWithTags: {
            DistributionConfig: {
              ...toCloudFront(params, (id) =>
                Object.entries(headers[id] ?? {}).map(
                  ([HeaderName, HeaderValue]) => ({ HeaderName, HeaderValue }),
                ),
              ),
              WebACLId: params.WebACLId ?? "",
              // The SDK sends the request again when an answer is lost. With
              // the same reference, CloudFront returns the same distribution.
              CallerReference: randomUUID(),
            },
            Tags: { Items: tagList(params.Tags, "Key", "Value") ?? [] },
          },
        });
        if (!Distribution?.Id) {
          throw new ResourceCreationUnknownError(
            "Create did not return Id. Check CloudFront before retrying.",
          );
        }
        return { Id: Distribution.Id };
      } catch (error) {
        if (ResourceCreationUnknownError.is(error)) throw error;
        const known = matchError(error, cloudFront.createDistributionWithTags);
        const notReady = prerequisiteNotReady(known?.code, params, error);
        if (notReady) throw notReady;
        // Another distribution has the alias, and deploy must not take it over.
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ Id }, _context, params) => {
      const { Distribution } = await getDistribution(Id);
      const live = Distribution.DistributionConfig;
      return {
        Id,
        ARN: Distribution.ARN,
        DomainName: Distribution.DomainName,
        ...readSettings(live, params),
        OriginCustomHeaders: readHeaders(live, params?.OriginCustomHeaders),
        // Without it in config, someone else can attach a web ACL.
        ...(params?.WebACLId !== undefined && { WebACLId: live.WebACLId }),
        Tags: await readTags(Distribution.ARN),
      };
    },

    // `updated` is in the context once an attempt has sent the settings.
    update: async ({ Id }, patch, params, state, context) =>
      keepContext(context, async () => {
        if (!context?.updated) {
          assertHeaderOrigins(params);
          if ("Tags" in patch) await writeTags(Id, params.Tags ?? {});
          const removesWebAcl =
            "WebACLId" in patch && params.WebACLId === undefined;
          if (removesWebAcl) await detachWebAcl(Id, state.WebACLId, context);
          const changed = Object.keys(patch).filter(
            (name) =>
              name !== "Tags" && !(name === "WebACLId" && removesWebAcl),
          );
          if (changed.length > 0) await sendSettings(Id, params, context);
          else if (!removesWebAcl) return;
        }
        // Until then, viewers can still get answers by the old settings, which
        // can need an origin that the same deploy deletes next.
        const { Distribution } = await getDistribution(Id);
        if (Distribution.Status !== "Deployed") {
          throw waiting("CloudFront to deploy the change", context, {
            updated: true,
          });
        }
      }),

    // CloudFront deletes only a distribution that is disabled at all edge
    // locations. Each attempt looks at what is left to do, so that a later
    // destroy can go on from an interrupted one.
    delete: async ({ Id }, _state, context) =>
      keepContext(context, async () => {
        const cloudFront = cloudFrontClient();
        try {
          const { Distribution, ETag } = await getDistribution(Id);
          const live = Distribution.DistributionConfig;
          if (live.Enabled) {
            hideHeaders(live);
            await cloudFront.updateDistribution({
              Id,
              IfMatch: ETag,
              DistributionConfig: { ...live, Enabled: false },
            });
          }
          if (live.Enabled || Distribution.Status !== "Deployed") {
            throw waiting("CloudFront to disable the distribution", context);
          }
          await cloudFront.deleteDistribution({ Id, IfMatch: ETag });
        } catch (error) {
          if (ResourceNotFoundError.is(error)) return;
          if (ResourceOperationPendingError.is(error)) throw error;
          const known = matchError(error);
          if (known?.code === "NoSuchDistribution") return;
          if (
            known?.code === "DistributionNotDisabled" ||
            known?.code === "PreconditionFailed"
          ) {
            throw waiting("CloudFront to disable the distribution", context);
          }
          throw mapToStandardError(error, { known });
        }
      }),
  }),
  {
    // A read returns all other settings as plain text, and it goes into state.
    reason:
      "Everyone who can read the distribution would see it. Only the values in OriginCustomHeaders can be credentials.",
    allowed: ["OriginCustomHeaders"],
  },
);

export type CloudFrontDistributionInstance = InstanceType<
  typeof CloudFrontDistribution
>;

type Params = CloudFrontDistributionCreateParams;
type Context = ResourceOperationContext | undefined;

/** Reads the whole distribution and the version that a change must name. */
async function getDistribution(Id: string) {
  const cloudFront = cloudFrontClient();
  try {
    return await cloudFront.getDistribution({ Id });
  } catch (error) {
    const known = matchError(error, cloudFront.getDistribution);
    if (known?.code === "NoSuchDistribution") {
      throw new ResourceNotFoundError("CloudFrontDistribution was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

/** Sends all settings of config, and the live value of every other one. */
async function sendSettings(Id: string, params: Params, context: Context) {
  const cloudFront = cloudFrontClient();
  const { Distribution, ETag } = await getDistribution(Id);
  const live = Distribution.DistributionConfig;
  const DistributionConfig = {
    ...live,
    ...toCloudFront(params, (originId) =>
      headersForUpdate(originId, params.OriginCustomHeaders, live),
    ),
    WebACLId: params.WebACLId ?? live.WebACLId ?? "",
  };
  try {
    await cloudFront.updateDistribution({
      Id,
      IfMatch: ETag,
      DistributionConfig,
    });
  } catch (error) {
    throw updateError(error, params, context);
  }
}

/**
 * Detaches the web ACL that config no longer names. Another web ACL stays,
 * because someone else attached it in the meantime.
 */
async function detachWebAcl(
  Id: string,
  recorded: string | undefined,
  context: Context,
) {
  const { Distribution, ETag } = await getDistribution(Id);
  const live = Distribution.DistributionConfig.WebACLId;
  if (!live || live !== recorded) return;
  try {
    await cloudFrontClient().disassociateDistributionWebACL({
      Id,
      IfMatch: ETag,
    });
  } catch (error) {
    throw updateError(error, {}, context);
  }
}

function updateError(
  error: unknown,
  params: Partial<Params>,
  context: Context,
): unknown {
  const known = matchError(error);
  // Someone changed the distribution after the read. The next attempt starts
  // from the new settings.
  if (known?.code === "PreconditionFailed") {
    return waiting("another change of the distribution", context);
  }
  return (
    prerequisiteNotReady(known?.code, params, error) ??
    mapToStandardError(error, { known })
  );
}

/**
 * Returns the error that makes deploy try again when CloudFront doesn't accept
 * the certificate or the web ACL yet. The same deploy can have made them: ACM
 * issues a certificate some minutes after its DNS records exist, and a new web
 * ACL can take as long to reach CloudFront.
 */
function prerequisiteNotReady(
  code: string | undefined,
  { ViewerCertificate, WebACLId }: Partial<Params>,
  cause: unknown,
): ResourceOperationPendingError | undefined {
  const arn =
    ViewerCertificate && "ACMCertificateArn" in ViewerCertificate
      ? ViewerCertificate.ACMCertificateArn
      : undefined;
  const retryAfterMs = 20_000;
  if (code === "InvalidViewerCertificate" && arn) {
    return new ResourceOperationPendingError(
      `Waiting for CloudFront to accept the certificate ${arn}`,
      {
        retryAfterMs,
        cause,
        advice:
          "Check in ACM that the certificate is issued and covers every name in Aliases. ACM issues it only after its DNS validation records exist.",
      },
    );
  }
  if (code === "InvalidWebACLId" && WebACLId) {
    return new ResourceOperationPendingError(
      `Waiting for CloudFront to accept the web ACL ${WebACLId}`,
      {
        retryAfterMs,
        cause,
        advice:
          "Check in AWS WAF that the web ACL exists and has the scope CLOUDFRONT.",
      },
    );
  }
  return undefined;
}

function assertHeaderOrigins({ Origins, OriginCustomHeaders = {} }: Params) {
  const ids = new Set(Origins.map(({ Id }) => Id));
  const missing = Object.keys(OriginCustomHeaders).filter((id) => !ids.has(id));
  if (missing.length > 0) {
    throw new Error(
      `OriginCustomHeaders names origins that Origins doesn't have: ${missing.join(", ")}. Use the Id of an origin.`,
    );
  }
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const liveHeaders = (live: DistributionOutput, originId: string) =>
  live.Origins.Items.find(({ Id }) => Id === originId)?.CustomHeaders?.Items ??
  [];

// An unchanged credential reaches update as undefined, so copy its value from
// the live distribution.
function headersForUpdate(
  originId: string,
  headers: OriginCustomHeaders | undefined,
  live: DistributionOutput,
): HeaderEntry[] {
  const declared: Record<string, string | undefined> =
    headers?.[originId] ?? {};
  return Object.entries(declared).map(([HeaderName, value]) => {
    if (value !== undefined) return { HeaderName, HeaderValue: value };
    const kept = liveHeaders(live, originId).find((header) =>
      sameName(header.HeaderName, HeaderName),
    );
    if (!kept) {
      throw new Error(
        `The origin ${originId} no longer has the header ${HeaderName}. Run deploy again with drift detection.`,
      );
    }
    recordSecretValue(kept.HeaderValue);
    return { HeaderName, HeaderValue: kept.HeaderValue };
  });
}

/** Keeps the live values of headers out of errors and logs. */
function hideHeaders(live: DistributionOutput) {
  for (const { CustomHeaders } of live.Origins.Items) {
    for (const { HeaderValue } of CustomHeaders?.Items ?? []) {
      recordSecretValue(HeaderValue);
    }
  }
}

// CloudFront returns the values as plain text, but a read goes into state. Keep
// the marker of each credential whose header still exists, and never a value.
// A header that is missing stays missing, so that deploy puts it back.
function readHeaders(
  live: DistributionOutput,
  params: unknown,
): OriginCustomHeaders {
  const expected = (
    isUnknownAfterApply(params) ? {} : (params ?? {})
  ) as OriginCustomHeaders;
  return Object.fromEntries(
    live.Origins.Items.flatMap(({ Id, CustomHeaders }) => {
      const found = CustomHeaders?.Items ?? [];
      if (found.length === 0) return [];
      const declared = Object.entries(expected[Id] ?? {});
      const headers = found.map(({ HeaderName }) => {
        const entry = declared.find(([name]) => sameName(name, HeaderName));
        return entry && isCredentialMarker(entry[1])
          ? entry
          : [HeaderName, UNDECLARED];
      });
      return [[Id, Object.fromEntries(headers)]];
    }),
  );
}

async function readTags(Resource: string): Promise<Tags> {
  const cloudFront = cloudFrontClient();
  try {
    const { Tags } = await cloudFront.listTagsForResource({ Resource });
    return tagsOfList(Tags?.Items, "Key", "Value");
  } catch (error) {
    const known = matchError(error, cloudFront.listTagsForResource);
    if (known?.code === "NoSuchResource") {
      throw new ResourceNotFoundError("CloudFrontDistribution was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

async function writeTags(Id: string, wanted: Tags): Promise<void> {
  const cloudFront = cloudFrontClient();
  const { Distribution } = await getDistribution(Id);
  const Resource = Distribution.ARN;
  const current = await readTags(Resource);
  try {
    await replaceTags(current, wanted, {
      untag: (Items) =>
        cloudFront.untagResource({ Resource, TagKeys: { Items } }),
      tag: (tags) =>
        cloudFront.tagResource({
          Resource,
          Tags: { Items: tagList(tags, "Key", "Value") ?? [] },
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
