// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  CreateApplicationInput,
  GetApplicationOutput,
  UpdateApplicationInput,
} from "@notation/blueprints-cloudflare/access";
import { access } from "src/api/access";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { isPending } from "src/resources/is-pending";
import { refuseReplace } from "src/resources/refuse-replace";
import {
  lostSettings,
  ownSettings,
  refuseLostSettings,
  type Limits,
} from "src/resources/utils/lost-limits";
import { storedIpRange } from "./ip-range";

/** The types of an application that protects hostnames or addresses. */
const hostTypes = ["self_hosted", "ssh", "vnc", "rdp"] as const;

const types = [...hostTypes, "infrastructure", "saas", "bookmark"] as const;

export type AccessApplicationType = (typeof types)[number];

const text = v.pipe(v.string(), v.nonEmpty("It can't be empty."));

// The blueprint doesn't say whether Cloudflare keeps outer spaces, so the
// schema refuses them.
const trimmed = v.regex(
  /^([^\s\u0085](.*[^\s\u0085])?)?$/s,
  "It can't start or end with a space or a line break.",
);
const optionalText = v.pipe(v.string(), trimmed);

const isUnique = (items: unknown[]) =>
  new Set(items.map((item) => JSON.stringify(item))).size === items.length;
const unique = <T>() =>
  v.check<T[], string>(isUnique, "It can't have the same entry twice.");

const PUBLIC_URI =
  /^(?=[^/]{1,253}(\/|$))[a-z0-9*]([a-z0-9*.-]*[a-z0-9*])?(\/[^\s?#]*)?$/;
const publicUri = v.pipe(
  v.string(),
  v.regex(
    PUBLIC_URI,
    "It must be a hostname in lowercase, and optionally a path, such as admin.example.com/reports, without a scheme, a port or a query.",
  ),
);

const destinationSchema = v.variant("type", [
  v.strictObject({
    /** A hostname in a zone of the account, and optionally a path. */
    type: v.literal("public"),
    uri: publicUri,
    /** Exact paths that are open to everyone, without a login. */
    overrides: v.exactOptional(
      v.pipe(
        v.array(
          v.strictObject({
            path_pattern: v.pipe(
              v.string(),
              v.startsWith("/"),
              v.maxLength(512),
            ),
            behavior: v.literal("public"),
          }),
        ),
        v.minLength(1, "Leave the list out instead of leaving it empty."),
        v.maxLength(25),
      ),
    ),
  }),
  v.strictObject({
    /** An address range or a hostname that users reach through a tunnel. */
    type: v.literal("private"),
    cidr: v.exactOptional(
      v.pipe(
        v.string(),
        v.check(
          (range) => storedIpRange(range) === range,
          "It must be a range in its shortest form, such as 10.0.0.0/8 or 10.0.0.7/32.",
        ),
      ),
    ),
    hostname: v.exactOptional(
      v.pipe(
        v.string(),
        v.regex(
          /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/,
          "It must be a hostname in lowercase.",
        ),
      ),
    ),
    port_range: v.exactOptional(
      v.pipe(
        v.string(),
        v.regex(/^\d+(-\d+)?$/, "It must be a port or a range of ports."),
      ),
    ),
    l4_protocol: v.exactOptional(v.picklist(["tcp", "udp"])),
    vnet_id: v.exactOptional(text),
  }),
  v.strictObject({
    /** A Worker, by its tag. */
    type: v.picklist(["worker", "preview_worker"]),
    worker_id: text,
  }),
]);

const destinationsSchema = v.pipe(
  v.array(destinationSchema),
  v.check(
    (destinations) =>
      destinations.every(
        (entry) =>
          entry.type !== "private" ||
          (entry.cidr === undefined) !== (entry.hostname === undefined),
      ),
    "A private destination needs either a cidr or a hostname.",
  ),
  // Cloudflare stores a repeated destination once.
  unique(),
);

export type AccessApplicationDestination = v.InferOutput<
  typeof destinationSchema
>;

const corsList = <const Item extends v.GenericSchema>(item: Item) =>
  v.exactOptional(
    v.pipe(
      v.array(item),
      v.minLength(1, "Leave the list out instead of leaving it empty."),
    ),
  );

const corsHeadersSchema = v.strictObject({
  allowed_origins: corsList(text),
  allowed_methods: corsList(
    v.picklist([
      "GET",
      "POST",
      "HEAD",
      "PUT",
      "DELETE",
      "CONNECT",
      "OPTIONS",
      "TRACE",
      "PATCH",
    ]),
  ),
  allowed_headers: corsList(text),
  allow_all_origins: v.exactOptional(v.boolean()),
  allow_all_methods: v.exactOptional(v.boolean()),
  allow_all_headers: v.exactOptional(v.boolean()),
  allow_credentials: v.exactOptional(v.boolean()),
  /** How many seconds a browser keeps the answer. */
  max_age: v.exactOptional(
    v.pipe(v.number(), v.integer(), v.minValue(-1), v.maxValue(86_400)),
  ),
});

type CorsHeaders = v.InferOutput<typeof corsHeadersSchema>;

const attributes = v.record(
  v.string(),
  v.pipe(v.array(text), v.minLength(1, "Give at least one value.")),
);

const selectorSchema = v.pipe(
  v.strictObject({
    /** Attributes of the targets, such as `{ hostname: ["db-1"] }`. */
    target_attributes: v.exactOptional(attributes),
    tags: v.exactOptional(attributes),
  }),
  v.check(
    (selector) => Object.keys(selector).length > 0,
    "A selector needs target_attributes or tags.",
  ),
);

const targetCriterionSchema = v.pipe(
  v.strictObject({
    port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65_535)),
    protocol: v.picklist(["SSH", "RDP"]),
    target_attributes: v.exactOptional(attributes),
    /** Takes a target that matches one of the selectors. */
    include: v.exactOptional(selectorSchema),
    /** Takes only targets that match all of the selectors. */
    require: v.exactOptional(selectorSchema),
    /** Leaves out targets that match one of the selectors. */
    exclude: v.exactOptional(selectorSchema),
  }),
  v.check(
    (entry) =>
      (entry.target_attributes === undefined) !== (entry.include === undefined),
    "An entry needs either target_attributes or include.",
  ),
  v.check(
    (entry) => entry.include !== undefined || !(entry.require || entry.exclude),
    "require and exclude need include.",
  ),
);

