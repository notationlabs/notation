import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetBucketCorsOutput,
  PutBucketCorsInput,
} from "@notation/blueprints-cloudflare/r2";
import { values } from "@notation/blueprints-cloudflare/r2/cors";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { bucketLagError } from "./bucket-lag";
import { inBucketQueue } from "./bucket-queue";
import { bucketRequest } from "./bucket-request";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

type ApiRule = PutBucketCorsInput["rules"][number];

type StoredRule = NonNullable<GetBucketCorsOutput["rules"]>[number];

const hasOneWildcard = (value: string) => value.split("*").length <= 2;

// A scheme, a host or an IPv6 address in brackets, and a port. A browser sends
// a port without leading zeros.
const ORIGIN =
  /^[a-z][a-z0-9+.-]*:\/\/(?:\[[0-9a-f:.]+\]|[^\s/?#@:[\]]+)(?::([1-9]\d*))?$/i;

/**
 * Returns whether a browser can send an `Origin` header that `origin`
 * matches. Cloudflare compares the header with the origin as it is written,
 * so it accepts `https://example.com/`, which then never matches a request.
 */
function isBrowserOrigin(origin: string): boolean {
  if (origin === "*") return true;
  const match = ORIGIN.exec(origin);
  if (!match || Number(match[1] ?? 0) > 65535) return false;
  // Other schemes, such as an app's own, have no rules for the host.
  if (!/^https?:/i.test(origin)) return true;
  // A browser sends a non-ASCII host as Punycode, and no default port.
  if (/[^\x00-\x7f]/.test(origin)) return false;
  if (/^(https:.*:443|http:.*:80)$/i.test(origin)) return false;
  // A browser sends the host in lower case. Cloudflare ignores case only in
  // an origin with a wildcard.
  return origin.includes("*") || origin === origin.toLowerCase();
}

const originSchema = v.pipe(
  v.string(),
  v.check(
    isBrowserOrigin,
    "A CORS origin must be * or an origin as a browser sends it: a scheme, a host and any port that isn't the scheme's default, such as https://example.com or http://localhost:3000. It can't have a path, a trailing slash, spaces or a * as the port, and the host must be in lower case, with a non-ASCII host as Punycode.",
  ),
  v.check(hasOneWildcard, "A CORS origin can have at most one *."),
);

const headerSchema = v.pipe(
  v.string(),
  v.regex(
    /^[\w!#$%&'*+.^`|~-]+$/,
    "A CORS header must be the name of an HTTP header, such as Content-Type, or *.",
  ),
);

// `exactOptional` refuses a property that is set to `undefined`. The read
// leaves the property out, and deploy counts that as a difference, so each
// deploy would plan an update.
const ruleSchema = v.strictObject({
  /** A label for the rule. Cloudflare doesn't require it to be unique. */
  Id: v.exactOptional(v.string()),
  /** The requests that the rule allows. */
  Allowed: v.strictObject({
    Methods: v.pipe(
      v.array(v.picklist(values["rules[].allowed.methods"])),
      v.minLength(1, "A CORS rule needs at least one method."),
    ),
    /**
     * The origins whose scripts can make the requests. A `*` stands for any
     * characters, so `https://*.example.com` allows every subdomain.
     */
    Origins: v.pipe(
      v.array(originSchema),
      v.minLength(1, "A CORS rule needs at least one origin."),
      // Cloudflare stores a repeated origin once, so the read would differ
      // from the config on every deploy.
      v.check(
        (origins) => new Set(origins).size === origins.length,
        "A CORS rule can't have the same origin twice.",
      ),
    ),
    /** The headers that a script can add to a request, in any case. */
    Headers: v.exactOptional(
      v.array(
        v.pipe(
          headerSchema,
          v.check(
            hasOneWildcard,
            "An allowed CORS header can have at most one *.",
          ),
        ),
      ),
    ),
  }),
  /** The response headers that a script can read. */
  ExposeHeaders: v.exactOptional(v.array(headerSchema)),
  /** How long a browser can cache the answer to a preflight request. */
  MaxAgeSeconds: v.exactOptional(
    v.pipe(
      v.number(),
      v.safeInteger("MaxAgeSeconds must be a whole number of seconds."),
    ),
  ),
});

type Rule = v.InferOutput<typeof ruleSchema>;

type R2CorsPolicyKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
};

type R2CorsPolicyParams = { Rules: Rule[] };

export type R2CorsPolicySchema = {
  Key: R2CorsPolicyKey;
  CreateParams: R2CorsPolicyKey & R2CorsPolicyParams;
  UpdateParams: R2CorsPolicyParams;
  ReadResult: {};
};

export type R2CorsPolicyDependencies = {
  bucket: R2BucketInstance;
};

const r2CorsPolicy = resource<R2CorsPolicySchema>({
  type: "cloudflare/r2/R2CorsPolicy",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // A bucket created again under the same name has no CORS policy.
  blocksDeleteOf: [R2Bucket.type],
});

const r2CorsPolicySchema = r2CorsPolicy.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: jurisdictionSchema,
  },
  /** The bucket's CORS rules, 1 to 100 of them, in order. */
  Rules: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(ruleSchema),
      v.minLength(
        1,
        "A CORS policy needs at least one rule. To remove the policy, remove the R2CorsPolicy resource.",
      ),
      v.maxLength(100, "A CORS policy can have at most 100 rules."),
    ),
  },
} as const);

