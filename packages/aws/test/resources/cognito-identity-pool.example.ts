import {
  CognitoUserPool,
  CognitoUserPoolClient,
} from "src/resources/cognito-identity-provider";
import type { CognitoIdentityPool } from "src/resources/cognito-identity";
import { region } from "../e2e";

type Config = NonNullable<
  ConstructorParameters<typeof CognitoIdentityPool>[1]
>["config"];

export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const UserPoolId = pool.outputRef("Id");
  const client = (name: string) =>
    new CognitoUserPoolClient(name, {
      config: { UserPoolId, ClientName: `${prefix}-${name}` },
    });
  const website = client("website");
  const mobile = client("mobile");
  const ProviderName = UserPoolId.map(
    (id) => `cognito-idp.${region}.amazonaws.com/${id}`,
  );
  const config = {
    IdentityPoolName: prefix,
    AllowUnauthenticatedIdentities: false,
    AllowClassicFlow: true,
    DeveloperProviderName: prefix,
    SupportedLoginProviders: { "graph.facebook.com": "1234567" },
    CognitoIdentityProviders: [
      {
        ProviderName,
        ClientId: website.outputRef("ClientId"),
        ServerSideTokenCheck: true,
      },
      { ProviderName, ClientId: mobile.outputRef("ClientId") },
    ],
    Tags: { run: prefix, stage: "one" },
  } satisfies Config;
  // Leaves out a setting, an app client and a tag.
  const { AllowClassicFlow: _, ...kept } = config;
  const changed = {
    ...kept,
    IdentityPoolName: `${prefix} renamed`,
    CognitoIdentityProviders: [config.CognitoIdentityProviders[0]!],
    Tags: { run: prefix },
  } satisfies Config;
  return {
    dependencies: { pool, website, mobile },
    config,
    changed,
    drift: {
      ...changed,
      AllowUnauthenticatedIdentities: true,
      // Another provider would let other users in.
      SupportedLoginProviders: {
        ...changed.SupportedLoginProviders,
        "www.amazon.com": "amzn1.application-oa2-client.1234567",
      },
      Tags: { run: prefix, added: "outside" },
    } satisfies Config,
  };
}