export type AccessApplicationTargetCriterion = v.InferOutput<
  typeof targetCriterionSchema
>;

const storedText = v.pipe(text, trimmed);

const samlAppSchema = v.strictObject({
  /** The entity ID of the service provider. */
  sp_entity_id: storedText,
  /** Where the service provider takes the assertion. */
  consumer_service_url: storedText,
  /** What identifies the user. Defaults to `id`. */
  name_id_format: v.exactOptional(v.picklist(["id", "email"])),
  /** Where a login that starts at Access ends. */
  default_relay_state: v.exactOptional(storedText),
  /** A JSONata expression that makes the name ID. */
  name_id_transform_jsonata: v.exactOptional(storedText),
  /** A JSONata expression that makes the attributes. */
  saml_attribute_transform_jsonata: v.exactOptional(storedText),
});

type SamlApp = v.InferOutput<typeof samlAppSchema>;

export type AccessApplicationKey = { AccountId: string; AppId: string };

export type AccessApplicationUpdateParams = {
  AppName: string;
  Type: AccessApplicationType;
  Domain?: string;
  Destinations?: AccessApplicationDestination[];
  Policies?: string[];
  SessionDuration?: string;
  AllowedIdps?: string[];
  AutoRedirectToIdentity?: boolean;
  Tags?: string[];
  AppLauncherVisible?: boolean;
  LogoUrl?: string;
  CustomDenyMessage?: string;
  CustomDenyUrl?: string;
  CustomNonIdentityDenyUrl?: string;
  CorsHeaders?: CorsHeaders;
  OptionsPreflightBypass?: boolean;
  ServiceAuth401Redirect?: boolean;
  ReadServiceTokensFromHeader?: "" | "Authorization";
  EnableBindingCookie?: boolean;
  HttpOnlyCookieAttribute?: boolean;
  SameSiteCookieAttribute?: "" | "strict" | "lax" | "none";
  PathCookieAttribute?: boolean;
  EagerRedirectCookieSetting?: boolean;
  AllowIframe?: boolean;
  SkipInterstitial?: boolean;
  TargetCriteria?: AccessApplicationTargetCriterion[];
  SamlApp?: SamlApp;
};

export type AccessApplicationCreateParams = AccessApplicationUpdateParams & {
  AccountId: string;
};

