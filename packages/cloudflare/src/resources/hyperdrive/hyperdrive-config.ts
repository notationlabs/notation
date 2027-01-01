// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetConfigOutput } from "@notation/blueprints-cloudflare/hyperdrive";
import { values } from "@notation/blueprints-cloudflare/hyperdrive/config";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { hyperdrive } from "src/api/hyperdrive";

const text = v.pipe(v.string(), v.minLength(1), v.maxLength(2048));

const database = {
  scheme: v.picklist(values["origin.scheme"]),
  /** The name of the database. */
  database: text,
  /** The user that Hyperdrive logs in as. */
  user: text,
};

const originSchema = v.union([
  /** A database with a public address. */
  v.strictObject({
    ...database,
    host: v.string(),
    port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65_535)),
  }),
  /** A database behind a tunnel that Access protects. */
  v.strictObject({
    ...database,
    host: v.string(),
    /** The client ID of the Access service token. */
    access_client_id: v.string(),
  }),
  /** A database that a Workers VPC service reaches. */
  v.strictObject({
    ...database,
    /** The ID of the Workers VPC service. */
    service_id: v.string(),
  }),
]);

const seconds = v.pipe(v.number(), v.integer(), v.minValue(0));

const cachingSchema = v.strictObject({
  /** Whether caching is off. Cloudflare refuses durations with `true`. */
  disabled: v.exactOptional(v.boolean()),
  /** How long an answer is served from the cache. At most 3600. */
  max_age: v.exactOptional(v.pipe(seconds, v.maxValue(3600))),
  /** How much longer a stale answer can be served while it is refreshed. */
  stale_while_revalidate: v.exactOptional(seconds),
});

const mtlsSchema = v.strictObject({
  /** The CA certificate that verifies the certificate of the database. */
  ca_certificate_id: v.exactOptional(v.pipe(v.string(), v.minLength(1))),
  /** The client certificate that Hyperdrive presents to the database. */
  mtls_certificate_id: v.exactOptional(v.pipe(v.string(), v.minLength(1))),
  /** The first three are for Postgres, and the others for MySQL. */
  sslmode: v.exactOptional(
    v.picklist([
      "require",
      "verify-ca",
      "verify-full",
      "REQUIRED",
      "VERIFY_CA",
      "VERIFY_IDENTITY",
    ]),
  ),
});

export type HyperdriveOrigin = v.InferOutput<typeof originSchema>;
export type HyperdriveCaching = v.InferOutput<typeof cachingSchema>;
export type HyperdriveMtls = v.InferOutput<typeof mtlsSchema>;

export type HyperdriveConfigKey = { AccountId: string; ConfigId: string };

export type HyperdriveConfigUpdateParams = {
  ConfigName: string;
  Origin: HyperdriveOrigin;
  Password: string;
  AccessClientSecret?: string;
  Caching?: HyperdriveCaching;
  Mtls?: HyperdriveMtls;
  OriginConnectionLimit?: number;
};

export type HyperdriveConfigCreateParams = HyperdriveConfigUpdateParams & {
  AccountId: string;
};

export type HyperdriveConfigSchema = {
  Key: HyperdriveConfigKey;
  CreateParams: HyperdriveConfigCreateParams;
  UpdateParams: HyperdriveConfigUpdateParams;
  ReadResult: {};
};

const hyperdriveConfig = resource<HyperdriveConfigSchema>({
  type: "cloudflare/hyperdrive/HyperdriveConfig",
  provider: "@notation/cloudflare/resources",
  deletes: "ID, which Workers use to reach the database",
  untested: true,
});

const hyperdriveConfigSchema = hyperdriveConfig.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A Hyperdrive configuration can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  ConfigId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name of the configuration. It is unique in the account. */
  ConfigName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.maxLength(2048),
      v.regex(
        /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
        "A Hyperdrive configuration name can have lowercase letters, digits and hyphens, and can't start or end with a hyphen.",
      ),
    ),
  },
  /** The database, and how Hyperdrive reaches it. */
  Origin: {
    propertyType: "param",
    presence: "required",
    value: originSchema,
  },
  /** The password of the database user. Cloudflare never returns it. */
  Password: {
    propertyType: "param",
    presence: "required",
    sensitive: true,
    value: text,
  },
  /** The client secret of the Access service token in `Origin`. */
  AccessClientSecret: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** How Hyperdrive caches the answers of queries that only read. */
  Caching: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: cachingSchema,
  },
  /**
   * How Hyperdrive secures the connection to the database. An origin with a
   * `service_id` can't have it.
   */
  Mtls: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: mtlsSchema,
  },
  /**
   * About how many connections Hyperdrive opens to the database, at least 5.
   * The maximum depends on the plan. Cloudflare can't unset it.
   */
  OriginConnectionLimit: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(5)),
  },
} as const);

const keyRequest = (key: HyperdriveConfigKey) => ({
  account_id: key.AccountId,
  hyperdrive_id: key.ConfigId,
});

// A caching object replaces the whole object, and what it leaves out gets its
// default. `disabled` is explicit, because the blueprint doesn't cover an empty
// object.
const cachingRequest = (caching: HyperdriveCaching = {}) => ({
  disabled: false,
  ...caching,
});

/** Returns the members of `stored` that config can set and that have a value. */
function pick<T extends object>(stored: object, names: readonly string[]): T {
  return Object.fromEntries(
    Object.entries(stored).filter(
      ([name, value]) => names.includes(name) && value != null,
    ),
  ) as T;
}

/**
 * Returns what Cloudflare has for the members that config sets, because it isn't
 * known if Cloudflare returns other members for a tunnel or a VPC service.
 */
