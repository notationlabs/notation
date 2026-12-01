import { type Operation } from "src/api/operation";
import * as shared from "./shared";

export type CreateCustomDomainInput = {
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: string;
  /** The bucket that the domain serves. It is a path parameter of every call. */
  bucket_name: string;
  /**
   * The jurisdiction of the bucket. It is sent in the `cf-r2-jurisdiction` header of every call.
   *
   * Default: `"default"`.
   */
  jurisdiction?: "default" | "eu" | "us" | "fedramp" | "fedramp-high";
  /**
   * The host name at which the bucket's objects are served.
   *
   * Constraint: A lower-case host name below the zone given by `zoneId`.
   */
  domain: string;
  /**
   * The zone that contains the domain.
   *
   * Constraint: The ID of a zone in the same account as the bucket, which contains `domain`.
   */
  zoneId: string;
  /** Whether the bucket's objects are served at the domain. */
  enabled: boolean;
  /**
   * The lowest TLS version that the domain accepts.
   *
   * Default: the read leaves it out.
   */
  minTLS?: "1.0" | "1.1" | "1.2" | "1.3";
  /**
   * The cipher suites that the domain allows for TLS connections, in BoringSSL format.
   *
   * Constraint: Names of TLS 1.2 and earlier cipher suites that Cloudflare supports, such as `ECDHE-RSA-AES128-GCM-SHA256`.
   *
   * Default: the read leaves it out.
   */
  ciphers?: Array<string>;
};

export type UpdateCustomDomainInput = {
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: string;
  /** The bucket that the domain serves. It is a path parameter of every call. */
  bucket_name: string;
  /**
   * The jurisdiction of the bucket. It is sent in the `cf-r2-jurisdiction` header of every call.
   *
   * Default: `"default"`.
   */
  jurisdiction?: "default" | "eu" | "us" | "fedramp" | "fedramp-high";
  /**
   * The host name at which the bucket's objects are served.
   *
   * Constraint: A lower-case host name below the zone given by `zoneId`.
   */
  domain: string;
  /** Whether the bucket's objects are served at the domain. */
  enabled?: boolean;
  /**
   * The lowest TLS version that the domain accepts.
   *
   * Default: the read leaves it out.
   */
  minTLS?: "1.0" | "1.1" | "1.2" | "1.3";
  /**
   * The cipher suites that the domain allows for TLS connections, in BoringSSL format.
   *
   * Constraint: Names of TLS 1.2 and earlier cipher suites that Cloudflare supports, such as `ECDHE-RSA-AES128-GCM-SHA256`.
   *
   * Default: the read leaves it out.
   */
  ciphers?: Array<string>;
};

export type GetCustomDomainInput = {
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: string;
  /** The bucket that the domain serves. It is a path parameter of every call. */
  bucket_name: string;
  /**
   * The jurisdiction of the bucket. It is sent in the `cf-r2-jurisdiction` header of every call.
   *
   * Default: `"default"`.
   */
  jurisdiction?: "default" | "eu" | "us" | "fedramp" | "fedramp-high";
  /**
   * The host name at which the bucket's objects are served.
   *
   * Constraint: A lower-case host name below the zone given by `zoneId`.
   */
  domain: string;
};

export type DeleteCustomDomainInput = {
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: string;
  /** The bucket that the domain serves. It is a path parameter of every call. */
  bucket_name: string;
  /**
   * The jurisdiction of the bucket. It is sent in the `cf-r2-jurisdiction` header of every call.
   *
   * Default: `"default"`.
   */
  jurisdiction?: "default" | "eu" | "us" | "fedramp" | "fedramp-high";
  /**
   * The host name at which the bucket's objects are served.
   *
   * Constraint: A lower-case host name below the zone given by `zoneId`.
   */
  domain: string;
};

/** The members of the GetCustomDomain result. */
export type GetCustomDomainOutput = {
  domain?: string | null;
  enabled?: boolean | null;
  zoneId?: string | null;
  zoneName?: string | null;
  minTLS?: "1.0" | "1.1" | "1.2" | "1.3" | null;
  ciphers?: Array<string> | null;
  status?: {
    ssl?:
      | "initializing"
      | "pending"
      | "active"
      | "deactivated"
      | "error"
      | "unknown"
      | null;
    ownership?:
      | "pending"
      | "active"
      | "deactivated"
      | "blocked"
      | "error"
      | "unknown"
      | null;
  } | null;
};