export type AccessApplicationSchema = {
  Key: AccessApplicationKey;
  CreateParams: AccessApplicationCreateParams;
  UpdateParams: AccessApplicationUpdateParams;
  ReadResult: {
    /** The audience tag, which the origin checks in the JWT from Access. */
    Aud: string;
    /** For `saas`: where the service provider sends the login request. */
    SsoEndpoint?: string;
    /** For `saas`: the entity ID of Access for this application. */
    IdpEntityId?: string;
    /** For `saas`: the certificate, in PEM, that verifies what Access signs. */
    PublicKey?: string;
  };
};

const accessApplication = resource<AccessApplicationSchema>({
  type: "cloudflare/access/AccessApplication",
  provider: "@notation/cloudflare/resources",
  deletes: "audience tag, own policies and certificate authority",
});

const replaceMessage =
  "Deploy doesn't replace an Access application. That would delete its audience tag and its own policies, and everyone could reach the origin in between. To replace it, remove it from code and deploy, then add it back and deploy again.";

// Each optional param has a `default`, so that deploy notices when someone
// sets the field outside notation, and clears it. `limits` has the exceptions. Cloudflare
// leaves out a field that isn't set.
const accessApplicationSchema = accessApplication.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "An Access application can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  AppId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Aud: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  SsoEndpoint: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  IdpEntityId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  PublicKey: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The name of the application. Two applications can have the same name. */
  AppName: {
    propertyType: "param",
    presence: "required",
    value: storedText,
  },
  /**
   * What kind of application Access protects. It decides which other params
   * the application can have.
   */
  Type: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(types),
  },
  /**
   * The hostname, and optionally the path, that the application protects. For
   * a `bookmark`, the URL that it links to.
   */
  Domain: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: v.string(),
  },
  /** Everything that the application protects, when that is more than `Domain`. */
  Destinations: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: destinationsSchema,
  },
  /**
   * The IDs of the reusable policies that decide who gets in. Access evaluates
   * them in this order. Without a policy, the application lets nobody in.
   */
  Policies: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: v.pipe(v.array(text), unique()),
  },
  /** How long a session lasts before the visitor must log in again. */
  SessionDuration: {
    propertyType: "param",
    presence: "optional",
    default: "24h",
    value: v.pipe(
      v.string(),
      v.regex(
        /^(\d+(\.\d+)?(ns|us|ms|s|m|h))+$/,
        "SessionDuration must be a duration with the units ns, us, ms, s, m and h, such as 30m or 2h45m.",
      ),
    ),
  },
  /** The identity providers that a visitor can choose. All when it is empty. */
  AllowedIdps: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: v.pipe(v.array(text), unique()),
  },
  /** Whether a visitor goes straight to the only one of `AllowedIdps`. */
  AutoRedirectToIdentity: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** The names of existing Access tags. */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: v.pipe(v.array(text), unique()),
  },
  AppLauncherVisible: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /** The logo in the App Launcher. */
  LogoUrl: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: optionalText,
  },
  /** What a visitor that is refused reads. */
  CustomDenyMessage: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: optionalText,
  },
  /** Where a visitor goes when a rule about their identity refuses them. */
  CustomDenyUrl: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: optionalText,
  },
  /** Where a visitor goes when another rule refuses them. */
  CustomNonIdentityDenyUrl: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: optionalText,
  },
  /** How Access answers CORS preflight requests. */
  CorsHeaders: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: corsHeadersSchema,
  },
  /** Whether CORS preflight requests reach the origin without a login. */
  OptionsPreflightBypass: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** Whether a request with a refused service token gets 401 and not 403. */
  ServiceAuth401Redirect: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** A header that can have a service token as JSON. Only `Authorization`. */
  ReadServiceTokensFromHeader: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: v.picklist(["", "Authorization"]),
  },
  /** Whether a second cookie binds the session to the browser. */
  EnableBindingCookie: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  HttpOnlyCookieAttribute: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  SameSiteCookieAttribute: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: v.picklist(["", "strict", "lax", "none"]),
  },
  /** Whether the cookie is limited to the path of the application. */
  PathCookieAttribute: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** Whether a login sets the cookie on every hostname of the application. */
  EagerRedirectCookieSetting: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /** Whether the login page can be shown in an iframe. */
  AllowIframe: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** Whether cloudflared logs in without a confirmation page. */
  SkipInterstitial: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** The infrastructure targets that an `infrastructure` or `rdp` one is for. */
  TargetCriteria: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: v.array(targetCriterionSchema),
  },
  /** How a `saas` application logs in through Access, with SAML. */
  SamlApp: {
    propertyType: "param",
    presence: "optional",
    value: samlAppSchema,
  },
} as const);

