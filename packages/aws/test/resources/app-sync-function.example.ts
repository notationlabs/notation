import {
  AppSyncDataSource,
  AppSyncGraphqlApi,
  type AppSyncFunction,
} from "src/resources/appsync";

type Config = NonNullable<
  ConstructorParameters<typeof AppSyncFunction>[1]
>["config"];

export const code = (payload: string) => `
export const request = () => ({ payload: "${payload}" });
export const response = (ctx) => ctx.result;
`;

export const runtime = { name: "APPSYNC_JS", runtimeVersion: "1.0.0" } as const;

export const templates = {
  RequestMappingTemplate: `{ "version": "2018-05-29", "payload": 1 }`,
  ResponseMappingTemplate: "$util.toJson($ctx.result)",
};

export function example(prefix: string) {
  const api = new AppSyncGraphqlApi("api", {
    config: { GraphqlApiName: prefix, AuthenticationType: "AWS_IAM" },
  });
  const source = new AppSyncDataSource("source", {
    config: {
      ApiId: api.outputRef("ApiId"),
      DataSourceName: "nothing",
      Type: "NONE",
    },
  });
  const fixed = {
    ApiId: api.outputRef("ApiId"),
    FunctionName: "load",
    DataSourceName: source.outputRef("DataSourceName"),
  };
  // The update moves the function from templates to code. Someone then moves it
  // back outside deploy.
  const withTemplates = {
    ...fixed,
    ...templates,
    Description: "Loads an order",
    FunctionVersion: "2018-05-29",
  } satisfies Config;
  return {
    dependencies: { api, source },
    config: withTemplates,
    changed: {
      ...fixed,
      FunctionName: "loadOrder",
      Runtime: runtime,
      Code: code("order"),
    } satisfies Config,
    drift: { ...withTemplates, Description: "Changed outside deploy" },
  };
}
