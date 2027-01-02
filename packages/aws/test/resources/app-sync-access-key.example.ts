import {
  AppSyncGraphqlApi,
  type AppSyncAccessKey,
} from "src/resources/appsync";

type Config = NonNullable<
  ConstructorParameters<typeof AppSyncAccessKey>[1]
>["config"];

const HOUR = 3600;
const now = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
const inDays = (days: number) => now + days * 24 * HOUR;

export function example(prefix: string) {
  const api = new AppSyncGraphqlApi("api", {
    config: { GraphqlApiName: prefix, AuthenticationType: "API_KEY" },
  });
  const ApiId = api.outputRef("ApiId");
  return {
    dependencies: { api },
    config: {
      ApiId,
      Expires: inDays(2),
      Description: "The web shop",
    } satisfies Config,
    changed: {
      ApiId,
      Expires: inDays(3),
      Description: "The app",
    } satisfies Config,
    drift: {
      ApiId,
      Expires: inDays(4),
      Description: "Changed outside deploy",
    } satisfies Config,
  };
}