type OptionalParam = Exclude<
  keyof AccessApplicationUpdateParams,
  "AppName" | "Type"
>;

const loginTypes: readonly AccessApplicationType[] = [...hostTypes, "saas"];
const launcherTypes: readonly AccessApplicationType[] = [
  ...loginTypes,
  "bookmark",
];

/**
 * The types that take each param. Cloudflare ignores the others without an
 * error, so the application could protect less than the code says.
 */
const acceptedBy: Record<OptionalParam, readonly AccessApplicationType[]> = {
  Domain: [...hostTypes, "bookmark"],
  Destinations: hostTypes,
  // An infrastructure application refuses reusable policies. The blueprint
  // doesn't say whether a bookmark takes policies.
  Policies: loginTypes,
  SessionDuration: [...loginTypes, "infrastructure"],
  AllowedIdps: loginTypes,
  AutoRedirectToIdentity: loginTypes,
  Tags: launcherTypes,
  AppLauncherVisible: launcherTypes,
  LogoUrl: launcherTypes,
  CustomDenyMessage: loginTypes,
  CustomDenyUrl: loginTypes,
  CustomNonIdentityDenyUrl: loginTypes,
  CorsHeaders: hostTypes,
  OptionsPreflightBypass: hostTypes,
  ServiceAuth401Redirect: hostTypes,
  ReadServiceTokensFromHeader: hostTypes,
  EnableBindingCookie: hostTypes,
  HttpOnlyCookieAttribute: hostTypes,
  SameSiteCookieAttribute: hostTypes,
  PathCookieAttribute: hostTypes,
  EagerRedirectCookieSetting: hostTypes,
  AllowIframe: hostTypes,
  SkipInterstitial: hostTypes,
  TargetCriteria: ["infrastructure", "rdp"],
  SamlApp: ["saas"],
};

const isHostType = (type: unknown) =>
  (hostTypes as readonly unknown[]).includes(type);

// The order of identity providers and tags has no meaning, and the blueprint
// doesn't say that Cloudflare keeps it.
const sorted = (values: string[]) => [...values].sort();

/** Returns the CORS headers without the members that change nothing. */
const storedCorsHeaders = (headers: object): CorsHeaders =>
  Object.fromEntries(
    Object.entries(headers).filter(
      ([, value]) =>
        value !== false &&
        value !== null &&
        !(Array.isArray(value) && value.length === 0),
    ),
  );

/**
 * Checks the params together. Returns the ones that Cloudflare completes or
 * rewrites, in the form that a read returns.
 */
function storedParams(
  config: Partial<AccessApplicationCreateParams>,
): Partial<AccessApplicationUpdateParams> {
  const isKnown = (...params: (keyof AccessApplicationUpdateParams)[]) =>
    !params.some((param) => isPending(config, param));
  const fail = (reason: string): never => {
    const app = isKnown("AppName")
      ? `The Access application ${config.AppName}`
      : "An Access application";
    throw new Error(`${app} ${reason}.`);
  };
  const stored: Partial<AccessApplicationUpdateParams> = {};

  // The schema reports an unknown type.
  const type =
    isKnown("Type") && v.is(v.picklist(types), config.Type)
      ? config.Type
      : undefined;
  if (type) {
    for (const [param, accepting] of Object.entries(acceptedBy)) {
      const name = param as OptionalParam;
      const isSet = !isKnown(name) || config[name] !== undefined;
      if (isSet && !accepting.includes(type)) {
        return fail(`has the type ${type}, which can't have ${param}`);
      }
    }
    if (type === "saas" && isKnown("SamlApp") && !config.SamlApp) {
      return fail("has the type saas, which needs SamlApp");
    }
    if (isKnown("TargetCriteria")) {
      const criteria = config.TargetCriteria ?? [];
      const protocol = type === "infrastructure" ? "SSH" : "RDP";
      if (type === "infrastructure" && criteria.length === 0) {
        return fail("has the type infrastructure, which needs TargetCriteria");
      }
      if (criteria.some((entry) => entry?.protocol !== protocol)) {
        return fail(
          `has the type ${type}, whose TargetCriteria need the protocol ${protocol}`,
        );
      }
    }
    if (
      type === "bookmark" &&
      isKnown("Domain") &&
      !/^https?:\/\/[^\s\u0085]+$/.test(config.Domain ?? "")
    ) {
      return fail(
        "has the type bookmark, which needs a URL with http:// or https:// as its Domain",
      );
    }
    if (isHostType(type) && isKnown("Domain", "Destinations")) {
      Object.assign(stored, storedDestinations(config, fail));
    }
  }

  if (
    isKnown("AutoRedirectToIdentity", "AllowedIdps") &&
    config.AutoRedirectToIdentity &&
    config.AllowedIdps?.length !== 1
  ) {
    return fail(
      "has AutoRedirectToIdentity, which needs exactly one entry in AllowedIdps",
    );
  }
  if (isKnown("CorsHeaders") && v.is(corsHeadersSchema, config.CorsHeaders)) {
    stored.CorsHeaders = storedCorsHeaders(config.CorsHeaders);
    if (
      isKnown("OptionsPreflightBypass") &&
      config.OptionsPreflightBypass &&
      Object.keys(stored.CorsHeaders).length > 0
    ) {
      return fail("can't have both OptionsPreflightBypass and CorsHeaders");
    }
  }
  for (const param of ["AllowedIdps", "Tags"] as const) {
    const value = isKnown(param) ? config[param] : undefined;
    if (Array.isArray(value)) stored[param] = sorted(value);
  }
  if (isKnown("SamlApp") && v.is(samlAppSchema, config.SamlApp)) {
    stored.SamlApp = { name_id_format: "id", ...config.SamlApp };
  }
  return stored;
}

