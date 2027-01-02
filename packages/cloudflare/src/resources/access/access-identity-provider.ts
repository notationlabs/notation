// Checking level: untested
import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import {
  containsUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError, errorMetadata } from "@notation/blueprints-core";
import type {
  CreateIdentityProviderInput,
  GetIdentityProviderOutput,
} from "@notation/blueprints-cloudflare/access";
import { values } from "@notation/blueprints-cloudflare/access/identity-provider";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { access } from "src/api/access";
import {
  readSettings,
  unmanagedSettings,
  withUnmanaged,
} from "src/resources/utils/settings";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";

export type AccessIdentityProviderKey = {
  AccountId: string;
  IdentityProviderId: string;
};

export type AccessIdentityProviderUpdateParams = {
  Config: v.InferOutput<typeof configSchema>;
  ClientSecret?: string;
  IdentityProviderName: string;
  SamlCertificateSetId?: string;
  ScimConfig?: v.InferOutput<typeof scimConfigSchema>;
  Type: (typeof values)["type"][number];
};

export type AccessIdentityProviderCreateParams =
  AccessIdentityProviderUpdateParams & { AccountId: string };

export type AccessIdentityProviderReadResult = {};

export type AccessIdentityProviderSchema = {
  Key: AccessIdentityProviderKey;
  CreateParams: AccessIdentityProviderCreateParams;
  UpdateParams: AccessIdentityProviderUpdateParams;
  ReadResult: AccessIdentityProviderReadResult;
};

const accessIdentityProvider = resource<AccessIdentityProviderSchema>({
  type: "cloudflare/access/AccessIdentityProvider",
  provider: "@notation/cloudflare/resources",
  deletes: "ID, which policies use, and its users' way to log in",
  untested: true,
});

const configSchema = v.object({
  /** Your OAuth Client ID */
  client_id: v.optional(v.string()),
  /** OAuth scopes to request. */
  scopes: v.optional(v.array(v.string())),
  /** Custom claims */
  claims: v.optional(v.array(v.string())),
  /** The claim name for email in the id_token response. */
  email_claim_name: v.optional(v.string()),
  /** Should Cloudflare try to load authentication contexts from your account */
  conditional_access_enabled: v.optional(v.boolean()),
  /** Your Azure directory uuid */
  directory_id: v.optional(v.string()),
  /** Indicates the type of user interaction that is required. prompt=login forces the user to enter their credentials on that request, negating single-sign on. prompt=none is the opposite. */
  prompt: v.optional(v.picklist(values["config.prompt"])),
  /** Should Cloudflare try to load groups from your account */
  support_groups: v.optional(v.boolean()),
  /** Your centrify account url */
  centrify_account: v.optional(v.string()),
  /** Your centrify app id */
  centrify_app_id: v.optional(v.string()),
  /** Your companies TLD */
  apps_domain: v.optional(v.string()),
  /** Whether to use a previously authenticated Access email as a Google login hint when exactly one email matches the Workspace domain. */
  use_login_hint: v.optional(v.boolean()),
  /** The authorization_endpoint URL of your IdP */
  auth_url: v.optional(v.string()),
  /** The jwks_uri endpoint of your IdP to allow the IdP keys to sign the tokens */
  certs_url: v.optional(v.string()),
  /** Enable Proof Key for Code Exchange (PKCE) */
  pkce_enabled: v.optional(v.boolean()),
  /** Use PKCE without client authentication. */
  public_client: v.optional(v.boolean()),
  /** The token_endpoint URL of your IdP. */
  token_url: v.optional(v.string()),
  /** The issuer URL from the Duo Generic OIDC Relying Party metadata. */
  issuer_url: v.optional(v.string()),
  /** Your okta authorization server id */
  authorization_server_id: v.optional(v.string()),
  /** Your okta account url */
  okta_account: v.optional(v.string()),
  /** Your OneLogin account url */
  onelogin_account: v.optional(v.string()),
  /** Your PingOne environment identifier */
  ping_env_id: v.optional(v.string()),
  /** A list of SAML attribute names that will be added to your signed JWT token and can be used in SAML policy rules. */
  attributes: v.optional(v.array(v.string())),
  /** The attribute name for email in the SAML response. */
  email_attribute_name: v.optional(v.string()),
  /** Enable SAML assertion encryption. */
  enable_encryption: v.optional(v.boolean()),
  /** Asks the IdP to reauthenticate the user for each SAML authentication request. */
  force_authn: v.optional(v.boolean()),
  /** Add a list of attribute names that will be returned in the response header from the Access callback. */
  header_attributes: v.optional(
    v.array(
      v.object({
        /** attribute name from the IDP */
        attribute_name: v.optional(v.string()),
        /** header that will be added on the request to the origin */
        header_name: v.optional(v.string()),
      }),
    ),
  ),
  /** X509 certificate to verify the signature in the SAML authentication response. */
  idp_public_certs: v.optional(v.array(v.string())),
  /**
   * The maximum URL length the IdP accepts for the SSO redirect URL.
   *
   * Constraint: 512 to 100000
   */
  max_sso_url_length: v.optional(v.pipe(v.number(), v.integer())),
  /** HTTPS URL of the IdP's SAML metadata document from which Access reads the signing certificates used to verify SAML authentication responses. */
  metadata_url: v.optional(v.string()),
  /** Sign the SAML authentication request with Access credentials. */
  sign_request: v.optional(v.boolean()),
  /** URL to send the SAML authentication requests to */
  sso_target_url: v.optional(v.string()),
  /** When enabled, only users who are members of your Cloudflare account can authenticate through this identity provider. */
  restrict_to_account_members: v.optional(v.boolean()),
  /** When enabled, the Access login page automatically prompts the user to authenticate with a passkey. */
  login_page_auto_prompt: v.optional(v.boolean()),
});

