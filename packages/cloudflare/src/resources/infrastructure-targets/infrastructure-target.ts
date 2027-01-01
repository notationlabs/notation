// Checking level: standard
import { isIPv4, isIPv6 } from "node:net";
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  CreateTargetInput,
  GetTargetOutput,
  UpdateTargetInput,
} from "@notation/blueprints-cloudflare/infrastructure-targets";
import { values } from "@notation/blueprints-cloudflare/infrastructure-targets/target";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { infrastructureTargets } from "src/api/infrastructure-targets";
import { storedIPv6 } from "src/resources/dns/stored-form";
import { isPending } from "src/resources/is-pending";

// Cloudflare fills in the default network for an address without one, and
// returns its ID. A config without the ID would then differ on every deploy.
const addressSchema = <T extends v.GenericSchema<string>>(address: T) =>
  v.strictObject({
    ip_addr: address,
    /** The ID of the virtual network that has the address. */
    virtual_network_id: v.string(),
  });

const ipSchema = v.pipe(
  v.strictObject({
    ipv4: v.exactOptional(addressSchema(v.pipe(v.string(), v.ipv4()))),
    ipv6: v.exactOptional(
      addressSchema(
        v.pipe(
          v.string(),
          // It isn't known whether Cloudflare rewrites other forms.
          v.check(
            (address) =>
              /^[0-9a-f:]+$/.test(address) &&
              isIPv6(address) &&
              storedIPv6(address) === address,
            "Write the IPv6 address in lowercase and in its shortest form, such as fd00::7.",
          ),
        ),
      ),
    ),
  }),
  v.check(
    (ip) => Boolean(ip.ipv4 || ip.ipv6),
    "Set ipv4, ipv6 or both. Leave Ip out for a hostname target.",
  ),
);

export type InfrastructureTargetIp = v.InferOutput<typeof ipSchema>;

export type InfrastructureTargetKey = {
  AccountId: string;
  TargetId: string;
};

export type InfrastructureTargetUpdateParams = {
  Hostname: string;
  Ip?: InfrastructureTargetIp;
  Tags?: Record<string, string>;
};

export type InfrastructureTargetCreateParams =
  InfrastructureTargetUpdateParams & {
    AccountId: string;
    TargetType?: (typeof values)["target_type"][number];
  };

export type InfrastructureTargetReadResult = {};

export type InfrastructureTargetSchema = {
  Key: InfrastructureTargetKey;
  CreateParams: InfrastructureTargetCreateParams;
  UpdateParams: InfrastructureTargetUpdateParams;
  ReadResult: InfrastructureTargetReadResult;
};

const infrastructureTarget = resource<InfrastructureTargetSchema>({
  type: "cloudflare/infrastructure-targets/InfrastructureTarget",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const infrastructureTargetItems = {
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A target can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  /** The ID that Cloudflare gives the target. */
  TargetId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * For an IP target, a label that applications select it by, which doesn't
   * have to be unique. For a hostname target, the hostname that users connect
   * to.
   */
  Hostname: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      // Cloudflare ignores the case of an IP target's label, but it isn't
      // known whether a read returns the label in lowercase.
      v.regex(
        /^(?=.{1,255}$)[a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_])?$/,
        "Use lowercase letters, digits, hyphens, periods and underscores, with a letter, a digit or an underscore at each end.",
      ),
    ),
  },
  /** The addresses of an IP target. A hostname target has none. */
  Ip: {
    propertyType: "param",
    presence: "optional",
    value: ipSchema,
  },
  /** Tags that applications can select the target by. Defaults to none. */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /**
   * `"ip"` for a server that users reach by its address, or `"hostname"` for
   * one that they reach by its name. Defaults to `"ip"`.
   */
  TargetType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: "ip",
    value: v.picklist(values.target_type),
  },
} as const;

/**
 * Checks the params together. A new TargetType deletes the target before it
 * creates the new one, so a mistake that only Cloudflare reports would leave
 * the user without a target.
 */