/**
 * Returns both `Domain` and `Destinations`, when the config has only one.
 * Cloudflare keeps one list, and returns it as both.
 */
function storedDestinations(
  config: Partial<AccessApplicationUpdateParams>,
  fail: (reason: string) => never,
): Pick<AccessApplicationUpdateParams, "Domain" | "Destinations"> {
  const { Domain, Destinations } = config;
  if (!Destinations?.length) {
    if (!Domain) return fail("needs a Domain or Destinations");
    if (!v.is(publicUri, Domain)) {
      return fail(
        `has the Domain ${Domain}. It must be a hostname in lowercase, and optionally a path, such as admin.example.com/reports, without a scheme, a port or a query`,
      );
    }
    return { Domain, Destinations: [{ type: "public", uri: Domain }] };
  }
  // The schema reports invalid destinations.
  if (!v.is(destinationsSchema, Destinations)) return {};
  const uris = Destinations.flatMap((entry) =>
    entry.type === "public" ? [entry.uri] : [],
  );
  if (Domain && !uris.includes(Domain)) {
    return fail(
      `has the Domain ${Domain}, which isn't one of its public Destinations`,
    );
  }
  return { Domain: Domain || (uris[0] ?? ""), Destinations };
}

const keyRequest = (key: AccessApplicationKey) => ({
  account_id: key.AccountId,
  app_id: key.AppId,
});

// A PUT removes what the request leaves out, so this is also the request of an
// update. It leaves out `policies`, which a PUT then keeps.
const applicationRequest = (
  params: AccessApplicationUpdateParams,
): Omit<CreateApplicationInput, "account_id"> => ({
  name: params.AppName,
  type: params.Type,
  domain: params.Domain || undefined,
  destinations: params.Destinations?.length ? params.Destinations : undefined,
  session_duration: params.SessionDuration,
  allowed_idps: params.AllowedIdps,
  auto_redirect_to_identity: params.AutoRedirectToIdentity,
  tags: params.Tags,
  app_launcher_visible: params.AppLauncherVisible,
  logo_url: params.LogoUrl || undefined,
  custom_deny_message: params.CustomDenyMessage || undefined,
  custom_deny_url: params.CustomDenyUrl || undefined,
  custom_non_identity_deny_url: params.CustomNonIdentityDenyUrl || undefined,
  cors_headers:
    params.CorsHeaders && Object.keys(params.CorsHeaders).length > 0
      ? params.CorsHeaders
      : undefined,
  options_preflight_bypass: params.OptionsPreflightBypass,
  service_auth_401_redirect: params.ServiceAuth401Redirect || undefined,
  read_service_tokens_from_header:
    params.ReadServiceTokensFromHeader || undefined,
  enable_binding_cookie: params.EnableBindingCookie,
  http_only_cookie_attribute: params.HttpOnlyCookieAttribute,
  same_site_cookie_attribute: params.SameSiteCookieAttribute || undefined,
  path_cookie_attribute: params.PathCookieAttribute || undefined,
  // A PUT without this field keeps the value.
  eager_redirect_cookie_setting: isHostType(params.Type)
    ? (params.EagerRedirectCookieSetting ?? true)
    : undefined,
  allow_iframe: params.AllowIframe || undefined,
  skip_interstitial: params.SkipInterstitial || undefined,
  target_criteria: params.TargetCriteria?.length
    ? params.TargetCriteria
    : undefined,
  saas_app: params.SamlApp && { auth_type: "saml", ...params.SamlApp },
});