const scimConfigSchema = v.object({
  /** A flag to enable or disable SCIM for the identity provider. */
  enabled: v.optional(v.boolean()),
  /** Indicates how a SCIM event updates a user identity used for policy evaluation. */
  identity_update_behavior: v.optional(
    v.picklist(values["scim_config.identity_update_behavior"]),
  ),
  /** A flag to remove a user's seat in Zero Trust when they have been deprovisioned in the Identity Provider. */
  seat_deprovision: v.optional(v.boolean()),
  /** A flag to enable revoking a user's session in Access and Gateway when they have been deprovisioned in the Identity Provider. */
  user_deprovision: v.optional(v.boolean()),
});

const accessIdentityProviderItems = {
  /**
   * The account that owns the identity provider.
   *
   * Constraint: at most 32 characters
   */
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "An identity provider can't move to another account. Replacing it would delete its ID, which policies use. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  /**
   * The ID of the identity provider.
   *
   * Constraint: at most 36 characters
   */
  IdentityProviderId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The settings of the identity provider. The members depend on `type`. */
  Config: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.any(),
      v.check(
        (value) => value?.["client_secret"] === undefined,
        "Set the client secret as ClientSecret, next to Config",
      ),
      configSchema,
    ),
  },
  /**
   * Your OAuth client secret, for a type that needs one, such as `google`,
   * `github` or `okta`. It must be a credential, because deploy would save
   * plain text in the state. Cloudflare doesn't return it, so deploy can't
   * notice that someone changed it.
   */
  ClientSecret: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.pipe(v.string(), v.nonEmpty("ClientSecret can't be empty.")),
  },
  /**
   * The name of the identity provider, shown to users on the login page.
   *
   * Constraint: At most 350 characters.
   */
  IdentityProviderName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The UID of the SAML encryption certificate set assigned to this Identity Provider. */
  SamlCertificateSetId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** The configuration settings for enabling a System for Cross-Domain Identity Management (SCIM) with the identity provider. */
  ScimConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.any(),
      v.check(
        (value) => value?.["secret"] === undefined,
        "This resource doesn't support secret",
      ),
      scimConfigSchema,
    ),
  },
  /** The kind of identity provider, which decides the members of `config`. */
  Type: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.type),
  },
} as const;

