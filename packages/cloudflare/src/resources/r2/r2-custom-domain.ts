import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetCustomDomainOutput } from "@notation/blueprints-cloudflare/r2";
import {
  values,
  type CustomDomainMinTLS,
} from "@notation/blueprints-cloudflare/r2/custom-domain";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { bucketLagError } from "./bucket-lag";
import { bucketRequest } from "./bucket-request";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";

export type R2CustomDomainKey = {
  AccountId: string;
  Jurisdiction: Jurisdiction;
  BucketName: string;
  Domain: string;
};

export type R2CustomDomainCreateParams = R2CustomDomainKey & {
  ZoneId: string;
  Enabled: boolean;
  MinTLS?: CustomDomainMinTLS;
  Ciphers?: string[];
};

export type R2CustomDomainUpdateParams = {
  Enabled: boolean;
  MinTLS?: CustomDomainMinTLS;
  Ciphers?: string[];
};

export type R2CustomDomainReadResult = {
  ZoneName?: string;
  Status?: v.InferOutput<(typeof r2CustomDomainItems)["Status"]["value"]>;
};

export type R2CustomDomainSchema = {
  Key: R2CustomDomainKey;
  CreateParams: R2CustomDomainCreateParams;
  UpdateParams: R2CustomDomainUpdateParams;
  ReadResult: R2CustomDomainReadResult;
};

export type R2CustomDomainDependencies = {
  bucket: R2BucketInstance;
};

const r2CustomDomain = resource<R2CustomDomainSchema>({
  type: "cloudflare/r2/R2CustomDomain",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  readLag: 5.75,
  // Deleting the bucket detaches its custom domains, and a bucket created
  // again under the same name has none.
  blocksDeleteOf: [R2Bucket.type],
});

const hostName =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// The read returns cipher names in upper case and without duplicates, so they
// must be written that way in the config to match the read.
const cipherName = /^[A-Z0-9-]+$/;

const r2CustomDomainItems = {
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: jurisdictionSchema,
  },
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * The host name at which the bucket's objects are served, such as
   * `cdn.example.com`. It must be in the zone given by `ZoneId`. The attach
   * adds a DNS record for it to the zone, and the delete removes the record.
   */
  Domain: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        hostName,
        "A custom domain must be a lower-case host name such as cdn.example.com, without a wildcard or a trailing dot.",
      ),
    ),
  },
  /** The ID of the zone that contains the domain, in the bucket's account. */
  ZoneId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The name of the zone that contains the domain. */
  ZoneName: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /**
   * Whether the bucket's objects are served at the domain. A request to a
   * disabled domain gets status 401, except for an object in Cloudflare's
   * cache, which is served until it expires there. A change can take up to two
   * minutes to take effect.
   */
  Enabled: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /**
   * The lowest TLS version that the domain accepts. Without it, the domain
   * accepts TLS 1.0 and later. The zone's minimum TLS version doesn't apply
   * to the domain, also when it is higher. Cloudflare can't remove MinTLS
   * once it is set, so deploy fails when it is removed from the config.
   */
  MinTLS: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.minTLS),
  },
  /**
   * The TLS 1.2 and earlier cipher suites that the domain allows, in
   * BoringSSL format and upper case, such as `ECDHE-RSA-AES128-GCM-SHA256`.
   * Leave it out to allow Cloudflare's default suites. It can't be set when
   * `MinTLS` is `"1.3"`.
   */
  Ciphers: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.regex(
            cipherName,
            "A cipher name must be an upper-case BoringSSL name of a TLS 1.2 or earlier suite, such as ECDHE-RSA-AES128-GCM-SHA256.",
          ),
        ),
      ),
      v.minLength(
        1,
        "Leave Ciphers out to allow Cloudflare's default cipher suites.",
      ),
      v.check(
        (names) => new Set(names).size === names.length,
        "Ciphers lists a cipher name more than once.",
      ),
    ),
  },
  /**
   * The progress of the domain's host name and certificate. After the attach,
   * the deploy waits up to 10 minutes for `ssl` to become `active`, which
   * takes up to 8 minutes. The domain serves the bucket's objects after
   * that. `ssl` and `ownership` become `unknown` when the same domain is
   * attached to a bucket in another jurisdiction.
   */
  Status: {
    propertyType: "computed",
    presence: "optional",
    value: v.object({
      /** The state of the domain's certificate. */
      ssl: v.optional(v.picklist(values["status.ssl"])),
      /** The state of the domain's host name. */
      ownership: v.optional(v.picklist(values["status.ownership"])),
    }),
  },
} as const;