const readOrigin = (
  stored: GetConfigOutput["origin"],
  desired: HyperdriveOrigin | undefined,
) =>
  pick<HyperdriveOrigin>(
    stored,
    Object.keys(
      desired ?? {
        ...originSchema.options[0].entries,
        ...originSchema.options[1].entries,
        ...originSchema.options[2].entries,
      },
    ),
  );

/** Leaves out `disabled: false`, unless config sets it. */
function readCaching(
  stored: GetConfigOutput["caching"],
  desired: HyperdriveCaching = {},
): HyperdriveCaching {
  const { disabled, ...durations } = pick<HyperdriveCaching>(
    stored,
    Object.keys(cachingSchema.entries),
  );
  return disabled || desired.disabled !== undefined
    ? { disabled: disabled ?? false, ...durations }
    : durations;
}

const originKind = (origin: HyperdriveOrigin) =>
  "service_id" in origin
    ? "a VPC service"
    : "access_client_id" in origin
      ? "a tunnel"
      : "a public address";

/**
 * Untested. Replacement is disabled. The database that Workers reach through
 * Hyperdrive, with its caching, TLS and connection settings. Cloudflare connects
 * to the database before it accepts a new or changed origin.
 *
 * Leaves out `integration`, which takes a PlanetScale database instead of an
 * origin. The blueprint doesn't know what a read returns for it.
 *
 * Follows the blueprint `cloudflare/hyperdrive/config` at version 1.0.1.
 */
export const HyperdriveConfig = hyperdriveConfigSchema.defineOperations({
  create: async (params) => {
    try {
      const { id } = await hyperdrive.createConfig({
        account_id: params.AccountId,
        name: params.ConfigName,
        origin: {
          ...params.Origin,
          password: params.Password,
          access_client_secret: params.AccessClientSecret,
        },
        caching: cachingRequest(params.Caching),
        // Cloudflare refuses `mtls` for a VPC service.
        mtls:
          params.Mtls && Object.keys(params.Mtls).length
            ? params.Mtls
            : undefined,
        origin_connection_limit: params.OriginConnectionLimit,
      });
      return { ConfigId: id };
    } catch (error) {
      const known = matchError(error, hyperdrive.createConfig);
      // A plain error, because deploy takes over an existing resource after a
      // ResourceAlreadyExistsError.
      if (known?.kind === "already exists") {
        throw new Error(
          `The account already has a Hyperdrive configuration with the name ${params.ConfigName}. Use another name, or delete the configuration in Cloudflare if no Worker uses it. An earlier deploy that stopped partway may have made it.`,
          { cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async (key, _context, params) => {
    let config: GetConfigOutput;
    try {
      config = await hyperdrive.getConfig(keyRequest(key));
    } catch (error) {
      const known = matchError(error, hyperdrive.getConfig);
      if (known?.kind === "not found") {
        throw new ResourceNotFoundError(
          "Hyperdrive configuration was not found",
        );
      }
      throw mapToStandardError(error, { known });
    }
    return {
      ...key,
      ConfigName: config.name,
      Origin: readOrigin(config.origin, params?.Origin),
      Caching: readCaching(config.caching, params?.Caching),
      Mtls: pick<HyperdriveMtls>(config.mtls, Object.keys(mtlsSchema.entries)),
      OriginConnectionLimit: config.origin_connection_limit,
    };
  },

  // A PATCH keeps what the request leaves out. Without `origin` and `mtls`, it
  // also works while the database is down.
  update: async (key, patch, params) => {
    const originChanged =
      "Origin" in patch || "Password" in patch || "AccessClientSecret" in patch;
    try {
      await hyperdrive.editConfig({
        ...keyRequest(key),
        name: params.ConfigName,
        // A credential that didn't change is undefined, and Cloudflare keeps it.
        origin: originChanged
          ? {
              ...params.Origin,
              password: params.Password,
              access_client_secret: params.AccessClientSecret,
            }
          : undefined,
        caching:
          "Caching" in patch ? cachingRequest(params.Caching) : undefined,
        mtls: "Mtls" in patch ? (params.Mtls ?? {}) : undefined,
        origin_connection_limit: params.OriginConnectionLimit,
      });
    } catch (error) {
      const known = matchError(error, hyperdrive.editConfig);
      throw mapToStandardError(error, { known });
    }
  },

  delete: async (key) => {
    try {
      await hyperdrive.deleteConfig(keyRequest(key));
    } catch (error) {
      const known = matchError(error, hyperdrive.deleteConfig);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  deriveParams: () => ({ AccountId: accountId() }),

  rejectChange: (previous, desired) => {
    if (!desired) return undefined;
    if (
      previous.OriginConnectionLimit !== undefined &&
      desired.OriginConnectionLimit === undefined
    ) {
      return "OriginConnectionLimit can't be removed, because Cloudflare keeps the last limit. Set it to another value instead.";
    }
    if (
      previous.Mtls?.mtls_certificate_id !== undefined &&
      !isUnknownAfterApply(desired.Mtls) &&
      desired.Mtls?.mtls_certificate_id === undefined
    ) {
      return "Mtls.mtls_certificate_id can't be removed, because it isn't known if Cloudflare allows it. Set it to another certificate instead.";
    }
    if (previous.Origin && !isUnknownAfterApply(desired.Origin)) {
      const before = originKind(previous.Origin);
      const after = originKind(desired.Origin);
      if (before !== after) {
        return `Origin can't change from ${before} to ${after}, because it isn't known how Cloudflare handles it. Declare another configuration with a new resource ID instead.`;
      }
    }
    return undefined;
  },
});

export type HyperdriveConfigInstance = InstanceType<typeof HyperdriveConfig>;
