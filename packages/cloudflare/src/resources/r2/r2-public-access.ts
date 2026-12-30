import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetManagedDomainOutput } from "@notation/blueprints-cloudflare/r2";
import { mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { bucketLagError } from "./bucket-lag";
import { bucketRequest, putBucketSetting } from "./bucket-request";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

type R2PublicAccessKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
};

export type R2PublicAccessSchema = {
  Key: R2PublicAccessKey;
  CreateParams: R2PublicAccessKey;
  UpdateParams: {};
  ReadResult: { Domain: string; Url: string };
};

export type R2PublicAccessDependencies = {
  bucket: R2BucketInstance;
};

const r2PublicAccess = resource<R2PublicAccessSchema>({
  type: "cloudflare/r2/R2PublicAccess",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // A bucket created again under the same name has public access off and a
  // new r2.dev domain.
  blocksDeleteOf: [R2Bucket.type],
  // The read after the create can still show the access off, or miss a bucket
  // that was just created. See `bucket-lag.ts`.
  readLagsCreate: true,
});

const r2PublicAccessSchema = r2PublicAccess.defineSchema({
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
  /** The bucket's r2.dev domain, `pub-<bucket id>.r2.dev`. */
  Domain: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  /** `https://` and the domain. */
  Url: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
} as const);

// After a change of a bucket's r2.dev access, Cloudflare can read `enabled`
// as it was, also after a read that returned the new value. The blueprint
// records such reads for up to 14.25 seconds after a PUT, and a probe saw the
// same for a custom domain at 26.5 seconds. So a check that reads the access
// as on can be wrong when the access was just turned off, as deploy does when
// R2PublicAccess is removed and then added back. The create then reads again
// every 2 seconds for up to 40 seconds, and goes on at the first read that
// shows the access off.
const STALE_READ_LIMIT_MS = 40_000;
const STALE_READ_RETRY_MS = 2_000;

// For the same reason, the create finishes only this long after its PUT.
// Otherwise the next plan or deploy could read the access as off and create
// it again. One read that shows the access on doesn't prove that the change
// has settled, so the create waits instead of reading. The time covers both
// the 14.25 seconds of the blueprint and the 26.5 seconds of the probe.
const SETTLE_AFTER_PUT_MS = 30_000;

const outputs = (domain: string) => ({
  Domain: domain,
  Url: `https://${domain}`,
});

/**
 * Lets anyone read the bucket's objects through its r2.dev domain. Delete
 * turns the access off. Create fails when the access reads as on for 40
 * seconds, so access turned on elsewhere isn't turned off by notation. Cloudflare
 * rate-limits the r2.dev domain and means it for development.
 *
 * Follows the blueprint `cloudflare/r2/managed-domain` at version 1.0.0.
 */
export const R2PublicAccess = r2PublicAccessSchema
  .defineOperations({
    publicUrls: ({ output }) => (output.Url ? [output.Url] : []),
    // Check first, so access turned on elsewhere isn't taken as this
    // create's. Delete would turn it off. The check's errors go to
    // `mapToStandardError`, not the create's mapper: if the check throws,
    // nothing was written. A not found of the bucket, from the check or the
    // PUT, wrote nothing either, so the attempt after it checks again.
    //
    // After the PUT, create reports itself as pending with a callback
    // context. The attempt with that context comes after the wait, and has
    // nothing left to do.
    create: async (params, context) => {
      if (context?.TurnedOn) return;
      const { AccountId, BucketName, Jurisdiction } = params;
      const bucket = `The bucket ${BucketName} in the ${Jurisdiction} jurisdiction of the Cloudflare account ${AccountId}`;
      const until = Date.now() + STALE_READ_LIMIT_MS;
      for (;;) {
        let domain: GetManagedDomainOutput;
        try {
          domain = await r2.getManagedDomain(bucketRequest(params));
        } catch (error) {
          const known = matchError(error, r2.getManagedDomain);
          if (known?.kind === "not found") {
            throw bucketLagError(BucketName, error);
          }
          throw mapToStandardError(error, { known });
        }
        if (!domain.enabled) break;
        if (Date.now() >= until) {
          throw new Error(
            `${bucket} already has public access through ${domain.domain}. Turn it off in the dashboard and deploy again, or remove the R2PublicAccess resource.`,
          );
        }
        await new Promise((resolve) =>
          setTimeout(resolve, STALE_READ_RETRY_MS),
        );
      }
      await putBucketSetting(
        params,
        "domains/managed",
        { enabled: true },
        "create",
      );
      throw new ResourceOperationPendingError(
        `Public access of the bucket ${BucketName} is on. Cloudflare can still read it as off for some seconds.`,
        {
          retryAfterMs: SETTLE_AFTER_PUT_MS,
          callbackContext: { TurnedOn: true },
        },
      );
    },

    read: async (key) => {
      try {
        const domain = await r2.getManagedDomain(bucketRequest(key));
        if (domain.enabled) return { ...key, ...outputs(domain.domain) };
      } catch (error) {
        const known = matchError(error, r2.getManagedDomain);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      throw new ResourceNotFoundError(
        "The bucket's r2.dev domain is not public",
      );
    },

    delete: async (key) => {
      try {
        await r2.putManagedDomain({ ...bucketRequest(key), enabled: false });
      } catch (error) {
        const known = matchError(error, r2.putManagedDomain);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<R2PublicAccessDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.bucket.outputRef("AccountId"),
    BucketName: deps.bucket.outputRef("BucketName"),
    Jurisdiction: deps.bucket.outputRef("Jurisdiction"),
  }));

export type R2PublicAccessInstance = InstanceType<typeof R2PublicAccess>;
