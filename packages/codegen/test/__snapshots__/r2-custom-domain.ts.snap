import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { send, sendCreate, withoutNulls } from "src/api/operation";
import * as api from "src/api/r2/custom-domain";
import { R2Bucket, type R2BucketInstance } from "src/resources/r2/r2-bucket";

export type R2CustomDomainKey = {
  AccountId: string;
  Jurisdiction: "default" | "eu" | "us" | "fedramp" | "fedramp-high";
  BucketName: string;
  Domain: string;
};

export type R2CustomDomainCreateParams = {
  AccountId: string;
  Jurisdiction: "default" | "eu" | "us" | "fedramp" | "fedramp-high";
  BucketName: string;
  Domain: string;
  ZoneId: string;
  Enabled: boolean;
  MinTLS?: "1.0" | "1.1" | "1.2" | "1.3";
  Ciphers?: Array<string>;
};

export type R2CustomDomainUpdateParams = {
  Enabled: boolean;
  MinTLS?: "1.0" | "1.1" | "1.2" | "1.3";
  Ciphers?: Array<string>;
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

// TODO: delete the dependencies that the resource doesn't need.
export type R2CustomDomainDependencies = {
  bucket: R2BucketInstance;
};

// TODO: Within one jurisdiction, a domain can be attached to only one bucket of
//   the account. An attach to another bucket fails with code 10052. A bucket in
//   another jurisdiction accepts the same domain; see `status`.
// TODO: depend on cloudflare/zones/zone, which has no resource in the package
//   yet.
const r2CustomDomain = resource<R2CustomDomainSchema>({
  type: "cloudflare/r2/R2CustomDomain",
  provider: "@notation/cloudflare/resources",
  // The bucket can be deleted while custom domains are attached. The delete
  // detaches them, and the domain can be attached to another bucket at once.
  blocksDeleteOf: [R2Bucket.type],
});

const r2CustomDomainItems = {
  /** The account that owns the bucket. It is a path parameter of every call. */
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  // TODO: Buckets of the same name in the default and the `eu` jurisdiction
  //   have separate lists of custom domains.
  /**
   * The jurisdiction of the bucket. It is sent in the `cf-r2-jurisdiction` header of every call.
   *
   * Default: `"default"`.
   */
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.picklist(["default", "eu", "us", "fedramp", "fedramp-high"]),
  },
  // TODO: when the cloudflare/r2/bucket doesn't exist, Cloudflare refuses the
  //   call with 10006 not found.
  /** The bucket that the domain serves. It is a path parameter of every call. */
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  // TODO: check: A lower-case host name below the zone given by `zoneId`.
  // TODO: Cloudflare refuses a value that is not a string, with 10040 invalid
  //   input.
  // TODO: Cloudflare refuses an empty string or a string with a space, with
  //   10074 invalid input.
  // TODO: Cloudflare refuses a name with upper-case letters, with 10051 invalid
  //   input.
  // TODO: Cloudflare refuses a name with a trailing dot, with 10051 invalid
  //   input.
  // TODO: Cloudflare refuses a name outside the zone given by `zoneId`,
  //   including when `zoneId` is another zone of the account, with 10051 invalid
  //   input.
  // TODO: Cloudflare refuses a wildcard name such as `*.example.com`, with
  //   10001 unknown.
  // TODO: A domain three labels below the zone, such as `a.b.c.example.com`, is
  //   accepted.
  // TODO: The attach adds a DNS record for the domain to the zone.
  // TODO: The domain is matched case-sensitively in the `{domain}` path
  //   parameter. Because an attach refuses upper-case names, a program should
  //   lower-case the domain before every call.
  /**
   * The host name at which the bucket's objects are served.
   *
   * Constraint: A lower-case host name below the zone given by `zoneId`.
   */
  Domain: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  // TODO: check: The ID of a zone in the same account as the bucket, which
  //   contains `domain`.
  // TODO: Cloudflare refuses a value that is not a string, with 10040 invalid
  //   input.
  // TODO: when the cloudflare/zones/zone doesn't exist, Cloudflare refuses the
  //   call with 10057 invalid input.
  // TODO: The zone must be in the same account as the bucket.
  /**
   * The zone that contains the domain.
   *
   * Constraint: The ID of a zone in the same account as the bucket, which contains `domain`.
   */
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
  // TODO: Cloudflare refuses a value that is not a boolean, such as `"true"`,
  //   `1` or `null`, with 10040 invalid input.
  // TODO: A PUT that leaves out `enabled` sets it to `true`. To keep a domain
  //   disabled, every PUT must send `enabled: false`.
  // TODO: A request for an object at a disabled domain gets status 401. The
  //   change took effect within two minutes of the PUT.
  // TODO: A disabled domain stays attached to the bucket until it is removed or
  //   the bucket is deleted.
  // TODO: The domain serves the bucket's objects whether or not the bucket's
  //   r2.dev domain is enabled.
  /** Whether the bucket's objects are served at the domain. */
  Enabled: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  // TODO: Cloudflare refuses any other value, such as `"1.4"`, `"TLSv1.2"`,
  //   `1.2`, `""` or `null`, with 10040 invalid input.
  // TODO: Once set, the value can't be removed. A PUT with `null` or `""` is
  //   refused, and a PUT that leaves it out keeps it. The only way back to the
  //   default is to remove the domain and attach it again.
  /**
   * The lowest TLS version that the domain accepts.
   *
   * Default: the read leaves it out.
   */
  MinTLS: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["1.0", "1.1", "1.2", "1.3"]),
  },
  // TODO: check: Names of TLS 1.2 and earlier cipher suites that Cloudflare
  //   supports, such as `ECDHE-RSA-AES128-GCM-SHA256`.
  // TODO: Cloudflare refuses a value that is not a list of strings, including
  //   `null`, with 10040 invalid input.
  // TODO: Cloudflare refuses an unknown name, or a TLS 1.3 name such as
  //   `TLS_AES_128_GCM_SHA256`, with 10001 unknown.
  // TODO: Cloudflare refuses any list that isn't empty when minTLS is 1.3 in
  //   PUT
  //   /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom/{domain},
  //   with 10001 unknown.
  // TODO: Cloudflare refuses any list that isn't empty when minTLS is 1.3 in
  //   POST /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom, with
  //   10040 invalid input.
  // TODO: A PUT that sends `minTLS` without `ciphers` removes the stored
  //   ciphers, even when `minTLS` is unchanged. A PUT that leaves out both keeps
  //   them. To keep the ciphers, every PUT that sends `minTLS` must also send
  //   `ciphers`.
  // TODO: The list is stored in the order sent. The read drops duplicate names
  //   and returns names in upper case. The PUT response shows the list as sent.
  /**
   * The cipher suites that the domain allows for TLS connections, in BoringSSL format.
   *
   * Constraint: Names of TLS 1.2 and earlier cipher suites that Cloudflare supports, such as `ECDHE-RSA-AES128-GCM-SHA256`.
   *
   * Default: the read leaves it out.
   */
  Ciphers: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  // TODO: When the same domain is attached to a bucket in another jurisdiction,
  //   `ssl` and `ownership` of this attachment become `unknown`. It stays listed
  //   until it is removed.
  // TODO: status.ssl: After an attach the value reaches `active` within 8
  //   minutes, with only `initializing` and `pending` before it. The domain
  //   serves the bucket's objects after `ssl` and `ownership` are `active`.
  // TODO: status.ownership: After an attach the value reaches `active` within 8
  //   minutes, with only `pending` before it.
  /** The progress of the domain's DNS record and certificate. */
  Status: {
    propertyType: "computed",
    presence: "optional",
    value: v.object({
      /** The state of the domain's certificate. */
      ssl: v.optional(
        v.picklist([
          "initializing",
          "pending",
          "active",
          "deactivated",
          "error",
          "unknown",
        ]),
      ),
      /** The state of the domain's hostname. */
      ownership: v.optional(
        v.picklist([
          "pending",
          "active",
          "deactivated",
          "blocked",
          "error",
          "unknown",
        ]),
      ),
    }),
  },
} as const;

