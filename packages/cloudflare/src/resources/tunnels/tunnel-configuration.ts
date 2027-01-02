// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  GetConfigurationOutput,
  PutConfigurationInput,
} from "@notation/blueprints-cloudflare/tunnels";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { tunnels } from "src/api/tunnels";
import { hideSentBack } from "src/resources/utils/sent-back";
import {
  readSettings,
  unmanagedSettings,
  withUnmanaged,
} from "src/resources/utils/settings";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";

// State is JSON, which drops a property that is set to `undefined`, so each
// deploy would see a changed config. `exactOptional` refuses such a property.
const optional = v.exactOptional;

const text = v.pipe(
  v.string(),
  v.nonEmpty("Leave it out instead of leaving it empty."),
);
const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const seconds = count;

// Everything up to the last `@` counts, because the dashboard could hold a
// password that isn't encoded.
const loginPattern = /(?<=:\/\/).*(?=@)/s;

const originRequestSchema = v.strictObject({
  /** Lets in only requests with a valid token from Cloudflare Access. */
  access: optional(
    v.strictObject({
      /** The `Aud` of each Access application that can reach the service. */
      audTag: v.pipe(
        v.array(v.string()),
        v.minLength(1, "audTag needs at least one Access application."),
      ),
      /** Whether `cloudflared` refuses a request without a valid token. */
      required: optional(v.boolean()),
      /** The name of the Zero Trust organization. */
      teamName: text,
    }),
  ),
  /** The path of the CA file for the service's certificate, on the host of `cloudflared`. */
  caPool: optional(text),
  /** How long `cloudflared` waits for a TCP connection, in seconds. */
  connectTimeout: optional(seconds),
  disableChunkedEncoding: optional(v.boolean()),
  http2Origin: optional(v.boolean()),
  /** The `Host` header that `cloudflared` sends to the service. */
  httpHostHeader: optional(text),
  keepAliveConnections: optional(count),
  /** How long an idle connection is kept, in seconds. */
  keepAliveTimeout: optional(seconds),
  /** Uses the hostname of the request as the name in the certificate. */
  matchSNItoHost: optional(v.boolean()),
  noHappyEyeballs: optional(v.boolean()),
  /** Accepts any certificate of the service. */
  noTLSVerify: optional(v.boolean()),
  /** The name that the certificate of the service must have. */
  originServerName: optional(text),
  /** `socks` makes `cloudflared` a SOCKS proxy. */
  proxyType: optional(text),
  /** The time between TCP keepalive packets, in seconds. */
  tcpKeepAlive: optional(seconds),
  /** How long `cloudflared` waits for a TLS handshake, in seconds. */
  tlsTimeout: optional(seconds),
});

const ruleSchema = v.strictObject({
  /**
   * The public hostname, or a wildcard such as `*.example.com`. The blueprint
   * doesn't say how Cloudflare stores capitals or other letters than a to z.
   */
  hostname: optional(
    v.pipe(
      v.string(),
      v.regex(
        /^(\*\.)?[a-z0-9_-]+(\.[a-z0-9_-]+)*$/,
        "A hostname must be in lowercase, without a port or a path, and in Punycode if it has other letters than a to z.",
      ),
    ),
  ),
  /** A regular expression that the path of the request must match. */
  path: optional(text),
  /**
   * Where the request goes, such as `http://localhost:8000`, or
   * `http_status:404` for a fixed answer.
   */
  service: v.pipe(
    text,
    v.check(
      (service) => !loginPattern.test(service),
      "A service can't have an @ after ://, because Notation would save a user name or password there in the state.",
    ),
  ),
  /** Settings for this rule, which override those in `OriginRequest`. */
  originRequest: optional(originRequestSchema),
});

type Rule = v.InferOutput<typeof ruleSchema>;

const matchesAll = (rule: Rule | undefined) =>
  rule?.hostname === undefined && rule?.path === undefined;

