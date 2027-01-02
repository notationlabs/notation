import {
  AppSyncGraphqlApi,
  type AppSyncGraphqlSchema,
} from "src/resources/appsync";

type Config = NonNullable<
  ConstructorParameters<typeof AppSyncGraphqlSchema>[1]
>["config"];

export function example(prefix: string) {
  const api = new AppSyncGraphqlApi("api", {
    config: { GraphqlApiName: prefix, AuthenticationType: "AWS_IAM" },
  });
  const ApiId = api.outputRef("ApiId");
  return {
    dependencies: { api },
    config: {
      ApiId,
      Definition: "type Query { order: String }",
    } satisfies Config,
    changed: {
      ApiId,
      Definition: "type Query { order: String orders: [String] }",
    } satisfies Config,
    // AppSync returns a schema in another form, so deploy can't compare it.
    writeOnly: ["Definition" as const],
    // AppSync can't delete a schema.
    recreate: false,
  };
}