const byPrecedence = (application: GetApplicationOutput) =>
  [...(application.policies ?? [])].sort(
    (a, b) => (a.precedence ?? 0) - (b.precedence ?? 0),
  );

/** The IDs of the reusable policies of an application, in their order. */
const linkedPolicies = (application: GetApplicationOutput): string[] =>
  byPrecedence(application).flatMap(({ id, reusable }) =>
    reusable && id ? [id] : [],
  );

// Cloudflare leaves out a field that isn't set or that the type doesn't take,
// so this returns its default. The client types some of those as present.
function readParams(application: GetApplicationOutput) {
  const app: Partial<GetApplicationOutput> = application;
  return {
    Aud: application.aud,
    AppName: app.name ?? "",
    Type: app.type as AccessApplicationType,
    // Cloudflare sets the domain of a `saas` application to its login URL.
    Domain: app.type === "saas" ? "" : (app.domain ?? ""),
    Destinations: (isHostType(app.type)
      ? (app.destinations ?? [])
      : []) as AccessApplicationDestination[],
    Policies: linkedPolicies(application),
    SessionDuration: app.session_duration ?? "24h",
    AllowedIdps: sorted(app.allowed_idps ?? []),
    AutoRedirectToIdentity: app.auto_redirect_to_identity ?? false,
    Tags: sorted(app.tags ?? []),
    AppLauncherVisible: app.app_launcher_visible ?? true,
    LogoUrl: app.logo_url ?? "",
    CustomDenyMessage: app.custom_deny_message ?? "",
    CustomDenyUrl: app.custom_deny_url ?? "",
    CustomNonIdentityDenyUrl: app.custom_non_identity_deny_url ?? "",
    CorsHeaders: storedCorsHeaders(app.cors_headers ?? {}),
    OptionsPreflightBypass: app.options_preflight_bypass ?? false,
    ServiceAuth401Redirect: app.service_auth_401_redirect ?? false,
    ReadServiceTokensFromHeader: (app.read_service_tokens_from_header ??
      "") as "",
    EnableBindingCookie: app.enable_binding_cookie ?? false,
    HttpOnlyCookieAttribute: app.http_only_cookie_attribute ?? true,
    SameSiteCookieAttribute: app.same_site_cookie_attribute ?? "",
    PathCookieAttribute: app.path_cookie_attribute ?? false,
    EagerRedirectCookieSetting: app.eager_redirect_cookie_setting ?? true,
    AllowIframe: app.allow_iframe ?? false,
    SkipInterstitial: app.skip_interstitial ?? false,
    TargetCriteria: (app.target_criteria ??
      []) as AccessApplicationTargetCriterion[],
    ...(app.type === "saas" && app.saas_app && readSamlApp(app.saas_app)),
  };
}

function readSamlApp(saas: GetApplicationOutput["saas_app"]) {
  const members = [
    "sp_entity_id",
    "consumer_service_url",
    "name_id_format",
    "default_relay_state",
    "name_id_transform_jsonata",
    "saml_attribute_transform_jsonata",
    // Config can't set these, so they fail the schema, and deploy removes them.
    "custom_attributes",
  ] as const;
  return {
    SamlApp: Object.fromEntries(
      members.flatMap((name) =>
        saas[name]?.length ? [[name, saas[name]]] : [],
      ),
    ) as SamlApp,
    SsoEndpoint: saas.sso_endpoint,
    IdpEntityId: saas.idp_entity_id,
    PublicKey: saas.public_key,
  };
}