const ingressSchema = v.pipe(
  v.array(ruleSchema),
  v.minLength(1, "Ingress needs at least one rule."),
  v.check(
    (rules) => matchesAll(rules.at(-1)),
    'The last rule of Ingress must match every request, so it can\'t have a hostname or a path. For example, end the list with { service: "http_status:404" }.',
  ),
  v.check(
    (rules) => !rules.slice(0, -1).some(matchesAll),
    "Only the last rule of Ingress can leave out both hostname and path, because no request would reach the rules after it.",
  ),
);

export type TunnelOriginRequest = v.InferOutput<typeof originRequestSchema>;
export type TunnelIngressRule = Rule;

export type TunnelConfigurationKey = { AccountId: string; TunnelId: string };

export type TunnelConfigurationUpdateParams = {
  Ingress: TunnelIngressRule[];
  OriginRequest?: TunnelOriginRequest;
};

export type TunnelConfigurationSchema = {
  Key: TunnelConfigurationKey;
  CreateParams: TunnelConfigurationKey & TunnelConfigurationUpdateParams;
  UpdateParams: TunnelConfigurationUpdateParams;
  ReadResult: {};
};

const tunnelConfiguration = resource<TunnelConfigurationSchema>({
  type: "cloudflare/tunnels/TunnelConfiguration",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  requireCreateResult: true,
  // Another tunnel can have its configuration before this one loses it.
  replaceCreatesFirst: true,
});

const tunnelConfigurationSchema = tunnelConfiguration.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A tunnel's configuration can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  /** The ID of a tunnel whose `ConfigSrc` is `cloudflare`. */
  TunnelId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(v.string(), v.nonEmpty("TunnelId can't be empty.")),
  },
  /**
   * What `cloudflared` does with each request. The first rule that matches
   * applies. The last one must match every request.
   */
  Ingress: {
    propertyType: "param",
    presence: "required",
    value: ingressSchema,
  },
  /** How `cloudflared` connects to the services of all rules. */
  OriginRequest: {
    propertyType: "param",
    presence: "optional",
    value: originRequestSchema,
  },
} as const);

const keyRequest = (key: TunnelConfigurationKey) => ({
  account_id: key.AccountId,
  tunnel_id: key.TunnelId,
});

const putRequest = (
  key: TunnelConfigurationKey,
  params: TunnelConfigurationUpdateParams,
): PutConfigurationInput => ({
  ...keyRequest(key),
  config: { ingress: params.Ingress, originRequest: params.OriginRequest },
});

// The blueprints have no error for a missing tunnel or configuration.
const isMissing = (error: unknown) => errorMetadata(error)?.status === 404;

/**
 * Hides a user name and password that someone set outside Notation, because
 * deploy saves what a read returns. Config can't have them, so the rule still
 * differs from config, and deploy repairs it.
 */
const hideLogin = (rule: Rule): Rule => ({
  ...rule,
  service: rule.service?.replace(loginPattern, "hidden"),
});

/**
 * Returns the configuration, or `undefined` if it is empty, as it is for a new
 * tunnel and after a delete.
 */
async function readConfiguration(
  key: TunnelConfigurationKey,
  desired?: TunnelConfigurationUpdateParams,
): Promise<TunnelConfigurationUpdateParams | undefined> {
  let output: GetConfigurationOutput | undefined;
  try {
    output = await tunnels.getConfiguration(keyRequest(key));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw mapToStandardError(error);
  }
  // `warp-routing` is left out, because the blueprint lists it as an output.
  const { ingress, originRequest } = output?.config ?? {};
  if (
    !readSettings(ingressSchema, ingress) &&
    !readSettings(originRequestSchema, originRequest)
  ) {
    return undefined;
  }
  const rules = readSettings(ingressSchema, ingress, desired?.Ingress) ?? [];
  return {
    Ingress: rules.map(hideLogin),
    OriginRequest: readSettings(
      originRequestSchema,
      originRequest,
      desired?.OriginRequest,
    ),
  };
}

