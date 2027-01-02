import {
  AppSyncGraphqlApi,
  type AppSyncDataSource,
} from "src/resources/appsync";
import { region } from "../e2e";
import { serviceRole } from "../service-role";

type Config = NonNullable<
  ConstructorParameters<typeof AppSyncDataSource>[1]
>["config"];

/** AppSync doesn't check that the table exists, so the example makes none. */
export function example(prefix: string) {
  const role = serviceRole(`${prefix}-source`, "appsync.amazonaws.com");
  const api = new AppSyncGraphqlApi("api", {
    config: { GraphqlApiName: prefix, AuthenticationType: "AWS_IAM" },
  });
  const fixed = { ApiId: api.outputRef("ApiId"), DataSourceName: "orders" };
  return {
    dependencies: { api, role },
    // AppSync fills in the other members of DynamodbConfig, so the unchanged
    // deploy shows whether they count as a change.
    config: {
      ...fixed,
      Type: "AMAZON_DYNAMODB",
      Description: "The orders table",
      DynamodbConfig: { tableName: `${prefix}-orders`, awsRegion: region! },
      ServiceRoleArn: role.outputRef("Arn"),
      MetricsConfig: "ENABLED",
    } satisfies Config,
    changed: {
      ...fixed,
      Type: "HTTP",
      HttpConfig: { endpoint: "https://example.com" },
    } satisfies Config,
    drift: {
      ...fixed,
      Type: "AMAZON_DYNAMODB",
      DynamodbConfig: { tableName: `${prefix}-outside`, awsRegion: region! },
      ServiceRoleArn: role.outputRef("Arn"),
    } satisfies Config,
  };
}
