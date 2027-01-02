import type { AppSyncGraphqlApi } from "src/resources/appsync";
import { CognitoUserPool } from "src/resources/cognito-identity-provider";
import { region } from "../e2e";
import { serviceRole } from "../service-role";

type Config = NonNullable<
  ConstructorParameters<typeof AppSyncGraphqlApi>[1]
>["config"];

/** Nobody sends a request to the API or signs in, so all of this is free. */
export function example(prefix: string) {
  const role = serviceRole(`${prefix}-logs`, "appsync.amazonaws.com");
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const config = {
    GraphqlApiName: prefix,
    AuthenticationType: "API_KEY",
    // AppSync fills in the members that these objects leave out.
    AdditionalAuthenticationProviders: [
      { authenticationType: "AWS_IAM" },
      {
        authenticationType: "OPENID_CONNECT",
        openIDConnectConfig: { issuer: "https://accounts.google.com" },
      },
    ],
    LogConfig: {
      fieldLogLevel: "ERROR",
      cloudWatchLogsRoleArn: role.outputRef("Arn"),
    },
    EnhancedMetricsConfig: {
      resolverLevelMetricsBehavior: "PER_RESOLVER_METRICS",
      dataSourceLevelMetricsBehavior: "PER_DATA_SOURCE_METRICS",
      operationLevelMetricsConfig: "DISABLED",
    },
    XrayEnabled: true,
    OwnerContact: "The shop",
    IntrospectionConfig: "DISABLED",
    QueryDepthLimit: 10,
    Tags: { run: prefix, stage: "one" },
  } satisfies Config;
  // Leaves out the log, the metrics, the traces, the contact and the limit,
  // so that the update removes them.
  const changed = {
    GraphqlApiName: `${prefix}-renamed`,
    AuthenticationType: "AMAZON_COGNITO_USER_POOLS",
    UserPoolConfig: {
      userPoolId: pool.outputRef("Id"),
      awsRegion: region!,
      defaultAction: "ALLOW",
    },
    AdditionalAuthenticationProviders: [{ authenticationType: "AWS_IAM" }],
    ResolverCountLimit: 50,
    Tags: { run: prefix },
  } satisfies Config;
  return {
    dependencies: { role, pool },
    config,
    changed,
    drift: {
      GraphqlApiName: `${prefix}-outside`,
      AuthenticationType: "OPENID_CONNECT",
      OpenIDConnectConfig: { issuer: "https://accounts.google.com" },
      ResolverCountLimit: 60,
      Tags: { run: prefix, added: "outside" },
    } satisfies Config,
  };
}