/** Throws if the tunnel has a configuration that this create would replace. */
async function checkUnused(key: TunnelConfigurationKey): Promise<void> {
  let tunnel;
  try {
    tunnel = await tunnels.getTunnel(keyRequest(key));
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, tunnels.getTunnel),
    });
  }
  if (tunnel.deleted_at) {
    throw new Error(`The tunnel ${key.TunnelId} was deleted.`);
  }
  // The PUT would change a locally managed tunnel for good, and `cloudflared`
  // would no longer use its configuration file.
  if (!tunnel.remote_config) {
    throw new Error(
      `The tunnel ${key.TunnelId} takes its configuration from cloudflared. Use a tunnel with the ConfigSrc "cloudflare" instead.`,
    );
  }
  if (await readConfiguration(key)) {
    throw new Error(
      `The tunnel ${key.TunnelId} already has a configuration, and deploy doesn't replace one that it didn't make. Put all rules of the tunnel in one TunnelConfiguration. If nothing needs the existing one, or an earlier deploy that stopped made it, reset it with Cloudflare's API and deploy again: DELETE /accounts/${key.AccountId}/cfd_tunnel/${key.TunnelId}/configurations.`,
    );
  }
}

/**
 * The public hostnames of a remotely managed tunnel, and how `cloudflared`
 * reaches the service behind each of them. A tunnel has one configuration, so
 * this resource manages all of it, and an update replaces it.
 *
 * An update keeps the `OriginRequest` settings that someone added outside
 * deploy, if the config leaves out `OriginRequest`, and those that this resource
 * doesn't have, such as `bastionMode`. It removes such a setting from the
 * `originRequest` of a rule, because it replaces all rules. If the config has
 * `OriginRequest`, the update also removes the settings that `OriginRequest`
 * leaves out, such as `access`.
 *
 * Create fails if the tunnel already has a configuration. If someone else makes
 * one between that check and the create, deploy replaces it.
 *
 * Follows the blueprint `cloudflare/tunnels/configuration` at version 1.0.0.
 */
export const TunnelConfiguration = tunnelConfigurationSchema.defineOperations({
  create: async (params) => {
    await checkUnused(params);
    try {
      await tunnels.putConfiguration(putRequest(params, params));
    } catch (error) {
      const known = matchError(error);
      // Deploy would take over the configuration after a
      // ResourceAlreadyExistsError.
      if (known?.kind === "already exists") throw error;
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async (key, _context, params) => {
    const configuration = await readConfiguration(key, params);
    if (!configuration) {
      throw new ResourceNotFoundError("Tunnel configuration was not found");
    }
    return { ...key, ...configuration };
  },

  // The PUT removes what the request leaves out.
  update: async (key, patch, params) => {
    let unset: Partial<TunnelConfigurationUpdateParams> = {};
    let kept: Record<string, unknown> = {};
    try {
      const live = (await tunnels.getConfiguration(keyRequest(key)))?.config
        ?.originRequest;
      kept = unmanagedSettings(originRequestSchema, live);
      unset = unsetSettings<TunnelConfigurationUpdateParams>(
        patch,
        params,
        { OriginRequest: readSettings(originRequestSchema, live) },
        ["OriginRequest"],
      );
      const originRequest = withUnmanaged(
        originRequestSchema,
        unset.OriginRequest ?? params.OriginRequest,
        kept,
      );
      await tunnels.putConfiguration(
        putRequest(key, {
          ...params,
          OriginRequest: Object.keys(originRequest).length
            ? originRequest
            : undefined,
        }),
      );
    } catch (error) {
      throw explainUnsetSettings(
        hideSentBack(mapToStandardError(error), kept),
        unset,
      );
    }
  },

  // Cloudflare keeps the tunnel, and makes its configuration empty.
  delete: async (key) => {
    try {
      await tunnels.deleteConfiguration(keyRequest(key));
    } catch (error) {
      if (isMissing(error)) return;
      throw mapToStandardError(error);
    }
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type TunnelConfigurationInstance = InstanceType<
  typeof TunnelConfiguration
>;
