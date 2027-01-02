import {
  CognitoUserPool,
  type CognitoIdentityProvider,
} from "src/resources/cognito-identity-provider";
import { randomPassword } from "../password";

type Config = NonNullable<
  ConstructorParameters<typeof CognitoIdentityProvider>[1]
>["config"];

// Cognito doesn't check the ID and the secret until someone signs in.
export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const secret = randomPassword("secret");
  const ProviderDetails = {
    client_id: `${prefix}.apps.googleusercontent.com`,
    client_secret: secret.credentials.value,
    authorize_scopes: "openid email",
  };
  const config = {
    UserPoolId: pool.outputRef("Id"),
    ProviderName: "Google",
    ProviderType: "Google",
    ProviderDetails,
    AttributeMapping: { email: "email", name: "name" },
    // Not in alphabetical order, so that the unchanged deploy shows whether
    // another order counts as a change.
    IdpIdentifiers: ["shop.example", "orders.example"],
  } satisfies Config;
  // The secret stays the same, so the update has to send the live one.
  const { AttributeMapping: _, ...kept } = config;
  const changed = {
    ...kept,
    ProviderDetails: { ...ProviderDetails, authorize_scopes: "openid" },
    IdpIdentifiers: ["shop.example"],
  } satisfies Config;
  return {
    dependencies: { pool, secret },
    config,
    changed,
    drift: { ...changed, IdpIdentifiers: ["outside.example"] } satisfies Config,
  };
}
