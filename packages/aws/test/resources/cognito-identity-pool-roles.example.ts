import { all } from "@notation/resource";
import {
  CognitoUserPool,
  CognitoUserPoolClient,
} from "src/resources/cognito-identity-provider";
import {
  CognitoIdentityPool,
  type CognitoIdentityPoolRoles,
} from "src/resources/cognito-identity";
import { IAMRole } from "src/resources/iam";
import { region } from "../e2e";

type Config = NonNullable<
  ConstructorParameters<typeof CognitoIdentityPoolRoles>[1]
>["config"];

const facebook = "graph.facebook.com";

export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const client = new CognitoUserPoolClient("client", {
    config: { UserPoolId: pool.outputRef("Id"), ClientName: prefix },
  });
  const userPool = pool
    .outputRef("Id")
    .map((id) => `cognito-idp.${region}.amazonaws.com/${id}`);
  const identities = new CognitoIdentityPool("identities", {
    config: {
      IdentityPoolName: prefix,
      AllowUnauthenticatedIdentities: false,
      SupportedLoginProviders: { [facebook]: "1234567" },
      CognitoIdentityProviders: [
        { ProviderName: userPool, ClientId: client.outputRef("ClientId") },
      ],
    },
  });
  const IdentityPoolId = identities.outputRef("IdentityPoolId");
  // The roles have no policies, so they grant nothing.
  const role = (name: string) =>
    new IAMRole(name, {
      config: {
        RoleName: `${prefix}-${name}`,
        AssumeRolePolicyDocument: IdentityPoolId.map((id) =>
          JSON.stringify({
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Principal: { Federated: "cognito-identity.amazonaws.com" },
                Action: "sts:AssumeRoleWithWebIdentity",
                Condition: {
                  StringEquals: { "cognito-identity.amazonaws.com:aud": id },
                },
              },
            ],
          }),
        ),
      },
    });
  const customer = role("customer");
  const admin = role("admin");
  const authenticated = customer.outputRef("Arn");
  /** Takes the role from the token, or also from a claim of Facebook. */
  const mappings = (claim?: string) =>
    all([userPool, client.outputRef("ClientId"), admin.outputRef("Arn")]).map(
      ([provider, clientId, RoleARN]) => ({
        [`${provider}:${clientId}`]: {
          Type: "Token" as const,
          AmbiguousRoleResolution: "Deny" as const,
        },
        ...(claim && {
          [facebook]: {
            Type: "Rules" as const,
            AmbiguousRoleResolution: "AuthenticatedRole" as const,
            RulesConfiguration: {
              Rules: [
                {
                  Claim: claim,
                  MatchType: "Equals" as const,
                  Value: "yes",
                  RoleARN: RoleARN!,
                },
              ],
            },
          },
        }),
      }),
    );
  const config = {
    IdentityPoolId,
    Roles: { authenticated, unauthenticated: admin.outputRef("Arn") },
    RoleMappings: mappings("admin"),
  } satisfies Config;
  // Leaves out the role of guests and a mapping.
  const changed = {
    IdentityPoolId,
    Roles: { authenticated },
    RoleMappings: mappings(),
  } satisfies Config;
  return {
    dependencies: { identities, customer, admin },
    config,
    changed,
    drift: {
      IdentityPoolId,
      Roles: { authenticated: admin.outputRef("Arn") },
      RoleMappings: mappings("outside"),
    } satisfies Config,
  };
}