// Cloudflare refuses ciphers with TLS 1.3. On update it answers with an
// internal error, so this check fails first with a clear message.
function checkCiphers(params: R2CustomDomainUpdateParams) {
  if (params.MinTLS === "1.3" && params.Ciphers) {
    throw new Error(
      "A custom domain with MinTLS 1.3 can't set Ciphers, because TLS 1.3 cipher suites can't be configured. Leave Ciphers out, or set MinTLS to 1.2 or lower.",
    );
  }
}

const keyRequest = (key: R2CustomDomainKey) => ({
  ...bucketRequest(key),
  domain: key.Domain,
});

// Cloudflare activates the certificate within 8 minutes of the attach, so
// create stops waiting 10 minutes after it. With the default of 30 attempts,
// a check every 30 seconds keeps the reconciler retrying past that time.
const ACTIVE_WITHIN_MS = 10 * 60 * 1000;
const ACTIVE_CHECK_INTERVAL_MS = 30 * 1000;

/**
 * Throws a pending error while the domain's certificate is `initializing` or
 * `pending`, until 10 minutes after `attachedAt`. The error carries
 * `attachedAt` in its callback context, and the reconciler calls create again
 * after a durable wait. Create then only checks the certificate.
 *
 * It returns on a read error, on a state that doesn't become active by
 * itself, and once the 10 minutes have passed, so that a slow certificate
 * doesn't fail the deploy. The `Status` output shows the state.
 */
async function checkActive(
  key: R2CustomDomainKey,
  attachedAt: number,
): Promise<void> {
  if (Date.now() - attachedAt >= ACTIVE_WITHIN_MS) return;
  let ssl: string | undefined;
  try {
    ssl = (await r2.getCustomDomain(keyRequest(key))).status?.ssl;
  } catch {
    return;
  }
  if (ssl !== "initializing" && ssl !== "pending") return;
  throw new ResourceOperationPendingError(
    `The certificate of the custom domain ${key.Domain} is ${ssl}. Cloudflare activates it within 8 minutes of the attach.`,
    {
      retryAfterMs: ACTIVE_CHECK_INTERVAL_MS,
      advice: "Check the certificate status for this domain in Cloudflare.",
      callbackContext: { AttachedAt: attachedAt },
    },
  );
}

const readParams = (domain: GetCustomDomainOutput) => ({
  ZoneId: domain.zoneId,
  ZoneName: domain.zoneName,
  Enabled: domain.enabled,
  MinTLS: domain.minTLS,
  Ciphers: domain.ciphers,
  Status: domain.status,
});

/**
 * A host name in one of the account's zones that serves the objects of one R2
 * bucket. Create fails when the domain is already attached to a bucket in the
 * same jurisdiction, so notation never detaches a domain that was attached
 * outside notation. It also fails when the zone has another DNS record for the
 * domain.
 *
 * Follows the blueprint `cloudflare/r2/custom-domain` at version 3.5.0.
 */