const request = (
  params: AccessIdentityProviderUpdateParams,
): Omit<CreateIdentityProviderInput, "account_id"> => ({
  config:
    params.ClientSecret === undefined
      ? params.Config
      : { ...params.Config, client_secret: params.ClientSecret },
  name: params.IdentityProviderName,
  saml_certificate_set_id: params.SamlCertificateSetId,
  scim_config: params.ScimConfig,
  type: params.Type,
});

const keyRequest = (key: AccessIdentityProviderKey) => ({
  identity_provider_id: key.IdentityProviderId,
  account_id: key.AccountId,
});

/**
 * Leaves out the members that only Cloudflare sets, and the secrets. Also leaves
 * out a param that `desired` doesn't have, so that the state shows which ones an
 * update can remove.
 */
const readParams = (
  output: NonNullable<GetIdentityProviderOutput>,
  desired?: AccessIdentityProviderUpdateParams,
) => ({
  Config: readSettings(configSchema, output.config, desired?.Config) ?? {},
  IdentityProviderName: output.name,
  SamlCertificateSetId:
    desired && desired.SamlCertificateSetId === undefined
      ? undefined
      : output.saml_certificate_set_id || undefined,
  ScimConfig:
    desired && desired.ScimConfig === undefined
      ? undefined
      : readSettings(scimConfigSchema, output.scim_config, desired?.ScimConfig),
  Type: output.type,
});

const updatable = [
  "Config",
  "IdentityProviderName",
  "SamlCertificateSetId",
  "ScimConfig",
  "Type",
] as const;

/**
 * Whether anything but the client secret changes, apart from a value that plan
 * doesn't know yet.
 */
const changes = (
  from: Partial<AccessIdentityProviderUpdateParams>,
  to: AccessIdentityProviderUpdateParams,
) =>
  updatable.some(
    (name) =>
      !containsUnknownAfterApply(to[name]) &&
      !isDeepStrictEqual(from[name], to[name]),
  );

/** The members that only Cloudflare sets, and the secrets. */
const outputs = ["client_secret", "redirect_url", "scim_base_url", "secret"];

/**
 * Returns the settings that an update has to send back, because the config can't
 * have them. Throws for a setting that isn't known to be safe to send back. An
 * update would remove it, and it could be one that limits who can log in.
 */
function unknownSettings(live: NonNullable<GetIdentityProviderOutput>) {
  const unknown = (schema: v.GenericSchema, settings: unknown) =>
    Object.entries(unmanagedSettings(schema, settings)).filter(
      ([name, value]) =>
        !outputs.includes(name) && (value === false || !isEmpty(value)),
    );
  const config = unknown(configSchema, live.config);
  const scim = unknown(scimConfigSchema, live.scim_config);
  const names = [
    ...config,
    ...scim.filter(([name]) => name !== "group_member_deprovision"),
  ]
    .filter(([, value]) => value !== false)
    .map(([name]) => name);
  if (names.length) {
    throw new Error(
      `The identity provider ${live.name} has settings that notation doesn't know: ${names.join(", ")}. An update would remove them, which could let more users log in. Change the provider in the Cloudflare dashboard, and make the same change in code.`,
    );
  }
  return {
    Config: Object.fromEntries(config),
    ScimConfig: Object.fromEntries(scim),
  };
}

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === false ||
  value === "" ||
  (typeof value === "object" && Object.keys(value).length === 0);

/**
 * Returns the params for an update, which replaces the whole identity provider.
 * Keeps the live value of everything that the code hasn't changed, because
 * someone else could have made it stricter. The next deploy shows the
 * difference as drift, and then the update restores what the code has.
 *
 * Throws if the code changes `Config` or `ScimConfig` and leaves out a setting
 * that someone else has made there. Without it, more users could log in.
 */