const limits: Limits<AccessApplicationUpdateParams> = {
  names: [
    "Destinations",
    "TargetCriteria",
    "Policies",
    "AllowedIdps",
    "SessionDuration",
    "EnableBindingCookie",
    "SameSiteCookieAttribute",
    "PathCookieAttribute",
  ],
  lists: ["Destinations", "TargetCriteria", "Policies"],
  // A session that is longer than in config isn't a limit.
  isLooser: (path, value, params) =>
    path === "SessionDuration"
      ? seconds(value) >= seconds(params.SessionDuration ?? DEFAULT_SESSION)
      : path === "SameSiteCookieAttribute" && value === "none",
};

const DEFAULT_SESSION = "24h";

const units = { ns: 1e-9, us: 1e-6, ms: 1e-3, s: 1, m: 60, h: 3600 };

/** Returns the seconds of a duration, such as `2h45m`. */
const seconds = (duration: unknown) =>
  [...String(duration).matchAll(/([\d.]+)(ns|us|ms|s|m|h)/g)].reduce(
    (sum, [, count, unit]) =>
      sum + Number(count) * units[unit as keyof typeof units],
    0,
  );

/**
 * Leaves out the default session. It can come from the schema, so it doesn't
 * tell that the code has one.
 */
const withoutDefault = <P extends { SessionDuration?: string }>(params: P) => ({
  ...params,
  SessionDuration:
    params.SessionDuration === DEFAULT_SESSION
      ? undefined
      : params.SessionDuration,
});

/** Returns the params, without the limits that `params` don't have. */
function readOwnParams(
  application: GetApplicationOutput,
  params?: AccessApplicationUpdateParams,
) {
  const own = ownSettings(
    readParams(application),
    params && withoutDefault(params),
    limits,
  );
  return { ...own, SessionDuration: own.SessionDuration ?? DEFAULT_SESSION };
}

/**
 * Throws if an update would remove a limit that the code never had, such as the
 * login methods that someone else has allowed. Without one of its destinations,
 * everyone could reach it. Returns whether the update has nothing to do.
 */
function refuseLostLimits(
  key: object,
  application: GetApplicationOutput,
  change: {
    patch: object;
    params: AccessApplicationUpdateParams;
    state: object;
  },
): boolean {
  const live = readParams(application);
  return refuseLostSettings(
    `The Access application ${live.AppName}`,
    lostSettings(
      live,
      { ...change, params: withoutDefault(change.params) },
      limits,
    ),
    (params) => ({ ...key, ...readOwnParams(application, params) }),
    change,
  );
}

/**
 * Returns the members of an application that notation doesn't manage, as the
 * request of an update takes them. Without them, a PUT would remove them, and
 * some protect the application, such as the second factor.
 */
function unmanagedMembers(application: GetApplicationOutput) {
  // The type of the output leaves most of them out, because the blueprint has
  // no test that stores them.
  const app = application as Partial<UpdateApplicationInput>;
  if (app.scim_config && Object.keys(app.scim_config).length > 0) {
    throw new Error(
      `The Access application ${app.name} provisions users with SCIM. Deploy doesn't update it, because an update would have to send the SCIM credentials, which notation doesn't know, or remove the provisioning. Change the application in the Cloudflare dashboard, and make the same change in code.`,
    );
  }
  return {
    oauth_configuration: app.oauth_configuration,
    custom_pages: app.custom_pages,
    mfa_config: app.mfa_config,
    allow_authenticate_via_warp: app.allow_authenticate_via_warp,
    assertion_alg: app.assertion_alg,
    use_clientless_isolation_app_launcher_url:
      app.use_clientless_isolation_app_launcher_url || undefined,
  };
}

/**
 * Returns the `policies` of an update, or `undefined` to keep them.
 *
 * Cloudflare deletes each of the application's own policies that a new list
 * leaves out. Listing them by their ID would keep them, but could move them, so
 * a `deny` policy could end up after an `allow` policy. This refuses instead.
 */
function changedPolicies(
  application: GetApplicationOutput,
  params: AccessApplicationUpdateParams,
): { id: string }[] | undefined {
  const desired = params.Policies ?? [];
  const linked = linkedPolicies(application);
  if (
    desired.length === linked.length &&
    desired.every((id, index) => id === linked[index])
  ) {
    return undefined;
  }
  const own = byPrecedence(application).filter(({ reusable }) => !reusable);
  if (own.length > 0) {
    throw new Error(
      `The Access application ${params.AppName} also has policies of its own: ${own.map(({ name, id }) => `${name ?? "unnamed"} (${id})`).join(", ")}. Deploy can't change the list of reusable Policies then, because it doesn't know where its own ones belong among them. Delete its own policies first, or change the policies of the application in the Cloudflare dashboard until the reusable ones match Policies. Then deploy again.`,
    );
  }
  return desired.map((id) => ({ id }));
}

