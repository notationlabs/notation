import {
  AppSyncApi,
  AppSyncDataSource,
  type AppSyncChannelNamespace,
} from "src/resources/appsync";

type Config = NonNullable<
  ConstructorParameters<typeof AppSyncChannelNamespace>[1]
>["config"];

const iam = { authType: "AWS_IAM" } as const;
const apiKey = { authType: "API_KEY" } as const;

export function example(prefix: string) {
  const api = new AppSyncApi("api", {
    config: {
      ApiName: prefix,
      EventConfig: {
        authProviders: [iam, apiKey],
        connectionAuthModes: [iam],
        defaultPublishAuthModes: [iam],
        defaultSubscribeAuthModes: [iam],
      },
    },
  });
  // An Event API refuses a data source with a MetricsConfig.
  const source = new AppSyncDataSource("source", {
    config: {
      ApiId: api.outputRef("ApiId"),
      DataSourceName: "orders",
      Type: "HTTP",
      HttpConfig: { endpoint: "https://example.com" },
    },
  });
  const fixed = {
    ApiId: api.outputRef("ApiId"),
    ChannelNamespaceName: "orders",
  };
  return {
    dependencies: { api, source },
    config: {
      ...fixed,
      PublishAuthModes: [iam],
      SubscribeAuthModes: [apiKey, iam],
      CodeHandlers: `
export function onPublish(ctx) {
  return ctx.events;
}
`,
      Tags: { run: prefix, stage: "one" },
    } satisfies Config,
    // Leaves out the PublishAuthModes, so that the update removes them.
    changed: {
      ...fixed,
      SubscribeAuthModes: [iam],
      CodeHandlers: `
export const onPublish = {
  request: () => ({ method: "GET", resourcePath: "/orders" }),
  response: (ctx) => ctx.events,
};
`,
      HandlerConfigs: {
        onPublish: {
          behavior: "CODE",
          integration: { dataSourceName: source.outputRef("DataSourceName") },
        },
      },
      Tags: { run: prefix },
    } satisfies Config,
    drift: {
      ...fixed,
      SubscribeAuthModes: [apiKey],
      Tags: { run: prefix, added: "outside" },
    } satisfies Config,
  };
}