function nextParams(
  live: AccessIdentityProviderUpdateParams,
  last: Partial<AccessIdentityProviderUpdateParams>,
  patch: object,
  params: AccessIdentityProviderUpdateParams,
): AccessIdentityProviderUpdateParams {
  const lost: string[] = [];

  const merge = (path: "Config" | "ScimConfig") => {
    const from: Record<string, unknown> = live[path] ?? {};
    const before: Record<string, unknown> = last[path] ?? {};
    const to: Record<string, unknown> = params[path] ?? {};
    // Otherwise the update repairs drift, or finishes an update that failed.
    const isChanged = !isDeepStrictEqual(last[path], params[path]);
    const merged = { ...to };
    for (const [name, value] of Object.entries(from)) {
      if (to[name] === undefined) {
        const isRemoved = isChanged && isDeepStrictEqual(before[name], value);
        const isDefault =
          name === "identity_update_behavior" && value === "no_action";
        if (!isRemoved && !isDefault && !isEmpty(value)) {
          lost.push(`${path}.${name}`);
        }
      } else if (isChanged && isDeepStrictEqual(before[name], to[name])) {
        merged[name] = value;
      }
    }
    return merged;
  };

  /** Whether the code has just removed a param. */
  const isRemoved = (name: "SamlCertificateSetId" | "ScimConfig") => {
    // After an update that failed, the patch can name a param that the code
    // never had. The state has only those that it had.
    if (!(name in patch) || last[name] === undefined) return false;
    if (live[name] !== undefined && !isDeepStrictEqual(live[name], last[name]))
      lost.push(name);
    return true;
  };

  const next = {
    ...params,
    // The settings of another type don't apply.
    Config: !("Config" in patch || "Type" in patch)
      ? live.Config
      : live.Type === params.Type
        ? (merge("Config") as AccessIdentityProviderUpdateParams["Config"])
        : params.Config,
    IdentityProviderName:
      "IdentityProviderName" in patch
        ? params.IdentityProviderName
        : live.IdentityProviderName,
    SamlCertificateSetId:
      params.SamlCertificateSetId === undefined
        ? isRemoved("SamlCertificateSetId")
          ? undefined
          : live.SamlCertificateSetId
        : "SamlCertificateSetId" in patch
          ? params.SamlCertificateSetId
          : (live.SamlCertificateSetId ?? params.SamlCertificateSetId),
    ScimConfig:
      params.ScimConfig === undefined
        ? isRemoved("ScimConfig")
          ? undefined
          : live.ScimConfig
        : "ScimConfig" in patch
          ? (merge("ScimConfig") as typeof params.ScimConfig)
          : (live.ScimConfig ?? params.ScimConfig),
    Type: "Type" in patch ? params.Type : live.Type,
  };
  if (lost.length === 0) return next;
  throw new Error(
    `The identity provider ${live.IdentityProviderName} has settings that someone made outside deploy, and that your code leaves out: ${lost.join(", ")}. An update would remove them, which could let more users log in or keep their access. Add them to your code, or remove them in the Cloudflare dashboard.`,
  );
}

/** Stands in for the client secret, which Cloudflare doesn't return. */
const NOT_RETURNED = "(not returned)";

// It isn't known if a PUT without the secret keeps it. If Cloudflare removed it,
// nobody could log in.
const NEEDS_SECRET =
  "Each update of an identity provider has to send its ClientSecret, and deploy only has the value when the credential changes. Change the credential in the same deploy. For a secret from sources.Env, set `version` in its config to a new value, such as the date. The secret itself can stay the same.";

/**
 * Throws if the config gives the secret as plain text. A credential is a getter
 * in the config that `deriveParams` receives, and so is a value that deploy
 * doesn't know yet, which it checks later.
 */
function refusePlainSecret(config: object): void {
  const secret = Object.getOwnPropertyDescriptor(config, "ClientSecret")?.value;
  if (secret === undefined) return;
  throw new Error(
    "ClientSecret must be a credential, such as the credentials.value of sources.Env. Notation would save plain text in its state.",
  );
}