function checkParams(config: Partial<InfrastructureTargetCreateParams>): void {
  if (isPending(config, "TargetType")) return;
  const hostname = isPending(config, "Hostname") ? undefined : config.Hostname;
  const fail = (type: string, reason: string): never => {
    throw new Error(`The ${type} target ${hostname ?? "(unknown)"} ${reason}.`);
  };
  // An address can contain an output that isn't known yet.
  const hasIp = isPending(config, "Ip") || config.Ip !== undefined;

  if (config.TargetType === "hostname") {
    if (hasIp) {
      fail("hostname", 'can\'t have Ip. Remove Ip, or set TargetType to "ip"');
    }
    if (hostname && isIPv4(hostname)) {
      fail("hostname", "can't have an IP address as its Hostname");
    }
    return;
  }
  if (!hasIp) fail("IP", 'needs Ip. Set Ip, or set TargetType to "hostname"');
  if (hostname?.includes("_")) {
    fail("IP", "can't have an underscore in its Hostname");
  }
  // The blueprint gives both 253 and 255 as the limit.
  if (hostname && hostname.length > 253) {
    fail("IP", "can't have a Hostname of more than 253 characters");
  }
}

const createRequest = (
  params: InfrastructureTargetCreateParams,
): CreateTargetInput => ({
  account_id: params.AccountId,
  hostname: params.Hostname,
  ip: params.Ip,
  tags: params.Tags,
  target_type: params.TargetType,
});

// The update replaces the target, so it clears what the request leaves out.
const updateRequest = (
  key: InfrastructureTargetKey,
  params: InfrastructureTargetCreateParams,
): UpdateTargetInput => ({
  ...keyRequest(key),
  hostname: params.Hostname,
  ip: params.Ip,
  tags: params.Tags ?? {},
  target_type: params.TargetType,
});

const keyRequest = (key: InfrastructureTargetKey) => ({
  account_id: key.AccountId,
  target_id: key.TargetId,
});

/**
 * Returns the addresses that a target has, or `undefined` for a hostname
 * target. The blueprint doesn't say how Cloudflare returns a family that the
 * target has no address of, so one without an address counts as absent.
 */
function readIp(
  ip: Partial<GetTargetOutput["ip"]> | null | undefined,
): InfrastructureTargetIp | undefined {
  const read: InfrastructureTargetIp = {};
  for (const family of ["ipv4", "ipv6"] as const) {
    const address = ip?.[family];
    if (!address?.ip_addr) continue;
    read[family] = {
      ip_addr: address.ip_addr,
      virtual_network_id: address.virtual_network_id,
    };
  }
  return read.ipv4 || read.ipv6 ? read : undefined;
}

/** The blueprint lists no errors, so only an HTTP 404 says that none exists. */
const isMissing = (error: unknown) =>
  !matchError(error) && errorMetadata(error)?.status === 404;

/**
 * A server that users reach through Access for Infrastructure, named by its IP
 * addresses or its hostname.
 *
 * Follows the blueprint `cloudflare/infrastructure-targets/target` at version
 * 1.0.0.
 */
export const InfrastructureTarget = infrastructureTarget
  .defineSchema(infrastructureTargetItems)
  .defineOperations({
    create: async (params) => {
      try {
        const output = await infrastructureTargets.createTarget(
          createRequest(params),
        );
        if (!output?.id) {
          throw new Error(
            "Create did not return TargetId. Check the provider before retrying.",
          );
        }
        return { TargetId: output.id };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      let output: GetTargetOutput | undefined;
      try {
        output = await infrastructureTargets.getTarget(keyRequest(key));
      } catch (error) {
        if (!isMissing(error)) throw mapToStandardError(error);
      }
      if (!output) {
        throw new ResourceNotFoundError("InfrastructureTarget was not found");
      }
      // TargetType is left out, because Cloudflare can't change it.
      return {
        ...key,
        Hostname: output.hostname,
        Ip: readIp(output.ip),
        Tags: output.tags ?? {},
      };
    },

    update: async (key, _patch, params) => {
      try {
        await infrastructureTargets.updateTarget(updateRequest(key, params));
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      try {
        await infrastructureTargets.deleteTarget(keyRequest(key));
      } catch (error) {
        if (!isMissing(error)) throw mapToStandardError(error);
      }
    },

    deriveParams: ({ config }) => {
      checkParams(config);
      return { AccountId: accountId() };
    },
  });

export type InfrastructureTargetInstance = InstanceType<
  typeof InfrastructureTarget
>;
