import {
  AppSyncDataSource,
  AppSyncFunction,
  AppSyncGraphqlApi,
  AppSyncGraphqlSchema,
  type AppSyncResolver,
} from "src/resources/appsync";
import { code, runtime, templates } from "./app-sync-function.example";

type Config = NonNullable<
  ConstructorParameters<typeof AppSyncResolver>[1]
>["config"];

export function example(prefix: string) {
  const api = new AppSyncGraphqlApi("api", {
    config: { GraphqlApiName: prefix, AuthenticationType: "AWS_IAM" },
  });
  const ApiId = api.outputRef("ApiId");
  const schema = new AppSyncGraphqlSchema("schema", {
    config: { ApiId, Definition: "type Query { order: String }" },
  });
  const source = new AppSyncDataSource("source", {
    config: { ApiId, DataSourceName: "nothing", Type: "NONE" },
  });
  const load = new AppSyncFunction("load", {
    config: {
      ApiId,
      FunctionName: "load",
      DataSourceName: source.outputRef("DataSourceName"),
      Runtime: runtime,
      Code: code("order"),
    },
  });
  const fixed = {
    ApiId: schema.outputRef("ApiId"),
    TypeName: "Query",
    FieldName: "order",
  };
  return {
    dependencies: { api, schema, source, load },
    config: {
      ...fixed,
      DataSourceName: source.outputRef("DataSourceName"),
      Runtime: runtime,
      Code: code("order"),
      MetricsConfig: "ENABLED",
    } satisfies Config,
    changed: {
      ...fixed,
      Kind: "PIPELINE",
      PipelineConfig: { functions: [load.outputRef("FunctionId")] },
      Runtime: runtime,
      Code: `
export const request = () => ({});
export const response = (ctx) => ctx.prev.result;
`,
    } satisfies Config,
    // Someone else makes it a unit resolver with templates.
    drift: {
      ...fixed,
      ...templates,
      Kind: "UNIT",
      DataSourceName: source.outputRef("DataSourceName"),
    } satisfies Config,
  };
}