/** POST /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom */
export const createCustomDomain = {
  name: "CreateCustomDomain",
  method: "POST",
  path: (input: CreateCustomDomainInput) =>
    `${shared.bucketPath(input.account_id, input.bucket_name)}/domains/custom`,
  headers: (input: CreateCustomDomainInput) =>
    shared.headers(input.jurisdiction),
  body: (input: CreateCustomDomainInput) => ({
    domain: input.domain,
    zoneId: input.zoneId,
    enabled: input.enabled,
    minTLS: input.minTLS,
    ciphers: input.ciphers,
  }),
  errors: [
    {
      tag: "10040 invalid input",
      matchers: [{ code: 10040, status: 400 }],
      action: "fail",
    },
    { ...shared.notFound10006, action: "fail" },
    {
      tag: "10051 invalid input",
      matchers: [{ code: 10051, status: 400 }],
      action: {
        message:
          "Cloudflare refused the domain for the zone. The domain must be in the zone given by ZoneId.",
      },
    },
    {
      tag: "10052 already exists",
      matchers: [{ code: 10052, status: 409 }],
      action: {
        message:
          "The domain is already attached to an R2 bucket in this jurisdiction of the account. Remove it from that bucket, then deploy again.",
      },
    },
    {
      tag: "10057 invalid input",
      matchers: [{ code: 10057, status: 400 }],
      action: "fail",
    },
    {
      tag: "10074 invalid input",
      matchers: [{ code: 10074, status: 400 }],
      action: "fail",
    },
    {
      tag: "10001 unknown",
      matchers: [{ code: 10001, status: 500 }],
      // Cloudflare answers some invalid input with this internal error, and
      // fails the same input on every attempt.
      action: {
        message:
          "Cloudflare refused the custom domain with an internal error. Cloudflare does this for a wildcard domain, and for a cipher name that it doesn't support.",
      },
      notApplied: true,
    },
  ],
} as const satisfies Operation;

/** PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom/{domain} */
export const updateCustomDomain = {
  name: "UpdateCustomDomain",
  method: "PUT",
  path: (input: UpdateCustomDomainInput) =>
    `${shared.bucketPath(input.account_id, input.bucket_name)}/domains/custom/${encodeURIComponent(input.domain)}`,
  headers: (input: UpdateCustomDomainInput) =>
    shared.headers(input.jurisdiction),
  body: (input: UpdateCustomDomainInput) => ({
    enabled: input.enabled,
    minTLS: input.minTLS,
    ciphers: input.ciphers,
  }),
  errors: [
    {
      tag: "10040 invalid input",
      matchers: [{ code: 10040, status: 400 }],
      action: "fail",
    },
    { ...shared.notFound10006, action: "fail" },
    {
      tag: "10001 unknown",
      matchers: [{ code: 10001, status: 500 }],
      action: {
        message:
          "Cloudflare refused the TLS settings of the custom domain with an internal error. Cloudflare does this for a cipher name that it doesn't support.",
      },
      notApplied: true,
    },
  ],
} as const satisfies Operation;

/** GET /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom/{domain} */
export const getCustomDomain = {
  name: "GetCustomDomain",
  method: "GET",
  path: (input: GetCustomDomainInput) =>
    `${shared.bucketPath(input.account_id, input.bucket_name)}/domains/custom/${encodeURIComponent(input.domain)}`,
  result: undefined as unknown as GetCustomDomainOutput,
  headers: (input: GetCustomDomainInput) => shared.headers(input.jurisdiction),
  errors: [
    { ...shared.notFound10006, action: { value: undefined } },
    {
      tag: "10053 not found",
      matchers: [{ code: 10053, status: 404 }],
      action: { value: undefined },
    },
  ],
} as const satisfies Operation;

/** DELETE /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom/{domain} */
export const deleteCustomDomain = {
  name: "DeleteCustomDomain",
  method: "DELETE",
  path: (input: DeleteCustomDomainInput) =>
    `${shared.bucketPath(input.account_id, input.bucket_name)}/domains/custom/${encodeURIComponent(input.domain)}`,
  headers: (input: DeleteCustomDomainInput) =>
    shared.headers(input.jurisdiction),
  errors: [
    { ...shared.notFound10006, action: { value: undefined } },
    {
      tag: "10052 already exists",
      matchers: [{ code: 10052, status: 409 }],
      // The domain is attached to another bucket, so this bucket doesn't
      // have it. The delete leaves the other bucket's domain alone.
      action: { value: undefined },
    },
  ],
} as const satisfies Operation;