const createRequest = (
  params: R2CustomDomainCreateParams,
): api.CreateCustomDomainInput => ({
  account_id: params.AccountId,
  bucket_name: params.BucketName,
  jurisdiction: params.Jurisdiction,
  domain: params.Domain,
  zoneId: params.ZoneId,
  enabled: params.Enabled,
  minTLS: params.MinTLS,
  ciphers: params.Ciphers,
});

const updateRequest = (
  key: R2CustomDomainKey,
  params: R2CustomDomainUpdateParams,
): api.UpdateCustomDomainInput => ({
  account_id: key.AccountId,
  bucket_name: key.BucketName,
  jurisdiction: key.Jurisdiction,
  domain: key.Domain,
  enabled: params.Enabled,
  minTLS: params.MinTLS,
  ciphers: params.Ciphers ?? [],
});

const keyRequest = (key: R2CustomDomainKey) => ({
  account_id: key.AccountId,
  bucket_name: key.BucketName,
  jurisdiction: key.Jurisdiction,
  domain: key.Domain,
});

const readParams = (output: api.GetCustomDomainOutput) => ({
  ZoneId: output.zoneId ?? undefined,
  ZoneName: output.zoneName ?? undefined,
  Enabled: output.enabled ?? undefined,
  MinTLS: output.minTLS ?? undefined,
  Ciphers: output.ciphers ?? undefined,
  Status: output.status ? withoutNulls(output.status) : undefined,
});

/**
 * A host name in one of the account's zones that serves the objects of one R2
 * bucket.
 *
 * Follows the blueprint `cloudflare/r2/custom-domain` at version 1.1.0.
 */
export const R2CustomDomain = r2CustomDomain
  .defineSchema(r2CustomDomainItems)
  .defineOperations({
    // TODO: when the resource exists, Cloudflare answers a create with the same
    //   input with "refused" and one with other input with "refused", with 10052
    //   already exists.
    create: async (params) => {
      await sendCreate(api.createCustomDomain, createRequest(params));
    },

    read: async (key) => {
      const output = await send(api.getCustomDomain, keyRequest(key));
      if (!output)
        throw new ResourceNotFoundError("R2CustomDomain was not found");
      return { ...key, ...readParams(output) };
    },

    // TODO: `domain`, `zoneId` and `bucket_name` can't be changed. A change to
    //   any of them is a remove and a new attach, which is accepted at once.
    update: async (key, _patch, params) => {
      await send(api.updateCustomDomain, updateRequest(key, params));
    },

    delete: async (key) => {
      await send(api.deleteCustomDomain, keyRequest(key));
    },
  })
  .requireDependencies<R2CustomDomainDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.bucket.output.AccountId,
    Jurisdiction: deps.bucket.output.Jurisdiction,
    BucketName: deps.bucket.output.BucketName,
  }));

export type R2CustomDomainInstance = InstanceType<typeof R2CustomDomain>;