const existsMessage = (params: AccessApplicationUpdateParams) =>
  `Another Access application of the Cloudflare account already protects a destination of ${params.AppName}: ${(params.Destinations ?? []).flatMap((entry) => (entry.type === "public" ? [entry.uri] : [])).join(", ")}. Deploy doesn't take it over, because a later destroy would delete it, and everyone could reach the origin. If an earlier deploy stopped while it created the application, delete that one in Cloudflare, then deploy again.`;

/**
 * An application of Cloudflare Access. It puts a login in front of hostnames,
 * private addresses, Workers, infrastructure targets or a SaaS service.
 *
 * Every change except a change of account updates the application in place.
 * Deploy refuses to replace it. An update keeps the policies that belong only
 * to the application, such as an `AccessApplicationPolicy`.
 *
 * It doesn't manage these settings, and an update keeps them: the OAuth server,
 * custom pages, the application's own MFA, authentication with the Cloudflare
 * One Client, the algorithm of the JWT, and isolation in the App Launcher. It
 * refuses to update an application that provisions users with SCIM.
 *
 * It leaves out OIDC for `saas`, because Cloudflare returns the client secret
 * only once.
 *
 * Follows the blueprint `cloudflare/access/application` at version 2.1.0.
 */
export const AccessApplication = accessApplicationSchema.defineOperations({
  // There is no `find`. Names aren't unique, and a later destroy would delete
  // an application that deploy took over.
  create: async (params) => {
    try {
      const { id } = await access.createApplication({
        account_id: params.AccountId,
        ...applicationRequest(params),
        policies: params.Policies?.map((policy) => ({ id: policy })),
      });
      return { AppId: id };
    } catch (error) {
      const known = matchError(error, access.createApplication);
      if (known?.kind === "already exists") {
        throw new Error(existsMessage(params), { cause: error });
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async (key, _context, params) => {
    try {
      const application = await access.getApplication(keyRequest(key));
      return { ...key, ...readOwnParams(application, params) };
    } catch (error) {
      const known = matchError(error, access.getApplication);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("Access application was not found");
  },

  update: async (key, patch, params, state) => {
    let current: GetApplicationOutput;
    try {
      current = await access.getApplication(keyRequest(key));
    } catch (error) {
      throw mapToStandardError(error);
    }
    if (refuseLostLimits(key, current, { patch, params, state })) return;
    const request = {
      ...keyRequest(key),
      ...applicationRequest(params),
      ...unmanagedMembers(current),
      policies: changedPolicies(current, params),
    };
    try {
      await access.updateApplication(request);
    } catch (error) {
      const known = matchError(error, access.updateApplication);
      if (known?.kind === "already exists") {
        throw new Error(existsMessage(params), { cause: error });
      }
      throw mapToStandardError(error, { known });
    }
  },

  delete: async (key) => {
    try {
      await access.deleteApplication(keyRequest(key));
    } catch (error) {
      const known = matchError(error, access.deleteApplication);
      if (known?.kind === "not found") return;
      const metadata = errorMetadata(error);
      // Cloudflare can fail to delete the certificate authority of an
      // application. The blueprint says to send the delete again.
      if (metadata?.status === 500 && String(metadata.code) === "10001") {
        throw new ResourceOperationPendingError((error as Error).message, {
          retryAfterMs: 2_000,
          advice:
            "Check that the application has no certificate authority left in the Cloudflare dashboard.",
          cause: error,
        });
      }
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: (previous, desired, context) => {
    const requested = refuseReplace(replaceMessage)(previous, desired, context);
    if (requested || !desired || isUnknownAfterApply(desired)) {
      return requested;
    }
    const { Type } = desired;
    return previous.Type !== undefined &&
      !isUnknownAfterApply(Type) &&
      (previous.Type === "saas") !== (Type === "saas")
      ? `Cloudflare can't change an Access application from ${previous.Type} to ${Type}. Declare another application with a new resource ID instead.`
      : undefined;
  },

  // The type of config leaves out each param that is in the return type, so
  // the cast keeps them.
  deriveParams: ({ config }) =>
    ({ AccountId: accountId(), ...storedParams(config) }) as {
      AccountId: string;
    },
});

export type AccessApplicationInstance = InstanceType<typeof AccessApplication>;