/**
 * Untested. Replacement is disabled. A login method that Access offers to
 * users, such as Microsoft Entra ID, Okta, a generic SAML or OIDC provider, or
 * a one-time PIN.
 *
 * An update keeps what someone set outside deploy, if your code didn't change
 * that setting. It fails if your code changes `Config` or `ScimConfig`, and
 * leaves out a setting that someone made there. The error names the setting.
 *
 * Follows the blueprint `cloudflare/access/identity-provider` at version 1.0.0.
 */
export const AccessIdentityProvider = accessIdentityProvider
  .defineSchema(accessIdentityProviderItems)
  .defineOperations({
    create: async (params) => {
      try {
        const output = await access.createIdentityProvider({
          account_id: params.AccountId,
          ...request(params),
        });
        if (output == null || output.id == null || output.id === "") {
          throw new Error(
            "Create did not return IdentityProviderId. Check the provider before retrying.",
          );
        }
        return { IdentityProviderId: output.id };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, _context, params) => {
      let output: GetIdentityProviderOutput | undefined;
      try {
        output = await access.getIdentityProvider(keyRequest(key));
      } catch (error) {
        const known =
          matchError(error, access.getIdentityProvider) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      if (!output) {
        throw new ResourceNotFoundError("AccessIdentityProvider was not found");
      }
      const live = readParams(output, params);
      // Deploy repairs a changed identity provider with an update, which needs
      // the secret. It loads the secret if the read returns another one.
      const needsSecret =
        params?.ClientSecret !== undefined && changes(live, params);
      return {
        ...key,
        ...live,
        ...(needsSecret && { ClientSecret: NOT_RETURNED }),
      };
    },

    // The PUT turns off SCIM, and with it the removal of deprovisioned users, if
    // the request leaves out `scim_config`.
    update: async (key, patch, params, state) => {
      // An unchanged credential is there, but undefined.
      const needsSecret =
        Object.hasOwn(params, "ClientSecret") &&
        params.ClientSecret === undefined;
      let unset: Partial<AccessIdentityProviderUpdateParams> = {};
      try {
        const live = await access.getIdentityProvider(keyRequest(key));
        if (!live) throw new Error("Cloudflare didn't return the provider.");
        const current = readParams(live) as AccessIdentityProviderUpdateParams;
        const next = nextParams(current, state, patch, params);
        // After a refused update, going back to the old config changes nothing.
        if (needsSecret) {
          if (!changes(current, next)) return;
          throw new Error(NEEDS_SECRET);
        }
        const unknown = unknownSettings(live);
        unset = Object.fromEntries(
          updatable
            .filter((name) => !isDeepStrictEqual(next[name], params[name]))
            .map((name) => [name, next[name]]),
        );
        const sent = request(next);
        // The config might have just removed SCIM.
        const scim = sent.scim_config
          ? withUnmanaged(
              scimConfigSchema,
              sent.scim_config,
              unknown.ScimConfig,
            )
          : {};
        await access.replaceIdentityProvider({
          ...keyRequest(key),
          ...sent,
          config:
            live.type === next.Type
              ? withUnmanaged(configSchema, sent.config, unknown.Config)
              : sent.config,
          scim_config: Object.keys(scim).length ? scim : undefined,
        });
      } catch (error) {
        throw explainUnsetSettings(mapToStandardError(error), unset);
      }
    },

    delete: async (key) => {
      try {
        await access.deleteIdentityProvider(keyRequest(key));
      } catch (error) {
        const known =
          matchError(error, access.deleteIdentityProvider) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    deriveParams: ({ config }) => {
      refusePlainSecret(config);
      return { AccountId: accountId() };
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this AccessIdentityProvider would delete its ID, which policies use, and its users' way to log in.";
      }
      if (!desired || previous.ClientSecret === undefined) return undefined;
      if (desired.ClientSecret === undefined) {
        return "ClientSecret can't be removed, because it isn't known if Cloudflare then deletes the secret. Declare another identity provider with a new resource ID instead.";
      }
      // Plan can't tell yet if the credential changes, so `update` refuses a
      // change without the value.
      return undefined;
    },
  });

export type AccessIdentityProviderInstance = InstanceType<
  typeof AccessIdentityProvider
>;
