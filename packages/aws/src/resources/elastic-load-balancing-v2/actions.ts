import * as v from "valibot";
import { sameValue } from "@notation/resource";
import type { CreateListenerInput } from "@notation/blueprints-aws-elastic-load-balancing-v2";
import { optionalPackage } from "src/resources/utils/optional-package";
import { isSet, refusePlainSecret } from "./shared";

const values = (
  await optionalPackage(
    "elastic-load-balancing-v2",
    () => import("@notation/blueprints-aws-elastic-load-balancing-v2/listener"),
  )
).values;

type LiveAction = NonNullable<CreateListenerInput["DefaultActions"]>[number];
/** An action with the members of every type. */
type AnyAction = Actions[number];

const integer = v.pipe(v.number(), v.integer());

const session = {
  /** The name of the cookie that holds the session. */
  SessionCookieName: v.optional(v.string()),
  /** The claims to request from the identity provider. */
  Scope: v.optional(v.string()),
  /** The longest time that a session can last, in seconds. */
  SessionTimeout: v.optional(integer),
  /** Up to 10 query parameters for the redirect to the sign-in page. */
  AuthenticationRequestExtraParams: v.optional(
    v.record(v.string(), v.string()),
  ),
  /** What happens to a request of a user who isn't signed in. */
  OnUnauthenticatedRequest: v.optional(
    v.picklist(
      values[
        "DefaultActions[].AuthenticateCognitoConfig.OnUnauthenticatedRequest"
      ],
    ),
  ),
};