export const R2CustomDomain = r2CustomDomain
  .defineSchema(r2CustomDomainItems)
  .defineOperations({
    publicUrls: ({ params }) =>
      params.Enabled ? ["https://" + params.Domain] : [],
    // A pending attempt records the time of the attach in its callback
    // context. An attempt with that context doesn't attach again, because
    // Cloudflare would refuse a domain that is already attached. A 10006,
    // which says that the bucket doesn't exist, attached nothing, so the
    // attempt after it attaches again. The code is matched, because a missing
    // zone has the kind "not found" too.
    create: async (params, context) => {
      if (typeof context?.AttachedAt === "number") {
        return checkActive(params, context.AttachedAt);
      }
      checkCiphers(params);
      const attachedAt = Date.now();
      try {
        await r2.createCustomDomain({
          ...keyRequest(params),
          zoneId: params.ZoneId,
          enabled: params.Enabled,
          minTLS: params.MinTLS,
          ciphers: params.Ciphers,
        });
      } catch (error) {
        const known = matchError(error, r2.createCustomDomain);
        if (known?.code === "10006") {
          throw bucketLagError(params.BucketName, error);
        }
        if (known?.code === "10051") {
          throw new Error(
            "Cloudflare refused the domain for the zone. The domain must be in the zone given by ZoneId.",
            { cause: error },
          );
        }
        // A plain error, so that deploy doesn't take the domain over, which
        // could detach it from a bucket that notation doesn't manage.
        if (known?.code === "10052") {
          throw new Error(
            "The domain is already attached to an R2 bucket in this jurisdiction of the account. Remove it from that bucket, then deploy again.",
            { cause: error },
          );
        }
        // A plain error, because what exists is a DNS record. Deploy would
        // look for a custom domain to take over, and fail to find it.
        if (known?.code === "10056") {
          throw new Error(
            `The zone already has a DNS record for the domain ${params.Domain}. Delete that record, then deploy again.`,
            { cause: error },
          );
        }
        // Cloudflare answers some invalid input with this internal error,
        // and fails the same input on every attempt.
        if (known?.code === "10001") {
          throw new Error(
            "Cloudflare refused the custom domain with an internal error. Cloudflare does this for a wildcard domain, and for a cipher name that it doesn't support.",
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
      await checkActive(params, attachedAt);
    },

    read: async (key) => {
      try {
        const domain = await r2.getCustomDomain(keyRequest(key));
        return { ...key, ...readParams(domain) };
      } catch (error) {
        const known = matchError(error, r2.getCustomDomain);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      throw new ResourceNotFoundError("R2 custom domain was not found");
    },

    // The PUT sets `enabled` to true when it is left out, and removes the
    // ciphers when `minTLS` is sent without them, so the update sends both. It
    // keeps a `minTLS` that is left out. A 10006, which says that the bucket doesn't exist, changed
    // nothing, so the attempt after it sends the params again.
    update: async (key, patch, params) => {
      checkCiphers(params);
      let unset: Partial<R2CustomDomainUpdateParams> = {};
      try {
        // Ciphers can't be set with MinTLS 1.3.
        if (params.Ciphers === undefined && params.MinTLS !== "1.3") {
          const { ciphers } = await r2.getCustomDomain(keyRequest(key));
          unset = unsetSettings<R2CustomDomainUpdateParams>(
            patch,
            params,
            { Ciphers: ciphers },
            ["Ciphers"],
          );
        }
        await r2.updateCustomDomain({
          ...keyRequest(key),
          enabled: params.Enabled,
          minTLS: params.MinTLS,
          ciphers: params.Ciphers ?? unset.Ciphers ?? [],
        });
      } catch (error) {
        const known =
          matchError(error, r2.updateCustomDomain) ??
          matchError(error, r2.getCustomDomain);
        if (known?.code === "10006") {
          throw bucketLagError(key.BucketName, error);
        }
        // Cloudflare applies `enabled` before it refuses a cipher name.
        if (known?.code === "10001") {
          throw new Error(
            "Cloudflare refused the TLS settings of the custom domain with an internal error. Cloudflare does this for a cipher name that it doesn't support. It may still have applied Enabled.",
            { cause: error },
          );
        }
        throw explainUnsetSettings(mapToStandardError(error, { known }), unset);
      }
    },

    delete: async (key) => {
      try {
        await r2.deleteCustomDomain(keyRequest(key));
      } catch (error) {
        const known = matchError(error, r2.deleteCustomDomain);
        if (known?.kind === "not found") return;
        // The domain is attached to another bucket, so this bucket doesn't
        // have it. The delete leaves the other bucket's domain alone.
        if (known?.code === "10052") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired, context) =>
      previous.MinTLS !== undefined &&
      desired !== undefined &&
      desired.MinTLS === undefined &&
      !context.replace
        ? `Cloudflare can't remove MinTLS from the custom domain ${desired.Domain}. Set MinTLS back to ${previous.MinTLS}, or set it to another version. "1.0" allows every TLS version.`
        : undefined,
  })
  .requireDependencies<R2CustomDomainDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.bucket.outputRef("AccountId"),
    Jurisdiction: deps.bucket.outputRef("Jurisdiction"),
    BucketName: deps.bucket.outputRef("BucketName"),
  }));

export type R2CustomDomainInstance = InstanceType<typeof R2CustomDomain>;
