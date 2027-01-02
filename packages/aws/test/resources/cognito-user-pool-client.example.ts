import {
  CognitoUserPool,
  type CognitoUserPoolClient,
} from "src/resources/cognito-identity-provider";

type Config = NonNullable<
  ConstructorParameters<typeof CognitoUserPoolClient>[1]
>["config"];

export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const config = {
    UserPoolId: pool.outputRef("Id"),
    ClientName: prefix,
    GenerateSecret: true,
    // Not in alphabetical order, so that the unchanged deploy shows whether
    // another order counts as a change.
    ExplicitAuthFlows: ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
    AccessTokenValidity: 30,
    TokenValidityUnits: { AccessToken: "minutes" },
    SupportedIdentityProviders: ["COGNITO"],
    CallbackURLs: ["https://shop.example/b", "https://shop.example/a"],
    AllowedOAuthFlows: ["code"],
    AllowedOAuthScopes: ["openid", "email"],
    AllowedOAuthFlowsUserPoolClient: true,
    PreventUserExistenceErrors: "ENABLED",
  } satisfies Config;
  const { AccessTokenValidity: _, TokenValidityUnits: __, ...kept } = config;
  const changed = {
    ...kept,
    ClientName: `${prefix}-renamed`,
    CallbackURLs: ["https://shop.example/a"],
  } satisfies Config;
  return {
    dependencies: { pool },
    config,
    changed,
    // In the order that Cognito returns, because the test compares it strictly.
    drift: {
      ...changed,
      CallbackURLs: ["https://shop.example/a", "https://shop.example/c"],
    } satisfies Config,
  };
}