/** The actions of a listener or a rule. Both take the same ones. */
export const actionsValue = v.pipe(
  v.array(
    v.object({
      /** The type of action. */
      Type: v.picklist(values["DefaultActions[].Type"]),
      /** The ARN of the target group of a forward action. */
      TargetGroupArn: v.optional(v.string()),
      /** [HTTPS listeners] Signs users in with an OpenID Connect provider. */
      AuthenticateOidcConfig: v.optional(
        v.object({
          Issuer: v.string(),
          AuthorizationEndpoint: v.string(),
          TokenEndpoint: v.string(),
          UserInfoEndpoint: v.string(),
          ClientId: v.string(),
          /** Use `OidcClientSecret` of the resource. */
          ClientSecret: v.optional(
            v.never(
              "Set the client secret with OidcClientSecret, next to the actions",
            ),
          ),
          /** Notation sets this itself when the secret doesn't change. */
          UseExistingClientSecret: v.optional(
            v.never(
              "Set the client secret with OidcClientSecret, next to the actions",
            ),
          ),
          ...session,
        }),
      ),
      /** [HTTPS listeners] Signs users in with an Amazon Cognito user pool. */
      AuthenticateCognitoConfig: v.optional(
        v.object({
          UserPoolArn: v.string(),
          UserPoolClientId: v.string(),
          /** The domain prefix or the whole domain name of the user pool. */
          UserPoolDomain: v.string(),
          ...session,
        }),
      ),
      /** The order of the action, from 1 to 50000. */
      Order: v.optional(integer),
      /** [Application Load Balancer] Sends the client to another URL. */
      RedirectConfig: v.optional(
        v.object({
          Protocol: v.optional(
            v.pipe(v.string(), v.regex(/^(HTTPS?|#\{protocol\})$/)),
          ),
          Port: v.optional(v.string()),
          Host: v.optional(v.string()),
          /** The path, which starts with a slash. */
          Path: v.optional(v.string()),
          /** The query without its question mark. */
          Query: v.optional(v.string()),
          StatusCode: v.picklist(
            values["DefaultActions[].RedirectConfig.StatusCode"],
          ),
        }),
      ),
      /** [Application Load Balancer] Answers the request itself. */
      FixedResponseConfig: v.optional(
        v.object({
          /** Up to 1024 characters. */
          MessageBody: v.optional(v.pipe(v.string(), v.maxLength(1024))),
          StatusCode: v.pipe(v.string(), v.regex(/^(2|4|5)\d\d$/)),
          ContentType: v.optional(v.string()),
        }),
      ),
      /** Shares the requests among several target groups. */
      ForwardConfig: v.optional(
        v.object({
          TargetGroups: v.optional(
            v.array(
              v.object({
                TargetGroupArn: v.optional(v.string()),
                Weight: v.optional(integer),
              }),
            ),
          ),
          TargetGroupStickinessConfig: v.optional(
            v.object({
              Enabled: v.optional(v.boolean()),
              DurationSeconds: v.optional(integer),
            }),
          ),
        }),
      ),
      /** [HTTPS listeners] Checks the JWT access token of the request. */
      JwtValidationConfig: v.optional(
        v.object({
          /** The URL of the JSON Web Key Set. */
          JwksEndpoint: v.string(),
          Issuer: v.string(),
          AdditionalClaims: v.optional(
            v.array(
              v.object({
                Format: v.picklist(
                  values[
                    "DefaultActions[].JwtValidationConfig.AdditionalClaims[].Format"
                  ],
                ),
                Name: v.string(),
                Values: v.array(v.string()),
              }),
            ),
          ),
        }),
      ),
    }),
  ),
  v.minLength(1, "Expected at least one action"),
);

export type Actions = v.InferOutput<typeof actionsValue>;

const signsIn = (actions: readonly { Type?: string }[] | undefined) =>
  Boolean(actions?.some(({ Type }) => Type === "authenticate-oidc"));

/** Checks that an OpenID Connect action and its secret come together. */
export function checkOidc(
  config: object & { OidcClientSecret?: unknown },
  actions: () => Actions | undefined,
): void {
  refusePlainSecret(config, "OidcClientSecret");
  const needed = signsIn(actions());
  const set = isSet(config, "OidcClientSecret");
  if (needed && !set) {
    throw new Error(
      "An action of the type authenticate-oidc needs the client secret of the identity provider. Set OidcClientSecret to a credential.",
    );
  }
  if (set && !needed) {
    throw new Error(
      "OidcClientSecret is only for an action of the type authenticate-oidc. Add that action, or remove OidcClientSecret.",
    );
  }
}

/**
 * Returns the actions for a request. An update gets no secret when it didn't
 * change, and then tells AWS to keep the one that it has.
 */
export const actionsToSend = (
  actions: Actions,
  ClientSecret: string | undefined,
): LiveAction[] =>
  actions.map(({ AuthenticateOidcConfig, ...action }) => {
    if (!AuthenticateOidcConfig) return action;
    const {
      ClientSecret: _secret,
      UseExistingClientSecret: _existing,
      ...oidc
    } = AuthenticateOidcConfig;
    return {
      ...action,
      AuthenticateOidcConfig: {
        ...oidc,
        ...(ClientSecret === undefined
          ? { UseExistingClientSecret: true }
          : { ClientSecret }),
      },
    };
  });

/**
 * Returns the config's actions if the live ones do the same, and the live ones
 * otherwise. AWS adds defaults to the actions that it returns, which would look
 * like a change outside deploy. The client secret is never in the result.
 */
export function observedActions(
  live: readonly LiveAction[] | undefined,
  config: Actions | undefined,
): Actions {
  const actions = (live ?? []).map(withoutSecret);
  return config && sameActions(actions, config) ? config : actions;
}

/**
 * Returns the marker of the config's secret, if the listener or rule still has an
 * action that uses it. AWS doesn't return the secret, so a change outside deploy
 * stays unnoticed. Without such an action the result is an empty text, because an
 * update gets the secret only if this differs from the marker.
 */
export const observedOidcSecret = (
  live: readonly LiveAction[] | undefined,
  marker: string | undefined,
) => marker && (signsIn(live) ? marker : "");

function withoutSecret(live: LiveAction): AnyAction {
  const { AuthenticateOidcConfig, ...action } = live as AnyAction;
  if (!AuthenticateOidcConfig) return action;
  const {
    ClientSecret: _secret,
    UseExistingClientSecret: _existing,
    ...oidc
  } = AuthenticateOidcConfig;
  return { ...action, AuthenticateOidcConfig: oidc };
}

function sameActions(live: Actions, config: Actions): boolean {
  if (live.length !== config.length) return false;
  const [a, b] = [inOrder(live), inOrder(config)];
  return a.every((action, index) => {
    const other = b[index]!;
    return (
      sameValue(withDefaults(action), withDefaults(other)) &&
      (other.Order === undefined || action.Order === other.Order)
    );
  });
}

const inOrder = (actions: Actions) =>
  [...actions].sort((a, b) => (a.Order ?? 0) - (b.Order ?? 0));

// The defaults are those of AWS's API reference.
const SESSION = {
  SessionCookieName: "AWSELBAuthSessionCookie",
  Scope: "openid",
  SessionTimeout: 604800,
  OnUnauthenticatedRequest: "authenticate",
};

function withDefaults({
  Order: _order,
  TargetGroupArn,
  ForwardConfig,
  AuthenticateOidcConfig,
  AuthenticateCognitoConfig,
  RedirectConfig,
  FixedResponseConfig,
  ...action
}: AnyAction) {
  const groups =
    ForwardConfig?.TargetGroups ?? (TargetGroupArn ? [{ TargetGroupArn }] : []);
  const stickiness = ForwardConfig?.TargetGroupStickinessConfig;
  return compact({
    ...action,
    groups: groups
      .map((group) => ({ Weight: 1, ...compact(group) }))
      .sort((a, b) => order(a.TargetGroupArn, b.TargetGroupArn)),
    stickiness: stickiness?.Enabled ? stickiness : undefined,
    AuthenticateOidcConfig: filled(SESSION, AuthenticateOidcConfig),
    AuthenticateCognitoConfig: filled(SESSION, AuthenticateCognitoConfig),
    RedirectConfig: filled(
      {
        Protocol: "#{protocol}",
        Port: "#{port}",
        Host: "#{host}",
        Path: "/#{path}",
        Query: "#{query}",
      },
      RedirectConfig,
    ),
    FixedResponseConfig: filled(
      { ContentType: "text/plain" },
      FixedResponseConfig,
    ),
  });
}

const filled = (defaults: object, value: object | undefined) =>
  value && { ...defaults, ...compact(value) };

export const order = (a: string | undefined, b: string | undefined) =>
  (a ?? "") < (b ?? "") ? -1 : a === b ? 0 : 1;

/** Returns a value without the members that are missing or empty. */
export function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(compact) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, member]) => {
      const rest = compact(member);
      const empty =
        rest == null ||
        (typeof rest === "object" && Object.keys(rest).length === 0);
      return empty ? [] : [[name, rest]];
    }),
  ) as T;
}