const toApiRule = (rule: Rule): ApiRule => ({
  id: rule.Id,
  allowed: {
    methods: rule.Allowed.Methods,
    origins: rule.Allowed.Origins,
    headers: rule.Allowed.Headers,
  },
  exposeHeaders: rule.ExposeHeaders,
  maxAgeSeconds: rule.MaxAgeSeconds,
});

// Leaves out each property that the rule doesn't have, as deploy counts one
// that is `undefined` as a difference from the config.
const fromApiRule = (rule: StoredRule): Rule => ({
  ...(rule.id !== undefined && { Id: rule.id }),
  Allowed: {
    Methods: rule.allowed.methods,
    Origins: rule.allowed.origins,
    ...(rule.allowed.headers && { Headers: rule.allowed.headers }),
  },
  ...(rule.exposeHeaders && { ExposeHeaders: rule.exposeHeaders }),
  ...(rule.maxAgeSeconds !== undefined && {
    MaxAgeSeconds: rule.maxAgeSeconds,
  }),
});

const putRequest = (
  key: R2CorsPolicyKey,
  { Rules }: R2CorsPolicyParams,
): PutBucketCorsInput => ({
  ...bucketRequest(key),
  rules: Rules.map(toApiRule),
});

async function hasPolicy(key: R2CorsPolicyKey): Promise<boolean> {
  try {
    await r2.getBucketCors(bucketRequest(key));
    return true;
  } catch (error) {
    const known = matchError(error, r2.getBucketCors);
    // 10059: the bucket exists and has no policy.
    if (known?.code === "10059") return false;
    if (known?.kind === "not found") {
      throw bucketLagError(key.BucketName, error);
    }
    throw mapToStandardError(error, { known });
  }
}

/**
 * The CORS policy of an R2 bucket, which decides which requests a browser
 * lets scripts of other origins make to the bucket's objects. A bucket has
 * one policy, so this resource manages all of the bucket's rules, and an
 * update replaces them.
 *
 * Create fails when the bucket already has a policy, so a policy that was
 * set elsewhere isn't replaced, or deleted by a later destroy.
 *
 * Follows the blueprint `cloudflare/r2/cors` at version 1.0.0.
 */
export const R2CorsPolicy = r2CorsPolicySchema
  .defineOperations({
    // Check first, as the PUT replaces a policy that exists. The queue makes
    // the check of a second R2CorsPolicy for the bucket see the first one's
    // policy. A not found of the bucket, from the check or the PUT, wrote
    // nothing, so the attempt after it checks again.
    create: async (params) => {
      await inBucketQueue(params, async () => {
        if (await hasPolicy(params)) {
          throw new Error(
            `The bucket ${params.BucketName} in the ${params.Jurisdiction} jurisdiction of the Cloudflare account ${params.AccountId} already has a CORS policy. Put all of the bucket's rules in one R2CorsPolicy, or delete the existing policy and deploy again.`,
          );
        }
        try {
          await r2.putBucketCors(putRequest(params, params));
        } catch (error) {
          const known = matchError(error, r2.putBucketCors);
          if (known?.kind === "not found") {
            throw bucketLagError(params.BucketName, error);
          }
          throw mapToStandardCreateError(error, { known });
        }
      });
    },

    read: async (key) => {
      try {
        const { rules = [] } = await r2.getBucketCors(bucketRequest(key));
        return { ...key, Rules: rules.map(fromApiRule) };
      } catch (error) {
        const known = matchError(error, r2.getBucketCors);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      throw new ResourceNotFoundError("R2 CORS policy was not found");
    },

    update: async (key, _patch, params) => {
      try {
        await r2.putBucketCors(putRequest(key, params));
      } catch (error) {
        const known = matchError(error, r2.putBucketCors);
        if (known?.kind === "not found") {
          throw bucketLagError(key.BucketName, error);
        }
        throw mapToStandardError(error, { known });
      }
    },

    delete: async (key) => {
      try {
        await r2.deleteBucketCors(bucketRequest(key));
      } catch (error) {
        const known = matchError(error, r2.deleteBucketCors);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<R2CorsPolicyDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.bucket.outputRef("AccountId"),
    BucketName: deps.bucket.outputRef("BucketName"),
    Jurisdiction: deps.bucket.outputRef("Jurisdiction"),
  }));

export type R2CorsPolicyInstance = InstanceType<typeof R2CorsPolicy>;
