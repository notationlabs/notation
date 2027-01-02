import { AppSyncGraphqlSchema } from "src/resources/appsync";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./app-sync-graphql-schema.example";

describeE2e("AppSyncGraphqlSchema", () => {
  testLifecycle(AppSyncGraphqlSchema, runPrefix, example);
});
